import { describe, it, expect, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  createRoadRibbon, createCentreLine, createTerrainDisc,
  sampleAlongPath, createEmbankment, createDeckSlab, createSideRibbon
} from './roadGeometry';
import { levelAt, corridorSection } from './corridor';
import { elevationAt, slopeAt, setHeightfield } from './terrain';
import { ROAD_SURFACE_Y, ROAD_WIDTH } from './scale';
import { BRIDGE_CLEARANCE } from './roadCrossings';

/** A stretch of road lying on the ground, running east across a slope. */
/** Level measured ground, so a bank's height is exactly what it was given. */
const flatGround = (height: number) => {
  const size = 41;
  const extentM = 800;
  return {
    extentM, size, spacingM: (2 * extentM) / (size - 1),
    heights: new Float32Array(size * size).fill(height)
  };
};

/** Ground falling *along* the road, so a bank's toe has to track it. */
const slopeAlong = (grade: number) => {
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

function groundLevelPath(fromX: number, toX: number, z: number, step = 8) {
  const points: THREE.Vector3[] = [];
  for (let x = fromX; x <= toX; x += step) {
    points.push(new THREE.Vector3(x, elevationAt(x, z) + ROAD_SURFACE_Y, z));
  }
  return points;
}

/** Every vertex's height above the true ground beneath it. */
function heightsAboveGround(geometry: THREE.BufferGeometry): number[] {
  const position = geometry.getAttribute('position');
  const out: number[] = [];
  for (let i = 0; i < position.count; i++) {
    out.push(position.getY(i) - elevationAt(position.getX(i), position.getZ(i)));
  }
  return out;
}

/** Somewhere the ground is meaningfully tilted, so the test has a cross-slope. */
function steepestZ(atX: number): number {
  let best = { slope: 0, z: 0 };
  for (let z = -400; z <= 400; z += 5) {
    const slope = slopeAt(atX, z);
    if (slope > best.slope) best = { slope, z };
  }
  return best.z;
}

describe('createRoadRibbon on sloping ground', () => {
  const z = steepestZ(0);
  const path = groundLevelPath(-120, 120, z);

  it('has a cross-slope worth testing', () => {
    expect(slopeAt(0, z)).toBeGreaterThan(0.02);
  });

  it('keeps both kerbs on the ground, not just the centre-line', () => {
    /*
      The regression: both edges took the centre-line's height, so a wide
      carriageway was a horizontal strip over tilting ground — buried on the
      uphill side, hanging in the air on the downhill one.
    */
    const ribbon = createRoadRibbon(path, 19, null)!;
    // Points added between road samples sit on the straight line joining them,
    // which over a curving hillside is a few millimetres proud, never under.
    for (const above of heightsAboveGround(ribbon)) {
      expect(above).toBeGreaterThanOrEqual(ROAD_SURFACE_Y - 1e-6);
      expect(above).toBeLessThan(ROAD_SURFACE_Y + 0.005);
    }
  });

  it('gets no worse as the road gets wider', () => {
    const wide = createRoadRibbon(path, 40, null)!;
    const error = Math.max(
      ...heightsAboveGround(wide).map(h => Math.abs(h - ROAD_SURFACE_Y))
    );
    expect(error).toBeLessThan(0.01);
  });

  it('still spans the full width', () => {
    // Eleven columns per point at this width, under two metres apart, so the
    // full width is the first to the last and the crown is the sixth.
    const ribbon = createRoadRibbon(path, 19, null)!;
    const position = ribbon.getAttribute('position');

    let widest = 0;
    for (let i = 0; i < position.count; i += 11) {
      widest = Math.max(widest, Math.hypot(
        position.getX(i) - position.getX(i + 10),
        position.getZ(i) - position.getZ(i + 10)
      ));
    }
    expect(widest).toBeCloseTo(19, 1);
  });

  it('carries a crown between the two kerbs', () => {
    /*
      Why the middle column exists. Two edges alone make the carriageway a flat
      chord fourteen metres across, and ground that rises between them pokes
      through the tarmac.
    */
    const ribbon = createRoadRibbon(path, 19, null)!;
    const position = ribbon.getAttribute('position');

    for (let i = 0; i < position.count; i += 11) {
      const middleX = (position.getX(i) + position.getX(i + 10)) / 2;
      const middleZ = (position.getZ(i) + position.getZ(i + 10)) / 2;
      expect(position.getX(i + 5)).toBeCloseTo(middleX, 5);
      expect(position.getZ(i + 5)).toBeCloseTo(middleZ, 5);
    }
  });

  it('leaves an explicit height alone', () => {
    // A constant y means "draw it flat here", and must not be overridden.
    const flat = createRoadRibbon(path, 19, 5)!;
    const position = flat.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      expect(position.getY(i)).toBe(5);
    }
  });
});

