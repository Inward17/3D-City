import { afterEach, describe, expect, it } from 'vitest';
import { Heap } from './heap';
import { place } from './place';
import * as THREE from 'three';
import { maxDimensionsFor } from './buildingCollision';
import { gardenWall } from './yards';
import type { Plot } from './plots';
import { at } from './testStreets';
import { buildRoadNetwork } from './roadNetwork';
import { parcelsFor } from './parcels';
import { cityPlanningData } from '../data/cityPlanningData';
import { setWater } from './terrain';

it('a heap gives back what it holds, cheapest first', () => {
  const heap = new Heap<number>();
  const costs = Array.from({ length: 200 }, (_, i) => (i * 7919) % 211);
  costs.forEach(c => heap.push(c, c));
  const out: number[] = [];
  while (heap.size > 0) out.push(heap.pop().item);
  expect(out).toEqual([...costs].sort((a, b) => a - b));
});

it('place scales first, then turns, then moves', () => {
  const p = new THREE.Vector3(1, 0, 0).applyMatrix4(place([10, 5, 0], Math.PI / 2, [2, 1, 1]));
  expect([p.x, p.y, p.z].map(v => Math.round(v * 1e6) / 1e6)).toEqual([10, 5, -2]);
});

describe('a garden wall', () => {
  const building = at('h', 0, 0, { type: 'House' as never, zone: 'residential' });
  const ring = (...points: Array<[number, number]>) => points.map(([x, z]) => ({ x, z }));

  it('has no piece without a length, even where two corners fall together', () => {
    const plot = { building, ring: ring([-20, -20], [20, -20], [20, -20], [20, 20], [-20, 20]), area: 1600 } as unknown as Plot;
    const wall = gardenWall(plot, 0);
    expect(wall.length).toBeGreaterThan(20);
    for (const { x, y, z, sx, sy, turn } of wall) expect([x, y, z, sx, sy, turn].every(Number.isFinite)).toBe(true);
  });
});

describe('growing a building', () => {
  afterEach(() => setWater(null));
  it('stops at the river', () => {
    const tower = at('t', 0, 0, { design: { width: 20, depth: 20, floors: 3 } });
    expect(maxDimensionsFor(tower, []).width).toBeGreaterThan(50);
    // Its bank runs 20 m to the east.
    setWater({ shapes: [{ kind: 'line', width: 40, points: [[45, -300], [45, 300]] }], level: 'low', dry: [] });
    expect(maxDimensionsFor(tower, []).width).toBeLessThanOrEqual(56);
  });
});

it('no two buildings in the sample city have the same land', () => {
  const { locations, roads } = cityPlanningData;
  const parcels = [...parcelsFor(locations, buildRoadNetwork(locations, roads, {})).values()];
  expect(parcels).toHaveLength(locations.length);
  expect(new Set(parcels.map(p => `${p.x.toFixed(1)},${p.z.toFixed(1)}`)).size).toBe(locations.length);
  for (const p of parcels) expect(p.area ?? p.width * p.depth).toBeGreaterThan(0);
});
