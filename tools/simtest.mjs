// Headless vehicle-physics test bench (agent PHYS).  `npm run simtest`
//
// Uses fake worlds (flat asphalt, 10% slope, grass, a wall) and reports per car:
// 0-100 km/h, vmax (60 s full throttle), 100-0 braking distance, steady-state lateral g at 80 km/h,
// stability checks (idle drift on flat, handbrake hold on 10% slope, drop test), handbrake-turn yaw,
// wall impact at 50 km/h, grass acceleration/grip and per-step CPU cost.
// v2 (highway): keyboard lane change at 250 km/h through the real Input class, yaw kick at top speed, braking from
// 300 km/h, rear-end into a 100 km/h truck, side swipe, 250 km/h wall scrape, 330 km/h thin wall, bridge / ramp
// multi-level ground, tuning (carStats vs measured, stage 3, setSpec), Input chat/Tab/H/T/L.
// v3 (400 km/h): lane change 3.6 m at 350/400 km/h, yaw kick at the tuned top speed, braking from 400, crest +
// expansion joints at 400, rear-end at a 300 km/h closing speed, thin wall at 450, rolling start (reset with speed).

import * as THREE from 'three';
import { CARS } from '../src/data/cars.js';
import { Vehicle } from '../src/physics/vehicle.js';
import { Input } from '../src/core/input.js';
import { applyTune, defaultTune, carStats } from '../src/data/tuning.js';

const DT = 1 / 120;
const KMH = 1 / 3.6;

class FakeWorld {
  constructor({ slope = 0, surface = 'asphalt', grip = 1, rolling = 0.015, wallZ = null } = {}) {
    this.slope = slope; this.surface = surface; this.grip = grip; this.rolling = rolling; this.wallZ = wallZ;
    const l = Math.hypot(1, slope);
    this.n = new THREE.Vector3(0, 1 / l, slope / l); // h = slope * (-z): uphill toward -Z
  }
  sample(x, z, out) {
    out.height = this.slope * -z;
    out.normal.copy(this.n);
    out.surface = this.surface; out.grip = this.grip; out.rolling = this.rolling;
    return out;
  }
  collide(p, r, out) {
    if (this.wallZ === null) return null;
    const pen = this.wallZ - (p.z - r); // obstacle occupies z < wallZ
    if (pen <= 0) return null;
    out.normal.set(0, 0, 1); out.depth = pen;
    return out;
  }
}

const ctl = { throttle: 0, brake: 0, steer: 0, handbrake: 0, clutch: 0 };
function setCtl(t = 0, b = 0, s = 0, h = 0) { ctl.throttle = t; ctl.brake = b; ctl.steer = s; ctl.handbrake = h; }

let failures = [];
function makeCar(spec, world, heading = 0, pos = new THREE.Vector3()) {
  const v = new Vehicle(spec, world);
  v.reset(pos, heading);
  return v;
}
function finite(v) {
  const p = v.position, q = v.velocity;
  return Number.isFinite(p.x + p.y + p.z + q.x + q.y + q.z + v.angularVelocity.x + v.angularVelocity.y + v.angularVelocity.z);
}
function stepN(v, n, fn) {
  for (let i = 0; i < n; i++) {
    if (fn) fn(i * DT);
    v.step(DT, ctl);
    if (!finite(v)) { failures.push(`${v.spec.id}: NaN`); return false; }
  }
  return true;
}
function yawOf(v) {
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(v.quaternion);
  return Math.atan2(-f.x, -f.z);
}
function wrap(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }
function cruise(v, target) {
  const err = target - v.speed;
  return [Math.min(1, Math.max(0, err * 0.5 + 0.35)), err < -1.5 ? Math.min(1, -err * 0.15) : 0];
}

