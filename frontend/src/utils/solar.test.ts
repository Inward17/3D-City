import { describe, it, expect } from 'vitest';
import {
  sunPosition, declination, dayLength, sunAt, clockOffset, shadowRatio, dayOfYear, darknessAt,
  AXIAL_TILT, MAX_SHADOW_RATIO, KEY_DAYS
} from './solar';

// Day 81 is where this model's declination is exactly zero; the real
// equinox drifts by a few hours a year either side of it.
const EQUINOX = 81;
const MIDSUMMER = 172;   // ~21 June
const MIDWINTER = 355;   // ~21 December

const PUNE = 18.52;      // the app's default centre
const LONDON = 51.5;
const TROMSO = 69.65;    // inside the Arctic Circle

describe('declination', () => {
  it('is about zero at the equinox', () => {
    expect(Math.abs(declination(EQUINOX))).toBeLessThan(1);
  });

  it('reaches the axial tilt at midsummer', () => {
    expect(declination(MIDSUMMER)).toBeCloseTo(AXIAL_TILT, 0);
  });

  it('reaches its negative at midwinter', () => {
    expect(declination(MIDWINTER)).toBeCloseTo(-AXIAL_TILT, 0);
  });

  it('never exceeds the tilt', () => {
    for (let day = 1; day <= 365; day++) {
      expect(Math.abs(declination(day))).toBeLessThanOrEqual(AXIAL_TILT + 0.01);
    }
  });
});

describe('sunPosition', () => {
  it('puts the sun overhead at the equator at noon on the equinox', () => {
    const sun = sunPosition(0, EQUINOX, 12);
    expect(sun.elevation).toBeGreaterThan(89);
    expect(sun.direction[1]).toBeCloseTo(1, 2);
  });

  it('rises due east on the equinox', () => {
    // The definition of an equinox, and something the old fixed arc got right
    // only by accident — it did it every day of the year.
    const sun = sunPosition(LONDON, EQUINOX, 6.1);
    expect(sun.azimuth).toBeGreaterThan(85);
    expect(sun.azimuth).toBeLessThan(95);
  });

  it('sets due west on the equinox', () => {
    const sun = sunPosition(LONDON, EQUINOX, 17.9);
    expect(sun.azimuth).toBeGreaterThan(265);
    expect(sun.azimuth).toBeLessThan(275);
  });

  it('keeps the sun in the south at noon in the northern hemisphere', () => {
    for (const day of [EQUINOX, MIDSUMMER, MIDWINTER]) {
      const sun = sunPosition(LONDON, day, 12);
      expect(Math.abs(sun.azimuth - 180), `day ${day}`).toBeLessThan(1);
    }
  });

  it('keeps it in the north at noon in the southern hemisphere', () => {
    const sun = sunPosition(-33.9, MIDSUMMER, 12);   // Sydney, their midwinter
    const offNorth = Math.min(sun.azimuth, 360 - sun.azimuth);
    expect(offNorth).toBeLessThan(1);
  });

  it('is much lower at midwinter than midsummer', () => {
    const summer = sunPosition(LONDON, MIDSUMMER, 12).elevation;
    const winter = sunPosition(LONDON, MIDWINTER, 12).elevation;
    expect(summer - winter).toBeCloseTo(2 * AXIAL_TILT, 0);
  });

  it('is higher over Pune than over London at the same moment', () => {
    expect(sunPosition(PUNE, EQUINOX, 12).elevation)
      .toBeGreaterThan(sunPosition(LONDON, EQUINOX, 12).elevation);
  });

  it('is below the horizon at midnight', () => {
    const sun = sunPosition(LONDON, MIDSUMMER, 0);
    expect(sun.isUp).toBe(false);
    expect(sun.elevation).toBeLessThan(0);
  });

  it('returns a unit direction vector', () => {
    for (const hour of [0, 6, 9, 12, 15, 18, 23]) {
      const [x, y, z] = sunPosition(PUNE, MIDSUMMER, hour).direction;
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6);
    }
  });

  it('moves east to west across the day, not the other way', () => {
    const morning = sunPosition(LONDON, EQUINOX, 9).direction[0];
    const afternoon = sunPosition(LONDON, EQUINOX, 15).direction[0];
    expect(morning).toBeGreaterThan(0);   // east
    expect(afternoon).toBeLessThan(0);    // west
  });

  it('points north-ish at noon in the northern hemisphere, meaning -Z', () => {
    // Sun in the south, so the vector towards it has a negative north component.
    expect(sunPosition(LONDON, EQUINOX, 12).direction[2]).toBeGreaterThan(0);
  });
});

