// Mirrors – real (low-res) rear-view + door mirrors (owner: FEEL, see CONTRACTS.md v3).
//
//   const mirrors = new Mirrors(renderer, settings)
//   mirrors.attach(carView)            // after the car is created (works before/after setInterior(true))
//   mirrors.update(scene, carPose)     // cockpit camera only, once per frame BEFORE post.render; renders ≤ 1 mirror/frame
//   mirrors.interval = 2               // optional: halve the mirror rate under load (default 1)
//   mirrors.detach() / dispose()
//
// One HalfFloat atlas render target holds all mirrors side by side (rear | left | right). Quality:
//   low    – off (the dark glass from CarView stays)
//   medium – rear only, re-rendered every 2nd frame
//   high   – rear every 2nd frame, the door mirrors alternate on the other frames (15 Hz each)
// Virtual cameras: carView.applyMirrorCamera(name, cam) / carView.mirrorCams (body-space { position, direction,
// fov }) when present, else from the mirror glass meshes' world transforms (camera at the glass, looking back).
// During the mirror render: shadow-map updates are off, far plane 400 m with a little extra fog so the
// cut is invisible, the cockpit interior (incl. the mirror glass itself → no feedback) is hidden, and for
// the rear mirror the whole own car is hidden (clean view of the road behind).
import * as THREE from 'three';

const NAMES = ['rear', 'left', 'right'];
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _up = new THREE.Vector3();
const _back = new THREE.Vector3();
const _right = new THREE.Vector3();
const _t = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _clear = new THREE.Color();
const _fogC = new THREE.Color();

const vec = (v, out) => (v ? (Array.isArray(v) ? out.fromArray(v) : out.copy(v)) : null);

export class Mirrors {
  constructor(renderer, settings) {
    this.renderer = renderer;
    this.settings = settings;
    const q = settings && typeof settings.q === 'function' ? (a, b, c) => settings.q(a, b, c) : (a, b) => b;
    this.count = q(0, 1, 3);          // how many mirrors are live
    this.height = q(0, 96, 120);      // atlas height in pixels
    this.far = 400;
    this.fogDensity = 0.0027;         // FogExp2 density used inside the mirror (if the scene's is lower)
    this.enabled = this.count > 0;
    this.frame = 0;
    this.interval = 1;                // frames per schedule step (1 = rear every 2nd frame); raise under load
    this.lastMs = 0;
    this.carView = null;
    this.rt = null;
    this.slots = NAMES.map((name) => ({
      name, mesh: null, origMat: null, origGeo: null, geo: null, x: 0, w: 0, aspect: 4,
      cam: new THREE.PerspectiveCamera(name === 'rear' ? 13 : 24, 4, 0.2, this.far),
      fresh: false,
    }));
    this.material = null;
    this._lastT = -1;
    this.timer = null;
  }

  attach(carView) {
    if (this.carView === carView) return;
    this.detach();
    this.carView = carView;
  }

  detach() {
    for (const s of this.slots) this._unbind(s);
    this.carView = null;
  }

  _unbind(s) {
    if (s.mesh) {
      if (s.api) {
        // CarView's own glass material: give the placeholder back, reset the UV rect
        const mat = s.mesh.material;
        mat.map = s.origMap; mat.toneMapped = s.origTM; mat.color.copy(s.origColor); mat.needsUpdate = true;
        if (this.carView && this.carView.setMirrorUV) this.carView.setMirrorUV(s.name, 0, 0, 1, 1);
      } else {
        s.mesh.material = s.origMat;
        s.mesh.geometry = s.origGeo;
      }
    }
    if (s.geo) s.geo.dispose();
    s.mesh = null; s.origMat = null; s.origGeo = null; s.geo = null; s.api = false; s.origMap = null;
  }

