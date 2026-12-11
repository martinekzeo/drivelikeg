// Traffic lab: fake 6 km 3+3 loop, a fake player weaving at 220 km/h, live debug (overlap detector,
// update timing, draw calls), determinism + 10-minute overlap tests (keys D / T or ?test=1).
import * as THREE from 'three';
import { Traffic } from '../src/traffic/traffic.js';
import { VEHICLE_TYPES } from '../src/traffic/vehicleTypes.js';
import { createFakeMap } from './trafficlab.fakemap.js';
import { overlapTest, determinismTest, report } from './trafficlab.tests.js';

const qs = new URLSearchParams(location.search);
let night = qs.get('night') === '1';
let camMode = qs.get('cam') || 'chase';
const seed = Number(qs.get('seed') || 2024);
const t0 = Number(qs.get('t') || 600);

const canvas = document.getElementById('c');
const hud = document.getElementById('hud');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.setSize(innerWidth, innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.info.autoReset = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.3, 4000);
const hemi = new THREE.HemisphereLight(0xfff1dd, 0x6a6a9a, 1.1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff0d8, 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 400 });
sun.shadow.bias = -0.0005;
scene.add(sun, sun.target);
function applyTimeOfDay() {
  if (night) {
    scene.background = new THREE.Color(0x141a38);
    scene.fog = new THREE.Fog(0x141a38, 120, 1300);
    hemi.color.setHex(0x6070b0); hemi.groundColor.setHex(0x1a1630); hemi.intensity = 0.55;
    sun.color.setHex(0x8fa0ff); sun.intensity = 0.25;
  } else {
    scene.background = new THREE.Color(0xbfd8ee);
    scene.fog = new THREE.Fog(0xbfd8ee, 250, 2200);
    hemi.color.setHex(0xfff1dd); hemi.groundColor.setHex(0x6a6a9a); hemi.intensity = 1.1;
    sun.color.setHex(0xfff0d8); sun.intensity = 2.2;
  }
  map.isNight = night;
}


