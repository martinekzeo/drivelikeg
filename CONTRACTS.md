# DRIVE LIKE G – module contracts (v2: highway traffic free-roam, multiplayer, garage)

Browser game in Chrome: free-roam **highway driving through traffic with friends** (genre: highway
traffic servers in PC sims) – original maps, original cars. No scoring: free drive + garage & tuning.
Three.js r187 (WebGL2), plain JS ES modules, Vite, no physics library. Art direction: see **STYLE.md**
(low-poly, flat shaded). Target: base MacBook Air M3, Chrome, 60 fps at 'medium'.
Players are school friends on school Wi-Fi → networking is **WebSocket over HTTPS (wss, port 443)**.

## Global conventions
- Units: metres, kg, seconds, radians, Newtons. Y up.
- Car body space: **forward = -Z, right = +X, up = +Y**, origin = centre of mass (CoM).
- Heading (yaw) 0 = facing world -Z; `quaternion.setFromAxisAngle(Y, heading)`.
  For a direction vector (dx, dz): `heading = Math.atan2(-dx, -dz)`.
- Wheel order: `0 FL, 1 FR, 2 RL, 3 RR`.
- Physics: fixed 120 Hz step, accumulator in `main.js`; rendering interpolates.
- Only `three` / `three/addons/*` at runtime in the client. Server may use `ws`.
- `settings.q(low, med, high)` picks a value by quality (`src/core/settings.js`).
- No per-frame allocations in hot paths. Czech for all player-facing text, English code/comments.
- **Never edit files you don't own. Never run git.** If you need something from another module, code
  against this contract and say so in your final report.

## Ownership
| Area | Files | Owner |
|---|---|---|
| Bootstrap/loop/camera/settings/car ids+dims/composition | `index.html`, `src/main.js`, `src/core/settings.js`, `src/core/physicsWorld.js`, `src/camera/*`, `src/data/cars.js` (non-physics fields), `CONTRACTS.md`, `STYLE.md` | lead |
| Vehicle physics, input, tuning maths | `src/physics/*`, `src/core/input.js`, `src/data/tuning.js`, physics fields in `src/data/cars.js`, `tools/simtest.mjs` | agent PHYS |
| Maps (highways, terrain, city, sky) | `src/maps/**`, `src/world/**` (old circuit code – reuse or delete) | agent MAPS |
| Traffic | `src/traffic/**` | agent TRAFFIC |
| Player car visuals, looks options, cockpit, tyre FX | `src/car/**`, `src/fx/**`, `tools/carlab.*` | agent CARS |
| Multiplayer client + server + deploy files | `src/net/**`, `server/**`, `Dockerfile`, `.dockerignore` | agent NET |
| Audio | `src/audio/**`, `public/audio/**` | agent AUDIO |
| UI (menus, garage, HUD, chat, player list) | `src/ui/**`, `tools/uilab.*` | agent UI |
| Credits | `CREDITS.md` – everyone may **append** their own section | all |

---

## Car data – `src/data/cars.js`
`export const CARS = [spec…]`, `getCar(id)`, `wheelAnchors(spec)` (wheel centres at rest, body
space: front axle `z = -wheelbase*(1-frontWeight)`, rear `z = +wheelbase*frontWeight`,
`x = ±track/2`, `y = wheelRadius - cgHeight`).
Six cars: `kite` (hatch, FWD), `vanta` (coupe, RWD), `brute` (muscle, RWD), `dune` (rally, AWD),
`kaze` (jdm, RWD), `aurora` (super, mid-engine AWD). Spec fields: `id, name, tagline, drive, style,
sound ('i4turbo'|'i6turbo'|'v8'|'i4rally'|'rotary'|'v10'), paints[], mass, inertiaScale, dims{…},
engine{idleRpm, redline, maxRpm, torqueCurve[[rpm,Nm]], inertia, engineBrake, launchSlip},
gearbox{ratios[R,1..n], final, shiftTime, auto}, suspension{…}, tires{…}, aero{…}, brakes{…},
steering{maxAngle, highSpeedFactor}`.