function testCar(spec) {
  const r = { car: spec.id };
  const flat = new FakeWorld();

  // --- idle drift on flat ---
  {
    const v = makeCar(spec, flat);
    setCtl();
    stepN(v, 240);
    const p0 = v.position.clone();
    stepN(v, 1200);
    r.idleDriftCm = Math.hypot(v.position.x - p0.x, v.position.z - p0.z) * 100;
    r.restY = v.position.y;
  }

  // --- 0-100, vmax, burnout indicator ---
  {
    const v = makeCar(spec, flat);
    setCtl(); stepN(v, 120);
    setCtl(1);
    let t = 0, t100 = null, t200 = null, maxV = 0, maxRearSkid = 0, maxFrontSkid = 0;
    const gearsSeen = new Set();
    for (let i = 0; i < 120 * 60; i++) {
      v.step(DT, ctl); t += DT;
      if (!finite(v)) { failures.push(`${spec.id}: NaN accel`); break; }
      if (t100 === null && v.speed >= 100 * KMH) t100 = t;
      if (t200 === null && v.speed >= 200 * KMH) t200 = t;
      if (t < 2) { maxRearSkid = Math.max(maxRearSkid, v.wheels[2].skid); maxFrontSkid = Math.max(maxFrontSkid, v.wheels[0].skid); }
      maxV = Math.max(maxV, v.speed);
      gearsSeen.add(v.gear);
    }
    r.t100 = t100; r.t200 = t200; r.vmax = maxV / KMH; r.topGear = Math.max(...gearsSeen);
    r.launchSkid = `${maxFrontSkid.toFixed(2)}/${maxRearSkid.toFixed(2)}`;
  }

  // --- 100-0 braking ---
  {
    const v = makeCar(spec, flat);
    setCtl(); stepN(v, 60);
    setCtl(1);
    let n = 0;
    while (v.speed < 103 * KMH && n++ < 120 * 30) v.step(DT, ctl);
    setCtl(0.0, 0, 0, 0);
    while (v.speed > 100 * KMH && n++ < 120 * 40) v.step(DT, ctl);
    const z0 = v.position.clone();
    setCtl(0, 1);
    let t = 0;
    while (v.speed > 0.3 && t < 15) { v.step(DT, ctl); t += DT; if (!finite(v)) break; }
    r.brake100 = Math.hypot(v.position.x - z0.x, v.position.z - z0.z);
  }

  // --- steady-state lateral g at 80 km/h ---
  {
    let best = 0, bestSteer = 0, spun = false;
    for (const st of [0.15, 0.25, 0.35, 0.5, 0.7, 1.0]) {
      const v = makeCar(spec, flat);
      setCtl(); stepN(v, 60);
      let n = 0;
      while (v.speed < 80 * KMH && n++ < 120 * 30) { const [t, b] = cruise(v, 82 * KMH); setCtl(t, b); v.step(DT, ctl); }
      let acc = 0, cnt = 0, spd = 0, beta = 0;
      for (let i = 0; i < 120 * 6; i++) {
        const [t, b] = cruise(v, 80 * KMH);
        setCtl(t, b, st);
        v.step(DT, ctl);
        if (i > 120 * 4) {
          const up = new THREE.Vector3(0, 1, 0).applyQuaternion(v.quaternion);
          const yawRate = v.angularVelocity.dot(up);
          acc += Math.abs(yawRate * v.velocity.length()); cnt++; spd += v.speed;
          beta = Math.max(beta, Math.abs(v.slipAngleBody));
        }
      }
      acc /= cnt; spd /= cnt;
      if (beta > 0.35) spun = true;
      if (Math.abs(spd - 80 * KMH) < 8 * KMH && acc > best) { best = acc; bestSteer = st; }
    }
    r.latG = best / 9.81; r.latSteer = bestSteer; r.latSpun = spun;
  }

  // --- 10% slope: handbrake hold (uphill and downhill) ---
  {
    const slope = new FakeWorld({ slope: 0.1 });
    let worst = 0;
    for (const heading of [0, Math.PI, Math.PI / 2]) {
      const v = makeCar(spec, slope, heading);
      setCtl(0, 0, 0, 1); stepN(v, 120);
      const p0 = v.position.clone();
      stepN(v, 1200);
      worst = Math.max(worst, v.position.distanceTo(p0) * 100);
    }
    r.slopeHoldCm = worst;
    // Idle (no brakes) on the slope must roll (sanity: there is no magic glue)
    const v = makeCar(spec, slope, 0);
    setCtl(); stepN(v, 600);
    r.slopeRollsIdle = v.speed < -0.5;
  }

  // --- handbrake turn at 60 km/h ---
  {
    const run = (hb) => {
      const v = makeCar(spec, flat);
      setCtl(); stepN(v, 60);
      let n = 0;
      while (v.speed < 60 * KMH && n++ < 120 * 20) { const [t, b] = cruise(v, 62 * KMH); setCtl(t, b); v.step(DT, ctl); }
      const y0 = yawOf(v);
      let maxBeta = 0;
      setCtl(0, 0, 1, hb);
      stepN(v, 120 * 1.0, () => { maxBeta = Math.max(maxBeta, Math.abs(v.slipAngleBody)); });
      return [Math.abs(wrap(yawOf(v) - y0)) * 180 / Math.PI, maxBeta * 180 / Math.PI];
    };
    const [yawHb, betaHb] = run(1);
    const [yawNo] = run(0);
    r.hbYaw = yawHb; r.hbBeta = betaHb; r.noHbYaw = yawNo;
  }

  // --- power oversteer: 2nd-gear corner at 50 km/h then full throttle ---
  {
    const v = makeCar(spec, flat);
    setCtl(); stepN(v, 60);
    let n = 0;
    while (v.speed < 50 * KMH && n++ < 120 * 20) { const [t, b] = cruise(v, 52 * KMH); setCtl(t, b); v.step(DT, ctl); }
    stepN(v, 120 * 1.5, () => { const [t, b] = cruise(v, 50 * KMH); setCtl(t, b, 0.6); });
    let maxBeta = 0;
    setCtl(1, 0, 0.6);
    stepN(v, 120 * 2, () => { maxBeta = Math.max(maxBeta, Math.abs(v.slipAngleBody)); });
    r.powerBeta = maxBeta * 180 / Math.PI;
  }

  // --- keyboard drift catch: provoke power oversteer, then a bang-bang "keyboard" driver counter-steers ---
  {
    const v = makeCar(spec, flat);
    setCtl(); stepN(v, 60);
    let n = 0;
    while (v.speed < 55 * KMH && n++ < 120 * 20) { const [t, b] = cruise(v, 57 * KMH); setCtl(t, b); v.step(DT, ctl); }
    let maxBeta = 0, spun = false, hb = 0.4;
    stepN(v, 120 * 6, (t) => {
      const b = v.slipAngleBody;
      maxBeta = Math.max(maxBeta, Math.abs(b));
      if (Math.abs(b) > 1.45 || v.speed < 2) spun = true;
      // kick: handbrake for the first 0.4 s (all cars), then hold the slide with throttle + counter-steer keys
      if (t < hb) { setCtl(0, 0, 1, 1); return; }
      const steer = b < -0.25 ? -1 : b > 0.25 ? 1 : 0.5;
      setCtl(Math.abs(b) > 0.7 ? 0 : 1, 0, steer, 0);
    });
    r.catchBeta = maxBeta * 180 / Math.PI; r.catchSpun = spun; r.catchEndKmh = v.speed / KMH;
  }

  // --- wall hit at 50 km/h ---
  {
    const wallZ = -60;
    const world = new FakeWorld({ wallZ });
    const v = makeCar(spec, world);
    setCtl(); stepN(v, 60);
    let minZ = 1e9, hit = false, tAfter = 0;
    for (let i = 0; i < 120 * 20; i++) {
      if (!hit) { const [t, b] = cruise(v, 50 * KMH); setCtl(t, b); } else setCtl(0, 0);
      v.step(DT, ctl);
      if (!finite(v)) { failures.push(`${spec.id}: NaN wall`); break; }
      minZ = Math.min(minZ, v.position.z);
      if (!hit && v.impact.time > 0) { hit = true; r.wallImpactSpeed = Math.abs(v.speed) / KMH; }
      if (hit) { tAfter += DT; if (tAfter > 1.0) break; }
    }
    // Front circle position: CoM z minus front offset; car must never have passed the wall plane.
    const frontReach = -v.colZ[0] + v.colRadius;
    r.wallTunnel = minZ - frontReach < wallZ - 0.15;
    r.wallImpact = v.impact.strength;
    r.wallSpeedAfter = Math.abs(v.speed) / KMH;
  }

  // --- grass: 0-100 and lateral g at 60 km/h ---
  {
    const grass = new FakeWorld({ surface: 'grass', grip: 0.62, rolling: 0.05 });
    const v = makeCar(spec, grass);
    setCtl(); stepN(v, 120);
    setCtl(1);
    let t = 0, t100 = null;
    for (let i = 0; i < 120 * 30 && t100 === null; i++) { v.step(DT, ctl); t += DT; if (v.speed >= 100 * KMH) t100 = t; }
    r.grassT100 = t100;
    let best = 0;
    for (const st of [0.3, 0.5, 0.8]) {
      const c = makeCar(spec, grass);
      setCtl(); stepN(c, 60);
      let n = 0;
      while (c.speed < 60 * KMH && n++ < 120 * 30) { const [a, b] = cruise(c, 62 * KMH); setCtl(a, b); c.step(DT, ctl); }
      let acc = 0, cnt = 0, spd = 0;
      for (let i = 0; i < 120 * 5; i++) {
        const [a, b] = cruise(c, 60 * KMH); setCtl(a, b, st); c.step(DT, ctl);
        if (i > 120 * 3) { const up = new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion); acc += Math.abs(c.angularVelocity.dot(up) * c.velocity.length()); cnt++; spd += c.speed; }
      }
      acc /= cnt; spd /= cnt;
      if (Math.abs(spd - 60 * KMH) < 8 * KMH) best = Math.max(best, acc);
    }
    r.grassLatG = best / 9.81;
  }

  // --- drop / upside-down test ---
  {
    const v = makeCar(spec, flat);
    v.position.y += 3;
    v.quaternion.setFromEuler(new THREE.Euler(0.3, 0.5, Math.PI * 0.95));
    v.angularVelocity.set(1, 2, 0.5);
    setCtl(1, 0, 1);
    let below = false;
    stepN(v, 120 * 6, () => { if (v.position.y < -0.05) below = true; });
    r.dropOk = finite(v) && !below;
  }

  // --- bumpy terrain at speed + crest jump ---
  {
    const bumpy = new FakeWorld();
    bumpy.sample = function (x, z, out) {
      // rolling bumps + a sharp crest (jump) at z = -150
      let h = 0.12 * Math.sin(z * 0.8) * Math.cos(x * 0.6) + 0.05 * Math.sin(z * 3.1 + x);
      let dhdz = 0.12 * 0.8 * Math.cos(z * 0.8) * Math.cos(x * 0.6) + 0.05 * 3.1 * Math.cos(z * 3.1 + x);
      let dhdx = -0.12 * 0.6 * Math.sin(z * 0.8) * Math.sin(x * 0.6) + 0.05 * Math.cos(z * 3.1 + x);
      const u = -z - 140; // ramp up 0..10 m, then drop
      if (u > 0 && u < 10) { h += u * 0.18; dhdz -= 0.18; }
      out.height = h;
      out.normal.set(-dhdx, 1, -dhdz).normalize();
      out.surface = 'dirt'; out.grip = 0.8; out.rolling = 0.03;
      return out;
    };
    const v = makeCar(spec, bumpy);
    let maxW = 0, minY = 1e9, airborne = 0;
    setCtl(1);
    stepN(v, 120 * 12, () => {
      maxW = Math.max(maxW, v.angularVelocity.length());
      if (v.wheels.every((w) => !w.contact)) airborne++;
      const s = bumpy.sample(v.position.x, v.position.z, { normal: new THREE.Vector3() });
      minY = Math.min(minY, v.position.y - s.height);
    });
    r.bumpyOk = finite(v) && minY > 0 && maxW < 20;
    r.bumpyAir = airborne / 120;
    r.bumpyKmh = v.speed / KMH;
  }

  // --- high-speed lane change (keyboard-like full inputs) at 180 km/h ---
  {
    const v = makeCar(spec, flat);
    setCtl(); stepN(v, 60);
    let n = 0;
    while (v.speed < 180 * KMH && n++ < 120 * 40) { setCtl(1); v.step(DT, ctl); }
    let maxBeta = 0, st = 0;
    const plan = (t) => (t < 0.4 ? 1 : t < 0.9 ? -1 : t < 1.2 ? 0.4 : 0);
    stepN(v, 120 * 4, (t) => {
      // keyboard ramp like Input (~0.4 s to full lock at this speed)
      const target = plan(t);
      st += Math.max(-DT * 2.8, Math.min(DT * 2.8, target - st));
      const [a, b] = cruise(v, 180 * KMH); setCtl(a, b, st);
      maxBeta = Math.max(maxBeta, Math.abs(v.slipAngleBody));
    });
    r.laneBeta = maxBeta * 180 / Math.PI;
  }

  // --- parking speed full lock + idle jitter ---
  {
    const v = makeCar(spec, flat);
    setCtl(); stepN(v, 240);
    let jit = 0;
    stepN(v, 240, () => { jit = Math.max(jit, v.velocity.length(), v.angularVelocity.length()); });
    r.idleJitter = jit;
    // creep at ~6 km/h with full lock: yaw rate should be smooth (no lateral chatter)
    let n = 0;
    while (v.speed < 6 * KMH && n++ < 600) { setCtl(0.3); v.step(DT, ctl); }
    let prev = 0, chatter = 0;
    stepN(v, 120 * 3, () => {
      const [a, b] = cruise(v, 6 * KMH); setCtl(a, b, 1);
      const yr = v.angularVelocity.y;
      chatter = Math.max(chatter, Math.abs(yr - prev)); prev = yr;
    });
    r.parkChatter = chatter;
  }

  // --- reverse (arcade auto): hold brake from standstill ---
  {
    const v = makeCar(spec, flat);
    setCtl(); stepN(v, 60);
    setCtl(0, 1); stepN(v, 120 * 3);
    r.reverseKmh = v.speed / KMH;
    r.reverseGear = v.gear;
  }
  return r;
}

