import { describe, it, expect } from 'vitest';
import { selectVisibleCity } from './selectVisibleCity';
import { Location, Road } from '../types/city';

const loc = (id: string, zone?: string, over: Partial<Location> = {}): Location => ({
  id,
  name: id,
  type: 'Building',
  position: [0, 0, 0],
  description: '',
  zone: zone as Location['zone'],
  ...over
});

const road = (id: string): Road => ({
  id,
  path: [[0, 0], [100, 0]],
  distance: 100,
  type: 'main'
});

describe('selectVisibleCity', () => {
  it('shows only locations in the active sectors', () => {
    const locations = [loc('a', 'commercial'), loc('b', 'healthcare'), loc('c', 'green')];
    const { locations: visible } = selectVisibleCity(locations, [], ['commercial', 'green']);
    expect(visible.map(l => l.id)).toEqual(['a', 'c']);
  });

  it('always shows a location with no zone', () => {
    // Regression: a freshly placed building has no zone until it adopts one,
    // and the old filter dropped it immediately, so placement looked broken.
    const locations = [loc('placed', undefined), loc('a', 'commercial')];
    const { locations: visible } = selectVisibleCity(locations, [], ['healthcare']);
    expect(visible.map(l => l.id)).toEqual(['placed']);
  });

  it('gives the same array for the same city, so nothing built from it is built twice', () => {
    const locations = [loc('a', 'commercial'), loc('b', 'healthcare')];
    const first = selectVisibleCity(locations, [], ['commercial']).locations;
    expect(selectVisibleCity(locations, [], ['commercial']).locations).toBe(first);
    expect(selectVisibleCity(locations, [], ['healthcare']).locations.map(l => l.id)).toEqual(['b']);
  });

  it('shows zone-less locations even when no sectors are active', () => {
    const { locations: visible } = selectVisibleCity([loc('placed', undefined)], [], []);
    expect(visible).toHaveLength(1);
  });

  it('keeps every street, whichever sectors are on', () => {
    // Streets are the ground plan; switching a sector off empties its plots.
    const locations = [loc('a', 'commercial')];
    expect(selectVisibleCity(locations, [road('r')], []).roads.map(r => r.id)).toEqual(['r']);
  });

  it('returns empty results for an empty city', () => {
    expect(selectVisibleCity([], [], ['commercial'])).toEqual({ locations: [], roads: [] });
  });

  it('does not mutate its inputs', () => {
    const locations = [loc('a', 'commercial'), loc('b', 'green')];
    const roads = [road('ab')];
    const locSnapshot = JSON.stringify(locations);
    const roadSnapshot = JSON.stringify(roads);

    selectVisibleCity(locations, roads, ['commercial']);

    expect(JSON.stringify(locations)).toBe(locSnapshot);
    expect(JSON.stringify(roads)).toBe(roadSnapshot);
  });
});
