// Road = contract road object (poseAt / laneLateral / traffic info) + everything generated from its
// centreline: textured deck ribbon (also the physics triangles), barriers (geometry + colliders),
// elevated slab / tunnel tube structure, pillars. Ramps attach to a parent road's outer edge with an
// exact height match (vertex snapping), a painted gore fill and a crash-cushion nose.
import { RoadPath } from './path.js';
import { REGION, regionU, ROAD_V_PERIOD } from './textures.js';
import { SURF } from './surface.js';

export const KIND = { GROUND: 0, ELEVATED: 1, BRIDGE: 2, TUNNEL: 3 };
export const BAR = { NONE: 0, JERSEY: 1, GUARDRAIL: 2, WALL: 3, TALL: 4 };

const DEFAULT_STYLE = {
  deckTint: [1, 1, 1],
  concrete: 0xbdb9b0, concreteDark: 0x8f8c85, concreteTop: 0xd0ccc2,
  rail: 0x8d98a3, beam: 0xc3cad2, post: 0x6a7078,
  fascia: 0xaaa69d, underside: 0x75726c, pillar: 0xa29e95, pillarCap: 0x94918a,
  wall: 0xa9a499, wallTop: 0xc2beb4,
  // tunnel interior colours are baked lighting (unlit material)
  tunnelWall: [0.46, 0.43, 0.37], tunnelStripe: [0.42, 0.05, 0.04], tunnelCeil: [0.035, 0.035, 0.045], tunnelHaunch: [0.13, 0.125, 0.12],
  tunnelKerb: [0.2, 0.19, 0.18], tunnelRoof: 0x7d7a72,
  tunnelLight: [2.6, 2.25, 1.6], tunnelPool: [0.55, 0.42, 0.24],
  verge: null, vergeWidth: 3,
  delineator: null, // [r,g,b] emissive (night)
  cushion: 0xf2c230,
  wallHeight: 3.2, tunnelHeight: 6.6,
};

// barrier cross-section profiles: [dl (inward from the edge), dy, colourKey] from the outside bottom
// over the top to the inside bottom
const PROFILES = {
  [BAR.JERSEY]: [[-0.25, -0.05, 'concrete'], [-0.25, 1.0, 'concreteTop'], [0.12, 1.0, 'concrete'], [0.2, 0.32, 'concreteDark'], [0.45, 0.06, 'concreteDark'], [0.5, 0, null]],
  [BAR.TALL]: [[-0.25, -0.05, 'concrete'], [-0.25, 1.15, 'concreteTop'], [0.12, 1.15, 'concrete'], [0.2, 0.32, 'concreteDark'], [0.45, 0.06, 'concreteDark'], [0.5, 0, null]],
  [BAR.WALL]: null, // built from style.wallHeight
};
const MEDIAN_PROFILE = [[-0.45, 0, 'concreteDark'], [-0.28, 0.3, 'concrete'], [-0.14, 1.0, 'concreteTop'], [0.14, 1.0, 'concrete'], [0.28, 0.3, 'concreteDark'], [0.45, 0, null]];

export class Road {
  /**
   * @param {RoadPath} path
   * @param {object} o { id, name, lanes, laneWidth, shoulderOut, shoulderIn, median, oneWay, traffic, speedLimit,
   *                     kind, barL, barR, barM, style }
   */
  constructor(path, o) {
    this.path = path;
    this.id = o.id;
    this.name = o.name || o.id;
    this.closed = path.closed;
    this.length = path.length;
    this.oneWay = !!o.oneWay;
    this.lanesPerDir = o.lanes ?? 3;
    this.laneWidth = o.laneWidth ?? 3.6;
    this.shoulderOut = o.shoulderOut ?? 2.5;
    this.shoulderIn = this.oneWay ? 0 : (o.shoulderIn ?? 0.8);
    this.median = this.oneWay ? 0 : (o.median ?? 1.0);
    this.traffic = !!o.traffic;
    this.speedLimit = o.speedLimit ?? 36;
    this.style = { ...DEFAULT_STYLE, ...(o.style || {}) };
    const n = this.lanesPerDir, lw = this.laneWidth;
    this.halfWidth = this.oneWay ? (n * lw) / 2 + this.shoulderOut : this.median / 2 + this.shoulderIn + n * lw + this.shoulderOut;
    const cnt = path.count;
    this.kind = new Uint8Array(cnt).fill(o.kind ?? KIND.GROUND);
    this.barL = new Uint8Array(cnt).fill(o.barL ?? BAR.JERSEY);
    this.barR = new Uint8Array(cnt).fill(o.barR ?? BAR.JERSEY);
    this.barM = new Uint8Array(cnt).fill(this.oneWay ? BAR.NONE : (o.barM ?? BAR.JERSEY));
    this.breaks = new Uint8Array(cnt + 1);
    this.snapParent = null;
    this.snapHint = new Float64Array(cnt).fill(NaN);
    this.extra = []; // functions(ctx) adding gore fills / noses after the deck
    this.endCaps = { start: false, end: false };
    this._strips = this._makeStrips();
    // contract methods (bound so they can be passed around)
    this.poseAt = (s, lateral, out) => path.poseAt(s, lateral, out);
    this.laneLateral = (dir, laneIndex) => {
      if (this.oneWay) return -((n * lw) / 2) + (laneIndex + 0.5) * lw;
      const v = this.median / 2 + this.shoulderIn + (laneIndex + 0.5) * lw;
      return dir >= 0 ? v : -v;
    };
  }

