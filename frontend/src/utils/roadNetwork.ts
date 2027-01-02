import * as THREE from 'three';
import { Location, Road } from '../types/city';
import {
  findCrossings, roomAsBefore, bridgeSpans, riseAt, elevatePath, roundaboutRadii, slicePath, BRIDGE_CLEARANCE,
  Crossing, RoutedRoad, CrossingStyle
} from './roadCrossings';
import { ROAD_SURFACE_Y } from './scale';
import { corridorSection, nearestCentre } from './corridor';
import {
  naturalElevationAt, elevationAt, gradeOf, MAX_ROAD_GRADE, DESIGN_GRADE, QUEUE, Earthwork
} from './terrain';
import { Grid } from './grid';
import { curvesFor } from './irc';
import { regradeProfile } from './roadGrading';
import { refine } from './roadGeometry';
import { distanceToFootprint, footprintGrid, footprintOf, KeepOut, maxDimensionsFor } from './buildingCollision';
import { getEffectiveDimensions } from './buildingDimensions';
import { Frontage, frontagesOf, furthestStreet, keptByStreets, nearestOnStreet, streetKeepOuts, streetLength } from './streets';

/**
 * The finished road network: every street laid on the ground, levelled with the
 * ones it crosses and raised over any it bridges.
 *
 * This exists so the road ribbons and the vehicle paths are built from the same
 * source. They were computed independently once before, and the two drifted —
 * the ribbons meandered while the cars drove dead straight, so traffic ran
 * beside its own roads. Anything that needs a driving line should call this.
 */
export interface NetworkRoad extends RoutedRoad {
  /** Crossings where this road is the one going over. */
  bridges: Crossing[];
}

/**
 * A stretch of one street between two places a driver can turn or stop: a
 * junction, a building's access, or the street's own end.
 */
export interface StreetLink {
  id: string;
  roadId: string;
  from: string;
  to: string;
  /** Where it starts and ends, in metres along the street. */
  start: number;
  end: number;
  path: THREE.Vector3[];
  /** Key of the at-grade crossing at each end, where there is one. */
  fromCrossing?: string;
  toCrossing?: string;
  /** Crossings it passes over or under without meeting. */
  separated: string[];
}

export interface RoadNetwork {
  roads: NetworkRoad[];
  crossings: Crossing[];
  /** The streets cut up where traffic can change direction or stop. */
  links: StreetLink[];
  /** Where each building meets its street. Absent: nothing serves it. */
  access: Map<string, Frontage>;
  /**
   * Cuttings and embankments the graded roads require.
   *
   * Published rather than applied here, because installing them changes the
   * ground this network was routed over. The caller installs them once the
   * network is built; see `setEarthworks`.
   */
  earthworks: Earthwork[];
}

/**
 * Insert intermediate points so no segment is longer than `maxSegment`.
 * Needed before elevating a road: a bridge ramp can only be expressed if there
 * are vertices along it to raise.
 */
/**
 * Spacing at which a road samples the ground.
 *
 * A straight road is two points, so without this it would be a straight line in
 * three dimensions — cutting through every rise between its ends rather than
 * going over them.
 */
export const TERRAIN_SAMPLE = 8;

/** Each street as it was last laid on the ground. */
const laid = new WeakMap<Road['path'], THREE.Vector3[]>();

export function densify(path: THREE.Vector3[], maxSegment = 6): THREE.Vector3[] {
  if (path.length < 2) return path;

  const out: THREE.Vector3[] = [path[0]];

  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1];
    const to = path[i];
    const steps = Math.max(1, Math.ceil(from.distanceTo(to) / maxSegment));

    for (let s = 1; s <= steps; s++) {
      out.push(new THREE.Vector3().lerpVectors(from, to, s / steps));
    }
  }

  return out;
}

/**
 * @param crossingStyles how each crossing is resolved. Deliberately **not**
 *   optional: when it defaulted to `{}`, a caller that forgot it silently got
 *   an all-at-grade network. That is exactly how the vehicle layer ended up
 *   driving cars under a bridge deck the road layer had raised. Prefer the
 *   `useRoadNetwork` hook, which supplies this from the store.
 */
/**
 * @param gradedRoads ids of roads that have been regraded — cut and filled to
 *   a buildable gradient instead of following the raw hillside. Defaults to
 *   none, which is the untouched ground-hugging behaviour, so omitting it can
 *   only ever under-report what has been built rather than invent it.
 */
