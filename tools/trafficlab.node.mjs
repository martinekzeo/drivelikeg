// Headless traffic tests:  node tools/trafficlab.node.mjs [minutes]
//  1. overlap: no two vehicle footprints of one stream intersect (10 min, 0.1 s steps, all vehicles)
//  2. continuity: every vehicle id moves continuously (no teleports, speed & lateral rate bounded)
//  3. determinism: state at t=1234.5 by direct evaluation == after frame-by-frame random-dt advance
//     (also with the Traffic class + Three scene) and at a unix-time-sized clock
//  4. perf of the model evaluation
import { TrafficModel } from '../src/traffic/trafficModel.js';
import { createFakeRoad, createFakeMap } from './trafficlab.fakemap.js';

const minutes = Number(process.argv[2] || 10);
import { overlapTest, determinismTest, report, fail } from './trafficlab.tests.js';

function holeStats(roads, seed) {
  const m = new TrafficModel(roads, seed);
  return m.streams.map((s) => `stream dir ${s.dir}: N=${s.N} P=${s.P.toFixed(2)} lanes V=[${s.lanes.map((l) => (l.V * 3.6).toFixed(0)).join(',')}] km/h holes=[${s.lanes.map((l) => l.holes.length).join(',')}]`).join('\n  ');
}

const road = createFakeRoad();
console.log(`fake road length ${road.length.toFixed(0)} m`);
console.log('  ' + holeStats([road], 7));

// 1+2: overlap & continuity
for (const [seed, t0] of [[7, 0], [12345, 1234.5], [99, 1.7e9]]) {
  const r = overlapTest([road], seed, t0, minutes * 60, 0.1);
  console.log(`overlap/continuity seed=${seed} t0=${t0}: steps=${r.steps} vehicles ${r.minCount}-${r.maxCount}, ids ${r.ids}, min bumper gap (same lane band) ${r.minGap.toFixed(2)} m, `
    + `speeds ${r.minSpeedKmh.toFixed(0)}-${r.maxSpeedKmh.toFixed(0)} km/h, max |dlat/dt| ${r.maxLatRate.toFixed(2)} m/s, max |accel| ${r.maxAcc.toFixed(2)} m/s², signal samples ${r.signalSamples}`);
}
for (const dens of [0.3, 0.6]) {
  const r = overlapTest([road], 11, 300, minutes * 60, 0.1, dens);
  console.log(`density ${dens}: vehicles ${r.minCount}-${r.maxCount}, min gap ${r.minGap.toFixed(2)} m`);
}
// other lane counts / open road
for (const lanes of [2, 4]) {
  const rr = createFakeRoad({ id: 'l' + lanes, lanesPerDir: lanes });
  const r = overlapTest([rr], 3, 500, 120, 0.1);
  console.log(`lanes=${lanes}: min gap ${r.minGap.toFixed(2)} m, vehicles ${r.maxCount}, signal samples ${r.signalSamples}`);
}
{
  const rr = createFakeRoad({ id: 'open' });
  rr.closed = false;
  const r = overlapTest([rr], 5, 0, 120, 0.1);
  console.log(`open road: min gap ${r.minGap.toFixed(2)} m, vehicles ${r.minCount}-${r.maxCount}`);
}

// 3: determinism
{
  const d = determinismTest([road], 4242, 1234.5);
  console.log(`determinism model (direct vs random-dt path from t-120 s): ${d.count} vehicles, max error ${d.maxErr} m`);
}
// determinism via the Traffic class (Three objects, no renderer)
{
  const { Traffic } = await import('../src/traffic/traffic.js');
  const THREE = await import('three');
  const map = createFakeMap();
  const scene = new THREE.Scene();
  const focus = new THREE.Vector3();
  const tmp = { position: new THREE.Vector3(), tangent: new THREE.Vector3(), up: new THREE.Vector3() };
  map.roads[0].poseAt(100, 5, tmp); focus.copy(tmp.position);
  const A = new Traffic(scene, map, null, { seed: 77 });
  const B = new Traffic(scene, map, null, { seed: 77 });
  A.setFocus(focus); B.setFocus(focus);
  let t = 0, rs = 3;
  const rnd = () => ((rs = (rs * 16807) % 2147483647) / 2147483647);
  while (t < 1234.5) { const dt = Math.min(1234.5 - t, 0.004 + rnd() * 0.05); t += dt; if (t > 1200) B.update(dt, t); }
  A.update(0.016, 1234.5);
  let maxErr = 0;
  const pa = A.debugPositions(), pb = B.debugPositions();
  if (pa.size !== pb.size) fail(`Traffic determinism count ${pa.size} vs ${pb.size}`);
  for (const [uid, p] of pa) {
    const q = pb.get(uid);
    if (!q) { fail('Traffic determinism missing ' + uid); continue; }
    maxErr = Math.max(maxErr, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
  }
  console.log(`determinism Traffic class (jump to 1234.5 vs ${'frames from 1200 with random dt'}): ${pa.size} active, max world error ${(maxErr * 1000).toFixed(4)} mm`);
  // perf
  const N = 2000;
  let t0 = performance.now();
  for (let i = 0; i < N; i++) A.update(1 / 60, 1234.5 + i / 60);
  const ms = (performance.now() - t0) / N;
  console.log(`perf Traffic.update (fake 6 km loop, density ${A.density}, radius ${A.radius} m): ${ms.toFixed(3)} ms/frame, ${A.activeCount} active vehicles, draw calls ${A.drawCalls}`);
  const out = {};
  const c = { normal: new THREE.Vector3(), velocity: new THREE.Vector3() };
  t0 = performance.now();
  let hits = 0;
  for (let i = 0; i < 20000; i++) if (A.collide(focus, 1.2, c)) hits++;
  console.log(`perf collide: ${((performance.now() - t0) / 20000 * 1000).toFixed(2)} µs/call`);
  A.dispose(); B.dispose();
}

console.log(report.fails ? `\n${report.fails} FAILURES` : '\nALL TESTS PASSED');
process.exit(report.fails ? 1 : 0);
