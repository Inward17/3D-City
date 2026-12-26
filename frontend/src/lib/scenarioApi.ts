import { validStreet } from '../utils/streets';
import { Location, Road } from '../types/city';
import { DEFAULT_API_BASE } from './terrainApi';
import { CrossingStyle } from '../utils/roadCrossings';

/**
 * Scenarios: plans that outlive the browser tab.
 *
 * Until now a city lived in localStorage, which means it belonged to one
 * machine and one browser profile — it could not be shared, could not be
 * reviewed by anyone else, and vanished with the cache. It also meant a
 * variant could only exist by overwriting the thing it was a variant of.
 *
 * The backend already had somewhere to put a city and a way to fork one. This
 * is the half that was missing.
 */

export interface StoredCity {
  locations: Location[];
  roads: Road[];
  crossingStyles?: Record<string, CrossingStyle>;
  gradedRoads?: string[];
  /** Where the layout came from, when it was not drawn by hand. */
  source?: string;
}

export interface Scenario {
  id: string;
  name: string;
  description: string;
  parent_id: string | null;
  center_lat: number;
  center_lng: number;
  extent_m: number;
  city: StoredCity | Record<string, never>;
}

async function request<T>(
  path: string,
  init?: RequestInit,
  apiBase = DEFAULT_API_BASE
): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    ...init,
    headers: init?.body
      ? { 'content-type': 'application/json', ...(init?.headers ?? {}) }
      : init?.headers
  });

  if (!response.ok) {
    throw new Error(`${path}: HTTP ${response.status}`);
  }
  // 204 on delete; nothing to parse.
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

export const listScenarios = (apiBase = DEFAULT_API_BASE) =>
  request<Scenario[]>('/scenarios', undefined, apiBase);

export const getScenario = (id: string, apiBase = DEFAULT_API_BASE) =>
  request<Scenario>(`/scenarios/${id}`, undefined, apiBase);

/**
 * Store the city as it currently stands.
 *
 * A full replacement rather than a patch of individual buildings. The city is
 * small enough that sending all of it is cheaper than reconciling two halves,
 * and it removes any possibility of the stored plan being a mixture of two
 * different edits.
 */
export const saveCity = (id: string, city: StoredCity, apiBase = DEFAULT_API_BASE) =>
  request<Scenario>(
    `/scenarios/${id}`,
    { method: 'PATCH', body: JSON.stringify({ city }) },
    apiBase
  );

/**
 * Copy a plan so a variant can be explored without losing the baseline.
 *
 * The whole point of scenarios. The backend deep-copies the city and records
 * what it was forked from, so the two can be put side by side afterwards.
 */
export const forkScenario = (id: string, name: string, apiBase = DEFAULT_API_BASE) =>
  request<Scenario>(
    `/scenarios/${id}/fork?name=${encodeURIComponent(name)}`,
    { method: 'POST' },
    apiBase
  );

export const deleteScenario = (id: string, apiBase = DEFAULT_API_BASE) =>
  request<void>(`/scenarios/${id}`, { method: 'DELETE' }, apiBase);

/** Ask the backend to replace a scenario's city with OpenStreetMap's. */
export const importFromOsm = (
  id: string,
  maxBuildings = 120,
  apiBase = DEFAULT_API_BASE
) =>
  request<{ job_id: string; status: string }>(
    `/scenarios/${id}/osm/import?max_buildings=${maxBuildings}`,
    { method: 'POST' },
    apiBase
  );

/**
 * Is a stored city actually a city?
 *
 * A scenario that has never been saved carries `{}`, and one whose import
 * failed can carry a shape that is not what the viewer expects. Loading either
 * into the store would empty the scene with no explanation, so the check is
 * here rather than at each of the places that reads one.
 */
export function isStoredCity(value: unknown): value is StoredCity {
  if (typeof value !== 'object' || value === null) return false;
  const city = value as Partial<StoredCity>;
  return Array.isArray(city.locations) && Array.isArray(city.roads) && city.roads.every(validStreet);
}