  /** (Re)bind mirror meshes from carView.mirrors and lay out the atlas. */
  _bind() {
    const cv = this.carView;
    const m = cv && cv.mirrors;
    if (!m) return false;
    let changed = false;
    for (let i = 0; i < 3; i++) {
      const s = this.slots[i];
      const mesh = i < this.count ? m[s.name] || null : null;
      if (mesh !== s.mesh) { this._unbind(s); s.mesh = mesh; changed = true; }
    }
    if (!changed) return true;
    // atlas layout: all slots share the atlas height, widths follow the glass aspect ratio
    const H = this.height;
    let x = 0;
    for (const s of this.slots) {
      if (!s.mesh) { s.w = 0; continue; }
      const sc = s.mesh.scale;
      s.aspect = Math.max(1, Math.min(6, Math.abs(sc.x / (sc.y || 1)) || 4));
      s.w = Math.round(H * s.aspect);
      s.x = x;
      x += s.w;
    }
    const W = Math.max(1, x);
    if (!this.rt) {
      this.rt = new THREE.WebGLRenderTarget(W, H, {
        type: THREE.HalfFloatType, samples: 4, depthBuffer: true, stencilBuffer: false,
        generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        colorSpace: THREE.LinearSRGBColorSpace,
      });
      this.rt.texture.name = 'mirrors.atlas';
      this.material = new THREE.MeshBasicMaterial({ map: this.rt.texture, color: 0xcfd2d6, toneMapped: true, fog: false });
      this.material.name = 'MirrorGlass';
    } else this.rt.setSize(W, H);
    const api = typeof cv.setMirrorUV === 'function';
    for (const s of this.slots) {
      if (!s.mesh) continue;
      s.cam.aspect = s.aspect;
      s.cam.updateProjectionMatrix();
      s.fresh = false;
      if (api && s.mesh.material && s.mesh.material.isMeshBasicMaterial) {
        // CarView API (v3): own MeshBasicMaterial per glass with flipped UVs → map + UV sub-rect
        const mat = s.mesh.material;
        s.api = true;
        s.origMap = mat.map; s.origTM = mat.toneMapped; s.origColor = (s.origColor || new THREE.Color()).copy(mat.color);
        mat.map = this.rt.texture;
        mat.toneMapped = true;            // linear HDR scene radiance (tone mapped by Post / the renderer)
        mat.color.set(0xcfd2d6);          // a mirror loses a little light
        mat.needsUpdate = true;
        cv.setMirrorUV(s.name, s.x / W, 0, (s.x + s.w) / W, 1);
        continue;
      }
      s.origMat = s.mesh.material;
      s.origGeo = s.mesh.geometry;
      // own plane with atlas UVs, mirrored horizontally (a mirror shows the rear view flipped)
      const g = new THREE.PlaneGeometry(1, 1);
      const uv = g.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setX(k, (s.x + (1 - uv.getX(k)) * s.w) / W);
      uv.needsUpdate = true;
      s.geo = g;
      s.mesh.geometry = g;
      s.mesh.material = this.material;
    }
    return true;
  }

  /** Place the virtual camera of slot s. */
  _place(s, pose) {
    const cv = this.carView;
    const cam = s.cam;
    _up.set(0, 1, 0).applyQuaternion(pose.quaternion);
    _back.set(0, 0, 1).applyQuaternion(pose.quaternion);
    _right.set(1, 0, 0).applyQuaternion(pose.quaternion);
    const mc = cv.mirrorCams && cv.mirrorCams[s.name];
    if (mc && typeof cv.applyMirrorCamera === 'function' && cv.applyMirrorCamera(s.name, cam)) {
      // CarView placed it (world space, its fov/aspect/near/far); keep our far plane
      if (cam.far !== this.far) { cam.far = this.far; cam.updateProjectionMatrix(); }
      cam.updateMatrixWorld();
      return;
    }
    if (mc && vec(mc.position || mc.pos, _p) && vec(mc.direction || mc.dir || mc.look, _d)) {
      _p.applyQuaternion(pose.quaternion).add(pose.position);
      _d.applyQuaternion(pose.quaternion).normalize();
      if (mc.fov && Math.abs(cam.fov - mc.fov) > 0.01) { cam.fov = mc.fov; cam.updateProjectionMatrix(); }
    } else {
      s.mesh.updateWorldMatrix(true, false);
      _p.setFromMatrixPosition(s.mesh.matrixWorld);
      // look back, slightly down; door mirrors turned outward so the own flank only shows at the inner edge
      _d.copy(_back).addScaledVector(_up, s.name === 'rear' ? -0.035 : -0.05);
      if (s.name === 'left') _d.addScaledVector(_right, -0.24);
      else if (s.name === 'right') _d.addScaledVector(_right, 0.24);
      _d.normalize();
      if (s.name === 'rear') _p.addScaledVector(_back, 0.05);
    }
    const near = s.name === 'rear' ? 0.35 : 0.12;
    if (cam.near !== near || cam.far !== this.far) { cam.near = near; cam.far = this.far; cam.updateProjectionMatrix(); }
    cam.position.copy(_p);
    cam.up.copy(_up);
    cam.lookAt(_t.copy(_p).add(_d));
    cam.updateMatrixWorld();
  }

