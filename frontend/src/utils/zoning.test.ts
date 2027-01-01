import { describe, it, expect } from 'vitest';
import {
  ZONING_CODE, ruleFor, buildableFootprint, permittedFloors, checkCompliance,
  developmentCapacity, parcelArea, Parcel
} from './zoning';
import { parcelFor, parcelsFor } from './parcels';
import { buildRoadNetwork, roadKeepOuts } from './roadNetwork';
import { STOREY_HEIGHT } from './buildingDimensions';
import { Location, Road, ZoneType } from '../types/city';
import { at, link as street } from './testStreets';

const link = (id: string, from: string, to: string, type: Road['type'] = 'main') => street(id, from, to, type);

/*
  Land and its rules.

  The inversion these fix: a building used to be a free-standing object with a
  size, and the roads and neighbours bent around it. Planning works the other
  way — land exists first, comes with rules, and the building is whatever fits.
  The test that matters most is that the rules actually bind: a plot that gets
  smaller must permit less building on it.
*/

const plot = (over: Partial<Parcel> = {}): Parcel => ({
  x: 0, z: 0, width: 60, depth: 60, frontage: 'north', ...over
});

describe('the zoning code', () => {
  it('covers every zone the app can assign', () => {
    // A zone with no rule would silently inherit whatever the default was,
    // which is how a park ends up permitting a tower.
    const zones: ZoneType[] = [
      'residential', 'industrial', 'commercial', 'healthcare', 'education',
      'government', 'transportation', 'green', 'admin', 'research',
      'conference', 'cafeteria', 'clinic', 'parking', 'security'
    ];
    for (const zone of zones) expect(ZONING_CODE[zone]).toBeDefined();
  });

  it('permits more intensity in the commercial core than in housing', () => {
    expect(ZONING_CODE.commercial.maxFloorAreaRatio)
      .toBeGreaterThan(ZONING_CODE.residential.maxFloorAreaRatio);
  });

  it('keeps green space effectively unbuildable', () => {
    expect(ZONING_CODE.green.maxCoverage).toBeLessThan(0.1);
  });

  it('falls back to a real rule for a location with no zone', () => {
    expect(ruleFor({ zone: undefined })).toBeDefined();
    expect(ruleFor({ zone: undefined }).maxFloorAreaRatio).toBeGreaterThan(0);
  });
});

describe('buildableFootprint', () => {
  it('takes the setbacks off the parcel', () => {
    const rule = { ...ZONING_CODE.commercial, maxCoverage: 1, frontSetback: 10, sideSetback: 5 };
    const { width, depth } = buildableFootprint(plot({ width: 60, depth: 60 }), rule);

    expect(width).toBeCloseTo(60 - 2 * 5, 6);          // both flanks
    expect(depth).toBeCloseTo(60 - 10 - 5, 6);         // frontage plus rear
  });

  it('puts the deeper setback on whichever side faces the road', () => {
    const rule = { ...ZONING_CODE.commercial, maxCoverage: 1, frontSetback: 12, sideSetback: 3 };
    const facingNorth = buildableFootprint(plot({ frontage: 'north' }), rule);
    const facingEast = buildableFootprint(plot({ frontage: 'east' }), rule);

    expect(facingNorth.depth).toBeLessThan(facingNorth.width);
    expect(facingEast.width).toBeLessThan(facingEast.depth);
  });

  it('applies the coverage cap on top of the setbacks', () => {
    const rule = { ...ZONING_CODE.commercial, maxCoverage: 0.25, frontSetback: 0, sideSetback: 0 };
    const parcel = plot({ width: 40, depth: 40 });
    const { width, depth } = buildableFootprint(parcel, rule);

    expect(width * depth).toBeCloseTo(parcelArea(parcel) * 0.25, 4);
  });

  it('keeps the proportions the setbacks gave it when coverage binds', () => {
    // Shrinking one axis alone would turn a square plot's envelope into a
    // sliver that no building could use.
    const rule = { ...ZONING_CODE.commercial, maxCoverage: 0.2, frontSetback: 4, sideSetback: 4 };
    const before = buildableFootprint(plot(), { ...rule, maxCoverage: 1 });
    const after = buildableFootprint(plot(), rule);

    expect(after.width / after.depth).toBeCloseTo(before.width / before.depth, 6);
  });

  it('reports nothing buildable on a plot narrower than its own setbacks', () => {
    const rule = { ...ZONING_CODE.industrial, frontSetback: 20, sideSetback: 20 };
    const { width, depth } = buildableFootprint(plot({ width: 15, depth: 15 }), rule);

    expect(width).toBe(0);
    expect(depth).toBe(0);
  });
});

