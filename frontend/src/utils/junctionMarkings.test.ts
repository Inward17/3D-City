import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  Arm, createJunctionMarkings, createJunctionKerbs, stopBarDistance,
  CROSSING_DEPTH, laneArrow, hatchedIsland, signalLensFacing, mastArmDirection
} from './junctionMarkings';
import { ROAD_WIDTH } from './scale';
import { approachSide, drivingSide } from './drivingSide';

/*
  The tests run against one site's rule and assert the relationship, not a
  baked-in sign — the whole point being that the answer depends on where in the
  world the plan is.
*/
const SIDE = 'left' as const;
const APPROACH = approachSide(SIDE);
const DRIVES = drivingSide(SIDE);

/*
  Junction paint.

  A crossroads was a disc of tarmac with a white bar on each approach. Real
  ones carry the two markings anybody actually reads: a stop bar saying where
  to wait, and a crossing saying where it is safe to walk. Both already exist
  in the model — the vehicle layer holds traffic at a stop line and the
  footways run to the kerb — so this draws what the simulation is doing rather
  than adding decoration.
*/

const RADIUS = 10;

const crossroads = (): Arm[] => [
  { bearing: 0, halfWidth: ROAD_WIDTH.main / 2 },
  { bearing: Math.PI, halfWidth: ROAD_WIDTH.main / 2 },
  { bearing: Math.PI / 2, halfWidth: ROAD_WIDTH.secondary / 2 },
  { bearing: -Math.PI / 2, halfWidth: ROAD_WIDTH.secondary / 2 }
];

/** Every vertex of a geometry, as vectors. */
const vertices = (geometry: THREE.BufferGeometry): THREE.Vector3[] => {
  const position = geometry.attributes.position;
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < position.count; i++) {
    out.push(new THREE.Vector3(position.getX(i), position.getY(i), position.getZ(i)));
  }
  return out;
};

describe('createJunctionMarkings', () => {
  it('paints every arm', () => {
    const one = createJunctionMarkings([crossroads()[0]], RADIUS, APPROACH)!;
    const four = createJunctionMarkings(crossroads(), RADIUS, APPROACH)!;

    expect(four.attributes.position.count).toBeGreaterThan(
      one.attributes.position.count * 3
    );
  });

  it('leaves the junction itself clear', () => {
    /*
      Paint inside the junction is paint under the traffic crossing it. The
      markings belong on the approaches, outside the tarmac patch.
    */
    for (const v of vertices(createJunctionMarkings(crossroads(), RADIUS, APPROACH)!)) {
      expect(Math.hypot(v.x, v.z)).toBeGreaterThan(RADIUS - 0.01);
    }
  });

  it('puts the stop bar behind the crossing, not in front of it', () => {
    /*
      The whole reason a stop bar is set back. Traffic waits behind it, which
      is what leaves the crossing clear for people to walk over.
    */
    expect(stopBarDistance(RADIUS)).toBeGreaterThan(RADIUS + CROSSING_DEPTH);
  });

  it('keeps the paint on the carriageway', () => {
    // A crossing wider than the road is paint on the verge.
    const arm: Arm = { bearing: 0, halfWidth: 4 };
    for (const v of vertices(createJunctionMarkings([arm], RADIUS, APPROACH)!)) {
      // The arm runs along +x, so z is the lateral offset.
      expect(Math.abs(v.z)).toBeLessThanOrEqual(arm.halfWidth + 0.01);
    }
  });

  it('puts a wider crossing on a wider road', () => {
    const narrow = createJunctionMarkings([{ bearing: 0, halfWidth: 3 }], RADIUS, APPROACH)!;
    const wide = createJunctionMarkings([{ bearing: 0, halfWidth: 7 }], RADIUS, APPROACH)!;

    expect(wide.attributes.position.count)
      .toBeGreaterThan(narrow.attributes.position.count);
  });

  it('lays each arm along its own bearing', () => {
    // Every arm on the same axis would be four sets of paint on one road.
    const east = vertices(createJunctionMarkings([{ bearing: 0, halfWidth: 5 }], RADIUS, APPROACH)!);
    const north = vertices(
      createJunctionMarkings([{ bearing: Math.PI / 2, halfWidth: 5 }], RADIUS, APPROACH)!
    );

    expect(Math.max(...east.map(v => v.x))).toBeGreaterThan(RADIUS);
    expect(Math.max(...north.map(v => v.z))).toBeGreaterThan(RADIUS);
    expect(Math.max(...north.map(v => Math.abs(v.x)))).toBeLessThan(RADIUS);
  });

  it('paints the stop bar on the approach half only', () => {
    /*
      Across the full width it would be telling traffic leaving the junction to
      stop on its way out.
    */
    const arm: Arm = { bearing: 0, halfWidth: 6 };
    const bar = stopBarDistance(RADIUS);

    // A narrow band at the bar itself: the crossing is nearer the junction and
    // the arrows and island are further back, so only the bar is in here.
    const onBar = vertices(createJunctionMarkings([arm], RADIUS, APPROACH)!)
      .filter(v => Math.abs(v.x - bar) < 0.3);

    expect(onBar.length).toBeGreaterThan(0);
    // On the half the incoming traffic uses, whichever side of the road that
    // is — asserted against the constant rather than a baked-in sign.
    expect(onBar.every(v => Math.sign(v.z) === APPROACH || v.z === 0)).toBe(true);
  });

  it('lies flat on the road', () => {
    for (const v of vertices(createJunctionMarkings(crossroads(), RADIUS, APPROACH)!)) {
      expect(v.y).toBe(0);
    }
  });

  it('draws nothing for a junction with no arms', () => {
    expect(createJunctionMarkings([], RADIUS, APPROACH)).toBeNull();
  });

  it('produces a complete, indexed mesh', () => {
    const geometry = createJunctionMarkings(crossroads(), RADIUS, APPROACH)!;
    expect(geometry.index).not.toBeNull();
    expect(geometry.index!.count % 3).toBe(0);
    expect(geometry.attributes.position.count % 4).toBe(0);
  });
});

