import * as THREE from 'three';

// Car roster. Lead owns ids/names/dims/paints/style; agent A owns and tunes the physics fields.
// All names are original.
export const CARS = [
  {
    id: 'kite', name: 'Kite GTi', tagline: 'Lehký hot-hatch. Přední náhon, hravý na brzdách.',
    drive: 'FWD', style: 'hatch',
    paints: ['#e63946', '#f1f1f1', '#1d3557', '#2a9d8f', '#f4a261', '#111111'],
    mass: 1180, inertiaScale: 1.0,
    dims: { length: 4.05, width: 1.79, height: 1.44, wheelbase: 2.58, trackFront: 1.54, trackRear: 1.52,
            wheelRadius: 0.315, wheelWidth: 0.225, cgHeight: 0.52, frontWeight: 0.61, groundClearance: 0.13 },
    engine: { idleRpm: 900, redline: 6900, maxRpm: 7200,
              torqueCurve: [[800, 150], [2000, 230], [3500, 290], [5000, 300], [6000, 280], [7000, 235], [7400, 180]],
              inertia: 0.16, engineBrake: 0.12 },
    gearbox: { ratios: [-3.3, 3.45, 2.12, 1.48, 1.14, 0.92, 0.77], final: 4.05, shiftTime: 0.16, auto: true },
    suspension: { restLength: 0.34, travel: 0.17, stiffness: [42000, 36000], damping: [3800, 3300], antiRoll: [14000, 9000] },
    tires: { grip: 1.05, peakSlipAngle: 0.14, peakSlipRatio: 0.11 },
    aero: { cd: 0.33, frontalArea: 2.15, downforce: 0.25 },
    brakes: { maxTorque: 2600, bias: 0.66, handbrakeTorque: 2400 },
    steering: { maxAngle: 0.58, highSpeedFactor: 0.35 },
  },
  {
    id: 'vanta', name: 'Vanta RS', tagline: 'Kupé se zadním náhonem. Přesné, rychlé, nebezpečné.',
    drive: 'RWD', style: 'coupe',
    paints: ['#101418', '#c1121f', '#e9ecef', '#3a86ff', '#ffbe0b', '#7b2cbf'],
    mass: 1420, inertiaScale: 1.0,
    dims: { length: 4.45, width: 1.9, height: 1.27, wheelbase: 2.62, trackFront: 1.6, trackRear: 1.62,
            wheelRadius: 0.335, wheelWidth: 0.265, cgHeight: 0.46, frontWeight: 0.49, groundClearance: 0.11 },
    engine: { idleRpm: 950, redline: 7800, maxRpm: 8100,
              torqueCurve: [[900, 260], [2500, 400], [4000, 470], [5500, 500], [6800, 470], [7800, 410], [8200, 330]],
              inertia: 0.2, engineBrake: 0.14 },
    gearbox: { ratios: [-3.1, 3.2, 2.15, 1.6, 1.25, 1.0, 0.84], final: 3.7, shiftTime: 0.12, auto: true },
    suspension: { restLength: 0.32, travel: 0.14, stiffness: [62000, 66000], damping: [5200, 5600], antiRoll: [22000, 16000] },
    tires: { grip: 1.18, peakSlipAngle: 0.12, peakSlipRatio: 0.1 },
    aero: { cd: 0.31, frontalArea: 2.0, downforce: 0.9 },
    brakes: { maxTorque: 3600, bias: 0.63, handbrakeTorque: 2600 },
    steering: { maxAngle: 0.55, highSpeedFactor: 0.4 },
  },
  {
    id: 'brute', name: 'Brute 455', tagline: 'Muscle car. Hodně kouře, málo rozumu.',
    drive: 'RWD', style: 'muscle',
    paints: ['#ff7b00', '#0b132b', '#2d6a4f', '#f8f9fa', '#9d0208', '#ffd60a'],
    mass: 1650, inertiaScale: 1.05,
    dims: { length: 4.85, width: 1.93, height: 1.36, wheelbase: 2.85, trackFront: 1.6, trackRear: 1.6,
            wheelRadius: 0.345, wheelWidth: 0.255, cgHeight: 0.55, frontWeight: 0.55, groundClearance: 0.14 },
    engine: { idleRpm: 750, redline: 6000, maxRpm: 6300,
              torqueCurve: [[700, 380], [1800, 560], [3000, 640], [4200, 650], [5200, 600], [6000, 520], [6400, 420]],
              inertia: 0.3, engineBrake: 0.18 },
    gearbox: { ratios: [-2.9, 2.95, 1.94, 1.34, 1.0, 0.8], final: 3.55, shiftTime: 0.2, auto: true },
    suspension: { restLength: 0.36, travel: 0.19, stiffness: [40000, 38000], damping: [3600, 3400], antiRoll: [16000, 6000] },
    tires: { grip: 1.0, peakSlipAngle: 0.15, peakSlipRatio: 0.12 },
    aero: { cd: 0.4, frontalArea: 2.3, downforce: 0.15 },
    brakes: { maxTorque: 3000, bias: 0.64, handbrakeTorque: 2800 },
    steering: { maxAngle: 0.54, highSpeedFactor: 0.3 },
  },
  {
    id: 'dune', name: 'Dune R4', tagline: 'Rallye 4x4. Drží všude, létá přes horizonty.',
    drive: 'AWD', style: 'rally',
    paints: ['#fefae0', '#0077b6', '#d00000', '#2b2d42', '#80b918', '#fb8500'],
    mass: 1300, inertiaScale: 0.95,
    dims: { length: 4.1, width: 1.82, height: 1.48, wheelbase: 2.56, trackFront: 1.56, trackRear: 1.56,
            wheelRadius: 0.33, wheelWidth: 0.22, cgHeight: 0.56, frontWeight: 0.57, groundClearance: 0.19 },
    engine: { idleRpm: 1000, redline: 7200, maxRpm: 7500,
              torqueCurve: [[900, 220], [2500, 380], [3500, 430], [5000, 420], [6200, 380], [7200, 320], [7600, 250]],
              inertia: 0.17, engineBrake: 0.13 },
    gearbox: { ratios: [-3.4, 3.3, 2.2, 1.65, 1.3, 1.05, 0.88], final: 4.2, shiftTime: 0.1, auto: true },
    suspension: { restLength: 0.4, travel: 0.24, stiffness: [36000, 34000], damping: [3400, 3200], antiRoll: [10000, 9000] },
    tires: { grip: 1.08, peakSlipAngle: 0.15, peakSlipRatio: 0.12 },
    aero: { cd: 0.36, frontalArea: 2.2, downforce: 0.3 },
    brakes: { maxTorque: 2900, bias: 0.6, handbrakeTorque: 3200 },
    steering: { maxAngle: 0.6, highSpeedFactor: 0.32 },
  },
];

export function getCar(id) {
  return CARS.find((c) => c.id === id) || CARS[0];
}

/** Wheel centres at rest, body space relative to CoM (forward = -Z). Order FL, FR, RL, RR. */
export function wheelAnchors(spec) {
  const d = spec.dims;
  const zf = -d.wheelbase * (1 - d.frontWeight);
  const zr = d.wheelbase * d.frontWeight;
  const y = d.wheelRadius - d.cgHeight;
  return [
    new THREE.Vector3(-d.trackFront / 2, y, zf),
    new THREE.Vector3(d.trackFront / 2, y, zf),
    new THREE.Vector3(-d.trackRear / 2, y, zr),
    new THREE.Vector3(d.trackRear / 2, y, zr),
  ];
}
