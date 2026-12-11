// Canvas HUD gauges: tachometer arc and north-up minimap.
// Both pre-render their static parts to an offscreen canvas once and only blit + draw a few
// primitives per frame (no allocations, no text rendering per frame).

const ACCENT = '#ff3b3b';
const TAU = Math.PI * 2;

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// ---------------------------------------------------------------------------------------------
// Tachometer: 270° arc, ticks every 1000 rpm, red zone from redline, white fill, shift LEDs.
export class Tachometer {
  /**
   * @param {HTMLCanvasElement} canvas visible canvas (CSS size = size × size)
   * @param {number} size CSS px
   */
  constructor(canvas, size = 300) {
    this.canvas = canvas;
    this.size = size;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;
    this.staticLayer = null;
    this.redline = 7000;
    this.maxRpm = 8000;
    this.scaleMax = 8000;
    this.disp = 0;          // smoothed displayed rpm
    this.lastDrawn = -1;
    this.lastLeds = -1;
    this.flash = 0;
    this.a0 = Math.PI * 0.75;          // start angle (bottom-left)
    this.sweep = Math.PI * 1.5;        // 270°
  }

  /** Call on resize / zoom change with the total pixel scale (dpr × css zoom). */
  setScale(s) {
    s = Math.min(3, Math.max(1, s));
    if (Math.abs(s - this.scale) < 0.01 && this.staticLayer) return;
    this.scale = s;
    const px = Math.round(this.size * s);
    this.canvas.width = px; this.canvas.height = px;
    this._buildStatic();
  }

  setEngine(idle, redline, maxRpm) {
    if (redline === this.redline && maxRpm === this.maxRpm && this.staticLayer) return;
    this.redline = redline;
    this.maxRpm = maxRpm;
    this.scaleMax = Math.ceil((maxRpm + 200) / 1000) * 1000;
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
    const cx = S / 2, cy = S / 2 + 6, R = S * 0.4;
    this.cx = cx; this.cy = cy; this.R = R;

    // soft dark disc behind the gauge for legibility over bright scenery
    const bg = g.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.25);
    bg.addColorStop(0, 'rgba(6,8,12,0.62)');
    bg.addColorStop(0.75, 'rgba(6,8,12,0.42)');
    bg.addColorStop(1, 'rgba(6,8,12,0)');
    g.fillStyle = bg;
    g.beginPath(); g.arc(cx, cy, R * 1.25, 0, TAU); g.fill();

    // track
    g.lineCap = 'butt';
    g.strokeStyle = 'rgba(255,255,255,0.10)';
    g.lineWidth = 12;
    g.beginPath(); g.arc(cx, cy, R, this.a0, this.a0 + this.sweep); g.stroke();
    // red zone (outer band)
    g.strokeStyle = 'rgba(255,59,59,0.85)';
    g.lineWidth = 4;
    g.beginPath(); g.arc(cx, cy, R + 11, this._ang(this.redline), this.a0 + this.sweep); g.stroke();
    g.strokeStyle = 'rgba(255,59,59,0.18)';
    g.lineWidth = 12;
    g.beginPath(); g.arc(cx, cy, R, this._ang(this.redline), this.a0 + this.sweep); g.stroke();

    // ticks + numbers
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'italic 800 15px "Avenir Next Condensed", "Bahnschrift", "Helvetica Neue", Arial, sans-serif';
    for (let r = 0; r <= this.scaleMax; r += 500) {
      const a = this._ang(r);
      const major = r % 1000 === 0;
      const ca = Math.cos(a), sa = Math.sin(a);
      const r0 = R - (major ? 22 : 16), r1 = R - 9;
      const red = r >= this.redline;
      g.strokeStyle = red ? ACCENT : major ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.35)';
      g.lineWidth = major ? 2.5 : 1.5;
      g.beginPath(); g.moveTo(cx + ca * r0, cy + sa * r0); g.lineTo(cx + ca * r1, cy + sa * r1); g.stroke();
      if (major) {
        const rt = R - 36;
        g.fillStyle = red ? ACCENT : 'rgba(255,255,255,0.75)';
        g.fillText(String(r / 1000), cx + ca * rt, cy + sa * rt);
      }
    }
    this.staticLayer = c;
    this.lastDrawn = -1;
  }

  /** Per frame. rpm = engine rpm. Redraws only when something visibly changed. */
  update(dt, rpm) {
    if (!this.staticLayer) return;
    this.disp += (rpm - this.disp) * Math.min(1, dt * 22);
    const shiftPoint = this.redline * 0.965;
    // LED count 0..7 from 82 % of redline up to the shift point, all flash beyond it
    const ledStart = this.redline * 0.8;
    let leds = this.disp <= ledStart ? 0 : Math.min(7, Math.ceil(((this.disp - ledStart) / (shiftPoint - ledStart)) * 7));
    if (this.disp >= shiftPoint) {
      this.flash += dt;
      leds = (this.flash * 12) % 2 < 1 ? 8 : 9; // 8 = all on, 9 = all off (blink)
    } else this.flash = 0;
    if (Math.abs(this.disp - this.lastDrawn) < this.scaleMax * 0.0015 && leds === this.lastLeds) return;
    this.lastDrawn = this.disp;
    this.lastLeds = leds;

    const g = this.ctx, s = this.scale, S = this.size;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.drawImage(this.staticLayer, 0, 0);
    g.setTransform(s, 0, 0, s, 0, 0);
    const { cx, cy, R } = this;
    const a = this._ang(this.disp);
    const ra = this._ang(this.redline);
    // fill: white up to redline, accent beyond
    g.lineCap = 'butt';
    g.lineWidth = 12;
    g.strokeStyle = '#ffffff';
    g.beginPath(); g.arc(cx, cy, R, this.a0, Math.min(a, ra)); g.stroke();
    if (a > ra) {
      g.strokeStyle = ACCENT;
      g.beginPath(); g.arc(cx, cy, R, ra, a); g.stroke();
    }
    // needle tip: a bright bar crossing the arc
    const ca = Math.cos(a), sa = Math.sin(a);
    g.strokeStyle = a > ra ? '#ffffff' : ACCENT;
    g.lineWidth = 4;
    g.beginPath(); g.moveTo(cx + ca * (R - 26), cy + sa * (R - 26)); g.lineTo(cx + ca * (R + 9), cy + sa * (R + 9)); g.stroke();

    // shift LEDs (top of the gauge)
    const n = 7, gap = 15, y = cy - R - 26;
    const x0 = cx - ((n - 1) * gap) / 2;
    for (let i = 0; i < n; i++) {
      let col = 'rgba(255,255,255,0.12)';
      if (leds === 8) col = ACCENT;
      else if (leds !== 9 && i < leds) col = i < 3 ? '#3be37a' : i < 5 ? '#ffd23b' : ACCENT;
      g.fillStyle = col;
      g.beginPath(); g.arc(x0 + i * gap, y, 4, 0, TAU); g.fill();
    }
    void S;
  }
}

