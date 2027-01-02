import type { Location, Road } from '../types/city';
import { corridorSection } from './corridor';
import { distanceToFootprint, Footprint, footprintOf, KeepOut } from './buildingCollision';
import { Box, boxOf, Grid, toBox } from './grid';

/**
 * Streets in plan: their length, what fronts them, and the land they take.
 *
 * Heights and junctions belong to the road network; everything here needs only
 * the line a street was drawn along.
 */

export type PlanPoint = [number, number];

/** Furthest a building's wall may stand from a street and still be served by it. */
export const ACCESS_REACH = 40;

export function streetLength(path: PlanPoint[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  }
  return total;
}

/** Is this a street that can be drawn, whatever it was read from? */
export function validStreet(road: unknown): boolean {
  const line = (path: unknown) => Array.isArray(path) && path.length >= 2 &&
    path.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
  const { path, corners } = (road ?? {}) as Partial<Road>;
  return line(path) && (corners === undefined || line(corners));
}

export const streetName = (road: Pick<Road, 'name'> | undefined): string =>
  road?.name || 'Unnamed street';

export interface OnStreet {
  x: number;
  z: number;
  /** Metres from the street's start. */
  along: number;
  /** Metres from the point asked about. */
  distance: number;
}

/** The nearest point on a street's centre-line. */
export function nearestOnStreet(path: PlanPoint[], x: number, z: number): OnStreet {
  let best: OnStreet = { x: path[0][0], z: path[0][1], along: 0, distance: Infinity };
  let travelled = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, az] = path[i - 1];
    const dx = path[i][0] - ax;
    const dz = path[i][1] - az;
    const length = Math.hypot(dx, dz);
    const t = length === 0 ? 0
      : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length ** 2));
    const px = ax + dx * t;
    const pz = az + dz * t;
    const distance = Math.hypot(x - px, z - pz);
    if (distance < best.distance) best = { x: px, z: pz, along: travelled + length * t, distance };
    travelled += length;
  }
  return best;
}

