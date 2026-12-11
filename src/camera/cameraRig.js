import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
const _fwd = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _target = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _look = new THREE.Vector3();
const _off = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qBack = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const _qCockpitPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.1);
const _sample = { height: 0, normal: new THREE.Vector3(), surface: 'asphalt', grip: 1, rolling: 0 };

const MODES = [
  { id: 'chase', name: 'Kamera: za autem' },
  { id: 'far', name: 'Kamera: daleko' },
  { id: 'cockpit', name: 'Kamera: kokpit' },
  { id: 'hood', name: 'Kamera: kapota' },
  { id: 'bumper', name: 'Kamera: nárazník' },
];

const damp = (rate, dt) => 1 - Math.exp(-rate * dt);

export class CameraRig {
  constructor(camera, world) {
    this.camera = camera;
    this.world = world;
    this.modeIndex = 0;
    this.dir = new THREE.Vector3(0, 0, -1); // smoothed flat chase direction
    this.pos = new THREE.Vector3();
    this.lookPos = new THREE.Vector3();
    this.fov = 62;
    this.shake = 0;
    this.lastImpactTime = -1;
    this.orbitAngle = 0.6;
    this.orbitDrag = null;
    this.snapped = false;
    this._bindOrbitMouse();
  }

  get mode() { return MODES[this.modeIndex]; }
  next() { this.modeIndex = (this.modeIndex + 1) % MODES.length; this.snapped = false; return this.mode.name; }
  setMode(id) { const i = MODES.findIndex((m) => m.id === id); if (i >= 0) this.modeIndex = i; this.snapped = false; }
  snap() { this.snapped = false; }

  _bindOrbitMouse() {
    window.addEventListener('pointerdown', (e) => { if (e.target.tagName === 'CANVAS') this.orbitDrag = { x: e.clientX, a: this.orbitAngle }; });
    window.addEventListener('pointermove', (e) => { if (this.orbitDrag) this.orbitAngle = this.orbitDrag.a - (e.clientX - this.orbitDrag.x) * 0.006; });
    window.addEventListener('pointerup', () => { this.orbitDrag = null; });
  }

  /** Showroom camera slowly circling the car. */
  orbit(dt, pose, spec) {
    if (!this.orbitDrag) this.orbitAngle += dt * 0.18;
    const r = spec.dims.length * 1.5 + 2.2;
    _desired.set(Math.sin(this.orbitAngle) * r, 1.25, Math.cos(this.orbitAngle) * r).add(pose.position);
    this._clampToGround(_desired, 0.4);
    if (!this.snapped) { this.pos.copy(_desired); this.snapped = true; }
    this.pos.lerp(_desired, damp(6, dt));
    _look.copy(pose.position).addScaledVector(UP, -0.1);
    this.camera.position.copy(this.pos);
    this.camera.lookAt(_look);
    this._setFov(42, dt, 4);
  }

  update(dt, pose, vehicle, lookBack = false) {
    const spec = vehicle.spec;
    const d = spec.dims;
    const speed = vehicle.velocity.length();
    _fwd.set(0, 0, -1).applyQuaternion(pose.quaternion);
    const m = this.mode.id;

    // impact shake
    if (vehicle.impact && vehicle.impact.time !== this.lastImpactTime) {
      this.lastImpactTime = vehicle.impact.time;
      this.shake = Math.min(1, this.shake + vehicle.impact.strength);
    }
    this.shake = Math.max(0, this.shake - dt * 2.5);

    if (m === 'chase' || m === 'far') {
      const flat = _target.set(_fwd.x, 0, _fwd.z);
      if (flat.lengthSq() < 1e-4) flat.copy(this.dir); else flat.normalize();
      // blend a little toward travel direction when moving fast (shows drift angle)
      _vel.set(vehicle.velocity.x, 0, vehicle.velocity.z);
      if (speed > 4 && vehicle.speed > 0) { _vel.normalize(); flat.lerp(_vel, 0.25).normalize(); }
      if (lookBack) flat.negate();
      if (!this.snapped) this.dir.copy(flat);
      this.dir.lerp(flat, damp(lookBack ? 30 : 5.5, dt)).normalize();

      const far = m === 'far';
      const dist = (far ? 7.8 : 5.6) + d.length * 0.25 + Math.min(speed, 60) * 0.012;
      const height = (far ? 2.6 : 1.75) + d.height * 0.25;
      _desired.copy(pose.position).addScaledVector(this.dir, -dist).addScaledVector(UP, height);
      this._clampToGround(_desired, 0.6);
      if (!this.snapped) { this.pos.copy(_desired); this.snapped = true; }
      // stiff-ish follow; vertical a bit softer
      const k = damp(far ? 9 : 12, dt);
      this.pos.x += (_desired.x - this.pos.x) * k;
      this.pos.z += (_desired.z - this.pos.z) * k;
      this.pos.y += (_desired.y - this.pos.y) * damp(7, dt);
      this._clampToGround(this.pos, 0.45);

      _look.copy(pose.position).addScaledVector(UP, 0.75 + d.height * 0.1).addScaledVector(this.dir, 2.5);
      this.camera.position.copy(this.pos);
      this._applyShake(speed);
      this.camera.lookAt(_look);
      this._setFov(60 + Math.min(speed * 3.6, 260) * 0.055, dt, 3);
    } else {
      // cockpit / hood / bumper: rigid to the body
      if (m === 'cockpit' && this.carView && this.carView.cockpitEye) {
        _off.copy(this.carView.cockpitEye);
        // subtle head movement from lateral/longitudinal g
        const lg = vehicle.lateralG || 0;
        _off.x -= Math.max(-0.05, Math.min(0.05, lg * 0.03));
        _off.y -= 0.04;
        _off.z -= 0.06;
      } else if (m === 'hood') _off.set(0, d.height - d.cgHeight - 0.22, -d.length * 0.12);
      else _off.set(0, d.groundClearance + 0.42 - d.cgHeight, (this.carInfo && this.carInfo.zF != null ? this.carInfo.zF : -d.length * 0.5) - 0.05);
      _off.applyQuaternion(pose.quaternion);
      this.camera.position.copy(pose.position).add(_off);
      _q.copy(pose.quaternion);
      if (lookBack) _q.multiply(_qBack);
      else if (m === 'cockpit') _q.multiply(_qCockpitPitch); // look slightly down: dash + wheel in view
      this.camera.quaternion.copy(_q);
      this._applyShake(speed);
      this._setFov((m === 'cockpit' ? 76 : 68) + Math.min(speed * 3.6, 300) * 0.04, dt, 3);
      this.snapped = false; // re-snap chase when switching back
    }
  }

  _applyShake(speed) {
    const s = this.shake * 0.12 + Math.max(0, speed - 40) * 0.0006;
    if (s > 0.0005) {
      const t = performance.now() * 0.001;
      this.camera.position.x += Math.sin(t * 47.3) * s;
      this.camera.position.y += Math.sin(t * 53.1 + 1.3) * s;
      this.camera.position.z += Math.sin(t * 41.7 + 2.1) * s;
    }
  }

  _setFov(target, dt, rate) {
    this.fov += (target - this.fov) * damp(rate, dt);
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  _clampToGround(p, margin) {
    if (!this.world) return;
    this.world.sample(p.x, p.z, _sample);
    if (p.y < _sample.height + margin) p.y = _sample.height + margin;
  }
}