export function buildRoadNetwork(
  locations: Location[],
  roads: Road[],
  crossingStyles: Record<string, CrossingStyle>,
  gradedRoads: string[] = []
): RoadNetwork {
  const graded = new Set(gradedRoads);
  const base: RoutedRoad[] = [];

  for (const road of roads) {
    if (road.path.length < 2 || streetLength(road.path) < 1) continue;

    /*
      The street is drawn in plan; height is applied here, because the ribbon
      builder takes it from each point - so a street both follows the ground and
      can ramp over a crossing. Following the terrain is what gives it a
      gradient, and a gradient is what makes one route genuinely harder than
      another of the same length.
    */
    const plan = densify(
      road.path.map(([x, z]) => new THREE.Vector3(x, 0, z)), TERRAIN_SAMPLE
    );
    let path = plan.map(p => new THREE.Vector3(
      p.x, naturalElevationAt(p.x, p.z) + ROAD_SURFACE_Y, p.z
    ));
    // The very same line as last time if it runs where it did, for findCrossings to know it by.
    const before = laid.get(road.path);
    if (before?.length === path.length && path.every((p, i) => p.equals(before[i]))) path = before;
    else laid.set(road.path, path);

    base.push({
      road, path, fromId: endNode(road.path[0]), toId: endNode(road.path[road.path.length - 1])
    });
  }

  // Buildings are passed in so a roundabout can be sized to fit the space
  // available, or refused where there is none.
  const crossings = findCrossings(base, crossingStyles, locations);
  giveRampsRoom(roads, crossings);

  /*
    Bring the roads at each at-grade crossing to one level before anything else
    looks at them, so the junction furniture and the carriageways cannot
    disagree — see levelAtCrossings.
  */
  // Bridges are part of the regraded level where they can be, else ramped on top like any other.
  const designed = gradeTogether(base, graded, crossings, true);
  const levelled = levelAtCrossings(designed ?? gradeTogether(base, graded, crossings, false) ?? base, crossings);

  const withBridges: NetworkRoad[] = levelled.map(entry => {
    // Only the road that goes *over* gets lifted; the one underneath and both
    // roads at an at-grade crossing stay on the ground.
    const bridges = crossings.filter(c => c.overId === entry.road.id);

    const ramped = bridges.length > 0 && !(designed && graded.has(entry.road.id));
    const path = ramped ? elevatePath(entry.path, bridges) : entry.path;

    return { ...entry, bridges, path };
  });

  /*
    Two streets joined end to end have to arrive there at one height. Each was
    levelled and ramped by itself, so with a bridge or a junction on one of them
    near the join, the other started a step below it. The junctions are held as
    well, or raising a street here would take it off the one it crosses there.
  */
  const joins = joinsOf(withBridges);
  if (joins.length > 0) {
    const level = levelPlatforms(withBridges, [...joins, ...platformsOf(crossings)]);
    withBridges.forEach((entry, i) => { entry.path = level[i].path; });
  }

  /*
    A deck clears the road below by its full height only if that road is on
    the ground. Where the road below is itself climbing to a bridge of its own
    nearby, the deck passed little more than a metre over it, its footways
    and banks laid across the lower carriageway. Lift such a deck by what it
    is short, ramped the same way.
  */
  // Repeated, because lifting one deck can lift the road under another.
  for (let round = 0; round < 4; round++) for (const crossing of crossings) {
    if (crossing.overId === null) continue;
    const over = withBridges.find(entry => entry.road.id === crossing.overId);
    const under = withBridges.find(entry => entry.road.id === crossing.underId);
    if (!over || !under) continue;
    const overY = nearestCentre([over.path], crossing.point.x, crossing.point.y)?.y;
    const underY = nearestCentre([under.path], crossing.point.x, crossing.point.y)?.y;
    if (overY === undefined || underY === undefined) continue;
    const short = underY + BRIDGE_CLEARANCE - overY;
    if (short > 0.05) over.path = elevatePath(over.path, [crossing], short);
  }

  /*
    Only graded roads disturb the ground. A road left following the natural
    surface has, by definition, nothing to excavate.
  */
  const earthworks: Earthwork[] = withBridges
    .filter(entry => graded.has(entry.road.id) && entry.bridges.length === 0)
    .map(entry => ({
      /*
        The formation, not the carriageway: the ground the road is laid on,
        which is ROAD_SURFACE_Y below its surface. Publishing the surface
        instead would excavate to exactly the road's own level, leaving the
        two coplanar and fighting for the same pixels — and would make each
        rebuild read back its own surface and creep upward by the offset.
      */
      path: entry.path.map(
        p => new THREE.Vector3(p.x, p.y - ROAD_SURFACE_Y, p.z)
      ),
      halfWidth: corridorSection(entry.road.type).edge
    }));

  return { roads: withBridges, crossings, earthworks, ...linksOf(withBridges, crossings, locations) };
}

/**
 * The same streets with other buildings along them, or null if a building that
 * came, went or moved leaves a junction more or less room for a roundabout.
 * Then they have to be laid out again.
 */
export function withBuildings(network: RoadNetwork, before: Location[], locations: Location[]): RoadNetwork | null {
  const [old, now] = [new Set(before), new Set(locations)];
  const changed = [...before.filter(l => !now.has(l)), ...locations.filter(l => !old.has(l))];
  if (changed.length === 0 || !roomAsBefore(network.crossings, changed, locations)) return null;
  return { ...network, ...linksOf(network.roads, network.crossings, locations) };
}

/** Clear of the junction's own tarmac and crossings, metres. */
const JUNCTION_CLEAR = 10;

/** Tell each bridge how long its ramps may be: they must land before the next junction or the street's end. */
function giveRampsRoom(roads: Road[], crossings: Crossing[]): void {
  for (const bridge of crossings) {
    const road = roads.find(r => r.id === bridge.overId);
    if (!road) continue;
    const along = (c: Crossing) => nearestOnStreet(road.path, c.point.x, c.point.y).along;
    const at = along(bridge);
    const stops = crossings
      .filter(c => c.overId === null && (c.primaryId === road.id || c.secondaryId === road.id))
      .map(c => ({ at: along(c), clear: c.junctionWidth / 2 + JUNCTION_CLEAR }));
    const room = (gap: (stop: number) => number, end: number) => Math.min(
      end, ...stops.filter(s => gap(s.at) > 0).map(s => gap(s.at) - s.clear)
    );
    bridge.room = [room(s => at - s, at), room(s => s - at, streetLength(road.path) - at)];
  }
}

