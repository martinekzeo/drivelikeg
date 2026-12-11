// Canvas HUD gauges in the low-poly look: a faceted speedometer (segmented rpm arc on an octagon
// plate) and a heading-up minimap.
// Both pre-render their static parts to offscreen canvases and only blit + fill a few small paths
// per frame. No allocations and no text rendering in update().

const TAU = Math.PI * 2;
const INK = '#191b38';
const CREAM = '#fff6e6';
const YELLOW = '#ffc93c';
const CORAL = '#ff5c7a';
const MINT = '#35e0a1';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w); c.height = Math.max(1, h);
  return c;
}

/** Octagon path (flat top) centred at cx,cy with circumradius r. */
function octagon(g, cx, cy, r, rot = Math.PI / 8) {
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = rot + (i * TAU) / 8;
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    if (i) g.lineTo(x, y); else g.moveTo(x, y);
  }
  g.closePath();
}

// ---------------------------------------------------------------------------------------------
// Speedometer: 270° arc of flat quad segments, red zone from the redline, shift flash.
export class Speedo {
  /** @param {HTMLCanvasElement} canvas  CSS size = size × size */
  constructor(canvas, size = 250) {
    this.canvas = canvas;
    this.size = size;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;
    this.staticLayer = null;
    this.segs = 30;
    this.redline = 7000;
    this.maxRpm = 7600;
    this.scaleMax = 8000;
    this.disp = 0;
    this.lastLit = -1;
    this.lastFlash = -1;
    this.flashT = 0;
    this.shift = false;
    this.a0 = Math.PI * 0.75;
    this.sweep = Math.PI * 1.5;
    // segment polygon corners (canvas px, filled by _buildStatic): 8 floats per segment
    this.poly = new Float32Array(this.segs * 8);
    this.segRpm = new Float32Array(this.segs);
  }

  setScale(s) {
    s = Math.min(3, Math.max(1, s));
    const px = Math.round(this.size * s);
    if (Math.abs(s - this.scale) < 0.01 && this.staticLayer && this.canvas.width === px) return;
    this.scale = s;
    this.canvas.width = px; this.canvas.height = px;
    this._buildStatic();
  }

  setEngine(idle, redline, maxRpm) {
    if (redline === this.redline && maxRpm === this.maxRpm && this.staticLayer) return;
    this.redline = redline || 7000;
    this.maxRpm = maxRpm || this.redline * 1.06;
    this.scaleMax = Math.ceil((this.maxRpm + 250) / 1000) * 1000;
    this._buildStatic();
  }

  _ang(rpm) { return this.a0 + this.sweep * Math.min(1, Math.max(0, rpm / this.scaleMax)); }

  _buildStatic() {
    const S = this.size, s = this.scale;
    const c = this.staticLayer || makeCanvas(1, 1);
    c.width = Math.round(S * s); c.height = Math.round(S * s);
    const g = c.getContext('2d');
    g.setTransform(s, 0, 0, s, 0, 0);
    g.clearRect(0, 0, S, S);
    const cx = S / 2, cy = S / 2;
    const R2 = S * 0.43, R1 = S * 0.35;

    // plate: octagon split into 8 flat-shaded triangles (low-poly facets) + chunky rim
    const PR = S * 0.495;
    g.globalAlpha = 0.9;
    g.fillStyle = '#121430';
    octagon(g, cx, cy + 4, PR); g.fill(); // extrusion / drop face
    const shades = ['#272b56', '#23274f', '#1f2248', '#1c1f42', '#1a1d3e', '#1c1f42', '#202449', '#252851'];
    for (let i = 0; i < 8; i++) {
      const a = Math.PI / 8 + (i * TAU) / 8, b = a + TAU / 8;
      g.fillStyle = shades[i];
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * PR, cy + Math.sin(a) * PR);
      g.lineTo(cx + Math.cos(b) * PR, cy + Math.sin(b) * PR);
      g.closePath();
      g.fill();
    }
    g.globalAlpha = 1;
    g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.lineWidth = 3;
    octagon(g, cx, cy, PR - 3); g.stroke();

    // segments
    const N = this.segs, gap = 0.012;
    const step = this.sweep / N;
    for (let i = 0; i < N; i++) {
      const a = this.a0 + i * step + gap, b = this.a0 + (i + 1) * step - gap;
      const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
      // outer edge grows slightly toward the top end (chunkier at high rpm)
      const r2 = R2 + (i / N) * S * 0.025;
      const o = i * 8;
      const P = this.poly;
      P[o] = (cx + ca * R1) * s; P[o + 1] = (cy + sa * R1) * s;
      P[o + 2] = (cx + ca * r2) * s; P[o + 3] = (cy + sa * r2) * s;
      P[o + 4] = (cx + cb * r2) * s; P[o + 5] = (cy + sb * r2) * s;
      P[o + 6] = (cx + cb * R1) * s; P[o + 7] = (cy + sb * R1) * s;
      this.segRpm[i] = ((i + 0.5) / N) * this.scaleMax;
      const red = this.segRpm[i] >= this.redline;
      g.fillStyle = red ? 'rgba(255,92,122,0.42)' : 'rgba(255,255,255,0.11)';
      g.beginPath();
      g.moveTo(cx + ca * R1, cy + sa * R1);
      g.lineTo(cx + ca * r2, cy + sa * r2);
      g.lineTo(cx + cb * r2, cy + sb * r2);
      g.lineTo(cx + cb * R1, cy + sb * R1);
      g.closePath();
      g.fill();
    }

