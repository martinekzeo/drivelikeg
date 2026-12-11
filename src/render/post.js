// Post – ONE combined full-screen pass (owner: FEEL, see CONTRACTS.md v3).
//
//   const post = new Post(renderer, settings)
//   post.setSize(w, h, pixelRatio)            // optional: render() also follows the drawing-buffer size itself
//   post.compile(scene, camera)               // optional: pre-compile the render-target shader variants
//   post.render(scene, camera, dt, { speed /*m/s*/, nearMiss /*0..1*/, tunnel /*0..1*/, isNight, velocity? /*world Vector3*/ })
//   post.enabled = false                      // → plain renderer.render (also forced at quality 'low')
//
// Pipeline (medium/high): scene → HalfFloat RT (MSAA 4, mip chain) → one shader to the canvas that does
// peripheral radial blur (few taps from a low mip, centre stays crisp), stylised radial speed streaks at
// the screen edges (fade in ~180 km/h, full at 450), near-miss streak burst, cheap mip bloom (night),
// ACES tone mapping + sRGB (three's own chunks → no double tone mapping), warm grade, contrast,
// vignette (+ tunnel), dither.
import * as THREE from 'three';

const VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FRAG = /* glsl */`
uniform sampler2D tScene;
uniform vec2 uRes;          // drawing-buffer pixels
uniform vec2 uFocus;        // flow centre (uv)
uniform float uAspect;
uniform float uStreak;      // 0..1 speed streak intensity
uniform float uBlur;        // 0..1 peripheral blur
uniform float uNear;        // near-miss burst 0..1
uniform float uTunnel;
uniform float uPhase;       // streak travel phase (integrated speed)
uniform float uBloom;       // bloom gain
uniform float uBloomThr;
uniform float uNight;
uniform float uMaxLod;
varying vec2 vUv;

float h11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

// one streak layer in polar coordinates around the flow centre (r, ang in screen-height units)
float streakLayer(float ang, float r, float N, float seed, float density, float phase, float px) {
  float a = ang * (N / 6.2831853);
  float id = floor(a);
  float fa = fract(a) - 0.5;
  float h1 = h11(id * 1.37 + seed);
  float on = step(1.0 - density, h1);
  float h2 = h11(id * 2.11 + seed * 1.9 + 7.0);
  float h3 = h11(id * 3.07 + seed * 2.3 + 13.0);
  float h4 = h11(id * 4.31 + seed * 3.1 + 21.0);
  float off = (h2 - 0.5) * 0.6;
  float dt = abs(fa - off) * r * (6.2831853 / N);           // tangential distance (height units)
  float w = px * (0.55 + 0.9 * h3) * (0.7 + 0.8 * r);      // half width: ~1–3 px
  float line = 1.0 - smoothstep(w, w + px * 1.2, dt);
  // segment travelling outward, accelerating with radius (perspective)
  float prog = fract(h4 + phase * (0.55 + 0.6 * h2));
  float head = mix(0.32, 1.55, prog * prog);
  float len = (0.16 + 0.32 * h3) * (0.6 + 0.6 * head);
  float tail = clamp((r - (head - len)) / len, 0.0, 1.0);
  float cut = 1.0 - smoothstep(head - 0.01, head + 0.01, r);
  return on * line * tail * sqrt(tail) * cut * (0.6 + 0.4 * h1);
}

void main() {
  vec2 px2 = 1.0 / uRes;
  vec2 d = vUv - uFocus;
  vec2 dA = vec2(d.x * uAspect, d.y);
  float r = length(dA);

  // ---- peripheral radial blur (centre crisp)
  float edge = smoothstep(0.42, 1.0, r) * mix(1.0, 0.5, smoothstep(0.0, -0.45, dA.y));
  float bl = uBlur * edge;
  vec3 col = texture2D(tScene, vUv).rgb;
  if (bl > 0.002) {
    float lod = min(uMaxLod, 0.5 + bl * 1.6);
    vec3 acc = col;
    float wsum = 1.0;
    float jitter = h12(gl_FragCoord.xy) * 0.5 + 0.5;
    for (int i = 1; i <= TAPS; i++) {
      float t = (float(i) - 1.0 + jitter) / float(TAPS);
      vec2 uv = vUv - d * (bl * 0.032 * t);
      float wt = 1.0 - t * 0.5;
      acc += textureLod(tScene, uv, lod).rgb * wt;
      wsum += wt;
    }
    col = acc / wsum;
  }

  // ---- cheap bloom from the mip chain
  #ifdef BLOOM
  if (uBloom > 0.0) {
    vec3 b = textureLod(tScene, vUv, 3.0).rgb * 0.45
           + textureLod(tScene, vUv, 4.5).rgb * 0.35
           + textureLod(tScene, vUv, 6.0).rgb * 0.20;
    b = max(b - vec3(uBloomThr), vec3(0.0));
    col += b * uBloom;
  }
  #endif

  // ---- tone mapping + output colour space (three chunks; renderer.toneMapping / outputColorSpace)
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  vec3 c = clamp(gl_FragColor.rgb, 0.0, 1.0);

  // ---- grade (display space): gentle S-curve, warm balance, a touch more saturation
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.14);
  c *= vec3(1.025, 1.0, 0.955);
  c += vec3(0.014, 0.008, 0.0) * (1.0 - c);
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, 1.07);

  // ---- speed streaks at the edges
  float st = uStreak + uNear * 0.7;
  if (st > 0.003) {
    float ang = atan(dA.y, dA.x);
    float px = px2.y;
    float mask = smoothstep(0.40, 0.88, r) * mix(1.0, 0.45, smoothstep(0.0, -0.45, dA.y));
    float dens = clamp(0.18 + 0.32 * uStreak + 0.35 * uNear, 0.0, 0.85);
    float s = streakLayer(ang, r, 110.0, 3.7, dens, uPhase, px)
            + streakLayer(ang + 0.013, r, 63.0, 11.3, dens * 0.8, uPhase * 0.83 + 0.37, px) * 0.8;
    float a = clamp(s * mask * min(st, 1.25) * mix(0.95, 0.6, uNight), 0.0, 0.85);
    c = mix(c, vec3(1.0, 0.985, 0.955), a);
  }

  // ---- vignette (+ tunnel + a little with speed)
  vec2 vq = vec2((vUv.x - 0.5) * uAspect, vUv.y - 0.5);
  float vr = length(vq) / (0.5 * length(vec2(uAspect, 1.0)));
  float vig = smoothstep(0.42, 1.08, vr);
  c *= 1.0 - vig * (0.24 + 0.22 * uTunnel + 0.10 * uStreak);

  // dither (8-bit canvas)
  c += (h12(gl_FragCoord.xy + 17.0) - 0.5) * (1.5 / 255.0);
  gl_FragColor = vec4(c, 1.0);
}
`;

