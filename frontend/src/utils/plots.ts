import type { Location, Road } from '../types/city';
import { corridorSection } from './corridor';
import { getBuildingDimensions, turned } from './buildingDimensions';
import { distanceToFootprint, footprintCorners, footprintOf, KeepOut, MIN_BUILDING_GAP } from './buildingCollision';
import { roundaboutRadii } from './roadCrossings';
import type { RoadNetwork } from './roadNetwork';
import { Box, boxOf, Grid, toBox } from './grid';
import { keepOutGrid, keptByStreets, nearestOnStreet, PlanPoint, roadsNear, streetKeepOuts } from './streets';

/**
 * Blocks and plots: the land the streets leave, and how it divides.
 *
 * A block is whatever a loop of streets encloses, less the streets themselves.
 * It is cut in two, and the halves in two again, until every piece is about
 * the size of a city plot. A cut is only made where both halves still reach a
 * street and where it passes no building, so what already stands decides where
 * the boundaries go and every building ends up on land of its own.
 *
 * Nothing here is stored. Draw a street through a block and it is two blocks.
 */

/** A corner of a plot. `street`: the side that starts here lies along a street. */
export interface Corner { x: number; z: number; street: boolean }

export interface Plot {
  ring: Corner[];
  area: number;
  /** What stands on it, if anything. */
  building?: Location;
}

/** Plots are cut until no side is much longer than this, metres. */
const MAX_SIDE = 48;
/** Nothing narrower than this is worth building on. */
const MIN_SIDE = 16;
/** Two street ends nearer than this are the same place. */
const JOIN = 1;
/** Building line: from the footway to the front wall. */
const FRONT_GARDEN = 4;

export function ringArea(ring: Array<{ x: number; z: number }>): number {
  return ring.reduce((sum, p, i) => {
    const q = ring[(i + 1) % ring.length];
    return sum + p.x * q.z - q.x * p.z;
  }, 0) / 2;
}

const ringBoxes = new WeakMap<object, Box>();
/** The box round a piece of land. */
function ringBox(ring: Array<{ x: number; z: number }>): Box {
  let box = ringBoxes.get(ring);
  if (!box) ringBoxes.set(ring, box = boxOf(ring.map(p => [p.x, p.z])));
  return box;
}

export function insideRing(ring: Array<{ x: number; z: number }>, x: number, z: number): boolean {
  let inside = false;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    if ((p.z > z) !== (q.z > z) && x < p.x + ((z - p.z) / (q.z - p.z)) * (q.x - p.x)) inside = !inside;
  });
  return inside;
}

// --- Blocks --------------------------------------------------------------------

interface Side { to: number; half: number }