describe('createRoadRibbon on a bridge deck', () => {
  const z = steepestZ(0);

  /** The same road, lifted onto a deck well clear of the ground. */
  const deckPath = groundLevelPath(-120, 120, z).map(
    p => new THREE.Vector3(p.x, p.y + BRIDGE_CLEARANCE, p.z)
  );

  it('stays flat across its width rather than following the valley', () => {
    // A deck is a structure, not a surface laid on the ground.
    const ribbon = createRoadRibbon(deckPath, 19, null)!;
    const position = ribbon.getAttribute('position');

    for (let i = 0; i < position.count; i += 11) {
      for (let column = 1; column < 11; column++) {
        expect(position.getY(i)).toBeCloseTo(position.getY(i + column), 6);
      }
    }
  });

  it('keeps its clearance above the ground', () => {
    const ribbon = createRoadRibbon(deckPath, 19, null)!;
    for (const above of heightsAboveGround(ribbon)) {
      expect(above).toBeGreaterThan(1.5);
    }
  });
});

describe('createCentreLine', () => {
  const z = steepestZ(0);
  const path = groundLevelPath(-120, 120, z);

  it('paints the marking onto the road, not at sea level', () => {
    /*
      The offset used to be an absolute height, which is indistinguishable from
      an offset while the world is flat — and buries every marking under the
      hillside the moment it isn't.
    */
    const markings = createCentreLine(path, 0.04)!;
    for (const above of heightsAboveGround(markings)) {
      expect(above).toBeGreaterThan(ROAD_SURFACE_Y);
      expect(above).toBeLessThan(ROAD_SURFACE_Y + 0.2);
    }
  });

  it('returns nothing for a road too short to mark', () => {
    expect(createCentreLine(groundLevelPath(0, 4, z), 0.04)).toBeNull();
  });
});

describe('createTerrainDisc', () => {
  const centre = { x: 0, z: steepestZ(0) };
  const level = elevationAt(centre.x, centre.z);

  it('follows the ground right out to the rim', () => {
    // A flat 60 m circle missed the real surface by over a metre at the edge.
    const disc = createTerrainDisc(centre.x, centre.z, 0, 30, level);
    const position = disc.getAttribute('position');

    for (let i = 0; i < position.count; i++) {
      const worldY = level + position.getY(i);
      const ground = elevationAt(centre.x + position.getX(i), centre.z + position.getZ(i));
      expect(worldY).toBeCloseTo(ground, 5);
    }
  });

  it('covers the full radius', () => {
    const disc = createTerrainDisc(centre.x, centre.z, 0, 30, level);
    const position = disc.getAttribute('position');

    let furthest = 0;
    for (let i = 0; i < position.count; i++) {
      furthest = Math.max(furthest, Math.hypot(position.getX(i), position.getZ(i)));
    }
    expect(furthest).toBeCloseTo(30, 1);
  });

  it('leaves a hole when given an inner radius', () => {
    const ring = createTerrainDisc(centre.x, centre.z, 30, 32.5, level);
    const position = ring.getAttribute('position');

    let nearest = Infinity;
    for (let i = 0; i < position.count; i++) {
      nearest = Math.min(nearest, Math.hypot(position.getX(i), position.getZ(i)));
    }
    expect(nearest).toBeCloseTo(30, 1);
  });

  it('produces a complete, closed surface', () => {
    const disc = createTerrainDisc(centre.x, centre.z, 0, 30, level);
    expect(disc.getIndex()!.count % 3).toBe(0);
    expect(disc.getIndex()!.count).toBeGreaterThan(0);
  });
});

