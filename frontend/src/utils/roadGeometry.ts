import * as THREE from 'three';
import { elevationAt } from './terrain';
import { levelAt, nearestCentre } from './corridor';

/** A point along a road, with the direction of travel there. */
export interface PathSample {
  point: THREE.Vector3;
  /** Unit direction in plan. */
  tangent: THREE.Vector2;
}

/**
 * Walk a road at fixed intervals of real distance.
 *
 * Street furniture used to be spaced by interpolating between the two
 * buildings a road connects, which is only the road itself when the road
 * happens to be straight. Anything that bent around a building left its lamps
 * and benches strung across open ground on the chord.
 *
 * @param spacing metres between samples, measured along the road
 */
export function sampleAlongPath(
  path: THREE.Vector3[],
  spacing: number
): PathSample[] {
  if (path.length < 2 || spacing <= 0) return [];

  const samples: PathSample[] = [];
  let distanceToNext = spacing;

  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1];
    const to = path[i];

    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const length = Math.hypot(dx, dz);
    if (length === 0) continue;

    const tangent = new THREE.Vector2(dx / length, dz / length);

    let along = distanceToNext;
    while (along <= length) {
      const t = along / length;
      samples.push({
        point: new THREE.Vector3(
          from.x + dx * t,
          from.y + (to.y - from.y) * t,
          from.z + dz * t
        ),
        tangent
      });
      along += spacing;
    }

    distanceToNext = along - length;
  }

  return samples;
}

/**
 * Build a flat road ribbon in the XZ plane.
 *
 * Roads were previously drawn with drei's `<Line>`, whose `lineWidth` is in
 * **screen pixels** unless `worldUnits` is set — so a "2.5 wide" main road was
 * 2.5 px on screen at every zoom level, never a carriageway. This emits real
 * geometry instead: a strip of quads centred on the path, `width` metres across,
 * lying flat on the ground so it reads as tarmac from any angle.
 *
 * @param points centre-line of the road, already in world space
 * @param width  carriageway width in metres
 * @param y      base height, or `null` to use each point's own y — which is how
 *               bridge decks ramp up and over a crossing rather than lying flat
 */
