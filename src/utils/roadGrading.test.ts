import { describe, it, expect, afterEach } from 'vitest';
import * as THREE from 'three';
import { regradeProfile, roadEarthworks, gradingEstimate } from './roadGrading';
import {
  MAX_ROAD_GRADE, gradeOf, setHeightfield, Heightfield, setEarthworks,
  elevationAt, naturalElevationAt, hasEarthworks
} from './terrain';
import { buildRoadNetwork, steepRoads } from './roadNetwork';
import { ROAD_SURFACE_Y } from './scale';
import { Location, Road } from '../types/city';

/*
  Regrading a road.

  Real elevation makes a lot of the shipped layout unbuildable — the raw
  hillside is steeper than any road is allowed to be. Real roads do not follow
  the ground; they are cut and filled until the surface meets its design
  gradient. These tests hold the fix to being an actual fix: the finished
  profile has to be buildable everywhere, not merely on average, and the
  earthworks reported have to be the earthworks performed.
*/

/** A profile at a given gradient, sampled every 8 m as roads are. */
const ramp = (grade: number, length = 400) => {
  const path: THREE.Vector3[] = [];
  for (let x = 0; x <= length; x += 8) path.push(new THREE.Vector3(x, grade * x, 0));
  return path;
};

const steepestOf = (path: THREE.Vector3[]) => gradeOf(path).steepestAbsolute;

describe('regradeProfile', () => {
  it('brings a road that is too steep inside the limit', () => {
    const graded = regradeProfile(ramp(0.2));
    expect(steepestOf(graded)).toBeLessThanOrEqual(MAX_ROAD_GRADE + 1e-6);
  });

  it('leaves a road that is already buildable alone', () => {
    // Regrading a road that does not need it would move earth for nothing.
    const gentle = ramp(0.04);
    const graded = regradeProfile(gentle);

    for (let i = 0; i < gentle.length; i++) {
      expect(graded[i].y).toBeCloseTo(gentle[i].y, 6);
    }
  });

  it('fixes the steep pitch without flattening the whole road', () => {
    /*
      A road that climbs gently for most of its length and rears up briefly
      should keep its gentle sections. Levelling the lot would be both wildly
      more earthworks than needed and a worse road.
    */
    // Sampled every 8 m, as roads are.
    const groundAt = (x: number) =>
      x <= 200 ? x * 0.02 : x <= 240 ? 4 + (x - 200) * 0.3 : 16 + (x - 240) * 0.02;
    const path = Array.from({ length: 56 }, (_, i) => new THREE.Vector3(i * 8, groundAt(i * 8), 0));

    const graded = regradeProfile(path);
    expect(steepestOf(graded)).toBeLessThanOrEqual(MAX_ROAD_GRADE + 1e-6);

    // The gentle stretches away from the pitch keep the gradient and the level
    // the ground gave them; only the approach to the pitch was touched.
    const gradientOf = (a: number, b: number) =>
      (graded[b].y - graded[a].y) /
      Math.hypot(graded[b].x - graded[a].x, graded[b].z - graded[a].z);

    expect(gradientOf(0, 5)).toBeCloseTo(0.02, 4);
    expect(gradientOf(40, 55)).toBeCloseTo(0.02, 4);
    expect(graded[0].y).toBeCloseTo(0, 6);
    expect(graded[55].y).toBeCloseTo(path[55].y, 6);
  });

  it('handles a descent as readily as a climb', () => {
    expect(steepestOf(regradeProfile(ramp(-0.2)))).toBeLessThanOrEqual(MAX_ROAD_GRADE + 1e-6);
  });

  it('keeps the road where it is in plan', () => {
    // Only levels move. Shifting a road sideways would change what it connects
    // and what it runs past, which is a different decision entirely.
    const path = ramp(0.25);
    const graded = regradeProfile(path);

    for (let i = 0; i < path.length; i++) {
      expect(graded[i].x).toBe(path[i].x);
      expect(graded[i].z).toBe(path[i].z);
    }
  });

  it('converges on a long, uniformly steep road', () => {
    // The relaxation is capped, so a road it cannot finish would come back
    // quietly still too steep.
    expect(steepestOf(regradeProfile(ramp(0.35, 2000)))).toBeLessThanOrEqual(
      MAX_ROAD_GRADE + 1e-6
    );
  });

  it('survives repeated points without dividing by a zero run', () => {
    const path = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(100, 30, 0)
    ];
    for (const p of regradeProfile(path)) expect(Number.isFinite(p.y)).toBe(true);
  });

  it('respects a limit other than the default', () => {
    const graded = regradeProfile(ramp(0.2), 0.03);
    expect(steepestOf(graded)).toBeLessThanOrEqual(0.03 + 1e-6);
  });
});

