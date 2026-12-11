import * as THREE from 'three';
import { loadSettings } from './core/settings.js';
import { Input } from './core/input.js';
import { CARS, getCar } from './data/cars.js';
import { World } from './world/world.js';
import { LapTimer } from './world/lapTimer.js';
import { Vehicle } from './physics/vehicle.js';
import { CarView } from './car/carView.js';
import { TireFx } from './fx/tireFx.js';
import { EngineAudio } from './audio/engineAudio.js';
import { UI } from './ui/ui.js';
import { CameraRig } from './camera/cameraRig.js';

const PHYSICS_DT = 1 / 120;
const MAX_STEPS = 8;

const settings = loadSettings();
const canvas = document.getElementById('game');
const loading = document.getElementById('loading');

// ---------- renderer ----------
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: settings.quality !== 'low',
  powerPreference: 'high-performance',
  stencil: false,
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const basePixelRatio = () => Math.min(window.devicePixelRatio || 1, settings.q(1, 1.5, 2));
let resScale = 1;
function applySize() {
  renderer.setPixelRatio(basePixelRatio() * resScale);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 4000);
applySize();
window.addEventListener('resize', applySize);

// ---------- game objects ----------
const world = new World(scene, renderer, settings);
const input = new Input(window);
const rig = new CameraRig(camera, world);
const audio = new EngineAudio();
const ui = new UI(document.getElementById('ui'), { cars: CARS, settings });
const fx = new TireFx(scene, settings);
let lapTimer = null;

let state = 'loading'; // loading | menu | driving | paused
let vehicle = null;
let carView = null;
let currentCar = null;
let currentPaint = null;

const prevPos = new THREE.Vector3();
const prevQuat = new THREE.Quaternion();
const pose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };

function placeCar(spec, paint) {
  if (carView && currentCar === spec.id) {
    if (paint !== currentPaint) { carView.setPaint(paint); currentPaint = paint; }
    return;
  }
  if (carView) { scene.remove(carView.object3D); carView.dispose(); }
  currentCar = spec.id;
  currentPaint = paint;
  vehicle = new Vehicle(spec, world);
  vehicle.autoShift = settings.autoShift;
  vehicle.reset(world.spawn.position, world.spawn.heading);
  carView = new CarView(spec, paint, settings);
  scene.add(carView.object3D);
  prevPos.copy(vehicle.position);
  prevQuat.copy(vehicle.quaternion);
  rig.carInfo = carView.info;
  rig.snap();
}

function resetCarToTrack() {
  const p = world.track.nearestPose(vehicle.position);
  vehicle.reset(p.position, p.heading);
  prevPos.copy(vehicle.position);
  prevQuat.copy(vehicle.quaternion);
  rig.snap();
}

// ---------- UI wiring ----------
ui.onPreviewCar = (carId, paint) => {
  const spec = getCar(carId);
  placeCar(spec, paint || spec.paints[0]);
};

ui.onStart = async (cfg) => {
  const spec = getCar(cfg.carId);
  settings.lastCar = spec.id;
  settings.lastPaint = cfg.paint;
  if (cfg.timeOfDay && cfg.timeOfDay !== settings.timeOfDay) {
    settings.timeOfDay = cfg.timeOfDay;
    world.setTimeOfDay(cfg.timeOfDay);
  }
  settings.save();
  placeCar(spec, cfg.paint || spec.paints[0]);
  vehicle.reset(world.spawn.position, world.spawn.heading);
  prevPos.copy(vehicle.position); prevQuat.copy(vehicle.quaternion);
  fx.clear();
  lapTimer.reset();
  rig.snap();
  try { await audio.start(); } catch (e) { console.warn('audio start failed', e); }
  audio.setVolume(settings.volume);
  audio.setMuted(settings.muted);
  input.enabled = true;
  state = 'driving';
  ui.showHud();
};

ui.onPreviewTimeOfDay = (t) => world.setTimeOfDay(t);
ui.onResume = () => resume();
ui.onRestart = () => {
  vehicle.reset(world.spawn.position, world.spawn.heading);
  prevPos.copy(vehicle.position); prevQuat.copy(vehicle.quaternion);
  fx.clear();
  lapTimer.reset();
  rig.snap();
  resume();
};
ui.onQuit = () => {
  state = 'menu';
  input.enabled = false;
  audio.setMuted(true);
  ui.showMenu();
  rig.snap();
};
ui.onSettings = (s) => {
  const qualityChanged = s.quality && s.quality !== settings.quality;
  Object.assign(settings, s);
  settings.save();
  if (vehicle) vehicle.autoShift = settings.autoShift;
  audio.setVolume(settings.volume);
  audio.setMuted(settings.muted || state !== 'driving');
  if (qualityChanged) location.reload(); // simplest robust way to rebuild quality-dependent assets
};

