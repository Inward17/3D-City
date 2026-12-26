import { describe, expect, it } from 'vitest';
import Pbf from 'pbf';
import { decodeWater, tilesAround } from './waterTiles';

const [LAT, LNG] = [18.5204, 73.8567];

/** Encode one layer of a vector tile: enough of the format to read back. */
function tile(layer: string, feature: { type: 2 | 3; points: Array<[number, number]>; props: Record<string, string> }): ArrayBuffer {
  const zigzag = (n: number) => (n << 1) ^ (n >> 31);
  const keys = Object.keys(feature.props);
  const pbf = new Pbf();
  pbf.writeMessage(3, (_, p) => {
    p.writeVarintField(15, 2);
    p.writeStringField(1, layer);
    p.writeMessage(2, (__, f) => {
      f.writePackedVarint(2, keys.flatMap((_k, i) => [i, i]));
      f.writeVarintField(3, feature.type);
      const geometry: number[] = [];
      let [x, y] = [0, 0];
      feature.points.forEach(([px, py], i) => {
        if (i === 0) geometry.push(9);
        if (i === 1) geometry.push(((feature.points.length - 1) << 3) | 2);
        geometry.push(zigzag(px - x), zigzag(py - y));
        [x, y] = [px, py];
      });
      if (feature.type === 3) geometry.push(15);
      f.writePackedVarint(4, geometry);
    }, null);
    for (const key of keys) p.writeStringField(3, key);
    for (const key of keys) p.writeMessage(4, (__, v) => v.writeStringField(1, feature.props[key]), null);
    p.writeVarintField(5, 4096);
  }, null);
  return pbf.finish().slice().buffer as ArrayBuffer;
}

describe('water from map tiles', () => {
  it('asks for the tiles that cover the site, including the one it is in', () => {
    const tiles = tilesAround(LAT, LNG, 2000);
    expect(tiles).toContainEqual({ x: 11553, y: 7334 });
    expect(tiles.length).toBeGreaterThanOrEqual(4);
    expect(tiles.length).toBeLessThanOrEqual(9);
  });

  it('places a lake in local metres, east positive and south positive', () => {
    const data = tile('water', { type: 3, points: [[0, 0], [4096, 0], [4096, 4096], [0, 4096]], props: { class: 'lake' } });
    const [shape] = decodeWater([{ x: 11553, y: 7334, data }], LAT, LNG);
    if (shape.kind !== 'area') throw new Error('expected an area');
    const xs = shape.rings[0].map(p => p[0]);
    const zs = shape.rings[0].map(p => p[1]);
    // The site is inside its own tile, which is about 2.3 km across here.
    expect(Math.min(...xs)).toBeLessThan(0);
    expect(Math.max(...xs)).toBeGreaterThan(0);
    expect(Math.min(...zs)).toBeLessThan(0);
    expect(Math.max(...zs)).toBeGreaterThan(0);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(2320, -2);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(2320, -2);
  });

  it('keeps rivers, and leaves out what the ground is too coarse to hold', () => {
    const line = (cls: string, extra = {}) =>
      decodeWater([{ x: 11553, y: 7334, data: tile('waterway', { type: 2, points: [[0, 0], [900, 900]], props: { class: cls, ...extra } }) }], LAT, LNG);
    expect(line('river')).toHaveLength(1);
    expect(line('stream')).toHaveLength(0);
    expect(line('river', { brunnel: 'tunnel' })).toHaveLength(0);
    const pond = tile('water', { type: 3, points: [[0, 0], [20, 0], [20, 20], [0, 20]], props: { class: 'pond' } });
    expect(decodeWater([{ x: 11553, y: 7334, data: pond }], LAT, LNG)).toHaveLength(0);
  });
});