    // rpm labels (×1000)
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'italic 900 13px "Avenir Next", "Segoe UI", system-ui, sans-serif';
    const every = this.scaleMax > 10000 ? 2000 : 1000;
    for (let r = 0; r <= this.scaleMax; r += every) {
      const a = this._ang(r);
      const rt = R1 - 13;
      g.fillStyle = r >= this.redline ? CORAL : 'rgba(255,246,230,0.55)';
      g.fillText(String(r / 1000), cx + Math.cos(a) * rt, cy + Math.sin(a) * rt);
    }
    this.staticLayer = c;
    this.lastLit = -1;
  }

  /** Per frame. Returns true while the shift light is on. Redraws only on visible change. */
  update(dt, rpm) {
    if (!this.staticLayer) return false;
    this.disp += (rpm - this.disp) * Math.min(1, dt * 20);
    const shiftPoint = this.redline * 0.965;
    this.shift = this.disp >= shiftPoint;
    let flash = 0;
    if (this.shift) { this.flashT += dt; flash = (Math.floor(this.flashT * 12) & 1) + 1; } else this.flashT = 0;
    let lit = 0;
    for (let i = 0; i < this.segs; i++) if (this.disp >= this.segRpm[i] - (this.scaleMax / this.segs) * 0.5) lit = i + 1;
    if (lit === this.lastLit && flash === this.lastFlash) return this.shift;
    this.lastLit = lit;
    this.lastFlash = flash;
    const g = this.ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.drawImage(this.staticLayer, 0, 0);
    const P = this.poly;
    const warm = this.redline * 0.72;
    for (let i = 0; i < lit; i++) {
      const r = this.segRpm[i];
      if (flash === 1) g.fillStyle = '#ffffff';
      else if (flash === 2) g.fillStyle = YELLOW;
      else g.fillStyle = r >= this.redline ? CORAL : r >= warm ? YELLOW : CREAM;
      const o = i * 8;
      g.beginPath();
      g.moveTo(P[o], P[o + 1]);
      g.lineTo(P[o + 2], P[o + 3]);
      g.lineTo(P[o + 4], P[o + 5]);
      g.lineTo(P[o + 6], P[o + 7]);
      g.closePath();
      g.fill();
    }
    return this.shift;
  }

  /** Force a redraw on the next update (after a canvas resize). */
  invalidate() { this.lastLit = -1; }
}

// ---------------------------------------------------------------------------------------------
// Heading-up minimap. Road lines are rendered once at a fixed scale into an offscreen canvas;
// per frame a rotated crop around the player is blitted, then other players + the player arrow.
export class Minimap {
  constructor(canvas, size = 210, viewRadiusM = 380) {
    this.canvas = canvas;
    this.size = size;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;
    this.cssPpm = (size * 0.5) / viewRadiusM;  // CSS px per metre on screen
    this.off = null;
    this.offPpm = 1;
    this.data = null;
    this.ox = 0; this.oz = 0;                     // world coords of offscreen pixel (0,0)
    this.north = this._northSprite();
  }

  setScale(s) {
    s = Math.min(3, Math.max(1, s));
    const px = Math.round(this.size * s);
    if (Math.abs(s - this.scale) < 0.01 && this.canvas.width === px && this.canvas.height === px) return;
    this.scale = s;
    this.canvas.width = px; this.canvas.height = px;
    this.north = this._northSprite();
    if (this.data) this._buildRoads();
  }

  /** minimap = { lines: [[{x,z},…],…], bounds: {minX,maxX,minZ,maxZ} } */
  setRoads(minimap) {
    this.data = minimap && minimap.lines ? minimap : null;
    this._buildRoads();
  }

  _northSprite() {
    const s = this.scale, S = 18;
    const c = makeCanvas(Math.round(S * s), Math.round(S * s));
    const g = c.getContext('2d');
    g.setTransform(s, 0, 0, s, 0, 0);
    g.fillStyle = YELLOW;
    octagon(g, S / 2, S / 2, S / 2 - 0.5); g.fill();
    g.fillStyle = INK;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'italic 900 11px "Avenir Next", "Segoe UI", system-ui, sans-serif';
    g.fillText('S', S / 2, S / 2 + 0.5);
    return c;
  }

