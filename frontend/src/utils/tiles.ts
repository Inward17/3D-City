import { PAINTED_EXTENT } from './terrain';
import { SITE_SCALES } from './siteScale';

/** Side of a tile, metres. */
export const TILE = 400;

/** Things that are drawn together, and left out together. */
export interface Tile<T> {
  key: string;
  /** Its middle, or null for the one tile a district is. */
  centre: [number, number] | null;
  /** Its side, metres. */
  side: number;
  items: T[];
}

/**
 * Split a big site into squares, so that what is behind the camera is not drawn
 * and what is far off is drawn simply. A district is one tile: it is all in
 * view most of the time, and more tiles would only be more draw calls.
 */
export function tilesOf<T>(items: T[], at: (item: T) => [number, number], side = TILE): Array<Tile<T>> {
  if (PAINTED_EXTENT <= SITE_SCALES.district.painted) return items.length > 0 ? [{ key: 'all', centre: null, side, items }] : [];
  const tiles = new Map<string, Tile<T>>();
  for (const item of items) {
    const [i, j] = at(item).map(v => Math.floor(v / side));
    const key = `${i},${j}`;
    const tile = tiles.get(key);
    if (tile) tile.items.push(item);
    else tiles.set(key, { key, centre: [(i + 0.5) * side, (j + 0.5) * side], side, items: [item] });
  }
  return [...tiles.values()];
}