describe('sampleAlongPath', () => {
  const straight = [
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(100, 0, 0)
  ];

  it('spaces samples by real distance along the road', () => {
    const samples = sampleAlongPath(straight, 10);
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i].point.distanceTo(samples[i - 1].point)).toBeCloseTo(10, 6);
    }
  });

  it('keeps spacing across a corner, not per segment', () => {
    /*
      The point of measuring along the road: an L-shaped route must not restart
      its spacing at the bend, or furniture bunches up at every corner.
    */
    const bend = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(25, 0, 0),
      new THREE.Vector3(25, 0, 60)
    ];
    const samples = sampleAlongPath(bend, 10);

    let walked = 0;
    for (let i = 1; i < samples.length; i++) {
      walked = samples[i].point.distanceTo(samples[i - 1].point);
      // Straight-line distance across the corner is slightly under the arc.
      expect(walked).toBeGreaterThan(7);
      expect(walked).toBeLessThanOrEqual(10.001);
    }
    expect(samples.length).toBeGreaterThan(6);
  });

  it('follows a curve rather than cutting the chord', () => {
    // A road that bows out; every sample must sit on it, not on the shortcut.
    const curve: THREE.Vector3[] = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      curve.push(new THREE.Vector3(t * 200, 0, Math.sin(t * Math.PI) * 40));
    }

    for (const { point } of sampleAlongPath(curve, 15)) {
      // Distance to the straight line z = 0 is how far off-chord it sits.
      const nearest = curve.reduce((best, p) =>
        Math.hypot(p.x - point.x, p.z - point.z) <
        Math.hypot(best.x - point.x, best.z - point.z) ? p : best);
      expect(Math.hypot(nearest.x - point.x, nearest.z - point.z)).toBeLessThan(8);
    }
  });

  it('reports the direction of travel at each sample', () => {
    const samples = sampleAlongPath(straight, 20);
    for (const { tangent } of samples) {
      expect(tangent.length()).toBeCloseTo(1, 6);
      expect(tangent.x).toBeCloseTo(1, 6);
    }
  });

  it('turns the tangent with the road', () => {
    const bend = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(50, 0, 0),
      new THREE.Vector3(50, 0, 50)
    ];
    const samples = sampleAlongPath(bend, 10);
    const first = samples[0].tangent;
    const last = samples[samples.length - 1].tangent;
    expect(Math.abs(first.dot(last))).toBeLessThan(0.01);   // perpendicular
  });

  it('carries the road height, so furniture rides a bridge deck', () => {
    const ramp = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(100, 6, 0)
    ];
    for (const { point } of sampleAlongPath(ramp, 25)) {
      expect(point.y).toBeCloseTo(point.x * 0.06, 6);
    }
  });

  it('never places anything past the end of the road', () => {
    for (const { point } of sampleAlongPath(straight, 7)) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(100);
    }
  });

  it('handles degenerate input', () => {
    expect(sampleAlongPath([], 10)).toEqual([]);
    expect(sampleAlongPath([new THREE.Vector3()], 10)).toEqual([]);
    expect(sampleAlongPath(straight, 0)).toEqual([]);
    expect(sampleAlongPath(straight, 500)).toEqual([]);
  });
});

describe('levelAt', () => {
  const z = steepestZ(0);

  it('puts the kerb on the ground when the road is at grade', () => {
    const centre = new THREE.Vector3(0, elevationAt(0, z) + ROAD_SURFACE_Y, z);
    const beside = levelAt(centre, 0, z + 9);
    expect(beside).toBeCloseTo(elevationAt(0, z + 9) + ROAD_SURFACE_Y, 5);
  });

  it('keeps the kerb level with a bridge deck', () => {
    const centre = new THREE.Vector3(0, elevationAt(0, z) + 8, z);
    expect(levelAt(centre, 0, z + 9)).toBeCloseTo(centre.y, 6);
  });
});

