// Terrain heightfield: natural height function + road-corridor carving (cuttings / embankments flattened
// to the deck, ground kept below bridges, mountain kept above tunnels with a render hole around the tube).
// The physics sample uses exactly the rendered triangles (same grid + diagonal). A coarse outer ring
// (no roads) extends the world to the horizon and is blended to match the fine border exactly.
import { KIND } from './road.js';
import { SURF } from './surface.js';

export class Terrain {
  /**
   * o = { minX, minZ, maxX, maxZ, cell, natural(x,z)→h, roads, flat (m beyond the road edge), extraCarve: [{path, halfWidth, yOff}] }
   */
  constructor(o) {
    const C = (this.cell = o.cell ?? 12);
    const coarse = (this.coarse = o.coarseCell ?? C * 8);
    // align fine bounds to the coarse grid
    this.minX = Math.floor(o.minX / coarse) * coarse;
    this.minZ = Math.floor(o.minZ / coarse) * coarse;
    const maxX = Math.ceil(o.maxX / coarse) * coarse, maxZ = Math.ceil(o.maxZ / coarse) * coarse;
    this.nx = Math.round((maxX - this.minX) / C) + 1;
    this.nz = Math.round((maxZ - this.minZ) / C) + 1;
    this.maxX = this.minX + (this.nx - 1) * C;
    this.maxZ = this.minZ + (this.nz - 1) * C;
    this.natural = o.natural;
    const N = this.nx * this.nz;
    const h = (this.h = new Float32Array(N));
    this.hole = new Uint8Array(N);
    this.surf = new Uint8Array(N).fill(SURF.grass);
    const dEdge = new Float32Array(N).fill(1e9), yRoad = new Float32Array(N), kind = new Uint8Array(N);
    const flat = o.flat ?? 16;
    const R = flat + 90;
    // 1) stamp road samples: distance to the nearest road edge + that road's height/kind
    const stamp = (path, W, kindAt, yOff = 0) => {
      const step = Math.max(1, Math.round(4 / path.ds));
      const rc = Math.ceil((R + W) / C);
      for (let i = 0; i < path.count; i += step) {
        const px = path.x[i], pz = path.z[i];
        const ci = Math.round((px - this.minX) / C), ck = Math.round((pz - this.minZ) / C);
        const kd = kindAt(i);
        for (let k = Math.max(0, ck - rc); k <= Math.min(this.nz - 1, ck + rc); k++) {
          for (let j = Math.max(0, ci - rc); j <= Math.min(this.nx - 1, ci + rc); j++) {
            const x = this.minX + j * C, z = this.minZ + k * C;
            const d = Math.hypot(x - px, z - pz) - W;
            const v = k * this.nx + j;
            if (d < dEdge[v]) { dEdge[v] = d; yRoad[v] = path.y[i] + yOff; kind[v] = kd; }
          }
        }
      }
    };
    for (const r of o.roads) {
      // tunnel samples ≤ 28 m inside a portal get a flat bench (code 3); ground samples ≤ 16 m outside a
      // portal get a render hole next to the road (code 4) so no terrain triangle slopes through the tube
      const n = r.path.count, near = new Uint8Array(n), reachIn = Math.round(28 / r.path.ds), reachOut = Math.round(16 / r.path.ds);
      for (let i = 0; i < n; i++) {
        const tun = r.kind[i] === KIND.TUNNEL;
        const reach = tun ? reachIn : reachOut;
        for (let d = -reach; d <= reach; d++) {
          let j = i + d;
          if (r.path.closed) j = (j + n) % n; else if (j < 0 || j >= n) continue;
          if ((r.kind[j] === KIND.TUNNEL) !== tun) { near[i] = 1; break; }
        }
      }
      stamp(r.path, r.halfWidth, (i) => (r.kind[i] === KIND.TUNNEL ? (near[i] ? 3 : 2) : r.kind[i] === KIND.BRIDGE || r.kind[i] === KIND.ELEVATED ? 1 : near[i] ? 4 : 0));
    }
    for (const e of o.extraCarve || []) stamp(e.path, e.halfWidth, () => 0, e.yOff ?? 0);
    // 2) heights
    const blendW = o.blendWidth ?? 24;
    for (let k = 0; k < this.nz; k++) {
      for (let j = 0; j < this.nx; j++) {
        const v = k * this.nx + j;
        const x = this.minX + j * C, z = this.minZ + k * C;
        let n = o.natural(x, z);
        const d = dEdge[v];
        if (d < flat + R) {
          const yr = yRoad[v], kd = kind[v];
          let target;
          if (kd === 0 || kd === 4) { target = yr - 0.35; if (kd === 4 && d < 6) this.hole[v] = 1; }
          else if (kd === 1) target = Math.min(n, yr - 9);
          else if (kd === 3) { target = yr + 16; n = Math.max(n, target); } // bench over the portal
          else target = Math.max(n, yr + 15);
          const B = Math.min(90, Math.max(blendW, Math.abs(n - target) * 1.7));
          const w = smooth(flat, flat + B, d);
          n = target + (n - target) * w;
        }
        h[v] = n;
      }
    }
    // 3) blend the fine border toward the coarse grid's interpolation (crack-free ring joint)
    const band = coarse * 2;
    for (let k = 0; k < this.nz; k++) for (let j = 0; j < this.nx; j++) {
      const x = this.minX + j * C, z = this.minZ + k * C;
      const e = Math.min(x - this.minX, this.maxX - x, z - this.minZ, this.maxZ - z);
      if (e >= band) continue;
      const w = 1 - e / band;
      const v = k * this.nx + j;
      h[v] = h[v] + (this.coarseInterp(x, z) - h[v]) * w * w * (3 - 2 * w);
    }
    this._dEdge = dEdge;
  }

