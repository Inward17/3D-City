import { describe, it, expect } from 'vitest';
import {
  signalStopsAlong, nextRedLight, nextRedStop, SignalStop
} from './signalStops';
import { buildRoadNetwork } from './roadNetwork';
import { crossingKey } from './roadCrossings';
import {
  buildTripGraph, tripEnds, buildTrips, tripsToDrivablePaths
} from './tripModel';
import { isReleased } from './signalController';
import { Location, Road } from '../types/city';

/*
  Signals the driver can see.

  The assignment model has always charged Webster delay at signalised
  junctions, but nothing on screen ever stopped — vehicles sailed through the
  crossings the model was penalising them for. These measure the one thing the
  route did not carry: how far it is to each stop line.
*/

const at = (id: string, x: number, z: number): Location => ({
  id, name: id, type: 'Building', position: [x, 0, z],
  description: '', zone: 'commercial'
});

const link = (id: string, from: string, to: string): Road =>
  ({ id, from, to, distance: 400, type: 'main' });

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
  const paths = tripsToDrivablePaths(trips, fixture.network, fixture.locations);
  return paths.find(p => p.fromId === fromId && p.toId === toId) ?? paths[0];
};

describe('signalStopsAlong', () => {
  it('finds the junction a route drives through', () => {
    const fixture = crossroads('signals');
    const path = routeAcross(fixture, 'west', 'east');

    expect(signalStopsAlong(path, fixture.network).length).toBeGreaterThan(0);
  });

  it('puts the stop line before the junction, not on it', () => {
    // Waiting in the middle of the crossing is exactly what a stop line is for.
    const fixture = crossroads('signals');
    const path = routeAcross(fixture, 'west', 'east');
    const stops = signalStopsAlong(path, fixture.network);

    // The junction is at the centre, so roughly half way along the route.
    for (const stop of stops) {
      expect(stop.distance).toBeLessThan(path.length / 2);
      expect(stop.distance).toBeGreaterThan(0);
    }
  });

  it('reports one stop line per junction, not one per sample taken inside it', () => {
    const fixture = crossroads('signals');
    const path = routeAcross(fixture, 'west', 'east');

    // One signalised crossing on this network, so at most one stop on a route
    // that passes it once.
    expect(signalStopsAlong(path, fixture.network).length).toBeLessThanOrEqual(1);
  });

  it('ignores a junction that is not signalised', () => {
    /*
      A roundabout has no red phase — traffic gives way and keeps moving — and
      a bridge does not conflict at all. Holding vehicles at either would be
      inventing delay the network model never charged.
    */
    for (const style of ['roundabout', 'bridge'] as const) {
      const fixture = crossroads(style);
      const path = routeAcross(fixture, 'west', 'east');
      expect(signalStopsAlong(path, fixture.network)).toEqual([]);
    }
  });

  it('says nothing about a network with no signals at all', () => {
    const locations = [at('a', -200, 0), at('b', 200, 0)];
    const roads = [link('r', 'a', 'b')];
    const network = buildRoadNetwork(locations, roads, {});
    const trips = buildTrips(buildTripGraph(network), tripEnds(locations, 8), 1.4);
    const paths = tripsToDrivablePaths(trips, network, locations);

    expect(signalStopsAlong(paths[0], network)).toEqual([]);
  });

  it('returns the stops in the order they are met', () => {
    const fixture = crossroads('signals');
    const path = routeAcross(fixture, 'west', 'east');
    const stops = signalStopsAlong(path, fixture.network);

    for (let i = 1; i < stops.length; i++) {
      expect(stops[i].distance).toBeGreaterThanOrEqual(stops[i - 1].distance);
    }
  });

  it('puts the two streams through a junction on opposite stages', () => {
    // The one failure a signal cannot have. Both approaches green means two
    // conflicting streams released into the same space.
    const fixture = crossroads('signals');
    const across = signalStopsAlong(routeAcross(fixture, 'west', 'east'), fixture.network);
    const down = signalStopsAlong(routeAcross(fixture, 'north', 'south'), fixture.network);

    expect(across.length).toBeGreaterThan(0);
    expect(down.length).toBeGreaterThan(0);
    expect(across[0].phase).not.toBe(down[0].phase);

    {
      const bothMoving = (t: number) =>
        isReleased(t, across[0].phase) && isReleased(t, down[0].phase);

      for (let t = 0; t < 400; t += 0.5) expect(bothMoving(t)).toBe(false);
    }
  });
});

