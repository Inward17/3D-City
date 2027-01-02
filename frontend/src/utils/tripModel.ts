import * as THREE from 'three';
import { Location } from '../types/city';
import { RoadNetwork, NetworkRoad, StreetLink } from './roadNetwork';
import { Crossing, roundaboutRadii, slicePath } from './roadCrossings';
import { buildingCapacity, occupancyFactor } from './cityMetrics';
import { FREE_FLOW_SPEED } from './scale';
import { corridorSection, levelAtNearest } from './corridor';
import { streetLength } from './streets';
import { DriveOn } from './drivingSide';
import { Heap } from './heap';

/**
 * Trips.
 *
 * Vehicles used to pick a road at random, slide along it, then teleport to
 * another unrelated road. Nothing about that was a journey: there was no
 * origin, no destination, and no reason for any vehicle to be where it was.
 * A building's position could not affect traffic, because traffic was spread
 * uniformly over every road no matter what stood where.
 *
 * Here a trip is a real origin-destination pair routed over the road graph, so
 * moving a building changes which roads carry its traffic.
 *
 * Deliberately still missing: routes do not answer to traffic. Vehicles queue
 * and give way as they drive (utils/traffic), but every route is the free-flow
 * shortest path however many vehicles use it. That is the next layer
 * (equilibrium assignment), and it is what would make the junction styles
 * affect travel time.
 */

/** Distance at which a destination is about half as attractive as an adjacent one. */
export const DETERRENCE_HALF_DISTANCE = 300;

/**
 * Share of a building's occupants that come and go in an average hour, over and
 * above the net change predicted by the occupancy curve.
 *
 * Without this a city at 03:00 — when no curve is moving — would generate no
 * trips at all and the roads would be empty. Real cities never fully stop.
 */
export const BACKGROUND_CHURN = 0.06;

export interface TripEnd {
  id: string;
  /** Departures generated here this hour. */
  production: number;
  /** Arrivals drawn here this hour. */
  attraction: number;
}

export interface GraphEdge {
  to: string;
  linkId: string;
  roadId: string;
  /** True when the route traverses this road against its stored direction. */
  reversed: boolean;
  /** Real length of the routed centre-line, in metres. */
  length: number;
  /** Seconds to drive it at free-flow speed. */
  time: number;
}

export type TripGraph = Map<string, GraphEdge[]>;

/**
 * Adjacency over the network's links, so a journey can turn at any junction it
 * comes to. Lengths are the distance actually driven, climb over a bridge
 * included.
 */
export function buildTripGraph(network: RoadNetwork): TripGraph {
  const graph: TripGraph = new Map();

  const add = (from: string, edge: GraphEdge) => {
    const list = graph.get(from);
    if (list) list.push(edge);
    else graph.set(from, [edge]);
  };

  const typeOf = new Map(network.roads.map(r => [r.road.id, r.road.type]));
  for (const link of network.links) {
    const length = pathLength(link.path);
    const time = length / FREE_FLOW_SPEED[typeOf.get(link.roadId)!];
    const edge = { linkId: link.id, roadId: link.roadId, length, time };

    add(link.from, { ...edge, to: link.to, reversed: false });
    add(link.to, { ...edge, to: link.from, reversed: true });
  }

  return graph;
}

