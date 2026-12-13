import * as THREE from 'three';
import { Location, Road } from '../types/city';
import { routeRoad } from './roadRouting';
import {
  findCrossings, elevatePath, routeAroundRoundabouts, roundaboutRadii, BRIDGE_CLEARANCE,
  Crossing, RoutedRoad, CrossingStyle
} from './roadCrossings';
import { ROAD_SURFACE_Y } from './scale';
import { corridorSection, nearestCentre } from './corridor';
import {
  naturalElevationAt, elevationAt, gradeOf, MAX_ROAD_GRADE, Earthwork
} from './terrain';
import { regradeProfile } from './roadGrading';
import { refine } from './roadGeometry';
import { KeepOut, maxDimensionsFor } from './buildingCollision';
import { DESIGN_LIMITS, getEffectiveDimensions } from './buildingDimensions';

/**
 * The finished road network: every centre-line routed around buildings and
 * raised over any crossing it bridges.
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

export interface RoadNetwork {
  roads: NetworkRoad[];
  crossings: Crossing[];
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
  const byId = new Map(locations.map(l => [l.id, l]));
  const graded = new Set(gradedRoads);
  const base: RoutedRoad[] = [];

  for (const road of roads) {
    const from = byId.get(road.from);
    const to = byId.get(road.to);
    if (!from || !to) continue;

    const routed = routeRoad(from, to, road.type, { obstacles: locations });
    if (routed.length < 2) continue;

    /*
      routeRoad works purely in plan and returns y = 0. Height is applied here,
      because the ribbon builder takes it from each point — so a road both
      follows the ground and can ramp over a crossing.

      Following the terrain is what gives a road a gradient, and a gradient is
      what makes one route genuinely harder than another of the same length.
    */
    const plan = densify(
      routed.map(p => new THREE.Vector3(p.x, 0, p.z)), TERRAIN_SAMPLE
    );
    const natural = plan.map(p => new THREE.Vector3(
      p.x, naturalElevationAt(p.x, p.z) + ROAD_SURFACE_Y, p.z
    ));

    /*
      Regrading happens here, before anything else looks at the road, so a
      graded road is graded for every purpose at once: its ribbon, the vehicles
      driving it, the gradient the traffic model charges them, the earthworks
      reported, and the steepness warning. Applying it later would have left
      each of those to remember on its own.
    */
    const path = graded.has(road.id) ? regradeProfile(natural) : natural;

    base.push({ road, path, fromId: from.id, toId: to.id });
  }

  // Buildings are passed in so a roundabout can be sized to fit the space
  // available, or refused where there is none.
  const crossings = findCrossings(base, crossingStyles, locations);

  /*
    Bring the roads at each at-grade crossing to one level before anything else
    looks at them, so the junction furniture and the carriageways cannot
    disagree — see levelAtCrossings.
  */
  const levelled = levelAtCrossings(base, crossings);

  const withBridges: NetworkRoad[] = levelled.map(entry => {
    // Only the road that goes *over* gets lifted; the one underneath and both
    // roads at an at-grade crossing stay on the ground.
    const bridges = crossings.filter(c => c.overId === entry.road.id);

    // Both roads circulate at a roundabout, so match on either endpoint.
    const roundabouts = crossings.filter(
      c => c.style === 'roundabout' &&
        (c.primaryId === entry.road.id || c.secondaryId === entry.road.id)
    );

    let path = entry.path;

    /*
      Bend in plan first: straight through the middle of a roundabout means
      driving over the island. Then lift, so a bridge ramps above whatever
      level the bend left the road at.

      Both steps need vertices to work with — a two-point road has nothing
      inside the junction to replace and no way to express a ramp — but the
      terrain sampling above has already provided them, so neither densifies
      again here. Doing so would lerp between ground samples and lift the road
      a few millimetres clear of the surface it is supposed to be lying on.
    */
    if (roundabouts.length > 0) {
      path = routeAroundRoundabouts(path, roundabouts);
    }

    if (bridges.length > 0) {
      path = elevatePath(path, bridges);
    }

    return { ...entry, bridges, path };
  });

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

  return { roads: withBridges, crossings, earthworks };
}

