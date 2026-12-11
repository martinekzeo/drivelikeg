// Sky dome (gradient + sun/moon disc + soft clouds + stars), sun/moon DirectionalLight with a tight
// texel-snapped shadow frustum following the car, hemisphere ambient, matching fog, PMREM environment.
import * as THREE from 'three';

export const TIME_PRESETS = {
  day: {
    elev: 47, az: 215, sun: '#fff2df', sunI: 3.1, hemiSky: '#c4dbf5', hemiGround: '#7d7862', hemiI: 1.1,
    zenith: '#3d7fd8', horizon: '#c3d6e6', below: '#5d6a48', fog: 0.00043, clouds: 0.55, cloudCol: '#ffffff',
    sunSize: 0.00045, glow: 1.0, stars: 0, exposure: 1.0, night: 0,
  },
  sunset: {
    elev: 6.5, az: 292, sun: '#ffae66', sunI: 2.6, hemiSky: '#e6ad8c', hemiGround: '#5e5048', hemiI: 0.85,
    zenith: '#34497e', horizon: '#eea676', below: '#4a3c34', fog: 0.0005, clouds: 0.5, cloudCol: '#f4b38f',
    sunSize: 0.0006, glow: 1.6, stars: 0, exposure: 1.05, night: 0.25,
  },
  night: {
    elev: 38, az: 140, sun: '#a9bcff', sunI: 0.42, hemiSky: '#3a5088', hemiGround: '#141824', hemiI: 0.5,
    zenith: '#03081a', horizon: '#18233f', below: '#0b0e16', fog: 0.0006, clouds: 0.18, cloudCol: '#18223a',
    sunSize: 0.00035, glow: 0.35, stars: 1, exposure: 1.2, night: 1,
  },
};

const skyVert = /* glsl */`
varying vec3 vDir;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vDir = wp.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * wp;
  gl_Position.z = gl_Position.w; // at the far plane
}`;

