// Low-poly cockpit interior (only built for the car whose cockpit camera is used).
// Static mesh (buckets trim / paint), an octagonal 3-spoke steering wheel (own mesh, rotates),
// a gauge cluster (tiny canvas texture) with two needle meshes. Ground space like the body.
//
// The interior also re-creates every opaque greenhouse panel (roof, pillars, sail panels) as an
// inward-facing copy, because CarView hides the exterior greenhouse in the cockpit view.
import * as THREE from 'three';
import { FlatBuilder, prism, box, bar, cyl, ngon, chamferRect, lerp, lerp3, add3, sub3, cross3, norm3, mirrorX, clamp } from './geomKit.js';
import { K } from './carShapes.js';

const cache = new Map();
const FRAME = { pillar: [0.8, 0.8, 0.8], roof: [0.92, 0.92, 0.92] }; // body-coloured cabin frame (paint bucket)
const IN = { dark: [0.03, 0.03, 0.034], mid: [0.055, 0.055, 0.06], liner: [0.2, 0.19, 0.18], seat: [0.04, 0.04, 0.045], floor: [0.02, 0.02, 0.022] };

let gaugeTex = null;
// dial layout on the 512×192 gauge canvas: [cx, cy, r]
export const DIALS = [[118, 104, 76], [300, 98, 88], [452, 112, 50]];
/** Shared gauge-face texture: tacho, speedo and a small fuel dial (cream faces, faceted rims). */
export function getGaugeTexture() {
  if (gaugeTex) return gaugeTex;
  const c = document.createElement('canvas');
  c.width = 512; c.height = 192;
  const g = c.getContext('2d');
  g.fillStyle = '#1b1d26'; g.fillRect(0, 0, 512, 192);
  const dial = ([cx, cy, r], n, labels, red, sweep = 270, start = 225) => {
    g.beginPath();
    for (let k = 0; k < 10; k++) { const a = Math.PI / 10 + (k / 10) * Math.PI * 2; g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); }
    g.closePath();
    g.fillStyle = '#e9e2cf'; g.fill();
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const a = -((start - sweep * t) * Math.PI) / 180;
      const r0 = r * (k % 2 ? 0.8 : 0.7), r1 = r * 0.9;
      g.strokeStyle = red && t > red ? '#d8432b' : '#2b2b30';
      g.lineWidth = k % 2 ? 3 : 5;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.stroke();
      if (!(k % 2) && labels) {
        g.fillStyle = '#2b2b30'; g.font = 'bold 15px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(labels(k / 2), cx + Math.cos(a) * r * 0.52, cy + Math.sin(a) * r * 0.52);
      }
    }
  };
  dial(DIALS[0], 16, (i) => String(i), 0.78);
  dial(DIALS[1], 14, (i) => String(i * 40), 0);
  dial(DIALS[2], 4, null, 0.0, 90, 135);
  g.fillStyle = '#d8432b'; g.font = 'bold 12px Arial'; g.textAlign = 'center';
  g.fillText('x1000', DIALS[0][0], DIALS[0][1] + 44); g.fillText('km/h', DIALS[1][0], DIALS[1][1] + 50);
  g.fillStyle = '#2b2b30'; g.fillText('E', DIALS[2][0] - 26, DIALS[2][1] + 18); g.fillText('F', DIALS[2][0] + 26, DIALS[2][1] + 18);
  gaugeTex = new THREE.CanvasTexture(c);
  gaugeTex.colorSpace = THREE.SRGBColorSpace;
  gaugeTex.anisotropy = 4;
  return gaugeTex;
}