// =====================================================================================================
// v2: highway tests (lane change, top-speed stability, braking from 300), moving obstacles, multi-level
// ground, tuning.
// =====================================================================================================

/** Flat ground + axis-aligned boxes (static walls or kinematic traffic). Circle-vs-box like map/traffic.collide. */
class ObstacleWorld {
  constructor(boxes = []) { this.boxes = boxes; }
  sample(x, z, out) { out.height = 0; out.normal.set(0, 1, 0); out.surface = 'asphalt'; out.grip = 1; out.rolling = 0.015; return out; }
  update(dt) { for (const b of this.boxes) { b.cx += (b.vx || 0) * dt; b.cz += (b.vz || 0) * dt; } }
  collide(p, r, out) {
    let best = -1;
    for (const b of this.boxes) {
      const dx = p.x - b.cx, dz = p.z - b.cz;
      const qx = Math.max(-b.hx, Math.min(b.hx, dx)), qz = Math.max(-b.hz, Math.min(b.hz, dz));
      const ex = dx - qx, ez = dz - qz;
      const dist = Math.hypot(ex, ez);
      let nx, nz, depth;
      if (dist > 1e-9) {
        if (dist >= r) continue;
        nx = ex / dist; nz = ez / dist; depth = r - dist;
      } else { // centre inside the box: push out along the axis of least penetration (a thin wall flips here!)
        const px = b.hx - Math.abs(dx), pz = b.hz - Math.abs(dz);
        if (px < pz) { nx = Math.sign(dx) || 1; nz = 0; depth = px + r; } else { nx = 0; nz = Math.sign(dz) || 1; depth = pz + r; }
      }
      if (depth > best) {
        best = depth;
        out.normal.set(nx, 0, nz); out.depth = depth;
        out.velocity.set(b.vx || 0, 0, b.vz || 0); out.kind = b.kind || 'static';
      }
    }
    return best > 0 ? out : null;
  }
}

/** Multi-level world: ground road (h = 0) everywhere, a bridge deck crossing it, a ramp up to an elevated road. */
class BridgeWorld {
  // bridge: deck h = 6 for |z + 100| < 10 (all x)  → crosses over the lower road that runs along -Z at x = 0
  // ramp: x in [32, 48], z from 0 (h = 0) to -90 (h = 6); elevated road continues x in [32, 48], z in [-400, -90]
  heightsAt(x, z, list) {
    list.length = 0;
    list.push([0, 0]); // [height, dh/dz]
    if (Math.abs(z + 100) < 10) list.push([6, 0]);
    if (x > 32 && x < 48) {
      if (z <= 0 && z > -90) list.push([6 * (-z / 90), -6 / 90]);
      else if (z <= -90 && z > -400) list.push([6, 0]);
    }
    return list;
  }
  sample(x, z, out, yHint = Infinity) {
    const list = this.heightsAt(x, z, this._l || (this._l = []));
    let h = -Infinity, s = 0;
    for (const [hh, ss] of list) if (hh <= yHint + 1.0 && hh > h) { h = hh; s = ss; }
    if (h === -Infinity) { h = 0; s = 0; }
    out.height = h; out.normal.set(0, 1, -s).normalize();
    out.surface = h > 0.01 ? 'concrete' : 'asphalt'; out.grip = h > 0.01 ? 0.97 : 1; out.rolling = 0.015;
    return out;
  }
  collide() { return null; }
}

/** Fake keyboard event target so the real Input class can be driven by "key presses". */
class FakeKeys {
  constructor() { this.h = {}; }
  addEventListener(t, f) { this.h[t] = f; }
  removeEventListener() {}
  key(code, down, target = null) {
    let prevented = false;
    this.h[down ? 'keydown' : 'keyup']({ code, target, repeat: false, preventDefault() { prevented = true; } });
    return prevented;
  }
}

function fwdOf(heading) { return new THREE.Vector3(-Math.sin(heading), 0, -Math.cos(heading)); }

/** Car already rolling at `kmh` (rolling-start API: vehicle.reset(position, heading, speed)). */
function atSpeed(spec, world, kmh, heading = 0, pos = new THREE.Vector3()) {
  const v = new Vehicle(spec, world);
  v.reset(pos, heading, kmh * KMH);
  return v;
}

function cruiseTo(v, kmh, maxS = 90) {
  let n = 0;
  while (v.speed < kmh * KMH && n++ < 120 * maxS) { setCtl(1); v.step(DT, ctl); }
  for (let i = 0; i < 120; i++) { const [t, b] = cruise(v, kmh * KMH); setCtl(t, b); v.step(DT, ctl); }
}

/** Keyboard lane change: hold D for T1, then A for T2, release (real Input class, real key-ramp). */
function laneTap(spec, kmh, T1, T2, base) {
  const v = new Vehicle(spec, base.world);
  v.position.copy(base.position); v.quaternion.copy(base.quaternion); v.velocity.copy(base.velocity);
  v.angularVelocity.copy(base.angularVelocity); v.gear = base.gear; v.rpm = base.rpm; v._clutchLocked = true;
  for (let i = 0; i < 4; i++) { v.wheels[i].angularVelocity = base.wheels[i].angularVelocity; v.wheels[i].offset = base.wheels[i].offset; }
  const keys = new FakeKeys();
  const inp = new Input(keys);
  const x0 = v.position.x;
  let t = 0, tReach = null, maxR = 0, maxB = 0, flips = 0, lastSign = 0, rAfter = 0, lat = 0, vlat = 0, held = null;
  for (let i = 0; i < 120 * 4; i++) {
    const want = t < T1 ? 'KeyD' : t < T1 + T2 ? 'KeyA' : null;
    if (want !== held) { if (held) keys.key(held, false); if (want) keys.key(want, true); held = want; }
    inp.setSpeed(v.speed); inp.update(DT);
    const [a] = cruise(v, kmh * KMH);
    setCtl(a, 0, inp.controls.steer);
    v.step(DT, ctl); t += DT;
    const x = v.position.x - x0, r = v.angularVelocity.y;
    if (tReach === null && x >= 3.6 * 0.95) tReach = t;
    maxR = Math.max(maxR, Math.abs(r)); maxB = Math.max(maxB, Math.abs(v.slipAngleBody));
    if (t > T1 + T2 + 0.25) {
      rAfter = Math.max(rAfter, Math.abs(r));
      if (Math.abs(r) > 0.5 / 57.3) { const sg = Math.sign(r); if (lastSign && sg !== lastSign) flips++; lastSign = sg; }
    }
    if (t <= T1 + T2 + 1.0) { lat = x; vlat = v.velocity.x; }
  }
  inp.dispose();
  return { T1, T2, tReach, maxR: maxR * 57.3, maxB: maxB * 57.3, flips, rAfter: rAfter * 57.3, lat, vlat, ok: finite(v) };
}

/** Keyboard lane change of 3.6 m from the cruising state v0: solves the D / A key times (bisection). */
function laneChange(spec, kmh, v0) {
  // T2 such that the car is straight again 1 s after release, T1 such that it ends 3.6 m over
  const solveT2 = (T1) => { let lo = 0, hi = T1 * 3, res; for (let i = 0; i < 13; i++) { const m = (lo + hi) / 2; res = laneTap(spec, kmh, T1, m, v0); if (res.vlat > 0) lo = m; else hi = m; } return res; };
  let lo = 0.05, hi = 1.2, res;
  for (let i = 0; i < 13; i++) { const m = (lo + hi) / 2; res = solveT2(m); if (res.lat < 3.6) lo = m; else hi = m; }
  return res;
}

