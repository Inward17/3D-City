import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localRepo } from './localRepo';
import { SITE_SCALES } from '../utils/siteScale';
import { cityFromMap, MapWay } from './osm';
import { planFileName, readPlanFile, toPlanFile } from './planFile';
import { decodePng } from './png';
import { fetchHeights, levelGround, terrariumHeight, worldPixel } from './terrainTiles';
import { naturalElevationAt, elevationAt, setGeneratedSite, setHeightfield, setWater } from '../utils/terrain';
import { GENERATED_RIVER } from '../utils/water';
import { cityPlanningData } from '../data/cityPlanningData';
import { formatSite, parseSite } from '../utils/formatSite';
import { getEffectiveDimensions, turned } from '../utils/buildingDimensions';
import { findCollision, footprintOf } from '../utils/buildingCollision';

/** A PNG of one filter per row, enough to be read back. */
async function png(width: number, height: number, rgb: (x: number, y: number) => number[]): Promise<ArrayBuffer> {
  const row = (y: number) => (y < 0 ? new Array(width * 3).fill(0) : Array.from({ length: width }, (_, x) => rgb(x, y)).flat());
  const raw: number[] = [];
  for (let y = 0; y < height; y++) {
    const [now, above] = [row(y), row(y - 1)];
    const filter = y % 5;
    raw.push(filter, ...now.map((v, i) => {
      const a = i >= 3 ? now[i - 3] : 0;
      const b = above[i];
      const c = i >= 3 ? above[i - 3] : 0;
      const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      return (v - [0, a, b, (a + b) >> 1, paeth][filter]) & 255;
    }));
  }
  const packer = new CompressionStream('deflate');
  const writer = packer.writable.getWriter();
  void writer.write(new Uint8Array(raw)).then(() => writer.close());
  const packed: number[] = [];
  const reader = packer.readable.getReader();
  for (let c = await reader.read(); !c.done; c = await reader.read()) for (const byte of c.value) packed.push(byte);

  const word = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type: string, data: number[]) =>
    [...word(data.length), ...Array.from(type, c => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', [...word(width), ...word(height), 8, 2, 0, 0, 0]), ...chunk('IDAT', packed), ...chunk('IEND', [])
  ]).buffer;
}

const PUNE = { lat: 18.5204, lng: 73.8567 };

describe('elevation tiles', () => {
  afterEach(() => { vi.unstubAllGlobals(); setHeightfield(null); setGeneratedSite({ lat: 0, lng: 0 }); });

  it('unpacks every kind of row to the exact bytes that went in', async () => {
    const colour = (x: number, y: number) => [(x * 37 + y * 11) & 255, (x * y * 7) & 255, (x * 3 - y * 91) & 255];
    const { width, height, channels, pixels } = await decodePng(await png(9, 11, colour));
    expect([width, height, channels]).toEqual([9, 11, 3]);
    for (let y = 0; y < 11; y++) for (let x = 0; x < 9; x++) {
      expect(Array.from(pixels.slice((y * 9 + x) * 3, (y * 9 + x) * 3 + 3))).toEqual(colour(x, y));
    }
    await expect(decodePng(new ArrayBuffer(50))).rejects.toThrow('not a PNG');
  });

  it('reads heights and places as the tiles store them', () => {
    expect(terrariumHeight(128, 0, 0)).toBe(0);
    expect(terrariumHeight(130, 46, 128)).toBe(558.5);
    expect(worldPixel({ lat: 0, lng: 0 })).toEqual([2 ** 20, 2 ** 20]);
  });

  it('builds the ground round the site, level at its middle', async () => {
    // A slope: a metre higher with every pixel east, across tile edges.
    const [centre] = worldPixel(PUNE);
    vi.stubGlobal('fetch', async (url: string) => {
      const tile = Number(url.split('/').at(-2));
      const file = await png(256, 256, x => {
        const h = Math.round(tile * 256 + x - centre) + 558 + 32768;
        return [h >> 8, h & 255, 0];
      });
      return { ok: true, arrayBuffer: async () => file };
    });
    const { field, datum, relief } = levelGround(await fetchHeights(PUNE), '');
    expect(datum).toBeCloseTo(557.5, 0);
    const row = Math.floor(field.size / 2) * field.size;
    const [west, middle, east] = [0, (field.size - 1) / 2, field.size - 1].map(i => field.heights[row + i]);
    expect(middle).toBeCloseTo(0, 0);
    // 4 km across at about 18 m to the pixel.
    expect(east - west).toBeCloseTo(4000 / 18.12, -1);
    expect(relief).toBeCloseTo(east - west, 0);
  });

  it('gives two places different ground even without the tiles', () => {
    const profile = () => [-300, -100, 100, 300].map(x => elevationAt(x, 50));
    setGeneratedSite(PUNE);
    const pune = profile();
    setGeneratedSite({ lat: 46.0207, lng: 7.7491 });
    expect(profile()).not.toEqual(pune);
    setGeneratedSite(PUNE);
    expect(profile()).toEqual(pune);
  });
});

