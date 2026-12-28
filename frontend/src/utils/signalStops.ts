import * as THREE from 'three';
import { DrivablePath } from './tripModel';
import { RoadNetwork } from './roadNetwork';
import { ROAD_WIDTH } from './scale';

/**
 * Where along a route a driver meets a red light.
 *
 * The assignment model already charges Webster delay at every signalised
 * junction, but nothing on screen ever stopped: vehicles sailed through
 * crossings the model was busy penalising them for. Turning that into
 * something visible needs one thing the route does not carry — the distance
 * from the start of the journey to each stop line — so it is measured here,
 * once per route, by finding where the route passes each junction.
 */

export interface SignalStop {
  /** Metres from the start of the route to the stop line. */
  distance: number;
  /** Which stage of the cycle releases this approach. */
  phase: 0 | 1;
  /**
   * Which arm of which junction this is.
   *
   * The reason it exists: a queue at a signal is made of whatever traffic is
   * approaching that arm, not of vehicles that happen to share an
   * origin and destination. Grouping by route instead put well under one
   * vehicle in each queue — with a few dozen vehicles spread across a couple
   * of hundred routes, nothing ever had anybody in front of it, so no queue
   * could form and the stopping was invisible.
   *
   * Two vehicles share an arm when they are heading for the same junction in
   * roughly the same direction; the opposite arm of the same road is a
   * different queue, and must be, or traffic on one side would wait behind
   * traffic on the other.
   */
  arm: string;
}

/** Compass sectors used to tell one arm of a junction from another. */
const ARM_SECTORS = 8;

/** How far back from the junction centre traffic is held. */
const STOP_LINE_SETBACK = 1.2;

/** Samples used to walk a route looking for junctions. */
const WALK_STEP = 4;

/**
 * Direction a road runs where it passes through a junction, in radians.
 *
 * Measured at the point nearest the junction rather than end to end: a road
 * that bends on its way through would otherwise be described by an average
 * heading it never actually has here.
 *
 * Exported because the signal heads have to be hung on the same axes the
 * traffic model is using. When they were placed on arbitrary local bearings
 * instead, the lamp facing a queue was not the lamp that queue was obeying.
 */
export function roadBearingAt(
  network: RoadNetwork,
  roadId: string,
  x: number,
  z: number
): number | null {
  const road = network.roads.find(r => r.road.id === roadId);
  if (!road || road.path.length < 2) return null;

  let nearest = 0;
  let best = Infinity;
  for (let i = 0; i < road.path.length - 1; i++) {
    const distance = Math.hypot(road.path[i].x - x, road.path[i].z - z);
    if (distance < best) {
      best = distance;
      nearest = i;
    }
  }

  const a = road.path[Math.max(0, nearest - 1)];
  const b = road.path[Math.min(road.path.length - 1, nearest + 1)];
  if (a.x === b.x && a.z === b.z) return null;

  return Math.atan2(b.z - a.z, b.x - a.x);
}

/**
 * Is this direction of travel along the junction's primary road?
 *
 * Two streams cross at right angles, so the sign of the dot product is not
 * what matters — westbound and eastbound share a stage. Only the axis does.
 */
function alignedWithPrimary(
  crossing: RoadNetwork['crossings'][number],
  tangent: THREE.Vector3,
  network: RoadNetwork
): boolean {
  const bearing = roadBearingAt(
    network, crossing.primaryId, crossing.point.x, crossing.point.y
  );
  if (bearing === null) return true;

  const roadX = Math.cos(bearing);
  const roadZ = Math.sin(bearing);
  const travel = Math.hypot(tangent.x, tangent.z);
  if (travel === 0) return true;

  return Math.abs((tangent.x * roadX + tangent.z * roadZ) / travel) > 0.5;
}

type Signal = { crossing: RoadNetwork['crossings'][number]; reach: number };
const signalsByNetwork = new WeakMap<RoadNetwork, Signal[]>();

/** The signalised junctions and how far each reaches: one answer for every route. */
function signalsOf(network: RoadNetwork): Signal[] {
  let signals = signalsByNetwork.get(network);
  if (!signals) {
    const types = new Map(network.roads.map(r => [r.road.id, r.road.type]));
    signals = network.crossings
      .filter(c => c.style === 'signals')
      .map(crossing => ({
        crossing,
        reach: Math.max(crossing.junctionWidth, ROAD_WIDTH[types.get(crossing.primaryId) ?? 'main'])
      }));
    signalsByNetwork.set(network, signals);
  }
  return signals;
}

