// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, it, expect, beforeEach } from 'vitest';
import { incompatibility, localRepo, STORAGE_KEY, unreadLeftovers } from './localRepo';
import { cityPlanningData } from '../data/cityPlanningData';

const across: Array<[number, number]> = [[-500, 400], [-500, 700]];

const templateNamesFor = (sectors: string[]) =>
  cityPlanningData.locations
    .filter(l => sectors.includes(l.zone || ''))
    .map(l => l.name)
    .sort();

async function makeProject(sectors: string[]) {
  return localRepo.createProject({
    name: 'Test project',
    description: '',
    model_type: 'planning',
    sectors,
    theme: 'default'
  });
}

beforeEach(() => {
  localStorage.clear();
  globalThis.indexedDB = new IDBFactory();
});

describe('createProject', () => {
  it('seeds the template buildings for the chosen sectors', async () => {
    const project = await makeProject(['commercial']);
    const { locations } = await localRepo.getCityData(project.id);

    expect(locations.map(l => l.name).sort()).toEqual(templateNamesFor(['commercial']));
    expect(locations.every(l => l.id && l.id.length > 0)).toBe(true);
  });

  it('gives every seeded building a fresh id, not the template id', async () => {
    const project = await makeProject(['commercial']);
    const { locations } = await localRepo.getCityData(project.id);
    const templateIds = new Set(cityPlanningData.locations.map(l => l.id));

    // Route drawing needs stable stored ids; template ids exist only in the
    // static data and would not resolve.
    for (const loc of locations) {
      expect(templateIds.has(loc.id)).toBe(false);
    }
  });

  it('lays out every street, whichever sectors were chosen', async () => {
    const project = await makeProject(['commercial']);
    const { roads } = await localRepo.getCityData(project.id);

    expect(roads.map(r => r.name)).toEqual(cityPlanningData.roads.map(r => r.name));
    // Ids of its own, so two projects never share a crossing's key.
    const templateIds = new Set(cityPlanningData.roads.map(r => r.id));
    expect(roads.some(r => templateIds.has(r.id))).toBe(false);
  });

  it('records the chosen sectors as already seeded', async () => {
    const project = await makeProject(['commercial', 'healthcare']);
    for (const { id } of (await localRepo.getCityData(project.id)).locations) await localRepo.deleteLocation(project.id, id);
    const { locations } = await localRepo.ensureSectorLocations(project.id, 'planning', ['commercial', 'healthcare']);
    expect(locations).toEqual([]);
  });

  it('does not leak locations between projects', async () => {
    const a = await makeProject(['commercial']);
    const b = await makeProject(['healthcare']);

    const aData = await localRepo.getCityData(a.id);
    const bData = await localRepo.getCityData(b.id);

    expect(aData.locations.map(l => l.name).sort()).toEqual(templateNamesFor(['commercial']));
    expect(bData.locations.map(l => l.name).sort()).toEqual(templateNamesFor(['healthcare']));
  });
});

describe('ensureSectorLocations', () => {
  it('is a no-op for sectors that were already seeded', async () => {
    const project = await makeProject(['commercial']);
    const before = await localRepo.getCityData(project.id);

    const after = await localRepo.ensureSectorLocations(project.id, 'planning', ['commercial']);

    expect(after.locations).toHaveLength(before.locations.length);
    expect(after.locations.map(l => l.id).sort()).toEqual(before.locations.map(l => l.id).sort());
  });

  it('seeds a sector that is activated after creation', async () => {
    const project = await makeProject(['commercial']);
    const before = await localRepo.getCityData(project.id);

    const after = await localRepo.ensureSectorLocations(
      project.id,
      'planning',
      ['commercial', 'residential']
    );

    expect(after.locations.length).toBeGreaterThan(before.locations.length);
    expect(after.locations.map(l => l.name).sort())
      .toEqual(templateNamesFor(['commercial', 'residential']));
    const again = await localRepo.ensureSectorLocations(project.id, 'planning', ['commercial', 'residential']);
    expect(again.locations).toEqual(after.locations);
  });

  it('does not resurrect a deleted building on reload', async () => {
    // This is the regression: seeding "anything missing" silently re-added
    // buildings the user had deleted every time the project was reopened.
    const project = await makeProject(['commercial']);
    const { locations } = await localRepo.getCityData(project.id);
    const victim = locations[0];

    await localRepo.deleteLocation(project.id, victim.id);

    const reloaded = await localRepo.ensureSectorLocations(
      project.id,
      'planning',
      ['commercial']
    );

    expect(reloaded.locations.map(l => l.id)).not.toContain(victim.id);
    expect(reloaded.locations.map(l => l.name)).not.toContain(victim.name);
    expect(reloaded.locations).toHaveLength(locations.length - 1);
  });

  it('still keeps a deleted building gone when a new sector is added later', async () => {
    const project = await makeProject(['commercial']);
    const { locations } = await localRepo.getCityData(project.id);
    const victim = locations[0];
    await localRepo.deleteLocation(project.id, victim.id);

    const after = await localRepo.ensureSectorLocations(
      project.id,
      'planning',
      ['commercial', 'healthcare']
    );

    expect(after.locations.map(l => l.name)).not.toContain(victim.name);
    // ...but the newly activated sector did arrive.
    expect(after.locations.map(l => l.name))
      .toEqual(expect.arrayContaining(templateNamesFor(['healthcare'])));
  });

  it('leaves the plots a new street was built on empty', async () => {
    const project = await makeProject(['commercial']);
    const [x, , z] = cityPlanningData.locations.find(l => l.zone === 'healthcare')!.position;
    await localRepo.setStreets(project.id, { roads: [{ id: 'new', path: [[x, z - 60], [x, z + 60]], distance: 120, type: 'main' }], crossingStyles: {}, gradedRoads: [] });

    const { locations } = await localRepo.ensureSectorLocations(project.id, 'planning', ['commercial', 'healthcare']);
    expect(locations.some(l => l.position[0] === x && l.position[2] === z)).toBe(false);
    expect(locations.some(l => l.zone === 'healthcare')).toBe(true);
  });

  it('does not duplicate roads when re-run', async () => {
    const project = await makeProject(['commercial']);
    const first = await localRepo.ensureSectorLocations(project.id, 'planning', ['commercial']);
    const second = await localRepo.ensureSectorLocations(project.id, 'planning', ['commercial']);

    expect(second.roads).toHaveLength(first.roads.length);
  });
});

