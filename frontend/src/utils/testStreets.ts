import { Location, Road } from '../types/city';
import { PlanPoint, streetLength } from './streets';

/**
 * Fixtures for tests that need a small network.
 *
 * `at` places something and remembers where; `link` runs a straight street
 * between two such places, as they stand at the time.
 */
const placed = new Map<string, PlanPoint>();

export const at = (id: string, x: number, z: number, over: Partial<Location> = {}): Location => {
  placed.set(id, [x, z]);
  return { id, name: id, type: 'Building', position: [x, 0, z], description: '', zone: 'commercial', ...over };
};

export const link = (id: string, from: string, to: string, type: Road['type'] = 'secondary'): Road => {
  const path = [from, to].map(end => placed.get(end) ?? [NaN, NaN]) as PlanPoint[];
  if (path.flat().some(Number.isNaN)) throw new Error(`link ${id}: place ${from} and ${to} with at() first`);
  return { id, name: id, path, distance: streetLength(path), type };
};
