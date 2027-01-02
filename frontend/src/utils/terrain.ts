import * as THREE from 'three';
import { createNoise2D } from 'simplex-noise';
import seedrandom from 'seedrandom';
import { turned } from './buildingDimensions';
import { SITE_SCALES, SiteScale } from './siteScale';
import { carveWater, Waterscape, WaterBody } from './water';

/**
 * Ground.
 *
 * The site used to be a flat plane, which quietly removed most of what makes a
 * layout hard: roads had no gradient, so a route up a hillside cost exactly what
 * the same distance cost on the flat; buildings needed no platform; and drainage
 * and walkability had nothing to be assessed against.
 *
 * The surface here is deterministic — the same coordinates always give the same
 * height, so a scheme can be compared against itself — and gentle enough that
 * the whole site stays buildable, while still producing gradients steep enough
 * to matter to a lorry.
 */

/**
 * Height of the tallest ground above the lowest, in metres.
 *
 * Raised together with TERRAIN_SCALE rather than on its own: gradient is
 * relief/scale, so scaling both leaves every road grade exactly as it was while
 * making the landform broad enough to read as hills instead of as noise.
 */
export const TERRAIN_RELIEF = 60;

/**
 * Distance over which the main landform rises and falls, in metres.
 *
 * Sized against the city, not against the screen: the shipped layouts span
 * about 800 m, so at 600 m the town sits across one hillside and one valley —
 * "this district is up, that one is down" — instead of on two small waves
 * that the levelled platforms and road corridors then erase. Relief and scale
 * move together, so every road gradient is identical to before.
 */
export const TERRAIN_SCALE = 600;

/**
 * Steepest gradient a road is expected to climb, as a rise/run fraction.
 *
 * 8% is about the practical urban limit — steeper needs hairpins, and buses and
 * lorries struggle. Used to flag routes rather than to prevent them.
 */
export const MAX_ROAD_GRADE = 0.08;

/**
 * What a street is regraded to: the steepest IRC:86-2018 (9.2) allows in a
 * city. Flatter where traffic queues for a junction (IRC:SP:41-1994, 2.4), and
 * flatter still round a roundabout (IRC:65-2017, 6.12).
 */
export const DESIGN_GRADE = { street: 0.04, junction: 0.03, roundabout: 0.02 } as const;
/** Metres either side of a junction where vehicles queue. */
export const QUEUE = 20;

/**
 * A measured heightfield covering the site; see lib/terrainTiles.
 *
 * `size * size` metres, row-major, rows running north to south and columns
 * west to east — matching the +X east / -Z north convention the viewer uses,
 * so no transposing is needed on either side.
 */
export interface Heightfield {
  /** Half-width of the covered square, in metres. */
  extentM: number;
  /** Samples along one edge. */
  size: number;
  /** Metres between samples. */
  spacingM: number;
  heights: Float32Array;
}

/*
  The measured ground, when there is one.

  Module-level rather than passed around because `elevationAt` is called
  synchronously tens of thousands of times — once per ground vertex, per road
  sample, per tree, per raycast step — and threading a parameter through every
  one of those call sites, or making them async, is not an option. One
  download, then the same pure function everything already uses.
*/
let measured: Heightfield | null = null;

/*
  Counter bumped whenever the ground changes.

  Geometry built from `elevationAt` is cached hard — the ground mesh is a
  module-level singleton, the road network memoises on its inputs, and neither
  has any idea the terrain underneath them moved. Without a version to key on,
  loading real elevation would change every future call and none of the
  geometry already built from it: a city still standing on synthetic hills.
*/
let epoch = 0;

/** Install real terrain. Passing null returns the app to synthetic ground. */
export function setHeightfield(field: Heightfield | null): void {
  if (measured === field) return;
  measured = field;
  epoch += 1;
}

/** Which version of the ground the current geometry should be built from. */
export function terrainEpoch(): number {
  return epoch;
}

export function hasMeasuredTerrain(): boolean {
  return measured !== null;
}

