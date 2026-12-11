// Garage tuning maths (agent PHYS): tune object → tuned car spec, part catalogue for the UI, quick stat estimates.
//
// A tune is a plain JSON object (see CONTRACTS.md): looks (paint, rimStyle, rimColor, spoiler, tint, rideHeight, camber)
// + performance (engine 0..3, weight 0..2, tyres 0..2, suspension 0..2, brakes 0..2, gearing -1..+1).
// applyTune() never mutates CARS: it returns a deep copy with the physics fields changed.
// Ride height: the wheel anchors (dims.cgHeight) are left alone so the visuals stay consistent; the physics reads
// `suspension.rideHeight` (body/CoM offset relative to the wheels: lower = less load transfer = more grip/stability,
// less travel and less ground clearance = bottoming on bumps). Camber is visual only.

import * as THREE from 'three';
import { Vehicle } from '../physics/vehicle.js';

const GRAVITY = 9.81;
const AIR_DENSITY = 1.225;
const RPM_PER_RADS = 30 / Math.PI;
const DRIVE_EFFICIENCY = 0.88; // keep in sync with TUNING.driveEfficiency in physics/vehicle.js

export const TUNE_LIMITS = {
  engine: [0, 3], weight: [0, 2], tyres: [0, 2], suspension: [0, 2], brakes: [0, 2],
  gearing: [-1, 1], rideHeight: [-0.06, 0.04], camber: [0, 8], tint: [0, 1],
};

const ENGINE_TORQUE = [1.0, 1.12, 1.27, 1.45];
const ENGINE_REV_GAIN = [0, 0, 100, 300];   // rpm added to redline / limiter
const WEIGHT_MASS = [1.0, 0.95, 0.90];
const TYRE_GRIP = [1.0, 1.07, 1.15];
const SUSP_SPRING = [1.0, 1.18, 1.36];
const SUSP_DAMPER = [1.0, 1.2, 1.4];
const SUSP_ARB = [1.0, 1.3, 1.6];
const SUSP_LOADSENS = [1.0, 0.88, 0.76];    // better camber control / load distribution → slightly more grip
const BRAKE_TORQUE = [1.0, 1.15, 1.3];

/** Garage part catalogue: Czech names + one-line descriptions, index = level. */
export const PERF_PARTS = {
  engine: [
    { name: 'Sériový', desc: 'Tovární motor bez úprav.' },
    { name: 'Stage 1', desc: 'Přeprogramovaná řídicí jednotka a sportovní sání. +12 % točivého momentu.' },
    { name: 'Stage 2', desc: 'Sportovní výfuk, větší chladič a ostřejší vačky. +27 % momentu, o kousek vyšší otáčky.' },
    { name: 'Stage 3', desc: 'Kompletně postavený závodní motor. +45 % momentu a o 300 ot/min vyšší omezovač.' },
  ],
  weight: [
    { name: 'Sériová', desc: 'Plná výbava, klimatizace i zadní sedačky.' },
    { name: 'Odlehčení', desc: 'Lehčí sedačky, pryč koberce a zadní lavice. −5 % hmotnosti.' },
    { name: 'Závodní', desc: 'Karbonová kapota a dveře, lexanová okna, holý interiér. −10 % hmotnosti.' },
  ],
  tyres: [
    { name: 'Sériové', desc: 'Univerzální silniční pneumatiky.' },
    { name: 'Sportovní', desc: 'Měkčí směs pro asfalt. +7 % přilnavosti, mimo silnici o něco horší.' },
    { name: 'Semi-slick', desc: 'Závodní směs. +15 % přilnavosti na asfaltu, v trávě a na šotolině kloužou.' },
  ],
  suspension: [
    { name: 'Sériový', desc: 'Komfortní tovární podvozek.' },
    { name: 'Sportovní', desc: 'Tužší pružiny, tlumiče a stabilizátory. Méně se naklání, ostřejší reakce.' },
    { name: 'Závodní', desc: 'Stavitelné coilovery a tuhé stabilizátory. Maximum přilnavosti, tvrdé na nerovnostech.' },
  ],
  brakes: [
    { name: 'Sériové', desc: 'Tovární kotouče a destičky.' },
    { name: 'Sportovní', desc: 'Větší kotouče a sportovní destičky. +15 % brzdné síly.' },
    { name: 'Závodní', desc: 'Karbon-keramické kotouče a šestipístkové třmeny. +30 % brzdné síly.' },
  ],
};

/** Gearing slider (-1..+1) description for the UI (extra, beyond the contract). */
export const GEARING = {
  min: -1, max: 1, step: 0.1,
  labels: ['Krátké', 'Sériové', 'Dlouhé'],
  desc: 'Stálý převod: krátký = rychlejší zrychlení, dlouhý = vyšší maximální rychlost.',
};

