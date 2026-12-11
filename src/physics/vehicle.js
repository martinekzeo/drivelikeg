// Vehicle physics for DRIVE LIKE G (agent PHYS).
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
//   * driver aids for keyboard drifting: counter-steer assist (only beyond a few degrees of slide) + yaw damping
//     while a slide grows; highway aids: speed-sensitive lock sized to ~80 % of the grip, stiffer rear tyres
//     (linear-range understeer), ESC-like yaw-rate tracking above ~100 km/h (no tank-slappers), straight-line
//     traction aid up to ~160 km/h, highway traction control above ~120 km/h (combined slip capped, so 500-1100 kW
//     pull cleanly through every gear without power oversteer), slip-angle steering margin shrinking above 250 km/h
//     (calm keyboard lane changes at 350-450 km/h) (TUNING)
//   * suspension ground rate = min(local plane slope × speed, finite difference of the sampled height): exact on
//     smooth roads, no aliasing kicks from expansion joints / kerbs shorter than one step at 400 km/h
//   * horizontal collisions via world.collide() (3 circles along the body, swept in sub-steps so nothing tunnels at
//     450 km/h), resolved against kinematic obstacles with RELATIVE velocity (traffic, other players, walls), with
//     Coulomb friction (wall scrapes slow you, do not stop you); body-ground contact (box corners)
//   * multi-level ground: every world.sample() passes the probe's world y as yHint (bridges / tunnels / interchanges)
//   * setSpec(spec): live swap of a tuned spec (garage) without touching the pose
//   * reset(position, heading, speed): rolling start (velocity, wheel spin, cruise gear + rpm, aero-loaded suspension)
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
  counterSteerDead: [0.04, 0.12], // rad: counter-steer assist fades in over this |β| range (none in normal cornering)
  yawTrack: 3.0,         // 1/s high-speed yaw-rate tracking gain (stability assist), 0 = off
  yawTrackSpeed: [22, 40], // m/s: the assist fades in over this speed range
  yawTrackGrip: 0.85,    // demanded yaw rate is clamped to this fraction of the grip limit
  abs: true,             // foot brake limited to what the tyre can take (no lock-up on keyboard)
  rollCentre: 0.15,      // 0 = tyre forces at the contact patch (max body roll), 1 = at CoM height (no roll moment)
  steerRate: 3.2,        // rad/s, max speed of the steering rack at the wheels
  ackermann: 0.5,        // 0 = parallel steer, 1 = full Ackermann
  steerRefSpeed: 20,     // m/s (~72 km/h) at which steering lock = maxAngle × steering.highSpeedFactor
  steerSlipMargin: 0.2,  // high-speed lock floor: geometric angle for steerGripUse × grip + this × peakSlipAngle
  steerMarginSpeed: 70,  // m/s (~250 km/h): above this the slip-angle margin shrinks ∝ 1/v (min 0.6×) – calm 350-450 km/h lane changes
  rearSlipStiff: 0.8,    // rear peak slip angle = front × this (stiffer rear = stable linear-range understeer)
  rearGrip: 1.0,         // rear tyre grip multiplier (wider rear tyres)
  steerGripUse: 0.8,     // fraction of the tyre grip a full keyboard lock asks for at high speed
  driveEfficiency: 0.88, // gearbox + diff losses
  launchMaxSpeed: 45,    // m/s: launch control / straight-line traction aid active below this (not while steering)
  tcSpeed: 33,           // m/s (~120 km/h): above this a highway traction control is always on (also while steering)
  tcRho: 0.95,           // ... it keeps the driven tyres' COMBINED slip below this × peak (lateral grip stays, no
                         //     power oversteer / wheelspin-hunting gearbox with 700+ kW at 200 km/h); 0 = off
};

