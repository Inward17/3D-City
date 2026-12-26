import { afterEach, describe, expect, it } from 'vitest';
import { cityPlanningData } from '../data/cityPlanningData';
import { corporateCampusData } from '../data/corporateCampusData';
import { elevationAt, naturalElevationAt, setWater, waterDepthAt, waterscape } from './terrain';
import { FREEBOARD, GENERATED_RIVER, isNearWater, shoreDistance, WaterBody } from './water';
import { buildRoadNetwork } from './roadNetwork';
import { structureSpans } from './roadCrossings';
import { isPlacementClear } from './buildingCollision';
import type { Location } from '../types/city';

const river: WaterBody = { shapes: GENERATED_RIVER, level: 'low', dry: [] };
const at = (id: string, x: number, z: number): Location =>
  ({ id, name: id, type: 'Building', position: [x, 0, z], description: '' });

afterEach(() => setWater(null));

describe('shore distance', () => {
  const grid = { n: 41, half: 200, step: 10 };
  const node = (x: number, z: number) => ((z + 200) / 10) * 41 + (x + 200) / 10;

  it('is positive in a channel, negative beside it, zero at the bank', () => {
    const field = shoreDistance({ shapes: [{ kind: 'line', width: 40, points: [[-200, 0], [200, 0]] }], dry: [] }, grid);
    expect(field[node(0, 0)]).toBeCloseTo(20);
    expect(field[node(0, 20)]).toBeCloseTo(0);
    expect(field[node(0, 50)]).toBeCloseTo(-30);
  });

  it('leaves an island in a polygon with a hole', () => {
    const square = (r: number): Array<[number, number]> => [[-r, -r], [r, -r], [r, r], [-r, r]];
    const field = shoreDistance({ shapes: [{ kind: 'area', rings: [square(105), square(35)] }], dry: [] }, grid);
    expect(field[node(0, 0)]).toBeLessThan(0);
    expect(field[node(70, 0)]).toBeGreaterThan(30);
    expect(field[node(130, 0)]).toBeLessThan(0);
  });

  it('does not see a shore where two tiles share a river', () => {
    // Each tile's copy is cut off a little past the join at x = 0.
    const west: Array<[number, number]> = [[-150, -55], [35, -55], [35, 55], [-150, 55]];
    const east: Array<[number, number]> = [[-35, -55], [150, -55], [150, 55], [-35, 55]];
    const field = shoreDistance({ shapes: [{ kind: 'area', rings: [west] }, { kind: 'area', rings: [east] }], dry: [] }, grid);
    expect(field[node(0, 0)]).toBeGreaterThanOrEqual(35);
  });

  it('does not run a shoal along the join between two abutting pieces', () => {
    const west: Array<[number, number]> = [[-150, -55], [4, -55], [4, 55], [-150, 55]];
    const east: Array<[number, number]> = [[4, -55], [150, -55], [150, 55], [4, 55]];
    const field = shoreDistance({ shapes: [{ kind: 'area', rings: [west] }, { kind: 'area', rings: [east] }], dry: [] }, grid);
    expect(field[node(0, 0)]).toBeGreaterThan(50);
    expect(field[node(0, 40)]).toBeCloseTo(15);
  });

  it('goes round a plot', () => {
    const shapes = [{ kind: 'line' as const, width: 80, points: [[-200, 0], [200, 0]] as Array<[number, number]> }];
    const field = shoreDistance({ shapes, dry: [{ x: 0, z: 0, radius: 25 }] }, grid);
    expect(field[node(0, 0)]).toBeCloseTo(-25);
    expect(field[node(100, 0)]).toBeCloseTo(40);
  });
});

describe('water on the ground', () => {
  it('has a bed under the surface and banks above it', () => {
    setWater(river);
    const { shore, ground, level } = waterscape()!;
    let wet = 0;
    for (let i = 0; i < shore.length; i++) {
      if (shore[i] > 0) { wet++; expect(ground[i]).toBeLessThan(level[i]); }
      // Out to where the bank hands over to the hillside behind it.
      else if (shore[i] > -100) expect(ground[i]).toBeGreaterThan(level[i]);
    }
    expect(wet).toBeGreaterThan(1000);
  });

  it('misses every plot in the shipped layouts', () => {
    for (const { locations } of [cityPlanningData, corporateCampusData]) {
      for (const l of locations) {
        expect(isNearWater(GENERATED_RIVER, l.position[0], l.position[2], 45), l.id).toBe(false);
      }
    }
  });

  it('changes nothing away from the river, and nothing at all once removed', () => {
    const before = elevationAt(40, 60);
    const across = elevationAt(-640, -330);
    setWater(river);
    expect(elevationAt(40, 60)).toBe(before);
    expect(waterDepthAt(-640, -330)).toBeGreaterThan(2);
    setWater(null);
    expect(elevationAt(-640, -330)).toBe(across);
  });

  it('refuses a building in the river', () => {
    expect(isPlacementClear([-640, 0, -330], 'Building', [])).toBe(true);
    setWater(river);
    expect(isPlacementClear([-640, 0, -330], 'Building', [])).toBe(false);
  });
});

describe('a road across the river', () => {
  const banks = [at('a', -420, 120), at('b', -900, -60)];
  const road = [{ id: 'r', path: [[-420, 120], [-900, -60]] as Array<[number, number]>, distance: 1, type: 'main' as const }];

  it('stays clear of the water and stands on a bridge over it', () => {
    setWater(river);
    const [entry] = buildRoadNetwork(banks, road, {}).roads;
    const spans = structureSpans(entry.path, entry.bridges);
    expect(spans).toHaveLength(1);

    let along = 0;
    let crossed = 0;
    entry.path.forEach((p, i) => {
      if (i > 0) along += Math.hypot(p.x - entry.path[i - 1].x, p.z - entry.path[i - 1].z);
      const depth = waterDepthAt(p.x, p.z);
      if (depth === 0) return;
      crossed++;
      const surface = elevationAt(p.x, p.z) + depth;
      expect(p.y - surface).toBeGreaterThanOrEqual(FREEBOARD - 0.6);
      expect(along).toBeGreaterThanOrEqual(spans[0].from);
      expect(along).toBeLessThanOrEqual(spans[0].to);
    });
    expect(crossed).toBeGreaterThan(3);
  });

  it('needs no bridge where there is no water', () => {
    const [entry] = buildRoadNetwork(banks, road, {}).roads;
    expect(structureSpans(entry.path, entry.bridges)).toEqual([]);
    expect(naturalElevationAt(-640, 40)).toBe(elevationAt(-640, 40));
  });
});
