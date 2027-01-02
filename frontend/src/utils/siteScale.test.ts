import { afterEach, describe, expect, it } from 'vitest';
import { corporateCampusData } from '../data/corporateCampusData';
import { buildRoadNetwork } from './roadNetwork';
import { isSiteScale, SITE_SCALES, SiteScale } from './siteScale';
import { streetsBuilt } from './streetShapes';
import { GROUND_EXTENT, GROUND_SAMPLE, GROUND_SEGMENTS, PAINTED_EXTENT, setSiteScale } from './terrain';
import { TILE, tilesOf } from './tiles';
import { busiestTrips, Trip } from './tripModel';

afterEach(() => setSiteScale('district'));

describe('how big a site is', () => {
  it('sizes the ground to hold everything imported on it', () => {
    for (const scale of Object.keys(SITE_SCALES) as SiteScale[]) {
      setSiteScale(scale);
      expect(GROUND_EXTENT).toBe(GROUND_SAMPLE * GROUND_SEGMENTS);
      expect(PAINTED_EXTENT).toBeGreaterThan(2 * SITE_SCALES[scale].half);
      expect(GROUND_EXTENT).toBeGreaterThan(PAINTED_EXTENT);
    }
  });

  it('knows only its own names', () => {
    expect(isSiteScale('ward')).toBe(true);
    expect(isSiteScale('toString')).toBe(false);
    expect(isSiteScale(undefined)).toBe(false);
  });
});

describe('tiles', () => {
  const at = (p: [number, number]) => p;
  const spots: Array<[number, number]> = [[10, 10], [-10, 10], [390, 20], [1000, -1000]];

  it('leaves a district whole', () => {
    expect(tilesOf(spots, at)).toEqual([{ key: 'all', centre: null, side: TILE, items: spots }]);
    expect(tilesOf([], at)).toEqual([]);
  });

  it('files each thing once, in the square it stands in', () => {
    setSiteScale('ward');
    const tiles = tilesOf(spots, at);
    expect(tiles.flatMap(t => t.items)).toHaveLength(spots.length);
    expect(tiles).toHaveLength(3);
    for (const { centre, items } of tiles) {
      for (const [x, z] of items) {
        expect(Math.abs(x - centre![0])).toBeLessThanOrEqual(TILE / 2);
        expect(Math.abs(z - centre![1])).toBeLessThanOrEqual(TILE / 2);
      }
    }
  });
});

describe('streets after an edit', () => {
  const { locations, roads } = corporateCampusData;
  type Built = ReturnType<typeof streetsBuilt>;
  const vertices = (built: Built) => built.map(({ surfaces, markings, banks, footways }) =>
    [...surfaces.map(s => s.geometry), markings, ...banks, ...footways].map(g => g && Array.from(g.attributes.position.array)));

  /** Built on what was kept from the campus as it was, and built from nothing. */
  const bothWays = (nextRoads: typeof roads, nextLocations: typeof locations, epoch: number) => {
    const before = streetsBuilt(buildRoadNetwork(locations, roads, {}), locations, null, epoch);
    const next = buildRoadNetwork(nextLocations, nextRoads, {});
    const after = streetsBuilt(next, nextLocations, null, epoch);
    const fresh = streetsBuilt(next, nextLocations, null, epoch + 1);
    return { before, after, fresh };
  };

  it('are what building them all again gives', () => {
    const removed = bothWays(roads.slice(1), locations, 101);
    expect(vertices(removed.after)).toEqual(vertices(removed.fresh));
    const [first, ...others] = locations;
    const [x, y, z] = first.position;
    const moved = bothWays(roads, [{ ...first, position: [x + 6, y, z + 6] }, ...others], 111);
    expect(vertices(moved.after)).toEqual(vertices(moved.fresh));
  });

  it('are the very same shapes when nothing near them changed', () => {
    const { before, after } = bothWays(roads, [...locations], 121);
    after.forEach((street, i) => expect(street).toBe(before[i]));
  });
});

describe('trips to drive', () => {
  const trip = (fromId: string, toId: string, flow: number) => ({ fromId, toId, flow }) as Trip;

  it('keeps the busiest from every place', () => {
    const kept = busiestTrips([trip('a', 'b', 1), trip('a', 'c', 5), trip('a', 'd', 3), trip('b', 'a', 0.1)], 2);
    expect(kept.map(t => t.fromId + t.toId)).toEqual(['ac', 'ad', 'ba']);
  });
});
