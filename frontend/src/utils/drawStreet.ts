import { Vector3 } from 'three';
import type { Location, Road } from '../types/city';
import { corridorSection } from './corridor';
import { boxesNear, boxOf } from './grid';
import { cornersOf, roundCorners } from './editStreet';
import { Crossing, CrossingStyle, findCrossings, JUNCTION_SPACING, pointAlong } from './roadCrossings';
import { endNode } from './roadNetwork';
import { buildingOn, nearestOnStreet, PlanPoint, streetKeepOuts, streetLength, streetName } from './streets';

/** How near a street a picked point has to be to land on it. */
const SNAP = 12;
/** The grid points land on away from any street, metres. */
const GRID = 10;
/** Shortest street worth building. */
const MIN_LENGTH = 20;

/**
 * Where a picked point lands: on a street's end or its centre-line if it is
 * near one, so streets actually meet, and on the grid otherwise.
 */
export function snapToStreets(x: number, z: number, roads: Road[]): PlanPoint {
  for (const { path } of roads) {
    for (const end of [path[0], path[path.length - 1]]) {
      if (Math.hypot(end[0] - x, end[1] - z) <= SNAP) return [end[0], end[1]];
    }
  }
  const near = roads
    .map(r => nearestOnStreet(r.path, x, z))
    .reduce<ReturnType<typeof nearestOnStreet> | null>((a, b) => (!a || b.distance < a.distance ? b : a), null);
  if (near && near.distance <= SNAP) return [near.x, near.z];
  return [Math.round(x / GRID) * GRID, Math.round(z / GRID) * GRID];
}

/** Where streets meet, settled in plan: no need to lay them on the ground. */
export function planCrossings(roads: Road[], styles: Record<string, CrossingStyle> = {}): Crossing[] {
  return findCrossings(roads.map(road => ({
    road,
    path: road.path.map(([x, z]) => new Vector3(x, 0, z)),
    fromId: endNode(road.path[0]),
    toId: endNode(road.path[road.path.length - 1])
  })), styles);
}

/** Does the street come back over ground it has already taken? */
function meetsItself(path: PlanPoint[], type: Road['type']): boolean {
  const { edge } = corridorSection(type);
  const line = path.map(([x, z]) => new Vector3(x, 0, z));
  const length = streetLength(path);
  const points = Array.from({ length: Math.ceil(length / edge) + 1 }, (_, i) => pointAlong(line, i * edge));
  // A half circle no tighter than a bend may be is longer than this many steps.
  return points.some((p, i) => points.slice(i + 4).some(q => p.distanceTo(q) < edge * 2));
}

export const TOO_SHORT = `A street has to be at least ${MIN_LENGTH} m long.`;
const TOO_SHARP = 'That bend is too sharp. Give it a wider angle or longer sides.';
const INTO_ITSELF = 'A street cannot run into itself.';
const JOINED = 'Two streets already join end to end there. Meet one of them further along.';
/** Faults in a line somebody draws. A street that is really there is taken as it is. */
export const DRAWN_ONLY = [TOO_SHARP, INTO_ITSELF, JOINED];

/**
 * Everything that stops a street being built along this line; empty if nothing.
 *
 * One rule for the editor, its preview and the assistant.
 */
export function streetProblems(
  corners: PlanPoint[], type: Road['type'], locations: Location[], roads: Road[]
): string[] {
  const problems: string[] = [];
  const { path, tight } = roundCorners(corners, type, locations);
  // Of the line as drawn: rounding a hairpin leaves next to nothing of it.
  const length = streetLength(corners);
  if (length < MIN_LENGTH) problems.push(TOO_SHORT);
  if (length < 1) return problems;
  if (tight) problems.push(TOO_SHARP);
  if (meetsItself(path, type)) problems.push(INTO_ITSELF);

  // Only streets that come near this one can meet it, run along it or crowd it.
  const reach = JUNCTION_SPACING + corridorSection('main').edge * 2;
  roads = roads.filter(r => boxesNear(boxOf(r.path), boxOf(path), reach));

  const keepOuts = streetKeepOuts([{ path, type }]);
  const inTheWay = buildingOn(keepOuts, locations);
  if (inTheWay) problems.push(`${inTheWay.name} is in the way.`);

  const along = roads.find(r => {
    const on = keepOuts.filter(k => nearestOnStreet(r.path, k.x, k.z).distance < corridorSection(r.type).edge + k.radius);
    return on.length > keepOuts.length / 2;
  });
  if (along) problems.push(`That runs along ${streetName(along)}.`);

  const joins = (end: PlanPoint) => roads.filter(r =>
    [r.path[0], r.path[r.path.length - 1]].some(e => Math.hypot(e[0] - end[0], e[1] - end[1]) < 0.5)).length;
  if ([path[0], path[path.length - 1]].some(end => joins(end) > 1)) {
    problems.push(JOINED);
  }

  const draft: Road = { id: '\uffffdraft', path, type, distance: 0 };
  const crossings = planCrossings([...roads, draft]);
  const own = crossings.filter(c => c.secondaryId === draft.id || c.primaryId === draft.id);
  const crowded = own.some(c => crossings.some(o => o !== c && o.point.distanceTo(c.point) < JUNCTION_SPACING));
  if (crowded) problems.push(`That crosses within ${JUNCTION_SPACING} m of another junction.`);
  return problems;
}

/** Why a street cannot be built along this line, or null if it can. */
export const streetProblem = (...args: Parameters<typeof streetProblems>): string | null =>
  streetProblems(...args)[0] ?? null;

/**
 * Why these changed streets cannot be built, or null if they can. What was
 * already wrong with one does not count: streets off a real map sit closer to
 * each other than this would ever let anyone draw them.
 */
export function editProblem(changed: Road[], locations: Location[], roads: Road[]): string | null {
  const next = roads.map(r => changed.find(c => c.id === r.id) ?? r);
  for (const road of changed) {
    const others = (all: Road[]) => all.filter(r => r.id !== road.id);
    const problems = streetProblems(cornersOf(road), road.type, locations, others(next));
    if (problems.length === 0) continue;
    const old = roads.find(r => r.id === road.id);
    const before = old ? streetProblems(cornersOf(old), old.type, locations, others(roads)) : [];
    const fresh = problems.find(p => !before.includes(p));
    if (fresh) return fresh;
  }
  return null;
}