  coarseInterp(x, z) {
    const c = this.coarse;
    const i = Math.floor(x / c), k = Math.floor(z / c);
    const fx = x / c - i, fz = z / c - k;
    const a = this.natural(i * c, k * c), b = this.natural((i + 1) * c, k * c);
    const d = this.natural(i * c, (k + 1) * c), e = this.natural((i + 1) * c, (k + 1) * c);
    return (a * (1 - fx) + b * fx) * (1 - fz) + (d * (1 - fx) + e * fx) * fz;
  }

  /** Ground provider for the Sampler: exact triangle of the render mesh. */
  height(x, z) {
    const C = this.cell;
    const gx = (x - this.minX) / C, gz = (z - this.minZ) / C;
    const j = Math.floor(gx), k = Math.floor(gz);
    if (j < 0 || k < 0 || j >= this.nx - 1 || k >= this.nz - 1) {
      this._nx = 0; this._ny = 1; this._nz = 0; this._s = SURF.grass;
      return this.natural(x, z);
    }
    const fx = gx - j, fz = gz - k;
    const nx = this.nx, h = this.h, ho = this.hole, b = k * nx + j;
    if (ho[b] || ho[b + 1] || ho[b + nx] || ho[b + nx + 1]) {
      // render hole next to a tunnel portal: there is always a road deck here → let it win
      this._nx = 0; this._ny = 1; this._nz = 0; this._s = SURF.dirt;
      return -1e4;
    }
    const v00 = h[k * nx + j], v10 = h[k * nx + j + 1], v01 = h[(k + 1) * nx + j], v11 = h[(k + 1) * nx + j + 1];
    let y, ax, az;
    // diagonal from (0,0) to (1,1)
    if (fx >= fz) { // triangle 00-10-11
      ax = v10 - v00; az = v11 - v10;
      y = v00 + ax * fx + az * fz;
    } else { // triangle 00-11-01
      ax = v11 - v01; az = v01 - v00;
      y = v00 + ax * fx + az * fz;
    }
    // normal of the plane y = v00 + ax*fx + az*fz  (slopes per metre = ax/C, az/C)
    const sx = ax / C, sz = az / C, l = Math.sqrt(sx * sx + sz * sz + 1);
    this._nx = -sx / l; this._ny = 1 / l; this._nz = -sz / l;
    this._s = this.surf[(k + (fz > 0.5 ? 1 : 0)) * nx + j + (fx > 0.5 ? 1 : 0)];
    return y;
  }
  fill(out) { out.normal.set(this._nx, this._ny, this._nz); out.surfaceId = this._s; }

