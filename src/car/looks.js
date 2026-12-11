// Visual tuning options (garage "Vzhled" tab) – see CONTRACTS.md. Czech names for the UI.
export const RIM_STYLES = [
  { id: 0, name: 'Pět paprsků' },
  { id: 1, name: 'Křížový výplet' },
  { id: 2, name: 'Hluboká miska' },
  { id: 3, name: 'Turbína' },
  { id: 4, name: 'Vícepaprsek' },
  { id: 5, name: 'Rallye šestka' },
  { id: 6, name: 'Ocelový disk' },
];

export const SPOILERS = [
  { id: 'none', name: 'Žádný' },
  { id: 'lip', name: 'Odtrhová hrana' },
  { id: 'duck', name: 'Kachní ocas' },
  { id: 'wing', name: 'Křídlo' },
  { id: 'gt', name: 'GT křídlo' },
];

export const LOOK_LIMITS = { rideHeight: [-0.06, 0.04], camber: [0, 8], tint: [0, 1] };

/** Suggested rim colours for the garage colour row. */
export const RIM_COLORS = ['#c9ccd1', '#2a2d31', '#e8e8ea', '#b8862b', '#d01c28', '#f2f2f2', '#3a86ff', '#7e8a96'];

/** Default rim colour per body style (used when a tune has no rimColor). */
export const DEFAULT_RIM_COLOR = { hatch: '#c9ccd1', coupe: '#2a2d31', muscle: '#e2e4e8', rally: '#f2f2f2', jdm: '#b8862b', super: '#1d1f22' };

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const HEX = /^#[0-9a-f]{6}$/i;

/** Fill in / sanitise the looks part of a tune (accepts a bare paint string for old callers). */
export function normalizeLooks(spec, tune) {
  const t = typeof tune === 'string' ? { paint: tune } : (tune || {});
  const paint = HEX.test(t.paint || '') ? t.paint : spec.paints[0];
  const rimColor = HEX.test(t.rimColor || '') ? t.rimColor : (DEFAULT_RIM_COLOR[spec.style] || '#c9ccd1');
  const n = RIM_STYLES.length;
  const rimStyle = Number.isFinite(+t.rimStyle) ? ((Math.round(+t.rimStyle) % n) + n) % n : 0;
  const spoiler = SPOILERS.some((s) => s.id === t.spoiler) ? t.spoiler : 'none';
  const tint = clamp(Number.isFinite(+t.tint) ? +t.tint : 0.5, 0, 1);
  const rideHeight = clamp(Number.isFinite(+t.rideHeight) ? +t.rideHeight : 0, ...LOOK_LIMITS.rideHeight);
  const camber = clamp(Number.isFinite(+t.camber) ? +t.camber : 0, ...LOOK_LIMITS.camber);
  return { paint, rimColor, rimStyle, spoiler, tint, rideHeight, camber };
}
