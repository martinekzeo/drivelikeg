// Small procedural canvas textures (browser only): road marking atlas, lit-window facade tile,
// neon/billboard atlas, direction-sign atlas, soft glow for fake light pools.
import * as THREE from 'three';
import { mulberry32 } from './noise.js';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function finish(tex, renderer, { srgb = true, repeat = true, aniso = 8, mips = true } = {}) {
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(aniso, renderer ? renderer.capabilities.getMaxAnisotropy() : 1);
  tex.generateMipmaps = mips;
  tex.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------------------------
// Road atlas: 8 columns (regions) × 128 px; v = 512 px = ROAD_V_PERIOD metres along the road.
export const ROAD_V_PERIOD = 16;
export const REGION = {
  LANE_DD: 0, // dashed left, dashed right
  LANE_SD: 1, // solid left, dashed right
  LANE_DS: 2, // dashed left, solid right
  LANE_SS: 3, // solid both
  SHOULDER: 4,
  CONCRETE: 5,
  GORE: 6,
  PLAIN: 7,
};
const RW = 128, RH = 512, NREG = 8;
/** u range [u0,u1] of a region (inset half a texel against bleeding). */
export function regionU(r) {
  const w = 1 / NREG, e = 0.5 / (RW * NREG);
  return [r * w + e, (r + 1) * w - e];
}

/**
 * @param opts { base: [r,g,b] 0..255 asphalt, line: css colour, wear: 0..1, dash: [on, period] metres }
 */
export function makeRoadAtlas(renderer, opts = {}) {
  const base = opts.base || [52, 54, 58];
  const lineCol = opts.line || [236, 236, 228];
  const wear = opts.wear ?? 1;
  const dashOn = opts.dashOn ?? 6;
  const W = RW * NREG;
  const c = canvas(W, RH), ctx = c.getContext('2d');
  const img = ctx.createImageData(W, RH), d = img.data;
  const rand = mulberry32(opts.seed || 911);
  // coarse blotch field (tileable along v)
  const BN = 16, blot = new Float32Array(BN * BN);
  for (let i = 0; i < blot.length; i++) blot[i] = rand();
  const blotAt = (u, v) => {
    const fx = u * BN, fy = v * BN;
    const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    const g = (a, b) => blot[((b + BN) % BN) * BN + ((a + BN) % BN)];
    const a0 = g(ix, iy) + (g(ix + 1, iy) - g(ix, iy)) * tx;
    const a1 = g(ix, iy + 1) + (g(ix + 1, iy + 1) - g(ix, iy + 1)) * tx;
    return a0 + (a1 - a0) * ty;
  };
  const lineHalf = 2.9; // px at a lane edge (≈ 0.16 m line on a 3.6 m lane)
  const dashPx = (dashOn / ROAD_V_PERIOD) * RH;
  for (let y = 0; y < RH; y++) {
    for (let x = 0; x < W; x++) {
      const reg = Math.floor(x / RW), lx = x % RW, u = lx / RW;
      let k = 1 + (blotAt(x / W * 2, y / RH) - 0.5) * 0.16 + (rand() - 0.5) * 0.22;
      if (rand() < 0.03) k += 0.25 * rand();
      let r = base[0] * k, g = base[1] * k, b = base[2] * k;
      const isLane = reg <= 3 || reg === REGION.PLAIN;
      if (isLane) {
        // tyre wear paths lighter, oil streak darker in the middle
        const wp = Math.exp(-(((u - 0.27) / 0.08) ** 2)) + Math.exp(-(((u - 0.73) / 0.08) ** 2));
        const oil = Math.exp(-(((u - 0.5) / 0.06) ** 2));
        const m = 1 + wear * (0.16 * wp - 0.12 * oil);
        r *= m; g *= m; b *= m;
      } else if (reg === REGION.SHOULDER) {
        r *= 1.06; g *= 1.06; b *= 1.05;
      } else if (reg === REGION.CONCRETE) {
        const cv = 150 + (rand() - 0.5) * 20 + (blotAt(u, y / RH) - 0.5) * 16;
        r = cv; g = cv * 0.99; b = cv * 0.96;
      }
      let line = 0;
      const dashed = y < dashPx;
      if (reg <= 3) {
        const leftSolid = reg === 1 || reg === 3, rightSolid = reg === 2 || reg === 3;
        if (lx < lineHalf && (leftSolid || dashed)) line = 1;
        if (lx > RW - 1 - lineHalf && (rightSolid || dashed)) line = 1;
      } else if (reg === REGION.GORE) {
        // diagonal hatching + solid edges
        const t = ((lx * 1.6 + y) % 96);
        if (t < 16) line = 0.9;
        if (lx < lineHalf || lx > RW - 1 - lineHalf) line = 1;
      }
      if (line) {
        const n = 0.9 + rand() * 0.1;
        r = lineCol[0] * n * line + r * (1 - line);
        g = lineCol[1] * n * line + g * (1 - line);
        b = lineCol[2] * n * line + b * (1 - line);
      }
      const i = (y * W + x) * 4;
      d[i] = Math.min(255, r); d[i + 1] = Math.min(255, g); d[i + 2] = Math.min(255, b); d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finish(new THREE.CanvasTexture(c), renderer, { aniso: 16 });
}

// ---------------------------------------------------------------------------------------------
/**
 * Lit-window facade tile: 16 bays × 16 floors (WIN_CELL metres each), two variants stacked vertically
 * (v 0..0.5 punched windows, 0.5..1 ribbon glazing). Emissive: black = unlit facade.
 */
export const WIN_CELL = [3.2, 3.6];
export const WIN_TILE = [16, 16];
export function makeWindowTexture(renderer, seed = 3) {
  const CW = 32, CH = 32, NX = WIN_TILE[0], NY = WIN_TILE[1];
  const c = canvas(CW * NX, CH * NY * 2), ctx = c.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height);
  const rand = mulberry32(seed);
  const temps = ['#ffcf8a', '#ffe0ae', '#fff0d6', '#d6e4ff', '#ffbe6e', '#c2d6ff', '#ffd9a0'];
  for (let variant = 0; variant < 2; variant++) {
    const y0 = variant * CH * NY;
    for (let fy = 0; fy < NY; fy++) {
      const r = rand();
      const floorP = r < 0.16 ? 0.8 : r < 0.45 ? 0.32 : 0.08;
      const floorTemp = temps[Math.floor(rand() * temps.length)];
      for (let fx = 0; fx < NX; fx++) {
        const x = fx * CW, y = y0 + fy * CH;
        const wx = variant ? x : x + 7, ww = variant ? CW : CW - 14;
        const wy = y + (variant ? 9 : 8), wh = variant ? 15 : 17;
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#070912';
        ctx.fillRect(wx, wy, ww, wh);
        const lit = rand() < floorP;
        if (lit) {
          ctx.fillStyle = rand() < 0.8 ? floorTemp : temps[Math.floor(rand() * temps.length)];
          ctx.globalAlpha = 0.5 + rand() * 0.5;
          ctx.fillRect(wx, wy, ww, wh);
          if (rand() < 0.35) { ctx.fillStyle = '#000'; ctx.globalAlpha = 0.45; ctx.fillRect(wx, wy, ww, wh * (0.3 + rand() * 0.5)); }
        } else if (rand() < 0.05) {
          ctx.fillStyle = '#3d5cff'; ctx.globalAlpha = 0.45;
          ctx.fillRect(wx + 2, wy + 3, ww - 4, wh - 5);
        }
        if (variant) { ctx.globalAlpha = 1; ctx.fillStyle = '#000'; ctx.fillRect(x + CW - 2, wy, 2, wh); } // mullion
      }
    }
  }
  ctx.globalAlpha = 1;
  return finish(new THREE.CanvasTexture(c), renderer, { aniso: 4 });
}

// ---------------------------------------------------------------------------------------------
/** Neon / billboard atlas: cols × rows cells of 512×128. Returns { texture, cells: [{u0,v0,u1,v1, aspect}] } */
export function makeSignAtlas(renderer, items) {
  const CW = 512, CH = 128, cols = 2;
  const rows = Math.ceil(items.length / cols);
  const c = canvas(CW * cols, CH * rows), ctx = c.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height);
  const cells = [];
  items.forEach((it, i) => {
    const x = (i % cols) * CW, y = Math.floor(i / cols) * CH;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = it.bg || '#0b0716';
    ctx.fillRect(4, 4, CW - 8, CH - 8);
    ctx.strokeStyle = it.edge || it.color;
    ctx.lineWidth = 6;
    ctx.shadowColor = it.color; ctx.shadowBlur = 18;
    if (it.frame !== false) ctx.strokeRect(12, 12, CW - 24, CH - 24);
    ctx.font = `${it.weight || 900} ${it.italic === false ? '' : 'italic'} ${it.size || 62}px system-ui, "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = it.color;
    ctx.fillText(it.text, CW / 2, CH / 2 + (it.sub ? -12 : 2));
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.55;
    ctx.fillText(it.text, CW / 2, CH / 2 + (it.sub ? -12 : 2));
    ctx.globalAlpha = 1;
    if (it.sub) {
      ctx.font = `700 26px system-ui, "Segoe UI", Arial, sans-serif`;
      ctx.fillStyle = it.subColor || '#ffffff';
      ctx.fillText(it.sub, CW / 2, CH / 2 + 34);
    }
    ctx.restore();
    cells.push({ u0: x / c.width, u1: (x + CW) / c.width, v0: 1 - (y + CH) / c.height, v1: 1 - y / c.height, aspect: CW / CH });
  });
  const tex = finish(new THREE.CanvasTexture(c), renderer, { repeat: false, aniso: 8 });
  return { texture: tex, cells };
}

/** Direction-sign atlas (gantries): panels 512×256 → { texture, cells } */
export function makeDirectionSigns(renderer, panels, { bg = '#0f5a3c', fg = '#ffffff' } = {}) {
  const CW = 512, CH = 256, cols = 2;
  const rows = Math.ceil(panels.length / cols);
  const c = canvas(CW * cols, CH * rows), ctx = c.getContext('2d');
  const cells = [];
  panels.forEach((p, i) => {
    const x = (i % cols) * CW, y = Math.floor(i / cols) * CH;
    ctx.save(); ctx.translate(x, y);
    ctx.fillStyle = p.bg || bg; ctx.fillRect(0, 0, CW, CH);
    ctx.strokeStyle = fg; ctx.lineWidth = 6; ctx.strokeRect(10, 10, CW - 20, CH - 20);
    ctx.fillStyle = fg; ctx.textBaseline = 'middle';
    // arrow
    const ax = p.arrow === 'right' ? CW - 70 : p.arrow === 'left' ? 70 : CW - 66;
    ctx.save(); ctx.translate(ax, CH / 2);
    const rot = p.arrow === 'right' ? Math.PI / 4 : p.arrow === 'left' ? -Math.PI / 4 : 0;
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.moveTo(0, -60); ctx.lineTo(28, -24); ctx.lineTo(10, -24); ctx.lineTo(10, 56); ctx.lineTo(-10, 56); ctx.lineTo(-10, -24); ctx.lineTo(-28, -24);
    ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.textAlign = 'left';
    const tx = p.arrow === 'left' ? 120 : 34;
    const maxW = CW - 120 - (p.num ? 70 : 0) - (p.arrow === 'left' ? 90 : 0);
    p.lines.forEach((ln, k) => {
      let fs = 48;
      ctx.font = `700 ${fs}px system-ui, "Segoe UI", Arial, sans-serif`;
      while (ctx.measureText(ln).width > maxW && fs > 26) { fs -= 2; ctx.font = `700 ${fs}px system-ui, "Segoe UI", Arial, sans-serif`; }
      ctx.fillText(ln, tx, 64 + k * 64 + (p.lines.length === 1 ? 64 : p.lines.length === 2 ? 32 : 0));
    });
    if (p.num) {
      ctx.fillStyle = '#f2c230'; ctx.fillRect(CW - 150, 22, 92, 50);
      ctx.fillStyle = '#111'; ctx.font = '800 36px system-ui, Arial'; ctx.textAlign = 'center';
      ctx.fillText(p.num, CW - 104, 48);
    }
    ctx.restore();
    cells.push({ u0: x / c.width, u1: (x + CW) / c.width, v0: 1 - (y + CH) / c.height, v1: 1 - y / c.height, aspect: CW / CH });
  });
  const tex = finish(new THREE.CanvasTexture(c), renderer, { repeat: false, aniso: 8 });
  return { texture: tex, cells };
}

/** Soft radial glow (white, alpha in rgb for additive blending). */
export function makeGlowTexture(renderer, { size = 64, falloff = 1.6 } = {}) {
  const c = canvas(size, size), ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size), d = img.data;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (x + 0.5) / size * 2 - 1, dy = (y + 0.5) / size * 2 - 1;
    const r = Math.min(1, Math.hypot(dx, dy));
    const v = Math.pow(1 - r, falloff) * 255;
    const i = (y * size + x) * 4;
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return finish(new THREE.CanvasTexture(c), renderer, { srgb: false, repeat: false, aniso: 1 });
}
