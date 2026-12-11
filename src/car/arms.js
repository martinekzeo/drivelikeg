// Driver's arms for the cockpit view: both hands on the octagonal rim (left ~10:30, right ~1:30 – the
// octagon's flats), faceted hands with wrapped fingers + thumb, skin forearm, knit cuff, sleeve.
// ONE SkinnedMesh (rigid weights, 6 bones) → 1 draw call. Rigid parts have fixed lengths (no stretching):
// the elbow comes from 2-bone IK towards a shoulder that is out of view (the shoulder slides forward
// when the driver has to reach, like leaning in).
// Hands follow the rim; past a per-hand limit a hand lets go, lifts towards the driver and re-grips on
// a flat that is clear of the spokes (hand-over-hand). Near centre the hands drift back to rest.
import * as THREE from 'three';
import { FlatBuilder, prism, bar, cyl, ngon, chamferRect, add3 } from './geomKit.js';
import { lin, WHEEL_FLAT } from './interior.js';

const LF = 0.28, LU = 0.33;                 // wrist→elbow, elbow→shoulder
const HC = [0.018, 0, 0.036];               // hand slab centre (hand local: x radial out, y CCW tangent, z to the driver)
const HN = [0.85, 0, 0.53], HL = [-0.53, 0, 0.85];
const WRIST = add3(HC, HL, 0.06);           // forearm starts here (hand local, right hand)
const TWO_PI = Math.PI * 2, Q = Math.PI / 4;

let geoCache = null;
function partGeometry(build, scale = 1) { const fb = new FlatBuilder(); build(fb); const g = fb.build(['trim']).geometry; if (scale !== 1) g.scale(scale, scale, scale); return g; }
const HAND_SCALE = 0.9;

function handGeo(s) {
  const skin = lin('#efc29e'), skinD = lin('#dfa882'), nail = lin('#f4d2b6');
  return partGeometry((fb) => {
    const Y = (p) => [p[0], p[1] * s, p[2]];
    // back of the hand / palm slab
    prism(fb, 'trim', { o: HC, u: HL, v: HN, w: [0, s, 0] }, chamferRect(0.04, 0.015, 0.008), -0.043, 0.043, { col: skin });
    // knuckle ridge
    prism(fb, 'trim', { o: add3(HC, HL, -0.032), u: HL, v: HN, w: [0, s, 0] }, chamferRect(0.012, 0.016, 0.006), -0.042, 0.042, { col: skinD });
    // four fingers wrapped around the rim (index at +y … little finger at -y)
    const r = 0.031;
    for (let k = 0; k < 4; k++) {
      const y = 0.0305 - k * 0.0203;
      const end = k === 3 ? -118 : -135;
      const ph = [42, -15, -75, end].map((d) => (d * Math.PI) / 180);
      const pts = ph.map((a) => [Math.cos(a) * r, y, Math.sin(a) * r]);
      for (let i = 0; i < 3; i++) {
        const a = pts[i], b = pts[i + 1];
        const d = [b[0] - a[0], 0, b[2] - a[2]], l = Math.hypot(d[0], d[2]);
        const a2 = add3(a, d, -0.004 / l), b2 = add3(b, d, (i === 2 ? 0.002 : 0.004) / l);
        bar(fb, 'trim', Y(a2), Y(b2), i === 2 ? 0.017 : 0.02, k === 3 ? 0.016 : 0.0185, { up: [0, 1, 0], col: i === 2 ? nail : skin, ch: 0.004 });
      }
    }
    // thumb along the inner side of the rim, pointing up the rim
    const t0 = [0.004, 0.024, 0.046], t1 = [-0.02, 0.04, 0.032], t2 = [-0.027, 0.062, 0.012];
    bar(fb, 'trim', Y(t0), Y(t1), 0.022, 0.024, { up: [0, 1, 0], col: skinD, ch: 0.005 });
    bar(fb, 'trim', Y(add3(t1, [0.004, -0.006, 0.006])), Y(t2), 0.019, 0.02, { up: [0, 1, 0], col: skin, ch: 0.004 });
    // wrist
    cyl(fb, 'trim', add3(HC, HL, 0.05), HL, 0.026, 0.04, 8, { col: skinD, rb: 0.022 });
  }, HAND_SCALE);
}