describe('createEmbankment', () => {
  /*
    The bank of earth holding up a road graded above the ground beside it.

    Roads are graded entirely on fill, because a cutting would have to be
    excavated out of a ground mesh far too coarse to hold one. So the bank is
    drawn with the road — and the one place it must not be drawn is under a
    bridge, which is carried on piers precisely so the gap stays open.
  */
  const level = (height: number, length = 200) => {
    const path: THREE.Vector3[] = [];
    for (let x = 0; x <= length; x += 10) path.push(new THREE.Vector3(x, height, 0));
    return path;
  };

  const spread = (geometry: THREE.BufferGeometry) => {
    const position = geometry.attributes.position;
    let widest = 0;
    for (let i = 0; i < position.count; i++) {
      widest = Math.max(widest, Math.abs(position.getZ(i)));
    }
    return widest;
  };

  afterEach(() => setHeightfield(null));

  it('draws nothing for a road lying on the ground', () => {
    // A sliver of zero-height bank along every street is a mesh per road for
    // no visible gain.
    setHeightfield(flatGround(0));
    expect(createEmbankment(level(ROAD_SURFACE_Y), 7, 3)).toBeNull();
  });

  it('reaches further out the higher the road stands', () => {
    setHeightfield(flatGround(0));
    const low = createEmbankment(level(2), 7, 3)!;
    const high = createEmbankment(level(6), 7, 3)!;

    expect(spread(high)).toBeGreaterThan(spread(low));
  });

  it('meets the ground at its toe', () => {
    // A bank that stops short leaves the gap it was drawn to close.
    setHeightfield(flatGround(0));
    const geometry = createEmbankment(level(5), 7, 3)!;
    const position = geometry.attributes.position;

    // Odd vertices are the toe; they should be on the ground, not in the air.
    for (let i = 1; i < position.count; i += 2) {
      expect(Math.abs(position.getY(i))).toBeLessThan(0.05);
    }
  });

  it('follows the slope it is built on', () => {
    // A level road over falling ground: the bank deepens as the ground drops,
    // and its toe has to sit on that ground rather than at one height.
    setHeightfield(slopeAlong(0.15));
    const geometry = createEmbankment(level(20), 7, 3)!;
    const position = geometry.attributes.position;

    let lowest = Infinity;
    let highest = -Infinity;
    for (let i = 1; i < position.count; i += 2) {
      lowest = Math.min(lowest, position.getY(i));
      highest = Math.max(highest, position.getY(i));
    }
    // The toe tracks the terrain rather than sitting at one level.
    expect(highest - lowest).toBeGreaterThan(1);
  });

  it('would swallow whatever passes beneath a bridge', () => {
    /*
      Why a span must be left open. A deck five metres up battered at 3:1 puts
      fifteen metres of earth either side — straight over the road the bridge
      exists to clear. Choosing "bridge" looked like choosing "dam".
    */
    setHeightfield(flatGround(0));
    const deck = createEmbankment(level(5), 7, 3)!;

    expect(spread(deck)).toBeGreaterThan(ROAD_WIDTH.main);
  });

  it('leaves the span open while still carrying the ramps', () => {
    /*
      The other half of it. Dropping the bank from the whole road opened the
      gap and took the approach ramps with it — ninety metres either side of a
      bridge, running through the air on nothing.
    */
    setHeightfield(flatGround(0));
    const road = level(5, 400);
    const banked = createEmbankment(road, 7, 3, [[180, 220]])!;

    const position = banked.attributes.position;
    const index = banked.index!;

    let insideGap = 0;
    let outsideGap = 0;
    for (let t = 0; t < index.count; t += 3) {
      const x = position.getX(index.getX(t));
      // Strictly inside: the quads either side of the gap legitimately have a
      // vertex sitting on its boundary.
      if (x > 181 && x < 219) insideGap++;
      else if (x < 170 || x > 230) outsideGap++;
    }

    expect(insideGap).toBe(0);
    expect(outsideGap).toBeGreaterThan(0);
  });

  it('draws nothing when the gaps cover the whole road', () => {
    setHeightfield(flatGround(0));
    expect(createEmbankment(level(5, 100), 7, 3, [[-10, 200]])).toBeNull();
  });

  it('needs two points to build anything', () => {
    setHeightfield(flatGround(0));
    expect(createEmbankment([new THREE.Vector3(0, 5, 0)], 7, 3)).toBeNull();
  });
});

