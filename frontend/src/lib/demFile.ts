import { fromBlob } from 'geotiff';
import { GROUND_SAMPLE, GROUND_SEGMENTS } from '../utils/terrain';
import type { DemPatch } from './demGround';
import { nodeSite, Site } from './terrainTiles';

/**
 * Ground from an elevation file of the user's own: a drone survey, or a state
 * or commercial elevation model, far finer than the free data.
 *
 * Only GeoTIFF, which is what survey software and GIS programs all write.
 */

const NODES = GROUND_SEGMENTS + 1;
/** Most pixels read at once: 400 MB of heights, about what a browser tab stands. */
const MAX_PIXELS = 100_000_000;
/** Streets and buildings go within this distance of the middle, metres. */
const CITY_RADIUS = 600;

const RESAVE = 'Save it again as WGS 84 (EPSG:4326) or WGS 84 / UTM, for example with QGIS.';

/** WGS 84 to UTM, metres east and north (Snyder 1987, equations 8-9 and 8-10). */
export function toUtm({ lat, lng }: Site, zone: number, south: boolean): [number, number] {
  const [a, f, k0] = [6378137, 1 / 298.257223563, 0.9996];
  const e2 = f * (2 - f);
  const ep2 = e2 / (1 - e2);
  const p = (lat * Math.PI) / 180;
  const [sin, cos, tan] = [Math.sin(p), Math.cos(p), Math.tan(p)];
  const n = a / Math.sqrt(1 - e2 * sin * sin);
  const t = tan * tan;
  const c = ep2 * cos * cos;
  const A = ((lng - (zone * 6 - 183)) * Math.PI * cos) / 180;
  const m = a * (
    (1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256) * p
    - ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * p)
    + ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * p)
    - ((35 * e2 ** 3) / 3072) * Math.sin(6 * p)
  );
  return [
    500_000 + k0 * n * (A + ((1 - t + c) * A ** 3) / 6 + ((5 - 18 * t + t * t + 72 * c - 58 * ep2) * A ** 5) / 120),
    (south ? 10_000_000 : 0) + k0 * (m + n * tan * (A ** 2 / 2 + ((5 - t + 9 * c + 4 * c * c) * A ** 4) / 24
      + ((61 - 58 * t + t * t + 600 * c - 330 * ep2) * A ** 6) / 720))
  ];
}

/**
 * How to find a place in a file's own coordinates, by EPSG code. Null for one
 * not known here. The ETRS89 and NAD83 codes are within two metres of WGS 84.
 */
function projectionFor(code: number): ((site: Site) => [number, number]) | null {
  if ([4326, 4979, 4258, 4269].includes(code)) return ({ lat, lng }) => [lng, lat];
  if (code === 3857) {
    return ({ lat, lng }) => [
      (lng * Math.PI * 6378137) / 180, 6378137 * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))
    ];
  }
  const zone = code % 100;
  const family = code - zone;
  const south = family === 32700;
  const known = (family === 32600 || south) ? zone >= 1 && zone <= 60
    : family === 25800 ? zone >= 28 && zone <= 38
    : family === 26900 && zone >= 1 && zone <= 23;
  return known ? site => toUtm(site, zone, south) : null;
}

