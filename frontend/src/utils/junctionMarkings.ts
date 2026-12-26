import * as THREE from 'three';


/**
 * The paint on a signalised junction.
 *
 * A crossroads was a plain disc of tarmac with a white bar on each approach.
 * Real ones carry the two markings every driver and pedestrian actually reads:
 * a stop bar saying where to wait, and a crossing saying where it is safe to
 * walk. Both already exist in the model — the vehicle layer holds traffic at a
 * stop line, and the footways run to the kerb on either side — so painting
 * them is a matter of drawing what the simulation is already doing rather than
 * adding decoration.
 *
 * Everything is merged into one geometry per junction. A crossing has around
 * forty bars across its four arms, and a mesh apiece would put a few hundred
 * draw calls on a city of a dozen junctions.
 */

export interface Arm {
  /** Direction pointing away from the junction, radians in the x/z plane. */
  bearing: number;
  /** Half the carriageway width on this arm. */
  halfWidth: number;
  /** Out to the far side of its footway. */
  edge?: number;
  /**
   * Lanes on the approach.
   *
   * Taken from the same table the capacity model uses, so the arrows painted
   * on a road describe the lanes the assignment is charging traffic for rather
   * than a number invented for the picture.
   */
  lanes?: number;
}

/** How far the stop bar sits from the junction centre, as a share of its size. */
export const STOP_BAR_SETBACK = 1.05;

/** Depth of the crossing measured along the direction of travel. */
export const CROSSING_DEPTH = 3;

/** Width of one painted bar, and the gap between them. */
const BAR_WIDTH = 0.55;
const BAR_GAP = 0.65;

/** Thickness of the stop bar itself. */
const STOP_BAR_DEPTH = 0.5;

/** How far behind the stop bar the lane arrows sit. */
const ARROW_SETBACK = 6;

/** Length of the hatched island on the approach. */
const ISLAND_LENGTH = 14;

/**
 * A rectangle of paint lying on the road.
 *
 * @param along distance from the junction centre to the middle of the patch.
 * @param across lateral offset from the road's centreline.
 * @param length size in the direction of travel.
 * @param width size across the road.
 */
function quad(
  bearing: number,
  along: number,
  across: number,
  length: number,
  width: number,
  positions: number[],
  indices: number[],
  /** Rotation of the patch about its own centre, relative to the arm. */
  turn = 0
): void {
  // Unit vectors along the patch and across it, turned within the arm's frame.
  const ax = Math.cos(bearing + turn);
  const az = Math.sin(bearing + turn);
  const cx = -az;
  const cz = ax;

  // The patch's *position* is still measured in the arm's own frame, so a
  // rotated bar can be placed by distance along the road as usual.
  const px = Math.cos(bearing);
  const pz = Math.sin(bearing);

  const centreX = px * along - pz * across;
  const centreZ = pz * along + px * across;

  const halfLength = length / 2;
  const halfWidth = width / 2;

  const base = positions.length / 3;
  for (const [l, w] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    positions.push(
      centreX + ax * halfLength * l + cx * halfWidth * w,
      0,
      centreZ + az * halfLength * l + cz * halfWidth * w
    );
  }
  indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}


/** A triangle given in the arm's own frame, as (along, across) pairs. */
function tri(
  bearing: number,
  corners: Array<[number, number]>,
  positions: number[],
  indices: number[]
): void {
  const px = Math.cos(bearing);
  const pz = Math.sin(bearing);
  const base = positions.length / 3;

  for (const [along, across] of corners) {
    positions.push(px * along - pz * across, 0, pz * along + px * across);
  }
  indices.push(base, base + 1, base + 2);
}

/** Shaft width of a painted arrow, and the span of its head. */
const ARROW_SHAFT = 0.5;
const ARROW_HEAD_HALF = 0.75;
const ARROW_HEAD_LENGTH = 1.6;

