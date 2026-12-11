// Canvas HUD gauge: a small heading-up minimap in the low-poly look (octagon window).
// Roads are pre-rendered once to an offscreen canvas; per frame only a rotated crop is blitted and
// a few tiny paths are filled. No allocations and no text rendering in update().
// (The speed/rpm readout is DOM now – see ui.js `dlg-spd`.)

const TAU = Math.PI * 2;
const INK = '#191b38';
const YELLOW = '#ffc93c';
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
    const s = this.scale, S = 14;
    const c = makeCanvas(Math.round(S * s), Math.round(S * s));
    const g = c.getContext('2d');
    g.setTransform(s, 0, 0, s, 0, 0);
    g.fillStyle = YELLOW;
    octagon(g, S / 2, S / 2, S / 2 - 0.5); g.fill();
    g.fillStyle = INK;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'italic 900 9px "Avenir Next", "Segoe UI", system-ui, sans-serif';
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
    pass(8, 'rgba(6,7,22,0.6)');
    pass(4.2, 'rgba(236,238,255,0.92)');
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
    const rMax = W * 0.42;
    if (others) {
      g.lineWidth = 2 * s;
      g.strokeStyle = INK;
      g.fillStyle = MINT;
      const d = 4.6 * s;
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
    const a = 7 * s;
    g.fillStyle = YELLOW;
    g.strokeStyle = INK;
    g.lineWidth = 2 * s;
    g.lineJoin = 'miter';
    g.beginPath();
    g.moveTo(cx, cy - a * 1.25);
    g.lineTo(cx + a * 0.85, cy + a * 0.8);
    g.lineTo(cx, cy + a * 0.35);
    g.lineTo(cx - a * 0.85, cy + a * 0.8);
    g.closePath();
    g.stroke(); g.fill();
    // north marker on the rim (world -Z rotated into screen space)
    const nr = W * 0.405;
    const nx = W * 0.5 + sh * nr, ny = W * 0.5 - ch * nr;
    const ns = this.north.width;
    g.drawImage(this.north, nx - ns / 2, ny - ns / 2);
  }
}
