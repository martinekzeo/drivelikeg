// Coarse "distance to the nearest road edge" field (stamped from road samples), used to keep
// buildings / trees / street furniture off the highways. Values are clamped at `radius`.
import { KIND } from './road.js';

export class RoadField {
  constructor(roads, { cell = 8, radius = 80, pad = 400 } = {}) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const r of roads) for (let i = 0; i < r.path.count; i++) {
      minX = Math.min(minX, r.path.x[i]); maxX = Math.max(maxX, r.path.x[i]);
      minZ = Math.min(minZ, r.path.z[i]); maxZ = Math.max(maxZ, r.path.z[i]);
    }
    this.cell = cell; this.radius = radius;
    this.minX = minX - pad; this.minZ = minZ - pad;
    this.nx = Math.ceil((maxX + pad - this.minX) / cell);
    this.nz = Math.ceil((maxZ + pad - this.minZ) / cell);
    const d = (this.d = new Float32Array(this.nx * this.nz).fill(radius));
    this.tunnel = new Uint8Array(this.nx * this.nz);
    this.ny = new Float32Array(this.nx * this.nz).fill(-1e9); // road height of the nearest road
    const R = Math.ceil((radius + 20) / cell);
    for (const r of roads) {
      const p = r.path, W = r.halfWidth;
      const step = Math.max(1, Math.round(cell / 2 / p.ds));
      for (let i = 0; i < p.count; i += step) {
        const ci = Math.floor((p.x[i] - this.minX) / cell), ck = Math.floor((p.z[i] - this.minZ) / cell);
        const tun = r.kind[i] === KIND.TUNNEL;
        for (let k = ck - R; k <= ck + R; k++) {
          if (k < 0 || k >= this.nz) continue;
          for (let j = ci - R; j <= ci + R; j++) {
            if (j < 0 || j >= this.nx) continue;
            const x = this.minX + (j + 0.5) * cell, z = this.minZ + (k + 0.5) * cell;
            const dist = Math.hypot(x - p.x[i], z - p.z[i]) - W;
            const c = k * this.nx + j;
            if (dist < d[c]) { d[c] = Math.max(dist, -W); this.ny[c] = p.y[i]; }
            if (tun && dist < 40) this.tunnel[c] = 1;
          }
        }
      }
    }
  }
  /** distance (m) from (x,z) to the nearest road edge (negative = on a road), clamped to radius. */
  at(x, z) {
    const j = Math.floor((x - this.minX) / this.cell), k = Math.floor((z - this.minZ) / this.cell);
    if (j < 0 || k < 0 || j >= this.nx || k >= this.nz) return this.radius;
    return this.d[k * this.nx + j];
  }
  /** Minimum over a square footprint of half-size h. */
  minIn(x, z, h) {
    let m = this.radius;
    const st = Math.max(this.cell * 0.9, h / 3);
    for (let dz = -h; dz <= h + 0.01; dz += st) for (let dx = -h; dx <= h + 0.01; dx += st) m = Math.min(m, this.at(x + dx, z + dz));
    return m;
  }
  roadY(x, z) {
    const j = Math.floor((x - this.minX) / this.cell), k = Math.floor((z - this.minZ) / this.cell);
    if (j < 0 || k < 0 || j >= this.nx || k >= this.nz) return -1e9;
    return this.ny[k * this.nx + j];
  }
}
