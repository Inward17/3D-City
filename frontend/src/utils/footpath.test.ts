import { describe, it, expect, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  pavementWidthFor, footpathOffset, footpathCentreline, footwaysFor,
  walkAlong, paceFor, KERB_HEIGHT, WALK_SPEED
} from './footpath';
import { buildRoadNetwork } from './roadNetwork';
import { setHeightfield, elevationAt } from './terrain';
import { ROAD_WIDTH } from './scale';
import { Location, Road } from '../types/city';

/*
  Footways.

  The model had roads and nothing beside them: every trip in it was a vehicle
  trip. A street with no footway is not a street — it is a road corridor with
  buildings arranged around it, and most journeys in a dense city are made on
  foot.
*/

afterEach(() => setHeightfield(null));

const at = (id: string, x: number, z: number, over: Partial<Location> = {}): Location => ({
  id, name: id, type: 'Building', position: [x, 0, z],
  description: '', zone: 'commercial', ...over
});

const link = (id: string, from: string, to: string, type: Road['type'] = 'main'): Road =>
  ({ id, from, to, distance: 400, type });

/** Level measured ground, so "beside the road" and "on the road" coincide. */
const flatGround = (height: number) => {
  const size = 41;
  const extentM = 800;
  return {
    extentM, size, spacingM: (2 * extentM) / (size - 1),
    heights: new Float32Array(size * size).fill(height)
  };
};

/** Ground falling across the road's direction, which is the awkward case. */
const crossSlope = (grade: number) => {
  const size = 81;
  const extentM = 800;
  const spacingM = (2 * extentM) / (size - 1);
  const heights = new Float32Array(size * size);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      // Varies with z, while the test roads run along x.
      heights[row * size + col] = grade * (-extentM + row * spacingM);
    }
  }
  return { extentM, size, spacingM, heights };
};

const straight = (length = 400) => {
  const path: THREE.Vector3[] = [];
  for (let x = 0; x <= length; x += 10) path.push(new THREE.Vector3(x, 5, 0));
  return path;
};

describe('pavementWidthFor', () => {
  it('gives a wider road a wider pavement', () => {
    /*
      The point of making it proportional. A footway is a share of the highway
      reserve, and a road is wide because more traffic of every kind — walking
      included — passes along it.
    */
    expect(pavementWidthFor('main')).toBeGreaterThan(pavementWidthFor('secondary'));
    expect(pavementWidthFor('secondary')).toBeGreaterThan(pavementWidthFor('residential'));
  });

  it('never drops below the width two people need to pass', () => {
    // The usual statutory minimum; below it the footway is not usable.
    for (const type of ['main', 'secondary', 'residential'] as const) {
      expect(pavementWidthFor(type)).toBeGreaterThanOrEqual(1.8);
    }
  });

  it('stops before a footway becomes a plaza', () => {
    // Past about 4 m the width no longer follows from the road beside it.
    expect(pavementWidthFor('main')).toBeLessThanOrEqual(4);
  });

  it('stays a sensible share of the carriageway', () => {
    for (const type of ['main', 'secondary', 'residential'] as const) {
      const share = pavementWidthFor(type) / ROAD_WIDTH[type];
      expect(share).toBeGreaterThan(0.15);
      expect(share).toBeLessThan(0.65);
    }
  });
});

