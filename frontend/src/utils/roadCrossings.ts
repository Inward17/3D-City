import * as THREE from 'three';
import { Grid } from './grid';
import { Location, Road } from '../types/city';
import { ROAD_WIDTH, ROAD_SURFACE_Y } from './scale';
import { elevationAt, waterDepthAt, EARTHWORK_BATTER } from './terrain';
import { corridorSection } from './corridor';
import { distanceToNearestBuilding } from './buildingCollision';

/**
 * Intersections.
 *
 * An intersection is a place where two road centre-lines actually cross
 * mid-span, or where one street ends on another. Two streets drawn from the same
 * point are one street turning a corner, not a crossing.
 *
 * How each intersection is resolved is the user's choice — see CrossingStyle.
 */

/** Clear height under a bridge deck — enough for a double-decker bus. */
export const BRIDGE_CLEARANCE = 5.5;

/**
 * A bridge's ramps, in metres. One as long as LONG_RAMP climbs at just under the
 * 4% Indian codes allow, crest and dip included. City blocks are often shorter
 * than that, and a ramp has to be down before the next junction, so it may be
 * squeezed to BRIDGE_RAMP, 9% at its steepest: the practical limit for a bus.
 */
export const BRIDGE_RAMP = 92;
export const LONG_RAMP = 180;
/** Length of the crest and of the dip that ease a full ramp in and out, metres. */
const RAMP_CURVE = 40;

export type CrossingStyle = 'signals' | 'roundabout' | 'bridge' | 'underpass';

export const CROSSING_STYLES: { id: CrossingStyle; label: string; description: string }[] = [
  { id: 'signals', label: 'Signals', description: 'At-grade crossing with traffic lights' },
  { id: 'roundabout', label: 'Roundabout', description: 'At-grade circulating island' },
  { id: 'bridge', label: 'Bridge', description: 'Primary road rises over the other' },
  { id: 'underpass', label: 'Underpass', description: 'Primary road passes beneath the other' }
];

export const DEFAULT_CROSSING_STYLE: CrossingStyle = 'signals';

/**
 * Stable identity for an intersection, independent of which order the roads
 * were found in. Used as the key for the user's saved choice.
 */
export function crossingKey(a: string, b: string, nth = 1): string {
  return [a, b].sort().join('~') + (nth > 1 ? `~${nth}` : '');
}

/** Two junctions nearer than this would lie on top of each other, metres. */
export const JUNCTION_SPACING = 30;

export interface Crossing {
  key: string;
  /**
   * The road the style is expressed relative to — deterministically the one
   * with the lower id, so "bridge" always means the same thing for a given
   * pair no matter what order they were processed in.
   */
  primaryId: string;
  secondaryId: string;
  style: CrossingStyle;
  /** Road that ends up above, or null when both stay at grade. */
  overId: string | null;
  /** Road that ends up below, or null when both stay at grade. */
  underId: string | null;
  /** Where they cross, in world space (x, z). */
  point: THREE.Vector2;
  /** Deck height for the road going over. */
  deckY: number;
  /** Width of whichever road carries the deck, for sizing the structure. */
  width: number;
  /** Widest of the two roads, for sizing at-grade junction furniture. */
  junctionWidth: number;
  /** |sin| of the angle between the two roads: 1 square, near 0 glancing. */
  sin: number;
  /** Corridor half-widths of the road above and the road below, at a bridge. */
  overEdge?: number;
  underEdge?: number;
  /**
   * How far the road above runs, before and after a bridge, until it has to be
   * back on the ground. Absent: as far as it likes.
   */
  room?: [number, number];
  /** Outer radius a roundabout may occupy here without hitting a building. */
  roundaboutOuter: number;
  /**
   * False when there isn't room for a usable roundabout. The style falls back
   * to signals, and the UI offers the reason rather than silently ignoring the
   * choice.
   */
  roundaboutFits: boolean;
}

/** Gap kept between the outer kerb of a roundabout and any building. */
export const ROUNDABOUT_BUILDING_GAP = 3;

/**
 * Smallest usable roundabout, as a multiple of the widest road meeting there.
 *
 * Below this the circulating carriageway is too narrow for a bus to track
 * around the island, so a roundabout simply isn't buildable at that spot.
 */