## Tune (garage) – `src/data/tuning.js` (PHYS) + `src/car/looks.js` (CARS)
A **tune** is a plain JSON object, stored per car in localStorage by the lead and sent over the network:
```js
{
  // looks (visual, CARS renders them; also synced to other players)
  paint: '#rrggbb', rimStyle: 0, rimColor: '#rrggbb', spoiler: 'none', tint: 0.5 /*0..1 window darkness*/,
  rideHeight: 0 /* metres, -0.06 .. +0.04, also affects physics */, camber: 0 /* visual deg 0..8 */,
  // performance (PHYS applies them)
  engine: 0 /*0..3*/, weight: 0 /*0..2*/, tyres: 0 /*0..2*/, suspension: 0 /*0..2*/, brakes: 0 /*0..2*/,
  gearing: 0 /* -1..+1 : short (acceleration) .. long (top speed) */,
}
```
- `src/car/looks.js` (CARS): `export const RIM_STYLES = [{ id: 0, name: 'Pět paprsků' }, …]` (≥ 6),
  `export const SPOILERS = [{ id: 'none', name: 'Žádný' }, { id: 'lip', … }, { id: 'duck', … },
  { id: 'wing', … }, { id: 'gt', … }]`, `export const LOOK_LIMITS = { rideHeight: [-0.06, 0.04], camber: [0, 8] }`.
- `src/data/tuning.js` (PHYS): `export function defaultTune(spec)` (paint = spec.paints[0], rest 0/'none'),
  `export function applyTune(spec, tune) → new spec` (deep copy; never mutate CARS),
  `export const PERF_PARTS = { engine: [{ name: 'Sériový' , …}, …], weight: […], tyres: […], suspension: […], brakes: […] }`
  (Czech names + short descriptions), `export function carStats(spec) → { powerKw, torqueNm, massKg, topSpeedKmh, zeroTo100, grip }`
  (estimates, fast, for the garage UI bars).

## Input – `src/core/input.js` (PHYS)
`new Input(window)`, `update(dt)`, `setSpeed(ms)`, `controls { throttle, brake, steer(-1..1, + right), handbrake, clutch, lookBack }`,
`consume(action)` one-shots: `'shiftUp','shiftDown','reset','camera','pause','chat','playerList'(held → controls.playerList), 'horn'(held → controls.horn), 'lights'`.
Keys: WASD/arrows, Space handbrake, E/Q shift, R reset, C camera, B look back, Esc/P pause,
T or Enter = chat, Tab (held) = player list, H = horn, L = lights.
`enabled=false` → zero controls. **While the chat input is focused the UI sets `input.enabled = false`** – Input must
also ignore key events whose target is an `<input>`/`<textarea>`.

## Vehicle physics – `src/physics/vehicle.js` (PHYS)
As v1 (already implemented): `new Vehicle(spec, world)`, `reset(position, heading)`, `step(dt, controls)`,
`shiftUp()`, `shiftDown()`, state `position, quaternion, velocity, angularVelocity, speed, rpm, gear, throttle,
brake, steerAngle, autoShift, wheels[ {anchor, offset, contact, contactPoint, contactNormal, spinAngle,
angularVelocity, steer, load, slipRatio, slipAngle, skid, surface} ], impact{strength,time}`, plus
`setSpec(spec)` (NEW: swap tuned spec without resetting the pose).
**The `world` it receives is a `PhysicsWorld` (below), now multi-level aware and with moving obstacles.**

## PhysicsWorld – `src/core/physicsWorld.js` (lead) – what physics calls
```js
world.sample(x, z, out, yHint = Infinity)
  // ground under (x,z): the highest drivable surface whose height <= yHint + 1.0
  // (so a car under a bridge / in a tunnel gets the lower road, a car on the bridge gets the bridge).
  // out = { height, normal: Vector3, surface: 'asphalt'|'concrete'|'curb'|'grass'|'dirt'|'sand', grip, rolling }
  // Physics MUST pass the wheel's world y (ray origin) as yHint.
world.collide(position, radius, out)
  // horizontal obstacles: static (map walls/barriers/buildings), traffic cars, remote players.
  // returns null or out = { normal: Vector3 (horizontal, away from obstacle), depth, velocity: Vector3 (obstacle velocity, zero if static), kind: 'static'|'traffic'|'player' }
```
Physics: treat non-static obstacles as kinematic (infinite mass) → resolve with **relative** velocity.