describe('roadEarthworks', () => {
  it('reports the volume actually moved', () => {
    // A 10 m lift along 100 m of an 8 m road is 8000 m3 of fill.
    const natural = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 0, 0)];
    const graded = [new THREE.Vector3(0, 10, 0), new THREE.Vector3(100, 10, 0)];

    const { cut, fill } = roadEarthworks(natural, graded, 8);
    expect(fill).toBeCloseTo(8000, 6);
    expect(cut).toBe(0);
  });

  it('separates digging out from filling in', () => {
    /*
      Not interchangeable on site: a scheme that balances is far cheaper than
      one that has to import material or cart it away, so a single net figure
      would hide the thing worth knowing.
    */
    const natural = [
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 0, 0), new THREE.Vector3(200, 0, 0)
    ];
    const graded = [
      new THREE.Vector3(0, -4, 0), new THREE.Vector3(100, -4, 0), new THREE.Vector3(200, -4, 0)
    ];

    expect(roadEarthworks(natural, graded, 10)).toEqual({ cut: 8000, fill: 0 });

    const lifted = graded.map(p => new THREE.Vector3(p.x, -p.y, p.z));
    expect(roadEarthworks(natural, lifted, 10)).toEqual({ cut: 0, fill: 8000 });
  });

  it('counts both sides of a segment that crosses the natural ground', () => {
    /*
      Coming out of cut and into fill within one segment. Averaging across the
      whole thing lets the two cancel exactly and reports a stretch needing
      both as needing nothing.
    */
    const natural = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 0, 0)];
    const graded = [new THREE.Vector3(0, -4, 0), new THREE.Vector3(100, 4, 0)];

    const { cut, fill } = roadEarthworks(natural, graded, 10);
    // Two triangles, each 50 m long and 4 m deep at its far end.
    expect(cut).toBeCloseTo(1000, 6);
    expect(fill).toBeCloseTo(1000, 6);
  });

  it('costs a wider road more', () => {
    const natural = ramp(0.3);
    const graded = regradeProfile(natural);
    const narrow = roadEarthworks(natural, graded, 6);
    const wide = roadEarthworks(natural, graded, 12);

    expect(wide.cut + wide.fill).toBeCloseTo(2 * (narrow.cut + narrow.fill), 4);
  });

  it('is all fill, and digs nothing out', () => {
    /*
      The datum is the one free choice in a regrade, and it used to be set to
      balance cut against fill — the cheaper scheme, and the one a contractor
      would want. It puts stretches of road *below* the ground either side,
      which is a cutting, and a cutting has to be excavated out of the terrain.
      That could not be drawn: the ground is a mesh sampled every ten metres or
      so, a half-metre trench is far finer than that, and the mesh drew
      hillside straight over the carriageway instead.

      Sitting the road high enough to clear the ground everywhere costs more
      material and all of it imported — but nothing has to be dug, so nothing
      has to be told about the digging.
    */
    const natural = ramp(0.2);
    const { cut, fill } = roadEarthworks(natural, regradeProfile(natural), 8);

    expect(cut).toBe(0);
    expect(fill).toBeGreaterThan(0);
  });

  it('never puts the road below the ground it runs over', () => {
    // The property the whole approach rests on.
    for (const grade of [0.2, -0.2, 0.35]) {
      const natural = ramp(grade, 600);
      const graded = regradeProfile(natural);

      for (let i = 0; i < natural.length; i++) {
        expect(graded[i].y).toBeGreaterThanOrEqual(natural[i].y - 1e-9);
      }
    }
  });

  it('sits on the ground where the ground is already gentle enough', () => {
    // Lifting a road that needs no regrade would be fill for nothing.
    const gentle = ramp(0.04);
    const graded = regradeProfile(gentle);

    for (let i = 0; i < gentle.length; i++) {
      expect(graded[i].y).toBeCloseTo(gentle[i].y, 6);
    }
  });

  it('charges nothing for a road that needed no work', () => {
    const gentle = ramp(0.03);
    const { cut, fill } = gradingEstimate(gentle, 'main');
    expect(cut).toBeCloseTo(0, 6);
    expect(fill).toBeCloseTo(0, 6);
  });
});

