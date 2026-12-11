# DRIVE LIKE G – module contracts

Browser driving game: Three.js (WebGL2), no physics library, Vite build, deployed to GitHub Pages.
**Target hardware: MacBook Air M3 base (8 GB, integrated GPU), Chrome, 60 fps at medium quality.**

## Global conventions

- Units: metres, kilograms, seconds, radians, Newtons. Y is up.
- Car body space: **forward = -Z, right = +X, up = +Y** (same as a Three.js camera). Origin = centre of mass (CoM).
- Heading (yaw) 0 = facing world -Z. `quaternion.setFromAxisAngle(Y, heading)`.
- Wheel order everywhere: `0 FL, 1 FR, 2 RL, 3 RR`.
- Physics runs at a fixed 120 Hz step (`main.js` owns the accumulator). Rendering interpolates.
- Only `import * as THREE from 'three'` (+ `three/addons/...` if needed). No other runtime deps without asking.
- Performance budget (whole frame, medium): < 300 draw calls, < 600k triangles, 1 shadow-casting light,
  no per-frame allocations in hot paths (reuse Vector3/Quaternion scratch objects).
- `settings` object (see `src/core/settings.js`) is passed in where quality matters:
  `settings.quality` is `'low' | 'medium' | 'high'`; helper `settings.q(lowVal, medVal, highVal)` picks a value.

## Who owns what

| Area | Files | Owner |
|---|---|---|
| Bootstrap, loop, camera, settings, car data shape | `index.html`, `src/main.js`, `src/core/settings.js`, `src/camera/*`, `src/data/cars.js` (dims/visual fields) | lead |
| Vehicle physics + input | `src/physics/*`, `src/core/input.js`, `tools/simtest.mjs`, physics fields in `src/data/cars.js` | agent A |
| World: terrain, track, scenery, sky, lights, lap timer | `src/world/*` | agent B |
| Car visuals + tyre FX | `src/car/*`, `src/fx/*`, `public/models/*` | agent C |
| Audio + UI (menu, HUD, minimap, pause) | `src/audio/*`, `src/ui/*` | agent D |

Never edit another owner's files. If you need something from another module, code against this contract and note it in your final report.

---

## `src/data/cars.js`

`export const CARS = [spec, ...]`. Each `spec`:

```js
{
  id, name, tagline, drive: 'FWD'|'RWD'|'AWD', style: 'hatch'|'coupe'|'muscle'|'rally',
  paints: ['#hex', ...],           // first = default
  mass,                            // kg
  inertiaScale,                    // multiplier on box inertia tensor (agent A)
  dims: { length, width, height, wheelbase, trackFront, trackRear, wheelRadius, wheelWidth,
          cgHeight /* CoM above ground at rest */, frontWeight /* 0..1 static split */, groundClearance },
  engine: { idleRpm, redline, maxRpm, torqueCurve: [[rpm, Nm], ...], inertia, engineBrake },
  gearbox: { ratios: [R, 1st, 2nd, ...], final, shiftTime, auto },
  suspension: { restLength, travel, stiffness: [front, rear], damping: [front, rear], antiRoll: [front, rear] },
  tires: { grip, peakSlipAngle, peakSlipRatio, ... },   // agent A defines details
  aero: { cd, frontalArea, downforce },
  brakes: { maxTorque, bias, handbrakeTorque },
  steering: { maxAngle, highSpeedFactor },
}
```

Derived wheel anchor positions (body space, relative to CoM) – use `wheelAnchors(spec)` exported from `cars.js`:
front axle at `z = -wheelbase*(1-frontWeight)`, rear axle at `z = +wheelbase*frontWeight`, `x = ±track/2`,
`y = wheelRadius - cgHeight`. This is the **wheel centre at rest** (suspension at static load).

## `src/core/input.js` (agent A)

```js
export class Input {
  constructor(target = window)
  update(dt)               // poll keyboard + Gamepad API, smooth steering
  controls                 // { throttle 0..1, brake 0..1, steer -1..1 (+1 = right), handbrake 0..1, clutch 0..1 }
  consume(action)          // one-shot actions → true once: 'shiftUp','shiftDown','reset','camera','pause','lookBack'(held state in controls.lookBack)
  enabled                  // bool; when false controls are zeroed
}
```
Keyboard: WASD + arrows, Space = handbrake, Shift/Ctrl or E/Q = shift up/down, R reset, C camera, Esc/P pause, B look back.
Steering smoothing must be speed-aware: call `input.setSpeed(ms)` each frame (main does).

## `src/physics/vehicle.js` (agent A)

