/**
 * Things on the plan, filed by the square they are in.
 *
 * A ward has thousands of buildings and a hundred thousand samples of street.
 * Asking each one whether it is near a point is what makes a step take minutes;
 * this only looks at the squares round it.
 */
export class Grid<T> {
  private items: T[] = [];
  private cells = new Map<number, number[]>();

  constructor(private readonly cell: number) {}

  /** File something by the box round it, or by a point. */
  add(item: T, x0: number, z0: number, x1 = x0, z1 = z0): void {
    const id = this.items.push(item) - 1;
    this.each(x0, z0, x1, z1, key => {
      const here = this.cells.get(key);
      if (here) here.push(id); else this.cells.set(key, [id]);
    });
  }

  /** Everything that may touch a box, once each, in the order it was filed. */
  near(x0: number, z0: number, x1: number, z1: number): T[] {
    const ids: number[] = [];
    this.each(x0, z0, x1, z1, key => { for (const id of this.cells.get(key) ?? []) ids.push(id); });
    ids.sort((a, b) => a - b);
    return ids.filter((id, i) => id !== ids[i - 1]).map(id => this.items[id]);
  }

  /** As near, round a point. */
  around(x: number, z: number, reach: number): T[] {
    return this.near(x - reach, z - reach, x + reach, z + reach);
  }

  private each(x0: number, z0: number, x1: number, z1: number, visit: (key: number) => void) {
    const at = (v: number) => Math.floor(v / this.cell);
    for (let i = at(x0); i <= at(x1); i++) for (let j = at(z0); j <= at(z1); j++) visit(i * 2 ** 21 + j);
  }
}

export interface Box { x0: number; z0: number; x1: number; z1: number }

const boxes = new WeakMap<object, Box>();

/** The box round a line, worked out once for each. */
export function boxOf(path: Array<[number, number]>): Box {
  let box = boxes.get(path);
  if (!box) {
    box = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
    for (const [x, z] of path) {
      if (x < box.x0) box.x0 = x;
      if (x > box.x1) box.x1 = x;
      if (z < box.z0) box.z0 = z;
      if (z > box.z1) box.z1 = z;
    }
    boxes.set(path, box);
  }
  return box;
}

/** Metres from a point to a box: nothing in the box is nearer than this. */
export const toBox = (b: Box, x: number, z: number) =>
  Math.hypot(Math.max(b.x0 - x, x - b.x1, 0), Math.max(b.z0 - z, z - b.z1, 0));

/** Whether two boxes come within `reach` of one another. */
export const boxesNear = (a: Box, b: Box, reach: number) =>
  a.x0 - reach <= b.x1 && b.x0 - reach <= a.x1 && a.z0 - reach <= b.z1 && b.z0 - reach <= a.z1;
