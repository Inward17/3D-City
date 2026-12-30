import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as THREE from 'three';
import { buildRoadNetwork, RoadNetwork, roadGaps } from './roadNetwork';
import { bridgeSpans, roundaboutRadii, CrossingStyle } from './roadCrossings';
import {
  createRoadRibbon, createCentreLine, createSideRibbon, createEmbankment, createTerrainDisc,
  crossingOverlapRadius, parkOuterRadius, PARK_PATH_WIDTH, subdivide
} from './roadGeometry';
import { elevationAt, setHeightfield } from './terrain';
import { corridorSection, levelAtNearest, KERB_HEIGHT } from './corridor';
import { createJunctionMarkings, createJunctionKerbs } from './junctionMarkings';
import { ROAD_MARKING_Y, ROAD_SURFACE_Y } from './scale';
import { junctionArms } from './junctionArms';
import { GROUND_LAYER } from './groundLayers';
import { cityPlanningData } from '../data/cityPlanningData';
import { roundCorners, splitStreet } from './editStreet';
import { PlanPoint, streetLength } from './streets';
import type { Road } from '../types/city';

/**
 * Every surface laid on the ground, checked against every other.
 *
 * The scene draws a dozen kinds of geometry within centimetres of the terrain.
 * Where two overlap in plan, one of two things goes wrong: the one that should
 * be on top lies physically lower (the wrong surface shows, up close, at any
 * depth precision), or two meshes of the same layer lie on the same plane
 * (nothing can decide between them and they flicker). Differences smaller than
 * the depth buffer resolves are fine between *different* layers - the layer
 * bias in groundLayers.ts settles those - so only these two are failures.
 *
 * Measured by rasterising every triangle onto a 1 m grid and comparing heights
 * per cell, on rough measured-style ground: the short wavelengths are what make
 * the drawn mesh and the heightfield disagree, which is the failure that put
 * grass through tarmac on the real Pune site.
 */

/** Rough ground with short wavelengths, sampled every 6 m like the real data. */
function roughGround() {
  const extentM = 800;
  const spacingM = 6;
  const size = Math.round((2 * extentM) / spacingM) + 1;
  const heights = new Float32Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const x = -extentM + c * spacingM;
      const z = -extentM + r * spacingM;
      heights[r * size + c] =
        12 * Math.sin(x / 170) * Math.cos(z / 230) +
        2.5 * Math.sin((x + z) / 37) +
        1.1 * Math.sin(x / 13.7) * Math.cos(z / 11.3);
    }
  }
  return { extentM, size, spacingM, heights };
}

type Tag = 'terrain' | 'lawn' | 'lawnPath' | 'bank' | 'footway' | 'road' | 'centreLine'
  | 'junctionSurface' | 'junctionKerb' | 'junctionPaint';

const PRIORITY: Record<Tag, number> = {
  terrain: 0,
  lawn: GROUND_LAYER.lawn,
  lawnPath: GROUND_LAYER.lawnPath,
  bank: GROUND_LAYER.bank,
  footway: GROUND_LAYER.footway,
  road: GROUND_LAYER.road,
  centreLine: GROUND_LAYER.centreLine,
  junctionSurface: GROUND_LAYER.junctionSurface,
  junctionKerb: GROUND_LAYER.junctionKerb,
  junctionPaint: GROUND_LAYER.junctionPaint
};

/** Lifts the scene applies to lawns, matching Buildings.tsx. */
const LAWN_LIFT = 0.02;
const PATH_LIFT = 0.035;

/** Allowed physical inversion before a surface counts as drawn on the wrong side. */
const WRONG_ORDER = 0.01;
/** Same-layer surfaces this close count as coplanar: 600 m depth resolution. */
const COPLANAR = 0.021;
/** Height above which a road surface is a deck over what lies below. */
const DECK_CLEARANCE = 2;

type Sample = { tag: Tag; y: number; mesh: number };

function rasterise(cells: Map<string, Sample[]>, tag: Tag, mesh: number, geo: THREE.BufferGeometry | null, offset = new THREE.Vector3()) {
  if (!geo) return;
  const p = geo.attributes.position;
  const ix = geo.index;
  const n = ix ? ix.count : p.count;
  for (let k = 0; k < n; k += 3) {
    const v = [0, 1, 2].map(o => {
      const i = ix ? ix.getX(k + o) : k + o;
      return [p.getX(i) + offset.x, p.getY(i) + offset.y, p.getZ(i) + offset.z];
    });
    const [[x1, y1, z1], [x2, y2, z2], [x3, y3, z3]] = v;
    const det = (z2 - z3) * (x1 - x3) + (x3 - x2) * (z1 - z3);
    if (Math.abs(det) < 1e-9) continue;
    for (let cx = Math.floor(Math.min(x1, x2, x3)); cx <= Math.ceil(Math.max(x1, x2, x3)); cx++) {
      for (let cz = Math.floor(Math.min(z1, z2, z3)); cz <= Math.ceil(Math.max(z1, z2, z3)); cz++) {
        const x = cx + 0.5;
        const z = cz + 0.5;
        const l1 = ((z2 - z3) * (x - x3) + (x3 - x2) * (z - z3)) / det;
        const l2 = ((z3 - z1) * (x - x3) + (x1 - x3) * (z - z3)) / det;
        const l3 = 1 - l1 - l2;
        // Strictly inside: a cell centre exactly on a shared edge belongs to neither.
        if (l1 <= 1e-6 || l2 <= 1e-6 || l3 <= 1e-6) continue;
        const y = l1 * y1 + l2 * y2 + l3 * y3;
        const key = `${cx},${cz}`;
        let list = cells.get(key);
        if (!list) cells.set(key, (list = []));
        const existing = list.find(s => s.mesh === mesh);
        if (existing) existing.y = Math.max(existing.y, y);
        else list.push({ tag, y, mesh });
      }
    }
  }
}