## Maps – `src/maps/` (MAPS)
`src/maps/index.js`: `export const MAPS = [{ id, name, description, timeOfDay, thumbColor }]` and
`export async function createMap(id, scene, renderer, settings) → map` (dynamic `import()` per map is fine).
At least two maps: **`city`** – night city expressway (elevated loop + tunnels + ramps/interchange, skyscrapers with lit
windows, neon, sodium lamps) and **`coast`** – daytime highway through countryside/coast/mountains (bridges, tunnel, forests,
sea). Each main loop: **closed loop, 3 lanes per direction, median barrier**, 8–15 km long, plus optional side roads/ramps.
```js
map.id, map.name
map.sample(x, z, out, yHint)        // see PhysicsWorld (multi-level: bridges, tunnels, interchanges)
map.collide(position, radius, out)  // static walls/barriers/buildings; must respect position.y (barrier on another level doesn't collide)
map.spawnPoints                     // [{ position: Vector3 (on road surface), heading }] ≥ 16, spread along the loop, in a lane, correct direction
map.nearestRoadPose(position)       // { position, heading } – nearest lane centre on a road, heading = legal travel direction of that lane (for reset)
map.roads                           // [{ id, closed, length, lanesPerDir, laneWidth, traffic: bool, speedLimit /*m/s*/,
                                    //    poseAt(s, lateral, out /*{position, tangent, heading, up}*/) ,  // s along centreline (wrapped if closed), lateral + = right of +s direction
                                    //    laneLateral(dir /*+1 forward(+s) | -1 backward*/, laneIndex /*0 = innermost/fast lane*/) }]
                                    // traffic on dir=+1 lanes drives toward +s, on dir=-1 toward -s (right-hand traffic)
map.minimap                         // { lines: [[{x,z},…], …], bounds: {minX,maxX,minZ,maxZ} } road centrelines for the HUD map
map.tunnelFactor(position)          // 0..1 how enclosed the player is (audio reverb); 0 in open air
map.sun                             // DirectionalLight casting shadows (or null at night if you choose), follows focus in update
map.isNight                         // bool → headlights on, traffic lights on
map.update(dt, focusPosition, camera)
map.dispose()
```

## Traffic – `src/traffic/traffic.js` (TRAFFIC)
```js
new Traffic(scene, map, settings, { seed })
traffic.setDensity(0..1)                 // default by quality
traffic.update(dt, time)                 // `time` = shared clock in seconds (Net.serverTime() online, local clock solo)
                                          // → every client computes the SAME traffic from (seed, time): deterministic, no network traffic
traffic.collide(position, radius, out)   // like map.collide + out.velocity, kind 'traffic'; oriented-box vs circle
traffic.nearby(position, maxDist, outArray) // fills [{ distance, closingSpeed, side(-1 left/+1 right), size }] (audio pass-by whoosh), returns count
traffic.dispose()
```
Traffic cars are **kinematic** (players bounce off, traffic keeps going). Mix: sedans, hatches, vans, SUVs, box trucks,
semi trucks, buses; low-poly per STYLE.md, instanced; headlights/taillights emissive, on at night (`map.isNight`).
Speeds by lane (inner = faster), deterministic lane changes with indicators, no overlaps between traffic cars.

