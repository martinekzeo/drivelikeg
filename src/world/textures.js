// Procedural canvas textures (small, mipmapped, anisotropic). Browser only.
import * as THREE from 'three';
import { mulberry32 } from './noise.js';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function finish(tex, renderer, { srgb = true, repeat = true, aniso = 8 } = {}) {
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(aniso, renderer ? renderer.capabilities.getMaxAnisotropy() : 1);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Tileable value noise into a Float32Array (size², values 0..1). */
function tileNoise(size, cells, rand) {
  const g = new Float32Array(cells * cells);
  for (let i = 0; i < g.length; i++) g[i] = rand();
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells, iy = Math.floor(fy), ty = fy - iy;
    const sy = ty * ty * (3 - 2 * ty);
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, ix = Math.floor(fx), tx = fx - ix;
      const sx = tx * tx * (3 - 2 * tx);
      const a = g[(iy % cells) * cells + (ix % cells)], b = g[(iy % cells) * cells + ((ix + 1) % cells)];
      const c = g[((iy + 1) % cells) * cells + (ix % cells)], d = g[((iy + 1) % cells) * cells + ((ix + 1) % cells)];
      out[y * size + x] = (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
    }
  }
  return out;
}

/**
 * Asphalt: u across the 12 m road (0 = left edge), v along (one tile = 12 m).
 * Fine grain + aggregate speckles + soft blotches + white edge lines.
 */
export function makeAsphaltTexture(renderer) {
  const S = 512;
  const c = canvas(S, S), ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S), d = img.data;
  const rand = mulberry32(77);
  const blot = tileNoise(S, 8, rand), blot2 = tileNoise(S, 32, rand);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      let v = 0.36 + (blot[i] - 0.5) * 0.06 + (blot2[i] - 0.5) * 0.05 + (rand() - 0.5) * 0.11;
      if (rand() < 0.035) v += 0.12 * rand(); // light aggregate stones
      if (rand() < 0.02) v -= 0.08;           // dark pits
      const u = x / S;
      // white edge lines: 12 cm wide, 25 cm in from each edge (road is 12 m wide)
      const lineL = u > 0.25 / 12 && u < 0.37 / 12;
      const lineR = u > 1 - 0.37 / 12 && u < 1 - 0.25 / 12;
      let r = v, g = v, b = v * 1.03;
      if (lineL || lineR) { const w = 0.86 + (rand() - 0.5) * 0.08; r = g = b = w; }
      d[i * 4] = Math.max(0, Math.min(255, r * 255));
      d[i * 4 + 1] = Math.max(0, Math.min(255, g * 255));
      d[i * 4 + 2] = Math.max(0, Math.min(255, b * 255));
      d[i * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finish(new THREE.CanvasTexture(c), renderer);
}

/** Red/white curb stripes: u across the curb, v along (one tile = one red + one white block). */
export function makeCurbTexture(renderer) {
  const W = 32, H = 128;
  const c = canvas(W, H), ctx = c.getContext('2d');
  ctx.fillStyle = '#c81e1e'; ctx.fillRect(0, 0, W, H / 2);
  ctx.fillStyle = '#efefea'; ctx.fillRect(0, H / 2, W, H / 2);
  // subtle wear
  const rand = mulberry32(5);
  for (let i = 0; i < 500; i++) {
    ctx.fillStyle = `rgba(40,40,40,${rand() * 0.12})`;
    ctx.fillRect(rand() * W, rand() * H, 1 + rand() * 2, 1 + rand() * 2);
  }
  return finish(new THREE.CanvasTexture(c), renderer);
}

