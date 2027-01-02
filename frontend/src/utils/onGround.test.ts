import { describe, expect, it } from 'vitest';
import type { Location, Road } from '../types/city';
import { onGround } from './onGround';
import { cityPlots, facing, facingBy, plotsOf } from './plots';
import { buildRoadNetwork, withBuildings } from './roadNetwork';

const street = (id: string, path: Road['path']): Road => ({ id, path, type: 'secondary', distance: 0 });
// Two blocks side by side.
const roads = [
  street('n', [[-200, -80], [200, -80]]), street('s', [[-200, 80], [200, 80]]),
  street('w', [[-160, -120], [-160, 120]]), street('m', [[0, -120], [0, 120]]), street('e', [[160, -120], [160, 120]])
];
const shop = (id: string, x: number, z: number, design?: Location['design']): Location =>
  ({ id, name: '', type: 'Shop', position: [x, 0, z], description: '', design });
const city = [shop('a', -100, -40), shop('b', -60, 40), shop('c', 70, -40), shop('d', 110, 40)];
const build = (buildings: Location[], styles = {}) => buildRoadNetwork(buildings, roads, styles, []);

describe('onGround', () => {
  it('is the same list while nothing on the ground changes', () => {
    const before = onGround(city);
    expect(onGround(city.map(l => (l.id === 'a' ? { ...l, name: 'New', design: { floors: 9 } } : l)))).toBe(before);
    const wider = city.map(l => (l.id === 'a' ? { ...l, design: { width: 31 } } : l));
    expect(onGround(wider)).toBe(wider);
  });
});

describe('an edit, against laying the city out afresh', () => {
  const network = build(city);

  it.each([
    ['taken away', city.slice(1)],
    ['added', [...city, shop('f', 60, 40)]],
    ['moved', [shop('a', -60, -40), ...city.slice(1)]]
  ])('gives the same streets with a building %s', (_, next) => {
    const quick = withBuildings(network, city, next)!;
    expect(quick.roads).toBe(network.roads);
    const fresh = build(next);
    expect(quick.links).toEqual(fresh.links);
    expect(quick.access).toEqual(fresh.access);
    expect(quick.crossings).toEqual(fresh.crossings);
  });

  it('lays the streets out again when a roundabout gains or loses room', () => {
    const corner = [...city, shop('f', 16, -64, { width: 10, depth: 10 })];
    expect(build(corner).crossings).not.toEqual(network.crossings);
    expect(withBuildings(network, city, corner)).toBeNull();
    expect(withBuildings(build(corner), corner, city)).toBeNull();
  });

  it('divides only the block that changed, as it would be from nothing', () => {
    const before = cityPlots(network, city);
    const next = city.slice(1);
    const after = cityPlots(network, next);
    const inEast = (plots: typeof before) => plots.filter(p => p.ring.every(c => c.x > 0));
    expect(inEast(after).length).toBeGreaterThan(0);
    expect(inEast(after).every(p => before.includes(p))).toBe(true);
    // Another city in between, so that nothing is kept.
    plotsOf([], []);
    expect(cityPlots(network, next)).toEqual(after);
  });
});

describe('street edits one after another', () => {
  // The same draws every run.
  let seed = 7;
  const draw = (below: number) => (seed = (seed * 16807) % 2147483647) % below;
  const line = (i: number, across: boolean): Road => ({
    ...street(`${across ? 'h' : 'v'}${i}`, across ? [[-300, i * 90], [300, i * 90]] : [[i * 110, -250], [i * 110, 250]]),
    type: i === 0 ? 'main' : 'secondary'
  });
  const start = [-2, -1, 0, 1, 2].flatMap(i => [line(i, true), line(i, false)]);
  const buildings = Array.from({ length: 60 }, (_, i) =>
    shop(`b${i}`, draw(600) - 300, draw(500) - 250, { width: 12, depth: 9 }));
  const nudge = (r: Road): Road => ({
    ...r, path: r.path.map(([x, z], i) => (i === 0 ? [x + draw(80) - 40, z + draw(80) - 40] : [x, z]))
  });
  const edits: Array<(roads: Road[]) => Road[]> = [
    roads => { const k = draw(roads.length); return roads.map((r, i) => (i === k ? nudge(r) : r)); },
    roads => { const k = draw(roads.length); return roads.filter((_, i) => i !== k); },
    roads => [...roads, nudge({ ...line(0, true), id: `new${draw(1e6)}` })],
    roads => { const k = draw(roads.length); return roads.map((r, i) => (i === k ? { ...r, type: 'residential' } : r)); },
    roads => [...roads].reverse()
  ];
  // Copies, which nothing kept from before is known by.
  const all = (roads: Road[], own: Location[]) => {
    const network = buildRoadNetwork(own, roads, { 'h0~v0': 'roundabout', 'h1~v1': 'bridge' }, ['h2']);
    const turnOf = facingBy(roads);
    return { network, plots: cityPlots(network, own), turns: own.map(turnOf) };
  };

  it('leaves the city just as it would be laid out afresh', () => {
    let roads = start;
    all(roads, buildings);
    for (let step = 0; step < 25; step++) {
      const before = roads;
      roads = edits[step % edits.length](roads);
      const kept = all(roads, buildings);
      expect(kept.turns).toEqual(buildings.map(b => facing(b, roads)));
      expect(all(structuredClone(roads), structuredClone(buildings))).toEqual(kept);
      // Back on the city as it was before the copies, for the next edit to start from.
      all(before, buildings);
      all(roads, buildings);
    }
  });
});