describe('dayLength', () => {
  it('is twelve hours everywhere at the equinox', () => {
    for (const lat of [0, PUNE, LONDON, -33.9]) {
      expect(dayLength(lat, EQUINOX)).toBeCloseTo(12, 1);
    }
  });

  it('is always twelve hours at the equator', () => {
    for (const day of [EQUINOX, MIDSUMMER, MIDWINTER]) {
      expect(dayLength(0, day)).toBeCloseTo(12, 1);
    }
  });

  it('is longer in summer and shorter in winter, further from the equator', () => {
    const puneSwing = dayLength(PUNE, MIDSUMMER) - dayLength(PUNE, MIDWINTER);
    const londonSwing = dayLength(LONDON, MIDSUMMER) - dayLength(LONDON, MIDWINTER);
    expect(londonSwing).toBeGreaterThan(puneSwing);
  });

  it('gives midnight sun inside the Arctic Circle', () => {
    expect(dayLength(TROMSO, MIDSUMMER)).toBe(24);
  });

  it('gives polar night there in December', () => {
    expect(dayLength(TROMSO, MIDWINTER)).toBe(0);
  });

  it('has opposite seasons across the equator', () => {
    expect(dayLength(-LONDON, MIDSUMMER)).toBeLessThan(12);
    expect(dayLength(LONDON, MIDSUMMER)).toBeGreaterThan(12);
  });
});

describe('the clock', () => {
  /** When the sun is highest, by the clock, to the minute. */
  const noon = (latitude: number, longitude: number, day = EQUINOX) => {
    const at = (m: number) => sunAt(latitude, longitude, day, m / 60).elevation;
    const best = Array.from({ length: 360 }, (_, i) => 600 + i).reduce((a, b) => (at(b) > at(a) ? b : a));
    return best / 60;
  };

  it('runs ahead of the sun where the time zone is wider than the sun agrees with', () => {
    expect(noon(18.52, 73.86)).toBeCloseTo(12.7, 1);     // Pune, on time set for 82.5° E
    expect(noon(40.42, -3.70)).toBeCloseTo(13.37, 1);    // Madrid, on Berlin's
    expect(noon(51.5, -0.13)).toBeCloseTo(12.13, 1);     // London, on its own
  });

  it('drifts through the year', () => {
    const [february, november] = [noon(51.5, 0, 42), noon(51.5, 0, 307)];
    expect(february - november).toBeCloseTo(0.51, 1);
  });

  it('is set by country, not by longitude alone', () => {
    const places: Array<[string, number, number, number]> = [
      ['Pune', 18.52, 73.86, 5.5], ['Kolkata', 22.57, 88.36, 5.5], ['Chennai', 13.08, 80.27, 5.5],
      ['Amritsar', 31.63, 74.87, 5.5], ['Karachi', 24.86, 67.0, 5], ['Lahore', 31.55, 74.35, 5],
      ['Kathmandu', 27.72, 85.32, 5.75], ['Dhaka', 23.81, 90.41, 6], ['Lhasa', 29.65, 91.1, 8],
      ['Yangon', 16.84, 96.17, 6.5], ['Bangkok', 13.76, 100.5, 7], ['Singapore', 1.35, 103.82, 8],
      ['Beijing', 39.9, 116.4, 8], ['Urumqi', 43.83, 87.62, 8], ['Seoul', 37.57, 126.98, 9], ['Tokyo', 35.68, 139.69, 9],
      ['Kabul', 34.53, 69.17, 4.5], ['Tehran', 35.69, 51.39, 3.5], ['Baghdad', 33.31, 44.37, 3], ['Dubai', 25.2, 55.27, 4],
      ['Nairobi', -1.29, 36.82, 3], ['Johannesburg', -26.2, 28.05, 2], ['Lagos', 6.52, 3.38, 1],
      ['London', 51.5, -0.13, 0], ['Brighton', 50.82, -0.14, 0], ['Paris', 48.86, 2.35, 1], ['Amsterdam', 52.37, 4.9, 1],
      ['Lisbon', 38.72, -9.14, 0], ['Madrid', 40.42, -3.7, 1], ['Berlin', 52.52, 13.4, 1], ['Istanbul', 41.01, 28.98, 3],
      ['Adelaide', -34.93, 138.6, 9.5], ['Sydney', -33.87, 151.21, 10],
      ['New York', 40.71, -74.01, -5], ['Los Angeles', 34.05, -118.24, -8], ['Buenos Aires', -34.6, -58.38, -3],
      ['Agartala', 23.83, 91.28, 5.5], ['Comilla', 23.46, 91.18, 6], ['Aizawl', 23.73, 92.72, 5.5], ['Port Blair', 11.67, 92.73, 5.5],
      ['Thimphu', 27.47, 89.64, 6], ['Guwahati', 26.14, 91.74, 5.5], ['Siliguri', 26.72, 88.43, 5.5], ['Tbilisi', 41.72, 44.79, 4], ['Baku', 40.41, 49.87, 4],
      ['Mexico City', 19.43, -99.13, -6], ['Detroit', 42.33, -83.05, -5], ['Atlanta', 33.75, -84.39, -5], ['Chicago', 41.88, -87.63, -6],
      ['Nashville', 36.16, -86.78, -6], ['Denver', 39.74, -104.99, -7], ['Calgary', 51.05, -114.07, -7], ['Honolulu', 21.31, -157.86, -10],
      ['Santiago', -33.45, -70.67, -4], ['La Paz', -16.5, -68.15, -4], ['Lima', -12.05, -77.04, -5], ['Recife', -8.05, -34.88, -3],
      ['Dakar', 14.69, -17.44, 0], ['Accra', 5.56, -0.2, 0], ['Casablanca', 33.57, -7.59, 1], ['Algiers', 36.75, 3.06, 1], ['Windhoek', -22.56, 17.08, 2], ['Cape Town', -33.92, 18.42, 2], ['Luanda', -8.84, 13.23, 1],
      ['Minsk', 53.9, 27.56, 3], ['Vilnius', 54.69, 25.28, 2], ['Kyiv', 50.45, 30.52, 2], ['Warsaw', 52.23, 21.01, 1], ['Helsinki', 60.17, 24.94, 2], ['Tallinn', 59.44, 24.75, 2],
      ['Moscow', 55.76, 37.62, 3], ['Saint Petersburg', 59.93, 30.34, 3], ['Yekaterinburg', 56.84, 60.61, 5], ['Novosibirsk', 55.03, 82.92, 7], ['Irkutsk', 52.29, 104.3, 8], ['Vladivostok', 43.12, 131.89, 10],
      ['Sapporo', 43.06, 141.35, 9], ['Harbin', 45.8, 126.53, 8], ['Almaty', 43.24, 76.89, 5], ['Tashkent', 41.3, 69.24, 5],
      ['Ho Chi Minh City', 10.82, 106.63, 7], ['Kuching', 1.55, 110.34, 8], ['Jakarta', -6.2, 106.85, 7], ['Auckland', -36.85, 174.76, 12], ['Perth', -31.95, 115.86, 8]
    ];
    const wrong = places.filter(([, lat, lng, zone]) => clockOffset(lat, lng) !== zone).map(([n, lat, lng]) => [n, clockOffset(lat, lng)]);
    expect(wrong).toEqual([]);
  });
});