/**
 * Stop lines along one route, in the order they are met.
 *
 * A route is a curve rather than a list of roads by the time it reaches the
 * vehicle layer, so the junctions are found geometrically: walk the curve and
 * note where it comes within half a carriageway of a signalised crossing. That
 * also handles a route passing the same junction twice, which the road list
 * alone would not distinguish.
 */
export function signalStopsAlong(
  path: DrivablePath,
  network: RoadNetwork
): SignalStop[] {
  const signals = signalsOf(network);
  if (signals.length === 0) return [];

  const stops: SignalStop[] = [];
  const point = new THREE.Vector3();
  const tangent = new THREE.Vector3();

  // Which junctions the route is currently inside, so one crossing yields one
  // stop line rather than one per sample taken within it.
  const inside = new Set<string>();

  const steps = Math.max(2, Math.ceil(path.length / WALK_STEP));
  // How far the curve's own idea of distance along itself can be out, and a
  // step more, so that a stride never lands past the edge of a junction.
  const slack = (2 * path.length) / path.curve.arcLengthDivisions + WALK_STEP;

  for (let i = 0, stride = 1; i <= steps; i += stride) {
    const travelled = (i / steps) * path.length;
    path.curve.getPointAt(i / steps, point);

    const stillInside = new Set<string>();
    let gap = Infinity;

    for (const { crossing, reach } of signals) {
      const distance = Math.hypot(point.x - crossing.point.x, point.z - crossing.point.y);
      gap = Math.min(gap, distance - reach);
      if (distance > reach) continue;

      stillInside.add(crossing.key);
      if (inside.has(crossing.key)) continue;

      /*
        Entering this junction for the first time. The stop line sits back from
        the centre by roughly half the junction, so vehicles wait at the edge
        of the carriageway they are about to cross rather than in the middle of
        it.
      */
      /*
        Direction of travel, coarsened into a compass sector. Two vehicles are
        on the same arm when they are approaching the same junction heading
        much the same way; sectors rather than exact headings because routes
        curve slightly on their way in and would otherwise never match.
      */
      path.curve.getTangentAt(i / steps, tangent);
      const heading = Math.atan2(tangent.z, tangent.x);
      const sector = Math.round((heading / (2 * Math.PI)) * ARM_SECTORS + ARM_SECTORS)
        % ARM_SECTORS;

      stops.push({
        arm: `${crossing.key}#${sector}`,
        distance: Math.max(0, travelled - reach * STOP_LINE_SETBACK),
        /*
          Which stage releases this approach, taken from the direction the
          route is actually travelling.

          Not from the crossing's primary/secondary roles: at a signalised
          junction `overId` is null — nothing is raised over anything — so
          keying off it put every approach on the same stage and turned the
          signal into a metronome that stopped all traffic at once and then
          released all of it.
        */
        phase: alignedWithPrimary(crossing, tangent, network) ? 0 : 1
      });
    }

    inside.clear();
    for (const key of stillInside) inside.add(key);
    // The nearest junction is `gap` metres off, so nothing before then can be
    // in one. Most of a route is between junctions, and is stepped over.
    stride = Math.max(1, Math.floor((gap - slack) / WALK_STEP));
  }

  return stops.sort((a, b) => a.distance - b.distance);
}

/**
 * The next stop line a vehicle must obey, or null when the way is clear.
 *
 * Only a red light counts: a green one is not an obstruction, and treating it
 * as a distant leader would slow traffic through every junction it passes.
 */
export function nextRedLight(
  stops: SignalStop[],
  travelled: number,
  time: number,
  isGreenAt: (time: number, phase: number) => boolean
): number | null {
  return nextRedStop(stops, travelled, time, isGreenAt)?.distance ?? null;
}

/**
 * The red light itself, not just how far away it is.
 *
 * Callers that only need the distance use `nextRedLight`; the vehicle layer
 * needs the stop, because which arm a vehicle is waiting on decides which
 * queue it joins.
 */
export function nextRedStop(
  stops: SignalStop[],
  travelled: number,
  time: number,
  isGreenAt: (time: number, phase: number) => boolean
): SignalStop | null {
  for (const stop of stops) {
    if (stop.distance <= travelled) continue;
    // A driver reacts to the first red they come to. Looking past it to a
    // further junction — possibly on the other stage, and so red when this one
    // is green — would hold traffic that ought to be moving.
    if (isGreenAt(time, stop.phase)) return null;
    return stop;
  }
  return null;
}
