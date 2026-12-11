// Procedural low-poly car bodies (STYLE.md: flat shaded, crisp facets, chunky details).
// Six original designs: hatch / coupe / muscle / rally / jdm / super.
//
// Each body = a faceted loft of a 7-point half cross-section through few stations (polygonal wheel
// arches cut into the lower part), mirrored, + a separate greenhouse loft (glass, pillars, roof) that
// the cockpit view can hide, + style details (lights as raised facets, grilles, bumpers, mirrors…).
// Everything is built in "ground space": y = height above the ground, z = body z (forward -Z, origin
// at the CoM in z), x = right. CarView shifts the result down by cgHeight.
//
// Lower-body profile points (right half, bottom centre → top centre):
//   0 (0, floor)  1 tuck  2 rocker top  3 shoulder (widest)  4 belt  5 top edge  6 (0, top)
// Columns j = 0..5 between them: 0 floor, 1 rocker, 2 side, 3 upper side, 4 ledge, 5 top.
import { curve, clamp, lerp, lerp3, add3, sub3, cross3, norm3, dot3, mirrorX, FlatBuilder, LAMP,
  prism, box, boxX, cyl, bar, ngon, chamferRect, frameAlong } from './geomKit.js';

// ---------------------------------------------------------------------------------------------
// Palette (vertex colours; 'paint'/'accent' buckets are tinted by their material colour)
// ---------------------------------------------------------------------------------------------
export const K = {
  white: [1, 1, 1], shade: [0.86, 0.86, 0.86],
  black: [0.028, 0.03, 0.034], dark: [0.07, 0.074, 0.08], grey: [0.2, 0.21, 0.23], mid: [0.42, 0.43, 0.45],
  chrome: [0.8, 0.82, 0.85], plate: [0.9, 0.9, 0.85], mirror: [0.2, 0.25, 0.32], under: [0.035, 0.035, 0.04],
  red: [0.75, 0.05, 0.05], yellow: [0.95, 0.72, 0.05], blue: [0.1, 0.25, 0.6],
  // lamp lenses (diffuse + emissive colour)
  head: [1, 0.97, 0.9], tail: [0.9, 0.025, 0.02], rev: [0.95, 0.95, 0.95], amber: [1, 0.48, 0.04], brake: [1, 0.05, 0.04],
};

// ---------------------------------------------------------------------------------------------
// Style definitions. Curves are keyed by u = 0 (front bumper) … 1 (rear bumper); heights in metres
// above ground; widths as a fraction of dims.width / 2. `gh` = greenhouse stations; each entry's
// side/edge/top keys colour the span from it to the next one.
// ---------------------------------------------------------------------------------------------
const STYLES = {
  // Kite GTi – compact hot hatch: upright nose, wide wedge lamps, steep hatch, black B-pillar.
  hatch: {
    ohF: 0.84, archGap: 0.04, tuck: 0.9, rockerH: 0.06, crown: 0.035, pillarW: 0.075, mount: 'roof',
    breaks: [0, 0.035, 0.09, 0.5, 0.955, 1],
    sill: [[0, 0.27], [0.035, 0.2], [0.1, 0.17], [0.9, 0.17], [0.96, 0.2], [1, 0.28]],
    shoulder: [[0, 0.56], [0.035, 0.6], [0.2, 0.66], [0.5, 0.67], [0.84, 0.71], [1, 0.7]],
    belt: [[0, 0.66], [0.035, 0.75], [0.09, 0.8], [0.2, 0.845], [0.31, 0.875], [0.6, 0.905], [0.84, 0.94], [0.955, 0.95], [1, 0.93]],
    top: [[0, 0.68], [0.035, 0.785], [0.09, 0.835], [0.2, 0.875], [0.31, 0.895], [0.6, 0.92], [0.84, 0.955], [0.955, 0.985], [1, 0.95]],
    halfW: [[0, 0.86], [0.035, 0.93], [0.09, 0.96], [0.2, 1], [0.31, 0.975], [0.55, 0.965], [0.84, 1], [0.955, 0.98], [1, 0.93]],
    beltW: [[0, 0.78], [0.09, 0.86], [0.31, 0.88], [0.84, 0.885], [1, 0.82]],
    edgeW: [[0, 0.6], [0.09, 0.68], [0.31, 0.8], [0.84, 0.8], [1, 0.72]],
    edgeK: 0.5,
    gh: [
      { u: 0.31, base: true, side: 'glass', edge: 'paint', top: 'glass' },
      { u: 0.465, y: 1.4, w: 0.76, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.6, y: 1.44, w: 0.78, side: 'trim', edge: 'paint', top: 'paint' },
      { u: 0.625, y: 1.44, w: 0.78, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.86, y: 1.425, w: 0.76, side: 'paint', edge: 'trim', top: 'glass' },
      { u: 0.965, base: true },
    ],
    rocker: 'trim',
  },
  // Vanta RS – low wide RWD coupe: wedge nose, long fastback, hips over the rear arches.
  coupe: {
    ohF: 0.95, archGap: 0.04, tuck: 0.9, rockerH: 0.05, crown: 0.03, pillarW: 0.06, mount: 'deck',
    breaks: [0, 0.03, 0.08, 0.5, 0.93, 0.97, 1],
    sill: [[0, 0.2], [0.03, 0.15], [0.1, 0.13], [0.9, 0.13], [0.97, 0.2], [1, 0.27]],
    shoulder: [[0, 0.42], [0.03, 0.5], [0.2, 0.6], [0.5, 0.6], [0.8, 0.67], [1, 0.67]],
    belt: [[0, 0.52], [0.03, 0.6], [0.08, 0.66], [0.21, 0.76], [0.36, 0.81], [0.6, 0.84], [0.8, 0.88], [0.93, 0.885], [1, 0.86]],
    top: [[0, 0.53], [0.03, 0.63], [0.08, 0.675], [0.21, 0.72], [0.36, 0.79], [0.6, 0.85], [0.8, 0.885], [0.93, 0.9], [0.97, 0.905], [1, 0.87]],
    halfW: [[0, 0.84], [0.03, 0.92], [0.08, 0.95], [0.21, 1], [0.4, 0.94], [0.6, 0.95], [0.8, 1.0], [0.93, 0.975], [1, 0.9]],
    beltW: [[0, 0.74], [0.1, 0.84], [0.21, 0.88], [0.45, 0.84], [0.8, 0.9], [1, 0.83]],
    edgeW: [[0, 0.55], [0.1, 0.62], [0.21, 0.66], [0.36, 0.76], [0.6, 0.76], [0.8, 0.78], [1, 0.68]],
    edgeK: 0.5,
    gh: [
      { u: 0.36, base: true, side: 'glass', edge: 'paint', top: 'glass' },
      { u: 0.525, y: 1.245, w: 0.68, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.6, y: 1.27, w: 0.7, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.675, y: 1.24, w: 0.69, side: 'paint', edge: 'paint', top: 'glass' },
      { u: 0.79, y: 1.06, w: 0.66, side: 'paint', edge: 'paint', top: 'glass' },
      { u: 0.9, base: true },
    ],
    rocker: 'trim',
  },
  // Brute 455 – long flat hood, upright grille face, short deck, wide hips, twin stripes.
  muscle: {
    ohF: 1.0, archGap: 0.04, tuck: 0.9, rockerH: 0.07, crown: 0.025, pillarW: 0.075, mount: 'deck',
    breaks: [0, 0.018, 0.06, 0.4, 0.5, 0.96, 0.985, 1],
    sill: [[0, 0.27], [0.018, 0.2], [0.08, 0.17], [0.92, 0.17], [0.985, 0.21], [1, 0.27]],
    shoulder: [[0, 0.7], [0.02, 0.72], [0.5, 0.74], [0.8, 0.77], [1, 0.76]],
    belt: [[0, 0.82], [0.018, 0.85], [0.06, 0.865], [0.4, 0.88], [0.7, 0.9], [0.96, 0.915], [1, 0.905]],
    top: [[0, 0.835], [0.018, 0.875], [0.06, 0.89], [0.2, 0.905], [0.44, 0.915], [0.7, 0.92], [0.85, 0.93], [0.96, 0.935], [0.985, 0.94], [1, 0.92]],
    halfW: [[0, 0.95], [0.018, 0.975], [0.2, 0.985], [0.5, 0.95], [0.794, 1], [0.96, 0.985], [1, 0.965]],
    beltW: [[0, 0.91], [0.3, 0.92], [0.5, 0.9], [0.8, 0.945], [1, 0.93]],
    edgeW: [[0, 0.8], [0.3, 0.81], [0.44, 0.83], [0.7, 0.83], [0.86, 0.82], [1, 0.8]],
    edgeK: 0.45,
    gh: [
      { u: 0.42, base: true, side: 'glass', edge: 'paint', top: 'glass' },
      { u: 0.54, y: 1.335, w: 0.77, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.705, y: 1.36, w: 0.78, side: 'paint', edge: 'paint', top: 'glass' },
      { u: 0.855, base: true },
    ],
    rocker: 'paint',
  },
  // Dune R4 – tall rally hatch: black flares, skid plate, light pod, roof scoop, mud flaps.
  rally: {
    ohF: 0.84, archGap: 0.05, tuck: 0.88, rockerH: 0.07, crown: 0.035, pillarW: 0.075, mount: 'roof',
    breaks: [0, 0.035, 0.09, 0.5, 0.955, 1],
    sill: [[0, 0.33], [0.035, 0.27], [0.1, 0.24], [0.9, 0.24], [0.96, 0.28], [1, 0.34]],
    shoulder: [[0, 0.6], [0.035, 0.64], [0.2, 0.7], [0.5, 0.71], [0.84, 0.75], [1, 0.74]],
    belt: [[0, 0.7], [0.035, 0.79], [0.09, 0.84], [0.2, 0.88], [0.31, 0.91], [0.6, 0.935], [0.84, 0.965], [0.955, 0.975], [1, 0.955]],
    top: [[0, 0.72], [0.035, 0.825], [0.09, 0.875], [0.2, 0.91], [0.31, 0.925], [0.6, 0.95], [0.84, 0.98], [0.955, 1.005], [1, 0.975]],
    halfW: [[0, 0.85], [0.035, 0.92], [0.09, 0.95], [0.2, 0.99], [0.31, 0.965], [0.55, 0.955], [0.83, 0.99], [0.955, 0.97], [1, 0.92]],
    beltW: [[0, 0.77], [0.09, 0.85], [0.31, 0.87], [0.84, 0.875], [1, 0.81]],
    edgeW: [[0, 0.6], [0.09, 0.67], [0.31, 0.79], [0.84, 0.79], [1, 0.71]],
    edgeK: 0.5,
    gh: [
      { u: 0.315, base: true, side: 'glass', edge: 'paint', top: 'glass' },
      { u: 0.47, y: 1.445, w: 0.76, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.6, y: 1.48, w: 0.78, side: 'trim', edge: 'paint', top: 'paint' },
      { u: 0.625, y: 1.48, w: 0.78, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.855, y: 1.465, w: 0.76, side: 'paint', edge: 'trim', top: 'glass' },
      { u: 0.965, base: true },
    ],
    rocker: 'trim',
  },
  // Kaze R – light 90s-style coupe: knife-edge nose with pop-up lamps, bubble cabin, full-width tail.
  jdm: {
    ohF: 0.93, archGap: 0.04, tuck: 0.9, rockerH: 0.05, crown: 0.035, pillarW: 0.06, mount: 'deck',
    breaks: [0, 0.03, 0.11, 0.5, 0.93, 0.97, 1],
    sill: [[0, 0.2], [0.03, 0.15], [0.1, 0.13], [0.9, 0.13], [0.97, 0.19], [1, 0.27]],
    shoulder: [[0, 0.4], [0.03, 0.46], [0.2, 0.56], [0.5, 0.6], [0.8, 0.645], [1, 0.645]],
    belt: [[0, 0.47], [0.03, 0.55], [0.11, 0.62], [0.216, 0.675], [0.37, 0.75], [0.6, 0.79], [0.8, 0.815], [0.93, 0.82], [1, 0.8]],
    top: [[0, 0.48], [0.03, 0.565], [0.11, 0.625], [0.216, 0.665], [0.37, 0.735], [0.6, 0.79], [0.8, 0.82], [0.93, 0.835], [0.97, 0.84], [1, 0.81]],
    halfW: [[0, 0.83], [0.03, 0.92], [0.11, 0.96], [0.216, 1], [0.4, 0.95], [0.6, 0.955], [0.786, 1.0], [0.93, 0.975], [1, 0.92]],
    beltW: [[0, 0.74], [0.11, 0.86], [0.216, 0.89], [0.45, 0.86], [0.786, 0.9], [1, 0.84]],
    edgeW: [[0, 0.56], [0.11, 0.68], [0.216, 0.72], [0.37, 0.78], [0.6, 0.78], [0.8, 0.78], [1, 0.7]],
    edgeK: 0.55,
    gh: [
      { u: 0.37, base: true, side: 'glass', edge: 'trim', top: 'glass' },
      { u: 0.52, y: 1.2, w: 0.7, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.6, y: 1.23, w: 0.72, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.675, y: 1.205, w: 0.71, side: 'paint', edge: 'paint', top: 'glass' },
      { u: 0.86, base: true },
    ],
    rocker: 'trim',
  },
  // Aurora V10 – mid-engine wedge: knife nose, fenders above the hood, cab-forward canopy, big intakes.
  super: {
    ohF: 1.0, archGap: 0.035, tuck: 0.9, rockerH: 0.05, crown: 0.025, pillarW: 0.065, mount: 'deck',
    breaks: [0, 0.025, 0.08, 0.5, 0.93, 0.97, 1],
    sill: [[0, 0.16], [0.025, 0.12], [0.1, 0.11], [0.9, 0.12], [0.97, 0.17], [1, 0.25]],
    shoulder: [[0, 0.33], [0.025, 0.4], [0.22, 0.6], [0.45, 0.58], [0.62, 0.64], [0.8, 0.72], [1, 0.72]],
    belt: [[0, 0.4], [0.025, 0.46], [0.08, 0.54], [0.22, 0.8], [0.3, 0.76], [0.45, 0.73], [0.65, 0.8], [0.8, 0.9], [0.93, 0.92], [1, 0.9]],
    top: [[0, 0.41], [0.025, 0.47], [0.08, 0.52], [0.22, 0.6], [0.3, 0.66], [0.5, 0.73], [0.8, 0.9], [0.9, 0.93], [0.97, 0.955], [1, 0.93]],
    halfW: [[0, 0.83], [0.025, 0.9], [0.08, 0.94], [0.22, 1], [0.4, 0.93], [0.55, 0.92], [0.8, 1.0], [0.93, 0.98], [1, 0.94]],
    beltW: [[0, 0.72], [0.08, 0.82], [0.22, 0.92], [0.4, 0.84], [0.6, 0.86], [0.8, 0.94], [1, 0.88]],
    edgeW: [[0, 0.5], [0.08, 0.6], [0.22, 0.7], [0.3, 0.7], [0.45, 0.72], [0.6, 0.72], [0.8, 0.7], [1, 0.66]],
    edgeK: 0.5,
    gh: [
      { u: 0.3, base: true, side: 'glass', edge: 'trim', top: 'glass' },
      { u: 0.45, y: 1.15, w: 0.66, side: 'glass', edge: 'paint', top: 'paint' },
      { u: 0.565, y: 1.17, w: 0.67, side: 'trim', edge: 'paint', top: 'trim' },
      { u: 0.72, y: 1.04, w: 0.62, side: 'trim', edge: 'paint', top: 'trim' },
      { u: 0.9, base: true },
    ],
    rocker: 'trim',
  },
};

