// netlab – multiplayer test bench (agent NET).
//   npm run dev  (or npx vite --port 5184)  +  node server/index.js  →  http://localhost:5173/tools/netlab.html
// N bot clients (each a real Net instance) drive analytic circles; one viewer client renders them through
// RemotePlayers with plain boxes (no CarView). Wireframe "truth" boxes show where each bot really was at the
// viewer's render time → the interpolation error. Lag / jitter / loss are simulated on the viewer's receive side.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Net } from '../src/net/net.js';
import { RemotePlayers } from '../src/net/remotePlayers.js';
import { CARS } from '../src/data/cars.js';

const $ = (id) => document.getElementById(id);
const PAINTS = ['#ff3b3b', '#ffcc33', '#3bd1ff', '#7dff6a', '#c86bff', '#ff8a3b', '#ffffff', '#ff5fb0'];

// ------------------------------------------------------------------ scene
const canvas = $('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
const scene = new THREE.Scene();
scene.background = new THREE.Color('#2a3150');
scene.fog = new THREE.Fog('#2a3150', 250, 700);
const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 2000);
camera.position.set(0, 120, 170);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0, 0);
scene.add(new THREE.HemisphereLight('#fff4e0', '#4a3a6a', 1.6));
const sun = new THREE.DirectionalLight('#ffffff', 1.4);
sun.position.set(50, 100, 30);
scene.add(sun);
const grid = new THREE.GridHelper(400, 40, '#5a6490', '#3a4266');
scene.add(grid);
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// box "CarView" (same interface as src/car/carView.js, minimal)
function createBoxView(spec, tune) {
  const d = spec.dims;
  const g = new THREE.Group();
  const mat = new THREE.MeshLambertMaterial({ color: (tune && tune.paint) || '#ff8800', flatShading: true });
  const body = new THREE.Mesh(new THREE.BoxGeometry(d.width, d.height * 0.55, d.length), mat);
  body.position.y = -d.cgHeight + d.groundClearance + d.height * 0.3;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(d.width * 0.8, d.height * 0.4, d.length * 0.45), mat);
  cabin.position.set(0, body.position.y + d.height * 0.45, d.length * 0.05);
  const noseMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const nose = new THREE.Mesh(new THREE.BoxGeometry(d.width * 0.9, 0.15, 0.2), noseMat);
  nose.position.set(0, body.position.y + 0.1, -d.length / 2);
  g.add(body, cabin, nose);
  return {
    object3D: g,
    update(vl, dt, pose) { g.position.copy(pose.position); g.quaternion.copy(pose.quaternion); },
    setHeadlights(on) { noseMat.color.set(on ? '#ffffaa' : '#ffffff'); },
    setTune(t) { mat.color.set(t.paint || '#ff8800'); },
    dispose() { body.geometry.dispose(); cabin.geometry.dispose(); nose.geometry.dispose(); mat.dispose(); noseMat.dispose(); },
  };
}