/** Build the scene's ground geometry exactly as the layers do. */
function sceneGround(net: RoadNetwork) {
  const cells = new Map<string, Sample[]>();
  let mesh = 0;
  const byId = new Map(net.roads.map(e => [e.road.id, e]));
  const gapsOf = roadGaps(net, cityPlanningData.locations);


  for (const e of net.roads) {
    const s = corridorSection(e.road.type);
    const { sides: junctions, banks, carriageway, raised, toeLimit } = gapsOf.get(e.road.id)!;
    const spans = bridgeSpans(e.path, e.bridges).map(span => [span.from, span.to] as [number, number]);
    rasterise(cells, 'road', mesh++, createRoadRibbon(e.path, s.carriagewayWidth, null, carriageway, raised));
    if (e.road.type !== 'residential') {
      rasterise(cells, 'centreLine', mesh++, createCentreLine(e.path, ROAD_MARKING_Y - ROAD_SURFACE_Y, undefined, undefined, undefined, junctions));
    }
    for (const side of [1, -1] as const) {
      rasterise(cells, 'footway', mesh++, createSideRibbon(e.path, s.kerb * side, s.edge * side, s.kerbHeight, junctions));
      rasterise(cells, 'bank', mesh++, createEmbankment(e.path, s.edge * side, s.batter, [...spans, ...banks], toeLimit));
    }
  }

  // Only parks have lawns; see Buildings.tsx.
  const parks = cityPlanningData.locations.filter(l => l.type === 'Park');
  for (const l of parks) {
    const [x, , z] = l.position;
    const level = elevationAt(x, z);
    const outer = parkOuterRadius(l, parks);
    const lawn = outer - PARK_PATH_WIDTH;
    rasterise(cells, 'lawn', mesh++, createTerrainDisc(x, z, 0, lawn, level), new THREE.Vector3(x, level + LAWN_LIFT, z));
    rasterise(cells, 'lawnPath', mesh++, createTerrainDisc(x, z, lawn, outer, level), new THREE.Vector3(x, level + PATH_LIFT, z));
  }

  for (const c of net.crossings) {
    if (c.style !== 'signals' && c.style !== 'roundabout') continue;
    const ids = [c.primaryId, c.secondaryId];
    const arms = ids.map(id => byId.get(id)?.path).filter((p): p is THREE.Vector3[] => !!p);
    const type = (id: string) => byId.get(id)?.road.type ?? 'secondary';
    const half = Math.max(...ids.map(id => corridorSection(type(id)).edge));
    const base = levelAtNearest(arms, c.point.x, c.point.y);
    const drape = (source: THREE.BufferGeometry | null, lift: number) => {
      if (!source) return null;
      const geo = subdivide(source, 1.5);
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        pos.setY(i, levelAtNearest(arms, c.point.x + pos.getX(i), c.point.y + pos.getZ(i)) - base + lift);
      }
      return geo;
    };
    if (c.style === 'roundabout') {
      // As Junctions.tsx draws one: circulating carriageway, kerb round the island.
      const { outer, island } = roundaboutRadii(c);
      const at = new THREE.Vector3(c.point.x, base, c.point.y);
      rasterise(cells, 'junctionSurface', mesh++, drape(createTerrainDisc(c.point.x, c.point.y, island, outer, base), 0.06), at);
      rasterise(cells, 'junctionKerb', mesh++, drape(createTerrainDisc(c.point.x, c.point.y, island - 0.6, island, base), 0.08), at);
      continue;
    }
    const { arms: built, primary: pb, secondary: sb } = junctionArms(c, net);
    const at = new THREE.Vector3(c.point.x, base, c.point.y);
    rasterise(cells, 'junctionSurface', mesh++, drape(createTerrainDisc(c.point.x, c.point.y, 0, Math.max(half, crossingOverlapRadius(
      corridorSection(type(c.primaryId)).kerb, corridorSection(type(c.secondaryId)).kerb, sb - pb
    )), base), 0.015), at);
    rasterise(cells, 'junctionPaint', mesh++, drape(createJunctionMarkings(built, half, -1), 0.03), at);
    rasterise(cells, 'junctionKerb', mesh++, drape(createJunctionKerbs(built, half, corridorSection('secondary').footwayWidth), KERB_HEIGHT), at);
  }

  return cells;
}

