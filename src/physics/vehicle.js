// STUB – replaced by agent A
import * as THREE from 'three';
import { wheelAnchors } from '../data/cars.js';
export class Vehicle {
  constructor(spec, world) {
    this.spec = spec; this.world = world;
    this.position = new THREE.Vector3(); this.quaternion = new THREE.Quaternion();
    this.velocity = new THREE.Vector3(); this.angularVelocity = new THREE.Vector3();
    this.speed = 0; this.rpm = spec.engine.idleRpm; this.gear = 1; this.throttle = 0; this.brake = 0; this.steerAngle = 0;
    this.autoShift = true; this.impact = { strength: 0, time: -1 };
    this.wheels = wheelAnchors(spec).map((a) => ({ anchor: a, offset: 0, contact: true, contactPoint: new THREE.Vector3(),
      contactNormal: new THREE.Vector3(0, 1, 0), spinAngle: 0, angularVelocity: 0, steer: 0, load: 0, slipRatio: 0, slipAngle: 0, skid: 0, surface: 'asphalt' }));
  }
  reset(p, heading) { this.position.copy(p); this.position.y += this.spec.dims.cgHeight; this.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading); }
  step() {}
}