export function pathLength(path: THREE.Vector3[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += path[i - 1].distanceTo(path[i]);
  return total;
}

/** Kerb to kerb length of all the streets, metres, climbs included. */
export const networkLength = (network: RoadNetwork): number =>
  network.roads.reduce((sum, { path }) => sum + pathLength(path), 0);

/**
 * The buildings that can be driven to from most of the city, and how many
 * people an hour have nowhere they could reach.
 *
 * Trips that cannot be made are not in the assignment at all, so cutting a
 * building off takes its traffic away: fewer vehicle-hours, and a plan that
 * looked better for it.
 */
export function reachable(graph: TripGraph, ends: TripEnd[]): { ids: Set<string>; unserved: number } {
  const groups = connected(graph, ends);

  const drawnTo = (group: TripEnd[]) => group.reduce((sum, e) => sum + e.attraction, 0);
  const everywhere = drawnTo(ends);
  // Each group's people wanted to go all over the city, in proportion to its pull.
  const unserved = everywhere === 0 ? 0 : groups.reduce((sum, group) =>
    sum + group.reduce((people, e) => people + e.production, 0) * (1 - drawnTo(group) / everywhere), 0);
  const largest = groups.reduce<TripEnd[]>((most, g) => (g.length > most.length ? g : most), []);
  return { ids: new Set(largest.length > 1 ? largest.map(e => e.id) : []), unserved };
}

/** Trip ends sorted into those that can be driven between. */
function connected(graph: TripGraph, ends: TripEnd[]): TripEnd[][] {
  const groups: TripEnd[][] = [];
  const endOf = new Map(ends.map(e => [e.id, e]));
  const seen = new Set<string>();
  for (const end of ends) {
    if (seen.has(end.id)) continue;
    const group: TripEnd[] = [];
    const waiting = [end.id];
    seen.add(end.id);
    for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
      const here = endOf.get(at);
      if (here) group.push(here);
      for (const { to } of graph.get(at) ?? []) {
        if (!seen.has(to)) { seen.add(to); waiting.push(to); }
      }
    }
    groups.push(group);
  }
  return groups;
}

export interface Route {
  /** Links traversed, in order, with the direction each is driven. */
  legs: { linkId: string; roadId: string; reversed: boolean }[];
  /** Places passed through, origin first and destination last. */
  nodes: string[];
  /** Total driving distance, metres. */
  length: number;
  /** Free-flow driving time, seconds. */
  time: number;
}

/**
 * Quickest route between two buildings, or null when they aren't connected.
 *
 * Dijkstra on driving time rather than distance, so a longer run on an arterial
 * beats a shorter crawl through residential streets — which is how drivers
 * actually choose, and it means the road classes matter.
 */
export function shortestRoute(graph: TripGraph, from: string, to: string): Route | null {
  return shortestRoutesFrom(graph, from).get(to) ?? null;
}

/**
 * Every route out of one origin, in a single pass.
 *
 * Building an OD matrix needs one of these per origin rather than one search
 * per pair, which is the difference between O(n · E log V) and O(n² · E log V).
 */
export function shortestRoutesFrom(
  graph: TripGraph, from: string,
  /** The only places a route is wanted to, if not everywhere. */
  wanted?: { has(node: string): boolean }
): Map<string, Route> {
  const best = new Map<string, number>([[from, 0]]);
  const previous = new Map<string, { node: string; edge: GraphEdge }>();
  const settled = new Set<string>();

  const waiting = new Heap<string>();
  waiting.push(0, from);
  while (waiting.size > 0) {
    const { cost: currentCost, item: current } = waiting.pop();
    if (settled.has(current)) continue;
    settled.add(current);

    for (const edge of graph.get(current) ?? []) {
      const cost = currentCost + edge.time;
      if (cost < (best.get(edge.to) ?? Infinity)) {
        best.set(edge.to, cost);
        previous.set(edge.to, { node: current, edge });
        waiting.push(cost, edge.to);
      }
    }
  }

  const routes = new Map<string, Route>();

  for (const [node, time] of best) {
    if (node === from || (wanted && !wanted.has(node))) continue;

    const legs: Route['legs'] = [];
    const nodes: string[] = [node];
    let length = 0;
    let at = node;

    while (at !== from) {
      const step = previous.get(at);
      if (!step) break;
      legs.push({ linkId: step.edge.linkId, roadId: step.edge.roadId, reversed: step.edge.reversed });
      nodes.push(step.node);
      length += step.edge.length;
      at = step.node;
    }

    if (legs.length > 0) routes.set(node, { legs: legs.reverse(), nodes: nodes.reverse(), length, time });
  }

  return routes;
}

