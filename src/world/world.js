// World facade (contract in CONTRACTS.md): terrain + track + scenery + sky/lights + collisions.
//
// Location: "Vlčí kopce" – an original 4.2 km countryside circuit in a 3 × 3 km valley ringed by
// mountains, free to roam off-track (invisible boundary wall at ±1380 m).
import * as THREE from 'three';
import { TerrainData } from './terrainGen.js';
import { Track } from './track.js';
import { TerrainMesh } from './terrainMesh.js';
import { buildTrackMeshes } from './trackMesh.js';
import { buildScenery } from './scenery.js';
import { SkySystem } from './sky.js';
import { Colliders } from './colliders.js';
import {
  makeAsphaltTexture, makeCurbTexture, makeDetailTexture, makeCheckerTexture, makeBannerAtlas,
  makeGlowTexture, makeRippleNormal,
} from './textures.js';

const yieldFrame = () => new Promise((r) => setTimeout(r, 0));

export class World {
  constructor(scene, renderer, settings) {
    this.scene = scene;
    this.renderer = renderer;
    this.settings = settings;
    this.spawn = { position: new THREE.Vector3(), heading: 0 };
    this.track = null;
    this.sun = null;
    this.data = null;
    this.timeOfDay = 'day';
    this.stats = {};
    this._defaultSample = { height: 0, normal: new THREE.Vector3(0, 1, 0), surface: 'grass', grip: 1, rolling: 0.015, surfaceId: 2 };
    this._defaultHit = { normal: new THREE.Vector3(), depth: 0 };
  }

  async load() {
    const t0 = performance.now();
    await yieldFrame();
    // 1. data: height grid, corridor field, splat (pure math, ~1 s)
    this.data = new TerrainData();
    this.track = new Track(this.data.track, this.data);
    const sp = this.data.track.grid[0];
    const pose = this.track.poseAt(sp.s, sp.lat);
    this.spawn.position.copy(pose.position);
    this.spawn.heading = pose.heading;
    await yieldFrame();

    // 2. textures
    const r = this.renderer;
    this.tex = {
      asphalt: makeAsphaltTexture(r), curb: makeCurbTexture(r), detail: makeDetailTexture(r),
      checker: makeCheckerTexture(r), banners: makeBannerAtlas(r), glow: makeGlowTexture(), ripple: makeRippleNormal(r),
    };

    // 3. sky + lights first (scene.environment ready for materials)
    this.sky = new SkySystem(this.scene, r, this.settings);
    this.sun = this.sky.sun;

    // 4. terrain + track meshes
    this.terrain = new TerrainMesh(this.data, r, this.settings, this.tex.detail);
    this.scene.add(this.terrain.mesh);
    this.trackGroup = buildTrackMeshes(this.data, this.tex, this.settings);
    this.scene.add(this.trackGroup);
    await yieldFrame();

    // 5. scenery + colliders
    this.colliders = new Colliders();
    this.scenery = buildScenery({ data: this.data, settings: this.settings, tex: this.tex, colliders: this.colliders });
    this.scene.add(this.scenery.group);
    this.colliders.build();

    this.setTimeOfDay(this.settings.timeOfDay || 'day');
    this.stats = {
      loadMs: Math.round(performance.now() - t0),
      dataMs: this.data.timings,
      terrainTriangles: this.terrain.triangles,
      trees: this.scenery.stats.trees, treeCandidates: this.scenery.stats.treeCandidates, bushes: this.scenery.stats.bushes, rocks: this.scenery.stats.rocks,
      colliders: this.colliders.count,
      trackLength: Math.round(this.track.length),
    };
    // warm up shaders so the first driving frame does not hitch
    try { r.compile(this.scene, new THREE.PerspectiveCamera()); } catch { /* optional */ }
  }

  /** Ground query for physics/camera. Pure math, no allocation when `out` is given. */
  sample(x, z, out = this._defaultSample) {
    if (!this.data) {
      out.height = 0; out.normal.set(0, 1, 0); out.surface = 'asphalt'; out.grip = 1; out.rolling = 0.013;
      return out;
    }
    return this.data.sample(x, z, out);
  }

  /** Horizontal collision vs trees, rocks, barriers, walls, buildings and the world boundary. */
  collide(position, radius, out = this._defaultHit) {
    if (!this.colliders) return null;
    return this.colliders.collide(position.x, position.z, radius, out);
  }

  setTimeOfDay(name) {
    if (!this.sky) { this.timeOfDay = name; return; }
    if (name === this.timeOfDay && this._todApplied) return; // PMREM capture is not free – skip repeats
    this._todApplied = true;
    this.timeOfDay = name;
    this.sky.setTimeOfDay(name);
    if (this.scenery) this.scenery.setNight(this.sky.preset.night);
  }

  update(dt, focusPosition, camera) {
    if (!this.data) return;
    this.sky.update(dt, focusPosition, camera);
    if (camera) {
      this.terrain.update(camera);
      this.scenery.update(dt, camera.position);
    }
  }
}
