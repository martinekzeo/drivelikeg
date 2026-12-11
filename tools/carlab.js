// Car lab – standalone visual test bench for CarView + TireFx (not part of the game build).
// Open http://localhost:5173/tools/carlab.html?view=row
// URL params:
//   view  = row | front34 | rear34 | chase | side | top | front | rear | wheel | drive
//   car   = kite | vanta | brute | dune          (single-car views)
//   q     = low | medium | high                   (quality)
//   night = 1                                     (dark env + headlights)
//   warm  = seconds of simulation before the first frame (drive view: lays down skid marks)
//   angle = extra orbit angle (radians) for single-car views
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CARS, getCar, wheelAnchors } from '../src/data/cars.js';
import { CarView } from '../src/car/carView.js';
import { TireFx } from '../src/fx/tireFx.js';

const P = new URLSearchParams(location.search);
const view = P.get('view') || 'row';
const quality = P.get('q') || 'medium';
const night = P.get('night') === '1';
const warm = parseFloat(P.get('warm') || (view === 'drive' ? '6' : '0'));
const extraAngle = parseFloat(P.get('angle') || '0');
const settings = { quality, q: (l, m, h) => (quality === 'low' ? l : quality === 'high' ? h : m) };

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
scene.environmentIntensity = night ? 0.06 : 0.9;
scene.background = new THREE.Color(night ? 0x05070c : 0x9fb3c8);
scene.fog = new THREE.Fog(scene.background, 60, 160);

const sun = new THREE.DirectionalLight(night ? 0x8090b0 : 0xfff1dd, night ? 0.15 : 2.6);
sun.position.set(8, 14, 6);
sun.castShadow = P.get('noshadow') !== '1';
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -14; sun.shadow.camera.right = 14; sun.shadow.camera.top = 14; sun.shadow.camera.bottom = -14;
sun.shadow.bias = -0.0004;
scene.add(sun, new THREE.HemisphereLight(0xbfd4ff, 0x3a3020, night ? 0.05 : 0.5));

// ground: asphalt on +x half, dirt on -x half (drive view crosses both)
const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0x45484d, roughness: 0.92 }));
ground.receiveShadow = true;
scene.add(ground);
if (view === 'drive') {
  const dirt = new THREE.Mesh(new THREE.PlaneGeometry(200, 400).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x6b5a40, roughness: 1 }));
  dirt.position.set(-100, 0.002, 0);
  dirt.receiveShadow = true;
  scene.add(dirt);
}

const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 500);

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
const entries = [];
function addCar(spec, x, z, heading) {
  const v = fakeVehicle(spec);
  place(v, x, z, heading);
  const cv = new CarView(spec, spec.paints[+(P.get('paint') || 0) % spec.paints.length], settings);
  if (night) cv.setHeadlights(true);
  scene.add(cv.object3D);
  entries.push({ spec, v, cv, x, z, heading });
  return entries[entries.length - 1];
}

const single = getCar(P.get('car') || 'kite');
if (view === 'row') {
  CARS.forEach((s, i) => addCar(s, (i - 1.5) * 2.7, 0, 0.0));
} else {
  addCar(single, 0, 0, 0);
}
const fx = new TireFx(scene, settings);
if (night) fx.setLightLevel(0.25);

// stats overlay
const lines = entries.map((e) => {
  const s = e.cv.stats();
  return `${e.spec.name.padEnd(10)} ${e.spec.style.padEnd(7)} draws ${String(s.drawCalls).padStart(2)}  tris ${s.triangles}`;
});
const hud = document.getElementById('hud');
hud.textContent = `quality ${quality}\n` + lines.join('\n');
console.log(hud.textContent);
window.__carStats = entries.map((e) => ({ id: e.spec.id, ...e.cv.stats() }));