// ---------------------------------------------------------------------------------------------
// Minimap: north-up (world -Z = up). Track path pre-rendered once.
export class Minimap {
  constructor(canvas, size = 190) {
    this.canvas = canvas;
    this.size = size;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;
    this.layer = null;
    this.points = null;
    this.k = 1; this.cxW = 0; this.czW = 0;
  }

  setScale(s) {
    s = Math.min(3, Math.max(1, s));
    if (Math.abs(s - this.scale) < 0.01 && this.layer) return;
    this.scale = s;
    const px = Math.round(this.size * s);
    this.canvas.width = px; this.canvas.height = px;
    if (this.points) this._build();
  }

  setTrack(points) {
    this.points = points && points.length > 1 ? points : null;
    this._build();
  }

  _build() {
    const S = this.size, s = this.scale;
    const c = this.layer || makeCanvas(1, 1);
    c.width = Math.round(S * s); c.height = Math.round(S * s);
    const g = c.getContext('2d');
    g.setTransform(s, 0, 0, s, 0, 0);
    g.clearRect(0, 0, S, S);
    this.layer = c;
    const pts = this.points;
    if (!pts) return;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
    }
    this.cxW = (minX + maxX) / 2;
    this.czW = (minZ + maxZ) / 2;
    // fit inside the round plate: scale by the farthest point from the centre
    let maxD = 1;
    for (const p of pts) maxD = Math.max(maxD, Math.hypot(p.x - this.cxW, p.z - this.czW));
    this.k = (S / 2 - 16) / maxD;
    const path = () => {
      g.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = this.mx(pts[i].x), y = this.my(pts[i].z);
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.closePath();
    };
    g.lineJoin = 'round';
    g.lineCap = 'round';
    path(); g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 11; g.stroke();
    path(); g.strokeStyle = 'rgba(255,255,255,0.16)'; g.lineWidth = 8; g.stroke();
    path(); g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 2.6; g.stroke();
    // start / finish: short bar perpendicular to the track at point 0
    const p0 = pts[0], p1 = pts[1];
    const dx = this.mx(p1.x) - this.mx(p0.x), dy = this.my(p1.z) - this.my(p0.z);
    const l = Math.hypot(dx, dy) || 1;
    const nx = -dy / l, ny = dx / l;
    const x0 = this.mx(p0.x), y0 = this.my(p0.z);
    g.strokeStyle = ACCENT; g.lineWidth = 3; g.lineCap = 'butt';
    g.beginPath(); g.moveTo(x0 - nx * 7, y0 - ny * 7); g.lineTo(x0 + nx * 7, y0 + ny * 7); g.stroke();
  }

  mx(x) { return this.size / 2 + (x - this.cxW) * this.k; }
  my(z) { return this.size / 2 + (z - this.czW) * this.k; }

  /** Per frame: car position + quaternion (heading from forward = -Z rotated). */
  update(position, quaternion) {
    const g = this.ctx, s = this.scale;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (this.layer) g.drawImage(this.layer, 0, 0);
    if (!position) return;
    // forward vector of the car in world XZ (rotate (0,0,-1) by q)
    let fx = 0, fz = -1;
    if (quaternion) {
      const { x, y, z, w } = quaternion;
      fx = -2 * (x * z + w * y);
      fz = -(1 - 2 * (x * x + y * y));
    }
    const px = Math.min(this.size - 6, Math.max(6, this.mx(position.x)));
    const py = Math.min(this.size - 6, Math.max(6, this.my(position.z)));
    const l = Math.hypot(fx, fz) || 1;
    const ux = fx / l, uy = fz / l; // screen: +x right, +y down (= +Z)
    g.setTransform(s, 0, 0, s, 0, 0);
    // halo
    g.fillStyle = 'rgba(255,59,59,0.25)';
    g.beginPath(); g.arc(px, py, 9, 0, TAU); g.fill();
    // heading triangle
    g.fillStyle = ACCENT;
    g.strokeStyle = '#fff';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(px + ux * 8, py + uy * 8);
    g.lineTo(px - ux * 5 - uy * 5, py - uy * 5 + ux * 5);
    g.lineTo(px - ux * 2.5, py - uy * 2.5);
    g.lineTo(px - ux * 5 + uy * 5, py - uy * 5 - ux * 5);
    g.closePath();
    g.fill(); g.stroke();
  }
}