// Low-speed tyre stabilisation.
const V_LONG_MIN = 2.5;  // m/s, minimum denominator for slip ratio (linear "viscous" behaviour below this)
const V_LAT_MIN = 2.0;   // m/s, minimum denominator for slip angle
const STICK_SPEED = 0.3; // m/s, below this a brake-locked wheel grabs a static anchor (holds on slopes, no creep)
const STICK_K = 60;      // anchor stiffness per Newton of load (N/m per N)
const STICK_ZETA = 0.8;  // anchor damping ratio
const WHEEL_MASS = 22;   // kg, used for the default wheel inertia
const REVERSE_MAX_SPEED = 9; // m/s (~32 km/h)
const LOOSE_GRIP = 0.9;      // surface grip below this = loose (grass, dirt, sand)
const SWEEP_STEP = 0.32;     // m, max horizontal travel between two obstacle tests (anti-tunnelling)
const SWEEP_MAX = 8;         // max sub-steps per physics step
// Obstacle contact response per kind: restitution, Coulomb friction.
const E_STATIC = 0.12, MU_STATIC = 0.22;
const E_DYNAMIC = 0.22, MU_DYNAMIC = 0.3;
const CT_STRIDE = 11;        // floats per stored obstacle contact

// Small scratch objects (module level, never reallocated).
const _probe = new THREE.Vector3();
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
    // impact: strength 0..1 (scaled by the relative normal speed), time = this.time of the hit;
    // extras: speed (relative normal speed, m/s), kind ('static'|'traffic'|'player'|'ground').
    this.impact = { strength: 0, time: -1, speed: 0, kind: 'static' };

    // ---- extra read-only state (beyond contract, handy for HUD/audio/debug) ----
    this.time = 0;          // accumulated sim time (s)
    this.shifting = false;  // true while the clutch is out for a gear change
    this.limiter = false;   // true while the rev limiter cuts
    this.slipAngleBody = 0; // rad, body slip angle (drift angle), + = velocity to the right of the nose
    this.lateralG = 0;      // lateral acceleration in g (smoothed)
    this.contactKind = null; // kind of the obstacle touched this step (null = none)

    // Wheels: objects are created once (other modules may keep references), constants filled by _derive().
    this.wheels = [];
    for (let i = 0; i < 4; i++) {
      this.wheels.push({
        // contract fields
        anchor: new THREE.Vector3(),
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
        // internal constants (see _derive)
        _front: i < 2, _axle: i < 2 ? 0 : 1, _side: i % 2 === 0 ? -1 : 1,
        _k: 0, _c: 0, _arb: 0, _x0: 0, _droop: 0, _bump: 0, _staticLoad: 0, _radius: 0.3, _inertia: 1,
        _driveShare: 0, _brakeShare: 0,
        // internal per-step state
        _fs: 0,             // suspension force this step (before clamping)
        _o: 0,              // raw (unclamped) compression offset
        _wx: 0, _wy: 0, _wz: 0, // world wheel centre at rest compression
        _grip: 1, _rolling: 0.015,
        _anchored: false, _ancX: 0, _ancY: 0, _ancZ: 0,
        _hPrev: 0, _hValid: false, // ground height under the hub last step (suspension ground rate)
        _driveT: 0,
      });
    }

    // Gearbox / engine state.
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
    // Obstacle hit out-object, reused (contract: normal, depth, velocity, kind).
    this._hit = { normal: new THREE.Vector3(), depth: 0, velocity: new THREE.Vector3(), kind: 'static' };
    this._ct = new Float64Array(3 * CT_STRIDE); // contacts of one pass (see _contactPass)
    this._ctKind = ['static', 'static', 'static'];

    // Safe pose for NaN recovery.
    this._safePos = new THREE.Vector3();
    this._safeQuat = new THREE.Quaternion();
    this._safeTimer = 0;

    this._derive(spec);
  }

  /** (Re)compute every spec-derived constant. Keeps the dynamic state (pose, velocities, wheel spin, gear). */
  _derive(spec) {
    this.spec = spec;
    const d = spec.dims;
    const m = spec.mass;
    const sus = spec.suspension;
    const tires = spec.tires;
    this.invMass = 1 / m;
    // Box inertia tensor (body axes): X = pitch, Y = yaw, Z = roll.
    const s = spec.inertiaScale || 1;
    const L = d.length, W = d.width, H = d.height;
    this.inertia = [m / 12 * (H * H + L * L) * s, m / 12 * (W * W + L * L) * s, m / 12 * (W * W + H * H) * s];
    this.invInertia = [1 / this.inertia[0], 1 / this.inertia[1], 1 / this.inertia[2]];

    // Ride height (garage tune, physics side): the body sits `rideHeight` closer/further from the wheels.
    // Wheel anchors (cgHeight) are untouched so visuals stay consistent; the lower CoM is modelled by applying the
    // tyre forces that much higher (less load transfer), and the body box moves with the ride height (bottoming).
    const rh = sus.rideHeight || 0;
    this.rideHeight = rh;

    // Body box (for collisions / ground contact). Body assumed centred between the axles.
    const anchors = wheelAnchors(spec);
    this.bodyCz = (anchors[0].z + anchors[2].z) / 2;
    this.bodyBottom = d.groundClearance + rh - d.cgHeight;
    this.bodyTop = d.height + rh - d.cgHeight;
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
    // Limited-slip differential (per axle): locking torque = preload + ramp * |axle torque|.
    const defLsd = drive === 'FWD' ? [0.15, 0] : drive === 'RWD' ? [0, 0.6] : [0.25, 0.45];
    this.lsdRamp = tires.lsd ? tires.lsd : defLsd;
    this.lsdPreload = drive === 'FWD' ? [30, 0] : drive === 'RWD' ? [0, 120] : [60, 100];

    // ---- wheels ----
    const wheelI = tires.wheelInertia || 0.5 * WHEEL_MASS * d.wheelRadius * d.wheelRadius * 1.2;
    const travel = sus.travel;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const a = anchors[i];
      const ax = w._axle;
      const k = sus.stiffness[ax];
      const staticLoad = m * GRAVITY * (w._front ? d.frontWeight : 1 - d.frontWeight) / 2;
      const x0 = staticLoad / k; // static spring compression (anchor = wheel centre at this compression)
      w.anchor.copy(a);
      w._side = a.x < 0 ? -1 : 1;
      w._k = k;
      w._c = sus.damping[ax];
      w._arb = sus.antiRoll[ax];
      w._x0 = x0;
      w._droop = Math.min(travel * 0.45, x0 + 0.02);
      w._bump = travel * 0.55;
      w._staticLoad = staticLoad;
      w._radius = d.wheelRadius;
      w._inertia = wheelI;
      w._driveShare = this.axleSplit[ax] * 0.5;
      w._brakeShare = w._front ? spec.brakes.bias : 1 - spec.brakes.bias;
    }
    this.nGears = spec.gearbox.ratios.length - 1;
    if (this.gear > this.nGears) this.gear = this.nGears;
  }

  // ------------------------------------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------------------------------------

  /**
   * Place the car on the ground at `position` (a ground point) facing `heading`.
   * `speed` (m/s, optional, forward; rolling start): velocity along the heading, wheels spinning at road speed (zero
   * slip → no skid marks), the gear a driver would cruise in (auto and manual) with the matching rpm and the clutch
   * engaged, suspension at its static equilibrium including the downforce at that speed (no first-frame jolt).
   */
  reset(position, heading, speed = 0) {
    const spec = this.spec, d = spec.dims;
    speed = Number.isFinite(+speed) ? Math.max(0, +speed) : 0;
    const s = this._sample(position.x, position.z, Number.isFinite(position.y) ? position.y + 0.5 : Infinity);
    const n = s.normal;
    // Downforce sink per axle at this speed (static equilibrium: spring force = weight share + downforce share).
    const df = 0.5 * AIR_DENSITY * (spec.aero.downforce || 0) * speed * speed;
    const bal = spec.aero.balance ?? d.frontWeight;
    const sinkF = df * bal / 2 / spec.suspension.stiffness[0];
    const sinkR = df * (1 - bal) / 2 / spec.suspension.stiffness[1];
    const zf = this.wheels[0].anchor.z, zr = this.wheels[2].anchor.z;
    const sinkCoM = sinkR + (sinkF - sinkR) * zr / (zr - zf);
    // Orientation: heading about world Y, pitched by the downforce balance, then tilted to the ground normal.
    this.quaternion.setFromAxisAngle(_up, heading || 0);
    _qTmp.setFromUnitVectors(_up, _vTmp.set(n.x, n.y, n.z).normalize());
    this.quaternion.premultiply(_qTmp);
    const ground = Number.isFinite(s.height) ? s.height : position.y;
    // CoM sits cgHeight above the ground along the normal (suspension at static compression).
    this.position.set(position.x, ground, position.z).addScaledVector(_vTmp, d.cgHeight + (speed > 0 ? -sinkCoM : 0.01));
    // Velocity along the road (forward projected on the ground plane, before the aero pitch is added).
    _vTmp.set(0, 0, -1).applyQuaternion(this.quaternion);
    this.velocity.copy(_vTmp).multiplyScalar(speed);
    if (sinkF !== sinkR) this.quaternion.multiply(_qTmp.setFromAxisAngle(_vTmp.set(1, 0, 0), -(sinkF - sinkR) / (zr - zf)));
    this.angularVelocity.set(0, 0, 0);
    this.speed = speed;
    this.throttle = 0; this.brake = 0; this.steerAngle = 0;
    this._shiftTimer = 0; this._shiftCooldown = 0; this._reverseHold = 0;
    this._limiterTimer = 0;
    this.shifting = false; this.limiter = false; this.slipAngleBody = 0; this.lateralG = 0;
    for (const w of this.wheels) {
      const sink = w._front ? sinkF : sinkR;
      w.offset = speed > 0 ? sink : 0; w.angularVelocity = speed / w._radius; w.steer = 0;
      w.load = w._staticLoad + sink * w._k; w.slipRatio = 0; w.slipAngle = 0;
      w.skid = 0; w._anchored = false; w._o = w.offset; w._fs = w.load; w.contact = true; w._hValid = false;
    }
    if (speed > 0.5) {
      // Cruise gear: the highest gear that keeps the engine above ~1/3 of its range (no lugging, no kick-down at
      // part throttle; full throttle at GO kicks down like a real auto). Same choice for the manual gearbox.
      const eng = spec.engine;
      const minRpm = eng.idleRpm + (eng.redline - eng.idleRpm) * 0.32;
      let g = this.nGears;
      while (g > 1 && speed / d.wheelRadius * this._gearRatio(g) * RPM_PER_RADS < minRpm) g--;
      while (g < this.nGears && speed / d.wheelRadius * this._gearRatio(g) * RPM_PER_RADS > eng.redline * 0.97) g++;
      this.gear = g;
      this.rpm = clamp(speed / d.wheelRadius * this._gearRatio(g) * RPM_PER_RADS, eng.idleRpm, eng.maxRpm);
      this._clutchLocked = true;
      this._shiftCooldown = 0.3;
    } else {
      this.gear = 1;
      this.rpm = spec.engine.idleRpm;
      this._clutchLocked = false;
    }
    this._safePos.copy(this.position);
    this._safeQuat.copy(this.quaternion);
    this._safeTimer = 0;
  }

  /**
   * Swap the spec live (garage tune while driving / in the showroom) without resetting pose or velocities.
   * Recomputes every derived constant; keeps the gear if it still exists.
   */
  setSpec(spec) {
    if (!spec || spec === this.spec) return;
    this._derive(spec);
    this._clutchLocked = false;
    for (const w of this.wheels) w._anchored = false;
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
      // beyond, but never below the geometric angle for a steerGripUse × grip corner plus a little slip angle
      // (so full keyboard lock at 250 km/h asks for ~80 % of the grip: a quick, clean lane change, not a spin).
      const vr = vAbs / TUNING.steerRefSpeed;
      const geo = d.wheelbase * TUNING.steerGripUse * spec.tires.grip * GRAVITY / Math.max(vAbs * vAbs, 1);
      const lock = Math.min(st.maxAngle, Math.max(st.maxAngle / (1 + (1 / st.highSpeedFactor - 1) * vr * vr),
        geo + spec.tires.peakSlipAngle * TUNING.steerSlipMargin * clamp(TUNING.steerMarginSpeed / Math.max(vAbs, 1), 0.6, 1)));
      let target = steerIn * lock;
      if (vFwd > 3) {
        // Counter-steer assist: point the front wheels a bit toward the direction of travel.
        target += TUNING.counterSteer * beta * smoothstep(3, 8, vFwd) *
          smoothstep(TUNING.counterSteerDead[0], TUNING.counterSteerDead[1], Math.abs(beta));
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
      this._sample(wx, wz, wy); // ray origin = hub at rest compression (multi-level: bridges / tunnels)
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
        // Compression velocity = hub vertical velocity minus the ground's vertical rate under the hub. The ground rate
        // of the local plane (slope × speed) is exact on smooth roads but aliases on features shorter than one step
        // (an expansion joint at 400 km/h = 0.9 m/step: one sample on its flank → a 10+ m/s damper kick → airborne);
        // the finite difference of the sampled height is what the hub really has to follow → take the smaller one
        // (equal on smooth slopes; a level switch in the sampled height cannot spike it either).
        const pvx = v.x + (av.y * oz - av.z * oy);
        const pvy = v.y + (av.z * ox - av.x * oz);
        const pvz = v.z + (av.x * oy - av.y * ox);
        let dh = -(pvx * nx + pvz * nz) / ny;
        if (w._hValid) {
          const dhF = (s.height - w._hPrev) / dt;
          if (Math.abs(dhF) < Math.abs(dh)) dh = dhF;
        }
        const compVel = -(pvy - dh) * ny / un;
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
      w._hPrev = s.height; w._hValid = true;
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
    // 0/undefined = off; 1.0 = clean launch, ~1.5 = smoky). Active in straight-line pulls below ~160 km/h; holding
    // the brake together with the throttle disables it → burnout. Implemented as a velocity-level clamp on the
    // driven wheels' spin (in the tyre loop below): exact and unconditionally stable.
    // Above TUNING.tcSpeed a highway traction control (same clamp, on the combined slip) is always on.
    const lc = eng.launchSlip || 0;
    const tcBase = lc > 0 && thr > 0.05 && this.gear !== 0 && !disengaged && brk < 0.05;
    const lcActive = tcBase && vAbs < TUNING.launchMaxSpeed && Math.abs(steerIn) < 0.25;
    const tcActive = tcBase && TUNING.tcRho > 0 && vAbs > TUNING.tcSpeed;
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
    // Tyre forces act this far above the contact patch (roll-centre lift; a lowered car = lower CoM = higher lift).
    const rcLift = TUNING.rollCentre * d.cgHeight - this.rideHeight;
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
      // offroad > 0: rally tyres (lose less on loose ground, a bit less on tarmac); offroad < 0: semi-slicks
      // (lose MORE on loose ground). Sealed surfaces (asphalt, concrete, curbs) have grip >= LOOSE_GRIP.
      const loose = w._grip < LOOSE_GRIP;
      const surf = loose ? w._grip + (1 - w._grip) * offroad : w._grip;
      const asphaltPenalty = loose ? 1 : 1 - (offroad > 0 ? offroad : 0) * 0.12;
      const N = w.load;
      const mu = tires.grip * surf * asphaltPenalty * clamp(1 + loadSens * (1 - N / refLoad), 0.7, 1.25) *
        (w._front ? 1 : TUNING.rearGrip);
      const Dx = mu * N * lonScale;
      const Dy = mu * N * latScale;

      const vden = Math.max(Math.abs(vL), V_LONG_MIN);
      const alpha = Math.atan2(vLat, Math.max(Math.abs(vL), V_LAT_MIN));
      const sy = alpha / (w._front ? peakSA : peakSA * TUNING.rearSlipStiff);

      // ABS: the foot brake may not exceed what the tyre can transmit given the current lateral slip.
      if (TUNING.abs && Tfoot > 0 && vAbs > 3) {
        const latUse = Math.min(1, Math.abs(sy));
        const cap = Dx * rad * Math.sqrt(Math.max(0.15, 1 - latUse * latUse)) * 0.97;
        if (Tfoot > cap) Tfoot = cap;
      }
      // Rolling resistance as a resisting wheel torque (cannot push the car backwards → no creep).
      const rollC = w._rolling * (loose ? 1 - 0.4 * offroad : 1);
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
      if ((lcActive || tcActive) && w._driveShare > 0) {
        // Launch control: excess torque is absorbed by the (slipping) clutch, the wheel spins at most at lc × peak.
        // Highway TC: longitudinal slip limited so that the combined slip stays <= tcRho (keeps the lateral grip).
        let sxLim = lcActive ? lc : 1e9;
        if (tcActive) sxLim = Math.min(sxLim, Math.sqrt(Math.max(0.04, TUNING.tcRho * TUNING.tcRho - sy * sy)));
        const lim = sxLim * peakSR * vden;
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
      // High-speed stability (ESC-like): above ~100 km/h the yaw rate is pulled toward the steering's kinematic
      // yaw rate (clamped below the grip limit). Kills yaw overshoot / tank-slappers after quick keyboard lane
      // changes and keeps the car straight at 300 km/h. Off while sliding (|β| large) or on the handbrake.
      if (TUNING.yawTrack > 0 && vFwd > TUNING.yawTrackSpeed[0] && hb < 0.3) {
        const fade = smoothstep(TUNING.yawTrackSpeed[0], TUNING.yawTrackSpeed[1], vFwd) *
          (1 - smoothstep(0.1, 0.25, Math.abs(beta)));
        if (fade > 0) {
          const rMax = TUNING.yawTrackGrip * tires.grip * GRAVITY / vFwd;
          const rDes = clamp(-vFwd * Math.tan(delta) / d.wheelbase, -rMax, rMax);
          const k = TUNING.yawTrack * this.inertia[1] * fade * (yawRate - rDes);
          T[0] -= k * ux; T[1] -= k * uy; T[2] -= k * uz;
        }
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
    this._collideGround(wheels);

    // =================================================================================================
    // 7) Integrate positions.
    // =================================================================================================
    const p0x = p.x, p0y = p.y, p0z = p.z;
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

    // Obstacles (walls, traffic, other players): swept from the old to the new position.
    this._collideObstacles(p0x, p0y, p0z, dt);

    // ---- gearbox logic (auto) ----
    if (this.autoShift) this._autoGearbox(thr);

    // ---- sanity ----
    this._guard(dt);
  }

  // ------------------------------------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------------------------------------

  /** world.sample into the reused out-object, tolerant of worlds that return their own object or omit fields. */
  _sample(x, z, yHint) {
    const s = this._s;
    const r = this.world.sample(x, z, s, yHint === undefined ? Infinity : yHint);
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
    const downRpm = eng.idleRpm + span * (0.22 + 0.3 * thr);
    if (this.gear < this.nGears && this.rpm > upRpm && rpmGround > upRpm * 0.75) {
      // The next gear must land clear of the kick-down point at the ROAD speed (launch slip / TC wheelspin makes
      // the engine rpm read high – shifting on it alone hunts 2-3-2 on wide-ratio boxes).
      const rpmNext = rpmGround * this._gearRatio(this.gear + 1) / this._gearRatio(this.gear);
      if (rpmNext > eng.idleRpm * 1.05 && (rpmNext > downRpm * 1.04 || rpmGround > eng.maxRpm * 0.985)) {
        this._startShift(this.gear + 1); return;
      }
    }
    if (this.gear > 1) {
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

  /**
   * Obstacles via world.collide: 3 circles along the body, swept from the previous CoM position (p0) to the new one
   * in steps of <= SWEEP_STEP (450 km/h = 1.04 m per 120 Hz step → 4 sub-tests), so thin walls and car corners
   * cannot be skipped. At the first touching sub-position the car is placed there, the contacts are resolved and the
   * rest of the step's motion is replayed with the post-impact velocity (a wall scrape keeps sliding along the wall).
   */
  _collideObstacles(p0x, p0y, p0z, dt) {
    this.contactKind = null;
    if (!this.world.collide) return;
    const p = this.position, v = this.velocity;
    const dx = p.x - p0x, dy = p.y - p0y, dz = p.z - p0z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    const n = dist > SWEEP_STEP ? Math.min(SWEEP_MAX, Math.ceil(dist / SWEEP_STEP)) : 1;
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      if (k < n) p.set(p0x + dx * t, p0y + dy * t, p0z + dz * t);
      else p.set(p0x + dx, p0y + dy, p0z + dz);
      if (this._contactPass()) {
        if (k < n) {
          const rem = (1 - t) * dt;
          p.x += v.x * rem; p.y += v.y * rem; p.z += v.z * rem;
          this._contactPass();
        }
        return;
      }
    }
  }

  /**
   * One contact pass of the 3 body circles at the current position. Returns true if anything was touched.
   * Positions: one combined push-out. Velocities: the touching circles are solved together (a few projected
   * Gauss-Seidel iterations on accumulated normal impulses), so a car leaning on our whole flank pushes us sideways
   * without a fake yaw spike, while a hit on one corner still spins us. Then Coulomb friction per contact.
   */
  _contactPass() {
    const world = this.world, hit = this._hit, C = this._ct, kinds = this._ctKind;
    const m = this._m, p = this.position, v = this.velocity, av = this.angularVelocity;
    const r = this.colRadius;
    let n = 0;
    for (let c = 0; c < 3; c++) {
      const z = this.colZ[c];
      _probe.set(p.x + m[6] * z, p.y + m[7] * z, p.z + m[8] * z);
      hit.velocity.set(0, 0, 0); hit.kind = 'static'; // defaults for worlds that do not fill them
      const h = world.collide(_probe, r, hit);
      if (!h) continue;
      let nx = h.normal.x, nz = h.normal.z;
      const nl = Math.sqrt(nx * nx + nz * nz);
      if (!(nl > 1e-6) || !(h.depth > 0)) continue;
      nx /= nl; nz /= nl;
      const kind = h.kind || 'static';
      const ov = h.velocity;
      // Contact point on the circle rim, at CoM height (horizontal impulses → pure yaw, no roll kick).
      const rx = m[6] * z - nx * r, rz = m[8] * z - nz * r;
      const o = n * CT_STRIDE;
      C[o] = nx; C[o + 1] = nz; C[o + 2] = rx; C[o + 3] = rz;
      C[o + 4] = ov ? +ov.x || 0 : 0; C[o + 5] = ov ? +ov.y || 0 : 0; C[o + 6] = ov ? +ov.z || 0 : 0;
      C[o + 7] = this._invMassAlong(rx, 0, rz, nx, 0, nz);
      C[o + 8] = this._relNormalVel(o);   // initial relative normal velocity
      C[o + 9] = 0;                       // accumulated normal impulse
      C[o + 10] = h.depth < r ? h.depth : r; // clamped: a deep overlap is resolved over a few steps, never through
      kinds[n] = kind;
      n++;
    }
    if (n === 0) return false;
    this.contactKind = kinds[0];
    // Push out (all circles were tested at the same pose; overlapping corrections are not applied twice).
    {
      let px = 0, pz = 0;
      for (let i = 0; i < n; i++) {
        const o = i * CT_STRIDE;
        const rem = C[o + 10] - (px * C[o] + pz * C[o + 1]);
        if (rem > 0) { px += C[o] * rem; pz += C[o + 1] * rem; }
      }
      p.x += px; p.z += pz;
    }
    // Normal impulses (target: separating at e × the approach speed; kinematic obstacle = infinite mass).
    for (let it = 0; it < (n > 1 ? 4 : 1); it++) {
      for (let i = 0; i < n; i++) {
        const o = i * CT_STRIDE;
        const vn0 = C[o + 8];
        const e = vn0 < -1.5 ? (kinds[i] !== 'static' ? E_DYNAMIC : E_STATIC) : 0; // no bounce for slow contacts
        const target = vn0 < 0 ? -e * vn0 : 0;
        const vn = this._relNormalVel(o);
        const jOld = C[o + 9];
        const jNew = Math.max(0, jOld + (target - vn) / C[o + 7]);
        const dj = jNew - jOld;
        if (dj !== 0) {
          C[o + 9] = jNew;
          this._applyImpulse(C[o + 2], 0, C[o + 3], C[o] * dj, 0, C[o + 1] * dj);
        }
      }
    }
    // Coulomb friction against the relative sliding velocity (scrapes drag you toward the obstacle's speed).
    for (let i = 0; i < n; i++) {
      const o = i * CT_STRIDE;
      const jn = C[o + 9];
      if (jn > 0) {
        const nx = C[o], nz = C[o + 1], rx = C[o + 2], rz = C[o + 3];
        const vpx = v.x + av.y * rz - C[o + 4];
        const vpy = v.y + (av.z * rx - av.x * rz) - C[o + 5];
        const vpz = v.z - av.y * rx - C[o + 6];
        const vn = vpx * nx + vpz * nz;
        let tx = vpx - nx * vn, ty = vpy, tz = vpz - nz * vn;
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (tl > 1e-4) {
          tx /= tl; ty /= tl; tz /= tl;
          const kT = this._invMassAlong(rx, 0, rz, tx, ty, tz);
          const mu = kinds[i] !== 'static' ? MU_DYNAMIC : MU_STATIC;
          const jt = Math.min(tl / kT, mu * jn);
          this._applyImpulse(rx, 0, rz, -tx * jt, -ty * jt, -tz * jt);
        }
      }
      if (C[o + 8] < 0) this._registerImpact(-C[o + 8], kinds[i]);
    }
    return true;
  }

  /** Relative normal velocity (contact point vs obstacle) of stored contact at offset o. */
  _relNormalVel(o) {
    const C = this._ct, v = this.velocity, av = this.angularVelocity;
    const rx = C[o + 2], rz = C[o + 3];
    return (v.x + av.y * rz - C[o + 4]) * C[o] + (v.z - av.y * rx - C[o + 6]) * C[o + 1];
  }

  /**
   * Impact event for audio/fx/camera shake: strength 0..1 from the relative normal speed (≈ 0.8 at 50 km/h head-on
   * into a wall, 1 from ~65 km/h). Rate-limited so a long scrape or a resting contact does not spam hits.
   */
  _registerImpact(normalSpeed, kind) {
    const strength = clamp((normalSpeed - 1.5) / 16, 0, 1);
    if (strength < 0.03) return;
    const imp = this.impact;
    const cur = this.time - imp.time < 0.3 ? imp.strength : 0;
    if (strength > cur * 1.25 + 0.03) {
      imp.strength = strength; imp.time = this.time; imp.speed = normalSpeed; imp.kind = kind;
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
      this._sample(p.x + rx, p.z + rz, p.y + ry + 0.3);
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
      if (-vn > 3.5) this._registerImpact(-vn - 2, 'ground');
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
      _probe.y = this._sample(_probe.x, _probe.z, _probe.y).height;
      this.reset(_probe, heading);
      return;
    }
    // Clamp absurd values (explosion guard).
    const sp = v.length();
    if (sp > 170) v.multiplyScalar(170 / sp); // ~610 km/h (cars top out at ~450)
    const w = av.length();
    if (w > 25) av.multiplyScalar(25 / w);
    for (let i = 0; i < 4; i++) {
      const wh = this.wheels[i];
      if (!Number.isFinite(wh.angularVelocity)) wh.angularVelocity = 0;
      else wh.angularVelocity = clamp(wh.angularVelocity, -900, 900);
    }
    // Never end up below the terrain at the CoM.
    this._sample(p.x, p.z, p.y);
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