/** Faceted bezel rings around the dials (gauge-local: plane xy, +z towards the driver). */
function buildBezels(w, h) {
  const fb = new FlatBuilder();
  for (const [cx, cy, r] of DIALS) {
    const x = (cx / 512 - 0.5) * w, y = (0.5 - cy / 192) * h, rr = (r / 192) * h * 1.04;
    const n = 10, pts = [];
    for (let k = 0; k < n; k++) { const a = Math.PI / n + (k / n) * Math.PI * 2; pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr, 0.004]); }
    for (let k = 0; k < n; k++) {
      const p0 = pts[k], p1 = pts[(k + 1) % n];
      const d = norm3(sub3(p1, p0));
      bar(fb, 'trim', add3(p0, d, -0.003), add3(p1, d, 0.003), 0.007, 0.01, { up: [0, 0, 1], col: [0.05, 0.05, 0.06] });
    }
  }
  return fb.build(['trim']);
}

/** Right hand (local: x radial out of the rim, y along the rim, z towards the driver) + unit forearm. */
function buildHand() {
  const fb = new FlatBuilder();
  const skin = [0.72, 0.36, 0.22]; // linear (≈ #dba27f)
  // knuckles wrapped over the rim, fingers round the front
  box(fb, 'trim', 0.012, 0, 0.012, 0.055, 0.085, 0.05, { ch: 0.014, col: skin });
  box(fb, 'trim', -0.012, 0.0, -0.022, 0.03, 0.078, 0.026, { ch: 0.008, col: skin });
  // thumb along the rim
  bar(fb, 'trim', [-0.01, -0.03, 0.03], [-0.028, 0.035, 0.018], 0.024, 0.022, { col: skin });
  // wrist
  bar(fb, 'trim', [0.02, -0.005, 0.03], [0.03, -0.02, 0.075], 0.05, 0.045, { col: skin });
  const hand = fb.build(['trim']);
  const fa = new FlatBuilder();
  prism(fa, 'trim', { o: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }, ngon(6, 0.042, Math.PI / 6, 0.038), 0, 1, { col: [0.75, 0.16, 0.025] });
  return { hand, forearm: fa.build(['trim']) };
}

/** Steering wheel geometry (local: wheel plane = xy, axis +z towards the driver). */
function buildWheel() {
  const fb = new FlatBuilder();
  const R = 0.175, n = 8;
  const pts = [];
  for (let k = 0; k < n; k++) { const a = Math.PI / 8 + (k / n) * Math.PI * 2; pts.push([Math.cos(a) * R, Math.sin(a) * R, 0]); }
  for (let k = 0; k < n; k++) {
    const p0 = pts[k], p1 = pts[(k + 1) % n];
    const d = norm3(sub3(p1, p0));
    // grip bars, overlapped at the corners; cross-section 0.034 (radial) × 0.03 (axial)
    const a0 = add3(p0, d, -0.012), a1 = add3(p1, d, 0.012);
    const mid = lerp3(p0, p1, 0.5);
    bar(fb, 'trim', a0, a1, 0.034, 0.032, { up: norm3(mid), col: [0.025, 0.025, 0.028] });
  }
  // small centre marker at 12 o'clock
  box(fb, 'trim', 0, R * Math.cos(Math.PI / 8) + 0.001, 0.0, 0.026, 0.038, 0.036, { col: [0.8, 0.2, 0.03] });
  // spokes: 3, 9 and 6 o'clock
  for (const a of [0, Math.PI, -Math.PI / 2]) {
    const p1 = [Math.cos(a) * (R - 0.012), Math.sin(a) * (R - 0.012), -0.012];
    bar(fb, 'trim', [Math.cos(a) * 0.04, Math.sin(a) * 0.04, -0.02], p1, a === -Math.PI / 2 ? 0.045 : 0.05, 0.016, { up: [0, 0, 1], col: [0.06, 0.06, 0.065] });
  }
  prism(fb, 'trim', { o: [0, 0, -0.05], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }, ngon(8, 0.058, Math.PI / 8), 0, 0.05, { top: 0.82, col: [0.04, 0.04, 0.045] });
  prism(fb, 'trim', { o: [0, 0, 0.0], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }, ngon(6, 0.02, 0), 0, 0.004, { col: K.chrome, caps: 'top' });
  return fb.build(['trim']);
}

