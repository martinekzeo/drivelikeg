import * as THREE from 'three';
import { loadSettings } from './core/settings.js';
import { Input } from './core/input.js';
import { PhysicsWorld } from './core/physicsWorld.js';
import { Showroom } from './core/showroom.js';
import { CARS, getCar } from './data/cars.js';
import { applyTune, defaultTune, carStats, PERF_PARTS } from './data/tuning.js';
import { RIM_STYLES, SPOILERS, LOOK_LIMITS } from './car/looks.js';
import { MAPS, createMap } from './maps/index.js';
import { Traffic } from './traffic/traffic.js';
import { Vehicle } from './physics/vehicle.js';
import { CarView } from './car/carView.js';
import { TireFx } from './fx/tireFx.js';
import { EngineAudio } from './audio/engineAudio.js';
import { UI } from './ui/ui.js';
import { CameraRig } from './camera/cameraRig.js';
import { Post } from './render/post.js';
import { Mirrors } from './render/mirrors.js';
import { SpeedFx } from './fx/speedFx.js';
import { Net } from './net/net.js';
import { RemotePlayers } from './net/remotePlayers.js';

const PHYSICS_DT = 1 / 120;
const MAX_STEPS = 8;
const TUNES_KEY = 'dlg.tunes.v1';

const settings = loadSettings();
const canvas = document.getElementById('game');
const loadingEl = document.getElementById('loading');
const loadingMsg = loadingEl.querySelector('.msg');

function showLoading(text) {
  loadingMsg.textContent = text;
  loadingEl.classList.remove('done');
}
function hideLoading() { loadingEl.classList.add('done'); }

