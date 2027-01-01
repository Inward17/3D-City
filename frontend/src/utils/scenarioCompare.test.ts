import { describe, it, expect } from 'vitest';
import {
  summarise, compareScenarios, isImprovement
} from './scenarioCompare';
import { Location, Road } from '../types/city';
import { at, link as street } from './testStreets';

const link = (id: string, from: string, to: string, type: Road['type'] = 'main') => street(id, from, to, type);

/*
  Comparing plans.

  A proposal only means something next to a baseline. The app could hold two
  versions from the moment scenarios existed, but nothing could say what the
  difference between them was — which is the only reason to have two.

  Every figure comes from a model that already exists: the assignment for
  travel, the zoning code for development, the terrain for buildability. A
  comparison with its own numbers could disagree with the rest of the app.
*/

/** A small but genuinely connected town, so the traffic model has work to do. */
const town = () => {
  const locations = [
    at('n', 0, -250), at('s', 0, 250), at('e', 250, 0), at('w', -250, 0)
  ];
  const roads = [
    link('ns', 'n', 's'), link('ew', 'e', 'w'),
    link('ne', 'n', 'e'), link('sw', 's', 'w')
  ];
  return { locations, roads };
};

describe('summarise', () => {
  it('measures a plan without being given anything else', () => {
    const { locations, roads } = town();
    const summary = summarise(locations, roads);

    expect(summary.buildings).toBe(4);
    expect(summary.roads).toBe(4);
    expect(summary.networkLength).toBeGreaterThan(0);
    expect(summary.floorArea).toBeGreaterThan(0);
  });

  it('counts carriageway once, not once per direction', () => {
    /*
      Links are directional, so a two-way street is two of them. Summing link
      lengths would report every road twice and halve the apparent density.
    */
    const locations = [at('a', -200, 0), at('b', 200, 0)];
    const summary = summarise(locations, [link('r', 'a', 'b')]);

    // Roads run edge to edge, so a little under the 400 m centre separation.
    expect(summary.networkLength).toBeGreaterThan(300);
    expect(summary.networkLength).toBeLessThan(420);
  });

  it('reports a mean speed that is distance over time', () => {
    /*
      The only honest way to state a network speed. Averaging link speeds
      weights a 40 m cul-de-sac the same as a kilometre of main road.
    */
    const { locations, roads } = town();
    const summary = summarise(locations, roads);

    if (summary.vehicleHours > 0) {
      expect(summary.meanSpeed).toBeCloseTo(summary.vehicleKm / summary.vehicleHours, 6);
      expect(summary.meanSpeed).toBeGreaterThan(1);
      expect(summary.meanSpeed).toBeLessThan(130);
    }
  });

  it('gives an empty plan zeroes rather than dividing by nothing', () => {
    const summary = summarise([], []);

    expect(summary.buildings).toBe(0);
    expect(summary.meanSpeed).toBe(0);
    expect(summary.overCapacityShare).toBe(0);
    expect(summary.landUtilisation).toBe(0);
    expect(Number.isFinite(summary.vehicleKm)).toBe(true);
  });

  it('sees more travel when there is more of a city to travel in', () => {
    const small = summarise(...Object.values(town()) as [Location[], Road[]]);

    const { locations, roads } = town();
    const bigger = summarise(
      locations.map(l => ({ ...l, design: { width: 40, depth: 40, floors: 12 } })),
      roads
    );

    // More floorspace means more people, and more people means more trips.
    expect(bigger.floorArea).toBeGreaterThan(small.floorArea);
    expect(bigger.vehicleKm).toBeGreaterThan(small.vehicleKm);
  });

  it('charges more travel time in rain than in clear weather', () => {
    // Weather is coupled to capacity, so it has to show up in the comparison
    // rather than being a decoration the summary ignores.
    const { locations, roads } = town();
    const clear = summarise(locations, roads, { weather: 'clear' });
    const wet = summarise(locations, roads, { weather: 'rain' });

    expect(wet.vehicleHours).toBeGreaterThan(clear.vehicleHours);
  });

  it('reads the zoning code for what the land would allow', () => {
    const { locations, roads } = town();
    const summary = summarise(locations, roads);

    expect(summary.permittedFloorArea).toBeGreaterThan(0);
    expect(summary.landUtilisation)
      .toBeCloseTo(summary.floorArea / summary.permittedFloorArea, 6);
  });
});

