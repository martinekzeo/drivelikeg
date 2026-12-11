// Map lab – standalone viewer + automated checks for src/maps (not part of the game build).
//   http://localhost:5173/tools/maplab.html?map=city&cam=chase&s=1200
// URL params:
//   map   = city | coast
//   cam   = chase | lane | aerial | orbit
//   s     = start distance (m) along the road, road = main | spur | rampA … (road id)
//   lane  = lane index (0 = fast lane), dir = 1 | -1, kmh = speed (default 150), still = 1 (freeze)
//   q     = low | medium | high
//   test  = 1 → run the map checks and print them (also into document for --dump-dom)
import * as THREE from 'three';
import { createMap, MAPS } from '../src/maps/index.js';

const P = new URLSearchParams(location.search);
const mapId = P.get('map') || 'city';
const camMode = P.get('cam') || 'chase';
const quality = P.get('q') || 'medium';
const settings = { quality, q: (l, m, h) => (quality === 'low' ? l : quality === 'high' ? h : m) };
const hud = document.getElementById('hud');
const out = document.getElementById('out');

const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.info.autoReset = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.3, 9000);
window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});

// placeholder car (to judge scale in screenshots)
const car = new THREE.Group();
{
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.62, 4.4), new THREE.MeshStandardMaterial({ color: 0xd8262e, roughness: 0.4, flatShading: true }));
  body.position.y = 0.55; body.castShadow = true;
  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.1), new THREE.MeshStandardMaterial({ color: 0x1b2230, roughness: 0.3, flatShading: true }));
  cab.position.set(0, 1.1, 0.25); cab.castShadow = true;
  const tl = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.12, 0.05), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.2, 0.15) }));
  tl.position.set(0, 0.7, 2.21);
  car.add(body, cab, tl);
  for (const [x, z] of [[-0.85, -1.35], [0.85, -1.35], [-0.85, 1.35], [0.85, 1.35]]) {
    const w = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.26, 12).rotateZ(Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x111111, flatShading: true }));
    w.position.set(x, 0.34, z); car.add(w);
  }
}
scene.add(car);

let map = null;
const pose = { position: new THREE.Vector3(), tangent: new THREE.Vector3(), up: new THREE.Vector3(), heading: 0 };
const smp = { height: 0, normal: new THREE.Vector3(), surface: '', grip: 0, rolling: 0 };
let road, s, dir, lane;
const kmh = parseFloat(P.get('kmh') || '150');
const still = P.get('still') === '1';

