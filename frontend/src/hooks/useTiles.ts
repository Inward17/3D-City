import { useEffect, useMemo, useRef } from 'react';
import { Tile, tilesOf } from '../utils/tiles';

/**
 * As tilesOf, but a tile with the same things in it as last time is the same
 * tile, so an edit sends only its own corner of the site to the graphics card.
 *
 * `at` and `same` are not watched: pass ones that never change.
 */
export function useTiles<T>(
  items: T[], at: (item: T) => [number, number], side?: number, same: (a: T, b: T) => boolean = Object.is
): Array<Tile<T>> {
  const last = useRef(new Map<string, Tile<T>>());
  const tiles = useMemo(() => tilesOf(items, at, side).map(tile => {
    const before = last.current.get(tile.key);
    return before?.side === tile.side && !before.centre === !tile.centre && before.items.length === tile.items.length
      && tile.items.every((item, i) => same(item, before.items[i])) ? before : tile;
  /* eslint-disable-next-line react-hooks/exhaustive-deps -- see above. */
  }), [items, side]);
  useEffect(() => { last.current = new Map(tiles.map(t => [t.key, t])); }, [tiles]);
  return tiles;
}
