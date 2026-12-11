// CarView – visual representation of one car (see CONTRACTS.md), low-poly flat-shaded style.
//
// Draw calls (main pass, exterior):
//   body      [paint, accent, trim, lamp]                       4
//   greenhouse[paint, glass, trim]                              3
//   spoiler   [paint, trim]  (only when fitted)                 2
//   wheels    InstancedMesh spin [trim, rim] + brake [trim]      3
//   blob shadow                                                 1
//   remote cars at night: fake light pool/beams                 1   → ≤ 14
// All geometry is cached and shared between CarViews (per style/dims/quality, per rim style,
// per spoiler); a CarView only owns its materials → construction is ~1 ms after the first car.
//
// Extra API beyond the contract:
//   setPaint(hex)            – legacy shortcut for setTune({ ...tune, paint })
//   mirrors                  – { rear, left, right } mirror-glass meshes (own 1×1 PlaneGeometry scaled to the glass,
//                              facing the driver (+Z), UV 0..1 with u FLIPPED like a mirror, MeshBasicMaterial
//                              toneMapped:false with a placeholder map → just assign material.map = rt.texture;
//                              created with the interior → null until setInterior(true) was called)
//   mirrorCams               – { rear, left, right } virtual cameras for those mirrors in object3D-local space
//                              ({ position, direction, up, quaternion, fov, aspect, near, far }), see _placeMirrorCams
//   applyMirrorCamera(name, cam) – puts a PerspectiveCamera at that mirror in world space (allocation-free)
//   setMirrorUV(name, u0, v0, u1, v1) – map a mirror onto a sub-rect of a shared render target (keeps the flip)
//   stats()                  – { drawCalls, triangles } of the visible meshes
//   tune                     – the normalised looks currently shown
//   lampMaterial uniforms    – lamp channels: 0 head, 1 tail, 2 reverse, 3 amber, 4 third brake light
import * as THREE from 'three';
import { wheelAnchors } from '../data/cars.js';
import { buildCar } from './carShapes.js';
import { buildWheelGeometries } from './wheelKit.js';
import { buildSpoilerGeometry } from './spoilers.js';
import { buildInterior } from './interior.js';
import { Cluster } from './cluster.js';
import { ArmRig } from './arms.js';
import { normalizeLooks } from './looks.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qs = new THREE.Quaternion();
const _qSpin = new THREE.Quaternion();
const _qC = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _n = new THREE.Vector3();
const _c = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _inv = new THREE.Matrix4();
const _bw = new THREE.Matrix4();
const _col = new THREE.Color();
const _zero = new THREE.Vector3();
const MIRROR_NAMES = ['rear', 'left', 'right'];
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const Q_FLIP = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI);
const STEER_RATIO = 13;
const STEER_MAX = (450 * Math.PI) / 180;
const GLASS_CLEAR = new THREE.Color(0x46596a), GLASS_DARK = new THREE.Color(0x040507);

// ------------------------------------------------------------------ shared caches
const carCache = new Map();
function carGeometry(spec, quality) {
  const d = spec.dims;
  const key = `${spec.id}|${spec.style}|${d.length}|${d.width}|${d.wheelbase}|${d.frontWeight}|${d.wheelRadius}|${quality}`;
  let c = carCache.get(key);
  if (!c) { c = buildCar(spec, quality); c.spoilers = new Map(); carCache.set(key, c); }
  return c;
}
function spoilerGeometry(car, id, quality) {
  if (!car.spoilers.has(id)) car.spoilers.set(id, buildSpoilerGeometry(car.ctx, id, quality));
  return car.spoilers.get(id);
}

let blobTexture = null;
function getBlobTexture() {
  if (blobTexture) return blobTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 4, 32, 32, 32);
  grd.addColorStop(0, 'rgba(0,0,0,0.85)');
  grd.addColorStop(0.5, 'rgba(0,0,0,0.65)');
  grd.addColorStop(0.8, 'rgba(0,0,0,0.22)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  blobTexture = new THREE.CanvasTexture(c);
  return blobTexture;
}

