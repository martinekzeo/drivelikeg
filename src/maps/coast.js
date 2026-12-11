// "Pobřežní dálnice" – daytime coastal motorway. ~13 km counter-clockwise loop (3+3 lanes, concrete
// median, guardrails): a coastal terrace with a railway alongside, a 1.2 km bridge across the bay, a
// climb into the hills and a 1.1 km tunnel through the mountain, forests, a tall valley viaduct, a tight
// S-bend down to the river and a sweeping descent back to the sea. Dead-end exit to a cliff viewpoint.
import { RoadPath } from './lib/path.js';
import { Road, KIND, BAR, buildRamp, rampTaperPose } from './lib/road.js';
import { turtle, bezierConnect } from './lib/turtle.js';
import { Terrain } from './lib/terrain.js';
import { SURF } from './lib/surface.js';
import { BaseMap } from './lib/mapBase.js';
import { Noise2D } from './lib/noise.js';

export const COAST_STYLE = {
  deckTint: [1, 1, 1],
  concrete: 0xcfcac0, concreteDark: 0xa9a499, concreteTop: 0xe2ddd2,
  beam: 0xd5dbe0, post: 0x7c838c,
  fascia: 0xc9c3b8, underside: 0x8f8a84, pillar: 0xc4beb3, pillarCap: 0xb3ada2,
  wall: 0xbdb6aa, wallTop: 0xd3cdc2,
  tunnelWall: [0.44, 0.41, 0.36], tunnelStripe: [0.2, 0.32, 0.55], tunnelCeil: [0.06, 0.06, 0.07], tunnelHaunch: [0.2, 0.19, 0.18],
  tunnelKerb: [0.3, 0.29, 0.27], tunnelRoof: 0x9a958c, tunnelLight: [2.4, 2.2, 1.7], tunnelPool: [0.45, 0.38, 0.26],
  verge: 0xa39a83, vergeWidth: 2.5,
  cushion: 0xf2c230, wallHeight: 3.2, tunnelHeight: 6.8,
};

/** Natural terrain (before road carving). Built from the main loop's landmarks. */
function makeNatural(marks) {
  const noise = new Noise2D(31), n2 = new Noise2D(77);
  const m = (k) => marks[k];
  const Z0 = m(0).z; // coastal road line
  const bay = { x: (m(4).x + m(5).x) / 2, z: Z0 };
  const tun = { x: (m(8).x + m(9).x) / 2, z: (m(8).z + m(9).z) / 2 };
  const val = { x: (m(13).x + m(14).x) / 2, z: (m(13).z + m(14).z) / 2 };
  const valDir = [m(14).x - m(13).x, m(14).z - m(13).z];
  const vl = Math.hypot(valDir[0], valDir[1]); valDir[0] /= vl; valDir[1] /= vl;
  const coastAt = (x) => Z0 + 170 + noise.noise(x * 0.0016, 3.1) * 90 - 760 * Math.exp(-(((x - bay.x) / 620) ** 2)) - 120 * Math.exp(-(((x - val.x) / 260) ** 2));
  const info = { Z0, bay, tun, val, coastAt };
  const natural = (x, z) => {
    const cz = coastAt(x);
    const d = cz - z; // > 0 on land (north of the coast line)
    // inland relief: rolling hills rising northward + big ranges far away
    const hills = 26 + noise.fbm(x * 0.0011, z * 0.0011, 4) * 48 + n2.ridged(x * 0.0007, z * 0.0007, 4) * 70;
    let h = hills * smoothstep(-40, 420, d);
    // coastal profile: beaches (gentle) or cliffs (steep), per stretch
    const cliffy = smoothstep(0.05, 0.3, noise.noise(x * 0.0009, 9.7));
    const shore = d > 0 ? (cliffy * (16 + 10 * noise.noise(x * 0.01, 1)) * smoothstep(0, 30, d) + (1 - cliffy) * Math.min(8, d * 0.06)) : 0;
    h = Math.max(h, shore * smoothstep(-5, 60, d));
    if (d < 0) h = Math.max(-28, -1.5 + d * 0.07) + noise.noise(x * 0.01, z * 0.01) * 1.5; // sea floor
    // mountain over the tunnel + northern ranges
    const dt = Math.hypot(x - tun.x, z - tun.z);
    h += 210 * Math.exp(-((dt / 760) ** 2)) * smoothstep(-100, 300, d);
    const north = Z0 - z; // distance north of the coast road
    h += 520 * smoothstep(2600, 6500, north) * (0.6 + 0.4 * n2.noise(x * 0.0004, 1.3)) + 300 * smoothstep(1800, 5200, Math.abs(x - (m(0).x + m(6).x) / 2) - 800) * smoothstep(-200, 600, d);
    // river valley under the viaduct (runs roughly perpendicular to the road, down to the sea)
    const rx = x - val.x, rz = z - val.z;
    const along = rx * valDir[0] + rz * valDir[1];
    const vd = Math.abs(along + noise.noise(z * 0.003, 4.4) * 40);
    if (d > -50) h -= (h + 2) * 0.85 * Math.exp(-((vd / 210) ** 2)) * smoothstep(-100, 200, d);
    return h;
  };
  return { natural, info };
}