function testHighway(spec, r) {
  const flat = new FakeWorld();
  // --- lane change 3.6 m at 250 km/h (or 95 % of vmax) with keyboard taps: D for T1 then A for T2 ---
  {
    const kmh = Math.min(250, r.vmax * 0.95);
    const v0 = makeCar(spec, flat);
    cruiseTo(v0, kmh);
    const res = laneChange(spec, kmh, v0);
    r.laneKmh = kmh; r.laneD = res.T1; r.laneA = res.T2; r.laneReach = res.tReach; r.laneYaw = res.maxR;
    r.laneBeta250 = res.maxB; r.laneFlips = res.flips; r.laneAfter = res.rAfter;
    if (!res.ok) failures.push(`${spec.id}: NaN in lane change`);
  }
  // --- straight-line stability at top speed: yaw kick (gust / bump), hands off ---
  {
    const kmh = Math.min(300, r.vmax * 0.97);
    const v = makeCar(spec, flat);
    cruiseTo(v, kmh);
    const y0 = yawOf(v);
    v.angularVelocity.y += 0.2; // ~11.5 deg/s kick
    let tSettle = null, flips = 0, last = 0, maxB = 0;
    stepN(v, 120 * 4, (t) => {
      const [a, b] = cruise(v, kmh * KMH); setCtl(a, b, 0);
      const yr = v.angularVelocity.y;
      if (tSettle === null && Math.abs(yr) < 0.01) tSettle = t;
      if (Math.abs(yr) > 0.005) { const s = Math.sign(yr); if (last && s !== last) flips++; last = s; }
      maxB = Math.max(maxB, Math.abs(v.slipAngleBody));
    });
    r.topKmh = kmh; r.topSettle = tSettle; r.topFlips = flips; r.topBeta = maxB * 57.3;
    r.topHeading = Math.abs(wrap(yawOf(v) - y0)) * 57.3;
  }
  // --- full braking from 300 km/h (or vmax): straight, and with a small keyboard steer tap ---
  for (const st of [0, 0.25]) {
    const kmh = Math.min(300, r.vmax * 0.97);
    const v = makeCar(spec, flat);
    cruiseTo(v, kmh);
    const p0 = v.position.clone(), y0 = yawOf(v);
    let maxB = 0, t = 0;
    setCtl(0, 1, st);
    while (v.speed > 0.5 && t < 20) { v.step(DT, ctl); t += DT; maxB = Math.max(maxB, Math.abs(v.slipAngleBody)); if (v.speed < 15) break; }
    const key = st === 0 ? 'brk300' : 'brk300s';
    r[key] = { kmh, dist: v.position.distanceTo(p0), beta: maxB * 57.3, yaw: Math.abs(wrap(yawOf(v) - y0)) * 57.3, t };
  }
}

function testCollisions(spec, r) {
  // --- rear-end: we go 250, a 12 m truck goes 100 km/h ---
  {
    const truck = { cx: 0, cz: -80, hx: 1.25, hz: 6, vx: 0, vz: -100 * KMH, kind: 'traffic' };
    const world = new ObstacleWorld([truck]);
    const v = atSpeed(spec, world, 250);
    let impSpeed = null, maxPen = 0, tAfter = 0, ahead = false, prevKmh = 0;
    for (let i = 0; i < 120 * 6; i++) {
      if (impSpeed === null) { const [a] = cruise(v, 250 * KMH); setCtl(a); } else setCtl(0);
      world.update(DT);
      prevKmh = v.speed / KMH;
      v.step(DT, ctl);
      if (!finite(v)) { failures.push(`${spec.id}: NaN rear-end`); break; }
      const front = v.position.z + v.colZ[0] - v.colRadius; // body forward = -Z
      const rear = truck.cz + truck.hz;
      maxPen = Math.max(maxPen, rear - front);
      if (v.position.z < truck.cz) ahead = true;
      if (impSpeed === null && v.impact.time > 0 && v.impact.kind === 'traffic') { impSpeed = v.impact.speed / KMH; r.rearStrength = v.impact.strength; r.rearCarKmh = prevKmh; }
      if (impSpeed !== null && (tAfter += DT) > 0.5) break;
    }
    r.rearImpact = impSpeed; r.rearPen = maxPen; r.rearTunnel = ahead || maxPen > 0.8;
    r.rearAfterKmh = v.speed / KMH;
  }
  // --- side swipe: a car half a length ahead at 200 km/h changes lane into our front quarter at 3 m/s ---
  {
    const other = { cx: 2.7, cz: -2.6, hx: 0.95, hz: 2.3, vx: -3, vz: -200 * KMH, kind: 'traffic' };
    const world = new ObstacleWorld([other]);
    const v = atSpeed(spec, world, 200);
    const y0 = yawOf(v);
    let maxLat = 0, maxYaw = 0, maxB = 0, hits = 0, lastT = -1;
    stepN(v, 120 * 3, (t) => {
      if (t > 1.0) other.vx = 0;
      const [a, b] = cruise(v, 200 * KMH); setCtl(a, b, 0);
      world.update(DT);
      maxLat = Math.max(maxLat, -v.velocity.x);
      maxYaw = Math.max(maxYaw, Math.abs(v.angularVelocity.y));
      maxB = Math.max(maxB, Math.abs(v.slipAngleBody));
      if (v.impact.time !== lastT && v.impact.time > 0) { hits++; lastT = v.impact.time; }
    });
    r.swipeLat = maxLat; r.swipeYaw = maxYaw * 57.3; r.swipeBeta = maxB * 57.3; r.swipeHits = hits;
    r.swipeHeading = Math.abs(wrap(yawOf(v) - y0)) * 57.3;
    r.swipeStrength = v.impact.strength;
  }
  // --- wall scrape: 250 km/h into a long wall at 10 degrees, throttle held ---
  {
    const wall = { cx: 4.3, cz: -2000, hx: 0.3, hz: 2000, kind: 'static' };
    const world = new ObstacleWorld([wall]);
    const kmh = 250;
    const v = atSpeed(spec, world, kmh, -10 * Math.PI / 180);
    let t0 = null, minKmh = 1e9, maxPen = 0, hits = 0, lastT = -1, spdBefore = 0, maxB = 0;
    for (let i = 0; i < 120 * 4; i++) {
      setCtl(1, 0, 0);
      v.step(DT, ctl);
      if (!finite(v)) { failures.push(`${spec.id}: NaN wall scrape`); break; }
      const face = wall.cx - wall.hx;
      maxPen = Math.max(maxPen, v.position.x - face); // CoM beyond the face = through the wall
      if (v.impact.time !== lastT && v.impact.time > 0) { hits++; lastT = v.impact.time; if (t0 === null) { t0 = v.time; spdBefore = v.speed / KMH; } }
      if (t0 !== null) {
        minKmh = Math.min(minKmh, v.speed / KMH);
        maxB = Math.max(maxB, Math.abs(v.slipAngleBody));
        if (v.time - t0 > 1.5) break;
      }
    }
    r.scrapeBefore = spdBefore; r.scrapeAfter = v.speed / KMH; r.scrapeMin = minKmh; r.scrapeHits = hits;
    r.scrapeTunnel = maxPen > 0; r.scrapeBeta = maxB * 57.3;
  }
  // --- 330 and 450 km/h into a 10 cm thin wall (head-on and at 45 degrees) ---
  for (const kmh of [330, 450]) {
    let worst = -1e9;
    for (const ang of [0, 45]) {
      const wall = { cx: 0, cz: -40, hx: 60, hz: 0.05, kind: 'static' };
      const world = new ObstacleWorld([wall]);
      const v = atSpeed(spec, world, kmh, -ang * Math.PI / 180);
      for (let i = 0; i < 120 * 2; i++) {
        setCtl(0);
        v.step(DT, ctl);
        if (!finite(v)) { failures.push(`${spec.id}: NaN thin wall`); break; }
        // deepest body circle beyond the wall plane (z < -40 is the far side)
        for (const z of v.colZ) {
          const f = new THREE.Vector3(0, 0, z).applyQuaternion(v.quaternion);
          worst = Math.max(worst, -40 - (v.position.z + f.z));
        }
      }
    }
    r['thinWall' + kmh] = worst > 0; // a circle centre got through
  }
}

// =====================================================================================================
// v3: 400 km/h – lane changes at 350/400, yaw kick at the tuned top speed, braking from 400, crest + expansion
// joints at 400, rear-end at a 300 km/h closing speed, rolling start API.
// =====================================================================================================