/*
  Where on Earth the generated ground is a piece of, in metres east and south of
  0°N 0°E.

  The formula below used to be read at the site's own coordinates, which start
  from zero everywhere, so every project in the world stood on the same hills.
  Reading it at the site's place on the globe gives each location its own, and
  the same location the same ones every time.
*/
let generatedAt: [number, number] = [0, 0];

export function setGeneratedSite(site: { lat: number; lng: number }): void {
  const next: [number, number] = [
    Math.round(site.lng * 111_320 * Math.cos((site.lat * Math.PI) / 180)),
    Math.round(-site.lat * 111_320)
  ];
  if (next[0] === generatedAt[0] && next[1] === generatedAt[1]) return;
  generatedAt = next;
  epoch += 1;
}

/**
 * Synthetic ground: three summed waves at incommensurable wavelengths.
 *
 * What the viewer stands on when real elevation cannot be fetched. Deliberately
 * not random — a heightfield that changed between runs would make two versions
 * of a scheme incomparable.
 */
export function syntheticElevationAt(localX: number, localZ: number): number {
  const x = localX + generatedAt[0];
  const z = localZ + generatedAt[1];
  const broad = Math.sin(x / TERRAIN_SCALE) * Math.cos(z / (TERRAIN_SCALE * 1.31));
  const ridge = Math.sin((x + z * 0.7) / (TERRAIN_SCALE * 0.57)) * 0.42;
  const detail = Math.cos((x * 1.3 - z) / (TERRAIN_SCALE * 0.33)) * 0.17;

  // Scaled so the three waves together span roughly TERRAIN_RELIEF.
  return (broad + ridge + detail) * (TERRAIN_RELIEF / 3.18) + distantHills(localX, localZ);
}

const hillNoise = createNoise2D(seedrandom('hills'));

/**
 * Hills round the edge of generated ground.
 *
 * Ridged noise: folding it at zero turns smooth swells into crests and valleys.
 * Beyond anywhere a city is laid out, so no gradient, earthwork or comparison
 * is affected; without them the world ended in a flat line.
 */
function distantHills(x: number, z: number): number {
  const out = (Math.hypot(x, z) - PAINTED_EXTENT / 2 - 250) / 750;
  if (out <= 0) return 0;
  const rise = Math.min(1, out) ** 2 * (3 - 2 * Math.min(1, out));
  let height = 0;
  let weight = 0;
  for (let octave = 0; octave < 3; octave++) {
    const f = 0.0011 * 2 ** octave;
    const w = 0.4 ** octave;
    // Folded over a rounded edge, or every crest would come to a point.
    height += (1 - Math.sqrt(hillNoise((x + generatedAt[0]) * f, (z + generatedAt[1]) * f) ** 2 + 0.03)) ** 2 * w;
    weight += w;
  }
  return rise * (height / weight) * 120;
}

/**
 * The source data: the measured heightfield when there is one, bilinear between
 * its samples, or the synthetic surface. Not what is drawn - see
 * naturalElevationAt.
 */
export function sourceElevationAt(x: number, z: number): number {
  if (measured === null) return syntheticElevationAt(x, z);

  const { extentM, size, spacingM, heights } = measured;

  /*
    Bilinear, not nearest: the grid is coarser than the geometry sampled from
    it, and nearest-neighbour would put a step at every cell boundary. A road
    crossing one would register that step as a sudden gradient.
  */
  const column = (x + extentM) / spacingM;
  const row = (z + extentM) / spacingM;

  const c0 = Math.min(Math.max(Math.floor(column), 0), size - 1);
  const r0 = Math.min(Math.max(Math.floor(row), 0), size - 1);
  const c1 = Math.min(c0 + 1, size - 1);
  const r1 = Math.min(r0 + 1, size - 1);

  const fc = Math.min(Math.max(column - c0, 0), 1);
  const fr = Math.min(Math.max(row - r0, 0), 1);

  const top = heights[r0 * size + c0] * (1 - fc) + heights[r0 * size + c1] * fc;
  const bottom = heights[r1 * size + c0] * (1 - fc) + heights[r1 * size + c1] * fc;

  return top * (1 - fr) + bottom * fr;
}

/** Cells along each edge of the drawn ground, however much of a town it covers. */
export const GROUND_SEGMENTS = 400;

