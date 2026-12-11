// Per-sample track annotations: elevation, curbs, run-off, barriers, racing line, sectors.
// Pure math – no THREE – so it can be unit-tested in node.
import { buildCenterline, rotateToStart, controlPoints, centerOffset, smoothCyclic, HALF_WIDTH, CURB_WIDTH, TRACK_WIDTH } from './trackLayout.js';

// Start line in raw design coordinates (on the main straight, ~300 m after the final corner).
const START_RAW = [-380, 386];

// Run-off / barrier features in racing-direction arc length (m from the start line).
// side: +1 = right of travel direction, -1 = left.
export const GRAVEL = [
  { s0: 760, s1: 995, side: 1, width: 22 },    // T1 outside (end of the 1 km straight)
  { s0: 1190, s1: 1345, side: -1, width: 14 }, // fast right after the blind crest
  { s0: 1735, s1: 1905, side: 1, width: 24 },  // hairpin
  { s0: 1940, s1: 2085, side: -1, width: 13 }, // right kink after the hairpin
  { s0: 3300, s1: 3425, side: 1, width: 16 },  // west flick (left part)
  { s0: 3795, s1: 3940, side: 1, width: 22 },  // final corner
];

// Barriers ONLY at the dangerous outside-of-corner spots. `offset` = metres beyond the road edge.
export const BARRIERS = [
  { type: 'tyres', s0: 790, s1: 965, side: 1, offset: 23.5 },
  { type: 'armco', s0: 1175, s1: 1360, side: -1, offset: 15.5 },
  { type: 'tyres', s0: 1765, s1: 1895, side: 1, offset: 25.5 },
  { type: 'tyres', s0: 3815, s1: 3925, side: 1, offset: 23.5 },
  { type: 'armco', s0: 3305, s1: 3415, side: 1, offset: 17.5 },
];

// Paddock: pit lane (left side) + grandstand (right side) along the main straight.
export const PADDOCK = { s0: -260, s1: 420, pitLane: [-25, -10.5], wall: -9.6, flatHalf: 58 };

// Sector checkpoints as lap fractions (start line = 0).
export const CHECKPOINTS = [0.33, 0.66];

const GRAVEL_MAX = Math.max(...GRAVEL.map((g) => g.width));

/** Cyclic distance helper: true if s lies in [s0, s1] modulo length (s0 may be negative). */
function inRange(s, s0, s1, L) {
  let d = s - s0;
  d = ((d % L) + L) % L;
  return d <= s1 - s0;
}

/**
 * Builds the complete track description.
 * @param {(x:number,z:number)=>number} naturalHeight  terrain height function WITHOUT the track
 */
