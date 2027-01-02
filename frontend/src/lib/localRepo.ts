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
 * In IndexedDB, each city a record of its own. It was all one entry in
 * localStorage, read and written whole on every edit, in a space of about 5 MB
 * for everything: a ward is half of that before it has a single saved version.
 */
import { BUILDING_TYPES, Location, Road } from '../types/city';
import { cityPlanningData } from '../data/cityPlanningData';
import { corporateCampusData } from '../data/corporateCampusData';
import { findCollision, footprintOf } from '../utils/buildingCollision';
import { buildingOn, streetKeepOuts, validStreet } from '../utils/streets';
import type { CrossingStyle } from '../utils/roadCrossings';
import type { PlanVersion, StoredCity } from './planFile';
import type { SiteScale } from '../utils/siteScale';
import { Comment, commentsOn, oldComments } from './comments';
import { demStore } from './demStore';

/**
 * Where projects were kept before IndexedDB, and are brought over from once.
 * The old entry is then removed, as it can fill all the room the rest of the
 * page has for its settings. It is only left if some of it could not be read.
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
  /** How much ground the project covers; a district if it does not say. */
  scale?: SiteScale;
  created_at: string;
  updated_at?: string;
}

/** A project kept in storage that this build cannot open, and why. */
export interface UnopenableProject { id: string; name: string; reason: string }

/** A project's city and what is only of interest to this file. */
interface CityRecord extends StoredCity {
  /**
   * Sectors already seeded from the template.
   *
   * Without this, "seed anything missing" would resurrect buildings the user
   * deleted the next time the project was opened.
   */
  seededSectors: string[];
}

const EMPTY: CityRecord = { locations: [], roads: [], crossingStyles: {}, gradedRoads: [], seededSectors: [] };

/** What a request gives. Awaiting nothing else keeps its transaction open. */
const got = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/**
 * Bring over what an earlier version kept in localStorage. Returns whether all
 * of it came. One damaged part must not stop the rest: this runs while the
 * storage is being made, and an error here would leave it never made at all.
 */