/*
  Spacing of the drawn ground mesh, metres.

  10 m rather than the roads' 8 m: the ground has to reach far enough that its
  edge is lost in the fog, and at 8 m spacing over 4 km that is half a million
  triangles. Coarser is fine *because* naturalElevationAt below returns this
  mesh's own surface, so nothing standing on the ground can disagree with it.
  That is also what lets a ward set the same corners twice as far apart.
*/
export let GROUND_SAMPLE = SITE_SCALES.district.sample;
/** How far the drawn ground reaches, edge to edge, in metres. */
export let GROUND_EXTENT = GROUND_SAMPLE * GROUND_SEGMENTS;
/** Side of the square of ground the plots are painted over, metres. */
export let PAINTED_EXTENT = SITE_SCALES.district.painted;

let siteScale: SiteScale = 'district';

/** Make the ground as big as a project needs. Set before anything stands on it. */
export function setSiteScale(scale: SiteScale): void {
  if (scale === siteScale) return;
  siteScale = scale;
  const { sample, painted } = SITE_SCALES[scale];
  GROUND_SAMPLE = sample;
  GROUND_EXTENT = sample * GROUND_SEGMENTS;
  PAINTED_EXTENT = painted;
  epoch += 1;
}

// Float64: these are the ground's definition, not render data, so keep them exact.
interface GroundNodes {
  /** Finished ground: what is drawn, river beds included. */
  ground: Float64Array;
  /** What roads are laid out on. The same array unless there is water. */
  formation: Float64Array;
  water: Waterscape | null;
}
let nodes: GroundNodes | null = null;
let nodesEpoch = -1;
let waterBody: WaterBody | null = null;

/**
 * Put water on the ground, or take it off with null.
 *
 * Part of the ground rather than something laid over it, so the bed, the
 * shoreline, where a building may stand and where a road needs a bridge all
 * follow from the one surface.
 */
export function setWater(body: WaterBody | null): void {
  if (waterBody === body) return;
  waterBody = body;
  epoch += 1;
}

/** All that decides the ground, in a form a worker can be sent. */
export interface Ground {
  scale: SiteScale;
  measured: Heightfield | null;
  generatedAt: [number, number];
  water: WaterBody | null;
}

export const currentGround = (): Ground => ({ scale: siteScale, measured, generatedAt, water: waterBody });

/** A worker starts on ground of its own: this puts it on the page's. */
export function standOn(ground: Ground): void {
  setSiteScale(ground.scale);
  setHeightfield(ground.measured);
  setWater(ground.water);
  generatedAt = ground.generatedAt;
  epoch += 1;
}

/** Heights at every ground-mesh vertex, rebuilt when the ground changes. */
function groundNodes(): GroundNodes {
  if (nodes && nodesEpoch === epoch) return nodes;
  const n = GROUND_SEGMENTS + 1;
  const half = GROUND_EXTENT / 2;
  const source = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      source[j * n + i] = sourceElevationAt(-half + i * GROUND_SAMPLE, -half + j * GROUND_SAMPLE);
    }
  }
  const water = waterBody && waterBody.shapes.length > 0
    ? carveWater(source, waterBody, { n, half, step: GROUND_SAMPLE })
    : null;
  nodes = { ground: water?.ground ?? source, formation: water?.formation ?? source, water };
  nodesEpoch = epoch;
  return nodes;
}

/** The water on the current ground, node by node, or null if there is none. */
export function waterscape(): Waterscape | null {
  return groundNodes().water;
}

/** Depth of water at a point, in metres. Zero on dry land. */
export function waterDepthAt(x: number, z: number): number {
  const water = groundNodes().water;
  const half = GROUND_EXTENT / 2;
  if (!water || Math.abs(x) >= half || Math.abs(z) >= half) return 0;
  // Land beyond the shore's reach has a level too, but no water at it.
  if (onMesh(water.shore, x, z) < -GROUND_SAMPLE) return 0;
  return Math.max(0, onMesh(water.level, x, z) - onMesh(water.ground, x, z));
}

