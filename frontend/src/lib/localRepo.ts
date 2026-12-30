/**
 * Browser-local storage for the whole app: projects, locations and roads, each
 * keyed by project id.
 *
 * This is the only persistence layer. The app previously also carried a
 * Supabase client behind a DEMO_MODE flag, but that path required env vars that
 * only existed on the developer's machine — the deployed build threw
 * "Missing VITE_SUPABASE_URL environment variable" at module load and never
 * started. Since the flag had been pinned to local storage throughout, the
 * remote path was removed rather than repaired.
 *
 * Everything is synchronous under the hood but exposed as promises, so swapping
 * in a real backend later means changing this file and nothing else.
 */
import { Location, Road } from '../types/city';
import { cityPlanningData } from '../data/cityPlanningData';
import { corporateCampusData } from '../data/corporateCampusData';
import { findCollision, footprintOf } from '../utils/buildingCollision';
import { buildingOn, streetKeepOuts, validStreet } from '../utils/streets';
import type { CrossingStyle } from '../utils/roadCrossings';
import type { PlanVersion, StoredCity } from './planFile';
import { demStore } from './demStore';

/**
 * v2: roads became streets with lines of their own. A v1 city's roads ran
 * between buildings and have no line to draw, so its projects are not read; the
 * old entry is left where it is.
 */
export const STORAGE_KEY = 'city3d.demo.v2';

/**
 * Owner recorded on locally created projects.
 *
 * The app has no accounts: everything lives in this browser. The field is kept
 * so stored projects still carry an owner if a real backend is added later.
 */
export const LOCAL_USER_ID = 'local-user';

export interface StoredProject {
  id: string;
  user_id?: string;
  name: string;
  description: string;
  model_type: 'planning' | 'corporate';
  sectors?: string[];
  theme?: string;
  center_lat?: number;
  center_lng?: number;
  zoom?: number;
  created_at: string;
  updated_at?: string;
}

interface DemoDatabase {
  projects: StoredProject[];
  locations: Record<string, Location[]>;
  roads: Record<string, Road[]>;
  /**
   * Sectors already seeded from the template, per project.
   *
   * Without this, "seed anything missing" would resurrect buildings the user
   * deleted the next time the project was opened.
   */
  seededSectors: Record<string, string[]>;
  /** How each road crossing is resolved, per project, keyed by crossingKey(). */
  crossingStyles: Record<string, Record<string, CrossingStyle>>;
  /** Roads regraded to a buildable gradient, per project, as road ids. */
  gradedRoads: Record<string, string[]>;
  /** Layouts kept under a name, per project, oldest first. */
  versions: Record<string, PlanVersion[]>;
}

const emptyDb = (): DemoDatabase => ({
  projects: [],
  locations: {},
  roads: {},
  seededSectors: {},
  crossingStyles: {},
  gradedRoads: {},
  versions: {}
});

function read(): DemoDatabase {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyDb();
    const parsed = JSON.parse(raw) as Partial<DemoDatabase>;
    return {
      projects: parsed.projects ?? [],
      locations: parsed.locations ?? {},
      roads: parsed.roads ?? {},
      seededSectors: parsed.seededSectors ?? {},
      crossingStyles: parsed.crossingStyles ?? {},
      // Absent in projects saved before regrading existed, which simply means
      // nothing has been graded yet.
      gradedRoads: parsed.gradedRoads ?? {},
      versions: parsed.versions ?? {}
    };
  } catch {
    // Corrupted or unavailable storage shouldn't hard-fail the app.
    return emptyDb();
  }
}

/**
 * As write, for when the person asked for something to be kept: saying "saved"
 * over a browser that refused would lose their work.
 */
function writeOrThrow(db: DemoDatabase) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    throw new Error('This browser has no room left. Export the plan to a file, or delete a project or version.');
  }
}

/** Forget everything kept about a project's city. */
function dropCity(db: DemoDatabase, id: string) {
  delete db.locations[id];
  delete db.roads[id];
  delete db.seededSectors[id];
  delete db.crossingStyles[id];
  delete db.gradedRoads[id];
  delete db.versions[id];
}

