// Circuit design: hand-placed control points + a closed centripetal Catmull-Rom spline,
// resampled to a uniform arc-length centreline. Pure math (no THREE), usable from node tests.
//
// The circuit ("Vlčí kopce" – an original fictional circuit) runs counter-clockwise seen from above
// (north = -Z). Sections, in racing order, starting at the start/finish line:
//   main straight (east) → T1 medium-fast left → east sweepers over a blind crest →
//   uphill hairpin (left) → right kink → north esses (downhill) → long fast left into a dip →
//   west-side left/right flick → final left onto the main straight.

export const TRACK_WIDTH = 12;
export const HALF_WIDTH = TRACK_WIDTH / 2;
export const CURB_WIDTH = 1.25;
export const SPACING = 2; // centreline sample spacing (m)

// Control points [x, z] in metres, racing order. The start line is placed separately (START_PARAM).
const RAW = [
  [-640, 380], [-420, 386], [-150, 386], [120, 382], [300, 376],     // main straight
  [420, 352], [492, 286], [520, 190],                               // T1 (left)
  [512, 70], [470, -40], [488, -150], [552, -250],                  // east sweepers + crest
  [618, -350], [646, -450], [640, -528], [608, -566], [572, -548],  // hairpin approach + hairpin
  [566, -496], [548, -452], [490, -430],                            // hairpin exit + right kink
  [380, -452], [272, -500], [160, -470], [50, -500], [-60, -462],   // north esses
  [-200, -470], [-360, -440], [-500, -370], [-600, -260],           // long left into the dip
  [-640, -130], [-610, -10], [-640, 110], [-700, 220],              // west side flick
  [-716, 318], [-690, 370],                                         // final left
];

/** Offset subtracted from raw design coordinates so the circuit is roughly centred on the origin. */
export function centerOffset() {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of RAW) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return [Math.round((minX + maxX) / 2), Math.round((minZ + maxZ) / 2)];
}

/** Returns the control points shifted so the circuit is roughly centred on the origin. */
export function controlPoints() {
  const [cx, cz] = centerOffset();
  return RAW.map(([x, z]) => [x - cx, z - cz]);
}

// Centripetal Catmull-Rom (Barry–Goldman pyramid) for one span P1→P2, t in [0,1].
function crPoint(p0, p1, p2, p3, u, out) {
  const alpha = 0.5;
  const d01 = Math.pow(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), alpha) || 1e-4;
  const d12 = Math.pow(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), alpha) || 1e-4;
  const d23 = Math.pow(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]), alpha) || 1e-4;
  const t0 = 0, t1 = d01, t2 = t1 + d12, t3 = t2 + d23;
  const t = t1 + (t2 - t1) * u;
  for (let k = 0; k < 2; k++) {
    const a1 = ((t1 - t) * p0[k] + (t - t0) * p1[k]) / (t1 - t0);
    const a2 = ((t2 - t) * p1[k] + (t - t1) * p2[k]) / (t2 - t1);
    const a3 = ((t3 - t) * p2[k] + (t - t2) * p3[k]) / (t3 - t2);
    const b1 = ((t2 - t) * a1 + (t - t0) * a2) / (t2 - t0);
    const b2 = ((t3 - t) * a2 + (t - t1) * a3) / (t3 - t1);
    out[k] = ((t2 - t) * b1 + (t - t1) * b2) / (t2 - t1);
  }
  return out;
}

/** Gaussian smoothing of a closed (cyclic) Float64/32 array, sigma in samples. */
export function smoothCyclic(arr, sigma) {
  const n = arr.length;
  const r = Math.ceil(sigma * 3);
  const w = new Float64Array(2 * r + 1);
  let ws = 0;
  for (let i = -r; i <= r; i++) { w[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); ws += w[i + r]; }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = -r; j <= r; j++) s += arr[(i + j + n * 4) % n] * w[j + r];
    out[i] = s / ws;
  }
  return out;
}

/**
 * Build the uniform centreline. Returns typed arrays:
 *  x, z (positions), tx, tz (unit tangent), k (signed curvature, + = left turn), n, length, spacing.
 * Index 0 is NOT yet the start line – see rotateToStart().
 */
