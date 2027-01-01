import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { skyPalette, looksDifferent } from './skyPalette';
import type { SkyLook } from './Sky';

/*
  The sky.

  drei's `<Sky>` renders the Preetham atmospheric model, which is calibrated
  for a sun low enough to scatter. This app's default site is Pune, where the
  noon sun stands 89° above the horizon — and evaluated there the model returns
  #f7fafb at the zenith. A white sky, at the one time of day the app opens on.

  Tuning could not rescue it: three's own example parameters give #fbfdfd at
  that elevation, and dropping the exposure to a quarter still only reaches
  #eaeff2. Hence a plain gradient, which these tests hold to being an actual
  sky colour under every condition.
*/

const conditions: Array<[string, ReturnType<typeof skyPalette>]> = [
  ['clear day', skyPalette('clear', false, false)],
  ['golden hour', skyPalette('clear', false, true)],
  ['night', skyPalette('clear', true, false)],
  ['rain', skyPalette('rain', false, false)],
  ['snow', skyPalette('snow', false, false)]
];

/** Perceived lightness, 0 (black) to 1 (white). */
const lightness = (hex: string) => {
  const c = new THREE.Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
};

describe('sky palette', () => {
  it.each(conditions)('%s is a sky, not a white-out', (_label, palette) => {
    // The failure being guarded against, stated directly.
    expect(lightness(palette.zenith)).toBeLessThan(0.75);
    expect(lightness(palette.horizon)).toBeLessThan(0.85);
  });

  it.each(conditions)('%s is darker overhead than at the horizon', (_label, palette) => {
    /*
      True of every real sky: the atmosphere is thicker along a grazing line of
      sight, so it scatters more and pales towards the horizon. Getting it the
      wrong way round reads immediately as wrong even to someone who could not
      say why.
    */
    expect(lightness(palette.zenith)).toBeLessThan(lightness(palette.horizon));
  });

  it.each(conditions)('%s fades out before it is cut off', (_label, palette) => {
    // Fog has to finish inside the camera's 6000 m far plane and the ground's
    // 2000 m half-extent, or the mesh ends in mid-air at full contrast.
    expect(palette.far).toBeGreaterThan(palette.near);
    expect(palette.far).toBeLessThan(6000);
  });

  it('clears further on a clear day than in rain', () => {
    // Visibility is the point of the fog, not just its colour.
    expect(skyPalette('clear', false, false).far)
      .toBeGreaterThan(skyPalette('rain', false, false).far);
  });

  it('covers every condition, not just clear daylight', () => {
    /*
      The old sky rendered only for clear days. Rain, snow and night fell back
      to a flat background colour with no gradient at all.
    */
    for (const [, palette] of conditions) {
      expect(palette.zenith).toMatch(/^#[0-9a-f]{6}$/);
      expect(palette.horizon).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('keeps night dark and daylight bright', () => {
    expect(lightness(skyPalette('clear', true, false).zenith))
      .toBeLessThan(lightness(skyPalette('clear', false, false).zenith));
  });
});


const sky = (over: Partial<SkyLook> = {}): SkyLook => ({
  zenith: '#3a6ea5', horizon: '#bcd4e6', direction: [0, 1, 0],
  light: new THREE.Color(3, 2.8, 2.5), night: false, cloud: 0.4, ...over
});
const tilted = (degrees: number): [number, number, number] =>
  [Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180), 0];

describe('looksDifferent', () => {
  it('lets the sun creep along without lighting the city again', () => {
    expect(looksDifferent(sky(), sky({ direction: tilted(1) }))).toBe(false);
    expect(looksDifferent(sky(), sky({ direction: tilted(4) }))).toBe(true);
  });

  it('notices weather, nightfall and a change of light', () => {
    expect(looksDifferent(sky(), sky({ cloud: 1 }))).toBe(true);
    expect(looksDifferent(sky(), sky({ night: true }))).toBe(true);
    expect(looksDifferent(sky(), sky({ light: new THREE.Color(2, 1.5, 1) }))).toBe(true);
    expect(looksDifferent(sky(), sky({ horizon: '#e6a86a' }))).toBe(true);
  });
});
