// Deterministic highway traffic model – pure maths, no Three.js, no per-frame allocations.
//
// State is a CLOSED-FORM function of (seed, roads, time): every client computes the same traffic from
// the shared clock without any network messages, late joiners evaluate `t` directly (no replay).
//
// Design ("conveyor lanes + overtaking holes"):
//  * Every road+direction is a *stream*. Each lane is a conveyor of N equally spaced slots (pitch P≈40 m)
//    moving at the lane speed  X_L(t) = φ_L·P + V_L·t + F(t)   (F = gentle common speed wave of the stream).
//    Inner lanes are faster. A vehicle sits in a slot and wanders a few metres inside it (closed-form
//    sinusoids, amplitude limited per vehicle length) → never closer than ~20 m bumper-to-bumper.
//  * Slots are split in 4 classes (k mod 4). In every lane that has a slower neighbour on its right,
//    class 0 is RESERVED for visitors from that slower lane. Other classes are "static" (fixed
//    occupancy from a hash) or "jumping".
//  * Jumping classes contain a few *holes*. A hole at slot U is filled by the vehicle from slot U-4:
//    that vehicle signals left, changes into a reserved slot of the faster lane exactly when the two
//    slots are aligned (lane change ~3.6 s, longitudinal speed blends smoothly), rides 4 relative slot
//    pitches (= it overtakes the 3 vehicles in between), signals right and changes back into slot U.
//    The hole therefore moves back by 4 slots per manoeuvre, on a fixed schedule (one departure every
//    8 lane-shifts), so the hole position, the identity of every vehicle (cyclic order is preserved →
//    closed-form label) and every manoeuvre are pure functions of time.
//  * Two holes never use the same reserved slot at overlapping times: checked analytically at
//    construction (integer congruence), conflicting candidates are dropped – deterministic.
//  * Trucks / buses only live in static classes (outer lanes); jumping classes hold cars only.
//
// Coordinates per stream: u = distance along the travel direction (0..Lv). Road s: dir +1 → s = u,
// dir −1 → s = Lr − u (wrapped on closed roads). Open roads use a virtual loop Lv = Lr + 2·OPEN_PAD and
// hide vehicles outside [0, Lr].

import { VEHICLE_TYPES, TYPE_TABLES, pickType, PAINTS, PAINTS_FLEET, TYPE } from './vehicleTypes.js';

export const SLOT_PITCH = 40;         // m, target slot spacing (density 1.0 → ~one vehicle per 47–53 m per lane)
export const LC_TIME = 3.6;           // s, lateral lane-change duration
export const SIGNAL_LEAD = 1.7;       // s, indicator before the wheels start to move
export const SPEED_BLEND = 6.0;       // s, longitudinal speed blend between lane speeds (gentle ≤ ~1.5 m/s²)
export const VIS_SAMPLE = 20;         // m, spacing of the visibility flag arrays (per road)
const JUMP = 4;                       // slots a manoeuvre advances
const PERIOD = 8;                     // lane-shifts between two departures of the same hole
const OPEN_PAD = 60;
const REC = 12;                       // floats per precomputed vehicle record
const TAU = Math.PI * 2;

// ------------------------------------------------------------------------------------------------
// Hashing (integer, identical in every JS engine)
// ------------------------------------------------------------------------------------------------
function mix(h) {
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}
export function hash4(a, b, c, d) {
  let h = mix((a | 0) ^ 0x9e3779b9);
  h = mix(h ^ (b | 0));
  h = mix(h ^ Math.imul(c | 0, 0x85ebca6b));
  h = mix(h ^ Math.imul(d | 0, 0xc2b2ae35));
  return h;
}
const r01 = (a, b, c, d) => hash4(a, b, c, d) / 4294967296;
export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const mod = (a, n) => ((a % n) + n) % n;

// Lane speed factors (× reference speed) by lanes per direction, index 0 = inner/fast lane.
const LANE_FACTORS = { 1: [0.92], 2: [1.0, 0.78], 3: [1.02, 0.85, 0.69], 4: [1.05, 0.93, 0.81, 0.69] };

