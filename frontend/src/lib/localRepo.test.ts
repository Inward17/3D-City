import { describe, it, expect, beforeEach } from 'vitest';
import { localRepo, STORAGE_KEY } from './localRepo';
import { cityPlanningData } from '../data/cityPlanningData';

const across: Array<[number, number]> = [[-500, 400], [-500, 700]];

const readDb = () => JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');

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
    expect(readDb().seededSectors[project.id].sort()).toEqual(['commercial', 'healthcare']);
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
    expect(readDb().seededSectors[project.id].sort())
      .toEqual(['commercial', 'residential']);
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

    const db = readDb();
    expect(db.projects.find((p: { id: string }) => p.id === project.id)).toBeUndefined();
    expect(db.locations[project.id]).toBeUndefined();
    expect(db.roads[project.id]).toBeUndefined();
    expect(db.seededSectors[project.id]).toBeUndefined();
  });
});

describe('storage resilience', () => {
  it('recovers from corrupted storage instead of throwing', async () => {
    localStorage.setItem(STORAGE_KEY, '{not valid json');
    await expect(localRepo.listProjects()).resolves.toEqual([]);
  });

  it('tolerates a database written by an older version with no seededSectors', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ projects: [], locations: {}, roads: {} })
    );
    await expect(
      localRepo.ensureSectorLocations('missing-project', 'planning', ['commercial'])
    ).resolves.toBeTruthy();
  });
});

describe('incompatible projects', () => {
  const KEY = STORAGE_KEY;
  const stored = () => JSON.parse(localStorage.getItem(KEY)!);

  it('keeps every project the templates create', async () => {
    const sectors = [...new Set(cityPlanningData.locations.map(l => l.zone || ''))];
    await localRepo.createProject({ name: 'All', description: '', model_type: 'planning', sectors, theme: 'default' });
    await localRepo.createProject({ name: 'Campus', description: '', model_type: 'corporate', sectors: ['admin', 'cafeteria', 'clinic', 'conference', 'parking', 'research', 'security'], theme: 'default' });
    expect((await localRepo.listProjects()).map(p => p.name).sort()).toEqual(['All', 'Campus']);
  });

  it('removes a project with a road that has no line of its own, and its data', async () => {
    const good = await localRepo.createProject({ name: 'Good', description: '', model_type: 'planning', sectors: ['residential'], theme: 'default' });
    const bad = await localRepo.createProject({ name: 'Bad', description: '', model_type: 'planning', sectors: ['residential'], theme: 'default' });
    const db = stored();
    db.roads[bad.id] = [{ id: 'x', from: 'gone', to: 'also-gone', distance: 1, type: 'main' }];
    localStorage.setItem(KEY, JSON.stringify(db));

    expect((await localRepo.listProjects()).map(p => p.id)).toEqual([good.id]);
    expect(stored().roads[bad.id]).toBeUndefined();
    expect(stored().locations[bad.id]).toBeUndefined();
  });

  it('removes projects with an unknown type or an invalid position', async () => {
    const a = await localRepo.createProject({ name: 'A', description: '', model_type: 'planning', sectors: ['residential'], theme: 'default' });
    const b = await localRepo.createProject({ name: 'B', description: '', model_type: 'planning', sectors: ['residential'], theme: 'default' });
    const db = stored();
    db.projects.find((p: { id: string }) => p.id === a.id).model_type = 'legacy';
    db.locations[b.id] = [{ id: 'l', name: 'L', type: 'Building', position: [0, null, 0], description: '' }];
    localStorage.setItem(KEY, JSON.stringify(db));

    expect(await localRepo.listProjects()).toEqual([]);
  });
});