/** Read the ground around a site from a file. Rejects in words for the person who picked it. */
export async function readDem(file: Blob, name: string, site: Site): Promise<DemPatch> {
  const image = await fromBlob(file).then(tiff => tiff.getImage()).catch(() => {
    throw new Error('That is not a GeoTIFF file.');
  });

  if (image.getSamplesPerPixel() > 2 || image.getBitsPerSample() <= 8) {
    throw new Error('That file is a picture, not heights. Pick the elevation model (DTM or DEM).');
  }

  const tags = image.fileDirectory;
  const keys = image.getGeoKeys() as Record<string, unknown> | null;
  const scale = tags.getValue('ModelPixelScale');
  const tie = tags.getValue('ModelTiepoint');
  const matrix = tags.getValue('ModelTransformation');
  const code = Number(keys?.ProjectedCSTypeGeoKey ?? keys?.GeographicTypeGeoKey ?? 0);
  const unit = Number(keys?.ProjLinearUnitsGeoKey ?? 9001);
  const project = unit === 9001 ? projectionFor(code) : null;
  if (!keys || !(matrix || (scale && tie))) throw new Error(`That file does not say where on Earth it is. ${RESAVE}`);
  if (!project) throw new Error(`That file uses a map projection this planner does not know. ${RESAVE}`);
  if (matrix && !scale && (matrix[1] || matrix[4])) throw new Error(`That file is turned on its map. ${RESAVE}`);

  const [stepX, stepY] = scale ? [scale[0], -scale[1]] : [matrix![0], matrix![5]];
  const [left, top] = scale ? [tie![3] - tie![0] * stepX, tie![4] - tie![1] * stepY] : [matrix![3], matrix![7]];
  // Heights belong to the middle of a pixel, unless the file says to its corner.
  const middle = Number(keys.GTRasterTypeGeoKey) === 2 ? 0 : 0.5;

  // Where every corner of the drawn ground falls in the file, in pixels.
  const [width, height] = [image.getWidth(), image.getHeight()];
  const [px, py] = [new Float64Array(NODES * NODES), new Float64Array(NODES * NODES)];
  for (let i = 0; i < px.length; i++) {
    const [x, y] = project(nodeSite(site, i % NODES, Math.floor(i / NODES)));
    px[i] = (x - left) / stepX - middle;
    py[i] = (y - top) / stepY - middle;
  }
  const centre = (px.length - 1) / 2;
  const pixels = Math.hypot(px[centre + 1] - px[centre], py[centre + 1] - py[centre]);
  // Fine detail is averaged over the ground a corner stands for, not picked
  // out of it: one pixel of a 10 cm survey may be a kerb or a parked car.
  const reach = pixels / 2;

  const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (let i = 0; i < px.length; i++) {
    box.x0 = Math.min(box.x0, px[i]); box.x1 = Math.max(box.x1, px[i]);
    box.y0 = Math.min(box.y0, py[i]); box.y1 = Math.max(box.y1, py[i]);
  }
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
  const window = [
    clamp(Math.floor(box.x0 - reach) - 1, width), clamp(Math.floor(box.y0 - reach) - 1, height),
    clamp(Math.ceil(box.x1 + reach) + 2, width), clamp(Math.ceil(box.y1 + reach) + 2, height)
  ];
  const [across, down] = [window[2] - window[0], window[3] - window[1]];
  const elsewhere = `That file does not cover this project's site (${site.lat.toFixed(4)}, ${site.lng.toFixed(4)}).`;
  if (across <= 0 || down <= 0) throw new Error(elsewhere);
  // A file is unpacked a tile at a time, and some are one tile from edge to edge.
  if (across * down > MAX_PIXELS || image.getTileWidth() * image.getTileHeight() > MAX_PIXELS) {
    throw new Error('That file is too detailed to open here. Save a copy at 0.5 m or coarser.');
  }

  let raster: ArrayLike<number>;
  try {
    raster = await image.readRasters({ window, samples: [0], interleave: true });
  } catch {
    throw new Error('That file is damaged, or packed in a way this planner cannot read.');
  }

  const empty = image.getGDALNoData();
  // International and US survey feet; anything else is taken as metres.
  const metres = [9002, 9003].includes(Number(keys.VerticalUnitsGeoKey)) ? 0.3048 : 1;
  /** NaN outside the file, where it is marked empty, and at heights nowhere on land has. */
  const at = (x: number, y: number) => {
    const [i, j] = [x - window[0], y - window[1]];
    if (i < 0 || j < 0 || i >= across || j >= down) return NaN;
    const v = raster[j * across + i];
    const h = v * metres;
    return v === empty || h < -500 || h > 9000 ? NaN : h;
  };

  const heights = new Float32Array(px.length);
  let covered = 0;
  let inCity = 0;
  for (let i = 0; i < heights.length; i++) {
    heights[i] = reach > 1 ? average(at, px[i], py[i], reach) : blend(at, px[i], py[i]);
    if (Number.isNaN(heights[i])) continue;
    covered++;
    const [column, row] = [i % NODES, Math.floor(i / NODES)];
    if (Math.hypot(column - GROUND_SEGMENTS / 2, row - GROUND_SEGMENTS / 2) * GROUND_SAMPLE < CITY_RADIUS) inCity++;
  }
  if (inCity === 0) throw new Error(elsewhere);

  return { name, site, sample: GROUND_SAMPLE, heights, spacing: GROUND_SAMPLE / pixels, cover: covered / heights.length };
}

type Reader = (x: number, y: number) => number;

function average(at: Reader, x: number, y: number, reach: number): number {
  let sum = 0;
  let count = 0;
  for (let j = Math.ceil(y - reach); j <= y + reach; j++) {
    for (let i = Math.ceil(x - reach); i <= x + reach; i++) {
      const h = at(i, j);
      if (!Number.isNaN(h)) { sum += h; count++; }
    }
  }
  return sum / count;
}

function blend(at: Reader, x: number, y: number): number {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [fx, fy] = [x - i, y - j];
  // A pixel with no weight must not make the answer NaN at the file's edge.
  const mix = (a: number, b: number, t: number) => (t < 1e-6 ? a : t > 1 - 1e-6 ? b : a * (1 - t) + b * t);
  return mix(mix(at(i, j), at(i + 1, j), fx), mix(at(i, j + 1), at(i + 1, j + 1), fx), fy);
}