/** Interpolate node values over the triangles PlaneGeometry draws. */
function onMesh(h: ArrayLike<number>, x: number, z: number): number {
  const n = GROUND_SEGMENTS + 1;
  const gx = (x + GROUND_EXTENT / 2) / GROUND_SAMPLE;
  const gz = (z + GROUND_EXTENT / 2) / GROUND_SAMPLE;
  const i = Math.floor(gx);
  const j = Math.floor(gz);
  const fx = gx - i;
  const fz = gz - j;

  const h00 = h[j * n + i];
  const h10 = h[j * n + i + 1];
  const h01 = h[(j + 1) * n + i];
  const h11 = h[(j + 1) * n + i + 1];

  // PlaneGeometry splits each cell along the diagonal from (x0, z1) to (x1, z0).
  return fx + fz <= 1
    ? h00 + fx * (h10 - h00) + fz * (h01 - h00)
    : h11 + (1 - fx) * (h01 - h11) + (1 - fz) * (h10 - h11);
}

function offMesh(x: number, z: number): boolean {
  const half = GROUND_EXTENT / 2;
  return x < -half || z < -half || x >= half || z >= half;
}

/**
 * Ground height at a point before anything is built, in metres - exactly the
 * surface that is drawn.

 * The drawn ground is a mesh of triangles with a vertex every 10 m; the
 * heightfield underneath has a sample every 6 m. The two are different
 * surfaces, and on the real Pune terrain the mesh strayed from the heightfield
 * by up to half a metre between its vertices. Everything else - roads, lawns,
 * footways, junctions, trees - was draped on the heightfield, so wherever the
 * mesh bulged more than the 8 cm a road stands proud, the grass was drawn
 * straight through the tarmac.
 *
 * So the ground is defined as the mesh: the same vertices, and the same
 * diagonal through each cell that three.js's PlaneGeometry uses. A road draped
 * on this lies on what is on screen, not on a surface nobody can see.
 *
 * Roads are routed against *this*, never against the finished ground. A road
 * that read the excavation it had itself caused would sink a little further
 * every time the network was rebuilt.
 */
export function naturalElevationAt(x: number, z: number): number {
  if (offMesh(x, z)) return sourceElevationAt(x, z);
  return onMesh(groundNodes().formation, x, z);
}

/**
 * Earthworks a road requires of the ground.
 *
 * Retained as a shape, and deliberately no longer applied to the terrain.
 *
 * Roads were once regraded with as much cut as fill, which is the cheaper
 * scheme, and the cuttings then had to be excavated out of the ground mesh.
 * That never worked: the mesh is sampled every ten metres or so, a half-metre
 * cutting is far finer than that, and every rule for reconciling one corridor
 * with its neighbours failed in a different direction — nearest let one road
 * impose its level on another, lowest dragged the ground out from under a
 * road, and averaging lifted it over the top. Measured against the shipped
 * layout on real terrain, excavating turned five stray samples of ground
 * standing 5 cm proud of a carriageway into forty at two thirds of a metre.
 *
 * Roads are now graded entirely on fill, so nothing needs digging out and the
 * ground is simply the ground. The embankment underneath is drawn with the
 * road, where it can be as fine as it needs to be.
 */
export interface Earthwork {
  /** Graded centreline. `y` is the formation level the road is laid on. */
  path: THREE.Vector3[];
  /** Centre to the edge of the formation: carriageway plus its pavements. */
  halfWidth: number;
}

/** Horizontal run per metre of height on a cut or embankment face. */
export const EARTHWORK_BATTER = 3;

const groundVersion = 0;

/**
 * Accepted and ignored, so callers need not know the ground is untouched.
 *
 * Kept rather than deleted because the road network still computes what a
 * regrade would move, and the panel still reports the volume.
 */
export function setEarthworks(works: Earthwork[] | null): void {
  void works;
}

export function hasEarthworks(): boolean {
  return false;
}

/**
 * Which version of the ground the current geometry reflects.
 *
 * Still separate from `terrainEpoch` so consumers that key on the finished
 * ground keep working, and so reinstating a real excavation later needs no
 * changes outside this file.
 */
export function groundEpoch(): number {
  return epoch + groundVersion;
}

