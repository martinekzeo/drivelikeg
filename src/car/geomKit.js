// Small procedural-geometry toolkit used by the car builder.
//  - curve():          monotone cubic interpolation over key lists (no overshoot)
//  - MeshBuilder:      accumulates triangles into per-material buckets → one BufferGeometry with groups
//  - loft():           sweeps a (right-half) cross-section profile through stations, mirrors it,
//                      per-quad material keys, crease support, optional end caps
//  - SurfaceProjector: casts rays against a lofted surface to lay conforming patches
//                      (lights, grilles, decals) onto the body.
import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------
// Interpolation
// ---------------------------------------------------------------------------------------------

/** Monotone cubic (Fritsch–Carlson) interpolant through [[x, y], ...] (x ascending). Clamped outside. */
export function curve(keys) {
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
export function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------------------------
// MeshBuilder
// ---------------------------------------------------------------------------------------------

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _nm = new THREE.Matrix3();

export class MeshBuilder {
  constructor() { this.parts = new Map(); }

  part(key) {
    let p = this.parts.get(key);
    if (!p) { p = { pos: [], nrm: [], uv: [], idx: [] }; this.parts.set(key, p); }
    return p;
  }

  /** Append a vertex, returns its index inside the bucket. */
  vertex(key, x, y, z, nx, ny, nz, u = 0, v = 0) {
    const p = this.part(key);
    p.pos.push(x, y, z);
    p.nrm.push(nx, ny, nz);
    p.uv.push(u, v);
    return p.pos.length / 3 - 1;
  }

  tri(key, a, b, c) { this.part(key).idx.push(a, b, c); }

  /** Append a whole THREE geometry (indexed or not) transformed by `matrix`. */
  addGeometry(key, geo, matrix) {
    const p = this.part(key);
    const base = p.pos.length / 3;
    const pa = geo.attributes.position, na = geo.attributes.normal, ua = geo.attributes.uv;
    if (matrix) _nm.getNormalMatrix(matrix);
    for (let i = 0; i < pa.count; i++) {
      _v.fromBufferAttribute(pa, i);
      _n.fromBufferAttribute(na, i);
      if (matrix) { _v.applyMatrix4(matrix); _n.applyMatrix3(_nm).normalize(); }
      p.pos.push(_v.x, _v.y, _v.z);
      p.nrm.push(_n.x, _n.y, _n.z);
      if (ua) p.uv.push(ua.getX(i), ua.getY(i)); else p.uv.push(0, 0);
    }
    const flip = matrix && matrix.determinant() < 0;
    const idx = geo.index ? geo.index.array : null;
    const count = idx ? idx.length : pa.count;
    for (let i = 0; i < count; i += 3) {
      const a = idx ? idx[i] : i, b = idx ? idx[i + 1] : i + 1, c = idx ? idx[i + 2] : i + 2;
      if (flip) p.idx.push(base + a, base + c, base + b);
      else p.idx.push(base + a, base + b, base + c);
    }
  }

  /**
   * Bake to a single indexed BufferGeometry, one group per non-empty bucket.
   * Returns { geometry, keys } – keys[i] is the bucket of material index i.
   */
  build({ uv = false } = {}) {
    let nv = 0, ni = 0;
    const keys = [];
    for (const [k, p] of this.parts) if (p.idx.length) { keys.push(k); nv += p.pos.length / 3; ni += p.idx.length; }
    const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3);
    const uvs = uv ? new Float32Array(nv * 2) : null;
    const index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    const geo = new THREE.BufferGeometry();
    let vo = 0, io = 0;
    keys.forEach((k, mi) => {
      const p = this.parts.get(k);
      pos.set(p.pos, vo * 3);
      nrm.set(p.nrm, vo * 3);
      if (uvs) uvs.set(p.uv, vo * 2);
      for (let i = 0; i < p.idx.length; i++) index[io + i] = p.idx[i] + vo;
      geo.addGroup(io, p.idx.length, mi);
      vo += p.pos.length / 3;
      io += p.idx.length;
    });
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    if (uvs) geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    return { geometry: geo, keys };
  }
}

// ---------------------------------------------------------------------------------------------
// Loft
// ---------------------------------------------------------------------------------------------