function pause() {
  if (state !== 'driving') return;
  state = 'paused';
  input.enabled = false;
  audio.setMuted(true);
  ui.showPause();
}
function resume() {
  if (state !== 'paused') return;
  state = 'driving';
  input.enabled = true;
  audio.setMuted(settings.muted);
  ui.hidePause();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

// ---------- loop ----------
let last = performance.now();
let acc = 0;
let fpsEma = 60;
let frameMsEma = 16.7;
let resTimer = 0;

function frame(now) {
  requestAnimationFrame(frame);
  let dt = (now - last) / 1000;
  last = now;
  if (dt > 0.1) dt = 0.1;
  if (dt <= 0) return;
  fpsEma += (1 / dt - fpsEma) * 0.05;
  frameMsEma += (dt * 1000 - frameMsEma) * 0.05;

  if (state === 'loading') return;

  input.setSpeed(vehicle ? Math.abs(vehicle.speed) : 0);
  input.update(dt);

  if (state === 'driving') {
    if (input.consume('pause')) { pause(); }
    if (input.consume('reset')) resetCarToTrack();
    if (input.consume('camera')) ui.toast(rig.next());
    if (input.consume('shiftUp')) vehicle.shiftUp();
    if (input.consume('shiftDown')) vehicle.shiftDown();
  } else if (state === 'paused') {
    if (input.consume('pause')) resume();
  }
  // drop stray one-shots outside driving
  if (state !== 'driving') { input.consume('reset'); input.consume('camera'); input.consume('shiftUp'); input.consume('shiftDown'); }

  // physics (also runs in menu so the showroom car settles on its suspension)
  if (vehicle && state !== 'paused') {
    acc += dt;
    let steps = 0;
    while (acc >= PHYSICS_DT && steps < MAX_STEPS) {
      prevPos.copy(vehicle.position);
      prevQuat.copy(vehicle.quaternion);
      vehicle.step(PHYSICS_DT, input.controls);
      acc -= PHYSICS_DT;
      steps++;
    }
    if (steps === MAX_STEPS) acc = 0;
    const alpha = acc / PHYSICS_DT;
    pose.position.lerpVectors(prevPos, vehicle.position, alpha);
    pose.quaternion.slerpQuaternions(prevQuat, vehicle.quaternion, alpha);
  }

  if (vehicle) {
    carView.update(vehicle, dt, pose);
    if (state === 'menu') rig.orbit(dt, pose, vehicle.spec);
    else rig.update(dt, pose, vehicle, input.controls.lookBack);
    if (state === 'driving') {
      fx.update(dt, vehicle);
      audio.update(dt, vehicle);
      const lap = lapTimer.update(vehicle.position, dt);
      if (lap.justFinished) ui.toast(lap.last === lap.best ? 'Nové osobní maximum!' : 'Kolo dokončeno');
      ui.updateHud(dt, vehicle, lap, { fps: fpsEma, cameraName: rig.mode.name, autoShift: settings.autoShift });
    }
  }

  world.update(dt, pose.position, camera);
  renderer.render(scene, camera);

  // dynamic resolution: keep ~60 fps on integrated GPUs
  if (settings.dynamicResolution) {
    resTimer += dt;
    if (resTimer > 1.0) {
      resTimer = 0;
      const old = resScale;
      if (frameMsEma > 18.5 && resScale > 0.6) resScale = Math.max(0.6, resScale - 0.1);
      else if (frameMsEma < 14.5 && resScale < 1) resScale = Math.min(1, resScale + 0.05);
      if (old !== resScale) renderer.setPixelRatio(basePixelRatio() * resScale);
    }
  }
}

// ---------- boot ----------
(async function boot() {
  try {
    await world.load();
    world.setTimeOfDay(settings.timeOfDay);
    lapTimer = new LapTimer(world.track, 'dlg.best.v1');
    ui.setMinimap(world.track.points);
    const spec = getCar(settings.lastCar);
    placeCar(spec, settings.lastPaint || spec.paints[0]);
    pose.position.copy(vehicle.position);
    pose.quaternion.copy(vehicle.quaternion);
    state = 'menu';
    input.enabled = false;
    ui.showMenu();
    loading.classList.add('done');
    setTimeout(() => loading.remove(), 800);
  } catch (e) {
    console.error(e);
    loading.querySelector('.msg').textContent = 'Chyba při načítání: ' + e.message;
  }
  requestAnimationFrame((t) => { last = t; frame(t); });
})();

// debug handle
window.__dlg = { get vehicle() { return vehicle; }, world, renderer, camera, settings, get state() { return state; } };