describe('addLocation / setStreets', () => {
  it('assigns an id and persists the location', async () => {
    const project = await makeProject(['commercial']);
    const created = await localRepo.addLocation(project.id, {
      name: 'New Hotel',
      type: 'Hotel',
      position: [10, 0, 20],
      description: '',
      color: '#38bdf8',
      zone: 'commercial'
    });

    expect(created.id).toBeTruthy();
    const { locations } = await localRepo.getCityData(project.id);
    expect(locations.map(l => l.id)).toContain(created.id);
  });

  it('persists the streets and what is filed under them together', async () => {
    const project = await makeProject(['commercial']);
    const streets = {
      roads: [{ id: 'r', path: across, distance: 300, type: 'main' as const }],
      crossingStyles: { 'r~s': 'bridge' as const }, gradedRoads: ['r']
    };
    await localRepo.setStreets(project.id, streets);
    expect(await localRepo.getCity(project.id)).toMatchObject(streets);
  });
});

describe('deleteLocation', () => {
  it('leaves the streets where they are', async () => {
    const project = await makeProject(['commercial']);
    const { locations, roads } = await localRepo.getCityData(project.id);

    await localRepo.deleteLocation(project.id, locations[0].id);

    const after = await localRepo.getCityData(project.id);
    expect(after.locations.map(l => l.id)).not.toContain(locations[0].id);
    expect(after.roads).toEqual(roads);
  });
});

describe('deleteProject', () => {
  it('clears the project data and its seeding record', async () => {
    const project = await makeProject(['commercial']);
    await localRepo.deleteProject(project.id);

    expect(await localRepo.listProjects()).toEqual([]);
    expect(await localRepo.getCity(project.id)).toEqual({ locations: [], roads: [], crossingStyles: {}, gradedRoads: [] });
    // Nothing is on record as seeded, so the sector would be filled again.
    expect((await localRepo.ensureSectorLocations(project.id, 'planning', ['commercial'])).locations).not.toEqual([]);
  });
});

describe('storage resilience', () => {
  it('recovers from corrupted storage instead of throwing', async () => {
    localStorage.setItem(STORAGE_KEY, '{not valid json');
    await expect(localRepo.listProjects()).resolves.toEqual([]);
    expect(unreadLeftovers()).toBe('{not valid json');
  });

  it('puts in a building whose first save failed, with its next change', async () => {
    const project = await makeProject(['commercial']);
    const missed = { id: 'm', name: 'M', type: 'Shop' as const, position: [0, 0, 0] as [number, number, number], description: '' };
    await localRepo.updateLocation(project.id, 'm', { design: { floors: 3 } }, missed);
    const { locations } = await localRepo.getCityData(project.id);
    expect(locations.find(l => l.id === 'm')).toEqual({ ...missed, design: { floors: 3 } });
  });

  it('keeps edits made at the same moment', async () => {
    const project = await makeProject(['commercial']);
    const { locations } = await localRepo.getCityData(project.id);
    const [a, b] = locations;
    await Promise.all([
      localRepo.deleteLocation(project.id, a.id), localRepo.setStreets(project.id, { roads: [], crossingStyles: {}, gradedRoads: ['r'] }),
      localRepo.updateLocation(project.id, b.id, { name: 'Renamed' })
    ]);
    const city = await localRepo.getCity(project.id);
    expect(city.locations).toHaveLength(locations.length - 1);
    expect(city.locations.find(l => l.id === b.id)?.name).toBe('Renamed');
    expect(city.gradedRoads).toEqual(['r']);
  });
});

