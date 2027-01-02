import { describe, expect, it } from 'vitest';
import type { Location, Road } from '../types/city';
import { parcelFor, parcelsFor } from './parcels';
import { buildRoadNetwork, roadKeepOuts } from './roadNetwork';

describe('parcelsFor', () => {
  it('gives each building the land it would get if every other one were asked', () => {
    // No loop of streets, so no blocks: every building's land is measured out.
    const roads: Road[] = [
      { id: 'a', path: [[-400, 0], [400, 0]], type: 'main', distance: 800 },
      { id: 'b', path: [[0, 0], [0, 400]], type: 'residential', distance: 400 }
    ];
    const locations: Location[] = Array.from({ length: 60 }, (_, i) => ({
      id: `l${i}`, name: '', type: 'Shop', description: '',
      position: [((i * 97) % 760) - 380, 0, 25 + ((i * 61) % 330)]
    }));
    const network = buildRoadNetwork(locations, roads, {}, []);
    const keepOuts = roadKeepOuts(network);

    const all = parcelsFor(locations, network);
    expect(all.size).toBe(60);
    for (const l of locations) expect(all.get(l.id)).toEqual(parcelFor(l, locations, keepOuts));
  });
});