/**
 * Sweep a cross-section through stations and mirror it across x = 0.
 * @param {MeshBuilder} mb
 * @param {Array<Array<number[]>>} stations  each: right-half profile [[x,y,z], ...] from bottom centre
 *                                           (x = 0) round the side to top centre (x = 0). Same length for all.
 *                                           Stations ordered front (-z) → rear (+z).
 * @param {boolean[]} crease   per profile point: split normals there (hard edge)
 * @param {(i:number, j:number) => string|null} segKey  bucket for quad (station i..i+1, point j..j+1)
 * @param {object} opts { capStart, capEnd: bucket or null, collect: array for projector triangles }
 */
export function loft(mb, stations, crease, segKey, opts = {}) {
  const nS = stations.length, nP = stations[0].length;
  // columns: crease points get two columns (end of previous segment / start of next)
  const colA = new Array(nP), colB = new Array(nP);
  let nc = 0;
  for (let j = 0; j < nP; j++) {
    colA[j] = nc;
    if (crease[j] && j > 0 && j < nP - 1) nc++;
    colB[j] = nc;
    nc++;
  }
  const colPt = new Array(nc);
  for (let j = 0; j < nP; j++) { colPt[colA[j]] = j; colPt[colB[j]] = j; }

  const P = new Float32Array(nS * nc * 3);
  const N = new Float32Array(nS * nc * 3);
  for (let i = 0; i < nS; i++) for (let c = 0; c < nc; c++) {
    const p = stations[i][colPt[c]];
    const o = (i * nc + c) * 3;
    P[o] = p[0]; P[o + 1] = p[1]; P[o + 2] = p[2];
  }
  const vid = (i, c) => i * nc + c;
  const quads = [];
  const acc = (a, b, c) => {
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const e1x = P[b * 3] - ax, e1y = P[b * 3 + 1] - ay, e1z = P[b * 3 + 2] - az;
    const e2x = P[c * 3] - ax, e2y = P[c * 3 + 1] - ay, e2z = P[c * 3 + 2] - az;
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    for (const v of [a, b, c]) { N[v * 3] += nx; N[v * 3 + 1] += ny; N[v * 3 + 2] += nz; }
  };
  for (let j = 0; j < nP - 1; j++) for (let i = 0; i < nS - 1; i++) {
    const key = segKey(i, j);
    if (key === null) continue;
    const a = vid(i, colB[j]), b = vid(i, colA[j + 1]), c = vid(i + 1, colA[j + 1]), d = vid(i + 1, colB[j]);
    acc(a, b, c); acc(a, c, d);
    quads.push(key, a, b, c, d);
  }
  for (let v = 0; v < nS * nc; v++) {
    if (Math.abs(P[v * 3]) < 1e-5) N[v * 3] = 0; // centre line: keep normals symmetric
    const l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]);
    if (l < 1e-12) { N[v * 3] = 0; N[v * 3 + 1] = -1; N[v * 3 + 2] = 0; } else { N[v * 3] /= l; N[v * 3 + 1] /= l; N[v * 3 + 2] /= l; }
  }

  // emit right half + mirrored left half, vertices deduplicated per bucket
  const maps = new Map();
  const get = (key, v, side) => {
    let m = maps.get(key);
    if (!m) { m = [new Map(), new Map()]; maps.set(key, m); }
    const mm = m[side];
    let r = mm.get(v);
    if (r === undefined) {
      const s = side ? -1 : 1;
      r = mb.vertex(key, P[v * 3] * s, P[v * 3 + 1], P[v * 3 + 2], N[v * 3] * s, N[v * 3 + 1], N[v * 3 + 2]);
      mm.set(v, r);
    }
    return r;
  };
  const col = opts.collect;
  const pushTri = (a, b, c, s) => {
    if (!col) return;
    for (const v of [a, b, c]) col.push(P[v * 3] * s, P[v * 3 + 1], P[v * 3 + 2], N[v * 3] * s, N[v * 3 + 1], N[v * 3 + 2]);
  };
  for (let q = 0; q < quads.length; q += 5) {
    const key = quads[q], a = quads[q + 1], b = quads[q + 2], c = quads[q + 3], d = quads[q + 4];
    const ra = get(key, a, 0), rb = get(key, b, 0), rc = get(key, c, 0), rd = get(key, d, 0);
    mb.tri(key, ra, rb, rc); mb.tri(key, ra, rc, rd);
    const la = get(key, a, 1), lb = get(key, b, 1), lc = get(key, c, 1), ld = get(key, d, 1);
    mb.tri(key, la, lc, lb); mb.tri(key, la, ld, lc);
    pushTri(a, b, c, 1); pushTri(a, c, d, 1); pushTri(a, b, c, -1); pushTri(a, c, d, -1);
  }

  // end caps: fan from the profile centroid
  const cap = (i, key, front) => {
    if (!key) return;
    const prof = stations[i];
    let cy = 0, cz = 0;
    for (const p of prof) { cy += p[1]; cz += p[2]; }
    cy /= prof.length; cz /= prof.length;
    const nz = front ? -1 : 1;
    for (const s of [1, -1]) {
      const c0 = mb.vertex(key, 0, cy, cz, 0, 0, nz);
      const ids = prof.map((p) => mb.vertex(key, p[0] * s, p[1], p[2], 0, 0, nz));
      for (let j = 0; j < prof.length - 1; j++) {
        // profile runs CCW seen from +Z on the right half
        const ccwFromPlusZ = s > 0;
        if (front === ccwFromPlusZ) mb.tri(key, c0, ids[j + 1], ids[j]);
        else mb.tri(key, c0, ids[j], ids[j + 1]);
        if (col) {
          const pa = prof[j], pb = prof[j + 1];
          col.push(0, cy, cz, 0, 0, nz, pa[0] * s, pa[1], pa[2], 0, 0, nz, pb[0] * s, pb[1], pb[2], 0, 0, nz);
        }
      }
    }
  };
  cap(0, opts.capStart, true);
  cap(nS - 1, opts.capEnd, false);
}