// Class roles: 'R' reserved for visitors, 'S' static, 'J' jumping.
function classRoles(lane, n) {
  if (n === 1) return ['S', 'S', 'S', 'S'];
  if (lane === 0) return ['R', 'S', 'S', 'S'];
  if (lane === n - 1) return ['S', 'J', 'S', 'S'];
  return ['R', 'J', 'S', 'J'];
}
function laneTable(lane, n) {
  if (n === 1) return TYPE_TABLES.middle;
  if (lane === 0) return TYPE_TABLES.fast;
  if (lane === n - 1) return TYPE_TABLES.outer;
  return TYPE_TABLES.middle;
}

// ------------------------------------------------------------------------------------------------
export class TrafficModel {
  /**
   * @param roads  array of map.roads entries (only traffic roads), uses length, closed, lanesPerDir,
   *               laneLateral(dir, lane), speedLimit, id
   * @param seed   integer room seed
   */
  constructor(roads, seed = 1) {
    this.seed = seed >>> 0;
    this.roads = roads;
    this.streams = [];
    roads.forEach((road, ri) => {
      const n = Math.max(1, Math.min(4, road.lanesPerDir | 0 || 1));
      // one-way roads (ramps): laneLateral ignores dir → only the +s direction carries traffic
      const oneWay = !!road.oneWay || road.laneLateral(1, 0) === road.laneLateral(-1, 0);
      for (const dir of oneWay ? [1] : [1, -1]) this.streams.push(this._buildStream(road, ri, dir, n));
    });
  }

  _buildStream(road, roadIndex, dir, nLanes) {
    let n = nLanes;
    const idHash = hashString(String(road.id ?? roadIndex));
    const sKey = hash4(this.seed, idHash, dir + 7, 0x5157);
    const rng = mulberry(sKey);
    const Lr = road.length;
    const closed = !!road.closed;
    const Lv = closed ? Lr : Lr + 2 * OPEN_PAD;
    let N = 4 * Math.round(Lv / (4 * SLOT_PITCH));
    if (N > 0 && Lv / N < 36) N -= 4;             // never pack slots tighter than 36 m (semi + wander)
    if (N < 4) n = 0;                              // road too short for traffic → empty stream
    N = Math.max(4, N);
    const P = Lv / N;
    const M = N / 4;
    const streamIndex = this.streams.length;

    const vRef = Math.min(45, Math.max(14, road.speedLimit || 36)) * (0.97 + 0.06 * rng());
    const fac = LANE_FACTORS[Math.max(1, n)];
    const lanes = [];
    for (let L = 0; L < n; L++) {
      let V = vRef * fac[L];
      if (L > 0) {
        const dv = Math.min(8, Math.max(3.2, lanes[L - 1].V - V));
        V = lanes[L - 1].V - dv;
      }
      const roles = classRoles(L, n);
      const occ = new Uint8Array(N);
      const pOcc = L === 0 ? 0.86 : L === n - 1 ? 0.9 : 0.88;
      for (let k = 0; k < N; k++) if (roles[k & 3] === 'S') occ[k] = r01(sKey, L, k, 0x0cc) < pOcc ? 1 : 0;
      lanes.push({
        L, V, phi: rng() * N, roles, occ, roleCode: roles.map((r) => (r === 'R' ? 0 : r === 'S' ? 1 : 2)), table: laneTable(L, n),
        lat: road.laneLateral(dir, L),
        holes: [], holesByClass: [[], [], [], []], K: [M, M, M, M],
        // per-frame scratch
        holeTag: new Int32Array(N), excTag: new Int32Array(N), excHole: new Int16Array(N), blinkTag: new Int32Array(N),
        nu: 0, X: 0, U: 0, // runtime
      });
    }
    // Pair data + holes for every lane that can overtake into the next faster lane.
    for (let L = 1; L < n; L++) {
      const A = lanes[L], B = lanes[L - 1];
      A.dV = B.V - A.V;
      A.dphi = B.phi - A.phi;
      A.h = (LC_TIME / 2) * A.dV / P;           // half lane-change duration in shift units
      A.hl = (SPEED_BLEND / 2) * A.dV / P;      // half speed-blend duration in shift units
      A.sig = SIGNAL_LEAD * A.dV / P;
      const lim = JUMP + 2 * A.hl + 0.35;         // min shift distance between two uses of one reserved slot
      const conflict = (a, b) => {
        const dn = a.n0 - b.n0;
        const dW = (a.u0 - a.n0) - (b.u0 - b.n0);
        for (let d = Math.ceil((-lim - dn) / PERIOD); d <= Math.floor((lim - dn) / PERIOD); d++) {
          if (Math.abs(dn + PERIOD * d) >= lim) continue;
          if (mod(12 * d - dW, N) === 0) return true;
        }
        return false;
      };
      if (M < 10) continue;
      for (let cls = 0; cls < 4; cls++) {
        if (A.roles[cls] !== 'J') continue;
        const start = Math.floor(rng() * M);
        for (let q = start; q - start <= M - 4; q += 4 + Math.floor(rng() * 3)) {
          const u0 = cls + 4 * (q % M);
          const base = u0 & 3;
          const first = rng() < 0.5 ? 0 : 4;
          for (const off of [first, 4 - first]) {
            const cand = { cls, u0, n0: base + off, Q: 0, i: 0 };
            if (!A.holes.some((o) => conflict(o, cand))) {
              A.holes.push(cand);
              A.holesByClass[cls].push(cand);
              break;
            }
          }
        }
        A.K[cls] = M - A.holesByClass[cls].length;
      }
    }
    // Common speed wave (closed-form integral): F(t) = Σ a sin(w t + p)
    const wave = [];
    for (const [amp, per] of [[10, 150], [6, 70], [3, 37]]) {
      wave.push(amp * (0.6 + 0.4 * rng()), TAU / (per * (0.8 + 0.4 * rng())), rng() * TAU);
    }
    const st = { road, roadIndex, dir, closed, Lr, Lv, N, P, M, n, lanes, wave, streamIndex, sKey };
    // Per-vehicle constants (type, wander, paint, density key) precomputed once → no hashing per frame.
    let count = 0;
    for (const ln of lanes) for (let k = 0; k < N; k++) if (ln.roles[k & 3] === 'S' && ln.occ[k]) count++;
    for (const ln of lanes) for (let c = 0; c < 4; c++) if (ln.roles[c] === 'J') count += ln.K[c];
    st.rec = new Float64Array(count * REC);
    let ri = 0;
    for (const ln of lanes) {
      ln.srec = new Int32Array(N).fill(-1);
      ln.jrec = [null, null, null, null];
      for (let k = 0; k < N; k++) {
        if (ln.roles[k & 3] !== 'S' || !ln.occ[k]) continue;
        const uid = ((streamIndex * 8 + ln.L) * 4 + (k & 3)) * 1048576 + 524288 + k;
        this._makeRecord(st, ri, uid, ln.table); ln.srec[k] = ri++;
      }
      for (let c = 0; c < 4; c++) {
        if (ln.roles[c] !== 'J') continue;
        ln.jrec[c] = new Int32Array(ln.K[c]);
        for (let id = 0; id < ln.K[c]; id++) {
          const uid = ((streamIndex * 8 + ln.L) * 4 + c) * 1048576 + id;
          this._makeRecord(st, ri, uid, TYPE_TABLES.carOnly); ln.jrec[c][id] = ri++;
        }
      }
    }
    return st;
  }

