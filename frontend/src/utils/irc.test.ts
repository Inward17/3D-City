import { afterEach, describe, expect, it } from 'vitest';
import { at } from './testStreets';
import type { Location, Road } from '../types/city';
import { roundCorners } from './editStreet';
import { checkRoads, tightestBend } from './irc';
import { buildRoadNetwork } from './roadNetwork';
import type { CrossingStyle } from './roadCrossings';
import { PlanPoint, streetLength } from './streets';
import { setHeightfield } from './terrain';

const street = (id: string, type: Road['type'], ...path: PlanPoint[]): Road =>
  ({ id, name: id, type, path, distance: streetLength(path) });
const check = (roads: Road[], styles: Record<string, CrossingStyle> = {}, buildings: Location[] = []) =>
  checkRoads(buildRoadNetwork(buildings, roads, styles), buildings);
const rules = (...args: Parameters<typeof check>) => check(...args).map(f => f.rule);

/** Ground rising steadily towards the east. */
const slope = (grade: number) => {
  const [size, spacingM] = [41, 50];
  const heights = new Float32Array(size * size);
  for (let i = 0; i < heights.length; i++) heights[i] = ((i % size) - 20) * spacingM * grade;
  setHeightfield({ extentM: 1000, size, spacingM, heights });
};
const flat = () => slope(0);
afterEach(() => setHeightfield(null));

describe('bends', () => {
  const arc = (radius: number, turn: number, steps: number): PlanPoint[] => [
    [-200, 0],
    ...Array.from({ length: steps + 1 }, (_, i): PlanPoint => {
      const a = (turn * i) / steps;
      return [radius * Math.sin(a), radius * (1 - Math.cos(a))];
    })
  ];

  it('are measured whether the line has many points or few', () => {
    expect(tightestBend(arc(80, Math.PI / 2, 40)).radius / 80).toBeCloseTo(1, 1);
    expect(tightestBend(arc(300, 1, 4)).radius / 300).toBeCloseTo(1, 1);
    expect(tightestBend(roundCorners([[0, 0], [20, 0], [20, 20]], 'secondary').path).radius).toBeLessThan(25);
  });

  it('are tight at a sharp corner, absent on a straight, and wide at a slight kink', () => {
    expect(tightestBend([[0, 0], [200, 0], [200, 200]]).radius).toBeLessThan(10);
    expect(tightestBend([[0, 0], [100, 0], [200, 0]]).radius).toBe(Infinity);
    expect(tightestBend([[0, 0], [200, 0], [400, 20]]).radius).toBeGreaterThan(130);
  });

  it('have to be wider the faster the street', () => {
    flat();
    const line = arc(80, 1, 20);
    expect(rules([street('a', 'main', ...line)])).toEqual(['bend']);
    // Wide enough, but still to be banked: 40² / (225 × 80) is more than the 7% allowed.
    expect(check([street('a', 'secondary', ...line)])).toMatchObject([{ rule: 'banking', limit: '7.0% at 40 km/h' }]);
    expect(check([street('a', 'secondary', ...arc(200, 1, 20))])).toMatchObject([{ rule: 'banking', limit: '3.6% at 40 km/h' }]);
    expect(rules([street('a', 'secondary', ...arc(300, 1, 20))])).toEqual([]);
  });

  it('may be tighter in the hills, where streets are slower', () => {
    const line: PlanPoint[] = arc(110, 0.6, 20).map(([x, z]) => [z, x]);
    flat();
    expect(rules([street('a', 'main', ...line)])).toEqual(['bend']);
    // Along the contour, so the hill falls across the street.
    slope(0.15);
    expect(rules([street('a', 'main', ...line)])).not.toContain('bend');
  });

  it('are blind where a building stands on the inside, and not on the outside', () => {
    flat();
    const line = arc(60, Math.PI / 2, 24);
    const building = (x: number, z: number, type = 'Building') =>
      [{ id: 's', name: 's', type, position: [x, 0, z], color: '#fff', design: { width: 20, depth: 20 } } as unknown as Location];
    const views = (at: Location[]) => check([street('a', 'secondary', ...line)], {}, at).filter(f => f.rule === 'view');
    expect(views(building(33, 27))).toHaveLength(1);
    expect(views(building(33, 27, 'Park'))).toEqual([]);
    expect(views(building(65, -5))).toEqual([]);
    expect(views(building(-120, 20))).toEqual([]);
  });
});

/** Ground that climbs to a ridge at x = 0 (or falls to a hollow, below zero). */
const ridge = (grade: number) => {
  const [size, spacingM] = [201, 10];
  const heights = new Float32Array(size * size);
  for (let i = 0; i < heights.length; i++) heights[i] = -Math.abs((i % size) - 100) * spacingM * grade;
  setHeightfield({ extentM: 1000, size, spacingM, heights });
};

