// Persistent user settings + quality helper.
const KEY = 'dlg.settings.v2';

const DEFAULTS = {
  quality: 'medium',      // 'low' | 'medium' | 'high'
  dynamicResolution: true,
  volume: 0.8,
  muted: false,
  autoShift: true,
  showFps: false,
  timeOfDay: 'day',
  trafficDensity: 0.6,
  steerSensitivity: 1,
  lastMap: 'city',
  camera: 'cockpit',
};

function guessQuality() {
  // Small screens / low core counts → low. Apple Silicon & desktops → medium.
  const cores = navigator.hardwareConcurrency || 4;
  if (cores <= 4) return 'low';
  return 'medium';
}

export function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* ignore */ }
  const s = { ...DEFAULTS, quality: guessQuality(), ...saved };
  Object.defineProperty(s, 'q', {
    enumerable: false,
    value(low, med, high) { return s.quality === 'low' ? low : s.quality === 'high' ? high : med; },
  });
  Object.defineProperty(s, 'save', {
    enumerable: false,
    value() { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } },
  });
  return s;
}
