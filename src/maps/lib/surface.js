// Multi-level drivable surface. Road deck triangles are rasterised into a uniform grid (CSR lists);
// a query returns the highest triangle whose height ≤ yHint + 1 (so a car under a bridge gets the
// lower road), compared against a ground provider (terrain heightfield or flat city ground).
// Pure maths, allocation-free queries.

export const SURF_NAMES = ['asphalt', 'concrete', 'grass', 'dirt', 'sand', 'curb'];
export const SURF = { asphalt: 0, concrete: 1, grass: 2, dirt: 3, sand: 4, curb: 5 };
export const SURF_GRIP = [1.0, 0.95, 0.62, 0.72, 0.5, 0.9];
export const SURF_ROLL = [0.013, 0.015, 0.05, 0.035, 0.16, 0.015];

const STRIDE = 10; // x0,z0,e1x,e1z,e2x,e2z,invDet,pa,pb,pc
const BEPS = 1e-4;

export class SurfaceGrid {
  constructor(cellSize = 4) {
    this.cell = cellSize;
    this._raw = [];
    this._surf = [];
    this.triCount = 0;
  }

  /** Add an upward drivable triangle (any winding). */
  addTri(ax, ay, az, bx, by, bz, cx, cy, cz, surf) {
    this._raw.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    this._surf.push(surf);
  }

  build() {
    const raw = this._raw, n = raw.length / 9;
    this.triCount = n;
    const T = (this.T = new Float64Array(n * STRIDE));
    const NRM = (this.N = new Float32Array(n * 3));
    this.S = Uint8Array.from(this._surf);
    this.Y = new Float32Array(n * 2); // min/max y (for quick level queries)
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    const keep = new Uint8Array(n);
    for (let t = 0; t < n; t++) {
      const o = t * 9;
      const ax = raw[o], ay = raw[o + 1], az = raw[o + 2];
      const e1x = raw[o + 3] - ax, e1y = raw[o + 4] - ay, e1z = raw[o + 5] - az;
      const e2x = raw[o + 6] - ax, e2y = raw[o + 7] - ay, e2z = raw[o + 8] - az;
      let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-9) continue;
      nx /= l; ny /= l; nz /= l;
      if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      if (ny < 0.2) continue; // vertical-ish → not drivable
      const det = e1x * e2z - e1z * e2x;
      if (Math.abs(det) < 1e-9) continue;
      keep[t] = 1;
      const q = t * STRIDE;
      T[q] = ax; T[q + 1] = az; T[q + 2] = e1x; T[q + 3] = e1z; T[q + 4] = e2x; T[q + 5] = e2z; T[q + 6] = 1 / det;
      T[q + 7] = -nx / ny; T[q + 8] = -nz / ny; T[q + 9] = ay + (nx * ax + nz * az) / ny;
      NRM[t * 3] = nx; NRM[t * 3 + 1] = ny; NRM[t * 3 + 2] = nz;
      this.Y[t * 2] = Math.min(ay, raw[o + 4], raw[o + 7]);
      this.Y[t * 2 + 1] = Math.max(ay, raw[o + 4], raw[o + 7]);
      minX = Math.min(minX, ax, raw[o + 3], raw[o + 6]); maxX = Math.max(maxX, ax, raw[o + 3], raw[o + 6]);
      minZ = Math.min(minZ, az, raw[o + 5], raw[o + 8]); maxZ = Math.max(maxZ, az, raw[o + 5], raw[o + 8]);
    }
    const C = this.cell;
    if (minX === Infinity) { minX = minZ = 0; maxX = maxZ = 1; }
    this.minX = Math.floor(minX / C) * C - C;
    this.minZ = Math.floor(minZ / C) * C - C;
    this.nx = Math.ceil((maxX - this.minX) / C) + 2;
    this.nz = Math.ceil((maxZ - this.minZ) / C) + 2;
    const NC = this.nx * this.nz;
    const counts = new Uint32Array(NC + 1);
    const forCells = (t, fn) => {
      const o = t * 9;
      const x0 = Math.min(raw[o], raw[o + 3], raw[o + 6]), x1 = Math.max(raw[o], raw[o + 3], raw[o + 6]);
      const z0 = Math.min(raw[o + 2], raw[o + 5], raw[o + 8]), z1 = Math.max(raw[o + 2], raw[o + 5], raw[o + 8]);
      const i0 = Math.floor((x0 - this.minX) / C - 0.01), i1 = Math.floor((x1 - this.minX) / C + 0.01);
      const k0 = Math.floor((z0 - this.minZ) / C - 0.01), k1 = Math.floor((z1 - this.minZ) / C + 0.01);
      for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
        if (!triOverlapsCell(raw, o, this.minX + i * C, this.minZ + k * C, C)) continue;
        fn(k * this.nx + i);
      }
    };
    for (let t = 0; t < n; t++) if (keep[t]) forCells(t, (c) => counts[c + 1]++);
    for (let c = 0; c < NC; c++) counts[c + 1] += counts[c];
    const fill = counts.slice(0, NC);
    const list = new Uint32Array(counts[NC]);
    for (let t = 0; t < n; t++) if (keep[t]) forCells(t, (c) => { list[fill[c]++] = t; });
    this.start = counts;
    this.list = list;
    this._raw = null; this._surf = null;
    this.maxPerCell = 0;
    for (let c = 0; c < NC; c++) this.maxPerCell = Math.max(this.maxPerCell, counts[c + 1] - counts[c]);
  }

  /**
   * Highest road triangle at (x,z) with height ≤ yMax. Returns triangle index or -1; height in this.lastY.
   */
  query(x, z, yMax) {
    const C = this.cell;
    const i = Math.floor((x - this.minX) / C), k = Math.floor((z - this.minZ) / C);
    this.lastY = -Infinity;
    if (i < 0 || k < 0 || i >= this.nx || k >= this.nz) return -1;
    const c = k * this.nx + i;
    const T = this.T, L = this.list;
    let best = -1, bestY = -Infinity;
    for (let e = this.start[c], end = this.start[c + 1]; e < end; e++) {
      const t = L[e], q = t * STRIDE;
      const px = x - T[q], pz = z - T[q + 1];
      const inv = T[q + 6];
      const u = (px * T[q + 5] - pz * T[q + 4]) * inv;
      if (u < -BEPS) continue;
      const v = (T[q + 2] * pz - T[q + 3] * px) * inv;
      if (v < -BEPS || u + v > 1 + BEPS) continue;
      const y = T[q + 7] * x + T[q + 8] * z + T[q + 9];
      if (y <= yMax && y > bestY) { bestY = y; best = t; }
    }
    this.lastY = bestY;
    return best;
  }

  /** Lowest road surface at (x,z) above yMin (for clearance checks). */
  lowestAbove(x, z, yMin) {
    const C = this.cell;
    const i = Math.floor((x - this.minX) / C), k = Math.floor((z - this.minZ) / C);
    if (i < 0 || k < 0 || i >= this.nx || k >= this.nz) return Infinity;
    const c = k * this.nx + i, T = this.T, L = this.list;
    let best = Infinity;
    for (let e = this.start[c], end = this.start[c + 1]; e < end; e++) {
      const t = L[e], q = t * STRIDE;
      const px = x - T[q], pz = z - T[q + 1], inv = T[q + 6];
      const u = (px * T[q + 5] - pz * T[q + 4]) * inv;
      const v = (T[q + 2] * pz - T[q + 3] * px) * inv;
      if (u < -BEPS || v < -BEPS || u + v > 1 + BEPS) continue;
      const y = T[q + 7] * x + T[q + 8] * z + T[q + 9];
      if (y >= yMin && y < best) best = y;
    }
    return best;
  }
}