/**
 * A lane arrow, painted on the approach.
 *
 * `turn` bends the arrow towards the road's centreline, which is the movement
 * that has to cross the junction and the one worth marking. Which hand that is
 * depends on the side of the road a country drives on, and this model has
 * never committed to one — so it is described by where it points rather than
 * by being called left or right.
 */
export function laneArrow(
  bearing: number,
  along: number,
  across: number,
  kind: 'ahead' | 'turn',
  positions: number[],
  indices: number[]
): void {
  // Towards the centreline, whichever side of it this lane sits on.
  const inward = across >= 0 ? -1 : 1;

  /*
    An arm's bearing points *away* from the junction, and the traffic reading
    these arrows is coming the other way. So every distance along the arm is
    negated: the head goes nearer the junction than the shaft.

    Drawn the other way round, the arrows pointed back up the road at the
    traffic instead of the way it was going.
  */
  const ahead = -1;

  if (kind === 'ahead') {
    quad(bearing, along - ahead * 0.6, across, 3.4, ARROW_SHAFT, positions, indices);
    tri(bearing, [
      [along + ahead * (1.1 + ARROW_HEAD_LENGTH), across],
      [along + ahead * 1.1, across - ARROW_HEAD_HALF],
      [along + ahead * 1.1, across + ARROW_HEAD_HALF]
    ], positions, indices);
    return;
  }

  // Stem, then the elbow turning across, then a head pointing that way.
  quad(bearing, along - ahead * 1.0, across, 2.6, ARROW_SHAFT, positions, indices);
  quad(
    bearing, along + ahead * 0.3, across + inward * 0.9,
    1.8, ARROW_SHAFT, positions, indices, Math.PI / 2
  );
  tri(bearing, [
    [along + ahead * 0.3, across + inward * (1.8 + ARROW_HEAD_LENGTH)],
    [along + ahead * 0.3 - ARROW_HEAD_HALF, across + inward * 1.8],
    [along + ahead * 0.3 + ARROW_HEAD_HALF, across + inward * 1.8]
  ], positions, indices);
}

/** Spacing between chevrons inside a hatched island. */
const CHEVRON_PITCH = 2.4;

/**
 * A hatched island: the painted wedge that keeps traffic out of a piece of
 * carriageway without kerbing it.
 *
 * Chevrons pointing back at the traffic they face, which is what the marking
 * means — keep out, and this is the side it matters from. Drawn as paint
 * rather than as a raised island because that is what it is: a ghost island
 * costs nothing to move, which is exactly why junctions use them.
 */
export function hatchedIsland(
  bearing: number,
  from: number,
  to: number,
  halfWidth: number,
  positions: number[],
  indices: number[]
): void {
  const length = to - from;
  if (length <= 0 || halfWidth <= 0) return;

  // The two edges that contain it.
  for (const side of [1, -1]) {
    quad(
      bearing, from + length / 2, side * halfWidth,
      length, 0.25, positions, indices
    );
  }

  const count = Math.max(1, Math.floor(length / CHEVRON_PITCH));
  const arm = halfWidth * Math.SQRT2;

  for (let i = 0; i < count; i++) {
    const at = from + (i + 0.5) * (length / count);

    // Two bars meeting on the centreline, opening away from the junction.
    for (const side of [1, -1]) {
      quad(
        bearing, at + halfWidth / 2, (side * halfWidth) / 2,
        arm, 0.28, positions, indices, side * (Math.PI / 4)
      );
    }
  }
}

/**
 * Stop bars and crossings for every arm of a junction.
 *
 * Laid out the way they are on the ground and in that order outward from the
 * middle: the junction itself, then the crossing, then the stop bar behind it.
 * Traffic waits behind the bar, which leaves the crossing clear — which is the
 * entire reason the bar is set back from the junction rather than drawn at its
 * edge.
 *
 * Returns null when there is nothing to draw, so a caller can skip the mesh
 * rather than render an empty buffer.
 */