const FULL_TUNE = { engine: 3, weight: 2, tyres: 2, suspension: 2, brakes: 2, rideHeight: -0.03 };
function fullSpec(spec) { return applyTune(spec, { ...defaultTune(spec), ...FULL_TUNE }); }
/** Stock spec if it can sustain (top speed × k >=) `kmh`, else the fully tuned one, else null. */
function hsSpec(spec, kmh, k = 0.97) {
  const stock = applyTune(spec, defaultTune(spec));
  if (carStats(stock).topSpeedKmh * k >= kmh) return { s: stock, tuned: false };
  const full = fullSpec(spec);
  if (carStats(full).topSpeedKmh * k >= kmh) return { s: full, tuned: true };
  return null;
}
/** Rolling start at kmh, then 1 s of cruise control to settle. */
function rolling(spec, world, kmh, heading = 0, pos = new THREE.Vector3()) {
  const v = atSpeed(spec, world, kmh, heading, pos);
  stepN(v, 120, () => { const [a, b] = cruise(v, kmh * KMH); setCtl(a, b); });
  return v;
}

/** Long road: +4 % grade, a vertical crest (radius 1500 m) at s = 500 m, then -4 %; 15 mm expansion joints every 30 m. */
class CrestWorld {
  constructor(R = 1500, g = 0.04, s0 = 500) { this.R = R; this.g = g; this.a = s0 - R * g; this.b = s0 + R * g; }
  profile(sv) { // [h, dh/ds] along s = -z
    const { R, g, a, b } = this;
    let h, d;
    if (sv <= a) { h = g * sv; d = g; }
    else if (sv <= b) { const u = sv - a; h = g * a + g * u - u * u / (2 * R); d = g - u / R; }
    else { const hb = g * a + g * (b - a) - (b - a) * (b - a) / (2 * R); h = hb - g * (sv - b); d = -g; }
    const j = ((sv % 30) + 30) % 30; // joint: 15 mm cosine ridge, 0.4 m long
    if (j < 0.4) { const ph = (j / 0.4) * 2 * Math.PI; h += 0.0075 * (1 - Math.cos(ph)); d += 0.0075 * Math.sin(ph) * 2 * Math.PI / 0.4; }
    return [h, d];
  }
  sample(x, z, out) {
    const [h, d] = this.profile(-z);
    out.height = h; out.normal.set(0, 1, d).normalize(); // dh/dz = -d
    out.surface = 'asphalt'; out.grip = 1; out.rolling = 0.015;
    return out;
  }
  collide() { return null; }
}

function testHighSpeed(spec, r) {
  const flat = new FakeWorld();
  const full = fullSpec(spec);
  const fullTop = carStats(full).topSpeedKmh;
  // --- lane change 3.6 m at 350 and 400 km/h (stock if it gets there, else fully tuned, else skipped) ---
  for (const kmh of [350, 400]) {
    const hs = hsSpec(spec, kmh, 1.0); // the car only has to hold it for ~4 s
    if (!hs) { r['lane' + kmh] = null; continue; }
    const v0 = rolling(hs.s, flat, kmh);
    const res = laneChange(hs.s, kmh, v0);
    r['lane' + kmh] = { ...res, tuned: hs.tuned };
    if (!res.ok) failures.push(`${spec.id}: NaN in lane change @${kmh}`);
  }
  // --- yaw kick at the tuned top speed (max 450) ---
  {
    const kmh = Math.min(450, fullTop * 0.97);
    const v = rolling(full, flat, kmh);
    const y0 = yawOf(v);
    v.angularVelocity.y += 0.2;
    let tSettle = null, flips = 0, last = 0;
    stepN(v, 120 * 4, (t) => {
      const [a, b] = cruise(v, kmh * KMH); setCtl(a, b, 0);
      const yr = v.angularVelocity.y;
      if (tSettle === null && Math.abs(yr) < 0.01) tSettle = t;
      if (Math.abs(yr) > 0.005) { const sg = Math.sign(yr); if (last && sg !== last) flips++; last = sg; }
    });
    r.kick = { kmh, settle: tSettle, flips, heading: Math.abs(wrap(yawOf(v) - y0)) * 57.3 };
  }
  // --- full braking from 400 km/h (or the tuned top speed) down to 100 km/h, straight and with a steer tap ---
  for (const st of [0, 0.25]) {
    const kmh = Math.min(400, fullTop * 0.97);
    const v = rolling(full, flat, kmh);
    const p0 = v.position.clone(), y0 = yawOf(v);
    let maxB = 0, t = 0;
    setCtl(0, 1, st);
    while (v.speed > 100 * KMH && t < 30) { v.step(DT, ctl); t += DT; maxB = Math.max(maxB, Math.abs(v.slipAngleBody)); if (!finite(v)) { failures.push(`${spec.id}: NaN braking from 400`); break; } }
    r[st === 0 ? 'brk400' : 'brk400s'] = { kmh, dist: v.position.distanceTo(p0), t, beta: maxB * 57.3, yaw: Math.abs(wrap(yawOf(v) - y0)) * 57.3 };
  }
  // --- crest (R 1500 m) + expansion joints at 400 km/h (or the tuned top speed) ---
  {
    const kmh = Math.min(400, fullTop * 0.97);
    const world = new CrestWorld();
    const pos = new THREE.Vector3(0, world.profile(150)[0], -150);
    const v = atSpeed(full, world, kmh, 0, pos);
    const y0 = yawOf(v);
    let air = 0, airMax = 0, minLoad = 1, maxB = 0, maxPitch = 0, x0 = v.position.x;
    stepN(v, 120 * 7, () => {
      const [a, b] = cruise(v, kmh * KMH); setCtl(a, b, 0);
      const loads = v.wheels.reduce((acc, w) => acc + w.load, 0) / (full.mass * 9.81);
      minLoad = Math.min(minLoad, loads);
      if (v.wheels.every((w) => !w.contact)) { air += DT; airMax = Math.max(airMax, air); } else air = 0;
      maxB = Math.max(maxB, Math.abs(v.slipAngleBody));
      maxPitch = Math.max(maxPitch, Math.abs(v.angularVelocity.x));
    });
    r.crest = { kmh, passed: -v.position.z > 650, airMax, minLoad, beta: maxB * 57.3, pitch: maxPitch * 57.3,
      heading: Math.abs(wrap(yawOf(v) - y0)) * 57.3, drift: Math.abs(v.position.x - x0) };
  }
  // --- rear-end at a 300 km/h closing speed: tuned car at 400 into a truck doing 100 ---
  {
    const truck = { cx: 0, cz: -60, hx: 1.25, hz: 6, vx: 0, vz: -100 * KMH, kind: 'traffic' };
    const world = new ObstacleWorld([truck]);
    const v = atSpeed(full, world, 400);
    const y0 = v.position.y;
    let imp = null, carKmh = 0, maxPen = 0, ahead = false, maxRise = 0, maxVy = 0, maxW = 0, tAfter = 0;
    for (let i = 0; i < 120 * 4; i++) {
      if (imp === null) setCtl(1); else setCtl(0);
      world.update(DT);
      const before = v.speed / KMH;
      v.step(DT, ctl);
      if (!finite(v)) { failures.push(`${spec.id}: NaN rear-end 300`); break; }
      maxPen = Math.max(maxPen, truck.cz + truck.hz - (v.position.z + v.colZ[0] - v.colRadius));
      if (v.position.z < truck.cz) ahead = true;
      if (imp === null && v.impact.time > 0 && v.impact.kind === 'traffic') { imp = v.impact.speed / KMH; carKmh = before; }
      if (imp !== null) {
        maxRise = Math.max(maxRise, v.position.y - y0); maxVy = Math.max(maxVy, Math.abs(v.velocity.y));
        maxW = Math.max(maxW, v.angularVelocity.length());
        if ((tAfter += DT) > 2) break;
      }
    }
    r.rear300 = { carKmh, imp, pen: maxPen, tunnel: ahead || maxPen > 0.8, rise: maxRise, vy: maxVy, w: maxW, after: v.speed / KMH };
  }
}