/**
 * Ground height at a point, in metres.
 *
 * The drawn surface. Everything standing on the ground — the mesh itself,
 * every tree, lamp and bench, and the picking ray — goes through here. It
 * parts from the natural surface only at water: the bed is below it, while a
 * road crossing the river is laid out on the formation above.
 */
export function elevationAt(x: number, z: number): number {
  if (offMesh(x, z)) return sourceElevationAt(x, z);
  return onMesh(groundNodes().ground, x, z);
}

/** Downhill gradient vector at a point, as (dy/dx, dy/dz). */
export function gradientAt(x: number, z: number, step = 2): [number, number] {
  const dx = (elevationAt(x + step, z) - elevationAt(x - step, z)) / (2 * step);
  const dz = (elevationAt(x, z + step) - elevationAt(x, z - step)) / (2 * step);
  return [dx, dz];
}

/** Steepness of the ground at a point, as a rise/run fraction. */
export function slopeAt(x: number, z: number): number {
  const [dx, dz] = gradientAt(x, z);
  return Math.hypot(dx, dz);
}

/** Ground slope in degrees, for anything reported to a person. */
export function slopeDegreesAt(x: number, z: number): number {
  return (Math.atan(slopeAt(x, z)) * 180) / Math.PI;
}

/**
 * Relief shading baked into the ground's colour, 0 (shadowed) to 1 (lit).
 *
 * A map's hillshade, from a fixed north-west sun — not the scene's sun. That
 * sounds wrong for a 3D view until you look at the site the app defaults to:
 * at 18.5°N in August the noon sun sits 89° above the horizon, so the scene
 * light points almost straight down, casts no shadows at all, and lights every
 * slope identically. The ground was displaced by twenty-odd metres and still
 * looked like a flat green sheet.
 *
 * Terrain legibility should not depend on where the time slider happens to be,
 * any more than a contour map's does.
 */
export const HILLSHADE_AZIMUTH = (315 * Math.PI) / 180;

/**
 * Where a one-sigma slope lands, as a distance from mid-grey.
 *
 * Replaces a fixed exaggeration factor, which was necessarily calibrated
 * against one particular surface. Tuned for the synthetic ground, a factor of
 * 9 drove real Pune terrain — steeper, and sampled far finer — to 0.00 and
 * 1.00 across the site: every slope pinned to pure black or pure white, which
 * is what turned the aerial view into a blotchy green mess.
 */
const HILLSHADE_CONTRAST = 0.35;

/** Slope scaling that puts a one-sigma gradient at HILLSHADE_CONTRAST. */
const HILLSHADE_SIGMA = Math.atanh(2 * HILLSHADE_CONTRAST);

export interface TerrainStats {
  minHeight: number;
  maxHeight: number;
  /** Multiplier that puts a typical slope at HILLSHADE_CONTRAST from mid-grey. */
  shadeStrength: number;
}

let stats: TerrainStats | null = null;
let statsEpoch = -1;

/**
 * What the ground currently underfoot actually looks like.
 *
 * Both the height tint and the hillshade need to know the range they are
 * working over, and neither can be a constant: the synthetic surface spans
 * 60 m by construction, while a real site spans whatever it spans — Pune is
 * 37 m. Hard-coding the synthetic figures meant measured terrain used only
 * the middle of the colour ramp and never reached the upland tint, so a
 * genuine hillside rendered as flat green.
 *
 * Measured once per terrain and cached, since it costs a few thousand
 * samples and the answer only changes when the ground does.
 */
export function terrainStats(): TerrainStats {
  if (stats && statsEpoch === epoch) return stats;

  // Over the area the city occupies and the camera looks at, rather than the
  // full mesh: a mountain at the edge would flatten the range everywhere else.
  const reach = measured ? Math.min(measured.extentM, PAINTED_EXTENT * 0.75) : PAINTED_EXTENT * 0.625;
  const step = (2 * reach) / 64;

  let minHeight = Infinity;
  let maxHeight = -Infinity;
  let sumSquares = 0;
  let count = 0;

  for (let x = -reach; x <= reach; x += step) {
    for (let z = -reach; z <= reach; z += step) {
      minHeight = Math.min(minHeight, elevationAt(x, z));
      maxHeight = Math.max(maxHeight, elevationAt(x, z));

      const [dx, dz] = gradientAt(x, z);
      const lit =
        dx * Math.cos(HILLSHADE_AZIMUTH) + dz * Math.sin(HILLSHADE_AZIMUTH);
      sumSquares += lit * lit;
      count++;
    }
  }

  const rms = Math.sqrt(sumSquares / Math.max(1, count));

  stats = {
    minHeight,
    maxHeight,
    // Bounded so dead-flat ground cannot divide by ~zero and amplify the
    // floating-point noise in its own gradient into visible contours.
    shadeStrength: Math.min(60, HILLSHADE_SIGMA / Math.max(rms, 1e-4))
  };
  statsEpoch = epoch;
  return stats;
}