const MIN_ROUNDABOUT_SCALE = 1.0;
const NATURAL_ROUNDABOUT_SCALE = 1.5;
/** Across, metres, for one lane in: the least IRC:65-2017 (Table 6.1) allows. */
export const ONE_LANE_ROUNDABOUT = 28;
/** Outer radius where there is all the room in the world. */
const naturalRoundabout = (junctionWidth: number) =>
  Math.max(junctionWidth * NATURAL_ROUNDABOUT_SCALE, ONE_LANE_ROUNDABOUT / 2);

/**
 * Roundabout geometry, shared by the renderer and the driving line so the
 * tarmac and the driving line describe the same circle.
 *
 * Uses the fitted radius worked out against nearby buildings, not the natural
 * size — otherwise a junction close to a building is drawn straight through it.
 */
export function roundaboutRadii(crossing: Crossing) {
  const outer = crossing.roundaboutOuter;
  const island = outer * 0.45;
  return {
    outer,
    island,
    /** Centre-line of the circulating carriageway. */
    lane: (outer + island) / 2
  };
}

export interface RoundaboutFit {
  /** Outer radius that clears every building, at most the natural size. */
  outer: number;
  /** False when even the smallest usable roundabout would hit a building. */
  fits: boolean;
}

/**
 * How large a roundabout can be here, given what is built nearby.
 *
 * Shrinks toward the minimum before giving up, so a slightly tight junction
 * still gets a (smaller) roundabout rather than being refused outright.
 *
 * @param clearance distance from the crossing point to the nearest building
 */
export function fitRoundabout(junctionWidth: number, clearance: number): RoundaboutFit {
  const natural = naturalRoundabout(junctionWidth);
  const minimum = junctionWidth * MIN_ROUNDABOUT_SCALE;
  const available = clearance - ROUNDABOUT_BUILDING_GAP;

  if (available >= natural) return { outer: natural, fits: true };
  if (available >= minimum) return { outer: available, fits: true };
  return { outer: minimum, fits: false };
}

const roomFor = (junctionWidth: number, x: number, z: number, buildings: Location[]) => fitRoundabout(
  junctionWidth, distanceToNearestBuilding(x, z, buildings, naturalRoundabout(junctionWidth) + ROUNDABOUT_BUILDING_GAP)
);

/** Whether every junction near a changed building would still be given the same roundabout. */
export function roomAsBefore(crossings: Crossing[], changed: Location[], buildings: Location[]): boolean {
  return crossings.every(({ point: { x, y }, junctionWidth, roundaboutOuter, roundaboutFits }) => {
    const reach = naturalRoundabout(junctionWidth) + ROUNDABOUT_BUILDING_GAP;
    if (distanceToNearestBuilding(x, y, changed, reach) === Infinity) return true;
    const { outer, fits } = roomFor(junctionWidth, x, y, buildings);
    return outer === roundaboutOuter && fits === roundaboutFits;
  });
}

/**
 * Intersection of segments p1->p2 and p3->p4, or null if they don't cross
 * within both spans.
 */
function segmentIntersection(
  p1: THREE.Vector2, p2: THREE.Vector2,
  p3: THREE.Vector2, p4: THREE.Vector2
): THREE.Vector2 | null {
  const d1 = new THREE.Vector2().subVectors(p2, p1);
  const d2 = new THREE.Vector2().subVectors(p4, p3);

  const denominator = d1.x * d2.y - d1.y * d2.x;
  if (Math.abs(denominator) < 1e-9) return null; // parallel or degenerate

  const diff = new THREE.Vector2().subVectors(p3, p1);
  const t = (diff.x * d2.y - diff.y * d2.x) / denominator;
  const u = (diff.x * d1.y - diff.y * d1.x) / denominator;

  // Half a metre of grace at each end: a street that stops on another's
  // centre-line meets it, whichever side of the line rounding left its end.
  const slackT = 0.5 / d1.length();
  const slackU = 0.5 / d2.length();
  if (t < -slackT || t > 1 + slackT || u < -slackU || u > 1 + slackU) return null;

  return new THREE.Vector2().addVectors(p1, d1.multiplyScalar(t));
}