describe('crests and dips', () => {
  const seen = (type: Road['type'], grade: number) => {
    ridge(grade);
    // Sampled every 8 m, so this puts a point right on the ridge.
    return check([street('a', type, [-320, 0], [320, 0])]).map(f => f.rule);
  };

  it('fail where the code\'s own formula wants a curve and there is none', () => {
    // A kink hides the road from N = 4.4 / 2S: 2.75% at 60 km/h, 7.3% at 30 km/h.
    expect(seen('main', 0.012)).toEqual([]);
    expect(seen('main', 0.017)).toEqual(['crest']);
    expect(seen('residential', 0.034)).toEqual([]);
    expect(seen('residential', 0.039)).toEqual(['crest']);
  });

  it('are told apart, and a dip is measured by headlight', () => {
    // N = (1.5 + 0.035 S) / 2S: 2.7% at 60 km/h.
    expect(seen('main', -0.012)).toEqual([]);
    expect(seen('main', -0.017)).toEqual(['dip']);
  });

  it('are gone once the street is regraded, whatever its speed', () => {
    for (const grade of [0.017, 0.12, -0.12]) for (const type of ['main', 'secondary', 'residential'] as const) {
      ridge(grade);
      const roads = [street('a', type, [-320, 0], [320, 0]), street('b', 'secondary', [90, -300], [90, 300])];
      expect(checkRoads(buildRoadNetwork([], roads, {}, ['a', 'b']), []).map(f => f.rule)).toEqual([]);
    }
  });

  it('do not come from a steady climb', () => {
    slope(0.039);
    expect(rules([street('a', 'main', [-300, 0], [300, 0])])).toEqual([]);
  });
});

describe('slopes', () => {
  it('pass at 3.5% and fail at 5%, but not along the contour', () => {
    slope(0.035);
    expect(rules([street('a', 'secondary', [-300, 0], [300, 0])])).toEqual([]);
    slope(0.05);
    expect(check([street('a', 'secondary', [-300, 0], [300, 0])]))
      .toMatchObject([{ rule: 'gradient', roadId: 'a', found: '5.0% over 40 m' }]);
    expect(rules([street('a', 'secondary', [0, -300], [0, 300])])).toEqual([]);
  });

  it('are the ramp on a bridge and the ground elsewhere', () => {
    flat();
    const cross = [street('a', 'secondary', [-300, 0], [300, 0]), street('b', 'secondary', [0, -300], [0, 300])];
    expect(rules(cross, { 'a~b': 'bridge' })).toEqual([]);
    // No room for a gentle ramp before the next junction.
    const block = [...cross, street('c', 'residential', [150, -300], [150, 300])];
    expect(check(block, { 'a~b': 'bridge' })).toMatchObject([{ rule: 'ramp', roadId: 'a' }, { rule: 'dip', roadId: 'a' }]);
  });
});

describe('junctions', () => {
  it('want flatter ground than a street, and a roundabout flatter still', () => {
    const cross = [street('a', 'main', [-300, 0], [300, 0]), street('b', 'main', [0, -300], [0, 300])];
    const slopes = (styles = {}) => rules(cross, styles).includes('junctionSlope');
    slope(0.025);
    expect([slopes(), slopes({ 'a~b': 'roundabout' })]).toEqual([false, true]);
    slope(0.035);
    expect(slopes()).toBe(true);
  });

  it('want 60 degrees or more, whichever way the street was drawn', () => {
    flat();
    const a = street('a', 'residential', [-300, 0], [300, 0]);
    const at = (degrees: number) => {
      const [x, z] = [300 * Math.cos(degrees * Math.PI / 180), 300 * Math.sin(degrees * Math.PI / 180)];
      return rules([a, street('b', 'residential', [-x, -z], [x, z])]);
    };
    expect(at(70)).toEqual([]);
    expect(at(45)).toEqual(['angle']);
    expect(at(135)).toEqual(['angle']);
  });

  it('are counted apart only where traffic meets, and freely on local streets', () => {
    flat();
    const grid = (type: Road['type']) => [
      street('a', type, [-300, 0], [300, 0]),
      street('b', 'residential', [-50, -300], [-50, 300]),
      street('c', 'residential', [50, -300], [50, 300])
    ];
    expect(check(grid('secondary'))).toMatchObject([{ rule: 'spacing', roadId: 'a', found: '100 m apart' }]);
    expect(rules(grid('residential'))).toEqual([]);
    expect(rules(grid('secondary'), { 'a~b': 'bridge' })).not.toContain('spacing');
  });

  it('need a wider roundabout where a main street comes in', () => {
    flat();
    const cross = (type: Road['type']) =>
      rules([street('a', type, [-300, 0], [300, 0]), street('b', type, [0, -300], [0, 300])], { 'a~b': 'roundabout' });
    expect(cross('main')).toEqual([]);
    expect(cross('residential')).toEqual([]);
    // As wide as it may be with a building so close.
    const near = at('near', 16, 16, { design: { width: 10, depth: 10, floors: 2 } });
    expect(check([street('a', 'residential', [-300, 0], [300, 0]), street('b', 'residential', [0, -300], [0, 300])],
      { 'a~b': 'roundabout' }, [near]).filter(f => f.rule === 'roundabout')).toHaveLength(1);
  });
});

it('footpaths are held to the buildings that open onto them', () => {
  flat();
  const shop = (zone: Location['zone']) =>
    [{ id: 's', name: 's', type: 'building', zone, position: [0, 0, 20], color: '#fff' } as unknown as Location];
  expect(check([street('a', 'residential', [-300, 0], [300, 0])], {}, shop('commercial')))
    .toMatchObject([{ rule: 'footway', found: '2.0 m to walk in', limit: 'at least 2.5 m' }]);
  expect(rules([street('a', 'residential', [-300, 0], [300, 0])], {}, shop('residential'))).toEqual([]);
  expect(rules([street('a', 'secondary', [-300, 0], [300, 0])], {}, shop('commercial'))).toEqual([]);
  expect(rules([street('a', 'residential', [-300, 0], [300, 0])])).toEqual([]);
});

it('a bend drawn with room for it passes the check', () => {
  flat();
  for (const type of ['main', 'secondary', 'residential'] as const) {
    const { path } = roundCorners([[-400, 0], [0, 0], [250, 300]], type);
    expect(rules([street('a', type, ...path)]), type).not.toContain('bend');
  }
});
