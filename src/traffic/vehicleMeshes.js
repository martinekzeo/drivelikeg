// Low-poly, flat-shaded traffic vehicle geometry (one BufferGeometry per type) + the shared material.
// Body space: forward = −Z, right = +X, up = +Y, origin = ground contact centre (y = 0 at the road).
// Vertex attributes: position, color (linear), aPaint (1 = takes the per-instance paint colour),
// aLight (0 none, 1 headlight, 2 tail light, 3 left indicator, 4 right indicator).
import * as THREE from 'three';
import { VEHICLE_TYPES } from './vehicleTypes.js';

// ----------------------------------------------------------------------------------------------
// Palette (sRGB hex)
// ----------------------------------------------------------------------------------------------
const C = {
  paint: 0xffffff, glass: 0x222c3a, frame: 0x121316, trim: 0x2a2c30, chrome: 0xa9adb3, tyre: 0x1b1b1d,
  hub: 0x9aa0a8, under: 0x18191b, head: 0xf3f0de, tail: 0xb8261c, amber: 0xd08a2a, plate: 0xeeeeea,
  grille: 0x1c1d20, box: 0xe9e7e1, boxGrey: 0xc9ccd0, chassis: 0x26272a, roofWhite: 0xf0efea, rubber: 0x202124,
};

const _col = new THREE.Color();
const _cache = new Map();
function lin(hex) {
  let c = _cache.get(hex);
  if (!c) { _col.setHex(hex); c = [_col.r, _col.g, _col.b]; _cache.set(hex, c); }
  return c;
}

class Builder {
  constructor() { this.pos = []; this.col = []; this.paint = []; this.light = []; }

