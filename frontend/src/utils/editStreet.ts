import type { Location, Road } from '../types/city';
import { corridorSection } from './corridor';
import { planCrossings } from './drawStreet';
import { bendRadius } from './irc';
import { BRIDGE_RAMP, CrossingStyle } from './roadCrossings';
import { buildingOn, nearestOnStreet, PlanPoint, simplify, streetKeepOuts, streetLength } from './streets';

/** Changing streets that are already there. Every function returns new ones. */

/** Points turning less than this are left as they are, radians. */
const STRAIGHT = 0.1;
/** Bends gentler than this never fold the street over itself, radians. */
const GENTLE = 0.35;

/**
 * The line a street with these corners runs along, each bend an arc.
 *
 * A corner left sharp folds the inside of the street over itself: the
 * carriageway is a strip with a width, and the inner edge would have to run
 * backwards. So the inside of every bend keeps clear of the street's own edge.
 *
 * `tight` when some corner has no room for such an arc.
 *
 * Bends are as wide as the design speed asks for, and tighter only where a side
 * is too short for that or a building stands on the line. Such a street can be
 * built, and its checks say that its bend is below the standard.
 */
export function roundCorners(
  corners: PlanPoint[], type: Road['type'], buildings: Location[] = []
): { path: PlanPoint[]; tight: boolean } {
  const least = corridorSection(type).edge + 8;
  const wanted = Math.max(least, bendRadius(type));
  const widest = roundedTo(corners, type, wanted);
  const clear = ({ path }: typeof widest) => !buildingOn(streetKeepOuts([{ path, type }]), buildings);
  if (corners.length < 3 || buildings.length === 0 || clear(widest)) return widest;
  for (const share of [0.75, 0.5, 0.25, 0]) {
    const tighter = roundedTo(corners, type, least + (wanted - least) * share);
    if (clear(tighter)) return tighter;
  }
  return widest;
}

/** @param wanted radius of every bend that has room for it, metres */
function roundedTo(corners: PlanPoint[], type: Road['type'], wanted: number): { path: PlanPoint[]; tight: boolean } {
  const { edge } = corridorSection(type);
  const path: PlanPoint[] = [corners[0]];
  let tight = false;

  for (let i = 1; i < corners.length - 1; i++) {
    const [[ax, az], [x, z], [bx, bz]] = [corners[i - 1], corners[i], corners[i + 1]];
    const before = Math.hypot(x - ax, z - az);
    const after = Math.hypot(bx - x, bz - z);
    if (before === 0 || after === 0) continue;
    const [ux, uz] = [(x - ax) / before, (z - az) / before];
    const [vx, vz] = [(bx - x) / after, (bz - z) / after];
    const turn = Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz);
    if (Math.abs(turn) < STRAIGHT) {
      path.push([x, z]);
      continue;
    }

    // Two bends share the stretch between them; a street's end needs none of it.
    const room = Math.min(i === 1 ? before : before / 2, i === corners.length - 2 ? after : after / 2);
    const slope = Math.tan(Math.abs(turn) / 2);
    const cut = Math.min(wanted * slope, room);
    const radius = cut / slope;
    if (radius < edge + 1 && Math.abs(turn) > GENTLE) tight = true;

    // From where the arc leaves the first side, turning about its centre.
    const side = Math.sign(turn);
    const [sx, sz] = [x - ux * cut, z - uz * cut];
    const [cx, cz] = [sx - uz * side * radius, sz + ux * side * radius];
    const steps = Math.max(2, Math.ceil(Math.abs(turn) / 0.12), Math.ceil((Math.abs(turn) * radius) / 8));
    for (let s = 0; s <= steps; s++) {
      const angle = (turn * s) / steps;
      const [dx, dz] = [sx - cx, sz - cz];
      path.push([
        cx + dx * Math.cos(angle) - dz * Math.sin(angle),
        cz + dx * Math.sin(angle) + dz * Math.cos(angle)
      ]);
    }
  }
  path.push(corners[corners.length - 1]);
  return { path, tight };
}

/** The points a street is edited by. One off the map has a point every few metres, too many to drag. */
export const cornersOf = (road: Road): PlanPoint[] => road.corners ?? simplify(road.path, 1.5);

/** Does this street stop on that one, or carry on from it? */
export const endsOn = ({ path }: Road, other: Road): boolean =>
  [path[0], path[path.length - 1]].some(([x, z]) => nearestOnStreet(other.path, x, z).distance <= 0.5);

