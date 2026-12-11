// Low-poly cockpit interior (only built for the car whose cockpit camera is used). Ground space like the body.
//
// buildInterior(spec, ctx) → cached per car:
//   static   [trim → cabin material, cpaint → matte body colour, lamp → softly glowing displays]
//            roof/pillars (inward copies of the hidden greenhouse), dash with vents/glovebox/accent strip,
//            binnacle + faceted gauge bezels, centre stack, console + gear lever, door cards, seats, visors,
//            rear-view mirror housing, style extras (rally roll cage + trip computer)
//   wheel    octagonal steering wheel (own mesh, spins about its local z)
//   ornament hanging ornament per style (own mesh, pendulum) – null for the rally car (dash trip computer)
// Colours come from a per-style interior theme (THEMES) so every car has a consistent cabin palette.
//
// The interior re-creates every opaque greenhouse panel (roof, pillars, sail panels) as an inward-facing
// copy, because CarView hides the exterior greenhouse in the cockpit view.
import * as THREE from 'three';
import { FlatBuilder, prism, box, bar, cyl, ngon, chamferRect, lerp, lerp3, add3, sub3, cross3, norm3, mirrorX, clamp, LAMP } from './geomKit.js';
import { DIALS, GAUGE_W, GAUGE_H } from './cluster.js';

const _col = new THREE.Color();
/** sRGB hex → linear rgb array (vertex colours are linear). */
export const lin = (hex, k = 1) => { _col.set(hex); return [_col.r * k, _col.g * k, _col.b * k]; };

const FRAME = { pillar: 0.8, roof: 0.92 }; // body-coloured cabin frame (vertex colour × paint)

// ------------------------------------------------------------------ interior themes (sRGB)
// c: cabin colours, gauge: cluster texture colours, needle/lcd: overlay colours, ornament: hanging item
export const THEMES = {
  hatch: { // hot hatch: slate dash, red tartan-ish inserts, red accents
    c: { dash: '#353742', dashTop: '#2b2d36', lower: '#262830', panel: '#3e414c', seat: '#2c2e35', insert: '#a3242d', accent: '#c8323a',
      liner: '#a9a69e', rim: '#24252b', spoke: '#4d505a', bezel: '#4a4d57', metal: '#b9bdc4', display: '#ff8a3c' },
    gauge: { bg: '#15171d', face: '#eeebe2', ink: '#22232a', red: '#d63a2a', glow: '#ff7a48' }, needle: '#ff5a1f', lcd: '#ff8a4a',
    ornament: 'tree', orn: ['#3f9c4d', '#2c7a3a'],
  },
  coupe: { // GT coupe: near-black dash, tan leather, brushed alloy accents, ice-white glow
    c: { dash: '#26272c', dashTop: '#1f2024', lower: '#1c1d21', panel: '#8c5c38', seat: '#7d5235', insert: '#b4824f', accent: '#aab0b9',
      liner: '#5b5a58', rim: '#1e1f23', spoke: '#8d939c', bezel: '#9aa0a9', metal: '#c3c8cf', display: '#bfe2ff' },
    gauge: { bg: '#0d0e11', face: '#18191e', ink: '#e9edf3', red: '#ff4b3a', glow: '#c4e4ff' }, needle: '#ff6a2a', lcd: '#c4e4ff',
    ornament: 'disc', orn: ['#121316', '#d6a640'],
  },
  muscle: { // muscle: warm brown-black, oxblood seats, chrome, green-glowing cream gauges
    c: { dash: '#2c2523', dashTop: '#231d1b', lower: '#1d1816', panel: '#5a1a18', seat: '#6a1d1a', insert: '#86302a', accent: '#c9ccd1',
      liner: '#3a3431', rim: '#2a211d', spoke: '#c4c8ce', bezel: '#c9ccd1', metal: '#d4d7dc', display: '#8cffb4' },
    gauge: { bg: '#121111', face: '#efe4c4', ink: '#1d1b18', red: '#c8321f', glow: '#8cffb4' }, needle: '#ff4d1a', lcd: '#8cffb4',
    ornament: 'dice', orn: ['#f1ede4', '#c4282a', '#16161a'],
  },
  rally: { // rally: grey functional dash, blue buckets, yellow accents, roll cage, trip computer
    c: { dash: '#3c3f46', dashTop: '#33363c', lower: '#2c2e34', panel: '#474b54', seat: '#24366c', insert: '#2f5cb8', accent: '#f2b632',
      liner: '#5a5d63', rim: '#1f2024', spoke: '#5a5e67', bezel: '#2b2d33', metal: '#9da3ab', display: '#ffb347' },
    gauge: { bg: '#141518', face: '#f3f3ef', ink: '#1c1d22', red: '#e0362a', glow: '#ffb347' }, needle: '#ff6a1a', lcd: '#ffb347',
    ornament: null, orn: [],
  },
  jdm: { // JDM: dark plum-grey, purple inserts, red accents, dark gauges with orange glow, cyan LCD
    c: { dash: '#2b2a32', dashTop: '#24232a', lower: '#1f1e24', panel: '#3b3644', seat: '#27262c', insert: '#5d3d9f', accent: '#d8343c',
      liner: '#4a4850', rim: '#1c1b20', spoke: '#45434d', bezel: '#55525e', metal: '#b5b9c0', display: '#5fe6ff' },
    gauge: { bg: '#101014', face: '#1b1b21', ink: '#f2f0ee', red: '#ff3b3b', glow: '#ff9a4a' }, needle: '#ff3b2f', lcd: '#5fe6ff',
    ornament: 'charm', orn: ['#c8242c', '#e8b84a'],
  },
  super: { // supercar: carbon-dark, alcantara, orange accents, white-glow cluster
    c: { dash: '#202125', dashTop: '#18191c', lower: '#17181b', panel: '#2b2c31', seat: '#232428', insert: '#36373d', accent: '#ff7a1a',
      liner: '#2a2b2f', rim: '#1b1c1f', spoke: '#3a3c42', bezel: '#ff7a1a', metal: '#c0c4ca', display: '#ffb066' },
    gauge: { bg: '#0c0d0f', face: '#15161a', ink: '#f4f4f4', red: '#ff7a1a', glow: '#ffffff' }, needle: '#ff7a1a', lcd: '#ffb066',
    ornament: 'gem', orn: ['#a6eeff', '#6fc9e6'],
  },
};
const themeCache = new Map();
/** Linear-colour theme for a style: { def, dash, dashTop, … } */
export function interiorTheme(style) {
  let t = themeCache.get(style);
  if (!t) {
    const def = THEMES[style] || THEMES.hatch;
    t = { def };
    for (const [k, v] of Object.entries(def.c)) t[k] = lin(v);
    themeCache.set(style, t);
  }
  return t;
}