describe('projects from before IndexedDB', () => {
  const road = { id: 'r', path: across, distance: 300, type: 'main' as const };
  const details = { description: '', model_type: 'planning' as const, sectors: ['commercial'], theme: 'default', created_at: '2026-01-01' };
  const building = { id: 'l', name: 'L', type: 'Building', position: [0, 0, 0], description: '' };

  it('are brought over once, and stay deleted afterwards', async () => {
    const city = { locations: [building], roads: [road], crossingStyles: { 'r~s': 'bridge' }, gradedRoads: ['r'] };
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      projects: [{ ...details, id: 'old', name: 'Old' }],
      locations: { old: city.locations }, roads: { old: city.roads }, seededSectors: { old: ['commercial'] },
      crossingStyles: { old: city.crossingStyles }, gradedRoads: { old: city.gradedRoads },
      versions: { old: [{ id: 'v', name: 'First', savedAt: '2026-01-02', city }] }
    }));
    expect((await localRepo.listProjects()).map(p => p.name)).toEqual(['Old']);
    expect(await localRepo.getCity('old')).toEqual(city);
    expect((await localRepo.listVersions('old')).map(v => v.name)).toEqual(['First']);
    expect((await localRepo.ensureSectorLocations('old', 'planning', ['commercial'])).locations).toHaveLength(1);
    await localRepo.deleteProject('old');
    expect(await localRepo.listProjects()).toEqual([]);
  });

  it('come over whole with their comments, and give back the room they took', async () => {
    const note = { id: '1', author: 'You', content: 'Hi', timestamp: '2026-01-01T00:00:00.000Z', type: 'note' };
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      projects: [{ ...details, id: 'old', name: 'Old' }], locations: { old: [building] }, roads: { old: [road] }
    }));
    localStorage.setItem('comments-l', JSON.stringify([note]));
    localStorage.setItem('theme', 'dark');
    expect((await localRepo.getCity('old')).comments).toEqual({ l: [note] });
    expect(Object.keys(localStorage)).toEqual(['theme']);
  });

  it('come over even when parts of them are damaged', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      projects: [{ ...details, id: 'a', name: 'A' }, { ...details, id: 'b', name: 'B' }, null],
      versions: { a: [{ name: 'no id' }, { id: 'v', name: 'V', savedAt: '2026-01-02', city: { locations: [], roads: [] } }], b: { not: 'a list' } }
    }));
    expect((await localRepo.listProjects()).map(p => p.id).sort()).toEqual(['a', 'b']);
    expect((await localRepo.listVersions('a')).map(v => v.id)).toEqual(['v']);
    // Kept, as not all of it came.
    expect(unreadLeftovers()).not.toBeNull();
  });

  it('come over without what older versions did not record', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ projects: [{ ...details, id: 'old', name: 'Old' }] }));
    expect(await localRepo.listProjects()).toHaveLength(1);
    expect((await localRepo.getCity('old')).gradedRoads).toEqual([]);
  });

  it('are listed apart, with their data kept, when they cannot be opened', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      projects: ['good', 'line', 'type', 'place'].map(id => ({
        ...details, id, name: id, model_type: id === 'type' ? 'legacy' : 'planning'
      })),
      locations: { place: [{ ...building, position: [0, null, 0] }] },
      roads: { good: [road], line: [{ id: 'x', from: 'gone', to: 'also-gone', distance: 1, type: 'main' }] }
    }));
    expect((await localRepo.listProjects()).map(p => p.id)).toEqual(['good']);
    const { unopenable } = await localRepo.listEveryProject();
    expect(unopenable.map(p => p.id).sort()).toEqual(['line', 'place', 'type']);
    expect(unopenable.every(p => p.reason)).toBe(true);
    expect((await localRepo.getCityData('line')).roads).toHaveLength(1);
    expect((await localRepo.getCityData('place')).locations).toHaveLength(1);
  });
});

describe('incompatible projects', () => {
  it('keeps every project the templates create', async () => {
    const sectors = [...new Set(cityPlanningData.locations.map(l => l.zone || ''))];
    await localRepo.createProject({ name: 'All', description: '', model_type: 'planning', sectors, theme: 'default' });
    await localRepo.createProject({ name: 'Campus', description: '', model_type: 'corporate', sectors: ['admin', 'cafeteria', 'clinic', 'conference', 'parking', 'research', 'security'], theme: 'default' });
    expect((await localRepo.listProjects()).map(p => p.name).sort()).toEqual(['All', 'Campus']);
  });

  it('says what is wrong with a project', () => {
    const project = { id: 'p', name: 'P', description: '', model_type: 'planning' as const, created_at: '' };
    expect(incompatibility(project, { locations: [], roads: [] })).toBeNull();
    expect(incompatibility(project, { locations: [], roads: [{ id: 'x', type: 'main' } as never] })).toContain('no line');
  });
});