// ---- fake map + road rendering
const realMapId = qs.get('map');
let map;
if (realMapId) {
  const { createMap } = await import('../src/maps/index.js');
  const settings = { quality: 'high', q: (l, m, h) => h };
  map = await createMap(realMapId, scene, renderer, settings);
  night = !!map.isNight;
  scene.remove(hemi, sun, sun.target);
} else map = createFakeMap({ night });
const road = map.roads.find((r) => r.traffic) || map.roads[0];
if (realMapId) road.median ??= 2;
const pose = { position: new THREE.Vector3(), tangent: new THREE.Vector3(), up: new THREE.Vector3(), heading: 0 };
if (!realMapId) applyTimeOfDay();
if (!realMapId) {
  const LW = road.laneWidth, MED = road.median, EDGE = MED + 3 * LW + 1.2;
  const pos = [], col = [];
  const cA = new THREE.Color(night ? 0x2b2d36 : 0x4a4c55), cL = new THREE.Color(0xeeeeea), cY = new THREE.Color(0xe8c44a);
  const cG = new THREE.Color(night ? 0x243828 : 0x7fae5a), cM = new THREE.Color(0xb8b4aa), cM2 = new THREE.Color(0x8d8a84);
  const P = (s, lat, lift) => {
    road.poseAt(s, lat, pose);
    return [pose.position.x + pose.up.x * lift, pose.position.y + pose.up.y * lift, pose.position.z + pose.up.z * lift];
  };
  const quad = (a, b, c, d, color) => {
    for (const v of [a, b, c, a, c, d]) { pos.push(...v); col.push(color.r, color.g, color.b); }
  };
  const step = 6, n = Math.ceil(road.length / step);
  for (let i = 0; i < n; i++) {
    const s0 = i * step, s1 = Math.min(road.length, (i + 1) * step);
    // asphalt both sides
    quad(P(s0, -EDGE, 0), P(s0, EDGE, 0), P(s1, EDGE, 0), P(s1, -EDGE, 0), cA);
    // grass embankments
    for (const sg of [-1, 1]) {
      const a = P(s0, sg * EDGE, 0), b = P(s1, sg * EDGE, 0);
      road.poseAt(s0, sg * (EDGE + 40), pose); const c = [pose.position.x, -18, pose.position.z];
      road.poseAt(s1, sg * (EDGE + 40), pose); const d = [pose.position.x, -18, pose.position.z];
      if (sg > 0) quad(a, c, d, b, cG); else quad(a, b, d, c, cG);
    }
    // lines
    const line = (lat, w, color, dashed) => {
      if (dashed && (i % 3) !== 0) return;
      quad(P(s0, lat - w, 0.03), P(s0, lat + w, 0.03), P(s1, lat + w, 0.03), P(s1, lat - w, 0.03), color);
    };
    for (const sg of [-1, 1]) {
      line(sg * (MED + 0.25), 0.08, cY, false);
      line(sg * (MED + 3 * LW - 0.1), 0.1, cL, false);
      for (let k = 1; k < 3; k++) line(sg * (MED + k * LW), 0.08, cL, true);
    }
    // median barrier
    const h = 0.9;
    quad(P(s0, -0.3, 0), P(s1, -0.3, 0), P(s1, -0.15, h), P(s0, -0.15, h), cM2);
    quad(P(s0, 0.3, 0), P(s0, 0.15, h), P(s1, 0.15, h), P(s1, 0.3, 0), cM2);
    quad(P(s0, -0.15, h), P(s1, -0.15, h), P(s1, 0.15, h), P(s0, 0.15, h), cM);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide }));
  m.receiveShadow = true;
  scene.add(m);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000), new THREE.MeshLambertMaterial({ color: night ? 0x1d2c22 : 0x77a457 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -18;
  scene.add(ground);
}

// ---- traffic
const traffic = new Traffic(scene, map, { quality: 'high', q: (l, m, h) => h }, { seed });
if (qs.get('density')) traffic.setDensity(Number(qs.get('density')));

// ---- fake player (weaves through traffic using traffic.collide look-ahead)
const player = { s: 120, lat: road.laneLateral(1, 1), lane: 1, speed: 220 / 3.6, targetSpeed: 220 / 3.6, hits: 0 };
const playerMesh = new THREE.Mesh(traffic.geometries[0].clone(), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, color: 0xff6a3a }));
playerMesh.geometry.deleteAttribute('iSig');
playerMesh.castShadow = true;
scene.add(playerMesh);
const probe = { normal: new THREE.Vector3(), velocity: new THREE.Vector3(), depth: 0, kind: '' };
const tmpV = new THREE.Vector3();
function laneClear(lane, from, to) {
  const lat = road.laneLateral(1, lane);
  for (let d = from; d <= to; d += 6) {
    road.poseAt(player.s + d, lat, pose);
    tmpV.copy(pose.position); tmpV.y += 0.6;
    if (traffic.collide(tmpV, 2.6, probe)) return false;
  }
  return true;
}
let decideT = 0;
function updatePlayer(dt) {
  decideT -= dt;
  if (decideT <= 0) {
    decideT = 0.15;
    if (!laneClear(player.lane, 6, 70)) {
      const opts = [player.lane - 1, player.lane + 1].filter((l) => l >= 0 && l < 3).sort(() => Math.random() - 0.5);
      const ok = opts.find((l) => laneClear(l, -8, 45));
      if (ok !== undefined) player.lane = ok;
      player.targetSpeed = ok !== undefined ? 220 / 3.6 : 125 / 3.6;
    } else player.targetSpeed = 220 / 3.6;
  }
  player.speed += Math.max(-9 * dt, Math.min(5 * dt, player.targetSpeed - player.speed));
  player.s = (player.s + player.speed * dt) % road.length;
  const tl = road.laneLateral(1, player.lane);
  player.lat += Math.max(-4 * dt, Math.min(4 * dt, tl - player.lat));
  road.poseAt(player.s, player.lat, pose);
  playerMesh.position.copy(pose.position);
  const f = pose.tangent, u = pose.up;
  const r = new THREE.Vector3().crossVectors(f, u).normalize();
  const m = new THREE.Matrix4().makeBasis(r, u, f.clone().negate());
  playerMesh.quaternion.setFromRotationMatrix(m);
  tmpV.copy(pose.position); tmpV.y += 0.6;
  if (traffic.collide(tmpV, 1.0, probe)) player.hits++;
}

// ---- camera
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let lcUid = -1;
function updateCamera() {
  road.poseAt(player.s, player.lat, pose);
  const p = pose.position, f = pose.tangent;
  const r = new THREE.Vector3().crossVectors(f, pose.up).normalize();
  if (camMode === 'chase') { camPos.copy(p).addScaledVector(f, -9).add(new THREE.Vector3(0, 3.2, 0)); camLook.copy(p).addScaledVector(f, 25); camLook.y += 1; }
  else if (camMode === 'high') { camPos.copy(p).addScaledVector(f, -40).add(new THREE.Vector3(0, 18, 0)); camLook.copy(p).addScaledVector(f, 60); }
  else if (camMode === 'side') { camPos.copy(p).addScaledVector(r, 16).addScaledVector(f, -6); camPos.y += 3; camLook.copy(p).addScaledVector(f, 14); camLook.y += 0.5; }
  else if (camMode === 'lc') {
    // follow a vehicle that is changing lanes (indicator on), seen from behind-left
    const out = traffic._out;
    let v = null;
    for (let i = 0; i < out.count; i++) if (out.list[i].uid === lcUid) v = out.list[i];
    if (!v) for (let i = 0; i < out.count; i++) { const w = out.list[i]; if (w.signal && w.dir > 0 && Math.abs(w.latRate) > 0.2 && w.type < 4) { v = w; lcUid = w.uid; break; } }
    if (v) {
      road.poseAt(v.s, v.lat, pose);
      const q = pose.position.clone(), tf = pose.tangent.clone();
      const rr = new THREE.Vector3().crossVectors(tf, pose.up).normalize();
      camPos.copy(q).addScaledVector(tf, -11).addScaledVector(rr, -3.5); camPos.y += 3.2;
      camLook.copy(q).addScaledVector(tf, 6); camLook.y += 0.6;
    }
  }
  else if (camMode === 'top') { camPos.copy(p).add(new THREE.Vector3(0, 220, 0)).addScaledVector(f, -60); camLook.copy(p).addScaledVector(f, 60); }
  camera.position.copy(camPos);
  camera.lookAt(camLook);
  sun.position.copy(p).add(new THREE.Vector3(60, 110, 40));
  sun.target.position.copy(p);
}