  tri(a, b, c, hex, paint = 0, light = 0, hint = null) {
    if (hint) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nx * hint[0] + ny * hint[1] + nz * hint[2] < 0) { const t = b; b = c; c = t; }
    }
    const rgb = lin(hex);
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.col.push(rgb[0], rgb[1], rgb[2]);
      this.paint.push(paint);
      this.light.push(light);
    }
  }

  /** Convex-ish polygon, fan from its centroid, each triangle oriented along `hint` (outward). */
  poly(pts, hint, hex, paint = 0, light = 0) {
    if (pts.length === 3) { this.tri(pts[0], pts[1], pts[2], hex, paint, light, hint); return; }
    if (pts.length === 4) {
      this.tri(pts[0], pts[1], pts[2], hex, paint, light, hint);
      this.tri(pts[0], pts[2], pts[3], hex, paint, light, hint);
      return;
    }
    let cx = 0, cy = 0, cz = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
    const c = [cx / pts.length, cy / pts.length, cz / pts.length];
    for (let i = 0; i < pts.length; i++) this.tri(c, pts[i], pts[(i + 1) % pts.length], hex, paint, light, hint);
  }

  /** Flat quad on a side of the vehicle: side = ±1, x = plane, pts2 = [[z, y], ...]. */
  side(sideSign, x, pts2, hex, paint = 0, light = 0) {
    this.poly(pts2.map(([z, y]) => [sideSign * x, y, z]), [sideSign, 0, 0], hex, paint, light);
  }
  /** Flat rectangle facing front (−Z, facing = −1) or rear (+Z, facing = +1). */
  face(facing, z, x0, x1, y0, y1, hex, paint = 0, light = 0) {
    this.poly([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], [0, 0, facing], hex, paint, light);
  }
  /** Mirrored pair of front/rear rectangles (x0 < x1 both positive) – left one gets lightL, right lightR. */
  facePair(facing, z, x0, x1, y0, y1, hex, lightL = 0, lightR = 0) {
    this.face(facing, z, -x1, -x0, y0, y1, hex, 0, lightL);
    this.face(facing, z, x0, x1, y0, y1, hex, 0, lightR);
  }

  box(x0, x1, y0, y1, z0, z1, hex, paint = 0, light = 0, { bottom = false, top = true } = {}) {
    const P = (x, y, z) => [x, y, z];
    const f = [
      [[P(x0, y0, z0), P(x1, y0, z0), P(x1, y1, z0), P(x0, y1, z0)], [0, 0, -1]],
      [[P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], [0, 0, 1]],
      [[P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0)], [-1, 0, 0]],
      [[P(x1, y0, z0), P(x1, y0, z1), P(x1, y1, z1), P(x1, y1, z0)], [1, 0, 0]],
    ];
    if (top) f.push([[P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], [0, 1, 0]]);
    if (bottom) f.push([[P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1), P(x0, y0, z1)], [0, -1, 0]]);
    for (const [pts, n] of f) this.poly(pts, n, hex, paint, light);
  }
  /** Box mirrored on both sides (x0 < x1 positive). */
  boxPair(x0, x1, y0, y1, z0, z1, hex, paint = 0) {
    this.box(x0, x1, y0, y1, z0, z1, hex, paint);
    this.box(-x1, -x0, y0, y1, z0, z1, hex, paint);
  }

  /**
   * Prism extruded across X from a convex side profile [[z, y, hw], ...] (ordered around the outline).
   * seg(i) → [hex, paint] for the strip between vertex i and i+1, cap → [hex, paint] for both sides.
   */
  prism(profile, seg, cap) {
    const n = profile.length;
    let cy = 0, cz = 0;
    for (const p of profile) { cz += p[0]; cy += p[1]; }
    cy /= n; cz /= n;
    for (let i = 0; i < n; i++) {
      const a = profile[i], b = profile[(i + 1) % n];
      const [hex, paint] = seg(i);
      const hint = [0, (a[1] + b[1]) / 2 - cy, (a[0] + b[0]) / 2 - cz];
      this.poly([[a[2], a[1], a[0]], [b[2], b[1], b[0]], [-b[2], b[1], b[0]], [-a[2], a[1], a[0]]], hint, hex, paint);
    }
    for (const s of [1, -1]) this.poly(profile.map((p) => [s * p[2], p[1], p[0]]), [s, 0, 0], cap[0], cap[1]);
  }

  /** Inset copy of the prism cap (window glass on a frame), pushed out by `out` metres. */
  capInset(profile, idx, inset, out, hex, splitZ = null) {
    const pts = idx.map((i) => profile[i]);
    let cy = 0, cz = 0, cx = 0;
    for (const p of pts) { cz += p[0]; cy += p[1]; cx += p[2]; }
    cy /= pts.length; cz /= pts.length; cx /= pts.length;
    const ins = pts.map(([z, y, hw]) => {
      const dz = z - cz, dy = y - cy, l = Math.hypot(dz, dy);
      const k = Math.max(0, 1 - inset / l);
      return [cz + dz * k, cy + dy * k, cx + (hw - cx) * k];
    });
    for (const s of [1, -1]) {
      this.poly(ins.map(([z, y, hw]) => [s * (hw + out), y, z]), [s, 0, 0], hex);
      if (splitZ !== null) {
        // B-pillar: a frame-coloured band across the glass
        const ys = ins.map((p) => p[1]);
        const y0 = Math.min(...ys), y1 = Math.max(...ys);
        const hwAt = (y) => { // interpolate hw along height from inset points
          let lo = ins[0], hi = ins[0];
          for (const p of ins) { if (p[1] <= lo[1]) lo = p; if (p[1] >= hi[1]) hi = p; }
          const f = (y - lo[1]) / Math.max(1e-6, hi[1] - lo[1]);
          return lo[2] + (hi[2] - lo[2]) * f;
        };
        this.poly([
          [s * (hwAt(y0) + out * 2), y0 - 0.01, splitZ - 0.06], [s * (hwAt(y0) + out * 2), y0 - 0.01, splitZ + 0.06],
          [s * (hwAt(y1) + out * 2), y1 + 0.01, splitZ + 0.06], [s * (hwAt(y1) + out * 2), y1 + 0.01, splitZ - 0.06],
        ], [s, 0, 0], C.frame);
      }
    }
  }

  /** Faceted wheel (axis X) centred at (x, r, z); outer face towards sign(x). */
  wheel(x, z, r, w, sides = 10, hubHex = C.hub) {
    const s = Math.sign(x) || 1;
    const xo = x + s * w / 2, xi = x - s * w / 2;
    const ring = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2 + Math.PI / sides;
      ring.push([Math.cos(a), Math.sin(a)]);
    }
    for (let i = 0; i < sides; i++) {
      const [c0, s0] = ring[i], [c1, s1] = ring[(i + 1) % sides];
      const hint = [0, (s0 + s1) / 2, (c0 + c1) / 2];
      this.poly([[xo, r + s0 * r, z + c0 * r], [xo, r + s1 * r, z + c1 * r], [xi, r + s1 * r, z + c1 * r], [xi, r + s0 * r, z + c0 * r]], hint, C.tyre);
    }
    this.poly(ring.map(([c, sn]) => [xo, r + sn * r, z + c * r]), [s, 0, 0], C.tyre);
    const hr = r * 0.58;
    this.poly(ring.map(([c, sn]) => [xo + s * 0.012, r + sn * hr, z + c * hr]), [s, 0, 0], hubHex);
  }
  wheelPair(halfTrack, z, r, w, sides, hub) {
    this.wheel(halfTrack, z, r, w, sides, hub);
    this.wheel(-halfTrack, z, r, w, sides, hub);
  }
  /** Dark wheel-arch shadow (half octagon) on both body sides at plane x = hw. */
  arch(hw, z, r) {
    const R = r + 0.08;
    const pts = [];
    for (let i = 0; i <= 6; i++) {
      const a = (i / 6) * Math.PI;
      pts.push([z + Math.cos(a) * R, r * 0.85 + Math.sin(a) * R]);
    }
    this.side(1, hw + 0.004, pts, C.under);
    this.side(-1, hw + 0.004, pts, C.under);
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aPaint', new THREE.Float32BufferAttribute(this.paint, 1));
    g.setAttribute('aLight', new THREE.Float32BufferAttribute(this.light, 1));
    g.computeVertexNormals(); // non-indexed → face normals (flat)
    g.computeBoundingSphere();
    return g;
  }
}