const _size = new THREE.Vector2();
const _v = new THREE.Vector3();
const _fwd = new THREE.Vector3();

export class Post {
  constructor(renderer, settings) {
    this.renderer = renderer;
    this.settings = settings;
    const q = settings && typeof settings.q === 'function' ? (a, b, c) => settings.q(a, b, c) : (a, b) => b;
    this.quality = q('low', 'medium', 'high');
    this.enabled = this.quality !== 'low';
    this.phase = 0;
    this.lastMs = 0;
    this._near = 0;
    this._streak = 0;
    this.width = 0; this.height = 0;
    this.timer = null;

    const taps = q(4, 5, 8);
    const bloom = q(false, true, true);
    this.rt = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      colorSpace: THREE.LinearSRGBColorSpace,
      samples: q(0, 4, 4),
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.rt.texture.name = 'post.scene';

    this.uniforms = {
      tScene: { value: this.rt.texture },
      uRes: { value: new THREE.Vector2(4, 4) },
      uFocus: { value: new THREE.Vector2(0.5, 0.5) },
      uAspect: { value: 1 },
      uStreak: { value: 0 },
      uBlur: { value: 0 },
      uNear: { value: 0 },
      uTunnel: { value: 0 },
      uPhase: { value: 0 },
      uBloom: { value: 0 },
      uBloomThr: { value: 0.9 },
      uNight: { value: 0 },
      uMaxLod: { value: 4 },
    };
    this.material = new THREE.ShaderMaterial({
      name: 'PostFinal',
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      defines: Object.assign({ TAPS: taps }, bloom ? { BLOOM: 1 } : {}),
      depthTest: false,
      depthWrite: false,
      toneMapped: true,
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    this.quad = new THREE.Mesh(g, this.material);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  /** w, h = CSS size, pr = pixel ratio (the RT follows the drawing buffer, so this is optional). */
  setSize(w, h, pr = 1) { this._resize(Math.max(1, Math.round(w * pr)), Math.max(1, Math.round(h * pr))); }

  _resize(w, h) {
    if (w === this.width && h === this.height) return;
    this.width = w; this.height = h;
    this.rt.setSize(w, h);
    this.uniforms.uRes.value.set(w, h);
    this.uniforms.uMaxLod.value = Math.max(0, Math.floor(Math.log2(Math.max(w, h))) - 1);
  }

  /** Pre-compile the scene's materials for the post render target (avoids first-frame hitches). */
  compile(scene, camera) {
    const r = this.renderer;
    const prev = r.getRenderTarget();
    if (this.enabled) { r.setRenderTarget(this.rt); try { r.compile(scene, camera); } finally { r.setRenderTarget(prev); } }
    try { r.compile(this.quadScene, this.quadCam); } catch { /* ignore */ }
  }

  render(scene, camera, dt = 1 / 60, params = {}) {
    const r = this.renderer;
    if (!this.enabled) { r.setRenderTarget(null); r.render(scene, camera); return; }
    r.getDrawingBufferSize(_size);
    this._resize(_size.x, _size.y);

    const speed = Math.max(0, params.speed || 0);
    const kmh = speed * 3.6;
    const U = this.uniforms;
    // streak intensity: fade in from ~180 km/h, full toward 450 (smoothed so it never pops)
    const sTarget = Math.min(1, Math.max(0, (kmh - 180) / 270));
    const sCurve = sTarget * sTarget * (3 - 2 * sTarget);
    this._streak += (sCurve - this._streak) * (1 - Math.exp(-4 * dt));
    // near-miss impulse: fast attack, smooth release
    const nm = Math.max(0, Math.min(1, params.nearMiss || 0));
    this._near = nm > this._near ? this._near + (nm - this._near) * (1 - Math.exp(-25 * dt)) : this._near + (nm - this._near) * (1 - Math.exp(-6 * dt));
    this.phase += dt * (0.25 + speed / 70);
    if (this.phase > 1000) this.phase -= 1000;

    U.uStreak.value = this._streak;
    U.uNear.value = this._near;
    U.uBlur.value = Math.min(1, Math.max(0, (kmh - 120) / 330)) * 0.9 + this._near * 0.25;
    U.uTunnel.value = Math.max(0, Math.min(1, params.tunnel || 0));
    U.uPhase.value = this.phase;
    U.uNight.value = params.isNight ? 1 : 0;
    U.uBloom.value = params.isNight ? 0.55 : 0; // day: skip the bloom taps
    U.uBloomThr.value = params.isNight ? 0.55 : 1.4;
    U.uAspect.value = _size.x / _size.y;

    // flow centre = projection of the travel direction (falls back to the view centre)
    let fx = 0.5, fy = 0.5;
    const vel = params.velocity;
    if (vel && vel.lengthSq() > 4) {
      camera.getWorldDirection(_fwd);
      _v.copy(vel).normalize();
      if (_v.dot(_fwd) > 0.3) {
        _v.multiplyScalar(100).add(camera.position).project(camera);
        fx = 0.5 + 0.5 * Math.max(-0.6, Math.min(0.6, _v.x));
        fy = 0.5 + 0.5 * Math.max(-0.6, Math.min(0.6, _v.y));
      }
    }
    const f = U.uFocus.value;
    const kf = 1 - Math.exp(-8 * dt);
    f.x += (fx - f.x) * kf;
    f.y += (fy - f.y) * kf;

    const t0 = performance.now();
    const prev = r.getRenderTarget();
    const tm = this.timer; // optional GPU timer hook (tools/feellab)
    r.setRenderTarget(this.rt);
    if (tm) tm.begin('post.scene');
    r.render(scene, camera);
    if (tm) { tm.end(); tm.begin('post.final'); }
    r.setRenderTarget(null);
    r.render(this.quadScene, this.quadCam);
    if (tm) tm.end();
    if (prev) r.setRenderTarget(prev);
    this.lastMs = performance.now() - t0;
  }

  dispose() {
    this.rt.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
  }
}
