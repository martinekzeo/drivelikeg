// GPU terrain: one camera-centred clipmap mesh (nested rings, 2 m → 64 m spacing) displaced in the vertex
// shader from the SAME float height grid that World.sample() uses (manual bilinear texelFetch → identical
// heights). CDLOD-style geomorphing removes cracks/popping between rings. One draw call.
import * as THREE from 'three';
import { GRID_N, ORIGIN, CELL } from './terrainGen.js';

const LEVELS = 6;  // spacings 2, 4, 8, 16, 32, 64 m
const SNAP = 32;   // the mesh centre moves in 32 m steps (all ring vertices stay on their lattice)

/**
 * Builds ring geometry. position = (localX, levelIndex, localZ). Level l spans Chebyshev radius
 * (R(l-1), R(l)] with R(l) = half * s(l), s(l) = 2^(l+1).
 */
function buildClipmapGeometry(half) {
  const pos = [];
  const idx = [];
  for (let l = 0; l < LEVELS; l++) {
    const s = 2 << l;
    const R = half * s, Rin = l === 0 ? 0 : (half * s) / 2;
    const n = half * 2; // cells per side
    const map = new Int32Array((n + 1) * (n + 1)).fill(-1);
    const vid = (i, k) => {
      const key = k * (n + 1) + i;
      if (map[key] < 0) { map[key] = pos.length / 3; pos.push(-R + i * s, l, -R + k * s); }
      return map[key];
    };
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < n; i++) {
        const x0 = -R + i * s, z0 = -R + k * s, x1 = x0 + s, z1 = z0 + s;
        // skip cells inside the inner (finer) level
        if (l > 0 && x0 >= -Rin && x1 <= Rin && z0 >= -Rin && z1 <= Rin) continue;
        const a = vid(i, k), b = vid(i + 1, k), c = vid(i, k + 1), d = vid(i + 1, k + 1);
        idx.push(a, c, b, b, c, d);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  // Bounding volume is meaningless (vertices move with the camera): disable culling on the mesh.
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return g;
}

export class TerrainMesh {
  constructor(data, renderer, settings, detailTex) {
    this.data = data;
    const half = settings.q(40, 48, 64);
    this.half = half;
    const geo = buildClipmapGeometry(half);
    this.triangles = geo.index.count / 3;

    const hTex = new THREE.DataTexture(data.heights, GRID_N, GRID_N, THREE.RedFormat, THREE.FloatType);
    hTex.minFilter = hTex.magFilter = THREE.NearestFilter;
    hTex.generateMipmaps = false;
    hTex.needsUpdate = true;
    const sTex = new THREE.DataTexture(data.splat, GRID_N, GRID_N, THREE.RGBAFormat, THREE.UnsignedByteType);
    sTex.minFilter = THREE.LinearMipmapLinearFilter;
    sTex.magFilter = THREE.LinearFilter;
    sTex.generateMipmaps = true;
    sTex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    sTex.needsUpdate = true;
    this.heightTex = hTex;
    this.splatTex = sTex;

    // morph ranges per level (Chebyshev distance from the camera)
    const morph = [];
    for (let l = 0; l < LEVELS; l++) {
      const s = 2 << l, R = half * s;
      const end = R - SNAP / 2 - 1;
      const maxRange = l === 0 ? end * 0.6 : R / 2 - SNAP - 2;
      const range = Math.max(4, Math.min(0.35 * R, maxRange));
      morph.push(new THREE.Vector2(end - range, 1 / range));
    }

    const col = (hex) => new THREE.Color(hex);
    const uniforms = {
      uHeight: { value: hTex },
      uSplat: { value: sTex },
      uDetail: { value: detailTex },
      uCenter: { value: new THREE.Vector2() },
      uCam: { value: new THREE.Vector2() },
      uMorph: { value: morph },
      uGrid: { value: new THREE.Vector3(ORIGIN, 1 / CELL, GRID_N) },
      uWater: { value: data.waterLevel },
      uLake: { value: new THREE.Vector3(data.lake.x, data.lake.z, data.lake.r) },
      uGrassA: { value: col('#4a6029') },
      uGrassB: { value: col('#7d7c42') },
      uMowed: { value: col('#52703a') },
      uForest: { value: col('#33431e') },
      uDirt: { value: col('#7a6043') },
      uGravel: { value: col('#a1988a') },
      uRock: { value: col('#7f7a72') },
      uSand: { value: col('#b9a77e') },
      uSnow: { value: col('#e3e8ee') },
    };
    this.uniforms = uniforms;

    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
uniform sampler2D uHeight;
uniform sampler2D uSplat;
uniform vec2 uCenter;
uniform vec2 uCam;
uniform vec2 uMorph[${LEVELS}];
uniform vec3 uGrid; // origin, 1/cell, N
varying vec3 vW;
varying vec3 vNW;
varying vec2 vSplatUV;
float tHeight(vec2 w) {
  vec2 g = clamp((w - uGrid.x) * uGrid.y, vec2(0.0), vec2(uGrid.z - 1.001));
  ivec2 i = ivec2(floor(g));
  vec2 f = g - vec2(i);
  float h00 = texelFetch(uHeight, i, 0).r;
  float h10 = texelFetch(uHeight, i + ivec2(1, 0), 0).r;
  float h01 = texelFetch(uHeight, i + ivec2(0, 1), 0).r;
  float h11 = texelFetch(uHeight, i + ivec2(1, 1), 0).r;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}`)
        .replace('#include <beginnormal_vertex>', `
  int lvl = int(position.y + 0.5);
  float sp = exp2(float(lvl) + 1.0);
  vec2 local = position.xz;
  vec2 wp = uCenter + local;
  // geomorph toward the next coarser lattice near the outer edge of this ring
  vec2 dc = abs(wp - uCam);
  float k = clamp((max(dc.x, dc.y) - uMorph[lvl].x) * uMorph[lvl].y, 0.0, 1.0);
  vec2 odd = mod(floor(local / sp + 0.5), 2.0);
  wp -= odd * sp * k;
  float th = tHeight(wp);
  vSplatUV = ((wp - uGrid.x) * uGrid.y + 0.5) / uGrid.z;
  // hide terrain under the asphalt (the road mesh sits exactly at the physics height)
  float roadMask = textureLod(uSplat, vSplatUV, 0.0).a;
  th -= 0.4 * smoothstep(0.6, 1.0, roadMask);
  float e = max(sp * (1.0 + k), 2.0);
  vec3 objectNormal = normalize(vec3(tHeight(wp - vec2(e, 0.0)) - tHeight(wp + vec2(e, 0.0)), 2.0 * e,
                                     tHeight(wp - vec2(0.0, e)) - tHeight(wp + vec2(0.0, e))));
  vNW = objectNormal;
  vW = vec3(wp.x, th, wp.y);`)
        .replace('#include <begin_vertex>', 'vec3 transformed = vec3(wp.x, th, wp.y);');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform sampler2D uSplat;
uniform sampler2D uDetail;
uniform float uWater;
uniform vec3 uLake;
uniform vec3 uGrassA, uGrassB, uMowed, uForest, uDirt, uGravel, uRock, uSand, uSnow;
varying vec3 vW;
varying vec3 vNW;
varying vec2 vSplatUV;`)
        .replace('#include <color_fragment>', `
  vec4 sp = texture2D(uSplat, vSplatUV);
  float dF = texture2D(uDetail, vW.xz * 0.31).r;
  float dM = texture2D(uDetail, vW.xz * 0.043).g;
  // macro variation from two rotated, incommensurate tilings (no visible repetition)
  float dC = texture2D(uDetail, vW.xz * 0.0061).b * 0.5
           + texture2D(uDetail, mat2(0.8, -0.6, 0.6, 0.8) * vW.xz * 0.0023 + 0.37).b * 0.5;
  vec3 c = mix(uGrassA, uGrassB, smoothstep(0.3, 0.75, dC * 0.85 + dM * 0.15));
  c = mix(c, uMowed, smoothstep(0.56, 0.84, sp.b));
  c = mix(c, uForest, smoothstep(0.42, 0.14, sp.b));
  c = mix(c, uDirt * (0.85 + 0.3 * dM), sp.g * smoothstep(0.15, 0.55, sp.g + (dM - 0.5) * 0.7));
  float slope = 1.0 - normalize(vNW).y;
  float rock = smoothstep(0.2, 0.36, slope + (dM - 0.5) * 0.16);
  c = mix(c, uRock * (0.75 + 0.5 * dM), rock);
  float snow = smoothstep(205.0, 250.0, vW.y + dC * 60.0) * (1.0 - smoothstep(0.32, 0.55, slope));
  c = mix(c, uSnow, snow);
  float shore = (1.0 - smoothstep(uWater + 0.15, uWater + 1.0 + dM * 0.6, vW.y))
              * (1.0 - smoothstep(uLake.z * 1.45, uLake.z * 1.75, length(vW.xz - uLake.xy)));
  c = mix(c, uSand * (0.85 + 0.3 * dM), shore);
  c = mix(c, uGravel * (0.72 + 0.56 * dF), sp.r);
  c *= 0.8 + 0.4 * dF;
  diffuseColor.rgb *= c;`);
    };
    mat.customProgramCacheKey = () => 'dlg-terrain-v2';
    this.material = mat;

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.name = 'terrain';
    this.mesh = mesh;
  }

  /** Re-centre the clipmap on the camera. */
  update(camera) {
    const p = camera.position;
    this.uniforms.uCam.value.set(p.x, p.z);
    this.uniforms.uCenter.value.set(Math.round(p.x / SNAP) * SNAP, Math.round(p.z / SNAP) * SNAP);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.heightTex.dispose();
    this.splatTex.dispose();
  }
}
