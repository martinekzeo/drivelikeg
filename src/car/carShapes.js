// Procedural car bodies. Four original designs (hatch / coupe / muscle / rally), each a lofted lower
// body (with real wheel wells), a lofted greenhouse (glass, pillars, roof) and style details.
// Everything is generated in "ground space": y = height above the ground, z = body z (forward -Z,
// origin at the CoM in z), x = right. CarView shifts the result down by cgHeight.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { curve, clamp, lerp, smoothstep, MeshBuilder, loft, SurfaceProjector } from './geomKit.js';

// ---------------------------------------------------------------------------------------------
// Style definitions. Curves are keyed by u = 0 (front bumper) … 1 (rear bumper); heights in metres
// above ground; widths as a fraction of dims.width / 2.
// ---------------------------------------------------------------------------------------------
const STYLES = {
  // Kite GTi – compact hot hatch: short nose, steep hatch, glass roof, roof spoiler, black skirts.
  hatch: {
    ohFront: 0.84,
    sill: [[0, 0.22], [0.04, 0.165], [0.12, 0.15], [0.86, 0.15], [0.94, 0.2], [1, 0.27]],
    mid: [[0, 0.62], [0.12, 0.70], [0.21, 0.72], [0.84, 0.735], [1, 0.70]],
    belt: [[0, 0.745], [0.07, 0.81], [0.18, 0.855], [0.30, 0.89], [0.6, 0.925], [0.86, 0.965], [1, 0.95]],
    crown: 0.03,
    halfW: [[0, 0.87], [0.07, 0.955], [0.2, 1.0], [0.5, 0.955], [0.84, 1.0], [0.95, 0.975], [1, 0.92]],
    beltW: [[0, 0.78], [0.1, 0.85], [0.3, 0.865], [0.75, 0.875], [0.92, 0.85], [1, 0.81]],
    archGap: 0.05, tuck: 0.07,
    front: { rb: 0.11, curv: 0.2, rake: [[0.15, 0.05], [0.32, 0.0], [0.52, 0.015], [0.74, 0.15]] },
    rear: { rb: 0.09, curv: 0.12, rake: [[0.2, 0.06], [0.42, 0.0], [0.8, 0.0], [0.93, 0.06]] },
    gh: { uA: 0.30, uD: 0.975, roof: [[0.385, 1.225], [0.47, 1.40], [0.6, 1.44], [0.78, 1.43], [0.84, 1.405], [0.915, 1.22]],
      uB: 0.47, uC: 0.84, rearGlassEnd: 0.975, sideGlass: [0.31, 0.80], bPillar: 0.585,
      tumble: 0.36, inset: 0.06, plan: [[0.30, 0.9], [0.47, 0.975], [0.6, 1], [0.84, 0.98], [1, 0.9]],
      curvA: 0.28, curvD: 0.12, crown: 0.025, pillarKey: 'paint', roofKey: 'glass' },
    stripes: null, sideStripe: null, skirt: true, cladding: false,
  },
  // Vanta RS – low wide RWD coupe: wedge nose, long fastback, coke-bottle waist, wing + diffuser.
  coupe: {
    ohFront: 0.95,
    sill: [[0, 0.19], [0.04, 0.125], [0.12, 0.115], [0.86, 0.125], [0.94, 0.19], [1, 0.30]],
    mid: [[0, 0.50], [0.1, 0.64], [0.21, 0.745], [0.5, 0.725], [0.8, 0.76], [1, 0.74]],
    belt: [[0, 0.56], [0.1, 0.665], [0.21, 0.765], [0.36, 0.80], [0.6, 0.815], [0.8, 0.845], [0.95, 0.84], [1, 0.825]],
    crown: -0.02,
    halfW: [[0, 0.85], [0.08, 0.945], [0.21, 1.0], [0.47, 0.935], [0.8, 1.0], [0.95, 0.965], [1, 0.9]],
    beltW: [[0, 0.74], [0.15, 0.86], [0.42, 0.81], [0.8, 0.9], [1, 0.82]],
    archGap: 0.035, tuck: 0.08,
    front: { rb: 0.09, curv: 0.22, rake: [[0.12, 0.02], [0.24, 0.0], [0.4, 0.05], [0.58, 0.24]] },
    rear: { rb: 0.08, curv: 0.19, rake: [[0.18, 0.09], [0.42, 0.02], [0.62, 0.0], [0.86, 0.0]] },
    gh: { uA: 0.355, uD: 0.93, roof: [[0.43, 1.055], [0.50, 1.23], [0.57, 1.27], [0.64, 1.25], [0.72, 1.15], [0.82, 0.985], [0.89, 0.88]],
      uB: 0.50, uC: 0.645, rearGlassEnd: 0.80, sideGlass: [0.365, 0.715], bPillar: null,
      tumble: 0.42, inset: 0.085, plan: [[0.355, 0.88], [0.5, 0.97], [0.6, 1], [0.8, 0.97], [0.93, 0.9]],
      curvA: 0.32, curvD: 0.16, crown: 0.022, pillarKey: 'paint', roofKey: 'paint' },
    stripes: null, sideStripe: null, skirt: true, cladding: false,
  },
  // Brute 455 – long hood, short deck, blunt chrome nose, wide hips, twin stripes, hood scoop.
  muscle: {
    ohFront: 1.0,
    sill: [[0, 0.25], [0.04, 0.18], [0.12, 0.16], [0.87, 0.16], [0.95, 0.20], [1, 0.26]],
    mid: [[0, 0.70], [0.1, 0.77], [0.2, 0.785], [0.5, 0.78], [0.8, 0.79], [1, 0.76]],
    belt: [[0, 0.81], [0.06, 0.855], [0.2, 0.87], [0.43, 0.885], [0.7, 0.90], [0.9, 0.915], [1, 0.905]],
    crown: 0.02,
    halfW: [[0, 0.94], [0.06, 0.975], [0.2, 0.985], [0.5, 0.935], [0.79, 1.0], [0.95, 0.99], [1, 0.955]],
    beltW: [[0, 0.88], [0.2, 0.905], [0.5, 0.86], [0.8, 0.91], [1, 0.88]],
    archGap: 0.04, tuck: 0.06,
    front: { rb: 0.07, curv: 0.08, rake: [[0.2, 0.03], [0.4, 0.0], [0.7, 0.0], [0.86, 0.05]] },
    rear: { rb: 0.07, curv: 0.06, rake: [[0.2, 0.05], [0.45, 0.0], [0.92, 0.0]] },
    gh: { uA: 0.43, uD: 0.845, roof: [[0.49, 1.17], [0.555, 1.33], [0.62, 1.36], [0.69, 1.325], [0.76, 1.14], [0.82, 0.965]],
      uB: 0.555, uC: 0.69, rearGlassEnd: 0.82, sideGlass: [0.44, 0.69], bPillar: null,
      tumble: 0.40, inset: 0.09, plan: [[0.43, 0.9], [0.55, 0.97], [0.62, 1], [0.75, 0.97], [0.85, 0.9]],
      curvA: 0.22, curvD: 0.12, crown: 0.02, pillarKey: 'paint', roofKey: 'paint' },
    stripes: { inner: 0.06, outer: 0.2 }, sideStripe: null, skirt: false, cladding: false,
  },
  // Dune R4 – tall rally hatch: black arch cladding, skid plate, light pod, roof scoop, mud flaps.
  rally: {
    ohFront: 0.84,
    sill: [[0, 0.32], [0.05, 0.25], [0.13, 0.23], [0.85, 0.23], [0.93, 0.28], [1, 0.34]],
    mid: [[0, 0.70], [0.12, 0.76], [0.2, 0.79], [0.83, 0.80], [1, 0.76]],
    belt: [[0, 0.74], [0.08, 0.82], [0.2, 0.87], [0.31, 0.905], [0.6, 0.93], [0.88, 0.965], [1, 0.95]],
    crown: 0.03,
    halfW: [[0, 0.87], [0.08, 0.955], [0.2, 1.0], [0.5, 0.965], [0.83, 1.0], [0.95, 0.97], [1, 0.93]],
    beltW: [[0, 0.79], [0.1, 0.85], [0.3, 0.86], [0.8, 0.87], [1, 0.82]],
    archGap: 0.065, tuck: 0.065,
    front: { rb: 0.1, curv: 0.17, rake: [[0.27, 0.03], [0.45, 0.0], [0.6, 0.03], [0.8, 0.15]] },
    rear: { rb: 0.08, curv: 0.11, rake: [[0.27, 0.05], [0.5, 0.0], [0.9, 0.01], [0.97, 0.07]] },
    gh: { uA: 0.31, uD: 0.985, roof: [[0.39, 1.195], [0.47, 1.385], [0.6, 1.415], [0.82, 1.405], [0.86, 1.37], [0.93, 1.17]],
      uB: 0.47, uC: 0.855, rearGlassEnd: 0.985, sideGlass: [0.32, 0.83], bPillar: 0.6,
      tumble: 0.30, inset: 0.06, plan: [[0.31, 0.9], [0.47, 0.975], [0.6, 1], [0.87, 0.98], [1, 0.92]],
      curvA: 0.26, curvD: 0.1, crown: 0.025, pillarKey: 'paint', roofKey: 'paint' },
    stripes: { inner: 0.09, outer: 0.17 }, sideStripe: [0.24, 0.80], skirt: true, cladding: true, lipH: 0.085,
  },
};

