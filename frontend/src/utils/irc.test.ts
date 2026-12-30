import { afterEach, describe, expect, it } from 'vitest';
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
    expect(tightestBend(roundCorners([[0, 0], [100, 0], [100, 100]], 'secondary').path).radius).toBeLessThan(20);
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
    expect(rules([street('a', 'secondary', ...line)])).toEqual([]);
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
    expect(check(block, { 'a~b': 'bridge' })).toMatchObject([{ rule: 'ramp', roadId: 'a' }]);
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
    expect(cross('residential')).toEqual(['roundabout']);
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