  _makeStrips() {
    const n = this.lanesPerDir, lw = this.laneWidth, W = this.halfWidth;
    const S = [];
    const laneRegion = (ls, rs) => (ls && rs ? REGION.LANE_SS : ls ? REGION.LANE_SD : rs ? REGION.LANE_DS : REGION.LANE_DD);
    if (this.oneWay) {
      const h = (n * lw) / 2;
      S.push([-W, -h, REGION.SHOULDER, SURF.concrete]);
      for (let k = 0; k < n; k++) S.push([-h + k * lw, -h + (k + 1) * lw, laneRegion(k === 0, k === n - 1), SURF.asphalt]);
      S.push([h, W, REGION.SHOULDER, SURF.concrete]);
    } else {
      const m = this.median / 2, inner = m + this.shoulderIn;
      S.push([-W, -(inner + n * lw), REGION.SHOULDER, SURF.concrete]);
      for (let k = n - 1; k >= 0; k--) S.push([-(inner + (k + 1) * lw), -(inner + k * lw), laneRegion(k === n - 1, k === 0), SURF.asphalt]);
      S.push([-inner, -m, REGION.SHOULDER, SURF.concrete]);
      S.push([-m, m, REGION.CONCRETE, SURF.concrete]);
      S.push([m, inner, REGION.SHOULDER, SURF.concrete]);
      for (let k = 0; k < n; k++) S.push([inner + k * lw, inner + (k + 1) * lw, laneRegion(k === 0, k === n - 1), SURF.asphalt]);
      S.push([inner + n * lw, W, REGION.SHOULDER, SURF.concrete]);
    }
    return S;
  }

  /** Iterate sample indices covering arc range [s0, s1) (wraps on closed roads). */
  forRange(s0, s1, fn) {
    const p = this.path;
    const a = Math.round(s0 / p.ds), b = Math.round(s1 / p.ds);
    if (p.closed) {
      let len = b - a;
      if (len < 0) len += p.count;
      for (let k = 0; k < len; k++) fn(((a + k) % p.count + p.count) % p.count);
    } else {
      for (let k = Math.max(0, a); k < Math.min(p.count, b); k++) fn(k);
    }
  }
  setKind(s0, s1, kind) { this.forRange(s0, s1, (i) => { this.kind[i] = kind; }); return this; }
  setBarrier(side, s0, s1, type) {
    const arr = side === 'L' ? this.barL : side === 'R' ? this.barR : this.barM;
    this.forRange(s0, s1, (i) => { arr[i] = type; });
    return this;
  }
  /** ELEVATED where the deck is > threshold above ground, GROUND otherwise (tunnels kept). */
  autoKind(groundY, threshold = 2.5, elevatedKind = KIND.ELEVATED) {
    const p = this.path;
    for (let i = 0; i < p.count; i++) {
      if (this.kind[i] === KIND.TUNNEL || this.kind[i] === KIND.BRIDGE) continue;
      this.kind[i] = p.y[i] - groundY(p.x[i], p.z[i]) > threshold ? elevatedKind : KIND.GROUND;
    }
  }

  // ------------------------------------------------------------------------------------------
  /** Deck height for a vertex near sample k (snapped to the parent road in attachment zones). */
  _y(k, x, z) {
    const h = this.snapHint[k];
    if (h === h && this.snapParent) return this.snapParent.path.project(x, z, h, 24, _proj).y;
    return this.path.y[k];
  }
  _pt(k, lat, dy = 0) {
    const p = this.path;
    const x = p.x[k] + p.rx[k] * lat, z = p.z[k] + p.rz[k] * lat;
    return [x, this._y(k, x, z) + dy, z];
  }