// ---- showcase (all vehicle types parked in a row, blinkers on)
const showcase = camMode === 'show';
function layoutShowcase(time) {
  const rot = qs.get('rear') ? Math.PI * 0.25 : -Math.PI * 0.72;
  const spots = [[-9, 0], [-4.5, 0], [0, 0], [4.5, 0], [9, 0], [-9, -13], [0, -13], [10, -13]];
  const paints = [0xf2f0ea, 0xc4392f, 0x2f5fa8, 0x3d7a4a, 0xe9e6dc, 0xe0b23a, 0x2f5fa8, 0xc4392f];
  traffic.meshes.forEach((m, i) => {
    m.count = 1; m.visible = true;
    const mat = new THREE.Matrix4().makeRotationY(rot).setPosition(spots[i][0], 0, spots[i][1]);
    m.setMatrixAt(0, mat);
    m.setColorAt(0, new THREE.Color(paints[i]));
    const on = (time * 1.45) % 1 < 0.55 ? 1 : 0;
    m.geometry.attributes.iSig.array[0] = on; m.geometry.attributes.iSig.array[1] = 0;
    m.geometry.attributes.iSig.needsUpdate = true;
    m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true;
  });
  traffic.poolMesh.visible = false;
  const ground = scene.children.find((o) => o.geometry && o.geometry.type === 'PlaneGeometry');
  ground.position.y = 0;
  const zoom = Number(qs.get('zoom') || 1);
  camera.position.set(0, 7 / zoom + 1, 20 / zoom);
  camera.lookAt(0, 1.2, -4 / zoom);
  sun.position.set(30, 50, 30); sun.target.position.set(0, 0, 0);
  Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30 });
  sun.shadow.camera.updateProjectionMatrix();
}
if (showcase) {
  // hide the road so the row stands on the plain ground
  scene.children.filter((o) => o.isMesh && o !== playerMesh && o.geometry?.type !== 'PlaneGeometry').forEach((o) => { o.visible = false; });
  playerMesh.visible = false;
}

// ---- live overlap detector (world OBBs, SAT in XZ)
let liveOverlaps = 0, liveChecks = 0;
function obbOverlap(i, j) {
  const T = traffic;
  const ax = [T.afx[i], T.afz[i]], bx = [T.afx[j], T.afz[j]];
  const axes = [ax, [-ax[1], ax[0]], bx, [-bx[1], bx[0]]];
  const dx = T.ax[j] - T.ax[i], dz = T.az[j] - T.az[i];
  for (const [nx, nz] of axes) {
    const ra = T.ahl[i] * Math.abs(ax[0] * nx + ax[1] * nz) + T.ahw[i] * Math.abs(-ax[1] * nx + ax[0] * nz);
    const rb = T.ahl[j] * Math.abs(bx[0] * nx + bx[1] * nz) + T.ahw[j] * Math.abs(-bx[1] * nx + bx[0] * nz);
    if (Math.abs(dx * nx + dz * nz) > ra + rb) return false;
  }
  return Math.abs(T.ay[j] - T.ay[i]) < 3;
}
function detectOverlaps() {
  const n = traffic.activeCount;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const dx = traffic.ax[j] - traffic.ax[i], dz = traffic.az[j] - traffic.az[i];
    if (dx * dx + dz * dz > 400) continue;
    liveChecks++;
    if (obbOverlap(i, j)) liveOverlaps++;
  }
}

