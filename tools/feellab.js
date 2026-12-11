// Feel lab – camera feel + post + mirrors on a real map with traffic (not part of the game build).
//   http://localhost:5187/tools/feellab.html?kmh=400&cam=cockpit&night=0
// URL params:
//   kmh=400  cam=cockpit|chase|far|hood|bumper  night=0|1 (coast|city)  map=<id>  car=aurora  q=low|medium|high
//   s=<start m>  lane=0..2  density=0..1  shake=0..1  post=0|1  mirrors=0|1  freeze=<sim s> (stop sim → still frame)
//   wind=0 → no world-space wind streaks (src/fx/speedFx.js)   atlas=1 → show the mirror atlas RT
//   pr=<pixel ratio override>  aa=0|1 (canvas MSAA; main.js should use aa=0 when post is on)
//   bench=1 → alternates post on/off (+ mirrors) and prints GPU timings (EXT_disjoint_timer_query_webgl2)
//   nm=<sim s> → synthetic near-miss at that time (for screenshots)
// Keys: P post on/off, M mirrors on/off, W wind streaks, C camera, N near-miss, +/- speed, Space pause.
import * as THREE from 'three';
import { createMap } from '../src/maps/index.js';
import { Traffic } from '../src/traffic/traffic.js';
import { CarView } from '../src/car/carView.js';
import { getCar } from '../src/data/cars.js';
import { defaultTune } from '../src/data/tuning.js';
import { CameraRig } from '../src/camera/cameraRig.js';
import { Post } from '../src/render/post.js';
import { Mirrors } from '../src/render/mirrors.js';
import { SpeedFx } from '../src/fx/speedFx.js';

const P = new URLSearchParams(location.search);
const num = (k, d) => (P.has(k) ? parseFloat(P.get(k)) : d);
let kmh = num('kmh', 400);
const night = P.get('night') === '1';
const mapId = P.get('map') || (night ? 'city' : 'coast');
const quality = P.get('q') || 'medium';
const carId = P.get('car') || 'aurora';
const freezeAt = num('freeze', Infinity);
const nmAt = num('nm', -1);
const bench = P.get('bench') === '1';
const settings = {
  quality, timeOfDay: night ? 'night' : 'day', cameraShake: num('shake', 1), camera: P.get('cam') || 'cockpit',
  q: (l, m, h) => (quality === 'low' ? l : quality === 'high' ? h : m),
};
const hud = document.getElementById('hud');
const spdEl = document.getElementById('spd');

// ------------------------------------------------------------------ renderer (as main.js)
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: P.has('aa') ? P.get('aa') === '1' : quality !== 'low', powerPreference: 'high-performance', stencil: false });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const camera = new THREE.PerspectiveCamera(72, 1, 0.08, 6000);
const post = new Post(renderer, settings);
if (P.get('post') === '0') post.enabled = false;
const mirrors = new Mirrors(renderer, settings);
if (P.get('mirrors') === '0') mirrors.enabled = false;
function applySize() {
  const pr = P.has('pr') ? num('pr', 1) : Math.min(window.devicePixelRatio || 1, settings.q(1, 1.5, 2));
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  post.setSize(window.innerWidth, window.innerHeight, pr);
}
window.addEventListener('resize', applySize);
applySize();

// ------------------------------------------------------------------ GPU timer
class GpuTimer {
  constructor(gl) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.pending = [];
    this.cur = null;
    this.stats = {};
  }
  begin(label) {
    if (!this.ext || this.cur) return;
    const q = this.gl.createQuery();
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.cur = { q, label, gen: this.gen || 0 };
  }
  end() {
    if (!this.cur) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.cur);
    this.cur = null;
  }
  poll() {
    if (!this.ext) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    for (let i = 0; i < this.pending.length; i++) {
      const p = this.pending[i];
      if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) continue;
      if (!disjoint && p.gen === (this.gen || 0)) {
        const ms = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6;
        const s = this.stats[p.label] || (this.stats[p.label] = { ema: ms, sum: 0, n: 0 });
        s.ema += (ms - s.ema) * 0.05; s.sum += ms; s.n++;
      }
      gl.deleteQuery(p.q);
      this.pending.splice(i--, 1);
    }
  }
  avg(label) { const s = this.stats[label]; return s && s.n ? s.sum / s.n : NaN; }
  reset() { this.stats = {}; this.gen = (this.gen || 0) + 1; }
}
const timer = new GpuTimer(renderer.getContext());
post.timer = timer;
mirrors.timer = timer;