// ----------------------------------------------------------------------------------------------
// Passenger cars (hatch, sedan, estate, suv) – one parametric 80s/90s-flavoured shape
// ----------------------------------------------------------------------------------------------
function buildCar(T, o) {
  const b = new Builder();
  const L = T.len, W = T.wid, H = T.hgt, hw = W / 2;
  const zf = -L / 2, zr = L / 2;
  const R = o.r;
  const belt = o.belt;                   // beltline (base of the windows)
  const sill = o.sill ?? 0.28;
  // lower body
  const lower = [
    [zf + 0.1, sill, hw - 0.06], [zf, sill + 0.14, hw - 0.04], [zf, o.noseTop, hw - 0.05],
    [zf + o.hoodRise, o.hood, hw - 0.02], [o.zWs, belt, hw],
    [o.zDeck, belt + 0.01, hw], [zr - 0.07, o.tailTop, hw - 0.02], [zr, o.tailTop - 0.08, hw - 0.04],
    [zr, sill + 0.14, hw - 0.04], [zr - 0.1, sill, hw - 0.06],
  ];
  b.prism(lower, () => [C.paint, 1], [C.paint, 1]);
  // greenhouse
  const rw = hw - o.tumble;
  const gh = [[o.zWs, belt, hw - 0.04], [o.zRoofF, H, rw], [o.zRoofR, H, rw], [o.zRear, o.rearBase, hw - 0.04]];
  b.prism(gh, (i) => (i === 0 ? [C.glass, 0] : i === 1 ? [C.paint, 1] : i === 2 ? [C.glass, 0] : [C.paint, 1]), [C.frame, 0]);
  b.capInset(gh, [0, 1, 2, 3], 0.07, 0.006, C.glass, o.bPillar);
  // windscreen / rear-glass frames: thin roof-colour lip is enough at this scale
  // roof rails (estate / suv)
  if (o.rails) {
    b.boxPair(rw - 0.12, rw - 0.05, H, H + 0.06, o.zRoofF + 0.1, o.zRoofR - 0.05, C.trim);
  }
  // bumpers (80s grey or black plastic), slightly proud of the body
  const bh = o.bumperHex;
  b.box(-hw - 0.02, hw + 0.02, sill + 0.02, sill + 0.22, zf - 0.07, zf + 0.25, bh);
  b.box(-hw - 0.02, hw + 0.02, sill + 0.02, sill + 0.22, zr - 0.25, zr + 0.07, bh);
  if (o.cladding) {
    b.side(1, hw + 0.006, [[zf + 0.35, sill], [zr - 0.35, sill], [zr - 0.35, sill + 0.2], [zf + 0.35, sill + 0.2]], C.trim);
    b.side(-1, hw + 0.006, [[zf + 0.35, sill], [zr - 0.35, sill], [zr - 0.35, sill + 0.2], [zf + 0.35, sill + 0.2]], C.trim);
  }
  // side rub strip between the wheel arches
  const zFa = zf + o.fo, zRa = zFa + o.wb;
  const strip = [[zFa + R + 0.18, o.stripY], [zRa - R - 0.18, o.stripY], [zRa - R - 0.18, o.stripY + 0.05], [zFa + R + 0.18, o.stripY + 0.05]];
  b.side(1, hw + 0.012, strip, C.rubber);
  b.side(-1, hw + 0.012, strip, C.rubber);
  // door seams + handles
  for (const zs of o.doors) {
    const seam = [[zs - 0.012, sill + 0.08], [zs + 0.012, sill + 0.08], [zs + 0.012, belt - 0.02], [zs - 0.012, belt - 0.02]];
    b.side(1, hw + 0.004, seam, C.frame);
    b.side(-1, hw + 0.004, seam, C.frame);
  }
  for (const zh of o.handles) {
    const hd = [[zh, belt - 0.12], [zh + 0.16, belt - 0.12], [zh + 0.16, belt - 0.08], [zh, belt - 0.08]];
    b.side(1, hw + 0.008, hd, C.frame);
    b.side(-1, hw + 0.008, hd, C.frame);
  }
  // mirrors
  const mz = o.zWs + 0.18;
  b.box(hw, hw + 0.15, belt + 0.02, belt + 0.14, mz, mz + 0.12, C.paint, 1);
  b.box(-hw - 0.15, -hw, belt + 0.02, belt + 0.14, mz, mz + 0.12, C.paint, 1);
  // front: grille, headlights, indicators, plate
  const fz = zf - 0.006;
  const ly0 = o.noseTop - 0.2, ly1 = o.noseTop - 0.04;
  b.face(-1, fz, -hw + 0.46, hw - 0.46, ly0, ly1, C.grille);
  b.facePair(-1, fz, hw - 0.44, hw - 0.12, ly0 + 0.01, ly1, C.head, 1, 1);
  b.facePair(-1, fz, hw - 0.12, hw - 0.03, ly0 + 0.01, ly1, C.amber, 3, 4);
  b.face(-1, zf - 0.076, -0.24, 0.24, sill + 0.06, sill + 0.17, C.plate);
  // rear: two-part tail lights, plate
  const rz = zr + 0.006;
  const ty0 = o.tailTop - 0.3, ty1 = o.tailTop - 0.1;
  b.facePair(1, rz, hw - 0.42, hw - 0.14, ty0, ty1, C.tail, 2, 2);
  b.facePair(1, rz, hw - 0.14, hw - 0.04, ty0, ty1, C.amber, 3, 4);
  b.face(1, rz, -0.25, 0.25, ty0 - 0.02, ty1 - 0.04, C.frame);       // dark garnish between lights
  b.face(1, rz + 0.002, -0.2, 0.2, ty0 - 0.0, ty1 - 0.06, C.plate);
  // spare wheel on the tailgate (SUV)
  if (o.spare) {
    const n = 10, cy = o.tailTop - 0.42, rr = 0.33, z0 = zr + 0.02, z1 = zr + 0.2;
    const ring = [];
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2 + Math.PI / n; ring.push([Math.cos(a) * rr, cy + Math.sin(a) * rr]); }
    for (let i = 0; i < n; i++) {
      const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % n];
      b.poly([[x0, y0, z0], [x1, y1, z0], [x1, y1, z1], [x0, y0, z1]], [(x0 + x1) / 2, (y0 + y1) / 2 - cy, 0], C.tyre);
    }
    b.poly(ring.map(([x, y]) => [x, y, z1]), [0, 0, 1], C.tyre);
    b.poly(ring.map(([x, y]) => [x * 0.62, cy + (y - cy) * 0.62, z1 + 0.01]), [0, 0, 1], C.paint, 1);
  }
  // wheels + arches
  for (const z of [zFa, zRa]) b.arch(hw, z, R);
  const wt = 0.24;
  b.wheelPair(hw - wt / 2 + 0.03, zFa, R, wt, 10, o.hubHex);
  b.wheelPair(hw - wt / 2 + 0.03, zRa, R, wt, 10, o.hubHex);
  return b.build();
}