export function hillshadeAt(x: number, z: number): number {
  const [dx, dz] = gradientAt(x, z);

  // Slope component facing the light, scaled to this particular ground so a
  // typical slope reads as shading rather than saturating to black or white.
  const lit =
    dx * Math.cos(HILLSHADE_AZIMUTH) + dz * Math.sin(HILLSHADE_AZIMUTH);

  /*
    Compressed rather than clipped. Ground gradients are heavy-tailed — a few
    steep faces sit far outside the typical slope — so a linear scale wide
    enough to show ordinary relief pinned roughly a fifth of the site to flat
    black or flat white, losing all detail exactly where the ground is most
    interesting. tanh approaches the limits without ever reaching them.
  */
  return 0.5 + 0.5 * Math.tanh(lit * terrainStats().shadeStrength);
}

export interface Grade {
  /** Signed rise/run from the start of the path to its end. Positive is uphill. */
  overall: number;
  /** Steepest uphill section along the way. */
  steepest: number;
  /**
   * Steepest section in either direction.
   *
   * Separate from `steepest` because the two answer different questions. The
   * traffic model only penalises climbing, so it wants the uphill figure; but
   * whether a road can be *built* does not care which way it runs — a 12%
   * descent is exactly as impassable to a loaded lorry as a 12% climb, and a
   * road measured only uphill would report a plunging hillside as flat.
   */
  steepestAbsolute: number;
  /** Total climb, metres — what a cyclist or a lorry actually feels. */
  ascent: number;
  descent: number;
}

/**
 * Gradient profile of a road.
 *
 * `overall` is what the road costs a vehicle end to end; `steepest` is what
 * decides whether it can be built at all, since a road is limited by its worst
 * section rather than its average.
 */
export function gradeOf(path: THREE.Vector3[]): Grade {
  if (path.length < 2) {
    return { overall: 0, steepest: 0, steepestAbsolute: 0, ascent: 0, descent: 0 };
  }

  let run = 0;
  let steepest = 0;
  let steepestAbsolute = 0;
  let ascent = 0;
  let descent = 0;

  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const horizontal = Math.hypot(b.x - a.x, b.z - a.z);
    if (horizontal <= 0) continue;

    const rise = b.y - a.y;
    run += horizontal;
    steepest = Math.max(steepest, rise / horizontal);
    steepestAbsolute = Math.max(steepestAbsolute, Math.abs(rise / horizontal));
    if (rise > 0) ascent += rise;
    else descent -= rise;
  }

  const first = path[0];
  const last = path[path.length - 1];

  return {
    overall: run > 0 ? (last.y - first.y) / run : 0,
    steepest,
    steepestAbsolute,
    ascent,
    descent
  };
}

/**
 * How much a gradient costs a road, as multipliers on speed and capacity.
 *
 * Only the uphill direction is penalised: climbing costs power, and heavy
 * vehicles lose speed badly, which is also what drops the flow a lane can
 * carry. Downhill traffic runs at roughly the level rate — drivers do not make
 * up the time they lost coming the other way, which is why the two directions
 * of the same hill are modelled separately.
 */
export const GRADE_SPEED_PENALTY = 6;
export const GRADE_CAPACITY_PENALTY = 4;

export function gradeFactors(grade: number): { speed: number; capacity: number } {
  const uphill = Math.max(0, grade);
  return {
    speed: 1 / (1 + GRADE_SPEED_PENALTY * uphill),
    capacity: 1 / (1 + GRADE_CAPACITY_PENALTY * uphill)
  };
}