// ------------------------------------------------------------------ world
const scene = new THREE.Scene();
const smp = { height: 0, normal: new THREE.Vector3(), surface: 'asphalt', grip: 1, rolling: 0 };
let map, traffic, road, carView, rig, laneLat, speedFx;
const spec = getCar(carId);
const rp = { position: new THREE.Vector3(), tangent: new THREE.Vector3(), up: new THREE.Vector3(), heading: 0 };
const pose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
const veh = {
  spec, position: pose.position, quaternion: pose.quaternion, velocity: new THREE.Vector3(), angularVelocity: new THREE.Vector3(),
  speed: 0, steerAngle: 0, lateralG: 0, rpm: 7400, gear: 6, brake: 0, throttle: 1, impact: { strength: 0, time: -1 },
  wheels: [0, 1, 2, 3].map(() => ({ offset: 0, steer: 0, spinAngle: 0, surface: 'asphalt' })),
};
const passBy = [];
const feel = { passBy, passByCount: 0 };
let s = num('s', 600), lat = 0, latV = 0, lane = Math.round(num('lane', 1)), targetLat = 0, prevHeading = null;
let simT = 0, clock = num('t', 30), paused = false, nmDone = false, lastPick = -1;
const _right = new THREE.Vector3(), _fwd = new THREE.Vector3(), _back = new THREE.Vector3(), _m = new THREE.Matrix4();

async function main() {
  map = await createMap(mapId, scene, renderer, settings);
  if (map.load) await map.load();
  settings.timeOfDay = map.isNight ? 'night' : 'day';
  road = map.roads.find((r) => r.id === 'main') || map.roads[0];
  laneLat = [];
  for (let k = 0; k < road.lanesPerDir; k++) laneLat.push(road.laneLateral(1, k));
  lane = Math.max(0, Math.min(laneLat.length - 1, lane));
  lat = targetLat = laneLat[lane];
  traffic = new Traffic(scene, map, settings, { seed: 12345 });
  traffic.setDensity(num('density', 0.85));
  traffic.setFocus(pose.position);
  carView = new CarView(spec, defaultTune(spec), settings, { ownLight: true });
  scene.add(carView.object3D);
  carView.setHeadlights(!!map.isNight);
  rig = new CameraRig(camera, { sample: (x, z, out, y) => map.sample(x, z, out, y) }, settings);
  rig.carView = carView;
  rig.carInfo = carView.info;
  carView.setInterior(rig.mode.id === 'cockpit');
  mirrors.attach(carView);
  speedFx = new SpeedFx(scene, settings);
  if (P.get('wind') === '0') speedFx.enabled = false;
  placeCar(0);
  traffic.update(0.016, clock);
  try { post.compile(scene, camera); } catch (e) { console.warn(e); }
  window.__feel = { rig, post, mirrors, traffic, map, carView, timer, renderer };
  requestAnimationFrame(loop);
}

/** Autopilot: keep the lane while it is clear, else move to the adjacent lane with the longest gap. */
function pickLane() {
  const n = laneLat.length;
  const gap = new Array(n).fill(999);
  const side = new Array(n).fill(false);
  const fx = _fwd.x, fz = _fwd.z, rx = _right.x, rz = _right.z;
  for (let i = 0; i < traffic.activeCount; i++) {
    const dx = traffic.ax[i] - pose.position.x, dz = traffic.az[i] - pose.position.z;
    if (Math.abs(traffic.ay[i] - pose.position.y) > 4) continue;
    const along = dx * fx + dz * fz;
    if (along < -12 || along > 220) continue;
    const l = dx * rx + dz * rz + lat;
    for (let k = 0; k < n; k++) {
      if (Math.abs(l - laneLat[k]) > 1.8) continue;
      if (along > 6) gap[k] = Math.min(gap[k], along);
      else side[k] = true;
    }
  }
  const v = kmh / 3.6;
  if (gap[lane] > v * 1.3) return;
  let best = lane;
  for (const k of [lane - 1, lane + 1]) if (k >= 0 && k < n && !side[k] && gap[k] > gap[best] + 8) best = k;
  if (best !== lane) { lane = best; targetLat = laneLat[lane]; }
}