// ----------------------------------------------------------------------------------------------
function buildVan(T) {
  const b = new Builder();
  const L = T.len, W = T.wid, H = T.hgt, hw = W / 2;
  const zf = -L / 2, zr = L / 2, R = 0.36;
  const prof = [
    [zf + 0.06, 0.3, hw], [zf, 0.45, hw], [zf, 0.92, hw], [zf + 0.5, 1.12, hw],
    [zf + 1.25, H - 0.07, hw], [zf + 1.4, H, hw], [zr - 0.06, H, hw], [zr, H - 0.08, hw],
    [zr, 0.45, hw], [zr - 0.06, 0.3, hw],
  ];
  b.prism(prof, (i) => (i === 3 ? [C.glass, 0] : [C.paint, 1]), [C.paint, 1]);
  // cab side windows with frames
  const win = [[zf + 0.62, 1.2], [zf + 1.95, 1.2], [zf + 1.95, H - 0.18], [zf + 1.27, H - 0.18]];
  const frameW = [[zf + 0.56, 1.15], [zf + 2.0, 1.15], [zf + 2.0, H - 0.13], [zf + 1.22, H - 0.13]];
  for (const s of [1, -1]) {
    b.side(s, hw + 0.002, frameW, C.frame);
    b.side(s, hw + 0.008, win, C.glass);
    // sliding door seam + rear panel seam
    b.side(s, hw + 0.004, [[zf + 2.05, 0.4], [zf + 2.08, 0.4], [zf + 2.08, H - 0.1], [zf + 2.05, H - 0.1]], C.frame);
    b.side(s, hw + 0.004, [[zr - 1.2, 0.4], [zr - 1.17, 0.4], [zr - 1.17, H - 0.1], [zr - 1.2, H - 0.1]], C.frame);
    b.side(s, hw + 0.006, [[zf + 0.95, 0.42], [zr - 0.3, 0.42], [zr - 0.3, 0.52], [zf + 0.95, 0.52]], C.rubber);
  }
  // mirrors (bigger)
  b.box(hw, hw + 0.2, 1.3, 1.55, zf + 0.75, zf + 0.85, C.frame);
  b.box(-hw - 0.2, -hw, 1.3, 1.55, zf + 0.75, zf + 0.85, C.frame);
  // bumpers
  b.box(-hw - 0.02, hw + 0.02, 0.3, 0.52, zf - 0.08, zf + 0.2, C.trim);
  b.box(-hw - 0.02, hw + 0.02, 0.3, 0.5, zr - 0.2, zr + 0.06, C.trim);
  // front lights + grille
  const fz = zf - 0.006;
  b.face(-1, fz, -hw + 0.5, hw - 0.5, 0.62, 0.86, C.grille);
  b.facePair(-1, fz, hw - 0.48, hw - 0.14, 0.64, 0.86, C.head, 1, 1);
  b.facePair(-1, fz, hw - 0.14, hw - 0.04, 0.64, 0.86, C.amber, 3, 4);
  b.face(-1, zf - 0.086, -0.25, 0.25, 0.35, 0.47, C.plate);
  // rear: doors seam, windows, vertical tail lights
  const rz = zr + 0.006;
  b.face(1, rz, -0.015, 0.015, 0.5, H - 0.1, C.frame);
  b.facePair(1, rz, 0.12, hw - 0.18, 1.45, H - 0.25, C.glass);
  b.facePair(1, rz, hw - 0.14, hw - 0.03, 0.75, 1.15, C.tail, 2, 2);
  b.facePair(1, rz, hw - 0.14, hw - 0.03, 0.58, 0.74, C.amber, 3, 4);
  b.face(1, zr + 0.066, -0.25, 0.25, 0.33, 0.45, C.plate);
  const zFa = zf + 0.95, zRa = zr - 1.0;
  for (const z of [zFa, zRa]) b.arch(hw, z, R);
  b.wheelPair(hw - 0.1, zFa, R, 0.24, 10);
  b.wheelPair(hw - 0.1, zRa, R, 0.24, 10);
  return b.build();
}

