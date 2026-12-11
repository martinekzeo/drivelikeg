// Headless vehicle-physics test bench (agent A).  `npm run simtest`
//
// Uses fake worlds (flat asphalt, 10% slope, grass, a wall) and reports per car:
// 0-100 km/h, vmax (60 s full throttle), 100-0 braking distance, steady-state lateral g at 80 km/h,
// stability checks (idle drift on flat, handbrake hold on 10% slope, drop test), handbrake-turn yaw,
// wall impact at 50 km/h, grass acceleration/grip and per-step CPU cost.

import * as THREE from 'three';
import { CARS } from '../src/data/cars.js';
import { Vehicle } from '../src/physics/vehicle.js';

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

// ---------------- run ----------------
const results = CARS.map(testCar);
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
  ['wall: impact speed [km/h]', (r) => f(r.wallImpactSpeed, 0)],
  ['wall: tunnelled', (r) => (r.wallTunnel ? 'YES' : 'no')],
  ['wall: impact strength', (r) => f(r.wallImpact, 2)],
  ['wall: speed 1 s after [km/h]', (r) => f(r.wallSpeedAfter, 1)],
  ['grass 0-100 [s]', (r) => f(r.grassT100, 2)],
  ['grass lat g @60', (r) => f(r.grassLatG, 2)],
  ['bumps+jump ok (12 s, dirt)', (r) => f(r.bumpyOk)],
  ['  airborne time [s]', (r) => f(r.bumpyAir, 2)],
  ['lane change @180 max β [deg]', (r) => f(r.laneBeta, 1)],
  ['idle max |v|,|ω| after settle', (r) => r.idleJitter.toExponential(1)],
  ['parking full-lock yaw chatter', (r) => r.parkChatter.toExponential(1)],
  ['drop/upside-down ok', (r) => f(r.dropOk)],
  ['reverse after 3 s brake [km/h]', (r) => f(r.reverseKmh, 1)],
];
const w0 = 32, w1 = 11;
console.log('\n' + 'metric'.padEnd(w0) + results.map((r) => r.car.padStart(w1)).join(''));
console.log('-'.repeat(w0 + w1 * results.length));
for (const [name, fn] of rows) console.log(name.padEnd(w0) + results.map((r) => String(fn(r)).padStart(w1)).join(''));

// Stability checks
for (const r of results) {
  if (r.idleDriftCm > 5) failures.push(`${r.car}: idle drift ${r.idleDriftCm.toFixed(1)} cm`);
  if (r.slopeHoldCm > 5) failures.push(`${r.car}: slope hold drift ${r.slopeHoldCm.toFixed(1)} cm`);
  if (r.wallTunnel) failures.push(`${r.car}: wall tunnelling`);
  if (!r.dropOk) failures.push(`${r.car}: drop test failed`);
  if (!r.bumpyOk) failures.push(`${r.car}: bumpy terrain test failed`);
  if (r.laneBeta > 15) failures.push(`${r.car}: lost it in the 180 km/h lane change`);
  if (r.catchSpun) failures.push(`${r.car}: keyboard drift not catchable`);
  if (!(r.hbYaw > r.noHbYaw + 10)) failures.push(`${r.car}: handbrake does not rotate the car`);
}

const ms = Math.max(...CARS.map(perf));
console.log(`\nper-step CPU cost (worst car): ${(ms * 1000).toFixed(1)} µs  (${(ms * 120).toFixed(2)} ms per 1 s of sim at 120 Hz)`);
if (failures.length) { console.log('\nFAILURES:\n  ' + failures.join('\n  ')); process.exitCode = 1; }
else console.log('\nAll stability checks passed.');