describe('createSideRibbon closes the kerb', () => {
  /*
    The footway's inner edge stands a kerb above the carriageway beside it, and
    nothing used to join the two — a 0.12 m slot running the full length of both
    sides of every road, open to whatever was under the terrain. A kerb is a
    face, not just a step in the levels.
  */
  const z = steepestZ(0);
  const path = groundLevelPath(-120, 120, z);
  const section = corridorSection('secondary');

  it('draws a face from the carriageway up to the footway', () => {
    const ribbon = createSideRibbon(path, section.kerb, section.edge, section.kerbHeight)!;
    const position = ribbon.getAttribute('position');

    // Three columns per point: kerb foot, kerb top, outer edge.
    for (let i = 0; i < position.count; i += 3) {
      const foot = i, top = i + 1;

      // The face is vertical: same ground position, kerbHeight apart.
      expect(position.getX(top)).toBeCloseTo(position.getX(foot), 6);
      expect(position.getZ(top)).toBeCloseTo(position.getZ(foot), 6);
      // Float32 positions, so to the micron rather than to six places.
      expect(position.getY(top) - position.getY(foot)).toBeCloseTo(section.kerbHeight, 5);
    }
  });

  it('faces up on both sides of the street', () => {
    // Built the same way round on each, one side faced down and was culled.
    for (const side of [1, -1]) {
      const normal = createSideRibbon(path, section.kerb * side, section.edge * side, section.kerbHeight)!
        .getAttribute('normal');
      // The outer edge belongs to the paving alone, not the kerb's face.
      for (let i = 2; i < normal.count; i += 3) expect(normal.getY(i), `side ${side}`).toBeGreaterThan(0.5);
    }
  });

  it('starts the face exactly where the carriageway ends', () => {
    // If the kerb foot and the road edge disagree, the slot is merely moved.
    const road = createRoadRibbon(path, section.carriagewayWidth, null)!;
    const ribbon = createSideRibbon(path, section.kerb, section.edge, section.kerbHeight)!;
    const rp = road.getAttribute('position');
    const sp = ribbon.getAttribute('position');

    for (let i = 0; i < sp.count / 3; i++) {
      // A 9 m road has seven columns; the last is the +offset side, matching a positive `inner`.
      expect(sp.getY(i * 3)).toBeCloseTo(rp.getY(i * 7 + 6), 6);
    }
  });

  it('still finishes at the outer edge, level with the embankment', () => {
    /*
      The other end of the section, and the one I got wrong first time: the
      footway falls back to carriageway level at its outer edge, which is
      exactly where the bank tops out. They already agreed — the open joint was
      at the kerb, not here. On fill, since a road lying on the ground has no
      bank to compare against.
    */
    const onFill = path.map(p => new THREE.Vector3(p.x, p.y + 3, p.z));
    const ribbon = createSideRibbon(onFill, section.kerb, section.edge, section.kerbHeight)!;
    const bank = createEmbankment(onFill, section.edge, section.batter)!;
    const sp = ribbon.getAttribute('position');
    const bp = bank.getAttribute('position');

    for (let i = 0; i < onFill.length; i++) {
      expect(sp.getY(i * 3 + 2)).toBeCloseTo(bp.getY(i * 2), 5);
    }
  });
});

describe('createDeckSlab', () => {
  /*
    Off a bridge the footway is carried by the embankment. Over the span that
    embankment is gapped so the road below can pass, and nothing replaced it —
    the deck was built to the carriageway alone, leaving 2.7 m of pavement each
    side cantilevered over a five-metre drop, outside the parapet.
  */
  const z = steepestZ(0);
  const deck = groundLevelPath(-60, 60, z).map(
    p => new THREE.Vector3(p.x, p.y + BRIDGE_CLEARANCE, p.z)
  );
  const section = corridorSection('secondary');

  it('spans the whole corridor, not just the carriageway', () => {
    const slab = createDeckSlab(deck, section.edge, 0.9)!;
    const position = slab.getAttribute('position');

    let widest = 0;
    for (let i = 0; i < position.count; i += 4) {
      widest = Math.max(widest, Math.hypot(
        position.getX(i) - position.getX(i + 3),
        position.getZ(i) - position.getZ(i + 3)
      ));
    }

    expect(widest).toBeCloseTo(section.width, 1);
    expect(widest).toBeGreaterThan(section.carriagewayWidth);
  });

  it('reaches out past the footway it carries', () => {
    const slab = createDeckSlab(deck, section.edge, 0.9)!;
    const position = slab.getAttribute('position');

    // Every footway vertex must have structure under it.
    const footway = createSideRibbon(deck, section.kerb, section.edge, section.kerbHeight)!;
    const fp = footway.getAttribute('position');

    let furthestFootway = 0;
    for (let i = 0; i < fp.count; i++) {
      furthestFootway = Math.max(furthestFootway, Math.hypot(fp.getX(i), fp.getZ(i)));
    }
    let furthestSlab = 0;
    for (let i = 0; i < position.count; i++) {
      furthestSlab = Math.max(furthestSlab, Math.hypot(position.getX(i), position.getZ(i)));
    }

    expect(furthestSlab).toBeGreaterThanOrEqual(furthestFootway - 0.01);
  });

  it('hangs its thickness below the running surface', () => {
    const slab = createDeckSlab(deck, section.edge, 0.9)!;
    const position = slab.getAttribute('position');

    for (let i = 0; i < position.count; i += 4) {
      // Column order is top, soffit, soffit, top.
      // Float32 positions, so to the micron rather than to six places.
      expect(position.getY(i) - position.getY(i + 1)).toBeCloseTo(0.9, 5);
      expect(position.getY(i + 3) - position.getY(i + 2)).toBeCloseTo(0.9, 5);
    }
  });

  it('needs two points to build anything', () => {
    expect(createDeckSlab([new THREE.Vector3(0, 5, 0)], 7, 0.9)).toBeNull();
  });
});

