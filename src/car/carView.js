// CarView – visual representation of one car (see CONTRACTS.md).
//
// Draw calls (main pass): body mesh = one group per material (paint, accent, glass, trim, chrome,
// head, tail, reverse → ≤ 8), decals (grilles/plates/numbers, 1 textured mesh), wheels as two
// InstancedMeshes (tyre+rim, disc+caliper → 4), soft blob shadow (1)  →  ≤ 14 per car.
//
// Extra API beyond the contract:
//   setHeadlights(on)  – night mode: brighter lamps + ONE SpotLight (quality medium/high only)
//   stats()            – { drawCalls, triangles } for profiling
import * as THREE from 'three';
import { wheelAnchors } from '../data/cars.js';
import { buildCarBody, drawAtlas } from './carShapes.js';
import { buildWheelGeometries } from './wheelKit.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qs = new THREE.Quaternion();
const _qSpin = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _n = new THREE.Vector3();
const _c = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _inv = new THREE.Matrix4();
const _bw = new THREE.Matrix4();
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Q_FLIP = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI);

let blobTexture = null; // shared, never disposed (tiny)
function getBlobTexture() {
  if (blobTexture) return blobTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  // rounded-rectangle-ish soft shadow: radial gradient squashed by the quad's aspect at render time
  const grd = g.createRadialGradient(64, 64, 6, 64, 64, 64);
  grd.addColorStop(0, 'rgba(0,0,0,0.85)');
  grd.addColorStop(0.45, 'rgba(0,0,0,0.7)');
  grd.addColorStop(0.75, 'rgba(0,0,0,0.28)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  blobTexture = new THREE.CanvasTexture(c);
  return blobTexture;
}

function luminance(hex) {
  const c = new THREE.Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

export class CarView {
  constructor(spec, paintHex, settings) {
    this.spec = spec;
    this.settings = settings;
    const quality = settings?.quality || 'medium';
    this.quality = quality;
    const d = spec.dims;
    this.anchors = wheelAnchors(spec);

    this.object3D = new THREE.Group();
    this.object3D.name = `car:${spec.id}`;
    this._disposables = [];
    const track = (o) => { this._disposables.push(o); return o; };

    // ---------------- materials ----------------
    const hi = quality !== 'low';
    this.paint = track(hi
      ? new THREE.MeshPhysicalMaterial({ color: paintHex, metalness: 0.3, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.0 })
      : new THREE.MeshStandardMaterial({ color: paintHex, metalness: 0.3, roughness: 0.32 }));
    this.accent = track(new THREE.MeshStandardMaterial({ color: 0xf2f2f2, metalness: 0.2, roughness: 0.32 }));
    const glass = track(new THREE.MeshStandardMaterial({ color: 0x07090c, metalness: 0.65, roughness: 0.05, envMapIntensity: 1.4 }));
    const trim = track(new THREE.MeshStandardMaterial({ color: 0x0d0e10, metalness: 0.25, roughness: 0.55 }));
    const chrome = track(new THREE.MeshStandardMaterial({ color: 0xe6e8ec, metalness: 1, roughness: 0.12 }));
    this.headMat = track(new THREE.MeshStandardMaterial({ color: 0x9aa3ad, emissive: 0xfff4dc, emissiveIntensity: 0.9, metalness: 0.3, roughness: 0.15 }));
    this.tailMat = track(new THREE.MeshStandardMaterial({ color: 0x5a0408, emissive: 0xff0006, emissiveIntensity: 0.4, metalness: 0.1, roughness: 0.3 }));
    this.revMat = track(new THREE.MeshStandardMaterial({ color: 0xb8bec4, emissive: 0xffffff, emissiveIntensity: 0, metalness: 0.3, roughness: 0.2 }));
    const mats = { paint: this.paint, accent: this.accent, glass, trim, chrome, head: this.headMat, tail: this.tailMat, reverse: this.revMat };

    // ---------------- body ----------------
    const built = buildCarBody(spec, quality);
    this.info = built.info;
    track(built.body.geometry);
    this.body = new THREE.Group();          // ground-space content, shifted so origin = CoM
    this.body.position.y = -d.cgHeight;
    this.object3D.add(this.body);
    const bodyMesh = new THREE.Mesh(built.body.geometry, built.body.keys.map((k) => mats[k] || trim));
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = false;
    this.body.add(bodyMesh);
    this.bodyMesh = bodyMesh;

    // decals (grilles, plates, race numbers) – one textured mesh
    if (built.decals.geometry.index && built.decals.geometry.index.count) {
      const tex = track(new THREE.CanvasTexture(drawAtlas(spec)));
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = quality === 'high' ? 8 : 4;
      const decalMat = track(new THREE.MeshStandardMaterial({ map: tex, metalness: 0.15, roughness: 0.45,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
      track(built.decals.geometry);
      const decals = new THREE.Mesh(built.decals.geometry, decalMat);
      this.body.add(decals);
    }

    // ---------------- wheels ----------------
    const wg = buildWheelGeometries(spec, quality);
    track(wg.spin.geometry); track(wg.brake.geometry);
    const rubber = track(new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.88, metalness: 0 }));
    const rimMat = track(new THREE.MeshStandardMaterial({ color: wg.rim.color, metalness: 0.9, roughness: wg.rim.rough }));
    const disc = track(new THREE.MeshStandardMaterial({ color: 0x5d5f63, metalness: 0.85, roughness: 0.42 }));
    const caliper = track(new THREE.MeshStandardMaterial({ color: wg.rim.caliper, metalness: 0.2, roughness: 0.38 }));
    const wm = { tyre: rubber, rim: rimMat, disc, caliper };
    this.wheelSpin = new THREE.InstancedMesh(wg.spin.geometry, wg.spin.keys.map((k) => wm[k]), 4);
    this.wheelBrake = new THREE.InstancedMesh(wg.brake.geometry, wg.brake.keys.map((k) => wm[k]), 4);
    for (const im of [this.wheelSpin, this.wheelBrake]) {
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false; // instances move every frame; the car is small anyway
      this.object3D.add(im);
    }
    this.wheelSpin.castShadow = true;

    // ---------------- blob shadow ----------------
    const blobGeo = track(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    this.blobMat = track(new THREE.MeshBasicMaterial({ map: getBlobTexture(), transparent: true, depthWrite: false,
      opacity: 0.8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false }));
    this.blob = new THREE.Mesh(blobGeo, this.blobMat);
    this.blob.matrixAutoUpdate = false;
    this.blob.renderOrder = -1;
    this.blob.frustumCulled = false;
    this.blobSize = new THREE.Vector3(d.width + 0.35, 1, d.length + 0.45);
    this.object3D.add(this.blob);
    this._groundP = new THREE.Vector3();
    this._groundN = new THREE.Vector3(0, 1, 0);
    this._groundValid = false;

    // ---------------- headlight spot (night only) ----------------
    this.spot = null;
    this.headlightsOn = false;
    this.brakeK = 0;
    this.revK = 0;

    this.setPaint(paintHex);
    this._updateWheels(null);
  }

  /** Recolour the paint (stripe colour follows for contrast). */
  setPaint(hex) {
    this.paint.color.set(hex);
    const lum = luminance(hex);
    this.accent.color.set(lum > 0.45 ? 0x16181c : 0xf3f3f1);
  }

  /**
   * Night mode: brighter lamps + one SpotLight per car (only at quality medium/high).
   * Without an explicit call CarView follows settings.timeOfDay === 'night' automatically.
   */
  setHeadlights(on) {
    this._manualLights = true;
    this._applyHeadlights(on);
  }

  _applyHeadlights(on) {
    this.headlightsOn = !!on;
    this.headMat.emissiveIntensity = on ? 2.6 : 0.9;
    if (on && !this.spot && this.quality !== 'low') {
      const d = this.spec.dims;
      const y = this.info.headY - d.cgHeight;
      const spot = new THREE.SpotLight(0xfff1d6, 160, 75, 0.52, 0.55, 1.4);
      spot.position.set(0, y + 0.05, this.info.headZ - 0.05);
      spot.target.position.set(0, y - 1.6, this.info.headZ - 22);
      spot.castShadow = false;
      this.object3D.add(spot, spot.target);
      this.spot = spot;
    }
    // keep the light in the scene once created (toggling visibility changes the light count and
    // forces every material to recompile) – switch it off via intensity instead
    if (this.spot) this.spot.intensity = this.headlightsOn ? 160 : 0;
  }

  update(vehicle, dt, pose) {
    if (!this._manualLights && this.settings) {
      const night = this.settings.timeOfDay === 'night';
      if (night !== this.headlightsOn) this._applyHeadlights(night);
    }
    const o = this.object3D;
    if (pose) { o.position.copy(pose.position); o.quaternion.copy(pose.quaternion); }
    else { o.position.copy(vehicle.position); o.quaternion.copy(vehicle.quaternion); }
    o.updateMatrixWorld(); // needed for the blob below

    // lights: brake + reverse, smoothed
    const k = 1 - Math.exp(-dt * 18);
    this.brakeK += ((vehicle.brake > 0.05 ? 1 : 0) - this.brakeK) * k;
    this.revK += ((vehicle.gear === -1 ? 1 : 0) - this.revK) * k;
    this.tailMat.emissiveIntensity = 0.4 + this.brakeK * 0.8 + (this.headlightsOn ? 0.2 : 0);
    this.revMat.emissiveIntensity = this.revK * 2.2;

    this._updateWheels(vehicle);
    this._updateBlob(vehicle);
  }

  _updateWheels(vehicle) {
    const a = this.anchors;
    for (let i = 0; i < 4; i++) {
      const w = vehicle ? vehicle.wheels[i] : null;
      const left = i === 0 || i === 2;
      _p.copy(a[i]);
      if (w) _p.y += w.offset || 0;
      // steer (+ = right turns the nose towards +X, i.e. negative rotation about +Y)
      _q.setFromAxisAngle(Y, w ? -(w.steer || 0) : 0);
      if (left) _q.multiply(Q_FLIP); // left wheels: rim faces -X
      _m.compose(_p, _q, _one);
      this.wheelBrake.setMatrixAt(i, _m);
      // spin: rolling forward rotates the top of the wheel towards -Z
      const spin = w ? w.spinAngle || 0 : 0;
      _qSpin.setFromAxisAngle(X, left ? spin : -spin);
      _qs.copy(_q).multiply(_qSpin);
      _m.compose(_p, _qs, _one);
      this.wheelSpin.setMatrixAt(i, _m);
    }
    this.wheelSpin.instanceMatrix.needsUpdate = true;
    this.wheelBrake.instanceMatrix.needsUpdate = true;
  }

  /** Blob shadow on the ground under the car, from the wheel contact points. */
  _updateBlob(vehicle) {
    const d = this.spec.dims;
    let n = 0;
    _c.set(0, 0, 0); _n.set(0, 0, 0);
    for (let i = 0; i < 4; i++) {
      const w = vehicle.wheels[i];
      if (w.contact) { _c.add(w.contactPoint); _n.add(w.contactNormal); n++; }
    }
    if (n > 0) {
      _c.multiplyScalar(1 / n);
      _n.normalize();
      this._groundP.copy(_c); this._groundN.copy(_n); this._groundValid = true;
    }
    if (!this._groundValid) { this.blob.visible = false; return; }
    // project the CoM onto the last known ground plane; fade with height
    const pos = this.object3D.position;
    _n.copy(this._groundN);
    const h = _p.copy(pos).sub(this._groundP).dot(_n);
    _c.copy(pos).addScaledVector(_n, -h + 0.02);
    const fade = THREE.MathUtils.clamp(1 - (h - d.cgHeight) / 2.5, 0, 1);
    this.blobMat.opacity = 0.78 * fade;
    this.blob.visible = fade > 0.01;
    // orientation: up = ground normal, forward = body forward flattened onto the plane
    _fwd.set(0, 0, -1).applyQuaternion(this.object3D.quaternion);
    _fwd.addScaledVector(_n, -_fwd.dot(_n)).normalize();
    _right.crossVectors(_fwd, _n).normalize();
    // basis columns: X = right, Y = normal, Z = -forward
    _bw.makeBasis(_right, _n, _fwd.negate());
    _bw.scale(this.blobSize);
    _bw.setPosition(_c);
    _inv.copy(this.object3D.matrixWorld).invert();
    this.blob.matrix.multiplyMatrices(_inv, _bw);
    this.blob.matrixWorldNeedsUpdate = true;
  }

  /** { drawCalls, triangles } of this car (main pass, excluding the spot light). */
  stats() {
    let drawCalls = 0, triangles = 0;
    this.object3D.traverse((m) => {
      if (!m.isMesh) return;
      const g = m.geometry;
      const inst = m.isInstancedMesh ? m.count : 1;
      const groups = Array.isArray(m.material) ? g.groups : [{ count: g.index ? g.index.count : g.attributes.position.count }];
      drawCalls += groups.length;
      for (const gr of groups) triangles += (gr.count / 3) * inst;
    });
    return { drawCalls, triangles: Math.round(triangles) };
  }

  dispose() {
    if (this.spot) { this.spot.dispose(); this.object3D.remove(this.spot, this.spot.target); }
    for (const im of [this.wheelSpin, this.wheelBrake]) im.dispose();
    for (const o of this._disposables) o.dispose();
    this._disposables.length = 0;
    this.object3D.clear();
  }
}