function foreGeo() {
  const skin = lin('#e8b893'), cuff = lin('#2b2c33'), sleeve = lin('#e0712f'), stripe = lin('#f1e8d6');
  return partGeometry((fb) => {
    const ax = { o: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] };
    prism(fb, 'trim', ax, ngon(8, 0.023, Math.PI / 8), -0.015, 0.05, { top: 1.15, col: skin, caps: 'none' });
    prism(fb, 'trim', ax, ngon(8, 0.035, Math.PI / 8), 0.035, 0.08, { top: 1.06, col: cuff });
    prism(fb, 'trim', ax, ngon(8, 0.041, Math.PI / 8), 0.08, LF + 0.05, { top: 1.2, col: sleeve });
    prism(fb, 'trim', ax, ngon(8, 0.0432, Math.PI / 8), 0.1, 0.113, { top: 1.01, col: stripe, caps: 'none' });
  });
}

function upperGeo() {
  const sleeve = lin('#d4682b');
  return partGeometry((fb) => {
    prism(fb, 'trim', { o: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }, ngon(8, 0.054, Math.PI / 8), -0.045, LU, { top: 1.12, col: sleeve });
  });
}

/** Merged skinned geometry; bones: 0 R hand, 1 R fore, 2 R upper, 3 L hand, 4 L fore, 5 L upper. */
function armGeometry() {
  if (geoCache) return geoCache;
  const parts = [handGeo(1), foreGeo(), upperGeo(), handGeo(-1), foreGeo(), upperGeo()];
  let n = 0;
  for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), col = new Float32Array(n * 3);
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  let o = 0;
  parts.forEach((g, bone) => {
    const c = g.attributes.position.count;
    pos.set(g.attributes.position.array, o * 3);
    nrm.set(g.attributes.normal.array, o * 3);
    col.set(g.attributes.color.array, o * 3);
    for (let i = 0; i < c; i++) { si[(o + i) * 4] = bone; sw[(o + i) * 4] = 1; }
    o += c;
    g.dispose();
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  geo.computeBoundingSphere();
  geoCache = geo;
  return geo;
}

const wrap = (a) => { a %= TWO_PI; return a < 0 ? a + TWO_PI : a; };
const wrapPi = (a) => { a = wrap(a + Math.PI) - Math.PI; return a; };
const SPOKES = [0, Math.PI, Math.PI * 1.5];
const nearSpoke = (g) => { const w = wrap(g); for (const s of SPOKES) if (Math.abs(wrapPi(w - s)) < 0.3) return true; return false; };
const ease = (t) => t * t * (3 - 2 * t);

const _w = new THREE.Vector3(), _s = new THREE.Vector3(), _d = new THREE.Vector3(), _e = new THREE.Vector3();
const _perp = new THREE.Vector3(), _tmp = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);

export class ArmRig {
  /**
   * group: interior group (ground/body space), pivot: steering-wheel pivot (child of group, tilted, NOT spinning),
   * eye: [x,y,z] driver eye in group space, material: cabin material (vertex colours, flat shaded).
   */
  constructor(group, pivot, eye, material) {
    pivot.updateMatrix();
    this.pivot = pivot;
    this.bones = [];
    for (let i = 0; i < 6; i++) {
      const b = new THREE.Bone();
      (i % 3 === 0 ? pivot : group).add(b);
      this.bones.push(b);
    }
    this.mesh = new THREE.SkinnedMesh(armGeometry(), material);
    this.mesh.bind(new THREE.Skeleton(this.bones, this.bones.map(() => new THREE.Matrix4())), new THREE.Matrix4());
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    group.add(this.mesh);
    const E = new THREE.Vector3().fromArray(eye);
    // per hand: s side, g0 rest flat (wheel-local), lo/hi limits (world angle in the pivot frame)
    this.hands = [1, -1].map((s) => {
      const right = s > 0;
      return {
        s, g0: right ? Q : 3 * Q, lo: right ? -1.05 : Math.PI - 2.62, hi: right ? 2.62 : Math.PI + 1.05,
        g: right ? Q : 3 * Q, fly: false, t: 0, from: 0, world: 0, lift: 0,
        shoulder: E.clone().add(new THREE.Vector3(0.23 * s, -0.24, 0.1)),
        pole: new THREE.Vector3(1.0 * s, -0.75, 0.1).normalize(),
        hand: this.bones[right ? 0 : 3], fore: this.bones[right ? 1 : 4], upper: this.bones[right ? 2 : 5],
      };
    });
    this.update(0, 0);
  }

