import { boxOf, toBox } from './grid';

/**
 * Rivers and lakes, and what they do to the ground.
 *
 * Water needs three things of the ground at once: a bed below the surface,
 * banks above it, and a level for a road to cross at. All three come from one
 * quantity - the signed distance to the nearest shore - so the drawn shoreline,
 * the depth the water is shaded by and the span a bridge needs cannot disagree.
 */
export type WaterShape =
  /** Outer ring first, holes after; even-odd decides what is inside. */
  | { kind: 'area'; rings: Array<Array<[number, number]>> }
  | { kind: 'line'; points: Array<[number, number]>; width: number };

/** Ground that has to stay dry: a building's plot. */
export interface DryPad { x: number; z: number; radius: number }

export interface WaterBody {
  shapes: WaterShape[];
  /**
   * One level for all of it, or null to follow the ground.
   *
   * Generated ground is rolling hills with no drainage in it, so a river laid
   * across it has to be given a level and cut its own valley. Measured ground
   * already has the river's valley in it, and falls along its length.
   */
  level: number | null | 'low';
  dry: DryPad[];
}

/**
 * How far from a shore the ground is shaped to it, in metres. A river given a
 * level has a whole valley to cut; one already in its valley needs only banks.
 */
const reachOf = (level: WaterBody['level']) => (level === null ? 60 : 500);
/** Mid-channel depth. */
const DEPTH = 4;
/** Freeboard: how far a road formation stands above the water it crosses. */
export const FREEBOARD = 2.6;

/** The node grid of the drawn ground, as terrain.ts lays it out. */
export interface Grid { n: number; half: number; step: number }

/**
 * Distance to the shore at every node, positive in the water and negative on
 * land, clamped to +/-`reach`.
 */
