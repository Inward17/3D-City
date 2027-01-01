import type { Location, Road } from '../types/city';
import { CROSSING_STYLES, CrossingStyle } from '../utils/roadCrossings';
import { isSiteScale, SiteScale } from '../utils/siteScale';
import { incompatibility, StoredProject } from './localRepo';

/** Everything that makes up a city's layout. */
export interface StoredCity {
  locations: Location[];
  roads: Road[];
  crossingStyles: Record<string, CrossingStyle>;
  gradedRoads: string[];
}

/** A layout kept under a name, to compare against or go back to. */
export interface PlanVersion {
  id: string;
  name: string;
  savedAt: string;
  city: StoredCity;
  /** How much ground it needs; a district if it does not say. */
  scale?: SiteScale;
}

export type PlanProject = Omit<StoredProject, 'id' | 'created_at' | 'updated_at' | 'user_id'>;

/** What a project says about itself, without what belongs to that one record. */
export function projectDetails(project: StoredProject): PlanProject {
  const { name, description, model_type, sectors, theme, center_lat, center_lng, zoom, scale } = project;
  return { name, description, model_type, sectors, theme, center_lat, center_lng, zoom, scale };
}

/**
 * A plan as a file.
 *
 * Projects live in one browser's storage. A file is how one gets to another
 * computer, to somebody else, or past a cleared cache.
 */
interface PlanFile {
  format: typeof FORMAT;
  version: 1;
  project: PlanProject;
  city: StoredCity;
}

const FORMAT = '3d-city-planner';

export function toPlanFile(project: StoredProject, city: StoredCity): string {
  const file: PlanFile = { format: FORMAT, version: 1, project: projectDetails(project), city };
  return JSON.stringify(file);
}

/** A file name that every system accepts. */
export const planFileName = (name: string) =>
  `${name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'plan'}.city.json`;

const STYLES = new Set<string>(CROSSING_STYLES.map(s => s.id));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, fallback = '') => (typeof v === 'string' ? v.slice(0, 2000) : fallback);
const within = (v: unknown, limit: number) =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit ? v : undefined;

/**
 * Read a plan file, checking it is one.
 *
 * A file can come from anywhere, so it goes through the same check as stored
 * projects, and only the fields a plan has are taken from it.
 */
export function readPlanFile(contents: string): { project: PlanProject; city: StoredCity } {
  let raw: unknown;
  try { raw = JSON.parse(contents); } catch { throw new Error('That file is not a city plan.'); }
  if (!isObject(raw) || raw.format !== FORMAT || !isObject(raw.project) || !isObject(raw.city)) {
    throw new Error('That file is not a city plan.');
  }
  if (raw.version !== 1) throw new Error('That plan was made by a newer version of the planner.');

  const p = raw.project;
  const project: PlanProject = {
    name: text(p.name).trim().slice(0, 200) || 'Imported plan',
    description: text(p.description),
    model_type: p.model_type as PlanProject['model_type'],
    sectors: Array.isArray(p.sectors) ? p.sectors.filter((s): s is string => typeof s === 'string') : [],
    theme: text(p.theme, 'default'),
    center_lat: within(p.center_lat, 90),
    center_lng: within(p.center_lng, 180),
    zoom: within(p.zoom, 24),
    scale: isSiteScale(p.scale) ? p.scale : undefined
  };

  const c = raw.city;
  const reason = incompatibility(
    { ...project, id: 'file', created_at: '' },
    { locations: (c.locations ?? []) as Location[], roads: (c.roads ?? []) as Road[] }
  );
  if (reason || !Array.isArray(c.locations) || !Array.isArray(c.roads)) {
    throw new Error(`That plan cannot be opened: ${reason ?? 'its city is missing'}.`);
  }

  return {
    project,
    city: {
      locations: c.locations as Location[],
      roads: c.roads as Road[],
      crossingStyles: Object.fromEntries(
        Object.entries(isObject(c.crossingStyles) ? c.crossingStyles : {}).filter(([, s]) => STYLES.has(s as string))
      ) as Record<string, CrossingStyle>,
      gradedRoads: Array.isArray(c.gradedRoads) ? c.gradedRoads.filter((r): r is string => typeof r === 'string') : []
    }
  };
}