/** The streets as a graph: a node wherever two meet, and what each leads to. */
function streetGraph(roads: Array<Pick<Road, 'path' | 'type'>>) {
  const segments = roads.flatMap(({ path, type }) => path.slice(1).map((b, i) => {
    const a = path[i];
    return { a, b, length: Math.hypot(b[0] - a[0], b[1] - a[1]), half: corridorSection(type).edge, cuts: [0, 1] };
  })).filter(s => s.length > 0);

  const filed = new Grid<(typeof segments)[number]>(60);
  for (const o of segments) {
    const [x0, x1] = [Math.min(o.a[0], o.b[0]) - JOIN, Math.max(o.a[0], o.b[0]) + JOIN];
    const [z0, z1] = [Math.min(o.a[1], o.b[1]) - JOIN, Math.max(o.a[1], o.b[1]) + JOIN];
    for (const s of filed.near(x0, z0, x1, z1)) {
      const [sx, sz, ox, oz] = [s.b[0] - s.a[0], s.b[1] - s.a[1], o.b[0] - o.a[0], o.b[1] - o.a[1]];
      const cross = sx * oz - sz * ox;
      if (Math.abs(cross) < 1e-6 * s.length * o.length) continue;
      const [dx, dz] = [o.a[0] - s.a[0], o.a[1] - s.a[1]];
      const t = (dx * oz - dz * ox) / cross;
      const u = (dx * sz - dz * sx) / cross;
      const [slackT, slackU] = [JOIN / s.length, JOIN / o.length];
      if (t < -slackT || t > 1 + slackT || u < -slackU || u > 1 + slackU) continue;
      s.cuts.push(Math.max(0, Math.min(1, t)));
      o.cuts.push(Math.max(0, Math.min(1, u)));
    }
    filed.add(o, x0, z0, x1, z1);
  }

  const nodes: PlanPoint[] = [];
  const links: Side[][] = [];
  const places = new Grid<number>(20);
  const nodeAt = (x: number, z: number) => {
    const found = places.around(x, z, JOIN).find(n => Math.hypot(nodes[n][0] - x, nodes[n][1] - z) < JOIN);
    if (found !== undefined) return found;
    links.push([]);
    places.add(nodes.length, x, z);
    return nodes.push([x, z]) - 1;
  };
  for (const { a, b, half, cuts } of segments) {
    const along = cuts.sort((p, q) => p - q).map(t => nodeAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t));
    for (let i = 1; i < along.length; i++) {
      const [from, to] = [along[i - 1], along[i]];
      if (from === to || links[from].some(l => l.to === to)) continue;
      links[from].push({ to, half });
      links[to].push({ to: from, half });
    }
  }
  return { nodes, links };
}

/** Dead ends enclose nothing. Taken off here, they are cut out of the blocks below. */
function takeSpurs(nodes: PlanPoint[], links: Side[][]) {
  const spurs: Array<{ from: PlanPoint; to: PlanPoint; half: number }> = [];
  const ends = links.flatMap((l, i) => (l.length === 1 ? [i] : []));
  while (ends.length > 0) {
    const end = ends.pop()!;
    const link = links[end].pop();
    if (!link) continue;
    links[link.to] = links[link.to].filter(l => l.to !== end);
    spurs.push({ from: nodes[link.to], to: nodes[end], half: link.half });
    if (links[link.to].length === 1) ends.push(link.to);
  }
  return spurs;
}

/** Move every side of a loop inwards by its own street's half width. */
function inset(loop: Array<{ at: PlanPoint; half: number }>): Corner[] | null {
  let sides = loop.map(({ at: a, half }, i) => {
    const b = loop[(i + 1) % loop.length].at;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [dx, dz] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    // Loops run with positive area, which puts the land on (-dz, dx).
    return { x: a[0] - dz * half, z: a[1] + dx * half, dx, dz, length, half };
  });
  while (sides.length >= 3) {
    const ring = sides.flatMap((s, i) => {
      const before = sides[(i + sides.length - 1) % sides.length];
      const cross = before.dx * s.dz - before.dz * s.dx;
      if (Math.abs(cross) < 0.02) {
        // Straight on: one corner, or a step where the street changes width.
        const corner = { x: s.x, z: s.z, street: true, side: i };
        return Math.abs(before.half - s.half) < 0.01 ? [corner] : [
          { x: s.x + s.dz * (s.half - before.half), z: s.z - s.dx * (s.half - before.half), street: false, side: -1 }, corner
        ];
      }
      const t = ((s.x - before.x) * s.dz - (s.z - before.z) * s.dx) / cross;
      return [{ x: before.x + before.dx * t, z: before.z + before.dz * t, street: true, side: i }];
    });
    // A side shorter than the bend it is on turns back on itself: leave it out.
    const reversed = ring.findIndex((p, i) => {
      const q = ring[(i + 1) % ring.length];
      return p.side >= 0 && (q.x - p.x) * sides[p.side].dx + (q.z - p.z) * sides[p.side].dz < -1e-6;
    });
    if (reversed < 0) {
      return ringArea(ring) > MIN_SIDE ** 2 ? ring.map(({ x, z, street }) => ({ x, z, street })) : null;
    }
    const gone = ring[reversed].side;
    sides = sides.filter((_, i) => i !== gone);
  }
  return null;
}