  /** Choose render/physics mesh samples: adaptive along straights, forced at attribute changes. */
  prepare() {
    const p = this.path, cnt = p.count;
    const segs = p.closed ? cnt : cnt - 1;
    const br = this.breaks;
    for (let i = 1; i < cnt; i++) {
      if (this.kind[i] !== this.kind[i - 1] || this.barL[i] !== this.barL[i - 1] || this.barR[i] !== this.barR[i - 1] || this.barM[i] !== this.barM[i - 1]) br[i] = 1;
      const a = this.snapHint[i] === this.snapHint[i], b = this.snapHint[i - 1] === this.snapHint[i - 1];
      if (a || b) br[i] = 1;
    }
    const W = this.halfWidth;
    const idx = [0];
    let i = 0;
    while (i < segs) {
      let j = i + 1;
      while (j < segs && j - i < 6 && !br[j] && this._chordOK(i, j + 1, W)) j++;
      idx.push(j);
      i = j;
    }
    this.meshIdx = idx;
  }
  _chordOK(i, j, W) {
    const p = this.path, cnt = p.count;
    const I = i % cnt, J = j % cnt;
    for (const lat of [-W, 0, W]) {
      const ax = p.x[I] + p.rx[I] * lat, ay = p.y[I], az = p.z[I] + p.rz[I] * lat;
      const bx = p.x[J] + p.rx[J] * lat, by = p.y[J], bz = p.z[J] + p.rz[J] * lat;
      for (let k = i + 1; k < j; k++) {
        const K = k % cnt;
        const t = (k - i) / (j - i);
        const qx = p.x[K] + p.rx[K] * lat, qy = p.y[K], qz = p.z[K] + p.rz[K] * lat;
        const dx = qx - (ax + (bx - ax) * t), dy = qy - (ay + (by - ay) * t), dz = qz - (az + (bz - az) * t);
        if (dx * dx + dz * dz > 0.012 * 0.012 || Math.abs(dy) > 0.006) return false;
      }
    }
    return true;
  }