async function main() {
  const t0 = performance.now();
  map = await createMap(mapId, scene, renderer, settings);
  const loadMs = performance.now() - t0;
  window.__map = map;
  window.__loadMs = loadMs;
  road = map.roads.find((r) => r.id === (P.get('road') || 'main')) || map.roads[0];
  s = parseFloat(P.get('s') || '0');
  dir = road.oneWay ? 1 : parseInt(P.get('dir') || '1', 10);
  lane = Math.min(parseInt(P.get('lane') || '1', 10), road.lanesPerDir - 1);
  if (P.get('cycle') === '1') {
    // map switching: dispose + rebuild a few times, GPU resources must return to the baseline
    out.style.display = 'block';
    const lines = [];
    renderer.render(scene, camera);
    for (const id of ['coast', 'city', 'coast']) {
      map.dispose();
      renderer.render(scene, camera);
      const m0 = renderer.info.memory;
      lines.push(`after dispose: geometries ${m0.geometries}, textures ${m0.textures}, scene children ${scene.children.length}, env ${scene.environment ? 'set' : 'null'}`);
      map = await createMap(id, scene, renderer, settings);
      renderer.render(scene, camera);
      lines.push(`loaded ${id}: geometries ${renderer.info.memory.geometries}, textures ${renderer.info.memory.textures}`);
    }
    out.textContent = lines.join('\n');
    road = map.roads[0];
  }
  if (P.get('sweep') === '1') {
    out.style.display = 'block';
    out.textContent = perfSweep();
    console.log(out.textContent);
  }
  if (P.get('test') === '1') {
    out.style.display = 'block';
    const res = runTests(map);
    out.textContent = `load ${loadMs.toFixed(0)} ms\n` + res;
    console.log(out.textContent);
  }
  let last = performance.now(), fpsAcc = 0, fpsN = 0, fps = 0;
  const tmp = new THREE.Vector3();
  const loop = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) { fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; }
    if (!still) s += dir * (kmh / 3.6) * dt;
    if (!road.closed) s = Math.max(0, Math.min(road.length, s));
    road.poseAt(s, road.laneLateral(dir, lane), pose);
    map.sample(pose.position.x, pose.position.z, smp, pose.position.y + 0.6);
    car.position.set(pose.position.x, smp.height, pose.position.z);
    const heading = dir > 0 ? pose.heading : pose.heading + Math.PI;
    car.rotation.set(0, heading, 0);
    const fwd = tmp.set(-Math.sin(heading), 0, -Math.cos(heading));
    if (camMode === 'lane') {
      camera.position.copy(car.position).addScaledVector(fwd, 0.4); camera.position.y += 1.15;
      camera.lookAt(car.position.x + fwd.x * 40, car.position.y + 0.9, car.position.z + fwd.z * 40);
    } else if (camMode === 'aerial') {
      camera.position.copy(car.position).addScaledVector(fwd, -140); camera.position.y += 110;
      camera.lookAt(car.position.x + fwd.x * 60, car.position.y, car.position.z + fwd.z * 60);
    } else if (camMode === 'orbit') {
      const a = now * 0.00005;
      camera.position.set(Math.cos(a) * 2600, 1300, Math.sin(a) * 2600);
      camera.lookAt(0, 0, 0);
    } else if (camMode === 'side') {
      const rt = new THREE.Vector3(-fwd.z, 0, fwd.x);
      camera.position.copy(car.position).addScaledVector(rt, -38).addScaledVector(fwd, 10); camera.position.y += 3;
      camera.lookAt(car.position.x + fwd.x * 10, car.position.y + 2, car.position.z + fwd.z * 10);
    } else {
      camera.position.copy(car.position).addScaledVector(fwd, -6.2); camera.position.y += 2.1;
      camera.lookAt(car.position.x + fwd.x * 8, car.position.y + 1.0, car.position.z + fwd.z * 8);
    }
    map.update(dt, car.position, camera);
    renderer.info.reset();
    renderer.render(scene, camera);
    const inf = renderer.info.render;
    hud.textContent = `${map.name} [${mapId}] q=${quality}  load ${loadMs.toFixed(0)} ms\nfps ${fps.toFixed(0)}  calls ${inf.calls}  tris ${(inf.triangles / 1000).toFixed(0)}k\nroad ${road.id} s=${s.toFixed(0)} / ${road.length.toFixed(0)}  y=${smp.height.toFixed(2)} ${smp.surface}  tunnel ${map.tunnelFactor(car.position).toFixed(2)}`;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

// ------------------------------------------------------------------------------------------------
/** Render the chase view at many points along the main loop (both directions): max/avg calls & triangles. */
function perfSweep() {
  const main = map.roads[0];
  let maxC = 0, maxT = 0, sumC = 0, sumT = 0, n = 0, worst = '';
  const fwd = new THREE.Vector3();
  for (let s0 = 0; s0 < main.length; s0 += 250) {
    for (const d of [1, -1]) {
      main.poseAt(s0, main.laneLateral(d, 1), pose);
      map.sample(pose.position.x, pose.position.z, smp, pose.position.y + 0.6);
      const h = d > 0 ? pose.heading : pose.heading + Math.PI;
      fwd.set(-Math.sin(h), 0, -Math.cos(h));
      car.position.set(pose.position.x, smp.height, pose.position.z);
      camera.position.copy(car.position).addScaledVector(fwd, -6.2); camera.position.y += 2.1;
      camera.lookAt(car.position.x + fwd.x * 8, car.position.y + 1, car.position.z + fwd.z * 8);
      map.update(0.016, car.position, camera);
      renderer.info.reset();
      renderer.render(scene, camera);
      const c = renderer.info.render.calls, t = renderer.info.render.triangles;
      sumC += c; sumT += t; n++;
      if (c > maxC) maxC = c;
      if (t > maxT) { maxT = t; worst = `s=${s0} dir=${d}`; }
    }
  }
  const mem = renderer.info.memory;
  return `perf sweep (${n} views, chase cam, q=${quality}, incl. shadow pass): calls avg ${(sumC / n).toFixed(0)} max ${maxC}; triangles avg ${(sumT / n / 1000).toFixed(0)}k max ${(maxT / 1000).toFixed(0)}k (${worst}); geometries ${mem.geometries}, textures ${mem.textures}\n`;
}