/**
 * Regrade the chosen streets, all at once.
 *
 * Each by itself could be made gentle, but where two meet the lower one was then
 * lifted to the other, which steepened it again right at the junction. So the
 * junction's level is part of the design: raise each street to it, regrade, and
 * repeat until nothing has to move. Every step only raises, and by no more than
 * the hill calls for, so it settles.
 *
 * With `bridges`, a deck is one more level to reach, so its ramps come out at
 * the same gentle slope. Two streets that each bridge the other within a block
 * would push one another up for ever; null then.
 */
function gradeTogether(
  base: RoutedRoad[], graded: Set<string>, crossings: Crossing[], bridges: boolean
): RoutedRoad[] | null {
  if (!base.some(r => graded.has(r.road.id))) return base;
  const decks = base.filter(r => bridges && graded.has(r.road.id)).flatMap(({ road, path }) => {
    const mine = crossings.filter(c => c.overId === road.id);
    const along = [0];
    for (let i = 1; i < path.length; i++) {
      along.push(along[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z));
    }
    return mine.map(c => {
      const { from, to } = bridgeSpans(path, [c])[0];
      return { c, points: along.flatMap((d, i) => (d >= from - TERRAIN_SAMPLE && d <= to + TERRAIN_SAMPLE ? [i] : [])) };
    });
  });
  const level = crossings.filter(c => c.overId === null);
  const limits = new Map(base.filter(r => graded.has(r.road.id)).map(({ road, path }) => {
    const mine = level.filter(c => c.primaryId === road.id || c.secondaryId === road.id);
    return [road.id, path.slice(1).map((b, i) => Math.min(DESIGN_GRADE.street, ...mine
      .filter(c => Math.min(
        Math.hypot(b.x - c.point.x, b.z - c.point.y), Math.hypot(path[i].x - c.point.x, path[i].z - c.point.y)
      ) <= QUEUE)
      .map(c => DESIGN_GRADE[c.style === 'roundabout' ? 'roundabout' : 'junction'])))];
  }));

  const curves = new Map(base.filter(r => graded.has(r.road.id)).map(({ road, path }) => [road.id, curvesFor(road.type, path)]));

  const meetings = [...platformsOf(crossings), ...joinsOf(base)];
  let roads = base;
  for (let round = 0; round < 40; round++) {
    roads = roads.map(r => (graded.has(r.road.id) ? { ...r, path: regradeProfile(r.path, limits.get(r.road.id), curves.get(r.road.id)) } : r));
    let settled = true;
    for (const { x, z, roads: ids } of meetings) {
      const arms = roads.filter(r => ids.has(r.road.id));
      const top = Math.max(...arms.map(r => nearestCentre([r.path], x, z)?.y ?? -Infinity));
      for (const { road, path } of arms) {
        if (!graded.has(road.id) || top - (nearestCentre([path], x, z)?.y ?? top) < 0.01) continue;
        settled = false;
        // The point falls between two samples; hold both at its level.
        const near = path.map((p, i) => ({ i, d: Math.hypot(p.x - x, p.z - z) })).sort((a, b) => a.d - b.d).slice(0, 2);
        for (const { i } of near) path[i].y = Math.max(path[i].y, top);
      }
    }
    for (const { c, points } of decks) {
      const over = roads.find(r => r.road.id === c.overId)!.path;
      const under = roads.find(r => r.road.id === c.underId);
      const deck = (under ? nearestCentre([under.path], c.point.x, c.point.y)?.y ?? 0 : 0) + BRIDGE_CLEARANCE;
      for (const i of points) if (deck - over[i].y > 0.01) { over[i].y = deck; settled = false; }
    }
    if (settled) return roads;
  }
  return bridges ? null : roads;
}

/** A street's end as a place, so two streets drawn from one point join there. */
export const endNode = ([x, z]: [number, number]) => `end:${Math.round(x)},${Math.round(z)}`;

/** The node a crossing is, to the traffic model. */
export const junctionNode = (key: string) => `junction:${key}`;

/** Driveways keep this far from a junction, clear of the turns made there. */
const ACCESS_SETBACK = 20;
/** And this far from each other, so two never fall on one spot. */
const ACCESS_SPACING = 5;

const accessBy = keptByStreets((location: Location, streets: Road[]) => (
  { value: frontagesOf(location, streets)[0], reach: furthestStreet(footprintOf(location)) }
));

/**
 * Cut the streets into links.
 *
 * A bridge makes no node: the two streets do not connect there. A building's
 * node carries the building's own id, because journeys start and end there.
 */