describe('lane arrows', () => {
  const mainArm: Arm = { bearing: 0, halfWidth: ROAD_WIDTH.main / 2, lanes: 2 };

  it('paints one arrow per approach lane', () => {
    const one = createJunctionMarkings([{ ...mainArm, lanes: 1 }], RADIUS, APPROACH)!;
    const two = createJunctionMarkings([mainArm], RADIUS, APPROACH)!;

    expect(two.attributes.position.count)
      .toBeGreaterThan(one.attributes.position.count);
  });

  it('draws them behind the stop bar, where they can be read', () => {
    // An arrow under the bonnet at the moment of stopping tells nobody
    // anything.
    const bar = stopBarDistance(RADIUS);
    const painted = vertices(createJunctionMarkings([mainArm], RADIUS, APPROACH)!)
      .filter(v => v.x > bar + 2);

    expect(painted.length).toBeGreaterThan(0);
  });

  it('keeps an arrow within the carriageway it is painted on', () => {
    // Tested on the arrow alone: the crossing beside it legitimately spans the
    // full width of the road, so measuring the whole junction proves nothing.
    for (const lane of [0, 1]) {
      const positions: number[] = [];
      const across = (lane + 0.5) * (mainArm.halfWidth / 2);
      laneArrow(0, 40, across, lane === 0 ? 'turn' : 'ahead', positions, []);

      for (let i = 0; i < positions.length; i += 3) {
        expect(Math.abs(positions[i + 2])).toBeLessThanOrEqual(mainArm.halfWidth);
      }
    }
  });

  it('bends the turning arrow towards the centreline', () => {
    /*
      Which hand that is depends on the side of the road a country drives on,
      and this model has never committed to one — so the arrow is described by
      where it points, and it points at the movement that has to cross.
    */
    const positions: number[] = [];
    const indices: number[] = [];
    laneArrow(0, 30, 4, 'turn', positions, indices);

    let nearest = Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      nearest = Math.min(nearest, positions[i + 2]);
    }
    // Reaches back in past the lane it started in.
    expect(nearest).toBeLessThan(4);
  });

  it('points the arrow the way the traffic is going', () => {
    /*
      An arm's bearing points *away* from the junction and the traffic reading
      these is coming the other way, so the head belongs nearer the junction
      than the shaft. Drawn the other way round — which it was — the arrows
      pointed back up the road at the traffic instead of the way it was going.
    */
    const positions: number[] = [];
    laneArrow(0, 40, 4, 'ahead', positions, []);

    const alongs: number[] = [];
    for (let i = 0; i < positions.length; i += 3) alongs.push(positions[i]);

    // The tip is the extreme nearest the junction, not the furthest from it.
    expect(Math.min(...alongs)).toBeLessThan(40);
    expect(40 - Math.min(...alongs)).toBeGreaterThan(Math.max(...alongs) - 40);
  });

  it('sends the ahead arrow straight down the lane', () => {
    const positions: number[] = [];
    const indices: number[] = [];
    laneArrow(0, 30, 4, 'ahead', positions, indices);

    for (let i = 0; i < positions.length; i += 3) {
      expect(Math.abs(positions[i + 2] - 4)).toBeLessThan(1.2);
    }
  });
});

