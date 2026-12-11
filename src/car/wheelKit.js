// Low-poly wheels: faceted tyre (10–14 sides), per-style rims, brake disc + caliper.
// Local frame: axle along X, outer face towards +X, centre at the origin.
//   spin  geometry: buckets [trim (tyre, lug nuts – vertex coloured), rim (tinted by rim colour)]
//   brake geometry: bucket  [trim]  (backplate, disc, caliper – steers but does not spin)
// Geometries are cached per (radius, width, rimStyle, quality, caliper colour) and shared.
import { FlatBuilder, prism, ngon, chamferRect, lerp } from './geomKit.js';
import { K } from './carShapes.js';

const X = [1, 0, 0];
const cache = new Map();

const CALIPER = { hatch: [0.8, 0.06, 0.06], coupe: [0.95, 0.7, 0.05], muscle: [0.1, 0.1, 0.11], rally: [0.8, 0.06, 0.06], jdm: [0.95, 0.75, 0.1], super: [0.95, 0.75, 0.1] };

/** Ring in the wheel plane: annulus between r0 and r1 at axial x (faces +X or -X). */
function ring(fb, key, n, r0, r1, x, dir, col, phase) {
  for (let i = 0; i < n; i++) {
    const a0 = phase + (i / n) * Math.PI * 2, a1 = phase + ((i + 1) / n) * Math.PI * 2;
    const p = (r, a) => [x, Math.cos(a) * r, Math.sin(a) * r];
    if (r0 <= 1e-5) fb.triN(key, [x, 0, 0], p(r1, a0), p(r1, a1), [dir, 0, 0], col);
    else fb.quadN(key, p(r0, a0), p(r1, a0), p(r1, a1), p(r0, a1), [dir, 0, 0], col);
  }
}

/** Lathe of (r, x) profile points with n facets; each band faces away from `ref` ([r, x]), or towards it. */
function lathe(fb, key, n, prof, col, phase, ref, toward = false) {
  for (let k = 0; k < prof.length - 1; k++) {
    const [r0, x0] = prof[k], [r1, x1] = prof[k + 1];
    let nr = x1 - x0, nx = -(r1 - r0);
    const mr = (r0 + r1) / 2 - ref[0], mx = (x0 + x1) / 2 - ref[1];
    if (nr * mr + nx * mx < 0) { nr = -nr; nx = -nx; }
    if (toward) { nr = -nr; nx = -nx; }
    for (let i = 0; i < n; i++) {
      const a0 = phase + (i / n) * Math.PI * 2, a1 = phase + ((i + 1) / n) * Math.PI * 2;
      const am = (a0 + a1) / 2;
      const p = (r, x, a) => [x, Math.cos(a) * r, Math.sin(a) * r];
      fb.quadN(key, p(r0, x0, a0), p(r0, x0, a1), p(r1, x1, a1), p(r1, x1, a0), [nx, Math.cos(am) * nr, Math.sin(am) * nr], col);
    }
  }
}

/** Spoke: a tapered bar in the wheel plane from radius r0 (angle a0) to r1 (angle a1), axial x0→x1. */
function spoke(fb, key, r0, a0, x0, r1, a1, x1, w0, w1, t, col) {
  const p0 = [x0, Math.cos(a0) * r0, Math.sin(a0) * r0];
  const p1 = [x1, Math.cos(a1) * r1, Math.sin(a1) * r1];
  const dir = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  const w = [dir[0] / len, dir[1] / len, dir[2] / len];
  // u = tangential (in the wheel plane, ⟂ to the spoke), v = axial-ish
  let u = [0, -w[2], w[1]];
  const ul = Math.hypot(u[1], u[2]) || 1;
  u = [0, u[1] / ul, u[2] / ul];
  const v = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  prism(fb, key, { o: p0, u, v, w }, [[-w0 / 2, -t / 2], [w0 / 2, -t / 2], [w0 / 2, t / 2], [-w0 / 2, t / 2]], 0, len,
    { top: 1, col, ...(w1 !== w0 ? { top: w1 / w0 } : {}) });
}