  _makeRecord(st, ri, uid, table) {
    const R = st.rec, o = ri * REC, sk = st.sKey;
    const type = pickType(table, r01(uid, sk, 0x7e, 2));
    const sl = VEHICLE_TYPES[type].slack;
    const b = (r01(uid, sk, 3, 0) - 0.5) * sl * 0.7;
    const a1 = r01(uid, sk, 4, 0) * sl * 0.3;
    R[o] = uid;
    R[o + 1] = type;
    R[o + 2] = b;
    R[o + 3] = a1;
    R[o + 4] = (sl - Math.abs(b) - a1) * r01(uid, sk, 5, 0);
    R[o + 5] = TAU / (22 + 40 * r01(uid, sk, 6, 0));
    R[o + 6] = TAU / (60 + 90 * r01(uid, sk, 7, 0));
    R[o + 7] = TAU * r01(uid, sk, 8, 0);
    R[o + 8] = TAU * r01(uid, sk, 9, 0);
    const pal = type >= TYPE.van ? PAINTS_FLEET : PAINTS;
    R[o + 9] = pal[Math.floor(r01(uid, sk, 0xc0, 1) * pal.length)];
    R[o + 10] = r01(uid, sk, 0xc1, 1);
    R[o + 11] = r01(uid, sk, 0xde, 1);
  }