  _buildRoads() {
    const d = this.data;
    if (!d) { this.off = null; return; }
    let { minX, maxX, minZ, maxZ } = d.bounds || {};
    if (!isFinite(minX)) {
      minX = minZ = Infinity; maxX = maxZ = -Infinity;
      for (const l of d.lines) for (const p of l) {
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
      }
    }
    const pad = 60;
    minX -= pad; minZ -= pad; maxX += pad; maxZ += pad;
    const ext = Math.max(maxX - minX, maxZ - minZ, 1);
    const want = this.cssPpm * this.scale;
    const ppm = Math.min(want, 2048 / ext);
    this.offPpm = ppm;
    this.ox = minX; this.oz = minZ;
    const w = Math.ceil((maxX - minX) * ppm), h = Math.ceil((maxZ - minZ) * ppm);
    const c = this.off && this.off.width === w && this.off.height === h ? this.off : makeCanvas(w, h);
    const g = c.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    const k = ppm / this.cssPpm; // offscreen px per CSS px of the final map
    g.lineJoin = 'round'; g.lineCap = 'round';
    const pass = (width, color) => {
      g.strokeStyle = color; g.lineWidth = width * k;
      for (const l of d.lines) {
        if (!l || l.length < 2) continue;
        g.beginPath();
        g.moveTo((l[0].x - minX) * ppm, (l[0].z - minZ) * ppm);
        for (let i = 1; i < l.length; i++) g.lineTo((l[i].x - minX) * ppm, (l[i].z - minZ) * ppm);
        g.stroke();
      }
    };
    pass(11, 'rgba(10,11,30,0.75)');
    pass(7, '#d8dcff');
    pass(1.6, 'rgba(25,27,56,0.55)');
    this.off = c;
  }

  /**
   * @param {number} x,z  player world position   @param {number} heading  (0 = facing -Z)
   * @param {Array<{x,z}>} others
   */
  update(x, z, heading, others) {
    const g = this.ctx;
    const W = this.canvas.width, s = this.scale;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, W);
    const cx = W * 0.5, cy = W * 0.6;
    const ch = Math.cos(heading), sh = Math.sin(heading);
    const ppmScreen = this.cssPpm * s; // canvas px per metre
    if (this.off) {
      const k = ppmScreen / this.offPpm;
      const px = (x - this.ox) * this.offPpm, pz = (z - this.oz) * this.offPpm;
      const half = Math.ceil((W * 0.75) / k); // crop half-size (offscreen px) covering the rotated view
      let sx = Math.floor(px - half), sy = Math.floor(pz - half);
      let sw = half * 2, sh2 = half * 2;
      // clamp crop to the offscreen canvas
      if (sx < 0) { sw += sx; sx = 0; }
      if (sy < 0) { sh2 += sy; sy = 0; }
      if (sx + sw > this.off.width) sw = this.off.width - sx;
      if (sy + sh2 > this.off.height) sh2 = this.off.height - sy;
      if (sw > 0 && sh2 > 0) {
        g.setTransform(ch * k, sh * k, -sh * k, ch * k, cx, cy);
        g.drawImage(this.off, sx, sy, sw, sh2, sx - px, sy - pz, sw, sh2);
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
    }
    // other players (diamonds), clamped to the edge
    const rMax = W * 0.44;
    if (others) {
      g.lineWidth = 2 * s;
      g.strokeStyle = INK;
      g.fillStyle = MINT;
      const d = 5.5 * s;
      for (let i = 0; i < others.length; i++) {
        const o = others[i];
        const dx = o.x - x, dz = o.z - z;
        let ex = (dx * ch - dz * sh) * ppmScreen, ey = (dx * sh + dz * ch) * ppmScreen;
        const ax = ex, ay = ey + (cy - W * 0.5);
        const len = Math.sqrt(ax * ax + ay * ay);
        if (len > rMax) { const f = rMax / len; ex = ax * f; ey = ay * f - (cy - W * 0.5); }
        const X = cx + ex, Y = cy + ey;
        g.beginPath();
        g.moveTo(X, Y - d); g.lineTo(X + d, Y); g.lineTo(X, Y + d); g.lineTo(X - d, Y);
        g.closePath();
        g.fill(); g.stroke();
      }
    }
    // player arrow (always pointing up)
    const a = 9 * s;
    g.fillStyle = YELLOW;
    g.strokeStyle = INK;
    g.lineWidth = 2.5 * s;
    g.lineJoin = 'miter';
    g.beginPath();
    g.moveTo(cx, cy - a * 1.25);
    g.lineTo(cx + a * 0.85, cy + a * 0.8);
    g.lineTo(cx, cy + a * 0.35);
    g.lineTo(cx - a * 0.85, cy + a * 0.8);
    g.closePath();
    g.stroke(); g.fill();
    // north marker on the rim (world -Z rotated into screen space)
    const nr = W * 0.41;
    const nx = W * 0.5 + sh * nr, ny = W * 0.5 - ch * nr;
    const ns = this.north.width;
    g.drawImage(this.north, nx - ns / 2, ny - ns / 2);
  }
}