function hub(fb, n, r, x0, x1, col) {
  prism(fb, 'rim', { o: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1], w: X }, ngon(n, r, Math.PI / n), x0, x1, { top: 0.8, col });
}

function lugs(fb, n, rr, x, size) {
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + 0.3;
    prism(fb, 'trim', { o: [0, Math.cos(a) * rr, Math.sin(a) * rr], u: [0, 1, 0], v: [0, 0, 1], w: X }, ngon(6, size, 0), x, x + 0.014, { col: K.mid, top: 0.75 });
  }
}

// Rim builders: (fb, P) with P = { R, hw, rimR, n, face, lo } → emit into 'rim' (and 'trim')
const RIMS = [
  // 0 – Pět paprsků: five wide tapered spokes, slight concave
  (fb, P) => {
    const { rimR, face, lo } = P;
    const hubR = rimR * 0.3;
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2 + Math.PI / 2;
      spoke(fb, 'rim', hubR * 0.8, a, face, rimR * 0.9, a, face - 0.03, rimR * 0.34, rimR * 0.2, 0.035, K.white);
    }
    hub(fb, 10, hubR, face - 0.03, face + 0.02, K.white);
    if (!lo) lugs(fb, 5, hubR * 0.62, face + 0.016, 0.012);
  },
  // 1 – Křížové (mesh): 10 crossing thin spokes + polished outer ring
  (fb, P) => {
    const { rimR, face, n, lo } = P;
    const hubR = rimR * 0.26;
    const m = lo ? 6 : 10;
    for (let k = 0; k < m; k++) {
      const a = (k / m) * Math.PI * 2;
      spoke(fb, 'rim', hubR * 0.9, a, face, rimR * 0.86, a + 0.42, face - 0.02, 0.022, 0.018, 0.02, K.white);
      spoke(fb, 'rim', hubR * 0.9, a, face - 0.006, rimR * 0.86, a - 0.42, face - 0.026, 0.022, 0.018, 0.02, K.white);
    }
    ring(fb, 'rim', n, rimR * 0.84, rimR * 0.92, face - 0.012, 1, K.white, Math.PI / n);
    hub(fb, 8, hubR, face - 0.03, face + 0.025, K.white);
    if (!lo) lugs(fb, 5, hubR * 0.6, face + 0.02, 0.011);
  },
  // 2 – Hluboká miska: deep polished dish lip + 4 flat spokes set back
  (fb, P) => {
    const { rimR, face, n, lo } = P;
    const deep = face - 0.07;
    // dish: cone from the lip down to the spoke plane (visible inside)
    lathe(fb, 'rim', n, [[rimR * 0.94, face + 0.004], [rimR * 0.7, deep]], K.chrome, Math.PI / n, [rimR * 1.2, deep - 0.05]);
    const hubR = rimR * 0.3;
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
      spoke(fb, 'rim', hubR * 0.8, a, deep, rimR * 0.72, a, deep, rimR * 0.4, rimR * 0.32, 0.03, K.white);
    }
    hub(fb, 8, hubR, deep - 0.02, deep + 0.035, K.white);
    if (!lo) lugs(fb, 4, hubR * 0.6, deep + 0.03, 0.012);
  },
  // 3 – Turbína: closed disc with raised angled fan blades
  (fb, P) => {
    const { rimR, face, n, lo } = P;
    ring(fb, 'rim', n, rimR * 0.24, rimR * 0.93, face - 0.03, 1, K.shade, Math.PI / n);
    const m = lo ? 6 : 10;
    for (let k = 0; k < m; k++) {
      const a0 = (k / m) * Math.PI * 2;
      const a1 = a0 + 0.42;
      const r0 = rimR * 0.3, r1 = rimR * 0.9;
      const p = (r, a, x) => [x, Math.cos(a) * r, Math.sin(a) * r];
      // blade = triangular ridge: base edge on the disc, top edge raised on the leading side
      const b0 = p(r0, a0, face - 0.03), b1 = p(r1, a1, face - 0.03);
      const t0 = p(r0, a0 + 0.1, face + 0.006), t1 = p(r1, a1 + 0.05, face + 0.006);
      const c0 = p(r0, a0 + 0.3, face - 0.03), c1 = p(r1, a1 + 0.28, face - 0.03);
      fb.quadN('rim', b0, b1, t1, t0, [0.3, Math.cos(a0 - 1.2), Math.sin(a0 - 1.2)], K.white);
      fb.quadN('rim', t0, t1, c1, c0, [1, Math.cos(a0 + 1.6) * 0.3, Math.sin(a0 + 1.6) * 0.3], K.chrome);
    }
    hub(fb, 8, rimR * 0.25, face - 0.035, face + 0.03, K.white);
    if (!lo) lugs(fb, 5, rimR * 0.15, face + 0.025, 0.01);
  },
  // 4 – Vícepaprsek: 12 slim straight spokes
  (fb, P) => {
    const { rimR, face, lo } = P;
    const hubR = rimR * 0.28;
    const m = lo ? 8 : 12;
    for (let k = 0; k < m; k++) {
      const a = (k / m) * Math.PI * 2;
      spoke(fb, 'rim', hubR * 0.85, a, face, rimR * 0.9, a, face - 0.035, 0.034, 0.024, 0.026, K.white);
    }
    hub(fb, 12, hubR, face - 0.03, face + 0.02, K.white);
    if (!lo) lugs(fb, 5, hubR * 0.6, face + 0.016, 0.011);
  },
  // 5 – Rallye 6: chunky flat 6-spoke with a closed centre plate
  (fb, P) => {
    const { rimR, face, n, lo } = P;
    ring(fb, 'rim', n, 0, rimR * 0.46, face - 0.012, 1, K.white, Math.PI / n);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
      spoke(fb, 'rim', rimR * 0.4, a, face - 0.012, rimR * 0.9, a, face - 0.03, rimR * 0.36, rimR * 0.42, 0.03, K.white);
    }
    hub(fb, 6, rimR * 0.2, face - 0.01, face + 0.03, K.white);
    if (!lo) lugs(fb, 4, rimR * 0.3, face - 0.004, 0.013);
  },
  // 6 – Ocelový: steel wheel, flat disc with slots + small hub cap
  (fb, P) => {
    const { rimR, face, n } = P;
    ring(fb, 'rim', n, rimR * 0.22, rimR * 0.93, face - 0.035, 1, K.shade, Math.PI / n);
    lathe(fb, 'rim', n, [[rimR * 0.93, face - 0.035], [rimR * 0.62, face - 0.01]], K.white, Math.PI / n, [rimR * 0.5, face - 0.1]);
    ring(fb, 'rim', n, rimR * 0.22, rimR * 0.62, face - 0.01, 1, K.white, Math.PI / n);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const f = { o: [face - 0.008, Math.cos(a) * rimR * 0.48, Math.sin(a) * rimR * 0.48], u: [0, -Math.sin(a), Math.cos(a)], v: [0, Math.cos(a), Math.sin(a)], w: X };
      prism(fb, 'trim', f, chamferRect(0.03, 0.017, 0.008), 0, 0.003, { col: K.black, caps: 'top' });
    }
    hub(fb, 8, rimR * 0.22, face - 0.01, face + 0.03, K.chrome);
  },
];