describe('compareScenarios', () => {
  it('reports what changed between two plans', () => {
    const { locations, roads } = town();
    const baseline = summarise(locations, roads);
    const variant = summarise(
      [...locations, at('extra', 150, 150)],
      [...roads, link('x', 'extra', 'e')]
    );

    const changes = compareScenarios(baseline, variant);
    const buildings = changes.find(c => c.key === 'buildings')!;

    expect(buildings.baseline).toBe(4);
    expect(buildings.variant).toBe(5);
    expect(buildings.delta).toBe(1);
    expect(buildings.relative).toBeCloseTo(0.25, 6);
  });

  it('puts the biggest movers first', () => {
    // A list of ten numbers nobody reads is not a comparison.
    const { locations, roads } = town();
    const changes = compareScenarios(
      summarise(locations, roads),
      summarise(locations.map(l => ({ ...l, design: { floors: 20 } })), roads)
    );

    for (let i = 1; i < changes.length; i++) {
      expect(Math.abs(changes[i - 1].relative ?? 0))
        .toBeGreaterThanOrEqual(Math.abs(changes[i].relative ?? 0));
    }
  });

  it('declines to state a percentage change from nothing', () => {
    // "Up 300%" from zero is not a fact about the plan.
    const empty = summarise([], []);
    const { locations, roads } = town();
    const built = summarise(locations, roads);

    const floorArea = compareScenarios(empty, built).find(c => c.key === 'floorArea')!;
    expect(floorArea.relative).toBeNull();
    expect(floorArea.delta).toBeGreaterThan(0);
  });

  it('covers every measure, changed or not', () => {
    const { locations, roads } = town();
    const summary = summarise(locations, roads);
    const changes = compareScenarios(summary, summary);

    expect(changes.length).toBeGreaterThanOrEqual(10);
    for (const change of changes) expect(change.delta).toBe(0);
  });
});

describe('isImprovement', () => {
  const change = (over: Partial<ReturnType<typeof compareScenarios>[number]>) => ({
    key: 'vehicleHours' as const, label: '', baseline: 10, variant: 10,
    delta: 0, relative: 0, betterWhen: 'lower' as const, unit: 'h', ...over
  });

  it('knows less travel time is better and more is worse', () => {
    expect(isImprovement(change({ delta: -5 }))).toBe(true);
    expect(isImprovement(change({ delta: 5 }))).toBe(false);
  });

  it('knows more floorspace is usually the point of a scheme', () => {
    expect(isImprovement(change({ betterWhen: 'higher', delta: 500 }))).toBe(true);
  });

  it('has no opinion where it should not', () => {
    /*
      More buildings is neither good nor bad without knowing what was wanted,
      and an app that claimed otherwise would be making the planner's argument
      for them.
    */
    expect(isImprovement(change({ betterWhen: 'neutral', delta: 3 }))).toBeNull();
    expect(isImprovement(change({ delta: 0 }))).toBeNull();
  });
});

describe('cutting part of a city off', () => {
  /** A street with four buildings on it, and a second one across it with two more. */
  const city = (joined: boolean) => {
    const locations = [
      at('a', -250, 20), at('b', -100, 20), at('c', 100, 20), at('d', 250, 20), at('p', 20, 300), at('q', 20, 400),
      at('w', -300, 0), at('e', 300, 0), at('n', 0, joined ? 0 : 200), at('s', 0, 500)
    ];
    const roads = [link('we', 'w', 'e'), link('ns', 'n', 's')];
    return summarise(locations.slice(0, 6), roads);
  };

  it('is counted, and its missing traffic is not called an improvement', () => {
    const [whole, cut] = [city(true), city(false)];
    expect([whole.cutOff, whole.unservedTrips]).toEqual([0, 0]);
    expect(cut.cutOff).toBe(2);
    expect(cut.unservedTrips).toBeGreaterThan(0);
    expect(cut.vehicleHours).toBeLessThan(whole.vehicleHours);

    const verdict = Object.fromEntries(compareScenarios(whole, cut).map(c => [c.key, isImprovement(c)]));
    expect(verdict).toMatchObject({ vehicleHours: null, vehicleKm: null, cutOff: false, unservedTrips: false });
  });

  it('a park adds no floorspace', () => {
    const { locations, roads } = town();
    const green = at('park', 40, 40, { type: 'Park', zone: 'green' });
    expect(summarise([...locations, green], roads).floorArea).toBe(summarise(locations, roads).floorArea);
  });
});