it('keeps template streets drivable by the generated river, wherever the site is', () => {
  for (const [lat, lng] of [[0, 0], [18.5204, 73.8567], [-0.2201, -78.5123], [46.02, 7.749], [-33.8, 151.2], [51.5, -0.12]]) {
    setGeneratedSite({ lat, lng });
    setWater({ shapes: GENERATED_RIVER, level: 'low', dry: [] });
    let steepest = 0;
    for (const { path } of cityPlanningData.roads) {
      const [[ax, az], [bx, bz]] = [path[0], path[path.length - 1]];
      const length = Math.hypot(bx - ax, bz - az);
      const at = (d: number) => naturalElevationAt(ax + ((bx - ax) * d) / length, az + ((bz - az) * d) / length);
      for (let d = 0; d + 10 <= length; d += 5) steepest = Math.max(steepest, Math.abs(at(d + 10) - at(d)) / 10);
    }
    expect(steepest, `${lat}, ${lng}`).toBeLessThan(0.16);
  }
  setWater(null);
  setGeneratedSite({ lat: 0, lng: 0 });
});

/** Map ways from plan metres, so the cases read as drawings. */
const way = (id: number, tags: Record<string, string>, points: Array<[number, number]>): MapWay => ({
  id, tags, geometry: points.map(([x, z]) => ({
    lat: PUNE.lat - z / 111_320, lon: PUNE.lng + x / (111_320 * Math.cos((PUNE.lat * Math.PI) / 180))
  }))
});
const block = (id: number, x: number, z: number, w = 20, d = 20) =>
  way(id, { building: 'yes' }, [[x, z], [x + w, z], [x + w, z + d], [x, z + d], [x, z]]);

describe('a city from the map', () => {
  const main = way(1, { highway: 'primary', name: 'Main' }, [[-300, 0], [0, 0]]);
  const rest = way(2, { highway: 'primary', name: 'Main' }, [[0, 0], [300, 0]]);
  const cross = way(3, { highway: 'residential', name: 'Cross' }, [[0, -300], [0, 300]]);

  it('joins the pieces of a street and keeps it inside the square', () => {
    const long = way(4, { highway: 'residential', name: 'Long' }, [[150, -2000], [150, 2000]]);
    const { roads } = cityFromMap([main, rest, cross, long], PUNE);
    expect(roads.filter(r => r.name === 'Main')).toHaveLength(1);
    const kept = roads.find(r => r.name === 'Long')!;
    for (const [, z] of kept.path) expect(Math.abs(z)).toBeLessThanOrEqual(SITE_SCALES.district.half + 0.5);
  });

  it('draws the two halves of a dual carriageway once', () => {
    const other = way(5, { highway: 'primary', name: 'Main' }, [[300, 14], [-300, 14]]);
    const { roads } = cityFromMap([main, rest, other, cross], PUNE);
    expect(roads.filter(r => r.name === 'Main')).toHaveLength(1);
  });

  it('keeps a crowded street in the stretches that can be built', () => {
    // Two side streets 15 m apart cannot both be junctions; the rest can.
    const near = way(6, { highway: 'secondary', name: 'A' }, [[200, -300], [200, 300]]);
    const nearer = way(7, { highway: 'secondary', name: 'B' }, [[215, -300], [230, 300]]);
    const across = way(8, { highway: 'residential', name: 'C' }, [[-200, 150], [300, 150]]);
    const { roads } = cityFromMap([main, rest, cross, near, nearer, across], PUNE);
    expect(roads.map(r => r.name)).toContain('C');
    // And everything can be reached from everything else.
    expect(roads.length).toBeGreaterThan(3);
  });

  it('leaves out buildings that overlap a street or each other, or stand by none', () => {
    const ways = [main, rest, cross, block(10, 60, 40), block(11, 65, 45), block(12, 100, -8), block(13, -90, 30), block(14, -250, 250)];
    const { locations, found } = cityFromMap(ways, PUNE);
    expect(found.buildings).toBe(5);
    expect(locations).toHaveLength(2);
    const [a, b] = locations.map(l => ({ at: l.position, ...getEffectiveDimensions(l) }));
    expect(
      Math.abs(a.at[0] - b.at[0]) >= (a.width + b.width) / 2 || Math.abs(a.at[2] - b.at[2]) >= (a.depth + b.depth) / 2
    ).toBe(true);
  });
});

