import { describe, expect, it } from 'vitest';
import { cityPlanningData } from '../data/cityPlanningData';
import { corporateCampusData } from '../data/corporateCampusData';
import { corridorSection } from './corridor';
import { footprintCorners, footprintOf } from './buildingCollision';
import { blocksOf, Corner, cutRing, facing, insideRing, plotAt, plotsOf, ringArea, siteOn } from './plots';
import { gridStreets, nearestOnStreet } from './streets';
import { at, link } from './testStreets';

const sum = (rings: Corner[][]) => rings.reduce((n, r) => n + ringArea(r), 0);
const square = [at('a', 0, 0), at('b', 200, 0), at('c', 200, 160), at('d', 0, 160)];
const loop = [link('n', 'a', 'b'), link('e', 'b', 'c'), link('s', 'c', 'd'), link('w', 'd', 'a')];
const edge = corridorSection('secondary').edge;

describe('blocks', () => {
  it('is the land inside a loop of streets, less the streets', () => {
    const blocks = blocksOf(loop);
    expect(square).toHaveLength(4);
    expect(blocks).toHaveLength(1);
    expect(ringArea(blocks[0])).toBeCloseTo((200 - 2 * edge) * (160 - 2 * edge), 1);
  });

  it('finds one in every gap of a grid, and none outside it', () => {
    expect(blocksOf(cityPlanningData.roads)).toHaveLength(9);
    expect(blocksOf(corporateCampusData.roads)).toHaveLength(4);
    expect(blocksOf(loop.slice(0, 3))).toHaveLength(0);
  });

  it('is two once a street is drawn through it, and gives way to a dead end', () => {
    at('top', 100, 0); at('bottom', 100, 160); at('half', 100, 70);
    const through = blocksOf([...loop, link('m', 'top', 'bottom')]);
    expect(through).toHaveLength(2);
    expect(sum(through)).toBeCloseTo((200 - 4 * edge) * (160 - 2 * edge), 1);

    const dead = blocksOf([...loop, link('m', 'top', 'half')]);
    expect(dead).toHaveLength(2);
    expect(dead.some(b => insideRing(b, 100, 40))).toBe(false);
  });
});

describe('cutting land', () => {
  it('loses none of it, even off an outline the line crosses four times', () => {
    const u: Corner[] = [[0, 0], [90, 0], [90, 60], [60, 60], [60, 20], [30, 20], [30, 60], [0, 60]]
      .map(([x, z]) => ({ x, z, street: true }));
    const { below, above } = cutRing(u, 0, 1, 40);
    expect(below).toHaveLength(1);
    expect(above).toHaveLength(2);
    expect(sum(below) + sum(above)).toBeCloseTo(ringArea(u), 6);
    for (const piece of [...below, ...above]) expect(ringArea(piece)).toBeGreaterThan(0);
  });
});

describe.each([['planning', cityPlanningData], ['campus', corporateCampusData]] as const)('plots in the %s demo', (_n, { roads, locations }) => {
  const plots = plotsOf(roads, locations);

  it('gives every building in a block land of its own', () => {
    const inBlocks = locations.filter(l => blocksOf(roads).some(b => insideRing(b, l.position[0], l.position[2])));
    expect(inBlocks.length).toBeGreaterThan(12);
    for (const l of inBlocks) {
      const own = plotAt(plots, l.position[0], l.position[2]);
      expect(own?.building?.id, l.name).toBe(l.id);
      if (l.type === 'Park') continue;
      for (const [x, z] of footprintCorners(footprintOf(l))) {
        expect(insideRing(own!.ring, x, z), `${l.name} stands over its boundary`).toBe(true);
      }
    }
  });

  it('uses all the land once, and every plot reaches a street', () => {
    expect(plots.reduce((n, p) => n + p.area, 0)).toBeCloseTo(sum(blocksOf(roads)), 0);
    for (const plot of plots) expect(plot.ring.some(c => c.street)).toBe(true);
  });

  it('takes the corners off round a roundabout', () => {
    const ring = { x: roads[0].path[0][0], z: roads[roads.length - 1].path[0][1], radius: 30 };
    for (const plot of plotsOf(roads, locations, [ring])) {
      for (const c of plot.ring) expect(Math.hypot(c.x - ring.x, c.z - ring.z)).toBeGreaterThan(29.9);
    }
  });
});

describe('a new building', () => {
  it('fits every empty plot, faces its street and moves no other boundary', () => {
    const { roads, locations } = cityPlanningData;
    const plots = plotsOf(roads, locations);
    const empty = plots.filter(p => !p.building);
    expect(empty.length).toBeGreaterThan(3);
    for (const plot of empty) {
      const site = siteOn(plot, 'Building')!;
      expect(site).not.toBeNull();
      const built = at('new', site.position[0], site.position[2], { design: { width: site.width, depth: site.depth, angle: site.angle } });
      const turn = facing(built, roads);
      const [fx, fz] = [[0, 1], [1, 0], [0, -1], [-1, 0]][turn];
      const reach = (turn % 2 ? site.width : site.depth) / 2;
      const door = [site.position[0] + fx * reach, site.position[2] + fz * reach];
      const toKerb = Math.min(...roads.map(r => nearestOnStreet(r.path, door[0], door[1]).distance - corridorSection(r.type).edge));
      expect(toKerb).toBeLessThan(10);
      expect(plotsOf(roads, [...locations, built])).toHaveLength(plots.length);
    }
  });

  it('faces each way there is', () => {
    const b = at('b', 0, 0);
    const street = (x0: number, z0: number, x1: number, z1: number) => [{ path: [[x0, z0], [x1, z1]] as Array<[number, number]> }];
    expect(facing(b, street(-99, 30, 99, 30))).toBe(0);
    expect(facing(b, street(30, -99, 30, 99))).toBe(1);
    expect(facing(b, street(-99, -30, 99, -30))).toBe(2);
    expect(facing(b, street(-30, -99, -30, 99))).toBe(3);
    expect(facing(b, [])).toBe(0);
  });

  it('copes with streets at any angle', () => {
    const turned = gridStreets([{ name: 'a', at: 0, type: 'secondary' }, { name: 'b', at: 150, type: 'main' }],
      [{ name: 'c', at: 0, type: 'secondary' }, { name: 'd', at: 130, type: 'secondary' }])
      .map(r => ({ ...r, path: r.path.map(([x, z]) => [x * 0.8 - z * 0.6, x * 0.6 + z * 0.8]) as Array<[number, number]> }));
    const plots = plotsOf(turned, []);
    expect(plots.length).toBeGreaterThan(5);
    for (const plot of plots) {
      const site = siteOn(plot, 'Shop');
      if (!site) continue;
      expect(insideRing(plot.ring, site.position[0], site.position[2])).toBe(true);
      // Square to its street, whichever way that runs.
      expect([36.9, -36.9]).toContain(site.angle);
    }
  });
});