const scale3 = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const rotX = (p, a) => { const c = Math.cos(a), s = Math.sin(a); return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c]; };

// ------------------------------------------------------------------ steering wheel
export const WHEEL_R = 0.175; // octagon corner radius; flats at k·45° (flat top), spokes at 3, 9 and 6 o'clock
export const WHEEL_FLAT = WHEEL_R * Math.cos(Math.PI / 8);

/** Steering wheel geometry (local: wheel plane = xy, axis +z towards the driver). */
function buildWheel(T, style) {
  const fb = new FlatBuilder();
  const R = WHEEL_R, n = 8;
  const pts = [];
  for (let k = 0; k < n; k++) { const a = Math.PI / 8 + (k / n) * Math.PI * 2; pts.push([Math.cos(a) * R, Math.sin(a) * R, 0]); }
  for (let k = 0; k < n; k++) {
    const p0 = pts[k], p1 = pts[(k + 1) % n];
    const d = norm3(sub3(p1, p0));
    const a0 = add3(p0, d, -0.012), a1 = add3(p1, d, 0.012);
    const mid = lerp3(p0, p1, 0.5);
    bar(fb, 'trim', a0, a1, 0.034, 0.032, { up: norm3(mid), col: T.rim, ch: 0.006 });
  }
  // centre marker at 12 o'clock (accent)
  box(fb, 'trim', 0, WHEEL_FLAT + 0.001, 0.0, 0.026, 0.038, 0.035, { col: T.accent });
  // spokes: 3, 9 and 6 o'clock (dished slightly towards the dash)
  for (const a of [0, Math.PI, -Math.PI / 2]) {
    const p1 = [Math.cos(a) * (WHEEL_FLAT - 0.01), Math.sin(a) * (WHEEL_FLAT - 0.01), -0.012];
    bar(fb, 'trim', [Math.cos(a) * 0.045, Math.sin(a) * 0.045, -0.03], p1, a === -Math.PI / 2 ? 0.04 : 0.05, 0.016, { up: [0, 0, 1], col: T.spoke, ch: 0.004 });
  }
  // hub: octagonal boss + flat pad + badge
  prism(fb, 'trim', { o: [0, 0, -0.06], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }, ngon(8, 0.064, Math.PI / 8), 0, 0.045, { top: 0.86, col: T.lower });
  prism(fb, 'trim', { o: [0, 0, -0.016], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }, ngon(8, 0.05, Math.PI / 8), 0, 0.006, { col: scale3(T.lower, 1.25), caps: 'top' });
  prism(fb, 'trim', { o: [0, 0, -0.01], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }, ngon(6, 0.016, 0), 0, 0.004, { col: style === 'muscle' ? T.metal : T.accent, caps: 'top' });
  return fb.build(['trim']);
}

