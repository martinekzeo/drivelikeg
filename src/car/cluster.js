// Instrument cluster for the cockpit: themed faceted gauge faces (canvas: a day face + a night "glow" face
// used as emissive map → markings glow at night, faces go dark) and ONE dynamic overlay mesh with the
// needles, hub caps, a 7-segment digital speed readout, a gear indicator and three warning lights.
// 2 draw calls, no per-frame allocations (buffers are rewritten in place only when values change).
import * as THREE from 'three';

export const DIALS = [[118, 104, 76], [300, 98, 88], [452, 112, 50]]; // canvas units (512×192): tacho, speedo, fuel
export const GAUGE_W = 0.3, GAUGE_H = 0.1125;                         // metres (gauge-local plane, +z to the driver)
const CW = 512, CH = 192, SS = 2;                                     // canvas size (logical) + supersampling
const PX = GAUGE_W / CW;                                              // metres per canvas unit (same in x and y)
const LCD_SPEED = { x: 300, y: 149, w: 72, h: 34 };
const LCD_GEAR = { x: 118, y: 151, w: 30, h: 34 };
const LIGHTS = [{ x: 424, y: 30, cell: 13, on: '#36ff66' }, { x: 452, y: 30, cell: 14, on: '#ffb020' }, { x: 480, y: 30, cell: 15, on: '#ff2a1a' }];

export function clusterScales(spec) {
  const rpmMax = Math.max(6, Math.ceil(spec.engine.maxRpm / 1000));
  const kmhMax = spec.style === 'super' ? 360 : 280;
  return { rpmMax, kmhMax, red: spec.engine.redline / (rpmMax * 1000) };
}

const _a = new THREE.Color(), _b = new THREE.Color();
const mixHex = (a, b, t) => '#' + _a.set(a).lerp(_b.set(b), t).getHexString();