export function buildTrackData(naturalHeight) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let cl = buildCenterline(controlPoints());
  const off = centerOffset();
  cl = rotateToStart(cl, START_RAW[0] - off[0], START_RAW[1] - off[1]);
  const n = cl.n, ds = cl.spacing, L = cl.length;
  for (let i = 0; i < n; i++) {
    if (cl.x[i] < minX) minX = cl.x[i]; if (cl.x[i] > maxX) maxX = cl.x[i];
    if (cl.z[i] < minZ) minZ = cl.z[i]; if (cl.z[i] > maxZ) maxZ = cl.z[i];
  }

  // ---- elevation: heavily smoothed natural terrain along the centreline ----
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) raw[i] = naturalHeight(cl.x[i], cl.z[i]);
  let y = smoothCyclic(raw, 22); // sigma 22 samples ≈ 44 m
  // flatten the paddock straight a bit more (gentle constant grade)
  const yFlat = smoothCyclic(y, 60);
  for (let i = 0; i < n; i++) {
    const s = i * ds;
    if (inRange(s, PADDOCK.s0 - 150, PADDOCK.s1 + 150, L)) {
      const a = Math.min(sDist(s, PADDOCK.s0 - 150, L), sDist(s, PADDOCK.s1 + 150, L));
      const w = Math.min(1, a / 120);
      y[i] = y[i] * (1 - w) + yFlat[i] * w;
    }
  }
  y = smoothCyclic(y, 10);

  // ---- per-sample annotations ----
  const curbL = new Uint8Array(n), curbR = new Uint8Array(n);
  const gravelL = new Float32Array(n), gravelR = new Float32Array(n);
  const flatHalf = new Float32Array(n);
  const kAbs = new Float64Array(n);
  const kS = smoothCyclic(cl.k, 4);
  for (let i = 0; i < n; i++) kAbs[i] = Math.abs(kS[i]);

  // curbs: inside (apex) of every corner tighter than ~230 m; outside at the exit of tight corners
  for (let i = 0; i < n; i++) {
    const k = kS[i];
    if (Math.abs(k) > 1 / 230) {
      if (k > 0) curbL[i] = 1; else curbR[i] = 1;
    }
  }
  // tight-corner exit curbs on the outside (r < 70 m): mark samples after the apex while curvature decays
  for (let i = 0; i < n; i++) {
    const k = kS[i];
    if (Math.abs(k) > 1 / 70) {
      for (let j = 0; j < 22; j++) {
        const m = (i + j) % n;
        if (Math.abs(kS[m]) < 1 / 400) break;
        if (Math.abs(kS[m]) < Math.abs(k) * 0.98 || j > 8) { if (k > 0) curbR[m] = 1; else curbL[m] = 1; }
      }
    }
  }
  // extend curbs a few samples at both ends and remove tiny fragments
  extendMask(curbL, 3); extendMask(curbR, 3);
  pruneMask(curbL, 8); pruneMask(curbR, 8);

  for (let i = 0; i < n; i++) {
    const s = i * ds;
    flatHalf[i] = HALF_WIDTH + CURB_WIDTH + 3;
    for (const g of GRAVEL) {
      if (inRange(s, g.s0 - 25, g.s1 + 25, L)) {
        // taper the gravel trap in/out over 25 m
        const a = Math.min(sDist(s, g.s0 - 25, L), sDist(s, g.s1 + 25, L));
        const w = g.width * Math.min(1, a / 25);
        if (g.side > 0) gravelR[i] = Math.max(gravelR[i], w); else gravelL[i] = Math.max(gravelL[i], w);
        flatHalf[i] = Math.max(flatHalf[i], HALF_WIDTH + w + 4);
      }
    }
    if (inRange(s, PADDOCK.s0 - 60, PADDOCK.s1 + 60, L)) {
      const a = Math.min(sDist(s, PADDOCK.s0 - 60, L), sDist(s, PADDOCK.s1 + 60, L));
      flatHalf[i] = Math.max(flatHalf[i], HALF_WIDTH + 4 + (PADDOCK.flatHalf - HALF_WIDTH - 4) * Math.min(1, a / 60));
    }
  }
  const fl = smoothCyclic(flatHalf, 6);
  for (let i = 0; i < n; i++) flatHalf[i] = Math.max(flatHalf[i], fl[i]);

  // ---- racing line (visual rubber only): difference-of-gaussians of curvature, + = left ----
  const kSmall = smoothCyclic(cl.k, 10), kLarge = smoothCyclic(cl.k, 45);
  const line = new Float32Array(n);
  for (let i = 0; i < n; i++) line[i] = (HALF_WIDTH - 1.6) * Math.tanh((kSmall[i] - kLarge[i]) * 420);
  const lineS = smoothCyclic(line, 8);
  for (let i = 0; i < n; i++) line[i] = lineS[i];

  // ---- grid slots (staggered, pole on the left = inside of T1) ----
  const grid = [];
  for (let k = 0; k < 10; k++) grid.push({ s: -12 - k * 8, lat: k % 2 === 0 ? -3 : 3 });

  return {
    n, ds, length: L, width: TRACK_WIDTH, halfWidth: HALF_WIDTH, curbWidth: CURB_WIDTH,
    x: Float32Array.from(cl.x), z: Float32Array.from(cl.z), y: Float32Array.from(y),
    tx: Float32Array.from(cl.tx), tz: Float32Array.from(cl.tz), k: Float32Array.from(kS),
    curbL, curbR, gravelL, gravelR, flatHalf, racingLine: line, kAbs,
    bbox: { minX, maxX, minZ, maxZ },
    gravelMax: GRAVEL_MAX,
    gravel: GRAVEL, barriers: BARRIERS, paddock: PADDOCK, checkpoints: CHECKPOINTS, grid,
    inRange: (s, s0, s1) => inRange(s, s0, s1, L),
  };
}

function sDist(s, s0, L) {
  let d = Math.abs(s - s0) % L;
  return Math.min(d, L - d);
}

function extendMask(m, k) {
  const n = m.length, src = Uint8Array.from(m);
  for (let i = 0; i < n; i++) if (src[i]) for (let j = -k; j <= k; j++) m[(i + j + n) % n] = 1;
}
function pruneMask(m, minLen) {
  const n = m.length;
  let start = -1;
  // find a zero to start scanning from
  let z0 = 0; while (z0 < n && m[z0]) z0++;
  if (z0 === n) return;
  for (let c = 1; c <= n; c++) {
    const i = (z0 + c) % n;
    if (m[i] && start < 0) start = c;
    if (!m[i] && start >= 0) {
      if (c - start < minLen) for (let j = start; j < c; j++) m[(z0 + j) % n] = 0;
      start = -1;
    }
  }
}