// ------------------------------------------------------------------ hanging ornaments (origin = hang point)
function buildOrnament(def) {
  const type = def.ornament;
  if (!type) return null;
  const fb = new FlatBuilder();
  const o = def.orn.map((h) => lin(h));
  const cord = [0.85, 0.85, 0.82];
  const XY = { u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] };
  const plate = (poly, y, th, col) => prism(fb, 'trim', { o: [0, y, 0], ...XY }, poly, -th / 2, th / 2, { col });
  let len = 0.06;
  if (type === 'tree') { // classic pine air freshener: three stacked faceted tiers + trunk
    len = 0.05;
    plate([[-0.004, 0], [0.004, 0], [0.004, 0.012], [-0.004, 0.012]], -len - 0.078, 0.004, o[1]);
    plate([[-0.03, 0], [0.03, 0], [0.012, 0.03], [-0.012, 0.03]], -len - 0.068, 0.004, o[0]);
    plate([[-0.024, 0], [0.024, 0], [0.009, 0.026], [-0.009, 0.026]], -len - 0.044, 0.0042, o[0]);
    plate([[-0.017, 0], [0.017, 0], [0, 0.03], [0, 0.03]], -len - 0.022, 0.0044, o[0]);
  } else if (type === 'disc') { // medallion: black octagon with a gold inner ring
    len = 0.055;
    prism(fb, 'trim', { o: [0, -len - 0.03, 0], ...XY }, ngon(8, 0.03, Math.PI / 8), -0.002, 0.002, { col: o[0] });
    for (const s of [1, -1]) prism(fb, 'trim', { o: [0, -len - 0.03, 0], ...XY }, ngon(8, 0.019, Math.PI / 8), s * 0.002, s * 0.0028, { col: o[1] });
  } else if (type === 'dice') { // fuzzy dice: two chamfered cubes on separate cords
    len = 0.05;
    const die = (x, y, rz, body, pip) => {
      const c = [x, y, 0];
      const f = { o: c, u: [Math.cos(rz), Math.sin(rz), 0], v: [-Math.sin(rz), Math.cos(rz), 0], w: [0, 0, 1] };
      prism(fb, 'trim', f, chamferRect(0.015, 0.015, 0.005), -0.015, 0.015, { col: body });
      for (const s of [1, -1]) for (const [px, py] of [[-0.007, 0.007], [0, 0], [0.007, -0.007]]) {
        const pc = add3(add3(c, f.u, px), f.v, py);
        prism(fb, 'trim', { o: pc, u: f.u, v: f.v, w: [0, 0, s] }, ngon(4, 0.0026, Math.PI / 4), 0.0148, 0.0158, { col: pip, caps: 'top' });
      }
    };
    bar(fb, 'trim', [0, 0, 0], [-0.018, -len - 0.002, 0], 0.0025, 0.0025, { col: cord });
    bar(fb, 'trim', [0, 0, 0], [0.02, -len - 0.022, 0], 0.0025, 0.0025, { col: cord });
    die(-0.018, -len - 0.018, 0.3, o[0], o[2]);
    die(0.02, -len - 0.038, -0.25, o[1], o[0]);
    return { ...fb.build(['trim']), len };
  } else if (type === 'charm') { // omamori-style charm: flat pouch, gold band, knot and tassel
    len = 0.05;
    plate(chamferRect(0.016, 0.024, 0.006), -len - 0.03, 0.008, o[0]);
    for (const s of [1, -1]) prism(fb, 'trim', { o: [0, -len - 0.022, 0], ...XY }, chamferRect(0.0165, 0.004, 0), s * 0.0041, s * 0.0046, { col: o[1] });
    cyl(fb, 'trim', [0, -len - 0.004, 0], [0, 1, 0], 0.005, 0.008, 6, { col: o[1] });
    prism(fb, 'trim', { o: [0, -len - 0.054, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, -1, 0] }, ngon(5, 0.005), 0, 0.03, { top: 1.8, col: o[1] });
  } else if (type === 'gem') { // faceted crystal: two hexagonal pyramids
    len = 0.06;
    const c = -len - 0.026;
    prism(fb, 'trim', { o: [0, c, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] }, ngon(6, 0.018), 0, 0.018, { top: 0.02, col: o[0], caps: 'none' });
    prism(fb, 'trim', { o: [0, c, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, -1, 0] }, ngon(6, 0.018), 0, 0.03, { top: 0.02, col: o[1], caps: 'none' });
  }
  bar(fb, 'trim', [0, 0, 0], [0, -len - 0.002, 0], 0.0025, 0.0025, { col: cord });
  return { ...fb.build(['trim']), len };
}

const cache = new Map();
/**
 * Build (cached) interior for a car. ctx = body ctx from carShapes.
 * Returns { static, wheel, ornament, wheelPos, wheelTilt, eye, gauge: {pos, w, h, tilt}, rearMirror, hang, theme, tris }
 */
