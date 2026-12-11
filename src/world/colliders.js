// Static obstacle set (trees, rocks, poles, barriers, walls, buildings) in a uniform spatial hash.
// collide() is allocation-free and only touches the few cells around the query circle.
import { MAP_HALF, BOUNDARY } from './terrainGen.js';

const CELL = 16;
const DIM = Math.ceil((MAP_HALF * 2) / CELL);
const T_CIRCLE = 0, T_SEG = 1;

export class Colliders {
  constructor() {
    this._raw = []; // [type, ax, az, bx, bz, r]
    this.count = 0;
  }

  /** Vertical cylinder (tree trunk, pole, rock). */
  addCircle(x, z, r) { this._raw.push(T_CIRCLE, x, z, x, z, r); }

  /** Thick line segment (barrier, wall, fence). r = half thickness. */
  addSegment(ax, az, bx, bz, r = 0.15) { this._raw.push(T_SEG, ax, az, bx, bz, r); }

  /** Oriented rectangle footprint (building) as 4 segments. rot = rotation about Y (radians). */
  addBox(cx, cz, halfW, halfD, rot = 0) {
    const c = Math.cos(rot), s = Math.sin(rot);
    const p = [[-halfW, -halfD], [halfW, -halfD], [halfW, halfD], [-halfW, halfD]].map(([x, z]) => [cx + x * c + z * s, cz - x * s + z * c]);
    for (let i = 0; i < 4; i++) { const a = p[i], b = p[(i + 1) % 4]; this.addSegment(a[0], a[1], b[0], b[1], 0.1); }
  }

  /** Freeze into flat typed arrays + CSR cell lists. */
  build() {
    const raw = this._raw;
    const n = raw.length / 6;
    this.count = n;
    this.data = Float32Array.from(raw);
    this.stamp = new Uint32Array(n);
    this.frame = 0;
    const counts = new Uint32Array(DIM * DIM + 1);
    const forEachCell = (o, fn) => {
      const ax = raw[o + 1], az = raw[o + 2], bx = raw[o + 3], bz = raw[o + 4], r = raw[o + 5];
      const i0 = cellIdx(Math.min(ax, bx) - r), i1 = cellIdx(Math.max(ax, bx) + r);
      const k0 = cellIdx(Math.min(az, bz) - r), k1 = cellIdx(Math.max(az, bz) + r);
      for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) fn(k * DIM + i);
    };
    for (let o = 0; o < raw.length; o += 6) forEachCell(o, (c) => counts[c + 1]++);
    for (let c = 0; c < DIM * DIM; c++) counts[c + 1] += counts[c];
    const fill = counts.slice(0, DIM * DIM);
    const list = new Uint32Array(counts[DIM * DIM]);
    for (let o = 0, id = 0; o < raw.length; o += 6, id++) forEachCell(o, (c) => { list[fill[c]++] = id; });
    this.cellStart = counts;
    this.cellList = list;
    this._raw = null;
  }

  /**
   * Horizontal collision of a circle (x,z,radius) with everything. Accumulates push-out vectors of all
   * contacts. Returns null or out = { normal (horizontal unit vector away from obstacles), depth }.
   */
  collide(px, pz, radius, out) {
    let sx = 0, sz = 0, hit = false;
    // world boundary wall
    const lim = BOUNDARY - radius;
    if (px > lim) { sx -= px - lim; hit = true; } else if (px < -lim) { sx += -lim - px; hit = true; }
    if (pz > lim) { sz -= pz - lim; hit = true; } else if (pz < -lim) { sz += -lim - pz; hit = true; }

    if (this.cellList) {
      const D = this.data, st = this.stamp;
      const frame = ++this.frame;
      if (frame === 0xffffffff) { st.fill(0); this.frame = 1; }
      const i0 = cellIdx(px - radius), i1 = cellIdx(px + radius);
      const k0 = cellIdx(pz - radius), k1 = cellIdx(pz + radius);
      for (let k = k0; k <= k1; k++) {
        for (let i = i0; i <= i1; i++) {
          const c = k * DIM + i;
          for (let e = this.cellStart[c], end = this.cellStart[c + 1]; e < end; e++) {
            const id = this.cellList[e];
            if (st[id] === this.frame) continue;
            st[id] = this.frame;
            const o = id * 6;
            const ax = D[o + 1], az = D[o + 2], r = D[o + 5] + radius;
            let qx = ax, qz = az;
            if (D[o] === T_SEG) {
              const ex = D[o + 3] - ax, ez = D[o + 4] - az;
              const l2 = ex * ex + ez * ez;
              let t = l2 > 0 ? ((px - ax) * ex + (pz - az) * ez) / l2 : 0;
              if (t < 0) t = 0; else if (t > 1) t = 1;
              qx = ax + ex * t; qz = az + ez * t;
            }
            const dx = px - qx, dz = pz - qz;
            const d2 = dx * dx + dz * dz;
            if (d2 >= r * r) continue;
            const d = Math.sqrt(d2);
            const pen = r - d;
            if (d > 1e-5) { sx += (dx / d) * pen; sz += (dz / d) * pen; } else { sx += pen; }
            hit = true;
          }
        }
      }
    }
    if (!hit) return null;
    const l = Math.sqrt(sx * sx + sz * sz);
    if (l < 1e-6) return null;
    out.normal.set(sx / l, 0, sz / l);
    out.depth = l;
    return out;
  }
}

function cellIdx(v) {
  const c = Math.floor((v + MAP_HALF) / CELL);
  return c < 0 ? 0 : c >= DIM ? DIM - 1 : c;
}