export const STYLE_IDS = Object.keys(STYLES);

// ---------------------------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------------------------

/**
 * Build a car's static geometry.
 * @returns {{ body:{geometry,keys}, glass:{geometry,keys}, ctx, info, tris }}
 *   body  – lower body + details: buckets paint / accent / trim / lamp (jdm: morph target = pop-ups up)
 *   glass – greenhouse: buckets paint / glass / trim (hidden in the cockpit view)
 *   ctx   – mount points & cabin data for spoilers / interior / lights (ground space)
 */
export function buildCar(spec, quality = 'medium') {
  const S = STYLES[spec.style] || STYLES.hatch;
  const d = spec.dims;
  const hw = d.width / 2, L = d.length, R = d.wheelRadius;
  const zfA = -d.wheelbase * (1 - d.frontWeight), zrA = d.wheelbase * d.frontWeight;
  const zF = zfA - S.ohF, zR = zF + L;
  const u2z = (u) => zF + u * L, z2u = (z) => (z - zF) / L;
  const lo = quality === 'low', hi = quality === 'high';
  const cv = {};
  for (const k of ['sill', 'shoulder', 'belt', 'top', 'halfW', 'beltW', 'edgeW', 'edgeK']) cv[k] = curve(S[k]);

  // ---------------- wheel arches ----------------
  const archR = R + S.archGap;
  const archSeg = lo ? 4 : hi ? 8 : 6;
  const axles = [zfA, zrA];
  const archY = (z) => {
    let y = -1;
    for (const za of axles) {
      const dz = z - za;
      if (Math.abs(dz) <= archR + 1e-6) y = Math.max(y, R + Math.sqrt(Math.max(0, archR * archR - dz * dz)));
    }
    return y;
  };

  // ---------------- stations ----------------
  // priorities: caps & greenhouse 3 > arch polygon 2 > arch feet 1.5 > style breaks 1
  const zs = [];
  const archZs = [];
  for (const za of axles) {
    for (let k = 0; k <= archSeg; k++) {
      const z = za - archR * Math.cos((k / archSeg) * Math.PI);
      zs.push({ z, pr: 2 }); archZs.push(z);
    }
    zs.push({ z: za - archR - 0.02, pr: 1.5 }, { z: za + archR + 0.02, pr: 1.5 });
  }
  const ghZ = S.gh.map((g) => u2z(g.u));
  for (const z of ghZ) zs.push({ z, pr: 3 });
  for (const u of S.breaks) zs.push({ z: u2z(u), pr: u === 0 || u === 1 ? 3 : 1 });
  zs.sort((a, b) => b.pr - a.pr);
  const stZ = [];
  for (const s of zs) {
    if (s.z < zF - 1e-6 || s.z > zR + 1e-6) continue;
    if (stZ.some((t) => Math.abs(t.z - s.z) < (t.pr === s.pr ? 0.006 : 0.035))) continue;
    stZ.push(s);
  }
  stZ.sort((a, b) => a.z - b.z);
  const zA = ghZ[0], zD = ghZ[ghZ.length - 1];

  const rawProfile = (z) => {
    const u = clamp(z2u(z), 0, 1);
    const w = hw * cv.halfW(u);
    let yb = cv.sill(u), yr = yb + S.rockerH;
    const ay = archY(z);
    const inArch = ay > yb + 1e-4;
    if (inArch) { yb = Math.max(yb, ay); yr = Math.max(yr, ay); }
    const ys = Math.max(cv.shoulder(u), yr + 0.035);
    const yt = Math.max(cv.belt(u), ys + 0.035);
    const ytop = cv.top(u);
    const ye = yt + (ytop - yt) * cv.edgeK(u);
    return {
      inArch,
      p: [[0, yb, z], [w * S.tuck, yb, z], [w * 0.985, yr, z], [w, ys, z], [hw * cv.beltW(u), yt, z], [hw * cv.edgeW(u), ye, z], [0, ytop, z]],
    };
  };
  const st = stZ.map((s) => ({ z: s.z, ...rawProfile(s.z) }));
  // inside the cabin the top edge (greenhouse base line) runs straight between greenhouse stations
  for (const s of st) {
    for (let g = 0; g < ghZ.length - 1; g++) {
      if (s.z > ghZ[g] + 1e-6 && s.z < ghZ[g + 1] - 1e-6) {
        const a = st.find((t) => Math.abs(t.z - ghZ[g]) < 1e-6), b = st.find((t) => Math.abs(t.z - ghZ[g + 1]) < 1e-6);
        if (a && b) {
          const t = (s.z - a.z) / (b.z - a.z);
          s.p[5] = lerp3(a.p[5], b.p[5], t);
          s.p[6] = lerp3(a.p[6], b.p[6], t);
          if (s.p[4][1] > s.p[5][1] - 0.005) s.p[4][1] = s.p[5][1] - 0.005;
        }
      }
    }
  }

  const body = new FlatBuilder();
  const gl = new FlatBuilder();

  // ---------------- lower body loft ----------------
  const nS = st.length;
  const ROCK = S.rocker === 'paint' ? ['paint', K.shade] : ['trim', K.black];
  for (let i = 0; i < nS - 1; i++) {
    const A = st[i], B = st[i + 1];
    const arch = A.inArch || B.inArch;
    const cabin = A.z >= zA - 1e-6 && B.z <= zD + 1e-6;
    for (let j = 0; j < 6; j++) {
      let key = 'paint', col = K.white;
      if (j === 0) { key = 'trim'; col = K.under; }
      else if (j === 1) { if (arch) { key = 'trim'; col = K.under; } else { key = ROCK[0]; col = ROCK[1]; } }
      else if (j === 5 && cabin) continue;
      const a = A.p[j], b = A.p[j + 1], c = B.p[j + 1], dd = B.p[j];
      body.tri(key, a, b, c, col); body.tri(key, a, c, dd, col);
      const ma = mirrorX(a), mb = mirrorX(b), mc = mirrorX(c), md = mirrorX(dd);
      body.tri(key, ma, mc, mb, col); body.tri(key, ma, md, mc, col);
    }
  }
  // end caps
  const cap = (s, dirZ) => {
    const pts = [...s.p, ...s.p.slice(1, 6).reverse().map(mirrorX)];
    let cy = 0;
    for (const p of pts) cy += p[1];
    cy /= pts.length;
    const c = [0, cy, s.z];
    for (let k = 0; k < pts.length; k++) body.triN('paint', c, pts[k], pts[(k + 1) % pts.length], [0, 0, dirZ]);
  };
  cap(st[0], -1);
  cap(st[nS - 1], 1);

  // ---------------- greenhouse ----------------
  const stAt = (z) => st.find((t) => Math.abs(t.z - z) < 1e-6);
  const gh = S.gh.map((g, gi) => {
    const z = ghZ[gi];
    const s = stAt(z);
    const P5 = s.p[5], P6 = s.p[6];
    let G;
    if (g.base) {
      const on = (x) => { const t = clamp(1 - x / P5[0], 0, 1); return lerp3(P5, P6, t); };
      G = [P5, on(P5[0] - 0.012), on(P5[0] - 0.012 - S.pillarW), P6];
      G = G.map((p) => [p[0], p[1] + 0.002, z]);
      G[0] = P5;
    } else {
      const x1 = hw * g.w;
      G = [P5, [x1, g.y - S.crown, z], [x1 - S.pillarW, g.y - S.crown * 0.4, z], [0, g.y, z]];
    }
    return { ...g, z, G };
  });
  const GK = { glass: K.white, paint: K.white, trim: K.black, accent: K.white };
  for (let i = 0; i < gh.length - 1; i++) {
    const A = gh[i], B = gh[i + 1];
    const keys = [A.side, A.edge, A.top];
    for (let j = 0; j < 3; j++) {
      const key = keys[j];
      const a = A.G[j], b = A.G[j + 1], c = B.G[j + 1], dd = B.G[j];
      gl.tri(key, a, b, c, GK[key]); gl.tri(key, a, c, dd, GK[key]);
      const ma = mirrorX(a), mb = mirrorX(b), mc = mirrorX(c), md = mirrorX(dd);
      gl.tri(key, ma, mc, mb, GK[key]); gl.tri(key, ma, md, mc, GK[key]);
    }
  }

  // window rubbers: thin black strips framing the side glass and the windscreen/back light edges
  const rubber = (A, B, j, t0, t1) => {
    const a = A.G[j], b = A.G[j + 1], c = B.G[j + 1], dd = B.G[j];
    const bil = (s, t) => lerp3(lerp3(a, b, t), lerp3(dd, c, t), s);
    const n = norm3(cross3(sub3(c, a), sub3(dd, b)));
    const q = [bil(0, t0), bil(0, t1), bil(1, t1), bil(1, t0)].map((p) => add3(p, n, 0.003));
    gl.quadN('trim', q[0], q[1], q[2], q[3], n, K.black);
    const m = q.map(mirrorX);
    gl.quadN('trim', m[0], m[1], m[2], m[3], [-n[0], n[1], n[2]], K.black);
  };
  for (let i = 0; i < gh.length - 1; i++) {
    const A = gh[i], B = gh[i + 1];
    if (A.side === 'glass') { rubber(A, B, 0, 0.9, 1); rubber(A, B, 0, 0, 0.06); }
    if (A.top === 'glass') rubber(A, B, 2, 0, 0.05);
  }

  // ---------------- detail API ----------------
  const span = (z) => {
    for (let i = 0; i < nS - 1; i++) if (z <= st[i + 1].z + 1e-9) return i;
    return nS - 2;
  };
  /** Point on the lower-body facet column j at z, parameter t (0 = point j … 1 = point j+1). */
  const surf = (z, j, t) => {
    const i = span(z);
    const A = st[i], B = st[i + 1];
    const s = clamp((z - A.z) / (B.z - A.z), 0, 1);
    const a = A.p[j], b = A.p[j + 1], c = B.p[j + 1], dd = B.p[j];
    const p = lerp3(lerp3(a, b, t), lerp3(dd, c, t), s);
    const n = norm3(cross3(sub3(c, a), sub3(dd, b)));
    return { p, n };
  };
  const prof = (z) => {
    const i = span(z);
    const A = st[i], B = st[i + 1];
    const s = clamp((z - A.z) / (B.z - A.z), 0, 1);
    return A.p.map((p, k) => lerp3(p, B.p[k], s));
  };

  /** Raised patch on lower-body facets: column j, z range, t range (numbers or [start, end] over z). */
  const facet = (fb, j, z0, z1, ta, tb, o = {}) => {
    const T = (t, g) => (Array.isArray(t) ? lerp(t[0], t[1], g) : t);
    const depth = o.depth ?? 0.008;
    const key = o.key || 'trim', col = o.col || K.black, lamp = o.lamp ?? -1;
    const quads = [];
    for (let i = 0; i < nS - 1; i++) {
      const A = st[i], B = st[i + 1];
      if (B.z <= z0 + 1e-6 || A.z >= z1 - 1e-6) continue;
      const s0 = Math.max(0, (z0 - A.z) / (B.z - A.z)), s1 = Math.min(1, (z1 - A.z) / (B.z - A.z));
      const g0 = (A.z + s0 * (B.z - A.z) - z0) / (z1 - z0), g1 = (A.z + s1 * (B.z - A.z) - z0) / (z1 - z0);
      const a = A.p[j], b = A.p[j + 1], c = B.p[j + 1], dd = B.p[j];
      const bil = (s, t) => lerp3(lerp3(a, b, t), lerp3(dd, c, t), s);
      const n = norm3(cross3(sub3(c, a), sub3(dd, b)));
      quads.push({ q: [bil(s0, T(ta, g0)), bil(s0, T(tb, g0)), bil(s1, T(tb, g1)), bil(s1, T(ta, g1))], n });
    }
    for (const side of o.mirror === false ? [1] : [1, -1]) {
      const M = side > 0 ? (p) => p : mirrorX;
      quads.forEach(({ q, n }, qi) => {
        const nn = side > 0 ? n : [-n[0], n[1], n[2]];
        const base = q.map(M);
        const top = base.map((p) => add3(p, nn, depth));
        fb.quadN(key, top[0], top[1], top[2], top[3], nn, col, lamp);
        if (depth > 0.0045) {
          const cen = lerp3(lerp3(base[0], base[2], 0.5), lerp3(top[0], top[2], 0.5), 0.5);
          const wall = (i0, i1) => {
            const mid = lerp3(base[i0], base[i1], 0.5);
            fb.quadN(key, base[i0], base[i1], top[i1], top[i0], sub3(mid, cen), o.wallCol || col, lamp);
          };
          wall(0, 3); wall(1, 2);
          if (qi === 0) wall(0, 1);
          if (qi === quads.length - 1) wall(2, 3);
        }
      });
    }
  };

  /** Raised polygon on an end cap ('front' | 'rear'); poly [[x, y], …] (right side, mirrored unless o.center). */
  const capPatch = (fb, end, poly, o = {}) => {
    const front = end === 'front';
    const z0 = front ? st[0].z : st[nS - 1].z;
    const dz = front ? -1 : 1;
    const depth = o.depth ?? 0.01;
    const key = o.key || 'trim', col = o.col || K.black, lamp = o.lamp ?? -1;
    const sides = o.center ? [1] : [1, -1];
    for (const sx of sides) {
      const base = poly.map(([x, y]) => [x * sx, y, z0 + dz * (o.inset ?? 0)]);
      const top = base.map((p) => [p[0], p[1], p[2] + dz * depth]);
      fb.polyN(key, top, [0, 0, dz], col, lamp);
      if (depth > 0.0045) {
        let cx = 0, cy = 0;
        for (const p of base) { cx += p[0]; cy += p[1]; }
        cx /= base.length; cy /= base.length;
        for (let k = 0; k < base.length; k++) {
          const k1 = (k + 1) % base.length;
          const mid = lerp3(base[k], base[k1], 0.5);
          fb.quadN(key, base[k], base[k1], top[k1], top[k], [mid[0] - cx, mid[1] - cy, 0], o.wallCol || col, lamp);
        }
      }
    }
  };

  /** Raised flare band following a wheel arch (axle 0 front / 1 rear). */
  const archFlare = (fb, ax, o = {}) => {
    const za = axles[ax];
    const key = o.key || 'trim', col = o.col || K.black;
    const th = o.thick ?? 0.035, h = o.height ?? 0.07;
    const pts = [];
    for (const z of archZs) {
      if (Math.abs(z - za) > archR + 1e-6) continue;
      const pr = prof(z);
      const p = pr[2];
      const ry = p[1] - R, rz = z - za;
      const rl = Math.hypot(ry, rz) || 1;
      const inner = [p[0] - 0.005, p[1], z];
      const lip = [p[0] + th, p[1] - 0.005, z];
      const out = [p[0] + 0.012, p[1] + (ry / rl) * h, z + (rz / rl) * h];
      pts.push({ inner, lip, out, rad: [0, ry / rl, rz / rl] });
    }
    for (const sx of [1, -1]) {
      const M = sx > 0 ? (p) => p : mirrorX;
      for (let k = 0; k < pts.length - 1; k++) {
        const A = pts[k], B = pts[k + 1];
        const rad = lerp3(A.rad, B.rad, 0.5);
        fb.quadN(key, M(A.inner), M(B.inner), M(B.lip), M(A.lip), [0, -rad[1], -rad[2]], col);
        fb.quadN(key, M(A.lip), M(B.lip), M(B.out), M(A.out), [sx, rad[1] * 0.6, rad[2] * 0.6], col);
      }
      const e0 = pts[0], e1 = pts[pts.length - 1];
      fb.triN(key, M(e0.inner), M(e0.lip), M(e0.out), [0, 0, -1], col);
      fb.triN(key, M(e1.inner), M(e1.lip), M(e1.out), [0, 0, 1], col);
    }
  };

  /** Door mirrors on the belt ledge, `zm` = z of the mirror. */
  const mirrors = (fb, zm, o = {}) => {
    const p = prof(zm);
    const P4 = p[4];
    const x0 = P4[0] - 0.02, x1 = P4[0] + (o.reach ?? 0.17);
    const y = P4[1] + (o.lift ?? 0.07);
    const len = 0.11, hgt = o.h ?? 0.09;
    for (const sx of [1, -1]) {
      const f = { o: [0, y, zm], u: [0, 0, 1], v: [0, 1, 0], w: [sx, 0, 0] };
      // housing (paint) – wedge: narrower towards the car
      prism(fb, o.key || 'paint', f, chamferRect(len / 2, hgt / 2, 0.025), x0 + (x1 - x0) * 0.35, x1, { col: K.white, top: 1 });
      // stalk
      prism(fb, 'trim', { o: [0, y - hgt * 0.25, zm + 0.01], u: [0, 0, 1], v: [0, 1, 0], w: [sx, 0, 0] },
        chamferRect(0.035, 0.018, 0), x0, x0 + (x1 - x0) * 0.4, { col: K.black });
      // glass (faces back)
      const zg = zm + len / 2 + 0.003;
      const xa = (x0 + (x1 - x0) * 0.42) * sx, xb = (x1 - 0.018) * sx;
      fb.quadN('trim', [xa, y - hgt * 0.36, zg], [xb, y - hgt * 0.36, zg], [xb, y + hgt * 0.36, zg], [xa, y + hgt * 0.36, zg], [0, 0, 1], K.mirror);
      if (sx > 0) mirrorGlass = { pos: [(xa + xb) / 2, y, zg + 0.002], w: Math.abs(xb - xa), h: hgt * 0.72 };
    }
  };
  let mirrorGlass = null;

  /** Small prism standing on a lower-body facet (handles, fuel cap, badges); poly in (along z, up). */
  const surfPrism = (fb, z, j, t, poly, d0, d1, o = {}) => {
    const sp = surf(z, j, t);
    const n = sp.n;
    const u = norm3([-n[0] * n[2], -n[1] * n[2], 1 - n[2] * n[2]]);
    const v = cross3(n, u);
    for (const sx of o.mirror === false ? [1] : [1, -1]) {
      const M = (q) => [q[0] * sx, q[1], q[2]];
      prism(fb, o.key || 'trim', { o: M(sp.p), u: M(u), v: M(v), w: M(n) }, poly, d0, d1, o);
    }
  };

  const ghAt = (z) => {
    for (let i = 0; i < gh.length - 1; i++) {
      if (z <= gh[i + 1].z + 1e-9) {
        const t = clamp((z - gh[i].z) / (gh[i + 1].z - gh[i].z), 0, 1);
        return gh[i].G.map((p, k) => lerp3(p, gh[i + 1].G[k], t));
      }
    }
    return gh[gh.length - 1].G;
  };

  const api = {
    S, d, hw, L, R, zF, zR, zfA, zrA, u2z, z2u, lo, hi, st, gh, ghAt, archR, axles,
    prof, surf, archY,
    facet: (...a) => facet(body, ...a),
    cap: (...a) => capPatch(body, ...a),
    flare: (...a) => archFlare(body, ...a),
    mirrors: (...a) => mirrors(body, ...a),
    onSurf: (...a) => surfPrism(body, ...a),
    body, gl,
  };
  const ctx = { zF, zR, zfA, zrA, zA, zD, hw, R, archR, gh, st, prof, ghAt, style: spec.style, mount: S.mount };
  DETAILS[spec.style] ? DETAILS[spec.style](api, ctx) : DETAILS.hatch(api, ctx);
  commonDetails(api, ctx, S, spec);
  ctx.mirrorGlass = mirrorGlass; // right door mirror glass rect (ground space); left = mirrored x
  // roof stripes (accent) on painted greenhouse top spans; part of the body mesh so the cockpit
  // view (greenhouse hidden) doesn't show them – they face up and are culled from inside anyway
  if (ctx.stripes) {
    const [x0, x1] = ctx.stripes;
    for (let i = 0; i < gh.length - 1; i++) {
      const A = gh[i], B = gh[i + 1];
      if (A.top !== 'paint') continue;
      const P = (S, x) => lerp3(S.G[2], S.G[3], clamp(1 - x / S.G[2][0], 0, 1));
      for (const sx of [1, -1]) {
        const M = sx > 0 ? (p) => p : mirrorX;
        const q = [P(A, x1), P(A, x0), P(B, x0), P(B, x1)].map((p) => M([p[0], p[1] + 0.004, p[2]]));
        body.quadN('accent', q[0], q[1], q[2], q[3], [0, 1, 0], K.white);
      }
    }
  }

  // ---------------- mount points (spoilers) & lamp anchors ----------------
  if (S.mount === 'roof') {
    const g = gh[gh.length - 2];
    ctx.spoiler = { kind: 'roof', z: g.z, y: g.G[3][1], w: g.G[1][0], yEdge: g.G[1][1], zEnd: zD, yEnd: gh[gh.length - 1].G[3][1] };
  } else {
    const zt = zR - 0.035;
    const p = prof(zt);
    ctx.spoiler = { kind: 'deck', z: zt, y: p[6][1], w: p[4][0], yEdge: p[5][1], zStart: zD };
  }
  const front = prof(zF + 0.05);
  ctx.headY = ctx.headY ?? (front[4][1] - 0.06);
  ctx.headZ = ctx.headZ ?? zF;
  ctx.headX = ctx.headX ?? hw * 0.6;

  const bodyBuilt = body.build(['paint', 'accent', 'trim', 'lamp']);
  const glassBuilt = gl.build(['paint', 'glass', 'trim']);
  return {
    body: bodyBuilt, glass: glassBuilt, ctx,
    info: { zF, zR, headY: ctx.headY },
    tris: body.triangles() + gl.triangles(),
  };
}