function linksOf(
  roads: NetworkRoad[], crossings: Crossing[], locations: Location[]
): Pick<RoadNetwork, 'links' | 'access'> {
  const access = new Map<string, Frontage>();
  const streets = roads.map(r => r.road);
  const accessOf = accessBy(streets);
  for (const location of locations) {
    const nearest = accessOf(location);
    if (nearest) access.set(location.id, nearest);
  }

  const doorsOn = new Map<string, Array<{ id: string; at: number }>>();
  for (const [id, { roadId, along }] of access) {
    const own = doorsOn.get(roadId);
    if (own) own.push({ id, at: along }); else doorsOn.set(roadId, [{ id, at: along }]);
  }

  interface Mark { at: number; node: string; crossing?: string }
  const links: StreetLink[] = [];
  /** Street ends a building stands at: that end is the building's node. */
  const occupied = new Map<string, string>();

  const cut = roads.map(entry => {
    const { road } = entry;
    const total = streetLength(road.path);
    const mine = crossings
      .filter(c => c.primaryId === road.id || c.secondaryId === road.id)
      .map(c => ({ crossing: c, at: nearestOnStreet(road.path, c.point.x, c.point.y).along }));

    const fixed: Mark[] = mine
      .filter(({ crossing }) => crossing.overId === null)
      .map(({ crossing, at }) => ({ at, node: junctionNode(crossing.key), crossing: crossing.key }));
    if (!fixed.some(m => m.at < 1)) fixed.push({ at: 0, node: entry.fromId });
    if (!fixed.some(m => m.at > total - 1)) fixed.push({ at: total, node: entry.toId });
    fixed.sort((a, b) => a.at - b.at);

    const marks: Mark[] = [...fixed];
    const doors = (doorsOn.get(road.id) ?? [])
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

    for (let i = 0; i + 1 < fixed.length; i++) {
      const [lo, hi] = [fixed[i], fixed[i + 1]];
      let here = doors.filter(d => d.at >= lo.at && (d.at < hi.at || i + 2 === fixed.length));

      for (const end of [lo, hi]) {
        const at = here.find(d => Math.abs(d.at - end.at) < 1);
        if (!at || end.crossing || occupied.has(end.node)) continue;
        occupied.set(end.node, at.id);
        here = here.filter(d => d !== at);
      }

      const inset = (m: Mark) => (m.crossing ? Math.min(ACCESS_SETBACK, (hi.at - lo.at) / 3) : ACCESS_SPACING);
      const from = lo.at + inset(lo);
      const to = hi.at - inset(hi);
      let previous = -Infinity;
      const placed = here.map(d => (previous = Math.max(Math.min(Math.max(d.at, from), to), previous + ACCESS_SPACING)));
      // No room at that spacing: share the stretch out evenly instead.
      // Nor is there when the setbacks at the two ends overlap.
      const crowded = placed.length > 0 && (to < from || placed[placed.length - 1] > to);
      here.forEach((d, k) => marks.push({
        at: crowded ? lo.at + ((hi.at - lo.at) * (k + 1)) / (here.length + 1) : placed[k], node: d.id
      }));
    }
    return { entry, mine, marks: marks.sort((a, b) => a.at - b.at) };
  });

  const nodeOf = (mark: Mark) => occupied.get(mark.node) ?? mark.node;
  for (const { entry, mine, marks } of cut) {
    for (let i = 0; i + 1 < marks.length; i++) {
      const [a, b] = [marks[i], marks[i + 1]];
      links.push({
        id: `${entry.road.id}#${i}`,
        roadId: entry.road.id,
        from: nodeOf(a),
        to: nodeOf(b),
        start: a.at,
        end: b.at,
        path: slicePath(entry.path, a.at, b.at),
        fromCrossing: a.crossing,
        toCrossing: b.crossing,
        separated: mine
          .filter(m => m.crossing.overId !== null && m.at >= a.at && m.at < b.at)
          .map(m => m.crossing.key)
      });
    }
  }
  return { links, access };
}

/**
 * Distance over which an approach is eased onto a junction's common level.
 *
 * Long enough that the correction costs little gradient: the worst case on the
 * Pune site is 1.3 m, which over this distance is under 2% added to a road
 * already designed to 7.9%.
 */
const JUNCTION_LEVELLING_RUN = 80;

/**
 * Bring the roads meeting at an at-grade crossing to one level.
 *
 * Roads are regraded one at a time, which is fine until two of them cross. On
 * the Pune site that left four crossroads with their two carriageways up to
 * 1.3 m apart in height — not a junction at all, and the reason the raised road
 * and its embankment sliced through the junction drawn beside them.
 *
 * A real crossroads is levelled and its approaches regraded to suit, which is
 * what this does. The common level is the *highest* of the arms rather than
 * their mean, so roads only ever rise: everything downstream depends on a road
 * never dropping below the natural ground, because a cutting would have to be
 * excavated out of a ground mesh too coarse to hold one. The price is more fill
 * than a balanced design, on the approaches to every junction.
 *
 * Grade-separated crossings are left alone. Two roads being at different levels
 * is the entire point of a bridge.
 */
function levelAtCrossings(
  roads: RoutedRoad[],
  crossings: Crossing[]
): RoutedRoad[] {
  return levelPlatforms(roads, platformsOf(crossings));
}

const platformsOf = (crossings: Crossing[]): Platform[] => crossings
  .filter(crossing => crossing.overId === null)
  .map(crossing => ({
    x: crossing.point.x,
    z: crossing.point.y,
    roads: new Set([crossing.primaryId, crossing.secondaryId])
  }));

/** The places where streets join end to end. */
function joinsOf(roads: RoutedRoad[]): Platform[] {
  const ends = new Map<string, Platform>();
  for (const { road, fromId, toId } of roads) {
    for (const [node, [x, z]] of [[fromId, road.path[0]], [toId, road.path[road.path.length - 1]]] as const) {
      const here = ends.get(node) ?? { x, z, roads: new Set<string>() };
      here.roads.add(road.id);
      ends.set(node, here);
    }
  }
  return [...ends.values()].filter(e => e.roads.size > 1);
}