function placeCar(dt) {
  const v = kmh / 3.6;
  // lateral spring toward the target lane
  const w = 2.6;
  let la = w * w * (targetLat - lat) - 2 * w * latV;
  la = Math.max(-8.5, Math.min(8.5, la));
  latV = Math.max(-7, Math.min(7, latV + la * dt));
  lat += latV * dt;
  s += v * dt;
  if (road.closed) s = ((s % road.length) + road.length) % road.length;
  road.poseAt(s, lat, rp);
  map.sample(rp.position.x, rp.position.z, smp, rp.position.y + 1);
  const up = rp.up && rp.up.lengthSq() > 0.5 ? rp.up : _back.set(0, 1, 0);
  _fwd.copy(rp.tangent).normalize();
  _right.crossVectors(_fwd, up).normalize();
  const yawOff = Math.atan2(latV, Math.max(v, 1));
  _fwd.multiplyScalar(Math.cos(yawOff)).addScaledVector(_right, Math.sin(yawOff)).normalize();
  _right.crossVectors(_fwd, up).normalize();
  const upn = _back.crossVectors(_right, _fwd).normalize();
  const bk = new THREE.Vector3().copy(_fwd).negate();
  _m.makeBasis(_right, upn, bk);
  pose.quaternion.setFromRotationMatrix(_m);
  pose.position.set(rp.position.x, (isFinite(smp.height) ? smp.height : rp.position.y) + spec.dims.cgHeight, rp.position.z);
  veh.velocity.copy(_fwd).multiplyScalar(v);
  veh.speed = v;
  const heading = Math.atan2(-_fwd.x, -_fwd.z);
  if (prevHeading !== null && dt > 0) {
    let dh = heading - prevHeading;
    if (dh > Math.PI) dh -= 2 * Math.PI; else if (dh < -Math.PI) dh += 2 * Math.PI;
    veh.angularVelocity.y += (dh / dt - veh.angularVelocity.y) * Math.min(1, dt * 10);
  }
  prevHeading = heading;
  veh.steerAngle = Math.max(-0.3, Math.min(0.3, la / (v * v + 1) * spec.dims.wheelbase * 8));
  veh.lateralG = la / 9.81;
  for (const wh of veh.wheels) { wh.spinAngle += (v / (spec.dims.wheelRadius || 0.33)) * dt; wh.steer = 0; }
  veh.wheels[0].steer = veh.wheels[1].steer = veh.steerAngle;
  veh.wheels.forEach((wh) => { wh.surface = smp.surface || 'asphalt'; });
}

// ------------------------------------------------------------------ input
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'p') post.enabled = !post.enabled;
  else if (k === 'm') mirrors.enabled = !mirrors.enabled;
  else if (k === 'c') { rig.next(); carView.setInterior(rig.mode.id === 'cockpit'); }
  else if (k === 'n') rig._fireNearMiss(1, Math.random() < 0.5 ? -1 : 1);
  else if (k === '+' || k === '=') kmh = Math.min(450, kmh + 25);
  else if (k === '-') kmh = Math.max(0, kmh - 25);
  else if (k === ' ') paused = !paused;
  else if (k === 'w') speedFx.enabled = !speedFx.enabled;
});

// ------------------------------------------------------------------ loop
let last = performance.now(), frameEma = 16.7, frames = 0;
const benchRes = [];
let benchPhase = -1, benchT = 0;
const BENCH = [
  { label: 'post+mirrors', post: true, mirrors: true },
  { label: 'post only', post: true, mirrors: false },
  { label: 'direct', post: false, mirrors: false },
  { label: 'direct+mirrors', post: false, mirrors: true },
];