/**
 * Departures and arrivals per building for a given hour.
 *
 * Derived from the movement already implied by the occupancy curves rather than
 * from a separate set of invented rates: a building whose occupancy is climbing
 * is drawing arrivals, one whose occupancy is falling is generating departures.
 * That produces the morning and evening flip for free — offices fill while homes
 * empty, and the reverse at six — without labelling anything as home or work.
 */
export function tripEnds(locations: Location[], hour: number): TripEnd[] {
  const previousHour = (Math.floor(hour) + 23) % 24;

  return locations.map(location => {
    const capacity = buildingCapacity(location);
    const now = capacity * occupancyFactor(location.type, Math.floor(hour), location.zone);
    const before = capacity * occupancyFactor(location.type, previousHour, location.zone);

    const change = now - before;
    const churn = now * BACKGROUND_CHURN;

    return {
      id: location.id,
      production: Math.max(0, -change) + churn,
      attraction: Math.max(0, change) + churn
    };
  });
}

/** Buildings a city may have before neighbours start to share their trips. */
const MAX_ZONES = 150;

/**
 * Trip ends gathered into zones, as traffic models do with a district.
 *
 * Every pair of ends is a journey to route, so an imported town of 600
 * buildings would have 360,000. Past `MAX_ZONES`, each building's trips are
 * counted at the busiest one close by that it can be driven to from. None are
 * lost; they join the street a few doors along, and never one across a river.
 */
export function zonesOf(ends: TripEnd[], locations: Location[], graph: TripGraph): TripEnd[] {
  if (ends.length <= MAX_ZONES) return ends;
  const at = new Map(locations.map(l => [l.id, l.position]));
  // Only somewhere on a street can stand for its neighbours.
  const byWeight = ends.filter(e => graph.has(e.id))
    .sort((a, b) => b.production + b.attraction - a.production - a.attraction);

  const groupOf = new Map(connected(graph, byWeight).flatMap((group, i) => group.map(e => [e.id, i] as const)));
  // And one for each part of town that is cut off, however many there are.
  const most = MAX_ZONES - 1 + new Set(groupOf.values()).size;

  for (let reach = 30; ; reach *= 1.25) {
    const zones: TripEnd[] = [];
    for (const end of byWeight) {
      const [x, , z] = at.get(end.id)!;
      let nearest: TripEnd | null = null;
      let distance = reach;
      for (const zone of zones) {
        if (groupOf.get(zone.id) !== groupOf.get(end.id)) continue;
        const [zx, , zz] = at.get(zone.id)!;
        const d = Math.hypot(zx - x, zz - z);
        if (d < distance) { nearest = zone; distance = d; }
      }
      if (nearest) {
        nearest.production += end.production;
        nearest.attraction += end.attraction;
      } else if (zones.push({ ...end }) > most) break;
    }
    if (zones.length <= most) return zones;
  }
}

export interface Trip {
  fromId: string;
  toId: string;
  route: Route;
  /** Vehicles per hour on this movement. */
  flow: number;
}

/**
 * Origin-destination flows, distributed by a singly-constrained gravity model:
 * a trip leaving i picks its destination in proportion to how much each j is
 * attracting and how easy j is to reach.
 *
 * Singly rather than doubly constrained — every origin sends exactly what it
 * generates, but a destination may receive more or less than its attraction
 * suggests. Balancing both sides needs Furness iteration and buys little while
 * there is no capacity to respect.
 */