// ----------------------------------------------------------------------------------------------
/** Cab for trucks (cab-over style). Returns nothing, adds to builder. */
function truckCab(b, zf, cabLen, hw, H, R, { fairing = 0 } = {}) {
  const zb = zf + cabLen;
  const prof = [
    [zf + 0.06, 0.55, hw - 0.06], [zf, 0.72, hw - 0.04], [zf, 1.55, hw - 0.04], [zf + 0.16, H - 0.55, hw - 0.06],
    [zf + 0.32, H, hw - 0.12], [zb, H, hw - 0.12], [zb, 0.55, hw - 0.04],
  ];
  b.prism(prof, (i) => (i === 3 ? [C.glass, 0] : [C.paint, 1]), [C.paint, 1]);
  if (fairing) {
    const fp = [[zf + 0.45, H, hw - 0.14], [zf + 1.4, H + fairing, hw - 0.2], [zb, H + fairing, hw - 0.2], [zb, H, hw - 0.14]];
    b.prism(fp, () => [C.paint, 1], [C.paint, 1]);
  }
  for (const s of [1, -1]) {
    // door window with frame, door seam, step
    b.side(s, hw + 0.002, [[zf + 0.34, 1.62], [zf + 1.32, 1.62], [zf + 1.32, H - 0.18], [zf + 0.48, H - 0.18]], C.frame);
    b.side(s, hw + 0.008, [[zf + 0.4, 1.68], [zf + 1.26, 1.68], [zf + 1.26, H - 0.24], [zf + 0.52, H - 0.24]], C.glass);
    b.side(s, hw + 0.004, [[zf + 1.36, 0.7], [zf + 1.39, 0.7], [zf + 1.39, H - 0.15], [zf + 1.36, H - 0.15]], C.frame);
    b.side(s, hw + 0.006, [[zf + 0.3, 0.58], [zf + 1.3, 0.58], [zf + 1.3, 0.7], [zf + 0.3, 0.7]], C.rubber);
  }
  // mirrors on arms
  b.box(hw, hw + 0.28, H - 1.05, H - 0.45, zf + 0.25, zf + 0.33, C.frame);
  b.box(-hw - 0.28, -hw, H - 1.05, H - 0.45, zf + 0.25, zf + 0.33, C.frame);
  // front: big grille, headlights low, bumper
  const fz = zf - 0.006;
  b.face(-1, fz, -hw + 0.45, hw - 0.45, 0.95, 1.5, C.grille);
  b.facePair(-1, fz, hw - 0.42, hw - 0.12, 0.8, 1.0, C.head, 1, 1);
  b.facePair(-1, fz, hw - 0.42, hw - 0.12, 1.02, 1.12, C.amber, 3, 4);
  b.box(-hw - 0.02, hw + 0.02, 0.45, 0.78, zf - 0.1, zf + 0.25, C.chrome);
  b.face(-1, zf - 0.106, -0.26, 0.26, 0.5, 0.64, C.plate);
}

function rearUnderrun(b, zr, hw) {
  b.box(-hw + 0.1, hw - 0.1, 0.5, 0.68, zr - 0.15, zr + 0.02, C.trim);
  const rz = zr + 0.026;
  b.facePair(1, rz, hw - 0.45, hw - 0.22, 0.52, 0.66, C.tail, 2, 2);
  b.facePair(1, rz, hw - 0.22, hw - 0.12, 0.52, 0.66, C.amber, 3, 4);
  b.face(1, rz, -0.26, 0.26, 0.53, 0.65, C.plate);
}