// ---------------------------------------------------------------------------------------------
// Surface projector
// ---------------------------------------------------------------------------------------------

/**
 * Ray caster over a triangle soup (18 floats per vertex triple: pos+normal per vertex, as produced
 * by loft({collect})). Used once at build time to lay lights/grilles/decals onto the body.
 */
export class SurfaceProjector {
  constructor(soup) {
    this.t = Float32Array.from(soup); // [px,py,pz,nx,ny,nz] × 3 per triangle
    this.count = this.t.length / 18;
    this.subset = null;
  }

  /** Restrict subsequent casts to triangles whose bbox overlaps the given axis-aligned box. */
  focus(min, max) {
    const t = this.t, out = [];
    for (let i = 0; i < this.count; i++) {
      const o = i * 18;
      let ok = true;
      for (let a = 0; a < 3 && ok; a++) {
        const v0 = t[o + a], v1 = t[o + 6 + a], v2 = t[o + 12 + a];
        if (Math.max(v0, v1, v2) < min[a] || Math.min(v0, v1, v2) > max[a]) ok = false;
      }
      if (ok) out.push(i);
    }
    this.subset = out;
  }

  /** Nearest hit along (o + d·t, t > 0). Writes out.p / out.n. Returns bool. */
  cast(ox, oy, oz, dx, dy, dz, out) {
    const t = this.t;
    let best = Infinity, bi = -1, bu = 0, bv = 0;
    const list = this.subset;
    const n = list ? list.length : this.count;
    for (let k = 0; k < n; k++) {
      const o = (list ? list[k] : k) * 18;
      const ax = t[o], ay = t[o + 1], az = t[o + 2];
      const e1x = t[o + 6] - ax, e1y = t[o + 7] - ay, e1z = t[o + 8] - az;
      const e2x = t[o + 12] - ax, e2y = t[o + 13] - ay, e2z = t[o + 14] - az;
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) continue;
      const inv = 1 / det;
      const sx = ox - ax, sy = oy - ay, sz = oz - az;
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < -1e-6 || u > 1 + 1e-6) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < -1e-6 || u + v > 1 + 1e-6) continue;
      const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (tt > 1e-5 && tt < best) { best = tt; bi = o; bu = u; bv = v; }
    }
    if (bi < 0) return false;
    out.p.set(ox + dx * best, oy + dy * best, oz + dz * best);
    const w = 1 - bu - bv;
    out.n.set(
      t[bi + 3] * w + t[bi + 9] * bu + t[bi + 15] * bv,
      t[bi + 4] * w + t[bi + 10] * bu + t[bi + 16] * bv,
      t[bi + 5] * w + t[bi + 11] * bu + t[bi + 17] * bv,
    ).normalize();
    // face facing the ray origin? (we may have hit the inside of a thin part)
    return true;
  }

  /**
   * Lay a grid patch onto the surface.
   * spec = {
   *   origin(a, b) → [x,y,z]  ray origin for view coords (a, b),
   *   dir: [dx,dy,dz]          ray direction (into the body),
   *   quad: [[a,b] × 4]        corners in view coords (c0, c1, c2, c3 going round),
   *   round: 0 | n             superellipse exponent (4 ≈ rounded rect, 2 = ellipse),
   *   res: [nu, nv], offset: metres above surface,
   *   uv: [u0, v0, u1, v1]     optional texture rect (decals)
   * }
   */
  patch(mb, key, spec) {
    const [nu, nv] = spec.res || [6, 3];
    const q = spec.quad;
    const d = new THREE.Vector3(...spec.dir).normalize();
    const off = spec.offset ?? 0.004;
    const grid = [];
    const hit = { p: new THREE.Vector3(), n: new THREE.Vector3() };
    // bounding box of the ray bundle for the triangle prefilter
    const pts = [];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      let a = (i / nu) * 2 - 1, b = (j / nv) * 2 - 1;
      if (spec.round) {
        const m = Math.max(Math.abs(a), Math.abs(b));
        const nrm = Math.pow(Math.pow(Math.abs(a), spec.round) + Math.pow(Math.abs(b), spec.round), 1 / spec.round);
        if (nrm > 1e-9) { a *= m / nrm; b *= m / nrm; }
      }
      const s = (a + 1) / 2, t = (b + 1) / 2;
      const x0 = lerp(q[0][0], q[1][0], s), y0 = lerp(q[0][1], q[1][1], s);
      const x1 = lerp(q[3][0], q[2][0], s), y1 = lerp(q[3][1], q[2][1], s);
      pts.push([lerp(x0, x1, t), lerp(y0, y1, t), i / nu, j / nv]);
    }
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of pts) {
      const o = spec.origin(p[0], p[1]);
      for (const L of [0, 3]) for (let a = 0; a < 3; a++) {
        const v = o[a] + [d.x, d.y, d.z][a] * L;
        if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v;
      }
    }
    this.focus(min.map((v) => v - 0.05), max.map((v) => v + 0.05));
    for (const p of pts) {
      const o = spec.origin(p[0], p[1]);
      if (this.cast(o[0], o[1], o[2], d.x, d.y, d.z, hit)) {
        grid.push({ x: hit.p.x + hit.n.x * off, y: hit.p.y + hit.n.y * off, z: hit.p.z + hit.n.z * off,
          nx: hit.n.x, ny: hit.n.y, nz: hit.n.z, s: p[2], t: p[3] });
      } else grid.push(null);
    }
    this.subset = null;
    const uv = spec.uv;
    const ids = grid.map((g) => (g ? mb.vertex(key, g.x, g.y, g.z, g.nx, g.ny, g.nz,
      uv ? lerp(uv[0], uv[2], g.s) : 0, uv ? lerp(uv[1], uv[3], g.t) : 0) : -1));
    const at = (i, j) => j * (nu + 1) + i;
    // winding: make faces point along the surface normal
    let flip = null;
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), e = at(i, j + 1);
      if (ids[a] < 0 || ids[b] < 0 || ids[c] < 0 || ids[e] < 0) continue;
      if (flip === null) {
        const A = grid[a], B = grid[b], E = grid[e];
        const ux = B.x - A.x, uy = B.y - A.y, uz = B.z - A.z;
        const vx = E.x - A.x, vy = E.y - A.y, vz = E.z - A.z;
        const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
        flip = cx * A.nx + cy * A.ny + cz * A.nz < 0;
      }
      if (flip) { mb.tri(key, ids[a], ids[c], ids[b]); mb.tri(key, ids[a], ids[e], ids[c]); }
      else { mb.tri(key, ids[a], ids[b], ids[c]); mb.tri(key, ids[a], ids[c], ids[e]); }
    }
  }
}
