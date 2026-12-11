// Vehicle physics for DRIVE LIKE G (agent A).
//
// Semi-sim / arcade car model, stepped at a fixed 120 Hz by main.js:
//   * rigid body (mass, box inertia tensor × inertiaScale, CoM at origin), semi-implicit Euler
//   * 4 ray-style suspensions against world.sample(): spring + damper + bump stop + anti-roll bars
//   * combined-slip tyre model (normalised slip vector, Pacejka-like rise, plateau fall-off, friction ellipse,
//     load sensitivity), implicit wheel-spin integration (stable with tiny wheel inertia at 120 Hz),
//     low-speed stabilisation (clamped slip denominators + static "stiction" anchors for locked wheels)
//   * drivetrain: torque curve, launch clutch (cannot stall), engine braking, rev limiter, gearbox with shift time,
//     automatic gearbox with arcade auto-reverse, limited-slip differentials, AWD 40/60 split
//   * brakes with bias + simple ABS, rear handbrake (cuts drive to the rear axle like a clutch kick)
//   * aero drag + downforce, rolling resistance from the surface, off-road tyre factor
//   * driver aids for keyboard drifting: counter-steer assist + yaw damping while a slide grows (TUNING)
//   * horizontal collisions via world.collide() (3 circles along the body), body-ground contact (box corners)
//   * NaN / explosion guard (restores last safe pose)
//
// Conventions (CONTRACTS.md): body forward = -Z, right = +X, up = +Y, origin = CoM. Wheels 0 FL, 1 FR, 2 RL, 3 RR.
// The hot path allocates nothing: all maths is on plain numbers or pre-allocated scratch objects.

import * as THREE from 'three';
import { wheelAnchors } from '../data/cars.js';

const GRAVITY = 9.81;
const AIR_DENSITY = 1.225;
const RPM_PER_RADS = 30 / Math.PI;
const HALF_PI = Math.PI / 2;

/**
 * Global handling / assist tuning. Mutable at runtime (e.g. from a debug console: `__dlg.vehicle` + import).
 * Values are shared by all cars; per-car character lives in cars.js.
 */
export const TUNING = {
  counterSteer: 0.4,     // 0..1 fraction of the body slip angle fed back into the front wheels (keyboard drift catch)
  yawDamp: 1.0,          // 1/s extra yaw damping applied only while a slide is growing
  abs: true,             // foot brake limited to what the tyre can take (no lock-up on keyboard)
  rollCentre: 0.15,      // 0 = tyre forces at the contact patch (max body roll), 1 = at CoM height (no roll moment)
  steerRate: 3.2,        // rad/s, max speed of the steering rack at the wheels
  ackermann: 0.5,        // 0 = parallel steer, 1 = full Ackermann
  steerRefSpeed: 20,     // m/s (~72 km/h) at which steering lock = maxAngle × steering.highSpeedFactor
  steerSlipMargin: 0.5,  // high-speed lock floor: geometric max-grip angle + this × peakSlipAngle
  driveEfficiency: 0.88, // gearbox + diff losses
};

// Low-speed tyre stabilisation.
const V_LONG_MIN = 2.5;  // m/s, minimum denominator for slip ratio (linear "viscous" behaviour below this)
const V_LAT_MIN = 2.0;   // m/s, minimum denominator for slip angle
const STICK_SPEED = 0.3; // m/s, below this a brake-locked wheel grabs a static anchor (holds on slopes, no creep)
const STICK_K = 60;      // anchor stiffness per Newton of load (N/m per N)
const STICK_ZETA = 0.8;  // anchor damping ratio
const WHEEL_MASS = 22;   // kg, used for the default wheel inertia
const REVERSE_MAX_SPEED = 9; // m/s (~32 km/h)

// Small scratch objects (module level, never reallocated).
const _probe = new THREE.Vector3();
const _hit = { normal: new THREE.Vector3(), depth: 0 };
const _up = new THREE.Vector3(0, 1, 0);
const _qTmp = new THREE.Quaternion();
const _vTmp = new THREE.Vector3();

function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function smoothstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

/** Normalised tyre force magnitude for normalised combined slip rho (peak = 1 at rho = 1). */
function tireShape(rho, slide, falloff) {
  if (rho <= 1) return Math.sin(rho * HALF_PI);
  const e = (rho - 1) * falloff;
  return slide + (1 - slide) / (1 + e * e);
}