describe('the paint and the traffic agree about which side is which', () => {
  /*
    The bug this exists for: the side of the road vehicles drove on and the
    side the stop bar and arrows were painted on were decided in two separate
    places. They disagreed — traffic on one half of the carriageway, the
    markings telling it what to do on the other.
  */
  it('paints the approach on the side traffic actually arrives on', () => {
    /*
      An arm's bearing points away from the junction, so traffic coming in is
      travelling the other way: its near side is the opposite sign to the one a
      vehicle uses against its own tangent.
    */
    expect(APPROACH).toBe(-DRIVES);
  });

  it('keeps a vehicle and the bar it stops at on one half of the road', () => {
    const arm: Arm = { bearing: 0, halfWidth: 6, lanes: 1 };
    const bar = stopBarDistance(RADIUS);

    const paintSide = Math.sign(
      vertices(createJunctionMarkings([arm], RADIUS, APPROACH)!)
        .filter(v => Math.abs(v.x - bar) < 0.3)
        .reduce((sum, v) => sum + v.z, 0)
    );

    /*
      A vehicle approaching along this arm travels in -x, so the renderer's
      right-hand normal of its tangent is +z... times the driving side.
    */
    const tangent = { x: -1, z: 0 };
    const vehicleSide = Math.sign(tangent.x * DRIVES);

    expect(paintSide).toBe(vehicleSide);
  });
});

describe('hatched islands', () => {
  it('is drawn where there is more than one lane to separate', () => {
    /*
      On a single-lane street the whole carriageway is the lane, and an island
      down the middle of it would leave nowhere to drive.
    */
    const single = createJunctionMarkings([{ bearing: 0, halfWidth: 3, lanes: 1 }], RADIUS, APPROACH)!;
    const dual = createJunctionMarkings([{ bearing: 0, halfWidth: 7, lanes: 2 }], RADIUS, APPROACH)!;

    expect(dual.attributes.position.count)
      .toBeGreaterThan(single.attributes.position.count * 1.5);
  });

  it('sits on the centreline, between the two directions', () => {
    const positions: number[] = [];
    const indices: number[] = [];
    hatchedIsland(0, 20, 34, 1.2, positions, indices);

    let widest = 0;
    for (let i = 0; i < positions.length; i += 3) {
      widest = Math.max(widest, Math.abs(positions[i + 2]));
    }
    // Contained within its own half-width plus the chevron's own thickness.
    expect(widest).toBeLessThan(1.2 + 0.6);
  });

  it('stays inside the length it was given', () => {
    const positions: number[] = [];
    const indices: number[] = [];
    hatchedIsland(0, 20, 34, 1.2, positions, indices);

    for (let i = 0; i < positions.length; i += 3) {
      expect(positions[i]).toBeGreaterThan(19);
      expect(positions[i]).toBeLessThan(35.5);
    }
  });

  it('fills a longer island with more chevrons', () => {
    const shortOne: number[] = [];
    const longOne: number[] = [];
    hatchedIsland(0, 20, 26, 1.2, shortOne, []);
    hatchedIsland(0, 20, 44, 1.2, longOne, []);

    expect(longOne.length).toBeGreaterThan(shortOne.length);
  });

  it('draws nothing for an island with no length', () => {
    const positions: number[] = [];
    hatchedIsland(0, 20, 20, 1.2, positions, []);
    expect(positions).toHaveLength(0);
  });
});

describe('which way a signal head looks', () => {
  /*
    Already wrong once: the head was left facing along the lateral axis, so it
    stared across the carriageway instead of down it at the traffic it was
    controlling. Stated as arithmetic here rather than as nested rotations in
    JSX, where it cannot be checked without looking at it.
  */
  const bearings = [0, 0.7, Math.PI / 2, 2.4, Math.PI, -1.1, -Math.PI / 2];

  it('faces the traffic it controls', () => {
    /*
      The arm's bearing points away from the junction, so traffic approaches
      travelling inward and a driver at the bar is looking inward. The lenses
      have to face the other way — outward, back up the approach.
    */
    for (const bearing of bearings) {
      const [x, z] = signalLensFacing(bearing);
      const dot = x * Math.cos(bearing) + z * Math.sin(bearing);
      expect(dot, `bearing ${bearing.toFixed(2)}`).toBeCloseTo(1, 6);
    }
  });

  it('never looks across the road instead of down it', () => {
    // The exact failure: the facing landing on the lateral axis.
    for (const bearing of bearings) {
      const [x, z] = signalLensFacing(bearing);
      const sideways = x * -Math.sin(bearing) + z * Math.cos(bearing);
      expect(Math.abs(sideways)).toBeLessThan(1e-6);
    }
  });

  it('reaches the mast arm out over the carriageway, not along it', () => {
    /*
      The arm and the head deliberately do not point the same way: the arm goes
      sideways over the lanes, the head on its end looks back down the road.
    */
    for (const bearing of bearings) {
      const [x, z] = mastArmDirection(bearing, APPROACH);
      const along = x * Math.cos(bearing) + z * Math.sin(bearing);
      const sideways = x * -Math.sin(bearing) + z * Math.cos(bearing);

      expect(Math.abs(along)).toBeLessThan(1e-6);
      // Towards the centreline, away from the kerb the post stands on — which
      // kerb that is depends on the side of the road traffic keeps to.
      expect(Math.sign(sideways)).toBe(-APPROACH);
    }
  });

  it('keeps the arm square to the head', () => {
    for (const bearing of bearings) {
      const lens = signalLensFacing(bearing);
      const arm = mastArmDirection(bearing, APPROACH);
      expect(Math.abs(lens[0] * arm[0] + lens[1] * arm[1])).toBeLessThan(1e-6);
    }
  });
});

