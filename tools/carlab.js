// Car lab – standalone visual test bench for CarView + TireFx (not part of the game build).
// Open http://localhost:5173/tools/carlab.html?view=row
// URL params:
//   view    = row | grid | front34 | rear34 | chase | side | top | front | rear | wheel | drive | cockpit
//   car     = kite | vanta | brute | dune | kaze | aurora     (single-car views)
//   q       = low | medium | high
//   night   = 1          dark env + headlights (own car spot in single views; row/grid: remote-style pools)
//   own     = 1|0        force ownLight (default: 1 for single views, 0 for row/grid)
//   paint   = index into spec.paints or #rrggbb
//   rim, rimColor (#hex), spoiler (none|lip|duck|wing|gt), tint (0..1), ride (m), camber (deg)
//   tunes   = 1          row/grid: every car gets a different rim/spoiler combo
//   steer   = road-wheel steer angle (rad) – also turns the cockpit steering wheel
//   warm    = seconds of simulation before the first frame (drive view: lays down skid marks)
//   angle   = extra orbit angle (radians) for single-car views; dist = distance factor
//   brake=1, reverse=1
//   view=rims          all rim styles side by side (rimColor applies)
//   interior=1         build + show the cockpit interior in any view (greenhouse hidden)
//   look=<rad>         cockpit yaw (π = look back);  two=1 (drive view: two cars share one TireFx)
//   pitch=<rad> fov=<deg>  cockpit camera (default = game rig: -0.1 rad, 80°)
//   sweep=<rad>        animate the road-wheel steer: sweep·sin(1.3 t) (hand-over-hand test); kmh=<n> speed, rpm=<n>
//   wobble=1           sway the car sideways (hanging ornament pendulum test)
//   mirrors=1          render the real mirror views (carView.applyMirrorCamera → RT → mirror .map) with
//                      markers behind the car: RED box on the car's LEFT, BLUE box on the RIGHT, yellow far behind
//   debug: sun=x,y,z (sun position), noshadow=1, roofbox=1 (shadow caster above), gh=1 (keep greenhouse drawn)
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CARS, getCar, wheelAnchors } from '../src/data/cars.js';
import { CarView } from '../src/car/carView.js';
import { RIM_STYLES, SPOILERS } from '../src/car/looks.js';
import { TireFx } from '../src/fx/tireFx.js';
import { buildWheelGeometries } from '../src/car/wheelKit.js';

const P = new URLSearchParams(location.search);
const view = P.get('view') || 'row';
const quality = P.get('q') || 'medium';
const night = P.get('night') === '1';
const warm = parseFloat(P.get('warm') || (view === 'drive' ? '6' : '0'));
const extraAngle = parseFloat(P.get('angle') || '0');
const distK = parseFloat(P.get('dist') || '1');
const steerParam = P.has('steer') ? parseFloat(P.get('steer')) : null;
const multi = view === 'row' || view === 'grid';
const settings = { quality, timeOfDay: night ? 'night' : 'day', q: (l, m, h) => (quality === 'low' ? l : quality === 'high' ? h : m) };

const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = night ? 0.05 : 0.8;
scene.background = new THREE.Color(night ? 0x0b0d1c : 0xa9c2d8);
scene.fog = new THREE.Fog(scene.background, 40, 140);

const sun = new THREE.DirectionalLight(night ? 0x7080c0 : 0xfff0dc, night ? 0.12 : 2.4);
sun.position.set(...(P.get('sun') || '8,14,6').split(',').map(Number));
sun.castShadow = P.get('noshadow') !== '1';
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -14; sun.shadow.camera.right = 14; sun.shadow.camera.top = 14; sun.shadow.camera.bottom = -14;
sun.shadow.bias = -0.0004;
scene.add(sun, new THREE.HemisphereLight(night ? 0x303a70 : 0xcfe0ff, night ? 0x1a1030 : 0x5a5070, night ? 0.25 : 0.9));

