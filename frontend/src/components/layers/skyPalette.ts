import * as THREE from 'three';
import type { SkyLook } from './Sky';

export interface SkyPalette {
  /** Colour at eye level, shared with the fog so the two meet invisibly. */
  horizon: string;
  zenith: string;
  near: number;
  far: number;
}

/**
 * Sky and fog colours for a condition.
 *
 * One source for both. The fog ranges are tied to the actual city extent: the
 * original near=10/far=200 on a city spanning ±250 units swallowed everything
 * past the centre block, which is a large part of why the scene looked empty.
 */
export function skyPalette(
  weather: string,
  isNight: boolean,
  isGolden: boolean
): SkyPalette {
  if (weather === 'rain') {
    return { horizon: '#5f7183', zenith: '#41505f', near: 260, far: 1500 };
  }
  if (weather === 'snow') {
    return { horizon: '#c3cdd8', zenith: '#93a3b4', near: 300, far: 1700 };
  }
  // A navy horizon rather than near-black: distant buildings still separate
  // from the sky instead of dissolving into it.
  if (isNight) {
    return { horizon: '#1c2947', zenith: '#080e1f', near: 380, far: 2200 };
  }
  if (isGolden) {
    return { horizon: '#d9a878', zenith: '#4a6491', near: 380, far: 2100 };
  }
  return { horizon: '#9fc3d9', zenith: '#3d78b4', near: 420, far: 2400 };
}

/** Would walls and glass show the difference between these two skies? */
export function looksDifferent(a: SkyLook, b: SkyLook): boolean {
  const apart = (x: THREE.Color, y: THREE.Color) =>
    Math.max(Math.abs(x.r - y.r), Math.abs(x.g - y.g), Math.abs(x.b - y.b));
  const turned = a.direction[0] * b.direction[0] + a.direction[1] * b.direction[1] + a.direction[2] * b.direction[2];
  return a.night !== b.night || a.cloud !== b.cloud || turned < Math.cos((3 * Math.PI) / 180)
    || apart(a.light, b.light) > 0.1
    || apart(new THREE.Color(a.zenith), new THREE.Color(b.zenith)) > 0.02
    || apart(new THREE.Color(a.horizon), new THREE.Color(b.horizon)) > 0.02;
}