export interface RoutedRoad {
  road: Road;
  /** Centre-line, on the ground or on its deck. */
  path: THREE.Vector3[];
  /** The places its two ends are, shared with any street drawn from there. */
  fromId: string;
  toId: string;
}

interface Meeting { hit: THREE.Vector2; sin: number }

/** Where two lines were found to cross, and the box round each. A line is never altered once crossings are looked for on it. */
const meetings = new WeakMap<THREE.Vector3[], WeakMap<THREE.Vector3[], Meeting[]>>();
const outlines = new WeakMap<THREE.Vector3[], THREE.Box2>();

function boxRound(path: THREE.Vector3[]): THREE.Box2 {
  let box = outlines.get(path);
  if (!box) {
    box = new THREE.Box2().setFromPoints(path.map(p => new THREE.Vector2(p.x, p.z))).expandByScalar(1);
    outlines.set(path, box);
  }
  return box;
}

function whereTheyCross(a: RoutedRoad, b: RoutedRoad, boxB: THREE.Box2): Meeting[] {
  // Sharing an endpoint means one carries on from the other there, not that
  // they cross.
  const joints = [a.fromId, a.toId].flatMap((id, end) => {
    if (id !== b.fromId && id !== b.toId) return [];
    const p = a.path[end === 0 ? 0 : a.path.length - 1];
    return [new THREE.Vector2(p.x, p.z)];
  });
  const hits: Meeting[] = [];

  for (let s = 0; s < a.path.length - 1; s++) {
    const a1 = new THREE.Vector2(a.path[s].x, a.path[s].z);
    const a2 = new THREE.Vector2(a.path[s + 1].x, a.path[s + 1].z);
    if (Math.max(a1.x, a2.x) < boxB.min.x || Math.min(a1.x, a2.x) > boxB.max.x ||
      Math.max(a1.y, a2.y) < boxB.min.y || Math.min(a1.y, a2.y) > boxB.max.y) continue;

    // A metre more than the piece itself, for the grace segmentIntersection allows.
    const [west, east] = [Math.min(a1.x, a2.x) - 1, Math.max(a1.x, a2.x) + 1];
    const [north, south] = [Math.min(a1.y, a2.y) - 1, Math.max(a1.y, a2.y) + 1];
    for (let t = 0; t < b.path.length - 1; t++) {
      // Nearly every piece is somewhere else; say so before measuring.
      const [p, q] = [b.path[t], b.path[t + 1]];
      if (Math.max(p.x, q.x) < west || Math.min(p.x, q.x) > east ||
        Math.max(p.z, q.z) < north || Math.min(p.z, q.z) > south) continue;
      const b1 = new THREE.Vector2(b.path[t].x, b.path[t].z);
      const b2 = new THREE.Vector2(b.path[t + 1].x, b.path[t + 1].z);

      const point = segmentIntersection(a1, a2, b1, b2);
      // One found again on the next piece along, or two streets weaving over
      // each other, is one junction.
      if (!point || [...joints, ...hits.map(h => h.hit)].some(p => p.distanceTo(point) < JUNCTION_SPACING)) continue;
      hits.push({
        hit: point,
        sin: Math.abs(a2.clone().sub(a1).normalize().cross(b2.clone().sub(b1).normalize()))
      });
    }
  }
  return hits;
}

/**
 * Find every place two roads cross mid-span.
 *
 * @param styles the user's saved choice per crossing key; anything absent
 *               falls back to DEFAULT_CROSSING_STYLE
 */
