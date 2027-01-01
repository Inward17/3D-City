import type { Location, Road, ZoneType } from '../types/city';
import { corridorSection } from '../utils/corridor';
import { DESIGN_LIMITS, turned } from '../utils/buildingDimensions';
import { findCollision, footprintOf, maxDimensionsFor } from '../utils/buildingCollision';
import { squareTo } from '../utils/plots';
import { boxesNear, boxOf, Grid, toBox } from '../utils/grid';
import { SITE_SCALES, SiteScale } from '../utils/siteScale';
import { DRAWN_ONLY, streetProblems } from '../utils/drawStreet';
import { buildingOn, nearestOnStreet, keepOutGrid, PlanPoint, simplify, streetKeepOuts, streetLength } from '../utils/streets';
import type { Site } from './terrainTiles';

/**
 * A real place's streets and buildings, from OpenStreetMap.
 *
 * Asked for straight from the browser: Overpass, the map's query service, takes
 * requests from any site. It is a shared public service, so this only ever runs
 * when somebody presses the button.
 */
const OVERPASS = 'https://overpass-api.de/api/interpreter';
const TIMEOUT_MS = 90_000;

/** Credit required wherever the data is shown. */
export const OSM_CREDIT = '© OpenStreetMap contributors';

/** Houses in a terrace share a wall. This much between them keeps the two from flickering. */
const PARTY_GAP = 1;
/** A building further than this from any street kept belongs to one that was not. */
const NEAR_STREET = 45;
/** Metres of street worth keeping on their own. */
const SMALLEST_NETWORK = 250;
/** Shorter than this is a slip road or a stub, not a street to plan along. */
const SHORTEST_STREET = 60;

/** Map classes worth modelling. Footways, tracks and driveways carry no traffic. */
const STREET_TYPE: Record<string, Road['type']> = {
  motorway: 'main', trunk: 'main', primary: 'main',
  secondary: 'secondary', tertiary: 'secondary',
  unclassified: 'residential', residential: 'residential', living_street: 'residential'
};

const BUILDING_TYPE: Record<string, Location['type']> = {
  hospital: 'Hospital', clinic: 'Hospital',
  school: 'School', college: 'School', university: 'School', kindergarten: 'School',
  library: 'Library', museum: 'Museum', hotel: 'Hotel', restaurant: 'Restaurant', cafe: 'Cafe',
  retail: 'Shop', shop: 'Shop', supermarket: 'Shop'
};

const ZONE: Record<Location['type'], ZoneType> = {
  Hospital: 'healthcare', School: 'education', Library: 'education',
  Museum: 'commercial', Hotel: 'commercial', Restaurant: 'commercial', Cafe: 'commercial', Shop: 'commercial',
  Building: 'residential', Park: 'green'
};

const COLOUR: Record<Location['type'], string> = {
  Building: '#93a4b5', Hospital: '#f87171', School: '#fbbf24', Library: '#a78bfa', Museum: '#c084fc',
  Hotel: '#38bdf8', Restaurant: '#fb923c', Cafe: '#f59e0b', Shop: '#34d399', Park: '#4ade80'
};

export interface MapWay {
  id: number;
  geometry?: Array<{ lat: number; lon: number } | null>;
  tags?: Record<string, string>;
}

export interface ImportedCity {
  locations: Location[];
  roads: Road[];
  /** What was on the map and what was kept, so nothing goes missing quietly. */
  found: { buildings: number; streets: number };
}

const METRES_PER_DEGREE = 111_320;

/** A place in the site's own metres: x east, z south. */
const toPlan = (site: Site) => (p: { lat: number; lon: number }): PlanPoint => [
  (p.lon - site.lng) * METRES_PER_DEGREE * Math.cos((site.lat * Math.PI) / 180),
  -(p.lat - site.lat) * METRES_PER_DEGREE
];

