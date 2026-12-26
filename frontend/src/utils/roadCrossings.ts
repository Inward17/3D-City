import * as THREE from 'three';
import { Location, Road } from '../types/city';
import { ROAD_WIDTH, ROAD_SURFACE_Y } from './scale';
import { elevationAt, waterDepthAt, EARTHWORK_BATTER } from './terrain';
import { corridorSection } from './corridor';
import { distanceToNearestBuilding } from './buildingCollision';

/**
 * Intersections.
 *
 * An intersection is a place where two road centre-lines actually cross
 * mid-span. It is *not* a building where several roads terminate: roads in this
 * model connect buildings, so treating those as junctions put roundabouts and
 * signal poles inside the buildings themselves.
 *
 * How each intersection is resolved is the user's choice — see CrossingStyle.
 */

/** Clear height under a bridge deck — enough for a double-decker bus. */
export const BRIDGE_CLEARANCE = 5.5;

/**
 * Distance either side of the crossing used to ramp up and back down.
 *
 * 5.5 m of clearance over this distance is a gradient of about 6%, which is the
 * practical limit for an urban road that buses and lorries have to climb. It was
 * 45 m, i.e. 12% average and steeper still at the midpoint of the smoothstep —
 * buildable as geometry, not as a road.
 */
export const BRIDGE_RAMP = 92;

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
export function crossingKey(a: string, b: string): string {
  return [a, b].sort().join('~');
}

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

/**
 * Roundabout geometry, shared by the renderer and the path deformation so the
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
  const natural = junctionWidth * NATURAL_ROUNDABOUT_SCALE;
  const minimum = junctionWidth * MIN_ROUNDABOUT_SCALE;
  const available = clearance - ROUNDABOUT_BUILDING_GAP;

  if (available >= natural) return { outer: natural, fits: true };
  if (available >= minimum) return { outer: available, fits: true };
  return { outer: minimum, fits: false };
}

/**
 * Direction of travel around a roundabout, seen from above.
 *
 * Clockwise matches left-hand traffic, which is what the default map centre
 * (Pune) uses. Flip the sign for right-hand-traffic countries.
 */
const ROUNDABOUT_CLOCKWISE = true;

/**
 * Bend a road's centre-line around any roundabout it passes through.
 *
 * Without this both roads at a roundabout run straight through the middle — so
 * traffic drove over the island rather than around it. The section inside the
 * junction is replaced with an arc along the circulating carriageway.
 */
export function routeAroundRoundabouts(
  path: THREE.Vector3[],
  crossings: Crossing[]
): THREE.Vector3[] {
  const roundabouts = crossings.filter(c => c.style === 'roundabout');
  if (roundabouts.length === 0) return path;

  let result = path;

  for (const crossing of roundabouts) {
    const { lane } = roundaboutRadii(crossing);
    const centre = crossing.point;

    const distance = (p: THREE.Vector3) => Math.hypot(p.x - centre.x, p.z - centre.y);
    const inside = result.map(p => distance(p) < lane);

    const firstInside = inside.indexOf(true);
    const lastInside = inside.lastIndexOf(true);

    // Never reaches the junction at all.
    if (firstInside === -1) continue;

    // Entirely swallowed by it — no approach to arc between.
    if (firstInside === 0 && lastInside === result.length - 1) continue;

    /*
      A road can begin or end inside the junction, when a roundabout lands close
      to the building a road terminates at. Clamp to the road's own end rather
      than skipping: bailing out here left that road running straight over the
      island while the other one circulated correctly around it.
    */
    const entry = result[Math.max(0, firstInside - 1)];
    const exit = result[Math.min(result.length - 1, lastInside + 1)];

    const angleOf = (p: THREE.Vector3) => Math.atan2(p.z - centre.y, p.x - centre.x);
    const startAngle = angleOf(entry);
    let endAngle = angleOf(exit);

    // Walk consistently in the traffic direction, which may mean going the
    // long way round rather than taking the shorter sweep.
    const sweepSign = ROUNDABOUT_CLOCKWISE ? -1 : 1;
    while (sweepSign * (endAngle - startAngle) <= 0) {
      endAngle += sweepSign * Math.PI * 2;
    }

    const steps = Math.max(6, Math.ceil(Math.abs(endAngle - startAngle) / 0.2));
    const arc: THREE.Vector3[] = [];
    for (let i = 0; i <= steps; i++) {
      const angle = startAngle + ((endAngle - startAngle) * i) / steps;
      const x = centre.x + Math.cos(angle) * lane;
      const z = centre.y + Math.sin(angle) * lane;
      // Take the height from the ground, not from the approach: copying the
      // entry point's level left the circulating carriageway as a flat disc
      // hovering over sloping terrain.
      arc.push(new THREE.Vector3(x, elevationAt(x, z) + ROAD_SURFACE_Y, z));
    }

    result = [
      ...result.slice(0, firstInside),
      ...arc,
      ...result.slice(lastInside + 1)
    ];
  }

  return result;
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

  if (t < 0 || t > 1 || u < 0 || u > 1) return null;

  return new THREE.Vector2().addVectors(p1, d1.multiplyScalar(t));
}