  /**
   * Evaluate all vehicles at time t.
   * @param t        shared clock (s)
   * @param flags    null (everything) or array per road index of Uint8Array visibility flags
   *                 (index = floor(s / VIS_SAMPLE)), null entry = road fully visible, undefined = skip road
   * @param density  0..1 – hides a stable hash subset of vehicles
   * @param out      { list: [], count } (objects reused)
   */
  evaluate(t, flags, density, out) {
    out.count = 0;
    this._stamp = (this._stamp | 0) + 1;
    if (this._stamp > 2e9) this._stamp = 1;
    for (let si = 0; si < this.streams.length; si++) {
      const st = this.streams[si];
      let fl = null;
      if (flags) {
        fl = flags[st.roadIndex];
        if (fl === undefined || fl === false) continue;
      }
      this._evalStream(st, t, fl, density, out);
    }
    return out.count;
  }

  _evalStream(st, t, fl, density, out) {
    const stamp = this._stamp;
    const { N, P, M, Lv, lanes, wave } = st;
    let F = 0, Fd = 0;
    for (let i = 0; i < wave.length; i += 3) {
      const a = wave[i], w = wave[i + 1], p = wave[i + 2];
      const x = w * t + p;
      F += a * Math.sin(x);
      Fd += a * w * Math.cos(x);
    }
    // conveyor positions + hole bookkeeping
    for (let L = 0; L < lanes.length; L++) {
      const ln = lanes[L];
      ln.X = mod(ln.phi * P + mod(ln.V * t, Lv) + F, Lv);
      ln.Vd = ln.V + Fd;
      if (!ln.holes.length) continue;
      const nu = ln.dphi + ln.dV * t / P;
      ln.nu = nu;
      for (let g = 0; g < ln.holes.length; g++) {
        const hl = ln.holes[g];
        const i = Math.floor((nu + ln.hl - hl.n0) / PERIOD);
        hl.i = i;
        const U = hl.u0 - JUMP * (i + 1);           // current (logical) hole slot, unwrapped
        hl.Q = (U - hl.cls) / 4;
        ln.holeTag[mod(U, N)] = stamp;
        const nDep = hl.n0 + PERIOD * i;
        hl.nDep = nDep;
        if (nu < nDep + JUMP + ln.hl) {               // excursion of the vehicle now owning slot U+4
          const k = mod(U + JUMP, N);
          ln.excTag[k] = stamp;
          ln.excHole[k] = g;
        }
        if (nu >= nDep + PERIOD - ln.h - ln.sig) ln.blinkTag[mod(U - JUMP, N)] = stamp; // next one signals
      }
    }
    const Lr = st.Lr, dirP = st.dir > 0, closed = st.closed, nfl = fl ? fl.length - 1 : 0, invS = 1 / VIS_SAMPLE;
    for (let L = 0; L < lanes.length; L++) {
      const ln = lanes[L];
      const X = ln.X, codes = ln.roleCode;
      for (let k = 0; k < N; k++) {
        const role = codes[k & 3];
        if (role === 0) continue;
        if (fl) {
          // cheap visibility pre-check of the slot centre (excursions are re-checked at their real position)
          let u = X + k * P;
          if (u >= Lv) u -= Lv;
          let sv = dirP ? (closed ? u : u - OPEN_PAD) : (closed ? Lr - u : Lr + OPEN_PAD - u);
          if (closed && sv < 0) sv += Lr;
          const fi = sv < 0 ? -1 : Math.floor(sv * invS);
          if ((fi < 0 || fi > nfl || fl[fi] !== 1) && (role !== 2 || ln.excTag[k] !== stamp)) continue;
        }
        let ri;
        let exc = -1;
        if (role === 1) {
          ri = ln.srec[k];
          if (ri < 0) continue;
        } else {
          if (ln.holeTag[k] === stamp) continue;
          if (ln.excTag[k] === stamp) exc = ln.excHole[k];
          const cls = k & 3, q = (k - cls) >> 2;
          const hs = ln.holesByClass[cls];
          let label = q;
          for (let g = 0; g < hs.length; g++) label -= Math.ceil((q - hs[g].Q) / M);
          ri = ln.jrec[cls][mod(label, ln.K[cls])];
        }
        const uBase = X + k * P;
        if (st.rec[ri * REC + 11] >= density) continue;
        this._emit(st, ln, k, ri, exc, t, uBase, fl, out);
      }
    }
  }

  _sFromU(st, u) {
    u = mod(u, st.Lv);
    if (st.closed) return st.dir > 0 ? u : mod(st.Lr - u, st.Lr);
    const s = st.dir > 0 ? u - OPEN_PAD : st.Lr + OPEN_PAD - u;
    return s;
  }