/** Rolling start API: reset at 110 km/h, 1 s light throttle – speed ~constant, no skid, no jolt (auto + manual). */
function testRollingStart(spec, r) {
  const flat = new FakeWorld();
  const out = [];
  for (const auto of [true, false]) {
    const v = new Vehicle(spec, flat);
    v.autoShift = auto;
    v.reset(new THREE.Vector3(3, 0, -7), 0.6, 110 * KMH);
    const g0 = v.gear, rpm0 = v.rpm, sp0 = v.speed;
    let skid = 0, vy = 0, w = 0, gearChanged = false, minRpm = 1e9, maxRpm = 0;
    setCtl(0.2);
    stepN(v, 120, () => {
      for (const wh of v.wheels) skid = Math.max(skid, wh.skid);
      vy = Math.max(vy, Math.abs(v.velocity.y)); w = Math.max(w, v.angularVelocity.length());
      if (v.gear !== g0) gearChanged = true;
      minRpm = Math.min(minRpm, v.rpm); maxRpm = Math.max(maxRpm, v.rpm);
    });
    out.push({ auto, gear: g0, rpm0, dv: (v.speed - sp0) / KMH, skid, vy, w, gearChanged, rpmJump: Math.max(Math.abs(maxRpm - rpm0), Math.abs(rpm0 - minRpm)) });
  }
  // GO with full throttle: kick-down, no wild wheelspin
  {
    const v = atSpeed(spec, flat, 110);
    let skid = 0;
    setCtl(1);
    stepN(v, 240, () => { for (const wh of v.wheels) skid = Math.max(skid, wh.skid); });
    r.rollGoKmh = v.speed / KMH; r.rollGoSkid = skid;
  }
  r.roll = out;
}

function testMultiLevel(spec, r) {
  const world = new BridgeWorld();
  const cg = spec.dims.cgHeight;
  // under the bridge (lower road along -Z at x = 0, deck at z = -100)
  {
    const v = makeCar(spec, world, 0, new THREE.Vector3(0, 0, 0));
    let maxY = -1e9;
    stepN(v, 120 * 8, () => { const [a, b] = cruise(v, 120 * KMH); setCtl(a, b); maxY = Math.max(maxY, v.position.y); });
    r.underMaxY = maxY - cg; r.underPassed = v.position.z < -120;
  }
  // on the bridge deck, crossing over the lower road (heading +X)
  {
    const v = makeCar(spec, world, -Math.PI / 2, new THREE.Vector3(-60, 6, -100));
    let minY = 1e9;
    stepN(v, 120 * 8, () => { const [a, b] = cruise(v, 100 * KMH); setCtl(a, b); minY = Math.min(minY, v.position.y); });
    r.deckMinY = minY - cg; r.deckPassed = v.position.x > 20;
  }
  // up the ramp onto the elevated road (lower road still underneath)
  {
    const v = makeCar(spec, world, 0, new THREE.Vector3(40, 0, 5));
    stepN(v, 120 * 10, () => { const [a, b] = cruise(v, 90 * KMH); setCtl(a, b); });
    r.rampEndY = v.position.y - cg; r.rampPassed = v.position.z < -150;
  }
}

function testTuning(spec, r) {
  const before = JSON.stringify(spec);
  const stock = applyTune(spec, defaultTune(spec));
  const full = applyTune(spec, { ...defaultTune(spec), engine: 3, weight: 2, tyres: 2, suspension: 2, brakes: 2, rideHeight: -0.03 });
  const st3 = applyTune(spec, { engine: 3 });
  r.cs = carStats(stock); r.csFull = carStats(full); r.cs3 = carStats(st3);
  // measured on the full tune: 0-100, vmax (60 s), 100-0, lat g @80
  r.full = accelRun(full);
  r.st3 = accelRun(st3);
  // stage 3: quicker 0-100 (traction-limited cars only a little) and clearly quicker 0-200
  r.st3Faster = r.cs3.zeroTo100 <= r.cs.zeroTo100 + 0.005 && r.st3.t200 < r.t200 * 0.9;
  // spec must not be mutated
  r.cleanCopy = JSON.stringify(spec) === before && stock !== spec && full.engine !== spec.engine;
  // live setSpec while driving at 150 km/h
  {
    const v = makeCar(spec, new FakeWorld());
    cruiseTo(v, 150);
    const p = v.position.clone(), sp = v.speed, g = v.gear;
    v.setSpec(full);
    const jump = v.position.distanceTo(p);
    let maxW = 0;
    stepN(v, 120 * 2, () => { setCtl(1); maxW = Math.max(maxW, v.angularVelocity.length()); });
    r.setSpecOk = jump === 0 && finite(v) && maxW < 1.5 && v.speed > sp && v.gear >= g - 1;
  }
}

/** 0-100, vmax (60 s), 100-0 braking, lateral g at 80 km/h – for tuned specs. */
function accelRun(spec) {
  const flat = new FakeWorld();
  const res = {};
  {
    const v = makeCar(spec, flat);
    setCtl(); stepN(v, 120);
    setCtl(1);
    let t = 0, t100 = null, t200 = null, maxV = 0;
    for (let i = 0; i < 120 * 60; i++) {
      v.step(DT, ctl); t += DT;
      if (t100 === null && v.speed >= 100 * KMH) t100 = t;
      if (t200 === null && v.speed >= 200 * KMH) t200 = t;
      maxV = Math.max(maxV, v.speed);
    }
    res.t100 = t100; res.t200 = t200; res.vmax = maxV / KMH;
  }
  {
    const v = makeCar(spec, flat);
    cruiseTo(v, 100);
    const p0 = v.position.clone();
    setCtl(0, 1);
    let t = 0;
    while (v.speed > 0.3 && t < 15) { v.step(DT, ctl); t += DT; }
    res.brake100 = v.position.distanceTo(p0);
  }
  {
    let best = 0;
    for (const st of [0.35, 0.5, 0.7, 1.0]) {
      const v = makeCar(spec, flat);
      cruiseTo(v, 80);
      let acc = 0, cnt = 0, spd = 0;
      for (let i = 0; i < 120 * 6; i++) {
        const [t, b] = cruise(v, 80 * KMH); setCtl(t, b, st); v.step(DT, ctl);
        if (i > 120 * 4) { const up = new THREE.Vector3(0, 1, 0).applyQuaternion(v.quaternion); acc += Math.abs(v.angularVelocity.dot(up) * v.velocity.length()); cnt++; spd += v.speed; }
      }
      acc /= cnt; spd /= cnt;
      if (Math.abs(spd - 80 * KMH) < 8 * KMH) best = Math.max(best, acc);
    }
    res.latG = best / 9.81;
  }
  return res;
}

function perf(spec) {
  const world = new FakeWorld();
  const v = makeCar(spec, world);
  setCtl(1, 0, 0.3);
  stepN(v, 2000);
  const N = 120 * 60;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) { ctl.steer = Math.sin(i * 0.01) * 0.5; v.step(DT, ctl); }
  return (performance.now() - t0) / N;
}
/** Worst case: 330 km/h (swept collision sub-steps) next to a wall and a traffic box. */
function perfObstacles(spec) {
  const world = new ObstacleWorld([
    { cx: 3.2, cz: -5000, hx: 0.3, hz: 5000, kind: 'static' },
    { cx: -3.0, cz: -30, hx: 0.95, hz: 2.3, vx: 0, vz: -300 * KMH, kind: 'traffic' },
  ]);
  const v = atSpeed(spec, world, 300);
  const N = 120 * 10;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) { setCtl(1, 0, Math.sin(i * 0.05) * 0.2); world.update(DT); v.step(DT, ctl); }
  return (performance.now() - t0) / N;
}