/**
 * Cut a piece of land along the line nx·x + nz·z = at.
 *
 * Works on any outline, not only convex ones: the line may cross an L-shaped
 * block four times, and the pieces are joined up between crossings in pairs.
 */
export function cutRing(ring: Corner[], nx: number, nz: number, at: number): { below: Corner[][]; above: Corner[][] } {
  const side = (p: { x: number; z: number }) => (nx * p.x + nz * p.z - at >= 0 ? 1 : -1);
  const points: Array<Corner & { side: number; crossing?: boolean }> = [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    points.push({ ...p, side: side(p) });
    if (side(p) === side(q)) return;
    const [dp, dq] = [nx * p.x + nz * p.z - at, nx * q.x + nz * q.z - at];
    const t = dp / (dp - dq);
    points.push({ x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t, street: p.street, side: 0, crossing: true });
  });
  const crossings = points.flatMap((p, i) => (p.crossing ? [i] : []))
    .sort((a, b) => (points[a].z * nx - points[a].x * nz) - (points[b].z * nx - points[b].x * nz));
  const partner = new Map(crossings.map((c, i) => [c, crossings[i ^ 1]]));

  const out = { below: [] as Corner[][], above: [] as Corner[][] };
  const seen = new Set<number>();
  points.forEach((first, start) => {
    if (first.crossing || seen.has(start)) return;
    const piece: Corner[] = [];
    let i = start;
    while (!seen.has(i)) {
      const p = points[i];
      if (p.crossing) {
        const over = points[partner.get(i)!];
        piece.push({ x: p.x, z: p.z, street: false }, { x: over.x, z: over.z, street: over.street });
        i = partner.get(i)!;
      } else {
        seen.add(i);
        piece.push({ x: p.x, z: p.z, street: p.street });
      }
      i = (i + 1) % points.length;
    }
    (first.side > 0 ? out.above : out.below).push(piece);
  });
  return out;
}

/** The land inside each loop of streets, footways excluded. */
export function blocksOf(roads: Array<Pick<Road, 'path' | 'type'>>): Corner[][] {
  const { nodes, links } = streetGraph(roads);
  const spurs = takeSpurs(nodes, links);
  const bearing = (from: number, to: number) =>
    Math.atan2(nodes[to][1] - nodes[from][1], nodes[to][0] - nodes[from][0]);
  links.forEach((l, i) => l.sort((a, b) => bearing(i, a.to) - bearing(i, b.to)));

  // Walk every side of every street once, always turning the same way.
  const blocks: Corner[][] = [];
  const walked = new Set<string>();
  links.forEach((own, start) => own.forEach(first => {
    const loop: Array<{ at: PlanPoint; half: number }> = [];
    let from = start;
    let link = first;
    while (!walked.has(`${from}>${link.to}`)) {
      walked.add(`${from}>${link.to}`);
      loop.push({ at: nodes[from], half: link.half });
      const next = links[link.to];
      const back = next.findIndex(l => l.to === from);
      from = link.to;
      link = next[(back + next.length - 1) % next.length];
    }
    // The walk round the outside of everything comes out negative.
    if (loop.length < 3 || ringArea(loop.map(l => ({ x: l.at[0], z: l.at[1] }))) <= 0) return;
    const land = inset(loop);
    if (land) blocks.push(land);
  }));

  // ponytail: a dead end is cut right across its block, so the strip past its
  // turning head belongs to nobody. Stop the cut at the head if that shows.
  const cuts = new Grid<(typeof spurs)[number]>(60);
  for (const spur of spurs) {
    const [[x0, z0], [x1, z1]] = [spur.from, spur.to];
    cuts.add(spur, Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1));
  }
  return blocks.flatMap(whole => on(cuts, whole).reduce((all, { from, to, half }) => all.flatMap(block => {
    const box = ringBox(block);
    if (toBox(box, to[0], to[1]) > 0 && toBox(box, (from[0] + to[0]) / 2, (from[1] + to[1]) / 2) > 0) return [block];
    if (!insideRing(block, (from[0] + to[0]) / 2, (from[1] + to[1]) / 2) && !insideRing(block, to[0], to[1])) return [block];
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const [nx, nz] = [-(to[1] - from[1]) / length, (to[0] - from[0]) / length];
    const at = nx * from[0] + nz * from[1];
    const along = (ring: Corner[], line: number) => ring.map((p, i) => {
      const q = ring[(i + 1) % ring.length];
      const on = [p, q].every(c => Math.abs(nx * c.x + nz * c.z - line) < 0.01);
      return on ? { ...p, street: true } : p;
    });
    return [
      ...cutRing(block, nx, nz, at - half).below.map(r => along(r, at - half)),
      ...cutRing(block, nx, nz, at + half).above.map(r => along(r, at + half))
    ];
  }), [whole]));
}