export function findCrossings(
  roads: RoutedRoad[],
  styles: Record<string, CrossingStyle> = {},
  buildings: Location[] = []
): Crossing[] {
  const crossings: Crossing[] = [];

  // Most pairs of streets are nowhere near each other, and saying so from their
  // outlines is far cheaper than trying every piece of one against the other.
  // A metre wider than the street, for the grace segmentIntersection allows.
  const boxes = roads.map(r => boxRound(r.path));

  const filed = new Grid<number>(100);
  boxes.forEach(({ min, max }, i) => filed.add(i, min.x, min.y, max.x, max.y));

  for (let i = 0; i < roads.length; i++) {
    for (const j of filed.near(boxes[i].min.x, boxes[i].min.y, boxes[i].max.x, boxes[i].max.y)) {
      if (j <= i) continue;
      // Primary is the lower id, so the meaning of "bridge" is stable, and so is
      // the order of the crossings along it.
      const [first, second] = roads[i].road.id < roads[j].road.id ? [i, j] : [j, i];
      const primary = roads[first];
      const secondary = roads[second];
      const boxA = boxes[first];
      const boxB = boxes[second];
      if (boxA.min.x > boxB.max.x || boxB.min.x > boxA.max.x ||
        boxA.min.y > boxB.max.y || boxB.min.y > boxA.max.y) continue;

      const a = primary;
      const b = secondary;
      // The same two lines as last time meet in the same places.
      let known = meetings.get(a.path);
      if (!known) meetings.set(a.path, known = new WeakMap());
      let hits = known.get(b.path);
      if (!hits) known.set(b.path, hits = whereTheyCross(a, b, boxB));

      for (const [nth, { hit, sin }] of hits.entries()) {
        const key = crossingKey(a.road.id, b.road.id, nth + 1);
        const requested = styles[key] ?? DEFAULT_CROSSING_STYLE;

        const junctionWidth = Math.max(
          ROAD_WIDTH[primary.road.type],
          ROAD_WIDTH[secondary.road.type]
        );

        // A roundabout has to physically fit between the buildings around it.
        const fit = roomFor(junctionWidth, hit.x, hit.y, buildings);

        // Fall back to signals rather than drawing an island through a building.
        const style: CrossingStyle =
          requested === 'roundabout' && !fit.fits ? 'signals' : requested;

        const overId =
          style === 'bridge' ? primary.road.id
            : style === 'underpass' ? secondary.road.id
              : null;
        const underId =
          style === 'bridge' ? secondary.road.id
            : style === 'underpass' ? primary.road.id
              : null;

        const carrier = overId === primary.road.id ? primary : secondary;
        const carried = carrier === primary ? secondary : primary;

        crossings.push({
          key,
          primaryId: primary.road.id,
          secondaryId: secondary.road.id,
          style,
          overId,
          underId,
          point: hit.clone(),
          // Measured from the ground at the crossing, not from sea level.
          deckY: elevationAt(hit.x, hit.y) + ROAD_SURFACE_Y + BRIDGE_CLEARANCE,
          width: ROAD_WIDTH[carrier.road.type],
          junctionWidth,
          sin,
          overEdge: corridorSection(carrier.road.type).edge,
          underEdge: corridorSection(carried.road.type).edge,
          roundaboutOuter: fit.outer,
          roundaboutFits: fit.fits
        });
      }
    }
  }

  /*
    Neighbouring junctions share the ground between them. Each roundabout was
    sized against the buildings alone, so two thirty metres apart each took
    twenty: two rings laid over each other at one height, flickering. Each may
    take at most half the distance to the next junction.
  */
  for (const c of crossings) {
    if (c.style !== 'roundabout') continue;
    const nearest = crossings.reduce((least, o) =>
      (o !== c && o.overId === null ? Math.min(least, c.point.distanceTo(o.point)) : least), Infinity);
    const available = nearest / 2 - ROUNDABOUT_JUNCTION_GAP;
    if (available >= c.roundaboutOuter) continue;
    if (available >= c.junctionWidth * MIN_ROUNDABOUT_SCALE) {
      c.roundaboutOuter = available;
    } else {
      c.style = 'signals';
      c.roundaboutFits = false;
    }
  }

  return crossings;
}

/** Gap kept between a roundabout's outer kerb and the halfway line to the next junction. */
const ROUNDABOUT_JUNCTION_GAP = 1;

/**
 * Half the opening left over a crossing, as a multiple of the width of the road
 * being crossed. Wide enough that the embankment's toe clears the far kerb.
 */
const SPAN_CLEARANCE = 1.8;

/**
 * Distance along a path, measured on the ground rather than through the air.
 *
 * Planar deliberately: the same road is measured both before and after being
 * raised onto a deck, and a distance that grew with the climb would put the
 * spans in one place for the levels and a metre away for the earthworks.
 */
