// Faceted animated water: a grid that follows the camera (snapped to its cell size so the facets stay
// fixed in the world) with vertex-shader waves + flat shading, and a large flat plane beyond it.
import * as THREE from 'three';

export function addWater(map, o = {}) {
  const size = o.size ?? 1400, cells = o.cells ?? 70, y = o.y ?? 0;
  const cell = size / cells;
  const uTime = { value: 0 };
  const mat = new THREE.MeshStandardMaterial({
    color: o.color ?? 0x1d6f9a, roughness: o.roughness ?? 0.32, metalness: o.metalness ?? 0.05, flatShading: true,
    envMapIntensity: o.envIntensity ?? 1.0, transparent: !!o.opacity, opacity: o.opacity ?? 1,
  });
  const amp = o.amp ?? 0.35, k = o.k ?? 1;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 wpw = modelMatrix * vec4(transformed, 1.0);
        float fade = 1.0 - smoothstep(${(size * 0.32).toFixed(1)}, ${(size * 0.5).toFixed(1)}, length(wpw.xz - cameraPosition.xz));
        transformed.y += ${amp.toFixed(3)} * fade * (
          sin(wpw.x * ${(0.045 * k).toFixed(4)} + uTime * 0.9) * 0.55 +
          sin(wpw.z * ${(0.061 * k).toFixed(4)} - uTime * 1.15) * 0.45 +
          sin((wpw.x + wpw.z) * ${(0.11 * k).toFixed(4)} + uTime * 1.7) * 0.3);`);
  };
  mat.customProgramCacheKey = () => 'water' + size + amp;
  map.track(mat);
  const geo = map.track(new THREE.PlaneGeometry(size, size, cells, cells).rotateX(-Math.PI / 2));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = !!o.receiveShadow;
  mesh.position.y = y;
  mesh.name = 'water';
  map.group.add(mesh);
  // distant flat plane (with a hole-free overlap; slightly lower so the near grid wins)
  const farSize = o.farSize ?? 24000;
  const farGeo = map.track(new THREE.PlaneGeometry(farSize, farSize, 1, 1).rotateX(-Math.PI / 2));
  const farMat = map.track(new THREE.MeshStandardMaterial({ color: o.color ?? 0x1d6f9a, roughness: (o.roughness ?? 0.32) + 0.1, metalness: o.metalness ?? 0.05, envMapIntensity: o.envIntensity ?? 1.0 }));
  const far = new THREE.Mesh(farGeo, farMat);
  far.position.y = y - (o.farDrop ?? 0.6);
  far.name = 'waterFar';
  far.frustumCulled = false;
  map.group.add(far);
  map.animators.push((dt, focus, camera) => {
    uTime.value += dt;
    const c = camera ? camera.position : focus;
    if (!c) return;
    mesh.position.x = Math.round(c.x / cell) * cell;
    mesh.position.z = Math.round(c.z / cell) * cell;
    mesh.updateMatrix();
    mesh.updateMatrixWorld();
    far.position.x = mesh.position.x; far.position.z = mesh.position.z;
  });
  return { mesh, far, material: mat };
}