describe('regrading through the network', () => {
  const at = (id: string, x: number, z: number): Location => ({
    id, name: id, type: 'Building', position: [x, 0, z],
    description: '', zone: 'commercial'
  });

  /** Measured ground at a constant gradient, steeper than any road allows. */
  const slope = (grade: number): Heightfield => {
    const size = 81;
    const extentM = 800;
    const spacingM = (2 * extentM) / (size - 1);
    const heights = new Float32Array(size * size);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        heights[row * size + col] = grade * (-extentM + col * spacingM);
      }
    }
    return { extentM, size, spacingM, heights };
  };

  const locations = [at('low', -300, 0), at('high', 300, 0)];
  const roads: Road[] = [
    { id: 'r', from: 'low', to: 'high', distance: 600, type: 'main' }
  ];

  afterEach(() => setHeightfield(null));

  it('clears the warning rather than suppressing it', () => {
    /*
      The point of the whole feature. Marking a road as fixed while it still
      climbs at 14% would be worse than not offering the fix at all — the
      warning is the only thing telling the user the layout will not work.
    */
    setHeightfield(slope(0.15));

    expect(steepRoads(buildRoadNetwork(locations, roads, {}))).toHaveLength(1);
    expect(steepRoads(buildRoadNetwork(locations, roads, {}, ['r']))).toEqual([]);
  });

  it('grades only the roads it was asked to', () => {
    setHeightfield(slope(0.15));
    const pair = [...locations, at('other', 0, 400)];
    const twoRoads: Road[] = [
      ...roads,
      { id: 'r2', from: 'low', to: 'other', distance: 500, type: 'main' }
    ];

    const found = steepRoads(buildRoadNetwork(pair, twoRoads, {}, ['r']));
    expect(found.map(r => r.roadId)).toEqual(['r2']);
  });

  it('changes nothing when no road is graded', () => {
    setHeightfield(slope(0.15));
    const plain = buildRoadNetwork(locations, roads, {});
    const empty = buildRoadNetwork(locations, roads, {}, []);

    expect(empty.roads[0].path.map(p => p.y))
      .toEqual(plain.roads[0].path.map(p => p.y));
  });

  it('ignores an id that matches no road', () => {
    setHeightfield(slope(0.15));
    expect(() => buildRoadNetwork(locations, roads, {}, ['nope'])).not.toThrow();
  });

  it('lowers the gradient the traffic model charges vehicles', () => {
    // Regrading is not cosmetic: an 8% road costs a lorry less than a 15% one,
    // and the assignment reads the same path everything else does.
    setHeightfield(slope(0.15));
    const before = gradeOf(buildRoadNetwork(locations, roads, {}).roads[0].path);
    const after = gradeOf(buildRoadNetwork(locations, roads, {}, ['r']).roads[0].path);

    expect(after.ascent).toBeLessThan(before.ascent);
  });
});