## Car visuals – `src/car/carView.js` (CARS)
```js
new CarView(spec, tune, settings)        // tune = looks part matters (paint, rimStyle, rimColor, spoiler, tint, rideHeight, camber)
carView.object3D                         // origin = CoM, forward -Z
carView.setTune(tune)                    // re-apply looks live (garage preview) – cheap for paint/rimColor/tint, rebuild allowed for spoiler/rims
carView.update(vehicleLike, dt, pose)    // vehicleLike has: wheels[i].offset/steer/spinAngle, brake, gear, speed, steerAngle; pose {position, quaternion}
carView.setHeadlights(on)                // night: emissive + ONE SpotLight only if `ownLight` (local player); remote cars: emissive + fake light cone
carView.setInterior(on)                  // cockpit camera: hide exterior shell, show low-poly interior (dashboard, seats, pillars, roof, mirrors)
                                          // with an ANGULAR (octagonal) steering wheel rotating with steerAngle (× ~12 steering ratio)
carView.cockpitEye                       // Vector3 body-space driver eye position
carView.info                             // { zF, zR } bumper z positions (body space)
carView.dispose()
```
`new CarView(spec, tune, settings, { ownLight: true })` for the local player. Six styles: hatch, coupe, muscle, rally, jdm, super.
`src/fx/tireFx.js`: `new TireFx(scene, settings)`, `update(dt, vehicleLike)`, `clear()`, `dispose()` (one instance can serve
several cars: call `update` per car each frame).

## Multiplayer – `src/net/*` + `server/*` (NET)
Client `src/net/net.js`:
```js
const net = new Net(url)                       // url: from import.meta.env.VITE_SERVER_URL, else same origin (ws/wss by protocol)
await net.connect({ name, mapId, carId, tune }) // → { id }; rejects with Czech error message
net.connected, net.id, net.players             // Map(id → { id, name, carId, tune, ping })
net.serverTime()                               // synced clock (s); before connect = local clock
net.sendState(vehicle)                         // call every frame; throttles itself to ~20 Hz, compact binary
net.updateCar(carId, tune)
net.sendChat(text)
net.on('join'|'leave'|'car'|'chat'|'disconnect'|'status', fn)
net.listRooms()                                // → [{ mapId, players }] (HTTP GET /api/rooms)
net.disconnect()
```
`src/net/remotePlayers.js`: `new RemotePlayers(scene, net, { createCarView: (spec, tune) => CarView, tireFx, settings, camera })`,
`update(dt)` (snapshot interpolation ~100 ms behind, extrapolate briefly on loss, builds a vehicleLike per player for CarView),
`collide(position, radius, out)` (kind 'player'), nameplates as a DOM layer projected from 3D (`#ui` sibling, pointer-events none),
`list()` → [{ id, name, carName, ping }].
Server `server/index.js` (Node 22, `ws`): rooms per map (max 16), relays states, chat (rate-limited, length-capped),
time sync (ping/pong), validates input sizes, also **serves the built client from `dist/`** and `/api/rooms`.
`Dockerfile` (multi-stage: build client with Vite, run server) for deployment on Dokploy behind HTTPS.

## Audio – `src/audio/*` (AUDIO)
```js
new EngineAudio()
await audio.start(); audio.setMuted(b); audio.setVolume(v)
audio.update(dt, vehicle, env)   // env = { tunnel: 0..1, passBy: [{distance, closingSpeed, side, size}], passByCount }
audio.horn(on)                   // local horn
audio.createRemoteEngine()       // → { update(dt, vehicleLike, listenerPos, sourcePos), dispose() } positional, cheaper (≤ 4 active)
audio.setListener(camera)
audio.stop()
```
**Engine sound must be sample-based from real recordings** (properly licensed: CC0 / CC-BY; credits in CREDITS.md;
files in `public/audio/`, compressed .ogg/.mp3/.m4a, total ≤ 8 MB). Per `spec.sound` type. Plus tyre squeal, wind,
pass-by whoosh, tunnel reverb, impacts, horn, gear shift, turbo/blow-off where it fits. UI sounds in `src/audio/uiSounds.js`.