// ---------------------------------------------------------------------------------------------
// Style details
// ---------------------------------------------------------------------------------------------
const OUT = 0.012; // lens depth above the surface

function lamp(api, kind, o) {
  return { key: 'lamp', col: K[kind], lamp: LAMP[kind === 'rev' ? 'reverse' : kind], depth: OUT, ...o };
}

/** Common: number plate on a cap. */
function plate(api, end, y, w = 0.26, h = 0.1) {
  api.cap(end, [[-w, y - h], [w, y - h], [w, y + h], [-w, y + h]], { center: true, col: K.plate, depth: 0.012, wallCol: K.dark });
  // blue band + a few blocky "characters"
  api.cap(end, [[-w + 0.006, y - h + 0.008], [-w + 0.04, y - h + 0.008], [-w + 0.04, y + h - 0.008], [-w + 0.006, y + h - 0.008]], { center: true, col: K.blue, depth: 0.0135 });
  const cw = (2 * w - 0.08) / 6;
  for (let k = 0; k < 5; k++) {
    if (k === 2) continue;
    const x0 = -w + 0.06 + k * cw * 1.18;
    api.cap(end, [[x0, y - h * 0.5], [x0 + cw * 0.7, y - h * 0.5], [x0 + cw * 0.7, y + h * 0.5], [x0, y + h * 0.5]], { center: true, col: K.dark, depth: 0.0135 });
  }
}

