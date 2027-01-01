import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { GROUND_SAMPLE } from '../utils/terrain';
import type { WaterShape } from '../utils/water';

/**
 * Real rivers and lakes, from OpenFreeMap.
 *
 * OpenFreeMap serves the whole of OpenStreetMap as vector tiles with no key, no
 * registration and no request limit, and allows cross-origin requests - so this
 * works from the browser, in the hosted demo as well as beside the local
 * server. Its tiles follow the OpenMapTiles schema, where standing water and
 * wide rivers are polygons in `water` and narrow channels are centre-lines in
 * `waterway`.
 */
const TILEJSON = 'https://tiles.openfreemap.org/planet';
/** The deepest zoom OpenMapTiles data is cut to; shapes are complete here. */
const ZOOM = 14;

/** Long enough for a slow phone, short enough that nobody thinks it has hung. */
const TIMEOUT_MS = 20_000;

/** Credit required wherever the data is shown. */
export const WATER_CREDIT = 'OpenFreeMap © OpenMapTiles, data from OpenStreetMap';

/**
 * Channel widths where the map gives only a centre-line, in metres. Streams and
 * drains are left out: the ground has a point every ten metres, so anything
 * narrower than about sixteen comes out as a row of disconnected puddles. On a
 * ward's coarser ground that goes for canals too, and rivers are widened to show.
 */
const CHANNEL: Record<string, number> = { river: 24, canal: 16 };

/** Ponds smaller than this are lost between the ground's points. Square metres. */
const SMALLEST_POND = 700;

function area(ring: Array<[number, number]>): number {
  let twice = 0;
  ring.forEach(([x, z], i) => {
    const [nx, nz] = ring[(i + 1) % ring.length];
    twice += x * nz - nx * z;
  });
  return Math.abs(twice) / 2;
}

const METRES_PER_DEGREE = 111_320;

export interface TileSource { x: number; y: number; data: ArrayBuffer }

/** Tiles covering `half` metres either side of a site. */
export function tilesAround(lat: number, lng: number, half: number): Array<{ x: number; y: number }> {
  const scale = 2 ** ZOOM;
  const column = (l: number) => Math.floor(((l + 180) / 360) * scale);
  const row = (l: number) => {
    const s = Math.sin((l * Math.PI) / 180);
    return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale);
  };
  const dLat = half / METRES_PER_DEGREE;
  const dLng = dLat / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  const tiles: Array<{ x: number; y: number }> = [];
  for (let x = column(lng - dLng); x <= column(lng + dLng); x++) {
    // Columns run on past the date line; whoever fetches them goes round it.
    for (let y = Math.max(0, row(lat + dLat)); y <= Math.min(scale - 1, row(lat - dLat)); y++) tiles.push({ x, y });
  }
  return tiles;
}

/** Water in a set of tiles, in the site's local metres: x east, z south. */
export function decodeWater(tiles: TileSource[], lat: number, lng: number): WaterShape[] {
  const scale = 2 ** ZOOM;
  const perLng = METRES_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
  const shapes: WaterShape[] = [];

  for (const { x, y, data } of tiles) {
    const tile = new VectorTile(new Pbf(data));
    const local = (extent: number) => (p: { x: number; y: number }): [number, number] => {
      const pointLng = ((x + p.x / extent) / scale) * 360 - 180;
      const mercator = Math.PI * (1 - (2 * (y + p.y / extent)) / scale);
      const pointLat = (Math.atan(Math.sinh(mercator)) * 180) / Math.PI;
      return [(pointLng - lng) * perLng, -(pointLat - lat) * METRES_PER_DEGREE];
    };

    const water = tile.layers.water;
    for (let i = 0; water && i < water.length; i++) {
      const feature = water.feature(i);
      if (feature.type !== 3 || feature.properties.brunnel === 'tunnel') continue;
      const rings = feature.loadGeometry().map(ring => ring.map(local(feature.extent)));
      if (rings.length > 0 && area(rings[0]) >= SMALLEST_POND) shapes.push({ kind: 'area', rings });
    }

    const waterway = tile.layers.waterway;
    for (let i = 0; waterway && i < waterway.length; i++) {
      const feature = waterway.feature(i);
      const kind = String(feature.properties.class);
      const least = GROUND_SAMPLE * 1.6;
      const width = kind === 'river' ? Math.max(CHANNEL.river, least) : CHANNEL[kind] >= least ? CHANNEL[kind] : 0;
      if (feature.type !== 2 || !width || feature.properties.brunnel === 'tunnel') continue;
      for (const line of feature.loadGeometry()) {
        shapes.push({ kind: 'line', points: line.map(local(feature.extent)), width });
      }
    }
  }
  return shapes;
}

/** Fetch the water around a site. Rejects if the map cannot be reached. */
export async function fetchWater(lat: number, lng: number, half: number): Promise<WaterShape[]> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const across = 2 ** ZOOM;
  const json = await fetch(TILEJSON, { signal }).then(ok).then(r => r.json()) as { tiles: string[] };
  const tiles = await Promise.all(tilesAround(lat, lng, half).map(async ({ x, y }) => {
    const url = json.tiles[0].replace('{z}', `${ZOOM}`).replace('{x}', `${((x % across) + across) % across}`).replace('{y}', `${y}`);
    return { x, y, data: await fetch(url, { signal }).then(ok).then(r => r.arrayBuffer()) };
  }));
  return decodeWater(tiles, lat, lng);
}

function ok(response: Response): Response {
  if (!response.ok) throw new Error(`map tiles answered ${response.status}`);
  return response;
}