function needleGeometry(len) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.004, -0.0035, 0, len, 0, 0, -0.004, 0.0035, 0]), 3));
  g.computeVertexNormals();
  return g;
}

/**
 * Build (cached) interior for a car. ctx = body ctx from carShapes.
 * Returns { static: {geometry, keys}, wheel: {geometry, keys}, wheelPos, wheelTilt, eye, gauge: {pos, quat, w, h}, needle }
 */
export function buildInterior(spec, ctx, quality = 'medium') {
  const key = `${spec.id}|${spec.style}|${spec.dims.length}|${spec.dims.width}|${quality}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const fb = new FlatBuilder();
  const { gh, zA, zD, hw } = ctx;
  const zA2 = gh[1].z;
  const eyeX = -clamp(0.44 * hw, 0.35, 0.42);
  const eyeZ = zA2 + (spec.style === 'super' ? 0.5 : 0.48);
  const Gz = ctx.ghAt(eyeZ);
  const roofY = Gz[3][1];
  const pe = ctx.prof(eyeZ);
  const belt = pe[5][1];
  const floorY = Math.max(pe[0][1], 0.16) + 0.08;
  const eyeY = Math.max(roofY - 0.2, belt + 0.19);
  const eye = [eyeX, eyeY, eyeZ];
  const innerW = (z) => ctx.prof(z)[5][0] - 0.012;
  let rearMirror = null;

  // ---- inward copies of every opaque greenhouse panel (roof liner, pillars, sail panels) ----
  for (let i = 0; i < gh.length - 1; i++) {
    const A = gh[i], B = gh[i + 1];
    const keys = [A.side, A.edge, A.top];
    for (let j = 0; j < 3; j++) {
      if (keys[j] === 'glass') continue;
      const col = j === 2 || (j === 1 && keys[2] !== 'glass') ? FRAME.roof : FRAME.pillar;
      for (const sx of [1, -1]) {
        const M = sx > 0 ? (p) => p : mirrorX;
        const q = [A.G[j], A.G[j + 1], B.G[j + 1], B.G[j]].map(M);
        const nOut = norm3(cross3(sub3(q[2], q[0]), sub3(q[3], q[1])));
        const n = sx > 0 ? nOut : [-nOut[0], -nOut[1], -nOut[2]]; // mirrored winding flips the cross product
        const qi = q.map((p) => add3(p, n, -0.014));
        fb.quadN('paint', qi[0], qi[1], qi[2], qi[3], [-n[0], -n[1], -n[2]], col);
      }
    }
  }
  // A-pillar trims (thicker, so the windscreen frame reads clearly)
  for (const sx of [1, -1]) {
    const M = sx > 0 ? (p) => p : mirrorX;
    const p0 = M(lerp3(gh[0].G[1], gh[0].G[2], 0.5)), p1 = M(lerp3(gh[1].G[1], gh[1].G[2], 0.5));
    bar(fb, 'paint', add3(p0, [-0.015 * sx, 0.0, 0.0]), add3(p1, [-0.015 * sx, -0.025, 0.0]), 0.05, 0.04, { up: [sx, 0, 0], col: FRAME.pillar });
  }
  // header + rear-view mirror
  {
    const G = gh[1].G;
    bar(fb, 'paint', [-G[1][0], G[1][1] - 0.025, gh[1].z + 0.01], [G[1][0], G[1][1] - 0.025, gh[1].z + 0.01], 0.04, 0.03, { up: [0, 0, 1], col: FRAME.pillar });
    const my = G[3][1] - 0.075, mz = gh[1].z + 0.06;
    bar(fb, 'trim', [0, G[3][1] - 0.02, mz - 0.02], [0, my + 0.02, mz], 0.018, 0.018, { col: IN.dark });
    box(fb, 'trim', 0, my, mz, 0.17, 0.046, 0.024, { ch: 0.01, col: IN.dark });
    fb.quadN('trim', [-0.074, my - 0.017, mz + 0.0125], [0.074, my - 0.017, mz + 0.0125], [0.074, my + 0.017, mz + 0.0125], [-0.074, my + 0.017, mz + 0.0125], [0, 0, 1], [0.16, 0.19, 0.24]);
    rearMirror = { pos: [0, my, mz + 0.014], w: 0.148, h: 0.034 };
  }

  // ---- floor ----
  const zFloor0 = zA - 0.25, zFloor1 = zD - 0.05;
  const w0 = innerW(zFloor0 + 0.3), w1 = innerW(zFloor1 - 0.2);
  fb.quadN('trim', [-w0, floorY, zFloor0], [w0, floorY, zFloor0], [w1, floorY, zFloor1], [-w1, floorY, zFloor1], [0, 1, 0], IN.floor);

  // ---- door cards: follow the belt ledge between the lower-body stations ----
  const cab = ctx.st.filter((s) => s.z > zA - 0.3 && s.z < zD + 0.01);
  for (const sx of [1, -1]) {
    for (let i = 0; i < cab.length - 1; i++) {
      const A = cab[i], B = cab[i + 1];
      const xa = A.p[5][0] - 0.01, xb = B.p[5][0] - 0.01;
      const ya = A.p[5][1] - 0.006, yb = B.p[5][1] - 0.006;
      const mid = (ya + yb) / 2;
      const cut = Math.min(ya, yb) - 0.09;
      // upper strip (paint colour) and lower card
      fb.quadN('paint', [sx * xa, cut, A.z], [sx * xb, cut, B.z], [sx * xb, yb, B.z], [sx * xa, ya, A.z], [-sx, 0, 0], K.shade);
      fb.quadN('trim', [sx * xa, floorY - 0.02, A.z], [sx * xb, floorY - 0.02, B.z], [sx * xb, cut, B.z], [sx * xa, cut, A.z], [-sx, 0, 0], IN.dark);
      void mid;
    }
    // armrest
    const za = eyeZ - 0.25, zb = eyeZ + 0.25;
    const xi = innerW(eyeZ);
    box(fb, 'trim', sx * (xi - 0.04), belt - 0.2, (za + zb) / 2, 0.08, 0.05, zb - za, { ch: 0.015, col: IN.mid });
  }

  // ---- dashboard ----
  const zBack = eyeZ - 0.66;
  const cowl = ctx.prof(zA)[6][1];
  const dashTop = Math.min(Math.max(belt + 0.02, cowl), eyeY - 0.26);
  const dw = innerW(zBack) + 0.005;
  prism(fb, 'trim', { o: [0, 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
    [[zA - 0.12, cowl - 0.03], [zA + 0.06, cowl + 0.012], [zBack, dashTop], [zBack + 0.05, dashTop - 0.08], [zBack + 0.03, floorY + 0.3], [zA - 0.12, floorY + 0.2]],
    -dw, dw, { col: IN.dark });
  // dash top slab slightly lighter
  // binnacle hood over the gauges
  const gw = 0.34;
  prism(fb, 'trim', { o: [eyeX, 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
    [[zBack - 0.16, dashTop + 0.11], [zBack + 0.045, dashTop + 0.125], [zBack + 0.045, dashTop + 0.14], [zBack - 0.13, dashTop + 0.15]],
    -gw / 2 - 0.02, gw / 2 + 0.02, { col: IN.mid });
  for (const s of [-1, 1]) {
    prism(fb, 'trim', { o: [eyeX + s * (gw / 2 + 0.01), 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
      [[zBack - 0.16, dashTop - 0.01], [zBack + 0.03, dashTop - 0.01], [zBack + 0.045, dashTop + 0.125], [zBack - 0.16, dashTop + 0.11]], -0.012, 0.012, { col: IN.mid });
  }
  // back plate behind the dials
  prism(fb, 'trim', { o: [eyeX, 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
    [[zBack - 0.1, dashTop - 0.01], [zBack - 0.06, dashTop - 0.01], [zBack - 0.06, dashTop + 0.12], [zBack - 0.1, dashTop + 0.12]], -gw / 2, gw / 2, { col: IN.dark });
  // centre stack with screen-like panel + vents
  box(fb, 'trim', 0, dashTop - 0.14, zBack + 0.04, 0.3, 0.2, 0.06, { ch: 0.02, col: IN.mid });
  // radio: dark slot panel with a small amber display
  const zf = zBack + 0.071;
  fb.quadN('trim', [-0.12, dashTop - 0.135, zf], [0.12, dashTop - 0.135, zf], [0.12, dashTop - 0.075, zf], [-0.12, dashTop - 0.075, zf], [0, 0, 1], [0.025, 0.025, 0.03]);
  fb.quadN('trim', [-0.05, dashTop - 0.115, zf + 0.002], [0.05, dashTop - 0.115, zf + 0.002], [0.05, dashTop - 0.095, zf + 0.002], [-0.05, dashTop - 0.095, zf + 0.002], [0, 0, 1], [0.9, 0.55, 0.15]);
  // three rotary knobs with cross caps
  for (const x of [-0.08, 0, 0.08]) {
    const c = [x, dashTop - 0.19, zf];
    cyl(fb, 'trim', add3(c, [0, 0, 0.012]), [0, 0, 1], 0.022, 0.024, 8, { col: [0.06, 0.06, 0.065] });
    box(fb, 'trim', x, dashTop - 0.19, zf + 0.026, 0.03, 0.007, 0.006, { col: K.chrome });
    box(fb, 'trim', x, dashTop - 0.19, zf + 0.026, 0.007, 0.03, 0.006, { col: K.chrome });
  }
  // rocker switches left of the binnacle and on the stack
  for (let k = 0; k < 4; k++) {
    box(fb, 'trim', eyeX - gw / 2 - 0.05 - k * 0.032, dashTop - 0.05, zBack + 0.055, 0.02, 0.032, 0.012, { col: k === 0 ? [0.7, 0.12, 0.08] : [0.1, 0.1, 0.11] });
  }
  for (const x of [-0.58, 0.58]) box(fb, 'trim', x * dw, dashTop - 0.06, zBack + 0.03, 0.12, 0.05, 0.03, { ch: 0.01, col: [0.04, 0.04, 0.045] });

  // ---- centre console + gear lever ----
  const zc0 = zBack + 0.05, zc1 = eyeZ + 0.15;
  prism(fb, 'trim', { o: [0, 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
    [[zc0, floorY], [zc1, floorY], [zc1, floorY + 0.22], [zc0 + 0.2, floorY + 0.24], [zc0, dashTop - 0.24]], -0.12, 0.12, { col: IN.mid });
  const gz = zc0 + 0.32;
  bar(fb, 'trim', [0, floorY + 0.23, gz], [0, floorY + 0.36, gz + 0.03], 0.018, 0.018, { col: K.chrome });
  cyl(fb, 'trim', [0, floorY + 0.37, gz + 0.035], [0, 1, 0], 0.03, 0.045, 6, { col: IN.dark });

  // ---- seats ----
  const seatX = [eyeX, -eyeX];
  const sy = floorY + 0.14;
  for (const x of seatX) {
    const zc = eyeZ + 0.08;
    box(fb, 'trim', x, sy, zc, 0.46, 0.12, 0.5, { ch: 0.03, col: IN.seat });
    box(fb, 'paint', x, sy + 0.063, zc, 0.2, 0.008, 0.42, { col: K.shade });
    // back: tilted slab
    const b0 = [x, sy + 0.04, zc + 0.27], b1 = [x, eyeY - 0.08, zc + 0.36];
    bar(fb, 'trim', b0, b1, 0.48, 0.12, { up: [0, 0, -1], col: IN.seat });
    bar(fb, 'paint', add3(b0, [0, 0.1, -0.064]), add3(b1, [0, -0.08, -0.064]), 0.18, 0.01, { up: [0, 0, -1], col: K.shade });
    for (const s of [-1, 1]) bar(fb, 'trim', add3(b0, [s * 0.22, 0.04, -0.05]), add3(b1, [s * 0.22, -0.12, -0.05]), 0.07, 0.1, { up: [0, 0, -1], col: IN.seat });
    box(fb, 'trim', x, eyeY + 0.02, zc + 0.39, 0.26, 0.16, 0.1, { ch: 0.03, col: IN.seat });
  }
  // rear bench or bulkhead
  const zRear = Math.min(eyeZ + 0.95, zD - 0.15);
  if (spec.style === 'super' || spec.style === 'jdm' || spec.style === 'coupe') {
    const zw = Math.min(eyeZ + 0.6, zD - 0.1);
    const wr = innerW(zw);
    const yTop = ctx.ghAt(zw)[3][1] - 0.02;
    fb.quadN('trim', [-wr, floorY - 0.02, zw], [wr, floorY - 0.02, zw], [wr, belt + 0.02, zw], [-wr, belt + 0.02, zw], [0, 0, -1], IN.dark);
    if (spec.style === 'super') {
      // bulkhead up to the roof with a small rear window opening
      fb.quadN('trim', [-wr, belt + 0.02, zw], [wr, belt + 0.02, zw], [wr * 0.75, belt + 0.06, zw], [-wr * 0.75, belt + 0.06, zw], [0, 0, -1], IN.dark);
      fb.quadN('trim', [-wr * 0.75, yTop - 0.06, zw], [wr * 0.75, yTop - 0.06, zw], [wr * 0.7, yTop, zw], [-wr * 0.7, yTop, zw], [0, 0, -1], IN.dark);
    } else {
      box(fb, 'trim', 0, floorY + 0.15, zw - 0.25, wr * 1.6, 0.14, 0.4, { ch: 0.03, col: IN.seat });
    }
  } else {
    const wr = innerW(zRear);
    box(fb, 'trim', 0, floorY + 0.15, zRear - 0.15, wr * 1.9, 0.14, 0.45, { ch: 0.03, col: IN.seat });
    bar(fb, 'trim', [0, floorY + 0.2, zRear + 0.1], [0, belt + 0.12, zRear + 0.2], wr * 1.9, 0.12, { up: [0, 0, -1], col: IN.seat });
  }

  // ---- steering column ----
  const tilt = 0.42;
  const axis = [0, Math.sin(tilt), Math.cos(tilt)];
  const wheelPos = [eyeX, eyeY - 0.36, eyeZ - 0.5];
  bar(fb, 'trim', add3(wheelPos, axis, -0.05), add3(wheelPos, axis, -0.32), 0.06, 0.06, { col: IN.dark });

  const st = fb.build(['trim', 'paint']);
  // gauge face: under the binnacle, facing the driver
  const gaugePos = [eyeX, dashTop + 0.058, zBack - 0.045];
  const hands = buildHand();
  const out = {
    static: st, wheel: buildWheel(), wheelPos, wheelTilt: tilt, eye,
    gauge: { pos: gaugePos, w: 0.3, h: 0.1125, tilt: 0.3, bezels: buildBezels(0.3, 0.1125) },
    needle: needleGeometry(0.04),
    hand: hands.hand, forearm: hands.forearm,
    // elbow of the right arm in the steering-wheel pivot frame (x right, y up the wheel, z to the driver)
    elbow: [0.36, -0.3, 0.3],
    rearMirror,
    tris: fb.triangles(),
  };
  cache.set(key, out);
  return out;
}