  update(scene, carPose) {
    if (!this.enabled || !this.carView || !carPose) return;
    if (!this._bind() || !this.rt) return;
    const now = performance.now();
    const gap = this._lastT < 0 || now - this._lastT > 250;
    this._lastT = now;
    if (gap) for (const s of this.slots) s.fresh = false;

    // schedule: rear on even frames, door mirrors alternate on odd frames; stale ones render at once
    this.frame++;
    const todo = this._todo || (this._todo = []);
    todo.length = 0;
    for (const s of this.slots) if (s.mesh && !s.fresh) todo.push(s);
    // interval > 1 (e.g. set by dynamic resolution under load) slows the whole schedule down
    if (!todo.length && this.frame % Math.max(1, this.interval | 0) === 0) {
      const f = (this.frame / Math.max(1, this.interval | 0)) | 0;
      const even = (f & 1) === 0;
      if (even) { if (this.slots[0].mesh) todo.push(this.slots[0]); }
      else {
        const side = this.slots[(f & 2) ? 2 : 1];
        if (side.mesh) todo.push(side);
      }
    }
    if (!todo.length) return;

    const t0 = performance.now();
    const r = this.renderer;
    const prevRT = r.getRenderTarget();
    const prevAuto = r.autoClear;
    const prevShadow = r.shadowMap.autoUpdate;
    const prevAlpha = r.getClearAlpha();
    r.getClearColor(_clear);
    const fog = scene.fog;
    let fogSave = 0, fogSave2 = 0;
    if (fog) {
      _fogC.copy(fog.color);
      if (fog.isFogExp2) { fogSave = fog.density; fog.density = Math.max(fog.density, this.fogDensity); }
      else { fogSave = fog.near; fogSave2 = fog.far; fog.far = Math.min(fog.far, this.far); fog.near = Math.min(fog.near, this.far * 0.3); }
      r.setClearColor(_fogC, 1);
    } else if (scene.background && scene.background.isColor) r.setClearColor(scene.background, 1);
    const interior = this.carView.interior;
    const intVis = interior ? interior.visible : false;
    if (interior) interior.visible = false;
    else for (const s of this.slots) if (s.mesh) s.mesh.visible = false;
    r.shadowMap.autoUpdate = false;
    r.autoClear = true;
    this.rt.scissorTest = true;
    const tm = this.timer; // optional GPU timer hook (tools/feellab)
    if (tm) tm.begin('mirrors');
    try {
      const body = this.carView.object3D;
      for (const s of todo) {
        this._place(s, carPose);
        this.rt.viewport.set(s.x, 0, s.w, this.height);
        this.rt.scissor.set(s.x, 0, s.w, this.height);
        r.setRenderTarget(this.rt);
        // rear view: hide the whole own car (a clean look over the boot); door mirrors keep the flank
        const hideBody = s.name === 'rear' && body && body.visible;
        if (hideBody) body.visible = false;
        r.render(scene, s.cam);
        if (hideBody) body.visible = true;
        s.fresh = true;
      }
    } finally {
      if (tm) tm.end();
      if (interior) interior.visible = intVis;
      else for (const s of this.slots) if (s.mesh) s.mesh.visible = true;
      if (fog) {
        if (fog.isFogExp2) fog.density = fogSave;
        else { fog.near = fogSave; fog.far = fogSave2; }
      }
      r.shadowMap.autoUpdate = prevShadow;
      r.autoClear = prevAuto;
      r.setClearColor(_clear, prevAlpha);
      r.setRenderTarget(prevRT);
    }
    this.lastMs = performance.now() - t0;
  }

  dispose() {
    this.detach();
    if (this.rt) this.rt.dispose();
    if (this.material) this.material.dispose();
    this.rt = null;
  }
}