export function buildCoastCore(map) {
  const style = COAST_STYLE;
  const Y0 = 16;
  const loop = turtle([-2600, Y0, 900, 0], [
    ['S', 1500, 16, 'flex'],                 // 0 coastal terrace (railway alongside)
    ['R', 1300, 11, 17], ['L', 1300, 11, 20], // 1,2 gentle S along the cliffs
    ['S', 220, 24],                          // 3
    ['S', 1250, 26],                         // 4 bay bridge
    ['S', 240, 27],                          // 5
    ['L', 420, 90, 38],                      // 6 east end, turning inland
    ['S', 560, 58],                          // 7 climbing cutting
    ['S', 1150, 64],                         // 8 tunnel through the mountain
    ['L', 520, 55, 62],                      // 9
    ['S', 420, 56],                          // 10 forest
    ['L', 1500, 22, 52],                     // 11
    ['S', 300, 50],                          // 12
    ['S', 820, 46],                          // 13 valley viaduct
    ['S', 200, 44],                          // 14
    ['L', 140, 50, 40], ['R', 140, 50, 36],  // 15,16 tight S-bend
    ['S', 350, 30],                          // 17
    ['L', 480, 100, 24],                     // 18 sweeping descent
    ['S', 700, 18, 'flex'],                  // 19 west side (southbound)
    ['L', 360, 93, 16],                      // 20 back onto the coast
  ], { closed: true, step: 30, smooth: 120 });
  const mainPath = new RoadPath(loop.ctrl, { closed: true, step: 2 });
  const M = new Road(mainPath, {
    id: 'main', name: 'Pobřežní dálnice', lanes: 3, laneWidth: 3.6, shoulderOut: 2.6, shoulderIn: 0.8, median: 1.0,
    traffic: true, speedLimit: 130 / 3.6, kind: KIND.GROUND, barL: BAR.GUARDRAIL, barR: BAR.GUARDRAIL, barM: BAR.JERSEY, style,
  });
  const marks = loop.marks.map((mk) => ({ ...mk, s: mainPath.nearest(mk.x, mk.z, {}).s }));
  map.coastMarks = marks;
  const { natural, info } = makeNatural(marks);
  map.natural = natural;
  map.coastInfo = info;
  // kinds: tunnel explicit, bridges wherever the deck is well above the natural ground
  const p = mainPath;
  const sTa = marks[8].s, sTb = marks[9].s;
  M.setKind(sTa, sTb, KIND.TUNNEL);
  const raw = new Uint8Array(p.count);
  for (let i = 0; i < p.count; i++) raw[i] = p.y[i] - natural(p.x[i], p.z[i]) > 6.5 ? 1 : 0;
  // close small gaps / drop tiny bridges
  const fillRuns = (val, minLen, setTo) => {
    let i = 0;
    while (i < p.count) {
      if (raw[i] !== val) { i++; continue; }
      let j = i; while (j < p.count && raw[j] === val) j++;
      if ((j - i) * p.ds < minLen) for (let k = i; k < j; k++) raw[k] = setTo;
      i = j;
    }
  };
  fillRuns(0, 60, 1); fillRuns(1, 50, 0);
  for (let i = 0; i < p.count; i++) if (M.kind[i] !== KIND.TUNNEL && raw[i]) M.kind[i] = KIND.BRIDGE;
  // concrete barriers on bridges and in the approach to the tunnel
  for (let i = 0; i < p.count; i++) if (M.kind[i] === KIND.BRIDGE) { M.barL[i] = BAR.JERSEY; M.barR[i] = BAR.JERSEY; }
  M.setBarrier('L', sTa - 160, sTa, BAR.WALL).setBarrier('R', sTa - 160, sTa, BAR.WALL);
  M.setBarrier('L', sTb, sTb + 160, BAR.WALL).setBarrier('R', sTb, sTb + 160, BAR.WALL);
  map.tunnelS = [sTa, sTb];

  // viewpoint exit (dead end) on the coastal terrace, eastbound, to the cliff top
  const tp = { taper: 160, laneWidth: 4.0, shoulder: 1.4 };
  const sV = marks[1].s + 120;
  const v0 = rampTaperPose(M, sV, 1, tp, false);
  const vEnd = [v0.p[0] + v0.t[0] * 210 - v0.t[1] * 40, v0.p[1] + 1.5, v0.p[2] + v0.t[1] * 210 + v0.t[0] * 40];
  const vdir = [v0.t[0] * 0.92 - v0.t[1] * 0.39, v0.t[1] * 0.92 + v0.t[0] * 0.39];
  const ramp = buildRamp({
    id: 'vyhlidka', name: 'Vyhlídka Maják', from: { road: M, s: sV, dir: 1 }, to: null,
    mid: [...bezierConnect(v0.p, v0.t, vEnd, vdir, { n: 8 }), vEnd, [vEnd[0] + vdir[0] * 40, vEnd[1], vEnd[2] + vdir[1] * 40]],
    ...tp, style, barrier: BAR.GUARDRAIL, kind: KIND.GROUND,
  });
  map.roads = [M, ramp];
  map.mainRoad = M;
  map.viewRamp = ramp;

  // railway alongside the coastal terrace (inland side), carved into the terrain
  const railPts = [];
  const pose = { position: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } } };
  const sR0 = marks[0].s + 60, sR1 = marks[3].s - 20;
  const railLat = -(M.halfWidth + 26);
  for (let s = sR0 - 600; s <= sR1 + 500; s += 40) {
    const ss = Math.max(sR0, Math.min(sR1, s));
    M.poseAt(ss, railLat, pose);
    let x = pose.position.x, z = pose.position.z;
    if (s !== ss) { const i = p.indexOf(ss); const f = s - ss; x += p.tx[i] * f; z += p.tz[i] * f - Math.abs(f) * Math.abs(f) * 0.0009; }
    railPts.push([x, pose.position.y + 0.3, z]);
  }
  map.railPath = new RoadPath(railPts, { closed: false, step: 2 });

  // terrain (carved by roads + railway), physics ground
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.count; i++) { minX = Math.min(minX, p.x[i]); maxX = Math.max(maxX, p.x[i]); minZ = Math.min(minZ, p.z[i]); maxZ = Math.max(maxZ, p.z[i]); }
  const pad = 700;
  map.terrain = new Terrain({
    minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad, cell: 14, coarseCell: 98, natural,
    roads: map.roads, flat: 16, extraCarve: [{ path: map.railPath, halfWidth: 5, yOff: -0.3 }],
  });
  const T = map.terrain;
  // surface codes: sand on beaches, dirt on steep rock, grass elsewhere
  for (let k = 0; k < T.nz; k++) for (let j = 0; j < T.nx; j++) {
    const v = k * T.nx + j, y = T.h[v];
    const sl = j > 0 && k > 0 ? Math.abs(y - T.h[v - 1]) + Math.abs(y - T.h[v - T.nx]) : 0;
    T.surf[v] = y < 2.2 ? SURF.sand : sl > 14 ? SURF.dirt : SURF.grass;
  }
  map.groundY = (x, z) => T.height(x, z);

  for (const r of map.roads) r.prepare();
  const ctx = map.ctx();
  for (const r of map.roads) r.buildDeck(ctx);
  map.finishSurface(T);
  for (const r of map.roads) r.buildPillars(ctx, { groundY: (x, z) => Math.max(-30, T.height(x, z)), spacing: 46, minClear: 4 });
  return map;
}

export function finishCoastCore(map) {
  map.finishColliders();
  const M = map.mainRoad;
  map.makeSpawns(M, 24, (s) => { const i = M.path.indexOf(s); return !M.barR[i] || !M.barL[i]; });
  map.makeMinimap();
  map.makeTunnelGrid();
}

export async function createCoast(scene, renderer, settings) {
  const map = new BaseMap({ id: 'coast', name: 'Pobřežní dálnice', scene, renderer, settings, isNight: false });
  buildCoastCore(map);
  const { buildCoastVisuals } = await import('./coastVisuals.js');
  await buildCoastVisuals(map);
  finishCoastCore(map);
  return map;
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
