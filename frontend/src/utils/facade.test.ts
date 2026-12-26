import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { facadeOf, litShare, PLINTH, wallColour } from './facade';
import { getEffectiveDimensions } from './buildingDimensions';
import { groundLevelFor } from './terrain';
import type { Location } from '../types/city';

const building = (over: Partial<Location> = {}): Location => ({
  id: 'tower', name: 'Tower', type: 'Building', position: [120, 0, -80], description: '', color: '#3b82f6',
  design: { width: 32, depth: 18, floors: 9 }, ...over
});

describe('facadeOf', () => {
  it('is the same every time for the same building', () => {
    expect(facadeOf(building())).toEqual(facadeOf(building()));
  });

  it('sets every window on a wall and under the roof', () => {
    const location = building();
    const { width, depth, height } = getEffectiveDimensions(location);
    const base = groundLevelFor(location) + PLINTH;
    const { windows } = facadeOf(location);
    expect(windows.length).toBeGreaterThan(100);

    for (const w of windows) {
      const [dx, dz] = [w.x - 120, w.z + 80];
      const across = w.turn % 2 === 0 ? dx : dz;
      const out = w.turn % 2 === 0 ? dz : dx;
      const [length, wall] = w.turn % 2 === 0 ? [width, depth / 2] : [depth, width / 2];
      // Rows once ran off the end of any wall that was not as long as the front.
      expect(Math.abs(across) + w.width / 2).toBeLessThanOrEqual(length / 2);
      expect(Math.abs(out)).toBeCloseTo(wall);
      expect(w.y - w.height / 2).toBeGreaterThan(base);
      expect(w.y + w.height / 2).toBeLessThan(base + height);
    }
  });

  it('leaves less than a storey of blank wall at the top', () => {
    const location = building();
    const top = groundLevelFor(location) + PLINTH + getEffectiveDimensions(location).height;
    const highest = Math.max(...facadeOf(location).windows.map(w => w.y + w.height / 2));
    expect(top - highest).toBeLessThan(4.6);
  });

  it('puts nothing on a park, and no rooftop plant under a pitched roof', () => {
    expect(facadeOf(building({ type: 'Park' }))).toEqual({ windows: [], parts: [] });
    const pitched = facadeOf(building({ design: { floors: 5, roof: 'pitched' } }));
    expect(pitched.parts.some(p => p.shape === 'tank')).toBe(false);
  });
});

describe('wallColour', () => {
  it('uses a chosen colour exactly and mutes a default one', () => {
    const chosen = wallColour(building({ design: { color: '#ff0000' } }));
    expect(chosen.getHexString()).toBe('ff0000');
    const hsl = { h: 0, s: 0, l: 0 };
    wallColour(building()).getHSL(hsl);
    const raw = { h: 0, s: 0, l: 0 };
    new THREE.Color('#3b82f6').getHSL(raw);
    expect(hsl.s).toBeLessThan(raw.s * 0.6);
  });
});

describe('litShare', () => {
  it('goes by darkness, and falls once the city is asleep', () => {
    expect(litShare('Building', 17.5, true)).toBeGreaterThan(litShare('Building', 17.5, false));
    expect(litShare('Building', 2, true)).toBeLessThan(litShare('Building', 21, true));
    expect(litShare('Hospital', 2, true)).toBe(litShare('Hospital', 21, true));
  });
});