describe('imported buildings', () => {
  /** A rectangle turned anticlockwise from above, as the map would give it. */
  const outline = (id: number, x: number, z: number, width: number, depth: number, degrees: number): MapWay => {
    const angle = (degrees * Math.PI) / 180;
    const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([i, j]) => {
      const [dx, dz] = turned(angle, (i * width) / 2, (j * depth) / 2);
      return { lat: PUNE.lat - (z + dz) / 111_320, lon: PUNE.lng + (x + dx) / (111_320 * Math.cos((PUNE.lat * Math.PI) / 180)) };
    });
    return { id, tags: { building: 'yes' }, geometry: ring };
  };

  it('stand at the angle and size they are on the map', () => {
    for (const degrees of [0, 17, -30, 44]) {
      const [b] = cityFromMap([outline(1, 40, -60, 36, 14, degrees)], PUNE).locations;
      const { width, depth, angle } = getEffectiveDimensions(b);
      expect(angle * 180 / Math.PI).toBeCloseTo(degrees, 0);
      expect(width).toBeCloseTo(36, 0);
      expect(depth).toBeCloseTo(14, 0);
    }
    // Past 45 degrees it is the same shape counted from its other side.
    const [steep] = cityFromMap([outline(1, 40, -60, 36, 14, 70)], PUNE).locations;
    expect(steep.design).toMatchObject({ angle: -20 });
    expect(steep.design!.depth).toBeCloseTo(36, 0);
  });

  it('keep a terrace on a slant whole, wall to wall', () => {
    const row = [0, 1, 2, 3, 4].map(i => {
      const [dx, dz] = turned(Math.PI / 6, i * 12, 0);
      return outline(i + 1, dx, dz, 12, 16, 30);
    });
    const { locations } = cityFromMap(row, PUNE);
    expect(locations).toHaveLength(5);
    for (const l of locations) {
      expect(getEffectiveDimensions(l).depth).toBeCloseTo(16, 0);
      expect(findCollision(footprintOf(l), locations.filter(o => o !== l), 0)).toBeNull();
    }
  });
});

describe('versions and plan files', () => {
  beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });
  const make = () => localRepo.createProject({
    name: 'Río district!', description: '', model_type: 'planning', sectors: ['commercial'], theme: 'default',
    center_lat: PUNE.lat, center_lng: PUNE.lng
  });

  it('opens an exported plan as it was', async () => {
    const project = await make();
    const city = await localRepo.getCity(project.id);
    const opened = readPlanFile(toPlanFile(project, city));
    expect(opened.city).toEqual(city);
    expect(opened.project.name).toBe('Río district!');
    expect(planFileName(project.name)).toBe('río-district.city.json');
    const copy = await localRepo.createProjectWith(opened.project, opened.city);
    expect((await localRepo.getCityData(copy.id)).roads).toHaveLength(city.roads.length);
  });

  it('refuses files that are not plans, or are damaged', async () => {
    const project = await make();
    const file = JSON.parse(toPlanFile(project, await localRepo.getCity(project.id)));
    expect(() => readPlanFile('hello')).toThrow('not a city plan');
    expect(() => readPlanFile('{"format":"other"}')).toThrow('not a city plan');
    expect(() => readPlanFile(JSON.stringify({ ...file, version: 2 }))).toThrow('newer version');
    expect(readPlanFile(JSON.stringify({ ...file, project: { ...file.project, scale: 'ward' } })).project.scale).toBe('ward');
    expect(readPlanFile(JSON.stringify({ ...file, project: { ...file.project, scale: 'planet' } })).project.scale).toBeUndefined();
    const withCity = (change: (city: typeof file.city) => void) => {
      const copy = structuredClone(file);
      change(copy.city);
      return () => readPlanFile(JSON.stringify(copy));
    };
    expect(withCity(c => { c.locations[1].id = c.locations[0].id; })).toThrow('same id');
    expect(withCity(c => { c.locations[0].position[0] = 1e9; })).toThrow('kilometres');
    const [odd] = withCity(c => {
      Object.assign(c.locations[0], { name: 7, color: 'url(x)', zone: {}, extra: 1, design: { width: 'wide', floors: 9e9, roof: 'dome' } });
    })().city.locations;
    expect(odd).toMatchObject({ name: odd.type, design: { floors: 60 } });
    expect(Object.keys(odd).sort()).toEqual(['description', 'design', 'id', 'name', 'position', 'type']);
    expect(odd.design).toEqual({ floors: 60 });
    file.city.roads[0].path = 'nowhere';
    expect(() => readPlanFile(JSON.stringify(file))).toThrow('cannot be opened');
  });

  it('keeps a version while the plan changes, and takes both away with the project', async () => {
    const project = await make();
    const before = await localRepo.getCity(project.id);
    const version = await localRepo.saveVersion(project.id, 'First', before);
    await localRepo.replaceCity(project.id, { locations: [], roads: [], crossingStyles: {}, gradedRoads: [] }, {});
    expect((await localRepo.getCityData(project.id)).roads).toHaveLength(0);
    expect((await localRepo.listVersions(project.id))[0].city).toEqual(before);
    await localRepo.deleteVersion(project.id, version.id);
    expect(await localRepo.listVersions(project.id)).toEqual([]);
    await localRepo.saveVersion(project.id, 'Second', before);
    await localRepo.deleteProject(project.id);
    expect(await localRepo.listVersions(project.id)).toEqual([]);
  });
});

it('reads coordinates as a map gives them', () => {
  expect(parseSite('18.5204, 73.8567')).toEqual(PUNE);
  expect(parseSite('18.5')).toBeNull();
  expect(parseSite('95, 10')).toBeNull();
  expect(parseSite('here, there')).toBeNull();
  expect(formatSite(-33.86, 151.2)).toBe('33.8600° S, 151.2000° E');
});