// ---------------------------------------------------------------- renderer
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: settings.quality === 'low', // medium/high: MSAA happens in the post render target
  powerPreference: 'high-performance',
  stencil: false,
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.08, 6000);
const basePixelRatio = () => Math.min(window.devicePixelRatio || 1, settings.q(1, 1.5, 2));
let resScale = 1;
let viewShift = 0; // fraction of the screen width the showroom car is shifted right (menu panel on the left)
function applySize() {
  renderer.setPixelRatio(basePixelRatio() * resScale);
  if (typeof post !== 'undefined' && post) post.setSize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  applyViewShift();
}
function applyViewShift() {
  const w = window.innerWidth, h = window.innerHeight;
  if (viewShift) camera.setViewOffset(w, h, -w * viewShift, 0, w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
function setViewShift(v) { if (v !== viewShift) { viewShift = v; applyViewShift(); } }
window.addEventListener('resize', () => applySize());

applySize();

// ---------------------------------------------------------------- core objects
const showroom = new Showroom(renderer, settings);
const gameScene = new THREE.Scene();
let activeScene = showroom.scene;

const physicsWorld = new PhysicsWorld();
physicsWorld.map = showroom;

const input = new Input(window);
const rig = new CameraRig(camera, physicsWorld, settings);
rig.setMode(settings.camera || 'cockpit');
var post = new Post(renderer, settings);
const mirrors = new Mirrors(renderer, settings);
const speedFx = new SpeedFx(gameScene, settings);
const postParams = { speed: 0, nearMiss: 0, tunnel: 0, isNight: false, velocity: null };
let lastNearMissCount = 0;
const audio = new EngineAudio();
const fx = new TireFx(gameScene, settings);
const net = new Net();

const ui = new UI(document.getElementById('ui'), {
  cars: CARS, maps: MAPS, settings,
  perfParts: PERF_PARTS, rimStyles: RIM_STYLES, spoilers: SPOILERS, lookLimits: LOOK_LIMITS,
  carStats, applyTune, defaultTune,
});

// saved tunes per car
let tunes = {};
try { tunes = JSON.parse(localStorage.getItem(TUNES_KEY) || '{}'); } catch { tunes = {}; }
const tuneFor = (carId) => ({ ...defaultTune(getCar(carId)), ...(tunes[carId] || {}) });
function saveTune(carId, tune) {
  tunes[carId] = { ...tune };
  try { localStorage.setItem(TUNES_KEY, JSON.stringify(tunes)); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- state
let state = 'loading';      // loading | menu | garage (from pause) | driving | paused
let mode = 'solo';          // solo | online
let map = null;
let mapId = null;
let traffic = null;
let remote = null;
let vehicle = null;
let carView = null;
let carId = null;
let carTune = null;
let lightsOn = false;
let soloClock = 0;
let playerListShown = false;
let playerName = 'Hráč';
let sessionKm = 0;
let sessionTop = 0;

const prevPos = new THREE.Vector3();
const prevQuat = new THREE.Quaternion();
const pose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
const passBy = [];
const passByCount = () => audioEnv.passByCount;
const audioEnv = { tunnel: 0, passBy, passByCount: 0, cockpit: false };
const others = [];

function syncPose() {
  prevPos.copy(vehicle.position);
  prevQuat.copy(vehicle.quaternion);
  pose.position.copy(vehicle.position);
  pose.quaternion.copy(vehicle.quaternion);
}

/** Create or update the player's car. keepPose = keep current position/velocity (live tune change). */
function setPlayerCar(id, tune, keepPose = false) {
  const spec = getCar(id);
  const tuned = applyTune(spec, tune);
  if (vehicle && carView && carId === id) {
    vehicle.setSpec(tuned);
    carView.setTune(tune);
    carTune = tune;
    return;
  }
  const oldPos = vehicle ? vehicle.position.clone() : null;
  const oldQuat = vehicle ? vehicle.quaternion.clone() : null;
  const oldVel = vehicle ? vehicle.velocity.clone() : null;
  if (carView) { carView.object3D.parent?.remove(carView.object3D); carView.dispose(); }
  carId = id;
  carTune = tune;
  vehicle = new Vehicle(tuned, physicsWorld);
  vehicle.autoShift = settings.autoShift;
  carView = new CarView(spec, tune, settings, { ownLight: true });
  activeScene.add(carView.object3D);
  rig.carView = carView;
  mirrors.attach(carView);
  rig.carInfo = carView.info;
  if (keepPose && oldPos) {
    vehicle.reset(oldPos.clone().setY(oldPos.y - spec.dims.cgHeight), 0);
    vehicle.quaternion.copy(oldQuat);
    vehicle.velocity.copy(oldVel);
  } else {
    const sp = physicsWorld.map === showroom ? showroom.spawn : null;
    if (sp) vehicle.reset(sp.position, sp.heading);
  }
  carView.setHeadlights(!!(map && physicsWorld.map === map && (lightsOn || map.isNight)));
  carView.setInterior(rig.mode.id === 'cockpit' && state === 'driving');
  syncPose();
  rig.snap();
}

function enterShowroom() {
  activeScene = showroom.scene;
  setViewShift(0.16);
  physicsWorld.map = showroom;
  physicsWorld.traffic = null;
  physicsWorld.remote = null;
  if (carView) {
    showroom.scene.add(carView.object3D);
    carView.setInterior(false);
    carView.setHeadlights(false);
  }
  if (vehicle) { vehicle.reset(showroom.spawn.position, showroom.spawn.heading); syncPose(); }
  if (remote) remote.setLabelsVisible(false);
  rig.snap();
}

function enterGameScene() {
  activeScene = gameScene;
  setViewShift(0);
  physicsWorld.map = map;
  physicsWorld.traffic = traffic;
  physicsWorld.remote = remote;
  if (carView) {
    gameScene.add(carView.object3D);
    carView.setHeadlights(lightsOn || map.isNight);
    carView.setInterior(rig.mode.id === 'cockpit');
  }
  if (remote) remote.setLabelsVisible(true);
  rig.snap();
}

async function loadMap(id) {
  if (map && mapId === id) return;
  await new Promise((r) => requestAnimationFrame(() => r()));
  if (traffic) { traffic.dispose(); traffic = null; }
  if (map) { map.dispose(); map = null; }
  fx.clear();
  mapId = id;
  map = await createMap(id, gameScene, renderer, settings);
  if (map.load) await map.load();
  traffic = new Traffic(gameScene, map, settings, { seed: hashString('dlg-' + id) });
  traffic.setDensity(settings.trafficDensity);
  ui.setMinimap(map.minimap);
  // compile shaders up front so the first frames don't hitch
  try { renderer.compile(gameScene, camera); post.compile(gameScene, camera); } catch { /* ignore */ }
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function pickSpawn() {
  const pts = map.spawnPoints;
  if (mode !== 'online' || !remote) return pts[(Math.random() * pts.length) | 0];
  // online: pick the spawn point farthest from other players
  others.length = remote.others(others) || others.length;
  let best = pts[0], bestD = -1;
  for (const p of pts) {
    let d = Infinity;
    for (const o of others) d = Math.min(d, Math.hypot(o.x - p.position.x, o.z - p.position.z));
    if (d > bestD) { bestD = d; best = p; }
  }
  return best;
}

const RESPAWN_SPEED = 27; // m/s (~100 km/h) after R / respawn
const LANE_SPEEDS = [36, 30.5, 25]; // m/s ≈ traffic speed per lane (0 = fast/inner lane)
const railPose = { position: new THREE.Vector3(), heading: 0 };
const railSample = { normal: new THREE.Vector3() };
const railHit = { normal: new THREE.Vector3(), depth: 0, velocity: new THREE.Vector3(), kind: '' };
let rail = null;          // rolling-start rails during the countdown
let countdownToken = 0;

function respawn(atNearestRoad = false) {
  const p = atNearestRoad ? map.nearestRoadPose(vehicle.position) : pickSpawn();
  vehicle.reset(p.position, p.heading, RESPAWN_SPEED);
  syncPose();
  fx.clear();
  rig.snap();
}

function railPlace(dt) {
  const r = rail;
  r.s += r.dir * r.speed * dt;
  if (r.road.closed) r.s = ((r.s % r.road.length) + r.road.length) % r.road.length;
  r.road.poseAt(r.s, r.lat, railPose);
  const p = railPose.position;
  map.sample(p.x, p.z, railSample, p.y + 0.5);
  p.y = railSample.height;
  let h = r.dir > 0 ? railPose.heading : railPose.heading + Math.PI;
  if (h > Math.PI) h -= Math.PI * 2;
  vehicle.reset(p, h, r.speed);
  syncPose();
}

/** Rolling start: the car glides along its lane at traffic speed while the UI counts down 3-2-1-JEĎ. */
async function startRun(spawn) {
  const token = ++countdownToken;
  const road = spawn && spawn.roadId != null && map.roads ? map.roads.find((r) => r.id === spawn.roadId) : null;
  if (traffic) traffic.update(0, gameTime());
  if (road && spawn.s != null) {
    const dir = spawn.dir || 1;
    const lane = spawn.lane || 0;
    rail = { road, s: spawn.s, dir, lat: road.laneLateral(dir, lane), speed: LANE_SPEEDS[Math.min(lane, LANE_SPEEDS.length - 1)] };
    for (let k = 0; k < 8; k++) { // don't start inside a traffic car
      railPlace(0);
      if (!traffic || !traffic.collide(vehicle.position, 4, railHit)) break;
      rail.s += dir * 17;
    }
  } else {
    rail = null;
    vehicle.reset(spawn.position, spawn.heading, RESPAWN_SPEED);
    syncPose();
  }
  fx.clear();
  rig.snap();
  state = 'countdown';
  input.enabled = false;
  ui.showHud();
  if (ui.countdown) await ui.countdown(3);
  else await new Promise((r) => setTimeout(r, 3000));
  if (token !== countdownToken || state !== 'countdown') return;
  rail = null;
  state = 'driving';
  input.enabled = !ui.chatOpen;
}

function gameTime() { return mode === 'online' && net.connected ? net.serverTime() : soloClock; }

// ---------------------------------------------------------------- UI wiring
ui.setTunes(Object.fromEntries(CARS.map((c) => [c.id, tuneFor(c.id)])));

ui.onPreview = ({ carId: id, tune, scene }) => {
  if (audio.preload) audio.preload(getCar(id).sound);
  if (activeScene === showroom.scene) setViewShift(scene === 'garage' ? 0.04 : 0.16);
  setPlayerCar(id, tune, state === 'garage');
};

ui.onSaveTune = (id, tune) => {
  saveTune(id, tune);
  if (mode === 'online' && net.connected && state !== 'menu') net.updateCar(id, tune);
};

ui.onPlay = async ({ mode: m, mapId: mid, carId: id, tune, name }) => {
  mode = m;
  playerName = name || 'Hráč';
  await ui.showLoading({ mapId: mid, mode: m });
  settings.lastMap = mid;
  settings.save();
  if (tune) saveTune(id, tune);
  try {
    await loadMap(mid);
    setPlayerCar(id, tune || tuneFor(id));
    if (mode === 'online') {
      ui.setLoading('Připojuji se k serveru…');
      ui.setNetStatus({ state: 'connecting' });
      await net.connect({ name: playerName, mapId: mid, carId: id, tune: carTune });
      if (remote) remote.dispose();
      remote = new RemotePlayers(gameScene, net, {
        createCarView: (spec, t) => new CarView(spec, t, settings, { ownLight: false }),
        camera,
        isNight: () => !!(map && map.isNight),
        audio,
      });
      traffic.setDensity(0.6);
    } else {
      if (remote) { remote.dispose(); remote = null; }
      traffic.setDensity(settings.trafficDensity);
    }
  } catch (e) {
    console.error(e);
    if (mode === 'online') {
      ui.setNetStatus({ state: 'error', message: e.message });
      ui.toast(e.message || 'Připojení selhalo');
      net.disconnect(true);
      mode = 'solo';
    } else ui.toast('Mapu se nepodařilo načíst: ' + e.message);
    ui.showMain();
    return;
  }
  enterGameScene();
  try { await audio.start(); } catch (e) { console.warn('audio start failed', e); }
  audio.setVolume(settings.volume);
  audio.setMuted(settings.muted);
  await ui.hideLoading();
  sessionKm = 0;
  sessionTop = 0;
  startRun(pickSpawn());
  if (mode === 'online') ui.addChat({ system: true, text: `Připojeno jako ${net.self ? net.self.name : playerName}. Chat: T, hráči: Tab.` });
};

ui.onResume = (payload) => {
  if (state === 'garage') {
    enterGameScene();
    if (payload && payload.carId) {
      setPlayerCar(payload.carId, payload.tune || tuneFor(payload.carId), false);
      if (mode === 'online' && net.connected) net.updateCar(carId, carTune);
    }
    respawn(true);
  }
  resume();
};

ui.onRestart = () => {
  if (state === 'garage') enterGameScene();
  respawn(true);
  resume();
};

ui.onCountdownTick = (n, final) => { if (audio.countdownBeep) audio.countdownBeep(final); };

ui.onQuit = () => ui.transition(() => {
  countdownToken++;
  rail = null;
  ui.cancelCountdown();
  if (mode === 'online') { net.disconnect(); if (remote) { remote.dispose(); remote = null; } }
  mode = 'solo';
  state = 'menu';
  input.enabled = false;
  audio.setMuted(true);
  enterShowroom();
  ui.showMain();
});

ui.onChangeCar = () => {
  // pause → garage: show the car in the showroom; online the world keeps running for others
  state = 'garage';
  input.enabled = false;
  audio.setMuted(true);
  enterShowroom();
};

ui.onGarageClose = ({ from, saved }) => {
  if (from === 'pause' && !saved) {
    // back to pause without saving: restore the car as it was
    setPlayerCar(carId, tuneFor(carId), false);
    enterGameScene();
    respawn(true);
    state = 'paused';
    audio.setMuted(true);
  }
};

ui.onSettings = (s) => {
  const qualityChanged = s.quality && s.quality !== settings.quality;
  Object.assign(settings, s);
  settings.save();
  if (vehicle) vehicle.autoShift = settings.autoShift;
  if (traffic && s.trafficDensity != null && mode !== 'online') traffic.setDensity(settings.trafficDensity);
  if (s.steerSensitivity != null && 'steerSensitivity' in input) input.steerSensitivity = settings.steerSensitivity;
  audio.setVolume(settings.volume);
  audio.setMuted(settings.muted || state !== 'driving');
  if (qualityChanged) location.reload();
};

ui.onRefreshRooms = async () => {
  try {
    ui.setRooms(await net.listRooms());
    if (!net.connected) ui.setNetStatus({ state: 'online', message: 'Server běží' });
  } catch {
    ui.setRooms([]);
    if (!net.connected) ui.setNetStatus({ state: 'offline', message: 'Server je teď nedostupný' });
  }
};

ui.onChat = (text) => {
  if (mode === 'online' && net.connected) net.sendChat(text);
  else ui.addChat({ name: playerName, text });
};

ui.onChatOpenChange = (open) => {
  input.enabled = !open && state === 'driving';
};

net.on('status', (s) => ui.setNetStatus(s));
net.on('chat', (m) => ui.addChat(m));
net.on('disconnect', (e) => { if (e && e.message) ui.toast(e.message); });

function pause() {
  if (state !== 'driving') return;
  state = 'paused';
  input.enabled = false;
  if (mode !== 'online') audio.setMuted(true);
  ui.showPause();
}
function resume() {
  if (state !== 'paused' && state !== 'garage') return;
  state = 'driving';
  input.enabled = !ui.chatOpen;
  audio.setMuted(settings.muted);
  ui.hidePause();
}
document.addEventListener('visibilitychange', () => { if (document.hidden && mode === 'solo') pause(); });

// ---------------------------------------------------------------- loop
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
  if (state === 'loading' || !vehicle) return;

  input.setSpeed(Math.abs(vehicle.speed));
  input.update(dt);

  const driving = state === 'driving';
  const inGame = activeScene === gameScene;
  if (driving) {
    if (input.consume('pause')) pause();
    if (input.consume('reset')) respawn(true);
    if (input.consume('camera')) { rig.next(); settings.camera = rig.mode.id; settings.save(); carView.setInterior(rig.mode.id === 'cockpit'); }
    if (input.consume('shiftUp')) vehicle.shiftUp();
    if (input.consume('shiftDown')) vehicle.shiftDown();
    if (input.consume('lights')) { lightsOn = !lightsOn; carView.setHeadlights(lightsOn || map.isNight); }
    if (input.consume('chat')) ui.openChat();
  } else if (state === 'paused') {
    if (input.consume('pause')) resume();
  }
  if (!driving) for (const a of ['reset', 'camera', 'shiftUp', 'shiftDown', 'lights', 'chat']) input.consume(a);

  // player list (held Tab)
  const wantList = driving && !!input.controls.playerList;
  if (wantList || playerListShown) {
    const me = { name: (net.self && net.self.name) || playerName, carName: getCar(carId).name, ping: mode === 'online' ? Math.round(net.ping || 0) : 0 };
    ui.setPlayerList(remote ? [me, ...remote.list()] : [me], wantList);
    playerListShown = wantList;
  }

  // the world keeps running while paused online (others still drive), freezes solo
  const simulate = state !== 'paused' || mode === 'online';
  if (simulate && state !== 'garage') soloClock += inGame ? dt : 0;

  if (state === 'countdown' && rail) {
    railPlace(dt);
    acc = 0;
  } else if (simulate) {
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

  if (inGame) {
    if (traffic) traffic.update(dt, gameTime());
    if (remote) remote.update(dt);
  }

  carView.update(vehicle, dt, pose);
  if (inGame) {
    audioEnv.passByCount = traffic ? traffic.nearby(pose.position, 45, passBy) : 0;
    audioEnv.tunnel = map.tunnelFactor ? map.tunnelFactor(pose.position) : 0;
  }
  if (!inGame) rig.orbit(dt, pose, vehicle.spec);
  else rig.update(dt, pose, vehicle, driving && input.controls.lookBack, audioEnv);

  if (inGame) {
    if (state === 'driving') {
      const v = Math.abs(vehicle.speed);
      sessionKm += (v * dt) / 1000;
      if (v * 3.6 > sessionTop) sessionTop = v * 3.6;
    }
    fx.update(dt, vehicle);
    if (mode === 'online' && net.connected) {
      net.lights = lightsOn || !!map.isNight;
      net.horn = !!input.controls.horn;
      net.sendState(vehicle);
    }
    if (state === 'driving' || state === 'countdown' || (state === 'paused' && mode === 'online')) {
      audioEnv.cockpit = rig.mode.id === 'cockpit';
      audio.setListener(camera);
      // extra audio accent on very close passes (rig detects them at closest approach)
      if (rig.nearMissCount !== lastNearMissCount) {
        lastNearMissCount = rig.nearMissCount;
        if (audio.nearMiss && rig.nearMiss > 0.35) audio.nearMiss(rig.nearMiss, passByCount() ? passBy[0].side : 1);
      }
      audio.horn(driving && !!input.controls.horn);
      audio.update(dt, vehicle, audioEnv);
    }
    if (state === 'driving' || state === 'countdown' || state === 'paused') {
      const count = remote ? remote.others(others) : 0;
      if (typeof count === 'number') others.length = count;
      ui.updateHud(dt, vehicle, {
        fps: fpsEma, cameraName: rig.mode.name, autoShift: settings.autoShift,
        players: remote ? remote.count + 1 : 1, others,
        distanceKm: sessionKm, topSpeedKmh: sessionTop,
      });
    }
    map.update(dt, pose.position, camera);
    speedFx.update(dt, camera, vehicle.velocity, audioEnv.tunnel);
    if (rig.mode.id === 'cockpit') mirrors.update(gameScene, pose);
    postParams.speed = vehicle.velocity.length();
    postParams.nearMiss = rig.nearMiss || 0;
    postParams.tunnel = audioEnv.tunnel;
    postParams.isNight = !!map.isNight;
    postParams.velocity = vehicle.velocity;
  } else {
    postParams.speed = 0; postParams.nearMiss = 0; postParams.tunnel = 0; postParams.isNight = false; postParams.velocity = null;
  }

  post.render(activeScene, camera, dt, postParams);

  // dynamic resolution (ignore throttled/background frames where the gap isn't GPU-bound)
  if (settings.dynamicResolution) {
    resTimer += dt;
    if (resTimer > 1.0) {
      resTimer = 0;
      const old = resScale;
      if (frameMsEma > 18.5 && frameMsEma < 45 && resScale > 0.6) resScale = Math.max(0.6, resScale - 0.1);
      else if (frameMsEma < 14.5 && resScale < 1) resScale = Math.min(1, resScale + 0.05);
      if (old !== resScale) {
        renderer.setPixelRatio(basePixelRatio() * resScale);
        post.setSize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
        mirrors.interval = resScale < 0.85 ? 2 : 1;
      }
    }
  }
}

// ---------------------------------------------------------------- boot
(async function boot() {
  try {
    const firstCar = ui.carId && CARS.some((c) => c.id === ui.carId) ? ui.carId : CARS[0].id;
    setPlayerCar(firstCar, tuneFor(firstCar));
    state = 'menu';
    input.enabled = false;
    ui.showMain();
    hideLoading();
  } catch (e) {
    console.error(e);
    loadingMsg.textContent = 'Chyba při načítání: ' + e.message;
  }
  requestAnimationFrame((t) => { last = t; frame(t); });
})();

// debug handle
window.__dlg = {
  get vehicle() { return vehicle; }, get map() { return map; }, get traffic() { return traffic; },
  get state() { return state; }, renderer, camera, settings, net, ui,
};
