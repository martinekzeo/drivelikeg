// Terrain data: analytic natural terrain → precomputed height grid with the track corridor blended in,
// a "corridor" field (signed lateral offset + arc position of the nearest centreline point) and an RGBA
// splat grid (gravel, dirt, lushness, road mask). Pure math – no THREE – usable from node tests.
//
// sample(x, z, out) is the physics hot path: bilinear height + analytic normal from the same grid that the
// GPU terrain mesh uses (texelFetch bilinear in the vertex shader), so the car never floats or sinks.
import { Noise2D, smoothstep, clamp } from './noise.js';
import { buildTrackData } from './trackData.js';

export const MAP_HALF = 1536;          // world spans [-1536, 1536] m in X and Z
export const CELL = 2;                 // height grid resolution (m)
export const GRID_N = MAP_HALF * 2 / CELL + 1; // 1537 vertices per side
export const ORIGIN = -MAP_HALF;
export const INV_CELL = 1 / CELL;
export const BOUNDARY = 1380;          // invisible wall (|x| or |z|) – foothills/mountains beyond
const CORRIDOR_R = 100;                // corridor field radius around the centreline (m)
const BLEND = 38;                      // distance over which the track platform blends into nature (m)
const FAR_LAT = 1e4;

// Surface ids + physical parameters (grip multiplier, rolling resistance coefficient)
export const SURF = { ASPHALT: 0, CURB: 1, GRASS: 2, DIRT: 3, SAND: 4, MUD: 5 };
const SURF_NAME = ['asphalt', 'curb', 'grass', 'dirt', 'sand', 'sand'];
const SURF_GRIP = [1.0, 0.93, 0.62, 0.72, 0.5, 0.38];
const SURF_ROLL = [0.013, 0.018, 0.05, 0.035, 0.16, 0.3];

// Curb cross-section: rises 5 cm over the first 0.35 m, flat, then rounds off to the grass at the outer edge.
const CURB_H = 0.05, CURB_RISE = 0.35, CURB_FALL = 0.25;

/** Natural landscape (without the track). Deterministic for a given seed. */
export class NaturalTerrain {
  constructor(seed = 20261211) {
    this.n1 = new Noise2D(seed);
    this.n2 = new Noise2D(seed + 101);
    this.n3 = new Noise2D(seed + 202);
    // Designed landforms (world coords, metres): give the circuit its crest, hill and dip.
    this.bumps = [
      { x: 650, z: -470, s: 190, a: 24 },   // NE hill: the hairpin sits on its top
      { x: 512, z: 8, s: 60, a: 14 },       // the blind crest on the east sweepers
      { x: -390, z: -300, s: 150, a: -12 }, // the NW dip (long fast left)
      { x: 250, z: 120, s: 260, a: 6 },     // infield knoll
      { x: -950, z: 650, s: 260, a: 30 },   // outer hills
      { x: 1000, z: 700, s: 300, a: 40 },
      { x: 50, z: -950, s: 320, a: 35 },
      { x: -1000, z: -500, s: 260, a: 45 },
    ];
    this.lake = { x: -150, z: 70, r: 118 };
    // water level just below the lowest point of the surrounding rim → the lake can never overflow
    let rim = Infinity;
    for (let k = 0; k < 48; k++) {
      const a = (k / 48) * Math.PI * 2;
      for (const f of [1.15, 1.4, 1.65]) rim = Math.min(rim, this.baseHeight(this.lake.x + Math.cos(a) * this.lake.r * f, this.lake.z + Math.sin(a) * this.lake.r * f));
    }
    this.waterLevel = rim - 0.7;
  }

