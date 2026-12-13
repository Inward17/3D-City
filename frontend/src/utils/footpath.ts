import * as THREE from 'three';
import { Road, Location } from '../types/city';
import { pavementWidthFor } from './scale';

export { pavementWidthFor };
import { NetworkRoad } from './roadNetwork';
import { buildingCapacity, occupancyFactor } from './cityMetrics';
import { levelAt, corridorSection, KERB_HEIGHT } from './corridor';

export { KERB_HEIGHT };

/**
 * Footways, and the people on them.
 *
 * The model had roads and nothing beside them. Every trip in it was a vehicle
 * trip, and a street with no footway is not a street — it is a road corridor
 * with buildings arranged around it. Most journeys in a dense city are made on
 * foot, and a plan that cannot show them cannot be argued about.
 *
 * The footway is not decoration here: its width follows the road it serves, so
 * a residential lane gets a domestic pavement and an arterial gets one sized
 * for the crowds an arterial carries.
 */

/** Distance from the road centre to the middle of the footway. */
export function footpathOffset(type: Road['type']): number {
  const section = corridorSection(type);
  return section.kerb + section.footwayWidth / 2;
}

/**
 * The line people walk along, one side of a road.
 *
 * Offset from the routed centreline rather than from a straight chord, so a
 * footway follows its road around whatever the road bends around. Heights come
 * from the road, plus the kerb — the pavement is built with the street, not
 * laid on the landscape afterwards, so it rises and falls with the carriageway
 * including over a bridge.
 *
 * @param side +1 for the left-hand footway in the direction of travel, -1 right.
 */
export function footpathCentreline(
  path: THREE.Vector3[],
  type: Road['type'],
  side: 1 | -1
): THREE.Vector3[] {
  const offset = footpathOffset(type) * side;
  const out: THREE.Vector3[] = [];

  for (let i = 0; i < path.length; i++) {
    const previous = path[Math.max(0, i - 1)];
    const next = path[Math.min(path.length - 1, i + 1)];

    const dx = next.x - previous.x;
    const dz = next.z - previous.z;
    const length = Math.hypot(dx, dz);
    if (length === 0) {
      out.push(path[i].clone());
      continue;
    }

    // Left-hand normal in the ground plane.
    const x = path[i].x + (-dz / length) * offset;
    const z = path[i].z + (dx / length) * offset;

    /*
      Height taken from the ground beside the road, not from the road's own
      centreline. On a cross-slope the two differ by far more than a kerb, so
      walkers placed at carriageway level ended up floating over the verge on
      the low side and buried in it on the high one.
    */
    out.push(new THREE.Vector3(
      x, levelAt(path[i], x, z) + KERB_HEIGHT, z
    ));
  }

  return out;
}

/** Walking pace on the flat, metres per second. */
export const WALK_SPEED = 1.35;

/**
 * How briskly people walk on this footway.
 *
 * A little variation per person, because a pavement where everyone moves at
 * exactly the same pace reads as a conveyor belt rather than as a crowd. The
 * spread is what real observations give: most walkers within about 20% of the
 * mean, with the slowest around a metre a second.
 */
export function paceFor(unit: number): number {
  return WALK_SPEED * (0.78 + unit * 0.44);
}

export interface Footway {
  /** Points to walk along, in order. */
  line: THREE.Vector3[];
  length: number;
  /** How many people this footway should be carrying. */
  walkers: number;
  width: number;
}

/**
 * The footways of a network, with a population for each.
 *
 * Numbers come from the buildings a footway runs between and the hour of the
 * day, through the same occupancy curves the vehicle demand uses. So a street
 * of offices is busy on foot at nine and empty at midnight, and the pavements
 * fill and empty for the same reason the roads do rather than on a timer of
 * their own.
 */
export function footwaysFor(
  network: NetworkRoad[],
  locations: Location[],
  hour: number,
  density: number
): Footway[] {
  const byId = new Map(locations.map(l => [l.id, l]));
  const footways: Footway[] = [];

  for (const entry of network) {
    // A bridge deck has no footway in this model: the ramps are structures,
    // and putting pedestrians on them implies a crossing that is not drawn.
    if (entry.bridges.length > 0) continue;

    const from = byId.get(entry.fromId);
    const to = byId.get(entry.toId);
    if (!from || !to) continue;

    /*
      People on the street are a share of the people in the buildings at each
      end, at this hour. Divided between the two footways, and between this
      street and every other one those buildings are on.
    */
    const activity = [from, to].reduce((sum, building) => {
      const capacity = buildingCapacity(building);
      return sum + capacity * occupancyFactor(
        building.type, Math.floor(hour), building.zone
      );
    }, 0);

    let length = 0;
    for (let i = 1; i < entry.path.length; i++) {
      length += entry.path[i].distanceTo(entry.path[i - 1]);
    }
    if (length <= 0) continue;

    const width = corridorSection(entry.road.type).footwayWidth;

    for (const side of [1, -1] as const) {
      footways.push({
        line: footpathCentreline(entry.path, entry.road.type, side),
        length,
        width,
        /*
          Bounded per side so one enormous building cannot pack a pavement
          solid, and so a long street is not given the same crowd as a short
          one — people spread along a footway, they do not stack at its end.
        */
        walkers: Math.max(0, Math.min(
          Math.round(length / 12),
          Math.round((activity * density) / 220)
        ))
      });
    }
  }

  return footways;
}

/** Position along a footway at a given distance, wrapping at the end. */
export function walkAlong(
  footway: Footway,
  distance: number,
  into = new THREE.Vector3()
): { position: THREE.Vector3; heading: number } {
  const wrapped = ((distance % footway.length) + footway.length) % footway.length;

  let travelled = 0;
  for (let i = 1; i < footway.line.length; i++) {
    const segment = footway.line[i].distanceTo(footway.line[i - 1]);
    if (travelled + segment >= wrapped || i === footway.line.length - 1) {
      const t = segment === 0 ? 0 : (wrapped - travelled) / segment;
      into.lerpVectors(footway.line[i - 1], footway.line[i], Math.min(1, Math.max(0, t)));

      const dx = footway.line[i].x - footway.line[i - 1].x;
      const dz = footway.line[i].z - footway.line[i - 1].z;
      return { position: into, heading: Math.atan2(-dz, dx) };
    }
    travelled += segment;
  }

  into.copy(footway.line[0]);
  return { position: into, heading: 0 };
}