describe('the ground is left alone', () => {
  /*
    Roads used to be regraded with as much cut as fill, and the cuttings then
    had to be excavated out of the ground mesh. Every rule for reconciling one
    road's corridor with its neighbours failed differently — nearest let one
    road impose its level on another, lowest dragged the ground out from under
    a road, averaging lifted it over the top. Measured on the shipped layout
    over real terrain, excavating turned five stray samples of ground standing
    5 cm proud of a carriageway into forty at two thirds of a metre.

    Grading entirely on fill removes the question. The ground is the ground.
  */
  const at = (id: string, x: number, z: number): Location => ({
    id, name: id, type: 'Building', position: [x, 0, z],
    description: '', zone: 'commercial'
  });

  const bumpy = (): Heightfield => {
    const size = 161;
    const extentM = 800;
    const spacingM = (2 * extentM) / (size - 1);
    const heights = new Float32Array(size * size);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        heights[row * size + col] = 22 * Math.sin((-extentM + col * spacingM) / 70);
      }
    }
    return { extentM, size, spacingM, heights };
  };

  const locations = [at('west', -300, 0), at('east', 300, 0)];
  const roads: Road[] = [
    { id: 'r', from: 'west', to: 'east', distance: 600, type: 'main' }
  ];

  afterEach(() => {
    setEarthworks(null);
    setHeightfield(null);
  });

  it('reports the same height whatever the roads are doing to it', () => {
    setHeightfield(bumpy());
    const network = buildRoadNetwork(locations, roads, {}, ['r']);
    setEarthworks(network.earthworks);

    for (let x = -600; x <= 600; x += 17) {
      for (let z = -60; z <= 60; z += 13) {
        expect(elevationAt(x, z)).toBeCloseTo(naturalElevationAt(x, z), 9);
      }
    }
  });

  it('never buries a graded road', () => {
    // The symptom all of this exists to prevent.
    setHeightfield(bumpy());
    const network = buildRoadNetwork(locations, roads, {}, ['r']);

    for (const p of network.roads[0].path) {
      expect(elevationAt(p.x, p.z)).toBeLessThanOrEqual(p.y + 1e-9);
    }
  });

  it('leaves the road standing on fill where it was graded up', () => {
    // Which is what the embankment drawn with the road is holding up.
    setHeightfield(bumpy());
    const network = buildRoadNetwork(locations, roads, {}, ['r']);

    const lifted = network.roads[0].path.filter(
      p => p.y - elevationAt(p.x, p.z) > 1
    );
    expect(lifted.length).toBeGreaterThan(0);
  });

  it('accepts earthworks and changes nothing', () => {
    /*
      The road network still works out what a regrade moves, and the panel
      still reports the volume — installing it simply no longer carves the
      terrain.
    */
    setHeightfield(bumpy());
    const network = buildRoadNetwork(locations, roads, {}, ['r']);

    const before = elevationAt(0, 0);
    setEarthworks(network.earthworks);
    expect(elevationAt(0, 0)).toBe(before);
    expect(hasEarthworks()).toBe(false);
  });
});

describe('roads are surveyed on natural ground', () => {
  /*
    Road geometry is derived from the untouched surface, never from the
    finished one. Reading back its own excavation would make the network depend
    on state installed by a previous render's effect — geometry that quietly
    differs depending on what had already been drawn.
  */
  const at = (id: string, x: number, z: number): Location => ({
    id, name: id, type: 'Building', position: [x, 0, z],
    description: '', zone: 'commercial'
  });

  const slope = (grade: number): Heightfield => {
    const size = 81;
    const extentM = 800;
    const spacingM = (2 * extentM) / (size - 1);
    const heights = new Float32Array(size * size);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        heights[row * size + col] = grade * (-extentM + col * spacingM);
      }
    }
    return { extentM, size, spacingM, heights };
  };

  afterEach(() => {
    setEarthworks(null);
    setHeightfield(null);
  });

  it('does not let one road’s cutting drag a crossing road into it', () => {
    setHeightfield(slope(0.15));
    const locations = [
      at('west', -300, 0), at('east', 300, 0),
      at('north', 0, -300), at('south', 0, 300)
    ];
    const roads: Road[] = [
      { id: 'graded', from: 'west', to: 'east', distance: 600, type: 'main' },
      { id: 'plain', from: 'north', to: 'south', distance: 600, type: 'main' }
    ];

    const before = buildRoadNetwork(locations, roads, {}, ['graded']);
    setEarthworks(before.earthworks);
    const after = buildRoadNetwork(locations, roads, {}, ['graded']);

    const pathOf = (n: typeof before, id: string) =>
      n.roads.find(r => r.road.id === id)!.path.map(p => p.y);

    expect(pathOf(after, 'plain')).toEqual(pathOf(before, 'plain'));
    expect(pathOf(after, 'graded')).toEqual(pathOf(before, 'graded'));
  });

  it('lays an ungraded road on the ground, one surface offset above it', () => {
    // A road that needs no regrade follows the terrain exactly, so the only
    // thing between it and the ground is the offset that stops the two
    // fighting for the same pixels.
    setHeightfield(slope(0.02));
    const locations = [at('west', -300, 0), at('east', 300, 0)];
    const roads: Road[] = [
      { id: 'r', from: 'west', to: 'east', distance: 600, type: 'main' }
    ];

    const network = buildRoadNetwork(locations, roads, {});

    for (const p of network.roads[0].path) {
      expect(p.y - elevationAt(p.x, p.z)).toBeCloseTo(ROAD_SURFACE_Y, 6);
    }
  });
});