// ---------------- run ----------------
const results = CARS.map((spec) => {
  const r = testCar(spec);
  testHighway(spec, r);
  testCollisions(spec, r);
  testHighSpeed(spec, r);
  testRollingStart(spec, r);
  testMultiLevel(spec, r);
  testTuning(spec, r);
  return r;
});
const f = (x, d = 1) => (x === null || x === undefined ? '  —  ' : typeof x === 'boolean' ? (x ? 'yes' : 'NO') : x.toFixed(d));
const rows = [
  ['0-100 km/h [s]', (r) => f(r.t100, 2)],
  ['0-200 km/h [s]', (r) => f(r.t200, 1)],
  ['vmax 60 s [km/h]', (r) => f(r.vmax, 0)],
  ['top gear used', (r) => String(r.topGear)],
  ['launch skid F/R (0-2 s)', (r) => r.launchSkid],
  ['100-0 braking [m]', (r) => f(r.brake100, 1)],
  ['lat g @80 km/h', (r) => f(r.latG, 2)],
  ['  (at steer input)', (r) => f(r.latSteer, 2)],
  ['  spun at some steer', (r) => (r.latSpun ? 'yes' : 'no')],
  ['power oversteer β [deg]', (r) => f(r.powerBeta, 1)],
  ['kbd drift catch: max β [deg]', (r) => f(r.catchBeta, 0)],
  ['  spun', (r) => (r.catchSpun ? 'YES' : 'no')],
  ['  speed after 6 s [km/h]', (r) => f(r.catchEndKmh, 0)],
  ['handbrake turn yaw 1 s [deg]', (r) => f(r.hbYaw, 0)],
  ['  max drift angle [deg]', (r) => f(r.hbBeta, 0)],
  ['  same w/o handbrake [deg]', (r) => f(r.noHbYaw, 0)],
  ['idle drift flat 10 s [cm]', (r) => f(r.idleDriftCm, 2)],
  ['handbrake hold 10% 10 s [cm]', (r) => f(r.slopeHoldCm, 2)],
  ['rolls on slope w/o brake', (r) => f(r.slopeRollsIdle)],
  ['wall 50: impact speed [km/h]', (r) => f(r.wallImpactSpeed, 0)],
  ['  tunnelled', (r) => (r.wallTunnel ? 'YES' : 'no')],
  ['  impact strength', (r) => f(r.wallImpact, 2)],
  ['  speed 1 s after [km/h]', (r) => f(r.wallSpeedAfter, 1)],
  ['grass 0-100 [s]', (r) => f(r.grassT100, 2)],
  ['grass lat g @60', (r) => f(r.grassLatG, 2)],
  ['bumps+jump ok (12 s, dirt)', (r) => f(r.bumpyOk)],
  ['  airborne time [s]', (r) => f(r.bumpyAir, 2)],
  ['lane change @180 max β [deg]', (r) => f(r.laneBeta, 1)],
  ['idle max |v|,|ω| after settle', (r) => r.idleJitter.toExponential(1)],
  ['parking full-lock yaw chatter', (r) => r.parkChatter.toExponential(1)],
  ['drop/upside-down ok', (r) => f(r.dropOk)],
  ['reverse after 3 s brake [km/h]', (r) => f(r.reverseKmh, 1)],
  ['— HIGHWAY —', () => ''],
  ['lane change 3.6 m @ [km/h]', (r) => f(r.laneKmh, 0)],
  ['  keys: D then A [s]', (r) => `${f(r.laneD, 2)}/${f(r.laneA, 2)}`],
  ['  time to 95 % (3.42 m) [s]', (r) => f(r.laneReach, 2)],
  ['  max yaw rate [deg/s]', (r) => f(r.laneYaw, 1)],
  ['  max β [deg]', (r) => f(r.laneBeta250, 1)],
  ['  after release: max r [deg/s]', (r) => f(r.laneAfter, 1)],
  ['  after release: r sign flips', (r) => String(r.laneFlips)],
  ['top speed test @ [km/h]', (r) => f(r.topKmh, 0)],
  ['  yaw kick 11°/s settles [s]', (r) => f(r.topSettle, 2)],
  ['  yaw-rate sign flips', (r) => String(r.topFlips)],
  ['  heading change [deg]', (r) => f(r.topHeading, 1)],
  ['brake from [km/h] to 54', (r) => f(r.brk300.kmh, 0)],
  ['  distance [m]', (r) => f(r.brk300.dist, 0)],
  ['  max β straight / steer [deg]', (r) => `${f(r.brk300.beta, 1)}/${f(r.brk300s.beta, 1)}`],
  ['— COLLISIONS —', () => ''],
  ['rear-end truck@100: car [km/h]', (r) => f(r.rearCarKmh, 0)],
  ['  relative impact [km/h]', (r) => f(r.rearImpact, 0)],
  ['  strength / speed after', (r) => `${f(r.rearStrength, 2)}/${f(r.rearAfterKmh, 0)}`],
  ['  tunnelled (max overlap m)', (r) => `${r.rearTunnel ? 'YES' : 'no'} ${f(r.rearPen, 2)}`],
  ['side swipe @200: lat push m/s', (r) => f(r.swipeLat, 2)],
  ['  yaw rate [deg/s] / β [deg]', (r) => `${f(r.swipeYaw, 1)}/${f(r.swipeBeta, 1)}`],
  ['  heading change [deg]', (r) => f(r.swipeHeading, 1)],
  ['wall scrape 250@10°: before', (r) => f(r.scrapeBefore, 0)],
  ['  after 1.5 s / min [km/h]', (r) => `${f(r.scrapeAfter, 0)}/${f(r.scrapeMin, 0)}`],
  ['  impact events / max β', (r) => `${r.scrapeHits}/${f(r.scrapeBeta, 1)}`],
  ['  tunnelled', (r) => (r.scrapeTunnel ? 'YES' : 'no')],
  ['thin wall 330 / 450 tunnelled', (r) => `${r.thinWall330 ? 'YES' : 'no'}/${r.thinWall450 ? 'YES' : 'no'}`],
  ['— 400 km/h (T = fully tuned car) —', () => ''],
  ...[350, 400].flatMap((k) => [
    [`lane change 3.6 m @${k}: to 95 % [s]`, (r) => (r['lane' + k] ? `${r['lane' + k].tuned ? 'T ' : ''}${f(r['lane' + k].tReach, 2)}` : '  —  ')],
    ['  max β [deg] / yaw [deg/s]', (r) => (r['lane' + k] ? `${f(r['lane' + k].maxB, 1)}/${f(r['lane' + k].maxR, 1)}` : '  —  ')],
    ['  after release: r / flips', (r) => (r['lane' + k] ? `${f(r['lane' + k].rAfter, 1)}/${r['lane' + k].flips}` : '  —  ')],
  ]),
  ['T yaw kick @ [km/h]: settle [s]', (r) => `${f(r.kick.kmh, 0)}: ${f(r.kick.settle, 2)}`],
  ['  flips / heading change [deg]', (r) => `${r.kick.flips}/${f(r.kick.heading, 1)}`],
  ['T brake from [km/h] to 100', (r) => f(r.brk400.kmh, 0)],
  ['  distance [m] / time [s]', (r) => `${f(r.brk400.dist, 0)}/${f(r.brk400.t, 1)}`],
  ['  max β straight / steer [deg]', (r) => `${f(r.brk400.beta, 1)}/${f(r.brk400s.beta, 1)}`],
  ['  heading change straight [deg]', (r) => f(r.brk400.yaw, 2)],
  ['T crest R1500 + joints @ [km/h]', (r) => f(r.crest.kmh, 0)],
  ['  max airborne [s] / min load [g]', (r) => `${f(r.crest.airMax, 2)}/${f(r.crest.minLoad, 2)}`],
  ['  max β / pitch rate [deg/s]', (r) => `${f(r.crest.beta, 2)}/${f(r.crest.pitch, 1)}`],
  ['  heading change [deg] / drift [m]', (r) => `${f(r.crest.heading, 2)}/${f(r.crest.drift, 2)}`],
  ['T rear-end 400 vs truck@100: rel', (r) => f(r.rear300.imp, 0)],
  ['  tunnelled / overlap [m]', (r) => `${r.rear300.tunnel ? 'YES' : 'no'} ${f(r.rear300.pen, 2)}`],
  ['  max rise [m] / |vy| [m/s]', (r) => `${f(r.rear300.rise, 2)}/${f(r.rear300.vy, 1)}`],
  ['  max |ω| [rad/s] / speed after', (r) => `${f(r.rear300.w, 1)}/${f(r.rear300.after, 0)}`],
  ['— ROLLING START 110 km/h —', () => ''],
  ...[0, 1].flatMap((i) => [
    [`${i ? 'manual' : 'auto'}: gear / rpm`, (r) => `${r.roll[i].gear}/${f(r.roll[i].rpm0, 0)}`],
    ['  Δv 1 s @20 % thr [km/h] / skid', (r) => `${f(r.roll[i].dv, 2)}/${f(r.roll[i].skid, 3)}`],
    ['  max |vy| / |ω| / rpm jump', (r) => `${f(r.roll[i].vy, 3)}/${f(r.roll[i].w, 3)}/${f(r.roll[i].rpmJump, 0)}`],
  ]),
  ['full throttle at GO: 2 s → km/h / skid', (r) => `${f(r.rollGoKmh, 0)}/${f(r.rollGoSkid, 2)}`],
  ['— MULTI-LEVEL —', () => ''],
  ['under bridge: max ride [m]', (r) => f(r.underMaxY, 2)],
  ['on bridge deck: min ride [m]', (r) => f(r.deckMinY, 2)],
  ['ramp → elevated road [m]', (r) => f(r.rampEndY, 2)],
  ['— TUNING (full: E3 W2 T2 S2 B2 -3cm) —', () => ''],
  ['carStats stock 0-100 / vmax', (r) => `${f(r.cs.zeroTo100, 2)}/${r.cs.topSpeedKmh}`],
  ['stage 3: 0-100 / 0-200 [s]', (r) => `${f(r.cs3.zeroTo100, 2)}/${f(r.st3.t200, 1)}`],
  ['full: 0-100 measured / est', (r) => `${f(r.full.t100, 2)}/${f(r.csFull.zeroTo100, 2)}`],
  ['full: vmax measured / est', (r) => `${f(r.full.vmax, 0)}/${r.csFull.topSpeedKmh}`],
  ['full: 100-0 [m] / lat g @80', (r) => `${f(r.full.brake100, 1)}/${f(r.full.latG, 2)}`],
  ['carStats kW / Nm / kg', (r) => `${r.cs.powerKw}/${r.cs.torqueNm}/${r.cs.massKg}`],
  ['  full tune kW / Nm / kg', (r) => `${r.csFull.powerKw}/${r.csFull.torqueNm}/${r.csFull.massKg}`],
  ['setSpec live swap ok', (r) => f(r.setSpecOk)],
];
const w0 = 34, w1 = 14;
console.log('\n' + 'metric'.padEnd(w0) + results.map((r) => r.car.padStart(w1)).join(''));
console.log('-'.repeat(w0 + w1 * results.length));
for (const [name, fn] of rows) console.log(name.padEnd(w0) + results.map((r) => String(fn(r)).padStart(w1)).join(''));