  _visible(st, u, fl) {
    const s = this._sFromU(st, u);
    if (s < 0 || s > st.Lr) return false;
    if (!fl) return true;
    return fl[Math.min(fl.length - 1, Math.floor(s / VIS_SAMPLE))] === 1;
  }

  _emit(st, ln, k, ri, exc, t, uBase, fl, out) {
    const R = st.rec, ro = ri * REC;
    const uid = R[ro], type = R[ro + 1];
    const T = VEHICLE_TYPES[type];
    // in-slot wander (closed form)
    const a1 = R[ro + 3], a2 = R[ro + 4], w1 = R[ro + 5], w2 = R[ro + 6];
    const x1 = w1 * t + R[ro + 7];
    const x2 = w2 * t + R[ro + 8];
    const o = R[ro + 2] + a1 * Math.sin(x1) + a2 * Math.sin(x2);
    const od = a1 * w1 * Math.cos(x1) + a2 * w2 * Math.cos(x2);

    let u = uBase + o, du = ln.Vd + od, lat = ln.lat, dlat = 0, signal = 0;
    if (exc >= 0) {
      // excursion: home lane A = ln, faster lane B = lanes[L-1]; logical slot k = target slot
      const hl = ln.holes[exc];
      const B = st.lanes[ln.L - 1];
      const nu = ln.nu, h = ln.h, hl2 = 2 * ln.hl, nDep = hl.nDep, nRet = nDep + JUMP;
      const dnudt = ln.dV / st.P;
      const uHome = ln.X + (k - JUMP) * st.P + o;   // slot the vehicle left (lane A)
      // longitudinal: speed blends vA→vB (and back) with a smoothstep; position = exact integral
      let gap = st.P * (nu - nDep);                   // = uB − uHome (exact, no wrap issues)
      du = B.Vd + od;
      if (nu < nDep + ln.hl) {
        const x = (nu - nDep + ln.hl) / hl2;
        gap = st.P * hl2 * x * x * x * (1 - 0.5 * x);
        du = ln.Vd + od + ln.dV * x * x * (3 - 2 * x);
      } else if (nu > nRet - ln.hl) {
        const x = (nu - nRet + ln.hl) / hl2;
        gap -= st.P * hl2 * x * x * x * (1 - 0.5 * x);
        du = B.Vd + od - ln.dV * x * x * (3 - 2 * x);
      }
      u = uHome + gap;
      // lateral
      const dLat = B.lat - ln.lat;
      if (nu < nDep + h) {
        signal = -1;
        if (nu > nDep - h) {
          const x = (nu - nDep + h) / (2 * h);
          lat = ln.lat + x * x * (3 - 2 * x) * dLat;
          dlat = 6 * x * (1 - x) * dnudt / (2 * h) * dLat;
        }
      } else if (nu < nRet - h) {
        lat = B.lat;
        if (nu >= nRet - h - ln.sig) signal = 1;
      } else {
        signal = 1;
        if (nu < nRet + h) {
          const x = (nu - nRet + h) / (2 * h);
          lat = B.lat - x * x * (3 - 2 * x) * dLat;
          dlat = -6 * x * (1 - x) * dnudt / (2 * h) * dLat;
        } else signal = 0;
      }
      if (fl !== null && !this._visible(st, u, fl)) return;
    } else if (ln.blinkTag[k] === this._stamp) {
      signal = -1;
    }
    const s = this._sFromU(st, u);
    if (!st.closed && (s < 0 || s > st.Lr)) return;

    let v = out.list[out.count];
    if (!v) { v = {}; out.list[out.count] = v; }
    out.count++;
    v.road = st.roadIndex;
    v.stream = st.streamIndex;
    v.dir = st.dir;
    v.s = s;
    v.lat = lat;
    v.speed = du;          // along travel direction
    v.latRate = dlat;      // d(lat)/dt in road lateral coordinates (+ = right of +s)
    v.signal = signal;     // -1 left, +1 right (travel frame), 0 none
    v.type = type;
    v.len = T.len; v.wid = T.wid; v.hgt = T.hgt;
    v.uid = uid;
    v.lane = ln.L;
    v.densityKey = R[ro + 11];
    v.paint = R[ro + 9];
    v.shade = R[ro + 10];   // extra per-vehicle variation (0..1)
  }
}
