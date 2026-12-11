import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

// Low-poly garage/showroom scene used behind the menus and the garage screen.
export class Showroom {
  constructor(renderer, settings) {
    const scene = (this.scene = new THREE.Scene());
    scene.background = new THREE.Color('#f1dfc2');
    scene.fog = new THREE.Fog('#f1dfc2', 18, 60);

    const pmrem = new THREE.PMREMGenerator(renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = this.envRT.texture;
    scene.environmentIntensity = 0.7;
    pmrem.dispose();

    scene.add(new THREE.HemisphereLight('#fff4e0', '#8a7bb0', 1.6));
    const key = new THREE.DirectionalLight('#fff1d6', 2.4);
    key.position.set(5, 9, 4);
    key.castShadow = true;
    key.shadow.mapSize.set(settings.q(512, 1024, 2048), settings.q(512, 1024, 2048));
    const sc = key.shadow.camera;
    sc.left = sc.bottom = -5; sc.right = sc.top = 5; sc.near = 1; sc.far = 25;
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.02;
    scene.add(key);
    const rim = new THREE.DirectionalLight('#ffd0a8', 0.9);
    rim.position.set(-6, 4, -6);
    scene.add(rim);

    const flat = (color) => new THREE.MeshLambertMaterial({ color, flatShading: true });

    // turntable: faceted octagon disc with a chamfer ring
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 3.75, 0.16, 12), flat('#3b3559'));
    disc.position.y = -0.08;
    disc.receiveShadow = true;
    scene.add(disc);
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(3.95, 4.05, 0.08, 12), flat('#ffc93c'));
    ring.position.y = -0.1;
    scene.add(ring);

    // floor: big faceted plane with a subtle tile pattern via vertex colours
    const floorGeo = new THREE.CircleGeometry(40, 24).toNonIndexed();
    floorGeo.rotateX(-Math.PI / 2);
    const col = new Float32Array(floorGeo.attributes.position.count * 3);
    const a = new THREE.Color('#e7cfa9'), b = new THREE.Color('#dfc59d');
    for (let i = 0; i < col.length; i += 9) {
      const c = (i / 9) % 2 ? a : b;
      for (let k = 0; k < 9; k += 3) { col[i + k] = c.r; col[i + k + 1] = c.g; col[i + k + 2] = c.b; }
    }
    floorGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const floor = new THREE.Mesh(floorGeo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    floor.position.y = -0.2;
    floor.receiveShadow = true;
    scene.add(floor);

    // back wall: angled panels like a studio cyclorama, plus a few chunky props
    const wallMat = flat('#f6e7cf');
    for (let i = 0; i < 9; i++) {
      const ang = -Math.PI * 0.62 + (i / 8) * Math.PI * 0.9;
      const p = new THREE.Mesh(new THREE.BoxGeometry(6.4, 7, 0.3), wallMat);
      p.position.set(Math.sin(ang) * 14, 3.3, -Math.cos(ang) * 14);
      p.lookAt(0, 3.3, 0);
      scene.add(p);
    }
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(60, 0.35, 0.2), flat('#ff5d5d'));
    stripe.position.set(0, 1.4, -13.6);
    scene.add(stripe);
    const boxes = [['#2fa8d8', -7, -9, 1.2], ['#ffc93c', -8.4, -7.6, 0.8], ['#4ecdc4', 8, -9, 1.0], ['#7a3dff', 9.3, -7.8, 0.6]];
    for (const [c, x, z, s] of boxes) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), flat(c));
      m.position.set(x, s / 2 - 0.2, z);
      m.rotation.y = x * 0.37;
      m.castShadow = true;
      scene.add(m);
    }
    // tyre stack prop (faceted)
    const tyreGeo = new THREE.TorusGeometry(0.42, 0.16, 6, 10);
    const tyreMat = flat('#2a2833');
    for (let i = 0; i < 4; i++) {
      const t = new THREE.Mesh(tyreGeo, tyreMat);
      t.rotation.x = Math.PI / 2;
      t.position.set(-6.2, -0.04 + i * 0.32, -5.4);
      t.castShadow = true;
      scene.add(t);
    }

    this.groundHeight = 0;
  }

  // PhysicsWorld ground provider: flat turntable at y = 0
  sample(x, z, out) {
    out.height = 0;
    out.normal.set(0, 1, 0);
    out.surface = 'concrete';
    out.grip = 1;
    out.rolling = 0.015;
    return out;
  }

  collide() { return null; }

  get spawn() { return { position: new THREE.Vector3(0, 0, 0), heading: -Math.PI * 0.18 }; }
}