describe('corridorSection', () => {
  it('states the corridor once, so nothing has to re-derive it', () => {
    const section = corridorSection('secondary');
    expect(section.kerb).toBe(ROAD_WIDTH.secondary / 2);
    expect(section.edge).toBeGreaterThan(section.kerb);
    expect(section.width).toBe(section.edge * 2);
  });

  it('gives a wider road a wider footway', () => {
    expect(corridorSection('main').footwayWidth)
      .toBeGreaterThan(corridorSection('residential').footwayWidth);
  });
});

describe('levelAt never returns below the ground', () => {
  /*
    The invariant the whole model rests on, and now enforced in one place
    instead of remembered at each call site.

    A surface below the ground is a cutting. A cutting has to be excavated out
    of a ground mesh sampled every ten metres — far too coarse to hold one — so
    instead the hillside is simply drawn over the top of it. Three separate bugs
    have traced back to this: the buried embankment, the sunk junction platform,
    and the junction corners reaching onto higher verge.
  */

  /** Ground falling steeply *across* the road, so an edge can outrun the crown. */
  const slopeAcross = (grade: number) => {
    const size = 81;
    const extentM = 800;
    const spacingM = (2 * extentM) / (size - 1);
    const heights = new Float32Array(size * size);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        heights[row * size + col] = grade * (-extentM + row * spacingM);
      }
    }
    return { extentM, size, spacingM, heights };
  };

  afterEach(() => setHeightfield(null));

  it('lifts an offset that the hillside has risen above', () => {
    setHeightfield(slopeAcross(0.3));
    const section = corridorSection('main');

    // On heavy fill, so the corridor is held flat and the uphill edge would
    // otherwise be left several metres under the hill.
    const centre = new THREE.Vector3(0, elevationAt(0, 0) + 3, 0);
    const uphill = -section.edge;

    expect(levelAt(centre, 0, uphill))
      .toBeGreaterThanOrEqual(elevationAt(0, uphill) + ROAD_SURFACE_Y - 1e-6);
  });

  it('holds right across the corridor, both sides', () => {
    setHeightfield(slopeAcross(0.3));
    const section = corridorSection('main');
    const centre = new THREE.Vector3(0, elevationAt(0, 0) + 3, 0);

    for (let offset = -section.edge; offset <= section.edge; offset += 0.5) {
      expect(levelAt(centre, 0, offset), `offset ${offset}`)
        .toBeGreaterThanOrEqual(elevationAt(0, offset) + ROAD_SURFACE_Y - 1e-6);
    }
  });

  it('leaves a road lying on level ground exactly where it is', () => {
    // The guard must not quietly lift every road by rounding it upward.
    setHeightfield(flatGround(4));
    const centre = new THREE.Vector3(0, 4 + ROAD_SURFACE_Y, 0);
    expect(levelAt(centre, 0, 7)).toBeCloseTo(4 + ROAD_SURFACE_Y, 6);
  });
});
