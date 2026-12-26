import { describe, it, expect } from 'vitest';
import { cityPlanningData } from '../data/cityPlanningData';
import { corporateCampusData } from '../data/corporateCampusData';
import { buildRoadNetwork } from './roadNetwork';
import { CrossingStyle, roundaboutRadii } from './roadCrossings';
import { assignCity } from './assignment';
import { tripsToDrivablePaths } from './tripModel';
import { distanceToFootprint, footprintOf, footprintsIntersect } from './buildingCollision';
import { ROAD_WIDTH } from './scale';
import { junctionArms } from './junctionArms';
import { snapToStreets, streetProblem } from './drawStreet';
import { buildingOn, frontagesOf, nearestOnStreet, PlanPoint, streetKeepOuts, validStreet } from './streets';
import { at, link } from './testStreets';

const demos = [['planning', cityPlanningData], ['campus', corporateCampusData]] as const;

describe.each(demos)('the %s demo', (_name, { locations, roads }) => {
  const network = buildRoadNetwork(locations, roads, {});

  it('stands every building beside a street and none on one', () => {
    expect(buildingOn(streetKeepOuts(roads), locations)?.name).toBeUndefined();
    expect(locations.filter(l => frontagesOf(l, roads).length === 0).map(l => l.name)).toEqual([]);
  });

  it('leaves a gap between every two buildings', () => {
    const boxes = locations.map(l => ({ name: l.name, box: footprintOf(l) }));
    const touching = boxes.flatMap((a, i) => boxes.slice(i + 1)
      .filter(b => footprintsIntersect(a.box, b.box, 5)).map(b => `${a.name} / ${b.name}`));
    expect(touching).toEqual([]);
  });

  it('is a grid: every avenue crosses every street, with four ways out', () => {
    const avenues = roads.filter(r => r.path[0][0] === r.path[1][0]).length;
    expect(network.crossings).toHaveLength(avenues * (roads.length - avenues));
    for (const c of network.crossings) {
      expect(junctionArms(c, network).arms).toHaveLength(4);
      expect(c.roundaboutFits, c.key).toBe(true);
    }
  });

  it.each(['signals', 'roundabout'] as CrossingStyle[])('keeps every journey on tarmac and out of buildings, with %s', style => {
    const styles = Object.fromEntries(network.crossings.map(c => [c.key, style]));
    const built = buildRoadNetwork(locations, roads, styles);
    const paths = tripsToDrivablePaths(assignCity(built, locations, 9, 1.4).trips, built);
    expect(paths.length).toBeGreaterThan(50);

    const boxes = locations.map(l => footprintOf(l));
    const rings = built.crossings.map(c => ({ x: c.point.x, z: c.point.y, ...roundaboutRadii(c) }));
    const strayed = new Set<string>();
    // A spread of journeys is plenty; they share the same few turns.
    for (const path of paths.filter((_, i) => i % 7 === 0)) {
      for (let t = 0; t <= 1; t += 0.004) {
        const p = path.curve.getPointAt(t);
        const onStreet = roads.some(r => nearestOnStreet(r.path, p.x, p.z).distance <= ROAD_WIDTH[r.type] / 2);
        const ring = rings.find(r => Math.hypot(p.x - r.x, p.z - r.z) <= r.outer);
        if (!onStreet && !ring) strayed.add(`${path.fromId}>${path.toId} off the road`);
        if (style === 'roundabout' && ring && Math.hypot(p.x - ring.x, p.z - ring.z) < ring.island) {
          strayed.add(`${path.fromId}>${path.toId} over an island`);
        }
        if (boxes.some(b => distanceToFootprint(p.x, p.z, b) === 0)) strayed.add(`${path.fromId}>${path.toId} in a building`);
      }
    }
    expect([...strayed]).toEqual([]);
  });
});