export function createRoadRibbon(
  points: THREE.Vector3[],
  width: number,
  y: number | null,
  /** Stretches to leave out, as planar distances along the path. */
  gaps: Array<[number, number]> = [],
  /**
   * Stretches where the road runs over others: there it clears each road
   * named by RAISE_BY times its tier, so a stack of three still lies at
   * three heights.
   */
  raised: Array<{ from: number; to: number; over: THREE.Vector3[]; tier: number }> = []
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  points = refine(points);

  const half = width / 2;
  const columns = 2 * Math.ceil(half / 2);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Perpendicular offset for each vertex, averaged between adjacent segments so
  // corners join without a visible notch.
  const offsets: THREE.Vector3[] = [];
  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];

    const dir = new THREE.Vector3().subVectors(next, prev);
    dir.y = 0;
    if (dir.lengthSq() === 0) dir.set(1, 0, 0);
    dir.normalize();

    // Right-hand normal in the ground plane.
    offsets.push(new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(half));
  }

  let travelled = 0;
  // Planar, matching how the gaps are measured.
  let along = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const o = offsets[i];

    /*
      Both edges used to take the centre-line's height, which makes the
      carriageway a horizontal strip. On a cross-slope the ground tilts under it
      and the road is buried on the uphill side and left in the air on the
      downhill one — up to two thirds of a metre on this terrain, against a
      surface offset of eight centimetres.

      Each edge now takes its own ground height. `lift` fades that out as the
      road climbs a bridge ramp, because a deck really is flat across its width.
    */
    // The crown too is never below the ground: between road samples the
    // mesh can bulge above the straight line joining them.
    const height = y ?? levelAt(p, p.x, p.z);

    /*
      Columns no more than two metres apart, always with one on the crown. With
      only the kerbs and the crown, each half of the carriageway was one flat
      chord up to seven metres wide, and the ground bulged through by a
      centimetre or two wherever the terrain mesh creased under it.
    */
    const covering = raised.filter(r => along >= r.from && along <= r.to);
    for (let column = 0; column <= columns; column++) {
      const t = (2 * column) / columns - 1;
      const x = p.x + o.x * t;
      const z = p.z + o.z * t;
      const h = t === 0 ? height : y === null ? levelAt(p, x, z) : height;
      /*
        Clearing the other road's own level, not just rising a fixed step:
        two roads each tilt with the ground under their own centre-line, and
        a few centimetres of difference in cross-fall cancelled a fixed step.
      */
      const tier = Math.max(0, ...covering.map(r => r.tier));
      let lifted = h + RAISE_BY * tier;
      for (const r of covering) {
        const centre = nearestCentre([r.over], x, z);
        if (centre) lifted = Math.max(lifted, levelAt(centre, x, z) + RAISE_BY * tier);
      }
      positions.push(x, lifted, z);
    }

    if (i > 0) travelled += points[i].distanceTo(points[i - 1]);
    // V runs along the road in metres so any future texture tiles at real scale.
    for (let column = 0; column <= columns; column++) uvs.push(column / columns, travelled);

    if (i < points.length - 1) {
      const step = Math.hypot(points[i + 1].x - p.x, points[i + 1].z - p.z);
      const middle = along + step / 2;
      if (!gaps.some(([from, to]) => middle >= from && middle <= to)) {
        for (let column = 0; column < columns; column++) {
          const a = i * (columns + 1) + column;
          const b = a + columns + 1;
          indices.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
      along += step;
    }
  }

  if (indices.length === 0) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * A strip running alongside a road — a footway, a verge, a hard shoulder.
 *
 * Built from the *road's* centreline rather than from its own, which is the
 * whole point. Handing an already-offset line to `createRoadRibbon` makes
 * every height decision relative to that offset line, and on a cross-slope the
 * ground beside a road is nowhere near the road's own level: each sample then
 * independently floated or sank depending on the local fall, and the pavement
 * came out as a torn, serrated strip once real terrain was loaded.
 *
 * Measuring from the carriageway instead ties the strip to the thing it is
 * attached to, exactly as the road's own edges are.
 *
 * @param inner signed distance from the centreline to the kerb.
 * @param outer signed distance to the far edge. Same sign as `inner`.
 * @param lift height of the kerb above the carriageway. The outer edge meets
 *   the ground, giving the cross-fall a pavement has for drainage anyway.
 */
/*
  Three columns, not two: the kerb face, the kerb top, and the outer edge.

  The footway's inner edge stands `lift` above the carriageway edge beside it,
  and nothing used to close the gap between them — a 0.12 m slot running the
  full length of both sides of every road, open to the sky and open to whatever
  was under the terrain. A kerb is a face, not just a step in the levels.
*/
export function createSideRibbon(
  points: THREE.Vector3[],
  inner: number,
  outer: number,
  lift: number,
  /** Stretches to leave out, as planar distances along the path - junctions. */
  gaps: Array<[number, number]> = []
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  points = refine(points);

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let travelled = 0;
  // Planar, matching how the gaps are measured.
  let along = 0;

  for (let i = 0; i < points.length; i++) {
    const previous = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];

    const dir = new THREE.Vector3().subVectors(next, previous);
    dir.y = 0;
    if (dir.lengthSq() === 0) dir.set(1, 0, 0);
    dir.normalize();

    // Right-hand normal in the ground plane.
    const nx = -dir.z;
    const nz = dir.x;
    const p = points[i];

    const innerX = p.x + nx * inner;
    const innerZ = p.z + nz * inner;
    const outerX = p.x + nx * outer;
    const outerZ = p.z + nz * outer;

    const kerbFoot = levelAt(p, innerX, innerZ);

    positions.push(innerX, kerbFoot, innerZ);
    positions.push(innerX, kerbFoot + lift, innerZ);
    positions.push(outerX, levelAt(p, outerX, outerZ), outerZ);

    if (i > 0) travelled += points[i].distanceTo(points[i - 1]);
    uvs.push(0, travelled, 0, travelled, 1, travelled);

    if (i < points.length - 1) {
      const step = Math.hypot(points[i + 1].x - p.x, points[i + 1].z - p.z);
      const middle = along + step / 2;
      if (!gaps.some(([from, to]) => middle >= from && middle <= to)) {
        for (let column = 0; column < 2; column++) {
          const a = i * 3 + column;
          const b = a + 3;
          // Wound to face up on either side. Wound one way only, the
          // footway on one side of every street faced down and was never drawn.
          if (outer > inner) indices.push(a, a + 1, b, a + 1, b + 1, b);
          else indices.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
      along += step;
    }
  }

  if (indices.length === 0) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * The structure carrying a road across a span.
 *
 * Sized to the whole corridor, not the carriageway. Away from a bridge the
 * footway is held up by the embankment; over the span that embankment is
 * deliberately gapped, so whatever passes beneath can pass — and nothing
 * replaced it. Two and a half metres of pavement each side hung in the air,
 * outside the parapet, five and a half metres up.
 *
 * A soffit and two fascias. The top is already there: the carriageway ribbon
 * and the footways lie on it.
 *
 * @param halfWidth to the outer edge of the corridor, not the kerb.
 */
export function createDeckSlab(
  points: THREE.Vector3[],
  halfWidth: number,
  thickness: number
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;

  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < points.length; i++) {
    const previous = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];

    const dir = new THREE.Vector3().subVectors(next, previous);
    dir.y = 0;
    if (dir.lengthSq() === 0) dir.set(1, 0, 0);
    dir.normalize();

    const nx = -dir.z * halfWidth;
    const nz = dir.x * halfWidth;
    const p = points[i];
    const soffit = p.y - thickness;

    // Left fascia top and foot, then right foot and top: a U in section.
    positions.push(p.x + nx, p.y, p.z + nz);
    positions.push(p.x + nx, soffit, p.z + nz);
    positions.push(p.x - nx, soffit, p.z - nz);
    positions.push(p.x - nx, p.y, p.z - nz);

    if (i < points.length - 1) {
      for (let face = 0; face < 3; face++) {
        const a = i * 4 + face;
        const b = a + 4;
        indices.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * The bank of earth carrying a road that sits above the ground beside it.
 *
 * Roads are graded entirely on fill — a cutting would have to be excavated out
 * of the ground mesh, and a half-metre trench is finer than that mesh can
 * represent. So a regraded road stands proud of the hillside, by three metres
 * in places, and something has to hold it up.
 *
 * Drawn with the road rather than carved into the landscape, which is the
 * whole point: it can be as fine as it needs to be, and it cannot disagree
 * with the terrain because it starts from it.
 *
 * @param inner signed distance from the centreline to the top of the bank.
 * @param batter horizontal run per metre of height on the face.
 */
export function createEmbankment(
  points: THREE.Vector3[],
  inner: number,
  batter: number,
  /**
   * Stretches to leave open, as distances along the path.
   *
   * Where a road is spanning rather than standing: a bridge is carried on
   * piers so that whatever passes beneath it can pass. Banking up the *whole*
   * road fills that gap in — but leaving the whole road unbanked is no better,
   * because a bridge's approach ramps are ninety metres of embankment either
   * side and without them the road runs through the air on nothing.
   */
  gaps: Array<[number, number]> = [],
  /**
   * How far out from the centre-line the toe may reach at a point, given the
   * outward direction - where another road's corridor begins. Past it the bank
   * steepens into a wall rather than spill across that road.
   */
  toeLimit?: (x: number, z: number, nx: number, nz: number, reach: number) => number
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  points = refine(points);

  const positions: number[] = [];
  const indices: number[] = [];
  let travelled = 0;
  let anyHeight = false;

  const profile = points.map((p, i) => {
    const previous = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];

    const dir = new THREE.Vector3().subVectors(next, previous);
    dir.y = 0;
    if (dir.lengthSq() === 0) dir.set(1, 0, 0);
    dir.normalize();

    const nx = -dir.z;
    const nz = dir.x;

    const topX = p.x + nx * inner;
    const topZ = p.z + nz * inner;
    /*
      The bank starts where the footway ends, so it takes its height from the
      same function the footway's outer edge does.

      It used to take the centre-line's height, `p.y`, and apply it a full
      half-width plus pavement out to the side. Those are the same number only
      on level ground: across a side-hill the footway follows the cross-fall
      while the bank stayed flat, so on the uphill side the top of the bank sat
      as much as 1.6 m under the hillside — a sliver of buried geometry
      shimmering along the kerb line for the length of the road.
    */
    const topY = levelAt(p, topX, topZ);

    // How far the bank has to reach out to meet the ground at its own slope.
    const lift = Math.max(0, topY - elevationAt(topX, topZ));
    if (lift > 0.15) anyHeight = true;

    let toe = inner + Math.sign(inner) * Math.max(0.2, lift * batter);
    if (toeLimit && lift > 0.15) {
      const side = Math.sign(inner);
      const limit = toeLimit(p.x, p.z, nx * side, nz * side, Math.abs(toe));
      toe = side * Math.max(Math.abs(inner) + 0.05, Math.min(Math.abs(toe), limit));
    }
    return { nx, nz, topX, topY, topZ, toe: Math.abs(toe) };
  });

  // Drawn in towards a building at 45 degrees. Jumping straight to its wall
  // stretched the bank across ground that then showed through it.
  const reach = (i: number, from: number) => {
    const step = Math.hypot(points[i].x - points[from].x, points[i].z - points[from].z);
    profile[i].toe = Math.min(profile[i].toe, profile[from].toe + step);
  };
  for (let i = 1; i < points.length; i++) reach(i, i - 1);
  for (let i = points.length - 2; i >= 0; i--) reach(i, i + 1);

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const { nx, nz, topX, topY, topZ } = profile[i];
    const toe = Math.sign(inner) * profile[i].toe;
    const toeX = p.x + nx * toe;
    const toeZ = p.z + nz * toe;

    positions.push(topX, topY, topZ);
    // A centimetre and a half proud: the toe is straight between samples and
    // the ground creases under it, so a toe laid exactly on it dipped in.
    positions.push(toeX, elevationAt(toeX, toeZ) + 0.015, toeZ);

    if (i < points.length - 1) {
      // Planar, matching how the spans being compared against are measured.
      const step = Math.hypot(
        points[i + 1].x - points[i].x, points[i + 1].z - points[i].z
      );
      const middle = travelled + step / 2;

      if (!gaps.some(([from, to]) => middle >= from && middle <= to)) {
        const a = i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }

      travelled += step;
    }
  }

  // A road lying on the ground needs no bank; drawing a zero-width sliver
  // along every street is a mesh per road for nothing.
  if (!anyHeight || indices.length === 0) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

const DISC_SPACING = 1;

/** How far a carriageway rises where it runs over a road that gives way to it. */
export const RAISE_BY = 0.04;

/**
 * The path with extra points every couple of metres, interpolated.
 *
 * Roads are sampled every eight metres, and every strip built along one is
 * straight between samples while the ground under it creases every ten: the
 * hillside showed through carriageway edges, footways and bank toes by up to
 * nine centimetres between samples. The centre-line itself is unchanged - the
 * new points lie on it - so vehicles and gaps measured along it still agree.
 */
export function refine(points: THREE.Vector3[], spacing = 2): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < points.length; i++) {
    if (i > 0) {
      const a = points[i - 1];
      const b = points[i];
      const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / spacing);
      for (let k = 1; k < steps; k++) out.push(a.clone().lerp(b, k / steps));
    }
    out.push(points[i]);
  }
  return out;
}

/**
 * Overlap of two carriageways crossing at an angle reaches out to the far
 * corner of the parallelogram they share - past either road's own edge at an
 * oblique crossing. The junction surface has to reach it, or the two tarmacs
 * show side by side at one height and flicker.
 */
export function crossingOverlapRadius(halfA: number, halfB: number, angle: number): number {
  const sin = Math.max(0.35, Math.abs(Math.sin(angle)));
  const cos = Math.abs(Math.cos(angle));
  return Math.sqrt(halfA * halfA + halfB * halfB + 2 * halfA * halfB * cos) / sin;
}

/** Lawn radius of a park, and the path ringing it. */
export const PARK_LAWN_RADIUS = 30;
export const PARK_PATH_WIDTH = 2.5;

/**
 * Outer radius of a park's path, shrunk so neighbouring parks meet rather than
 * overlap: two lawns laid over each other at one height have nothing to
 * choose between them and flicker.
 */
export function parkOuterRadius(park: { id: string; position: number[] }, parks: Array<{ id: string; position: number[] }>): number {
  let outer = PARK_LAWN_RADIUS + PARK_PATH_WIDTH;
  for (const other of parks) {
    if (other.id === park.id) continue;
    const d = Math.hypot(other.position[0] - park.position[0], other.position[2] - park.position[2]);
    outer = Math.min(outer, d / 2);
  }
  return Math.max(PARK_PATH_WIDTH * 2, outer);
}

/**
 * A disc or annulus of ground that follows the terrain under it.
 *
 * A park was drawn as a flat 60 m circle sitting at one height. On this ground
 * that misses the real surface by well over a metre at the rim — the lawn cut
 * into the hillside on one side and hung off it on the other.
 *
 * Vertices are returned relative to `baseY`, because the mesh is drawn inside a
 * group already standing at the park's own level.
 *
 * @param inner 0 for a solid disc, or the hole radius for a ring
 */
export function createTerrainDisc(
  centreX: number,
  centreZ: number,
  inner: number,
  outer: number,
  baseY: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];

  /*
    Vertices every metre. The ground mesh is planar only within
    each ten metre triangle, and a disc vertex every five metres chorded
    straight across its creases: the hillside stood up to ten centimetres
    proud of a lawn lying three above it.
  */
  const segments = Math.max(48, Math.ceil((2 * Math.PI * outer) / DISC_SPACING));
  const ringCount = Math.max(1, Math.ceil((outer - inner) / DISC_SPACING));

  for (let r = 0; r <= ringCount; r++) {
    const radius = inner + ((outer - inner) * r) / ringCount;
    for (let s = 0; s <= segments; s++) {
      const angle = (s / segments) * Math.PI * 2;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      positions.push(x, elevationAt(centreX + x, centreZ + z) - baseY, z);
    }
  }

  const perRing = segments + 1;
  for (let r = 0; r < ringCount; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * perRing + s;
      const b = a + perRing;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Dashed centre-line for a road, as short ribbon segments.
 * Returns null when the road is too narrow to be worth marking.
 *
 * @param offset height *above the road surface*, not above sea level. It used
 *   to be an absolute height, which was indistinguishable while the world was
 *   flat and buried every marking the moment the ground had relief.
 */
export function createCentreLine(
  points: THREE.Vector3[],
  offset: number,
  dashLength = 3,
  gapLength = 4,
  markingWidth = 0.15,
  /** Stretches to leave unpainted, as planar distances along the path. */
  gaps: Array<[number, number]> = []
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;

  // Planar distance along the polyline, to find which stretch a dash is in.
  const along = [0];
  for (let i = 1; i < points.length; i++) {
    along.push(along[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  }
  const alongAt = (x: number, z: number) => {
    let best = Infinity;
    let result = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const lengthSq = dx * dx + dz * dz;
      const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lengthSq));
      const d = Math.hypot(x - (a.x + t * dx), z - (a.z + t * dz));
      if (d < best) { best = d; result = along[i] + t * Math.sqrt(lengthSq); }
    }
    return result;
  };

  const curve = new THREE.CatmullRomCurve3(points);
  const total = curve.getLength();
  if (total < dashLength * 2) return null;

  const segments: THREE.BufferGeometry[] = [];
  const stride = dashLength + gapLength;

  for (let d = gapLength; d + dashLength < total; d += stride) {
    const a = curve.getPointAt(d / total);
    const b = curve.getPointAt((d + dashLength) / total);

    if (gaps.length) {
      const m = alongAt((a.x + b.x) / 2, (a.z + b.z) / 2);
      if (gaps.some(([from, to]) => m >= from && m <= to)) continue;
    }

    // Painted onto the carriageway, so it rides whatever height the road is at.
    a.y += offset;
    b.y += offset;

    const dash = createRoadRibbon([a, b], markingWidth, null);
    if (dash) segments.push(dash);
  }

  if (segments.length === 0) return null;

  // Merge manually: all segments share the same attribute layout.
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vertexOffset = 0;

  for (const seg of segments) {
    const pos = seg.getAttribute('position');
    const uv = seg.getAttribute('uv');
    const idx = seg.getIndex();

    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      uvs.push(uv.getX(i), uv.getY(i));
    }
    if (idx) {
      for (let i = 0; i < idx.count; i++) indices.push(idx.getX(i) + vertexOffset);
    }
    vertexOffset += pos.count;
    seg.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setIndex(indices);
  merged.computeVertexNormals();
  return merged;
}

/** Every triangle split into a grid of pieces no longer than `size` a side. */
export function subdivide(geometry: THREE.BufferGeometry, size: number): THREE.BufferGeometry {
  const source = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = source.attributes.position;
  const out: number[] = [];
  const v = (i: number) => new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i));

  for (let t = 0; t < p.count; t += 3) {
    const [a, b, c] = [v(t), v(t + 1), v(t + 2)];
    const n = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / size));
    // Barycentric grid point (i, j) of n steps.
    const at = (i: number, j: number) =>
      a.clone().multiplyScalar(1 - (i + j) / n).addScaledVector(b, i / n).addScaledVector(c, j / n);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n - i; j++) {
        for (const q of [at(i, j), at(i + 1, j), at(i, j + 1)]) out.push(q.x, q.y, q.z);
        if (i + j < n - 1) {
          for (const q of [at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]) out.push(q.x, q.y, q.z);
        }
      }
    }
  }

  if (source !== geometry) source.dispose();
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  return result;
}