/** Tileable greyscale detail noise for terrain/gravel (R = fine, G = medium, B = coarse). Linear data. */
export function makeDetailTexture(renderer) {
  const S = 256;
  const c = canvas(S, S), ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S), d = img.data;
  const rand = mulberry32(99);
  const n1 = tileNoise(S, 64, rand), n2 = tileNoise(S, 16, rand), n3 = tileNoise(S, 4, rand), n4 = tileNoise(S, 128, rand);
  for (let i = 0; i < S * S; i++) {
    d[i * 4] = (n1[i] * 0.55 + n4[i] * 0.45) * 255;
    d[i * 4 + 1] = n2[i] * 255;
    d[i * 4 + 2] = n3[i] * 255;
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return finish(new THREE.CanvasTexture(c), renderer, { srgb: false });
}

/** Black/white checker for the start/finish line (u across the road, v along). */
export function makeCheckerTexture(renderer) {
  const c = canvas(48, 4), ctx = c.getContext('2d');
  for (let y = 0; y < 4; y++) for (let x = 0; x < 48; x++) {
    ctx.fillStyle = (x + y) % 2 ? '#111' : '#f2f2f2';
    ctx.fillRect(x, y, 1, 1);
  }
  const t = finish(new THREE.CanvasTexture(c), renderer, { repeat: false });
  t.magFilter = THREE.NearestFilter;
  return t;
}

/** Atlas of 8 fictional trackside banners (2 columns × 4 rows, each 512×128). */
export const BANNERS = [
  { text: 'DRIVE LIKE G', bg: '#0b0d12', fg: '#ffffff', accent: '#ff3b3b' },
  { text: 'VLČÍ KOPCE', bg: '#f4f1ea', fg: '#14213d', accent: '#e63946' },
  { text: 'APEX FUEL', bg: '#ffb703', fg: '#1d1d1d', accent: '#1d1d1d' },
  { text: 'GRIPTECH', bg: '#1d3557', fg: '#f1faee', accent: '#a8dadc' },
  { text: 'NORDVOLT', bg: '#2a9d8f', fg: '#ffffff', accent: '#e9c46a' },
  { text: 'RYCHLÍK', bg: '#e63946', fg: '#ffffff', accent: '#ffffff' },
  { text: 'KAMENKA', bg: '#264653', fg: '#e9c46a', accent: '#e76f51' },
  { text: 'PIT LANE', bg: '#111111', fg: '#ffd60a', accent: '#ffd60a' },
];
export function makeBannerAtlas(renderer) {
  const c = canvas(1024, 512), ctx = c.getContext('2d');
  BANNERS.forEach((b, i) => {
    const x = (i % 2) * 512, y = Math.floor(i / 2) * 128;
    ctx.fillStyle = b.bg; ctx.fillRect(x, y, 512, 128);
    ctx.fillStyle = b.accent; ctx.fillRect(x, y + 112, 512, 16);
    ctx.save();
    ctx.translate(x + 256, y + 60);
    ctx.transform(1, 0, -0.18, 1, 0, 0); // italic slant
    ctx.fillStyle = b.fg;
    ctx.font = '900 76px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(b.text, 0, 0, 480);
    ctx.restore();
  });
  return finish(new THREE.CanvasTexture(c), renderer, { repeat: false });
}

/** Soft radial glow (lamp light pools / lamp halos). */
export function makeGlowTexture() {
  const S = 64;
  const c = canvas(S, S), ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Tileable normal map from noise (water ripples). */
export function makeRippleNormal(renderer) {
  const S = 128;
  const rand = mulberry32(31);
  const h = tileNoise(S, 16, rand), h2 = tileNoise(S, 32, rand);
  const c = canvas(S, S), ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S), d = img.data;
  const H = (x, y) => { const i = ((y + S) % S) * S + ((x + S) % S); return h[i] * 0.6 + h2[i] * 0.4; };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = (H(x + 1, y) - H(x - 1, y)) * 4, dy = (H(x, y + 1) - H(x, y - 1)) * 4;
    const l = Math.hypot(dx, dy, 1);
    const i = (y * S + x) * 4;
    d[i] = (-dx / l * 0.5 + 0.5) * 255; d[i + 1] = (-dy / l * 0.5 + 0.5) * 255; d[i + 2] = (1 / l * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return finish(new THREE.CanvasTexture(c), renderer, { srgb: false });
}
