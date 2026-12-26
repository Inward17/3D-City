/**
 * Map styles from OpenFreeMap: OpenStreetMap data, no key, no request limit, and
 * free for commercial use. The map used to come from CARTO, whose basemap terms
 * have asked for an API key since September 2026.
 *
 * `streets` shows buildings, parks and water in full colour, which is what
 * helps somebody recognise a site. MapLibre adds the credit OpenFreeMap needs.
 */
export const BASEMAP = {
  streets: 'https://tiles.openfreemap.org/styles/liberty',
  dark: 'https://tiles.openfreemap.org/styles/dark'
} as const;
