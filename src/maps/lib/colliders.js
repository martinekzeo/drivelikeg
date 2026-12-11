// Static obstacles with a vertical band (yMin..yMax) in a uniform spatial hash: barriers / walls as
// capsule segments, pillars as circles. A query ignores obstacles whose band doesn't contain the
// probe's y, so a barrier on another level never collides. Allocation-free collide().

const STRIDE = 8; // ax, az, bx, bz, r, yMin, yMax, type
export class StaticColliders {
  constructor(cell = 8) {
    this.cell = cell;
    this._raw = [];
    this.count = 0;
  }
  addSegment(ax, az, bx, bz, r, yMin, yMax) { this._raw.push(ax, az, bx, bz, r, yMin, yMax, 1); }
  addCircle(x, z, r, yMin, yMax) { this._raw.push(x, z, x, z, r, yMin, yMax, 0); }

  build() {
    const raw = this._raw, n = raw.length / STRIDE;
    this.count = n;
    this.D = Float32Array.from(raw);
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let o = 0; o < raw.length; o += STRIDE) {
      const r = raw[o + 4];
      minX = Math.min(minX, raw[o] - r, raw[o + 2] - r); maxX = Math.max(maxX, raw[o] + r, raw[o + 2] + r);
      minZ = Math.min(minZ, raw[o + 1] - r, raw[o + 3] - r); maxZ = Math.max(maxZ, raw[o + 1] + r, raw[o + 3] + r);
    }
    if (!n) { minX = minZ = 0; maxX = maxZ = 1; }
    const C = this.cell;
    this.minX = minX - C; this.minZ = minZ - C;
    this.nx = Math.ceil((maxX - this.minX) / C) + 2;
    this.nz = Math.ceil((maxZ - this.minZ) / C) + 2;
    const NC = this.nx * this.nz;
    const counts = new Uint32Array(NC + 1);
    const forCells = (o, fn) => {
      const r = raw[o + 4];
      const ax = raw[o], az = raw[o + 1], bx = raw[o + 2], bz = raw[o + 3];
      const len = Math.hypot(bx - ax, bz - az);
      const steps = Math.max(1, Math.ceil(len / (C * 0.5)));
      let last = -1;
      // walk along the segment, stamp the cells covered by the capsule (dedupe consecutive)
      const seen = new Set();
      for (let s = 0; s <= steps; s++) {
        const t = s / steps, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        const i0 = Math.floor((x - r - this.minX) / C), i1 = Math.floor((x + r - this.minX) / C);
        const k0 = Math.floor((z - r - this.minZ) / C), k1 = Math.floor((z + r - this.minZ) / C);
        for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
          const c = k * this.nx + i;
          if (c === last || seen.has(c)) continue;
          seen.add(c); last = c;
          fn(c);
        }
      }
    };
    for (let o = 0; o < raw.length; o += STRIDE) forCells(o, (c) => counts[c + 1]++);
    for (let c = 0; c < NC; c++) counts[c + 1] += counts[c];
    const fill = counts.slice(0, NC);
    const list = new Uint32Array(counts[NC]);
    for (let o = 0, id = 0; o < raw.length; o += STRIDE, id++) forCells(o, (c) => { list[fill[c]++] = id; });
    this.start = counts;
    this.list = list;
    this.stamp = new Uint32Array(n);
    this.frame = 0;
    this._raw = null;
  }

  /**
   * position: {x,y,z}; out = { normal: Vector3, depth, velocity: Vector3, kind }.
   * Sums the push-out vectors of all contacts. Returns out or null.
   */
  collide(position, radius, out) {
    if (!this.list) return null;
    const px = position.x, py = position.y, pz = position.z;
    const C = this.cell, D = this.D, st = this.stamp;
    let frame = ++this.frame;
    if (frame >= 0xfffffff0) { st.fill(0); this.frame = frame = 1; }
    const i0 = Math.max(0, Math.floor((px - radius - this.minX) / C)), i1 = Math.min(this.nx - 1, Math.floor((px + radius - this.minX) / C));
    const k0 = Math.max(0, Math.floor((pz - radius - this.minZ) / C)), k1 = Math.min(this.nz - 1, Math.floor((pz + radius - this.minZ) / C));
    let sx = 0, sz = 0, hit = false;
    for (let k = k0; k <= k1; k++) {
      for (let i = i0; i <= i1; i++) {
        const c = k * this.nx + i;
        for (let e = this.start[c], end = this.start[c + 1]; e < end; e++) {
          const id = this.list[e];
          if (st[id] === frame) continue;
          st[id] = frame;
          const o = id * STRIDE;
          if (py < D[o + 5] || py > D[o + 6]) continue;
          const ax = D[o], az = D[o + 1], r = D[o + 4] + radius;
          let qx = ax, qz = az;
          if (D[o + 7] === 1) {
            const ex = D[o + 2] - ax, ez = D[o + 3] - az;
            const l2 = ex * ex + ez * ez;
            let t = l2 > 0 ? ((px - ax) * ex + (pz - az) * ez) / l2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            qx = ax + ex * t; qz = az + ez * t;
          }
          const dx = px - qx, dz = pz - qz, d2 = dx * dx + dz * dz;
          if (d2 >= r * r) continue;
          const d = Math.sqrt(d2), pen = r - d;
          let nx = 1, nz = 0;
          if (d > 1e-6) { nx = dx / d; nz = dz / d; }
          // add only what the accumulated push doesn't already cover along this normal (adjacent
          // collinear barrier pieces then count once, a corner still sums both walls)
          const cover = sx * nx + sz * nz;
          if (pen > cover) { sx += nx * (pen - cover); sz += nz * (pen - cover); }
          hit = true;
        }
      }
    }
    if (!hit) return null;
    const l = Math.hypot(sx, sz);
    if (l < 1e-7) return null;
    out.normal.set(sx / l, 0, sz / l);
    out.depth = l;
    if (out.velocity) out.velocity.set(0, 0, 0);
    out.kind = 'static';
    return out;
  }
}