/** Drop points that bend the line by less than a couple of metres. */
export function simplify(path: PlanPoint[], tolerance = 2.5): PlanPoint[] {
  if (path.length < 3) return path;
  const [a, b] = [path[0], path[path.length - 1]];
  let furthest = 0;
  let at = 0;
  for (let i = 1; i < path.length - 1; i++) {
    const { distance } = nearestOnStreet([a, b], path[i][0], path[i][1]);
    if (distance > furthest) { furthest = distance; at = i; }
  }
  if (furthest <= tolerance) return [a, b];
  return [...simplify(path.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(path.slice(at), tolerance)];
}

export interface Frontage extends OnStreet {
  roadId: string;
}

const filed = new WeakMap<object, Grid<unknown>>();

/** The streets that may pass within `reach` of a point. The list is filed once, so never one that is added to. */
export function roadsNear<R extends Pick<Road, 'path'>>(roads: R[], x: number, z: number, reach: number): R[] {
  let grid = filed.get(roads) as Grid<R> | undefined;
  if (!grid) {
    filed.set(roads, grid = new Grid(100));
    for (const road of roads) {
      const b = boxOf(road.path);
      grid.add(road, b.x0, b.z0, b.x1, b.z1);
    }
  }
  return grid.around(x, z, reach);
}

/** How far from a building's middle a street it fronts can be. */
export const furthestStreet = ({ width, depth }: Footprint) => ACCESS_REACH + Math.hypot(width, depth) / 2;

/** Every street a building fronts, nearest first. A corner plot has two. */
export function frontagesOf(location: Location, roads: Road[]): Frontage[] {
  const box = footprintOf(location);
  const [x, , z] = location.position;
  const furthest = furthestStreet(box);
  return roadsNear(roads, x, z, furthest)
    .filter(road => toBox(boxOf(road.path), x, z) <= furthest)
    .map(road => ({ roadId: road.id, ...nearestOnStreet(road.path, x, z) }))
    .filter(f => distanceToFootprint(f.x, f.z, box) <= ACCESS_REACH)
    .sort((a, b) => a.distance - b.distance);
}

/**
 * Work out something for each building from the streets near it, and keep the
 * answer until one of those streets changes.
 *
 * @param work the answer, and how far from the building's middle a street can be and still alter it
 */
export function keptByStreets<R extends Pick<Road, 'path'>, T>(
  work: (location: Location, roads: R[]) => { value: T; reach: number }
): (roads: R[]) => (location: Location) => T {
  let last: R[] = [];
  let kept = new WeakMap<Location, { value: T; reach: number; edits: number }>();
  /** Where each edit since then added or took away a street. */
  let edits: Box[][] = [];

  return roads => {
    if (roads !== last) {
      const [before, now] = [new Set(last), new Set(roads)];
      const changed = [...last.filter(r => !now.has(r)), ...roads.filter(r => !before.has(r))];
      // Of two streets just as near, the first listed counts, so the order has to be the same too.
      const others = last.filter(r => now.has(r));
      const inOrder = roads.filter(r => before.has(r)).every((r, i) => r === others[i]);
      if (inOrder && changed.length < 100 && edits.length < 1000) edits.push(changed.map(r => boxOf(r.path)));
      else [kept, edits] = [new WeakMap(), []];
      last = roads;
    }
    return location => {
      // Asked by something still drawing an older city.
      if (roads !== last) return work(location, roads).value;
      const [x, , z] = location.position;
      const had = kept.get(location);
      if (had && edits.slice(had.edits).every(boxes => boxes.every(b => toBox(b, x, z) > had.reach))) {
        had.edits = edits.length;
        return had.value;
      }
      const answer = work(location, roads);
      kept.set(location, { ...answer, edits: edits.length });
      return answer.value;
    };
  };
}

/**
 * The land streets occupy, footways included, as overlapping circles: half a
 * carriageway apart, so no footprint slips through between two.
 */
export function streetKeepOuts(roads: Array<Pick<Road, 'path' | 'type'>>): KeepOut[] {
  const out: KeepOut[] = [];
  for (const { path, type } of roads) {
    const { kerb, edge } = corridorSection(type);
    for (let i = 1; i < path.length; i++) {
      const [ax, az] = path[i - 1];
      const [bx, bz] = path[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / kerb));
      for (let s = i === 1 ? 0 : 1; s <= steps; s++) {
        out.push({ x: ax + ((bx - ax) * s) / steps, z: az + ((bz - az) * s) / steps, radius: edge });
      }
    }
  }
  return out;
}

/** Circles of land, filed by where they are. */
export function keepOutGrid(keepOuts: KeepOut[]): Grid<KeepOut> {
  const grid = new Grid<KeepOut>(40);
  for (const k of keepOuts) grid.add(k, k.x - k.radius, k.z - k.radius, k.x + k.radius, k.z + k.radius);
  return grid;
}

/** The first building standing on this land, if any. */
export function buildingOn(keepOuts: KeepOut[], buildings: Location[]): Location | undefined {
  return buildings.find(b => {
    const box = footprintOf(b);
    return keepOuts.some(k => distanceToFootprint(k.x, k.z, box) < k.radius);
  });
}

/** One street of a grid: where it sits across the plan, and what it is. */
export interface GridLine {
  name: string;
  at: number;
  type: Road['type'];
}

/**
 * A street grid: avenues running north-south, streets running east-west.
 *
 * Each runs on past the last one it crosses by `overshoot`, so the junctions
 * round the edge are full crossroads and the city can carry on from there.
 */
export function gridStreets(avenues: GridLine[], streets: GridLine[], overshoot = 40): Road[] {
  const span = (lines: GridLine[]): PlanPoint => [
    Math.min(...lines.map(l => l.at)) - overshoot, Math.max(...lines.map(l => l.at)) + overshoot
  ];
  const [west, east] = span(avenues);
  const [north, south] = span(streets);
  const road = (id: string, line: GridLine, path: PlanPoint[]): Road =>
    ({ id, name: line.name, type: line.type, path, distance: streetLength(path) });
  return [
    ...avenues.map((a, i) => road(`avenue-${i + 1}`, a, [[a.at, north], [a.at, south]])),
    ...streets.map((s, i) => road(`street-${i + 1}`, s, [[west, s.at], [east, s.at]]))
  ];
}