// ground: asphalt (+ dirt half in the drive view), lane lines for scale
const groundMat = new THREE.MeshStandardMaterial({ color: night ? 0x2a2c33 : 0x55585f, roughness: 0.92 });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), groundMat);
ground.receiveShadow = true;
scene.add(ground);
for (let k = -6; k <= 6; k++) {
  const line = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 3).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xdedede, roughness: 0.8 }));
  line.position.set(view === 'drive' ? 99 : 2.4, 0.004, k * 9);
  scene.add(line);
}
if (view === 'drive') {
  const dirt = new THREE.Mesh(new THREE.PlaneGeometry(200, 400).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x8a7350, roughness: 1 }));
  dirt.position.set(-100, 0.002, 0);
  dirt.receiveShadow = true;
  scene.add(dirt);
}

if (P.get('roofbox') === '1') { // debug: shadow caster above the car
  const rb = new THREE.Mesh(new THREE.BoxGeometry(4, 0.1, 6), new THREE.MeshStandardMaterial({ color: 0xff00ff }));
  rb.position.set(0, 3, 0); rb.castShadow = true; scene.add(rb);
}
const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.05, 500);

// ---------------------------------------------------------------- fake vehicle
const UP = new THREE.Vector3(0, 1, 0);
function fakeVehicle(spec) {
  const anchors = wheelAnchors(spec);
  return {
    spec, position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), velocity: new THREE.Vector3(),
    speed: 0, gear: 1, brake: 0, rpm: 900, throttle: 0, steerAngle: 0,
    wheels: anchors.map((a) => ({ anchor: a.clone(), offset: 0, contact: true, contactPoint: new THREE.Vector3(),
      contactNormal: new THREE.Vector3(0, 1, 0), spinAngle: 0, angularVelocity: 0, steer: 0, skid: 0, surface: 'asphalt' })),
  };
}
const _w = new THREE.Vector3();
function place(v, x, z, heading) {
  const d = v.spec.dims;
  v.position.set(x, d.cgHeight, z);
  v.quaternion.setFromAxisAngle(UP, heading);
  updateContacts(v);
}
function updateContacts(v) {
  for (const w of v.wheels) {
    _w.copy(w.anchor); _w.y += w.offset - v.spec.dims.wheelRadius;
    w.contactPoint.copy(_w.applyQuaternion(v.quaternion).add(v.position));
    w.contactPoint.y = 0;
  }
}

// ---------------------------------------------------------------- cars
function tuneFor(spec, i) {
  const pv = P.get('paint');
  const paint = pv && pv.startsWith('#') ? pv : spec.paints[+(pv || 0) % spec.paints.length];
  const t = { paint };
  if (P.has('rim')) t.rimStyle = +P.get('rim');
  if (P.has('rimColor')) t.rimColor = P.get('rimColor');
  if (P.has('spoiler')) t.spoiler = P.get('spoiler');
  if (P.has('tint')) t.tint = +P.get('tint');
  if (P.has('ride')) t.rideHeight = +P.get('ride');
  if (P.has('camber')) t.camber = +P.get('camber');
  if (P.get('tunes') === '1') {
    t.rimStyle = (i + 1) % RIM_STYLES.length;
    t.spoiler = SPOILERS[(i % (SPOILERS.length - 1)) + 1].id;
    t.paint = spec.paints[(i + 1) % spec.paints.length];
    t.camber = i % 2 ? 4 : 0;
    t.rideHeight = i % 3 === 0 ? -0.04 : 0;
  }
  return t;
}

const entries = [];
const buildTimes = [];
function addCar(spec, x, z, heading, i) {
  const v = fakeVehicle(spec);
  place(v, x, z, heading);
  const own = P.has('own') ? P.get('own') === '1' : !multi;
  const t0 = performance.now();
  const cv = new CarView(spec, tuneFor(spec, i), settings, { ownLight: own });
  buildTimes.push(performance.now() - t0);
  if (night) cv.setHeadlights(true);
  if (view === 'cockpit' || P.get('interior') === '1') cv.setInterior(true);
  if (P.get('gh') === '1') cv.glassMesh.material = cv.glassMats; // debug: keep the greenhouse drawn
  scene.add(cv.object3D);
  entries.push({ spec, v, cv, x, z, heading });
  return entries[entries.length - 1];
}