export function buildTrips(
  graph: TripGraph,
  ends: TripEnd[],
  occupantsPerVehicle: number
): Trip[] {
  const attractionOf = new Map(ends.map(e => [e.id, e.attraction]));
  const trips: Trip[] = [];

  for (const origin of ends) {
    if (origin.production <= 0) continue;

    const routes = shortestRoutesFrom(graph, origin.id, attractionOf);
    if (routes.size === 0) continue;

    // Deterrence: halves at DETERRENCE_HALF_DISTANCE, so nearby destinations
    // dominate without distant ones dropping out entirely.
    const candidates: { toId: string; route: Route; weight: number }[] = [];
    let totalWeight = 0;

    for (const [toId, route] of routes) {
      const attraction = attractionOf.get(toId) ?? 0;
      if (attraction <= 0) continue;

      const deterrence = 1 / (1 + (route.length / DETERRENCE_HALF_DISTANCE) ** 2);
      const weight = attraction * deterrence;
      if (weight <= 0) continue;

      candidates.push({ toId, route, weight });
      totalWeight += weight;
    }

    if (totalWeight <= 0) continue;

    for (const candidate of candidates) {
      const people = origin.production * (candidate.weight / totalWeight);
      const flow = people / occupantsPerVehicle;
      if (flow <= 0) continue;

      trips.push({ fromId: origin.id, toId: candidate.toId, route: candidate.route, flow });
    }
  }

  return trips;
}

/**
 * A trip as something to drive: one continuous curve from origin to
 * destination, with the length and speed needed to travel it at a real rate.
 */
/**
 * One road within a journey, and where along the journey it falls.
 *
 * Recorded because two vehicles on the same street are usually not on the same
 * *journey*: a couple of hundred origin-destination routes share a couple of
 * dozen roads. Without knowing which road a vehicle is on, car following can
 * only relate vehicles that happen to share an entire route — which is almost
 * none of them, so traffic drove straight through itself.
 */
export interface DrivableLeg {
  roadId: string;
  /** Travelling against the road's stored direction. */
  reversed: boolean;
  /** Distance along the journey at which this leg starts and ends. */
  start: number;
  end: number;
  /**
   * How far along the street, in the direction of travel, the leg starts.
   * Journeys join a street anywhere, so this is what puts two vehicles on it
   * into one coordinate.
   */
  along: number;
  /** Half the carriageway, for placing a vehicle in its own lane. Zero on a ring. */
  halfWidth: number;
}

export interface DrivablePath {
  curve: THREE.CatmullRomCurve3;
  /** The roads this journey runs over, in order. */
  legs: DrivableLeg[];
  /** Metres, so progress can advance at a speed rather than a fraction. */
  length: number;
  /** Length-weighted free-flow speed over the roads used, m/s. */
  speed: number;
  /** Vehicles per hour choosing this movement; used to sample realistically. */
  flow: number;
  fromId: string;
  toId: string;
}

/** What building a driving line looks up, indexed once for all the trips. */
interface DrivingIndex {
  roads: Map<string, NetworkRoad>;
  links: Map<string, StreetLink>;
  crossings: Map<string, Crossing>;
  /** Heights round each roundabout's circulating lane, evenly spaced. */
  rings: Map<string, number[]>;
}

const RING_SAMPLES = 32;

function drivingIndex(network: RoadNetwork): DrivingIndex {
  const roads = new Map(network.roads.map(r => [r.road.id, r]));
  const rings = new Map<string, number[]>();
  for (const c of network.crossings) {
    if (c.style !== 'roundabout') continue;
    const arms = [c.primaryId, c.secondaryId].map(id => roads.get(id)!.path);
    const { lane } = roundaboutRadii(c);
    rings.set(c.key, Array.from({ length: RING_SAMPLES }, (_, i) => {
      const a = (i / RING_SAMPLES) * Math.PI * 2;
      return levelAtNearest(arms, c.point.x + Math.cos(a) * lane, c.point.y + Math.sin(a) * lane);
    }));
  }
  return {
    roads, rings,
    links: new Map(network.links.map(l => [l.id, l])),
    crossings: new Map(network.crossings.map(c => [c.key, c]))
  };
}

/** Room a turn takes beyond the carriageway being turned into, metres. */
const TURN_RUN = 4;
/** Where two streets join end to end there is no junction to size a turn by. */
const CORNER_RUN = 10;
/** Angle over which a vehicle joins and leaves a roundabout's lane. */
const RING_MERGE = 0.35;

/** A stretch of one street driven without turning. */
interface Run {
  entry: NetworkRoad;
  reversed: boolean;
  /** Along the street as drawn, whichever way it is driven. */
  start: number;
  end: number;
  /** The crossing this run ends at, if it ends at one. */
  crossing?: Crossing;
}