let poolTexture = null;
function getPoolTexture() {
  if (poolTexture) return poolTexture;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const g = c.getContext('2d');
  const img = g.createImageData(64, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
    const u = (x + 0.5) / 64 * 2 - 1, v = (y + 0.5) / 128; // v: 0 near the car … 1 far
    const side = Math.max(0, 1 - Math.pow(Math.abs(u), 2.2));
    const along = Math.min(1, v * 6) * Math.pow(1 - v, 1.6);
    const a = side * along;
    const o = (y * 64 + x) * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = Math.round(255 * a);
    img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  poolTexture = new THREE.CanvasTexture(c);
  return poolTexture;
}

const poolCache = new Map();
/** Fake headlight: two ground pools + two faint beams (additive, vertex colour = intensity). */
function poolGeometry(car, spec) {
  const key = spec.id + '|' + car.ctx.zF;
  if (poolCache.has(key)) return poolCache.get(key);
  const pos = [], uv = [], col = [];
  const quad = (a, b, c, d, ia, ib) => {
    for (const [p, u, v, i] of [[a, 0, 0, ia], [b, 1, 0, ia], [c, 1, 1, ib], [a, 0, 0, ia], [c, 1, 1, ib], [d, 0, 1, ib]]) {
      pos.push(p[0], p[1], p[2]); uv.push(u, 1 - v); col.push(i, i * 0.96, i * 0.88);
    }
  };
  const ctx = car.ctx;
  const z0 = ctx.zF - 0.2;
  const gy = 0.03;
  // ground pool (one wide trapezoid)
  quad([-1.0, gy, z0], [1.0, gy, z0], [3.2, gy, z0 - 17], [-3.2, gy, z0 - 17], 1, 1);
  // beams: from each lamp, slanting down to the ground ~9 m ahead
  for (const sx of [-1, 1]) {
    const lx = sx * ctx.headX, ly = ctx.headY;
    quad([lx - 0.12, ly, ctx.headZ - 0.05], [lx + 0.12, ly, ctx.headZ - 0.05], [lx + sx * 0.5 + 0.8, gy + 0.05, ctx.headZ - 9], [lx + sx * 0.5 - 0.8, gy + 0.05, ctx.headZ - 9], 0.1, 0.02);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeBoundingSphere();
  poolCache.set(key, g);
  return g;
}

/** Lamp material: emissive = vertex colour × per-channel intensity (attribute `lamp`). */
function makeLampMaterial(uniform) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0, flatShading: true, vertexColors: true, envMapIntensity: 0.5 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uLamp = uniform;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float lamp;\nvarying float vLamp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLamp = lamp;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uLamp[5];\nvarying float vLamp;')
      .replace('#include <emissivemap_fragment>',
        '{ int ch = int(vLamp + 0.5); float k = 0.0;\n for (int i = 0; i < 5; i++) { if (i == ch) k = uLamp[i]; }\n totalEmissiveRadiance = vColor.rgb * k; }')
      .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= 0.45;');
  };
  m.customProgramCacheKey = () => 'dlg-lamp-v1';
  return m;
}

function luminance(hex) {
  _col.set(hex);
  return 0.2126 * _col.r + 0.7152 * _col.g + 0.0722 * _col.b;
}