interface Platform {
  x: number;
  z: number;
  roads: Set<string>;
}

/**
 * Raise the roads meeting at each platform to its highest arrival, eased back
 * onto their own profiles over the levelling run.
 *
 * Only the meeting point is matched; the arms keep their own gradients through
 * it. Holding them flat across the junction looked tidier but lifted the
 * downhill arm by the fall across the whole junction and eased that back out,
 * which pushed roads the ground had left drivable past the limit. The junction
 * surface is draped to clear every arm instead - see levelAtNearest.
 */
function levelPlatforms(roads: RoutedRoad[], platforms: Platform[]): RoutedRoad[] {
  let levelled = roads;
  // Raising only, so this settles; a few rounds cover chained platforms.
  for (let round = 0; round < 4; round++) {
    const next = levelOnce(levelled, platforms);
    if (next.every((entry, i) => entry === levelled[i])) break;
    levelled = next;
  }
  return levelled;
}

function levelOnce(roads: RoutedRoad[], platforms: Platform[]): RoutedRoad[] {
  if (platforms.length === 0) return roads;

  const heightAt = (entry: RoutedRoad, platform: Platform) =>
    nearestCentre([entry.path], platform.x, platform.z)?.y ?? -Infinity;

  // Measured against the roads as they stand now, so the corrections for two
  // platforms on the same road do not chase each other.
  const entries = new Map(roads.map(entry => [entry.road.id, entry]));
  const arrivals = new Map<string, Array<{ platform: Platform; height: number; level: number }>>();
  for (const platform of platforms) {
    const arms = [...platform.roads].flatMap(id => {
      const entry = entries.get(id);
      return entry ? [{ id, height: heightAt(entry, platform) }] : [];
    });
    const level = Math.max(...arms.map(a => a.height));
    for (const { id, height } of arms) {
      const own = arrivals.get(id) ?? [];
      own.push({ platform, height, level });
      arrivals.set(id, own);
    }
  }

  return roads.map(entry => {
    const rises = (arrivals.get(entry.road.id) ?? [])
      .map(({ platform, height, level }) => ({ platform, rise: level - height }))
      .filter(({ rise }) => rise > 0 && Number.isFinite(rise));
    if (rises.length === 0) return entry;

    const path = entry.path.map(p => {
      /*
        The most any platform asks for, not their average. Averaging where two
        platforms' runs overlap - a crossroads forty metres from a building -
        left neither at its level. Taking the highest demand can lift one past
        its own level, which is why the pass is repeated until it settles.
      */
      let shift = 0;

      for (const { platform, rise } of rises) {
        const distance = Math.hypot(p.x - platform.x, p.z - platform.z);
        if (distance >= JUNCTION_LEVELLING_RUN) continue;

        // Smoothstep, so the approach meets both the junction and the
        // untouched road beyond it without a kink.
        const t = 1 - distance / JUNCTION_LEVELLING_RUN;
        shift = Math.max(shift, rise * t * t * (3 - 2 * t));
      }

      return new THREE.Vector3(p.x, p.y + shift, p.z);
    });

    return { ...entry, path };
  });
}

/** Stretches of a road to leave out, as planar distances along its path. */
export interface RoadGaps {
  /** Footways and centre line. */
  sides: Array<[number, number]>;
  /** Embankments, which reach out further than the corridor. */
  banks: Array<[number, number]>;
  /**
   * Where a bank's toe must stop, measured out from the centre-line along a
   * direction: halfway to the nearest other road's corridor. A ramp running beside a
   * parallel street spread its bank across that street's footway and tarmac
   * for a hundred metres.
   */
  toeLimit: (x: number, z: number, nx: number, nz: number, reach: number) => number;
  /** The carriageway itself. */
  carriageway: Array<[number, number]>;
  /**
   * Where the carriageway runs over part of a lesser road arriving at the same
   * place. Raised a few centimetres there, so the overlap that cannot be cut
   * away cleanly - the metres where the roads diverge - is decided by height.
   * `tier` is how many roads at that building this one outranks, so three
   * roads meeting there still lie at three distinct heights.
   */
  raised: Array<{ from: number; to: number; over: THREE.Vector3[]; tier: number }>;
}

/** Clear space kept between a building and the foot of a bank, metres. */
const LIGHT_WELL = 1.5;

const TYPE_RANK: Record<Road['type'], number> = { main: 3, secondary: 2, residential: 1 };

/**
 * Where each road runs through ground another road at the same level owns.
 *
 * Two roads meet at grade in two ways: crossing, and arriving at the same
 * building. Either way their corridors overlap, and everything one road lays
 * beside its carriageway - kerbed footway, centre line, bank - lands on the
 * other's tarmac, a few centimetres above it. The pavement laid across the
 * cross road and the dashes running through the junction were what flickered.
 *
 * Measured, not derived from the crossing angle: a cross-section of this road
 * is tested against the other's corridor at every sample, so curved roads and
 * roads converging on a building are handled the same as a straight crossroads.
 *
 * The carriageways themselves overlap too - same layer, same height, different
 * tarmac colour with traffic, and nothing to choose between them. At a building
 * nothing is laid over them, and an oblique crossing's overlap runs out past
 * its junction surface. So the lesser road gives way: its carriageway stops
 * wherever the other's covers it.
 *
 * @param only the roads to measure, if not all of them
 */
