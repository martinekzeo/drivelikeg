// Sky dome (gradient + sun/moon disc + soft clouds + stars + horizon city glow), hemisphere ambient,
// one DirectionalLight whose tight, texel-snapped shadow frustum follows the focus point, matching
// fog and a cheap PMREM environment captured from the same sky shader.
import * as THREE from 'three';

const skyVert = /* glsl */`
varying vec3 vDir;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vDir = wp.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * wp;
  gl_Position.z = gl_Position.w;
}`;

const skyFrag = /* glsl */`
uniform vec3 uZenith, uHorizon, uBelow, uSunColor, uSunDir, uCloudColor, uCloudShade, uGlowColor, uHaloColor;
uniform float uSunSize, uGlow, uStars, uClouds, uTime, uEnv, uHorizonGlow, uMoon, uHalo, uCloudScale;
varying vec3 vDir;
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { return vnoise(p) * 0.5 + vnoise(p * 2.3 + 5.1) * 0.3 + vnoise(p * 5.3 + 1.7) * 0.2; }
void main() {
  vec3 d = normalize(vDir);
  float y = d.y;
  // painterly gradient: horizon → zenith, warm haze band near the horizon
  vec3 col = mix(uHorizon, uZenith, smoothstep(0.0, 0.75, pow(max(y, 0.0), 0.8)));
  col += uGlowColor * uHorizonGlow * (1.0 - smoothstep(0.0, 0.22, max(y, 0.0)));
  col = mix(col, uBelow, smoothstep(0.0, -0.06, y) * (0.3 + 0.7 * uEnv));
  // sun / moon: flat disc + concentric flat halo rings
  float sd = dot(d, uSunDir);
  float ang = acos(clamp(sd, -1.0, 1.0));
  float r0 = uSunSize;
  float halo = 0.0;
  halo += (1.0 - step(r0 * 2.1, ang)) * 0.42;
  halo += (1.0 - step(r0 * 3.4, ang)) * 0.26;
  halo += (1.0 - step(r0 * 5.0, ang)) * 0.16;
  col = mix(col, uHaloColor, halo * uHalo);
  col += uSunColor * uGlow * pow(max(sd, 0.0), 6.0) * 0.12;
  float disc = 1.0 - smoothstep(r0 * 0.97, r0, ang);
  // flat clouds: noise thresholded with crisp edges, two tones, drifting slowly
  if (y > -0.02 && uClouds > 0.0) {
    // flat cloud layer: perspective projection, horizontally stretched blobs
    vec2 uv = d.xz / (max(y, 0.0) + 0.12) * 0.75 * uCloudScale;
    uv.y *= 2.4;
    uv += vec2(uTime * 0.0025, uTime * 0.001);
    float n = fbm(uv);
    float thr = 0.68 - uClouds * 0.2;
    float c = smoothstep(thr, thr + 0.012, n);
    float inner = smoothstep(thr + 0.07, thr + 0.082, fbm(uv + vec2(0.035, -0.05)));
    float fade = smoothstep(-0.01, 0.1, y) * (1.0 - 0.75 * smoothstep(0.35, 0.8, y));
    vec3 cc = mix(uCloudShade, uCloudColor, inner);
    col = mix(col, cc, c * fade);
  }
  if (uMoon > 0.5) col = mix(col, uSunColor, disc);
  else col = mix(col, uSunColor * (uEnv > 0.5 ? 6.0 : 1.0), disc);
  if (uStars > 0.0 && y > 0.0) {
    vec3 p = d * 160.0;
    vec3 ip = floor(p);
    float h = hash13(ip);
    vec3 fp = fract(p) - 0.5;
    float star = step(0.9925, h) * step(length(fp), 0.16 + 0.12 * fract(h * 91.7));
    col = mix(col, vec3(1.0, 0.97, 0.9), star * uStars * smoothstep(0.03, 0.25, y) * (0.6 + 0.4 * sin(uTime * 0.9 + h * 500.0)));
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/**
 * preset = { elev, az, sun, sunI, hemiSky, hemiGround, hemiI, zenith, horizon, below, fog (density),
 *            clouds, cloudCol, sunSize, glow, stars, exposure, moon (bool), horizonGlow, glowColor,
 *            shadows (bool), envIntensity }
 */
export class SkySystem {
  constructor(scene, renderer, settings, preset) {
    this.scene = scene;
    this.renderer = renderer;
    this.settings = settings;
    this.preset = preset;
    const U = (v) => ({ value: v });
    this.uniforms = {
      uZenith: U(new THREE.Color()), uHorizon: U(new THREE.Color()), uBelow: U(new THREE.Color()),
      uSunColor: U(new THREE.Color()), uSunDir: U(new THREE.Vector3(0, 1, 0)), uCloudColor: U(new THREE.Color()),
      uGlowColor: U(new THREE.Color()), uSunSize: U(0.03), uGlow: U(1), uStars: U(0), uClouds: U(0.5), uTime: U(0),
      uEnv: U(0), uHorizonGlow: U(0), uMoon: U(0), uCloudShade: U(new THREE.Color()), uHaloColor: U(new THREE.Color()),
      uHalo: U(1), uCloudScale: U(1),
    };
    const mk = (uniforms) => new THREE.ShaderMaterial({
      uniforms, vertexShader: skyVert, fragmentShader: skyFrag, side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: true,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), mk(this.uniforms));
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 1e6;
    this.dome.name = 'sky';
    scene.add(this.dome);

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
    scene.add(this.hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    const shadows = preset.shadows !== false;
    sun.castShadow = shadows;
    if (shadows) {
      const ms = settings.q(1024, 2048, 2048);
      sun.shadow.mapSize.set(ms, ms);
      this.extent = settings.q(36, 44, 56);
      const sc = sun.shadow.camera;
      sc.left = -this.extent; sc.right = this.extent; sc.top = this.extent; sc.bottom = -this.extent;
      sc.near = 1; sc.far = 800;
      sc.updateProjectionMatrix();
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.04;
    } else this.extent = 40;
    scene.add(sun);
    scene.add(sun.target);
    this.sun = sun;
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this._right = new THREE.Vector3();
    this._upL = new THREE.Vector3();
    this._tmp = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._prevFog = scene.fog;
    this._prevEnv = scene.environment;
    this._prevBg = scene.background;
    scene.fog = new THREE.FogExp2(0xffffff, 0.0004);
    scene.background = null;
    this.apply(preset);
  }

  apply(p) {
    const el = THREE.MathUtils.degToRad(p.elev), az = THREE.MathUtils.degToRad(p.az);
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    const u = this.uniforms;
    u.uZenith.value.set(p.zenith);
    u.uHorizon.value.set(p.horizon);
    u.uBelow.value.set(p.below || p.horizon);
    u.uSunColor.value.set(p.sunDisc || p.sun);
    u.uSunDir.value.copy(this.sunDir);
    u.uCloudColor.value.set(p.cloudCol || '#ffffff');
    u.uGlowColor.value.set(p.glowColor || '#000000');
    u.uSunSize.value = p.sunSize ?? 0.03;
    u.uCloudShade.value.set(p.cloudShade || p.cloudCol || '#ffffff');
    u.uHaloColor.value.set(p.haloColor || p.sunDisc || p.sun);
    u.uHalo.value = p.halo ?? 0.6;
    u.uCloudScale.value = p.cloudScale ?? 1;
    u.uGlow.value = p.glow ?? 1;
    u.uStars.value = p.stars ?? 0;
    u.uClouds.value = p.clouds ?? 0;
    u.uHorizonGlow.value = p.horizonGlow ?? 0;
    u.uMoon.value = p.moon ? 1 : 0;
    this.sun.color.set(p.sun);
    this.sun.intensity = p.sunI;
    this.hemi.color.set(p.hemiSky);
    this.hemi.groundColor.set(p.hemiGround);
    this.hemi.intensity = p.hemiI;
    this.scene.fog.color.set(p.fogColor || p.horizon);
    this.scene.fog.density = p.fog * this.settings.q(1.2, 1, 0.92);
    this.renderer.toneMappingExposure = p.exposure;
    // environment capture: same shader, ground colour below the horizon, no stars
    const envU = THREE.UniformsUtils.clone(this.uniforms);
    envU.uEnv.value = 1; envU.uStars.value = 0; envU.uBelow.value.set(p.below || p.horizon);
    const envMat = new THREE.ShaderMaterial({ uniforms: envU, vertexShader: skyVert, fragmentShader: skyFrag, side: THREE.BackSide, depthWrite: false });
    const envScene = new THREE.Scene();
    const envMesh = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 12), envMat);
    envScene.add(envMesh);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    if (this.envRT) this.envRT.dispose();
    this.envRT = pmrem.fromScene(envScene, 0, 0.1, 200);
    pmrem.dispose();
    envMesh.geometry.dispose(); envMat.dispose();
    this.scene.environment = this.envRT.texture;
    if ('environmentIntensity' in this.scene) this.scene.environmentIntensity = p.envIntensity ?? 1;
  }

  update(dt, focus, camera) {
    this.uniforms.uTime.value += dt;
    if (camera) this.dome.position.copy(camera.position);
    const dir = this.sunDir;
    const right = this._right.set(0, 1, 0).cross(dir);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    const upL = this._upL.copy(dir).cross(right).normalize();
    const c = this._tmp.copy(focus);
    if (camera) {
      camera.getWorldDirection(this._fwd);
      this._fwd.y = 0;
      if (this._fwd.lengthSq() > 1e-4) c.addScaledVector(this._fwd.normalize(), this.extent * 0.45);
    }
    const ms = this.sun.castShadow ? this.sun.shadow.mapSize.x : 1024;
    const texel = (2 * this.extent) / ms;
    let px = c.dot(right), py = c.dot(upL);
    const pz = c.dot(dir);
    px = Math.round(px / texel) * texel;
    py = Math.round(py / texel) * texel;
    const t = this.sun.target.position;
    t.set(0, 0, 0).addScaledVector(right, px).addScaledVector(upL, py).addScaledVector(dir, pz);
    this.sun.position.copy(t).addScaledVector(dir, 400);
    this.sun.target.updateMatrixWorld();
  }

  dispose() {
    this.scene.remove(this.dome, this.hemi, this.sun, this.sun.target);
    this.dome.geometry.dispose();
    this.dome.material.dispose();
    if (this.sun.shadow && this.sun.shadow.map) this.sun.shadow.map.dispose();
    this.sun.dispose?.();
    if (this.envRT) this.envRT.dispose();
    if (this.scene.environment === this.envRT?.texture) this.scene.environment = this._prevEnv || null;
    if (this.scene.fog && this.scene.fog.isFogExp2) this.scene.fog = this._prevFog || null;
    this.scene.background = this._prevBg || null;
  }
}