/**
 * Ground a building must leave clear: the carriageway plus a pavement's width
 * either side.
 *
 * Roads curve around buildings, so the corridor is sampled along the routed
 * centre-line rather than assumed straight. Each sample is a circle covering
 * the carriageway and its pavement, spaced half a width apart so consecutive
 * circles overlap and the corridor has no gaps for a footprint to slip through.
 *
 * @param forLocationId the building being sized. Roads that terminate at it are
 *   skipped — a building is not blocked by its own access road, which by
 *   construction runs to its centre. Those roads stop constraining it entirely,
 *   including at their far end; harmless, since that end is a street away.
 */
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
  const platforms: Platform[] = crossings
    .filter(crossing => crossing.overId === null)
    .map(crossing => ({
      x: crossing.point.x,
      z: crossing.point.y,
      roads: new Set([crossing.primaryId, crossing.secondaryId])
    }));

  return levelPlatforms(roads, platforms);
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
  for (let round = 0; round < 4; round++) levelled = levelOnce(levelled, platforms);
  return levelled;
}

function levelOnce(roads: RoutedRoad[], platforms: Platform[]): RoutedRoad[] {
  if (platforms.length === 0) return roads;

  const heightAt = (entry: RoutedRoad, platform: Platform) =>
    nearestCentre([entry.path], platform.x, platform.z)?.y ?? -Infinity;

  // Measured against the roads as they stand now, so the corrections for two
  // platforms on the same road do not chase each other.
  const levels = platforms.map(platform => Math.max(
    ...roads.filter(entry => platform.roads.has(entry.road.id)).map(entry => heightAt(entry, platform))
  ));

  return roads.map(entry => {
    const rises = platforms
      .map((platform, i) => ({ platform, rise: levels[i] - heightAt(entry, platform) }))
      .filter(({ platform, rise }) => platform.roads.has(entry.road.id) && rise > 0 && Number.isFinite(rise));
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
   * building. Raised a few centimetres there, so the overlap that cannot be cut
   * away cleanly - the metres where the roads diverge - is decided by height.
   * `tier` is how many roads at that building this one outranks, so three
   * roads meeting there still lie at three distinct heights.
   */
  raised: Array<{ from: number; to: number; over: THREE.Vector3[]; tier: number }>;
}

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
 */
export function roadGaps(network: RoadNetwork): Map<string, RoadGaps> {
  const sectionOf = (entry: NetworkRoad) => corridorSection(entry.road.type);
  const atGrade = network.crossings.filter(c => c.overId === null);

  return new Map(network.roads.map(entry => {
    const own = sectionOf(entry);
    const crossing = new Set(atGrade.flatMap(c =>
      c.primaryId === entry.road.id ? [c.secondaryId] : c.secondaryId === entry.road.id ? [c.primaryId] : []
    ));
    const sharing = network.roads.filter(other => other !== entry && (
      other.fromId === entry.fromId || other.fromId === entry.toId ||
      other.toId === entry.fromId || other.toId === entry.toId
    ));
    const meeting = network.roads.filter(other => crossing.has(other.road.id) || sharing.includes(other));
    const outranks = (other: NetworkRoad) => {
      const d = TYPE_RANK[other.road.type] - TYPE_RANK[entry.road.type];
      return d !== 0 ? d > 0 : other.road.id < entry.road.id;
    };

    /*
      A signalised junction lays a kerbed corner from its surface's edge out a
      footway's width, all round between the arms. The arm's own footway
      starting inside that ring was the same kerb drawn twice at two heights.
    */
    const corners = atGrade
      .filter(c => c.style === 'signals' && (c.primaryId === entry.road.id || c.secondaryId === entry.road.id))
      .map(c => {
        const at = new THREE.Vector3(c.point.x, 0, c.point.y);
        const half = Math.max(...[c.primaryId, c.secondaryId].map(id =>
          corridorSection(network.roads.find(r => r.road.id === id)?.road.type ?? 'secondary').edge));
        return { path: [at, at], reach: half + corridorSection('secondary').footwayWidth };
      });
    /*
      A roundabout is its own carriageway. The roads meeting there are routed
      round its island, and their own strips - tarmac, footways, centre line,
      banks - were drawn round the ring as well, above and below its surface.
      Inside the ring they stop and the ring carries the traffic.
    */
    const rings = atGrade
      .filter(c => c.style === 'roundabout' && (c.primaryId === entry.road.id || c.secondaryId === entry.road.id))
      .map(c => {
        const at = new THREE.Vector3(c.point.x, 0, c.point.y);
        const { outer, lane } = roundaboutRadii(c);
        return { path: [at, at], reach: outer, lane };
      });
    const ringPartners = new Set(atGrade
      .filter(c => c.style === 'roundabout')
      .flatMap(c => c.primaryId === entry.road.id ? [c.secondaryId] : c.secondaryId === entry.road.id ? [c.primaryId] : []));
    const corridors = meeting.map(other => ({ path: other.path, reach: sectionOf(other).edge }));
    const above = meeting.filter(outranks).map(other => ({ path: other.path, reach: sectionOf(other).kerb }));
    const sides = across(own.edge);

    const others = network.roads.filter(other => other !== entry).map(other => {
      const xs = other.path.map(p => p.x);
      const zs = other.path.map(p => p.z);
      const edge = sectionOf(other).edge;
      return {
        path: other.path, edge,
        minX: Math.min(...xs) - edge, maxX: Math.max(...xs) + edge,
        minZ: Math.min(...zs) - edge, maxZ: Math.max(...zs) + edge
      };
    });
    const toeLimit = (x: number, z: number, nx: number, nz: number, reach: number) => {
      const near = others.filter(o =>
        Math.min(x, x + nx * reach) <= o.maxX && Math.max(x, x + nx * reach) >= o.minX &&
        Math.min(z, z + nz * reach) <= o.minZ + (o.maxZ - o.minZ) && Math.max(z, z + nz * reach) >= o.minZ);
      if (near.length === 0) return reach;
      for (let d = own.edge; d <= reach; d += 0.5) {
        const px = x + nx * d;
        const pz = z + nz * d;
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

/**
 * Offsets across a road from -half to +half, no more than a metre apart, so an
 * overlap narrower than the road is not missed between probes.
 */
function across(half: number): number[] {
  const n = Math.max(2, Math.ceil(half));
  return Array.from({ length: 2 * n + 1 }, (_, i) => (half * (i - n)) / n);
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

  const inside = (x: number, z: number) => others.some(({ path: other, reach }) => {
    const near = nearestCentre([other], x, z);
    return !!near && Math.hypot(near.x - x, near.z - z) < reach;
  });
  const covered = (p: THREE.Vector3, nx: number, nz: number) => {
    const offsets = offsetsAt(p);
    const test = (o: number) => inside(p.x + nx * o, p.z + nz * o);
    return mode === 'any' ? offsets.some(test) : offsets.every(test);
  };

  let along = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const step = Math.hypot(b.x - a.x, b.z - a.z);
    if (step > 0) {
      const nx = -(b.z - a.z) / step;
      const nz = (b.x - a.x) / step;
      const probe = (t: number) => covered(a.clone().lerp(b, t), nx, nz);
      const whole = mode === 'any' ? [0, 0.5, 1].some(probe) : [0, 0.5, 1].every(probe);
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

export function roadKeepOuts(
  network: RoadNetwork,
  forLocationId?: string
): KeepOut[] {
  const out: KeepOut[] = [];

  for (const entry of network.roads) {
    if (entry.fromId === forLocationId || entry.toId === forLocationId) continue;

    // A building has to clear the whole corridor, footway included.
    const section = corridorSection(entry.road.type);
    for (const p of densify(entry.path, section.kerb)) {
      out.push({ x: p.x, z: p.z, radius: section.edge });
    }
  }

  for (const crossing of network.crossings) {
    if (crossing.style !== 'roundabout') continue;
    out.push({
      x: crossing.point.x,
      z: crossing.point.y,
      radius: roundaboutRadii(crossing).outer + corridorSection('main').footwayWidth
    });
  }

  return out;
}

/**
 * How big this building could actually be built, letting the roads move.
 *
 * `maxDimensionsFor` answers a narrower question: given where the roads run
 * *right now*, how far can this footprint grow? That is the wrong question for
 * a slider, because roads bend around buildings — so the road is close because
 * the building is small, and the building can't grow because the road is close.
 * The cap tracked the current size about a metre above it, which read as a
 * fixed per-building limit. Past the point where the roads had bent as far as
 * they could, the same one-step answer collapsed instead: an oversized building
 * reported a maximum of 8 m while its slider still showed room.
 *
 * So: search for the largest value that survives its own consequences — set the
 * size, re-route every road around it, and ask whether the result is still
 * legal. The axes are solved one at a time, each against the other's current
 * value, matching how the editor is used.
 *
 * Binary search assumes bigger is never easier to fit. Road re-routing makes
 * that not quite guaranteed in theory; in practice the search agrees with a
 * linear scan (see the tests).
 */
export function maxBuildableSize(
  location: Location,
  locations: Location[],
  roads: Road[],
  crossingStyles: Record<string, CrossingStyle>
): { width: number; depth: number } {
  const current = getEffectiveDimensions(location);

  const solve = (axis: 'width' | 'depth', otherValue: number): number => {
    const other = axis === 'width' ? 'depth' : 'width';
    const { min, max } = DESIGN_LIMITS[axis];

    const fits = (value: number): boolean => {
      const trial = locations.map(l =>
        l.id === location.id
          ? { ...l, design: { ...l.design, [axis]: value, [other]: otherValue } }
          : l
      );
      const me = trial.find(l => l.id === location.id);
      if (!me) return false;

      const network = buildRoadNetwork(trial, roads, crossingStyles);
      const room = maxDimensionsFor(me, trial, roadKeepOuts(network, location.id));
      return room[axis] >= value;
    };

    // Almost every building in an uncrowded city clears the cap outright; check
    // that first so the common case costs one routing pass, not eight.
    if (fits(max)) return max;

    let lo: number = min;
    let hi: number = max;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };

  /*
    Never report a ceiling below the building's own size. A design saved before
    these limits existed can sit above them, and a slider whose maximum is under
    its handle can't be dragged anywhere — which is how an oversized building
    came to advertise a maximum of 8 m. It can still be shrunk, and the panel
    flags it as constrained; it just isn't described as impossible.
  */
  return {
    width: Math.max(Math.round(current.width), solve('width', current.depth)),
    depth: Math.max(Math.round(current.depth), solve('depth', current.width))
  };
}

/** A road too steep to build, and by how much. */
export interface SteepRoad {
  roadId: string;
  fromId: string;
  toId: string;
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
      Bridge ramps are excluded. They are structures with a designed gradient,
      not ground the road has to follow, and flagging every bridge as an
      unbuildable hill would drown the real warnings.
    */
    if (entry.bridges.length > 0) continue;

    const grade = gradeOf(entry.path);
    if (grade.steepestAbsolute <= limit) continue;

    found.push({
      roadId: entry.road.id,
      fromId: entry.fromId,
      toId: entry.toId,
      steepest: grade.steepestAbsolute,
      overall: grade.overall
    });
  }

  return found.sort((a, b) => b.steepest - a.steepest);
}

/** Driving line for a road, as a curve vehicles can sample. */
export function drivingCurve(road: NetworkRoad): THREE.CatmullRomCurve3 {
  return new THREE.CatmullRomCurve3(road.path);
}