// separating-axis-lite: triangle AABB already overlaps; reject if all three vertices are on the far
// side of one cell edge line through the triangle edges (cheap conservative test)
function triOverlapsCell(raw, o, cx, cz, C) {
  const pts = [raw[o], raw[o + 2], raw[o + 3], raw[o + 5], raw[o + 6], raw[o + 8]];
  const m = 0.05;
  const corners = [cx - m, cz - m, cx + C + m, cz - m, cx + C + m, cz + C + m, cx - m, cz + C + m];
  for (let e = 0; e < 3; e++) {
    const ax = pts[e * 2], az = pts[e * 2 + 1];
    const bx = pts[((e + 1) % 3) * 2], bz = pts[((e + 1) % 3) * 2 + 1];
    const ox = pts[((e + 2) % 3) * 2], oz = pts[((e + 2) % 3) * 2 + 1];
    const nx = -(bz - az), nz = bx - ax;
    const sOther = (ox - ax) * nx + (oz - az) * nz;
    let allOut = true;
    for (let k = 0; k < 4; k++) {
      const s = (corners[k * 2] - ax) * nx + (corners[k * 2 + 1] - az) * nz;
      if (s * sOther >= 0) { allOut = false; break; }
    }
    if (allOut) return false;
  }
  return true;
}

/**
 * The map-level sampler: road grid + ground provider. ground must implement
 *   height(x, z) → y   and   fill(out) (normal + surface of the last height() query).
 */
export class Sampler {
  constructor(grid, ground) {
    this.grid = grid;
    this.ground = ground;
  }
  sample(x, z, out, yHint = Infinity) {
    const lim = (yHint === undefined || yHint !== yHint ? Infinity : yHint) + 1.0;
    const g = this.grid;
    const t = g.query(x, z, lim);
    const ry = g.lastY;
    const gy = this.ground.height(x, z);
    if (t >= 0 && (ry >= gy || gy > lim)) {
      out.height = ry;
      const n = g.N;
      out.normal.set(n[t * 3], n[t * 3 + 1], n[t * 3 + 2]);
      const s = g.S[t];
      out.surface = SURF_NAMES[s]; out.grip = SURF_GRIP[s]; out.rolling = SURF_ROLL[s]; out.surfaceId = s;
      return out;
    }
    out.height = gy;
    this.ground.fill(out);
    const s = out.surfaceId;
    out.surface = SURF_NAMES[s]; out.grip = SURF_GRIP[s]; out.rolling = SURF_ROLL[s];
    return out;
  }
}

/** Flat ground with optional water rectangles (city). */
export class FlatGround {
  constructor(y = 0, surf = SURF.concrete) {
    this.y = y; this.surf = surf;
    this.rects = []; // [x0,z0,x1,z1,y,surf]
    this._s = surf;
  }
  addRect(x0, z0, x1, z1, y, surf) { this.rects.push([x0, z0, x1, z1, y, surf]); }
  height(x, z) {
    const R = this.rects;
    for (let i = 0; i < R.length; i++) {
      const r = R[i];
      if (x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3]) { this._s = r[5]; return r[4]; }
    }
    this._s = this.surf;
    return this.y;
  }
  fill(out) { out.normal.set(0, 1, 0); out.surfaceId = this._s; }
}
