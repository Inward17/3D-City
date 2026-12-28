import { Vector3 } from 'three';
import type { Location, Road } from '../types/city';
import { corridorSection } from './corridor';
import { findCrossings } from './roadCrossings';
import { endNode } from './roadNetwork';
import { buildingOn, nearestOnStreet, PlanPoint, streetKeepOuts, streetLength, streetName } from './streets';

/** How near a street a picked point has to be to land on it. */
const SNAP = 12;
/** The grid points land on away from any street, metres. */
const GRID = 10;
/** Shortest street worth building. */
const MIN_LENGTH = 20;
/** Two junctions nearer than this would lie on top of each other. */
const JUNCTION_SPACING = 30;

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

/**
 * Why a street cannot be built along this line, or null if it can.
 *
 * One rule for the editor, its preview and the assistant.
 */
export function streetProblem(
  path: PlanPoint[], type: Road['type'], locations: Location[], roads: Road[]
): string | null {
  if (streetLength(path) < MIN_LENGTH) return `A street has to be at least ${MIN_LENGTH} m long.`;

  const keepOuts = streetKeepOuts([{ path, type }]);
  const inTheWay = buildingOn(keepOuts, locations);
  if (inTheWay) return `${inTheWay.name} is in the way.`;

  const along = roads.find(r => {
    const on = keepOuts.filter(k => nearestOnStreet(r.path, k.x, k.z).distance < corridorSection(r.type).edge + k.radius);
    return on.length > keepOuts.length / 2;
  });
  if (along) return `That runs along ${streetName(along)}.`;

  const draft: Road = { id: '\uffffdraft', path, type, distance: 0 };
  // Where streets meet is settled in plan; no need to lay them on the ground.
  const crossings = findCrossings([...roads, draft].map(road => ({
    road,
    path: road.path.map(([x, z]) => new Vector3(x, 0, z)),
    fromId: endNode(road.path[0]),
    toId: endNode(road.path[road.path.length - 1])
  })));
  const own = crossings.filter(c => c.secondaryId === draft.id || c.primaryId === draft.id);
  const crowded = own.some(c => crossings.some(o => o !== c && o.point.distanceTo(c.point) < JUNCTION_SPACING));
  return crowded ? `That crosses within ${JUNCTION_SPACING} m of another junction.` : null;
}
