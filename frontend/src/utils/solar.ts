/**
 * Where the sun actually is.
 *
 * The scene used to swing a light along a fixed east-west arc — `[cos, sin,
 * 120]` — which put the sun in the same place on every day of the year at every
 * point on Earth. Noon was always directly overhead, the day was always twelve
 * hours, and the shadows were therefore decorative.
 *
 * Overshadowing is a real planning constraint, and the project already stores
 * the site's latitude and longitude without using them. With a genuine solar
 * position the shadows in the view are the ones the building will actually cast,
 * and the worst case — midwinter, when the sun is lowest and shadows longest —
 * can be checked directly.
 *
 * Scene convention: +X is east, -Z is north, +Y is up.
 */

/** Tilt of Earth's axis, degrees. */
export const AXIAL_TILT = 23.44;

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
const toDegrees = (radians: number) => (radians * 180) / Math.PI;

/** Days from the start of the year, 1-366. */
export function dayOfYear(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  return Math.floor((date.getTime() - start) / 86400000);
}

/**
 * Solar declination: how far north or south of the equator the sun is overhead.
 *
 * Zero at the equinoxes, ±23.44° at the solstices. This single number is what
 * makes a winter shadow study different from a summer one.
 */
export function declination(day: number): number {
  return toDegrees(
    Math.asin(
      Math.sin(toRadians(AXIAL_TILT)) *
      Math.sin(toRadians((360 / 365) * (day - 81)))
    )
  );
}

export interface SunPosition {
  /** Degrees above the horizon; negative means the sun has set. */
  elevation: number;
  /** Degrees clockwise from north: 90 is due east, 180 due south. */
  azimuth: number;
  /** Unit vector towards the sun in scene space. */
  direction: [number, number, number];
  /** False when the sun is below the horizon. */
  isUp: boolean;
}

/**
 * Sun position for a latitude, day and local solar hour. For the hour on a
 * clock, ask `sunAt`.
 *
 * @param latitude degrees north, negative for the southern hemisphere
 * @param hour local solar time, 0-24
 */
export function sunPosition(latitude: number, day: number, hour: number): SunPosition {
  const lat = toRadians(latitude);
  const dec = toRadians(declination(day));

  // 15 degrees per hour, zero at solar noon.
  const hourAngle = toRadians(15 * (hour - 12));

  const sinElevation =
    Math.sin(lat) * Math.sin(dec) +
    Math.cos(lat) * Math.cos(dec) * Math.cos(hourAngle);
  const elevation = Math.asin(Math.min(1, Math.max(-1, sinElevation)));

  /*
    Azimuth from the two-argument form rather than acos, which loses the sign
    and would mirror the afternoon sun back into the morning — the whole point
    of a shadow study being to tell the two apart.
  */
  const azimuth = Math.atan2(
    Math.sin(hourAngle),
    Math.cos(hourAngle) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat)
  );

  // atan2 above measures from south; convert to the usual bearing from north.
  const bearing = (toDegrees(azimuth) + 180) % 360;
  const bearingRad = toRadians(bearing);

  const horizontal = Math.cos(elevation);

  return {
    elevation: toDegrees(elevation),
    azimuth: bearing,
    direction: [
      horizontal * Math.sin(bearingRad),   // east
      Math.sin(elevation),                 // up
      -horizontal * Math.cos(bearingRad)   // north is -Z
    ],
    isUp: elevation > 0
  };
}

/**
 * Hours of daylight at a latitude on a given day.
 *
 * Returns 24 inside the polar day and 0 inside the polar night, where the sun
 * never crosses the horizon and the usual formula has no solution.
 */
export function dayLength(latitude: number, day: number): number {
  const lat = toRadians(latitude);
  const dec = toRadians(declination(day));

  const cosHourAngle = -Math.tan(lat) * Math.tan(dec);
  if (cosHourAngle <= -1) return 24;
  if (cosHourAngle >= 1) return 0;

  return (2 * toDegrees(Math.acos(cosHourAngle))) / 15;
}

/**
 * Places whose clocks are far from what their longitude says, as
 * [south, west, north, east, hours ahead of UTC]. The first that fits wins.
 *
 * Standard time only: summer time changes by decree, and the date here is a
 * season rather than a day of a particular year.
 */