  /** Pick a re-grip flat for hand h at wheel rotation r (world target near rest, clear of spokes, inside limits). */
  _target(h, r, other) {
    const want = h.g0 - r;
    const base = Math.round(want / Q) * Q;
    let best = base, bestD = Infinity;
    for (const k of [0, 1, -1, 2, -2]) {
      const g = base + k * Q;
      const w = g + r;
      if (nearSpoke(g) || w < h.lo + 0.25 || w > h.hi - 0.25) continue;
      // stay on the own half of the wheel, keep a hand's width (+) away from the other hand
      let d = Math.abs(w - h.g0);
      if (h.s * (w - Math.PI / 2) > 0.05) d += 2;
      if (Math.abs(wrapPi(w - other.world)) < 1.2) d += 3;
      if (d < bestD) { bestD = d; best = g; }
    }
    return best;
  }

  /** wheelRot = steering wheel rotation about its axis (spin.rotation.z). */
  update(dt, r) {
    const hands = this.hands;
    for (let i = 0; i < 2; i++) {
      const h = hands[i], other = hands[1 - i];
      if (!h.fly) {
        h.world = h.g + r;
        const out = h.world > h.hi || h.world < h.lo;
        const relax = Math.abs(r) < 0.25 && Math.abs(wrapPi(h.g - h.g0)) > 0.1 && !other.fly;
        if (out || relax) { h.fly = true; h.t = 0; h.from = Math.min(h.hi, Math.max(h.lo, h.world)); }
      }
      if (h.fly) {
        h.t = Math.min(1, h.t + dt / 0.22);
        const g = this._target(h, r, other);
        const to = g + r;
        h.world = h.from + (to - h.from) * ease(h.t);
        h.lift = Math.sin(Math.PI * h.t);
        if (h.t >= 1 || dt === 0) { h.fly = false; h.g = g; h.world = to; h.lift = 0; }
      }
      this._pose(h);
    }
  }

  _pose(h) {
    const a = h.world, s = h.s;
    const rad = WHEEL_FLAT + 0.018 * h.lift, lz = 0.07 * h.lift;
    const c = Math.cos(a), sn = Math.sin(a);
    h.hand.position.set(c * rad, sn * rad, lz);
    h.hand.quaternion.setFromAxisAngle(Z, a);
    // wrist in pivot space → group space
    const wx = WRIST[0] * HAND_SCALE, wy = WRIST[1] * s * HAND_SCALE, wz = WRIST[2] * HAND_SCALE;
    _w.set(c * rad + c * wx - sn * wy, sn * rad + sn * wx + c * wy, lz + wz).applyMatrix4(this.pivot.matrix);
    // 2-bone IK (fixed lengths), shoulder slides towards the wrist when out of reach
    _s.copy(h.shoulder);
    _d.subVectors(_s, _w);
    let dist = _d.length();
    _d.divideScalar(dist);
    const maxL = (LF + LU) * 0.985;
    if (dist > maxL) dist = maxL;
    const aa = (LF * LF - LU * LU + dist * dist) / (2 * dist);
    const hh = Math.sqrt(Math.max(0, LF * LF - aa * aa));
    _perp.copy(h.pole).addScaledVector(_d, -h.pole.dot(_d)).normalize();
    _e.copy(_w).addScaledVector(_d, aa).addScaledVector(_perp, hh);
    _s.copy(_w).addScaledVector(_d, dist);
    h.fore.position.copy(_w);
    h.fore.quaternion.setFromUnitVectors(Z, _tmp.subVectors(_e, _w).normalize());
    h.upper.position.copy(_e);
    h.upper.quaternion.setFromUnitVectors(Z, _tmp.subVectors(_s, _e).normalize());
  }
}