export const RIM_COUNT = RIMS.length;

export function buildWheelGeometries(spec, rimStyle = 0, quality = 'medium') {
  const d = spec.dims;
  const rs = ((rimStyle | 0) % RIMS.length + RIMS.length) % RIMS.length;
  const key = `${d.wheelRadius}|${d.wheelWidth}|${rs}|${quality}|${spec.style}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const lo = quality === 'low', hi = quality === 'high';
  const n = lo ? 10 : hi ? 14 : 12;
  const R = d.wheelRadius * 1.01, hw = d.wheelWidth / 2 + 0.03; // chunkier than the physics (STYLE: exaggerate)
  const rimR = R * (spec.style === 'rally' ? 0.64 : spec.style === 'muscle' ? 0.68 : 0.72);
  const face = hw * 0.55;
  const ph = Math.PI / n;

  const fb = new FlatBuilder();
  // ---- tyre: sidewall bulge + flat tread band, all faceted ----
  const tyreCol = K.black, side = [0.06, 0.062, 0.066];
  const tc = [(R + rimR) / 2, 0];
  lathe(fb, 'trim', n, [[rimR * 1.02, hw * 0.86], [R - 0.045, hw], [R - 0.012, hw * 0.94], [R, hw * 0.8]], side, ph, tc);
  lathe(fb, 'trim', n, [[R, hw * 0.8], [R, -hw * 0.8]], tyreCol, ph, tc);
  lathe(fb, 'trim', n, [[R, -hw * 0.8], [R - 0.012, -hw * 0.94], [R - 0.045, -hw], [rimR * 1.02, -hw * 0.86]], side, ph, tc);
  if (spec.style === 'rally' && !lo) {
    // chunky tread blocks
    for (let i = 0; i < n; i++) {
      const a = (i + 0.5) / n * Math.PI * 2 + ph;
      const f = { o: [0, Math.cos(a) * R, Math.sin(a) * R], u: [1, 0, 0], v: [0, -Math.sin(a), Math.cos(a)], w: [0, Math.cos(a), Math.sin(a)] };
      prism(fb, 'trim', f, chamferRect(hw * 0.5, 0.05, 0.01), -0.004, 0.012, { col: tyreCol, caps: 'top' });
    }
  }
  // ---- rim: outer lip + barrel ----
  lathe(fb, 'rim', n, [[rimR * 1.04, hw * 0.84], [rimR * 1.04, face + 0.02], [rimR * 0.95, face + 0.012]], K.white, ph, [rimR * 0.9, 0]);
  lathe(fb, 'rim', n, [[rimR * 0.94, face], [rimR * 0.94, -hw * 0.7]], [0.45, 0.45, 0.45], ph, [0, 0], true);
  RIMS[rs](fb, { R, hw, rimR, n, face, lo });
  const spin = fb.build(['trim', 'rim']);

  // ---- brake: dark backplate, faceted disc, caliper ----
  const bb = new FlatBuilder();
  const discR = rimR * 0.82;
  ring(bb, 'trim', n, 0, rimR * 0.93, -hw * 0.55, 1, [0.02, 0.02, 0.022], ph);
  ring(bb, 'trim', n, discR * 0.45, discR, -hw * 0.12, 1, [0.36, 0.37, 0.39], ph);
  lathe(bb, 'trim', n, [[discR, -hw * 0.12], [discR, -hw * 0.3]], [0.3, 0.3, 0.32], ph, [0, -hw * 0.2]);
  ring(bb, 'trim', n, 0, discR * 0.45, -hw * 0.08, 1, [0.25, 0.25, 0.27], ph);
  const cc = CALIPER[spec.style] || CALIPER.hatch;
  const a0 = Math.PI * 0.62, a1 = Math.PI * 0.95;
  const oc = (a, r) => [Math.cos(a) * r, Math.sin(a) * r];
  const cpoly = [oc(a0, discR * 0.66), oc(a0, discR * 1.1), oc(a1, discR * 1.1), oc(a1, discR * 0.66)];
  prism(bb, 'trim', { o: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1], w: X }, cpoly, -hw * 0.32, -hw * 0.02, { col: cc });
  const brake = bb.build(['trim']);
  const out = { spin, brake, tris: fb.triangles() + bb.triangles() };
  cache.set(key, out);
  return out;
}
