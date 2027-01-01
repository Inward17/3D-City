import { Location } from '../types/city';
import { getEffectiveDimensions, getBuildingDimensions, DESIGN_LIMITS, turned } from './buildingDimensions';
import { Grid } from './grid';
import { waterDepthAt } from './terrain';

/**
 * Footprint collision.
 *
 * Buildings are rectangles centred on their position and turned to any angle.
 * Two are apart if a line square to one of their sides passes between them.
 */

/** Minimum space left between two buildings, for access and daylight. */
export const MIN_BUILDING_GAP = 6;

export interface Footprint {
  x: number;
  z: number;
  width: number;
  depth: number;
  /** Radians about Y. */
  angle: number;
}

export function footprintOf(
  location: Pick<Location, 'id' | 'type' | 'design' | 'position'>
): Footprint {
  const { width, depth, angle } = getEffectiveDimensions(location);
  return { x: location.position[0], z: location.position[2], width, depth, angle };
}

/** The four corners of a footprint, `margin` outside it, in order round it. */
export function footprintCorners({ x, z, width, depth, angle }: Footprint, margin = 0): Array<[number, number]> {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
    const [dx, dz] = turned(angle, i * (width / 2 + margin), j * (depth / 2 + margin));
    return [x + dx, z + dz];
  });
}

/**
 * Distance from a point to the nearest edge of a footprint, in the ground
 * plane. Zero when the point is inside it.
 */
export function distanceToFootprint(x: number, z: number, box: Footprint): number {
  const [dx, dz] = turned(-box.angle, x - box.x, z - box.z);
  return Math.hypot(Math.max(Math.abs(dx) - box.width / 2, 0), Math.max(Math.abs(dz) - box.depth / 2, 0));
}

const filed = new WeakMap<Location[], Grid<Footprint>>();

/** Footprints by where they are, worked out once for each list of buildings. */
export function footprintGrid(buildings: Location[]): Grid<Footprint> {
  let grid = filed.get(buildings);
  if (!grid) {
    grid = new Grid(60);
    for (const building of buildings) {
      const box = footprintOf(building);
      const half = Math.hypot(box.width, box.depth) / 2;
      grid.add(box, box.x - half, box.z - half, box.x + half, box.z + half);
    }
    filed.set(buildings, grid);
  }
  return grid;
}

/** Distance from a point to the closest building, or Infinity if none is within `reach`. */
export function distanceToNearestBuilding(
  x: number,
  z: number,
  buildings: Location[],
  reach: number
): number {
  let best = Infinity;
  for (const box of footprintGrid(buildings).around(x, z, reach)) {
    best = Math.min(best, distanceToFootprint(x, z, box));
  }
  return best <= reach ? best : Infinity;
}

export function footprintsIntersect(a: Footprint, b: Footprint, gap = MIN_BUILDING_GAP): boolean {
  /** How far a footprint reaches from its middle along a direction. */
  const reach = ({ width, depth, angle }: Footprint, nx: number, nz: number) => {
    const [across, along] = turned(-angle, nx, nz);
    return (Math.abs(across) * width + Math.abs(along) * depth) / 2;
  };
  return [a, b].every(({ angle }) => [turned(angle, 1, 0), turned(angle, 0, 1)].every(([nx, nz]) =>
    Math.abs((b.x - a.x) * nx + (b.z - a.z) * nz) < reach(a, nx, nz) + reach(b, nx, nz) + gap - 1e-9));
}

/** The first building `footprint` collides with, or null if the spot is clear. */
export function findCollision(
  footprint: Footprint,
  others: Location[],
  gap = MIN_BUILDING_GAP
): Location | null {
  for (const other of others) {
    if (footprintsIntersect(footprint, footprintOf(other), gap)) return other;
  }
  return null;
}