export function shoreDistance(body: Pick<WaterBody, 'shapes' | 'dry'>, grid: Grid, limit = 60): Float32Array {
  const { n, half, step } = grid;
  const field = new Float32Array(n * n).fill(-limit);
  const coord = (i: number) => -half + i * step;
  const index = (v: number) => (v + half) / step;

  /** Visit the nodes within `reach` of a segment with their distance to it. */
  const nearSegment = (
    ax: number, az: number, bx: number, bz: number, reach: number,
    visit: (node: number, distance: number) => void
  ) => {
    const i0 = Math.max(0, Math.ceil(index(Math.min(ax, bx) - reach)));
    const i1 = Math.min(n - 1, Math.floor(index(Math.max(ax, bx) + reach)));
    const j0 = Math.max(0, Math.ceil(index(Math.min(az, bz) - reach)));
    const j1 = Math.min(n - 1, Math.floor(index(Math.max(az, bz) + reach)));
    const dx = bx - ax;
    const dz = bz - az;
    const lengthSq = dx * dx + dz * dz || 1;
    for (let j = j0; j <= j1; j++) {
      const z = coord(j);
      for (let i = i0; i <= i1; i++) {
        const x = coord(i);
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lengthSq));
        const d = Math.hypot(x - ax - t * dx, z - az - t * dz);
        if (d <= reach) visit(j * n + i, d);
      }
    }
  };

  const areas = body.shapes.flatMap(shape => {
    if (shape.kind !== 'area' || shape.rings.length === 0) return [];
    const [xs, zs] = [0, 1].map(axis => shape.rings[0].map(p => p[axis]));
    return [{
      rings: shape.rings,
      minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs)
    }];
  });
  const inWater = (x: number, z: number) => areas.some(area =>
    x >= area.minX && x <= area.maxX && z >= area.minZ && z <= area.maxZ && insideRings(area.rings, x, z));
  const isCut = (a: [number, number], b: [number, number]) => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, nz] = [(-(b[1] - a[1]) / length) * 3, ((b[0] - a[0]) / length) * 3];
    const [mx, mz] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return inWater(mx + nx, mz + nz) && inWater(mx - nx, mz - nz);
  };

  for (const shape of body.shapes) {
    if (shape.kind === 'line') {
      const r = shape.width / 2;
      for (let k = 0; k + 1 < shape.points.length; k++) {
        const [a, b] = [shape.points[k], shape.points[k + 1]];
        nearSegment(a[0], a[1], b[0], b[1], r + limit, (node, d) => {
          field[node] = Math.max(field[node], Math.min(limit, r - d));
        });
      }
      continue;
    }

    /*
      Each polygon is measured on its own and the results unioned. The map cuts
      long rivers into pieces, at tile edges and at bridges, and a cut is not a
      shore: an edge with water on both sides of it is skipped, or every join
      would run a shoal from bank to bank.
    */
    const edge = new Map<number, number>();
    const inside = new Set<number>();
    for (const ring of shape.rings) {
      for (let k = 0; k < ring.length; k++) {
        const [a, b] = [ring[k], ring[(k + 1) % ring.length]];
        if (isCut(a, b)) continue;
        nearSegment(a[0], a[1], b[0], b[1], limit, (node, d) => {
          const known = edge.get(node);
          if (known === undefined || d < known) edge.set(node, d);
        });
      }
    }
    // Scanline fill, one row of nodes at a time.
    const zs = shape.rings.flat().map(p => p[1]);
    if (zs.length === 0) continue;
    const j0 = Math.max(0, Math.ceil(index(Math.min(...zs))));
    const j1 = Math.min(n - 1, Math.floor(index(Math.max(...zs))));
    for (let j = j0; j <= j1; j++) {
      const z = coord(j);
      const cuts: number[] = [];
      for (const ring of shape.rings) {
        for (let k = 0; k < ring.length; k++) {
          const [a, b] = [ring[k], ring[(k + 1) % ring.length]];
          if ((a[1] <= z) !== (b[1] <= z)) cuts.push(a[0] + ((z - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
      }
      cuts.sort((p, q) => p - q);
      for (let c = 0; c + 1 < cuts.length; c += 2) {
        const i0 = Math.max(0, Math.ceil(index(cuts[c])));
        const i1 = Math.min(n - 1, Math.floor(index(cuts[c + 1])));
        for (let i = i0; i <= i1; i++) inside.add(j * n + i);
      }
    }
    for (const node of inside) field[node] = Math.max(field[node], edge.get(node) ?? limit);
    for (const [node, d] of edge) if (!inside.has(node)) field[node] = Math.max(field[node], -d);
  }

  // A plot pushes the water back, as reclaimed ground does.
  for (const pad of body.dry) {
    nearSegment(pad.x, pad.z, pad.x, pad.z, pad.radius + limit, (node, d) => {
      field[node] = Math.min(field[node], d - pad.radius);
    });
  }
  return field;
}

/**
 * Water level at every node.
 *
 * On measured ground the elevation over a river is noise - radar scatters off
 * water - so the level is a low percentile over hundred-metre cells, spread
 * outward and smoothed until it falls gently along the channel.
 */
function waterLevels(field: Float32Array, source: Float64Array, grid: Grid, fixed: WaterBody['level']): Float32Array {
  const { n } = grid;
  const levels = new Float32Array(n * n);

  if (fixed !== null) {
    let level = fixed;
    if (level === 'low') {
      const heights = Array.from(source).filter((_, i) => field[i] > 0).sort((a, b) => a - b);
      level = heights[Math.floor(heights.length * 0.4)] ?? 0;
    }
    return levels.fill(level);
  }

  const per = 10;
  const cells = Math.ceil(n / per);
  const samples: number[][] = Array.from({ length: cells * cells }, () => []);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (field[j * n + i] > 0) samples[Math.floor(j / per) * cells + Math.floor(i / per)].push(source[j * n + i]);
    }
  }
  let coarse = samples.map(s => (s.length === 0 ? NaN : s.sort((a, b) => a - b)[Math.floor(s.length * 0.25)]));
  for (let pass = 0; pass < 14; pass++) {
    coarse = coarse.map((own, k) => {
      const cj = Math.floor(k / cells);
      const ci = k % cells;
      let sum = 0;
      let weight = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const v = coarse[(cj + dj) * cells + ci + di];
          if (ci + di < 0 || ci + di >= cells || v === undefined || Number.isNaN(v)) continue;
          const w = di === 0 && dj === 0 ? 2 : 1;
          sum += v * w;
          weight += w;
        }
      }
      return weight === 0 ? own : sum / weight;
    });
  }
  const at = (ci: number, cj: number) => {
    const v = coarse[Math.max(0, Math.min(cells - 1, cj)) * cells + Math.max(0, Math.min(cells - 1, ci))];
    return Number.isNaN(v) ? 0 : v;
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const gx = i / per - 0.5;
      const gz = j / per - 0.5;
      const ci = Math.floor(gx);
      const cj = Math.floor(gz);
      const fx = gx - ci;
      const fz = gz - cj;
      levels[j * n + i] = (at(ci, cj) * (1 - fx) + at(ci + 1, cj) * fx) * (1 - fz)
        + (at(ci, cj + 1) * (1 - fx) + at(ci + 1, cj + 1) * fx) * fz;
    }
  }
  return levels;
}

export interface Waterscape {
  /** Finished ground: bed, banks and everything beyond them. */
  ground: Float64Array;
  /** The ground a road is laid out on, which stays above the water. */
  formation: Float64Array;
  shore: Float32Array;
  level: Float32Array;
}