describe('which arm of the junction a vehicle waits on', () => {
  /*
    A queue at a signal is made of whatever is approaching that arm, not of
    vehicles that happen to share an origin and destination. Grouping by route
    put well under one vehicle in each queue — a few dozen vehicles across a
    couple of hundred routes means nothing ever has anybody in front of it, so
    no queue forms and the stopping is invisible.
  */
  it('gives two journeys approaching the same way the same arm', () => {
    const fixture = crossroads('signals');
    const west = signalStopsAlong(routeAcross(fixture, 'west', 'east'), fixture.network);
    const alsoWest = signalStopsAlong(routeAcross(fixture, 'west', 'east'), fixture.network);

    expect(west[0].arm).toBe(alsoWest[0].arm);
  });

  it('separates the two sides of the same road', () => {
    // Traffic waiting to go east must not queue behind traffic going west, or
    // one side of the road would be held by the other.
    const fixture = crossroads('signals');
    const eastbound = signalStopsAlong(routeAcross(fixture, 'west', 'east'), fixture.network);
    const westbound = signalStopsAlong(routeAcross(fixture, 'east', 'west'), fixture.network);

    expect(eastbound[0].arm).not.toBe(westbound[0].arm);
  });

  it('separates the crossing road from the one it crosses', () => {
    const fixture = crossroads('signals');
    const across = signalStopsAlong(routeAcross(fixture, 'west', 'east'), fixture.network);
    const down = signalStopsAlong(routeAcross(fixture, 'north', 'south'), fixture.network);

    expect(across[0].arm).not.toBe(down[0].arm);
  });

  it('names the junction it belongs to', () => {
    // So an arm at one junction can never be confused with an arm at another.
    const fixture = crossroads('signals');
    const stop = signalStopsAlong(routeAcross(fixture, 'west', 'east'), fixture.network)[0];

    expect(stop.arm).toContain(fixture.network.crossings[0].key);
  });
});

describe('nextRedStop', () => {
  it('returns the stop itself, not just how far away it is', () => {
    // The vehicle layer needs the arm: it decides which queue a vehicle joins.
    const stops: SignalStop[] = [{ distance: 100, phase: 0, arm: 'x#1' }];
    expect(nextRedStop(stops, 0, 0, () => false)?.arm).toBe('x#1');
  });

  it('reports nothing when the way is clear', () => {
    const stops: SignalStop[] = [{ distance: 100, phase: 0, arm: 'x#1' }];
    expect(nextRedStop(stops, 0, 0, () => true)).toBeNull();
    expect(nextRedStop(stops, 500, 0, () => false)).toBeNull();
  });
});

describe('nextRedLight', () => {
  const stops: SignalStop[] = [
    { distance: 100, phase: 0, arm: 'a~b#0' },
    { distance: 300, phase: 1, arm: 'c~d#2' }
  ];

  const alwaysRed = () => false;
  const alwaysGreen = () => true;

  it('holds traffic at the next red light ahead', () => {
    expect(nextRedLight(stops, 0, 0, alwaysRed)).toBe(100);
  });

  it('lets traffic through a green one', () => {
    // Treating a green light as a distant stopped vehicle would slow traffic
    // at every junction it passes, which is worse than not modelling it.
    expect(nextRedLight(stops, 0, 0, alwaysGreen)).toBeNull();
  });

  it('ignores a stop line already behind the vehicle', () => {
    expect(nextRedLight(stops, 150, 0, alwaysRed)).toBe(300);
  });

  it('reports nothing once every junction is passed', () => {
    expect(nextRedLight(stops, 400, 0, alwaysRed)).toBeNull();
  });

  it('reports nothing on a route with no signals', () => {
    expect(nextRedLight([], 0, 0, alwaysRed)).toBeNull();
  });

  it('only ever considers the nearest junction ahead', () => {
    /*
      A driver stops at the first red they come to. Looking past it to a
      further one — which may be on the other stage, and so red when this one
      is green — would hold traffic that ought to be moving.
    */
    const redOnlyFurther = (_t: number, phase: number) => phase === 0;
    expect(nextRedLight(stops, 0, 0, redOnlyFurther)).toBeNull();
  });
});