const skyFrag = /* glsl */`
uniform vec3 uZenith, uHorizon, uBelow, uSunColor, uSunDir, uCloudColor;
uniform float uSunSize, uGlow, uStars, uClouds, uTime, uEnv;
varying vec3 vDir;
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  vec3 d = normalize(vDir);
  float y = d.y;
  vec3 col = mix(uHorizon, uZenith, pow(clamp(y, 0.0, 1.0), 0.5));
  col = mix(col, uBelow, uEnv * smoothstep(0.0, -0.12, y));
  float sd = max(dot(d, uSunDir), 0.0);
  col += uSunColor * uGlow * (pow(sd, 8.0) * 0.22 + pow(sd, 90.0) * 0.45) * (1.0 - 0.5 * uStars);
  // clouds on a virtual plane
  if (y > 0.0 && uClouds > 0.0) {
    vec2 uv = d.xz / (y + 0.08) * 0.9 + vec2(uTime * 0.004, uTime * 0.0015);
    float n = vnoise(uv) * 0.55 + vnoise(uv * 2.3 + 7.1) * 0.3 + vnoise(uv * 5.1 + 3.3) * 0.15;
    float c = smoothstep(0.5, 0.82, n) * uClouds * smoothstep(0.0, 0.2, y);
    vec3 cc = uCloudColor + uSunColor * 0.25 * pow(sd, 4.0);
    col = mix(col, cc, c);
  }
  // sun / moon disc (fades below the horizon)
  float disc = smoothstep(1.0 - uSunSize, 1.0 - uSunSize * 0.55, sd) * smoothstep(-0.02, 0.01, y);
  col += uSunColor * disc * (uEnv > 0.5 ? 40.0 : 3.0);
  // stars
  if (uStars > 0.0 && y > 0.0) {
    vec3 p = d * 170.0;
    vec3 ip = floor(p);
    float h = hash13(ip);
    vec3 fp = fract(p) - 0.5;
    float star = step(0.9935, h) * smoothstep(0.32, 0.0, length(fp)) * (0.55 + 0.45 * sin(uTime * 1.7 + h * 600.0));
    col += vec3(0.9, 0.95, 1.0) * star * uStars * smoothstep(0.0, 0.25, y) * 1.4;
  }
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

export class SkySystem {
  constructor(scene, renderer, settings) {
    this.scene = scene;
    this.renderer = renderer;
    this.settings = settings;
    this.preset = null;

    this.uniforms = {
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uBelow: { value: new THREE.Color() },
      uSunColor: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uCloudColor: { value: new THREE.Color() },
      uSunSize: { value: 0.0005 },
      uGlow: { value: 1 },
      uStars: { value: 0 },
      uClouds: { value: 0.5 },
      uTime: { value: 0 },
      uEnv: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: skyVert, fragmentShader: skyFrag,
      side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
    });
    this.skyMat = mat;
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), mat);
    this.dome.frustumCulled = false;
    // drawn after all other opaque objects: only pixels still at the far plane get shaded
    this.dome.renderOrder = 1e6;
    this.dome.name = 'sky';
    scene.add(this.dome);

    // environment capture scene (same shader, ground colour below the horizon, brighter sun)
    this.envUniforms = THREE.UniformsUtils.clone(this.uniforms);
    this.envUniforms.uEnv.value = 1;
    const envMat = new THREE.ShaderMaterial({
      uniforms: this.envUniforms, vertexShader: skyVert, fragmentShader: skyFrag, side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
    });
    this.envScene = new THREE.Scene();
    this.envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), envMat));
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envRT = null;

    // lights
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
    scene.add(this.hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.castShadow = true;
    const ms = settings.q(1024, 2048, 2048);
    sun.shadow.mapSize.set(ms, ms);
    this.extent = settings.q(34, 42, 55);
    const sc = sun.shadow.camera;
    sc.left = -this.extent; sc.right = this.extent; sc.top = this.extent; sc.bottom = -this.extent;
    sc.near = 1; sc.far = 700;
    sc.updateProjectionMatrix();
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.035;
    scene.add(sun);
    scene.add(sun.target);
    this.sun = sun;
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this._right = new THREE.Vector3();
    this._upL = new THREE.Vector3();
    this._tmp = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    scene.fog = new THREE.FogExp2(0xffffff, 0.0004);
  }

  setTimeOfDay(name) {
    const p = TIME_PRESETS[name] || TIME_PRESETS.day;
    this.preset = p;
    const el = THREE.MathUtils.degToRad(p.elev), az = THREE.MathUtils.degToRad(p.az);
    // azimuth measured clockwise from north (-Z)
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    const u = this.uniforms;
    u.uZenith.value.set(p.zenith);
    u.uHorizon.value.set(p.horizon);
    u.uBelow.value.set(p.horizon);
    u.uSunColor.value.set(p.sun);
    u.uSunDir.value.copy(this.sunDir);
    u.uCloudColor.value.set(p.cloudCol);
    u.uSunSize.value = p.sunSize;
    u.uGlow.value = p.glow;
    u.uStars.value = p.stars;
    u.uClouds.value = p.clouds;

    this.sun.color.set(p.sun);
    this.sun.intensity = p.sunI;
    this.hemi.color.set(p.hemiSky);
    this.hemi.groundColor.set(p.hemiGround);
    this.hemi.intensity = p.hemiI;
    this.scene.fog.color.set(p.horizon);
    this.scene.fog.density = p.fog * this.settings.q(1.25, 1, 0.9);
    this.renderer.toneMappingExposure = p.exposure;

    // environment map for reflections (car paint, water, road sheen)
    const e = this.envUniforms;
    for (const k of Object.keys(u)) if (k !== 'uEnv') {
      if (u[k].value && u[k].value.copy) e[k].value.copy(u[k].value); else e[k].value = u[k].value;
    }
    e.uBelow.value.set(p.below);
    e.uStars.value = 0;
    if (this.envRT) this.envRT.dispose();
    this.envRT = this.pmrem.fromScene(this.envScene, 0, 0.1, 200);
    this.scene.environment = this.envRT.texture;
  }

  /** Move the shadow frustum with the focus (texel-snapped) and keep the dome around the camera. */
  update(dt, focus, camera) {
    this.uniforms.uTime.value += dt;
    if (camera) this.dome.position.copy(camera.position);

    const dir = this.sunDir;
    const right = this._right.set(0, 1, 0).cross(dir);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    const upL = this._upL.copy(dir).cross(right).normalize();
    // bias the shadow box toward where the camera looks
    const c = this._tmp.copy(focus);
    if (camera) {
      camera.getWorldDirection(this._fwd);
      this._fwd.y = 0;
      if (this._fwd.lengthSq() > 1e-4) c.addScaledVector(this._fwd.normalize(), this.extent * 0.4);
    }
    const texel = (2 * this.extent) / this.sun.shadow.mapSize.x;
    let px = c.dot(right), py = c.dot(upL);
    const pz = c.dot(dir);
    px = Math.round(px / texel) * texel;
    py = Math.round(py / texel) * texel;
    const t = this.sun.target.position;
    t.set(0, 0, 0).addScaledVector(right, px).addScaledVector(upL, py).addScaledVector(dir, pz);
    this.sun.position.copy(t).addScaledVector(dir, 350);
    this.sun.target.updateMatrixWorld();
  }

  dispose() {
    if (this.envRT) this.envRT.dispose();
    this.pmrem.dispose();
  }
}