/** Can a building of these dimensions stand at this position? */
export function isPlacementClear(
  position: [number, number, number],
  type: Location['type'],
  others: Location[],
  /** Land taken by streets, from `streetKeepOuts`. */
  keepOut: KeepOut[] = [],
  /** The type's own footprint unless it is built smaller, and its angle in degrees. */
  { width, depth, angle = 0 }: { width: number; depth: number; angle?: number } = getBuildingDimensions(type)
): boolean {
  // Nor in the river: the corners and the middle all have to be on dry land.
  const [x, , z] = position;
  const box: Footprint = { x, z, width, depth, angle: (angle * Math.PI) / 180 };
  if ([[x, z], ...footprintCorners(box)].some(([px, pz]) => waterDepthAt(px, pz) > 0)) return false;
  if (keepOut.some(k => distanceToFootprint(k.x, k.z, box) < k.radius)) return false;
  return findCollision(box, others) === null;
}

/**
 * A circle a building may not grow into: a sample of carriageway, a roundabout.
 *
 * Circles rather than boxes because roads run at any angle. Approximating a
 * diagonal corridor with axis-aligned squares over-constrains badly — the
 * squares' corners stick out 40% past the kerb, which capped a 20 m building
 * beside a 45° road at 11 m, below the size it already was.
 *
 * `radius` is the whole no-build circle: carriageway half-width plus the
 * pavement setback.
 */
export interface KeepOut {
  x: number;
  z: number;
  radius: number;
}

/**
 * Largest width and depth this building can take before hitting something.
 *
 * The two axes are coupled — whether an obstacle is "beside" or "in front of"
 * you depends on your own extent — so each is solved against the *current*
 * value of the other. That matches how the editor is used: one slider at a time.
 *
 * Found by trying sizes, halving the range each time: a wall only ever gets
 * nearer to what it will hit, and one test then serves every angle.
 *
 * @param keepOut road corridors and roundabouts, from `roadKeepOuts`.
 */
export function maxDimensionsFor(
  location: Location,
  others: Location[],
  keepOut: KeepOut[] = [],
  gap = MIN_BUILDING_GAP
): { width: number; depth: number } {
  const current = footprintOf(location);
  const furthest = Math.hypot(DESIGN_LIMITS.width.max, DESIGN_LIMITS.depth.max) / 2;
  const near = (x: number, z: number, reach: number) =>
    Math.hypot(x - current.x, z - current.z) < furthest + reach;
  const boxes = others.filter(o => o.id !== location.id).map(footprintOf)
    .filter(b => near(b.x, b.z, Math.hypot(b.width, b.depth) / 2 + gap * 2));
  const circles = keepOut.filter(k => near(k.x, k.z, k.radius));

  const largest = (axis: 'width' | 'depth') => {
    let fits: number = DESIGN_LIMITS[axis].min;
    let tooBig = DESIGN_LIMITS[axis].max + 1;
    while (tooBig - fits > 1) {
      const size = (fits + tooBig) >> 1;
      const box = { ...current, [axis]: size };
      const clear = !boxes.some(b => footprintsIntersect(box, b, gap)) &&
        !circles.some(k => distanceToFootprint(k.x, k.z, box) < k.radius - 1e-9) &&
        !footprintCorners(box).some(([x, z]) => waterDepthAt(x, z) > 0);
      if (clear) fits = size; else tooBig = size;
    }
    return fits;
  };
  return { width: largest('width'), depth: largest('depth') };
}

/**
 * Nudge a proposed footprint size down until it fits, though never below the
 * size the building already is.
 * Used as a backstop in the store so state can't be driven into an overlap even
 * if a caller ignores the limits the UI advertises.
 */
export function clampDesignToNeighbours(
  location: Location,
  others: Location[],
  proposed: { width: number; depth: number },
  keepOut: KeepOut[] = []
): { width: number; depth: number } {
  const limits = maxDimensionsFor(location, others, keepOut);
  const now = getEffectiveDimensions(location);
  return {
    width: Math.min(proposed.width, Math.max(now.width, limits.width)),
    depth: Math.min(proposed.depth, Math.max(now.depth, limits.depth))
  };
}