function runsOf(trip: Trip, index: DrivingIndex): Run[] {
  const runs: Run[] = [];
  for (const leg of trip.route.legs) {
    const link = index.links.get(leg.linkId);
    const entry = link && index.roads.get(link.roadId);
    if (!link || !entry) continue;

    const ahead = leg.reversed ? link.fromCrossing : link.toCrossing;
    const crossing = ahead === undefined ? undefined : index.crossings.get(ahead);
    const last = runs[runs.length - 1];
    if (last && last.entry === entry && last.reversed === leg.reversed && last.crossing?.style !== 'roundabout') {
      last.start = Math.min(last.start, link.start);
      last.end = Math.max(last.end, link.end);
      last.crossing = crossing;
    } else {
      runs.push({ entry, reversed: leg.reversed, start: link.start, end: link.end, crossing });
    }
  }
  return runs;
}

/** Points turning from one street into another, on a curve through the corner. */
function turn(from: THREE.Vector3, corner: THREE.Vector2, to: THREE.Vector3): THREE.Vector3[] {
  return [1, 2, 3, 4, 5].map(i => {
    const t = i / 6;
    const [a, b, c] = [(1 - t) ** 2, 2 * t * (1 - t), t ** 2];
    return new THREE.Vector3(
      a * from.x + b * corner.x + c * to.x,
      from.y + (to.y - from.y) * t,
      a * from.z + b * corner.y + c * to.z
    );
  });
}

/**
 * Points round a roundabout, the way this country's traffic goes round one.
 *
 * Seen from above the angle grows clockwise, which is the way round for traffic
 * keeping left. The full sweep is taken whichever exit that makes it: turning
 * across the oncoming side means going three quarters of the way round.
 */
function circulate(
  from: THREE.Vector3, crossing: Crossing, to: THREE.Vector3, levels: number[], sign: 1 | -1
): THREE.Vector3[] {
  const { x: cx, y: cz } = crossing.point;
  const { lane } = roundaboutRadii(crossing);
  const full = Math.PI * 2;
  const begin = Math.atan2(from.z - cz, from.x - cx);
  const finish = Math.atan2(to.z - cz, to.x - cx);
  const sweep = ((sign * (finish - begin)) % full + full) % full;
  const merge = Math.min(RING_MERGE, sweep / 4);
  const travelled = sweep - 2 * merge;
  const steps = Math.max(2, Math.ceil(travelled / 0.25));

  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = begin + sign * (merge + (travelled * i) / steps);
    const at = ((angle / full) * RING_SAMPLES % RING_SAMPLES + RING_SAMPLES) % RING_SAMPLES;
    const low = Math.floor(at) % RING_SAMPLES;
    const y = levels[low] + (levels[(low + 1) % RING_SAMPLES] - levels[low]) * (at - Math.floor(at));
    return new THREE.Vector3(cx + Math.cos(angle) * lane, y, cz + Math.sin(angle) * lane);
  });
}

/**
 * A trip's streets joined into a single driving line.
 *
 * Each street is driven down its own centre-line - the lane offset is added
 * when a vehicle is placed - and cut short of every junction it turns at, where
 * a curve carries it into the next one. Everything stays on tarmac.
 */
