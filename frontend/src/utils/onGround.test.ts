import { describe, expect, it } from 'vitest';
import type { Location, Road } from '../types/city';
import { onGround } from './onGround';
import { cityPlots, plotsOf } from './plots';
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
