// "Neonový okruh" – night city expressway. ~11.7 km elevated loop (3+3 lanes) over a city grid:
// long north straight, cable-stayed harbour bridge on the east side, a tight SE bend, a ground-level
// walled section and a 1 km tunnel under the Letná-like park hill on the south side, a sweeping SW
// curve, and on the west side a two-level interchange with the 4.9 km "Spojka" loop (2+2 lanes) that
// passes UNDER the main loop at ground level and OVER it on a flyover, with connector ramps both ways.
// Plus a dead-end exit ramp down to the harbour streets and a dead-end on-ramp from the old town.
import * as THREE from 'three';
import { RoadPath } from './lib/path.js';
import { Road, KIND, BAR, buildRamp, rampTaperPose } from './lib/road.js';
import { turtle, bezierConnect } from './lib/turtle.js';
import { FlatGround, SURF } from './lib/surface.js';
import { BaseMap } from './lib/mapBase.js';

export const CITY_STYLE = {
  deckTint: [0.92, 0.94, 1.0],
  concrete: 0xa7a8ab, concreteDark: 0x7d7f84, concreteTop: 0xc5c6c8,
  fascia: 0x9a9ca2, underside: 0x5e6068, pillar: 0x8e9097, pillarCap: 0x7f8188,
  wall: 0x8f8d8a, wallTop: 0xaaa8a3,
  tunnelStripe: [0.45, 0.03, 0.08], tunnelRoof: 0x6b6d70,
  delineator: [2.4, 1.3, 0.25],
  cushion: 0xf2c230,
  wallHeight: 3.6, tunnelHeight: 6.6,
};

export const CITY_WATER = [
  // harbour inlet under the bridge, canal into the city, open harbour east (axis-aligned x0, z0, x1, z1)
  [1000, -400, 1850, -50],
  [350, -400, 1000, -300],
  [1850, -2600, 4800, 2600],
]