function putCity(db: DemoDatabase, id: string, city: StoredCity) {
  db.locations[id] = city.locations;
  db.roads[id] = city.roads;
  db.crossingStyles[id] = city.crossingStyles;
  db.gradedRoads[id] = city.gradedRoads;
}

function write(db: DemoDatabase) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    // Quota or private-mode failures are non-fatal; state stays in memory.
  }
}

const LOCATION_TYPES = new Set<string>([
  'Park', 'Museum', 'Restaurant', 'Building', 'Shop', 'School', 'Hospital', 'Library', 'Cafe', 'Hotel'
]);
const ROAD_TYPES = new Set<string>(['main', 'secondary', 'residential']);

/**
 * Why a stored project can no longer be opened, or null if it can.
 *
 * Projects saved by older builds can carry data the current one cannot draw:
 * roads with no line of their own, positions that are not three
 * numbers, types the renderer has no geometry for. Such a project crashes or
 * renders garbage, so it is removed rather than offered.
 */
export function incompatibility(project: StoredProject, db: Pick<DemoDatabase, 'locations' | 'roads'>): string | null {
  if (typeof project?.id !== 'string' || !project.id) return 'no id';
  if (typeof project.name !== 'string') return 'no name';
  if (typeof project.created_at !== 'string') return 'no creation date';
  if (project.model_type !== 'planning' && project.model_type !== 'corporate') {
    return `unknown project type ${String(project.model_type)}`;
  }

  const locations = db.locations[project.id] ?? [];
  const roads = db.roads[project.id] ?? [];
  if (!Array.isArray(locations) || !Array.isArray(roads)) return 'malformed city data';

  for (const l of locations) {
    if (typeof l?.id !== 'string') return 'a building without an id';
    if (!LOCATION_TYPES.has(l.type)) return `building ${l.id} has unknown type ${String(l.type)}`;
    if (!Array.isArray(l.position) || l.position.length !== 3 ||
      l.position.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      return `building ${l.id} has an invalid position`;
    }
  }
  for (const r of roads) {
    if (typeof r?.id !== 'string') return 'a road without an id';
    if (!ROAD_TYPES.has(r.type)) return `road ${r.id} has unknown type ${String(r.type)}`;
    if (!validStreet(r)) return `road ${r.id} has no line of its own`;
  }
  return null;
}

/** Remove every project the current build cannot open. Returns what went. */
function purgeIncompatible(db: DemoDatabase): Array<{ name: string; reason: string }> {
  const removed: Array<{ id: string; name: string; reason: string }> = [];
  for (const project of db.projects) {
    const reason = incompatibility(project, db);
    if (reason) removed.push({ id: project?.id, name: String(project?.name ?? '(unnamed)'), reason });
  }
  if (removed.length === 0) return [];

  const gone = new Set(removed.map(r => r.id));
  db.projects = db.projects.filter(p => !gone.has(p?.id));
  for (const { id } of removed) {
    if (typeof id === 'string') dropCity(db, id);
  }
  write(db);
  return removed.map(({ name, reason }) => ({ name, reason }));
}

export const newId = () =>
  (crypto.randomUUID?.() ?? `id-${Date.now()}-${Math.random().toString(16).slice(2)}`);

const templateFor = (modelType: StoredProject['model_type']) =>
  modelType === 'planning' ? cityPlanningData : corporateCampusData;

/**
 * A new project's city: every street of the template, and the buildings of the
 * sectors the user picked. The streets come first and whole - a sector switched
 * on later fills in its own blocks.
 */
function seedFromTemplate(project: StoredProject): { locations: Location[]; roads: Road[] } {
  const template = templateFor(project.model_type);
  const sectors = project.sectors ?? [];
  return {
    locations: template.locations
      .filter(loc => sectors.includes(loc.zone || ''))
      .map(loc => ({ ...loc, id: newId() })),
    roads: template.roads.map(road => ({ ...road, id: newId() }))
  };
}