export function roadGaps(
  network: RoadNetwork, buildings: Location[] = [], only: NetworkRoad[] = network.roads
): Map<string, RoadGaps> {
  const walls = footprintGrid(buildings);
  const sectionOf = (entry: NetworkRoad) => corridorSection(entry.road.type);
  const atGrade = network.crossings.filter(c => c.overId === null);
  const corridorRuns = network.roads.flatMap(entry => shortRuns(entry.path).map(path => {
    const xs = path.map(p => p.x);
    const zs = path.map(p => p.z);
    const edge = sectionOf(entry).edge;
    return {
      entry, path, edge,
      minX: Math.min(...xs) - edge, maxX: Math.max(...xs) + edge,
      minZ: Math.min(...zs) - edge, maxZ: Math.max(...zs) + edge
    };
  }));

  const runs = new Grid<(typeof corridorRuns)[number]>(60);
  for (const run of corridorRuns) runs.add(run, run.minX, run.minZ, run.maxX, run.maxZ);

  const byId = new Map(network.roads.map((entry, i) => [entry.road.id, { entry, i }]));
  const atNode = new Map<string, NetworkRoad[]>();
  for (const entry of network.roads) {
    for (const node of new Set([entry.fromId, entry.toId])) atNode.set(node, [...(atNode.get(node) ?? []), entry]);
  }
  const crossingsOf = new Map<string, Crossing[]>();
  for (const c of atGrade) {
    for (const id of [c.primaryId, c.secondaryId]) crossingsOf.set(id, [...(crossingsOf.get(id) ?? []), c]);
  }
  const inOrder = (entries: NetworkRoad[]) =>
    [...new Set(entries)].sort((a, b) => byId.get(a.road.id)!.i - byId.get(b.road.id)!.i);

  return new Map(only.map(entry => {
    const own = sectionOf(entry);
    const mine = crossingsOf.get(entry.road.id) ?? [];
    const crossing = new Set(mine.flatMap(c =>
      c.primaryId === entry.road.id ? [c.secondaryId] : c.secondaryId === entry.road.id ? [c.primaryId] : []
    ));
    const sharing = inOrder([entry.fromId, entry.toId].flatMap(node => atNode.get(node)!)).filter(other => other !== entry);
    const meeting = inOrder([...sharing, ...[...crossing].flatMap(id => byId.get(id)?.entry ?? [])]);
    const outranks = (other: NetworkRoad) => {
      const d = TYPE_RANK[other.road.type] - TYPE_RANK[entry.road.type];
      return d !== 0 ? d > 0 : other.road.id < entry.road.id;
    };

    /*
      A signalised junction lays a kerbed corner from its surface's edge out a
      footway's width, all round between the arms. The arm's own footway
      starting inside that ring was the same kerb drawn twice at two heights.
    */
    const corners = mine
      .filter(c => c.style === 'signals')
      .map(c => {
        const at = new THREE.Vector3(c.point.x, 0, c.point.y);
        const half = Math.max(...[c.primaryId, c.secondaryId].map(id =>
          corridorSection(byId.get(id)?.entry.road.type ?? 'secondary').edge));
        return { path: [at, at], reach: half + corridorSection('secondary').footwayWidth, surface: half };
      });
    /*
      A roundabout is its own carriageway. The roads meeting there are routed
      round its island, and their own strips - tarmac, footways, centre line,
      banks - were drawn round the ring as well, above and below its surface.
      Inside the ring they stop and the ring carries the traffic.
    */
    const rings = mine
      .filter(c => c.style === 'roundabout')
      .map(c => {
        const at = new THREE.Vector3(c.point.x, 0, c.point.y);
        const { outer, lane } = roundaboutRadii(c);
        return { path: [at, at], reach: outer, lane };
      });
    const ringPartners = new Set(mine
      .filter(c => c.style === 'roundabout')
      .flatMap(c => c.primaryId === entry.road.id ? [c.secondaryId] : c.secondaryId === entry.road.id ? [c.primaryId] : []));
    /*
      A street that carries straight on from this one lies beside none of it:
      the two footways meet end to end, and stopping them short of each other
      left ten metres of a split street without either.
    */
    const corridors = meeting.filter(other => !carriesOn(entry, other)).map(other => ({ path: other.path, reach: sectionOf(other).edge }));
    const above = meeting.filter(outranks).map(other => ({ path: other.path, reach: sectionOf(other).kerb }));
    const sides = across(own.edge);

    const toeLimit = (x: number, z: number, nx: number, nz: number, reach: number) => {
      // Within reach of the bank on any side, not only under it: at a corner
      // the other street runs beside the bank and never crosses its line.
      const [x0, x1] = [Math.min(x, x + nx * reach) - reach, Math.max(x, x + nx * reach) + reach];
      const [z0, z1] = [Math.min(z, z + nz * reach) - reach, Math.max(z, z + nz * reach) + reach];
      const near = runs.near(x0, z0, x1, z1).filter(o => o.entry !== entry &&
        x0 <= o.maxX && x1 >= o.minX && z0 <= o.maxZ && z1 >= o.minZ);
      // A bank run into a building buried its ground floor. It stops short, on
      // a retaining wall, and leaves daylight at the windows.
      const beside = walls.around(x, z, reach + LIGHT_WELL).filter(w => distanceToFootprint(x, z, w) <= reach + LIGHT_WELL);
      if (near.length === 0 && beside.length === 0) return reach;
      for (let d = own.edge; d <= reach; d += 0.5) {
        const px = x + nx * d;
        const pz = z + nz * d;
        if (beside.some(w => distanceToFootprint(px, pz, w) < LIGHT_WELL)) return Math.max(own.edge, d - 0.5);
        for (const o of near) {
          const c = nearestCentre([o.path], px, pz);
          // Halfway to the other corridor, so a bank of its own coming the
          // other way meets this one rather than lying over it.
          if (c && Math.hypot(c.x - px, c.z - pz) - o.edge < d - own.edge) return Math.max(own.edge, d - 0.5);
        }
      }
      return reach;
    };

    return [entry.road.id, {
      toeLimit,
      sides: overlapGaps(entry.path, () => sides, [...corridors, ...corners, ...rings], 'any'),
      // The bank's toe lands as far out as the road stands up, times the batter.
      banks: overlapGaps(entry.path, p => {
        const toe = own.edge + Math.max(0.2, (p.y - elevationAt(p.x, p.z)) * own.batter);
        return across(toe);
      }, [...corridors, ...corners, ...rings], 'any'),
      carriageway: [
        ...overlapGaps(entry.path, () => [-own.kerb, 0, own.kerb], above, 'all'),
        // Under a signalised junction's own surface neither street shows, and
        // on a hillside one or the other came up through it.
        ...overlapGaps(entry.path, () => [-own.kerb, 0, own.kerb], corners.map(c => ({ ...c, reach: c.surface })), 'all'),
        /*
          Everything whose centre-line reaches the circulating lane: the arc
          round the island, and the last strip of each approach, whose corners
          swing past its end into the ring. A main road is wider than the ring
          it is routed round, so a whole-width test never cut either. What is
          left of the approach still ends inside the ring's outer edge.
        */
        ...overlapGaps(entry.path, () => [0], rings.map(r => ({ ...r, reach: r.lane + 1 })), 'any')
      ],
      /*
        Raising the greater road rather than sinking the lesser: under two
        roads a lesser one would sink below the ground. Only at buildings - at
        a crossing the junction surface covers the overlap, and a raised road
        would come up through it. One strip's length further each way, so the
        ramp lies clear of the road below rather than over its edge.
      */
      raised: [
        ...sharing.filter(other => !outranks(other)).flatMap(other => {
          const at = [other.fromId, other.toId].find(id => id === entry.fromId || id === entry.toId);
          const tier = sharing.filter(r => !outranks(r) && (r.fromId === at || r.toId === at)).length;
          return overlapGaps(
            entry.path, () => across(own.kerb), [{ path: other.path, reach: sectionOf(other).kerb }], 'any'
          ).map(([from, to]) => ({ from: from - 2, to: to + 2, over: other.path, tier }));
        }),
        /*
          Arms of a roundabout approaching at a shallow angle overlap until
          well outside the ring. Same rule there. Inside, the ring is laid
          higher than the rise, so it still covers both.
        */
        ...meeting.filter(other => ringPartners.has(other.road.id) && !outranks(other)).flatMap(other =>
          overlapGaps(entry.path, () => across(own.kerb), [{ path: other.path, reach: sectionOf(other).kerb }], 'any')
            .map(([from, to]) => ({ from: from - 2, to: to + 2, over: other.path, tier: 1 })))
      ]
    }];
  }));
}