describe('shadowRatio', () => {
  it('is one when the sun is at 45 degrees', () => {
    expect(shadowRatio(45)).toBeCloseTo(1, 6);
  });

  it('is short when the sun is high', () => {
    expect(shadowRatio(80)).toBeLessThan(0.2);
  });

  it('is long when the sun is low', () => {
    expect(shadowRatio(10)).toBeGreaterThan(5);
  });

  it('is capped rather than infinite at the horizon', () => {
    expect(shadowRatio(0)).toBe(MAX_SHADOW_RATIO);
    expect(Number.isFinite(shadowRatio(0.0001))).toBe(true);
  });

  it('shows midwinter as the worst case for overshadowing', () => {
    const winter = shadowRatio(sunPosition(LONDON, MIDWINTER, 12).elevation);
    const summer = shadowRatio(sunPosition(LONDON, MIDSUMMER, 12).elevation);
    expect(winter).toBeGreaterThan(summer * 2);
  });
});

describe('dayOfYear', () => {
  it('is 1 on the first of January', () => {
    expect(dayOfYear(new Date(Date.UTC(2024, 0, 1)))).toBe(1);
  });

  it('reaches 365 at the end of a common year', () => {
    expect(dayOfYear(new Date(Date.UTC(2023, 11, 31)))).toBe(365);
  });

  it('accounts for the leap day', () => {
    expect(dayOfYear(new Date(Date.UTC(2024, 11, 31)))).toBe(366);
  });
});

describe('KEY_DAYS', () => {
  it('picks days that really are the extremes', () => {
    const byLabel = Object.fromEntries(KEY_DAYS.map(d => [d.label, d.day]));
    const noon = (day: number) => sunPosition(LONDON, day, 12).elevation;

    expect(noon(byLabel.Midsummer)).toBeGreaterThan(noon(byLabel.Equinox));
    expect(noon(byLabel.Equinox)).toBeGreaterThan(noon(byLabel.Midwinter));
  });
});

describe('darknessAt', () => {
  it('runs from day through twilight to night', () => {
    expect(darknessAt(30)).toBe(0);
    expect(darknessAt(-12)).toBe(1);
    expect(darknessAt(-2)).toBeGreaterThan(0.2);
    expect(darknessAt(-2)).toBeLessThan(0.8);
  });
});