const single = getCar(P.get('car') || 'kite');
if (view === 'rims') {
  // every rim style side by side (outer face towards the camera), rim colour from ?rimColor
  const rimMat = new THREE.MeshStandardMaterial({ color: P.get('rimColor') || '#c9ccd1', metalness: 0.6, roughness: 0.32, flatShading: true, vertexColors: true });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.12, roughness: 0.62, flatShading: true, vertexColors: true });
  RIM_STYLES.forEach((r, i) => {
    const wg = buildWheelGeometries(single, r.id, quality);
    const m = new THREE.Mesh(wg.spin.geometry, wg.spin.keys.map((k) => (k === 'rim' ? rimMat : trimMat)));
    const b = new THREE.Mesh(wg.brake.geometry, trimMat);
    const g = new THREE.Group();
    g.add(m, b);
    g.rotation.y = Math.PI / 2; // outer face (+X) towards -Z (camera)
    g.position.set((i - 3) * 0.85, single.dims.wheelRadius, 0);
    scene.add(g);
  });
  camera.position.set(0.0, 0.75, -3.4); camera.lookAt(0, 0.33, 0); camera.fov = 34; camera.updateProjectionMatrix();
} else if (view === 'row') {
  CARS.forEach((s, i) => addCar(s, (i - 2.5) * 2.6, 0, 0.0, i));
} else if (view === 'grid') {
  CARS.forEach((s, i) => addCar(s, ((i % 3) - 1) * 3.4, Math.floor(i / 3) * 6.2 - 3.1, 0.55, i));
} else {
  addCar(single, 0, 0, 0, 0);
  if (view === 'drive' && P.get('two') === '1') { addCar(getCar('dune'), 0, 0, 0, 1); entries[1].phase = Math.PI; }
}
if (!entries.length) addCar(single, 0, 40, 0, 0); // rims view: keep the stats code happy (car far away)
// second construction of the same car = cached geometry path
const t1 = performance.now();
const probe = new CarView(entries[0].spec, tuneFor(entries[0].spec, 0), settings, {});
const cachedMs = performance.now() - t1;
probe.dispose();

const fx = new TireFx(scene, settings);
if (night) fx.setLightLevel(0.3);

const lines = entries.map((e, i) => {
  const s = e.cv.stats();
  return `${e.spec.name.padEnd(11)} ${e.spec.style.padEnd(7)} draws ${String(s.drawCalls).padStart(2)}  tris ${String(s.triangles).padStart(5)}  build ${buildTimes[i].toFixed(1)} ms  rim ${e.cv.tune.rimStyle} ${e.cv.tune.spoiler}`;
});
const hud = document.getElementById('hud');
const header = `quality ${quality}  cached build ${cachedMs.toFixed(2)} ms`;
hud.textContent = header + '\n' + lines.join('\n');
console.log(hud.textContent);
window.__carStats = entries.map((e, i) => ({ id: e.spec.id, build: buildTimes[i], ...e.cv.stats() }));
window.__cachedMs = cachedMs;
if (P.get('hud') === '0') hud.style.display = 'none';