describe('footpathCentreline', () => {
  it('runs beside the road, not on it', () => {
    const line = footpathCentreline(straight(), 'main', 1);
    const clear = ROAD_WIDTH.main / 2;

    for (const point of line) expect(Math.abs(point.z)).toBeGreaterThan(clear);
  });

  it('puts the two footways on opposite sides', () => {
    const left = footpathCentreline(straight(), 'main', 1);
    const right = footpathCentreline(straight(), 'main', -1);

    expect(Math.sign(left[2].z)).toBe(-Math.sign(right[2].z));
  });

  it('sits a kerb above the carriageway on level ground', () => {
    // A pavement level with the road is a hard shoulder.
    setHeightfield(flatGround(12));
    const road = straight().map(p => new THREE.Vector3(p.x, 12 + 0.08, p.z));
    const line = footpathCentreline(road, 'main', 1);

    for (let i = 0; i < line.length; i++) {
      expect(line[i].y - road[i].y).toBeCloseTo(KERB_HEIGHT, 6);
    }
  });

  it('follows the ground beside the road, not the road itself', () => {
    /*
      On a cross-slope the verge is nowhere near the carriageway's own level —
      far more than a kerb apart. Taking the height from the centreline left
      the pavement hanging over the low side and buried in the high one, which
      is what tore the footways apart the moment real terrain was loaded.
    */
    setHeightfield(crossSlope(0.15));
    const road = straight().map(
      p => new THREE.Vector3(p.x, elevationAt(p.x, p.z) + 0.08, p.z)
    );

    const left = footpathCentreline(road, 'main', 1);
    const right = footpathCentreline(road, 'main', -1);

    // The two sides sit at different heights, because the ground does.
    expect(Math.abs(left[3].y - right[3].y)).toBeGreaterThan(0.5);

    // And each is close to the ground it stands on.
    for (const line of [left, right]) {
      for (const point of line) {
        expect(Math.abs(point.y - elevationAt(point.x, point.z)))
          .toBeLessThan(1);
      }
    }
  });

  it('follows the road up and over a rise', () => {
    /*
      Built with the street, not laid on the landscape afterwards — so it
      carries the road's profile, including over a bridge.
    */
    const road = straight().map((p, i) => new THREE.Vector3(p.x, i * 0.4, p.z));
    const line = footpathCentreline(road, 'main', 1);

    expect(line[line.length - 1].y).toBeGreaterThan(line[0].y + 10);
  });

  it('follows the road around a bend', () => {
    // Offsetting from a straight chord would leave the pavement in a field
    // wherever its road bent around a building.
    const bend = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(100, 0, 0),
      new THREE.Vector3(100, 0, 100)
    ];
    const line = footpathCentreline(bend, 'secondary', 1);

    // The far end tracks the road's own far end, not the straight line to it.
    expect(line[2].z).toBeGreaterThan(50);
  });

  it('survives a repeated point', () => {
    const doubled = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(50, 0, 0)
    ];
    for (const p of footpathCentreline(doubled, 'main', 1)) {
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
    }
  });

  it('never lays any part of the footway over the carriageway', () => {
    /*
      Not just its centreline — its whole width. Drawn as one slab spanning the
      full corridor, the pavement only stayed out of sight because it sat below
      the tarmac; raised to kerb height it covered the road and turned every
      street grey. The inner edge has to stop at the kerb.
    */
    for (const type of ['main', 'secondary', 'residential'] as const) {
      const innerEdge = footpathOffset(type) - pavementWidthFor(type) / 2;
      expect(innerEdge, `${type} footway crosses the kerb line`)
        .toBeGreaterThanOrEqual(ROAD_WIDTH[type] / 2);
    }
  });

  it('leaves no gap between the kerb and the footway', () => {
    // The other way round: a pavement floating clear of the road it serves.
    for (const type of ['main', 'secondary', 'residential'] as const) {
      const innerEdge = footpathOffset(type) - pavementWidthFor(type) / 2;
      expect(innerEdge - ROAD_WIDTH[type] / 2).toBeLessThan(0.01);
    }
  });

  it('keeps clear of the carriageway on every road class', () => {
    for (const type of ['main', 'secondary', 'residential'] as const) {
      expect(footpathOffset(type)).toBeGreaterThan(ROAD_WIDTH[type] / 2);
    }
  });
});