const same = (a: PlanPoint, b: PlanPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.5;

const lay = (road: Road, corners: PlanPoint[], buildings: Location[], type = road.type): Road => {
  const { path } = roundCorners(corners, type, buildings);
  return { ...road, type, corners, path, distance: Math.round(streetLength(path)) };
};

/**
 * Give a street other corners or another class, and bring along the streets
 * that end on it: they would otherwise be left stopping short of it.
 *
 * @returns the streets that changed, the edited one first.
 */
export function reshapeStreet(
  roads: Road[], id: string, corners: PlanPoint[], type?: Road['type'], buildings: Location[] = []
): Road[] {
  const old = roads.find(r => r.id === id);
  if (!old) return [];
  const next = lay(old, corners, buildings, type);
  const ends = (path: PlanPoint[]) => [path[0], path[path.length - 1]];
  const [oldEnds, newEnds] = [ends(old.path), ends(next.path)];

  const follow = (end: PlanPoint): PlanPoint => {
    const joined = oldEnds.findIndex(e => same(e, end));
    if (joined >= 0) return newEnds[joined];
    if (nearestOnStreet(old.path, end[0], end[1]).distance > 0.5) return end;
    const { x, z } = nearestOnStreet(next.path, end[0], end[1]);
    return [x, z];
  };
  const followers = roads.filter(r => r.id !== id).flatMap(r => {
    const [from, to] = ends(r.path);
    const [start, finish] = [follow(from), follow(to)];
    if (same(start, from) && same(finish, to)) return [];
    return [lay(r, [start, ...cornersOf(r).slice(1, -1), finish], buildings)];
  });
  return [next, ...followers];
}

/** Shortest piece a split may leave, and how far it keeps from a junction. */
const SPLIT_CLEAR = 30;

/**
 * Cut a street in two at the point on it nearest to this one. The first part
 * keeps the id; its shape does not change. A message when it cannot be cut.
 */
export function splitStreet(
  roads: Road[], id: string, at: PlanPoint, newId: string, styles: Record<string, CrossingStyle>
): [Road, Road] | string {
  const road = roads.find(r => r.id === id);
  if (!road) return 'That street is gone.';
  const cut = nearestOnStreet(road.path, at[0], at[1]);
  const point: PlanPoint = [cut.x, cut.z];
  if (cut.along < SPLIT_CLEAR || streetLength(road.path) - cut.along < SPLIT_CLEAR) {
    return `Split it at least ${SPLIT_CLEAR} m from either end.`;
  }
  // A drawn street's line leaves the line of its corners only round a bend. Cut
  // there, each part would be drawn again with a bend of its own.
  if (road.corners && nearestOnStreet(road.corners, cut.x, cut.z).distance > 0.5) return 'Split it on a straight, clear of the bend.';
  for (const c of planCrossings(roads, styles)) {
    if (c.primaryId !== id && c.secondaryId !== id) continue;
    const distance = Math.abs(nearestOnStreet(road.path, c.point.x, c.point.y).along - cut.along);
    if (distance < SPLIT_CLEAR) return `Split it at least ${SPLIT_CLEAR} m from a junction.`;
    if (c.overId === id && distance < BRIDGE_RAMP) return 'Split it clear of the bridge and its ramps.';
  }

  const part = (points: PlanPoint[], first: boolean) => {
    const kept = points.filter(([x, z]) => {
      const { along } = nearestOnStreet(road.path, x, z);
      return first ? along < cut.along - 0.5 : along > cut.along + 0.5;
    });
    return first ? [...kept, point] : [point, ...kept];
  };
  const make = (first: boolean): Road => {
    const path = part(road.path, first);
    return { ...road, path, corners: part(cornersOf(road), first), distance: Math.round(streetLength(path)) };
  };
  return [make(true), { ...make(false), id: newId }];
}

/**
 * The junction choices that still hold after the streets have changed.
 *
 * A choice is filed under the two streets' ids, and "bridge" means the one with
 * the lower id goes over. After a split half of the junctions belong to a street
 * with a new id, so each junction takes the choice of the old one nearest to it
 * between the same two streets, with the same street on top.
 *
 * @param origin the id a street had before, for a street that is part of another.
 */
export function carryStyles(
  before: Road[], after: Road[], styles: Record<string, CrossingStyle>, origin: Record<string, string> = {}
): Record<string, CrossingStyle> {
  const was = (id: string) => origin[id] ?? id;
  const old = planCrossings(before).filter(c => styles[c.key]);
  const out: Record<string, CrossingStyle> = {};
  if (old.length === 0) return out;
  for (const c of planCrossings(after)) {
    const pair = [was(c.primaryId), was(c.secondaryId)];
    const [match] = old
      .filter(o => pair.includes(o.primaryId) && pair.includes(o.secondaryId))
      .sort((a, b) => a.point.distanceTo(c.point) - b.point.distanceTo(c.point));
    if (!match) continue;
    const style = styles[match.key];
    const swapped = pair[0] !== match.primaryId;
    out[c.key] = !swapped ? style : style === 'bridge' ? 'underpass' : style === 'underpass' ? 'bridge' : style;
  }
  return out;
}