export interface RoutedRoad {
  road: Road;
  /** Centre-line, already routed around buildings. */
  path: THREE.Vector3[];
  fromId: string;
  toId: string;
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

  for (let i = 0; i < roads.length; i++) {
    for (let j = i + 1; j < roads.length; j++) {
      const a = roads[i];
      const b = roads[j];

      // Sharing an endpoint means they terminate at the same building, not
      // that they cross.
      const shared =
        a.fromId === b.fromId || a.fromId === b.toId ||
        a.toId === b.fromId || a.toId === b.toId;
      if (shared) continue;

      let hit: THREE.Vector2 | null = null;
      let sin = 1;

      outer:
      for (let s = 0; s < a.path.length - 1; s++) {
        const a1 = new THREE.Vector2(a.path[s].x, a.path[s].z);
        const a2 = new THREE.Vector2(a.path[s + 1].x, a.path[s + 1].z);

        for (let t = 0; t < b.path.length - 1; t++) {
          const b1 = new THREE.Vector2(b.path[t].x, b.path[t].z);
          const b2 = new THREE.Vector2(b.path[t + 1].x, b.path[t + 1].z);

          const point = segmentIntersection(a1, a2, b1, b2);
          if (point) {
            hit = point;
            sin = Math.abs(a2.clone().sub(a1).normalize().cross(b2.clone().sub(b1).normalize()));
            break outer;
          }
        }
      }

      if (!hit) continue;

      // Primary is the lower id, so the meaning of "bridge" is stable.
      const primary = a.road.id < b.road.id ? a : b;
      const secondary = primary === a ? b : a;

      const key = crossingKey(a.road.id, b.road.id);
      const requested = styles[key] ?? DEFAULT_CROSSING_STYLE;

      const junctionWidth = Math.max(
        ROAD_WIDTH[primary.road.type],
        ROAD_WIDTH[secondary.road.type]
      );

      // A roundabout has to physically fit between the buildings around it.
      const fit = fitRoundabout(
        junctionWidth,
        distanceToNearestBuilding(hit.x, hit.y, buildings)
      );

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
        point: hit,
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

  /*
    Neighbouring junctions share the ground between them. Each roundabout was
    sized against the buildings alone, so two thirty metres apart each took
    twenty: two rings laid over each other at one height, flickering. Each may
    take at most half the distance to the next junction.
  */
  for (const c of crossings) {
    if (c.style !== 'roundabout') continue;
    const nearest = Math.min(...crossings
      .filter(o => o !== c && o.overId === null)
      .map(o => c.point.distanceTo(o.point)));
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

/** A stretch of road carried on structure rather than on the ground. */
export interface BridgeSpan {
  /** Start and end along the path, in metres from its beginning. */
  from: number;
  to: number;
  /** The crossings it carries: where each falls, and its half-opening. */
  crossings: Array<{ at: number; half: number }>;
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
    return { at, half: Math.max(crossing.junctionWidth * SPAN_CLEARANCE, skewed) };
  }).sort((a, b) => a.at - b.at);

  const spans: BridgeSpan[] = [];

  for (const mark of marks) {
    const last = spans[spans.length - 1];

    if (last && mark.at - mark.half - last.to < BRIDGE_RAMP * 2) {
      last.to = Math.max(last.to, mark.at + mark.half);
      last.crossings.push(mark);
    } else {
      spans.push({ from: mark.at - mark.half, to: mark.at + mark.half, crossings: [mark] });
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
        spans.push({ from: travelled + d - ABUTMENT, to: travelled + d + ABUTMENT, crossings: [] });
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

/** How far a point along the path lies outside every span. Zero if on one. */
export function distanceOffStructure(spans: BridgeSpan[], distance: number): number {
  let outside = Infinity;

  for (const span of spans) {
    outside = Math.min(
      outside,
      distance < span.from ? span.from - distance
        : distance > span.to ? distance - span.to
        : 0
    );
  }

  return outside;
}

/**
 * Raise a road's centre-line over the crossings it bridges.
 *
 * Flat across each span, ramping down over `BRIDGE_RAMP` at either end. Roads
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

    const outside = distanceOffStructure(spans, distance);
    if (outside >= BRIDGE_RAMP) return p;

    /*
      The ramp is added to whatever height the road is already at, rather than
      replacing it. It used to set an absolute height measured from a flat
      world, which was fine while the ground was a plane — on real terrain it
      dragged every bridged road down to sea level and left it buried in the
      hillside either side of the span.
    */
    // Smoothstep: flat where it meets the ground, flat on the deck, no kink.
    const t = 1 - outside / BRIDGE_RAMP;

    return new THREE.Vector3(p.x, p.y + clearance * t * t * (3 - 2 * t), p.z);
  });
}