export class Vehicle {
  constructor(spec, world) {
    this.spec = spec;
    this.world = world;

    // ---- public state (contract) ----
    this.position = new THREE.Vector3();
    this.quaternion = new THREE.Quaternion();
    this.velocity = new THREE.Vector3();
    this.angularVelocity = new THREE.Vector3();
    this.speed = 0;
    this.rpm = spec.engine.idleRpm;
    this.gear = 1;
    this.throttle = 0;
    this.brake = 0;
    this.steerAngle = 0;
    this.autoShift = spec.gearbox.auto !== false;
    this.impact = { strength: 0, time: -1 };

    // ---- extra read-only state (beyond contract, handy for HUD/audio/debug) ----
    this.time = 0;          // accumulated sim time (s)
    this.shifting = false;  // true while the clutch is out for a gear change
    this.limiter = false;   // true while the rev limiter cuts
    this.slipAngleBody = 0; // rad, body slip angle (drift angle), + = velocity to the right of the nose
    this.lateralG = 0;      // lateral acceleration in g (smoothed)

    const d = spec.dims;
    const m = spec.mass;
    this.invMass = 1 / m;
    // Box inertia tensor (body axes): X = pitch, Y = yaw, Z = roll.
    const s = spec.inertiaScale || 1;
    const L = d.length, W = d.width, H = d.height;
    this.inertia = [m / 12 * (H * H + L * L) * s, m / 12 * (W * W + L * L) * s, m / 12 * (W * W + H * H) * s];
    this.invInertia = [1 / this.inertia[0], 1 / this.inertia[1], 1 / this.inertia[2]];

    // Body box (for collisions / ground contact). Body assumed centred between the axles.
    const anchors = wheelAnchors(spec);
    this.bodyCz = (anchors[0].z + anchors[2].z) / 2;
    this.bodyBottom = d.groundClearance - d.cgHeight;
    this.bodyTop = d.height - d.cgHeight;
    // Collision circles (front, centre, rear) along body Z.
    const cr = W / 2;
    this.colRadius = cr;
    this.colZ = [this.bodyCz - (L / 2 - cr), this.bodyCz, this.bodyCz + (L / 2 - cr)];
    // Box corners for body-ground contact (8 corners + 2 roof mid points).
    const hx = W / 2 * 0.92, hz = L / 2 * 0.95;
    this.corners = [];
    for (const yy of [this.bodyBottom + 0.03, this.bodyTop]) {
      for (const zz of [-hz, hz]) for (const xx of [-hx, hx]) this.corners.push([xx, yy, this.bodyCz + zz]);
    }
    this.corners.push([0, this.bodyTop, this.bodyCz - hz * 0.4], [0, this.bodyTop, this.bodyCz + hz * 0.4]);

    // ---- drivetrain constants ----
    const eng = spec.engine;
    const tc = eng.torqueCurve;
    let peakT = 0, peakRpm = tc[0][0];
    for (const [r, t] of tc) if (t > peakT) { peakT = t; peakRpm = r; }
    this.peakTorque = peakT;
    // Launch rpm: the clutch slips at this engine speed when pulling away (no stalling, strong launches).
    this.launchRpm = clamp(eng.launchRpm || Math.min(peakRpm, eng.idleRpm + 0.55 * (eng.redline - eng.idleRpm)),
      eng.idleRpm + 500, eng.redline * 0.8);
    const drive = spec.drive;
    // Fraction of drive torque per axle (front, rear).
    this.axleSplit = drive === 'FWD' ? [1, 0] : drive === 'RWD' ? [0, 1] : [0.4, 0.6];
    const tires = spec.tires;
    // Limited-slip differential (per axle): locking torque = preload + ramp * |axle torque|.
    const defLsd = drive === 'FWD' ? [0.15, 0] : drive === 'RWD' ? [0, 0.6] : [0.25, 0.45];
    this.lsdRamp = tires.lsd ? tires.lsd : defLsd;
    this.lsdPreload = drive === 'FWD' ? [30, 0] : drive === 'RWD' ? [0, 120] : [60, 100];

    // ---- wheels ----
    const sus = spec.suspension;
    const wheelI = tires.wheelInertia || 0.5 * WHEEL_MASS * d.wheelRadius * d.wheelRadius * 1.2;
    this.wheels = anchors.map((a, i) => {
      const front = i < 2;
      const ax = front ? 0 : 1;
      const k = sus.stiffness[ax];
      const staticLoad = m * GRAVITY * (front ? d.frontWeight : 1 - d.frontWeight) / 2;
      const x0 = staticLoad / k; // static spring compression (anchor = wheel centre at this compression)
      return {
        // contract fields
        anchor: a,
        offset: 0,
        contact: false,
        contactPoint: new THREE.Vector3(),
        contactNormal: new THREE.Vector3(0, 1, 0),
        spinAngle: 0,
        angularVelocity: 0,
        steer: 0,
        load: 0,
        slipRatio: 0,
        slipAngle: 0,
        skid: 0,
        surface: 'asphalt',
        // internal constants
        _front: front,
        _axle: ax,
        _side: a.x < 0 ? -1 : 1,
        _k: k,
        _c: sus.damping[ax],
        _arb: sus.antiRoll[ax],
        _x0: x0,
        _droop: Math.min(sus.travel * 0.45, x0 + 0.02),
        _bump: sus.travel * 0.55,
        _staticLoad: staticLoad,
        _radius: d.wheelRadius,
        _inertia: wheelI,
        _driveShare: this.axleSplit[ax] * 0.5,
        _brakeShare: front ? spec.brakes.bias : 1 - spec.brakes.bias,
        // internal per-step state
        _fs: 0,             // suspension force this step (before clamping)
        _o: 0,              // raw (unclamped) compression offset
        _wx: 0, _wy: 0, _wz: 0, // world wheel centre at rest compression
        _grip: 1, _rolling: 0.015,
        _anchored: false, _ancX: 0, _ancY: 0, _ancZ: 0,
        _driveT: 0,
      };
    });

    // Gearbox / engine state.
    this.nGears = spec.gearbox.ratios.length - 1;
    this._shiftTimer = 0;
    this._shiftCooldown = 0;
    this._reverseHold = 0;
    this._clutchLocked = false;
    this._limiterTimer = 0;
    this._lastDrivenW = 0;

    // Rotation matrix (column-major-ish: m[c*3+r]); columns = body X (right), Y (up), Z (back) in world.
    this._m = new Float64Array(9);
    this._F = new Float64Array(3);
    this._T = new Float64Array(3);
    this._tmp = new Float64Array(3);

    // Ground sample out-object, reused.
    this._s = { height: 0, normal: new THREE.Vector3(0, 1, 0), surface: 'asphalt', grip: 1, rolling: 0.015 };

    // Safe pose for NaN recovery.
    this._safePos = new THREE.Vector3();
    this._safeQuat = new THREE.Quaternion();
    this._safeTimer = 0;
  }

  // ------------------------------------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------------------------------------

  /** Place the car resting on the ground at `position` (a ground point) facing `heading`, zero velocities. */
  reset(position, heading) {
    const s = this._sample(position.x, position.z);
    const n = s.normal;
    // Orientation: heading about world Y, then tilted to match the ground normal.
    this.quaternion.setFromAxisAngle(_up, heading || 0);
    _qTmp.setFromUnitVectors(_up, _vTmp.set(n.x, n.y, n.z).normalize());
    this.quaternion.premultiply(_qTmp);
    const ground = Number.isFinite(s.height) ? s.height : position.y;
    // CoM sits cgHeight above the ground along the normal (suspension at static compression).
    this.position.set(position.x, ground, position.z).addScaledVector(_vTmp, this.spec.dims.cgHeight + 0.01);
    this.velocity.set(0, 0, 0);
    this.angularVelocity.set(0, 0, 0);
    this.speed = 0;
    this.rpm = this.spec.engine.idleRpm;
    this.gear = 1;
    this.throttle = 0; this.brake = 0; this.steerAngle = 0;
    this._shiftTimer = 0; this._shiftCooldown = 0; this._reverseHold = 0;
    this._clutchLocked = false; this._limiterTimer = 0;
    this.shifting = false; this.limiter = false; this.slipAngleBody = 0; this.lateralG = 0;
    for (const w of this.wheels) {
      w.offset = 0; w.angularVelocity = 0; w.steer = 0; w.load = w._staticLoad; w.slipRatio = 0; w.slipAngle = 0;
      w.skid = 0; w._anchored = false; w._o = 0; w._fs = 0; w.contact = true;
    }
    this._safePos.copy(this.position);
    this._safeQuat.copy(this.quaternion);
    this._safeTimer = 0;
  }

