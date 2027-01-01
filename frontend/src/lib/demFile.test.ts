// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { writeArrayBuffer } from 'geotiff';
import { readDem, toUtm } from './demFile';
import { DemPatch, fillAround } from './demGround';

const PUNE = { lat: 18.5204, lng: 73.8567 };
const NODES = 401;
const node = (x: number, z: number) => (200 + z / 10) * NODES + 200 + x / 10;

/** A file `size` pixels square with its middle on Pune, in UTM zone 43 north. */
function survey(size: number, pixel: number, height: (east: number, north: number) => number, extra = {}) {
  const [x, y] = toUtm(PUNE, 43, false);
  const half = (size * pixel) / 2;
  const values = Float32Array.from({ length: size * size }, (_, i) =>
    height(((i % size) + 0.5) * pixel - half, half - (Math.floor(i / size) + 0.5) * pixel));
  return new Blob([writeArrayBuffer(values, {
    width: size, height: size, SampleFormat: [3], BitsPerSample: [32],
    ModelTiepoint: [0, 0, 0, x - half, y + half, 0], ModelPixelScale: [pixel, pixel, 0],
    GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32643, GDAL_NODATA: '-9999', ...extra
  })]);
}

describe('toUtm', () => {
  it('agrees with known points', () => {
    // The equator on a central meridian, by definition.
    expect(toUtm({ lat: 0, lng: 75 }, 43, false)).toEqual([500_000, 0]);
    // The CN Tower, a published example: 17N 630084 4833438.
    const [x, y] = toUtm({ lat: 43.642567, lng: -79.387139 }, 17, false);
    expect(Math.abs(x - 630_084)).toBeLessThan(1);
    expect(Math.abs(y - 4_833_438)).toBeLessThan(1);
    expect(toUtm({ lat: -1, lng: 75 }, 43, true)[1]).toBeCloseTo(10_000_000 - toUtm({ lat: 1, lng: 75 }, 43, false)[1], 3);
  });
});

describe('readDem', () => {
  it('puts a survey the right way round, at its own heights', async () => {
    const patch = await readDem(survey(400, 2, (e, n) => 560 + e * 0.05 + n * 0.02), 'site.tif', PUNE);
    const at = (x: number, z: number) => patch.heights[node(x, z)];
    expect(at(0, 0)).toBeCloseTo(560, 1);
    // Within the metre or two that grid north strays from true north here.
    expect(at(300, 0) - at(-300, 0)).toBeCloseTo(30, 0);
    expect(at(0, -300) - at(0, 300)).toBeCloseTo(12, 0);
    expect(at(600, 0)).toBeNaN();
    expect(patch.spacing).toBeCloseTo(2, 1);
    expect(patch.cover).toBeCloseTo(0.04, 2);
  });

  it('reads a coarse file in degrees, blending between its heights', async () => {
    const step = 0.001;
    const values = Float32Array.from({ length: 60 * 60 }, (_, i) => i % 60);
    const file = new Blob([writeArrayBuffer(values, {
      width: 60, height: 60, SampleFormat: [3], BitsPerSample: [32],
      ModelTiepoint: [0, 0, 0, PUNE.lng - 30 * step, PUNE.lat + 30 * step, 0], ModelPixelScale: [step, step, 0],
      GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1, GeographicTypeGeoKey: 4326
    })]);
    const patch = await readDem(file, 'd.tif', PUNE);
    expect(patch.heights[node(0, 0)]).toBeCloseTo(29.5, 3);
    expect(patch.cover).toBe(1);
  });

  it('leaves out ground marked empty', async () => {
    const patch = await readDem(survey(400, 2, e => (e > 100 ? -9999 : 560)), 'site.tif', PUNE);
    expect(patch.heights[node(50, 0)]).toBeCloseTo(560, 1);
    expect(patch.heights[node(200, 0)]).toBeNaN();
  });

  it('says what is wrong with a file it cannot use', async () => {
    const flat = () => 560;
    await expect(readDem(new Blob(['hello']), 'a.tif', PUNE)).rejects.toThrow('not a GeoTIFF');
    await expect(readDem(survey(50, 2, flat), 'a.tif', { lat: 28.6, lng: 77.2 })).rejects.toThrow('does not cover');
    await expect(readDem(survey(50, 2, flat, { ProjectedCSTypeGeoKey: 24378 }), 'a.tif', PUNE)).rejects.toThrow('projection');
    const picture = new Blob([writeArrayBuffer(new Uint8Array(300), { width: 10, height: 10, SamplesPerPixel: 3 })]);
    await expect(readDem(picture, 'a.tif', PUNE)).rejects.toThrow('picture');
  });
});

describe('fillAround', () => {
  const heights = new Float32Array(NODES * NODES).fill(NaN);
  // A survey 400 m across, on a zero 80 m off the free data's.
  for (let z = -200; z <= 200; z += 10) for (let x = -200; x <= 200; x += 10) heights[node(x, z)] = 480 + x * 0.05;
  const patch: DemPatch = { name: 'a.tif', site: PUNE, heights, spacing: 1, cover: 0.01 };

  it('keeps every measured height and leaves no step at the edge', () => {
    const ground = fillAround(patch, new Float32Array(NODES * NODES).fill(560));
    for (let i = 0; i < heights.length; i++) if (!Number.isNaN(heights[i])) expect(ground[i]).toBe(heights[i]);
    let step = 0;
    for (let i = 1; i < ground.length; i++) if (i % NODES) step = Math.max(step, Math.abs(ground[i] - ground[i - 1]));
    expect(step).toBeLessThan(1);
    // Far off it is the free data's shape, moved to the survey's zero.
    expect(ground[0]).toBeCloseTo(480, 3);
  });

  it('is level round the survey when there is no free data', () => {
    expect(fillAround(patch, null)[0]).toBeCloseTo(480, 3);
  });
});