export function createJunctionMarkings(
  arms: Arm[],
  junctionRadius: number,
  /**
   * Which half of an arm the incoming traffic uses, +1 or -1.
   *
   * Passed in rather than read from a constant: it depends on where in the
   * world the site is, and the paint has to agree with the vehicles about it.
   */
  approach: 1 | -1
): THREE.BufferGeometry | null {
  if (arms.length === 0) return null;

  const positions: number[] = [];
  const indices: number[] = [];

  for (const arm of arms) {
    const crossingCentre = junctionRadius + CROSSING_DEPTH / 2;
    const stopBar = junctionRadius * STOP_BAR_SETBACK + CROSSING_DEPTH + STOP_BAR_DEPTH;

    /*
      The crossing, in bars running with the traffic rather than across it.
      That is the continental or "ladder" pattern, and it is used because it
      stays visible under the wheel tracks that wear away a plain zebra.
    */
    const span = arm.halfWidth * 2;
    const pitch = BAR_WIDTH + BAR_GAP;
    const count = Math.max(2, Math.floor(span / pitch));
    const firstOffset = -((count - 1) * pitch) / 2;

    for (let i = 0; i < count; i++) {
      quad(
        arm.bearing, crossingCentre, firstOffset + i * pitch,
        CROSSING_DEPTH, BAR_WIDTH, positions, indices
      );
    }

    /*
      The stop bar spans the approach only — the half of the carriageway that
      is coming in. Painting it across the full width would be telling traffic
      leaving the junction to stop as it goes.
    */
    quad(
      arm.bearing, stopBar, approach * (arm.halfWidth / 2),
      STOP_BAR_DEPTH, arm.halfWidth, positions, indices
    );

    /*
      Lane arrows, one per approach lane, set back far enough behind the stop
      bar to be read before a driver is on top of them. The lane against the
      centreline is marked as the turning movement — the one that has to cross
      the junction, and so the one that needs telling apart.
    */
    const lanes = Math.max(1, arm.lanes ?? 1);
    const laneWidth = arm.halfWidth / lanes;

    for (let lane = 0; lane < lanes; lane++) {
      laneArrow(
        arm.bearing,
        stopBar + ARROW_SETBACK,
        approach * (lane + 0.5) * laneWidth,
        lane === 0 ? 'turn' : 'ahead',
        positions, indices
      );
    }

    /*
      A hatched island on the centreline, separating the two directions where
      they part at the junction mouth. Only where there is room for one: on a
      single-lane residential street the whole carriageway is the lane.
    */
    if (lanes > 1) {
      hatchedIsland(
        arm.bearing,
        stopBar + 1.5,
        stopBar + ISLAND_LENGTH,
        Math.min(1.2, arm.halfWidth * 0.18),
        positions, indices
      );
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Where traffic on this arm is told to wait, measured from the junction centre.
 *
 * The same figure the paint uses, so the bar on the ground is the line the
 * vehicles actually stop at rather than a decoration near it.
 */
export function stopBarDistance(junctionRadius: number): number {
  return junctionRadius * STOP_BAR_SETBACK + CROSSING_DEPTH + STOP_BAR_DEPTH;
}

/** How far past the junction's surface its corners run along each arm. */
const CORNER_RUN = 2;

/**
 * The paved corners between a junction's arms.
 *
 * What gives a real crossroads its shape: the footway turns each corner, and
 * the tarmac is the rounded square left between them. Each corner reaches along
 * both its arms to where their own footways start - as a ring of even width it
 * stopped short of them, with grass between.
 *
 * Built in polar slices about the centre, from the junction's surface or the
 * kerb, whichever is further, out to the footways' outer edge. Where a street
 * runs straight on, opposite the stem of a T, that is one long slice.
 *
 * @param width of the footway round the corner.
 */
export function createJunctionKerbs(
  arms: Arm[],
  innerRadius: number,
  width: number
): THREE.BufferGeometry | null {
  if (arms.length < 2) return null;

  const positions: number[] = [];
  const indices: number[] = [];
  const outerRadius = innerRadius + width;
  const run = outerRadius + CORNER_RUN;
  const edgeOf = (arm: Arm) => arm.edge ?? arm.halfWidth + width;

  /** Out to the kerb line, at this angle off the arm. */
  const toKerb = (arm: Arm, angle: number) =>
    (angle < Math.PI / 2 ? arm.halfWidth / Math.sin(angle) : 0);
  /** Out to the edge of the footway, or its end. */
  const toEdge = (arm: Arm, angle: number) =>
    (angle < Math.PI / 2 ? Math.min(edgeOf(arm) / Math.sin(angle), run / Math.cos(angle)) : 0);

  const order = [...arms].sort((a, b) => a.bearing - b.bearing);

  for (let k = 0; k < order.length; k++) {
    const from = order[k];
    const to = order[(k + 1) % order.length];
    let gap = to.bearing - from.bearing;
    // Wrapping round the last gap back to the first arm.
    while (gap <= 0) gap += Math.PI * 2;

    const start = Math.atan2(from.halfWidth, run);
    const end = gap - Math.atan2(to.halfWidth, run);
    // A corner narrower than this is two roads meeting at a shallow angle;
    // there is no room for a kerb there and forcing one produces a spike.
    if (end - start <= 0.05) continue;

    // Even slices, and one at each angle where the outline turns.
    const turns = [
      Math.atan2(edgeOf(from), run),
      gap - Math.atan2(edgeOf(to), run),
      Math.atan2(edgeOf(from) * Math.sin(gap), edgeOf(to) + edgeOf(from) * Math.cos(gap)),
      Math.asin(Math.min(1, from.halfWidth / innerRadius)),
      gap - Math.asin(Math.min(1, to.halfWidth / innerRadius))
    ].filter(a => a > start && a < end);
    const steps = Math.ceil((end - start) / 0.1);
    const angles = [...Array.from({ length: steps + 1 }, (_, s) => start + ((end - start) * s) / steps), ...turns]
      .sort((a, b) => a - b);

    angles.forEach((angle, s) => {
      const inner = Math.max(innerRadius, toKerb(from, angle), toKerb(to, gap - angle));
      const outer = Math.max(inner, outerRadius, toEdge(from, angle), toEdge(to, gap - angle));
      const cos = Math.cos(from.bearing + angle);
      const sin = Math.sin(from.bearing + angle);
      positions.push(cos * inner, 0, sin * inner);
      positions.push(cos * outer, 0, sin * outer);

      if (s < angles.length - 1) {
        const base = (positions.length / 3) - 2;
        indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
      }
    });
  }

  if (indices.length === 0) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Which way a signal head is turned.
 *
 * Worth stating as arithmetic rather than as three nested rotations in JSX,
 * because it has already been wrong once: the head was left facing along the
 * lateral axis, so it stared across the carriageway instead of down it at the
 * traffic it was controlling.
 *
 * The arm's bearing points *away* from the junction, so traffic approaches
 * travelling inward and a driver waiting at the bar is looking inward. For
 * them to read the lenses, the lenses must face outward — along +bearing.
 */

/** Y-rotation applied to the whole assembly: post, arm and head. */
export function signalGroupRotation(bearing: number): number {
  return -bearing;
}

/**
 * Extra turn applied to the head alone, on the end of the mast arm.
 *
 * The arm and the head do not point the same way. The arm reaches sideways
 * across the carriageway; the head on the end of it looks back down the road.
 */
export const HEAD_TURN = Math.PI / 2;

/** World direction the lenses face, as (x, z). */
export function signalLensFacing(bearing: number): [number, number] {
  const angle = signalGroupRotation(bearing) + HEAD_TURN;
  return [Math.sin(angle), Math.cos(angle)];
}

/** World direction the mast arm reaches, as (x, z). */
export function mastArmDirection(
  bearing: number,
  approach: 1 | -1
): [number, number] {
  const angle = signalGroupRotation(bearing);
  // Out from the kerb the post stands on, towards the centreline — so it
  // follows which kerb that is.
  return [-Math.sin(angle) * approach, -Math.cos(angle) * approach];
}