describe('permittedFloors', () => {
  it('trades footprint against height through the floor area budget', () => {
    /*
      The trade-off the app could not previously express. FAR is a budget of
      floorspace: squeeze the plate and the same allowance buys more storeys.
    */
    const parcel = plot({ width: 50, depth: 50 });
    const rule = { ...ZONING_CODE.commercial, maxHeight: 1000 };

    expect(permittedFloors(parcel, rule, 1250))
      .toBeGreaterThan(permittedFloors(parcel, rule, 2500));
  });

  it('lets the height cap bind where the floorspace budget would not', () => {
    const parcel = plot({ width: 200, depth: 200 });
    const rule = { ...ZONING_CODE.residential, maxFloorAreaRatio: 100 };

    expect(permittedFloors(parcel, rule, 400))
      .toBe(Math.floor(rule.maxHeight / STOREY_HEIGHT));
  });

  it('permits nothing on no footprint', () => {
    expect(permittedFloors(plot(), ZONING_CODE.commercial, 0)).toBe(0);
  });
});

describe('checkCompliance', () => {
  const tower = (floors: number, width = 30) => at('t', 0, 0, {
    design: { width, depth: width, floors }
  });

  it('passes a scheme inside the code', () => {
    expect(checkCompliance(tower(3, 20), plot()).breaches).toEqual([]);
  });

  it('names the rule a scheme breaks rather than just failing it', () => {
    // Half of planning is arguing about a breach, so the app has to say which.
    const breaches = checkCompliance(tower(40, 50), plot({ width: 60, depth: 60 })).breaches;
    expect(breaches.join(' ')).toMatch(/floor area ratio/);
  });

  it('flags a building that oversails its setback line', () => {
    const parcel = plot({ width: 30, depth: 30 });
    const breaches = checkCompliance(tower(1, 29), parcel).breaches;
    expect(breaches.join(' ')).toMatch(/setback/);
  });

  it('reports the ratios, not only a verdict', () => {
    const result = checkCompliance(tower(4, 20), plot({ width: 40, depth: 40 }));
    expect(result.floorArea).toBeCloseTo(20 * 20 * 4, 6);
    expect(result.floorAreaRatio).toBeCloseTo(1600 / 1600, 6);
    expect(result.coverage).toBeCloseTo(400 / 1600, 6);
  });

  it('holds a park to the green code, not the commercial one', () => {
    const park = at('p', 0, 0, {
      zone: 'green', design: { width: 30, depth: 30, floors: 3 }
    });
    expect(checkCompliance(park, plot()).breaches.length).toBeGreaterThan(0);
  });
});