const CLOCKS: Array<[number, number, number, number, number]> = [
  // Small places inside a neighbour's box further down.
  [23.6, 91.22, 24.3, 92.3, 5.5],        // Tripura
  [23.1, 91.5, 23.6, 92.3, 5.5],
  [26.7, 88.9, 28.3, 91.6, 6],           // Bhutan
  [41.5, 41.5, 42.7, 46.6, 4],           // Georgia
  [39.7, 44.1, 41.5, 46.5, 4],           // Armenia

  [49.85, -11.0, 61.0, 1.8, 0],          // Britain and Ireland
  [36.9, -9.6, 42.2, -6.9, 0],           // Portugal
  [63.0, -25.0, 67.0, -13.0, 0],         // Iceland
  [36.0, -9.3, 43.8, 3.3, 1],            // Spain
  [42.3, -5.2, 53.6, 8.2, 1],            // France and the Low Countries
  [53.6, 4.5, 62.2, 8.2, 1],             // Western Norway
  [35.8, 26.0, 42.1, 44.8, 3],           // Turkey
  [49.0, 19.0, 54.4, 23.55, 1],          // Eastern Poland
  [45.0, 20.9, 46.7, 26.0, 2],           // Western Romania
  [46.7, 22.2, 48.0, 26.0, 2],
  [34.8, 20.9, 40.0, 22.6, 2],           // Western Greece
  [59.7, 21.0, 63.5, 24.2, 2],           // Western Finland
  [51.6, 23.6, 53.95, 25.8, 3],          // Belarus
  [51.5, 25.8, 55.8, 31.8, 3],
  [59.3, 28.5, 61.0, 37.5, 3],           // North-west Russia
  [61.0, 32.0, 70.0, 37.5, 3],
  [55.8, 28.2, 59.3, 37.5, 3],
  [52.4, 31.8, 55.8, 37.5, 3],
  [51.3, 34.4, 52.4, 37.5, 3],
  [50.0, 45.0, 52.9, 51.0, 4],           // Saratov and Samara
  [52.9, 48.0, 54.7, 52.6, 4],
  [51.0, 53.5, 62.0, 66.0, 5],           // The Urals
  [53.4, 70.0, 61.0, 75.5, 6],           // Omsk
  [53.6, 75.5, 75.0, 97.0, 7],           // Novosibirsk, Krasnoyarsk
  [51.0, 79.0, 53.6, 95.0, 7],
  [42.4, 131.0, 56.0, 139.2, 10],        // Vladivostok, Khabarovsk
  [45.9, 141.6, 54.5, 145.0, 11],        // Sakhalin
  [50.8, 155.5, 62.0, 164.0, 12],        // Kamchatka

  [4.0, -18.3, 27.6, -7.4, 0],           // Senegal to Liberia
  [27.6, -18.3, 29.5, -13.3, 0],         // Canary Islands
  [27.6, -13.3, 35.93, -1.2, 1],         // Morocco
  [19.5, 11.5, 33.2, 25.0, 2],           // Libya
  [19.0, -1.2, 37.3, 11.5, 1],           // Algeria, Tunisia
  [6.2, 1.65, 12.0, 2.7, 1],             // Benin
  [11.9, 0.2, 19.0, 7.5, 1],             // Niger
  [-35.0, 11.7, -17.3, 25.3, 2],         // Namibia, Botswana, the Cape
  [5.0, 35.0, 14.8, 48.0, 3],            // Ethiopia
  [29.2, 35.6, 33.2, 37.6, 3],           // Jordan
  [33.2, 36.25, 37.0, 37.6, 3],          // Syria
  [4.0, 2.7, 13.9, 14.6, 1],             // Nigeria
  [-11.7, 33.9, 5.0, 41.9, 3],           // Kenya and Tanzania
  [-1.4, 29.6, 4.2, 35.0, 3],            // Uganda

  [26.9, 48.5, 37.6, 60.8, 3.5],         // Iran
  [32.5, 46.1, 39.3, 48.5, 3.5],         // Western Iran
  [31.0, 60.8, 38.5, 66.3, 4.5],         // Afghanistan
  [32.0, 66.3, 38.5, 69.3, 4.5],
  [37.7, 52.5, 42.8, 66.0, 5],           // Turkmenistan, western Uzbekistan
  [40.6, 49.9, 51.0, 67.5, 5],           // Western Kazakhstan
  [38.4, 46.5, 41.9, 50.6, 4],           // Azerbaijan
  [23.7, 60.8, 32.0, 69.3, 5],           // Pakistan
  [27.9, 69.3, 30.0, 72.3, 5],
  [30.0, 69.3, 37.1, 74.5, 5],
  [26.3, 80.0, 30.5, 88.1, 5.75],        // Nepal
  [20.5, 88.95, 25.15, 92.3, 6],         // Bangladesh
  [9.8, 92.8, 23.0, 98.0, 6.5],          // Myanmar
  [23.0, 95.0, 26.5, 98.5, 6.5],
  [28.3, 86.2, 37.1, 92.7, 8],           // Tibet
  [30.5, 81.2, 37.1, 86.2, 8],
  [5.8, 68.1, 35.5, 97.4, 5.5],          // India, Sri Lanka
  [1.1, 99.6, 6.8, 104.6, 8],            // Malaysia and Singapore
  [0.9, 109.6, 7.4, 119.4, 8],           // Sarawak, Brunei, Sabah
  [-6.5, 94.9, 5.6, 99.6, 7],            // Western Sumatra
  [5.6, 94.9, 6.2, 95.6, 7],
  [5.6, 97.3, 22.4, 106.9, 7],           // Thailand, Laos, northern Vietnam
  [34.5, 75.0, 40.3, 80.3, 8],           // China
  [18.0, 80.3, 53.6, 121.8, 8],
  [33.0, 124.5, 43.0, 130.0, 9],         // Korea
  [43.0, 121.8, 48.0, 131.0, 8],         // North-east China

  [18.5, -161.0, 22.5, -154.5, -10],     // Hawaii
  [54.0, -170.0, 71.5, -141.0, -9],      // Alaska
  [49.0, -114.9, 52.0, -112.4, -7],      // Alberta
  [52.0, -118.0, 60.0, -112.4, -7],
  [49.0, -110.0, 60.0, -101.4, -6],      // Saskatchewan
  [42.0, -117.0, 45.4, -112.4, -7],      // Southern Idaho
  [31.3, -114.5, 42.0, -112.4, -7],      // Western Arizona and Utah
  [36.5, -101.5, 49.0, -97.4, -6],       // The Great Plains
  [29.0, -103.0, 36.5, -97.4, -6],       // Western Texas
  [24.4, -85.1, 35.0, -82.4, -5],        // Georgia and Florida
  [35.0, -85.6, 37.8, -82.4, -5],        // Eastern Tennessee and Kentucky
  [37.8, -86.4, 46.3, -82.4, -5],        // Indiana to Michigan
  [46.3, -90.0, 57.0, -82.4, -5],        // Northern Ontario
  [14.5, -105.5, 29.0, -88.5, -6],       // Mexico
  [17.5, -71.7, 20.0, -68.3, -4],        // Dominican Republic

  [-18.0, -38.0, -2.0, -34.5, -3],       // North-east Brazil
  [-21.8, -69.5, -9.7, -57.5, -4],       // Bolivia
  [-56.0, -76.0, -49.0, -69.5, -3],      // Southern Patagonia
  [-49.0, -76.0, -18.2, -69.5, -4],      // Chile
  [-55.1, -69.5, -21.8, -53.6, -3],      // Argentina
  [-38.1, 129.0, -10.9, 141.0, 9.5],     // Central Australia
  [-47.5, 166.3, -34.0, 179.0, 12]       // New Zealand
];