function clampNum(x, a, b, def) {
  x = +x;
  if (!Number.isFinite(x)) return def;
  return x < a ? a : x > b ? b : x;
}
function level(x, max) { return Math.round(clampNum(x, 0, max, 0)); }

function deepCopy(o) {
  return typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o));
}

/** Default (stock) tune for a car. */
export function defaultTune(spec) {
  return {
    paint: (spec && spec.paints && spec.paints[0]) || '#cccccc',
    rimStyle: 0, rimColor: '#c8ccd2', spoiler: 'none', tint: 0,
    rideHeight: 0, camber: 0,
    engine: 0, weight: 0, tyres: 0, suspension: 0, brakes: 0, gearing: 0,
  };
}

/** Tuned copy of `spec` (never mutates the input). Unknown / missing tune fields = stock. */
export function applyTune(spec, tune) {
  const s = deepCopy(spec);
  const t = tune || {};
  const eng = level(t.engine, 3), wt = level(t.weight, 2), ty = level(t.tyres, 2);
  const su = level(t.suspension, 2), br = level(t.brakes, 2);
  const gearing = clampNum(t.gearing, -1, 1, 0);
  const rh = clampNum(t.rideHeight, -0.06, 0.04, 0);
  s.tune = { engine: eng, weight: wt, tyres: ty, suspension: su, brakes: br, gearing, rideHeight: rh };

  // ---- engine: torque × factor; stage 2/3 also rev a little higher (curve stretched above the torque peak) ----
  {
    const e = s.engine;
    const k = ENGINE_TORQUE[eng];
    const gain = ENGINE_REV_GAIN[eng];
    let peakRpm = e.torqueCurve[0][0], peakT = 0;
    for (const [r, tq] of e.torqueCurve) if (tq > peakT) { peakT = tq; peakRpm = r; }
    const oldTop = e.maxRpm;
    const newTop = e.maxRpm + gain;
    const stretch = oldTop > peakRpm ? (newTop - peakRpm) / (oldTop - peakRpm) : 1;
    e.torqueCurve = e.torqueCurve.map(([r, tq]) => [r > peakRpm ? Math.round(peakRpm + (r - peakRpm) * stretch) : r, tq * k]);
    e.redline += gain;
    e.maxRpm = newTop;
    if (eng >= 2) e.inertia *= 0.92; // lighter flywheel / internals → revs up quicker
  }
  // ---- weight ----
  s.mass = Math.round(s.mass * WEIGHT_MASS[wt]);
  // ---- tyres ----
  {
    const tr = s.tires;
    tr.grip *= TYRE_GRIP[ty];
    const off = tr.offroad || 0;
    if (ty === 1) tr.offroad = off * 0.4 - 0.1;
    else if (ty === 2) {
      tr.offroad = -0.45;
      tr.peakSlipAngle *= 0.94;               // sharper, less forgiving
      tr.falloff = (tr.falloff ?? 1.4) + 0.2;
    }
  }
  // ---- suspension ----
  {
    const sp = s.suspension;
    sp.stiffness = sp.stiffness.map((x) => x * SUSP_SPRING[su]);
    sp.damping = sp.damping.map((x) => x * SUSP_DAMPER[su]);
    sp.antiRoll = sp.antiRoll.map((x) => x * SUSP_ARB[su]);
    s.tires.loadSensitivity = (s.tires.loadSensitivity ?? 0.12) * SUSP_LOADSENS[su];
    // ride height: lower = lower CoM (physics), less travel, more ground effect; higher = the opposite
    sp.rideHeight = rh;
    sp.travel *= 1 + rh * 2.5;
    s.aero.downforce *= 1 - rh * 2;
  }
  // ---- brakes ----
  s.brakes.maxTorque *= BRAKE_TORQUE[br];
  // ---- gearing: +1 = longer (final × 0.88) ----
  s.gearbox.final *= 1 - 0.12 * gearing;
  return s;
}

// ------------------------------------------------------------------------------------------------------------
// Quick stat estimates for the garage bars (pure maths, ~0.1 ms). Calibrated against tools/simtest.mjs.
// ------------------------------------------------------------------------------------------------------------

function torqueAt(curve, rpm) {
  if (rpm <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    if (rpm <= curve[i][0]) {
      const a = curve[i - 1], b = curve[i];
      return a[1] + (b[1] - a[1]) * (rpm - a[0]) / (b[0] - a[0]);
    }
  }
  const last = curve[curve.length - 1];
  return Math.max(0, last[1] * (1 - (rpm - last[0]) / 800));
}

const ROLLING = 0.015; // asphalt rolling resistance coefficient (maps use ~0.015)