// --- Plots ---------------------------------------------------------------------

const frontageOf = (ring: Corner[]) => ring.reduce((sum, p, i) => {
  const q = ring[(i + 1) % ring.length];
  return p.street ? sum + Math.hypot(q.x - p.x, q.z - p.z) : sum;
}, 0);

const span = (values: number[]): [number, number] => [Math.min(...values), Math.max(...values)];

function divide(ring: Corner[], buildings: Location[]): Plot[] {
  const area = ringArea(ring);
  const whole = (): Plot[] => [{ ring, area, building: buildings[0] }];
  // Nobody builds along the edge of a park: it keeps whatever land it has.
  if (buildings.length === 1 && buildings[0].type === 'Park') return whole();
  // Square to the longest street side, as plots are.
  let [ux, uz, longest] = [1, 0, 0];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const length = Math.hypot(q.x - p.x, q.z - p.z);
    if (p.street && length > longest) [ux, uz, longest] = [(q.x - p.x) / length, (q.z - p.z) / length, length];
  });

  const axes = [[ux, uz], [-uz, ux]].map(([nx, nz]) => {
    const [low, high] = span(ring.map(p => nx * p.x + nz * p.z));
    return { nx, nz, low, high };
  }).sort((a, b) => (b.high - b.low) - (a.high - a.low));

  for (const { nx, nz, low, high } of axes) {
    if (buildings.length < 2 && high - low <= MAX_SIDE) continue;
    const taken = buildings.map(b => {
      const gap = MIN_BUILDING_GAP / 2 - 0.5;
      const [from, to] = span(footprintCorners(footprintOf(b)).map(([x, z]) => nx * x + nz * z));
      return [from - gap, to + gap];
    });
    const middle = (low + high) / 2;
    const cuts: number[] = [];
    for (let at = low + MIN_SIDE; at <= high - MIN_SIDE; at += 1) {
      if (!taken.some(([from, to]) => at > from && at < to)) cuts.push(at);
    }
    cuts.sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
    for (const at of cuts) {
      const { below, above } = cutRing(ring, nx, nz, at);
      const pieces = [...below, ...above];
      if (pieces.some(p => frontageOf(p) < MIN_SIDE - 2)) continue;
      // Land that doubles back on itself can come out of a cut no smaller, and be cut for ever.
      if (pieces.some(p => ringArea(p) > area - 1)) continue;
      const owner = buildings.map(b => pieces.findIndex(p => insideRing(p, b.position[0], b.position[2])));
      return pieces.flatMap((p, i) => divide(p, buildings.filter((_, b) => owner[b] === i)));
    }
  }
  return whole();
}

