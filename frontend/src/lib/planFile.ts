import type { BuildingDesign, Location, Road, RoofStyle } from '../types/city';
import { DESIGN_LIMITS } from '../utils/buildingDimensions';
import { CROSSING_STYLES, CrossingStyle } from '../utils/roadCrossings';
import { streetLength } from '../utils/streets';
import { isSiteScale, SiteScale } from '../utils/siteScale';
import { Comments, commentsFrom, commentsOn } from './comments';
import { incompatibility, StoredProject } from './localRepo';

/** Everything that makes up a city's layout. */
export interface StoredCity {
  locations: Location[];
  roads: Road[];
  crossingStyles: Record<string, CrossingStyle>;
  gradedRoads: string[];
  /** What has been said about its buildings. */
  comments?: Comments;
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

/** Several wards' worth. More is not a plan, and would only hang the page. */
const MOST = { buildings: 20_000, streets: 10_000, points: 2_000, junctions: 50_000, sectors: 100 };
/** Nothing a plan holds stands further from the middle of its site, metres. */
const FURTHEST = 20_000;
const ROOFS: RoofStyle[] = ['flat', 'pitched', 'stepped'];
const COLOUR = /^#[0-9a-f]{6}$/i;
const between = (v: unknown, { min, max }: { min: number; max: number }) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
/** Without the fields there is nothing to say in. */
const present = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

function designFrom(raw: unknown): BuildingDesign | undefined {
  if (!isObject(raw)) return undefined;
  return present<BuildingDesign>({
    width: between(raw.width, DESIGN_LIMITS.width),
    depth: between(raw.depth, DESIGN_LIMITS.depth),
    angle: between(raw.angle, DESIGN_LIMITS.angle),
    floors: between(raw.floors, DESIGN_LIMITS.floors),
    color: COLOUR.test(raw.color as string) ? (raw.color as string) : undefined,
    roof: ROOFS.find(r => r === raw.roof),
    population: between(raw.population, { min: 0, max: 100_000 })
  });
}

/**
 * A city with only the fields a plan has, each of them something the planner
 * can draw. A name that is not text, or a width that is, got as far as the
 * screen and took the viewer down with it.
 */
function cleanCity(locations: Location[], roads: Road[]): Pick<StoredCity, 'locations' | 'roads'> {
  if (locations.length > MOST.buildings || roads.length > MOST.streets || 
    roads.some(r => r.path.length > MOST.points || (r.corners?.length ?? 0) > MOST.points)) {
    throw new Error('That plan is too big to open.');
  }
  const far = ([x, z]: number[]) => Math.abs(x) > FURTHEST || Math.abs(z) > FURTHEST;
  if (locations.some(l => far([l.position[0], l.position[2]])) || roads.some(r => r.path.some(far) || r.corners?.some(far))) {
    throw new Error('That plan cannot be opened: part of it is kilometres from its site.');
  }
  for (const list of [locations, roads]) {
    if (new Set(list.map(({ id }) => id)).size < list.length) {
      throw new Error('That plan cannot be opened: two of its parts have the same id.');
    }
  }
  return {
    locations: locations.map(l => present<Location>({
      id: l.id, type: l.type, position: l.position,
      name: text(l.name).slice(0, 200) || l.type, description: text(l.description),
      color: COLOUR.test(l.color as string) ? l.color : undefined,
      zone: typeof l.zone === 'string' ? l.zone : undefined,
      design: designFrom(l.design)
    })),
    roads: roads.map(r => present<Road>({
      id: r.id, type: r.type, path: r.path, corners: r.corners,
      name: text(r.name).slice(0, 200) || undefined, distance: Math.round(streetLength(r.path))
    }))
  };
}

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
    sectors: Array.isArray(p.sectors) ? p.sectors.filter((s): s is string => typeof s === 'string' && s.length <= 100).slice(0, MOST.sectors) : [],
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

  const city = cleanCity(c.locations as Location[], c.roads as Road[]);
  const styles = Object.entries(isObject(c.crossingStyles) ? c.crossingStyles : {}).filter(([, s]) => STYLES.has(s as string));
  if (styles.length > MOST.junctions) throw new Error('That plan is too big to open.');
  const graded = new Set(Array.isArray(c.gradedRoads) ? c.gradedRoads : []);
  const said = commentsOn(city.locations, Object.fromEntries(
    Object.entries(isObject(c.comments) ? c.comments : {}).map(([id, list]) => [id, commentsFrom(list)])
  ));
  return {
    project,
    city: {
      ...city,
      crossingStyles: Object.fromEntries(styles) as Record<string, CrossingStyle>,
      gradedRoads: city.roads.filter(r => graded.has(r.id)).map(r => r.id),
      ...(Object.keys(said).length > 0 ? { comments: said } : {})
    }
  };
}
