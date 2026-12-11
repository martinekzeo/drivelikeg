// CameraRig – chase / far / cockpit / hood / bumper cameras with "feel" (owner: FEEL, see CONTRACTS.md v3).
//
//   const rig = new CameraRig(camera, world, settings)   // settings optional (cameraShake 0..1, camera mode id)
//   rig.setMode(settings.camera)                          // 'chase'|'far'|'cockpit'|'hood'|'bumper'
//   rig.next() → Czech mode name                           (also writes settings.camera; caller saves)
//   rig.orbit(dt, pose, spec)                              // showroom
//   rig.update(dt, pose, vehicle, lookBack, feel)          // feel = { passBy, passByCount } from traffic.nearby()
//   rig.nearMiss                                            // 0..1 decaying impulse (feed into post.render params)
//   rig.flowDir                                             // world unit vector of travel (for post streak focus)
//
// Cockpit feel: spring-damped head (lateral/longitudinal g lean, roll/pitch), look-into-turn yaw at low
// speed, high-speed micro vibration, road-surface rumble, impact jolts, dynamic FOV (72 → 84 at 400 km/h),
// near-miss buffet (nudge away from the passing car + small shake + FOV punch). Chase cams get the same
// scaled down. Everything that moves the view is multiplied by settings.cameraShake (default 1).
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const _fwd = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _target = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _look = new THREE.Vector3();
const _off = new THREE.Vector3();
const _acc = new THREE.Vector3();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qInv = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _qBack = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI);
const _sample = { height: 0, normal: new THREE.Vector3(), surface: 'asphalt', grip: 1, rolling: 0 };

const MODES = [
  { id: 'chase', name: 'Kamera: za autem' },
  { id: 'far', name: 'Kamera: daleko' },
  { id: 'cockpit', name: 'Kamera: kokpit' },
  { id: 'hood', name: 'Kamera: kapota' },
  { id: 'bumper', name: 'Kamera: nárazník' },
];

// tuning (all lengths in metres, angles in radians)
const COCKPIT = { dy: -0.04, dz: -0.06, pitch: -0.1 };
const FOV = { cockpit: 72, hood: 68, bumper: 66, chase: 60, far: 58, gain: 12, gainChase: 13 };
const HEAD = {
  freq: 1.9, zeta: 0.55,               // spring (Hz, damping ratio)
  latPerMs2: 0.0055, lonPerMs2: 0.0042, // head offset per m/s² of acceleration
  maxLat: 0.055, maxLon: 0.05,
  rollPerMs2: 0.0021, maxRoll: 0.028,
  pitchPerMs2: 0.0016, maxPitch: 0.022,
};
const SURFACE_RUMBLE = { asphalt: 0.18, concrete: 0.32, curb: 1.3, grass: 1.0, dirt: 0.85, sand: 0.75 };

const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// cheap smooth pseudo-noise in [-1, 1]
const noise = (t, s) => Math.sin(t * 1.0 + s) * 0.5 + Math.sin(t * 2.31 + s * 1.7) * 0.3 + Math.sin(t * 4.13 + s * 2.9) * 0.2;

/** Critically-ish damped spring on a scalar; state = [x, v]. */
function spring(st, target, dt, w, zeta) {
  // substep for stability at low frame rates
  const n = Math.max(1, Math.ceil(dt / (1 / 120)));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    st.v += ((target - st.x) * w * w - 2 * zeta * w * st.v) * h;
    st.x += st.v * h;
  }
}

export class CameraRig {
  constructor(camera, world, settings = null) {
    this.camera = camera;
    this.world = world;
    this.settings = settings;
    this.modeIndex = 0;
    this.dir = new THREE.Vector3(0, 0, -1); // smoothed flat chase direction
    this.pos = new THREE.Vector3();
    this.lookPos = new THREE.Vector3();
    this.fov = 62;
    this.fovBase = 62;
    this.fovKick = 0;
    this.shake = 0;            // impact trauma 0..1
    this.lastImpactTime = -1;
    this.orbitAngle = 0.6;
    this.orbitDrag = null;
    this.snapped = false;
    this.time = 0;
    // feel state
    this.headX = { x: 0, v: 0 }; this.headY = { x: 0, v: 0 }; this.headZ = { x: 0, v: 0 };
    this.roll = { x: 0, v: 0 }; this.pitch = { x: 0, v: 0 };
    this.yaw = 0;
    this.accBody = new THREE.Vector3();    // smoothed body-space acceleration (m/s²)
    this._prevVel = new THREE.Vector3();
    this._hasPrev = false;
    this._prevWheelOff = 0;
    this.rumble = 0;
    this.nearMiss = 0;           // 0..1 impulse for post (streak burst)
    this.nearMissCount = 0;
    this._nm = { latched: false, peak: 0, side: 0, fired: false };
    this.flowDir = new THREE.Vector3(0, 0, -1);
    if (settings && settings.camera) this.setMode(settings.camera);
    this._bindOrbitMouse();
  }