/** Does one street take up where the other ends, with no corner between? */
function carriesOn(a: NetworkRoad, b: NetworkRoad): boolean {
  /** Which way a street leaves the end that is this place. */
  const leaving = ({ path, fromId }: NetworkRoad, place: string) => {
    const [end, next] = fromId === place ? [path[0], path[1]] : [path[path.length - 1], path[path.length - 2]];
    return new THREE.Vector2(next.x - end.x, next.z - end.z).normalize();
  };
  return [a.fromId, a.toId].some(place =>
    (place === b.fromId || place === b.toId) && leaving(a, place).dot(leaving(b, place)) < -0.99);
}

/**
 * Offsets across a road from -half to +half, no more than a metre apart, so an
 * overlap narrower than the road is not missed between probes.
 */
function across(half: number): number[] {
  const n = Math.max(2, Math.ceil(half));
  return Array.from({ length: 2 * n + 1 }, (_, i) => (half * (i - n)) / n);
}

/**
 * A path in pieces of a few points, end to end. The box round a whole street
 * that runs on a slant takes in half the city; the boxes round its pieces only
 * the street, so most of them are ruled out without measuring.
 */
function shortRuns(path: THREE.Vector3[]): THREE.Vector3[][] {
  const runs: THREE.Vector3[][] = [];
  for (let i = 0; i < path.length - 1; i += 6) runs.push(path.slice(i, i + 7));
  return runs;
}

/**
 * Segments of `path` whose cross-section lies within `reach` of another path:
 * any of the offsets for 'any', every one of them for 'all'. Each segment is
 * tested at both ends and its middle.
 */