function buildBoxTruck(T) {
  const b = new Builder();
  const L = T.len, W = T.wid, H = T.hgt, hw = W / 2;
  const zf = -L / 2, zr = L / 2, R = 0.48;
  truckCab(b, zf, 2.0, hw - 0.1, 2.75, R);
  // cargo box
  const z0 = zf + 2.12;
  b.box(-hw, hw, 1.0, H, z0, zr, C.box, 0, 0, { bottom: true });
  for (const s of [1, -1]) {
    b.side(s, hw + 0.004, [[z0 + 0.2, 2.4], [zr - 0.2, 2.4], [zr - 0.2, 2.62], [z0 + 0.2, 2.62]], C.paint, 1); // livery stripe
    b.side(s, hw + 0.004, [[z0 + 0.2, 1.02], [zr - 0.1, 1.02], [zr - 0.1, 1.12], [z0 + 0.2, 1.12]], C.boxGrey);
  }
  // rear doors
  b.face(1, zr + 0.004, -0.015, 0.015, 1.05, H - 0.06, C.frame);
  b.face(1, zr + 0.004, -hw + 0.04, hw - 0.04, 1.02, 1.08, C.boxGrey);
  // chassis
  b.box(-0.55, 0.55, 0.55, 1.0, zf + 1.9, zr - 0.2, C.chassis);
  b.boxPair(0.7, hw - 0.05, 0.6, 0.95, zf + 2.6, zf + 3.6, C.chassis); // side tank / box
  rearUnderrun(b, zr, hw);
  const zFa = zf + 1.15, zRa = zr - 1.9;
  b.wheelPair(hw - 0.22, zFa, R, 0.3, 12);
  b.wheelPair(hw - 0.28, zRa, R, 0.5, 12);
  return b.build();
}

function buildSemi(T) {
  const b = new Builder();
  const L = T.len, W = T.wid, H = T.hgt, hw = W / 2;
  const zf = -L / 2, zr = L / 2, R = 0.5;
  truckCab(b, zf, 2.3, hw - 0.02, 3.0, R, { fairing: 0.7 });
  // chassis + fifth wheel area
  b.box(-0.55, 0.55, 0.55, 1.05, zf + 2.2, zf + 5.6, C.chassis);
  b.boxPair(0.62, hw - 0.04, 0.6, 1.05, zf + 2.4, zf + 3.1, C.chrome); // fuel tanks
  // trailer
  const z0 = zf + 3.0;
  b.box(-hw, hw, 1.25, H, z0, zr, C.box, 0, 0, { bottom: true });
  for (const s of [1, -1]) {
    b.side(s, hw + 0.004, [[z0 + 0.3, 1.55], [zr - 0.3, 1.55], [zr - 0.3, 1.95], [z0 + 0.3, 1.95]], C.paint, 1);
    b.side(s, hw + 0.004, [[z0 + 0.3, 2.02], [zr - 0.3, 2.02], [zr - 0.3, 2.1], [z0 + 0.3, 2.1]], C.paint, 1);
    // side skirts
    b.side(s, hw - 0.02, [[z0 + 4.2, 0.62], [zr - 4.6, 0.62], [zr - 4.6, 1.25], [z0 + 4.2, 1.25]], C.trim);
  }
  b.box(-hw + 0.04, hw - 0.04, 0.95, 1.25, zr - 4.4, zr - 0.2, C.chassis);
  b.face(1, zr + 0.004, -0.015, 0.015, 1.3, H - 0.06, C.frame);
  b.face(1, zr + 0.004, -hw + 0.06, hw - 0.06, 1.28, 1.36, C.boxGrey);
  rearUnderrun(b, zr, hw);
  b.wheelPair(hw - 0.2, zf + 1.25, R, 0.32, 12);
  for (const z of [zf + 3.75, zf + 5.0]) b.wheelPair(hw - 0.3, z, R, 0.52, 12);
  for (const z of [zr - 1.3, zr - 2.6, zr - 3.9]) b.wheelPair(hw - 0.3, z, R, 0.52, 12);
  return b.build();
}