  /** Height without the lake basin. */
  baseHeight(x, z) {
    let h = this.n1.fbm(x / 650, z / 650, 4) * 12 + this.n2.fbm(x / 160, z / 160, 3) * 2.5;
    for (let i = 0; i < this.bumps.length; i++) {
      const b = this.bumps[i];
      const dx = x - b.x, dz = z - b.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 9 * b.s * b.s) h += b.a * Math.exp(-d2 / (2 * b.s * b.s));
    }
    // edge foothills + mountains (superellipse radius → square-ish ring of peaks)
    const r = Math.sqrt(Math.sqrt(x * x * x * x + z * z * z * z));
    if (r > 650) {
      const foot = smoothstep(650, 1150, r);
      h += foot * 30 * (0.55 + 0.45 * this.n3.fbm(x / 300, z / 300, 3));
      const m = smoothstep(980, 1480, r);
      if (m > 0) h += m * m * (60 + 260 * this.n3.ridged(x / 520 + 7.7, z / 520 - 3.3, 5));
    }
    return h;
  }

  height(x, z) {
    let h = this.baseHeight(x, z);
    const L = this.lake;
    const dx = x - L.x, dz = z - L.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < 260 * 260) {
      // shallow bowl: 1.5 m deep, sandy shelf, blends back into nature beyond the shore
      const ang = Math.atan2(dz, dx);
      const rr = L.r * (1 + 0.22 * this.n2.noise(Math.cos(ang) * 1.3 + 5, Math.sin(ang) * 1.3 + 5));
      const t = Math.sqrt(d2) / rr;
      const bowl = this.waterLevel - 1.5 + 2.2 * smoothstep(0.45, 1.05, t);
      const w = smoothstep(0.95, 1.5, t);
      h = Math.min(bowl, h) * (1 - w) + h * w;
    }
    return h;
  }

  /** 0..1 forest density (before exclusions). */
  forest(x, z) {
    const f = this.n2.fbm(x / 420 + 3.1, z / 420 - 1.7, 3) * 0.5 + 0.5;
    const r = Math.sqrt(Math.sqrt(x * x * x * x + z * z * z * z));
    return clamp(smoothstep(0.54, 0.7, f) + smoothstep(780, 1150, r) * 0.5, 0, 1);
  }
}

export class TerrainData {
  /**
   * @param {object} opts { seed }
   */
  constructor(opts = {}) {
    const t0 = now();
    this.nat = new NaturalTerrain(opts.seed);
    this.waterLevel = this.nat.waterLevel;
    this.lake = this.nat.lake;
    this.track = buildTrackData((x, z) => this.nat.height(x, z));
    this.timings = { track: now() - t0 };
    this._buildCorridor();
    this.timings.corridor = now() - t0;
    this._buildHeights();
    this.timings.heights = now() - t0;
    this._buildSplat();
    this.timings.splat = now() - t0;
  }

