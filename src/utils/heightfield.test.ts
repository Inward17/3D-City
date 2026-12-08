import { describe, it, expect, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  elevationAt, syntheticElevationAt, setHeightfield, hasMeasuredTerrain,
  slopeAt, gradeOf, Heightfield, terrainStats, hillshadeAt
} from './terrain';
import { toHeightfield, TerrainMeta } from '../lib/terrainApi';

/*
  Sampling measured terrain.

  The whole migration rests on one claim: real elevation can be swapped in
  behind `elevationAt` without any caller changing. These tests check that
  claim from both ends — the sampler itself, and the things built on top of it.
*/

/** A grid whose height is a known function, so samples can be predicted. */
function gridFrom(
  size: number,
  extentM: number,
  fn: (x: number, z: number) => number
): Heightfield {
  const spacingM = (2 * extentM) / (size - 1);
  const heights = new Float32Array(size * size);

  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const x = -extentM + col * spacingM;
      const z = -extentM + row * spacingM;
      heights[row * size + col] = fn(x, z);
    }
  }
  return { extentM, size, spacingM, heights };
}

afterEach(() => setHeightfield(null));

describe('falling back to synthetic ground', () => {
  it('uses the synthetic surface when nothing is loaded', () => {
    expect(hasMeasuredTerrain()).toBe(false);
    // Exactly, at the vertices of the drawn mesh...
    expect(elevationAt(120, -460)).toBeCloseTo(syntheticElevationAt(120, -460), 10);
    // ...and to the mesh's own interpolation between them: the ground is what
    // is drawn, a few millimetres from the formula on synthetic hills.
    expect(elevationAt(123, -456)).toBeCloseTo(syntheticElevationAt(123, -456), 1);
  });

  it('goes back to synthetic when the field is cleared', () => {
    setHeightfield(gridFrom(9, 400, () => 500));
    expect(elevationAt(0, 0)).toBeCloseTo(500, 6);

    setHeightfield(null);
    expect(elevationAt(0, 0)).toBeCloseTo(syntheticElevationAt(0, 0), 10);
  });
});

describe('sampling a measured heightfield', () => {
  it('returns the stored height at a sample point', () => {
    setHeightfield(gridFrom(11, 500, (x, z) => x + z));
    // (0,0) lands exactly on the middle sample of an odd-sized grid.
    expect(elevationAt(0, 0)).toBeCloseTo(0, 4);
  });

  it('reproduces a linear surface exactly between samples', () => {
    // Bilinear interpolation is exact for a plane, so any error here is the
    // indexing rather than the interpolation.
    setHeightfield(gridFrom(21, 500, (x, z) => 0.1 * x - 0.05 * z + 12));

    for (const [x, z] of [[13, -7], [-211, 96], [355, 355], [-1, 1]]) {
      expect(elevationAt(x, z)).toBeCloseTo(0.1 * x - 0.05 * z + 12, 2);
    }
  });

  it('interpolates rather than stepping between cells', () => {
    setHeightfield(gridFrom(5, 400, (x) => x));
    const spacing = 200;
    const a = elevationAt(0, 0);
    const b = elevationAt(spacing * 0.5, 0);
    const c = elevationAt(spacing, 0);
    // A nearest-neighbour sampler would make the midpoint equal to one end.
    expect(b).toBeGreaterThan(a);
    expect(b).toBeLessThan(c);
  });

  it('maps +X to east and +Z to south', () => {
    /*
      The grid's rows run north to south, so row 0 is the northern edge. Get
      this wrong and the terrain is mirrored — which is invisible on symmetric
      test data, hence the deliberately asymmetric function.
    */
    const field = gridFrom(3, 100, (x, z) => x * 1 + z * 100);
    setHeightfield(field);

    expect(elevationAt(100, 0)).toBeGreaterThan(elevationAt(-100, 0));   // east
    expect(elevationAt(0, 100)).toBeGreaterThan(elevationAt(0, -100));   // south
  });

  it('clamps outside the covered square instead of reading past the end', () => {
    setHeightfield(gridFrom(9, 300, () => 42));
    for (const [x, z] of [[10_000, 0], [0, -10_000], [-9e9, 9e9]]) {
      expect(Number.isFinite(elevationAt(x, z))).toBe(true);
      expect(elevationAt(x, z)).toBeCloseTo(42, 4);
    }
  });

  it('never returns NaN anywhere on or beyond the grid', () => {
    setHeightfield(gridFrom(17, 600, (x, z) => Math.sin(x / 100) * 30 + z / 40));
    for (let x = -900; x <= 900; x += 37) {
      for (let z = -900; z <= 900; z += 37) {
        expect(Number.isNaN(elevationAt(x, z))).toBe(false);
      }
    }
  });
});

describe('everything built on elevationAt follows the measured ground', () => {
  it('slope reflects the real surface, not the synthetic one', () => {
    // A 5% plane must read as a 5% slope.
    setHeightfield(gridFrom(41, 800, (x) => 0.05 * x));
    expect(slopeAt(0, 0)).toBeCloseTo(0.05, 3);
  });

  it('a flat measured site has no gradient', () => {
    setHeightfield(gridFrom(21, 500, () => 250));
    expect(slopeAt(100, -100)).toBeCloseTo(0, 5);
  });

  it('road gradients come from the measured ground', () => {
    setHeightfield(gridFrom(41, 800, (x) => 0.03 * x));

    const path: THREE.Vector3[] = [];
    for (let x = -200; x <= 200; x += 8) {
      path.push(new THREE.Vector3(x, elevationAt(x, 0), 0));
    }
    expect(gradeOf(path).overall).toBeCloseTo(0.03, 3);
  });
});