describe('footwaysFor', () => {
  const town = () => {
    const locations = [at('a', -200, 0), at('b', 200, 0)];
    const roads = [link('r', 'a', 'b')];
    return buildRoadNetwork(locations, roads, {}).roads;
  };

  const locations = [at('a', -200, 0), at('b', 200, 0)];

  it('gives every street a footway on each side', () => {
    expect(footwaysFor(town(), locations, 9, 1)).toHaveLength(2);
  });

  it('puts more people out at nine in the morning than at three at night', () => {
    /*
      Pavements fill and empty for the same reason the roads do — the occupancy
      curves the vehicle demand already uses — rather than on a timer of their
      own.
    */
    const morning = footwaysFor(town(), locations, 9, 1);
    const night = footwaysFor(town(), locations, 3, 1);

    const total = (ways: ReturnType<typeof footwaysFor>) =>
      ways.reduce((n, w) => n + w.walkers, 0);

    expect(total(morning)).toBeGreaterThan(total(night));
  });

  it('puts more people outside a bigger building', () => {
    const small = footwaysFor(town(), locations, 9, 1);
    const large = footwaysFor(
      town(),
      locations.map(l => ({ ...l, design: { width: 60, depth: 60, floors: 20 } })),
      9, 1
    );

    expect(large[0].walkers).toBeGreaterThan(small[0].walkers);
  });

  it('never packs a footway solid however big the buildings are', () => {
    // One enormous tower should not bury its street in people.
    const ways = footwaysFor(
      town(),
      locations.map(l => ({ ...l, design: { width: 80, depth: 80, floors: 60 } })),
      9, 5
    );

    for (const way of ways) {
      // Room for at least a few metres of pavement each.
      expect(way.length / Math.max(1, way.walkers)).toBeGreaterThan(6);
    }
  });

  it('leaves a bridge deck empty', () => {
    // The ramps are structures; people on them would imply a crossing that is
    // not drawn.
    const four = [at('a', -300, 0), at('b', 300, 0), at('c', 0, -300), at('d', 0, 300)];
    const network = buildRoadNetwork(four, [
      link('ew', 'a', 'b'), link('ns', 'c', 'd')
    ], { 'ew~ns': 'bridge' });

    const bridged = network.roads.filter(r => r.bridges.length > 0);
    expect(bridged.length).toBeGreaterThan(0);

    const ways = footwaysFor(network.roads, four, 9, 1);
    expect(ways.length).toBe((network.roads.length - bridged.length) * 2);
  });

  it('reports a real length for each footway', () => {
    for (const way of footwaysFor(town(), locations, 9, 1)) {
      expect(way.length).toBeGreaterThan(100);
      expect(way.width).toBeGreaterThan(1);
    }
  });
});

describe('walkAlong', () => {
  const footway = {
    line: straight(200),
    length: 200,
    walkers: 4,
    width: 3
  };

  it('advances along the footway', () => {
    const start = walkAlong(footway, 0).position.clone();
    const later = walkAlong(footway, 60).position.clone();

    expect(later.x).toBeGreaterThan(start.x);
  });

  it('wraps at the end rather than walking off it', () => {
    const wrapped = walkAlong(footway, 210).position.clone();
    const equivalent = walkAlong(footway, 10).position.clone();

    expect(wrapped.distanceTo(equivalent)).toBeLessThan(1);
  });

  it('handles walking backwards past the start', () => {
    // Half the people on a pavement are going the other way.
    const back = walkAlong(footway, -20).position;
    expect(Number.isFinite(back.x)).toBe(true);
    expect(back.x).toBeGreaterThan(0);
  });

  it('faces along the footway', () => {
    const { heading } = walkAlong(footway, 50);
    // The line runs east, so the heading is zero in the viewer's convention.
    expect(Math.abs(heading)).toBeLessThan(0.1);
  });
});

describe('paceFor', () => {
  it('walks at about a normal pace', () => {
    expect(paceFor(0.5)).toBeCloseTo(WALK_SPEED, 1);
  });

  it('varies, so a pavement is a crowd and not a conveyor belt', () => {
    expect(paceFor(0)).toBeLessThan(paceFor(1));
  });

  it('keeps everybody walking rather than crawling or running', () => {
    for (let unit = 0; unit <= 1; unit += 0.1) {
      expect(paceFor(unit)).toBeGreaterThan(0.9);
      expect(paceFor(unit)).toBeLessThan(2.1);
    }
  });
});