  /** Manual gear change up (R → N → 1 → … → top). Ignored while autoShift is on (except R → 1). */
  shiftUp() {
    if (this.autoShift) {
      if (this.gear === -1 && Math.abs(this.speed) < 2) this._startShift(1);
      return;
    }
    if (this.gear < this.nGears) this._startShift(this.gear + 1);
  }

  /** Manual gear change down. Refuses a downshift that would over-rev, and N → R above walking speed. */
  shiftDown() {
    if (this.autoShift) return;
    if (this.gear <= -1) return;
    const target = this.gear - 1;
    if (target === -1 && this.speed > 2) return;
    if (target >= 1) {
      const rpmAfter = Math.abs(this.speed) / this.spec.dims.wheelRadius * this._gearRatio(target) * RPM_PER_RADS;
      if (rpmAfter > this.spec.engine.maxRpm * 1.02) return;
    }
    this._startShift(target);
  }

  // ------------------------------------------------------------------------------------------------
  // Simulation step
  // ------------------------------------------------------------------------------------------------

  step(dt, controls) {
    const spec = this.spec;
    const d = spec.dims;
    const eng = spec.engine;
    const tires = spec.tires;
    const wheels = this.wheels;
    const p = this.position, v = this.velocity, av = this.angularVelocity;
    const mass = spec.mass;
    this.time += dt;

    // ---- rotation matrix from quaternion ----
    const m = this._m;
    {
      const q = this.quaternion;
      const x = q.x, y = q.y, z = q.z, w = q.w;
      const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
      m[0] = 1 - 2 * (yy + zz); m[1] = 2 * (xy + wz); m[2] = 2 * (xz - wy);   // body X (right)
      m[3] = 2 * (xy - wz); m[4] = 1 - 2 * (xx + zz); m[5] = 2 * (yz + wx);   // body Y (up)
      m[6] = 2 * (xz + wy); m[7] = 2 * (yz - wx); m[8] = 1 - 2 * (xx + yy);   // body Z (back)
    }
    const rx = m[0], ry = m[1], rz = m[2];      // right
    const ux = m[3], uy = m[4], uz = m[5];      // up
    const fx = -m[6], fy = -m[7], fz = -m[8];   // forward

    // Body-frame velocity.
    const vFwd = v.x * fx + v.y * fy + v.z * fz;
    const vRight = v.x * rx + v.y * ry + v.z * rz;
    this.speed = vFwd;
    const vAbs = Math.abs(vFwd);

    // ---- controls & arcade auto-reverse ----
    let thrIn = clamp(+controls.throttle || 0, 0, 1);
    let brkIn = clamp(+controls.brake || 0, 0, 1);
    const hb = clamp(+controls.handbrake || 0, 0, 1);
    const steerIn = clamp(+controls.steer || 0, -1, 1);
    const clutchPedal = clamp(+controls.clutch || 0, 0, 1);
    this._updateAutoReverse(dt, thrIn, brkIn);
    let thr = thrIn, brk = brkIn;
    if (this.autoShift && this.gear === -1) { thr = brkIn; brk = thrIn; } // brake key drives backwards
    this.throttle = thr;
    this.brake = brk;

    // ---- steering ----
    let beta = 0;
    if (vAbs > 0.5) beta = Math.atan2(vRight, vAbs);
    this.slipAngleBody = vFwd > 0.5 ? beta : 0;
    {
      const st = spec.steering;
      // Speed-sensitive lock: highSpeedFactor = fraction of maxAngle left at TUNING.steerRefSpeed, falling ~1/v²
      // beyond, but never below the geometric angle for a max-grip corner plus part of the peak slip angle
      // (so full keyboard lock at speed sits near the grip limit instead of far past it).
      const vr = vAbs / TUNING.steerRefSpeed;
      const geo = d.wheelbase * spec.tires.grip * GRAVITY / Math.max(vAbs * vAbs, 1);
      const lock = Math.min(st.maxAngle, Math.max(st.maxAngle / (1 + (1 / st.highSpeedFactor - 1) * vr * vr),
        geo + spec.tires.peakSlipAngle * TUNING.steerSlipMargin));
      let target = steerIn * lock;
      if (vFwd > 3) {
        // Counter-steer assist: point the front wheels a bit toward the direction of travel.
        target += TUNING.counterSteer * beta * smoothstep(3, 8, vFwd);
      }
      target = clamp(target, -st.maxAngle, st.maxAngle);
      const maxD = TUNING.steerRate * dt;
      this.steerAngle += clamp(target - this.steerAngle, -maxD, maxD);
    }
    const delta = this.steerAngle;
    {
      const tanD = Math.tan(delta);
      const L = d.wheelbase;
      for (let i = 0; i < 2; i++) {
        const w = wheels[i];
        const half = d.trackFront / 2;
        const ack = Math.abs(delta) > 1e-4 ? Math.atan(L * tanD / (L - w._side * half * tanD)) : 0;
        w.steer = delta + (ack - delta) * TUNING.ackermann;
      }
      wheels[2].steer = 0; wheels[3].steer = 0;
    }

    // ---- force / torque accumulators ----
    const F = this._F, T = this._T;
    F[0] = 0; F[1] = -mass * GRAVITY; F[2] = 0;
    T[0] = 0; T[1] = 0; T[2] = 0;

    // =================================================================================================
    // 1) Suspension: ray against the heightfield along body -Y from each wheel's rest position.
    // =================================================================================================
    const s = this._s;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const a = w.anchor;
      const ox = m[0] * a.x + m[3] * a.y + m[6] * a.z;
      const oy = m[1] * a.x + m[4] * a.y + m[7] * a.z;
      const oz = m[2] * a.x + m[5] * a.y + m[8] * a.z;
      const wx = p.x + ox, wy = p.y + oy, wz = p.z + oz;
      w._wx = wx; w._wy = wy; w._wz = wz;
      this._sample(wx, wz);
      let nx = s.normal.x, ny = s.normal.y, nz = s.normal.z;
      if (!(ny > 0.05)) { nx = 0; ny = 1; nz = 0; }
      const un = ux * nx + uy * ny + uz * nz;
      const dist = (wy - s.height) * ny;            // wheel centre height above the ground plane
      const o = un > 0.25 ? (w._radius - dist) / un : -1e9; // required compression to touch
      w._o = o;
      w.contactNormal.set(nx, ny, nz);
      w.surface = s.surface;
      w._grip = s.grip;
      w._rolling = s.rolling;
      if (o >= -w._droop) {
        w.contact = true;
        w.offset = o < w._bump ? o : w._bump;
        // Compression velocity from the hub point velocity along the ground normal.
        const pvx = v.x + (av.y * oz - av.z * oy);
        const pvy = v.y + (av.z * ox - av.x * oz);
        const pvz = v.z + (av.x * oy - av.y * ox);
        const compVel = -(pvx * nx + pvy * ny + pvz * nz) / un;
        let fs = w._k * (w._x0 + w.offset) + w._c * compVel;
        if (o > w._bump) {
          // Progressive bump stop.
          const pen = o - w._bump;
          fs += w._k * 8 * pen + w._k * 120 * pen * pen + (compVel > 0 ? w._c * 2 * compVel : 0);
        }
        w._fs = fs;
        // Contact patch (world).
        w.contactPoint.set(wx + ux * o - nx * w._radius, wy + uy * o - ny * w._radius, wz + uz * o - nz * w._radius);
      } else {
        w.contact = false;
        w._fs = 0;
        // Wheel hangs at full droop (smoothed a little for visuals).
        w.offset += (-w._droop - w.offset) * Math.min(1, dt * 30);
        w.contactPoint.set(wx - ux * (w._radius + w._droop), wy - uy * (w._radius + w._droop), wz - uz * (w._radius + w._droop));
      }
    }
    // Anti-roll bars.
    for (let ax = 0; ax < 2; ax++) {
      const L = wheels[ax * 2], R = wheels[ax * 2 + 1];
      const f = L._arb * (L.offset - R.offset);
      if (L.contact) L._fs += f;
      if (R.contact) R._fs -= f;
    }
    // Apply suspension forces along body up at the wheel hub.
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const load = w.contact && w._fs > 0 ? w._fs : 0;
      w.load = load;
      if (load > 0) this._addForceAt(w._wx - p.x, w._wy - p.y, w._wz - p.z, ux * load, uy * load, uz * load);
    }

    // =================================================================================================
    // 2) Drivetrain: engine torque → gearbox → differentials → per-wheel drive torque.
    // =================================================================================================
    this._shiftCooldown -= dt;
    if (this._shiftTimer > 0) { this._shiftTimer -= dt; }
    this.shifting = this._shiftTimer > 0;
    const gearRatio = this._gearRatio(this.gear); // signed total ratio incl. final drive
    // Average driven wheel speed → wheel-side engine rpm.
    let wSum = 0, wShare = 0;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      if (w._driveShare > 0) { wSum += w.angularVelocity * w._driveShare; wShare += w._driveShare; }
    }
    const drivenW = wShare > 0 ? wSum / wShare : 0;
    const rpmWheels = drivenW * gearRatio * RPM_PER_RADS; // positive when moving in the gear's direction
    const handbrakeCut = hb > 0.3;
    const disengaged = this.gear === 0 || this.shifting || clutchPedal > 0.5 || (handbrakeCut && this.axleSplit[0] === 0);
    let engineTorque = 0; // at the crank
    const idle = eng.idleRpm;
    this._limiterTimer -= dt;
    if (disengaged) {
      this._clutchLocked = false;
      // Free-revving engine (or rev-matching during a shift).
      let target = idle + thr * (eng.maxRpm - idle);
      if (this.shifting && this.gear !== 0) target = clamp(Math.abs(rpmWheels), idle, eng.maxRpm);
      this.rpm += (target - this.rpm) * Math.min(1, dt * (this.shifting ? 14 : 6));
      if (this.rpm >= eng.maxRpm) this._limiterTimer = 0.06;
    } else {
      // Clutch: slips (launch) while the wheel side is slower than the engine, locks once it catches up.
      const slipTarget = idle + thr * (this.launchRpm - idle);
      if (this._clutchLocked) {
        if (rpmWheels < idle * 0.9) this._clutchLocked = false;
      } else if (rpmWheels >= (thr > 0.02 ? slipTarget : idle) - 30) {
        this._clutchLocked = true;
      }
      if (this._clutchLocked) {
        this.rpm = Math.min(rpmWheels, eng.maxRpm + 150); // wheel-locked (limiter caps the shown value)
        if (this.rpm >= eng.maxRpm) this._limiterTimer = 0.07;
      } else {
        this.rpm += (Math.max(slipTarget, rpmWheels) - this.rpm) * Math.min(1, dt * 10);
      }
      const cut = this._limiterTimer > 0;
      const r = clamp(this.rpm, idle, eng.maxRpm);
      if (thr > 0 && !cut) engineTorque = this._torqueAt(r) * thr;
      if (this._clutchLocked) {
        // Engine braking when off throttle.
        const frac = clamp((this.rpm - idle) / (eng.maxRpm - idle), 0, 1);
        engineTorque -= eng.engineBrake * this.peakTorque * (0.25 + 0.75 * frac) * (1 - thr);
      }
    }
    this.limiter = this._limiterTimer > 0;
    // Launch control (spec.engine.launchSlip = max driven-wheel slip relative to the tyre's peak slip ratio,
    // 0/undefined = off; 1.0 = clean launch, ~1.5 = smoky). Active in straight-line pulls below ~90 km/h; holding
    // the brake together with the throttle disables it → burnout. Implemented as a velocity-level clamp on the
    // driven wheels' spin (in the tyre loop below): exact and unconditionally stable.
    const lc = eng.launchSlip || 0;
    const lcActive = lc > 0 && thr > 0.05 && this.gear !== 0 && !disengaged && brk < 0.05 && vAbs < 25 &&
      Math.abs(steerIn) < 0.25;
    // Reverse speed limiter.
    if (this.gear === -1 && engineTorque > 0) {
      engineTorque *= 0.6; // gentle reverse
      if (Math.min(vFwd, drivenW * d.wheelRadius) < -REVERSE_MAX_SPEED) engineTorque = 0;
    }
    if (this.rpm < idle * 0.8) this.rpm = idle * 0.8;
    // Torque at the wheels (signed by gear direction).
    const wheelTorqueTotal = disengaged ? 0 : engineTorque * gearRatio * TUNING.driveEfficiency;
    // Reflected engine inertia per driven wheel when the clutch is locked (slows violent wheelspin).
    const reflectedI = !disengaged && this._clutchLocked ? eng.inertia * gearRatio * gearRatio : 0;
    // Differentials.
    for (let ax = 0; ax < 2; ax++) {
      const L = wheels[ax * 2], R = wheels[ax * 2 + 1];
      let axleT = wheelTorqueTotal * this.axleSplit[ax];
      if (ax === 1 && handbrakeCut) axleT = 0; // AWD: handbrake disconnects the rear
      if (this.axleSplit[ax] === 0) { L._driveT = 0; R._driveT = 0; continue; }
      // LSD: transfers torque from the faster to the slower wheel, up to preload + ramp*|T|,
      // never more than what would equalise the two wheel speeds in one step (stable).
      const I = L._inertia + reflectedI * this.axleSplit[ax] * 0.5;
      const lim = this.lsdPreload[ax] + this.lsdRamp[ax] * Math.abs(axleT);
      const lsd = clamp((L.angularVelocity - R.angularVelocity) * 0.5 * I / dt * 0.5, -lim, lim);
      L._driveT = axleT * 0.5 - lsd;
      R._driveT = axleT * 0.5 + lsd;
    }

    // =================================================================================================
    // 3) Tyres + wheel spin (implicit), brakes, stiction.
    // =================================================================================================
    const peakSR = tires.peakSlipRatio, peakSA = tires.peakSlipAngle;
    const slide = tires.slide ?? 0.78;
    const falloff = tires.falloff ?? 1.4;
    const loadSens = tires.loadSensitivity ?? 0.12;
    const latScale = tires.lateral ?? 1;
    const lonScale = tires.longitudinal ?? 1;
    const offroad = tires.offroad ?? 0;
    const refLoad = mass * GRAVITY / 4;
    const rcLift = TUNING.rollCentre * d.cgHeight;
    let latAccSum = 0;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const rad = w._radius;
      const Iw = w._inertia + (w._driveShare > 0 ? reflectedI * w._driveShare : 0);
      const Td = w._driveT;
      // Brake torque (magnitude): foot brake by bias, handbrake on the rear.
      let Tfoot = brk * spec.brakes.maxTorque * w._brakeShare;
      const Thand = w._front ? 0 : hb * spec.brakes.handbrakeTorque;
      const steer = w.steer;
      const cs = Math.cos(steer), sn = Math.sin(steer);
      // Wheel heading (world), unprojected.
      const hx = fx * cs + rx * sn, hy = fy * cs + ry * sn, hz = fz * cs + rz * sn;

      if (!w.contact) {
        // Airborne: only drive, brakes and a little bearing drag act on the wheel.
        const denom = Iw / dt;
        const wa = w.angularVelocity + Td / denom;
        const resist = (Tfoot + Thand + 2) / denom;
        w.angularVelocity = Math.abs(wa) <= resist ? 0 : wa - Math.sign(wa) * resist;
        w.slipRatio = 0; w.slipAngle = 0; w.skid = 0; w._anchored = false;
        w.spinAngle = (w.spinAngle + w.angularVelocity * dt) % (Math.PI * 2);
        continue;
      }

      const nx = w.contactNormal.x, ny = w.contactNormal.y, nz = w.contactNormal.z;
      // Project the wheel heading onto the ground plane → longitudinal axis; lateral = long × n (points right).
      const hn = hx * nx + hy * ny + hz * nz;
      let lx = hx - nx * hn, ly = hy - ny * hn, lz = hz - nz * hn;
      const ll = Math.hypot(lx, ly, lz) || 1;
      lx /= ll; ly /= ll; lz /= ll;
      const sx_ = ly * nz - lz * ny, sy_ = lz * nx - lx * nz, sz_ = lx * ny - ly * nx; // lateral (right)
      // Contact patch velocity.
      const cpx = w.contactPoint.x - p.x, cpy = w.contactPoint.y - p.y, cpz = w.contactPoint.z - p.z;
      const vpx = v.x + (av.y * cpz - av.z * cpy);
      const vpy = v.y + (av.z * cpx - av.x * cpz);
      const vpz = v.z + (av.x * cpy - av.y * cpx);
      const vL = vpx * lx + vpy * ly + vpz * lz;
      const vLat = vpx * sx_ + vpy * sy_ + vpz * sz_;

      // Grip: tyre × surface (off-road tyres lose less on loose surfaces) × load sensitivity.
      const surf = w._grip + (1 - w._grip) * offroad * (w._grip < 0.95 ? 1 : 0);
      const asphaltPenalty = w._grip >= 0.95 ? 1 - offroad * 0.12 : 1;
      const N = w.load;
      const mu = tires.grip * surf * asphaltPenalty * clamp(1 + loadSens * (1 - N / refLoad), 0.7, 1.25);
      const Dx = mu * N * lonScale;
      const Dy = mu * N * latScale;

      const vden = Math.max(Math.abs(vL), V_LONG_MIN);
      const alpha = Math.atan2(vLat, Math.max(Math.abs(vL), V_LAT_MIN));
      const sy = alpha / peakSA;

      // ABS: the foot brake may not exceed what the tyre can transmit given the current lateral slip.
      if (TUNING.abs && Tfoot > 0 && vAbs > 3) {
        const latUse = Math.min(1, Math.abs(sy));
        const cap = Dx * rad * Math.sqrt(Math.max(0.15, 1 - latUse * latUse)) * 0.97;
        if (Tfoot > cap) Tfoot = cap;
      }
      // Rolling resistance as a resisting wheel torque (cannot push the car backwards → no creep).
      const rollC = w._rolling * (w._grip < 0.95 ? 1 - 0.4 * offroad : 1);
      const Trr = rollC * N * rad;

      // --- implicit wheel spin integration with a linearised tyre ---
      const sr0 = (w.angularVelocity * rad - vL) / vden;
      const sx0 = sr0 / peakSR;
      let rho = Math.hypot(sx0, sy);
      const fx0 = rho > 1e-9 ? Dx * tireShape(rho, slide, falloff) * sx0 / rho : 0;
      const hS = 0.02;
      const sx1 = sx0 + hS;
      const rho1 = Math.hypot(sx1, sy);
      const fx1 = Dx * tireShape(rho1, slide, falloff) * sx1 / rho1;
      const kSR = Math.max(0, (fx1 - fx0) / (hS * peakSR)); // dFx/dSR
      const denom = Iw / dt + kSR * rad * rad / vden;
      const wa = w.angularVelocity + (Td - rad * fx0) / denom;
      const resist = (Tfoot + Thand + Trr) / denom;
      let locked = false;
      if (Math.abs(wa) <= resist) { w.angularVelocity = 0; locked = (Tfoot + Thand) > 0; }
      else w.angularVelocity = wa - Math.sign(wa) * resist;
      if (lcActive && w._driveShare > 0) {
        // Launch control: excess torque is absorbed by the (slipping) clutch, the wheel spins at most at lc × peak.
        const lim = lc * peakSR * vden;
        const wMax = (vL + lim) / rad, wMin = (vL - lim) / rad;
        if (this.gear > 0 && w.angularVelocity > wMax) w.angularVelocity = wMax;
        else if (this.gear < 0 && w.angularVelocity < wMin) w.angularVelocity = wMin;
      }

      // --- final tyre forces at the new wheel speed ---
      const sr = (w.angularVelocity * rad - vL) / vden;
      const sxn = sr / peakSR;
      rho = Math.hypot(sxn, sy);
      let Fx = 0, Fy = 0;
      if (rho > 1e-9) {
        const g = tireShape(rho, slide, falloff);
        Fx = Dx * g * sxn / rho;
        Fy = -Dy * g * sy / rho;
      }

      // --- static anchor for brake-locked wheels at (near) standstill: holds on slopes without creep ---
      const vTan = Math.hypot(vL, vLat);
      if (locked && vTan < STICK_SPEED && N > 0) {
        if (!w._anchored) {
          w._anchored = true;
          w._ancX = w.contactPoint.x; w._ancY = w.contactPoint.y; w._ancZ = w.contactPoint.z;
        }
        const dx = w.contactPoint.x - w._ancX, dy = w.contactPoint.y - w._ancY, dz = w.contactPoint.z - w._ancZ;
        const dL = dx * lx + dy * ly + dz * lz, dS = dx * sx_ + dy * sy_ + dz * sz_;
        const K = STICK_K * N;
        const C = 2 * STICK_ZETA * Math.sqrt(K * N / GRAVITY);
        const ax_ = -K * dL - C * vL, as_ = -K * dS - C * vLat;
        const fmag = Math.hypot(ax_, as_);
        if (fmag <= mu * N * 1.05) { Fx = ax_; Fy = as_; }
        else w._anchored = false; // breaks loose → regular sliding friction
      } else {
        w._anchored = false;
      }

      // Apply tyre force (slightly raised toward the CoM to tame roll / jacking).
      const ffx = lx * Fx + sx_ * Fy, ffy = ly * Fx + sy_ * Fy, ffz = lz * Fx + sz_ * Fy;
      this._addForceAt(cpx + ux * rcLift, cpy + uy * rcLift, cpz + uz * rcLift, ffx, ffy, ffz);
      latAccSum += ffx * rx + ffy * ry + ffz * rz;

      // --- state for fx/audio ---
      w.slipRatio = sr;
      w.slipAngle = alpha;
      const slipVel = Math.hypot(w.angularVelocity * rad - vL, vLat);
      w.skid = clamp(smoothstep(0.85, 1.7, rho) * smoothstep(0.6, 3.0, slipVel) * Math.min(1.2, N / w._staticLoad), 0, 1);
      w.spinAngle = (w.spinAngle + w.angularVelocity * dt) % (Math.PI * 2);
    }
    this.lateralG += (latAccSum / mass / GRAVITY - this.lateralG) * Math.min(1, dt * 8);

    // =================================================================================================
    // 4) Aero, yaw assist.
    // =================================================================================================
    {
      const aero = spec.aero;
      const sp2 = v.x * v.x + v.y * v.y + v.z * v.z;
      const sp = Math.sqrt(sp2);
      const kd = 0.5 * AIR_DENSITY * aero.cd * aero.frontalArea * sp;
      F[0] -= kd * v.x; F[1] -= kd * v.y; F[2] -= kd * v.z;
      // Downforce (aero.downforce = lift coefficient × area, m²), applied at the aero balance point.
      const df = 0.5 * AIR_DENSITY * aero.downforce * vFwd * vFwd;
      if (df > 0) {
        const bal = aero.balance ?? d.frontWeight; // fraction on the front axle
        const zf = wheels[0].anchor.z, zr = wheels[2].anchor.z;
        const az = zr + (zf - zr) * bal;
        this._addForceAt(m[6] * az, m[7] * az, m[8] * az, -ux * df, -uy * df, -uz * df);
      }
    }
    {
      // Yaw damping only while the slide angle is growing (makes keyboard drifts catchable).
      const yawRate = av.x * ux + av.y * uy + av.z * uz;
      if (vFwd > 4 && TUNING.yawDamp > 0 && yawRate * beta > 0) {
        const k = TUNING.yawDamp * this.inertia[1] * smoothstep(0.06, 0.35, Math.abs(beta));
        T[0] -= k * yawRate * ux; T[1] -= k * yawRate * uy; T[2] -= k * yawRate * uz;
      }
    }

    // =================================================================================================
    // 5) Integrate velocities (semi-implicit Euler).
    // =================================================================================================
    const im = this.invMass;
    v.x += F[0] * im * dt; v.y += F[1] * im * dt; v.z += F[2] * im * dt;
    this._applyInvInertia(T[0], T[1], T[2]);
    av.x += this._tmp[0] * dt; av.y += this._tmp[1] * dt; av.z += this._tmp[2] * dt;

    // =================================================================================================
    // 6) Collisions: obstacles (horizontal) + body vs ground.
    // =================================================================================================
    this._collideObstacles();
    this._collideGround(wheels);

    // =================================================================================================
    // 7) Integrate positions.
    // =================================================================================================
    p.x += v.x * dt; p.y += v.y * dt; p.z += v.z * dt;
    {
      const q = this.quaternion;
      const hdt = 0.5 * dt;
      const wx = av.x, wy = av.y, wz = av.z;
      const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
      q.x = qx + hdt * (wx * qw + wy * qz - wz * qy);
      q.y = qy + hdt * (wy * qw + wz * qx - wx * qz);
      q.z = qz + hdt * (wz * qw + wx * qy - wy * qx);
      q.w = qw + hdt * (-wx * qx - wy * qy - wz * qz);
      q.normalize();
    }

    // ---- gearbox logic (auto) ----
    if (this.autoShift) this._autoGearbox(thr);

    // ---- sanity ----
    this._guard(dt);
  }

  // ------------------------------------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------------------------------------

  /** world.sample into the reused out-object, tolerant of worlds that return their own object or omit fields. */
  _sample(x, z) {
    const s = this._s;
    const r = this.world.sample(x, z, s);
    if (r && r !== s) {
      s.height = r.height; if (r.normal) s.normal.copy(r.normal);
      s.surface = r.surface; s.grip = r.grip; s.rolling = r.rolling;
    }
    if (!Number.isFinite(s.height)) s.height = -1000;
    if (!(s.grip >= 0)) s.grip = 1;
    if (!(s.rolling >= 0)) s.rolling = 0.015;
    if (!s.surface) s.surface = 'asphalt';
    return s;
  }

  /** Signed overall ratio (gearbox × final) for a gear (-1 R, 0 N, 1..n). */
  _gearRatio(gear) {
    const gb = this.spec.gearbox;
    if (gear === 0) return 0;
    const r = gear < 0 ? gb.ratios[0] : gb.ratios[Math.min(gear, this.nGears)];
    return r * gb.final;
  }

  _torqueAt(rpm) {
    const c = this.spec.engine.torqueCurve;
    if (rpm <= c[0][0]) return c[0][1];
    for (let i = 1; i < c.length; i++) {
      if (rpm <= c[i][0]) {
        const a = c[i - 1], b = c[i];
        return a[1] + (b[1] - a[1]) * (rpm - a[0]) / (b[0] - a[0]);
      }
    }
    const last = c[c.length - 1];
    return Math.max(0, last[1] * (1 - (rpm - last[0]) / 800));
  }

  _startShift(gear) {
    if (gear === this.gear) return;
    this.gear = gear;
    this._shiftTimer = gear === 0 ? 0 : this.spec.gearbox.shiftTime;
    this._shiftCooldown = 0.45;
    this._clutchLocked = false;
  }

  /** Arcade auto-reverse: hold brake at a standstill → reverse; throttle at a standstill → 1st. */
  _updateAutoReverse(dt, thr, brk) {
    if (!this.autoShift) { this._reverseHold = 0; return; }
    const sp = this.speed;
    if (this.gear >= 1 || this.gear === 0) {
      if (brk > 0.3 && thr < 0.05 && sp < 0.6) this._reverseHold += dt; else this._reverseHold = 0;
      if (this._reverseHold > 0.25 && sp > -0.6) { this._startShift(-1); this._shiftTimer = 0.05; this._reverseHold = 0; }
    } else if (this.gear === -1) {
      if (thr > 0.3 && brk < 0.05 && sp > -0.6) this._reverseHold += dt; else this._reverseHold = 0;
      if (this._reverseHold > 0.12) { this._startShift(1); this._shiftTimer = 0.05; this._reverseHold = 0; }
    }
  }

  _autoGearbox(thr) {
    if (this.gear < 1 || this._shiftTimer > 0) return;
    const eng = this.spec.engine;
    const sp = Math.abs(this.speed);
    // Standstill → first gear.
    if (sp < 1.5 && this.gear > 1) { this._startShift(1); this._shiftTimer = 0.05; return; }
    if (this._shiftCooldown > 0) return;
    const r = this.spec.dims.wheelRadius;
    // Upshift on engine rpm, but only if the road speed agrees roughly (no upshifts during a standing burnout).
    const rpmGround = sp / r * this._gearRatio(this.gear) * RPM_PER_RADS;
    const span = eng.redline - eng.idleRpm;
    const upRpm = eng.idleRpm + span * (0.5 + 0.5 * thr); // full throttle → shift at the redline
    if (this.gear < this.nGears && this.rpm > upRpm && rpmGround > upRpm * 0.75) {
      const rpmNext = rpmGround * this._gearRatio(this.gear + 1) / this._gearRatio(this.gear);
      if (rpmNext > eng.idleRpm * 1.05) { this._startShift(this.gear + 1); return; }
    }
    if (this.gear > 1) {
      const downRpm = eng.idleRpm + span * (0.22 + 0.38 * thr);
      const rpmLower = rpmGround * this._gearRatio(this.gear - 1) / this._gearRatio(this.gear);
      if (rpmGround < downRpm && rpmLower < upRpm * 0.9) this._startShift(this.gear - 1);
    }
  }

  /** Accumulate force (world) applied at world offset r from the CoM. */
  _addForceAt(rx, ry, rz, fx, fy, fz) {
    const F = this._F, T = this._T;
    F[0] += fx; F[1] += fy; F[2] += fz;
    T[0] += ry * fz - rz * fy;
    T[1] += rz * fx - rx * fz;
    T[2] += rx * fy - ry * fx;
  }

  /** this._tmp = I_world^-1 · (x, y, z). */
  _applyInvInertia(x, y, z) {
    const m = this._m, ii = this.invInertia, o = this._tmp;
    // to body
    const bx = (m[0] * x + m[1] * y + m[2] * z) * ii[0];
    const by = (m[3] * x + m[4] * y + m[5] * z) * ii[1];
    const bz = (m[6] * x + m[7] * y + m[8] * z) * ii[2];
    // back to world
    o[0] = m[0] * bx + m[3] * by + m[6] * bz;
    o[1] = m[1] * bx + m[4] * by + m[7] * bz;
    o[2] = m[2] * bx + m[5] * by + m[8] * bz;
  }

  /** Apply impulse J (world) at offset r. */
  _applyImpulse(rx, ry, rz, jx, jy, jz) {
    const v = this.velocity, av = this.angularVelocity, im = this.invMass;
    v.x += jx * im; v.y += jy * im; v.z += jz * im;
    this._applyInvInertia(ry * jz - rz * jy, rz * jx - rx * jz, rx * jy - ry * jx);
    av.x += this._tmp[0]; av.y += this._tmp[1]; av.z += this._tmp[2];
  }

  /** Effective inverse mass of the body at offset r along unit direction n. */
  _invMassAlong(rx, ry, rz, nx, ny, nz) {
    // n · ((I^-1 (r × n)) × r) + 1/m
    const cx = ry * nz - rz * ny, cy = rz * nx - rx * nz, cz = rx * ny - ry * nx;
    this._applyInvInertia(cx, cy, cz);
    const t = this._tmp;
    const kx = t[1] * rz - t[2] * ry, ky = t[2] * rx - t[0] * rz, kz = t[0] * ry - t[1] * rx;
    return this.invMass + nx * kx + ny * ky + nz * kz;
  }

  /** Obstacles via world.collide: 3 circles along the body. */
  _collideObstacles() {
    const world = this.world;
    if (!world.collide) return;
    const m = this._m, p = this.position, v = this.velocity, av = this.angularVelocity;
    const r = this.colRadius;
    for (let c = 0; c < 3; c++) {
      const z = this.colZ[c];
      _probe.set(p.x + m[6] * z, p.y + m[7] * z, p.z + m[8] * z);
      const hit = world.collide(_probe, r, _hit);
      if (!hit) continue;
      let nx = hit.normal.x, nz = hit.normal.z;
      const nl = Math.hypot(nx, nz);
      if (!(nl > 1e-6) || !(hit.depth > 0)) continue;
      nx /= nl; nz /= nl;
      const depth = Math.min(hit.depth, r * 1.5);
      // Push out of the obstacle.
      p.x += nx * depth; p.z += nz * depth;
      // Contact point on the circle rim, at CoM height.
      const rx = m[6] * z - nx * r, ry = 0, rz = m[8] * z - nz * r;
      const vpx = v.x + (av.y * rz - av.z * ry);
      const vpy = v.y + (av.z * rx - av.x * rz);
      const vpz = v.z + (av.x * ry - av.y * rx);
      const vn = vpx * nx + vpz * nz;
      if (vn >= 0) continue;
      const kN = this._invMassAlong(rx, ry, rz, nx, 0, nz);
      const e = 0.2;
      const jn = -(1 + e) * vn / kN;
      this._applyImpulse(rx, ry, rz, nx * jn, 0, nz * jn);
      // Friction (scrape along the barrier).
      let tx = vpx - nx * vn, ty = vpy, tz = vpz - nz * vn;
      const tl = Math.hypot(tx, ty, tz);
      if (tl > 1e-4) {
        tx /= tl; ty /= tl; tz /= tl;
        const kT = this._invMassAlong(rx, ry, rz, tx, ty, tz);
        const jt = Math.min(tl / kT, 0.35 * jn);
        this._applyImpulse(rx, ry, rz, -tx * jt, -ty * jt, -tz * jt);
      }
      const strength = clamp((-vn - 1.0) / 14, 0, 1);
      if (strength > 0.02) { this.impact.strength = strength; this.impact.time = this.time; }
    }
  }

  /** Body corners vs terrain: never fall through the world, slide on the roof when upside down. */
  _collideGround(wheels) {
    const m = this._m, p = this.position, v = this.velocity, av = this.angularVelocity;
    const uy = m[4];
    // Only needed when tilted, bottoming out, or airborne wheels.
    let need = uy < 0.9;
    for (let i = 0; i < 4 && !need; i++) { const w = wheels[i]; if (!w.contact || w._o > w._bump - 0.01) need = true; }
    if (!need) return;
    const s = this._s;
    const nCorners = uy < 0.5 ? this.corners.length : 4; // roof points only matter when well tilted
    let pushX = 0, pushY = 0, pushZ = 0, nPush = 0;
    for (let c = 0; c < nCorners; c++) {
      const k = this.corners[c];
      const rx = m[0] * k[0] + m[3] * k[1] + m[6] * k[2];
      const ry = m[1] * k[0] + m[4] * k[1] + m[7] * k[2];
      const rz = m[2] * k[0] + m[5] * k[1] + m[8] * k[2];
      this._sample(p.x + rx, p.z + rz);
      const pen = (s.height - (p.y + ry)) * s.normal.y;
      if (!(pen > 0)) continue;
      const nx = s.normal.x, ny = s.normal.y, nz = s.normal.z;
      pushX += nx * pen; pushY += ny * pen; pushZ += nz * pen; nPush++;
      const vpx = v.x + (av.y * rz - av.z * ry);
      const vpy = v.y + (av.z * rx - av.x * rz);
      const vpz = v.z + (av.x * ry - av.y * rx);
      const vn = vpx * nx + vpy * ny + vpz * nz;
      if (vn >= 0) continue;
      const kN = this._invMassAlong(rx, ry, rz, nx, ny, nz);
      const jn = -(1 + 0.1) * vn / kN;
      this._applyImpulse(rx, ry, rz, nx * jn, ny * jn, nz * jn);
      let tx = vpx - nx * vn, ty = vpy - ny * vn, tz = vpz - nz * vn;
      const tl = Math.hypot(tx, ty, tz);
      if (tl > 1e-4) {
        tx /= tl; ty /= tl; tz /= tl;
        const kT = this._invMassAlong(rx, ry, rz, tx, ty, tz);
        const jt = Math.min(tl / kT, 0.5 * jn);
        this._applyImpulse(rx, ry, rz, -tx * jt, -ty * jt, -tz * jt);
      }
      const strength = clamp((-vn - 2) / 12, 0, 1);
      if (strength > 0.05) { this.impact.strength = strength; this.impact.time = this.time; }
    }
    if (nPush > 0) {
      const k = 0.6 / nPush;
      p.x += pushX * k; p.y += pushY * k; p.z += pushZ * k;
    }
  }

  /** NaN / explosion guard. Keeps a recent safe pose and restores it if the state becomes invalid. */
  _guard(dt) {
    const p = this.position, v = this.velocity, av = this.angularVelocity, q = this.quaternion;
    const ok = Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + av.x + av.y + av.z + q.x + q.y + q.z + q.w + this.rpm);
    if (!ok) {
      const heading = this._headingOf(this._safeQuat);
      _probe.copy(this._safePos);
      _probe.y = this._sample(_probe.x, _probe.z).height;
      this.reset(_probe, heading);
      return;
    }
    // Clamp absurd values (explosion guard).
    const sp = v.length();
    if (sp > 120) v.multiplyScalar(120 / sp);
    const w = av.length();
    if (w > 25) av.multiplyScalar(25 / w);
    for (let i = 0; i < 4; i++) {
      const wh = this.wheels[i];
      if (!Number.isFinite(wh.angularVelocity)) wh.angularVelocity = 0;
      else wh.angularVelocity = clamp(wh.angularVelocity, -500, 500);
    }
    // Never end up below the terrain at the CoM.
    this._sample(p.x, p.z);
    if (p.y < this._s.height - 0.2) { p.y = this._s.height + 0.3; if (v.y < 0) v.y = 0; }
    // Remember a safe pose (upright, with some wheel contact).
    this._safeTimer += dt;
    if (this._safeTimer > 0.5 && this._m[4] > 0.7) {
      this._safeTimer = 0;
      this._safePos.copy(p);
      this._safeQuat.copy(q);
    }
  }

  _headingOf(q) {
    // Forward = -Z rotated; heading 0 = facing -Z, positive = turning left (about +Y).
    _vTmp.set(0, 0, -1).applyQuaternion(q);
    return Math.atan2(-_vTmp.x, -_vTmp.z);
  }
}