function buildBus(T) {
  const b = new Builder();
  const L = T.len, W = T.wid, H = T.hgt, hw = W / 2;
  const zf = -L / 2, zr = L / 2, R = 0.5;
  const prof = [
    [zf + 0.06, 0.35, hw - 0.04], [zf, 0.5, hw - 0.02], [zf, 1.05, hw - 0.02], [zf + 0.1, H - 0.28, hw - 0.04],
    [zf + 0.3, H, hw - 0.12], [zr - 0.25, H, hw - 0.12], [zr, H - 0.25, hw - 0.04], [zr, 0.5, hw - 0.02], [zr - 0.06, 0.35, hw - 0.04],
  ];
  b.prism(prof, (i) => (i === 3 ? [C.glass, 0] : i === 4 ? [C.roofWhite, 0] : [C.paint, 1]), [C.paint, 1]);
  // window band with panes
  const wy0 = 1.3, wy1 = H - 0.42;
  for (const s of [1, -1]) {
    b.side(s, hw - 0.015, [[zf + 1.45, wy0 - 0.05], [zr - 0.45, wy0 - 0.05], [zr - 0.45, wy1 + 0.05], [zf + 1.45, wy1 + 0.05]], C.frame);
    const n = 6, z0 = zf + 1.52, z1 = zr - 0.52, pw = (z1 - z0) / n;
    for (let i = 0; i < n; i++) {
      b.side(s, hw - 0.01, [[z0 + i * pw + 0.05, wy0], [z0 + (i + 1) * pw - 0.05, wy0], [z0 + (i + 1) * pw - 0.05, wy1], [z0 + i * pw + 0.05, wy1]], C.glass);
    }
    // driver window / door
    if (s > 0) {
      b.side(s, hw - 0.01, [[zf + 0.25, 0.42], [zf + 1.3, 0.42], [zf + 1.3, wy1], [zf + 0.25, wy1]], C.frame);
      b.side(s, hw - 0.005, [[zf + 0.3, 0.5], [zf + 0.76, 0.5], [zf + 0.76, wy1 - 0.05], [zf + 0.3, wy1 - 0.05]], C.glass);
      b.side(s, hw - 0.005, [[zf + 0.8, 0.5], [zf + 1.25, 0.5], [zf + 1.25, wy1 - 0.05], [zf + 0.8, wy1 - 0.05]], C.glass);
      // middle door
      b.side(s, hw - 0.004, [[zf + 5.4, 0.42], [zf + 6.5, 0.42], [zf + 6.5, wy1], [zf + 5.4, wy1]], C.glass);
    } else {
      b.side(s, hw - 0.005, [[zf + 0.3, wy0], [zf + 1.3, wy0], [zf + 1.3, wy1], [zf + 0.3, wy1]], C.glass);
    }
    b.side(s, hw - 0.008, [[zf + 0.3, 0.4], [zr - 0.3, 0.4], [zr - 0.3, 0.5], [zf + 0.3, 0.5]], C.rubber);
  }
  // roof AC unit
  b.box(-0.75, 0.75, H, H + 0.22, -1.6, 1.4, C.roofWhite);
  // mirrors (bus "ears")
  b.box(hw - 0.05, hw + 0.25, H - 0.7, H - 0.3, zf - 0.25, zf - 0.15, C.frame);
  b.box(-hw - 0.25, -hw + 0.05, H - 0.7, H - 0.3, zf - 0.25, zf - 0.15, C.frame);
  // front
  const fz = zf - 0.006;
  b.facePair(-1, fz, hw - 0.5, hw - 0.12, 0.62, 0.82, C.head, 1, 1);
  b.facePair(-1, fz, hw - 0.5, hw - 0.12, 0.84, 0.92, C.amber, 3, 4);
  b.face(-1, fz, -hw + 0.55, hw - 0.55, 0.6, 0.9, C.grille);
  b.face(-1, zf - 0.086, -0.26, 0.26, 0.4, 0.52, C.plate);
  b.face(-1, fz - 0.002, -0.9, 0.9, H - 0.26, H - 0.08, C.frame); // destination display
  b.box(-hw - 0.01, hw + 0.01, 0.32, 0.52, zf - 0.08, zf + 0.18, C.trim);
  b.box(-hw - 0.01, hw + 0.01, 0.32, 0.52, zr - 0.18, zr + 0.06, C.trim);
  // rear
  const rz = zr + 0.006;
  b.facePair(1, rz, hw - 0.3, hw - 0.08, 0.7, 1.15, C.tail, 2, 2);
  b.facePair(1, rz, hw - 0.3, hw - 0.08, 1.17, 1.35, C.amber, 3, 4);
  b.face(1, rz, -hw + 0.4, hw - 0.4, 1.6, H - 0.5, C.glass);
  b.face(1, zr + 0.066, -0.26, 0.26, 0.6, 0.72, C.plate);
  const zFa = zf + 2.6, zRa = zr - 3.0;
  for (const z of [zFa, zRa]) b.arch(hw - 0.02, z, R);
  b.wheelPair(hw - 0.2, zFa, R, 0.32, 12);
  b.wheelPair(hw - 0.24, zRa, R, 0.42, 12);
  return b.build();
}