/**
 * Earthworks needed to stand a flat building on sloping ground.
 *
 * The platform is set at the mean corner height, so material dug from the high
 * side roughly balances what is filled on the low side — how a pad is actually
 * levelled, and the reason a steep plot costs more to build on than a flat one.
 */
export interface Earthworks {
  /** Finished platform height. */
  level: number;
  /** Cubic metres to excavate. */
  cut: number;
  /** Cubic metres to import or move. */
  fill: number;
}

/**
 * Where a ray meets the ground.
 *
 * Solved against the height function rather than against the ground mesh. The
 * mesh is 320,000 triangles, and three.js raycasting is a brute-force scan of
 * every one of them — with a pointer handler attached that ran on each mouse
 * move and made the whole view stutter. Marching the height function is a few
 * dozen samples regardless of how finely the ground is drawn.
 *
 * @param maxDistance how far to look before giving up, in metres
 */
export function raycastTerrain(
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  maxDistance = GROUND_EXTENT * 1.5
): { x: number; y: number; z: number } | null {
  const heightAbove = (t: number) => {
    const x = origin.x + direction.x * t;
    const z = origin.z + direction.z * t;
    return origin.y + direction.y * t - elevationAt(x, z);
  };

  if (heightAbove(0) < 0) return null;   // already underground

  // March until the ray drops below the surface, then bisect the crossing.
  const step = 4;
  let previous = 0;

  for (let t = step; t <= maxDistance; t += step) {
    if (heightAbove(t) <= 0) {
      let low = previous;
      let high = t;
      for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        if (heightAbove(mid) > 0) low = mid;
        else high = mid;
      }
      const hit = (low + high) / 2;
      const x = origin.x + direction.x * hit;
      const z = origin.z + direction.z * hit;
      return { x, y: elevationAt(x, z), z };
    }
    previous = t;
  }

  return null;   // ray never comes down, e.g. pointing at the sky
}

/**
 * Stand something on the ground.
 *
 * `heightAboveGround` is measured up from the surface, not from sea level.
 * Confusing the two is invisible on a flat world and buries everything on the
 * first hillside: street lamps, benches and trees were all placed at their
 * offset as an absolute height and ended up underground.
 *
 * Writes into `into` so it can be reused inside a render loop.
 */
export function placeOnGround(
  ground: THREE.Vector3,
  heightAboveGround: number,
  into = new THREE.Vector3()
): THREE.Vector3 {
  return into.set(ground.x, ground.y + heightAboveGround, ground.z);
}

/**
 * Level a building stands at.
 *
 * Buildings sit on a cut-and-fill platform rather than at the raw ground height
 * under their centre, so a large footprint on a slope stands level — as a real
 * one does — instead of tilting with the hillside or leaving one corner in the
 * air.
 */
export function groundLevelFor(
  location: { position: [number, number, number]; design?: { width?: number; depth?: number; angle?: number } },
  fallbackSize = 20
): number {
  const [x, , z] = location.position;
  const width = location.design?.width ?? fallbackSize;
  const depth = location.design?.depth ?? fallbackSize;
  return earthworksFor(x, z, width, depth, ((location.design?.angle ?? 0) * Math.PI) / 180).level;
}

export function earthworksFor(
  x: number,
  z: number,
  width: number,
  depth: number,
  /** Radians about Y. */
  angle = 0,
  samples = 5
): Earthworks {
  const heights: number[] = [];

  for (let i = 0; i < samples; i++) {
    for (let j = 0; j < samples; j++) {
      const [dx, dz] = turned(angle, width * (i / (samples - 1) - 0.5), depth * (j / (samples - 1) - 0.5));
      heights.push(elevationAt(x + dx, z + dz));
    }
  }

  const level = heights.reduce((sum, h) => sum + h, 0) / heights.length;
  const cellArea = (width * depth) / heights.length;

  let cut = 0;
  let fill = 0;
  for (const h of heights) {
    if (h > level) cut += (h - level) * cellArea;
    else fill += (level - h) * cellArea;
  }

  return { level, cut, fill };
}