// ------------------------------------------------------------------ bots (analytic circles)
const tmpQ = new THREE.Quaternion();
const Y = new THREE.Vector3(0, 1, 0);
class Bot {
  constructor(i, url, room) {
    this.i = i;
    this.room = room;
    this.net = new Net(url || undefined);
    this.car = CARS[i % CARS.length];
    this.R = 30 + (i % 5) * 18;
    this.cx = ((i % 3) - 1) * 40;
    this.cz = (Math.floor(i / 3) % 3 - 1) * 40;
    this.w = (12 + (i * 7) % 25) / this.R * (i % 2 ? 1 : -1);  // rad/s → 12..36 m/s
    this.phase = i * 1.3;
    this.A = 0.25; this.B = 0.6;  // speed wobble
    this.vehicle = {
      position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(), steerAngle: 0, rpm: 0, gear: 3, throttle: 0.6, brake: 0,
      wheels: [0, 1, 2, 3].map(() => ({ offset: 0, skid: 0 })),
    };
  }
  connect() {
    return this.net.connect({ name: `Bot ${this.i + 1}`, mapId: this.room, carId: this.car.id, tune: { paint: PAINTS[this.i % PAINTS.length] } });
  }
  /** pose at shared time t into out = { position, quaternion, velocity, angularVelocity } */
  poseAt(t, out) {
    const th = this.phase + this.w * t + this.A * Math.sin(this.B * t);
    const thd = this.w + this.A * this.B * Math.cos(this.B * t);
    const thdd = -this.A * this.B * this.B * Math.sin(this.B * t);
    const s = Math.sin(th), c = Math.cos(th);
    out.position.set(this.cx + this.R * c, 0.5, this.cz + this.R * s);
    out.velocity.set(-this.R * s * thd, 0, this.R * c * thd);
    const heading = Math.atan2(-out.velocity.x, -out.velocity.z);
    out.quaternion.setFromAxisAngle(Y, heading);
    out.angularVelocity.set(0, -thd, 0); // heading = π − θ (or −θ) → heading rate = −dθ/dt
    out.accel = thdd;
    return out;
  }
  update() {
    const v = this.vehicle;
    const t = this.net.serverTime();
    this.poseAt(t, v);
    const speed = v.velocity.length();
    v.steerAngle = Math.atan(2.6 / this.R) * Math.sign(-this.w);
    v.gear = Math.min(6, 1 + Math.floor(speed / 9));
    v.rpm = 1500 + (speed % 9) / 9 * 5000;
    v.brake = v.accel * Math.sign(this.w) < -0.02 ? 0.4 : 0;
    this.net.sendState(v);
  }
}

// ------------------------------------------------------------------ viewer + lab state
let bots = [];
let viewer = null;
let remote = null;
const ghosts = new Map(); // bot index → wireframe mesh
const ghostMat = new THREE.MeshBasicMaterial({ color: '#ffffff', wireframe: true, transparent: true, opacity: 0.5 });
const truth = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), velocity: new THREE.Vector3(), angularVelocity: new THREE.Vector3() };
const sim = { lag: 0, jit: 0, loss: 0 };
let recvCount = 0, recvBytes = 0, rateT0 = performance.now(), recvRate = 0, bytesRate = 0;
const errStats = new Map(); // id → { sum, n, max }

function patchViewer(net) {
  const orig = net._onBinary.bind(net);
  net._onBinary = (buf) => {
    recvCount++; recvBytes += buf.byteLength;
    if (Math.random() * 100 < sim.loss) return;
    const d = sim.lag + Math.random() * sim.jit;
    if (d <= 0) orig(buf); else setTimeout(() => orig(buf), d);
  };
}

async function start() {
  stop();
  const url = $('url').value.trim();
  const room = $('room').value.trim() || 'netlab';
  const n = Math.max(1, Math.min(15, Number($('bots').value) || 6));
  viewer = new Net(url || undefined);
  patchViewer(viewer);
  remote = new RemotePlayers(scene, viewer, { createCarView: createBoxView, camera, isNight: () => false });
  try {
    await viewer.connect({ name: 'Pozorovatel', mapId: room, carId: 'kite', tune: { paint: '#ffffff' } });
  } catch (e) {
    $('stats').textContent = 'CHYBA: ' + e.message;
    return;
  }
  for (let i = 0; i < n; i++) {
    const b = new Bot(i, url, room);
    bots.push(b);
    b.connect().catch((e) => console.warn('bot', i, e.message));
  }
}

function stop() {
  for (const b of bots) b.net.disconnect();
  bots = [];
  if (remote) remote.dispose();
  remote = null;
  if (viewer) viewer.disconnect();
  viewer = null;
  for (const g of ghosts.values()) { scene.remove(g); g.geometry.dispose(); }
  ghosts.clear();
  errStats.clear();
}

$('go').onclick = start;
$('stop').onclick = stop;
for (const [id, key] of [['lag', 'lag'], ['jit', 'jit'], ['loss', 'loss']]) {
  const el = $(id);
  el.oninput = () => { sim[key] = Number(el.value); $(id + 'v').textContent = el.value; };
}