function bringOver(work: IDBTransaction): boolean {
  type ById<T> = Record<string, T> | undefined;
  let old: {
    projects?: StoredProject[]; locations?: ById<Location[]>; roads?: ById<Road[]>; seededSectors?: ById<string[]>;
    crossingStyles?: ById<Record<string, CrossingStyle>>; gradedRoads?: ById<string[]>; versions?: ById<PlanVersion[]>;
  } | null = null;
  // Damaged or unavailable: there is nothing to bring.
  try { old = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'); } catch { return false; }
  if (old === null) return true;
  if (!Array.isArray(old.projects)) return false;
  let whole = true;
  for (const project of old.projects) {
    if (typeof project?.id !== 'string') { whole = false; continue; }
    const { id } = project;
    work.objectStore('projects').put(project, id);
    work.objectStore('cities').put({
      locations: old.locations?.[id] ?? [], roads: old.roads?.[id] ?? [], crossingStyles: old.crossingStyles?.[id] ?? {},
      gradedRoads: old.gradedRoads?.[id] ?? [], seededSectors: old.seededSectors?.[id] ?? []
    } satisfies CityRecord, id);
    const versions: unknown = old.versions?.[id] ?? [];
    if (!Array.isArray(versions)) { whole = false; continue; }
    for (const version of versions as PlanVersion[]) {
      if (typeof version?.id !== 'string' || typeof version.savedAt !== 'string' || !version.city) { whole = false; continue; }
      work.objectStore('versions').put({ ...version, projectId: id }, version.id);
    }
  }
  return whole;
}

/** Put the comments of every project in with its city. */
function bringComments(work: IDBTransaction, done: string[]) {
  const all = work.objectStore('cities').openCursor();
  all.onsuccess = () => {
    const at = all.result;
    if (!at) return;
    const city = at.value as CityRecord;
    try {
      const ids = (Array.isArray(city.locations) ? city.locations : []).map(l => l?.id);
      const { found, keys } = oldComments(String(at.key), ids);
      if (keys.length > 0) at.update({ ...city, comments: found });
      done.push(...keys);
    } catch { /* no localStorage, so no comments */ }
    at.continue();
  };
}

/** What an older version kept and this one could not bring over, as it is; null if there is none. */
export function unreadLeftovers(): string | null {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}
export const removeLeftovers = () => localStorage.removeItem(STORAGE_KEY);

function open(): Promise<IDBDatabase> {
  const opening = indexedDB.open('city3d.projects', 2);
  opening.onupgradeneeded = ({ oldVersion }) => {
    const work = opening.transaction!;
    /** Kept here now, so removed from where they were. */
    const moved: string[] = [];
    if (oldVersion < 1) {
      opening.result.createObjectStore('projects');
      opening.result.createObjectStore('cities');
      opening.result.createObjectStore('versions').createIndex('project', 'projectId');
      if (bringOver(work)) moved.push(STORAGE_KEY);
    } else if (readable()) {
      // The first version of this storage brought it over and left it behind.
      moved.push(STORAGE_KEY);
    }
    bringComments(work, moved);
    // Not before it is all safely in its new place.
    work.addEventListener('complete', () => {
      try { for (const key of moved) localStorage.removeItem(key); } catch { /* there was nothing to move */ }
    });
  };
  return got(opening);
}

/** Is the old entry one that could have been brought over? */
function readable(): boolean {
  try { return Array.isArray(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')?.projects); } catch { return false; }
}

type Store = 'projects' | 'cities' | 'versions';

/**
 * Do some reading and writing as one step: all of it is kept, or none is, and
 * another tab cannot change anything in between.
 */
async function inOne<T>(mode: IDBTransactionMode, work: (store: (name: Store) => IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await open();
  try {
    const step = db.transaction(['projects', 'cities', 'versions'], mode);
    // Only once it is committed: a full disk fails after the last request succeeds.
    const kept = new Promise<void>((resolve, reject) => {
      step.oncomplete = () => resolve();
      step.onabort = () => reject(step.error?.name === 'QuotaExceededError'
        ? new Error('This browser has no room left. Export the plan to a file, or delete a project or version.')
        : step.error ?? new Error('That could not be saved.'));
    });
    kept.catch(() => {});
    let result: T;
    try {
      result = await work(name => step.objectStore(name));
    } catch (error) {
      try { step.abort(); } catch { /* it already has */ }
      // Out of room is worth saying; the request that hit it only says it was undone.
      await kept;
      throw error;
    }
    await kept;
    return result;
  } finally {
    db.close();
  }
}

/** Told to the planner's other tabs when a project changes, by its id. */
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('city3d.projects');
const tell = (id: string) => channel?.postMessage(id);

/** Hear of a project changed in another tab. Returns how to stop listening. */
export function onOtherTab(heard: (projectId: string) => void): () => void {
  const listen = ({ data }: MessageEvent) => { if (typeof data === 'string') heard(data); };
  channel?.addEventListener('message', listen);
  return () => channel?.removeEventListener('message', listen);
}

const cityIn = async (store: (name: Store) => IDBObjectStore, id: string): Promise<CityRecord> =>
  ({ ...EMPTY, ...(await got<CityRecord | undefined>(store('cities').get(id))) });

/** The city as the rest of the app holds it. */
function asStored({ locations, roads, crossingStyles, gradedRoads, comments }: CityRecord): StoredCity {
  return { locations, roads, crossingStyles, gradedRoads, ...(comments ? { comments } : {}) };
}

const readCity = (id: string) => inOne('readonly', store => cityIn(store, id));

/** Change part of a project's city. */
async function editCity(id: string, change: (city: CityRecord) => Partial<CityRecord>) {
  await inOne('readwrite', async store => {
    const city = await cityIn(store, id);
    await got(store('cities').put({ ...city, ...change(city) }, id));
  });
  tell(id);
}

/** Forget everything kept about a project. */
async function drop(store: (name: Store) => IDBObjectStore, id: string) {
  await got(store('projects').delete(id));
  await got(store('cities').delete(id));
  for (const version of await got(store('versions').index('project').getAllKeys(id))) await got(store('versions').delete(version));
}

const LOCATION_TYPES = new Set<string>(BUILDING_TYPES);
const ROAD_TYPES = new Set<string>(['main', 'secondary', 'residential']);

/**
 * Why a stored project can no longer be opened, or null if it can.
 *
 * Projects saved by older builds can carry data the current one cannot draw:
 * roads with no line of their own, positions that are not three
 * numbers, types the renderer has no geometry for. Such a project crashes or
 * renders garbage, so it is listed with the reason rather than opened. It may
 * as well be from a newer build, so deleting it is left to the user.
 */
export function incompatibility(project: StoredProject, { locations, roads }: Pick<StoredCity, 'locations' | 'roads'>): string | null {
  if (typeof project?.id !== 'string' || !project.id) return 'no id';
  if (typeof project.name !== 'string') return 'no name';
  if (typeof project.created_at !== 'string') return 'no creation date';
  if (project.model_type !== 'planning' && project.model_type !== 'corporate') {
    return `unknown project type ${String(project.model_type)}`;
  }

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

export const newId = () =>
  (crypto.randomUUID?.() ?? `id-${Date.now()}-${Math.random().toString(16).slice(2)}`);

const templateFor = (modelType: StoredProject['model_type']) =>
  modelType === 'planning' ? cityPlanningData : corporateCampusData;

/**
 * A new project's city: every street of the template, and the buildings of the
 * sectors the user picked. The streets come first and whole - a sector switched
 * on later fills in its own blocks.
 */
function seedFromTemplate(project: Pick<StoredProject, 'model_type' | 'sectors'>): { locations: Location[]; roads: Road[] } {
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
  /**
   * Every project, newest first, apart from those the current build cannot open.
   *
   * @param only the one project wanted; the others' cities are then not read.
   */
  async listEveryProject(only?: string): Promise<{ projects: StoredProject[]; unopenable: UnopenableProject[] }> {
    const unopenable: UnopenableProject[] = [];
    const projects = await inOne('readonly', async store => {
      const out: StoredProject[] = [];
      const [all, ids] = [
        await got<StoredProject[]>(store('projects').getAll(only)), await got(store('projects').getAllKeys(only))
      ];
      for (const [i, project] of all.entries()) {
        const id = String(ids[i]);
        const reason = incompatibility(project, await cityIn(store, id));
        if (reason) unopenable.push({ id, name: String(project?.name ?? 'Unnamed project'), reason });
        else out.push(project);
      }
      return out;
    });
    return { projects: projects.sort((a, b) => b.created_at.localeCompare(a.created_at)), unopenable };
  },

  async listProjects(): Promise<StoredProject[]> {
    return (await localRepo.listEveryProject()).projects;
  },

  /** What is stored about a project itself, without its city. */
  async getProject(id: string): Promise<StoredProject | undefined> {
    return inOne('readonly', store => got<StoredProject | undefined>(store('projects').get(id)));
  },

  async createProject(input: Omit<StoredProject, 'id' | 'created_at'>): Promise<StoredProject> {
    return localRepo.createProjectWith(input, { ...EMPTY, ...seedFromTemplate(input) });
  },

  async updateProject(id: string, updates: Partial<StoredProject>): Promise<void> {
    await inOne('readwrite', async store => {
      const project = await got<StoredProject | undefined>(store('projects').get(id));
      if (project) await got(store('projects').put({ ...project, ...updates }, id));
    });
    tell(id);
  },

  async deleteProject(id: string): Promise<void> {
    await inOne('readwrite', store => drop(store, id));
    tell(id);
    // Kept apart from the rest; a browser without that storage has none to remove.
    await demStore.remove(id).catch(() => {});
  },

  /** A project that starts as a finished city, from a file or a copy, not a template. */
  async createProjectWith(
    input: Omit<StoredProject, 'id' | 'created_at'>, city: StoredCity
  ): Promise<StoredProject> {
    const project: StoredProject = {
      ...input, user_id: LOCAL_USER_ID, id: newId(), created_at: new Date().toISOString()
    };
    await inOne('readwrite', async store => {
      await got(store('projects').put(project, project.id));
      // Its sectors are seeded; their template buildings must not be added later.
      await got(store('cities').put({ ...city, seededSectors: [...(project.sectors ?? [])] } satisfies CityRecord, project.id));
    });
    tell(project.id);
    return project;
  },

  /**
   * Put a different city in a project: a saved version, or one off the map.
   *
   * `updates` go in with it, so a project never has the new city and the old
   * sectors. Its sectors count as seeded, or the template's buildings would be
   * added to a city that is not the template's.
   *
   * What has been said about a building that is in both is kept as it is now:
   * going back to an old layout is not taking back a remark about it.
   */
  async replaceCity(id: string, city: StoredCity, updates: Partial<StoredProject> = {}): Promise<void> {
    await inOne('readwrite', async store => {
      const project = await got<StoredProject | undefined>(store('projects').get(id));
      if (project) await got(store('projects').put({ ...project, ...updates }, id));
      const { seededSectors, comments: now } = await cityIn(store, id);
      const sectors = updates.sectors ?? project?.sectors ?? [];
      const comments = commentsOn(city.locations, { ...city.comments, ...now });
      await got(store('cities').put({ ...city, comments, seededSectors: [...new Set([...seededSectors, ...sectors])] } satisfies CityRecord, id));
    });
    tell(id);
  },

  /** Everything about a project's city, as versions and files hold it. */
  async getCity(id: string): Promise<StoredCity> {
    return asStored(await readCity(id));
  },

  /** Oldest first. */
  async listVersions(projectId: string): Promise<PlanVersion[]> {
    const found = await inOne('readonly', store =>
      got<Array<PlanVersion & { projectId: string }>>(store('versions').index('project').getAll(projectId)));
    return found.map(({ id, name, savedAt, city, scale }) => ({ id, name, savedAt, city, scale }))
      .sort((a, b) => a.savedAt.localeCompare(b.savedAt));
  },

  async saveVersion(projectId: string, name: string, city: StoredCity, scale?: SiteScale): Promise<PlanVersion> {
    const version: PlanVersion = { id: newId(), name, savedAt: new Date().toISOString(), city, scale };
    await inOne('readwrite', store => got(store('versions').put({ ...version, projectId }, version.id)));
    return version;
  },

  async deleteVersion(_projectId: string, versionId: string): Promise<void> {
    await inOne('readwrite', store => got(store('versions').delete(versionId)));
  },

  async getCityData(projectId: string): Promise<{ locations: Location[]; roads: Road[] }> {
    const { locations, roads } = await readCity(projectId);
    return { locations, roads };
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
  ): Promise<StoredCity> {
    const template = templateFor(modelType);
    let added = false;
    const city = await inOne('readwrite', async store => {
      const record = await cityIn(store, projectId);
      const { locations: existing, ...rest } = record;
      const { roads, seededSectors } = rest;
      const sectorsToSeed = sectors.filter(s => !seededSectors.includes(s));
      if (sectorsToSeed.length === 0) return asStored(record);

      const signature = (name: string, pos: number[]) => `${name}@${pos[0]},${pos[2]}`;
      const present = new Set(existing.map(l => signature(l.name, l.position)));
      const missing = template.locations.filter(
        loc => sectorsToSeed.includes(loc.zone || '') && !present.has(signature(loc.name, loc.position))
      );

      // Whatever was built on the plot since keeps it.
      const taken = streetKeepOuts(roads);
      const clear = missing.filter(loc => !buildingOn(taken, [loc]) && !findCollision(footprintOf(loc), existing, 0));
      const locations = [...existing, ...clear.map(loc => ({ ...loc, id: newId() }))];
      added = true;
      // Recorded even when nothing was added, so it is not tried again.
      await got(store('cities').put(
        { ...rest, locations, seededSectors: [...new Set([...seededSectors, ...sectors])] } satisfies CityRecord, projectId
      ));
      return asStored({ ...record, locations });
    });
    if (added) tell(projectId);
    return city;
  },

  async addLocation(projectId: string, location: Omit<Location, 'id'> & { id?: string }): Promise<Location> {
    const created: Location = { ...location, id: location.id ?? newId() };
    await editCity(projectId, ({ locations }) => ({ locations: [...locations, created] }));
    return created;
  },

  /** The streets, and what is filed under their ids, in one write. */
  async setStreets(projectId: string, { roads, crossingStyles, gradedRoads }: Omit<StoredCity, 'locations'>): Promise<void> {
    await editCity(projectId, () => ({ roads, crossingStyles, gradedRoads }));
  },

  /** @param whole the building itself, put in if an earlier attempt to save it failed. */
  async updateLocation(projectId: string, locationId: string, patch: Partial<Location>, whole?: Location): Promise<void> {
    await editCity(projectId, ({ locations }) => ({
      locations: whole && !locations.some(l => l.id === locationId) ? [...locations, { ...whole, ...patch }]
        : locations.map(l => (l.id === locationId ? { ...l, ...patch } : l))
    }));
  },

  /** What is said about a building, from now on. */
  async setComments(projectId: string, locationId: string, comments: Comment[]): Promise<void> {
    await editCity(projectId, city => ({ comments: { ...city.comments, [locationId]: comments } }));
  },

  async deleteLocation(projectId: string, locationId: string): Promise<void> {
    await editCity(projectId, city => {
      const locations = city.locations.filter(l => l.id !== locationId);
      return { locations, ...(city.comments ? { comments: commentsOn(locations, city.comments) } : {}) };
    });
  }
};
