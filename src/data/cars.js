import * as THREE from 'three';

// Car roster. Lead owns ids/names/dims/paints/style; agent A owns and tunes the physics fields.
// All names are original.
// v3 physics tuning (PHYS) for a 400 km/h highway game: arcade power (300-760 kW stock) with arcade drag (cd chosen
// so the stock car is drag-limited at its target top speed with the top gear just under the limiter; the fully tuned
// car – stage 3 = +45 % torque – tops out near the limiter), 6-7 close top gears, tires.longitudinal > lateral as a
// launch/braking assist. Garage carStats() stays within ~2 % of the measured numbers (tools/simtest.mjs).
export const CARS = [
  {
    id: 'kite', sound: 'i4turbo', name: 'Kite GTi', tagline: 'Lehký hot-hatch. Přední náhon, hravý na brzdách.',
    drive: 'FWD', style: 'hatch',
    paints: ['#e63946', '#f1f1f1', '#1d3557', '#2a9d8f', '#f4a261', '#111111'],
    mass: 1180, inertiaScale: 1.0,
    dims: { length: 4.05, width: 1.79, height: 1.44, wheelbase: 2.58, trackFront: 1.54, trackRear: 1.52,
            wheelRadius: 0.315, wheelWidth: 0.225, cgHeight: 0.52, frontWeight: 0.61, groundClearance: 0.13 },
    engine: { idleRpm: 900, redline: 6900, maxRpm: 7200,
              torqueCurve: [[800, 252], [2000, 386], [3500, 489], [5000, 507], [6000, 476], [7000, 404], [7400, 306]],
              inertia: 0.16, engineBrake: 0.12, launchSlip: 1.3 },
    gearbox: { ratios: [-3.3, 2.529, 1.802, 1.311, 0.979, 0.757, 0.629], final: 4.05, shiftTime: 0.16, auto: true },
    suspension: { restLength: 0.34, travel: 0.17, stiffness: [42000, 36000], damping: [3800, 3300], antiRoll: [14000, 9000] },
    tires: { grip: 1.05, peakSlipAngle: 0.14, peakSlipRatio: 0.11, longitudinal: 1.27, slide: 0.8, falloff: 1.3, loadSensitivity: 0.12, offroad: 0 },
    aero: { cd: 0.315, frontalArea: 2.15, downforce: 0.5 },
    brakes: { maxTorque: 2600, bias: 0.66, handbrakeTorque: 2400 },
    steering: { maxAngle: 0.58, highSpeedFactor: 0.35 },
  },
  {
    id: 'vanta', sound: 'i6turbo', name: 'Vanta RS', tagline: 'Kupé se zadním náhonem. Přesné, rychlé, nebezpečné.',
    drive: 'RWD', style: 'coupe',
    paints: ['#101418', '#c1121f', '#e9ecef', '#3a86ff', '#ffbe0b', '#7b2cbf'],
    mass: 1390, inertiaScale: 1.0,
    dims: { length: 4.45, width: 1.9, height: 1.27, wheelbase: 2.62, trackFront: 1.6, trackRear: 1.62,
            wheelRadius: 0.335, wheelWidth: 0.265, cgHeight: 0.46, frontWeight: 0.49, groundClearance: 0.11 },
    engine: { idleRpm: 950, redline: 7800, maxRpm: 8100,
              torqueCurve: [[900, 402], [2500, 626], [4000, 738], [5500, 782], [6800, 730], [7800, 611], [8200, 477]],
              inertia: 0.2, engineBrake: 0.14, launchSlip: 1.4 },
    gearbox: { ratios: [-3.1, 3.025, 2.219, 1.657, 1.264, 0.99, 0.803, 0.696], final: 3.7, shiftTime: 0.12, auto: true },
    suspension: { restLength: 0.32, travel: 0.14, stiffness: [62000, 66000], damping: [5200, 5600], antiRoll: [22000, 16000] },
    tires: { grip: 1.25, peakSlipAngle: 0.12, peakSlipRatio: 0.1, longitudinal: 1.2, slide: 0.76, falloff: 1.5, loadSensitivity: 0.1, offroad: 0 },
    aero: { cd: 0.336, frontalArea: 2.0, downforce: 0.9, balance: 0.45 },
    brakes: { maxTorque: 3600, bias: 0.63, handbrakeTorque: 2600 },
    steering: { maxAngle: 0.55, highSpeedFactor: 0.4 },
  },
  {
    id: 'brute', sound: 'v8', name: 'Brute 455', tagline: 'Muscle car. Hodně kouře, málo rozumu.',
    drive: 'RWD', style: 'muscle',
    paints: ['#ff7b00', '#0b132b', '#2d6a4f', '#f8f9fa', '#9d0208', '#ffd60a'],
    mass: 1650, inertiaScale: 1.05,
    dims: { length: 4.85, width: 1.93, height: 1.36, wheelbase: 2.85, trackFront: 1.6, trackRear: 1.6,
            wheelRadius: 0.345, wheelWidth: 0.255, cgHeight: 0.55, frontWeight: 0.55, groundClearance: 0.14 },
    engine: { idleRpm: 750, redline: 6000, maxRpm: 6300,
              torqueCurve: [[700, 724], [1800, 1033], [3000, 1188], [4200, 1205], [5200, 1102], [6000, 895], [6400, 724]],
              inertia: 0.3, engineBrake: 0.18, launchSlip: 1.5 },
    gearbox: { ratios: [-2.9, 2.748, 1.91, 1.358, 0.992, 0.753, 0.617], final: 3.55, shiftTime: 0.2, auto: true },
    suspension: { restLength: 0.36, travel: 0.19, stiffness: [35000, 33000], damping: [3400, 3200], antiRoll: [13000, 5000] },
    tires: { grip: 1.1, peakSlipAngle: 0.15, peakSlipRatio: 0.12, longitudinal: 1.38, slide: 0.86, falloff: 1.0, loadSensitivity: 0.12, offroad: 0 },
    aero: { cd: 0.398, frontalArea: 2.3, downforce: 0.45 },
    brakes: { maxTorque: 3600, bias: 0.64, handbrakeTorque: 2800 },
    steering: { maxAngle: 0.54, highSpeedFactor: 0.3 },
  },
  {
    id: 'dune', sound: 'i4rally', name: 'Dune R4', tagline: 'Rallye 4x4. Drží všude, létá přes horizonty.',
    drive: 'AWD', style: 'rally',
    paints: ['#fefae0', '#0077b6', '#d00000', '#2b2d42', '#80b918', '#fb8500'],
    mass: 1300, inertiaScale: 0.95,
    dims: { length: 4.1, width: 1.82, height: 1.48, wheelbase: 2.56, trackFront: 1.56, trackRear: 1.56,
            wheelRadius: 0.33, wheelWidth: 0.22, cgHeight: 0.56, frontWeight: 0.57, groundClearance: 0.19 },
    engine: { idleRpm: 1000, redline: 7200, maxRpm: 7500,
              torqueCurve: [[900, 293], [2500, 501], [3500, 572], [5000, 561], [6200, 508], [7200, 429], [7600, 336]],
              inertia: 0.17, engineBrake: 0.13, launchSlip: 2 },
    gearbox: { ratios: [-3.4, 2.962, 2.056, 1.459, 1.065, 0.807, 0.661], final: 4.2, shiftTime: 0.1, auto: true },
    suspension: { restLength: 0.4, travel: 0.24, stiffness: [36000, 34000], damping: [3400, 3200], antiRoll: [10000, 9000] },
    tires: { grip: 1.08, peakSlipAngle: 0.15, peakSlipRatio: 0.12, longitudinal: 1.0, slide: 0.84, falloff: 1.0, loadSensitivity: 0.12, offroad: 0.5 },
    aero: { cd: 0.338, frontalArea: 2.2, downforce: 0.5 },
    brakes: { maxTorque: 3300, bias: 0.6, handbrakeTorque: 3200 },
    steering: { maxAngle: 0.6, highSpeedFactor: 0.32 },
  },
  {
    id: 'kaze', sound: 'rotary', name: 'Kaze R', tagline: 'Lehké japonské kupé s vysokými otáčkami. Král nočních dálnic.',
    drive: 'RWD', style: 'jdm',
    paints: ['#f5f5f0', '#ffd400', '#0a0a0a', '#c8102e', '#3d7dca', '#9ad14b'],
    mass: 1280, inertiaScale: 0.95,
    dims: { length: 4.3, width: 1.76, height: 1.23, wheelbase: 2.45, trackFront: 1.5, trackRear: 1.5,
            wheelRadius: 0.32, wheelWidth: 0.235, cgHeight: 0.45, frontWeight: 0.5, groundClearance: 0.11 },
    engine: { idleRpm: 1000, redline: 9000, maxRpm: 9200,
              torqueCurve: [[1000, 340], [3000, 511], [5000, 639], [6500, 664], [7800, 649], [8500, 607], [9000, 542], [9400, 404]],
              inertia: 0.14, engineBrake: 0.11, launchSlip: 1.35 },
    gearbox: { ratios: [-3.2, 3.115, 2.258, 1.668, 1.26, 0.978, 0.785, 0.662], final: 4.1, shiftTime: 0.12, auto: true },
    suspension: { restLength: 0.32, travel: 0.14, stiffness: [52000, 50000], damping: [4600, 4400], antiRoll: [18000, 12000] },
    tires: { grip: 1.15, peakSlipAngle: 0.13, peakSlipRatio: 0.1, longitudinal: 1.25, slide: 0.78, falloff: 1.4, loadSensitivity: 0.11, offroad: 0 },
    aero: { cd: 0.39, frontalArea: 1.95, downforce: 0.8, balance: 0.45 },
    brakes: { maxTorque: 3200, bias: 0.64, handbrakeTorque: 2600 },
    steering: { maxAngle: 0.56, highSpeedFactor: 0.38 },
  },
  {
    id: 'aurora', sound: 'v10', name: 'Aurora V10', tagline: 'Supersport s motorem uprostřed. Přes 400 km/h a pořád zrychluje.',
    drive: 'AWD', style: 'super',
    paints: ['#7ed321', '#ff6a00', '#111418', '#e8e8e8', '#0057ff', '#ff2d55'],
    mass: 1520, inertiaScale: 1.0,
    dims: { length: 4.55, width: 2.0, height: 1.17, wheelbase: 2.65, trackFront: 1.68, trackRear: 1.66,
            wheelRadius: 0.35, wheelWidth: 0.29, cgHeight: 0.42, frontWeight: 0.42, groundClearance: 0.1 },
    engine: { idleRpm: 1000, redline: 8500, maxRpm: 8800,
              torqueCurve: [[1000, 569], [3000, 827], [5000, 965], [6500, 982], [7800, 930], [8500, 827], [8900, 655]],
              inertia: 0.18, engineBrake: 0.13, launchSlip: 1.3 },
    gearbox: { ratios: [-3, 2.967, 2.202, 1.662, 1.281, 1.013, 0.828, 0.721], final: 3.6, shiftTime: 0.08, auto: true },
    suspension: { restLength: 0.3, travel: 0.12, stiffness: [70000, 76000], damping: [5800, 6200], antiRoll: [24000, 18000] },
    tires: { grip: 1.3, peakSlipAngle: 0.11, peakSlipRatio: 0.1, longitudinal: 1, slide: 0.76, falloff: 1.5, loadSensitivity: 0.1, offroad: 0 },
    aero: { cd: 0.345, frontalArea: 1.95, downforce: 1.2, balance: 0.42 },
    brakes: { maxTorque: 4200, bias: 0.6, handbrakeTorque: 2600 },
    steering: { maxAngle: 0.52, highSpeedFactor: 0.42 },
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