// ---------------------------------------------------------------- camera presets
function setCam() {
  const e = entries[0];
  const d = e.spec.dims;
  const c = e.v.position;
  const at = (ang, dist, h, lookY = 0.0) => {
    const a = ang + extraAngle;
    camera.position.set(c.x + Math.sin(a) * dist, h, c.z - Math.cos(a) * dist);
    camera.lookAt(c.x, lookY, c.z);
  };
  switch (view) {
    case 'row': camera.position.set(-5.2, 3.0, -8.6); camera.lookAt(0.4, 0.3, 0); camera.fov = 40; break;
    case 'front34': at(0.75, d.length * 1.25, 1.35, 0.45); break;
    case 'rear34': at(Math.PI - 0.7, d.length * 1.25, 1.45, 0.45); break;
    case 'front': at(0, d.length * 1.3, 0.9, 0.55); break;
    case 'rear': at(Math.PI, d.length * 1.3, 1.0, 0.55); break;
    case 'side': at(Math.PI / 2, d.length * 1.45, 0.75, 0.6); break;
    case 'top': camera.position.set(c.x + 0.01, 7.5, c.z); camera.lookAt(c.x, 0, c.z); break;
    case 'chase': at(Math.PI, 5.6 + d.length * 0.25, 1.75 + d.height * 0.25, 0.85); camera.fov = 62; break;
    case 'wheel': {
      const a = e.v.wheels[1].anchor;
      camera.position.set(c.x + 1.6, 0.45, c.z + a.z - 0.9);
      camera.lookAt(c.x + a.x, a.y + d.cgHeight, c.z + a.z);
      camera.fov = 35; break;
    }
    default: break;
  }
  camera.updateProjectionMatrix();
}
setCam();

// ---------------------------------------------------------------- simulation
let t = 0;
const RC = 10.5;          // drive circle radius
const OMEGA = 1.15;       // rad/s → ~12 m/s
const fwd = new THREE.Vector3();
function step(dt) {
  t += dt;
  for (const e of entries) {
    const v = e.v, d = v.spec.dims;
    if (view === 'drive') {
      // drift round a circle: body yawed into the turn, rear wheels sliding hard
      const th = t * OMEGA;
      const px = Math.cos(th) * RC, pz = Math.sin(th) * RC;
      const prev = v.position.clone();
      v.position.set(px, d.cgHeight, pz);
      v.velocity.copy(v.position).sub(prev).divideScalar(dt);
      const drift = 0.42 + Math.sin(t * 0.7) * 0.12;
      v.quaternion.setFromAxisAngle(UP, Math.PI - th - drift); // travel heading = PI - th
      fwd.set(0, 0, -1).applyQuaternion(v.quaternion);
      v.speed = v.velocity.dot(fwd);
      const surf = px < 0 ? 'dirt' : 'asphalt';
      v.brake = Math.sin(t * 1.3) > 0.6 ? 1 : 0;
      v.wheels.forEach((w, i) => {
        w.steer = i < 2 ? -0.25 : 0;
        w.spinAngle += (OMEGA * RC / d.wheelRadius) * dt * (i >= 2 ? 1.6 : 1);
        w.angularVelocity = (OMEGA * RC / d.wheelRadius) * (i >= 2 ? 1.6 : 1);
        w.offset = Math.sin(t * 3 + i) * 0.015;
        w.skid = i >= 2 ? 0.85 : 0.45;
        w.surface = surf;
      });
      updateContacts(v);
    } else {
      // showroom: wheels roll slowly, front wheels steer, brake lights blink, reverse gear toggles
      v.wheels.forEach((w, i) => {
        w.spinAngle = t * 1.2;
        w.steer = i < 2 ? 0.35 : 0;
        w.offset = 0;
      });
      v.brake = (Math.floor(t * 0.5) % 2) ? 1 : 0;
      v.gear = P.get('reverse') === '1' ? -1 : 1;
      if (P.get('brake') === '1') v.brake = 1;
      updateContacts(v);
    }
  }
}

function render(dt) {
  for (const e of entries) e.cv.update(e.v, dt, null);
  if (view === 'drive') {
    fx.update(dt, entries[0].v);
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
  renderer.render(scene, camera);
}

// warm-up: simulate without rendering
const DT = 1 / 60;
for (let s = 0; s < warm / DT; s++) { step(DT); for (const e of entries) e.cv.update(e.v, DT, null); if (view === 'drive') fx.update(DT, entries[0].v); }

function loop() {
  requestAnimationFrame(loop);
  step(DT);
  render(DT);
  const info = renderer.info.render;
  hud.textContent = `quality ${quality}  scene: calls ${info.calls} tris ${info.triangles}\n` + lines.join('\n');
}
loop();

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});