// ----------------------------------------------------------------------------------------------
export function buildVehicleGeometries() {
  const T = (id) => VEHICLE_TYPES.find((t) => t.id === id);
  const geos = {};
  {
    const t = T('hatch'), L = t.len;
    geos.hatch = buildCar(t, {
      r: 0.3, fo: 0.7, wb: 2.45, belt: 0.86, noseTop: 0.68, hood: 0.8, hoodRise: 0.25, zWs: -L / 2 + 1.05,
      zDeck: L / 2 - 0.15, tailTop: 0.92, zRoofF: -L / 2 + 1.75, zRoofR: L / 2 - 0.45, zRear: L / 2 - 0.12, rearBase: 0.9,
      tumble: 0.16, bPillar: -0.05, stripY: 0.5, doors: [-L / 2 + 1.0, 0.45], handles: [0.15],
      bumperHex: C.chrome, hubHex: C.hub,
    });
  }
  {
    const t = T('sedan'), L = t.len;
    geos.sedan = buildCar(t, {
      r: 0.31, fo: 0.88, wb: 2.68, belt: 0.88, noseTop: 0.7, hood: 0.82, hoodRise: 0.3, zWs: -0.8,
      zDeck: 1.35, tailTop: 0.9, zRoofF: -0.05, zRoofR: 0.95, zRear: 1.4, rearBase: 0.9,
      tumble: 0.17, bPillar: 0.5, stripY: 0.52, doors: [-0.75, 0.48, 1.45], handles: [0.25, 1.2],
      bumperHex: C.chrome, hubHex: C.hub,
    });
  }
  {
    const t = T('estate'), L = t.len;
    geos.estate = buildCar(t, {
      r: 0.31, fo: 0.9, wb: 2.72, belt: 0.88, noseTop: 0.7, hood: 0.82, hoodRise: 0.3, zWs: -0.85,
      zDeck: L / 2 - 0.12, tailTop: 0.92, zRoofF: -0.1, zRoofR: L / 2 - 0.28, zRear: L / 2 - 0.1, rearBase: 0.9,
      tumble: 0.15, bPillar: 0.45, stripY: 0.52, doors: [-0.8, 0.45, 1.45], handles: [0.22, 1.2],
      bumperHex: C.trim, hubHex: C.hub, rails: true,
    });
  }
  {
    const t = T('suv'), L = t.len;
    geos.suv = buildCar(t, {
      r: 0.37, fo: 0.88, wb: 2.75, belt: 1.08, sill: 0.4, noseTop: 0.92, hood: 1.02, hoodRise: 0.3, zWs: -0.85,
      zDeck: L / 2 - 0.12, tailTop: 1.12, zRoofF: -0.15, zRoofR: L / 2 - 0.25, zRear: L / 2 - 0.1, rearBase: 1.1,
      tumble: 0.15, bPillar: 0.45, stripY: 0.7, doors: [-0.8, 0.45, 1.45], handles: [0.22, 1.2],
      bumperHex: C.trim, hubHex: 0x7d838b, rails: true, cladding: true, spare: true,
    });
  }
  geos.van = buildVan(T('van'));
  geos.box = buildBoxTruck(T('box'));
  geos.semi = buildSemi(T('semi'));
  geos.bus = buildBus(T('bus'));
  return VEHICLE_TYPES.map((t) => geos[t.id]);
}

/** Headlight pool on the road ahead of a vehicle (additive). Origin at the front bumper, ground level. */
export function buildHeadlightPoolGeometry() {
  // soft-edged trapezoid: 4 rows × 4 columns, colour fades to black at the sides and the far end
  const base = [0.17, 0.155, 0.115];
  const rows = [[-0.1, 0.95, 0.85], [-5, 2.0, 1.0], [-12, 2.9, 0.45], [-22, 3.7, 0]];
  const cols = [[-1, 0], [-0.45, 1], [0.45, 1], [1, 0]];
  const pos = [], col = [];
  const vert = (r, c) => {
    const [z, w, fr] = rows[r], [x, fc] = cols[c];
    pos.push(x * w, 0.05, z);
    const k = fr * fc;
    col.push(base[0] * k, base[1] * k, base[2] * k);
  };
  for (let r = 0; r < rows.length - 1; r++) {
    for (let c = 0; c < cols.length - 1; c++) {
      // CCW seen from above (+Y)
      vert(r, c); vert(r, c + 1); vert(r + 1, c + 1);
      vert(r, c); vert(r + 1, c + 1); vert(r + 1, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/**
 * Shared vehicle material: flat-shaded Lambert + vertex colours, per-instance paint only where aPaint = 1,
 * emissive lights from aLight with day/night factor (uNight) and indicator state per instance (iSig).
 */
export function createVehicleMaterial(uniforms) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = uniforms.uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aPaint;
attribute float aLight;
attribute vec2 iSig;
uniform float uNight;
varying vec3 vGlow;`)
      .replace('#include <color_vertex>', `#include <color_vertex>
#ifdef USE_INSTANCING_COLOR
  vColor.rgb = mix(color.rgb, color.rgb * instanceColor.rgb, aPaint);
#endif
  vGlow = vec3(0.0);
  if (aLight > 0.5 && aLight < 1.5) vGlow = vec3(1.0, 0.92, 0.75) * (0.06 + 2.6 * uNight);
  else if (aLight > 1.5 && aLight < 2.5) vGlow = vec3(1.0, 0.015, 0.008) * (0.05 + 0.85 * uNight);
  else if (aLight > 2.5 && aLight < 3.5) vGlow = vec3(1.0, 0.36, 0.0) * iSig.x * (0.9 + 0.6 * uNight);
  else if (aLight > 3.5) vGlow = vec3(1.0, 0.36, 0.0) * iSig.y * (0.9 + 0.6 * uNight);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vGlow;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  totalEmissiveRadiance += vGlow;`);
  };
  mat.customProgramCacheKey = () => 'dlg-traffic-vehicle';
  return mat;
}