  // ------------------------------------------------------------------------------------------
  /**
   * ctx = { chunks (ChunkSet: keys 'deck' (uv), 'static', 'glow'), surface (SurfaceGrid), colliders }
   */
  buildDeck(ctx) {
    const p = this.path, cnt = p.count, idx = this.meshIdx, st = this.style;
    const { chunks, surface, colliders } = ctx;
    const W = this.halfWidth;
    const tint = st.deckTint;
    const V = ROAD_V_PERIOD;
    for (let m = 0; m < idx.length - 1; m++) {
      const i0 = idx[m], i1 = idx[m + 1];
      const k0 = i0 % cnt, k1 = i1 % cnt;
      const v0 = (i0 * p.ds) / V, v1 = (i1 * p.ds) / V;
      const cx = (p.x[k0] + p.x[k1]) / 2, cz = (p.z[k0] + p.z[k1]) / 2;
      const kind = this.kind[k0];
      const deck = chunks.at('deck', cx, cz);
      const ttint = kind === KIND.TUNNEL ? [tint[0] * 0.8, tint[1] * 0.8, tint[2] * 0.8] : tint;
      for (const [a, b, region, surf] of this._strips) {
        const A = this._pt(k0, a), B = this._pt(k0, b), C = this._pt(k1, b), D = this._pt(k1, a);
        const [u0, u1] = regionU(region);
        deck.quad(A, B, C, D, ttint, [u0, v0, u1, v0, u1, v1, u0, v1]);
        surface.addTri(A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2], surf);
        surface.addTri(A[0], A[1], A[2], C[0], C[1], C[2], D[0], D[1], D[2], surf);
      }
      const sg = chunks.at('static', cx, cz);
      this._structure(sg, chunks, k0, k1, kind, W);
      if (kind === KIND.TUNNEL) this._tunnelSegment(sg, chunks.at('tunnel', cx, cz), colliders, k0, k1, W);
      for (const side of ['L', 'R', 'M']) {
        const t = this._segType(side, k0);
        if (t) this._barrier(sg, chunks, colliders, k0, k1, side, t, idx, m);
      }
    }
    // dead ends: barrier across the deck
    if (!p.closed) {
      if (this.endCaps.start) this._endWall(ctx, 0, 1);
      if (this.endCaps.end) this._endWall(ctx, cnt - 1, -1);
    }
    for (const f of this.extra) f(ctx);
  }

  _structure(g, chunks, k0, k1, kind, W) {
    const st = this.style;
    const E = W + 0.25;
    if (kind === KIND.ELEVATED || kind === KIND.BRIDGE) {
      const D = kind === KIND.BRIDGE ? 2.4 : 1.6;
      const inner = W * 0.55;
      // fascias
      for (const sgn of [-1, 1]) {
        const a0 = this._pt(k0, sgn * E), a1 = this._pt(k1, sgn * E);
        const b0 = this._pt(k0, sgn * E, -0.75), b1 = this._pt(k1, sgn * E, -0.75);
        a0[1] -= 0.05; a1[1] -= 0.05;
        const c0 = this._pt(k0, sgn * inner, -D), c1 = this._pt(k1, sgn * inner, -D);
        if (sgn > 0) { g.quad(b0, b1, a1, a0, st.fascia); g.quad(c0, c1, b1, b0, st.underside); }
        else { g.quad(a0, a1, b1, b0, st.fascia); g.quad(b0, b1, c1, c0, st.underside); }
      }
      const l0 = this._pt(k0, -inner, -D), l1 = this._pt(k1, -inner, -D), r0 = this._pt(k0, inner, -D), r1 = this._pt(k1, inner, -D);
      g.quad(l0, l1, r1, r0, st.underside);
    } else if (kind === KIND.GROUND) {
      for (const sgn of [-1, 1]) {
        const a0 = this._pt(k0, sgn * E, -0.05), a1 = this._pt(k1, sgn * E, -0.05);
        const b0 = this._pt(k0, sgn * E, -1.6), b1 = this._pt(k1, sgn * E, -1.6);
        if (sgn > 0) g.quad(b0, b1, a1, a0, st.fascia); else g.quad(a0, a1, b1, b0, st.fascia);
        if (st.verge) {
          const vw = st.vergeWidth;
          const c0 = this._pt(k0, sgn * (E + vw), -0.55), c1 = this._pt(k1, sgn * (E + vw), -0.55);
          const d0 = this._pt(k0, sgn * E, -0.12), d1 = this._pt(k1, sgn * E, -0.12);
          if (sgn > 0) g.quad(d0, c0, c1, d1, st.verge); else g.quad(d0, d1, c1, c0, st.verge);
        }
      }
    }
  }

  _tunnelSegment(g, tg, colliders, k0, k1, W) {
    // interior surfaces go to the unlit 'tunnel' material (baked lighting colours), outside to 'static'
    const st = this.style, H = st.tunnelHeight;
    const E = W + 0.25;
    const inner = E - 3.2;
    for (const sgn of [-1, 1]) {
      // inner wall: kerb, coloured stripe band, light tiles, darker haunch to the ceiling
      const prof = [[E - 1.0, 0, st.tunnelKerb], [E - 1.0, 0.22, st.tunnelKerb], [E - 0.25, 0.22, st.tunnelStripe], [E - 0.25, 1.15, st.tunnelWall], [E - 0.25, H - 1.6, st.tunnelHaunch], [inner, H, null]];
      for (let j = 0; j < prof.length - 1; j++) {
        const [la, ya, col] = prof[j], [lb, yb] = prof[j + 1];
        const a0 = this._pt(k0, sgn * la, ya), a1 = this._pt(k1, sgn * la, ya);
        const b0 = this._pt(k0, sgn * lb, yb), b1 = this._pt(k1, sgn * lb, yb);
        if (sgn > 0) tg.quad(a0, b0, b1, a1, col); else tg.quad(a0, a1, b1, b0, col);
      }
      // outside of the tube (visible at portals / from above)
      const o0 = this._pt(k0, sgn * (E + 0.6), -1.5), o1 = this._pt(k1, sgn * (E + 0.6), -1.5);
      const t0 = this._pt(k0, sgn * (E + 0.6), H + 1.0), t1 = this._pt(k1, sgn * (E + 0.6), H + 1.0);
      if (sgn > 0) g.quad(o0, o1, t1, t0, st.tunnelRoof); else g.quad(o0, t0, t1, o1, st.tunnelRoof);
      // wall collider
      const c0 = this._pt(k0, sgn * (W - 0.15)), c1 = this._pt(k1, sgn * (W - 0.15));
      colliders.addSegment(c0[0], c0[2], c1[0], c1[2], 0.3, Math.min(c0[1], c1[1]) - 2, Math.max(c0[1], c1[1]) + H + 1);
    }
    // ceiling (facing down) + roof (facing up)
    const a0 = this._pt(k0, -inner, H), a1 = this._pt(k1, -inner, H), b0 = this._pt(k0, inner, H), b1 = this._pt(k1, inner, H);
    tg.quad(a0, a1, b1, b0, st.tunnelCeil);
    const r0 = this._pt(k0, -(E + 0.6), H + 1), r1 = this._pt(k1, -(E + 0.6), H + 1), s0 = this._pt(k0, E + 0.6, H + 1), s1 = this._pt(k1, E + 0.6, H + 1);
    g.quad(r0, s0, s1, r1, st.tunnelRoof);
  }

  /** Barrier type actually built on a segment starting at sample k (tunnels replace side barriers). */
  _segType(side, k) {
    if (side !== 'M' && this.kind[k] === KIND.TUNNEL) return BAR.NONE;
    return side === 'L' ? this.barL[k] : side === 'R' ? this.barR[k] : this.barM[k];
  }

  _barrier(g, chunks, colliders, k0, k1, side, type, idx, m) {
    const st = this.style, W = this.halfWidth, p = this.path, cnt = p.count;
    let prof, sgn, base;
    if (side === 'M') { prof = MEDIAN_PROFILE; sgn = -1; base = 0; }
    else {
      sgn = side === 'L' ? -1 : 1; base = W;
      if (type === BAR.WALL) {
        const h = st.wallHeight;
        prof = [[-0.25, -1.6, 'wall'], [-0.25, h, 'wallTop'], [0.15, h, 'wall'], [0.15, 0, null]];
      } else if (type === BAR.GUARDRAIL) prof = null;
      else prof = PROFILES[type] || PROFILES[BAR.JERSEY];
    }
    const latOf = (dl) => sgn * (base - dl);
    // collider
    {
      let lat, r, top;
      if (side === 'M') { lat = 0; r = 0.42; top = 3.5; }
      else if (type === BAR.GUARDRAIL) { lat = latOf(0.38); r = 0.2; top = 3.5; }
      else if (type === BAR.WALL) { lat = latOf(0.35); r = 0.22; top = st.wallHeight + 2; }
      else { lat = latOf(0.3); r = 0.22; top = 3.5; }
      const a = this._pt(k0, lat), b = this._pt(k1, lat);
      colliders.addSegment(a[0], a[2], b[0], b[2], r, Math.min(a[1], b[1]) - 2, Math.max(a[1], b[1]) + top);
    }
    if (!prof) { this._guardrail(g, k0, k1, sgn, base, idx, m); return; }
    for (let j = 0; j < prof.length - 1; j++) {
      const [da, ya, ck] = prof[j], [db, yb] = prof[j + 1];
      const a0 = this._pt(k0, latOf(da), ya), a1 = this._pt(k1, latOf(da), ya);
      const b0 = this._pt(k0, latOf(db), yb), b1 = this._pt(k1, latOf(db), yb);
      const col = st[ck];
      if (sgn > 0) g.quad(a0, a1, b1, b0, col); else g.quad(a0, b0, b1, a1, col);
    }
    // end caps where the run starts / stops
    const first = m === 0, last = m === idx.length - 2;
    const prevType = first ? (p.closed ? this._segType(side, idx[idx.length - 2] % cnt) : BAR.NONE) : this._segType(side, idx[m - 1] % cnt);
    const nextType = last ? (p.closed ? this._segType(side, idx[0] % cnt) : BAR.NONE) : this._segType(side, k1);
    if (prevType !== type) this._cap(g, k0, prof, latOf, +1);
    if (nextType !== type) this._cap(g, k1, prof, latOf, -1);
    if (st.delineator && side !== 'M') {
      // small reflectors every ~24 m on the inner face
      if (Math.floor((idx[m] * p.ds) / 24) !== Math.floor((idx[m + 1] * p.ds) / 24)) {
        const d0 = this._pt(k1, latOf(0.17), 0.72);
        const tx = p.tx[k1] * 0.1, tz = p.tz[k1] * 0.1;
        const gg = chunks.at('glow', d0[0], d0[2]);
        const q0 = [d0[0] - tx, d0[1], d0[2] - tz], q1 = [d0[0] + tx, d0[1], d0[2] + tz];
        const q2 = [q1[0], q1[1] + 0.16, q1[2]], q3 = [q0[0], q0[1] + 0.16, q0[2]];
        if (sgn > 0) gg.quad(q0, q3, q2, q1, st.delineator); else gg.quad(q0, q1, q2, q3, st.delineator);
      }
    }
  }

  _cap(g, k, prof, latOf, dirSign) {
    // polygon fan over the profile at sample k, facing along -dirSign*tangent
    const pts = prof.map(([d, y]) => this._pt(k, latOf(d), y));
    const c = pts.reduce((a, b) => [a[0] + b[0] / pts.length, a[1] + b[1] / pts.length, a[2] + b[2] / pts.length], [0, 0, 0]);
    const p = this.path;
    for (let j = 0; j < pts.length; j++) {
      const a = pts[j], b = pts[(j + 1) % pts.length];
      const ux = a[0] - c[0], uy = a[1] - c[1], uz = a[2] - c[2], vx = b[0] - c[0], vy = b[1] - c[1], vz = b[2] - c[2];
      const nx = uy * vz - uz * vy, nz = ux * vy - uy * vx;
      const dot = (nx * p.tx[k] + nz * p.tz[k]) * -dirSign;
      if (dot >= 0) g.tri(c[0], c[1], c[2], a[0], a[1], a[2], b[0], b[1], b[2], this.style.concreteDark);
      else g.tri(c[0], c[1], c[2], b[0], b[1], b[2], a[0], a[1], a[2], this.style.concreteDark);
    }
  }

  _guardrail(g, k0, k1, sgn, base, idx, m) {
    const st = this.style, p = this.path;
    const latOf = (dl) => sgn * (base - dl);
    // W-beam: front face (toward road), back face, top lip
    const f0a = this._pt(k0, latOf(0.38), 0.48), f0b = this._pt(k0, latOf(0.38), 0.82);
    const f1a = this._pt(k1, latOf(0.38), 0.48), f1b = this._pt(k1, latOf(0.38), 0.82);
    const b0a = this._pt(k0, latOf(0.28), 0.48), b0b = this._pt(k0, latOf(0.28), 0.82);
    const b1a = this._pt(k1, latOf(0.28), 0.48), b1b = this._pt(k1, latOf(0.28), 0.82);
    const mid0 = this._pt(k0, latOf(0.44), 0.65), mid1 = this._pt(k1, latOf(0.44), 0.65);
    if (sgn < 0) {
      g.quad(f0a, f1a, mid1, mid0, st.beam); g.quad(mid0, mid1, f1b, f0b, st.beam);
      g.quad(b0a, b0b, b1b, b1a, st.post); g.quad(f0b, f1b, b1b, b0b, st.beam);
    } else {
      g.quad(f0a, mid0, mid1, f1a, st.beam); g.quad(mid0, f0b, f1b, mid1, st.beam);
      g.quad(b0a, b1a, b1b, b0b, st.post); g.quad(f0b, b0b, b1b, f1b, st.beam);
    }
    // posts every ~4 m
    const s0 = idx[m] * p.ds, s1 = idx[m + 1] * p.ds;
    for (let s = Math.ceil(s0 / 4) * 4; s < s1; s += 4) {
      const t = (s - s0) / (s1 - s0);
      const a = this._pt(k0, latOf(0.22)), b = this._pt(k1, latOf(0.22));
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, z = a[2] + (b[2] - a[2]) * t;
      g.box(x, y + 0.36, z, 0.14, 0.95, 0.14, Math.atan2(p.tx[k0], p.tz[k0]), st.post);
    }
  }

  _endWall(ctx, k, dirSign) {
    const { chunks, colliders } = ctx;
    const p = this.path, W = this.halfWidth, st = this.style;
    const tx = p.tx[k], tz = p.tz[k];
    const back = -dirSign * 0.3; // pull the wall slightly onto the deck
    const at = (lat, dy) => { const q = this._pt(k, lat, dy); q[0] += tx * back * -1; q[2] += tz * back * -1; return q; };
    const g = chunks.at('static', p.x[k], p.z[k]);
    const yaw = Math.atan2(tx, tz);
    const c = at(0, 0);
    g.box(c[0] + tx * dirSign * 0.4, c[1] + 0.55, c[2] + tz * dirSign * 0.4, 2 * W + 0.5, 1.1, 0.6, yaw, st.concrete);
    // chevron board
    const gl = chunks.at('glow', p.x[k], p.z[k]);
    for (let j = -2; j <= 2; j++) gl.box(c[0] + tx * dirSign * 0.75 + p.rx[k] * j * 1.1, c[1] + 1.6, c[2] + tz * dirSign * 0.75 + p.rz[k] * j * 1.1, 0.8, 0.6, 0.06, yaw, j % 2 ? [1.6, 0.12, 0.08] : [1.6, 1.4, 1.2]);
    const a = at(-W, 0), b = at(W, 0);
    const off = dirSign * 0.4;
    colliders.addSegment(a[0] + tx * off, a[2] + tz * off, b[0] + tx * off, b[2] + tz * off, 0.4, c[1] - 2, c[1] + 4);
  }

  /** Pillars under elevated / bridge spans; skipped where another road runs below. */
  buildPillars(ctx, { spacing = 34, groundY, color, bridgeColor, minClear = 3 } = {}) {
    const p = this.path, st = this.style, W = this.halfWidth;
    const { chunks, surface, colliders } = ctx;
    let last = -1e9;
    const pillarCol = color ?? st.pillar;
    for (let i = 0; i < p.count; i++) {
      const kind = this.kind[i];
      if (kind !== KIND.ELEVATED && kind !== KIND.BRIDGE) continue;
      const s = i * p.ds;
      const sp = kind === KIND.BRIDGE ? spacing * 1.5 : spacing;
      if (s - last < sp) continue;
      // keep a few metres away from structure changes (abutments)
      const up = (d) => { const j = p.closed ? (i + d + p.count) % p.count : i + d; const kk = j >= 0 && j < p.count ? this.kind[j] : KIND.GROUND; return kk === KIND.ELEVATED || kk === KIND.BRIDGE; };
      if (!up(-5) || !up(5)) continue;
      const D = kind === KIND.BRIDGE ? 2.4 : 1.6;
      const yDeck = p.y[i] - D;
      const x = p.x[i], z = p.z[i];
      const gy = groundY(x, z);
      if (yDeck - gy < minClear) continue;
      // columns: two-way roads get one column under the median, wide ones two; ramps one
      const cols = W > 9 ? [-W * 0.32, W * 0.32] : [0];
      let blocked = false;
      for (const lat of cols) {
        const cx = x + p.rx[i] * lat, cz = z + p.rz[i] * lat;
        for (const [ox, oz] of [[0, 0], [2.2, 0], [-2.2, 0], [0, 2.2], [0, -2.2]]) {
          const yb = surface.query(cx + ox, cz + oz, yDeck - 2.5);
          if (yb >= 0 && surface.lastY > gy - 0.5) { blocked = true; break; }
        }
        if (blocked) break;
      }
      if (blocked) continue;
      last = s;
      const g = chunks.at('static', x, z);
      const yaw = Math.atan2(p.tx[i], p.tz[i]);
      const pc = kind === KIND.BRIDGE ? (bridgeColor ?? pillarCol) : pillarCol;
      // cap beam under the deck
      g.box(x, yDeck - 0.55, z, 2 * W * 0.62, 1.1, 2.2, yaw, st.pillarCap);
      for (const lat of cols) {
        const cx = x + p.rx[i] * lat, cz = z + p.rz[i] * lat;
        const h = yDeck - 1.1 - gy + 0.5;
        const r = kind === KIND.BRIDGE ? 2.6 : 1.9;
        g.prim('cyl8', cx, gy - 0.5 + h / 2, cz, r, h, r, yaw, pc, { shade: 0.25 });
        colliders.addCircle(cx, cz, r * 0.5 + 0.1, gy - 2, yDeck - 1.5);
      }
    }
  }
}
const _proj = {};