## UI – `src/ui/*` (UI)
```js
const ui = new UI(root /*#ui*/, { cars, maps, settings, perfParts, rimStyles, spoilers, lookLimits, carStats, applyTune, defaultTune })
// callbacks (assign):
ui.onPlay = ({ mode: 'solo'|'online', mapId, carId, tune, name }) => {}
ui.onPreview = ({ carId, tune, scene: 'garage'|'menu' }) => {}     // lead updates the showroom car live
ui.onSaveTune = (carId, tune) => {}
ui.onResume / onRestart (= respawn) / onQuit (→ main menu) / onSettings(partial) / onChat(text) / onChangeCar (pause → garage while driving)
// lead calls:
ui.showMain(); ui.showGarage(); ui.showPause(); ui.hidePause(); ui.showHud(); ui.hideAll()
ui.setTunes(map carId → tune)             // saved tunes for the garage
ui.setRooms([{ mapId, players }]) ; ui.setNetStatus({ state: 'offline'|'connecting'|'online'|'error', message })
ui.updateHud(dt, vehicle, { fps, cameraName, autoShift, players /*count*/, mapPos /*{x,z,heading}*/, others /*[{x,z}]*/ })
ui.setMinimap(map.minimap)
ui.addChat({ name, text, system }) ; ui.openChat() ; ui.setPlayerList([{ name, carName, ping }], visible)
ui.toast(text)
```
Screens: **Main** (Jezdit sám / Hrát s kamarády / Garáž / Nastavení / Ovládání; nickname field remembered),
**Map select** (cards), **Garage** (car carousel + tabs *Vzhled* (lak: presets + colour picker, kola, barva kol, spoiler,
tónování, výška, odklon) and *Výkon* (motor, hmotnost, pneumatiky, podvozek, brzdy, převody) with live stat bars from
`carStats(applyTune(spec,tune))`), **Online** (server status, rooms with player counts, join), **Pause**, **Settings**,
**Controls**, **HUD** (speed, gear, tacho, minimap with other players, player count, chat box bottom-left, Tab player list).
Visual style per STYLE.md translated to UI: chunky, friendly, flat colours, angular/faceted shapes (clip-path polygons),
bold rounded-italic type, playful accent colours – NOT dark glassmorphism. Must leave the 3D showroom car visible.

---

## v3 additions (premium feel pass)

### Ownership changes
| Area | Files | Owner |
|---|---|---|
| Camera feel, post-processing, speed feel, near-miss feel, real mirrors | `src/camera/**`, `src/render/**`, `src/fx/speedFx.js`, `tools/feellab.*` | agent FEEL |

### Rolling start + countdown (lead wires it in main.js)
- Every spawn is a **rolling start**: the car moves along its lane "on rails" at `startSpeed` (~110 km/h, matching
  the lane's traffic speed) while the UI counts down **3 · 2 · 1 · JEĎ!** (input disabled). At GO the player gets control
  with the car already moving: `vehicle.reset(position, heading, speed /*m/s*/)` – PHYS: optional 3rd arg sets forward
  velocity, wheel spin and a sensible gear/rpm.
- UI: `ui.countdown(seconds = 3) → Promise` resolved at GO (shows big animated numbers + "JEĎ!"), plays countdown beeps
  via `audio.countdownBeep(final: bool)` (AUDIO) if available.

### Camera
- Default camera = **cockpit** (first person). The chosen camera is remembered in `settings.camera`.
- `CameraRig` (FEEL) gets `update(dt, pose, vehicle, lookBack, feel)` where `feel` = `{ passBy, passByCount }` from
  `traffic.nearby()` so passing cars can be felt (micro shake, FOV kick, whoosh streaks).

### Post-processing – `src/render/post.js` (FEEL)
```js
const post = new Post(renderer, settings)   // single combined full-screen pass at most (quality dependent, off on 'low')
post.setSize(w, h, pixelRatio)
post.render(scene, camera, dt, { speed /*m/s*/, nearMiss /*0..1 impulse*/, tunnel /*0..1*/, isNight })
```
Replaces `renderer.render` in main. Effects: speed lines / radial streaks at the screen edges above ~150 km/h,
subtle vignette, gentle colour grade, optional cheap bloom for night lights; must stay ≤ ~2 ms GPU on an M3 at 'medium'.

### Mirrors – `src/render/mirrors.js` (FEEL)
`new Mirrors(renderer, settings)`, `attach(carView)` (uses `carView.mirrors = { rear, left, right }`),
`update(scene, carPose)` renders a low-res rear view into the mirror glass (cockpit only, every other frame, ≤ 1 small RT).