describe('going round a roundabout', () => {
  const ends = [at('w', -200, 0), at('e', 200, 0), at('n', 0, -200), at('s', 0, 200)];
  const roads = [link('ew', 'w', 'e', 'main'), link('ns', 'n', 's', 'main')];
  const network = buildRoadNetwork(ends, roads, { 'ew~ns': 'roundabout' });
  const { trips } = assignCity(network, ends, 9, 1.4);

  // Seen from above with south at +z, a growing angle is clockwise.
  it.each([['left', 1], ['right', -1]] as const)('circulates the right way where traffic keeps %s', (side, turn) => {
    const [journey] = tripsToDrivablePaths(trips.filter(t => t.fromId === 'w' && t.toId === 'e'), network, side);
    let swept = 0;
    let last: number | null = null;
    for (let t = 0; t <= 1; t += 0.002) {
      const p = journey.curve.getPointAt(t);
      if (Math.hypot(p.x, p.z) > 20) continue;
      const angle = Math.atan2(p.z, p.x);
      if (last !== null) swept += Math.atan2(Math.sin(angle - last), Math.cos(angle - last));
      last = angle;
    }
    expect(swept * turn).toBeGreaterThan(1.5);
  });
});

describe('a street ending on another', () => {
  const ends = [at('w', -200, 0), at('e', 200, 0), at('mid', 0, 0), at('s', 0, 200)];
  const network = buildRoadNetwork([ends[0], ends[1], ends[3]], [link('ew', 'w', 'e'), link('stem', 'mid', 's')], {});

  it('is a junction with three ways out', () => {
    expect(network.crossings).toHaveLength(1);
    const { arms } = junctionArms(network.crossings[0], network);
    expect(arms.map(a => [Math.round(Math.cos(a.bearing)) + 0, Math.round(Math.sin(a.bearing)) + 0]).sort())
      .toEqual([[-1, 0], [0, 1], [1, 0]]);
  });

  it('is joined to it for traffic', () => {
    const { trips } = assignCity(network, [ends[0], ends[1], ends[3]], 9, 1.4);
    expect(trips.some(t => t.fromId === 's' && t.toId === 'w')).toBe(true);
  });
});

describe('drawing a street', () => {
  at('w', -200, 0);
  at('e', 200, 0);
  const roads = [link('ew', 'w', 'e', 'main')];
  const problem = (...path: PlanPoint[]) => streetProblem(path, 'secondary', [], roads);

  it('lands on a street it is near, on its end first, and on the grid elsewhere', () => {
    expect(snapToStreets(-195, 6, roads)).toEqual([-200, 0]);
    expect(snapToStreets(33, 7, roads)).toEqual([33, 0]);
    expect(snapToStreets(33, 47, roads)).toEqual([30, 50]);
  });

  it('allows a street across, one off the side, and one carrying on', () => {
    expect(problem([0, -100], [0, 100])).toBeNull();
    expect(problem([50, 0], [50, 100])).toBeNull();
    expect(problem([200, 0], [350, 0])).toBeNull();
  });

  it('refuses one too short, one on top of another, and junctions on top of each other', () => {
    expect(problem([0, 50], [0, 60])).toMatch(/at least/);
    expect(problem([-150, 0], [150, 4])).toMatch(/runs along/);
    const crossed = [...roads, { ...link('ns', 'w', 'e'), id: 'ns', path: [[0, -100], [0, 100]] as PlanPoint[] }];
    expect(streetProblem([[20, -100], [20, 100]], 'secondary', [], crossed)).toMatch(/another junction/);
  });
});

it('tells a street from anything else a file might hold', () => {
  expect(validStreet({ path: [[0, 0], [1, 1]] })).toBe(true);
  for (const bad of [null, {}, { from: 'a', to: 'b' }, { path: [[0, 0]] }, { path: [[0, null], [1, 1]] }]) {
    expect(validStreet(bad), JSON.stringify(bad)).toBe(false);
  }
});