// =============================================================================================
/**
 * Build a one-way ramp road attached to parent road(s).
 * o = {
 *   id, from: { road, s, dir } | null,   // diverge from road's dir-side edge at arc s (dir = travel dir on parent)
 *   to:   { road, s, dir } | null,       // merge into road at arc s (ramp ends there)
 *   mid: [[x,y,z],…]                     // free control points between
 *   taper (m), laneWidth, shoulder, style, kind, barrier types
 * }
 */
export function buildRamp(o) {
  const lw = o.laneWidth ?? 4.0, sh = o.shoulder ?? 1.4;
  const hw = lw / 2 + sh;
  const taper = o.taper ?? 170;
  const noseGap = 1.2;
  const ctrl = [];
  const tmp = { position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } } };
  const D = 2 * hw + noseGap + 7; // outward travel over the taper
  const att = [];
  if (o.from) {
    const { road, s, dir } = o.from;
    const Wp = road.halfWidth;
    for (let q = 0; q <= taper + 0.01; q += 5) {
      const t = q / taper;
      const lat = Wp - hw + D * t * t;
      road.path.poseAt(s + dir * q, dir * lat, tmp);
      ctrl.push([tmp.position.x, tmp.position.y, tmp.position.z]);
    }
    att.push({ at: 'start', road, s, dir, Wp, tn: Math.sqrt((2 * hw + noseGap) / D) * taper });
  }
  for (const c of o.mid || []) ctrl.push(c);
  if (o.to) {
    const { road, s, dir } = o.to;
    const Wp = road.halfWidth;
    for (let q = taper; q >= -0.01; q -= 5) {
      const t = Math.max(0, q) / taper;
      const lat = Wp - hw + D * t * t;
      road.path.poseAt(s - dir * Math.max(0, q), dir * lat, tmp);
      ctrl.push([tmp.position.x, tmp.position.y, tmp.position.z]);
    }
    att.push({ at: 'end', road, s, dir, Wp, tn: Math.sqrt((2 * hw + noseGap) / D) * taper });
  }
  const path = new RoadPath(ctrl, { closed: false, step: 2 });
  const ramp = new Road(path, {
    id: o.id, name: o.name, lanes: 1, laneWidth: lw, shoulderOut: sh, oneWay: true, traffic: false,
    speedLimit: o.speedLimit ?? 22, kind: o.kind ?? KIND.ELEVATED, barL: o.barrier ?? BAR.JERSEY, barR: o.barrier ?? BAR.JERSEY, style: o.style,
  });
  ramp.attachments = att;
  ramp.endCaps.start = !o.from;
  ramp.endCaps.end = !o.to;
  for (const a of att) attach(ramp, a, hw);
  return ramp;
}