  get mode() { return MODES[this.modeIndex]; }
  next() {
    this.modeIndex = (this.modeIndex + 1) % MODES.length;
    this.snapped = false;
    if (this.settings) this.settings.camera = this.mode.id;
    return this.mode.name;
  }
  setMode(id) { const i = MODES.findIndex((m) => m.id === id); if (i >= 0) this.modeIndex = i; this.snapped = false; }
  snap() { this.snapped = false; this._hasPrev = false; }

  _bindOrbitMouse() {
    if (typeof window === 'undefined') return;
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
    this.nearMiss = 0;
    this.fovKick = 0;
    this._setFov(42, dt, 4);
  }

  // ---------------------------------------------------------------------------------- feel
  _feel(dt, pose, vehicle, feel) {
    const k = this.settings && this.settings.cameraShake != null ? clamp(+this.settings.cameraShake, 0, 1) : 1;
    this.shakeScale = k;
    this.time += dt;
    const speed = vehicle.velocity.length();

    // body-space acceleration from the velocity derivative (low-passed)
    _qInv.copy(pose.quaternion).invert();
    if (this._hasPrev && dt > 1e-4) {
      _acc.subVectors(vehicle.velocity, this._prevVel).multiplyScalar(1 / dt).applyQuaternion(_qInv);
      if (_acc.lengthSq() > 80 * 80) _acc.setLength(80); // teleports/resets
      this.accBody.lerp(_acc, damp(9, dt));
    } else this.accBody.set(0, 0, 0);
    this._prevVel.copy(vehicle.velocity);
    this._hasPrev = true;
    const ax = this.accBody.x, az = this.accBody.z;

    // impacts → trauma + head jolt
    const imp = vehicle.impact;
    if (imp && imp.time !== this.lastImpactTime) {
      const first = this.lastImpactTime === -1 && imp.time < 0;
      this.lastImpactTime = imp.time;
      if (!first && imp.strength > 0) {
        const s = clamp(imp.strength, 0, 1);
        this.shake = Math.min(1, this.shake + s);
        this.headZ.v -= s * 0.9;                 // thrown forward
        this.headX.v += (Math.random() - 0.5) * s * 1.2;
        this.pitch.v -= s * 0.35;
        this.fovKick -= s * 2.5;
      }
    }
    this.shake = Math.max(0, this.shake - dt * 2.2);

    // near-miss detection: peak of (closeness² × relative speed) per passing car
    let best = 0, bestSide = 0;
    const n = feel && feel.passBy ? Math.min(feel.passByCount || 0, feel.passBy.length) : 0;
    for (let i = 0; i < n; i++) {
      const e = feel.passBy[i];
      if (e.distance > 4.8) break; // sorted by distance
      const rel = Math.max(Math.abs(e.closingSpeed || 0), Math.abs(speed - (e.speed || 0)));
      // centre distance: ~3.6 m = normal pass in the next lane (felt a little), < 2.8 m = a real near miss
      const close = clamp((4.6 - e.distance) / 2.0, 0, 1);
      const sc = Math.pow(close, 2.5) * clamp((rel - 6) / 38, 0, 1) * (0.75 + 0.25 * clamp(e.size || 0.5, 0, 1));
      if (sc > best) { best = sc; bestSide = e.side || 0; }
    }
    best = Math.min(1, best);
    const nm = this._nm;
    if (!nm.latched) {
      if (best > 0.06) { nm.latched = true; nm.peak = best; nm.side = bestSide; nm.fired = false; }
    } else {
      if (best > nm.peak) { nm.peak = best; nm.side = bestSide; }
      if (!nm.fired && best < nm.peak * 0.8) this._fireNearMiss(nm.peak, nm.side), nm.fired = true;
      if (best < 0.03) { if (!nm.fired) this._fireNearMiss(nm.peak, nm.side); nm.latched = false; }
    }
    this.nearMiss = Math.max(0, this.nearMiss - dt * 2.2);

    // head spring targets (inertia: head moves against the acceleration)
    const tx = clamp(-ax * HEAD.latPerMs2, -HEAD.maxLat, HEAD.maxLat) * k;
    const tz = clamp(-az * HEAD.lonPerMs2, -HEAD.maxLon, HEAD.maxLon) * k;
    const tr = clamp(ax * HEAD.rollPerMs2, -HEAD.maxRoll, HEAD.maxRoll) * k;
    const tp = clamp(-az * HEAD.pitchPerMs2, -HEAD.maxPitch, HEAD.maxPitch) * k;

    // road rumble: surface + suspension travel velocity → vertical head kicks
    let surf = 0, off = 0, nw = 0;
    const ws = vehicle.wheels;
    if (ws) for (let i = 0; i < ws.length; i++) {
      const w = ws[i];
      surf += SURFACE_RUMBLE[w.surface] ?? 0.2;
      off += w.offset || 0; nw++;
    }
    surf = nw ? surf / nw : 0.2;
    off = nw ? off / nw : 0;
    // suspension travel change → small vertical head kick (the body motion itself is already in the pose)
    this.headY.v += clamp(off - this._prevWheelOff, -0.05, 0.05) * 1.6 * k;
    this._prevWheelOff = off;
    const sp01 = clamp(speed / 111, 0, 1.2); // 400 km/h ≈ 111 m/s
    this.rumble = surf * clamp(speed / 30, 0, 1) * (0.4 + 0.6 * sp01);

    const w = 2 * Math.PI * HEAD.freq;
    spring(this.headX, tx, dt, w, HEAD.zeta);
    spring(this.headY, 0, dt, w * 1.4, 0.7);
    spring(this.headZ, tz, dt, w, HEAD.zeta);
    spring(this.roll, tr, dt, w * 0.9, 0.6);
    spring(this.pitch, tp, dt, w * 0.9, 0.6);

    // look into the turn: steering at low speed + yaw rate
    const steer = vehicle.steerAngle || 0;
    const lowFade = 1 - smooth(8, 33, speed);
    const yawRate = vehicle.angularVelocity ? vehicle.angularVelocity.y : 0;
    const yt = clamp(-steer * 0.34 * lowFade + clamp(yawRate, -1.5, 1.5) * 0.045, -0.16, 0.16) * k;
    this.yaw += (yt - this.yaw) * damp(4, dt);

    // high-speed micro vibration amplitude (grows toward 400 km/h) + rumble
    const vib = Math.pow(clamp(speed / 111, 0, 1.15), 2.2);
    this.vibAmp = (vib + this.rumble * 0.35) * k;

    // FOV kick decays back to 0
    this.fovKick += (0 - this.fovKick) * damp(3.2, dt);

    // flow direction for post streak focus
    if (speed > 2) this.flowDir.copy(vehicle.velocity).multiplyScalar(1 / speed);
    else this.flowDir.set(0, 0, -1).applyQuaternion(pose.quaternion);
    return speed;
  }

