// Low-poly geometry toolkit for the car builder (flat shaded, vertex coloured).
//  - curve():       monotone cubic interpolation over key lists (no overshoot)
//  - FlatBuilder:   non-indexed triangle soup in per-material buckets → one BufferGeometry with groups,
//                   attributes position / normal (face) / color / lamp (+ optional absolute morph target)
//  - prism():       convex polygon extruded along a frame axis (boxes, n-gon cylinders, wedges, bars)
//  - helpers:       box(), cyl(), bar(), quad/poly with orientation by a reference normal
import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------
// Interpolation
// ---------------------------------------------------------------------------------------------

/** Monotone cubic (Fritsch–Carlson) interpolant through [[x, y], ...] (x ascending). Clamped outside. */
export function curve(keys) {
  if (typeof keys === 'number') return () => keys;
  const n = keys.length;
  const xs = keys.map((k) => k[0]);
  const ys = keys.map((k) => k[1]);
  if (n === 1) return () => ys[0];
  const d = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i]
      + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const add3 = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function norm3(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
export const mirrorX = (p) => [-p[0], p[1], p[2]];

/** Lamp channels (see CarView lamp material). -1 = not a lamp. */
export const LAMP = { none: -1, head: 0, tail: 1, reverse: 2, amber: 3, brake: 4 };

// ---------------------------------------------------------------------------------------------
// FlatBuilder
// ---------------------------------------------------------------------------------------------
const WHITE = [1, 1, 1];

export class FlatBuilder {
  constructor() {
    this.buckets = new Map();
    this.hasMorph = false;
    this._morph = null; // when set: function(p) → morphed position for vertices emitted now
  }

  _b(key) {
    let b = this.buckets.get(key);
    if (!b) { b = { p: [], c: [], l: [], m: [] }; this.buckets.set(key, b); }
    return b;
  }

  /** Emit vertices with a morph transform (absolute morph target), e.g. pop-up headlights. */
  withMorph(fn, body) {
    this.hasMorph = true;
    const prev = this._morph;
    this._morph = fn;
    body();
    this._morph = prev;
  }

  /** Raw triangle (CCW = front face). */
  tri(key, a, b, c, col = WHITE, lamp = -1) {
    const B = this._b(key);
    B.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let k = 0; k < 3; k++) { B.c.push(col[0], col[1], col[2]); B.l.push(lamp); }
    if (this._morph) {
      const A = this._morph(a), Bb = this._morph(b), C = this._morph(c);
      B.m.push(A[0], A[1], A[2], Bb[0], Bb[1], Bb[2], C[0], C[1], C[2]);
    } else B.m.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  }

  /** Triangle oriented so its normal points along `dir`. */
  triN(key, a, b, c, dir, col, lamp) {
    const n = cross3(sub3(b, a), sub3(c, a));
    if (dot3(n, dir) < 0) this.tri(key, a, c, b, col, lamp); else this.tri(key, a, b, c, col, lamp);
  }

  quad(key, a, b, c, d, col, lamp) { this.tri(key, a, b, c, col, lamp); this.tri(key, a, c, d, col, lamp); }

  /** Quad oriented along `dir` (both triangles flipped together). */
  quadN(key, a, b, c, d, dir, col, lamp) {
    const n = cross3(sub3(c, a), sub3(d, b));
    if (dot3(n, dir) < 0) { this.tri(key, a, c, b, col, lamp); this.tri(key, a, d, c, col, lamp); }
    else { this.tri(key, a, b, c, col, lamp); this.tri(key, a, c, d, col, lamp); }
  }

  /** Convex polygon fan oriented along `dir`. */
  polyN(key, pts, dir, col, lamp) {
    for (let i = 1; i < pts.length - 1; i++) this.triN(key, pts[0], pts[i], pts[i + 1], dir, col, lamp);
  }

  /** Bake → { geometry, keys } (keys[i] = bucket of material index i). `order` fixes the group order. */
  build(order) {
    const keys = [];
    const all = order ? order.filter((k) => this.buckets.has(k)) : [...this.buckets.keys()];
    for (const k of this.buckets.keys()) if (!all.includes(k)) all.push(k);
    let nv = 0;
    for (const k of all) { const b = this.buckets.get(k); if (b.p.length) { keys.push(k); nv += b.p.length / 3; } }
    const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), col = new Float32Array(nv * 3);
    const lamp = new Float32Array(nv);
    const mor = this.hasMorph ? new Float32Array(nv * 3) : null;
    const geo = new THREE.BufferGeometry();
    let vo = 0;
    keys.forEach((k, mi) => {
      const b = this.buckets.get(k);
      const n = b.p.length / 3;
      pos.set(b.p, vo * 3);
      col.set(b.c, vo * 3);
      lamp.set(b.l, vo);
      if (mor) mor.set(b.m, vo * 3);
      geo.addGroup(vo, n, mi);
      vo += n;
    });
    // face normals
    for (let i = 0; i < nv; i += 3) {
      const o = i * 3;
      const e1x = pos[o + 3] - pos[o], e1y = pos[o + 4] - pos[o + 1], e1z = pos[o + 5] - pos[o + 2];
      const e2x = pos[o + 6] - pos[o], e2y = pos[o + 7] - pos[o + 1], e2z = pos[o + 8] - pos[o + 2];
      let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      for (let k = 0; k < 3; k++) { nrm[o + k * 3] = nx; nrm[o + k * 3 + 1] = ny; nrm[o + k * 3 + 2] = nz; }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('lamp', new THREE.BufferAttribute(lamp, 1));
    if (mor) {
      geo.morphAttributes.position = [new THREE.BufferAttribute(mor, 3)];
      geo.morphTargetsRelative = false;
    }
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    if (mor) { // include the morphed extents
      const bb = new THREE.Box3().setFromBufferAttribute(geo.morphAttributes.position[0]);
      geo.boundingBox.union(bb);
      geo.boundingBox.getBoundingSphere(geo.boundingSphere);
    }
    return { geometry: geo, keys };
  }

  triangles() {
    let n = 0;
    for (const b of this.buckets.values()) n += b.p.length / 9;
    return n;
  }
}