/** Hours ahead of UTC the clocks are here. */
export function clockOffset(latitude: number, longitude: number): number {
  const own = CLOCKS.find(([south, west, north, east]) =>
    latitude >= south && latitude <= north && longitude >= west && longitude <= east);
  return own ? own[4] : Math.round(longitude / 15);
}

/** Minutes a sundial runs ahead of a clock on this day: the orbit is not quite round. */
function equationOfTime(day: number): number {
  const b = toRadians((360 / 365) * (day - 81));
  return 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
}

/** Hours by the sun when the clock says this. In Pune solar noon is at about 12:35. */
export function solarTime(latitude: number, longitude: number, day: number, clock: number): number {
  return clock + longitude / 15 - clockOffset(latitude, longitude) + equationOfTime(day) / 60;
}

/** Where the sun is when the clocks at this place say this. */
export const sunAt = (latitude: number, longitude: number, day: number, clock: number): SunPosition =>
  sunPosition(latitude, day, solarTime(latitude, longitude, day, clock));

/**
 * Length of the shadow a vertical object casts, as a multiple of its height.
 *
 * The number planners actually argue over. Capped because the shadow tends to
 * infinity as the sun touches the horizon, where it stops meaning anything.
 */
export const MAX_SHADOW_RATIO = 20;

export function shadowRatio(elevationDegrees: number): number {
  if (elevationDegrees <= 0) return MAX_SHADOW_RATIO;
  return Math.min(MAX_SHADOW_RATIO, 1 / Math.tan(toRadians(elevationDegrees)));
}

/** Days worth checking in a shadow study: the extremes and the middle. */
export const KEY_DAYS = [
  { label: 'Midwinter', short: 'Winter', day: 355, hint: 'Lowest sun, longest shadows' },
  { label: 'Equinox', short: 'Equinox', day: 81, hint: 'Sun due east and west' },
  { label: 'Midsummer', short: 'Summer', day: 172, hint: 'Highest sun, longest day' }
] as const;

/**
 * How far into night it is, from 0 with the sun up to 1 once it is seven
 * degrees down, about the end of civil twilight.
 */
export function darknessAt(elevationDegrees: number): number {
  const t = Math.min(1, Math.max(0, (2 - elevationDegrees) / 9));
  return t * t * (3 - 2 * t);
}