export class CarView {
  constructor(spec, tune, settings, opts = {}) {
    const t0 = performance.now();
    this.spec = spec;
    this.settings = settings;
    this.ownLight = !!opts.ownLight;
    const quality = settings?.quality || 'medium';
    this.quality = quality;
    const d = spec.dims;
    this.anchors = wheelAnchors(spec);
    this.tune = normalizeLooks(spec, tune);
    this.car = carGeometry(spec, quality);
    this.info = this.car.info;

    this.object3D = new THREE.Group();
    this.object3D.name = `car:${spec.id}`;
    const mats = [];
    const track = (m) => { mats.push(m); return m; };
    this._mats = mats;

    // ---------------- materials (per car) ----------------
    // shadowSide double: the body/greenhouse are open shells (no floor under the roof)
    const std = (o) => track(new THREE.MeshStandardMaterial({ flatShading: true, shadowSide: THREE.DoubleSide, ...o }));
    this.paint = std({ color: this.tune.paint, roughness: 0.42, metalness: 0.0, envMapIntensity: 0.5, vertexColors: true });
    this.accent = std({ color: 0xffffff, roughness: 0.4, metalness: 0.05, envMapIntensity: 0.5, vertexColors: true });
    this.trim = std({ color: 0xffffff, roughness: 0.62, metalness: 0.12, envMapIntensity: 0.5, vertexColors: true });
    this.glass = std({ color: 0x101418, roughness: 0.1, metalness: 0.35, envMapIntensity: 1.1 });
    this.rim = std({ color: this.tune.rimColor, roughness: 0.32, metalness: 0.6, envMapIntensity: 0.8, vertexColors: true });
    this.lampU = { value: new Float32Array([0.25, 0.45, 0, 0.35, 0]) };
    this.lamp = track(makeLampMaterial(this.lampU));
    this.lamp.shadowSide = THREE.DoubleSide;
    this.hidden = track(new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: THREE.DoubleSide }));
    this.cabin = null; // interior material, created with the interior
    this.mats = { paint: this.paint, accent: this.accent, trim: this.trim, glass: this.glass, lamp: this.lamp, rim: this.rim };
    const pick = (keys) => keys.map((k) => this.mats[k] || this.trim);

    // ---------------- body ----------------
    this.body = new THREE.Group();
    this.object3D.add(this.body);
    this.bodyMesh = new THREE.Mesh(this.car.body.geometry, pick(this.car.body.keys));
    this.bodyMesh.castShadow = true;
    this.glassMats = pick(this.car.glass.keys);
    this.glassMesh = new THREE.Mesh(this.car.glass.geometry, this.glassMats);
    this.glassMesh.castShadow = true;
    this.body.add(this.bodyMesh, this.glassMesh);
    this.spoilerMesh = null;
    this._spoilerId = null;

    // ---------------- wheels ----------------
    this.wheelSpin = new THREE.InstancedMesh(new THREE.BufferGeometry(), [this.trim, this.rim], 4);
    this.wheelBrake = new THREE.InstancedMesh(new THREE.BufferGeometry(), [this.trim], 4);
    for (const im of [this.wheelSpin, this.wheelBrake]) {
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      this.object3D.add(im);
    }
    this.wheelSpin.castShadow = true;
    this._rimStyle = -1;

    // ---------------- blob shadow ----------------
    this.blobMat = track(new THREE.MeshBasicMaterial({ map: getBlobTexture(), transparent: true, depthWrite: false,
      opacity: 0.8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    this.blob = new THREE.Mesh(BLOB_GEO, this.blobMat);
    this.blob.matrixAutoUpdate = false;
    this.blob.renderOrder = -1;
    this.blob.frustumCulled = false;
    this.blobSize = new THREE.Vector3(d.width + 0.3, 1, d.length + 0.35);
    this.object3D.add(this.blob);
    this._groundP = new THREE.Vector3();
    this._groundN = new THREE.Vector3(0, 1, 0);
    this._groundValid = false;

    // ---------------- lights ----------------
    this.spot = null;
    this.pool = null;
    this.headlightsOn = false;
    this._manualLights = false;
    this.brakeK = 0;
    this.revK = 0;
    this.popK = 0;

    // ---------------- cockpit ----------------
    this.interior = null;
    this.interiorOn = false;
    this.mirrors = { rear: null, left: null, right: null };
    this.mirrorCams = { rear: null, left: null, right: null };
    this.cluster = null;
    this.arms = null;
    this.ornament = null;
    this.cabinPaint = null;
    this._pend = { lastPos: new THREE.Vector3(), vel: new THREE.Vector3(), acc: new THREE.Vector3(), ax: 0, af: 0, wx: 0, wf: 0, reset: true, warm: 0 };
    this._eye = new THREE.Vector3();
    this._eyeGround = null; // computed lazily (remote cars never need it)

    this.camber = 0;
    this.setTune(this.tune);
    this._updateWheels(null);
    this.buildMs = performance.now() - t0;
  }

  // ================================================================== looks
  /** Re-apply looks: cheap for colours/tint/ride height/camber, geometry swap (cached) for rims/spoiler. */
  setTune(tune) {
    const t = normalizeLooks(this.spec, tune);
    this.tune = t;
    this.paint.color.set(t.paint);
    this.accent.color.set(luminance(t.paint) > 0.42 ? 0x15171b : 0xf2f2ee);
    this.rim.color.set(t.rimColor);
    this.glass.color.copy(GLASS_CLEAR).lerp(GLASS_DARK, Math.pow(t.tint, 0.7));
    this.glass.envMapIntensity = 1.3 - t.tint * 0.4;
    this.body.position.y = -this.spec.dims.cgHeight + t.rideHeight;
    this.camber = (t.camber * Math.PI) / 180;
    if (t.rimStyle !== this._rimStyle) {
      const wg = buildWheelGeometries(this.spec, t.rimStyle, this.quality);
      this.wheelSpin.geometry = wg.spin.geometry;
      this.wheelSpin.material = wg.spin.keys.map((k) => this.mats[k] || this.trim);
      this.wheelBrake.geometry = wg.brake.geometry;
      this._rimStyle = t.rimStyle;
    }
    if (t.spoiler !== this._spoilerId) {
      if (this.spoilerMesh) { this.body.remove(this.spoilerMesh); this.spoilerMesh = null; }
      const g = spoilerGeometry(this.car, t.spoiler, this.quality);
      if (g) {
        this.spoilerMesh = new THREE.Mesh(g.geometry, g.keys.map((k) => this.mats[k] || this.trim));
        this.spoilerMesh.castShadow = true;
        this.body.add(this.spoilerMesh);
      }
      this._spoilerId = t.spoiler;
    }
    if (this.cabinPaint) this.cabinPaint.color.set(t.paint);
    if (this._eyeGround) this._placeEye();
    if (this.interior) this._placeMirrorCams();
    this._placeSpot();
  }

  /** Legacy: recolour the paint only. */
  setPaint(hex) { this.setTune({ ...this.tune, paint: hex }); }

  // ================================================================== lights
  /** Night: emissive boost + ONE SpotLight (own car) or a fake additive light pool (remote cars). */
  setHeadlights(on) {
    this._manualLights = true;
    this._applyHeadlights(on);
  }

  _applyHeadlights(on) {
    this.headlightsOn = !!on;
    if (this.interior) this._applyInteriorNight();
    if (this.ownLight) {
      if (on && !this.spot) {
        const spot = new THREE.SpotLight(0xfff0d8, 220, 90, 0.5, 0.55, 1.25);
        spot.castShadow = false;
        this.object3D.add(spot, spot.target);
        this.spot = spot;
        this._placeSpot();
      }
      // keep the light once created (changing the light count recompiles every material)
      if (this.spot) this.spot.intensity = on ? 220 : 0;
    } else {
      if (on && !this.pool) {
        this.poolMat = new THREE.MeshBasicMaterial({ map: getPoolTexture(), vertexColors: true, transparent: true,
          blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.32, color: 0xfff2dc, side: THREE.DoubleSide });
        this._mats.push(this.poolMat);
        this.pool = new THREE.Mesh(poolGeometry(this.car, this.spec), this.poolMat);
        this.pool.position.y = -this.spec.dims.cgHeight;
        this.pool.renderOrder = 2;
        this.object3D.add(this.pool);
      }
      if (this.pool) this.pool.visible = !!on;
    }
  }

  _placeSpot() {
    if (!this.spot) return;
    const c = this.car.ctx, d = this.spec.dims;
    const y = c.headY - d.cgHeight + this.tune.rideHeight;
    this.spot.position.set(0, y + 0.05, c.headZ - 0.1);
    this.spot.target.position.set(0, y - 1.7, c.headZ - 24);
  }

  // ================================================================== cockpit
  /** Cockpit camera: hide the exterior greenhouse (still casts shadows), show the interior. */
  setInterior(on) {
    on = !!on;
    if (on && !this.interior) this._buildInterior();
    this.interiorOn = on;
    if (this.interior) this.interior.visible = on;
    // the greenhouse stays in the shadow pass (roof shade) but is not drawn
    this.glassMesh.material = on ? this._hiddenArr || (this._hiddenArr = this.glassMats.map(() => this.hidden)) : this.glassMats;
    this._pend.reset = true;
  }

  _buildInterior() {
    const it = buildInterior(this.spec, this.car.ctx, this.quality);
    const g = new THREE.Group();
    g.name = 'interior';
    // interior: matte, little env reflection (it sits in the car's shade)
    this.cabin = new THREE.MeshStandardMaterial({ flatShading: true, vertexColors: true, roughness: 0.86, metalness: 0, envMapIntensity: 0.25 });
    this.cabinPaint = new THREE.MeshStandardMaterial({ color: this.tune.paint, flatShading: true, vertexColors: true, roughness: 0.6, metalness: 0, envMapIntensity: 0.3 });
    this._mats.push(this.cabin, this.cabinPaint);
    const keyMat = { trim: this.cabin, cpaint: this.cabinPaint, lamp: this.lamp };
    const st = new THREE.Mesh(it.static.geometry, it.static.keys.map((k) => keyMat[k] || this.cabin));
    st.receiveShadow = true;
    g.add(st);
    // steering wheel: pivot tilted, inner mesh spins about local z
    const pivot = new THREE.Group();
    pivot.position.fromArray(it.wheelPos);
    pivot.rotation.x = -it.wheelTilt;
    const spin = new THREE.Mesh(it.wheel.geometry, [this.cabin]);
    spin.receiveShadow = true;
    pivot.add(spin);
    g.add(pivot);
    this.steeringWheel = spin;
    // instrument cluster (themed face + dynamic overlay: needles, digital speed, gear, warning lights)
    this.cluster = new Cluster(this.spec, it.theme.def, it.gauge);
    g.add(this.cluster.group);
    this.cluster.setNight(this.headlightsOn);
    // both arms (one skinned mesh), hands on the rim
    this.arms = new ArmRig(g, pivot, it.eye, this.cabin);
    // hanging ornament (pendulum driven by the car's acceleration)
    this.ornament = null;
    if (it.ornament) {
      this.ornament = new THREE.Mesh(it.ornament.geometry, [this.cabin]);
      this.ornament.position.fromArray(it.hang);
      this.ornament.rotation.order = 'ZXY';
      g.add(this.ornament);
    }
    // mirror glass: own plane + MeshBasicMaterial each; u flipped like a mirror (see mirrorCams)
    const mk = (r, sx) => {
      const geo = new THREE.PlaneGeometry(1, 1);
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
      const mat = new THREE.MeshBasicMaterial({ map: getMirrorPlaceholder(), toneMapped: false });
      this._mats.push(mat);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(r.pos[0] * sx, r.pos[1], r.pos[2] + 0.001);
      m.scale.set(r.w, r.h, 1);
      m.userData.glass = { pos: [r.pos[0] * sx, r.pos[1], r.pos[2] + 0.001], w: r.w, h: r.h };
      g.add(m);
      return m;
    };
    const mg = this.car.ctx.mirrorGlass;
    this.mirrors = {
      rear: it.rearMirror ? mk(it.rearMirror, 1) : null,
      left: mg ? mk(mg, -1) : null,
      right: mg ? mk(mg, 1) : null,
    };
    this._eyeGround = it.eye;
    this.interior = g;
    this.body.add(g);
    this._placeEye();
    this._placeMirrorCams();
    this._applyInteriorNight();
  }

  /** Night: cluster glow + dim the placeholder mirror image (a real reflection map is left alone). */
  _applyInteriorNight() {
    const night = this.headlightsOn;
    if (this.cluster) this.cluster.setNight(night);
    for (const k of MIRROR_NAMES) {
      const m = this.mirrors[k];
      if (m && m.material.map === mirrorPlaceholder) m.material.color.setScalar(night ? 0.12 : 1);
    }
  }

  /**
   * Virtual cameras for real mirror reflections (object3D local space = car body space: CoM origin, -Z forward).
   * Each: { position, direction, up, quaternion (camera orientation, looks along -Z), fov (vertical, deg), aspect, near, far }.
   * rear: from the rear-view mirror looking back (near plane clips the own car); left/right: from the door mirror glass
   * looking back and slightly outwards (the own flank shows at the inner edge, like a real mirror).
   */
  _placeMirrorCams() {
    const yOff = -this.spec.dims.cgHeight + this.tune.rideHeight;
    const zR = this.car.ctx.zR;
    for (const k of MIRROR_NAMES) {
      const m = this.mirrors[k];
      if (!m) { this.mirrorCams[k] = null; continue; }
      const gl = m.userData.glass;
      let c = this.mirrorCams[k];
      if (!c) {
        c = this.mirrorCams[k] = { position: new THREE.Vector3(), direction: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0),
          quaternion: new THREE.Quaternion(), fov: 22, aspect: 1, near: 0.25, far: 400 };
      }
      c.position.set(gl.pos[0], gl.pos[1] + yOff, gl.pos[2]);
      c.aspect = gl.w / gl.h;
      if (k === 'rear') { c.direction.set(0, -0.05, 1).normalize(); c.fov = 13; c.near = Math.max(0.3, zR - gl.pos[2] + 0.1); }
      else { c.direction.set(k === 'left' ? -0.13 : 0.13, -0.035, 1).normalize(); c.fov = 22; c.near = 0.25; }
      _m.lookAt(_zero, c.direction, c.up);
      c.quaternion.setFromRotationMatrix(_m);
    }
  }

  /**
   * Put a PerspectiveCamera at mirror `name` ('rear'|'left'|'right') in world space (uses object3D.matrixWorld,
   * i.e. the pose of the last update()). Returns false if that mirror doesn't exist.
   */
  applyMirrorCamera(name, camera) {
    const c = this.mirrorCams[name];
    if (!c) return false;
    const o = this.object3D;
    camera.position.copy(c.position).applyMatrix4(o.matrixWorld);
    camera.quaternion.copy(o.quaternion).multiply(c.quaternion);
    if (camera.fov !== c.fov || camera.aspect !== c.aspect || camera.near !== c.near || camera.far !== c.far) {
      camera.fov = c.fov; camera.aspect = c.aspect; camera.near = c.near; camera.far = c.far;
      camera.updateProjectionMatrix();
    }
    return true;
  }

  /** Rewrite one mirror's UVs to a sub-rectangle of its map (e.g. a shared atlas RT); keeps the mirror flip. */
  setMirrorUV(name, u0, v0, u1, v1) {
    const m = this.mirrors[name];
    if (!m) return;
    const uv = m.geometry.attributes.uv; // PlaneGeometry order: TL, TR, BL, BR
    uv.setXY(0, u1, v1); uv.setXY(1, u0, v1); uv.setXY(2, u1, v0); uv.setXY(3, u0, v0);
    uv.needsUpdate = true;
  }

  /** Damped pendulum for the hanging ornament, driven by the body-frame acceleration (+ gravity on slopes). */
  _updateOrnament(dt) {
    const P = this._pend, o = this.object3D;
    if (!this.ornament || dt <= 0) return;
    if (P.reset || P.lastPos.distanceToSquared(o.position) > 25) {
      P.lastPos.copy(o.position); P.vel.set(0, 0, 0); P.acc.set(0, 0, 0); P.reset = false; P.warm = 2;
      return;
    }
    _p.subVectors(o.position, P.lastPos).divideScalar(dt);
    P.lastPos.copy(o.position);
    if (P.warm > 0) { P.warm--; P.vel.copy(_p); return; }
    _n.subVectors(_p, P.vel).divideScalar(dt);
    P.vel.copy(_p);
    P.acc.lerp(_n, 1 - Math.exp(-dt * 14));
    _q.copy(o.quaternion).invert();
    _c.set(0, -9.81, 0).sub(P.acc).applyQuaternion(_q); // effective gravity in body space
    const tx = Math.atan2(_c.x, -_c.y), tf = Math.atan2(-_c.z, -_c.y);
    const k = 70, damp = 3.2;
    P.wx += (k * (Math.max(-1, Math.min(1, tx)) - P.ax) - damp * P.wx) * dt;
    P.wf += (k * (Math.max(-1, Math.min(1, tf)) - P.af) - damp * P.wf) * dt;
    P.ax += P.wx * dt; P.af += P.wf * dt;
    this.ornament.rotation.z = P.ax;
    this.ornament.rotation.x = P.af;
  }

  /** Body-space driver eye (left-hand drive), follows the ride height. */
  get cockpitEye() {
    if (!this._eyeGround) this._placeEye();
    return this._eye;
  }

  _placeEye() {
    if (!this._eyeGround) this._eyeGround = buildInterior(this.spec, this.car.ctx, this.quality).eye; // cached per car
    const e = this._eyeGround;
    this._eye.set(e[0], e[1] - this.spec.dims.cgHeight + this.tune.rideHeight, e[2]);
  }

  // ================================================================== per frame
  update(vehicle, dt, pose) {
    if (!this._manualLights && this.settings) {
      const night = this.settings.timeOfDay === 'night';
      if (night !== this.headlightsOn) this._applyHeadlights(night);
    }
    const o = this.object3D;
    if (pose) { o.position.copy(pose.position); o.quaternion.copy(pose.quaternion); }
    else if (vehicle.position) { o.position.copy(vehicle.position); o.quaternion.copy(vehicle.quaternion); }
    o.updateMatrixWorld();

    // lamps: brake + reverse smoothed; pop-ups follow the headlight switch
    const k = 1 - Math.exp(-dt * 18);
    this.brakeK += (((vehicle.brake || 0) > 0.05 ? 1 : 0) - this.brakeK) * k;
    this.revK += ((vehicle.gear === -1 ? 1 : 0) - this.revK) * k;
    const night = this.headlightsOn;
    const L = this.lampU.value;
    L[0] = night ? 3.4 : 0.22;
    L[1] = (night ? 0.75 : 0.3) + this.brakeK * 1.3;
    L[2] = this.revK * 2.6;
    L[3] = night ? 0.9 : 0.3;
    L[4] = this.brakeK * 1.9;
    if (this.car.ctx.popups) {
      this.popK += ((night ? 1 : 0) - this.popK) * (1 - Math.exp(-dt * 7));
      this.bodyMesh.morphTargetInfluences[0] = this.popK < 0.002 ? 0 : this.popK;
    }

    this._updateWheels(vehicle);
    this._updateBlob(vehicle);

    if (this.interiorOn && this.steeringWheel) {
      let sa = vehicle.steerAngle;
      if (sa == null && vehicle.wheels) sa = ((vehicle.wheels[0].steer || 0) + (vehicle.wheels[1].steer || 0)) / 2;
      const a = Math.max(-STEER_MAX, Math.min(STEER_MAX, (sa || 0) * STEER_RATIO));
      this.steeringWheel.rotation.z = -a;
      this.arms.update(Math.min(dt, 0.1), -a);
      this.cluster.update(vehicle);
      this._updateOrnament(dt);
    }
  }

  _updateWheels(vehicle) {
    const a = this.anchors;
    const cam = this.camber;
    for (let i = 0; i < 4; i++) {
      const w = vehicle && vehicle.wheels ? vehicle.wheels[i] : null;
      const left = i === 0 || i === 2;
      _p.copy(a[i]);
      if (w) _p.y += w.offset || 0;
      // steer (+ = right turns the nose towards +X, i.e. negative rotation about +Y)
      _q.setFromAxisAngle(Y, w ? -(w.steer || 0) : 0);
      // camber: top of the wheel leans inwards
      if (cam) { _qC.setFromAxisAngle(Z, left ? -cam : cam); _q.multiply(_qC); }
      if (left) _q.multiply(Q_FLIP); // left wheels: rim faces -X
      _m.compose(_p, _q, _one);
      this.wheelBrake.setMatrixAt(i, _m);
      const spin = w ? w.spinAngle || 0 : 0;
      _qSpin.setFromAxisAngle(X, left ? spin : -spin);
      _qs.copy(_q).multiply(_qSpin);
      _m.compose(_p, _qs, _one);
      this.wheelSpin.setMatrixAt(i, _m);
    }
    this.wheelSpin.instanceMatrix.needsUpdate = true;
    this.wheelBrake.instanceMatrix.needsUpdate = true;
  }

  /** Blob shadow on the ground under the car (from wheel contacts when available). */
  _updateBlob(vehicle) {
    const d = this.spec.dims;
    let n = 0;
    _c.set(0, 0, 0); _n.set(0, 0, 0);
    const ws = vehicle.wheels;
    if (ws && ws[0] && ws[0].contactPoint) {
      for (let i = 0; i < 4; i++) {
        const w = ws[i];
        if (w.contact) { _c.add(w.contactPoint); _n.add(w.contactNormal); n++; }
      }
    } else {
      // remote / simplified vehicles: blob flat under the body
      _bw.makeScale(this.blobSize.x, 1, this.blobSize.z);
      _bw.setPosition(0, -d.cgHeight + 0.02, 0);
      this.blob.matrix.copy(_bw);
      this.blob.matrixWorldNeedsUpdate = true;
      this.blobMat.opacity = 0.7;
      this.blob.visible = true;
      return;
    }
    if (n > 0) {
      _c.multiplyScalar(1 / n);
      _n.normalize();
      this._groundP.copy(_c); this._groundN.copy(_n); this._groundValid = true;
    }
    if (!this._groundValid) { this.blob.visible = false; return; }
    const pos = this.object3D.position;
    _n.copy(this._groundN);
    const h = _p.copy(pos).sub(this._groundP).dot(_n);
    _c.copy(pos).addScaledVector(_n, -h + 0.02);
    const fade = THREE.MathUtils.clamp(1 - (h - d.cgHeight) / 2.5, 0, 1);
    this.blobMat.opacity = 0.75 * fade;
    this.blob.visible = fade > 0.01;
    _fwd.set(0, 0, -1).applyQuaternion(this.object3D.quaternion);
    _fwd.addScaledVector(_n, -_fwd.dot(_n)).normalize();
    _right.crossVectors(_fwd, _n).normalize();
    _bw.makeBasis(_right, _n, _fwd.negate());
    _bw.scale(this.blobSize);
    _bw.setPosition(_c);
    _inv.copy(this.object3D.matrixWorld).invert();
    this.blob.matrix.multiplyMatrices(_inv, _bw);
    this.blob.matrixWorldNeedsUpdate = true;
  }

  /** { drawCalls, triangles } of the visible meshes (main pass, excluding lights). */
  stats() {
    let drawCalls = 0, triangles = 0;
    this.object3D.traverseVisible((m) => {
      if (!m.isMesh) return;
      const g = m.geometry;
      const inst = m.isInstancedMesh ? m.count : 1;
      const count = g.index ? g.index.count : g.attributes.position ? g.attributes.position.count : 0;
      const groups = Array.isArray(m.material) ? g.groups : [{ count }];
      for (let i = 0; i < groups.length; i++) {
        const mat = Array.isArray(m.material) ? m.material[groups[i].materialIndex] : m.material;
        if (mat === this.hidden) continue;
        drawCalls++;
        triangles += (groups[i].count / 3) * inst;
      }
    });
    return { drawCalls, triangles: Math.round(triangles) };
  }

  dispose() {
    if (this.spot) { this.spot.dispose(); this.object3D.remove(this.spot, this.spot.target); }
    for (const im of [this.wheelSpin, this.wheelBrake]) im.dispose();
    if (this.cluster) this.cluster.dispose();
    if (this.mirrors) for (const k of MIRROR_NAMES) if (this.mirrors[k]) this.mirrors[k].geometry.dispose();
    for (const m of this._mats) m.dispose();
    this._mats.length = 0;
    this.object3D.clear();
    // geometries are shared (cached) and intentionally kept
  }
}

const BLOB_GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

// placeholder "reflection" until a real mirror render target is assigned (sky / horizon / road with a lane line)
let mirrorPlaceholder = null;
function getMirrorPlaceholder() {
  if (mirrorPlaceholder) return mirrorPlaceholder;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 32;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 32);
  grd.addColorStop(0, '#8fa9c4'); grd.addColorStop(0.48, '#c9d4dc'); grd.addColorStop(0.5, '#5d6168'); grd.addColorStop(1, '#3d4047');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 32);
  g.fillStyle = '#d8d8d0'; g.beginPath(); g.moveTo(30, 16); g.lineTo(34, 16); g.lineTo(44, 32); g.lineTo(38, 32); g.closePath(); g.fill();
  mirrorPlaceholder = new THREE.CanvasTexture(c);
  mirrorPlaceholder.colorSpace = THREE.SRGBColorSpace;
  return mirrorPlaceholder;
}