// ---------------------------------------------------------------- camera presets
function setCam() {
  if (view === 'rims') return;
  const e = entries[0];
  const d = e.spec.dims;
  const c = e.v.position;
  const at = (ang, dist, h, lookY = 0.0) => {
    const a = ang + extraAngle;
    camera.position.set(c.x + Math.sin(a) * dist * distK, h, c.z - Math.cos(a) * dist * distK);
    camera.lookAt(c.x, lookY, c.z);
  };
  switch (view) {
    case 'row': camera.position.set(-9.5, 4.2, -14.5); camera.lookAt(0.8, 0.2, 0); camera.fov = 38; break;
    case 'grid': camera.position.set(-2.0, 7.0, -13.5); camera.lookAt(0.2, 0.0, -0.4); camera.fov = 44; break;
    case 'front34': at(0.75, d.length * 1.2, 1.3, 0.5); break;
    case 'rear34': at(Math.PI - 0.75, d.length * 1.2, 1.45, 0.5); break;
    case 'front': at(0, d.length * 1.3, 0.9, 0.55); break;
    case 'rear': at(Math.PI, d.length * 1.3, 1.0, 0.55); break;
    case 'side': at(Math.PI / 2, d.length * 1.45, 0.75, 0.6); break;
    case 'top': camera.position.set(c.x + 0.01, 7.5, c.z); camera.lookAt(c.x, 0, c.z); break;
    case 'chase': at(Math.PI, 5.6 + d.length * 0.25, 1.75 + d.height * 0.25, 0.85); camera.fov = 62; break;
    case 'wheel': {
      const a = e.v.wheels[1].anchor;
      camera.position.set(c.x + 1.5, 0.42, c.z + a.z - 0.85);
      camera.lookAt(c.x + a.x, a.y + d.cgHeight, c.z + a.z);
      camera.fov = 35; break;
    }
    case 'cockpit': camera.fov = 70; break;
    default: break;
  }
  camera.updateProjectionMatrix();
}
setCam();

const _eye = new THREE.Vector3();
const _look = new THREE.Vector3();
// same as the game's CameraRig cockpit: eye + (0, -0.04, -0.06), pitched 0.1 rad down, fov 76 + speed
const _qPitch = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();
function cockpitCam() {
  const e = entries[0];
  e.cv.object3D.updateMatrixWorld();
  _eye.copy(e.cv.cockpitEye);
  _eye.y -= 0.04; _eye.z -= 0.06;
  e.cv.object3D.localToWorld(_eye);
  camera.position.copy(_eye);
  const yaw = parseFloat(P.get('look') || '0');
  const pitch = parseFloat(P.get('pitch') || '-0.1');
  _qYaw.setFromAxisAngle(UP, yaw);
  _qPitch.setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch);
  camera.quaternion.copy(e.cv.object3D.quaternion).multiply(_qYaw).multiply(_qPitch);
  const fov = parseFloat(P.get('fov') || '80');
  if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
}

// ---------------------------------------------------------------- simulation
let t = 0;
const RC = 10.5;
const OMEGA = 1.15;
const fwd = new THREE.Vector3();
const prev = new THREE.Vector3();
function step(dt) {
  t += dt;
  for (const e of entries) {
    const v = e.v, d = v.spec.dims;
    if (view === 'drive') {
      const th = t * OMEGA + (e.phase || 0);
      const px = Math.cos(th) * RC, pz = Math.sin(th) * RC;
      prev.copy(v.position);
      v.position.set(px, d.cgHeight, pz);
      v.velocity.copy(v.position).sub(prev).divideScalar(dt);
      const drift = 0.42 + Math.sin(t * 0.7) * 0.12;
      v.quaternion.setFromAxisAngle(UP, Math.PI - th - drift);
      fwd.set(0, 0, -1).applyQuaternion(v.quaternion);
      v.speed = v.velocity.dot(fwd);
      const surf = px < 0 ? 'dirt' : (pz < 0 ? 'concrete' : 'asphalt');
      v.brake = Math.sin(t * 1.3) > 0.6 ? 1 : 0;
      v.wheels.forEach((w, i) => {
        w.steer = i < 2 ? -0.25 : 0;
        w.spinAngle += (OMEGA * RC / d.wheelRadius) * dt * (i >= 2 ? 1.6 : 1);
        w.angularVelocity = (OMEGA * RC / d.wheelRadius) * (i >= 2 ? 1.6 : 1);
        w.offset = Math.sin(t * 3 + i) * 0.015;
        w.skid = i >= 2 ? 0.85 : 0.45;
        w.surface = surf;
      });
      v.steerAngle = -0.25;
      updateContacts(v);
    } else {
      const sweep = parseFloat(P.get('sweep') || '0');
      const steer = sweep ? sweep * Math.sin(t * 1.3) : steerParam ?? (view === 'cockpit' ? 0 : 0.35);
      v.wheels.forEach((w, i) => {
        w.spinAngle = t * 1.2;
        w.steer = i < 2 ? steer : 0;
        w.offset = 0;
      });
      v.steerAngle = steer;
      v.rpm = parseFloat(P.get('rpm') || '3200'); v.speed = parseFloat(P.get('kmh') || '79') / 3.6;
      if (P.has('gear')) v.gear = +P.get('gear');
      v.brake = (Math.floor(t * 0.5) % 2) ? 1 : 0;
      if (!P.has('gear')) v.gear = P.get('reverse') === '1' ? -1 : 3;
      if (P.get('wobble') === '1') v.position.x = e.x + Math.sin(t * 2.2) * 1.2; // ornament pendulum test (lateral g)
      if (P.get('brake') === '1') v.brake = 1;
      updateContacts(v);
    }
  }
}