/** Main loop + spur + ramps, decks, barriers, surface, colliders. Pure (no DOM) → node-testable. */
export function buildCityCore(map) {
  const style = CITY_STYLE;
  // ---------------------------------------------------------------- main loop
  const Y = 12;
  const main = turtle([-1500, Y, -1200, 0], [
    ['S', 1150, Y, 'flex'],              // 0 north straight (top speed) …
    ['R', 1500, 6, Y], ['L', 1500, 6, Y], // 1,2 … gentle S
    ['S', 820, Y],                       // 3
    ['R', 430, 90, 19],                  // 4 NE sweeper, climbing to the bridge
    ['S', 400, 22],                      // 5
    ['L', 900, 9, 22], ['R', 900, 9, 22], // 6,7 harbour bridge
    ['S', 350, 18],                      // 8
    ['S', 600, 12],                      // 9
    ['S', 300, 10],                      // 10
    ['R', 140, 90, 10],                  // 11 tight SE bend
    ['S', 260, 9],                       // 12
    ['S', 300, 0.3],                     // 13 down to street level
    ['S', 600, 0.3],                     // 14 walled ground section
    ['S', 200, 0.3],                     // 15 tunnel …
    ['L', 950, 13, 0.3], ['R', 950, 13, 0.3], // 16,17
    ['S', 330, 0.3],                     // 18 … tunnel
    ['S', 300, 0.3],                     // 19 walled ground
    ['S', 320, Y],                       // 20 climb
    ['R', 300, 90, Y],                   // 21 SW sweeper
    ['S', 1500, Y, 'flex'],              // 22 west side (interchange)
    ['R', 135, 90, Y],                   // 23 tight NW bend
  ], { closed: true, step: 30, smooth: 120 });
  const mainPath = new RoadPath(main.ctrl, { closed: true, step: 2 });
  const M = new Road(mainPath, {
    id: 'main', name: 'Neonový okruh', lanes: 3, laneWidth: 3.6, shoulderOut: 2.6, shoulderIn: 0.8, median: 1.0,
    traffic: true, speedLimit: 130 / 3.6, kind: KIND.ELEVATED, barL: BAR.TALL, barR: BAR.TALL, style,
  });
  const markS = (k) => mainPath.nearest(main.marks[k].x, main.marks[k].z, {}).s;
  // op indices (marks[k] = end of op k-1): see list above
  const sGroundA = markS(14), sTunnelA = markS(15), sTunnelB = markS(19), sGroundB = markS(20);
  const sGroundA0 = markS(13) + 120; // walls start where the deck gets low
  const sGroundB1 = markS(20) + 150;
  map.cityMarks = { sGroundA, sTunnelA, sTunnelB, sGroundB, marks: main.marks.map((m) => ({ ...m, s: mainPath.nearest(m.x, m.z, {}).s })) };
  M.autoKind(() => 0, 2.6);
  M.setKind(sTunnelA, sTunnelB, KIND.TUNNEL);
  M.setBarrier('L', sGroundA0, sGroundB1, BAR.WALL).setBarrier('R', sGroundA0, sGroundB1, BAR.WALL);
  // harbour bridge
  const sBr0 = markS(6) - 60, sBr1 = markS(8) + 60;
  M.setKind(sBr0, sBr1, KIND.BRIDGE);
  map.cityMarks.bridge = [sBr0, sBr1];

  // ---------------------------------------------------------------- spur loop (Spojka)
  // north crossing point on the west side at z = -600
  const westS = mainPath.nearest(main.marks[22].x, -600, {}).s;
  const pw = mainPath.poseAt(westS, 0, { position: new THREE.Vector3(), tangent: new THREE.Vector3() });
  const xw = pw.position.x;
  const SP = turtle([xw, 21, -600, 0], [
    ['S', 600, 19.5],
    ['R', 200, 90, 16],
    ['S', 600, 8],
    ['R', 200, 90, 5],
    ['S', 450, 0.3],
    ['S', 450, 0.3, 'flex'],
    ['S', 300, 2.5],
    ['R', 200, 90, 6],
    ['S', 600, 15, 'flex'],
    ['R', 200, 90, 19.5],
    ['S', 600, 21],
  ], { closed: true, step: 30, smooth: 100 });
  const spurPath = new RoadPath(SP.ctrl, { closed: true, step: 2 });
  const S = new Road(spurPath, {
    id: 'spur', name: 'Spojka', lanes: 2, laneWidth: 3.5, shoulderOut: 2.2, shoulderIn: 0.7, median: 1.0,
    traffic: true, speedLimit: 100 / 3.6, kind: KIND.ELEVATED, barL: BAR.TALL, barR: BAR.TALL, style,
  });
  S.autoKind(() => 0, 2.6);
  // ground stretch under the main loop: concrete walls
  const sSpG0 = spurPath.nearest(xw + 380, 400, {}).s, sSpG1 = spurPath.nearest(xw - 380, 400, {}).s;
  S.setBarrier('L', sSpG0, sSpG1, BAR.WALL).setBarrier('R', sSpG0, sSpG1, BAR.WALL);

  // ---------------------------------------------------------------- ramps
  const rampStyle = style;
  const tp = { taper: 170, laneWidth: 4.0, shoulder: 1.4 };
  // A: main (west side, northbound) → spur north branch (eastbound)
  const sA = mainPath.nearest(xw, -150, {}).s;
  const sAm = spurPath.nearest(xw + 470, -600, {}).s;
  const a0 = rampTaperPose(M, sA, 1, tp, false), a1 = rampTaperPose(S, sAm, 1, tp, true);
  const rampA = buildRamp({
    id: 'rampA', name: 'Nájezd Spojka', from: { road: M, s: sA, dir: 1 }, to: { road: S, s: sAm, dir: 1 },
    mid: bezierConnect(a0.p, a0.t, a1.p, a1.t, { n: 14 }), ...tp, style: rampStyle, barrier: BAR.TALL,
  });
  // B: spur south branch (westbound) → main west side (northbound)
  const sB = spurPath.nearest(xw + 420, 400, {}).s;
  const sBm = mainPath.nearest(xw, -20, {}).s;
  const b0 = rampTaperPose(S, sB, 1, tp, false), b1 = rampTaperPose(M, sBm, 1, tp, true);
  const rampB = buildRamp({
    id: 'rampB', name: 'Sjezd okruh', from: { road: S, s: sB, dir: 1 }, to: { road: M, s: sBm, dir: 1 },
    mid: bezierConnect(b0.p, b0.t, b1.p, b1.t, { n: 14 }), ...tp, style: rampStyle, barrier: BAR.TALL,
  });
  // C: dead-end exit from the north straight down to the harbour streets
  const sC = markS(3) + 150;
  const c0 = rampTaperPose(M, sC, 1, tp, false);
  const cEnd = [c0.p[0] + c0.t[0] * 430 - c0.t[1] * 90, 0.3, c0.p[2] + c0.t[1] * 430 + c0.t[0] * 90];
  const cdir = [Math.cos(0.45), Math.sin(0.45)];
  const rampC = buildRamp({
    id: 'rampC', name: 'Výjezd Přístav', from: { road: M, s: sC, dir: 1 }, to: null,
    mid: [...bezierConnect(c0.p, c0.t, cEnd, cdir, { n: 12 }), cEnd, [cEnd[0] + cdir[0] * 50, 0.3, cEnd[2] + cdir[1] * 50]],
    ...tp, style: rampStyle, barrier: BAR.TALL,
  });
  // D: dead-end on-ramp from the old town onto the north straight (eastbound)
  const sD = markS(1) - 80;
  const d1 = rampTaperPose(M, sD, 1, tp, true);
  const ddir = [Math.cos(-0.5), Math.sin(-0.5)];
  const dStart = [d1.p[0] - d1.t[0] * 420 - d1.t[1] * -95, 0.3, d1.p[2] - d1.t[1] * 420 + d1.t[0] * 95];
  const rampD = buildRamp({
    id: 'rampD', name: 'Nájezd Staré Město', from: null, to: { road: M, s: sD, dir: 1 },
    mid: [[dStart[0] - ddir[0] * 50, 0.3, dStart[2] - ddir[1] * 50], dStart, ...bezierConnect(dStart, ddir, d1.p, d1.t, { n: 12 })],
    ...tp, style: rampStyle, barrier: BAR.TALL,
  });
  for (const r of [rampA, rampB, rampC, rampD]) r.autoKind(() => 0, 2.6);
  map.roads = [M, S, rampA, rampB, rampC, rampD];
  map.mainRoad = M;
  map.spurRoad = S;

  // ---------------------------------------------------------------- decks / physics
  for (const r of map.roads) r.prepare();
  const ctx = map.ctx();
  for (const r of map.roads) r.buildDeck(ctx);
  const ground = new FlatGround(0, SURF.concrete);
  for (const w of CITY_WATER) ground.addRect(w[0], w[1], w[2], w[3], -3, SURF.sand);
  map.groundY = (x, z) => ground.height(x, z);
  map.finishSurface(ground);
  for (const r of map.roads) r.buildPillars(ctx, { groundY: (x, z) => Math.max(-3, ground.height(x, z)), spacing: r === M ? 36 : 32 });
  return map;
}

/** Finalise colliders / spawns / minimap / tunnel grid (after all collider-adding scenery). */
export function finishCityCore(map) {
  map.finishColliders();
  const M = map.mainRoad;
  map.makeSpawns(M, 24, (s) => {
    // avoid ramp gores / tunnel portals
    const i = M.path.indexOf(s);
    return !M.barR[i] || !M.barL[i];
  });
  map.makeMinimap();
  map.makeTunnelGrid();
}

export async function createCity(scene, renderer, settings) {
  const map = new BaseMap({ id: 'city', name: 'Neonový okruh', scene, renderer, settings, isNight: true });
  buildCityCore(map);
  const { buildCityVisuals } = await import('./cityVisuals.js');
  await buildCityVisuals(map);
  finishCityCore(map);
  return map;
}