/** Thin raised strip(s) on a cap: grille slats. */
function slats(api, end, x0, x1, ys, h = 0.009, col = K.grey) {
  for (const y of ys) api.cap(end, [[x0, y - h], [x1, y - h], [x1, y + h], [x0, y + h]], { center: true, col, depth: 0.014, wallCol: K.black });
}

const SEAM = [0.012, 0.013, 0.015];
const SD = 0.0025; // seam lift
/** Door / panel shut line: thin dark strip across facet columns j0..j1 at z. */
function seam(api, z, j0 = 2, j1 = 4, w = 0.006) {
  for (let j = j0; j <= j1; j++) api.facet(j, z - w, z + w, 0.0, 1.0, { col: SEAM, depth: SD });
}

/** Crisp shared details: door seams, handles, hood/boot lines, fuel cap, wipers, belt rubber. */
function commonDetails(a, ctx, S, spec) {
  const { zfA, zrA, archR, gh, body, hw } = a;
  const four = spec.style === 'hatch' || spec.style === 'rally';
  const zDoor0 = Math.max(zfA + archR + 0.07, ctx.zA - 0.08);
  const bSt = gh.find((g) => g.side === 'trim' && !g.base);
  const zB = bSt ? (bSt.z + gh[gh.indexOf(bSt) + 1].z) / 2 : null;
  const zDoor1 = four ? zrA - archR - 0.05 : Math.min(zrA - archR - 0.07, zDoor0 + 1.2);
  const doors = four && zB ? [[zDoor0, zB - 0.03], [zB + 0.03, zDoor1]] : [[zDoor0, zDoor1]];
  for (const [z0, z1] of doors) {
    seam(a, z0); seam(a, z1);
    // handle: small block near the rear edge, under the belt
    const hz = z1 - 0.14;
    const chrome = spec.style === 'muscle';
    a.onSurf(hz, 3, 0.72, chamferRect(0.055, 0.013, 0.006), 0, 0.016, { col: chrome ? K.chrome : K.dark });
  }
  // lower door edge line just above the rocker
  for (const [z0, z1] of doors) a.facet(2, z0, z1, 0.04, 0.075, { col: SEAM, depth: SD });
  // hood shut line (cowl) and boot/hatch line
  a.facet(5, ctx.zA - 0.07, ctx.zA - 0.058, 0, 1, { col: SEAM, depth: SD });
  a.facet(4, ctx.zA - 0.07, ctx.zA - 0.058, 0, 1, { col: SEAM, depth: SD });
  if (S.mount === 'deck') {
    a.facet(5, ctx.zD + 0.05, ctx.zD + 0.062, 0, 1, { col: SEAM, depth: SD });
    a.facet(4, ctx.zD + 0.05, ctx.zD + 0.062, 0, 1, { col: SEAM, depth: SD });
  }
  // fuel cap (right rear quarter)
  const fz = zrA - archR * 0.15;
  a.onSurf(fz, 3, 0.5, ngon(8, 0.058, Math.PI / 8), 0, 0.003, { col: SEAM, mirror: false });
  a.onSurf(fz, 3, 0.5, ngon(8, 0.048, Math.PI / 8), 0, 0.006, { key: 'paint', col: K.white, mirror: false });
  // belt rubber along the side glass (inner part of the ledge)
  for (let i = 0; i < gh.length - 1; i++) {
    if (gh[i].side !== 'glass') continue;
    a.facet(4, gh[i].z, gh[i + 1].z, 0.45, 1.0, { col: K.black, depth: 0.003 });
  }
  // wipers lying on the windscreen base (body mesh → also visible from the cockpit)
  const A = gh[0], B = gh[1];
  const ws = (x, s) => {
    const at = (G) => { const t = clamp(1 - Math.abs(x) / G[2][0], 0, 1); return lerp3(G[2], G[3], t); };
    const pA = at(A.G), pB = at(B.G);
    const p = lerp3(pA, pB, s);
    return [x, p[1], p[2]];
  };
  const wn = norm3(cross3([1, 0, 0], sub3(ws(0, 1), ws(0, 0)))); // windscreen normal (up/forward)
  const W = A.G[2][0];
  for (const [xp, len] of [[0.3 * W, 0.62 * W], [-0.36 * W, 0.56 * W]]) {
    const p0 = add3(ws(xp, 0.06), wn, 0.018), p1 = add3(ws(xp - len, 0.15), wn, 0.014);
    bar(body, 'trim', p0, p1, 0.016, 0.012, { up: wn, col: K.black });
    cyl(body, 'trim', add3(ws(xp, 0.05), wn, 0.012), wn, 0.018, 0.02, 6, { col: K.dark });
  }
  void hw;
}