function attach(ramp, a, hw) {
  const rp = ramp.path, parent = a.road, pp = parent.path;
  const dir = a.dir, Wp = a.Wp;
  const start = a.at === 'start';
  const NOSE_GAP = 1.2;
  // walk from the attached end: snap heights + full-resolution mesh until the inner edge clears the parent
  const pr = {};
  let iNose = -1, sNoseP = a.s, sEdgeP = a.s;
  const first = start ? 0 : rp.count - 1, stop = start ? rp.count : -1, step = start ? 1 : -1;
  for (let i = first; i !== stop; i += step) {
    const hint = start ? a.s + dir * (i * rp.ds) : a.s - dir * ((rp.count - 1 - i) * rp.ds);
    pp.project(rp.x[i], rp.z[i], hint, 40, pr);
    if (i === first) sEdgeP = pr.s;
    ramp.snapHint[i] = pr.s;
    ramp.breaks[i] = 1;
    ramp.breaks[i + 1] = 1;
    if (Math.abs(pr.lateral) - hw - Wp >= NOSE_GAP) { iNose = i; sNoseP = pr.s; break; }
  }
  if (iNose < 0) iNose = start ? rp.count - 1 : 0;
  const lo = Math.min(first, iNose), hi = Math.max(first, iNose);
  if (!ramp._snapParents) ramp._snapParents = [];
  ramp._snapParents.push({ parent, from: lo, to: hi });
  ramp._y = rampY;
  // parent barrier gap on the ramp side, between the ramp's edge contact and the nose
  const side = dir > 0 ? 'R' : 'L';
  const sA = start ? sEdgeP : sNoseP, sB = start ? sNoseP : sEdgeP; // in travel order
  if (dir > 0) parent.setBarrier(side, sA, sB, BAR.NONE); else parent.setBarrier(side, sB, sA, BAR.NONE);
  // ramp inner (left) barrier only beyond the nose
  for (let i = lo; i < hi; i++) ramp.barL[i] = BAR.NONE;
  if (!start) ramp.barL[hi] = BAR.NONE;
  // gore fill + nose cushion, added after the deck build
  ramp.extra.push((ctx) => {
    const { chunks, surface, colliders } = ctx;
    const [u0, u1] = regionU(REGION.GORE);
    const tmp = {};
    let prevQ = null, prevR = null, prevS = 0;
    for (let i = lo; i <= hi; i++) {
      const Q = ramp._pt(i, -hw);
      pp.project(Q[0], Q[2], ramp.snapHint[i], 40, tmp);
      if (Math.abs(tmp.lateral) < Wp - 0.6) { prevQ = null; continue; }
      const R = [0, 0, 0];
      pp.poseAt(tmp.s, dir * (Wp - 0.6), { position: { set(x, y, z) { R[0] = x; R[1] = y; R[2] = z; } } });
      R[1] = tmp.y;
      if (prevQ) {
        const g = chunks.at('deck', Q[0], Q[2]);
        const v0 = prevS / ROAD_V_PERIOD, v1 = (i * rp.ds) / ROAD_V_PERIOD;
        const A = prevR, B = prevQ, C = Q, Dd = R;
        g.quad(A, B, C, Dd, ramp.style.deckTint, [u0, v0, u1, v0, u1, v1, u0, v1]);
        surface.addTri(A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2], SURF.concrete);
        surface.addTri(A[0], A[1], A[2], C[0], C[1], C[2], Dd[0], Dd[1], Dd[2], SURF.concrete);
      }
      prevQ = Q; prevR = R; prevS = i * rp.ds;
    }
    // nose: crash cushion between the parent barrier end and the ramp inner barrier start
    const Qn = ramp._pt(iNose, -(hw - 0.3));
    const Pn = {}; pp.project(Qn[0], Qn[2], sNoseP, 40, Pn);
    const Rn = [0, 0, 0];
    pp.poseAt(Pn.s, dir * (Wp - 0.3), { position: { set(x, y, z) { Rn[0] = x; Rn[1] = y; Rn[2] = z; } } });
    const mx = (Qn[0] + Rn[0]) / 2, mz = (Qn[2] + Rn[2]) / 2, my = Qn[1];
    const len = Math.hypot(Qn[0] - Rn[0], Qn[2] - Rn[2]) + 0.6;
    const yaw = Math.atan2(Qn[0] - Rn[0], Qn[2] - Rn[2]);
    const g = chunks.at('static', mx, mz);
    g.box(mx, my + 0.5, mz, 0.9, 1.0, len, yaw, ramp.style.cushion);
    g.box(mx, my + 1.02, mz, 0.92, 0.06, len, yaw, 0x222222);
    colliders.addSegment(Rn[0], Rn[2], Qn[0], Qn[2], 0.45, my - 2, my + 3.5);
  });
}