  /**
   * Emit flat-shaded triangles into chunk geometry. colorAt(x, z, y, slope, tri) → [r,g,b] (linear).
   */
  buildMesh(chunks, key, colorAt) {
    const C = this.cell, nx = this.nx, h = this.h, hole = this.hole;
    for (let k = 0; k < this.nz - 1; k++) {
      for (let j = 0; j < nx - 1; j++) {
        const v00 = k * nx + j, v10 = v00 + 1, v01 = v00 + nx, v11 = v01 + 1;
        if (hole[v00] || hole[v10] || hole[v01] || hole[v11]) continue;
        const x0 = this.minX + j * C, z0 = this.minZ + k * C, x1 = x0 + C, z1 = z0 + C;
        const g = chunks.at(key, x0 + C / 2, z0 + C / 2);
        // tri A: 00-11-10 (CCW from above), tri B: 00-01-11
        const ya = [h[v00], h[v11], h[v10]], yb = [h[v00], h[v01], h[v11]];
        const ca = colorAt(x0 + C * 0.66, z0 + C * 0.33, (ya[0] + ya[1] + ya[2]) / 3, Math.abs(h[v10] - h[v00]) + Math.abs(h[v11] - h[v10]), 0);
        g.tri(x0, ya[0], z0, x1, ya[1], z1, x1, ya[2], z0, ca);
        const cb = colorAt(x0 + C * 0.33, z0 + C * 0.66, (yb[0] + yb[1] + yb[2]) / 3, Math.abs(h[v11] - h[v01]) + Math.abs(h[v01] - h[v00]), 1);
        g.tri(x0, yb[0], z0, x0, yb[1], z1, x1, yb[2], z1, cb);
      }
    }
  }

  /** Coarse ring around the fine area out to `extent` (no roads), same colouring callback. */
  buildRing(chunks, key, extent, colorAt) {
    const c = this.coarse;
    const i0 = Math.floor(-extent / c), i1 = Math.ceil(extent / c);
    for (let k = i0; k < i1; k++) {
      for (let i = i0; i < i1; i++) {
        const x0 = i * c, z0 = k * c, x1 = x0 + c, z1 = z0 + c;
        if (x0 >= this.minX && x1 <= this.maxX && z0 >= this.minZ && z1 <= this.maxZ) continue;
        const a = this.natural(x0, z0), b = this.natural(x1, z0), d = this.natural(x0, z1), e = this.natural(x1, z1);
        const g = chunks.at(key, x0 + c / 2, z0 + c / 2);
        const ca = colorAt(x0 + c * 0.66, z0 + c * 0.33, (a + e + b) / 3, (Math.abs(b - a) + Math.abs(e - b)) * (this.cell / c), 0);
        g.tri(x0, a, z0, x1, e, z1, x1, b, z0, ca);
        const cb = colorAt(x0 + c * 0.33, z0 + c * 0.66, (a + d + e) / 3, (Math.abs(e - d) + Math.abs(d - a)) * (this.cell / c), 1);
        g.tri(x0, a, z0, x0, d, z1, x1, e, z1, cb);
      }
    }
  }

  edgeDistance(x, z) {
    const j = Math.round((x - this.minX) / this.cell), k = Math.round((z - this.minZ) / this.cell);
    if (j < 0 || k < 0 || j >= this.nx || k >= this.nz) return 1e9;
    return this._dEdge[k * this.nx + j];
  }
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
