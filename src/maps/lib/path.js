// Road centreline: centripetal Catmull-Rom spline through hand-placed 3D control points, resampled to
// uniform arc length (~2 m) with tangent / right / up frames. Right is always horizontal (no banking),
// so frames never flip and the deck cross-section is flat (height across the road = centre height).
// Pure maths (three only for Vector3 in the outputs) → importable from node tests.

const EPS = 1e-4;

function catmull(p0, p1, p2, p3, u, t0, t1, t2, t3, out) {
  for (let k = 0; k < 3; k++) {
    const a1 = ((t1 - u) * p0[k] + (u - t0) * p1[k]) / (t1 - t0);
    const a2 = ((t2 - u) * p1[k] + (u - t1) * p2[k]) / (t2 - t1);
    const a3 = ((t3 - u) * p2[k] + (u - t2) * p3[k]) / (t3 - t2);
    const b1 = ((t2 - u) * a1 + (u - t0) * a2) / (t2 - t0);
    const b2 = ((t3 - u) * a2 + (u - t1) * a3) / (t3 - t1);
    out[k] = ((t2 - u) * b1 + (u - t1) * b2) / (t2 - t1);
  }
  return out;
}
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export class RoadPath {
  /**
   * @param {number[][]} ctrl control points [[x,y,z],…]
   * @param {{closed?:boolean, step?:number}} opts
   */
  constructor(ctrl, { closed = true, step = 2 } = {}) {
    const n = ctrl.length;
    this.closed = closed;
    const get = (i) => {
      if (closed) return ctrl[((i % n) + n) % n];
      if (i < 0) { const a = ctrl[0], b = ctrl[1]; return [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]]; }
      if (i >= n) { const a = ctrl[n - 1], b = ctrl[n - 2]; return [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]]; }
      return ctrl[i];
    };
    // 1) dense polyline
    const dx = [], dy = [], dz = [], ctrlDense = [];
    const segs = closed ? n : n - 1;
    const tmp = [0, 0, 0];
    for (let i = 0; i < segs; i++) {
      const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
      const t0 = 0;
      const t1 = t0 + Math.max(Math.sqrt(d3(p0, p1)), EPS);
      const t2 = t1 + Math.max(Math.sqrt(d3(p1, p2)), EPS);
      const t3 = t2 + Math.max(Math.sqrt(d3(p2, p3)), EPS);
      const m = Math.max(4, Math.ceil(d3(p1, p2) / 0.25));
      ctrlDense.push(dx.length);
      for (let k = 0; k < m; k++) {
        const u = t1 + ((t2 - t1) * k) / m;
        catmull(p0, p1, p2, p3, u, t0, t1, t2, t3, tmp);
        dx.push(tmp[0]); dy.push(tmp[1]); dz.push(tmp[2]);
      }
    }
    if (closed) { dx.push(dx[0]); dy.push(dy[0]); dz.push(dz[0]); ctrlDense.push(dx.length - 1); }
    else { const e = ctrl[n - 1]; dx.push(e[0]); dy.push(e[1]); dz.push(e[2]); ctrlDense.push(dx.length - 1); }
    const cum = new Float64Array(dx.length);
    for (let i = 1; i < dx.length; i++) cum[i] = cum[i - 1] + Math.hypot(dx[i] - dx[i - 1], dy[i] - dy[i - 1], dz[i] - dz[i - 1]);
    const L = cum[dx.length - 1];
    this.length = L;
    this.ctrlS = ctrlDense.map((i) => cum[i]);

    // 2) uniform arc-length resample
    const N = Math.max(3, Math.round(L / step));
    const ds = L / N;
    const count = closed ? N : N + 1;
    this.ds = ds;
    this.N = N;
    this.count = count;
    const x = (this.x = new Float64Array(count));
    const y = (this.y = new Float64Array(count));
    const z = (this.z = new Float64Array(count));
    let j = 0;
    for (let k = 0; k < count; k++) {
      const s = Math.min(k * ds, L);
      while (j < dx.length - 2 && cum[j + 1] < s) j++;
      const segL = cum[j + 1] - cum[j];
      const f = segL > 0 ? (s - cum[j]) / segL : 0;
      x[k] = dx[j] + (dx[j + 1] - dx[j]) * f;
      y[k] = dy[j] + (dy[j + 1] - dy[j]) * f;
      z[k] = dz[j] + (dz[j + 1] - dz[j]) * f;
    }
    this._frames();
  }

  /** Tangent + horizontal right frames from the resampled points. */
  _frames() {
    const { x, y, z, count, closed } = this;
    const tx = (this.tx = new Float64Array(count));
    const ty = (this.ty = new Float64Array(count));
    const tz = (this.tz = new Float64Array(count));
    const rx = (this.rx = new Float64Array(count));
    const rz = (this.rz = new Float64Array(count));
    for (let k = 0; k < count; k++) {
      let a = k - 1, b = k + 1;
      if (closed) { a = (a + count) % count; b = b % count; } else { a = Math.max(0, a); b = Math.min(count - 1, b); }
      let ex = x[b] - x[a], ey = y[b] - y[a], ez = z[b] - z[a];
      const l = Math.hypot(ex, ey, ez) || 1;
      ex /= l; ey /= l; ez /= l;
      tx[k] = ex; ty[k] = ey; tz[k] = ez;
      const h = Math.hypot(ex, ez) || 1;
      rx[k] = -ez / h; rz[k] = ex / h;
    }
  }

  /** Wrap (closed) or clamp (open) an arc length. */
  wrap(s) {
    if (this.closed) { s %= this.length; if (s < 0) s += this.length; return s; }
    return s < 0 ? 0 : s > this.length ? this.length : s;
  }

  /** Sample index + fraction for arc length s (writes into this._i, this._f). */
  _locate(s) {
    let u = this.wrap(s) / this.ds;
    let i = Math.floor(u);
    if (this.closed) { if (i >= this.N) i = this.N - 1; }
    else if (i >= this.N) i = this.N - 1;
    if (i < 0) i = 0;
    this._i = i;
    this._f = u - i;
    this._j = this.closed ? (i + 1) % this.count : i + 1;
  }

  /** Height of the centreline (= deck height anywhere across the road) at s. */
  yAt(s) {
    this._locate(s);
    return this.y[this._i] + (this.y[this._j] - this.y[this._i]) * this._f;
  }

  /**
   * Pose at arc length s, lateral offset (+ = right of +s). out = { position, tangent?, up?, right?, heading }.
   * Allocation-free if out has its vectors.
   */
  poseAt(s, lateral, out) {
    this._locate(s);
    const i = this._i, j = this._j, f = this._f;
    let tx = this.tx[i] + (this.tx[j] - this.tx[i]) * f;
    let ty = this.ty[i] + (this.ty[j] - this.ty[i]) * f;
    let tz = this.tz[i] + (this.tz[j] - this.tz[i]) * f;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const h = Math.hypot(tx, tz) || 1;
    const rx = -tz / h, rz = tx / h;
    const px = this.x[i] + (this.x[j] - this.x[i]) * f + rx * lateral;
    const py = this.y[i] + (this.y[j] - this.y[i]) * f;
    const pz = this.z[i] + (this.z[j] - this.z[i]) * f + rz * lateral;
    if (out.position) out.position.set(px, py, pz);
    if (out.tangent) out.tangent.set(tx, ty, tz);
    if (out.right) out.right.set(rx, 0, rz);
    if (out.up) out.up.set(-rz * ty, rz * tx - rx * tz, rx * ty);
    out.heading = Math.atan2(-tx, -tz);
    return out;
  }

  /** Spatial grid over the samples (lazy) for nearest queries. */
  _grid() {
    if (this._g) return this._g;
    const C = 24;
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let k = 0; k < this.count; k++) {
      minX = Math.min(minX, this.x[k]); maxX = Math.max(maxX, this.x[k]);
      minZ = Math.min(minZ, this.z[k]); maxZ = Math.max(maxZ, this.z[k]);
    }
    minX -= C; minZ -= C;
    const nx = Math.ceil((maxX - minX) / C) + 2, nz = Math.ceil((maxZ - minZ) / C) + 2;
    const cells = new Array(nx * nz);
    for (let k = 0; k < this.count; k++) {
      const c = Math.floor((this.z[k] - minZ) / C) * nx + Math.floor((this.x[k] - minX) / C);
      (cells[c] || (cells[c] = [])).push(k);
    }
    this._g = { C, minX, minZ, nx, nz, cells };
    return this._g;
  }

  /**
   * Nearest point on the centreline (2D, optionally weighting height difference by yWeight).
   * Returns { s, lateral, dist, y } in `out` (object reused). maxDist limits the search.
   */
  nearest(px, pz, out = {}, maxDist = 200, py = 0, yWeight = 0) {
    const g = this._grid();
    const ci = Math.floor((px - g.minX) / g.C), ck = Math.floor((pz - g.minZ) / g.C);
    const R = Math.ceil(maxDist / g.C);
    let best = Infinity, bk = -1;
    for (let r = 0; r <= R; r++) {
      for (let dk = -r; dk <= r; dk++) {
        for (let di = -r; di <= r; di++) {
          if (Math.max(Math.abs(di), Math.abs(dk)) !== r) continue;
          const i = ci + di, k = ck + dk;
          if (i < 0 || k < 0 || i >= g.nx || k >= g.nz) continue;
          const cell = g.cells[k * g.nx + i];
          if (!cell) continue;
          for (const s of cell) {
            const ddx = this.x[s] - px, ddz = this.z[s] - pz, ddy = (this.y[s] - py) * yWeight;
            const d = ddx * ddx + ddz * ddz + ddy * ddy;
            if (d < best) { best = d; bk = s; }
          }
        }
      }
      if (bk >= 0 && Math.sqrt(best) < r * g.C) break; // found inside the searched ring
    }
    if (bk < 0) { out.s = 0; out.dist = Infinity; out.lateral = 0; out.y = this.y[0]; return out; }
    return this._refine(bk, px, pz, out);
  }

  /** Local projection around a known arc length (window in metres). */
  project(px, pz, sHint, window = 40, out = {}) {
    const w = Math.ceil(window / this.ds);
    this._locate(sHint);
    const c = this._i;
    let best = Infinity, bk = c;
    for (let d = -w; d <= w; d++) {
      let k = c + d;
      if (this.closed) k = ((k % this.count) + this.count) % this.count;
      else if (k < 0 || k >= this.count) continue;
      const ddx = this.x[k] - px, ddz = this.z[k] - pz;
      const dd = ddx * ddx + ddz * ddz;
      if (dd < best) { best = dd; bk = k; }
    }
    return this._refine(bk, px, pz, out);
  }

  _refine(k, px, pz, out) {
    // project onto the two adjacent segments, keep the better one
    let bestD = Infinity;
    for (let side = -1; side <= 0; side++) {
      let a = k + side, b = a + 1;
      if (this.closed) { a = (a + this.count) % this.count; b = (b + this.count) % this.count; }
      else if (a < 0 || b >= this.count) continue;
      const ax = this.x[a], az = this.z[a];
      const ex = this.x[b] - ax, ez = this.z[b] - az;
      const l2 = ex * ex + ez * ez || 1;
      let t = ((px - ax) * ex + (pz - az) * ez) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + ex * t, qz = az + ez * t;
      const d = Math.hypot(px - qx, pz - qz);
      if (d < bestD) {
        bestD = d;
        let s = (a + t) * this.ds;
        if (this.closed && s >= this.length) s -= this.length;
        out.s = s;
        out.y = this.y[a] + (this.y[b] - this.y[a]) * t;
        const rx = this.rx[a] + (this.rx[b] - this.rx[a]) * t, rz = this.rz[a] + (this.rz[b] - this.rz[a]) * t;
        out.lateral = (px - qx) * rx + (pz - qz) * rz;
        out.dist = d;
      }
    }
    return out;
  }

  /** Sample index of arc length s (rounded). */
  indexOf(s) {
    const k = Math.round(this.wrap(s) / this.ds);
    return this.closed ? k % this.count : Math.min(k, this.count - 1);
  }
}