// ramp vertex height: snapped to whichever parent covers this sample
function rampY(k, x, z) {
  const h = this.snapHint[k];
  if (h === h && this._snapParents) {
    for (const sp of this._snapParents) if (k >= sp.from && k <= sp.to) return sp.parent.path.project(x, z, h, 24, _proj).y;
  }
  return this.path.y[k];
}

/** Pose where a ramp's diverge taper ends (atEnd=false) or its merge taper starts (atEnd=true). */
export function rampTaperPose(road, s, dir, { taper = 170, laneWidth = 4.0, shoulder = 1.4 } = {}, atEnd = false) {
  const hw = laneWidth / 2 + shoulder, D = 2 * hw + 1.2 + 7;
  const lat = road.halfWidth - hw + D;
  const q = atEnd ? s - dir * taper : s + dir * taper;
  const o = { position: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, tangent: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } } };
  road.path.poseAt(q, dir * lat, o);
  const h = Math.hypot(o.tangent.x, o.tangent.z) || 1;
  // the taper itself still drifts outward at its end: include that in the tangent (d lat / d s = 2D/taper)
  const slope = (2 * D) / taper;
  const rx = -o.tangent.z / h, rz = o.tangent.x / h;
  let tx = (o.tangent.x / h) * dir + rx * dir * slope * (atEnd ? -1 : 1) * 1, tz = (o.tangent.z / h) * dir + rz * dir * slope * (atEnd ? -1 : 1);
  // right of travel = dir*right; outward drift is toward dir*right on diverge, away (inward) on merge
  const l = Math.hypot(tx, tz);
  tx /= l; tz /= l;
  return { p: [o.position.x, o.position.y, o.position.z], t: [tx, tz] };
}