function drivingLine(trip: Trip, index: DrivingIndex, side: DriveOn): DrivablePath | null {
  const runs = runsOf(trip, index);
  const points: THREE.Vector3[] = [];
  const legs: DrivableLeg[] = [];
  let travelled = 0;
  let speedDistance = 0;

  const append = (more: THREE.Vector3[]) => {
    for (const p of more) {
      const last = points[points.length - 1];
      const step = last ? last.distanceTo(p) : 0;
      // A repeated point has no direction for a curve to leave it in.
      if (last && step < 0.01) continue;
      points.push(p);
      travelled += step;
    }
  };

  const reach = (crossing?: Crossing) => !crossing ? CORNER_RUN
    : crossing.style === 'roundabout' ? roundaboutRadii(crossing).outer + TURN_RUN
      : crossing.junctionWidth / 2 + TURN_RUN;

  runs.forEach((run, i) => {
    const { entry, reversed } = run;
    const before = runs[i - 1];
    const length = run.end - run.start;
    // At most just under half each, so a short block still has a middle.
    const lead = before ? Math.min(reach(before.crossing), length * 0.45) : 0;
    const tail = i + 1 < runs.length ? Math.min(reach(run.crossing), length * 0.45) : 0;
    const start = run.start + (reversed ? tail : lead);
    const end = run.end - (reversed ? lead : tail);
    const own = slicePath(entry.path, start, end);
    if (reversed) own.reverse();

    if (before) {
      const from = points[points.length - 1];
      const ring = before.crossing && index.rings.get(before.crossing.key);
      const joinedAt = travelled;
      if (before.crossing && ring) {
        append(circulate(from, before.crossing, own[0], ring, side === 'left' ? 1 : -1));
        /*
          Its own leg, with no width: on the ring a vehicle follows the
          circulating lane itself. Keyed by the arm it came in on, since
          vehicles from different arms are not in one another's coordinate.
        */
        legs.push({
          roadId: `ring:${before.crossing.key}:${before.entry.road.id}`, reversed: before.reversed,
          start: joinedAt, end: travelled, along: 0, halfWidth: 0
        });
      } else {
        const last = slicePath(before.entry.path, before.start, before.end);
        const corner = before.crossing?.point ?? (before.reversed
          ? new THREE.Vector2(last[0].x, last[0].z)
          : new THREE.Vector2(last[last.length - 1].x, last[last.length - 1].z));
        append(turn(from, corner, own[0]));
      }
    }
    if (before) append([own[0]]);
    const at = travelled;
    append(own);

    legs.push({
      roadId: entry.road.id,
      reversed,
      start: at,
      end: travelled,
      along: reversed ? streetLength(entry.road.path) - end : start,
      halfWidth: corridorSection(entry.road.type).kerb
    });
    speedDistance += (travelled - at) * FREE_FLOW_SPEED[entry.road.type];
  });

  if (points.length < 2 || travelled <= 0) return null;
  const onStreets = legs.reduce((sum, l) => sum + (l.halfWidth > 0 ? l.end - l.start : 0), 0);

  return {
    curve: new THREE.CatmullRomCurve3(points),
    legs,
    length: travelled,
    speed: onStreets > 0 ? speedDistance / onStreets : FREE_FLOW_SPEED.residential,
    flow: trip.flow,
    fromId: trip.fromId,
    toId: trip.toId
  };
}

export function toDrivablePath(
  trip: Trip, network: RoadNetwork, side: DriveOn = 'left'
): DrivablePath | null {
  return drivingLine(trip, drivingIndex(network), side);
}

/**
 * Which road a vehicle is on, given how far it has travelled.
 *
 * Returns null in the gaps — the turns that carry a journey from one street
 * into the next, where the vehicle is between the two and belongs to neither.
 */
export function legAt(path: DrivablePath, distance: number): DrivableLeg | null {
  for (const leg of path.legs) {
    if (distance >= leg.start && distance <= leg.end) return leg;
  }
  return null;
}

/**
 * The trips worth drawing vehicles on: the busiest few from each place, so that
 * a vehicle arriving anywhere still has somewhere to go next. A city has twenty
 * thousand pairs of places and a couple of hundred vehicles.
 */
export function busiestTrips(trips: Trip[], each: number): Trip[] {
  const from = new Map<string, Trip[]>();
  for (const trip of trips) {
    const own = from.get(trip.fromId);
    if (own) own.push(trip); else from.set(trip.fromId, [trip]);
  }
  return [...from.values()].flatMap(own => own.sort((a, b) => b.flow - a.flow).slice(0, each));
}