// Checks
const within = (a, b, tol) => a !== null && b !== null && Math.abs(a / b - 1) <= tol;
for (const r of results) {
  const c = r.car;
  if (r.idleDriftCm > 5) failures.push(`${c}: idle drift ${r.idleDriftCm.toFixed(1)} cm`);
  if (r.slopeHoldCm > 5) failures.push(`${c}: slope hold drift ${r.slopeHoldCm.toFixed(1)} cm`);
  if (r.wallTunnel) failures.push(`${c}: wall tunnelling`);
  if (!r.dropOk) failures.push(`${c}: drop test failed`);
  if (!r.bumpyOk) failures.push(`${c}: bumpy terrain test failed`);
  if (r.laneBeta > 15) failures.push(`${c}: lost it in the 180 km/h lane change`);
  if (r.catchSpun) failures.push(`${c}: keyboard drift not catchable`);
  if (!(r.hbYaw > r.noHbYaw + 10)) failures.push(`${c}: handbrake does not rotate the car`);
  // highway
  if (!(r.laneReach <= 1.75)) failures.push(`${c}: lane change too slow (${f(r.laneReach, 2)} s)`);
  if (r.laneBeta250 > 6) failures.push(`${c}: lane change too loose (β ${r.laneBeta250.toFixed(1)}°)`);
  if (r.laneFlips > 2) failures.push(`${c}: oscillates after a lane change`);
  if (!(r.topSettle <= 2.5) || r.topFlips > 2) failures.push(`${c}: unstable at top speed (yaw kick)`);
  if (r.brk300.beta > 4 || r.brk300s.beta > 8) failures.push(`${c}: unstable braking from top speed`);
  // collisions
  if (r.rearTunnel) failures.push(`${c}: tunnelled through the truck`);
  if (!within(r.rearImpact, r.rearCarKmh - 100, 0.15)) failures.push(`${c}: rear-end impact not relative (${f(r.rearImpact, 0)} vs ${f(r.rearCarKmh - 100, 0)} km/h)`);
  if (!(r.swipeLat > 0.5) || r.swipeBeta > 12) failures.push(`${c}: side swipe response off`);
  if (r.scrapeTunnel) failures.push(`${c}: went through the wall while scraping`);
  if (!(r.scrapeMin > r.scrapeBefore * 0.55) || r.scrapeMin > r.scrapeBefore * 0.98) failures.push(`${c}: wall scrape speed loss off (${f(r.scrapeBefore, 0)} → min ${f(r.scrapeMin, 0)})`);
  if (r.scrapeHits > 4) failures.push(`${c}: wall scrape spams impacts (${r.scrapeHits})`);
  if (r.thinWall330 || r.thinWall450) failures.push(`${c}: tunnelled through a thin wall at 330/450 km/h`);
  // 400 km/h
  for (const k of [350, 400]) {
    const l = r['lane' + k];
    if (!l) continue;
    if (!(l.tReach <= 1.7) || l.maxB > 4 || l.flips > 2) failures.push(`${c}: lane change @${k} off (${f(l.tReach, 2)} s, β ${f(l.maxB, 1)}°, ${l.flips} flips)`);
  }
  if (!(r.kick.settle <= 2.5) || r.kick.flips > 2 || r.kick.heading > 3) failures.push(`${c}: unstable at the tuned top speed (yaw kick)`);
  if (r.brk400.beta > 3 || r.brk400s.beta > 8 || r.brk400.yaw > 1) failures.push(`${c}: unstable braking from 400`);
  if (!r.crest.passed || r.crest.airMax > 0.1 || r.crest.beta > 1.5 || r.crest.heading > 2) failures.push(`${c}: not planted over the crest / joints at 400`);
  if (r.rear300.tunnel || r.rear300.rise > 1.0 || r.rear300.vy > 4 || !within(r.rear300.imp, r.rear300.carKmh - 100, 0.15)) failures.push(`${c}: 300 km/h rear-end off`);
  for (const ro of r.roll) {
    if (Math.abs(ro.dv) > 3 || ro.skid > 0.1 || ro.vy > 0.05 || ro.w > 0.05 || ro.gearChanged) failures.push(`${c}: rolling start (${ro.auto ? 'auto' : 'manual'}) not smooth`);
  }
  if (!(r.rollGoKmh > 120) || r.rollGoSkid > 0.5) failures.push(`${c}: full throttle after a rolling start`);
  // multi-level
  if (!(r.underMaxY < 0.3) || !r.underPassed) failures.push(`${c}: snapped onto the bridge from below`);
  if (!(r.deckMinY > 5.5) || !r.deckPassed) failures.push(`${c}: fell through the bridge deck`);
  if (!(r.rampEndY > 5.5) || !r.rampPassed) failures.push(`${c}: ramp → elevated road failed`);
  // tuning
  if (!r.st3Faster) failures.push(`${c}: stage 3 engine not quicker`);
  if (!within(r.cs.zeroTo100, r.t100, 0.1) || !within(r.cs.topSpeedKmh, r.vmax, 0.1)) failures.push(`${c}: carStats stock off`);
  if (!within(r.csFull.zeroTo100, r.full.t100, 0.1) || !within(r.csFull.topSpeedKmh, r.full.vmax, 0.1)) failures.push(`${c}: carStats full tune off`);
  if (!(r.full.t100 < r.t100 && r.full.brake100 < r.brake100 && r.full.latG > r.latG)) failures.push(`${c}: full tune is not better`);
  if (!r.cleanCopy) failures.push(`${c}: applyTune mutated the spec`);
  if (!r.setSpecOk) failures.push(`${c}: setSpec live swap failed`);
}

// Input: chat typing must not drive the car / one-shots
{
  const keys = new FakeKeys();
  const inp = new Input(keys);
  const field = { tagName: 'INPUT' };
  const prevented = keys.key('KeyW', true, field) || keys.key('Space', true, field);
  inp.update(0.1);
  const typingIgnored = inp.controls.throttle === 0 && inp.controls.handbrake === 0 && !prevented;
  keys.key('KeyW', false, field); keys.key('Space', false, field);
  const tabPrevented = keys.key('Tab', true);
  keys.key('KeyH', true); keys.key('KeyT', true); keys.key('KeyL', true);
  inp.update(0.016);
  const ok = typingIgnored && tabPrevented && inp.controls.playerList && inp.controls.horn &&
    inp.consume('chat') && inp.consume('lights') && inp.consume('playerList') && !inp.consume('chat');
  keys.key('Tab', false); keys.key('KeyH', false);
  inp.update(0.016);
  const released = !inp.controls.playerList && !inp.controls.horn;
  console.log(`\ninput: chat typing ignored ${typingIgnored ? 'yes' : 'NO'}, Tab/H/T/L ${ok && released ? 'ok' : 'FAIL'}`);
  if (!ok || !released) failures.push('input: chat/playerList/horn/lights handling');
}

const ms = Math.max(...CARS.map(perf));
const msObs = Math.max(...CARS.map(perfObstacles));
console.log(`per-step CPU cost (worst car): ${(ms * 1000).toFixed(1)} µs free road, ${(msObs * 1000).toFixed(1)} µs at 300 km/h along a wall + traffic (budget 50 µs)`);
if (msObs > 0.05 || ms > 0.05) failures.push('per-step cost over 50 µs');
if (failures.length) { console.log('\nFAILURES:\n  ' + failures.join('\n  ')); process.exitCode = 1; }
else console.log('\nAll checks passed.');