// Flat asphalt test plane for the launch / braking run.
const FLAT = {
  sample(x, z, out) { out.height = 0; out.normal.set(0, 1, 0); out.surface = 'asphalt'; out.grip = 1; out.rolling = ROLLING; return out; },
  collide() { return null; },
};
const _origin = new THREE.Vector3();
const _ctl = { throttle: 0, brake: 0, steer: 0, handbrake: 0, clutch: 0 };
const _runCache = new Map();

/** 0-100 km/h time and 100-0 braking distance from the actual physics (cached per physics spec). */
function launchRun(spec) {
  const key = JSON.stringify([spec.drive, spec.mass, spec.inertiaScale, spec.dims, spec.engine, spec.gearbox,
    spec.suspension, spec.tires, spec.aero, spec.brakes, spec.steering]);
  const hit = _runCache.get(key);
  if (hit) return hit;
  const DT = 1 / 120;
  const v = new Vehicle(spec, FLAT);
  v.reset(_origin, 0);
  _ctl.throttle = 0; _ctl.brake = 0;
  for (let i = 0; i < 30; i++) v.step(DT, _ctl);
  _ctl.throttle = 1;
  let t = 0, t100 = 25;
  for (let i = 0; i < 120 * 25; i++) {
    v.step(DT, _ctl); t += DT;
    if (v.speed >= 100 / 3.6) { t100 = t; break; }
  }
  _ctl.throttle = 0; _ctl.brake = 1;
  const x0 = v.position.x, z0 = v.position.z;
  for (let i = 0; i < 120 * 8 && v.speed > 0.3; i++) v.step(DT, _ctl);
  const brake100 = Math.hypot(v.position.x - x0, v.position.z - z0);
  _ctl.brake = 0;
  const res = { t100, brake100 };
  if (_runCache.size > 64) _runCache.clear();
  _runCache.set(key, res);
  return res;
}

/**
 * Fast estimates for the UI: { powerKw, torqueNm, massKg, topSpeedKmh, zeroTo100, grip }
 * + extras { brake100 (m), lateralG }.
 */
export function carStats(spec) {
  const e = spec.engine, gb = spec.gearbox, d = spec.dims, tr = spec.tires, aero = spec.aero;
  const m = spec.mass;
  const r = d.wheelRadius;
  // power / torque
  let powerW = 0, torque = 0;
  for (let rpm = e.idleRpm; rpm <= e.maxRpm; rpm += 50) {
    const tq = torqueAt(e.torqueCurve, rpm);
    if (tq > torque) torque = tq;
    const p = tq * rpm / RPM_PER_RADS;
    if (p > powerW) powerW = p;
  }
  const kDrag = 0.5 * AIR_DENSITY * aero.cd * aero.frontalArea;
  const kDown = 0.5 * AIR_DENSITY * (aero.downforce || 0);
  const nG = gb.ratios.length - 1;
  const resist = (v) => kDrag * v * v + ROLLING * (m * GRAVITY + kDown * v * v);
  const driveForce = (g, v) => {
    const R = gb.ratios[g] * gb.final;
    const rpm = v / r * R * RPM_PER_RADS;
    if (rpm > e.maxRpm) return -1;
    return torqueAt(e.torqueCurve, Math.max(rpm, e.idleRpm)) * R * DRIVE_EFFICIENCY / r;
  };

  // ---- top speed: highest speed where some gear still out-pulls drag + rolling, capped by the limiter ----
  let vTop = 0;
  for (let g = 1; g <= nG; g++) {
    const R = gb.ratios[g] * gb.final;
    const vLim = e.maxRpm / RPM_PER_RADS / R * r;
    let lo = 1, hi = vLim;
    if (driveForce(g, hi * 0.999) >= resist(hi * 0.999)) { vTop = Math.max(vTop, vLim * 0.995); continue; }
    if (driveForce(g, vLim * 0.5) < resist(vLim * 0.5)) continue;
    lo = vLim * 0.5;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (driveForce(g, mid) >= resist(mid)) lo = mid; else hi = mid;
    }
    vTop = Math.max(vTop, lo);
  }

  // ---- 0-100 and 100-0: run the real vehicle model on a flat asphalt plane (≈ 1-3 ms, memoised) ----
  const { t100, brake100 } = launchRun(spec);

  // ---- lateral grip estimate at 150 km/h (tyres + downforce) ----
  const vLat = 150 / 3.6;
  const lateralG = tr.grip * (1 + kDown * vLat * vLat / (m * GRAVITY)) * 0.9;

  return {
    powerKw: Math.round(powerW / 1000),
    torqueNm: Math.round(torque),
    massKg: Math.round(m),
    topSpeedKmh: Math.round(vTop * 3.6),
    zeroTo100: Math.round(t100 * 100) / 100,
    grip: Math.round(tr.grip * 100) / 100,
    brake100: Math.round(brake100 * 10) / 10,
    lateralG: Math.round(lateralG * 100) / 100,
  };
}