// ---- tests
let testText = '';
function runDeterminism() {
  const d = determinismTest([road], seed, 1234.5);
  // Traffic-class path: jump vs frames
  const tA = new Traffic(new THREE.Scene(), map, null, { seed }), tB = new Traffic(new THREE.Scene(), map, null, { seed });
  const f = new THREE.Vector3(); road.poseAt(300, 0, pose); f.copy(pose.position);
  let t = 1200; while (t < 1234.5) { const dt = Math.min(1234.5 - t, 0.004 + Math.random() * 0.05); t += dt; tB.update(dt, t, f); }
  tA.update(0.016, 1234.5, f);
  let err = 0; const pa = tA.debugPositions(), pb = tB.debugPositions();
  for (const [k, p] of pa) { const q = pb.get(k); err = q ? Math.max(err, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])) : Infinity; }
  tA.dispose(); tB.dispose();
  testText += `\ndeterminism t=1234.5: model ${d.count} veh err ${d.maxErr} m · Traffic ${pa.size} veh err ${(err * 1000).toFixed(4)} mm ${err < 1e-3 && d.maxErr < 1e-3 ? 'OK' : 'FAIL'}`;
}
function runOverlap() {
  const t = performance.now();
  const res = [];
  for (const dens of [0.3, 0.6, 1.0]) {
    const r = overlapTest([road], seed, 1000, 600, 0.1, dens);
    res.push(`d${dens}: ${r.maxCount} veh, min gap ${r.minGap.toFixed(1)} m`);
  }
  testText += `\n10-min overlap test (${((performance.now() - t) / 1000).toFixed(1)} s): ${res.join(' · ')} → ${report.fails ? report.fails + ' FAILS: ' + report.messages[0] : 'no overlaps, no jumps'}`;
}
addEventListener('keydown', (e) => {
  if (e.key === 'c') camMode = { chase: 'high', high: 'side', side: 'top', top: 'chase' }[camMode] || 'chase';
  if (e.key === 'n') { night = !night; applyTimeOfDay(); }
  if (e.key === '+') traffic.setDensity(traffic.density + 0.1);
  if (e.key === '-') traffic.setDensity(traffic.density - 0.1);
  if (e.key === 'd') runDeterminism();
  if (e.key === 't') runOverlap();
});
if (qs.get('bench') === '1') setTimeout(() => {
  const f = new THREE.Vector3(); road.poseAt(1000, 0, pose); f.copy(pose.position);
  for (const dens of [0.5, 0.7, 0.85, 1.0]) {
    traffic.setDensity(dens);
    for (let i = 0; i < 60; i++) traffic.update(1 / 60, 2000 + i / 60, f);
    const a = performance.now();
    const N = 600;
    for (let i = 0; i < N; i++) traffic.update(1 / 60, 2001 + i / 60, f);
    testText += `\nbench density ${dens}: ${((performance.now() - a) / N).toFixed(3)} ms/update, ${traffic.activeCount} active`;
  }
  traffic.setDensity(0.85);
}, 300);
if (qs.get('test') === '1') setTimeout(() => { runDeterminism(); runOverlap(); }, 500);

// ---- loop
const clock = new THREE.Clock();
let simT = t0, frames = 0, upd = 0, updAvg = 0, fps = 0, fpsT = 0, fpsN = 0;
function frame() {
  const dt = Math.min(0.05, clock.getDelta());
  simT += dt;
  if (showcase) {
    layoutShowcase(simT);
  } else {
    updatePlayer(dt);
    updateCamera();
    const a = performance.now();
    traffic.update(dt, simT, camera.position);
    if (realMapId && map.update) map.update(dt, playerMesh.position, camera);
    upd += performance.now() - a;
    if (++frames % 30 === 0) { updAvg = upd / 30; upd = 0; }
    if (frames % 5 === 0) detectOverlaps();
  }
  renderer.info.reset();
  renderer.render(scene, camera);
  fpsT += dt; fpsN++;
  if (fpsT > 0.5) { fps = fpsN / fpsT; fpsT = 0; fpsN = 0; }
  const tri = traffic.tris;
  hud.textContent = `traffic lab  seed ${seed}  t=${simT.toFixed(1)} s  ${night ? 'night' : 'day'}  cam ${camMode}\n`
    + `fps ${fps.toFixed(0)}  traffic.update ${updAvg.toFixed(3)} ms  active ${traffic.activeCount}  density ${traffic.density.toFixed(2)}\n`
    + `draw calls ${renderer.info.render.calls} (traffic ${traffic.drawCalls})  frame tris ${renderer.info.render.triangles}\n`
    + `tris/type ${VEHICLE_TYPES.map((t, i) => t.id + ' ' + tri[i]).join(', ')}\n`
    + `player ${(player.speed * 3.6).toFixed(0)} km/h lane ${player.lane}  probe hits ${player.hits}\n`
    + `live overlap detector: ${liveOverlaps} overlaps in ${liveChecks} close-pair checks` + testText;
  requestAnimationFrame(frame);
}
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });
requestAnimationFrame(frame);