  // ---------------------------------------------------------------- corridor field
  _buildCorridor() {
    const T = this.track;
    const R = CORRIDOR_R;
    const ci0 = Math.max(0, Math.floor((T.bbox.minX - R - ORIGIN) / CELL));
    const ck0 = Math.max(0, Math.floor((T.bbox.minZ - R - ORIGIN) / CELL));
    const ci1 = Math.min(GRID_N - 1, Math.ceil((T.bbox.maxX + R - ORIGIN) / CELL));
    const ck1 = Math.min(GRID_N - 1, Math.ceil((T.bbox.maxZ + R - ORIGIN) / CELL));
    const cnx = ci1 - ci0 + 1, cnz = ck1 - ck0 + 1;
    const dist = new Float32Array(cnx * cnz).fill(1e9);
    const lat = new Float32Array(cnx * cnz).fill(FAR_LAT);
    const sIdx = new Float32Array(cnx * cnz).fill(-1);
    const n = T.n, X = T.x, Z = T.z;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = X[i], az = Z[i], bx = X[j], bz = Z[j];
      const ex = bx - ax, ez = bz - az;
      const el2 = ex * ex + ez * ez;
      // right vector of the segment (forward -Z ⇒ right +X): right = (-ez, ex)/|e|
      const inv = 1 / Math.sqrt(el2);
      const rx = -ez * inv, rz = ex * inv;
      const gi0 = Math.max(ci0, Math.floor((Math.min(ax, bx) - R - ORIGIN) / CELL));
      const gi1 = Math.min(ci1, Math.ceil((Math.max(ax, bx) + R - ORIGIN) / CELL));
      const gk0 = Math.max(ck0, Math.floor((Math.min(az, bz) - R - ORIGIN) / CELL));
      const gk1 = Math.min(ck1, Math.ceil((Math.max(az, bz) + R - ORIGIN) / CELL));
      for (let gk = gk0; gk <= gk1; gk++) {
        const pz = ORIGIN + gk * CELL;
        const row = (gk - ck0) * cnx - ci0;
        for (let gi = gi0; gi <= gi1; gi++) {
          const px = ORIGIN + gi * CELL;
          let t = ((px - ax) * ex + (pz - az) * ez) / el2;
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const qx = ax + ex * t - px, qz = az + ez * t - pz;
          const d2 = qx * qx + qz * qz;
          const c = row + gi;
          if (d2 < dist[c]) {
            dist[c] = d2;
            sIdx[c] = i + t;
            lat[c] = -(qx * rx + qz * rz); // (p - q) · right
          }
        }
      }
    }
    for (let c = 0; c < dist.length; c++) {
      if (dist[c] < 1e8) dist[c] = Math.sqrt(dist[c]);
      if (dist[c] > R) { dist[c] = 1e9; lat[c] = FAR_LAT; sIdx[c] = -1; }
    }
    this.corr = { i0: ci0, k0: ck0, nx: cnx, nz: cnz, dist, lat, sIdx };
  }

  // ---------------------------------------------------------------- height grid
  _buildHeights() {
    const T = this.track, C = this.corr, N = GRID_N;
    const H = new Float32Array(N * N);
    const nat = this.nat;
    // natural terrain (computed on a 4 m lattice and refined bilinearly → 4x cheaper, still smooth)
    const H4 = lattice4((x, z) => nat.height(x, z));
    for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) H[k * N + i] = lat4(H4, i, k);
    // the lake shore needs the full-resolution function (noisy outline) – refine there
    const L = this.lake;
    for (let k = Math.floor((L.z - 220 - ORIGIN) / CELL); k <= Math.ceil((L.z + 220 - ORIGIN) / CELL); k++) {
      for (let i = Math.floor((L.x - 220 - ORIGIN) / CELL); i <= Math.ceil((L.x + 220 - ORIGIN) / CELL); i++) {
        H[k * N + i] = nat.height(ORIGIN + i * CELL, ORIGIN + k * CELL);
      }
    }

    // track platform: distance-weighted centreline height (soft between nearby legs), blended into nature
    const nx = C.nx, nz = C.nz;
    const sumW = new Float32Array(nx * nz), sumWY = new Float32Array(nx * nz);
    const n = T.n, X = T.x, Z = T.z, Y = T.y;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      // influence radius: this segment's platform + blend zone (cells farther away are pure nature)
      const RR = Math.min(99, Math.max(T.flatHalf[i], T.flatHalf[j]) + BLEND + 8);
      const ax = X[i], az = Z[i], bx = X[j], bz = Z[j];
      const ex = bx - ax, ez = bz - az, el2 = ex * ex + ez * ez;
      const ya = Y[i], yb = Y[j];
      const gi0 = Math.max(C.i0, Math.floor((Math.min(ax, bx) - RR - ORIGIN) / CELL));
      const gi1 = Math.min(C.i0 + nx - 1, Math.ceil((Math.max(ax, bx) + RR - ORIGIN) / CELL));
      const gk0 = Math.max(C.k0, Math.floor((Math.min(az, bz) - RR - ORIGIN) / CELL));
      const gk1 = Math.min(C.k0 + nz - 1, Math.ceil((Math.max(az, bz) + RR - ORIGIN) / CELL));
      for (let gk = gk0; gk <= gk1; gk++) {
        const pz = ORIGIN + gk * CELL;
        const row = (gk - C.k0) * nx - C.i0;
        for (let gi = gi0; gi <= gi1; gi++) {
          const c = row + gi;
          const dmin = C.dist[c];
          if (dmin > 99) continue;
          const px = ORIGIN + gi * CELL;
          let t = ((px - ax) * ex + (pz - az) * ez) / el2;
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const qx = ax + ex * t - px, qz = az + ez * t - pz;
          const d2 = qx * qx + qz * qz;
          const sig = 3 + 0.5 * dmin;
          const e = (d2 - dmin * dmin) / (2 * sig * sig);
          if (e > 12) continue;
          const w = Math.exp(-e) * (t > 0 && t < 1 ? 1 : 0.5); // endpoints are shared by two segments
          sumW[c] += w;
          sumWY[c] += w * (ya + (yb - ya) * t);
        }
      }
    }
    for (let ck = 0; ck < nz; ck++) {
      for (let ci = 0; ci < nx; ci++) {
        const c = ck * nx + ci;
        const d = C.dist[c];
        if (d > 99 || sumW[c] <= 0) continue;
        const si = Math.round(C.sIdx[c]) % n;
        const fh = T.flatHalf[si];
        const w = smoothstep(fh, fh + BLEND, d);
        const gi = (ck + C.k0) * N + ci + C.i0;
        const yT = sumWY[c] / sumW[c];
        H[gi] = yT + (H[gi] - yT) * w;
      }
    }
    this.heights = H;
  }

  // ---------------------------------------------------------------- splat (RGBA8)
  // R = gravel, G = dirt, B = lushness (128 neutral, >128 mowed, <128 forest floor), A = road mask
  _buildSplat() {
    const N = GRID_N, H = this.heights, C = this.corr, T = this.track, nat = this.nat;
    const S = new Uint8Array(N * N * 4);
    const nz = nat.n1;
    const P = T.paddock;
    // low-frequency fields evaluated on a 4 m lattice (bilinear refined) – 4x cheaper
    const dirtL = lattice4((x, z) => nz.fbm(x / 110 + 40, z / 110 - 20, 3));
    const forestL = lattice4((x, z) => nat.forest(x, z));
    this.forestLattice = forestL;
    for (let k = 0; k < N; k++) {
      const z = ORIGIN + k * CELL;
      for (let i = 0; i < N; i++) {
        const x = ORIGIN + i * CELL;
        const o = (k * N + i) * 4;
        const h = H[k * N + i];
        // slope from the grid
        const hx = H[k * N + Math.min(N - 1, i + 1)] - H[k * N + Math.max(0, i - 1)];
        const hz = H[Math.min(N - 1, k + 1) * N + i] - H[Math.max(0, k - 1) * N + i];
        const slope = Math.sqrt(hx * hx + hz * hz) / (2 * CELL); // tan of the slope angle
        let gravel = 0, road = 0;
        let dirt = smoothstep(0.3, 0.52, lat4(dirtL, i, k)) * 0.7;
        dirt = Math.max(dirt, smoothstep(0.55, 0.9, slope));
        let lush = 0.5 - 0.32 * lat4(forestL, i, k);
        const ci = i - C.i0, ck = k - C.k0;
        if (ci >= 0 && ck >= 0 && ci < C.nx && ck < C.nz) {
          const c = ck * C.nx + ci;
          const d = C.dist[c];
          if (d < 99) {
            const lat = C.lat[c], al = Math.abs(lat);
            const si = Math.round(C.sIdx[c]) % T.n;
            const right = lat > 0;
            const curb = right ? T.curbR[si] : T.curbL[si];
            const edge = T.halfWidth + (curb ? T.curbWidth : 0);
            if (al < edge - 0.9) road = 1;
            const gw = right ? T.gravelR[si] : T.gravelL[si];
            const ragged = nz.noise(x * 0.15, z * 0.15) * 1.2;
            if (gw > 0 && al > edge + 0.2 && al - T.halfWidth < gw + ragged) gravel = 1;
            // mowed verge near the track; no dirt/forest there
            const near = 1 - smoothstep(T.flatHalf[si] + 4, T.flatHalf[si] + 30, d);
            lush = lush + (0.86 - lush) * near;
            dirt *= 1 - near;
            // pit lane / paddock asphalt
            const s = si * T.ds;
            if (T.inRange(s, P.s0, P.s1) && lat > P.pitLane[0] + 0.9 && lat < P.pitLane[1] - 0.9) road = 1;
          }
        }
        if (this.isLake(x, z, h - 0.5)) { dirt = 0; lush = 0.5; }
        S[o] = gravel * 255;
        S[o + 1] = (dirt * 255) | 0;
        S[o + 2] = (clamp(lush, 0, 1) * 255) | 0;
        S[o + 3] = road * 255;
      }
    }
    this.splat = S;
  }

  // ---------------------------------------------------------------- queries
  /** True when (x, z) with ground height h lies under the lake surface. */
  isLake(x, z, h) {
    const L = this.lake, dx = x - L.x, dz = z - L.z, R = L.r * 1.7;
    return h < this.waterLevel && dx * dx + dz * dz < R * R;
  }

  /** Raw bilinear height only (no curbs) – for placing scenery. */
  heightAt(x, z) {
    const N = GRID_N, H = this.heights;
    let gx = (x - ORIGIN) * INV_CELL, gz = (z - ORIGIN) * INV_CELL;
    if (gx < 0) gx = 0; else if (gx > N - 1.0001) gx = N - 1.0001;
    if (gz < 0) gz = 0; else if (gz > N - 1.0001) gz = N - 1.0001;
    const ix = gx | 0, iz = gz | 0, fx = gx - ix, fz = gz - iz;
    const i00 = iz * N + ix;
    const a = H[i00] + (H[i00 + 1] - H[i00]) * fx;
    const b = H[i00 + N] + (H[i00 + N + 1] - H[i00 + N]) * fx;
    return a + (b - a) * fz;
  }

  /** Nearest-cell corridor info: { dist, lat, s(index float) } or null when far from the track. */
  corridorAt(x, z, out) {
    const C = this.corr;
    const ci = Math.round((x - ORIGIN) * INV_CELL) - C.i0, ck = Math.round((z - ORIGIN) * INV_CELL) - C.k0;
    if (ci < 0 || ck < 0 || ci >= C.nx || ck >= C.nz) return null;
    const c = ck * C.nx + ci;
    if (C.dist[c] > 99) return null;
    out.dist = C.dist[c]; out.lat = C.lat[c]; out.s = C.sIdx[c];
    return out;
  }

  /**
   * Physics ground query. out = { height, normal: Vector3-like with set(), surface, grip, rolling, surfaceId }
   * No allocations.
   */
  sample(x, z, out) {
    const N = GRID_N, H = this.heights;
    let gx = (x - ORIGIN) * INV_CELL, gz = (z - ORIGIN) * INV_CELL;
    if (gx < 0) gx = 0; else if (gx > N - 1.0001) gx = N - 1.0001;
    if (gz < 0) gz = 0; else if (gz > N - 1.0001) gz = N - 1.0001;
    const ix = gx | 0, iz = gz | 0, fx = gx - ix, fz = gz - iz;
    const i00 = iz * N + ix;
    const h00 = H[i00], h10 = H[i00 + 1], h01 = H[i00 + N], h11 = H[i00 + N + 1];
    const hx0 = h00 + (h10 - h00) * fx, hx1 = h01 + (h11 - h01) * fx;
    let h = hx0 + (hx1 - hx0) * fz;
    let dhdx = ((h10 - h00) * (1 - fz) + (h11 - h01) * fz) * INV_CELL;
    let dhdz = (hx1 - hx0) * INV_CELL;
    let surf = -1;

    // ---- track corridor (asphalt / curb) via the bilinear signed lateral offset field ----
    const C = this.corr;
    const cx = ix - C.i0, cz = iz - C.k0;
    if (cx >= 0 && cz >= 0 && cx < C.nx - 1 && cz < C.nz - 1) {
      const LAT = C.lat, c00 = cz * C.nx + cx, nx = C.nx;
      const l00 = LAT[c00], l10 = LAT[c00 + 1], l01 = LAT[c00 + nx], l11 = LAT[c00 + nx + 1];
      if (l00 < 1000 && l10 < 1000 && l01 < 1000 && l11 < 1000) {
        const lx0 = l00 + (l10 - l00) * fx, lx1 = l01 + (l11 - l01) * fx;
        const lat = lx0 + (lx1 - lx0) * fz;
        const T = this.track;
        const al = lat < 0 ? -lat : lat;
        if (al < T.halfWidth) {
          surf = 0;
        } else if (al < T.halfWidth + T.curbWidth) {
          // nearest cell's centreline index decides whether this corner has a curb on that side
          const si = C.sIdx[c00 + (fz > 0.5 ? nx : 0) + (fx > 0.5 ? 1 : 0)];
          if (si >= 0) {
            const idx = Math.round(si) % T.n;
            if ((lat > 0 ? T.curbR[idx] : T.curbL[idx]) === 1) {
              surf = 1;
              // raised curb profile + its slope along the lateral direction (= gradient of lat field)
              const u = al - T.halfWidth;
              let ch, dch;
              if (u < CURB_RISE) { const t = u / CURB_RISE; ch = CURB_H * t * t * (3 - 2 * t); dch = CURB_H * 6 * t * (1 - t) / CURB_RISE; }
              else if (u > T.curbWidth - CURB_FALL) { const t = (T.curbWidth - u) / CURB_FALL; ch = CURB_H * t * t * (3 - 2 * t); dch = -CURB_H * 6 * t * (1 - t) / CURB_FALL; }
              else { ch = CURB_H; dch = 0; }
              h += ch;
              if (dch !== 0) {
                const sg = lat > 0 ? 1 : -1;
                const dlx = ((l10 - l00) * (1 - fz) + (l11 - l01) * fz) * INV_CELL;
                const dlz = (lx1 - lx0) * INV_CELL;
                dhdx += dch * sg * dlx;
                dhdz += dch * sg * dlz;
              }
            }
          }
        } else if (al < -T.paddock.pitLane[0] && lat < 0) {
          // pit lane asphalt
          const si = C.sIdx[c00];
          if (si >= 0 && lat > T.paddock.pitLane[0] && lat < T.paddock.pitLane[1] && T.inRange(si * T.ds, T.paddock.s0, T.paddock.s1)) surf = 0;
        }
      }
    }
    if (surf < 0) {
      if (h < this.waterLevel && this.isLake(x, z, h)) surf = 5;
      else {
        const o = ((iz + (fz > 0.5 ? 1 : 0)) * N + ix + (fx > 0.5 ? 1 : 0)) * 4;
        const S = this.splat;
        surf = S[o] > 127 ? 4 : S[o + 1] > 140 ? 3 : 2;
      }
    }
    out.height = h;
    const il = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
    out.normal.set(-dhdx * il, il, -dhdz * il);
    out.surfaceId = surf;
    out.surface = SURF_NAME[surf];
    out.grip = SURF_GRIP[surf];
    out.rolling = SURF_ROLL[surf];
    return out;
  }
}

const N4 = (GRID_N - 1) / 2 + 1;
/** Evaluate f on the 4 m lattice (every second grid vertex). */
function lattice4(f) {
  const a = new Float32Array(N4 * N4);
  for (let k = 0; k < N4; k++) for (let i = 0; i < N4; i++) a[k * N4 + i] = f(ORIGIN + i * 4, ORIGIN + k * 4);
  return a;
}
/** Value of a 4 m lattice at 2 m grid vertex (i, k). */
function lat4(a, i, k) {
  const i4 = i >> 1, k4 = k >> 1, fi = (i & 1) * 0.5, fk = (k & 1) * 0.5;
  const i4b = i4 + 1 < N4 ? i4 + 1 : i4, k4b = k4 + 1 < N4 ? k4 + 1 : k4;
  const p = a[k4 * N4 + i4] + (a[k4 * N4 + i4b] - a[k4 * N4 + i4]) * fi;
  const q = a[k4b * N4 + i4] + (a[k4b * N4 + i4b] - a[k4b * N4 + i4]) * fi;
  return p + (q - p) * fk;
}

function now() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }
