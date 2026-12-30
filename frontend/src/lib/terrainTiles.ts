import { GROUND_EXTENT, GROUND_SAMPLE, Heightfield } from '../utils/terrain';
import { decodePng } from './png';

/**
 * Real ground, from the Terrain Tiles public dataset.
 *
 * Heights for the whole world as PNG tiles, with no key and open to requests
 * from any site, so the browser fetches them itself and the app needs no server.
 * Over India they come from SRTM, which measured a point about every 30 m.
 */
const TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
/** About 19 m to a pixel at the equator, already finer than most of the data. */
const ZOOM = 13;
const TILE = 256;
/** Long enough for a slow phone, short enough that nobody thinks it has hung. */
const TIMEOUT_MS = 12_000;

const METRES_PER_DEGREE = 111_320;

/** Credit required wherever the data is shown. */
export const TERRAIN_CREDIT = 'Terrain Tiles on AWS';

export interface Site { lat: number; lng: number }

export interface MeasuredGround {
  field: Heightfield;
  /** Highest less lowest over the ground, in metres. */
  relief: number;
  /** Height above sea level that y = 0 stands for, in metres. */
  datum: number;
  /** Whether the detail is measured or interpolated, in plain words. */
  note: string;
}

/** Where a place falls on the world map at this zoom, in pixels. */
export function worldPixel({ lat, lng }: Site): [number, number] {
  const world = TILE * 2 ** ZOOM;
  // Web Mercator stops short of the poles.
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  return [
    ((lng + 180) / 360) * world,
    (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world
  ];
}

/** Metres above sea level, from a pixel's red, green and blue. */
export const terrariumHeight = (r: number, g: number, b: number) => r * 256 + g + b / 256 - 32768;

async function fetchTile(x: number, y: number, signal: AbortSignal): Promise<Float32Array> {
  const response = await fetch(`${TILES}/${ZOOM}/${x}/${y}.png`, { signal });
  if (!response.ok) throw new Error(`the elevation service answered ${response.status}`);
  const { width, height, channels, pixels } = await decodePng(await response.arrayBuffer());
  if (width !== TILE || height !== TILE) throw new Error('the elevation service sent an unexpected tile');
  const heights = new Float32Array(TILE * TILE);
  for (let i = 0; i < heights.length; i++) {
    const p = i * channels;
    heights[i] = terrariumHeight(pixels[p], pixels[p + 1], pixels[p + 2]);
  }
  return heights;
}

const shrink = (site: Site) => Math.max(0.01, Math.cos((site.lat * Math.PI) / 180));

/** The place `x` metres east and `z` south of a site. */
const offset = (site: Site, x: number, z: number): Site => ({
  lat: site.lat - z / METRES_PER_DEGREE,
  lng: site.lng + x / (METRES_PER_DEGREE * shrink(site))
});

/** Where a corner of the drawn ground is, counting east and south from its north-west one. */
export const nodeSite = (site: Site, column: number, row: number): Site =>
  offset(site, column * GROUND_SAMPLE - GROUND_EXTENT / 2, row * GROUND_SAMPLE - GROUND_EXTENT / 2);

/** What the heights are worth, for the person reading a gradient off them. */
export const TERRAIN_NOTE = (site: Site) =>
  `One height about every ${Math.round((156_543.03 * shrink(site)) / 2 ** ZOOM)} m, blended between. ` +
  'The surveys behind it are often coarser, about 30 m apart.';

/**
 * Heights above sea level around a site, one for every corner of the drawn
 * ground, so it is drawn as measured. Rejects if the service cannot be reached.
 */
export async function fetchHeights(site: Site): Promise<Float32Array> {
  const half = GROUND_EXTENT / 2;
  // World pixel under a point `x` metres east and `z` south of the site.
  const pixelAt = (x: number, z: number) => worldPixel(offset(site, x, z));

  const [west, north] = pixelAt(-half, -half);
  const [east, south] = pixelAt(half, half);
  const across = 2 ** ZOOM;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const tiles = new Map<string, Float32Array>();
  const jobs: Array<Promise<void>> = [];
  for (let ty = Math.floor((north - 1) / TILE); ty <= Math.floor((south + 1) / TILE); ty++) {
    if (ty < 0 || ty >= across) continue;
    for (let tx = Math.floor((west - 1) / TILE); tx <= Math.floor((east + 1) / TILE); tx++) {
      // The map joins up at the date line.
      jobs.push(fetchTile(((tx % across) + across) % across, ty, signal)
        .then(tile => { tiles.set(`${tx},${ty}`, tile); }));
    }
  }
  await Promise.all(jobs);

  const pixel = (px: number, py: number) => {
    const y = Math.max(0, Math.min(across * TILE - 1, py));
    const tile = tiles.get(`${Math.floor(px / TILE)},${Math.floor(y / TILE)}`);
    return tile ? tile[(y % TILE) * TILE + (((px % TILE) + TILE) % TILE)] : 0;
  };

  const size = GROUND_EXTENT / GROUND_SAMPLE + 1;
  const heights = new Float32Array(size * size);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const x = -half + column * GROUND_SAMPLE;
      const z = -half + row * GROUND_SAMPLE;
      const [px, py] = pixelAt(x, z);
      // A pixel's height belongs to its middle.
      const left = Math.floor(px - 0.5);
      const top = Math.floor(py - 0.5);
      const fx = px - 0.5 - left;
      const fy = py - 0.5 - top;
      heights[row * size + column] =
        (pixel(left, top) * (1 - fx) + pixel(left + 1, top) * fx) * (1 - fy) +
        (pixel(left, top + 1) * (1 - fx) + pixel(left + 1, top + 1) * fx) * fy;
    }
  }
  return heights;
}

/** Heights made ready to stand a city on. */
export function levelGround(absolute: Float32Array, note: string): MeasuredGround {
  const half = GROUND_EXTENT / 2;
  const size = GROUND_EXTENT / GROUND_SAMPLE + 1;
  let lowest = Infinity;
  let highest = -Infinity;
  let sum = 0;
  let counted = 0;
  absolute.forEach((h, i) => {
    lowest = Math.min(lowest, h);
    highest = Math.max(highest, h);
    const x = (i % size) * GROUND_SAMPLE - half;
    const z = Math.floor(i / size) * GROUND_SAMPLE - half;
    if (Math.hypot(x, z) < 600) { sum += h; counted++; }
  });

  /*
    Bring the ground to the viewer's datum. The scene is built around y = 0 and
    Pune is 558 m up: drawn at height above sea level, the city stood a third of
    a mile over a camera looking at the underside of the ground. The mean is
    taken where the city goes, so a mountain at the edge does not sink it.
  */
  const datum = sum / counted;
  return {
    field: { extentM: half, size, spacingM: GROUND_SAMPLE, heights: absolute.map(h => h - datum) },
    relief: highest - lowest,
    datum,
    note
  };
}