// ------------------------------------------------------------------ gauge faces
function drawFace(g, th, sc, glow) {
  g.setTransform(SS, 0, 0, SS, 0, 0);
  g.fillStyle = glow ? '#000000' : th.bg;
  g.fillRect(0, 0, CW, CH);
  const face = glow ? mixHex('#000000', th.glow, 0.022) : th.face;
  const ink = glow ? th.glow : th.ink;
  const ring = glow ? mixHex('#000000', th.glow, 0.3) : mixHex(th.face, th.ink, 0.22);
  const poly = (cx, cy, r, n, ph) => {
    g.beginPath();
    for (let k = 0; k < n; k++) { const a = ph + (k / n) * Math.PI * 2; g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); }
    g.closePath();
  };
  const ang = (t, sweep, start) => -((start - sweep * t) * Math.PI) / 180;
  const dial = ([cx, cy, r], ticks, every, label, redFrom, sweep = 270, start = 225) => {
    poly(cx, cy, r, 10, Math.PI / 10); g.fillStyle = face; g.fill();
    poly(cx, cy, r * 0.94, 10, Math.PI / 10); g.strokeStyle = ring; g.lineWidth = 1.2; g.stroke();
    if (redFrom < 1) {
      g.beginPath(); g.arc(cx, cy, r * 0.85, ang(redFrom, sweep, start), ang(1, sweep, start), false);
      g.strokeStyle = th.red; g.lineWidth = r * 0.08; g.stroke();
    }
    for (let k = 0; k <= ticks; k++) {
      const t = k / ticks, a = ang(t, sweep, start);
      const major = k % every === 0;
      const r0 = r * (major ? 0.68 : 0.77), r1 = r * 0.9;
      g.strokeStyle = t > redFrom - 1e-6 ? th.red : ink;
      g.lineWidth = major ? 3.2 : 1.5;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.stroke();
      if (major && label) {
        g.fillStyle = t > redFrom - 1e-6 ? th.red : ink;
        g.font = `bold ${r > 60 ? 14 : 10}px Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(label(k / every), cx + Math.cos(a) * r * 0.52, cy + Math.sin(a) * r * 0.52);
      }
    }
  };
  const [T, S, F] = DIALS;
  dial(T, sc.rpmMax * 2, 2, (i) => String(i), sc.red);
  dial(S, sc.kmhMax / 20, 2, (i) => String(i * 40), 2);
  dial(F, 4, 4, null, 2, 90, 135);
  // small labels
  g.fillStyle = ink; g.font = 'bold 8px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('x1000 r/min', T[0], T[1] - 24);
  g.fillText('km/h', S[0], S[1] - 28);
  g.font = 'bold 10px Arial, sans-serif';
  g.fillText('E', F[0] - 26, F[1] + 20); g.fillText('F', F[0] + 26, F[1] + 20);
  g.fillStyle = glow ? th.glow : th.red; g.fillRect(F[0] - 3, F[1] + 26, 6, 6); // fuel pump pictogram stand-in
  // LCD windows (chamfered) + dark light sockets
  const lcd = ({ x, y, w, h }) => {
    const c = 5, x0 = x - w / 2, y0 = y - h / 2;
    g.beginPath();
    g.moveTo(x0 + c, y0); g.lineTo(x0 + w - c, y0); g.lineTo(x0 + w, y0 + c); g.lineTo(x0 + w, y0 + h - c);
    g.lineTo(x0 + w - c, y0 + h); g.lineTo(x0 + c, y0 + h); g.lineTo(x0, y0 + h - c); g.lineTo(x0, y0 + c); g.closePath();
    g.fillStyle = glow ? '#000000' : '#0c0d10'; g.fill();
    g.strokeStyle = ring; g.lineWidth = 1.2; g.stroke();
  };
  lcd(LCD_SPEED); lcd(LCD_GEAR);
  for (const L of LIGHTS) { poly(L.x, L.y, 12, 8, Math.PI / 8); g.fillStyle = glow ? '#000000' : '#0b0c0e'; g.fill(); }
}

const faceCache = new Map();
function faceTextures(def, sc) {
  const key = `${def.gauge.face}|${def.gauge.glow}|${sc.rpmMax}|${sc.kmhMax}|${sc.red.toFixed(3)}`;
  let f = faceCache.get(key);
  if (f) return f;
  const mk = (glow) => {
    const c = document.createElement('canvas');
    c.width = CW * SS; c.height = CH * SS;
    drawFace(c.getContext('2d'), def.gauge, sc, glow);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  };
  f = { day: mk(false), glow: mk(true) };
  faceCache.set(key, f);
  return f;
}

// ------------------------------------------------------------------ overlay atlas (white glyphs, tinted by vertex colour)
// cells (32×64): 0-9 digits (7-segment), 10 'N', 11 'R', 12 solid, 13 headlight, 14 slip warning, 15 shift light, 16 blank
const CELL = 32, NCELL = 24, AW = CELL * NCELL, AH = 64;
const SOLID = 12, BLANK = 16;
let atlas = null;
function getAtlas() {
  if (atlas) return atlas;
  const c = document.createElement('canvas');
  c.width = AW; c.height = AH;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.strokeStyle = '#ffffff';
  const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
  const t = 5.5, x0 = 6, x1 = 26, y0 = 6, y1 = 32, y2 = 58;
  const hseg = (xa, xb, y) => { g.beginPath(); g.moveTo(xa, y); g.lineTo(xa + t / 2, y - t / 2); g.lineTo(xb - t / 2, y - t / 2); g.lineTo(xb, y); g.lineTo(xb - t / 2, y + t / 2); g.lineTo(xa + t / 2, y + t / 2); g.closePath(); g.fill(); };
  const vseg = (x, ya, yb) => { g.beginPath(); g.moveTo(x, ya); g.lineTo(x + t / 2, ya + t / 2); g.lineTo(x + t / 2, yb - t / 2); g.lineTo(x, yb); g.lineTo(x - t / 2, yb - t / 2); g.lineTo(x - t / 2, ya + t / 2); g.closePath(); g.fill(); };
  const gp = 1.2;
  for (let d = 0; d <= 9; d++) {
    g.setTransform(1, 0, -0.08, 1, d * CELL + 2.5, 0); // slight italic
    for (const s of SEG[d]) {
      if (s === 'a') hseg(x0 + gp, x1 - gp, y0);
      if (s === 'g') hseg(x0 + gp, x1 - gp, y1);
      if (s === 'd') hseg(x0 + gp, x1 - gp, y2);
      if (s === 'b') vseg(x1, y0 + gp, y1 - gp);
      if (s === 'c') vseg(x1, y1 + gp, y2 - gp);
      if (s === 'f') vseg(x0, y0 + gp, y1 - gp);
      if (s === 'e') vseg(x0, y1 + gp, y2 - gp);
    }
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.font = 'bold 50px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('N', 10 * CELL + 16, 34); g.fillText('R', 11 * CELL + 16, 34);
  g.fillRect(SOLID * CELL, 0, CELL, AH);
  // icons in the centre 32×32 square of their cell
  const ic = (i) => [i * CELL + 16, 32];
  { // headlight: lamp dome + three beams
    const [cx, cy] = ic(13);
    g.beginPath(); g.moveTo(cx + 2, cy - 9); g.lineTo(cx + 8, cy - 8); g.lineTo(cx + 12, cy - 3); g.lineTo(cx + 12, cy + 3); g.lineTo(cx + 8, cy + 8); g.lineTo(cx + 2, cy + 9); g.closePath(); g.fill();
    g.lineWidth = 3;
    for (const dy of [-6, 0, 6]) { g.beginPath(); g.moveTo(cx - 12, cy + dy); g.lineTo(cx - 2, cy + dy); g.stroke(); }
  }
  { // slip warning: triangle with "!"
    const [cx, cy] = ic(14);
    g.beginPath(); g.moveTo(cx, cy - 12); g.lineTo(cx + 13, cy + 11); g.lineTo(cx - 13, cy + 11); g.closePath(); g.fill();
    g.globalCompositeOperation = 'destination-out';
    g.fillRect(cx - 1.8, cy - 5, 3.6, 9); g.fillRect(cx - 1.8, cy + 6, 3.6, 3);
    g.globalCompositeOperation = 'source-over';
  }
  { // shift light: faceted dot with a ring
    const [cx, cy] = ic(15);
    g.beginPath();
    for (let k = 0; k < 8; k++) { const a = Math.PI / 8 + (k / 8) * Math.PI * 2; g.lineTo(cx + Math.cos(a) * 8, cy + Math.sin(a) * 8); }
    g.closePath(); g.fill();
    g.lineWidth = 2.5; g.beginPath();
    for (let k = 0; k <= 8; k++) { const a = Math.PI / 8 + (k / 8) * Math.PI * 2; g.lineTo(cx + Math.cos(a) * 13, cy + Math.sin(a) * 13); }
    g.stroke();
  }
  atlas = new THREE.CanvasTexture(c);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 4;
  return atlas;
}
const cellU = (i) => [(i * CELL + 1) / AW, ((i + 1) * CELL - 1) / AW];

// ------------------------------------------------------------------ cluster
const NEEDLE_W = 0.0032;
export class Cluster {
  /** def = interior theme definition (THEMES[style]); gauge = { pos, tilt } (ground space). */
  constructor(spec, def, gauge) {
    this.spec = spec;
    this.sc = clusterScales(spec);
    const tex = faceTextures(def, this.sc);
    this.tex = tex;
    this.faceMaterial = new THREE.MeshStandardMaterial({ map: tex.day, emissiveMap: tex.day, emissive: 0xffffff, emissiveIntensity: 0.6, roughness: 0.9, metalness: 0, envMapIntensity: 0 });
    this.overlayMaterial = new THREE.MeshBasicMaterial({ map: getAtlas(), vertexColors: true, alphaTest: 0.5, toneMapped: false, side: THREE.DoubleSide });
    this.group = new THREE.Group();
    this.group.position.fromArray(gauge.pos);
    this.group.rotation.x = -gauge.tilt;
    const face = new THREE.Mesh(FACE_GEO, this.faceMaterial);
    face.scale.set(GAUGE_W, GAUGE_H, 1);
    this.group.add(face);
    this._buildOverlay(def);
    this.night = null;
    this.setNight(false);
    this._kmh = -1; this._gear = -99; this._lights = [-1, -1, -1];
  }

  _buildOverlay(def) {
    const P = (cx, cy) => [(cx / CW - 0.5) * GAUGE_W, (0.5 - cy / CH) * GAUGE_H];
    const pos = [], uv = [], col = [], idx = [];
    let v = 0;
    const lc = (hex) => { _a.set(hex); return [_a.r, _a.g, _a.b]; };
    const needleCol = lc(def.needle), hubCol = lc('#1a1b20'), lcdCol = lc(def.lcd);
    const su = (SOLID + 0.5) / NCELL;
    const vert = (x, y, z, u, w, c) => { pos.push(x, y, z); uv.push(u, w); col.push(c[0], c[1], c[2]); return v++; };
    // needles (kite quads, positions rewritten per frame)
    this.needles = DIALS.map(([cx, cy, r], i) => {
      const [x, y] = P(cx, cy);
      const o = v;
      for (let k = 0; k < 4; k++) vert(x, y, 0.0026, su, 0.5, needleCol);
      idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      return { o, x, y, len: r * PX * (i === 2 ? 0.78 : 0.86) };
    });
    // hub caps (octagons)
    DIALS.forEach(([cx, cy, r]) => {
      const [x, y] = P(cx, cy);
      const rr = r * PX * 0.1;
      const o = v;
      for (let k = 0; k < 8; k++) { const a = Math.PI / 8 + (k / 8) * Math.PI * 2; vert(x + Math.cos(a) * rr, y + Math.sin(a) * rr, 0.0034, su, 0.5, hubCol); }
      for (let k = 1; k < 7; k++) idx.push(o, o + k, o + k + 1);
    });
    // glyph quads: digits (speed ×3, gear ×1), lights ×3
    const quad = (cx, cy, w, h, color) => {
      const [x, y] = P(cx, cy);
      const hw = (w * PX) / 2, hh = (h * PX) / 2;
      const o = v;
      vert(x - hw, y - hh, 0.0022, 0, 0, color); vert(x + hw, y - hh, 0.0022, 1, 0, color);
      vert(x + hw, y + hh, 0.0022, 1, 1, color); vert(x - hw, y + hh, 0.0022, 0, 1, color);
      idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      return o;
    };
    const dwid = 20, dh = 28;
    this.digits = [-1, 0, 1].map((k) => quad(LCD_SPEED.x + k * 22, LCD_SPEED.y, dwid, dh, lcdCol));
    this.gearQuad = quad(LCD_GEAR.x, LCD_GEAR.y, dwid, dh, lcdCol);
    this.lights = LIGHTS.map((L) => ({ o: quad(L.x, L.y, 22, 22, [0, 0, 0]), on: lc(L.on) }));
    const g = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array(pos), 3);
    this.uv = new THREE.BufferAttribute(new Float32Array(uv), 2);
    this.col = new THREE.BufferAttribute(new Float32Array(col), 3);
    for (const a of [this.pos, this.uv, this.col]) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.pos);
    g.setAttribute('uv', this.uv);
    g.setAttribute('color', this.col);
    g.setIndex(idx);
    g.computeBoundingSphere();
    this.geometry = g;
    this.overlay = new THREE.Mesh(g, this.overlayMaterial);
    this.overlay.frustumCulled = false;
    this.group.add(this.overlay);
    for (const L of this.lights) this._setLight(L, 0);
    this._setNeedle(2, 0.7); // fuel ~70 %
  }

  _setCell(o, cell, square = false) {
    const [u0, u1] = cellU(cell);
    const v0 = square ? 0.25 : 0.02, v1 = square ? 0.75 : 0.98;
    const a = this.uv.array;
    a[o * 2] = u0; a[o * 2 + 1] = v0; a[o * 2 + 2] = u1; a[o * 2 + 3] = v0;
    a[o * 2 + 4] = u1; a[o * 2 + 5] = v1; a[o * 2 + 6] = u0; a[o * 2 + 7] = v1;
    this.uv.needsUpdate = true;
  }

  _setLight(L, on) {
    const k = on ? 1 : 0.13;
    const a = this.col.array;
    for (let i = 0; i < 4; i++) { const j = (L.o + i) * 3; a[j] = L.on[0] * k; a[j + 1] = L.on[1] * k; a[j + 2] = L.on[2] * k; }
    this.col.needsUpdate = true;
    this._setCell(L.o, LIGHTS[this.lights.indexOf(L)].cell, true);
  }

  _setNeedle(i, t) {
    const n = this.needles[i];
    const sweep = i === 2 ? 90 : 270, start = i === 2 ? 135 : 225;
    const a = ((start - sweep * t) * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a);
    const p = this.pos.array, o = n.o * 3;
    const tail = -n.len * 0.2, L = n.len, w = NEEDLE_W;
    // tail, side (-w), tip, side (+w) in needle space → rotate
    p[o] = n.x + c * tail; p[o + 1] = n.y + s * tail;
    p[o + 3] = n.x + s * w; p[o + 4] = n.y - c * w;
    p[o + 6] = n.x + c * L; p[o + 7] = n.y + s * L;
    p[o + 9] = n.x - s * w; p[o + 10] = n.y + c * w;
    this.pos.needsUpdate = true;
  }

  /** Night: markings glow (emissive glow face), faces go dark. */
  setNight(on) {
    on = !!on;
    if (on === this.night) return;
    this.night = on;
    this.faceMaterial.emissiveMap = on ? this.tex.glow : this.tex.day;
    this.faceMaterial.emissiveIntensity = on ? 1.15 : 0.6;
    this.faceMaterial.color.setScalar(on ? 0.3 : 1);
  }

  update(vehicle) {
    const sc = this.sc, eng = this.spec.engine;
    const rpm = vehicle.rpm || eng.idleRpm;
    const kmh = Math.abs(vehicle.speed || 0) * 3.6;
    this._setNeedle(0, Math.min(1.02, rpm / (sc.rpmMax * 1000)));
    this._setNeedle(1, Math.min(1.02, kmh / sc.kmhMax));
    const n = Math.min(999, Math.round(kmh));
    if (n !== this._kmh) {
      this._kmh = n;
      this._setCell(this.digits[0], n >= 100 ? Math.floor(n / 100) : BLANK);
      this._setCell(this.digits[1], n >= 10 ? Math.floor(n / 10) % 10 : BLANK);
      this._setCell(this.digits[2], n % 10);
    }
    const gear = vehicle.gear ?? 1;
    if (gear !== this._gear) {
      this._gear = gear;
      this._setCell(this.gearQuad, gear < 0 ? 11 : gear === 0 ? 10 : Math.min(9, gear));
    }
    let slip = 0;
    const ws = vehicle.wheels;
    if (ws) for (let i = 0; i < ws.length; i++) if ((ws[i].skid || 0) > 0.55) slip = 1;
    const st = [this.night ? 1 : 0, slip, rpm >= eng.redline * 0.96 ? 1 : 0];
    for (let i = 0; i < 3; i++) if (st[i] !== this._lights[i]) { this._lights[i] = st[i]; this._setLight(this.lights[i], st[i]); }
  }

  dispose() {
    this.faceMaterial.dispose();
    this.overlayMaterial.dispose();
    this.geometry.dispose();
  }
}

const FACE_GEO = new THREE.PlaneGeometry(1, 1);