export async function fetchMapWays(site: Site, scale: SiteScale): Promise<MapWay[]> {
  const dLat = SITE_SCALES[scale].half / METRES_PER_DEGREE;
  const dLng = dLat / Math.max(0.05, Math.cos((site.lat * Math.PI) / 180));
  const box = [site.lat - dLat, site.lng - dLng, site.lat + dLat, site.lng + dLng].map(n => n.toFixed(6)).join(',');
  const streets = Object.keys(STREET_TYPE).join('|');
  const response = await fetch(OVERPASS, {
    method: 'POST',
    body: new URLSearchParams({
      data: `[out:json][timeout:60];(way["building"](${box});way["highway"~"^(${streets})$"](${box}););out tags geom;`
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  }).catch(error => {
    throw new Error(error?.name === 'TimeoutError'
      ? 'OpenStreetMap took too long to answer. Try again in a minute.'
      : 'OpenStreetMap could not be reached. Check your connection and try again.');
  });
  if (response.status === 429 || response.status === 504) {
    throw new Error('OpenStreetMap is busy. Try again in a minute.');
  }
  if (!response.ok) throw new Error(`OpenStreetMap answered ${response.status}. Try again later.`);
  return ((await response.json()) as { elements: MapWay[] }).elements;
}

export async function importCity(site: Site, scale: SiteScale): Promise<ImportedCity> {
  const city = await layOut(await fetchMapWays(site, scale), site, scale);
  if (city.roads.length === 0 && city.locations.length === 0) {
    throw new Error('OpenStreetMap has no streets or buildings mapped here.');
  }
  return city;
}

function layOut(ways: MapWay[], site: Site, scale: SiteScale): Promise<ImportedCity> {
  const worker = new Worker(new URL('./osmWorker.ts', import.meta.url), { type: 'module' });
  return new Promise<ImportedCity>((resolve, reject) => {
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = () => reject(new Error('The map came, but could not be turned into a plan.'));
    worker.postMessage({ ways, site, scale });
  }).finally(() => worker.terminate());
}

/** Turn map ways into a city that keeps the planner's own rules. */
export function cityFromMap(ways: MapWay[], site: Site, scale: SiteScale = 'district'): ImportedCity {
  const plan = toPlan(site);
  const lineOf = (way: MapWay) => (way.geometry ?? []).filter((p): p is { lat: number; lon: number } => !!p).map(plan);
  const mapped = ways.filter(w => STREET_TYPE[w.tags?.highway ?? '']);
  const buildings = ways.filter(w => w.tags?.building);
  const roads = streetsFrom(mapped.map(w => ({
    id: w.id, name: w.tags?.name || w.tags?.ref, type: STREET_TYPE[w.tags!.highway], path: lineOf(w)
  })), scale);
  return {
    roads,
    locations: buildingsFrom(buildings.map(w => ({ way: w, outline: lineOf(w) })), roads, scale),
    found: { buildings: buildings.length, streets: mapped.length }
  };
}

// --- Streets ---------------------------------------------------------------

interface Line { id: number; name?: string; type: Road['type']; path: PlanPoint[] }

const RANK: Record<Road['type'], number> = { main: 0, secondary: 1, residential: 2 };
const samePlace = (a: PlanPoint, b: PlanPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.5;

/**
 * Whole streets out of the map's fragments.
 *
 * The map cuts a street into a new piece at every change of speed limit and at
 * most junctions, and draws a dual carriageway as two streets. The planner
 * wants one line per street, meeting others at clear junctions. So the pieces
 * are joined, the important streets laid first, and each one after them kept
 * only where the planner would have let somebody draw it.
 */
function streetsFrom(lines: Line[], scale: SiteScale): Road[] {
  const candidates = join(lines.flatMap(line => clipToSite(line, SITE_SCALES[scale].half)))
    .map(line => ({ ...line, path: simplify(line.path) }))
    .filter(line => streetLength(line.path) >= SHORTEST_STREET)
    .sort((a, b) => RANK[a.type] - RANK[b.type] || streetLength(b.path) - streetLength(a.path));

  /*
    Grown outwards from the most important street, taking whatever touches what
    is there already, and only then starting again somewhere else. Taking them
    in order of importance alone used up the allowance on streets with nothing
    between them. An old square with too many junctions for the planner leaves a
    gap, so more than one network is kept, but not a stray street or two.
  */
  const pool = [...candidates];
  /** Lines in the pool that touch something laid. */
  const touching = new Set<Line>();
  const roads: Road[] = [];
  while (pool.length > 0 && roads.length < SITE_SCALES[scale].streets) {
    const next = pool.findIndex(line => touching.has(line));
    const [line] = pool.splice(Math.max(0, next), 1);
    for (const path of clearOf(line, roads).flatMap(part => buildable(part, line.type, roads))) {
      roads.push({
        id: `osm-${line.id}-${roads.length}`, name: line.name || 'Unnamed street',
        type: line.type, path, distance: Math.round(streetLength(path))
      });
      for (const other of pool) if (!touching.has(other) && meets(path, other.path)) touching.add(other);
    }
  }
  const networks = networksOf(roads).filter(n => n.reduce((sum, r) => sum + r.distance, 0) >= SMALLEST_NETWORK);
  return roads.filter(r => networks.some(n => n.includes(r)));
}

/** Streets grouped by which can be reached from one another. */
function networksOf(roads: Road[]): Road[][] {
  const left = new Set(roads);
  return roads.flatMap(start => {
    if (!left.delete(start)) return [];
    const group = [start];
    for (const road of group) {
      for (const other of [...left]) if (meets(road.path, other.path)) { left.delete(other); group.push(other); }
    }
    return [group];
  });
}

/** The parts of a line inside the imported square, cut exactly at its edge. */
function clipToSite(line: Line, half: number): Line[] {
  const parts: PlanPoint[][] = [];
  let part: PlanPoint[] = [];
  const end = () => { if (part.length > 1) parts.push(part); part = []; };
  for (let i = 1; i < line.path.length; i++) {
    const [ax, az] = line.path[i - 1];
    const [dx, dz] = [line.path[i][0] - ax, line.path[i][1] - az];
    // Liang-Barsky: how far along this step it enters the square and leaves it.
    let from = 0;
    let to = 1;
    for (const [d, room] of [[-dx, ax + half], [dx, half - ax], [-dz, az + half], [dz, half - az]]) {
      if (d === 0) { if (room < 0) to = -1; } else if (d < 0) from = Math.max(from, room / d); else to = Math.min(to, room / d);
    }
    if (from >= to) { end(); continue; }
    if (from > 0) end();
    if (part.length === 0) part.push([ax + dx * from, az + dz * from]);
    part.push([ax + dx * to, az + dz * to]);
    if (to < 1) end();
  }
  end();
  return parts.map(path => ({ ...line, path }));
}

/** Join pieces that carry straight on from one another. */
function join(lines: Line[]): Line[] {
  const heading = (path: PlanPoint[]) => {
    // Away from the shared end, over enough length to ignore a kink at it.
    const from = path[0];
    const to = path.find(p => Math.hypot(p[0] - from[0], p[1] - from[1]) > 10) ?? path[path.length - 1];
    return Math.atan2(to[1] - from[1], to[0] - from[0]);
  };
  const pool = [...lines].sort((a, b) => RANK[a.type] - RANK[b.type] || streetLength(b.path) - streetLength(a.path));
  const out: Line[] = [];
  while (pool.length > 0) {
    let line = pool.shift()!;
    // Grow from one end until nothing carries on from it, then from the other.
    for (let stuck = 0; stuck < 2;) {
      const start = line.path[0];
      let best = -1;
      let straightest = 0.6;   // about 35 degrees
      let next: PlanPoint[] = [];
      pool.forEach((other, i) => {
        if (other.type !== line.type && other.name !== line.name) return;
        const path = samePlace(other.path[0], start) ? other.path
          : samePlace(other.path[other.path.length - 1], start) ? [...other.path].reverse() : null;
        if (!path) return;
        const turn = Math.abs(Math.PI - Math.abs(heading(path) - heading(line.path)));
        if (turn < straightest) { straightest = turn; best = i; next = path; }
      });
      if (best < 0) {
        line = { ...line, path: [...line.path].reverse() };
        stuck++;
        continue;
      }
      line = { ...line, name: line.name ?? pool[best].name, path: [...next.slice(1).reverse(), ...line.path] };
      pool.splice(best, 1);
    }
    out.push(line);
  }
  return out;
}

/**
 * The stretches of a line that do not run along a street already laid.
 *
 * Crossing one is fine. Running beside one closer than both are wide - the
 * other half of a dual carriageway, a service lane - would lay tarmac on tarmac.
 */
function clearOf(line: Line, roads: Road[]): PlanPoint[][] {
  const mine = corridorSection(line.type).edge;
  roads = roads.filter(r => boxesNear(boxOf(r.path), boxOf(line.path), mine + corridorSection(r.type).edge + 1));
  const beside = (x: number, z: number, dx: number, dz: number) => roads.some(road => {
    const near = nearestOnStreet(road.path, x, z);
    if (near.distance >= mine + corridorSection(road.type).edge) return false;
    // Its direction there, from a point a little further along it.
    const ahead = nearestOnStreet(road.path, near.x + dx * 6, near.z + dz * 6);
    const along = Math.hypot(ahead.x - near.x, ahead.z - near.z) / 6;
    return along > 0.8;
  });

  const parts: PlanPoint[][] = [];
  let part: PlanPoint[] = [];
  const end = () => { if (streetLength(part) >= SHORTEST_STREET) parts.push(simplify(part, 0.1)); part = []; };
  for (let i = 1; i < line.path.length; i++) {
    const [ax, az] = line.path[i - 1];
    const [bx, bz] = line.path[i];
    const length = Math.hypot(bx - ax, bz - az);
    if (length === 0) continue;
    const [dx, dz] = [(bx - ax) / length, (bz - az) / length];
    const steps = Math.ceil(length / 5);
    for (let s = i === 1 ? 0 : 1; s <= steps; s++) {
      const x = ax + ((bx - ax) * s) / steps;
      const z = az + ((bz - az) * s) / steps;
      if (beside(x, z, dx, dz)) end(); else part.push([x, z]);
    }
  }
  end();
  return parts;
}

/**
 * As much of a line as the planner's own rules allow.
 *
 * In an old town a long street nearly always has two junctions too close for
 * the planner somewhere along it, and turning the whole street down for that
 * left almost none. It is cut where it meets the streets already laid, and the
 * longest runs between those junctions that can be built are kept, so every
 * piece still ends at a junction.
 */
function buildable(path: PlanPoint[], type: Road['type'], roads: Road[]): PlanPoint[][] {
  const fits = (line: PlanPoint[], others: Road[]) => streetProblems(line, type, [], others).every(p => DRAWN_ONLY.includes(p));
  if (fits(path, roads)) return [path];

  // Where it is cut: its ends, and every meeting on the way, in order.
  roads = roads.filter(r => boxesNear(boxOf(r.path), boxOf(path), 100));
  const cuts: Array<{ along: number; at: PlanPoint; after: number }> = [];
  let travelled = 0;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (const road of roads) {
      for (let j = 1; j < road.path.length; j++) {
        const t = meeting(a, b, road.path[j - 1], road.path[j]);
        if (t !== null) cuts.push({ along: travelled + t * length, at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], after: i });
      }
    }
    travelled += length;
  }
  cuts.push({ along: 0, at: path[0], after: 1 }, { along: travelled, at: path[path.length - 1], after: path.length });
  cuts.sort((a, b) => a.along - b.along);

  const kept: PlanPoint[][] = [];
  for (let from = 0; from < cuts.length - 1;) {
    let to = cuts.length - 1;
    for (; to > from; to--) {
      if (cuts[to].along - cuts[from].along < SHORTEST_STREET) { to = from; break; }
      const run = [cuts[from].at, ...path.slice(cuts[from].after, cuts[to].after), cuts[to].at]
        .filter((p, i, all) => i === 0 || !samePlace(p, all[i - 1]));
      const laid = [...roads, ...kept.map((k, i): Road => ({ id: `kept${i}`, path: k, type, distance: 0 }))];
      if (run.length > 1 && fits(run, laid)) { kept.push(run); break; }
    }
    from = Math.max(to, from + 1);
  }
  return kept;
}

/** How far along ab it meets cd, 0 to 1, or null. */
function meeting(a: PlanPoint, b: PlanPoint, c: PlanPoint, d: PlanPoint): number | null {
  const [rx, rz, sx, sz] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
  const cross = rx * sz - rz * sx;
  if (Math.abs(cross) < 1e-9) return null;
  const t = ((c[0] - a[0]) * sz - (c[1] - a[1]) * sx) / cross;
  const u = ((c[0] - a[0]) * rz - (c[1] - a[1]) * rx) / cross;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/** Whether two streets cross, or one ends on the other. */
function meets(a: PlanPoint[], b: PlanPoint[]): boolean {
  if (!boxesNear(boxOf(a), boxOf(b), 1)) return false;
  return a.some((_, i) => i > 0 && crosses(a[i - 1], a[i], b)) ||
    b.some(p => nearestOnStreet(a, p[0], p[1]).distance < 1) ||
    a.some(p => nearestOnStreet(b, p[0], p[1]).distance < 1);
}

function crosses(a: PlanPoint, b: PlanPoint, path: PlanPoint[]): boolean {
  const side = (p: PlanPoint, q: PlanPoint, r: PlanPoint) =>
    Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return path.some((q, i) => i > 0 &&
    side(a, b, path[i - 1]) !== side(a, b, q) && side(path[i - 1], q, a) !== side(path[i - 1], q, b));
}

// --- Buildings -------------------------------------------------------------

function buildingsFrom(shapes: Array<{ way: MapWay; outline: PlanPoint[] }>, roads: Road[], scale: SiteScale): Location[] {
  const { half, buildings: most } = SITE_SCALES[scale];
  const taken = keepOutGrid(streetKeepOuts(roads));
  const reach = Math.hypot(DESIGN_LIMITS.width.max, DESIGN_LIMITS.depth.max);
  const built = new Grid<Location>(100);
  const { width: { min } } = DESIGN_LIMITS;
  const out: Location[] = [];

  const near = ({ path }: Road, x: number, z: number, within: number) =>
    toBox(boxOf(path), x, z) < within && nearestOnStreet(path, x, z).distance < within;
  const sized = shapes
    .filter(s => s.outline.length > 3)
    .map(s => ({ ...s, ...blockOf(s.outline) }))
    // Bigger than this is a landuse area with a building tag on it.
    .filter(s => Math.abs(s.x) < half && Math.abs(s.z) < half && s.width < 200 && s.depth < 200)
    .filter(s => roads.length === 0 ||
      roads.some(r => near(r, s.x, s.z, NEAR_STREET + Math.max(s.width, s.depth) / 2)))
    .sort((a, b) => b.width * b.depth - a.width * a.depth);

  // Most maps give a height for some buildings; the rest are taken to be typical.
  const heights = sized.map(s => storeys(s.way.tags ?? {})).filter((n): n is number => n !== null).sort((a, b) => a - b);
  const typical = heights.length >= 5 ? heights[heights.length >> 1] : 2;

  for (const { way, x, z, width, depth, angle } of sized) {
    if (out.length >= most) break;
    if (width < min && depth < min) continue;
    const tags = way.tags ?? {};
    const type = typeOf(tags);
    const location: Location = {
      id: `osm-w${way.id}`, name: tags.name || tags['addr:housename'] || `${type} ${out.length + 1}`,
      type, position: [round(x), 0, round(z)], description: '', zone: ZONE[type], color: COLOUR[type],
      design: { width: clampSize(width), depth: clampSize(depth), angle, floors: storeys(tags) ?? typical }
    };
    /*
      Pull the walls in where it meets a street or a neighbour, by whichever of
      width and depth leaves more of it; what still does not fit is a building
      somebody has already been given the land of.
    */
    const land = taken.around(x, z, reach);
    const beside = built.around(x, z, reach);
    const cut = (...axes: Array<'width' | 'depth'>) => axes.reduce((l, axis) => ({
      ...l, design: { ...l.design, [axis]: Math.min(l.design![axis]!, maxDimensionsFor(l, beside, land, PARTY_GAP)[axis]) }
    }), location);
    const area = ({ design }: Location) => design!.width! * design!.depth!;
    const fitted = [cut('width', 'depth'), cut('depth', 'width')]
      .filter(l => !buildingOn(land, [l]) && !findCollision(footprintOf(l), beside, PARTY_GAP))
      .sort((a, b) => area(b) - area(a))[0];
    if (fitted) {
      out.push(fitted);
      built.add(fitted, fitted.position[0], fitted.position[2]);
    }
  }
  return out;
}

const round = (n: number) => Math.round(n * 10) / 10;
const clampSize = (n: number) =>
  round(Math.max(DESIGN_LIMITS.width.min, Math.min(DESIGN_LIMITS.width.max, n)));

/**
 * The rectangle that stands for an outline: turned as it is, with the same
 * middle and area.
 *
 * The tightest box round a shape always lies along one of its sides, so each
 * side is tried. An L or a courtyard fills only part of its box, which is then
 * scaled back to the ground really covered.
 */
function blockOf(outline: PlanPoint[]): { x: number; z: number; width: number; depth: number; angle: number } {
  let twice = 0, cx = 0, cz = 0;
  let best = { width: Infinity, depth: Infinity, angle: 0 };
  outline.forEach(([x0, z0], i) => {
    const [x1, z1] = outline[(i + 1) % outline.length];
    const cross = x0 * z1 - x1 * z0;
    twice += cross; cx += (x0 + x1) * cross; cz += (z0 + z1) * cross;
    if (x0 === x1 && z0 === z1) return;
    const angle = squareTo(x1 - x0, z1 - z0);
    const own = outline.map(([x, z]) => turned((-angle * Math.PI) / 180, x, z));
    const [width, depth] = [0, 1].map(axis => Math.max(...own.map(p => p[axis])) - Math.min(...own.map(p => p[axis])));
    if (width * depth < best.width * best.depth - 0.01) best = { width, depth, angle };
  });
  const box = best.width * best.depth;
  const shrink = box > 0 ? Math.sqrt(Math.min(1, Math.abs(twice) / 2 / box)) : 1;
  const middle = Math.abs(twice) < 1e-6;
  const mean = (axis: 0 | 1) => outline.reduce((n, p) => n + p[axis], 0) / outline.length;
  return {
    x: middle ? mean(0) : cx / (3 * twice), z: middle ? mean(1) : cz / (3 * twice),
    width: best.width * shrink, depth: best.depth * shrink, angle: best.angle
  };
}

function typeOf(tags: Record<string, string>): Location['type'] {
  for (const key of ['amenity', 'building', 'tourism']) {
    const type = BUILDING_TYPE[tags[key]];
    if (type) return type;
  }
  return tags.shop ? 'Shop' : 'Building';
}

/** Storeys from whichever tag the mapper used, or null where the map is silent. */
function storeys(tags: Record<string, string>): number | null {
  const levels = parseFloat(tags['building:levels']);
  const height = parseFloat(tags.height);
  const floors = levels > 0 ? levels : height > 0 ? height / 3.5 : null;
  if (floors === null) return null;
  return Math.max(DESIGN_LIMITS.floors.min, Math.min(DESIGN_LIMITS.floors.max, Math.round(floors)));
}