function planarLength(a: THREE.Vector3, b: THREE.Vector3): number {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

/** Where a distance along the path falls, in world space. */
export function pointAlong(path: THREE.Vector3[], distance: number): THREE.Vector3 {
  let travelled = 0;

  for (let i = 0; i < path.length - 1; i++) {
    const step = planarLength(path[i], path[i + 1]);
    if (travelled + step >= distance) {
      return path[i].clone().lerp(path[i + 1], step === 0 ? 0 : (distance - travelled) / step);
    }
    travelled += step;
  }

  return path[path.length - 1].clone();
}

/** The part of a path between two distances along it. */
export function slicePath(path: THREE.Vector3[], from: number, to: number): THREE.Vector3[] {
  const out = [pointAlong(path, from)];
  let travelled = 0;
  for (let i = 1; i < path.length; i++) {
    travelled += planarLength(path[i - 1], path[i]);
    if (travelled > from + 0.01 && travelled < to - 0.01) out.push(path[i].clone());
  }
  out.push(pointAlong(path, to));
  return out;
}

/** A stretch of road carried on structure rather than on the ground. */
export interface BridgeSpan {
  /** Start and end along the path, in metres from its beginning. */
  from: number;
  to: number;
  /** The crossings it carries: where each falls, and its half-opening. */
  crossings: Array<{ at: number; half: number }>;
  /** Length of the ramp up to it and of the one down from it. */
  ramps: [number, number];
}

/**
 * The stretches of a road that stand on piers.
 *
 * Crossings closer together than two ramps are one viaduct, not two bridges.
 * There is simply nowhere to put the ramps in between: the road would have to
 * descend and climb again inside a distance shorter than the descent alone
 * needs, so it stays up. Taking the maximum of two overlapping ramps instead —
 * which is what this did — left the deck sagging two metres between crossings
 * eighty metres apart and climbing back out, a switchback no one would build.
 *
 * One answer serves three questions that have to agree: how high the road is,
 * where its embankment stops, and where its piers and parapets go.
 */
export function bridgeSpans(
  path: THREE.Vector3[],
  crossings: Crossing[]
): BridgeSpan[] {
  if (crossings.length === 0 || path.length < 2) return [];

  // Where each crossing falls along the path, by nearest point on it. Taken
  // geometrically because a road may pass more than one and each gap has to
  // land at its own.
  const marks = crossings.map(crossing => {
    let travelled = 0;
    let nearest = Infinity;
    let at = 0;

    for (let i = 0; i < path.length; i++) {
      const distance = Math.hypot(
        path[i].x - crossing.point.x, path[i].z - crossing.point.y
      );
      if (distance < nearest) {
        nearest = distance;
        at = travelled;
      }
      if (i < path.length - 1) travelled += planarLength(path[i], path[i + 1]);
    }

    /*
      At a skewed crossing the opening has to be longer. The bank beside the
      deck reaches out the corridor plus the full-height toe, and on a skew
      that reaches the road below well before the deck does: the ramp's banks
      were drawn across the lower road and its footways at every skewed bridge.
      The span runs until the bank's outer toe clears the lower corridor.
    */
    // Clamped so a near-parallel pair does not span the whole road.
    const sin = Math.max(0.15, crossing.sin ?? 1);
    const cos = Math.sqrt(1 - sin * sin);
    const under = crossing.underEdge ?? 0;
    const reach = (crossing.overEdge ?? 0) + BRIDGE_CLEARANCE * EARTHWORK_BATTER;
    const skewed = (under + 1) / sin + reach * cos / sin;
    const half = Math.max(crossing.junctionWidth * SPAN_CLEARANCE, skewed);
    const ramps = (crossing.room ?? [Infinity, Infinity])
      .map(room => Math.max(BRIDGE_RAMP, Math.min(LONG_RAMP, room - half))) as [number, number];
    return { at, half, ramps };
  }).sort((a, b) => a.at - b.at);

  const spans: BridgeSpan[] = [];

  for (const mark of marks) {
    const last = spans[spans.length - 1];

    if (last && mark.at - mark.half - last.to < BRIDGE_RAMP * 2) {
      last.to = Math.max(last.to, mark.at + mark.half);
      last.crossings.push(mark);
      last.ramps[1] = mark.ramps[1];
    } else {
      const span: BridgeSpan = { from: mark.at - mark.half, to: mark.at + mark.half, crossings: [mark], ramps: [...mark.ramps] };
      // Two ramps between bridges share what there is.
      if (last) {
        const half = (span.from - last.to) / 2;
        last.ramps[1] = Math.min(last.ramps[1], half);
        span.ramps[0] = Math.min(span.ramps[0], half);
      }
      spans.push(span);
    }
  }

  return spans;
}

/** Clear of the bank at each end before the ground carries the road again. */
const ABUTMENT = 8;

/**
 * Every stretch of a road that stands on structure: over other roads, and over
 * water. A river is bridged wherever the road's centre-line is wet, whichever
 * way it was drawn - nobody has to ask for one.
 */
export function structureSpans(path: THREE.Vector3[], crossings: Crossing[]): BridgeSpan[] {
  const spans = bridgeSpans(path, crossings).map(span => ({ ...span }));
  let travelled = 0;
  for (let i = 0; i + 1 < path.length; i++) {
    const length = planarLength(path[i], path[i + 1]);
    for (let d = 0; d < length; d += 2) {
      const t = d / length;
      const x = path[i].x + (path[i + 1].x - path[i].x) * t;
      const z = path[i].z + (path[i + 1].z - path[i].z) * t;
      if (waterDepthAt(x, z) > 0) {
        spans.push({ from: travelled + d - ABUTMENT, to: travelled + d + ABUTMENT, crossings: [], ramps: [0, 0] });
      }
    }
    travelled += length;
  }
  const merged: BridgeSpan[] = [];
  for (const span of spans.sort((a, b) => a.from - b.from)) {
    span.from = Math.max(0, span.from);
    span.to = Math.min(travelled, span.to);
    const last = merged[merged.length - 1];
    if (last && span.from <= last.to) {
      last.to = Math.max(last.to, span.to);
      last.crossings = [...last.crossings, ...span.crossings];
    } else merged.push(span);
  }
  return merged;
}

/**
 * How far up its ramps a road is at a point along it: 1 on a deck, 0 on the
 * ground. A crest, a steady climb and a dip, so there is no kink at either end.
 */
export function riseAt(spans: BridgeSpan[], distance: number): number {
  let rise = 0;
  for (const { from, to, ramps } of spans) {
    if (distance >= from && distance <= to) return 1;
    const length = ramps[distance < from ? 0 : 1];
    const t = 1 - (distance < from ? from - distance : distance - to) / length;
    if (t <= 0) continue;
    const curve = Math.min(RAMP_CURVE / length, 1 / 3);
    const ease = (u: number) => (u * u) / (2 * curve * (1 - curve));
    rise = Math.max(rise,
      t < curve ? ease(t) : t > 1 - curve ? 1 - ease(1 - t) : (t - curve / 2) / (1 - curve));
  }
  return rise;
}

/**
 * Raise a road's centre-line over the crossings it bridges.
 *
 * Flat across each span, ramping down at either end; see riseAt. Roads
 * that stay at grade are returned untouched.
 */
export function elevatePath(
  path: THREE.Vector3[],
  crossings: Crossing[],
  clearance = BRIDGE_CLEARANCE
): THREE.Vector3[] {
  const spans = bridgeSpans(path, crossings);
  if (spans.length === 0) return path;

  let travelled = 0;

  return path.map((p, i) => {
    const distance = travelled;
    if (i < path.length - 1) travelled += planarLength(p, path[i + 1]);

    const rise = riseAt(spans, distance);
    if (rise === 0) return p;

    /*
      The ramp is added to whatever height the road is already at, rather than
      replacing it. It used to set an absolute height measured from a flat
      world, which was fine while the ground was a plane — on real terrain it
      dragged every bridged road down to sea level and left it buried in the
      hillside either side of the span.
    */
    return new THREE.Vector3(p.x, p.y + clearance * rise, p.z);
  });
}