function loop(now) {
  requestAnimationFrame(loop);
  let dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  frameEma += (dt * 1000 - frameEma) * 0.05;
  frames++;
  if (paused || simT >= freezeAt) dt = 0;
  simT += dt;
  clock += dt;

  if (bench) {
    benchT += (now - (loop.prev || now)) / 1000;
    loop.prev = now;
    if (benchPhase < 0 || benchT > 2.5) {
      if (benchPhase >= 0) {
        const b = BENCH[benchPhase % BENCH.length];
        benchRes.push(`${b.label.padEnd(15)} ${renderer.domElement.width}x${renderer.domElement.height} scene ${fmt(timer.avg('post.scene'))} final ${fmt(timer.avg('post.final'))} direct ${fmt(timer.avg('direct'))} mirrors ${fmt(timer.avg('mirrors'))}  frame ${frameEma.toFixed(1)}`);
        if (benchRes.length > 8) benchRes.shift();
      }
      benchPhase++;
      benchT = 0;
      const b = BENCH[benchPhase % BENCH.length];
      post.enabled = b.post; mirrors.enabled = b.mirrors;
      timer.reset();
    }
  }

  if (dt > 0) {
    if (((simT * 4) | 0) !== lastPick) { lastPick = (simT * 4) | 0; pickLane(); }
    placeCar(dt);
  }
  traffic.update(dt, clock);
  carView.update(veh, dt, pose);
  feel.passByCount = traffic.nearby(pose.position, 45, passBy, veh.velocity);
  rig.update(dt, pose, veh, false, feel);
  if (nmAt >= 0 && !nmDone && simT >= nmAt) { nmDone = true; rig._fireNearMiss(1, 1); }
  map.update(dt, pose.position, camera);
  speedFx.update(dt, camera, veh.velocity, map.tunnelFactor ? map.tunnelFactor(pose.position) : 0);
  const tunnel = map.tunnelFactor ? map.tunnelFactor(pose.position) : 0;

  timer.poll();
  if (rig.mode.id === 'cockpit') mirrors.update(scene, pose);
  if (post.enabled) post.render(scene, camera, dt, { speed: veh.speed, nearMiss: rig.nearMiss, tunnel, isNight: !!map.isNight, velocity: veh.velocity });
  else { timer.begin('direct'); renderer.render(scene, camera); timer.end(); }

  if (atlasDbg && mirrors.rt) {
    atlasMat.map = mirrors.rt.texture;
    const W = mirrors.rt.width, H = mirrors.rt.height, sc = 2;
    atlasQuad.scale.set(W * sc, H * sc, 1);
    atlasQuad.position.set(10 + W * sc / 2, window.innerHeight - 110 - H * sc / 2, 0);
    atlasCam.right = window.innerWidth; atlasCam.top = window.innerHeight; atlasCam.updateProjectionMatrix();
    renderer.autoClear = false; renderer.render(atlasScene, atlasCam); renderer.autoClear = true;
  }
  if (frames % 10 === 0 || frames < 40) {
    const st = (l) => (timer.stats[l] ? timer.stats[l].ema.toFixed(2) : '–');
    hud.textContent =
      `${map.name} q=${quality} cam=${rig.mode.id}  post ${post.enabled ? 'ON' : 'off'} (P)  mirrors ${mirrors.enabled ? 'ON' : 'off'} (M)  wind ${speedFx.enabled ? 'ON' : 'off'} (W)\n` +
      `frame ${frameEma.toFixed(1)} ms (#${frames})   GPU: scene→RT ${st('post.scene')}  final ${st('post.final')}  direct ${st('direct')}  mirrors ${st('mirrors')} ms${timer.ext ? '' : ' (no timer ext)'}\n` +
      `fov ${camera.fov.toFixed(1)}  nearMiss ${rig.nearMiss.toFixed(2)} (#${rig.nearMissCount})  passBy ${feel.passByCount}${passBy[0] && feel.passByCount ? ' d0=' + passBy[0].distance.toFixed(1) : ''}  lane ${lane}  tunnel ${tunnel.toFixed(2)}  t=${simT.toFixed(1)}` +
      (bench ? '\n--- bench (avg GPU ms) ---\n' + benchRes.join('\n') : '');
    spdEl.innerHTML = `${Math.round(veh.speed * 3.6)} <small>km/h</small>`;
  }
}
const atlasDbg = P.get('atlas') === '1';
const atlasScene = new THREE.Scene();
const atlasCam = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
const atlasMat = new THREE.MeshBasicMaterial({ toneMapped: true });
const atlasQuad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), atlasMat);
atlasScene.add(atlasQuad);
const fmt = (v) => (isFinite(v) ? v.toFixed(2).padStart(5) : '  –  ');

main().catch((e) => { hud.textContent = 'ERROR ' + (e.stack || e); console.error(e); });
