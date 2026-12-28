import type { Location, Road } from '../types/city';
import { corridorSection } from './corridor';
import { distanceToFootprint, footprintOf, KeepOut } from './buildingCollision';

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

/** Every street a building fronts, nearest first. A corner plot has two. */
export function frontagesOf(location: Location, roads: Road[]): Frontage[] {
  const box = footprintOf(location);
  const [x, , z] = location.position;
  return roads
    .map(road => ({ roadId: road.id, ...nearestOnStreet(road.path, x, z) }))
    .filter(f => distanceToFootprint(f.x, f.z, box) <= ACCESS_REACH)
    .sort((a, b) => a.distance - b.distance);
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