/** Common: exhaust tip (n-gon tube) at the rear, x position, y height. */
function exhaust(api, x, y, r = 0.045, n = 6, len = 0.16) {
  const z = api.zR;
  cyl(api.body, 'trim', [x, y, z - len / 2 + 0.06], [0, 0, 1], r, len, n, { col: K.chrome, topCol: K.black });
}

/** Third brake light: small lamp bar at the top of the rear glass (hatch) or on the deck lid. */
function thirdBrake(a, ctx) {
  const g = ctx.gh[ctx.gh.length - 2], e = ctx.gh[ctx.gh.length - 1];
  const z = lerp(g.z, e.z, 0.06), y = lerp(g.G[3][1], e.G[3][1], 0.06);
  box(a.body, 'lamp', 0, y + 0.012, z + 0.01, 0.34, 0.03, 0.03, { col: K.brake, lamp: LAMP.brake, ch: 0.008 });
}

const DETAILS = {
  // ------------------------------------------------------------------ Kite GTi (hatch)
  hatch(a, ctx) {
    const { hw, zF, zR, body } = a;
    const f0 = a.prof(zF);
    const yTop = f0[6][1];
    // headlights: wide wedge lamps on the nose face, wrapping onto the corner facet
    a.cap('front', [[0.34 * hw, yTop - 0.15], [0.83 * hw, yTop - 0.12], [0.8 * hw, yTop - 0.035], [0.4 * hw, yTop - 0.05]], { col: K.black, depth: 0.006 });
    a.cap('front', [[0.37 * hw, yTop - 0.135], [0.8 * hw, yTop - 0.11], [0.77 * hw, yTop - 0.05], [0.42 * hw, yTop - 0.062]], lamp(a, 'head', { depth: 0.016 }));
    a.facet(3, zF, zF + 0.1, 0.55, 0.98, lamp(a, 'amber', { depth: 0.01 }));
    for (const xr of [0.5, 0.67]) a.cap('front', ngon(8, 0.032, Math.PI / 8).map(([x, y]) => [xr * hw + x, yTop - 0.092 + y]), lamp(a, 'head', { depth: 0.026 }));
    // grille band between the lamps + lower intake + lip
    a.cap('front', [[-0.3 * hw, yTop - 0.14], [0.3 * hw, yTop - 0.14], [0.27 * hw, yTop - 0.06], [-0.27 * hw, yTop - 0.06]], { center: true, col: K.black, depth: 0.008 });
    a.cap('front', [[-0.62 * hw, 0.3], [0.62 * hw, 0.3], [0.56 * hw, 0.46], [-0.56 * hw, 0.46]], { center: true, col: K.black, depth: 0.006 });
    plate(a, 'front', 0.395, 0.22, 0.055);
    slats(a, 'front', -0.27 * hw, 0.27 * hw, [yTop - 0.118, yTop - 0.087], 0.008, K.mid);
    box(body, 'trim', 0, 0.255, zF + 0.05, hw * 1.6, 0.05, 0.16, { col: K.black, ch: 0.015 });
    // fog lamps
    for (const sx of [1, -1]) cyl(body, 'lamp', [sx * 0.75 * hw, 0.36, zF - 0.003], [0, 0, 1], 0.04, 0.02, 8, { col: K.head, lamp: LAMP.head });
    // tail: lamp clusters on the rear corners wrapping round the side
    const r0 = a.prof(zR);
    const yt = r0[4][1];
    a.cap('rear', [[-0.92 * hw, yt - 0.25], [0.92 * hw, yt - 0.25], [0.92 * hw, yt - 0.02], [-0.92 * hw, yt - 0.02]], { center: true, col: K.black, depth: 0.006 });
    a.cap('rear', [[0.5 * hw, yt - 0.235], [0.91 * hw, yt - 0.235], [0.91 * hw, yt - 0.035], [0.56 * hw, yt - 0.035]], lamp(a, 'tail', { depth: 0.016 }));
    a.cap('rear', [[0.53 * hw, yt - 0.22], [0.64 * hw, yt - 0.22], [0.64 * hw, yt - 0.15], [0.545 * hw, yt - 0.15]], lamp(a, 'rev', { depth: 0.022 }));
    a.cap('rear', [[0.7 * hw, yt - 0.22], [0.89 * hw, yt - 0.22], [0.89 * hw, yt - 0.17], [0.7 * hw, yt - 0.17]], lamp(a, 'amber', { depth: 0.022 }));
    a.facet(3, zR - 0.14, zR, 0.2, 0.97, lamp(a, 'tail', { depth: 0.014 }));
    plate(a, 'rear', yt - 0.36, 0.22, 0.06);
    thirdBrake(a, ctx);
    a.cap('rear', [[-0.92 * hw, 0.27], [0.92 * hw, 0.27], [0.9 * hw, 0.4], [-0.9 * hw, 0.4]], { center: true, col: K.black, depth: 0.012 });
    exhaust(a, -0.45 * hw, 0.3, 0.045, 8);
    exhaust(a, -0.32 * hw, 0.3, 0.045, 8);
    // side: accent stripe along the lower doors, mirrors
    a.facet(2, a.zfA + a.archR + 0.08, a.zrA - a.archR - 0.08, 0.12, 0.3, { key: 'accent', col: K.white, depth: 0.004 });
    a.mirrors(ctx.zA + 0.13);
    a.flare(0, { key: 'paint', col: K.white, thick: 0.02, height: 0.05 });
    a.flare(1, { key: 'paint', col: K.white, thick: 0.02, height: 0.05 });
    ctx.headY = yTop - 0.09;
  },

  // ------------------------------------------------------------------ Vanta RS (coupe)
  coupe(a, ctx) {
    const { hw, zF, zR, body } = a;
    const z1 = a.st[1].z;
    // sharp swept headlamps on the nose slope (top column + corner)
    a.facet(4, zF, z1 + 0.16, [0.05, 0.2], [0.95, 0.95], { col: K.black, depth: 0.006 });
    a.facet(4, zF + 0.01, z1 + 0.12, [0.12, 0.3], [0.9, 0.9], lamp(a, 'head', { depth: 0.014 }));
    a.facet(3, zF, z1 + 0.1, [0.4, 0.75], [0.97, 0.97], lamp(a, 'head', { depth: 0.012 }));
    // big lower grille + side intakes + splitter
    const f0 = a.prof(zF);
    const yT = f0[6][1];
    a.cap('front', [[-0.5 * hw, 0.24], [0.5 * hw, 0.24], [0.42 * hw, yT - 0.07], [-0.42 * hw, yT - 0.07]], { center: true, col: K.black, depth: 0.006 });
    a.cap('front', [[0.58 * hw, 0.24], [0.8 * hw, 0.24], [0.78 * hw, 0.36], [0.62 * hw, 0.33]], { col: K.black, depth: 0.006 });
    slats(a, 'front', -0.42 * hw, 0.42 * hw, [0.39, 0.43], 0.008, K.grey);
    plate(a, 'front', 0.3, 0.19, 0.05);
    box(body, 'trim', 0, 0.19, zF + 0.09, hw * 1.7, 0.035, 0.24, { col: K.black, ch: 0.012 });
    // rear: slim full-width tail bar + corner blocks
    const r0 = a.prof(zR);
    const yt = r0[4][1];
    a.cap('rear', [[-0.84 * hw, yt - 0.1], [0.84 * hw, yt - 0.1], [0.84 * hw, yt - 0.04], [-0.84 * hw, yt - 0.04]], { center: true, col: K.black, depth: 0.008 });
    a.cap('rear', [[0.5 * hw, yt - 0.095], [0.83 * hw, yt - 0.095], [0.83 * hw, yt - 0.045], [0.5 * hw, yt - 0.045]], lamp(a, 'tail', { depth: 0.016 }));
    a.cap('rear', [[-0.48 * hw, yt - 0.085], [0.48 * hw, yt - 0.085], [0.48 * hw, yt - 0.055], [-0.48 * hw, yt - 0.055]], { ...lamp(a, 'tail', { depth: 0.012 }), center: true });
    a.cap('rear', [[0.38 * hw, yt - 0.2], [0.46 * hw, yt - 0.2], [0.46 * hw, yt - 0.15], [0.38 * hw, yt - 0.15]], lamp(a, 'rev', { depth: 0.012 }));
    a.cap('rear', [[0.72 * hw, yt - 0.09], [0.82 * hw, yt - 0.09], [0.82 * hw, yt - 0.05], [0.72 * hw, yt - 0.05]], lamp(a, 'amber', { depth: 0.02 }));
    a.facet(3, zR - 0.1, zR, 0.45, 0.95, lamp(a, 'tail', { depth: 0.01 }));
    plate(a, 'rear', yt - 0.22, 0.21, 0.06);
    // diffuser
    a.cap('rear', [[-0.7 * hw, 0.27], [0.7 * hw, 0.27], [0.66 * hw, 0.39], [-0.66 * hw, 0.39]], { center: true, col: K.black, depth: 0.01 });
    for (const sx of [1, -1]) { exhaust(a, sx * 0.55 * hw, 0.33, 0.04, 8); exhaust(a, sx * 0.43 * hw, 0.33, 0.04, 8); }
    for (const x of [-0.25, 0, 0.25]) box(body, 'trim', x * hw, 0.2, zR - 0.15, 0.02, 0.1, 0.3, { col: K.black });
    // side skirts + vents behind the front wheels
    a.facet(2, a.zfA + a.archR + 0.04, a.zfA + a.archR + 0.3, [0.35, 0.45], [0.6, 0.7], { col: K.black, depth: 0.006 });
    a.mirrors(ctx.zA + 0.16, { reach: 0.16 });
    a.flare(1, { key: 'paint', col: K.white, thick: 0.03, height: 0.06 });
    ctx.headY = a.surf(zF + 0.05, 4, 0.5).p[1];
  },

  // ------------------------------------------------------------------ Brute 455 (muscle)
  muscle(a, ctx) {
    const { hw, zF, zR, body } = a;
    const f0 = a.prof(zF);
    const yT = f0[6][1];
    // full-width grille with quad octagonal lamps
    a.cap('front', [[-0.93 * hw, yT - 0.27], [0.93 * hw, yT - 0.27], [0.93 * hw, yT - 0.03], [-0.93 * hw, yT - 0.03]], { center: true, col: K.black, depth: 0.004 });
    for (let k = 0; k < 4; k++) {
      const y = yT - 0.09 - k * 0.055;
      a.cap('front', [[-0.28 * hw, y - 0.008], [0.28 * hw, y - 0.008], [0.28 * hw, y + 0.008], [-0.28 * hw, y + 0.008]], { center: true, col: K.chrome, depth: 0.01, inset: 0.004 });
    }
    for (const xr of [0.5, 0.76]) {
      const c = [xr * hw, yT - 0.15];
      const poly = ngon(8, 0.085, Math.PI / 8).map(([x, y]) => [c[0] + x, c[1] + y]);
      a.cap('front', poly, { col: K.chrome, depth: 0.012, inset: 0.004 });
      a.cap('front', ngon(8, 0.066, Math.PI / 8).map(([x, y]) => [c[0] + x, c[1] + y]), lamp(a, 'head', { depth: 0.022, inset: 0.004 }));
    }
    // chrome bumpers
    box(body, 'trim', 0, yT - 0.34, zF + 0.02, hw * 1.98, 0.09, 0.12, { col: K.chrome, ch: 0.025 });
    box(body, 'trim', 0, 0.23, zF + 0.06, hw * 1.7, 0.06, 0.1, { col: K.black, ch: 0.01 });
    for (const sx of [1, -1]) box(body, 'lamp', sx * 0.62 * hw, yT - 0.34, zF - 0.045, 0.16, 0.04, 0.02, { col: K.amber, lamp: LAMP.amber });
    plate(a, 'front', yT - 0.45, 0.2, 0.055);
    a.facet(2, a.zfA + a.archR + 0.02, a.zrA - a.archR - 0.02, 0.05, 0.1, { col: K.chrome, depth: 0.004 });
    // hood scoop + stripes
    const zs0 = zF + 0.5, zs1 = zF + 1.15;
    const hy = a.prof(zs0)[6][1];
    prism(body, 'paint', { o: [0, hy - 0.01, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] },
      [[-0.32, zs0 + 0.08], [0.32, zs0 + 0.08], [0.36, zs1], [-0.36, zs1]], 0, 0.075, { top: 0.86, shift: [0, 0.03], col: K.white });
    box(body, 'trim', 0, hy + 0.035, zs0 + 0.11, 0.5, 0.05, 0.02, { col: K.black });
    // twin stripes over hood, roof (see roofStripes) and deck
    const ts = (x) => 1 - x / (0.81 * hw);
    a.facet(5, zF, ctx.zA, ts(0.17), ts(0.05), { key: 'accent', col: K.white, depth: 0.003 });
    a.facet(5, ctx.zD, zR, ts(0.17), ts(0.05), { key: 'accent', col: K.white, depth: 0.003 });
    // rear: wide red lamp bar in a black panel, chrome bumper
    const r0 = a.prof(zR);
    const yt = r0[4][1];
    a.cap('rear', [[-0.94 * hw, yt - 0.2], [0.94 * hw, yt - 0.2], [0.94 * hw, yt - 0.04], [-0.94 * hw, yt - 0.04]], { center: true, col: K.black, depth: 0.006 });
    for (const sx of [1, -1]) {
      a.cap('rear', [[sx * 0.2 * hw, yt - 0.18], [sx * 0.9 * hw, yt - 0.18], [sx * 0.9 * hw, yt - 0.06], [sx * 0.2 * hw, yt - 0.06]], { ...lamp(a, 'tail', { depth: 0.014 }), center: true });
      a.cap('rear', [[sx * 0.08 * hw, yt - 0.16], [sx * 0.17 * hw, yt - 0.16], [sx * 0.17 * hw, yt - 0.08], [sx * 0.08 * hw, yt - 0.08]], { ...lamp(a, 'rev', { depth: 0.014 }), center: true });
    }
    box(body, 'trim', 0, yt - 0.3, zR + 0.0, hw * 1.98, 0.08, 0.12, { col: K.chrome, ch: 0.025 });
    plate(a, 'rear', yt - 0.42, 0.22, 0.065);
    exhaust(a, 0.72 * hw, 0.28, 0.055, 8, 0.2);
    exhaust(a, -0.72 * hw, 0.28, 0.055, 8, 0.2);
    a.mirrors(ctx.zA + 0.2, { reach: 0.15, h: 0.08 });
    a.flare(1, { key: 'paint', col: K.white, thick: 0.025, height: 0.05 });
    ctx.headY = yT - 0.15;
    ctx.stripes = [0.05, 0.17];
  },

  // ------------------------------------------------------------------ Dune R4 (rally)
  rally(a, ctx) {
    const { hw, zF, zR, body } = a;
    const f0 = a.prof(zF);
    const yTop = f0[6][1];
    a.cap('front', [[0.38 * hw, yTop - 0.14], [0.82 * hw, yTop - 0.12], [0.8 * hw, yTop - 0.035], [0.42 * hw, yTop - 0.05]], { col: K.black, depth: 0.006 });
    a.cap('front', [[0.41 * hw, yTop - 0.125], [0.79 * hw, yTop - 0.11], [0.77 * hw, yTop - 0.05], [0.45 * hw, yTop - 0.062]], lamp(a, 'head', { depth: 0.016 }));
    a.cap('front', [[-0.34 * hw, yTop - 0.13], [0.34 * hw, yTop - 0.13], [0.3 * hw, yTop - 0.05], [-0.3 * hw, yTop - 0.05]], { center: true, col: K.black, depth: 0.008 });
    slats(a, 'front', -0.3 * hw, 0.3 * hw, [yTop - 0.11, yTop - 0.08], 0.008, K.mid);
    for (const xr of [0.53, 0.68]) a.cap('front', ngon(8, 0.03, Math.PI / 8).map(([x, y]) => [xr * hw + x, yTop - 0.087 + y]), lamp(a, 'head', { depth: 0.026 }));
    a.cap('front', [[-0.8 * hw, 0.36], [0.8 * hw, 0.36], [0.7 * hw, yTop - 0.2], [-0.7 * hw, yTop - 0.2]], { center: true, col: K.black, depth: 0.006 });
    // light pod: 4 octagon spot lamps on a black bar in front of the grille
    const yp = yTop - 0.24;
    box(body, 'trim', 0, yp, zF - 0.06, hw * 1.45, 0.05, 0.04, { col: K.black, ch: 0.01 });
    for (const x of [-0.6, -0.2, 0.2, 0.6]) {
      cyl(body, 'trim', [x * hw, yp + 0.02, zF - 0.1], [0, 0, 1], 0.095, 0.09, 8, { col: K.black });
      cyl(body, 'lamp', [x * hw, yp + 0.02, zF - 0.148], [0, 0, 1], 0.078, 0.012, 8, { col: K.head, lamp: LAMP.head });
    }
    // skid plate
    prism(body, 'trim', { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] },
      [[-0.7 * hw, zF - 0.02], [0.7 * hw, zF - 0.02], [0.75 * hw, zF + 0.55], [-0.75 * hw, zF + 0.55]], 0.22, 0.25, { col: K.mid });
    // tail
    const r0 = a.prof(zR);
    const yt = r0[4][1];
    a.cap('rear', [[0.52 * hw, yt - 0.25], [0.91 * hw, yt - 0.25], [0.9 * hw, yt - 0.03], [0.58 * hw, yt - 0.03]], lamp(a, 'tail', { depth: 0.016 }));
    a.cap('rear', [[0.55 * hw, yt - 0.235], [0.66 * hw, yt - 0.235], [0.66 * hw, yt - 0.165], [0.565 * hw, yt - 0.165]], lamp(a, 'rev', { depth: 0.022 }));
    a.cap('rear', [[0.71 * hw, yt - 0.235], [0.89 * hw, yt - 0.235], [0.89 * hw, yt - 0.18], [0.71 * hw, yt - 0.18]], lamp(a, 'amber', { depth: 0.022 }));
    a.facet(3, zR - 0.12, zR, 0.2, 0.97, lamp(a, 'tail', { depth: 0.014 }));
    thirdBrake(a, ctx);
    plate(a, 'rear', yt - 0.32, 0.22, 0.06);
    a.cap('rear', [[-0.92 * hw, 0.34], [0.92 * hw, 0.34], [0.9 * hw, 0.47], [-0.9 * hw, 0.47]], { center: true, col: K.black, depth: 0.012 });
    exhaust(a, -0.5 * hw, 0.36, 0.06, 8, 0.2);
    // black arch flares, roof scoop, mud flaps, rally roundels
    a.flare(0, { thick: 0.06, height: 0.09 });
    a.flare(1, { thick: 0.06, height: 0.09 });
    // roof scoop following the roof slope (its base must stay above the cabin liner)
    const g1 = ctx.gh[1];
    const sz0 = g1.z + 0.06, sz1 = g1.z + 0.5;
    const ry0 = ctx.ghAt(sz0)[3][1], ry1 = ctx.ghAt(sz1)[3][1];
    const sv = norm3([0, ry1 - ry0, sz1 - sz0]), sl = Math.hypot(ry1 - ry0, sz1 - sz0);
    prism(body, 'trim', { o: [0, ry0 - 0.004, sz0], u: [1, 0, 0], v: sv, w: cross3(sv, [1, 0, 0]) },
      [[-0.2, 0], [0.2, 0], [0.24, sl], [-0.24, sl]], 0, 0.07, { top: 0.85, shift: [0, 0.04], col: K.black });
    for (const ax of [0, 1]) {
      const z = a.axles[ax] + a.archR + 0.03;
      for (const sx of [1, -1]) box(body, 'trim', sx * (a.d.trackFront / 2), 0.2, z, a.d.wheelWidth + 0.06, 0.24, 0.015, { col: K.black });
    }
    const zm = (a.zfA + a.zrA) / 2 - 0.15;
    for (const sx of [1, -1]) {
      const s = a.surf(zm, 2, 0.6);
      const f = { o: add3([s.p[0] * sx, s.p[1], s.p[2]], [s.n[0] * sx, s.n[1], s.n[2]], 0.004), u: [0, 0, 1], v: [0, 1, 0], w: [s.n[0] * sx, s.n[1], s.n[2]] };
      prism(body, 'accent', f, ngon(8, 0.17, Math.PI / 8), 0, 0.004, { col: K.white, caps: 'top' });
    }
    a.facet(2, a.zfA + a.archR + 0.05, a.zrA - a.archR - 0.05, 0.05, 0.16, { key: 'accent', col: K.white, depth: 0.004 });
    a.mirrors(ctx.zA + 0.13);
    ctx.headY = yTop - 0.09;
  },

  // ------------------------------------------------------------------ Kaze R (jdm)
  jdm(a, ctx) {
    const { hw, zF, zR, body } = a;
    const f0 = a.prof(zF);
    const yT = f0[6][1];
    // knife nose: slim intake, amber corner lamps, black lip
    a.cap('front', [[-0.55 * hw, 0.25], [0.55 * hw, 0.25], [0.5 * hw, yT - 0.08], [-0.5 * hw, yT - 0.08]], { center: true, col: K.black, depth: 0.006 });
    a.cap('front', [[0.62 * hw, yT - 0.11], [0.82 * hw, yT - 0.1], [0.8 * hw, yT - 0.045], [0.64 * hw, yT - 0.05]], lamp(a, 'amber', { depth: 0.012 }));
    a.cap('front', [[0.62 * hw, yT - 0.18], [0.8 * hw, yT - 0.17], [0.8 * hw, yT - 0.13], [0.62 * hw, yT - 0.135]], lamp(a, 'head', { depth: 0.012 }));
    box(body, 'trim', 0, 0.185, zF + 0.055, hw * 1.66, 0.03, 0.16, { col: K.black, ch: 0.01 });
    slats(a, 'front', -0.48 * hw, 0.48 * hw, [0.3, 0.345], 0.008, K.grey);
    // pop-up headlamps: closed = flush lid on the hood, open (morph) = lifted, lens facing forward
    const zc0 = zF + 0.3, zc1 = zF + 0.56;
    const x0 = 0.4 * hw, x1 = 0.8 * hw;
    for (const sx of [1, -1]) {
      const pa = a.surf(zc0, 5, 0.12).p, pb = a.surf(zc1, 5, 0.12).p;
      const ya = pa[1], yb = pb[1];
      // lid seam (black outline) below the lid
      prism(body, 'trim', { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] },
        [[sx * (x0 - 0.012), zc0 - 0.012], [sx * (x1 + 0.012), zc0 - 0.012], [sx * (x1 + 0.012), zc1 + 0.012], [sx * (x0 - 0.012), zc1 + 0.012]].map(([x, z]) => [x, z]),
        Math.min(ya, yb) - 0.003, Math.min(ya, yb) + 0.0, { caps: 'none', col: K.black });
      const slope = Math.atan2(ya - yb, zc1 - zc0); // hood falls towards the nose
      const hinge = [0, ya, zc0];
      const lift = 0.12;
      const morph = (p) => {
        const dy = p[1] - hinge[1], dz = p[2] - hinge[2];
        const ang = -slope; // rotate the unit level
        const c = Math.cos(ang), s = Math.sin(ang);
        return [p[0], hinge[1] + dy * c - dz * s + lift, hinge[2] + dy * s + dz * c + 0.03];
      };
      body.withMorph(morph, () => {
        const f = { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] };
        // unit body: lid = paint top, 0.11 tall box sunk under the hood
        const poly = [[sx * x0, zc0], [sx * x1, zc0], [sx * x1, zc1], [sx * x0, zc1]];
        const yl = (z) => lerp(ya, yb, (z - zc0) / (zc1 - zc0)) + 0.004;
        const P = (x, z, dy) => [x, yl(z) + dy, z];
        const lidT = poly.map(([x, z]) => P(x, z, 0));
        const lidB = poly.map(([x, z]) => P(x, z, -0.11));
        body.polyN('paint', lidT, [0, 1, 0], K.white);
        // sides
        for (let k = 0; k < 4; k++) {
          const k1 = (k + 1) % 4;
          const mid = lerp3(lidT[k], lidT[k1], 0.5);
          const cen = lerp3(lidT[0], lidT[2], 0.5);
          const isFront = k === 0; // edge zc0 = front face → lens
          body.quadN(isFront ? 'trim' : 'trim', lidB[k], lidB[k1], lidT[k1], lidT[k], sub3(mid, cen), K.black);
        }
        // lens on the front face
        const inset = 0.02;
        const fz = zc0 - 0.004;
        const lx0 = sx * (x0 + inset), lx1 = sx * (x1 - inset);
        body.quadN('lamp', [lx0, yl(zc0) - 0.095, fz], [lx1, yl(zc0) - 0.095, fz], [lx1, yl(zc0) - 0.018, fz], [lx0, yl(zc0) - 0.018, fz], [0, 0, -1], K.head, LAMP.head);
      });
    }
    ctx.popups = true;
    // tail: full-width black panel with twin lamp clusters, centre garnish
    const r0 = a.prof(zR);
    const yt = r0[4][1];
    a.cap('rear', [[-0.95 * hw, yt - 0.2], [0.95 * hw, yt - 0.2], [0.95 * hw, yt - 0.03], [-0.95 * hw, yt - 0.03]], { center: true, col: K.black, depth: 0.008 });
    for (const sx of [1, -1]) {
      a.cap('rear', [[sx * 0.52 * hw, yt - 0.18], [sx * 0.92 * hw, yt - 0.18], [sx * 0.92 * hw, yt - 0.05], [sx * 0.52 * hw, yt - 0.05]], { ...lamp(a, 'tail', { depth: 0.014 }), center: true });
      a.cap('rear', [[sx * 0.3 * hw, yt - 0.18], [sx * 0.48 * hw, yt - 0.18], [sx * 0.48 * hw, yt - 0.05], [sx * 0.3 * hw, yt - 0.05]], { ...lamp(a, 'rev', { depth: 0.012 }), center: true });
    }
    a.cap('rear', [[-0.26 * hw, yt - 0.16], [0.26 * hw, yt - 0.16], [0.26 * hw, yt - 0.07], [-0.26 * hw, yt - 0.07]], { center: true, ...lamp(a, 'tail', { depth: 0.01 }) });
    plate(a, 'rear', yt - 0.32, 0.21, 0.06);
    a.cap('rear', [[-0.75 * hw, 0.27], [0.75 * hw, 0.27], [0.7 * hw, 0.36], [-0.7 * hw, 0.36]], { center: true, col: K.black, depth: 0.01 });
    exhaust(a, -0.6 * hw, 0.3, 0.05, 8, 0.18);
    // integrated duck lip on the deck
    const zl = zR - 0.18;
    const pl = a.prof(zl);
    prism(body, 'paint', { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] },
      [[-pl[5][0], zl], [pl[5][0], zl], [pl[5][0] * 0.98, zR - 0.01], [-pl[5][0] * 0.98, zR - 0.01]], pl[6][1] - 0.02, pl[6][1] + 0.035, { top: 1, shift: [0, 0.02], col: K.white });
    // side: accent pinstripe, vents, mirrors
    a.facet(3, a.zfA - 0.1, a.zrA + 0.2, 0.02, 0.1, { key: 'accent', col: K.white, depth: 0.004 });
    a.facet(2, a.zfA + a.archR + 0.05, a.zfA + a.archR + 0.32, [0.45, 0.55], [0.75, 0.85], { col: K.black, depth: 0.006 });
    a.mirrors(ctx.zA + 0.15, { reach: 0.15, h: 0.075 });
    a.flare(0, { key: 'paint', col: K.white, thick: 0.02, height: 0.045 });
    a.flare(1, { key: 'paint', col: K.white, thick: 0.03, height: 0.055 });
    ctx.headY = a.surf(zc0, 5, 0.12).p[1] + 0.06;
    ctx.headZ = zc0 - 0.02;
    ctx.headX = (x0 + x1) / 2;
  },

  // ------------------------------------------------------------------ Aurora V10 (super)
  super(a, ctx) {
    const { hw, zF, zR, body } = a;
    const z1 = a.st[1].z;
    // slit headlamps on the nose slope + black nose intakes
    a.facet(4, zF + 0.02, z1 + 0.2, [0.05, 0.35], [0.7, 0.9], { col: K.black, depth: 0.006 });
    a.facet(4, zF + 0.04, z1 + 0.18, [0.12, 0.42], [0.62, 0.82], lamp(a, 'head', { depth: 0.012 }));
    const f0 = a.prof(zF);
    const yT = f0[6][1];
    a.cap('front', [[-0.86 * hw, 0.2], [0.86 * hw, 0.2], [0.82 * hw, yT - 0.04], [-0.82 * hw, yT - 0.04]], { center: true, col: K.black, depth: 0.005 });
    box(body, 'trim', 0, 0.12, zF + 0.075, hw * 1.8, 0.03, 0.22, { col: K.black, ch: 0.01 });
    slats(a, 'front', -0.7 * hw, 0.7 * hw, [0.27], 0.008, K.grey);
    for (const x of [-0.45, -0.15, 0.15, 0.45]) a.cap('front', [[x * hw - 0.008, 0.21], [x * hw + 0.008, 0.21], [x * hw + 0.008, yT - 0.06], [x * hw - 0.008, yT - 0.06]], { center: true, col: K.grey, depth: 0.012 });
    // hood vents
    for (const sx of [1, -1]) a.facet(5, zF + 0.35, zF + 0.62, sx > 0 ? 0.25 : 0.25, 0.55, { col: K.black, depth: 0.004, mirror: true });
    // big side intakes behind the doors (black wedge facets + scoop lip)
    const zi0 = a.zrA - a.archR - 0.55, zi1 = a.zrA - a.archR - 0.03;
    a.facet(2, zi0, zi1, [0.85, 0.15], [0.98, 0.98], { col: K.black, depth: 0.006 });
    a.facet(3, zi0 + 0.12, zi1, [0.0, 0.0], [0.4, 0.9], { col: K.black, depth: 0.006 });
    // engine cover louvres (on the greenhouse rear span)
    // tail: full-width light bar + vents + big diffuser
    const r0 = a.prof(zR);
    const yt = r0[4][1];
    a.cap('rear', [[-0.96 * hw, yt - 0.25], [0.96 * hw, yt - 0.25], [0.96 * hw, yt - 0.02], [-0.96 * hw, yt - 0.02]], { center: true, col: K.black, depth: 0.006 });
    a.cap('rear', [[-0.9 * hw, yt - 0.1], [0.9 * hw, yt - 0.1], [0.9 * hw, yt - 0.035], [-0.9 * hw, yt - 0.035]], { center: true, ...lamp(a, 'tail', { depth: 0.014 }) });
    for (const sx of [1, -1]) {
      a.cap('rear', [[sx * 0.62 * hw, yt - 0.13], [sx * 0.9 * hw, yt - 0.13], [sx * 0.9 * hw, yt - 0.085], [sx * 0.7 * hw, yt - 0.085]], { center: true, ...lamp(a, 'tail', { depth: 0.014 }) });
      a.cap('rear', [[sx * 0.28 * hw, yt - 0.2], [sx * 0.4 * hw, yt - 0.2], [sx * 0.4 * hw, yt - 0.16], [sx * 0.28 * hw, yt - 0.16]], { center: true, ...lamp(a, 'rev', { depth: 0.012 }) });
    }
    prism(body, 'trim', { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] },
      [[-0.75 * hw, zR - 0.55], [0.75 * hw, zR - 0.55], [0.8 * hw, zR + 0.04], [-0.8 * hw, zR + 0.04]], 0.11, 0.14, { col: K.black });
    for (const x of [-0.5, -0.17, 0.17, 0.5]) {
      prism(body, 'trim', { o: [x * hw, 0, 0], u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
        [[zR - 0.5, 0.14], [zR + 0.03, 0.14], [zR + 0.03, 0.3]], -0.01, 0.01, { col: K.black });
    }
    cyl(body, 'trim', [-0.07, 0.34, zR - 0.02], [0, 0, 1], 0.055, 0.14, 6, { col: K.chrome, topCol: K.black });
    cyl(body, 'trim', [0.07, 0.34, zR - 0.02], [0, 0, 1], 0.055, 0.14, 6, { col: K.chrome, topCol: K.black });
    plate(a, 'rear', yt - 0.36, 0.2, 0.055);
    // integrated ducktail on the deck edge
    const zl = zR - 0.2;
    const pl = a.prof(zl);
    prism(body, 'paint', { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] },
      [[-pl[5][0], zl], [pl[5][0], zl], [pl[5][0] * 0.98, zR - 0.005], [-pl[5][0] * 0.98, zR - 0.005]], pl[6][1] - 0.02, pl[6][1] + 0.05, { top: 1, shift: [0, 0.035], col: K.white });
    a.mirrors(ctx.zA + 0.22, { reach: 0.15, h: 0.07, lift: 0.06 });
    a.flare(0, { key: 'paint', col: K.white, thick: 0.03, height: 0.05 });
    a.flare(1, { key: 'paint', col: K.white, thick: 0.035, height: 0.06 });
    // engine cover louvres: black bars over the rear greenhouse span
    const gC = ctx.gh[2], gE = ctx.gh[ctx.gh.length - 1];
    for (let k = 1; k < 5; k++) {
      const t = k / 5;
      const z = lerp(gC.z, gE.z, t) ;
      const G = ctx.ghAt(z);
      box(body, 'paint', 0, G[3][1] + 0.012, z, G[2][0] * 1.7, 0.02, 0.035, { col: K.white });
    }
    ctx.headY = a.surf(zF + 0.1, 4, 0.4).p[1];
  },
};