type Streets = Array<Pick<Road, 'path' | 'type'>>;
/** The blocks of the last city asked about, and how each was divided for what stood on it. */
let kept: {
  roads: Streets; rings: string; streets: Grid<KeepOut>;
  /** By outline, with the streets and buildings on or by each. */
  blocks: Map<string, { ring: Corner[]; near: Streets; own: Location[]; plots: Plot[] | null }>;
} | null = null;

const on = <T,>(grid: Grid<T>, ring: Corner[]) => {
  const { x0, z0, x1, z1 } = ringBox(ring);
  return grid.near(x0, z0, x1, z1);
};

const sameItems = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * Every plot in the city, whether or not anything stands on it.
 *
 * Only a block whose streets or buildings changed is divided again; the plots
 * of the others are the very same ones as before.
 */
export function plotsOf(
  roads: Streets, locations: Location[],
  /** Roundabouts, which take the corners off the plots round them. */
  rings: KeepOut[] = []
): Plot[] {
  const key = JSON.stringify(rings);
  if (!kept || kept.rings !== key || !sameItems(kept.roads, roads)) {
    const before = kept?.blocks;
    const lines = new Grid<Streets[number]>(100);
    for (const road of roads) { const { x0, z0, x1, z1 } = boxOf(road.path); lines.add(road, x0, z0, x1, z1); }
    kept = {
      roads, rings: key,
      // A street that is in a loop of its own inside a block, or strays off its
      // line, still must not run through a plot.
      streets: keepOutGrid(streetKeepOuts(roads)),
      blocks: new Map(landOf(roads, rings).map(ring => {
        const outline = JSON.stringify(ring);
        const near = on(lines, ring);
        const same = before?.get(outline);
        return [outline, same && sameItems(same.near, near) ? same : { ring, near, own: [], plots: null }];
      }))
    };
  }
  const { streets, blocks } = kept;
  const buildings = new Grid<Location>(60);
  for (const l of locations) buildings.add(l, l.position[0], l.position[2]);
  return [...blocks.values()].flatMap(block => {
    const own = on(buildings, block.ring).filter(l => insideRing(block.ring, l.position[0], l.position[2]));
    if (!block.plots || !sameItems(block.own, own)) {
      block.own = own;
      block.plots = divide(block.ring, own)
        .filter(plot => !on(streets, plot.ring).some(s => insideRing(plot.ring, s.x, s.z)));
    }
    return block.plots;
  });
}

/** The blocks, less the corners roundabouts take. */
function landOf(roads: Streets, rings: KeepOut[]): Corner[][] {
  return rings.reduce((blocks, ring) => blocks.flatMap(block => {
    const near = block.reduce((a, b) =>
      (Math.hypot(b.x - ring.x, b.z - ring.z) < Math.hypot(a.x - ring.x, a.z - ring.z) ? b : a));
    if (Math.hypot(near.x - ring.x, near.z - ring.z) >= ring.radius) return [block];
    const away = Math.hypot(near.x - ring.x, near.z - ring.z) || 1;
    const [nx, nz] = [(near.x - ring.x) / away, (near.z - ring.z) / away];
    return cutRing(block, nx, nz, nx * ring.x + nz * ring.z + ring.radius).above
      .map(piece => piece.map(p => ({ ...p })));
  }), blocksOf(roads));
}

export const plotAt = (plots: Plot[], x: number, z: number): Plot | undefined =>
  plots.find(p => insideRing(p.ring, x, z));

// --- Buildings on them -----------------------------------------------------------

/** Quarter turns from facing south (+Z), in the building's own axes, as the facade counts them. */
export type Turn = 0 | 1 | 2 | 3;

/**
 * Which way a building faces: its nearest street, through the nearest wall.
 */
export const facing = (location: Location, roads: Array<Pick<Road, 'path'>>): Turn => faced(location, roads).value;

/** As facing for the same streets, worked out again only for a building by one that changed. */
export const facingBy = keptByStreets(faced);

