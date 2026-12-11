// Deterministic noise helpers (pure JS, no allocations in the hot functions).
// Used at load time for the terrain heightfield, splat map and scenery scattering.

/** Small, fast seeded PRNG. Returns a function producing floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer hash → [0,1). Handy for per-cell / per-index stable randomness. */
export function hash2(ix, iz, seed = 0) {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * 2D gradient (Perlin-style) noise with a seeded permutation table.
 * noise(x, z) returns roughly [-1, 1].
 */
export class Noise2D {
  constructor(seed = 1) {
    const rand = mulberry32(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const t = p[i]; p[i] = p[j]; p[j] = t;
    }
    this.perm = new Uint8Array(512);
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
    // 16 unit gradients around the circle
    this.gx = new Float32Array(16);
    this.gz = new Float32Array(16);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + 0.3;
      this.gx[i] = Math.cos(a);
      this.gz[i] = Math.sin(a);
    }
  }

  noise(x, z) {
    const perm = this.perm, gx = this.gx, gz = this.gz;
    const xf = Math.floor(x), zf = Math.floor(z);
    const X = xf & 255, Z = zf & 255;
    const fx = x - xf, fz = z - zf;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
    const a = perm[X] + Z, b = perm[X + 1] + Z;
    const g00 = perm[a] & 15, g01 = perm[a + 1] & 15, g10 = perm[b] & 15, g11 = perm[b + 1] & 15;
    const n00 = gx[g00] * fx + gz[g00] * fz;
    const n10 = gx[g10] * (fx - 1) + gz[g10] * fz;
    const n01 = gx[g01] * fx + gz[g01] * (fz - 1);
    const n11 = gx[g11] * (fx - 1) + gz[g11] * (fz - 1);
    const nx0 = n00 + u * (n10 - n00);
    const nx1 = n01 + u * (n11 - n01);
    return (nx0 + v * (nx1 - nx0)) * 1.4142;
  }

  /** Fractal Brownian motion, result roughly [-1, 1]. */
  fbm(x, z, octaves = 5, lacunarity = 2.0, gain = 0.5) {
    let sum = 0, amp = 1, norm = 0, f = 1;
    for (let i = 0; i < octaves; i++) {
      sum += amp * this.noise(x * f + i * 17.13, z * f - i * 9.71);
      norm += amp;
      amp *= gain;
      f *= lacunarity;
    }
    return sum / norm;
  }

  /** Ridged multifractal-ish noise in [0, 1] (sharp crests) for mountains. */
  ridged(x, z, octaves = 5, lacunarity = 2.0, gain = 0.5) {
    let sum = 0, amp = 1, norm = 0, f = 1, prev = 1;
    for (let i = 0; i < octaves; i++) {
      let n = 1 - Math.abs(this.noise(x * f + i * 31.7, z * f + i * 11.3));
      n *= n;
      sum += n * amp * prev;
      prev = n;
      norm += amp;
      amp *= gain;
      f *= lacunarity;
    }
    return sum / norm;
  }
}

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