  _fireNearMiss(peak, side) {
    const k = this.shakeScale ?? 1;
    const p = clamp(peak, 0, 1);
    // air-pressure buffet: pushed away from the passing car, slight roll away, short shake, FOV punch
    this.headX.v += -side * p * 0.55 * k;
    this.roll.v += side * p * 0.12 * k;
    this.shake = Math.min(1, this.shake + p * 0.32 * k);
    this.fovKick += p * 3.2 * k;
    this.nearMiss = Math.min(1, Math.max(this.nearMiss, p));
    this.nearMissCount++;
  }

  /** Apply rotational + positional micro shake (vibration, rumble, trauma) to the camera. scale = mode factor. */
  _applyShake(scale, posScale) {
    const t = this.time;
    const a = this.vibAmp * scale;
    const tr = this.shake * this.shake * (this.shakeScale ?? 1);
    // high-frequency (felt, not seen) + trauma lower-frequency
    const rx = (noise(t * 31, 1.3) * 0.0016 * a) + noise(t * 17, 4.1) * 0.022 * tr * scale;
    const ry = (noise(t * 27, 2.7) * 0.0011 * a) + noise(t * 15, 7.7) * 0.018 * tr * scale;
    const rz = (noise(t * 23, 5.9) * 0.0012 * a) + noise(t * 13, 9.2) * 0.02 * tr * scale;
    const py = noise(t * 37, 3.3) * 0.0016 * a * posScale + noise(t * 19, 6.1) * 0.03 * tr * posScale;
    if (rx || ry || rz) {
      _e.set(rx, ry, rz);
      _qa.setFromEuler(_e);
      this.camera.quaternion.multiply(_qa);
    }
    if (py) { _v.set(0, py, 0).applyQuaternion(this.camera.quaternion); this.camera.position.add(_v); }
  }

  update(dt, pose, vehicle, lookBack = false, feel = null) {
    const spec = vehicle.spec;
    const d = spec.dims;
    const speed = this._feel(dt, pose, vehicle, feel);
    const kmh = speed * 3.6;
    const fovGain = Math.pow(clamp(kmh / 400, 0, 1.12), 1.15);
    const lonKick = clamp(-this.accBody.z * 0.12, -1.2, 1.6) * (this.shakeScale ?? 1);
    _fwd.set(0, 0, -1).applyQuaternion(pose.quaternion);
    const m = this.mode.id;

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
      // head spring → small lateral/vertical camera sway (near-miss buffet, g-lean) in the flat frame
      _off.set(-this.dir.z, 0, this.dir.x); // right
      this.camera.position.addScaledVector(_off, this.headX.x * 1.6).addScaledVector(UP, this.headY.x * 1.2 - this.headZ.x * 0.5);
      this.camera.lookAt(_look);
      _qa.setFromAxisAngle(Z, this.roll.x * 0.45);
      this.camera.quaternion.multiply(_qa);
      this._applyShake(0.5, 1.2);
      const base = (far ? FOV.far : FOV.chase) + FOV.gainChase * fovGain + lonKick * 0.6;
      this._setFov(base, dt, 2.5, this.fovKick * 0.6);
    } else {
      // cockpit / hood / bumper: rigid to the body + head physics
      const cockpit = m === 'cockpit';
      if (cockpit && this.carView && this.carView.cockpitEye) {
        _off.copy(this.carView.cockpitEye);
        _off.y += COCKPIT.dy;
        _off.z += COCKPIT.dz;
        _off.x += this.headX.x;
        _off.y += this.headY.x;
        _off.z += this.headZ.x;
      } else if (m === 'hood') {
        _off.set(this.headX.x * 0.15, d.height - d.cgHeight - 0.22 + this.headY.x * 0.3, -d.length * 0.12);
      } else {
        _off.set(this.headX.x * 0.1, d.groundClearance + 0.42 - d.cgHeight + this.headY.x * 0.3,
          (this.carInfo && this.carInfo.zF != null ? this.carInfo.zF : -d.length * 0.5) - 0.05);
      }
      _off.applyQuaternion(pose.quaternion);
      this.camera.position.copy(pose.position).add(_off);
      _q.copy(pose.quaternion);
      if (lookBack) _q.multiply(_qBack);
      else {
        const hs = cockpit ? 1 : 0.35;
        _e.set((cockpit ? COCKPIT.pitch : 0) + this.pitch.x * hs, this.yaw * (cockpit ? 1 : 0.5), this.roll.x * hs);
        _qa.setFromEuler(_e);
        _q.multiply(_qa);
      }
      this.camera.quaternion.copy(_q);
      this._applyShake(cockpit ? 1 : 0.8, cockpit ? 1 : 0.6);
      const base = (cockpit ? FOV.cockpit : m === 'hood' ? FOV.hood : FOV.bumper) + FOV.gain * fovGain + lonKick;
      this._setFov(base, dt, 2.5, this.fovKick);
      this.snapped = false; // re-snap chase when switching back
    }
  }

  _setFov(target, dt, rate, kick = 0) {
    this.fovBase += (target - this.fovBase) * damp(rate, dt);
    this.fov = this.fovBase + kick;
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  _clampToGround(p, margin) {
    if (!this.world) return;
    this.world.sample(p.x, p.z, _sample, p.y + 2);
    if (p.y < _sample.height + margin) p.y = _sample.height + margin;
  }
}