function render(dt) {
  for (const e of entries) e.cv.update(e.v, dt, null);
  if (view === 'drive') {
    for (const e of entries) fx.update(dt, e.v);
    const v = entries[0].v;
    const cam = P.get('cam') || 'over';
    if (cam === 'chase') {
      fwd.set(v.velocity.x, 0, v.velocity.z).normalize();
      camera.position.copy(v.position).addScaledVector(fwd, -7).add(new THREE.Vector3(0, 2.6, 0));
      camera.lookAt(v.position.x + fwd.x * 2, 0.8, v.position.z + fwd.z * 2);
    } else {
      camera.position.set(0, 15, 21);
      camera.lookAt(0, 0, 0);
    }
  }
  if (view === 'cockpit') cockpitCam();
  if (mirrorTest) renderMirrors();
  renderer.render(scene, camera);
}

// ---------------------------------------------------------------- real mirror test
const mirrorTest = P.get('mirrors') === '1';
const mirrorRTs = {};
const mirrorCam = new THREE.PerspectiveCamera();
if (mirrorTest) {
  const e = entries[0], c = e.v.position;
  for (const [x, z, col, s] of [[-3.2, 9, 0xd02020, 1.6], [3.2, 9, 0x2050e0, 1.6], [0, 30, 0xf0c020, 3]]) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), new THREE.MeshStandardMaterial({ color: col }));
    b.position.set(c.x + x, s / 2, c.z + z); // car faces -Z → +Z is behind it, -X its left
    scene.add(b);
  }
}
function renderMirrors() {
  const cv = entries[0].cv;
  for (const k of ['rear', 'left', 'right']) {
    const m = cv.mirrors[k];
    if (!m) continue;
    if (!mirrorRTs[k]) { mirrorRTs[k] = new THREE.WebGLRenderTarget(256, 128); m.material.map = mirrorRTs[k].texture; }
    cv.applyMirrorCamera(k, mirrorCam);
    renderer.setRenderTarget(mirrorRTs[k]);
    renderer.render(scene, mirrorCam);
  }
  renderer.setRenderTarget(null);
}

const DT = 1 / 60;
for (let s = 0; s < warm / DT; s++) { step(DT); for (const e of entries) e.cv.update(e.v, DT, null); if (view === 'drive') for (const e of entries) fx.update(DT, e.v); }

function loop() {
  requestAnimationFrame(loop);
  step(DT);
  render(DT);
  const info = renderer.info.render;
  hud.textContent = `${header}  scene: calls ${info.calls} tris ${info.triangles}\n` + lines.join('\n');
}
loop();

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});