```js
export class Vehicle {
  constructor(spec, world)
  reset(position /*Vector3, ground point*/, heading)  // place car resting on ground, zero velocities
  step(dt, controls)       // one fixed 1/120 s step
  // read-only state (update in place, never reallocate):
  position: Vector3        // CoM world
  quaternion: Quaternion
  velocity: Vector3        // world m/s
  angularVelocity: Vector3 // world rad/s
  speed                    // m/s signed along body forward
  rpm, gear                // gear: -1 R, 0 N, 1..n
  throttle, brake, steerAngle /* rad, front wheel average, + = right */
  autoShift                // bool, toggled by main via settings
  wheels: [{               // 0 FL,1 FR,2 RL,3 RR
    anchor: Vector3,       // body space wheel centre AT REST (= wheelAnchors(spec)[i])
    offset,                // current vertical offset of wheel centre vs rest, metres (+ = compressed / up)
    contact: bool,
    contactPoint: Vector3, // world
    contactNormal: Vector3,
    spinAngle,             // accumulated rad (for visuals)
    angularVelocity,       // rad/s
    steer,                 // rad, this wheel
    load,                  // N
    slipRatio, slipAngle,
    skid,                  // 0..1 how hard the tyre is sliding (fx/audio)
    surface,               // 'asphalt'|'curb'|'grass'|'dirt'|'sand'
  }]
  impact                   // { strength 0..1, time } last collision, for audio/camera shake
}
```

## `src/world/world.js` (agent B)

```js
export class World {
  constructor(scene, renderer, settings)
  async load()                     // build everything; may load textures
  sample(x, z, out)                // FAST, pure math, no allocation if `out` given.
                                   // out = { height, normal: Vector3, surface, grip /*mult*/, rolling /*resistance coef*/ }
  collide(position /*Vector3*/, radius, out) // horizontal collision vs barriers/trees/walls
                                   // returns null or out = { normal: Vector3 (horizontal, pointing away from obstacle), depth }
  spawn                            // { position: Vector3 (on ground), heading }
  track: {
    points,                        // [{x, z, y}] closed centreline (~2-5 m spacing), for minimap
    length, width,
    nearestPose(position)          // { position: Vector3 on ground at centreline, heading } for car reset
    progress(position)             // 0..1 lap fraction at nearest centreline point
  }
  sun                              // THREE.DirectionalLight (shadow caster)
  setTimeOfDay(name)               // 'day' | 'sunset' | 'night' (optional; at least 'day')
  update(dt, focusPosition, camera) // move shadow frustum with the car, animate stuff, LOD
}
```

`src/world/lapTimer.js` (agent B):
```js
export class LapTimer {
  constructor(track, storageKey)
  reset()
  update(position, dt)   // returns state object (reused):
  // { lap, current, last, best, delta /* vs best at same progress, seconds or null */, justFinished: bool, valid: bool }
}
```
A lap only counts if all checkpoints (sectors) were passed in order (no shortcut).

## `src/car/carView.js` (agent C)

```js
export class CarView {
  constructor(spec, paintHex, settings)
  object3D                 // add to scene; origin = CoM, forward -Z
  setPaint(hex)
  update(vehicle, dt, pose) // pose = { position, quaternion } interpolated render pose.
                            // Use vehicle.wheels[i].offset/steer/spinAngle, vehicle.brake (brake lights),
                            // vehicle.speed. Body may lean slightly (cosmetic) – physics is the truth.
  dispose()
}
```

## `src/fx/tireFx.js` (agent C)

```js
export class TireFx {
  constructor(scene, settings)
  update(dt, vehicle)      // skid marks on asphalt/curb, smoke when skid high, dust on grass/dirt/sand
  clear()
  dispose()
}
```

## `src/audio/engineAudio.js` (agent D)

```js
export class EngineAudio {
  constructor()
  async start()            // call after a user gesture (menu "Drive" click)
  setMuted(bool); setVolume(0..1)
  update(dt, vehicle)      // engine (rpm/throttle/load), tyre squeal from wheels[].skid, wind from speed,
                           // impact thump from vehicle.impact, gear shift blip on gear change
  stop()
}
```
Procedurally synthesised (WebAudio oscillators/noise/worklet) or CC0 samples in `public/audio/` – credit in CREDITS.md.

## `src/ui/*` (agent D)

```js
export class UI {
  constructor(root /*#ui div*/, { cars, settings })
  // events (assign callbacks):
  onStart = (cfg) => {}    // cfg = { carId, paint, timeOfDay }
  onResume = () => {}
  onRestart = () => {}
  onQuit = () => {}        // back to main menu
  onSettings = (settings) => {}  // quality/volume/autoShift/camera changed
  onPreviewCar = (carId, paint) => {} // menu browsing → lead swaps the showroom car
  showMenu(); showPause(); hidePause(); showHud(); hideAll()
  updateHud(dt, vehicle, lapState, extra) // extra = { fps, cameraName, autoShift }
  setMinimap(trackPoints)
  toast(text)
}
```
Styles in `src/ui/ui.css` (imported by ui.js). The UI is an HTML overlay over the canvas.
Must work with keyboard and mouse, look premium (dark glass, bold italic type, accent colour), Czech UI text.