describe('parcels follow the layout', () => {
  it('gives a crowded building less land than an isolated one', () => {
    /*
      The property that makes any of this mean anything: parcel area has to
      depend on the plan. If it did not, zoning would be a constant per
      building and moving things around would change nothing.
    */
    const crowded = [at('a', 0, 0), at('b', 40, 0), at('c', -40, 0), at('d', 0, 40), at('e', 0, -40)];
    const alone = [at('a', 0, 0)];

    const keepOuts: never[] = [];
    const tight = parcelFor(crowded[0], crowded, keepOuts);
    const roomy = parcelFor(alone[0], alone, keepOuts);

    expect(parcelArea(tight)).toBeLessThan(parcelArea(roomy));
  });

  it('stops the land at the kerb', () => {
    const locations = [at('a', 0, 0), at('b', 300, 0)];
    const network = buildRoadNetwork(locations, [link('r', 'a', 'b')], {});
    const keepOuts = roadKeepOuts(network);

    const withRoad = parcelFor(locations[0], locations, keepOuts);
    const withoutRoad = parcelFor(locations[0], locations, []);

    expect(parcelArea(withRoad)).toBeLessThanOrEqual(parcelArea(withoutRoad));
  });

  it('addresses the plot from the side the road is on', () => {
    // The frontage decides which boundary takes the deeper setback, so getting
    // it wrong pushes the building towards the road instead of away from it.
    const locations = [at('a', 0, 0)];
    const ends = [at('w', -200, 30), at('e', 200, 30)].map(l => l.id);
    const network = buildRoadNetwork(locations, [link('r', ends[0], ends[1])], {});
    const parcel = parcelFor(locations[0], locations, roadKeepOuts(network));

    expect(parcel.frontage).toBe('south');
  });

  it('leans the plot away from whatever is crowding it', () => {
    // A building hemmed in on one side has its land on the other; centring the
    // parcel on the building would throw that away.
    const locations = [at('a', 0, 0), at('near', 30, 0)];
    const parcel = parcelFor(locations[0], locations, []);

    expect(parcel.x).toBeLessThan(0);
  });

  it('always leaves a usable plot, even hemmed in', () => {
    const packed = [
      at('a', 0, 0), at('b', 12, 0), at('c', -12, 0), at('d', 0, 12), at('e', 0, -12)
    ];
    const parcel = parcelFor(packed[0], packed, []);

    expect(parcel.width).toBeGreaterThan(0);
    expect(parcel.depth).toBeGreaterThan(0);
    expect(Number.isFinite(parcelArea(parcel))).toBe(true);
  });

  it('gives every building in a real template a plot', async () => {
    const { cityPlanningData } = await import('../data/cityPlanningData');
    const network = buildRoadNetwork(
      cityPlanningData.locations, cityPlanningData.roads, {}
    );
    const parcels = parcelsFor(cityPlanningData.locations, network);

    expect(parcels.size).toBe(cityPlanningData.locations.length);
    for (const parcel of parcels.values()) {
      expect(parcelArea(parcel)).toBeGreaterThan(0);
    }
  });
});

describe('developmentCapacity', () => {
  it('measures what is built against what the land allows', () => {
    const entries = [
      { location: at('a', 0, 0, { design: { width: 20, depth: 20, floors: 2 } }), parcel: plot() },
      { location: at('b', 0, 0, { design: { width: 20, depth: 20, floors: 2 } }), parcel: plot() }
    ];

    const capacity = developmentCapacity(entries);
    expect(capacity.built).toBeCloseTo(2 * 20 * 20 * 2, 6);
    expect(capacity.permitted).toBeCloseTo(2 * parcelArea(plot()) * ZONING_CODE.commercial.maxFloorAreaRatio, 6);
    expect(capacity.utilisation).toBeCloseTo(capacity.built / capacity.permitted, 6);
  });

  it('reports no utilisation rather than dividing by nothing', () => {
    expect(developmentCapacity([]).utilisation).toBe(0);
  });
});

describe('the setback line', () => {
  const house = (x: number, z: number, width = 20, depth = 20) =>
    at('h', x, z, { design: { width, depth, floors: 2 } });
  const setback = (l: Location, p: Parcel) => checkCompliance(l, p).breaches.filter(b => /setback/.test(b));

  it('is about where a building stands, not only its size', () => {
    // Commercial: 4 m from the street to the north, 3 m from the rest.
    expect(setback(house(0, 0), plot())).toEqual([]);
    expect(setback(house(0, -16), plot())).toEqual([]);
    expect(setback(house(0, -18), plot())).toEqual(['stands 2.0 m over the setback line']);
    expect(setback(house(0, 17), plot())).toEqual([]);
    expect(setback(house(18, 0), plot())).toHaveLength(1);
  });

  it('turns with the plot', () => {
    const turned = { ...house(0, 0, 50, 20), design: { width: 50, depth: 20, floors: 2, angle: 45 } } as Location;
    const narrow = plot({ width: 60, depth: 30, angle: Math.PI / 4 });
    expect(setback(turned, narrow)).toEqual([]);
    expect(setback(turned, { ...narrow, angle: 0 })).toHaveLength(1);
  });

  it('is not what a building breaks by covering too much of its plot', () => {
    const wide = checkCompliance(house(0, 0.5, 52, 52), plot());
    expect(wide.breaches.some(b => /coverage/.test(b))).toBe(true);
    expect(setback(house(0, 0.5, 52, 52), plot())).toEqual([]);
  });

  it('does not apply to a park, which has no floorspace either', () => {
    const park = at('p', 20, 20, { type: 'Park', zone: 'green' });
    expect(checkCompliance(park, plot())).toMatchObject({ floorArea: 0, breaches: [] });
  });
});