function overlapGaps(
  path: THREE.Vector3[],
  offsetsAt: (p: THREE.Vector3) => number[],
  others: Array<{ path: THREE.Vector3[]; reach: number }>,
  mode: 'any' | 'all'
): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  if (others.length === 0) return gaps;
  // At the resolution the strips are built at, so a gap ends within two
  // metres of where the overlap does rather than at the next road sample.
  path = refine(path);

  // Most streets are nowhere near most of the others, and measuring to them all
  // cost a second on every edit to the demo city.
  const boxed = others.flatMap(({ path: other, reach }) => shortRuns(other).map(run => ({
    path: run, reach, box: new THREE.Box3().setFromPoints(run).expandByScalar(reach)
  })));
  const inside = (near: typeof boxed, x: number, z: number) => near.some(({ path: other, reach, box }) => {
    if (x < box.min.x || x > box.max.x || z < box.min.z || z > box.max.z) return false;
    const near = nearestCentre([other], x, z);
    return !!near && Math.hypot(near.x - x, near.z - z) < reach;
  });

  let along = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const step = Math.hypot(b.x - a.x, b.z - a.z);
    if (step > 0) {
      const nx = -(b.z - a.z) / step;
      const nz = (b.x - a.x) / step;
      const probes = [0, 0.5, 1].map(t => {
        const p = a.clone().lerp(b, t);
        return { p, offsets: offsetsAt(p) };
      });
      // What none of the probes can reach need not be asked about each time.
      const widest = Math.max(...probes.flatMap(({ offsets }) => [Math.abs(offsets[0]), Math.abs(offsets[offsets.length - 1])]));
      const near = boxed.filter(({ box }) =>
        Math.min(a.x, b.x) - widest <= box.max.x && Math.max(a.x, b.x) + widest >= box.min.x &&
        Math.min(a.z, b.z) - widest <= box.max.z && Math.max(a.z, b.z) + widest >= box.min.z);
      const covered = ({ p, offsets }: (typeof probes)[number]) => {
        const test = (o: number) => inside(near, p.x + nx * o, p.z + nz * o);
        return mode === 'any' ? offsets.some(test) : offsets.every(test);
      };
      const whole = near.length > 0 && (mode === 'any' ? probes.some(covered) : probes.every(covered));
      if (whole) {
        const last = gaps[gaps.length - 1];
        if (last && last[1] === along) last[1] = along + step;
        else gaps.push([along, along + step]);
      }
    }
    along += step;
  }
  return gaps;
}

/**
 * Ground a building must leave clear: every street with its footways, and every
 * roundabout, which is wider than the streets that meet at it.
 */
export function roadKeepOuts(network: RoadNetwork): KeepOut[] {
  return [
    ...streetKeepOuts(network.roads.map(entry => entry.road)),
    ...network.crossings.filter(c => c.style === 'roundabout').map(c => ({
      x: c.point.x,
      z: c.point.y,
      radius: roundaboutRadii(c).outer + corridorSection('main').footwayWidth
    }))
  ];
}

/**
 * How big this building could be built where it stands.
 *
 * Never reported below its own size: a slider whose maximum is under its handle
 * cannot be dragged anywhere, and a building already over the limit can still
 * be shrunk.
 */
export function maxBuildableSize(
  location: Location,
  locations: Location[],
  network: RoadNetwork
): { width: number; depth: number } {
  const current = getEffectiveDimensions(location);
  const room = maxDimensionsFor(location, locations, roadKeepOuts(network));
  return {
    width: Math.max(Math.round(current.width), room.width),
    depth: Math.max(Math.round(current.depth), room.depth)
  };
}

/** A road too steep to build, and by how much. */
export interface SteepRoad {
  roadId: string;
  /** Worst pitch anywhere along it, in either direction. */
  steepest: number;
  /** End-to-end gradient, signed. */
  overall: number;
}

/**
 * Roads that exceed the buildable gradient.
 *
 * A road is limited by its worst section rather than its average, so this
 * measures the steepest pitch and not the end-to-end slope: a route that climbs
 * gently for a kilometre and then rears up for fifty metres is not a buildable
 * road, however reasonable its overall figure looks.
 *
 * Only meaningful once real elevation is loaded. On the synthetic surface the
 * relief was chosen to keep every road inside the limit, so this returns
 * nothing — which is exactly the point: it is real ground that tells you a
 * layout will not work.
 */
export function steepRoads(
  network: RoadNetwork,
  limit = MAX_ROAD_GRADE
): SteepRoad[] {
  const found: SteepRoad[] = [];

  for (const entry of network.roads) {
    /*
      Bridge ramps are excluded, and only the ramps. They are structures with a
      designed gradient, not ground the road has to follow, and flagging every
      bridge as an unbuildable hill would drown the real warnings.
    */
    const spans = bridgeSpans(entry.path, entry.bridges);
    let steepest = 0;
    let along = 0;
    for (let i = 1; i < entry.path.length; i++) {
      const [a, b] = [entry.path[i - 1], entry.path[i]];
      const run = Math.hypot(b.x - a.x, b.z - a.z);
      const onGround = riseAt(spans, along) === 0 && riseAt(spans, along + run) === 0;
      if (run > 0 && onGround) steepest = Math.max(steepest, Math.abs(b.y - a.y) / run);
      along += run;
    }
    if (steepest <= limit) continue;

    found.push({ roadId: entry.road.id, steepest, overall: gradeOf(entry.path).overall });
  }

  return found.sort((a, b) => b.steepest - a.steepest);
}
