import { Grid } from './grid';
import * as THREE from 'three';
import { DrivablePath } from './tripModel';
import { NetworkRoad, RoadNetwork } from './roadNetwork';
import { roundaboutRadii } from './roadCrossings';
import { corridorSection } from './corridor';
import { stopBarDistance } from './junctionMarkings';

const roadsByNetwork = new WeakMap<RoadNetwork, Map<string, NetworkRoad>>();

/** One street of a network, by its id. */
export function roadIn(network: RoadNetwork, id: string): NetworkRoad | undefined {
  let roads = roadsByNetwork.get(network);
  if (!roads) roadsByNetwork.set(network, roads = new Map(network.roads.map(r => [r.road.id, r])));
  return roads.get(id);
}

/**
 * Where along a journey a driver crosses other traffic.
 *
 * A journey is a curve by the time a vehicle drives it, so its junctions are
 * found by walking the curve. Bridges are left out: nothing meets there.
 */
export interface JunctionPass {
  /** The crossing, as in the network. */
  key: string;
  /** Metres from the start of the journey to the line a driver waits at. */
  enter: number;
  /** And to where the junction is behind them. */
  leave: number;
  /** Which stage of the signals releases this approach; null at a roundabout. */
  phase: 0 | 1 | null;
}

/** Samples used to walk a route looking for junctions. */
const WALK_STEP = 2;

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
  const road = roadIn(network, roadId);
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

type Meeting = { crossing: RoadNetwork['crossings'][number]; reach: number };
const meetingsByNetwork = new WeakMap<RoadNetwork, Grid<Meeting>>();

/** The junctions at grade and how far each reaches: one answer for every route. */
function meetingsOf(network: RoadNetwork): Grid<Meeting> {
  let meetings = meetingsByNetwork.get(network);
  if (!meetings) {
    const edges = new Map(network.roads.map(r => [r.road.id, corridorSection(r.road.type).edge]));
    meetings = new Grid(60);
    for (const crossing of network.crossings) {
      if (crossing.overId !== null) continue;
      // The painted bar, so traffic waits at the line on the ground.
      const reach = crossing.style === 'roundabout'
        // Clear of where the lanes begin to bend into the ring.
        ? roundaboutRadii(crossing).outer + 5
        : stopBarDistance(Math.max(edges.get(crossing.primaryId) ?? 0, edges.get(crossing.secondaryId) ?? 0));
      const { x, y: z } = crossing.point;
      meetings.add({ crossing, reach }, x - reach, z - reach, x + reach, z + reach);
    }
    meetingsByNetwork.set(network, meetings);
  }
  return meetings;
}

/** The junctions along one route, in the order they are met. */
export function junctionsAlong(path: DrivablePath, network: RoadNetwork): JunctionPass[] {
  // Only those it can come to. The curve strays a little from the points it is
  // drawn through, and they are never more than a few metres apart.
  const filed = meetingsOf(network);
  const meetings = [...new Set(path.curve.points.flatMap(p => filed.around(p.x, p.z, 15)))];
  if (meetings.length === 0) return [];

  const passes: JunctionPass[] = [];
  const open = new Map<string, JunctionPass>();
  const point = new THREE.Vector3();
  const tangent = new THREE.Vector3();

  const steps = Math.max(2, Math.ceil(path.length / WALK_STEP));
  // How far the curve's own idea of distance along itself can be out, and a
  // step more, so that a stride never lands past the edge of a junction.
  const slack = (2 * path.length) / path.curve.arcLengthDivisions + WALK_STEP;

  for (let i = 0, stride = 1; i <= steps; i += stride) {
    const travelled = (i / steps) * path.length;
    path.curve.getPointAt(i / steps, point);

    let gap = Infinity;
    for (const { crossing, reach } of meetings) {
      const distance = Math.hypot(point.x - crossing.point.x, point.z - crossing.point.y);
      gap = Math.min(gap, distance - reach);
      const pass = open.get(crossing.key);
      if (distance > reach) {
        if (pass) open.delete(crossing.key);
        continue;
      }
      if (pass) { pass.leave = travelled; continue; }

      // The stage comes from the way the route is travelling as it arrives, so
      // two streams that cross are never released together.
      path.curve.getTangentAt(i / steps, tangent);
      const entered: JunctionPass = {
        key: crossing.key, enter: travelled, leave: travelled,
        phase: crossing.style !== 'signals' ? null : alignedWithPrimary(crossing, tangent, network) ? 0 : 1
      };
      open.set(crossing.key, entered);
      passes.push(entered);
    }
    // The nearest junction is `gap` metres off, so nothing before then can be
    // in one. Most of a route is between junctions, and is stepped over.
    stride = Math.max(1, Math.floor((gap - slack) / WALK_STEP));
  }

  return passes;
}
