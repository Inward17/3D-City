import { describe, it, expect } from 'vitest';
import type { Road } from '../types/city';
import { nearestCentre } from './corridor';
import { editProblem, planCrossings, streetProblem } from './drawStreet';
import { carryStyles, cornersOf, reshapeStreet, roundCorners, splitStreet } from './editStreet';
import { tightestBend } from './irc';
import { at } from './testStreets';
import { crossingKey } from './roadCrossings';
import { buildRoadNetwork } from './roadNetwork';
import { nearestOnStreet, PlanPoint, streetLength } from './streets';

const street = (id: string, ...path: PlanPoint[]): Road =>
  ({ id, name: id, type: 'secondary', path, distance: streetLength(path) });

describe('a bend', () => {
  it('is an arc wide enough for the street, from end to end', () => {
    const { path, tight } = roundCorners([[0, 0], [100, 0], [100, 100]], 'main');
    expect(tight).toBe(false);
    expect([path[0], path[path.length - 1]]).toEqual([[0, 0], [100, 100]]);
    // The design speed asks for 130 m. There is room for 100.
    const arc = path.slice(1, -1);
    expect(arc.length).toBeGreaterThan(8);
    // Same distance from its centre all the way round, inside the corner.
    for (const [x, z] of arc) expect(Math.hypot(x, z - 100)).toBeCloseTo(100, 6);
  });

  it('goes tighter round a building the wide arc would hit, and is flagged for it', () => {
    const corners: PlanPoint[] = [[-300, 0], [0, 0], [0, 300]];
    const wide = roundCorners(corners, 'main').path;
    const middle = wide[Math.floor(wide.length / 2)];
    const shop = at('shop', ...middle, { design: { width: 8, depth: 8 } });
    expect(streetProblem(corners, 'main', [shop], [])).toBeNull();
    const { path } = roundCorners(corners, 'main', [shop]);
    expect(nearestOnStreet(path, ...middle).distance).toBeGreaterThan(5);
    expect(tightestBend(path).radius).toBeLessThan(tightestBend(wide).radius);
    // On the corner itself there is no way round.
    expect(streetProblem(corners, 'main', [at('tower', -100, 0)], [])).toMatch(/tower is in the way/);
  });

  it('is refused with no room for it, or doubling back', () => {
    expect(streetProblem([[0, 0], [100, 0], [100, 8]], 'main', [], [])).toMatch(/too sharp/);
    expect(streetProblem([[0, 0], [100, 0], [0, 5]], 'main', [], [])).toMatch(/too sharp/);
    expect(streetProblem([[0, 0], [200, 0], [200, 100], [100, 100], [100, -100]], 'secondary', [], []))
      .toMatch(/into itself/);
    expect(streetProblem([[0, 0], [100, 0], [100, 100], [200, 100]], 'main', [], [])).toBeNull();
  });
});

describe('streets that meet more than once', () => {
  const loop = street('loop', [-100, 0], [-100, 150], [100, 150], [100, 0]);
  const line = street('line', [-200, 60], [200, 60]);

  it('make a junction each time, told apart', () => {
    expect(planCrossings([loop, line]).map(c => c.key)).toEqual(['line~loop', 'line~loop~2']);
    const network = buildRoadNetwork([], [loop, line], { 'line~loop~2': 'bridge' });
    expect(network.crossings.map(c => c.style)).toEqual(['signals', 'bridge']);
  });

  it('still cross when they also share an end', () => {
    expect(planCrossings([street('a', [0, 0], [300, 0]), street('b', [0, 0], [0, 100], [200, 100], [200, -100])])).toHaveLength(1);
  });
});