function faced(location: Location, roads: Array<Pick<Road, 'path'>>): { value: Turn; reach: number } {
  const box = footprintOf(location);
  const [x, , z] = location.position;
  let best = Infinity;
  let turn: Turn = 0;
  const half = Math.hypot(box.width, box.depth) / 2;
  // Nearly always there is a street close by, and the rest need not be looked at.
  const close = roadsNear(roads, x, z, half + 60);
  const within = close.some(({ path }) => nearestOnStreet(path, x, z).distance < 60);
  for (const { path } of within ? close : roads) {
    if (toBox(boxOf(path), x, z) - half >= best) continue;
    const on = nearestOnStreet(path, x, z);
    const distance = distanceToFootprint(on.x, on.z, box);
    if (distance >= best) continue;
    best = distance;
    const [dx, dz] = turned(-box.angle, on.x - x, on.z - z);
    // How far past its own wall the street lies, one axis against the other.
    turn = Math.abs(dx) - box.width / 2 > Math.abs(dz) - box.depth / 2
      ? (dx > 0 ? 1 : 3) : (dz > 0 ? 0 : 2);
  }
  return { value: turn, reach: within ? half + 60 : Infinity };
}

/** Degrees to turn a building to stand square to a line, by the shorter way. */
export function squareTo(dx: number, dz: number): number {
  const degrees = (Math.atan2(-dz, dx) * 180) / Math.PI;
  return Math.round((degrees - Math.round(degrees / 90) * 90) * 10) / 10 || 0;
}

export interface Site { position: [number, number, number]; width: number; depth: number; /** Degrees, as in a design. */ angle?: number }

/**
 * Where a new building goes on a plot: centred on its longest street side, square
 * to it at the building line, made smaller if the plot is. Null if nothing would fit.
 */
export function siteOn(plot: Plot, type: Location['type']): Site | null {
  const fronts = plot.ring.flatMap((p, i) => {
    const q = plot.ring[(i + 1) % plot.ring.length];
    return p.street ? [{ p, q, length: Math.hypot(q.x - p.x, q.z - p.z) }] : [];
  }).sort((a, b) => b.length - a.length);
  if (fronts.length === 0) return null;
  const { p, q, length } = fronts[0];
  const [nx, nz] = [-(q.z - p.z) / length, (q.x - p.x) / length];
  const full = getBuildingDimensions(type);
  const margin = MIN_BUILDING_GAP / 2;
  const angle = squareTo(q.x - p.x, q.z - p.z);

  for (let scale = 1; Math.min(full.width, full.depth) * scale >= 8; scale -= 0.05) {
    const width = Math.floor(full.width * scale);
    const depth = Math.floor(full.depth * scale);
    const back = FRONT_GARDEN + depth / 2;
    const x = Math.round(((p.x + q.x) / 2 + nx * back) * 10) / 10;
    const z = Math.round(((p.z + q.z) / 2 + nz * back) * 10) / 10;
    const fits = footprintCorners({ x, z, width, depth, angle: (angle * Math.PI) / 180 }, margin)
      .every(([cx, cz]) => insideRing(plot.ring, cx, cz));
    if (fits) return { position: [x, 0, z], width, depth, angle };
  }
  return null;
}

/** Where a building lands when somebody points at (x, z): on the empty plot there, or just there. */
export function siteFor(plots: Plot[], x: number, z: number, type: Location['type']): Site {
  const plot = plotAt(plots, x, z);
  const { width, depth } = getBuildingDimensions(type);
  return (plot && !plot.building && siteOn(plot, type)) || { position: [x, 0, z], width, depth };
}

/** The city's plots, as its road network stands. */
export function cityPlots(network: RoadNetwork, locations: Location[]): Plot[] {
  return plotsOf(network.roads.map(r => r.road), locations, network.crossings
    .filter(c => c.style === 'roundabout')
    .map(c => ({ x: c.point.x, z: c.point.y, radius: roundaboutRadii(c).outer + corridorSection('main').footwayWidth })));
}