/** Turn routed trips into driving lines, dropping any that cannot be built. */
export function tripsToDrivablePaths(
  trips: Trip[],
  network: RoadNetwork,
  side: DriveOn = 'left'
): DrivablePath[] {
  const index = drivingIndex(network);
  const paths: DrivablePath[] = [];
  for (const trip of trips) {
    const path = drivingLine(trip, index, side);
    if (path) paths.push(path);
  }
  return paths;
}

/**
 * Every trip in the city at free-flow, ready to drive.
 *
 * Routes here ignore congestion. Anything that should respond to how busy the
 * roads are wants `assignCity` instead, and to pass its trips through
 * `tripsToDrivablePaths`.
 */
export function buildDrivablePaths(
  network: RoadNetwork,
  locations: Location[],
  hour: number,
  occupantsPerVehicle: number,
  side: DriveOn = 'left'
): DrivablePath[] {
  const graph = buildTripGraph(network);
  const trips = buildTrips(graph, tripEnds(locations, hour), occupantsPerVehicle);
  return tripsToDrivablePaths(trips, network, side);
}

/**
 * Move a vehicle along its trip by one frame's worth of driving.
 *
 * `progress` is a *fraction* of this particular trip, so the metres covered
 * have to be divided by the trip's own length. Skipping that division is what
 * the old model did: "speed" then meant fraction-per-second, every vehicle
 * crossed every road in the same number of seconds however long it was, and a
 * car on a 350 m road was doing 63 km/h while the same car on a 100 m road
 * crawled at 18.
 *
 * Lives here rather than inline in the render loop so it can be tested without
 * mounting a canvas.
 *
 * @param speedFactor vehicle's multiplier on the road's free-flow speed
 * @param delta seconds since the previous frame
 */
export function advanceAlongTrip(
  progress: number,
  path: Pick<DrivablePath, 'length' | 'speed'>,
  speedFactor: number,
  delta: number
): number {
  if (path.length <= 0) return progress;
  return progress + (path.speed * speedFactor * delta) / path.length;
}

/**
 * The next journey for a vehicle that has just arrived somewhere.
 *
 * Continues from where it stopped rather than reappearing across the city. As
 * well as removing the last teleport, this matters because short hops are real:
 * two buildings 42 m apart have an 12 m road between them, driven in under a
 * second, and a vehicle that jumped elsewhere on finishing it would visibly
 * flicker between unrelated streets several times a second.
 *
 * Falls back to sampling the whole city when nothing departs from here — a
 * dead-end destination that generates no trips of its own.
 *
 * @param arriving the leg it arrived on. A journey carrying on the same way is
 *   taken over one that would have it turn round on the spot.
 * @param roll a value in [0, 1)
 */
export function nextTripFrom(
  paths: DrivablePath[],
  arrivedAt: string,
  roll: number,
  arriving?: DrivableLeg
): number {
  let onward: number[] = [];
  for (let i = 0; i < paths.length; i++) if (paths[i].fromId === arrivedAt) onward.push(i);

  const ahead = arriving ? onward.filter(i => {
    const [first] = paths[i].legs;
    return first?.roadId === arriving.roadId && first.reversed === arriving.reversed;
  }) : [];
  if (ahead.length > 0) onward = ahead;
  const total = onward.reduce((sum, i) => sum + paths[i].flow, 0);

  if (onward.length === 0 || total <= 0) return sampleByFlow(paths, roll);

  let target = roll * total;
  for (const index of onward) {
    target -= paths[index].flow;
    if (target <= 0) return index;
  }
  return onward[onward.length - 1];
}

/**
 * Pick a trip in proportion to its flow, so busy movements carry more vehicles.
 *
 * @param roll a value in [0, 1)
 */
export function sampleByFlow(paths: DrivablePath[], roll: number): number {
  const total = paths.reduce((sum, p) => sum + p.flow, 0);
  if (total <= 0) return 0;

  let target = roll * total;
  for (let i = 0; i < paths.length; i++) {
    target -= paths[i].flow;
    if (target <= 0) return i;
  }
  return paths.length - 1;
}