// ---------------------------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------------------------

/**
 * Convex polygon `poly` ([[a, b], ...] in the frame's u/v plane) extruded along w from d0 to d1.
 * frame = { o, u, v, w } (arrays). opts: { top: scale of the top cap about its centroid,
 * shift: [du, dv] offset of the top cap, caps: 'both'|'top'|'bottom'|'none', col, lamp }.
 * Faces are oriented away from the prism's centroid (correct for convex shapes).
 */
export function prism(fb, key, frame, poly, d0, d1, opts = {}) {
  const { o, u, v, w } = frame;
  const col = opts.col || WHITE, lamp = opts.lamp ?? -1;
  const sc = opts.top ?? 1;
  const sh = opts.shift || [0, 0];
  let ca = 0, cb = 0;
  for (const p of poly) { ca += p[0]; cb += p[1]; }
  ca /= poly.length; cb /= poly.length;
  const P = (a, b, d) => [
    o[0] + u[0] * a + v[0] * b + w[0] * d,
    o[1] + u[1] * a + v[1] * b + w[1] * d,
    o[2] + u[2] * a + v[2] * b + w[2] * d,
  ];
  const bot = poly.map(([a, b]) => P(a, b, d0));
  const top = poly.map(([a, b]) => P(ca + (a - ca) * sc + sh[0], cb + (b - cb) * sc + sh[1], d1));
  const cen = P(ca + sh[0] * 0.5, cb + sh[1] * 0.5, (d0 + d1) / 2);
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const mid = lerp3(lerp3(bot[i], bot[j], 0.5), lerp3(top[i], top[j], 0.5), 0.5);
    fb.quadN(key, bot[i], bot[j], top[j], top[i], sub3(mid, cen), col, lamp);
  }
  const caps = opts.caps || 'both';
  const wd = d1 >= d0 ? w : [-w[0], -w[1], -w[2]];
  if (caps === 'both' || caps === 'top') fb.polyN(key, top, wd, opts.topCol || col, opts.topLamp ?? lamp);
  if (caps === 'both' || caps === 'bottom') fb.polyN(key, bot, [-wd[0], -wd[1], -wd[2]], col, lamp);
}

/** Regular n-gon (radius r) as a polygon list; phase in radians. */
export function ngon(n, r, phase = 0, rb = r) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = phase + (i / n) * Math.PI * 2;
    out.push([Math.cos(a) * r, Math.sin(a) * rb]);
  }
  return out;
}

/** Rectangle with chamfered corners (octagon when ch > 0) centred at 0. */
export function chamferRect(hx, hy, ch = 0) {
  if (ch <= 0) return [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]];
  const c = Math.min(ch, hx * 0.9, hy * 0.9);
  return [[-hx + c, -hy], [hx - c, -hy], [hx, -hy + c], [hx, hy - c], [hx - c, hy], [-hx + c, hy], [-hx, hy - c], [-hx, -hy + c]];
}

const AX = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/** Axis-aligned box (chamfered in the x/y plane, extruded along z). */
export function box(fb, key, cx, cy, cz, sx, sy, sz, opts = {}) {
  prism(fb, key, { o: [cx, cy, cz], u: AX.x, v: AX.y, w: AX.z }, chamferRect(sx / 2, sy / 2, opts.ch || 0), -sz / 2, sz / 2, opts);
}

/** Box chamfered in the y/z plane (side profile), extruded along x. */
export function boxX(fb, key, cx, cy, cz, sx, sy, sz, opts = {}) {
  prism(fb, key, { o: [cx, cy, cz], u: AX.z, v: AX.y, w: AX.x }, chamferRect(sz / 2, sy / 2, opts.ch || 0), -sx / 2, sx / 2, opts);
}

/** Orthonormal frame with w along `axis`. */
export function frameAlong(o, axis, up = [0, 1, 0]) {
  const w = norm3(axis);
  let u = cross3(up, w);
  if (Math.hypot(u[0], u[1], u[2]) < 1e-4) u = cross3([1, 0, 0], w);
  u = norm3(u);
  const v = cross3(w, u);
  return { o, u, v, w };
}

/** n-gon cylinder from centre `c` along `axis` (length len, centred unless opts.from0). */
export function cyl(fb, key, c, axis, r, len, n = 8, opts = {}) {
  const f = frameAlong(c, axis, opts.up || [0, 1, 0]);
  const d0 = opts.from0 ? 0 : -len / 2, d1 = opts.from0 ? len : len / 2;
  prism(fb, key, f, ngon(n, r, opts.phase ?? Math.PI / n, opts.rb ?? r), d0, d1, opts);
}

/** Rectangular bar between two points; `up` sets the orientation of the w0/t cross-section. */
export function bar(fb, key, p0, p1, w, t, opts = {}) {
  const f = frameAlong(p0, sub3(p1, p0), opts.up || [0, 1, 0]);
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  prism(fb, key, f, chamferRect(w / 2, t / 2, opts.ch || 0), 0, len, opts);
}
