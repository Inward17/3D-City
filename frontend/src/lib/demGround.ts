import { GROUND_SAMPLE, GROUND_SEGMENTS } from '../utils/terrain';
import type { Site } from './terrainTiles';

/** Heights from a file, at the corners of the drawn ground. */
export interface DemPatch {
  name: string;
  /** Where the project was when the file was read: the heights fit only there. */
  site: Site;
  /** Metres between corners of the ground it was read for; 10 if not said. */
  sample?: number;
  /** Metres, as the file has them; NaN where it has none. */
  heights: Float32Array;
  /** Metres between the file's own measurements. */
  spacing: number;
  /** Share of the drawn ground the file covers, 0 to 1. */
  cover: number;
}

const NODES = GROUND_SEGMENTS + 1;
/** Surrounding ground bends to meet the file's edge over this distance, metres. */
const BLEND = 200;

/**
 * The file's heights, with the ground around them filled in.
 *
 * Nothing the file measured is altered. A survey rarely reaches the edge of the
 * drawn ground, and its heights may be counted from another zero: a satellite
 * receiver's are tens of metres off sea level in India. So the surroundings
 * are lifted to match as a whole, then bent to meet the survey at its edge.
 *
 * @param around the free data, or null when it could not be fetched
 */
export function fillAround({ heights }: DemPatch, around: Float32Array | null): Float32Array {
  const known: number[] = [];
  for (let i = 0; i < heights.length; i++) if (!Number.isNaN(heights[i])) known.push(i);
  const gaps = known.map(i => heights[i] - (around ? around[i] : 0)).sort((a, b) => a - b);
  const lift = gaps[gaps.length >> 1];
  const ground = Float32Array.from(heights, (_, i) => (around ? around[i] : 0) + lift);

  // The nearest measured corner to every other, carried across in two passes.
  const nearest = new Int32Array(heights.length).fill(-1);
  for (const i of known) nearest[i] = i;
  const apart = (a: number, b: number) =>
    Math.hypot((a % NODES) - (b % NODES), Math.floor(a / NODES) - Math.floor(b / NODES));
  const pass = (i: number, sign: 1 | -1) => {
    const [column, row] = [i % NODES, Math.floor(i / NODES)];
    for (const [dx, dy] of [[-1, 0], [-1, -1], [0, -1], [1, -1]]) {
      const [c, r] = [column + dx * sign, row + dy * sign];
      if (c < 0 || r < 0 || c >= NODES || r >= NODES) continue;
      const from = nearest[r * NODES + c];
      if (from >= 0 && (nearest[i] < 0 || apart(i, from) < apart(i, nearest[i]))) nearest[i] = from;
    }
  };
  for (let i = 0; i < nearest.length; i++) pass(i, 1);
  for (let i = nearest.length - 1; i >= 0; i--) pass(i, -1);

  return ground.map((h, i) => {
    const edge = nearest[i];
    if (edge === i) return heights[i];
    const t = Math.min(1, (apart(i, edge) * GROUND_SAMPLE) / BLEND);
    return h + (heights[edge] - ground[edge]) * (1 - t * t * (3 - 2 * t));
  });
}
