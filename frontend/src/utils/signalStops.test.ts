import { describe, it, expect } from 'vitest';
import { corridorSection } from './corridor';
import { stopBarDistance } from './junctionMarkings';
import { junctionsAlong } from './signalStops';
import { buildRoadNetwork } from './roadNetwork';
import { crossingKey } from './roadCrossings';
import {
  buildTripGraph, tripEnds, buildTrips, tripsToDrivablePaths
} from './tripModel';
import { isReleased } from './signalController';
import { Road } from '../types/city';
import { at, link as street } from './testStreets';

const link = (id: string, from: string, to: string, type: Road['type'] = 'main') => street(id, from, to, type);

/*
  Signals the driver can see.

  The assignment model has always charged Webster delay at signalised
  junctions, but nothing on screen ever stopped — vehicles sailed through the
  crossings the model was penalising them for. These measure the one thing the
  route did not carry: how far it is to each stop line.
*/

const crossroads = (style: 'signals' | 'roundabout' | 'bridge') => {
  const locations = [
    at('west', -300, 0), at('east', 300, 0),
    at('north', 0, -300), at('south', 0, 300)
  ];
  const roads = [link('ew', 'west', 'east'), link('ns', 'north', 'south')];
  return {
    locations,
    roads,
    network: buildRoadNetwork(locations, roads, {
      [crossingKey('ew', 'ns')]: style
    })
  };
};

/** A drivable route between two of the fixture's buildings. */
const routeAcross = (
  fixture: ReturnType<typeof crossroads>,
  fromId: string,
  toId: string
) => {
  const trips = buildTrips(
    buildTripGraph(fixture.network), tripEnds(fixture.locations, 8), 1.4
  );
  const paths = tripsToDrivablePaths(trips, fixture.network);
  return paths.find(p => p.fromId === fromId && p.toId === toId) ?? paths[0];
};

const passes = (style: Parameters<typeof crossroads>[0], from: string, to: string) => {
  const fixture = crossroads(style);
  const path = routeAcross(fixture, from, to);
  return { path, passes: junctionsAlong(path, fixture.network) };
};

describe('junctionsAlong', () => {
  it('finds the junction a route drives through once, with the line before it and the way out after', () => {
    for (const style of ['signals', 'roundabout'] as const) {
      const { path, passes: [pass, ...more] } = passes(style, 'west', 'east');
      expect(more).toEqual([]);
      // The junction is half way along the route.
      expect(pass.enter).toBeGreaterThan(0);
      expect(pass.enter).toBeLessThan(path.length / 2);
      expect(pass.leave).toBeGreaterThan(path.length / 2);
    }
  });

  it('waits behind the painted bar', () => {
    const { path, passes: [pass] } = passes('signals', 'west', 'east');
    const bar = stopBarDistance(corridorSection('main').edge);
    expect(Math.abs(path.curve.getPointAt(pass.enter / path.length).x)).toBeLessThanOrEqual(bar);
    expect(Math.abs(path.curve.getPointAt(pass.enter / path.length).x)).toBeGreaterThan(bar - 2.1);
  });

  it('has lights only where there are lights, and nothing to wait for at a bridge', () => {
    expect(passes('roundabout', 'west', 'east').passes[0].phase).toBeNull();
    expect(passes('bridge', 'west', 'east').passes).toEqual([]);
  });

  it('never releases two streams that cross at once, and both ways along a street together', () => {
    const [across, back, down] = [['west', 'east'], ['east', 'west'], ['north', 'south']]
      .map(([from, to]) => passes('signals', from, to).passes[0].phase!);
    expect(across).toBe(back);
    for (let t = 0; t < 400; t += 0.5) expect(isReleased(t, across) && isReleased(t, down)).toBe(false);
  });
});