function runTests(map) {
  const lines = [];
  const log = (...a) => lines.push(a.join(' '));
  const S = { height: 0, normal: new THREE.Vector3(), surface: '', grip: 0, rolling: 0 };
  const ps = { position: new THREE.Vector3(), tangent: new THREE.Vector3(), up: new THREE.Vector3(), heading: 0 };
  const hit = { normal: new THREE.Vector3(), depth: 0, velocity: new THREE.Vector3(), kind: '' };
  let fails = 0;
  const fail = (msg) => { fails++; if (fails < 40) log('  FAIL', msg); };

  // 1) sample speed
  {
    const N = 200000, xs = new Float32Array(N), zs = new Float32Array(N), ys = new Float32Array(N);
    const main = map.roads[0];
    for (let i = 0; i < N; i++) {
      main.poseAt(Math.random() * main.length, (Math.random() * 2 - 1) * main.halfWidth, ps);
      xs[i] = ps.position.x + (Math.random() - 0.5) * 3; zs[i] = ps.position.z + (Math.random() - 0.5) * 3; ys[i] = ps.position.y + 0.5;
    }
    let acc = 0;
    for (let rep = 0; rep < 2; rep++) {
      const t0 = performance.now();
      for (let i = 0; i < N; i++) { map.sample(xs[i], zs[i], S, ys[i]); acc += S.height; }
      const dt = performance.now() - t0;
      if (rep === 1) log(`sample(): ${((dt * 1e6) / N).toFixed(0)} ns/call (${N} calls)  [chk ${acc.toFixed(0)}]`);
    }
    const t1 = performance.now();
    for (let i = 0; i < N; i++) map.collide({ x: xs[i], y: ys[i], z: zs[i] }, 1.0, hit);
    log(`collide(): ${(((performance.now() - t1) * 1e6) / N).toFixed(0)} ns/call`);
    log(`surface tris ${map.surface.triCount}, max tris/cell ${map.surface.maxPerCell}, colliders ${map.colliders.count}`);
  }

  // 2) lane continuity on every road
  for (const r of map.roads) {
    const dirs = r.oneWay ? [1] : [1, -1];
    let maxJump = 0, maxOff = 0, minNy = 1, steps = 0, worstAt = '';
    for (const d of dirs) for (let k = 0; k < r.lanesPerDir; k++) {
      const lat = r.laneLateral(d, k);
      let prevH = null, prevY = null;
      for (let s = 0; s <= r.length; s += 0.5) {
        r.poseAt(s, lat, ps);
        map.sample(ps.position.x, ps.position.z, S, ps.position.y + 0.5);
        const off = Math.abs(S.height - ps.position.y);
        if (off > maxOff) { maxOff = off; if (off > 0.05) worstAt = `${r.id} s=${s.toFixed(1)} lane ${d}/${k} off ${off.toFixed(3)} (h ${S.height.toFixed(2)} vs ${ps.position.y.toFixed(2)})`; }
        if (prevH !== null) {
          const jump = Math.abs((S.height - prevH) - (ps.position.y - prevY));
          if (jump > maxJump) maxJump = jump;
          if (jump > 0.02) fail(`${r.id} step jump ${jump.toFixed(3)} at s=${s.toFixed(1)} lane ${d}/${k}`);
        }
        if (S.normal.y < minNy) minNy = S.normal.y;
        prevH = S.height; prevY = ps.position.y; steps++;
      }
    }
    log(`${r.id}: len ${r.length.toFixed(0)} m, ${steps} lane samples, max step ${(maxJump * 100).toFixed(2)} cm, max off-deck ${(maxOff * 100).toFixed(1)} cm, min normal.y ${minNy.toFixed(4)} ${worstAt ? '\n   worst: ' + worstAt : ''}`);
    if (maxOff > 0.05) fail(`${r.id} lane pose off the deck by ${maxOff.toFixed(3)}`);
  }

  // 2b) lateral sweeps (holes across the full width, incl. ramp gores)
  {
    let holes = 0, sweeps = 0;
    for (const r of map.roads) {
      const W = r.halfWidth;
      for (let s = 1; s < r.length - 1; s += r.oneWay ? 3 : 7) {
        for (let lat = -W + 0.6; lat <= W - 0.6; lat += 0.3) {
          r.poseAt(s, lat, ps);
          map.sample(ps.position.x, ps.position.z, S, ps.position.y + 0.5);
          sweeps++;
          if (Math.abs(S.height - ps.position.y) > 0.06) { holes++; if (holes < 6) fail(`hole/step on ${r.id} s=${s.toFixed(0)} lat=${lat.toFixed(1)}: ${S.height.toFixed(2)} vs ${ps.position.y.toFixed(2)}`); }
        }
      }
    }
    log(`lateral sweeps: ${sweeps} samples, ${holes} off-deck`);
  }

  // 3) multi-level: every place where two roads overlap vertically
  {
    let checks = 0, bad = 0;
    const main = map.roads[0];
    for (const r of map.roads) {
      if (r === main) continue;
      for (let s = 0; s < r.length; s += 4) {
        r.poseAt(s, r.laneLateral(1, 0), ps);
        const y = ps.position.y;
        // is there another deck above or below?
        map.sample(ps.position.x, ps.position.z, S, y + 30);
        const top = S.height;
        if (top > y + 4) {
          checks++;
          map.sample(ps.position.x, ps.position.z, S, y + 0.5);
          if (Math.abs(S.height - y) > 0.05) { bad++; fail(`lower level wrong on ${r.id} s=${s}: got ${S.height.toFixed(2)} want ${y.toFixed(2)} (upper ${top.toFixed(2)})`); }
          if (top - y < 6 + 1.6) fail(`clearance only ${(top - y).toFixed(2)} m on ${r.id} s=${s}`);
        }
      }
    }
    log(`multi-level checks: ${checks} points under another deck, ${bad} wrong`);
  }

  // 4) barriers: try to push a car out sideways at random points
  {
    let tries = 0, escapes = 0;
    for (const r of map.roads) {
      for (let k = 0; k < 60; k++) {
        const s = 5 + Math.random() * (r.length - 10);
        const i = r.path.indexOf(s);
        for (const side of [-1, 1]) {
          const arr = side < 0 ? r.barL : r.barR;
          const bar = arr[i];
          if (!bar && r.kind[i] !== 3) continue;
          // skip barrier ends (gore noses / run ends): a car may legitimately slide around them
          let endNear = false;
          for (let d = -3; d <= 3; d++) { const j = r.closed ? (i + d + r.path.count) % r.path.count : Math.min(r.path.count - 1, Math.max(0, i + d)); if (arr[j] !== bar || r.kind[j] !== r.kind[i]) endNear = true; }
          if (endNear) continue;
          tries++;
          // walk outward from the lane centre, resolving collisions
          r.poseAt(s, side * (r.halfWidth - 3), ps);
          const pos = new THREE.Vector3(ps.position.x, ps.position.y + 0.55, ps.position.z);
          const rx = Math.cos(Math.atan2(ps.tangent.z, ps.tangent.x) + Math.PI / 2) * side, rz = Math.sin(Math.atan2(ps.tangent.z, ps.tangent.x) + Math.PI / 2) * side;
          for (let st = 0; st < 40; st++) {
            pos.x += rx * 0.25; pos.z += rz * 0.25;
            const h = map.collide(pos, 1.0, hit);
            if (h) { pos.x += h.normal.x * h.depth; pos.z += h.normal.z * h.depth; }
          }
          const n = {};
          r.path.project(pos.x, pos.z, s, 30, n);
          if (Math.abs(n.lateral) > r.halfWidth - 0.4) { escapes++; fail(`escaped barrier on ${r.id} s=${s.toFixed(0)} side ${side} lateral ${n.lateral.toFixed(2)}`); }
        }
      }
    }
    log(`barrier push tests: ${tries}, escapes ${escapes}`);
  }

  // 5) spawn points
  {
    let bad = 0;
    for (const sp of map.spawnPoints) {
      map.sample(sp.position.x, sp.position.z, S, sp.position.y + 0.5);
      if (Math.abs(S.height - sp.position.y) > 0.03 || S.surface !== 'asphalt') { bad++; fail(`spawn off road ${sp.position.toArray().map((v) => v.toFixed(1))} ${S.surface}`); }
      const np = map.nearestRoadPose(sp.position);
      let dh = Math.abs(np.heading - sp.heading); if (dh > Math.PI) dh = 2 * Math.PI - dh;
      if (dh > 0.05 || np.position.distanceTo(sp.position) > 0.3) { bad++; fail(`nearestRoadPose mismatch at spawn: dh ${dh.toFixed(3)} d ${np.position.distanceTo(sp.position).toFixed(2)}`); }
    }
    log(`spawn points: ${map.spawnPoints.length}, bad ${bad}`);
  }

  // 6) tunnel factor
  {
    const main = map.roads[0];
    let inT = 0, out = 0;
    for (let s = 0; s < main.length; s += 20) {
      main.poseAt(s, 5, ps);
      const f = map.tunnelFactor(ps.position);
      const t = main.kind[main.path.indexOf(s)] === 3;
      if (t && f > 0.99) inT++;
      if (!t && f > 0) out++;
    }
    log(`tunnelFactor: ${inT} tunnel samples at 1.0, ${out} open-air samples > 0 (portal fades)`);
  }
  log(fails ? `\n${fails} FAILURES` : '\nALL CHECKS PASSED');
  return lines.join('\n');
}

main().catch((e) => { hud.textContent = 'ERROR ' + e.stack; console.error(e); });
window.__MAPS = MAPS;