export function buildInterior(spec, ctx, quality = 'medium') {
  const key = `${spec.id}|${spec.style}|${spec.dims.length}|${spec.dims.width}|${quality}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const T = interiorTheme(spec.style);
  const style = spec.style;
  const fb = new FlatBuilder();
  const { gh, zA, zD } = ctx;
  const hw = ctx.hw;
  const zA2 = gh[1].z;
  const eyeX = -clamp(0.44 * hw, 0.35, 0.42);
  const eyeZ = zA2 + (style === 'super' ? 0.5 : 0.48);
  const Gz = ctx.ghAt(eyeZ);
  const roofY = Gz[3][1];
  const pe = ctx.prof(eyeZ);
  const belt = pe[5][1];
  const floorY = Math.max(pe[0][1], 0.16) + 0.08;
  const eyeY = Math.max(roofY - 0.2, belt + 0.19);
  const eye = [eyeX, eyeY, eyeZ];
  const innerW = (z) => ctx.prof(z)[5][0] - 0.012;
  const lamp = LAMP.amber; // interior glow channel (displays)

  // ---- inward copies of every opaque greenhouse panel (roof liner, pillars, sail panels) ----
  for (let i = 0; i < gh.length - 1; i++) {
    const A = gh[i], B = gh[i + 1];
    const keys = [A.side, A.edge, A.top];
    for (let j = 0; j < 3; j++) {
      if (keys[j] === 'glass') continue;
      const k = j === 2 || (j === 1 && keys[2] !== 'glass') ? FRAME.roof : FRAME.pillar;
      for (const sx of [1, -1]) {
        const M = sx > 0 ? (p) => p : mirrorX;
        const q = [A.G[j], A.G[j + 1], B.G[j + 1], B.G[j]].map(M);
        const nOut = norm3(cross3(sub3(q[2], q[0]), sub3(q[3], q[1])));
        const n = sx > 0 ? nOut : [-nOut[0], -nOut[1], -nOut[2]]; // mirrored winding flips the cross product
        const qi = q.map((p) => add3(p, n, -0.014));
        fb.quadN('cpaint', qi[0], qi[1], qi[2], qi[3], [-n[0], -n[1], -n[2]], [k, k, k]);
      }
    }
  }
  // A-pillar trims (thicker, so the windscreen frame reads clearly)
  for (const sx of [1, -1]) {
    const M = sx > 0 ? (p) => p : mirrorX;
    const p0 = M(lerp3(gh[0].G[1], gh[0].G[2], 0.5)), p1 = M(lerp3(gh[1].G[1], gh[1].G[2], 0.5));
    bar(fb, 'cpaint', add3(p0, [-0.015 * sx, 0.0, 0.0]), add3(p1, [-0.015 * sx, -0.025, 0.0]), 0.05, 0.04, { up: [sx, 0, 0], col: [FRAME.pillar, FRAME.pillar, FRAME.pillar], ch: 0.008 });
  }
  // header, sun visors, rear-view mirror housing
  let rearMirror, hang;
  {
    const G = gh[1].G;
    bar(fb, 'cpaint', [-G[1][0], G[1][1] - 0.025, gh[1].z + 0.01], [G[1][0], G[1][1] - 0.025, gh[1].z + 0.01], 0.045, 0.03, { up: [0, 0, 1], col: [FRAME.pillar, FRAME.pillar, FRAME.pillar], ch: 0.008 });
    const my = G[3][1] - 0.085, mz = gh[1].z + 0.075, mx = -0.05; // nudged towards the driver
    bar(fb, 'trim', [0, G[3][1] - 0.02, mz - 0.025], [mx * 0.6, my + 0.02, mz], 0.02, 0.02, { col: T.lower });
    box(fb, 'trim', mx, my, mz - 0.004, 0.19, 0.06, 0.026, { ch: 0.015, col: T.lower });
    fb.quadN('trim', [mx - 0.084, my - 0.022, mz + 0.0095], [mx + 0.084, my - 0.022, mz + 0.0095], [mx + 0.084, my + 0.022, mz + 0.0095], [mx - 0.084, my + 0.022, mz + 0.0095], [0, 0, 1], [0.05, 0.06, 0.08]);
    rearMirror = { pos: [mx, my, mz + 0.011], w: 0.168, h: 0.042 };
    hang = [mx + 0.06, my - 0.032, mz - 0.006];
  }

  // ---- floor ----
  const zFloor0 = zA - 0.25, zFloor1 = zD - 0.05;
  const w0 = innerW(zFloor0 + 0.3), w1 = innerW(zFloor1 - 0.2);
  fb.quadN('trim', [-w0, floorY, zFloor0], [w0, floorY, zFloor0], [w1, floorY, zFloor1], [-w1, floorY, zFloor1], [0, 1, 0], scale3(T.lower, 0.55));

  // ---- door cards: follow the belt ledge between the lower-body stations ----
  const cab = ctx.st.filter((s) => s.z > zA - 0.3 && s.z < zD + 0.01);
  const xCard = (z) => ctx.prof(z)[5][0] - 0.01;
  const yCard = (z) => ctx.prof(z)[5][1] - 0.006;
  for (const sx of [1, -1]) {
    for (let i = 0; i < cab.length - 1; i++) {
      const A = cab[i], B = cab[i + 1];
      const xa = A.p[5][0] - 0.01, xb = B.p[5][0] - 0.01;
      const ya = A.p[5][1] - 0.006, yb = B.p[5][1] - 0.006;
      const cut = Math.min(ya, yb) - 0.09;
      // belt rubber, upper strip (body colour) and lower card
      fb.quadN('trim', [sx * (xa + 0.004), ya - 0.012, A.z], [sx * (xb + 0.004), yb - 0.012, B.z], [sx * (xb - 0.006), yb + 0.004, B.z], [sx * (xa - 0.006), ya + 0.004, A.z], [-sx, 1, 0], T.lower);
      fb.quadN('cpaint', [sx * xa, cut, A.z], [sx * xb, cut, B.z], [sx * xb, yb - 0.012, B.z], [sx * xa, ya - 0.012, A.z], [-sx, 0, 0], [0.62, 0.62, 0.62]);
      fb.quadN('trim', [sx * xa, floorY - 0.02, A.z], [sx * xb, floorY - 0.02, B.z], [sx * xb, cut, B.z], [sx * xa, cut, A.z], [-sx, 0, 0], T.dash);
    }
    // insert panel (theme), handle, speaker, armrest + window switches
    const z0 = Math.max(zA + 0.05, eyeZ - 0.5), z1 = Math.min(eyeZ + 0.3, zD - 0.05);
    const yTop = Math.min(yCard(z0), yCard(z1)) - 0.12, yBot = floorY + 0.24;
    const xi0 = sx * (xCard(z0) - 0.012), xi1 = sx * (xCard(z1) - 0.012);
    fb.quadN('trim', [xi0, yBot, z0], [xi1, yBot, z1], [xi1, yTop, z1], [xi0, yTop, z0], [-sx, 0, 0], T.panel);
    const zs = z0 + 0.12, xs = sx * (xCard(zs) - 0.016);
    prism(fb, 'trim', { o: [xs, floorY + 0.12, zs], u: [0, 0, 1], v: [0, 1, 0], w: [-sx, 0, 0] }, ngon(8, 0.065, Math.PI / 8), 0, 0.006, { col: T.lower });
    prism(fb, 'trim', { o: [xs, floorY + 0.12, zs], u: [0, 0, 1], v: [0, 1, 0], w: [-sx, 0, 0] }, ngon(8, 0.02, Math.PI / 8), 0, 0.012, { col: T.bezel });
    const zh = eyeZ - 0.34;
    box(fb, 'trim', sx * (xCard(zh) - 0.022), yTop - 0.035, zh, 0.014, 0.022, 0.09, { ch: 0.005, col: T.metal });
    const za = eyeZ - 0.22, zb = eyeZ + 0.24;
    const xi = innerW(eyeZ);
    box(fb, 'trim', sx * (xi - 0.045), belt - 0.2, (za + zb) / 2, 0.09, 0.05, zb - za, { ch: 0.018, col: T.seat });
    box(fb, 'trim', sx * (xi - 0.045), belt - 0.172, za + 0.08, 0.05, 0.008, 0.07, { col: T.lower });
  }

  // ---- dashboard ----
  const zBack = eyeZ - 0.66;
  const cowl = ctx.prof(zA)[6][1];
  const dashTop = Math.min(Math.max(belt + 0.02, cowl), eyeY - 0.26);
  const dw = innerW(zBack) + 0.005;
  const P3 = [zBack + 0.05, dashTop - 0.08], P4 = [zBack + 0.03, floorY + 0.3];
  prism(fb, 'trim', { o: [0, 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
    [[zA - 0.12, cowl - 0.03], [zA + 0.06, cowl + 0.012], [zBack, dashTop], P3, P4, [zA - 0.12, floorY + 0.2]],
    -dw, dw, { col: T.dash });
  // dash top skin (darker, anti-glare) + defroster slot
  const topAt = (t) => [lerp(zA + 0.06, zBack, t), lerp(cowl + 0.012, dashTop, t) + 0.003];
  {
    const a = topAt(0.02), b = topAt(0.98);
    fb.quadN('trim', [-dw + 0.01, a[1], a[0]], [dw - 0.01, a[1], a[0]], [dw - 0.01, b[1], b[0]], [-dw + 0.01, b[1], b[0]], [0, 1, 0], T.dashTop);
    const c = topAt(0.12), d = topAt(0.2);
    fb.quadN('trim', [-dw * 0.6, c[1] + 0.001, c[0]], [dw * 0.6, c[1] + 0.001, c[0]], [dw * 0.6, d[1] + 0.001, d[0]], [-dw * 0.6, d[1] + 0.001, d[0]], [0, 1, 0], scale3(T.lower, 0.4));
  }
  // driver-facing face of the dash: z at height y (lower back face P3→P4)
  const faceZ = (y) => lerp(P3[0], P4[0], clamp((P3[1] - y) / (P3[1] - P4[1]), 0, 1)) + 0.004;
  const faceQuad = (x0, x1, y0, y1, col, key = 'trim', lampCh, dz = 0) => {
    const za = faceZ(y0) + dz, zb = faceZ(y1) + dz;
    fb.quadN(key, [x0, y0, za], [x1, y0, za], [x1, y1, zb], [x0, y1, zb], [0, 0.2, 1], col, lampCh);
  };
  const gw = 0.34; // binnacle width
  // accent strip across the dash face (broken by the binnacle and the centre stack)
  for (const [x0, x1] of [[-dw + 0.03, eyeX - gw / 2 - 0.03], [0.17, dw - 0.03]]) if (x1 - x0 > 0.04) faceQuad(x0, x1, dashTop - 0.105, dashTop - 0.093, T.accent);
  // round outer vents near the doors + glovebox
  const vent = (x, y, r) => {
    const z = faceZ(y);
    const f = { o: [x, y, z], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] };
    prism(fb, 'trim', f, ngon(8, r, Math.PI / 8), 0, 0.012, { col: T.bezel });
    prism(fb, 'trim', f, ngon(8, r * 0.76, Math.PI / 8), 0.0122, 0.0126, { col: [0.012, 0.012, 0.014], caps: 'top' });
    for (const dy of [-r * 0.3, r * 0.3]) box(fb, 'trim', x, y + dy, z + 0.014, r * 1.45, 0.006, 0.006, { col: T.bezel });
  };
  for (const sx of [-1, 1]) vent(sx * (dw - 0.1), dashTop - 0.16, 0.042);
  faceQuad(0.2, dw - 0.17, floorY + 0.34, dashTop - 0.135, scale3(T.dash, 1.12), 'trim', undefined, 0.002);
  box(fb, 'trim', (0.2 + dw - 0.17) / 2, dashTop - 0.152, faceZ(dashTop - 0.152) + 0.008, 0.08, 0.012, 0.012, { col: T.metal });
  // binnacle hood over the gauges
  prism(fb, 'trim', { o: [eyeX, 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
    [[zBack - 0.16, dashTop + 0.11], [zBack + 0.03, dashTop + 0.125], [zBack + 0.05, dashTop + 0.14], [zBack - 0.13, dashTop + 0.155]],
    -gw / 2 - 0.02, gw / 2 + 0.02, { col: T.dashTop });
  for (const s of [-1, 1]) {
    prism(fb, 'trim', { o: [eyeX + s * (gw / 2 + 0.01), 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
      [[zBack - 0.16, dashTop - 0.01], [zBack + 0.03, dashTop - 0.01], [zBack + 0.05, dashTop + 0.125], [zBack - 0.16, dashTop + 0.11]], -0.012, 0.012, { col: T.dash });
  }
  // back plate behind the dials
  prism(fb, 'trim', { o: [eyeX, 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
    [[zBack - 0.1, dashTop - 0.01], [zBack - 0.06, dashTop - 0.01], [zBack - 0.06, dashTop + 0.12], [zBack - 0.1, dashTop + 0.12]], -gw / 2, gw / 2, { col: lin(T.def.gauge.bg) });
  // faceted bezel rings around the dials (gauge-local → body)
  const gauge = { pos: [eyeX, dashTop + 0.058, zBack - 0.045], w: GAUGE_W, h: GAUGE_H, tilt: 0.3 };
  {
    const GM = (p) => add3(gauge.pos, rotX(p, -gauge.tilt));
    const nG = rotX([0, 0, 1], -gauge.tilt);
    for (const [cx, cy, r] of DIALS) {
      const x = (cx / 512 - 0.5) * GAUGE_W, y = (0.5 - cy / 192) * GAUGE_H, rr = (r / 192) * GAUGE_H * 1.03;
      const n = 10, pts = [];
      for (let k = 0; k < n; k++) { const a = Math.PI / n + (k / n) * Math.PI * 2; pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr, 0.004]); }
      for (let k = 0; k < n; k++) {
        const p0 = pts[k], p1 = pts[(k + 1) % n];
        const d = norm3(sub3(p1, p0));
        bar(fb, 'trim', GM(add3(p0, d, -0.003)), GM(add3(p1, d, 0.003)), 0.0075, 0.011, { up: nG, col: T.bezel });
      }
    }
  }
  // centre stack: vents, radio with glowing display, hazard button, climate knobs
  const zf = zBack + 0.071;
  box(fb, 'trim', 0, dashTop - 0.14, zBack + 0.04, 0.3, 0.2, 0.06, { ch: 0.02, col: T.panel });
  for (const sx of [-1, 1]) {
    const x = sx * 0.068, y = dashTop - 0.072;
    fb.quadN('trim', [x - 0.05, y - 0.02, zf], [x + 0.05, y - 0.02, zf], [x + 0.05, y + 0.02, zf], [x - 0.05, y + 0.02, zf], [0, 0, 1], [0.012, 0.012, 0.014]);
    for (const dy of [-0.008, 0.008]) box(fb, 'trim', x, y + dy, zf + 0.003, 0.1, 0.005, 0.006, { col: T.bezel });
  }
  box(fb, 'trim', 0, dashTop - 0.072, zf + 0.004, 0.026, 0.026, 0.008, { ch: 0.004, col: T.lower });
  prism(fb, 'trim', { o: [0, dashTop - 0.073, zf + 0.008], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }, ngon(3, 0.01, Math.PI / 2), 0, 0.003, { col: [0.75, 0.04, 0.03] });
  fb.quadN('trim', [-0.12, dashTop - 0.16, zf], [0.12, dashTop - 0.16, zf], [0.12, dashTop - 0.1, zf], [-0.12, dashTop - 0.1, zf], [0, 0, 1], [0.015, 0.015, 0.018]);
  fb.quadN('lamp', [-0.055, dashTop - 0.142, zf + 0.002], [0.055, dashTop - 0.142, zf + 0.002], [0.055, dashTop - 0.118, zf + 0.002], [-0.055, dashTop - 0.118, zf + 0.002], [0, 0, 1], T.display, lamp);
  for (const x of [-0.09, 0.09]) box(fb, 'trim', x, dashTop - 0.13, zf + 0.004, 0.02, 0.012, 0.008, { col: T.bezel });
  for (const x of [-0.08, 0, 0.08]) {
    const c = [x, dashTop - 0.2, zf];
    cyl(fb, 'trim', add3(c, [0, 0, 0.012]), [0, 0, 1], 0.022, 0.024, 8, { col: T.lower });
    box(fb, 'trim', x, dashTop - 0.2, zf + 0.026, 0.026, 0.006, 0.005, { col: x === 0 ? T.accent : T.metal });
  }
  // rocker switches left of the binnacle (first one in accent colour)
  for (let k = 0; k < 4; k++) {
    box(fb, 'trim', eyeX - gw / 2 - 0.05 - k * 0.032, dashTop - 0.05, zBack + 0.055, 0.02, 0.032, 0.012, { col: k === 0 ? T.accent : T.lower });
  }

  // ---- centre console + gear lever + handbrake ----
  const zc0 = zBack + 0.05, zc1 = eyeZ + 0.15;
  prism(fb, 'trim', { o: [0, 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
    [[zc0, floorY], [zc1, floorY], [zc1, floorY + 0.22], [zc0 + 0.2, floorY + 0.24], [zc0, dashTop - 0.24]], -0.12, 0.12, { col: T.lower });
  const gz = zc0 + 0.32;
  prism(fb, 'trim', { o: [0, floorY + 0.235, gz], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] }, chamferRect(0.045, 0.05, 0.015), 0, 0.05, { top: 0.4, col: scale3(T.lower, 0.6) });
  bar(fb, 'trim', [0, floorY + 0.26, gz], [0, floorY + 0.36, gz + 0.03], 0.016, 0.016, { col: T.metal });
  cyl(fb, 'trim', [0, floorY + 0.372, gz + 0.034], [0, 1, 0], 0.03, 0.04, 6, { col: T.lower, topCol: T.accent });
  bar(fb, 'trim', [0, floorY + 0.245, gz + 0.2], [0, floorY + 0.3, gz + 0.06 + 0.2], 0.03, 0.025, { col: T.lower });
  for (const dz of [0.1, 0.15]) prism(fb, 'trim', { o: [0, floorY + 0.2415, gz + dz + 0.2], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] }, ngon(8, 0.03, Math.PI / 8), 0, 0.0008, { col: [0.01, 0.01, 0.012], caps: 'top' });

  // ---- seats (bolstered buckets with theme inserts) ----
  const seatX = [eyeX, -eyeX];
  const sy = floorY + 0.14;
  const tall = style === 'rally' || style === 'super';
  for (const x of seatX) {
    const zc = eyeZ + 0.08;
    box(fb, 'trim', x, sy, zc, 0.46, 0.12, 0.5, { ch: 0.03, col: T.seat });
    box(fb, 'trim', x, sy + 0.063, zc + 0.01, 0.22, 0.008, 0.4, { col: T.insert });
    for (const s of [-1, 1]) box(fb, 'trim', x + s * 0.2, sy + 0.055, zc + 0.02, 0.07, 0.06, 0.44, { ch: 0.02, col: T.seat });
    // the driver's own seat back stops at shoulder height (no body is modelled; keeps the look-back view clear)
    const drv = x === eyeX;
    const b0 = [x, sy + 0.04, zc + 0.27], b1 = [x, drv ? eyeY - 0.27 : eyeY - (tall ? 0.0 : 0.08), zc + (drv ? 0.33 : 0.36)];
    bar(fb, 'trim', b0, b1, 0.48, 0.12, { up: [0, 0, -1], col: T.seat, ch: 0.02 });
    bar(fb, 'trim', add3(b0, [0, 0.1, -0.064]), add3(b1, [0, drv ? -0.04 : tall ? -0.2 : -0.08, -0.064]), 0.2, 0.01, { up: [0, 0, -1], col: T.insert });
    for (const s of [-1, 1]) bar(fb, 'trim', add3(b0, [s * 0.22, 0.04, -0.05]), add3(b1, [s * 0.22, drv ? -0.02 : tall ? -0.05 : -0.12, -0.05]), 0.07, 0.1, { up: [0, 0, -1], col: T.seat, ch: 0.015 });
    if (drv) {
      // no headrest
    } else if (tall) {
      // integrated headrest with harness slots
      for (const s of [-1, 1]) box(fb, 'trim', x + s * 0.07, eyeY - 0.07, zc + 0.355, 0.05, 0.03, 0.125, { col: [0.01, 0.01, 0.012] });
    } else {
      for (const s of [-1, 1]) bar(fb, 'trim', [x + s * 0.07, eyeY - 0.09, zc + 0.38], [x + s * 0.07, eyeY - 0.03, zc + 0.385], 0.012, 0.012, { col: T.metal });
      box(fb, 'trim', x, eyeY + 0.03, zc + 0.39, 0.26, 0.15, 0.1, { ch: 0.035, col: T.seat });
    }
  }
  // rear bench or bulkhead
  const zRear = Math.min(eyeZ + 0.95, zD - 0.15);
  if (style === 'super' || style === 'jdm' || style === 'coupe') {
    const zw = Math.min(eyeZ + 0.6, zD - 0.1);
    const wr = innerW(zw);
    const yTop = ctx.ghAt(zw)[3][1] - 0.02;
    fb.quadN('trim', [-wr, floorY - 0.02, zw], [wr, floorY - 0.02, zw], [wr, belt + 0.02, zw], [-wr, belt + 0.02, zw], [0, 0, -1], T.dash);
    if (style === 'super') {
      fb.quadN('trim', [-wr, belt + 0.02, zw], [wr, belt + 0.02, zw], [wr * 0.75, belt + 0.06, zw], [-wr * 0.75, belt + 0.06, zw], [0, 0, -1], T.dash);
      fb.quadN('trim', [-wr * 0.75, yTop - 0.06, zw], [wr * 0.75, yTop - 0.06, zw], [wr * 0.7, yTop, zw], [-wr * 0.7, yTop, zw], [0, 0, -1], T.dash);
    } else {
      box(fb, 'trim', 0, floorY + 0.15, zw - 0.25, wr * 1.6, 0.14, 0.4, { ch: 0.03, col: T.seat });
    }
  } else {
    const wr = innerW(zRear);
    box(fb, 'trim', 0, floorY + 0.15, zRear - 0.15, wr * 1.9, 0.14, 0.45, { ch: 0.03, col: T.seat });
    bar(fb, 'trim', [0, floorY + 0.2, zRear + 0.1], [0, belt + 0.12, zRear + 0.2], wr * 1.9, 0.12, { up: [0, 0, -1], col: T.seat });
  }

  // ---- rally extras: roll cage tubes + trip computer on the co-driver side ----
  if (style === 'rally') {
    const tube = (a, b) => { const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); cyl(fb, 'trim', lerp3(a, b, 0.5), sub3(b, a), 0.019, len, 6, { col: T.metal }); };
    const G0 = gh[0].G, G1 = gh[1].G;
    const zh = Math.min(eyeZ + 0.42, zD - 0.3), Gh = ctx.ghAt(zh);
    for (const sx of [1, -1]) {
      const a = [sx * (G0[1][0] - 0.07), G0[1][1] + 0.05, gh[0].z + 0.12];
      const b = [sx * (G1[1][0] - 0.07), G1[1][1] - 0.06, gh[1].z + 0.06];
      const c = [sx * (Gh[1][0] - 0.07), Gh[1][1] - 0.06, zh];
      tube(a, b); tube(b, c);
      tube(c, [sx * (innerW(zh) - 0.06), floorY + 0.02, zh]);
    }
    tube([-(G1[1][0] - 0.07), G1[1][1] - 0.06, gh[1].z + 0.06], [G1[1][0] - 0.07, G1[1][1] - 0.06, gh[1].z + 0.06]);
    tube([-(Gh[1][0] - 0.07), Gh[1][1] - 0.06, zh], [Gh[1][0] - 0.07, Gh[1][1] - 0.06, zh]);
    tube([-(Gh[1][0] - 0.07), Gh[1][1] - 0.06, zh], [innerW(zh) - 0.06, floorY + 0.1, zh]);
    // trip computer: angled box on the dash top facing the co-driver, amber display
    const t = topAt(0.7);
    const f = { o: [-eyeX, t[1] + 0.03, t[0]], u: [1, 0, 0], v: norm3([0, 1, 0.5]), w: norm3([0, -0.5, 1]) };
    prism(fb, 'trim', f, chamferRect(0.075, 0.03, 0.008), -0.025, 0.025, { col: [0.02, 0.02, 0.024] });
    prism(fb, 'lamp', { ...f, o: add3(f.o, f.w, 0.0255) }, chamferRect(0.055, 0.014, 0), 0, 0.001, { col: T.display, lamp, caps: 'top' });
    for (const dx of [-0.05, 0.05]) box(fb, 'trim', -eyeX + dx, t[1] + 0.005, t[0] + 0.03, 0.012, 0.03, 0.02, { col: T.accent });
  }

  // ---- steering column ----
  const tilt = 0.42;
  const axis = [0, Math.sin(tilt), Math.cos(tilt)];
  const wheelPos = [eyeX, eyeY - 0.42, eyeZ - 0.47];
  prism(fb, 'trim', frameShroud(add3(wheelPos, axis, -0.07), axis), chamferRect(0.045, 0.05, 0.015), 0, -0.26, { col: T.lower, top: 1.2 });
  // indicator / wiper stalks
  for (const s of [-1, 1]) bar(fb, 'trim', add3(wheelPos, axis, -0.1), add3(add3(wheelPos, axis, -0.09), [s * 0.15, -0.015, 0], 1), 0.012, 0.012, { col: T.lower });

  const st = fb.build(['trim', 'cpaint', 'lamp']);
  const out = {
    static: st, wheel: buildWheel(T, style), ornament: buildOrnament(T.def), wheelPos, wheelTilt: tilt, eye,
    gauge, rearMirror, hang, theme: T,
    tris: fb.triangles(),
  };
  cache.set(key, out);
  return out;
}

function frameShroud(o, axis) {
  const w = norm3(axis);
  return { o, u: [1, 0, 0], v: norm3(cross3(w, [1, 0, 0])), w };
}
