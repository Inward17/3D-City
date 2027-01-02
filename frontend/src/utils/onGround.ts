import type { Location } from '../types/city';
import { getEffectiveDimensions } from './buildingDimensions';

/** Whether a building takes up the same land, used for the same thing, however high it is. */
export function sameOnGround(a: Location, b: Location): boolean {
  if (a === b) return true;
  const [p, q] = [getEffectiveDimensions(a), getEffectiveDimensions(b)];
  return a.id === b.id && a.type === b.type && a.zone === b.zone
    && a.position[0] === b.position[0] && a.position[2] === b.position[2]
    && p.width === q.width && p.depth === q.depth && p.angle === q.angle;
}

const known = new WeakMap<Location[], Location[]>();
let last: Location[] = [];

/**
 * The buildings as streets, plots and trees know them: by the land they stand on.
 *
 * An edit gives a new list, and everything made from the list is made again.
 * For one that only changes heights, names or colours this is still the old
 * list, so nothing on the ground is. Never read those from what it returns.
 */
export function onGround(locations: Location[]): Location[] {
  let answer = known.get(locations);
  if (!answer) {
    const same = locations.length === last.length && locations.every((l, i) => sameOnGround(l, last[i]));
    known.set(locations, answer = same ? last : locations);
    last = answer;
  }
  return answer;
}
