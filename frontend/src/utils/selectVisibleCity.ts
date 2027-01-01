import { Location, Road } from '../types/city';

/** The last answer for each list of buildings, so that asking again gives the same array. */
const known = new WeakMap<Location[], { sectors: string; visible: Location[] }>();

/**
 * Decide what the viewer actually renders for a given sector selection.
 *
 * Storage is the single source of truth, so this is a pure filter — it must not
 * merge in template data. Two rules matter:
 *
 *  - A location with no zone is user-placed and is always shown. Filtering on
 *    `activeSectors.includes(zone || '')` used to drop every freshly placed
 *    building, which is why placement looked like it did nothing.
 *  - Every street is drawn. Streets are laid out before the buildings, so
 *    switching a sector off empties its blocks and leaves the city's layout.
 */
export function selectVisibleCity(
  locations: Location[],
  roads: Road[],
  activeSectors: string[]
): { locations: Location[]; roads: Road[] } {
  const sectors = activeSectors.join();
  let answer = known.get(locations);
  if (answer?.sectors !== sectors) {
    const visible = locations.filter(location => !location.zone || activeSectors.includes(location.zone));
    answer = { sectors, visible };
    known.set(locations, answer);
  }
  return { locations: answer.visible, roads };
}