// Atlas layout for the decal texture (512 × 256 canvas). UV rects [u0, v0, u1, v1].
export const ATLAS = {
  number: [0, 0, 0.5, 1],             // roundel with race number
  plate: [0.5, 0.75, 1, 1],           // number plate
  honey: [0.5, 0.375, 1, 0.75],       // honeycomb grille
  slats: [0.5, 0, 1, 0.375],          // horizontal slat grille (chrome bars)
};

/** Draw the per-car decal atlas. */
export function drawAtlas(spec) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  // number roundel (left half)
  g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#111'; g.beginPath(); g.arc(128, 128, 118, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#f4f4f0'; g.beginPath(); g.arc(128, 128, 104, 0, Math.PI * 2); g.fill();
  const num = { hatch: '7', coupe: '1', muscle: '55', rally: '27' }[spec.style] || '1';
  g.fillStyle = '#111'; g.font = 'italic 900 150px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(num, 128, 136);
  // plate (top right): white plate, dark text
  g.fillStyle = '#f2f2ec'; g.fillRect(256, 0, 256, 64);
  g.strokeStyle = '#222'; g.lineWidth = 4; g.strokeRect(258, 2, 252, 60);
  g.fillStyle = '#1b3a8a'; g.fillRect(258, 2, 22, 60);
  g.fillStyle = '#151515'; g.font = 'bold 44px Arial, sans-serif'; g.textAlign = 'center';
  g.fillText(spec.name.split(' ')[0].toUpperCase() + ' ' + (spec.id.length * 7 + 11), 396, 34);
  // honeycomb grille (middle right)
  g.fillStyle = '#060607'; g.fillRect(256, 64, 256, 96);
  g.strokeStyle = '#2a2b2e'; g.lineWidth = 2.2;
  const r = 7;
  for (let row = 0; row < 9; row++) for (let col = 0; col < 22; col++) {
    const cx = 256 + col * r * 1.75 + (row % 2) * r * 0.875, cy = 64 + row * r * 1.5 + 4;
    g.beginPath();
    for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + k * Math.PI / 3; g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); }
    g.closePath(); g.stroke();
  }
  // slats (bottom right): dark with bright horizontal bars
  g.fillStyle = '#070708'; g.fillRect(256, 160, 256, 96);
  for (let k = 0; k < 6; k++) {
    const y = 166 + k * 15.5;
    const grd = g.createLinearGradient(0, y, 0, y + 6);
    grd.addColorStop(0, '#e8e8e8'); grd.addColorStop(1, '#6a6a6a');
    g.fillStyle = grd; g.fillRect(260, y, 248, 6);
  }
  return c;
}