describe('createJunctionKerbs', () => {
  it('fills the corners between the arms', () => {
    const kerbs = createJunctionKerbs(crossroads(), RADIUS, 3)!;
    expect(kerbs.attributes.position.count).toBeGreaterThan(0);
  });

  it('never lays a kerb across a carriageway', () => {
    /*
      The point of the clearance. A corner that ran into the road would put
      pavement over the lane the traffic is driving down.
    */
    const arms = crossroads();
    for (const v of vertices(createJunctionKerbs(arms, RADIUS, 3)!)) {
      for (const arm of arms) {
        // Distance from this vertex to the arm's centreline, out along it.
        const along = v.x * Math.cos(arm.bearing) + v.z * Math.sin(arm.bearing);
        if (along <= 0) continue;
        const across = Math.abs(-v.x * Math.sin(arm.bearing) + v.z * Math.cos(arm.bearing));
        expect(across).toBeGreaterThan(arm.halfWidth - 0.6);
      }
    }
  });

  it('sits outside the junction, never over it', () => {
    for (const v of vertices(createJunctionKerbs(crossroads(), RADIUS, 3)!)) {
      expect(Math.hypot(v.x, v.z)).toBeGreaterThanOrEqual(RADIUS - 0.01);
    }
  });

  it('meets the footway along each arm, edge to edge', () => {
    const v = vertices(createJunctionKerbs(crossroads(), RADIUS, 3)!);
    const [arm] = crossroads();
    const local = v.map(p => ({
      along: p.x * Math.cos(arm.bearing) + p.z * Math.sin(arm.bearing),
      across: -p.x * Math.sin(arm.bearing) + p.z * Math.cos(arm.bearing)
    }));
    // Its far end lies square across the footway, from kerb to outer edge.
    const end = Math.max(...local.map(p => p.along));
    const across = local.filter(p => p.along > end - 0.01).map(p => p.across);
    expect(end).toBeGreaterThan(RADIUS + 3);
    expect(Math.min(...across.map(Math.abs))).toBeCloseTo(arm.halfWidth, 4);
    expect(Math.max(...across)).toBeCloseTo(arm.halfWidth + 3, 4);
  });

  it('paves the straight side of a T-junction in one piece', () => {
    const [east, south, west] = [0, Math.PI / 2, Math.PI].map(bearing => ({ bearing, halfWidth: 4 }));
    const v = vertices(createJunctionKerbs([east, south, west], RADIUS, 3)!);
    const north = v.filter(p => p.z < 0);
    expect(Math.min(...north.map(p => p.x))).toBeLessThan(-RADIUS);
    expect(Math.max(...north.map(p => p.x))).toBeGreaterThan(RADIUS);
    // Straight on: no arm, so nothing left open there.
    expect(north.some(p => Math.abs(p.x) < 0.8)).toBe(true);
  });

  it('skips a corner too tight to hold one', () => {
    // Two roads meeting at a shallow angle leave no room; forcing a kerb in
    // there produces a spike across both of them.
    const shallow: Arm[] = [
      { bearing: 0, halfWidth: 7 },
      { bearing: 0.08, halfWidth: 7 }
    ];
    const kerbs = createJunctionKerbs(shallow, 4, 3);

    if (kerbs) {
      for (const v of vertices(kerbs)) {
        expect(Number.isFinite(v.x + v.z)).toBe(true);
      }
    }
  });

  it('needs at least two arms to have a corner at all', () => {
    expect(createJunctionKerbs([crossroads()[0]], RADIUS, 3)).toBeNull();
  });

  it('lies flat, for the caller to place at kerb height', () => {
    for (const v of vertices(createJunctionKerbs(crossroads(), RADIUS, 3)!)) {
      expect(v.y).toBe(0);
    }
  });
});
