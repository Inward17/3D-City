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
  [49.85, -11.0, 61.0, 1.8, 0],          // Britain and Ireland
  [36.9, -9.6, 42.2, -6.9, 0],           // Portugal
  [63.0, -25.0, 67.0, -13.0, 0],         // Iceland
  [36.0, -9.3, 43.8, 3.3, 1],            // Spain
  [42.3, -5.2, 53.6, 8.2, 1],            // France and the Low Countries
  [53.6, 4.5, 62.2, 8.2, 1],             // Western Norway
  [35.8, 26.0, 42.1, 44.8, 3],           // Turkey
  [4.0, 2.7, 13.9, 14.6, 1],             // Nigeria
  [-11.7, 33.9, 5.0, 41.9, 3],           // Kenya and Tanzania
  [-1.4, 29.6, 4.2, 35.0, 3],            // Uganda

  [26.9, 48.5, 37.6, 60.8, 3.5],         // Iran
  [32.5, 46.1, 39.3, 48.5, 3.5],         // Western Iran
  [31.0, 60.8, 38.5, 66.3, 4.5],         // Afghanistan
  [32.0, 66.3, 38.5, 69.3, 4.5],
  [23.7, 60.8, 32.0, 69.3, 5],           // Pakistan
  [27.9, 69.3, 30.0, 72.3, 5],
  [30.0, 69.3, 37.1, 74.5, 5],
  [26.3, 80.0, 30.5, 88.1, 5.75],        // Nepal
  [20.5, 88.95, 25.15, 92.3, 6],         // Bangladesh
  [9.8, 92.8, 23.0, 98.0, 6.5],          // Myanmar
  [28.3, 86.2, 37.1, 92.7, 8],           // Tibet
  [30.5, 81.2, 37.1, 86.2, 8],
  [5.8, 68.1, 35.5, 97.4, 5.5],          // India, Sri Lanka
  [1.1, 99.6, 6.8, 104.6, 8],            // Malaysia and Singapore
  [5.6, 97.3, 22.4, 106.9, 7],           // Thailand, Laos, northern Vietnam
  [34.5, 75.0, 40.3, 80.3, 8],           // China
  [18.0, 80.3, 53.6, 121.8, 8],
  [33.0, 124.5, 43.0, 130.0, 9],         // Korea

  [-55.1, -69.5, -21.8, -53.6, -3],      // Argentina
  [-38.1, 129.0, -10.9, 141.0, 9.5]      // Central Australia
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