// ------------------------------------------------------------------ loop
let last = performance.now();
let statsTimer = 0;
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  for (const b of bots) b.update();
  if (viewer) viewer.sendState(null); // heartbeat + clock sync for the viewer (it does not drive)
  if (remote) {
    remote.update(dt);
    // truth at each remote's render time → interpolation error
    const showGhost = $('ghost').checked;
    for (const b of bots) {
      const r = remote.players.get(b.net.id);
      if (!r || !r.valid) continue;
      b.poseAt(r.lastRender, truth);
      const err = truth.position.distanceTo(r.pos);
      let e = errStats.get(b.i);
      if (!e) errStats.set(b.i, (e = { sum: 0, n: 0, max: 0 }));
      e.sum += err; e.n++; e.max = Math.max(e.max, err);
      let g = ghosts.get(b.i);
      if (!g) {
        const d = b.car.dims;
        g = new THREE.Mesh(new THREE.BoxGeometry(d.width, d.height * 0.9, d.length), ghostMat);
        ghosts.set(b.i, g);
        scene.add(g);
      }
      g.visible = showGhost;
      g.position.copy(truth.position);
      g.quaternion.copy(truth.quaternion);
    }
  }
  controls.update();
  renderer.render(scene, camera);

  statsTimer -= dt;
  if (statsTimer <= 0) {
    statsTimer = 0.5;
    const el = (now - rateT0) / 1000;
    if (el >= 1) { recvRate = recvCount / el; bytesRate = recvBytes / el; recvCount = 0; recvBytes = 0; rateT0 = now; }
    $('stats').textContent = report();
  }
}
requestAnimationFrame(frame);

function report() {
  if (!viewer) return '–';
  const lines = [];
  const off = viewer._offset;
  lines.push(`viewer #${viewer.id} ${viewer.status.state}  ping ${viewer.ping.toFixed(1)} ms  offset ${off.toFixed(4)} s`);
  lines.push(`recv ${recvRate.toFixed(0)} pkt/s  ${(bytesRate / 1024).toFixed(1)} KB/s  remotes ${remote ? remote.count : 0}`);
  lines.push('');
  lines.push(' bot   id  ping  Δoffset   sent/s  delay  err avg/max (cm)');
  let tot = 0, totN = 0, worst = 0;
  for (const b of bots) {
    const r = remote && remote.players.get(b.net.id);
    const e = errStats.get(b.i);
    const st = b.net.stats;
    const now = performance.now();
    const rate = b._lastStat ? (st.sent - b._lastStat.sent) / ((now - b._lastStat.at) / 1000) : 0;
    b._lastStat = { sent: st.sent, at: now };
    const avg = e && e.n ? (e.sum / e.n) * 100 : 0;
    const mx = e ? e.max * 100 : 0;
    if (e && e.n) { tot += e.sum; totN += e.n; worst = Math.max(worst, e.max); }
    lines.push(`${String(b.i + 1).padStart(4)} ${String(b.net.id).padStart(4)} ${b.net.ping.toFixed(1).padStart(5)} ${((b.net._offset - off) * 1000).toFixed(2).padStart(7)}ms ${rate.toFixed(1).padStart(6)} ${r ? (r.delay * 1000).toFixed(0).padStart(4) + 'ms' : '   – '}  ${avg.toFixed(1).padStart(6)} / ${mx.toFixed(1)}`);
    if (e) { e.sum = 0; e.n = 0; e.max = 0; }
  }
  window.__netlab.last = { bots: bots.length, remotes: remote ? remote.count : 0, recvRate, bytesRate, errAvgCm: totN ? (tot / totN) * 100 : 0, errMaxCm: worst * 100, ping: viewer.ping, stale: remote ? [...remote.players.values()].filter((r) => r.stale).length : 0 };
  return lines.join('\n');
}

window.__netlab = { start, stop, sim, get bots() { return bots; }, get remote() { return remote; }, get viewer() { return viewer; }, last: null };
// ?auto=N → connect automatically (for headless checks)
const auto = new URLSearchParams(location.search).get('auto');
if (auto) { $('bots').value = auto; start(); }