describe('reshaping', () => {
  const main = street('main', [-200, 0], [200, 0]);
  const stem = street('stem', [0, 0], [0, 200]);
  const next = street('next', [200, 0], [400, 0]);
  const roads = [main, stem, next];

  it('brings along the streets that end on it', () => {
    const changed = reshapeStreet(roads, 'main', [[-200, 0], [0, 60], [200, 40]]);
    expect(changed.map(r => r.id)).toEqual(['main', 'stem', 'next']);
    expect(changed[2].path[0]).toEqual([200, 40]);
    const all = roads.map(r => changed.find(c => c.id === r.id) ?? r);
    expect(planCrossings(all).map(c => c.key)).toEqual([crossingKey('main', 'stem')]);
    expect(editProblem(changed, [], roads)).toBeNull();
  });

  it('refuses only what the change made wrong', () => {
    const close = [street('a', [0, -200], [0, 200]), street('b', [20, -200], [20, 200]), street('c', [-200, 0], [200, 0])];
    expect(editProblem(reshapeStreet(close, 'c', [[-200, 0], [210, 0]]), [], close)).toBeNull();
    expect(editProblem(reshapeStreet(roads, 'main', [[-200, 0], [0, 60], [0, 40], [200, 0]]), [], roads)).toMatch(/too sharp/);
  });

  it('gives a mapped street a few points to hold, near its line', () => {
    const curve = street('curve', ...Array.from({ length: 41 }, (_, i): PlanPoint => [i * 5, 30 * Math.sin(i / 13)]));
    expect(cornersOf(curve).length).toBeLessThan(10);
    expect(cornersOf(curve)[0]).toEqual(curve.path[0]);
  });
});

describe('splitting', () => {
  // Ids chosen so the new part sorts after the street it crosses.
  const long = street('a', [-300, 0], [300, 0]);
  const roads = [long, street('m', [-200, -100], [-200, 100]), street('n', [200, -100], [200, 100])];
  const styles = { 'a~n': 'bridge', 'a~m': 'roundabout' } as const;
  const parts = splitStreet(roads, 'a', [0, 9], 'z', styles) as [Road, Road];
  const after = [...parts, roads[1], roads[2]];

  it('leaves two streets on the same line, joined', () => {
    expect(parts.map(p => [p.id, p.path])).toEqual([['a', [[-300, 0], [0, 0]]], ['z', [[0, 0], [300, 0]]]]);
    expect(planCrossings(after)).toHaveLength(2);
  });

  it('keeps each junction as it was, with the same street on top', () => {
    const carried = carryStyles(roads, after, styles, { z: 'a' });
    expect(carried).toEqual({ 'a~m': 'roundabout', 'n~z': 'underpass' });
    expect(planCrossings(after, carried).find(c => c.key === 'n~z')?.overId).toBe('z');
  });

  it('arrives at the join at one height, whatever is built near it', () => {
    const near = [street('a', [-300, 0], [150, 0]), street('z', [150, 0], [400, 0]), roads[2]];
    const { roads: built } = buildRoadNetwork([], near, { 'n~z': 'underpass' });
    const [a, z] = built.map(r => nearestCentre([r.path], 150, 0)!.y);
    expect(Math.abs(a - z)).toBeLessThan(0.02);
  });

  it('refuses near an end, a junction or a bridge', () => {
    expect(splitStreet(roads, 'a', [-290, 0], 'z', {})).toMatch(/either end/);
    expect(splitStreet(roads, 'a', [-190, 0], 'z', {})).toMatch(/a junction/);
    expect(splitStreet(roads, 'a', [140, 0], 'z', styles)).toMatch(/ramps/);
  });

  it('refuses inside a bend, and keeps the corner on its own side of the cut', () => {
    const corners: PlanPoint[] = [[0, 0], [300, 0], [300, 300]];
    const bent: Road = { ...street('a', ...roundCorners(corners, 'secondary').path), corners };
    expect(splitStreet([bent], 'a', [280, 20], 'z', {})).toMatch(/bend/);
    const [first, second] = splitStreet([bent], 'a', [150, 0], 'z', {}) as [Road, Road];
    expect(first.corners).toEqual([[0, 0], [150, 0]]);
    expect(second.corners).toEqual([[150, 0], [300, 0], [300, 300]]);
    // Drawn again from its corners, the part is where it was.
    const again = roundCorners(second.corners!, 'secondary').path;
    for (const [x, z] of again) expect(nearestOnStreet(bent.path, x, z).distance).toBeLessThan(0.1);
  });
});
