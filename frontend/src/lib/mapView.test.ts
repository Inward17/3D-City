import { describe, expect, it } from 'vitest';
import { mapViewFor } from './mapView';

const site = { latitude: 18.52, longitude: 73.86 };
const from = (x: number, y: number, z: number) => mapViewFor({ x, y, z }, { x: 0, y: 0, z: 0 }, 55, 900, site);

describe('mapViewFor', () => {
  it('faces the way the camera faces', () => {
    expect(from(0, 100, 100).bearing).toBeCloseTo(0);      // south of the site, looking north
    expect(from(-100, 100, 0).bearing).toBeCloseTo(90);    // west of it, looking east
    expect(from(100, 100, 100).bearing).toBeCloseTo(-45);  // south-east of it, looking north-west
  });

  it('is upright over the target and tilts towards the horizon', () => {
    expect(from(0, 100, 0).pitch).toBeCloseTo(0);
    expect(from(0, 100, 100).pitch).toBeCloseTo(45);
  });

  it('shows as much ground as the scene does', () => {
    const { zoom } = from(0, 500, 0);
    const metresPerPixel = (40_075_016.686 * Math.cos((18.52 * Math.PI) / 180)) / 512 / 2 ** zoom;
    // Straight down from 500 m through 55 degrees: 520.6 m from top to bottom.
    expect(metresPerPixel * 900).toBeCloseTo(520.6, 0);
  });
});