function audit(cells: Map<string, Sample[]>) {
  const wrong: Record<string, number> = {};
  const coplanar: Record<string, number> = {};

  for (const [key, list] of cells) {
    const [cx, cz] = key.split(',').map(Number);
    const all: Sample[] = [{ tag: 'terrain', y: elevationAt(cx + 0.5, cz + 0.5), mesh: -1 }, ...list];
    // Only what can be seen counts: a pair covered by a higher layer lying no
    // lower than them - two carriageways under a junction's surface - never
    // reaches the screen to fight.
    const covered = (a: Sample, b: Sample) => all.some(c =>
      PRIORITY[c.tag] > Math.max(PRIORITY[a.tag], PRIORITY[b.tag]) &&
      c.y >= Math.max(a.y, b.y) - WRONG_ORDER);

    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i];
        const b = all[j];
        if (covered(a, b)) continue;
        if (a.tag === b.tag) {
          if (Math.abs(a.y - b.y) < COPLANAR) coplanar[a.tag] = (coplanar[a.tag] ?? 0) + 1;
          continue;
        }
        if (PRIORITY[a.tag] === PRIORITY[b.tag]) continue;
        const [hi, lo] = PRIORITY[a.tag] > PRIORITY[b.tag] ? [a, b] : [b, a];
        // A deck passing over a road is a structure above it, not a surface
        // laid on top of it.
        const overhead = (lo.tag === 'road' || lo.tag === 'footway' || lo.tag === 'centreLine') &&
          lo.y - hi.y > DECK_CLEARANCE;
        if (lo.y - hi.y > WRONG_ORDER && !overhead) {
          const k = `${lo.tag} over ${hi.tag}`;
          wrong[k] = (wrong[k] ?? 0) + 1;
        }
      }
    }
  }
  return { wrong, coplanar };
}

/** The demo as someone might leave it: a street split in two, and two with bends that cross each other twice. */
function editedStreets(): Road[] {
  const street = (id: string, type: Road['type'], corners: PlanPoint[]): Road => {
    const { path } = roundCorners(corners, type);
    return { id, name: id, type, corners, path, distance: streetLength(path) };
  };
  const { roads } = cityPlanningData;
  const third = roads.find(r => r.name === '3rd Avenue')!;
  const parts = splitStreet(roads, third.id, [80, 140], 'third-b', {}) as [Road, Road];
  return [
    ...roads.filter(r => r !== third), ...parts,
    street('bend', 'main', [[280, -70], [360, -70], [360, 60], [420, 130]]),
    street('loop', 'residential', [[280, 210], [330, 210], [330, 20], [420, 20], [420, -100], [330, -100], [330, -200]])
  ];
}

const styles: CrossingStyle[] = ['signals', 'roundabout', 'bridge'];
describe.each([
  ...styles.map(style => [style, 'the demo', () => cityPlanningData.roads] as const),
  ...styles.map(style => [style, 'edited streets', editedStreets] as const)
])('the ground stack, every crossing as %s, on %s', (style, _city, streets) => {
  let result: ReturnType<typeof audit>;

  beforeAll(async () => {
    const real = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.REAL_TERRAIN;
    if (real) {
      const fsName = 'node:fs';
      const fs = await import(/* @vite-ignore */ fsName) as { readFileSync: (p: string) => Uint8Array };
      const buf = fs.readFileSync(real);
      const heights = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      let mean = 0;
      for (const h of heights) mean += h / heights.length;
      for (let i = 0; i < heights.length; i++) heights[i] -= mean;
      setHeightfield({ extentM: 1200, size: 401, spacingM: 6, heights });
    } else setHeightfield(roughGround());
    const { locations } = cityPlanningData;
    const roads = streets();
    const flat = buildRoadNetwork(locations, roads, {}, []);
    // As after regrading them all: the graded network is the hard case.
    const graded = flat.roads.map(r => r.road.id);
    const styles = Object.fromEntries(flat.crossings.map(c => [c.key, style]));
    result = audit(sceneGround(buildRoadNetwork(locations, roads, styles, graded)));
  });

  afterAll(() => setHeightfield(null));

  /*
    Before: graded roads arrived at their buildings up to seven metres above
    the roads beside them, banks and footways were drawn across neighbouring
    carriageways, junction surfaces lay under one arm or the other by up to
    86 cm, carriageways overlapped at one height wherever roads met, and the
    ground showed through lawns and road edges between samples - thousands of
    square metres in all. Nothing of the kind is left, here or on the measured
    Pune heightfield.
  */
  /*
    None, however the junctions are built. It took cutting the streets away
    under a junction's own surface, and stopping each bank halfway to a street
    running beside it.
  */
  it('draws no surface on the wrong side of another', () => {
    expect(result.wrong).toEqual({});
  });

  it('leaves no two surfaces of a kind coplanar where they show', () => {
    expect(result.coplanar).toEqual({});
  });
});