describe('decoding the server response', () => {
  const meta: TerrainMeta = {
    center_lat: 18.52, center_lng: 73.85, extent_m: 400, size: 5,
    spacing_m: 200, min_elevation: 0, max_elevation: 4, mean_elevation: 2,
    source: 'aws-terrarium', zoom: 13, note: ''
  };

  it('reads little-endian float32 in row-major order', () => {
    const values = Float32Array.from({ length: 25 }, (_, i) => i);
    const field = toHeightfield(meta, values.buffer);

    // Heights arrive relative to the datum, so this is 0 and 24 above sea
    // level less the declared mean — order preserved, origin moved.
    expect(field.size).toBe(5);
    expect(field.heights[0]).toBe(0 - meta.mean_elevation);
    expect(field.heights[24]).toBe(24 - meta.mean_elevation);
  });

  it('refuses a truncated download instead of reading zeros', () => {
    /*
      Silently accepting a short buffer would produce a flat district and no
      error anywhere — the worst possible failure mode for terrain.
    */
    const short = new Float32Array(10).buffer;
    expect(() => toHeightfield(meta, short)).toThrow(/expected/);
  });

  it('carries the geometry the sampler needs', () => {
    const field = toHeightfield(meta, new Float32Array(25).buffer);
    expect(field.extentM).toBe(400);
    expect(field.spacingM).toBe(200);
  });
});

describe('colouring the ground it is actually standing on', () => {
  /*
    The bug these cover: the height tint and the hillshade were both calibrated
    against the synthetic surface's constants. Real Pune terrain spans 37 m
    rather than 60, so the tint never reached the upland colour and every
    hillside stayed the same green; and its gradients are steeper, so a fixed
    exaggeration pinned about a fifth of the site to flat black or flat white.
    The aerial view — this app's main view — became a blotchy green wash.
  */

  /** A surface with a known constant gradient, tilted along x. */
  const tilt = (grade: number) => gridFrom(41, 800, x => grade * x);

  it('measures the range of the ground that is loaded', () => {
    setHeightfield(tilt(0.05));
    const { minHeight, maxHeight } = terrainStats();

    // 5% over 800 m either side of centre.
    expect(minHeight).toBeCloseTo(-40, 0);
    expect(maxHeight).toBeCloseTo(40, 0);
  });

  it('re-measures when the ground changes', () => {
    setHeightfield(tilt(0.05));
    const gentle = terrainStats().maxHeight;

    setHeightfield(tilt(0.15));
    expect(terrainStats().maxHeight).toBeGreaterThan(gentle * 2);
  });

  it('gives a gentle site and a steep one comparable contrast', () => {
    /*
      The heart of it. A fixed exaggeration cannot serve both: tuned for gentle
      ground it saturates on steep, and tuned for steep it flattens gentle.
      Shading is a relative encoding, so it should read the same either way.
    */
    const spread = (field: Heightfield) => {
      setHeightfield(field);
      let lo = Infinity;
      let hi = -Infinity;
      for (let x = -600; x <= 600; x += 25) {
        for (let z = -600; z <= 600; z += 25) {
          const shade = hillshadeAt(x, z);
          lo = Math.min(lo, shade);
          hi = Math.max(hi, shade);
        }
      }
      return hi - lo;
    };

    // Bumpy rather than a plane: a constant gradient has no variation to show.
    const bumps = (amplitude: number) =>
      gridFrom(81, 800, (x, z) =>
        amplitude * (Math.sin(x / 90) + Math.cos(z / 70)));

    const gentle = spread(bumps(3));
    const steep = spread(bumps(30));

    expect(Math.abs(gentle - steep)).toBeLessThan(0.25);
  });

  it('never pins the shading to pure black or pure white', () => {
    // Ground gradients are heavy-tailed, so a linear scale wide enough to show
    // ordinary relief clips the steep faces away entirely — losing the detail
    // exactly where the landform is most worth seeing.
    setHeightfield(gridFrom(81, 800, (x, z) => 25 * Math.sin(x / 60) * Math.cos(z / 55)));

    for (let x = -600; x <= 600; x += 25) {
      for (let z = -600; z <= 600; z += 25) {
        const shade = hillshadeAt(x, z);
        expect(shade).toBeGreaterThan(0);
        expect(shade).toBeLessThan(1);
      }
    }
  });

  it('leaves dead-flat ground at mid-grey instead of amplifying its own noise', () => {
    // Dividing by a near-zero typical slope would turn floating-point dust in
    // the gradient into visible contours across a perfectly level site.
    setHeightfield(gridFrom(41, 800, () => 12));

    expect(terrainStats().shadeStrength).toBeLessThanOrEqual(60);
    expect(hillshadeAt(100, -200)).toBeCloseTo(0.5, 6);
  });

  it('still works with no measured terrain at all', () => {
    setHeightfield(null);
    const { minHeight, maxHeight } = terrainStats();

    expect(maxHeight).toBeGreaterThan(minHeight);
    expect(hillshadeAt(0, 0)).toBeGreaterThan(0);
    expect(hillshadeAt(0, 0)).toBeLessThan(1);
  });
});
