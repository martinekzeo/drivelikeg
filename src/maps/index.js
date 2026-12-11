// Map registry (contract: CONTRACTS.md → Maps). Each map module is loaded on demand.
export const MAPS = [
  {
    id: 'city',
    name: 'Neonový okruh',
    description: 'Noční městský okruh na pilířích: 11 km, tunel pod Hradním vrchem, most přes přístav a mimoúrovňová křižovatka se Spojkou.',
    timeOfDay: 'night',
    thumbColor: '#7a3dff',
  },
  {
    id: 'coast',
    name: 'Pobřežní dálnice',
    description: 'Denní dálnice podél moře: 13 km, dlouhé mosty přes záliv, tunel horou, lesy, útesy a větrníky.',
    timeOfDay: 'day',
    thumbColor: '#2fa8d8',
  },
];

/**
 * Build a map into `scene`. Returns the map object (see CONTRACTS.md). Call map.dispose() before
 * switching maps.
 */
export async function createMap(id, scene, renderer, settings) {
  switch (id) {
    case 'coast': {
      const { createCoast } = await import('./coast.js');
      return createCoast(scene, renderer, settings);
    }
    case 'city':
    default: {
      const { createCity } = await import('./city.js');
      return createCity(scene, renderer, settings);
    }
  }
}