// ---------------------------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------------------------

const M4 = () => new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

function mat(x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _q.setFromEuler(_e.set(rx, ry, rz));
  return M4().compose(new THREE.Vector3(x, y, z), _q, new THREE.Vector3(sx, sy, sz));
}

/**
 * Build the whole car body.
 * @returns {{ body:{geometry,keys}, decals:{geometry,keys}, info }}
 */
export function buildCarBody(spec, quality = 'medium') {
  const S = STYLES[spec.style] || STYLES.hatch;
  const d = spec.dims;
  const hw = d.width / 2;
  const L = d.length;
  const zfAxle = -d.wheelbase * (1 - d.frontWeight);
  const zrAxle = d.wheelbase * d.frontWeight;
  const zF = zfAxle - S.ohFront;
  const zR = zF + L;
  const R = d.wheelRadius;
  const Q = {
    low: { step: 0.13, arch: 8, bevel: 2, gstep: 0.12, round: 0 },
    medium: { step: 0.085, arch: 12, bevel: 3, gstep: 0.075, round: 1 },
    high: { step: 0.06, arch: 16, bevel: 4, gstep: 0.055, round: 1 },
  }[quality] || { step: 0.085, arch: 12, bevel: 3, gstep: 0.075, round: 1 };

  const uOf = (z) => (z - zF) / L;
  const zOf = (u) => zF + u * L;
  const sill = curve(S.sill), mid = curve(S.mid), belt = curve(S.belt);
  const halfWc = curve(S.halfW), beltWc = curve(S.beltW);
  const rakeF = curve(S.front.rake), rakeR = curve(S.rear.rake);
  const archR = R + S.archGap;
  const wellX = Math.min(d.trackFront, d.trackRear) / 2 - d.wheelWidth / 2 - 0.035;

  const archY = (z) => {
    let y = -1;
    for (const za of [zfAxle, zrAxle]) {
      const dz = z - za;
      if (Math.abs(dz) <= archR + 1e-6) y = Math.max(y, R + Math.sqrt(Math.max(0, archR * archR - dz * dz)));
    }
    return y;
  };
  // end deformation (nose/tail shape): rake by height + plan-view rounding
  const rampF = 0.8, rampR = 0.7;
  const deformZ = (x, y, z) => {
    const wF = 1 - smoothstep(zF, zF + rampF, z);
    const wR = smoothstep(zR - rampR, zR, z);
    return z + wF * (S.front.curv * x * x + rakeF(y)) - wR * (S.rear.curv * x * x + rakeR(y));
  };

  // top-surface x positions (from the shoulder towards the centre), incl. stripe edges
  const topXs = (wTop) => {
    const xs = [wTop * 0.72, wTop * 0.45];
    if (S.stripes) xs.push(S.stripes.outer, S.stripes.inner);
    else xs.push(wTop * 0.2);
    xs.push(0);
    // keep strictly descending & inside wTop
    for (let i = 0; i < xs.length; i++) xs[i] = Math.min(xs[i], (i === 0 ? wTop : xs[i - 1]) - 0.004);
    xs[xs.length - 1] = 0;
    return xs.map((x) => Math.max(0, x));
  };

  // ---------------- lower body stations ----------------
  const st = [];
  const nb = Q.bevel;
  for (let k = 0; k <= nb; k++) {
    const t = (k / nb) * Math.PI / 2;
    st.push({ z: zF + S.front.rb * (1 - Math.cos(t)), inset: S.front.rb * (1 - Math.sin(t)), fixed: true });
  }
  const archZs = [];
  for (const za of [zfAxle, zrAxle]) {
    archZs.push(za - archR - 0.004, za - archR, za + archR, za + archR + 0.004);
    for (let k = 1; k < Q.arch; k++) archZs.push(za - archR * Math.cos((k / Q.arch) * Math.PI));
  }
  for (const z of archZs) st.push({ z, inset: 0, fixed: true });
  for (let z = zF + S.front.rb + Q.step; z < zR - S.rear.rb - Q.step * 0.4; z += Q.step) {
    if (archZs.some((a) => Math.abs(a - z) < Q.step * 0.3)) continue;
    st.push({ z, inset: 0 });
  }
  for (let k = nb; k >= 0; k--) {
    const t = (k / nb) * Math.PI / 2;
    st.push({ z: zR - S.rear.rb * (1 - Math.cos(t)), inset: S.rear.rb * (1 - Math.sin(t)), fixed: true });
  }
  st.sort((a, b) => a.z - b.z);

  const lowerProfile = (z, inset) => {
    const u = uOf(z);
    const W = halfWc(u) * hw - inset;
    const Wb = Math.min(W - 0.012, beltWc(u) * hw - inset);
    const yS = sill(u) + inset * 0.6;
    const yM = mid(u);
    const yB = belt(u) - inset * 0.9;
    const cr = S.crown * (1 - inset / 0.1);
    const yD = yB + cr;
    const ar = inset > 0 ? -1 : archY(z);
    const yA = Math.min(Math.max(yS, ar), yM - 0.045);
    const wx = Math.min(wellX, W - 0.12);
    const tuck = S.tuck ?? 0.05;
    const pts = [
      [0, yS], [wx, yS], [wx, yA],
      [W - tuck, yA], [W - tuck * 0.3, Math.min(yA + (S.lipH ?? 0.035), yM - 0.012)],
      [W, yM],
      [W - (W - Wb) * 0.4, yM + (yB - yM) * 0.62],
      [Wb, yB - 0.012],
      [Wb - 0.028, yB + cr * 0.05],
    ];
    for (const x of topXs(Wb - 0.03)) pts.push([x, yD - cr * (x / Wb) * (x / Wb)]);
    return pts.map(([x, y]) => [x, y, deformZ(x, y, z)]);
  };
  const lowerCrease = lowerProfile(0, 0).map((_, j) => j === 1 || j === 2 || j === 3 || j === 4 || j === 5 || j === 7);
  const stations = st.map((s) => lowerProfile(s.z, s.inset));
  // profile indices: 0-2 floor/well, 3 rocker lip, 4-6 side, 7-8 shoulder, 9.. top surface
  const stripeSeg = S.stripes ? 9 + 2 : -1; // top segment from stripe outer → inner edge

  const mb = new MeshBuilder();
  const soup = [];
  loft(mb, stations, lowerCrease, (i, j) => {
    const z = (st[i].z + st[i + 1].z) / 2, u = uOf(z);
    if (j <= 2) return 'trim';                       // floor + wheel wells
    if (j === 3) return S.skirt || S.cladding ? 'trim' : 'paint';
    if (j === 5 && S.sideStripe && u > S.sideStripe[0] && u < S.sideStripe[1]) return 'accent';
    if (j === stripeSeg) return 'accent';
    return 'paint';
  }, { capStart: 'paint', capEnd: 'paint', collect: soup });

  // ---------------- greenhouse ----------------
  const G = S.gh;
  const gBase = (u) => belt(u) + Math.min(0, S.crown) - 0.02;
  const roofKeys = [[G.uA, gBase(G.uA)], ...G.roof, [G.uD, gBase(G.uD)]];
  const roof = curve(roofKeys);
  const plan = curve(G.plan);
  const gu = new Set();
  for (let u = G.uA; u < G.uD; u += Q.gstep / L) gu.add(+u.toFixed(5));
  const keyU = [G.uA, G.uD, G.uB, G.uC, G.rearGlassEnd, G.sideGlass[0], G.sideGlass[1], G.uB - 0.006];
  if (G.bPillar) keyU.push(G.bPillar - 0.012, G.bPillar + 0.012);
  for (const k of G.roof) keyU.push(k[0]);
  let gus = [...gu].filter((u) => !keyU.some((k) => Math.abs(k - u) < 0.006)).concat(keyU)
    .filter((u) => u >= G.uA - 1e-6 && u <= G.uD + 1e-6);
  gus = [...new Set(gus.map((u) => +u.toFixed(5)))].sort((a, b) => a - b);
  const ghWidth = (u) => (beltWc(u) * hw - G.inset) * plan(u);
  const ghProfile = (u) => {
    const z = zOf(u);
    const yb = belt(u) + Math.min(0, S.crown) - 0.02;
    const yt = Math.max(roof(u), yb + 0.0005);
    const H = yt - yb;
    const gwB = ghWidth(u);
    const gwT = Math.max(0.25, gwB - G.tumble * H);
    const cr = G.crown * clamp(H / 0.25, 0, 1);
    const pts = [
      [gwB, yb],
      [lerp(gwB, gwT, 0.86), yb + H * 0.83],
      [gwT + 0.004, yb + H * 0.95 - cr * 0.3],
      [gwT - 0.045, yt - cr * 0.85],
    ];
    for (const x of topXs(gwT - 0.06)) pts.push([x, yt - cr * (x / gwT) * (x / gwT)]);
    const wA = 1 - smoothstep(G.uA, G.uB + 0.04, u);
    const wD = smoothstep(G.uC - 0.04, G.uD, u);
    return pts.map(([x, y]) => [x, y, z + (wA * G.curvA - wD * G.curvD) * x * x]);
  };
  const ghSt = gus.map(ghProfile);
  const ghCrease = ghSt[0].map((_, j) => j === 0 || j === 1);
  const ghStripe = S.stripes ? 4 + 2 : -1;
  loft(mb, ghSt, ghCrease, (i, j) => {
    const u = (gus[i] + gus[i + 1]) / 2;
    if (j === 0) {
      if (G.bPillar && Math.abs(u - G.bPillar) < 0.012) return 'trim';
      return u > G.sideGlass[0] && u < G.sideGlass[1] ? 'glass' : G.pillarKey;
    }
    if (j <= 2) return G.pillarKey;
    if (u < G.uB - 0.006) return 'glass';
    if (u > G.uC && u < G.rearGlassEnd) return 'glass';
    if (j === ghStripe) return 'accent';
    return j >= 3 && G.roofKey === 'glass' && u < G.uC - 0.02 && u > G.uB + 0.02 && j > 3 ? 'glass' : 'paint';
  }, { collect: soup });

  // ---------------- details ----------------
  const proj = new SurfaceProjector(soup);
  const hit = { p: new THREE.Vector3(), n: new THREE.Vector3() };
  /** first surface point seen from the front (dir +z) / rear (dir -z) at (x,y). */
  const frontZ = (x, y) => (proj.cast(x, y, zF - 1, 0, 0, 1, hit) ? hit.p.z : zF);
  const rearZ = (x, y) => (proj.cast(x, y, zR + 1, 0, 0, -1, hit) ? hit.p.z : zR);
  const topY = (x, z) => (proj.cast(x, 3, z, 0, -1, 0, hit) ? hit.p.y : belt(uOf(z)));

  const deco = new MeshBuilder();   // textured decals (grilles, plates, numbers)
  const fv = (tilt = 0) => ({ origin: (a, b) => [a, b + tilt * 0.6, zF - 0.6], dir: [0, -tilt, 1] });
  const rv = (tilt = 0) => ({ origin: (a, b) => [a, b + tilt * 0.6, zR + 0.6], dir: [0, -tilt, -1] });
  const sideR = { origin: (a, b) => [hw + 0.6, b, a], dir: [-1, 0, 0] };
  const sideL = { origin: (a, b) => [-hw - 0.6, b, a], dir: [1, 0, 0] };
  const topV = (tiltZ = 0) => ({ origin: (a, b) => [a, 2.5, b], dir: [0, -1, tiltZ] });
  const mirrorQ = (q) => q.map(([a, b]) => [-a, b]);
  const patch = (b, key, view, quad, o = {}) => {
    proj.patch(b, key, { ...view, quad, res: o.res || [8, 4], round: o.round || 0, offset: o.offset ?? 0.004, uv: o.uv });
    if (o.mirror) proj.patch(b, key, { ...view, quad: mirrorQ(quad), res: o.res || [8, 4], round: o.round || 0, offset: o.offset ?? 0.004, uv: o.uv });
  };
  const grow = (quad, g) => {
    const cx = quad.reduce((s, p) => s + p[0], 0) / 4, cy = quad.reduce((s, p) => s + p[1], 0) / 4;
    return quad.map(([a, b]) => [a + Math.sign(a - cx) * g, b + Math.sign(b - cy) * g]);
  };
  /** lamp = dark/chrome housing + emissive lens */
  const lamp = (view, quad, key, o = {}) => {
    const res = o.res || [12, 5];
    patch(mb, o.housing || 'trim', view, grow(quad, o.rim ?? 0.016), { round: o.round, mirror: true, offset: 0.005, res });
    patch(mb, key, view, quad, { round: o.round, mirror: true, offset: 0.0105, res });
  };
  const rbox = (key, w, h, dd, r, m) => { const g = new RoundedBoxGeometry(w, h, dd, 2, r); mb.addGeometry(key, g, m); g.dispose(); };
  const boxG = (key, w, h, dd, m) => { const g = new THREE.BoxGeometry(w, h, dd); mb.addGeometry(key, g, m); g.dispose(); };
  const cylG = (key, r0, r1, h, seg, m, open = false) => {
    const g = new THREE.CylinderGeometry(r0, r1, h, seg, 1, open); mb.addGeometry(key, g, m); g.dispose();
  };
  /** extrude a side-profile (z, y) shape across x (width w centred at x0). */
  const extrudeX = (key, pts, w, x0, bevel = 0.006, target = mb) => {
    const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(-z, y)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: w - bevel * 2, bevelEnabled: bevel > 0, bevelThickness: bevel,
      bevelSize: bevel * 0.8, bevelSegments: Q.round ? 2 : 1, curveSegments: 4 });
    target.addGeometry(key, g, mat(x0 - w / 2 + bevel, 0, 0, 0, Math.PI / 2, 0));
    g.dispose();
  };
  const exhaust = (x, y, r, len = 0.14) => {
    const zz = rearZ(x, y + r + 0.01);
    const m = mat(x, y, zz - len / 2 + 0.035, Math.PI / 2, 0, 0);
    cylG('chrome', r, r, len, 14, m, true);
    cylG('trim', r * 0.82, r * 0.82, len * 0.9, 12, m);
  };
  const mirrorPos = () => {
    const u = G.uA + 0.055;
    return { x: ghWidth(u) + 0.085, y: belt(u) + 0.075, z: zOf(u) + 0.12 };
  };
  const mirrors = () => {
    const p = mirrorPos();
    for (const s of [1, -1]) {
      rbox('paint', 0.1, 0.085, 0.15, 0.03, mat(p.x * s, p.y, p.z, 0, s * 0.12, 0));
      boxG('trim', 0.09, 0.025, 0.05, mat((p.x - 0.07) * s, p.y - 0.035, p.z + 0.02));
      boxG('chrome', 0.085, 0.07, 0.01, mat(p.x * s, p.y, p.z + 0.075, 0, s * 0.12, 0));
    }
  };
  const plates = (frontY, rearY, w = 0.25, h = 0.055) => {
    // seen from the front, screen-right is -X; from behind it is +X (keeps the text readable)
    if (frontY) patch(deco, 'decal', fv(0), [[w, frontY - h], [-w, frontY - h], [-w, frontY + h], [w, frontY + h]], { uv: ATLAS.plate, res: [4, 1], offset: 0.008 });
    if (rearY) patch(deco, 'decal', rv(0), [[-w, rearY - h], [w, rearY - h], [w, rearY + h], [-w, rearY + h]], { uv: ATLAS.plate, res: [4, 1], offset: 0.008 });
  };
  const doorNumbers = (zc, y0, y1) => {
    const z0 = zc - (y1 - y0) / 2, z1 = zc + (y1 - y0) / 2; // square roundel
    patch(deco, 'decal', sideR, [[z1, y0], [z0, y0], [z0, y1], [z1, y1]], { uv: ATLAS.number, res: [8, 8], round: 2, offset: 0.004 });
    patch(deco, 'decal', sideL, [[z0, y0], [z1, y0], [z1, y1], [z0, y1]], { uv: ATLAS.number, res: [8, 8], round: 2, offset: 0.004 });
  };

  const info = { zF, zR, headY: 0.6, extras: {} };
  mirrors();

  if (spec.style === 'hatch') {
    // slim swept headlights, wide honeycomb grille, wrap-around tail lights, roof spoiler, diffuser
    lamp(fv(0.3), [[0.40, 0.59], [0.70, 0.605], [0.69, 0.665], [0.42, 0.645]], 'head', { round: 4, res: [10, 4] });
    patch(deco, 'decal', fv(0), [[-0.62, 0.24], [0.62, 0.24], [0.56, 0.47], [-0.56, 0.47]], { uv: ATLAS.honey, res: [10, 3], round: 6 });
    patch(deco, 'decal', fv(0.3), [[-0.36, 0.59], [0.36, 0.59], [0.34, 0.635], [-0.34, 0.635]], { uv: ATLAS.honey, res: [6, 1] });
    lamp(rv(0), [[0.44, 0.80], [0.71, 0.805], [0.70, 0.90], [0.45, 0.885]], 'tail', { round: 4, res: [10, 4] });
    patch(mb, 'reverse', rv(0), [[0.50, 0.735], [0.64, 0.735], [0.64, 0.765], [0.50, 0.765]], { mirror: true, offset: 0.006, round: 4 });
    patch(mb, 'trim', rv(0), [[-0.72, 0.17], [0.72, 0.17], [0.7, 0.33], [-0.7, 0.33]], { res: [10, 3], offset: 0.005, round: 6 });
    plates(0.53, 0.58, 0.22, 0.05);
    // roof spoiler over the hatch glass
    const zs = zOf(G.uC) - 0.03, ys = roof(G.uC);
    extrudeX('paint', [[zs - 0.04, ys + 0.004], [zs + 0.15, ys - 0.004], [zs + 0.17, ys - 0.03], [zs + 0.02, ys - 0.035]], (ghWidth(G.uC) - G.tumble * 0.2) * 2, 0, 0.008);
    exhaust(0.08, 0.24, 0.04); exhaust(-0.08, 0.24, 0.04);
    info.headY = 0.63;
  } else if (spec.style === 'coupe') {
    lamp(fv(1.0), [[0.40, 0.55], [0.72, 0.575], [0.70, 0.62], [0.43, 0.60]], 'head', { round: 4, rim: 0.012 });
    patch(deco, 'decal', fv(0), [[-0.5, 0.17], [0.5, 0.17], [0.46, 0.34], [-0.46, 0.34]], { uv: ATLAS.honey, res: [10, 3], round: 5 });
    patch(deco, 'decal', fv(0), [[0.56, 0.21], [0.70, 0.21], [0.69, 0.33], [0.575, 0.315]], { uv: ATLAS.honey, res: [3, 2], round: 4 });
    patch(deco, 'decal', fv(0), [[-0.56, 0.21], [-0.70, 0.21], [-0.69, 0.33], [-0.575, 0.315]], { uv: ATLAS.honey, res: [3, 2], round: 4 });
    // full-width light bar
    patch(mb, 'trim', rv(0), [[-0.76, 0.655], [0.76, 0.655], [0.75, 0.745], [-0.75, 0.745]], { res: [16, 2], offset: 0.003, round: 8 });
    patch(mb, 'tail', rv(0), [[-0.74, 0.675], [0.74, 0.675], [0.73, 0.725], [-0.73, 0.725]], { res: [16, 2], offset: 0.0065, round: 8 });
    patch(mb, 'trim', rv(0), [[-0.75, 0.13], [0.75, 0.13], [0.72, 0.36], [-0.72, 0.36]], { res: [10, 3], offset: 0.005, round: 6 });
    patch(mb, 'reverse', rv(0), [[0.22, 0.38], [0.34, 0.38], [0.34, 0.41], [0.22, 0.41]], { mirror: true, offset: 0.006, round: 4 });
    plates(null, 0.56, 0.22, 0.05);
    // diffuser fins
    for (const x of [-0.42, -0.21, 0, 0.21, 0.42]) {
      const zz = rearZ(x, 0.2);
      boxG('trim', 0.012, 0.11, 0.32, mat(x, 0.17, zz - 0.14));
    }
    // front splitter
    const ys = sill(0) + S.front.rb + 0.02, zs = frontZ(0, ys);
    rbox('trim', d.width * 0.74, 0.02, 0.2, 0.008, mat(0, ys - 0.05, zs + 0.075));
    // rear wing: airfoil + endplates + swan-neck struts
    const zw = zR - 0.2, yw = belt(0.95) + 0.2;
    const span = d.width * 0.88;
    extrudeX('trim', [[zw - 0.14, yw], [zw - 0.1, yw + 0.025], [zw + 0.08, yw + 0.03], [zw + 0.15, yw + 0.045], [zw + 0.15, yw + 0.02], [zw - 0.06, yw - 0.012]], span, 0, 0.006);
    for (const s of [1, -1]) {
      boxG('trim', 0.012, 0.13, 0.34, mat(s * span / 2, yw + 0.01, zw + 0.01));
      const xs = s * 0.42, yTop = topY(xs, zw + 0.02);
      boxG('trim', 0.018, yw - yTop + 0.02, 0.07, mat(xs, (yw + yTop) / 2, zw + 0.02, -0.15, 0, 0));
    }
    // hood vents
    for (const s of [1, -1]) patch(deco, 'decal', topV(0), [[s * 0.22, zOf(0.12)], [s * 0.48, zOf(0.12)], [s * 0.46, zOf(0.2)], [s * 0.24, zOf(0.2)]], { uv: ATLAS.slats, res: [3, 3], offset: 0.004 });
    exhaust(0.52, 0.22, 0.042); exhaust(0.38, 0.22, 0.042); exhaust(-0.52, 0.22, 0.042); exhaust(-0.38, 0.22, 0.042);
    info.headY = 0.58;
  } else if (spec.style === 'muscle') {
    // full-width slat grille with quad round headlights, chrome bumpers, ducktail, hood scoop
    patch(deco, 'decal', fv(0), [[-0.82, 0.47], [0.82, 0.47], [0.82, 0.73], [-0.82, 0.73]], { uv: ATLAS.slats, res: [12, 3], round: 8 });
    for (const cx of [0.56, 0.75]) {
      const r = 0.072, cy = 0.60;
      patch(mb, 'chrome', fv(0), [[cx - r - 0.015, cy - r - 0.015], [cx + r + 0.015, cy - r - 0.015], [cx + r + 0.015, cy + r + 0.015], [cx - r - 0.015, cy + r + 0.015]], { round: 2, mirror: true, offset: 0.012, res: [8, 8] });
      patch(mb, 'head', fv(0), [[cx - r, cy - r], [cx + r, cy - r], [cx + r, cy + r], [cx - r, cy + r]], { round: 2, mirror: true, offset: 0.016, res: [8, 8] });
    }
    lamp(rv(0), [[0.30, 0.64], [0.84, 0.64], [0.84, 0.77], [0.30, 0.77]], 'tail', { round: 6, housing: 'chrome', rim: 0.014 });
    patch(mb, 'trim', rv(0), [[-0.28, 0.64], [0.28, 0.64], [0.28, 0.77], [-0.28, 0.77]], { res: [6, 2], offset: 0.004, round: 6 });
    patch(mb, 'reverse', rv(0), [[0.08, 0.675], [0.24, 0.675], [0.24, 0.735], [0.08, 0.735]], { mirror: true, offset: 0.007, round: 4 });
    plates(0.36, 0.46, 0.23, 0.055);
    // chrome bumper bars following the body surface
    const bar = (front, y, r) => {
      const pts = [];
      const W = halfWc(front ? 0 : 1) * hw - S.front.rb - 0.03;
      for (let k = 0; k <= 12; k++) {
        const x = lerp(-W, W, k / 12);
        const z = front ? frontZ(x, y) - r * 0.6 : rearZ(x, y) + r * 0.6;
        pts.push(new THREE.Vector3(x, y, z));
      }
      // wrap the bar ends round the corners
      const e0 = pts[0], e1 = pts[pts.length - 1], back = front ? 0.16 : -0.16;
      pts.unshift(new THREE.Vector3(e0.x - 0.025, y, e0.z + back));
      pts.push(new THREE.Vector3(e1.x + 0.025, y, e1.z + back));
      const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), Q.round ? 36 : 20, r, Q.round ? 8 : 6, false);
      mb.addGeometry('chrome', g); g.dispose();
    };
    bar(true, 0.34, 0.045); bar(false, 0.36, 0.045);
    // hood scoop
    const z0 = zOf(0.16), z1 = zOf(0.33);
    const hy0 = topY(0, z0) - 0.01, hy1 = topY(0, z1) - 0.01;
    extrudeX('paint', [[z0, hy0], [z0 + 0.06, hy0 + 0.05], [z1 - 0.02, hy1 + 0.1], [z1, hy1 + 0.1], [z1 + 0.01, hy1]], 0.62, 0, 0.012);
    extrudeX('trim', [[z0 + 0.065, hy0 + 0.05], [z0 + 0.10, hy0 + 0.065], [z0 + 0.10, hy0 + 0.012], [z0 + 0.07, hy0 + 0.012]], 0.5, 0, 0);
    // ducktail lip
    const zd = zR - 0.06, yd = belt(0.995) + S.crown;
    extrudeX('paint', [[zd - 0.12, yd - 0.01], [zd + 0.02, yd + 0.055], [zd + 0.05, yd + 0.05], [zd + 0.03, yd - 0.03]], d.width * 0.84, 0, 0.01);
    exhaust(0.6, 0.21, 0.048, 0.16); exhaust(-0.6, 0.21, 0.048, 0.16);
    info.headY = 0.6;
  } else {
    // rally: rectangular lamps, skid plate, light pod, roof scoop, mud flaps, numbers
    lamp(fv(0.25), [[0.42, 0.625], [0.71, 0.635], [0.70, 0.715], [0.44, 0.705]], 'head', { round: 4, res: [10, 4] });
    patch(deco, 'decal', fv(0.1), [[-0.42, 0.52], [0.42, 0.52], [0.4, 0.66], [-0.4, 0.66]], { uv: ATLAS.honey, res: [8, 2], round: 6 });
    patch(deco, 'decal', fv(0), [[-0.66, 0.40], [0.66, 0.40], [0.62, 0.50], [-0.62, 0.50]], { uv: ATLAS.honey, res: [10, 2], round: 6 });
    patch(mb, 'trim', fv(0), [[-0.8, 0.27], [0.8, 0.27], [0.78, 0.385], [-0.78, 0.385]], { res: [12, 2], offset: 0.004, round: 6 });
    lamp(rv(0), [[0.52, 0.79], [0.71, 0.795], [0.705, 0.95], [0.53, 0.945]], 'tail', { round: 4, res: [6, 6] });
    patch(mb, 'reverse', rv(0), [[0.54, 0.72], [0.69, 0.72], [0.69, 0.75], [0.54, 0.75]], { mirror: true, offset: 0.006, round: 4 });
    patch(mb, 'trim', rv(0), [[-0.82, 0.30], [0.82, 0.30], [0.80, 0.44], [-0.80, 0.44]], { res: [12, 2], offset: 0.004, round: 6 });
    plates(null, 0.58, 0.22, 0.05);
    doorNumbers(zOf(0.465), 0.42, 0.72);
    // aluminium skid plate under the nose
    const ysk = sill(0) + S.front.rb + 0.03, zs = frontZ(0, ysk);
    boxG('trim', 0.9, 0.014, 0.55, mat(0, ysk - 0.1, zs + 0.24, -0.3, 0, 0));
    // bonnet light pod: black bar + four lamps
    const zp = zOf(0.055), yp = topY(0, zp + 0.05);
    rbox('trim', 1.02, 0.13, 0.075, 0.02, mat(0, yp + 0.045, zp - 0.01, -0.12, 0, 0));
    for (const x of [-0.375, -0.125, 0.125, 0.375]) {
      cylG('chrome', 0.06, 0.06, 0.03, 16, mat(x, yp + 0.045, zp - 0.05, Math.PI / 2 - 0.12, 0, 0));
      cylG('head', 0.048, 0.048, 0.03, 16, mat(x, yp + 0.045, zp - 0.056, Math.PI / 2 - 0.12, 0, 0));
    }
    // roof scoop
    const zr0 = zOf(0.5), ry = roof(0.55);
    extrudeX('paint', [[zr0, ry - 0.02], [zr0 + 0.02, ry + 0.06], [zr0 + 0.3, ry + 0.06], [zr0 + 0.4, ry - 0.02]], 0.36, 0, 0.012);
    extrudeX('trim', [[zr0 + 0.019, ry - 0.0], [zr0 + 0.026, ry + 0.05], [zr0 + 0.04, ry + 0.05], [zr0 + 0.04, ry - 0.0]], 0.30, 0, 0);
    // mud flaps behind all four wheels
    for (const [za, tr] of [[zfAxle, d.trackFront], [zrAxle, d.trackRear]]) {
      for (const s of [1, -1]) {
        const top = sill(uOf(za + archR + 0.05)) + 0.02;
        boxG('trim', d.wheelWidth * 1.15, top - 0.045, 0.01, mat(s * tr / 2, (top + 0.045) / 2, za + archR + 0.03, 0.05, 0, 0));
      }
    }
    exhaust(0.55, 0.32, 0.055, 0.16);
    info.headY = 0.66;
  }

  info.headZ = frontZ(0, info.headY);
  return { body: mb.build(), decals: deco.build({ uv: true }), info };
}