export const localRepo = {
  async listProjects(): Promise<StoredProject[]> {
    const db = read();
    const removed = purgeIncompatible(db);
    if (removed.length > 0) console.warn('Removed projects this version cannot open:', removed);
    return [...db.projects].sort((a, b) => b.created_at.localeCompare(a.created_at));
  },

  async createProject(
    input: Omit<StoredProject, 'id' | 'created_at'>
  ): Promise<StoredProject> {
    const db = read();
    const project: StoredProject = {
      ...input,
      user_id: input.user_id ?? LOCAL_USER_ID,
      id: newId(),
      created_at: new Date().toISOString()
    };

    const seeded = seedFromTemplate(project);
    db.projects.unshift(project);
    db.locations[project.id] = seeded.locations;
    db.roads[project.id] = seeded.roads;
    // These sectors are now seeded; don't re-add their template buildings later.
    db.seededSectors[project.id] = [...(project.sectors ?? [])];
    write(db);
    return project;
  },

  async updateProject(id: string, updates: Partial<StoredProject>): Promise<void> {
    const db = read();
    db.projects = db.projects.map(p => (p.id === id ? { ...p, ...updates } : p));
    write(db);
  },

  async deleteProject(id: string): Promise<void> {
    const db = read();
    db.projects = db.projects.filter(p => p.id !== id);
    dropCity(db, id);
    write(db);
    // Kept apart from the rest; a browser without that storage has none to remove.
    await demStore.remove(id).catch(() => {});
  },

  /** A project that starts as a finished city, from a file or a copy, not a template. */
  async createProjectWith(
    input: Omit<StoredProject, 'id' | 'created_at'>, city: StoredCity
  ): Promise<StoredProject> {
    const db = read();
    const project: StoredProject = {
      ...input, user_id: LOCAL_USER_ID, id: newId(), created_at: new Date().toISOString()
    };
    db.projects.unshift(project);
    putCity(db, project.id, city);
    db.seededSectors[project.id] = [...(project.sectors ?? [])];
    writeOrThrow(db);
    return project;
  },

  /**
   * Put a different city in a project: a saved version, or one off the map.
   *
   * `updates` go in with it, so a project never has the new city and the old
   * sectors. Its sectors count as seeded, or the template's buildings would be
   * added to a city that is not the template's.
   */
  async replaceCity(id: string, city: StoredCity, updates: Partial<StoredProject> = {}): Promise<void> {
    const db = read();
    db.projects = db.projects.map(p => (p.id === id ? { ...p, ...updates } : p));
    putCity(db, id, city);
    const sectors = db.projects.find(p => p.id === id)?.sectors ?? [];
    db.seededSectors[id] = [...new Set([...(db.seededSectors[id] ?? []), ...sectors])];
    writeOrThrow(db);
  },

  /** Everything about a project's city, as versions and files hold it. */
  async getCity(id: string): Promise<StoredCity> {
    const db = read();
    return {
      locations: db.locations[id] ?? [], roads: db.roads[id] ?? [],
      crossingStyles: db.crossingStyles[id] ?? {}, gradedRoads: db.gradedRoads[id] ?? []
    };
  },

  async listVersions(projectId: string): Promise<PlanVersion[]> {
    return read().versions[projectId] ?? [];
  },

  async saveVersion(projectId: string, name: string, city: StoredCity): Promise<PlanVersion> {
    const db = read();
    const version: PlanVersion = { id: newId(), name, savedAt: new Date().toISOString(), city };
    db.versions[projectId] = [...(db.versions[projectId] ?? []), version];
    writeOrThrow(db);
    return version;
  },

  async deleteVersion(projectId: string, versionId: string): Promise<void> {
    const db = read();
    db.versions[projectId] = (db.versions[projectId] ?? []).filter(v => v.id !== versionId);
    write(db);
  },

  async getCityData(projectId: string): Promise<{ locations: Location[]; roads: Road[] }> {
    const db = read();
    return {
      locations: db.locations[projectId] ?? [],
      roads: db.roads[projectId] ?? []
    };
  },

  /**
   * Seed a sector's template buildings into storage the first time that sector
   * becomes active.
   *
   * Storage is the single source of truth for what's in a city. The viewer used
   * to merge the static template in at render time on top of the seeded copies,
   * which meant every template building existed twice (once as static data with
   * a template id, once as a stored row with a real id). Route drawing then had
   * nothing to attach to, because the ids on screen weren't in the store.
   *
   * Seeding is tracked per sector rather than "add whatever is missing",
   * because the latter silently resurrects buildings the user has deleted.
   */
  async ensureSectorLocations(
    projectId: string,
    modelType: 'planning' | 'corporate',
    sectors: string[]
  ): Promise<{ locations: Location[]; roads: Road[] }> {
    const db = read();
    const existing = db.locations[projectId] ?? [];
    const template = templateFor(modelType);

    const alreadySeeded = db.seededSectors[projectId] ?? [];
    const sectorsToSeed = sectors.filter(s => !alreadySeeded.includes(s));

    if (sectorsToSeed.length === 0) {
      return { locations: existing, roads: db.roads[projectId] ?? [] };
    }

    const signature = (name: string, pos: number[]) => `${name}@${pos[0]},${pos[2]}`;
    const present = new Set(existing.map(l => signature(l.name, l.position)));

    const missing = template.locations.filter(
      loc =>
        sectorsToSeed.includes(loc.zone || '') &&
        !present.has(signature(loc.name, loc.position))
    );

    // Record the seed attempt even when nothing was added, so we don't retry.
    db.seededSectors[projectId] = [...new Set([...alreadySeeded, ...sectors])];

    if (missing.length === 0) {
      write(db);
      return { locations: existing, roads: db.roads[projectId] ?? [] };
    }

    // Whatever was built on the plot since keeps it.
    const taken = streetKeepOuts(db.roads[projectId] ?? []);
    const clear = missing.filter(loc => !buildingOn(taken, [loc]) && !findCollision(footprintOf(loc), existing, 0));
    const nextLocations = [...existing, ...clear.map(loc => ({ ...loc, id: newId() }))];
    db.locations[projectId] = nextLocations;
    write(db);

    return { locations: nextLocations, roads: db.roads[projectId] ?? [] };
  },

  async addLocation(projectId: string, location: Omit<Location, 'id'>): Promise<Location> {
    const db = read();
    const created: Location = { ...location, id: newId() };
    db.locations[projectId] = [...(db.locations[projectId] ?? []), created];
    write(db);
    return created;
  },

  /** The streets, and what is filed under their ids, in one write. */
  async setStreets(
    projectId: string, { roads, crossingStyles, gradedRoads }: Omit<StoredCity, 'locations'>
  ): Promise<void> {
    const db = read();
    db.roads[projectId] = roads;
    db.crossingStyles[projectId] = crossingStyles;
    db.gradedRoads[projectId] = gradedRoads;
    write(db);
  },

  async getCrossingStyles(projectId: string): Promise<Record<string, CrossingStyle>> {
    return read().crossingStyles[projectId] ?? {};
  },

  async setCrossingStyles(
    projectId: string,
    styles: Record<string, CrossingStyle>
  ): Promise<void> {
    const db = read();
    db.crossingStyles[projectId] = styles;
    write(db);
  },

  async getGradedRoads(projectId: string): Promise<string[]> {
    return read().gradedRoads[projectId] ?? [];
  },

  async setGradedRoads(projectId: string, roadIds: string[]): Promise<void> {
    const db = read();
    db.gradedRoads[projectId] = roadIds;
    write(db);
  },

  async updateLocation(
    projectId: string,
    locationId: string,
    patch: Partial<Location>
  ): Promise<void> {
    const db = read();
    db.locations[projectId] = (db.locations[projectId] ?? []).map(l =>
      l.id === locationId ? { ...l, ...patch } : l
    );
    write(db);
  },

  async deleteLocation(projectId: string, locationId: string): Promise<void> {
    const db = read();
    db.locations[projectId] = (db.locations[projectId] ?? []).filter(
      l => l.id !== locationId
    );
    write(db);
  }
};