/** Beside water a road is held above it; further off, land may lie lower than the river. */
const roadLevel = (ground: number, water: number, land: number) =>
  (land < 25 ? Math.max(ground, water + FREEBOARD * (1 - land / 25)) : ground);

/** Cut the water into the ground. */
export function carveWater(source: Float64Array, body: WaterBody, grid: Grid): Waterscape {
  const reach = reachOf(body.level);
  const shore = shoreDistance(body, grid, reach);
  const level = waterLevels(shore, source, grid, body.level);
  const ground = Float64Array.from(source);
  const formation = Float64Array.from(source);

  for (let k = 0; k < source.length; k++) {
    const d = shore[k];
    if (d <= -reach) {
      continue;
    }
    const water = level[k];
    if (d > 0) {
      ground[k] = water - Math.min(DEPTH, 0.3 + d * 0.28);
      formation[k] = Math.max(source[k], water + FREEBOARD);
      continue;
    }
    const land = -d;
    if (body.level !== null) {
      /*
        A river given a level has no valley to run in, so the ground is eased
        down, or up, to it over half a kilometre. Cutting straight in made a
        gorge wherever the hills happened to be high beside it, and generated
        hills are different at every site.
      */
      const t = land / reach;
      const away = t * t * (3 - 2 * t);
      ground[k] = (water + 0.6 + land * 0.03) * (1 - away) + source[k] * away;
      formation[k] = roadLevel(ground[k], water, land);
      continue;
    }
    const fade = Math.min(1, Math.max(0, (land - reach * 0.55) / (reach * 0.45)));
    const highest = water + 0.6 + land * 0.9;
    const lowest = water + 0.6;
    const banked = Math.min(Math.max(source[k], lowest), highest);
    ground[k] = banked * (1 - fade) + source[k] * fade;
    formation[k] = roadLevel(ground[k], water, land);
  }
  return { ground, formation, shore, level };
}

/** Even-odd test against every ring at once, so holes are outside. */
function insideRings(rings: Array<Array<[number, number]>>, x: number, z: number): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let k = 0; k < ring.length; k++) {
      const [a, b] = [ring[k], ring[(k + 1) % ring.length]];
      if ((a[1] <= z) !== (b[1] <= z) && x < a[0] + ((z - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inside = !inside;
    }
  }
  return inside;
}

/** Whether a point is in the water or within `within` metres of a shore. */
export function isNearWater(shapes: WaterShape[], x: number, z: number, within: number): boolean {
  const toSegment = (a: [number, number], b: [number, number]) => {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
    return Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz);
  };
  return shapes.some(shape => {
    // A mapped river has thousands of corners, and most buildings are far from it.
    if (toBox(boxOf(shape.kind === 'line' ? shape.points : shape.rings[0] ?? []), x, z)
      >= within + (shape.kind === 'line' ? shape.width / 2 : 0)) return false;
    if (shape.kind === 'line') {
      return shape.points.some((p, i) => i > 0 && toSegment(shape.points[i - 1], p) < within + shape.width / 2);
    }
    return insideRings(shape.rings, x, z)
      || shape.rings.some(ring => ring.some((p, k) => toSegment(p, ring[(k + 1) % ring.length]) < within));
  });
}

/**
 * The river on generated ground.
 *
 * Runs past the north-west of the shipped layouts, clear of every template
 * plot, and widens into a lake where it leaves the hills.
 */
export const GENERATED_RIVER: WaterShape[] = [
  {
    kind: 'line',
    width: 64,
    points: smooth([
      [-2100, 760], [-1500, 620], [-1050, 380], [-760, 220], [-560, 40],
      [-470, -190], [-330, -420], [-60, -520], [260, -560], [620, -700], [1100, -720], [2100, -980]
    ])
  },
  { kind: 'area', rings: [blob(-640, -330, 150, 105)] }
];

/** Catmull-Rom through the points, so the river bends rather than kinks. */
function smooth(points: Array<[number, number]>, per = 8): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const [p1, p2] = [points[i], points[i + 1]];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const at = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
      out.push([at(p0[0], p1[0], p2[0], p3[0]), at(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

function blob(cx: number, cz: number, rx: number, rz: number): Array<[number, number]> {
  return Array.from({ length: 40 }, (_, i) => {
    const a = (i / 40) * Math.PI * 2;
    const wobble = 1 + 0.12 * Math.sin(a * 3 + 1) + 0.07 * Math.sin(a * 5);
    return [cx + Math.cos(a) * rx * wobble, cz + Math.sin(a) * rz * wobble];
  });
}