export function buildCenterline(cps = controlPoints(), spacing = SPACING) {
  const n = cps.length;
  // 1. dense spline polyline
  const dense = [];
  const tmp = [0, 0];
  for (let i = 0; i < n; i++) {
    const p0 = cps[(i - 1 + n) % n], p1 = cps[i], p2 = cps[(i + 1) % n], p3 = cps[(i + 2) % n];
    const steps = Math.max(8, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 0.5));
    for (let s = 0; s < steps; s++) {
      crPoint(p0, p1, p2, p3, s / steps, tmp);
      dense.push(tmp[0], tmp[1]);
    }
  }
  // 2. arc-length resample
  const dn = dense.length / 2;
  const cum = new Float64Array(dn + 1);
  for (let i = 0; i < dn; i++) {
    const j = (i + 1) % dn;
    cum[i + 1] = cum[i] + Math.hypot(dense[j * 2] - dense[i * 2], dense[j * 2 + 1] - dense[i * 2 + 1]);
  }
  const total = cum[dn];
  const count = Math.round(total / spacing);
  let x = new Float64Array(count), z = new Float64Array(count);
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const s = (i / count) * total;
    while (cum[seg + 1] < s) seg++;
    const f = (s - cum[seg]) / (cum[seg + 1] - cum[seg]);
    const j = (seg + 1) % dn;
    x[i] = dense[seg * 2] + (dense[j * 2] - dense[seg * 2]) * f;
    z[i] = dense[seg * 2 + 1] + (dense[j * 2 + 1] - dense[seg * 2 + 1]) * f;
  }
  // 3. light smoothing → continuous curvature (removes C1 kinks at control points)
  x = smoothCyclic(x, 3);
  z = smoothCyclic(z, 3);
  // 4. re-resample exactly uniform after smoothing (smoothing shortens corners slightly)
  return resampleUniform(x, z, spacing);
}

function resampleUniform(xs, zs, spacing) {
  const n = xs.length;
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    cum[i + 1] = cum[i] + Math.hypot(xs[j] - xs[i], zs[j] - zs[i]);
  }
  const total = cum[n];
  const count = Math.round(total / spacing);
  const ds = total / count;
  const x = new Float64Array(count), z = new Float64Array(count);
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const s = i * ds;
    while (cum[seg + 1] < s) seg++;
    const f = (s - cum[seg]) / (cum[seg + 1] - cum[seg]);
    const j = (seg + 1) % n;
    x[i] = xs[seg] + (xs[j] - xs[seg]) * f;
    z[i] = zs[seg] + (zs[j] - zs[seg]) * f;
  }
  return finishCenterline(x, z, ds);
}

function finishCenterline(x, z, ds) {
  const n = x.length;
  const tx = new Float64Array(n), tz = new Float64Array(n), k = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i - 1 + n) % n, b = (i + 1) % n;
    const dx = x[b] - x[a], dz = z[b] - z[a];
    const l = Math.hypot(dx, dz);
    tx[i] = dx / l; tz[i] = dz / l;
  }
  for (let i = 0; i < n; i++) {
    const a = (i - 1 + n) % n, b = (i + 1) % n;
    // signed heading change per metre; heading measured so + = turning left (counter-clockwise from above, -Z = north)
    const ha = Math.atan2(tz[a], tx[a]), hb = Math.atan2(tz[b], tx[b]);
    let d = hb - ha;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    // atan2(z, x) increases when turning right (clockwise seen from +Y with Z south) → negate for "+ = left"
    k[i] = -d / (2 * ds);
  }
  return { x, z, tx, tz, k, n, spacing: ds, length: ds * n };
}

/** Rotate arrays so that index 0 is the sample closest to (sx, sz). */
export function rotateToStart(cl, sx, sz) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < cl.n; i++) {
    const d = (cl.x[i] - sx) ** 2 + (cl.z[i] - sz) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  const rot = (a) => {
    const o = new Float64Array(a.length);
    for (let i = 0; i < a.length; i++) o[i] = a[(i + best) % a.length];
    return o;
  };
  return { ...cl, x: rot(cl.x), z: rot(cl.z), tx: rot(cl.tx), tz: rot(cl.tz), k: rot(cl.k) };
}
