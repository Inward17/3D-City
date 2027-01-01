import { Location } from '../types/city';
import { RoadNetwork } from './roadNetwork';
import { Heap } from './heap';
import { SIGNAL_CYCLE_TIME, EFFECTIVE_GREEN_SHARE } from './signalController';
import { Crossing, CrossingStyle } from './roadCrossings';
import { buildTripGraph, tripEnds, zonesOf, buildTrips, pathLength, Trip, TripGraph } from './tripModel';
import { FREE_FLOW_SPEED } from './scale';
import { gradeOf, gradeFactors } from './terrain';

/**
 * Traffic assignment.
 *
 * The trip model routes everyone down the quickest free-flow path and leaves it
 * there, however many of them there are. That makes congestion impossible: a
 * road carries whatever is thrown at it at the same speed, so widening a road,
 * adding a bypass or changing a junction cannot alter a single travel time.
 *
 * Here roads have a capacity, travel time rises as they fill, and drivers
 * re-choose their routes until nobody can go faster by switching — Wardrop's
 * user equilibrium, found by Frank-Wolfe. That is what a transport model is for,
 * and it is what finally connects the junction styles to an outcome: a
 * signalised crossing only gets a share of the green, a roundabout gives way,
 * and a grade separation does neither.
 *
 * Still simplified: demand is fixed rather than responding to congestion (no
 * peak spreading, no mode shift), and turning movements within a junction are
 * not modelled separately.
 */

export type Weather = 'clear' | 'rain' | 'snow';

/**
 * What the weather does to a road.
 *
 * Wet and snow-covered surfaces cost both capacity — drivers leave bigger gaps,
 * so fewer vehicles pass a point per hour — and speed. Values follow the
 * Highway Capacity Manual's weather adjustment factors for heavy rain and light
 * snow; they are the reason a network that copes on a dry Tuesday fails on a
 * wet one.
 *
 * This is what makes the weather control a planning variable rather than a
 * particle effect: it was three sprite states wired to nothing at all.
 */
export const WEATHER_EFFECT: Record<Weather, { capacity: number; speed: number }> = {
  clear: { capacity: 1.0, speed: 1.0 },
  rain: { capacity: 0.86, speed: 0.93 },
  snow: { capacity: 0.74, speed: 0.84 }
};

/** Vehicles per hour one lane can discharge at saturation. */
export const SATURATION_FLOW_PER_LANE = 1800;

/** Lanes per direction implied by each carriageway width in ROAD_WIDTH. */
export const LANES_PER_DIRECTION: Record<string, number> = {
  main: 2,        // 14 m dual two-lane
  secondary: 1,   // 9 m, one lane each way
  residential: 1  // 6 m, single lane with passing places
};

/**
 * Residential streets are not a full lane each way — traffic has to give way to
 * oncoming vehicles, so the usable capacity is well under one lane's worth.
 */
export const RESIDENTIAL_CAPACITY_FACTOR = 0.45;

/** Bureau of Public Roads volume-delay parameter, the standard default; its power is 4. */
export const BPR_ALPHA = 0.15;

/*
  Signal timing used by the delay model.

  Re-exported from the controller rather than restated, so the delay a route is
  charged is calculated from the same cycle the lights on screen are running.
  They were separate numbers once and disagreed by a factor of five.
*/
export const SIGNAL_CYCLE = SIGNAL_CYCLE_TIME;
export const SIGNAL_GREEN_SHARE = EFFECTIVE_GREEN_SHARE;

/** Entry capacity of one roundabout arm, vehicles per hour. */
export const ROUNDABOUT_ENTRY_CAPACITY = 1300;

/** Delay entering an empty roundabout — slowing and looking, but not stopping. */
export const ROUNDABOUT_BASE_DELAY = 3;

/** Extra delay at a roundabout as it approaches capacity. */
export const ROUNDABOUT_QUEUE_DELAY = 30;

/**
 * Travel time on a link at a given load.
 *
 * Rises with the fourth power of the volume/capacity ratio, so a road runs at
 * close to free-flow until it is nearly full and then degrades sharply — which
 * is what makes an equilibrium worth solving for.
 */
export function bprTime(freeFlowTime: number, volume: number, capacity: number): number {
  if (capacity <= 0) return Infinity;
  // Squared twice: ** was a third of the time it takes to settle a ward.
  const square = (volume / capacity) ** 2;
  return freeFlowTime * (1 + BPR_ALPHA * square * square);
}

/**
 * Average delay to a vehicle crossing a signalised junction.
 *
 * Webster's uniform delay term: you wait through the red regardless of how
 * empty the road is, and longer as the approach saturates.
 */
export function signalDelay(saturation: number): number {
  const green = SIGNAL_GREEN_SHARE;
  const x = Math.min(Math.max(saturation, 0), 0.95);
  return (SIGNAL_CYCLE * (1 - green) ** 2) / (2 * (1 - green * x));
}

/**
 * Average delay entering a roundabout.
 *
 * Cheaper than signals when quiet — no red to sit at — but worse when busy,
 * because entry depends on gaps in the circulating flow. That trade-off is the
 * actual engineering choice between the two.
 */
export function roundaboutDelay(saturation: number): number {
  const x = Math.min(Math.max(saturation, 0), 0.98);
  return ROUNDABOUT_BASE_DELAY + ROUNDABOUT_QUEUE_DELAY * x ** 4;
}

/**
 * Delay and capacity a crossing imposes on one of the roads through it.
 *
 * Grade separation is the point of a bridge or underpass: the two roads never
 * conflict, so neither waits and neither loses capacity. Everything else has to
 * share the junction in time.
 */
export function crossingEffect(
  style: CrossingStyle,
  lanes: number
): { capacity: number; delayAt: (saturation: number) => number } {
  switch (style) {
    case 'bridge':
    case 'underpass':
      return { capacity: Infinity, delayAt: () => 0 };
    case 'roundabout':
      return {
        capacity: ROUNDABOUT_ENTRY_CAPACITY,
        delayAt: roundaboutDelay
      };
    case 'signals':
    default:
      return {
        capacity: SATURATION_FLOW_PER_LANE * lanes * SIGNAL_GREEN_SHARE,
        delayAt: signalDelay
      };
  }
}

/** One direction of one stretch of street. */
export interface Link {
  id: string;
  roadId: string;
  reversed: boolean;
  /** Crossings it runs into, or passes over or under. */
  crossings: string[];
  from: string;
  to: string;
  length: number;
  /** Seconds at free-flow speed, before any junction delay. */
  freeFlowTime: number;
  /** Vehicles per hour, after any junction restriction. */
  capacity: number;
  /** What is built at the junction it runs into, if it runs into one. */
  junction?: CrossingStyle;
  /** What the capacity would be with each kind of junction there. */
  withJunction: Record<CrossingStyle, number>;
}

export function linkId(streetLinkId: string, reversed: boolean): string {
  return `${streetLinkId}:${reversed ? 'r' : 'f'}`;
}

/**
 * Directional links with capacities, including whatever the junctions on them
 * take away.
 *
 * A stretch is only as good as the junction it feeds: a dual carriageway
 * metered by a set of signals carries what the signals let through, not what
 * the tarmac could. Traffic leaving a junction has already paid for it, so only
 * the direction running in is held.
 */
export function buildLinks(network: RoadNetwork, weather: Weather = 'clear'): Link[] {
  const links: Link[] = [];
  const conditions = WEATHER_EFFECT[weather] ?? WEATHER_EFFECT.clear;

  const typeOf = new Map(network.roads.map(r => [r.road.id, r.road.type]));
  const styleOf = new Map(network.crossings.map(c => [c.key, c.style]));

  for (const street of network.links) {
    const type = typeOf.get(street.roadId)!;
    const lanes = LANES_PER_DIRECTION[type] ?? 1;
    const length = pathLength(street.path);
    const freeFlowTime = length / (FREE_FLOW_SPEED[type] * conditions.speed);

    /*
      Gradient is per direction: the same hill is a climb one way and a descent
      the other, and only the climb costs speed and capacity. Modelling the two
      directions with one number would average away the asymmetry that makes a
      hillside route bad in one direction and fine in the other.
    */
    const grade = length > 0 ? gradeOf(street.path).overall : 0;

    for (const reversed of [false, true]) {
      const climb = gradeFactors(reversed ? -grade : grade);
      const ahead = reversed ? street.fromCrossing : street.toCrossing;

      let capacity = SATURATION_FLOW_PER_LANE * lanes;
      if (type === 'residential') capacity *= RESIDENTIAL_CAPACITY_FACTOR;
      // Weather is applied after the junction cap: bad weather slows the
      // approach to a set of signals as well as the open road before it.
      const given = (style: CrossingStyle) =>
        Math.min(capacity, crossingEffect(style, lanes).capacity) * conditions.capacity * climb.capacity;
      const junction = ahead === undefined ? undefined : styleOf.get(ahead)!;

      links.push({
        id: linkId(street.id, reversed),
        roadId: street.roadId,
        reversed,
        crossings: ahead === undefined ? street.separated : [...street.separated, ahead],
        from: reversed ? street.to : street.from,
        to: reversed ? street.from : street.to,
        length,
        freeFlowTime: freeFlowTime / climb.speed,
        // With no junction ahead it runs as freely as under a bridge.
        capacity: given(junction ?? 'bridge'),
        junction,
        withJunction: {
          signals: given('signals'), roundabout: given('roundabout'),
          bridge: given('bridge'), underpass: given('underpass')
        }
      });
    }
  }

  return links;
}

/** Travel time on a link carrying `volume` vehicles per hour. */
export function linkTime(link: Link, volume: number): number {
  const saturation = link.capacity > 0 ? volume / link.capacity : 1;
  const time = bprTime(link.freeFlowTime, volume, link.capacity);
  return link.junction ? time + crossingEffect(link.junction, 1).delayAt(saturation) : time;
}

/** Origin-destination demand, independent of which way anyone drives. */
export interface Demand {
  fromId: string;
  toId: string;
  /** Vehicles per hour. */
  flow: number;
}

/**
 * Loads every trip onto its quickest path at given link times.
 *
 * Separate from tripModel's search because assignment re-routes against costs
 * that change every iteration, dozens of times over. So places and links are
 * numbered once, and the flows of one origin are passed back down its tree of
 * quickest paths together: each link is added to once, however many trips
 * share it, rather than once for every trip.
 */
function loader(links: Link[], demand: Demand[]) {
  const numberOf = new Map<string, number>();
  const node = (id: string) => {
    if (!numberOf.has(id)) numberOf.set(id, numberOf.size);
    return numberOf.get(id)!;
  };
  const from = Int32Array.from(links, l => node(l.from));
  const to = Int32Array.from(links, l => node(l.to));
  const places = numberOf.size;
  const outOf: number[][] = Array.from(numberOf, () => []);
  from.forEach((n, i) => outOf[n].push(i));

  const byOrigin = new Map<number, Array<{ to: number; movement: Demand }>>();
  for (const movement of demand) {
    const [a, b] = [numberOf.get(movement.fromId), numberOf.get(movement.toId)];
    if (a === undefined || b === undefined || a === b) continue;
    if (!byOrigin.has(a)) byOrigin.set(a, []);
    byOrigin.get(a)!.push({ to: b, movement });
  }

  return (
    times: number[],
    /** Told each movement's path, as link numbers in order, and its time. */
    onPath?: (movement: Demand, path: number[], time: number) => void
  ): number[] => {
    const volumes = links.map(() => 0);
    // Wiped for each origin rather than made again: there are 150 of them, 40 times over.
    const best = new Float64Array(places);
    const via = new Int32Array(places);
    const done = new Uint8Array(places);
    const arriving = new Float64Array(places);
    for (const [origin, movements] of byOrigin) {
      best.fill(Infinity);
      via.fill(-1);
      done.fill(0);
      arriving.fill(0);
      const settled: number[] = [];
      const waiting = new Heap<number>();
      best[origin] = 0;
      waiting.push(0, origin);
      while (waiting.size > 0) {
        const { cost, item: at } = waiting.pop();
        if (done[at]) continue;
        done[at] = 1;
        settled.push(at);
        for (const link of outOf[at]) {
          const arrive = cost + times[link];
          if (arrive < best[to[link]]) {
            best[to[link]] = arrive;
            via[to[link]] = link;
            waiting.push(arrive, to[link]);
          }
        }
      }

      for (const { to: end, movement } of movements) {
        if (via[end] < 0) continue;
        arriving[end] += movement.flow;
        if (!onPath) continue;
        const path: number[] = [];
        for (let at = end; at !== origin; at = from[via[at]]) path.push(via[at]);
        onPath(movement, path.reverse(), best[end]);
      }
      // Furthest first, so all that passes through a place has reached it.
      for (let i = settled.length - 1; i > 0; i--) {
        const link = via[settled[i]];
        volumes[link] += arriving[settled[i]];
        arriving[from[link]] += arriving[settled[i]];
      }
    }
    return volumes;
  };
}

export interface LinkFlow {
  linkId: string;
  roadId: string;
  reversed: boolean;
  /** Metres. */
  length: number;
  /** Crossings it runs into, or passes over or under. */
  crossings: string[];
  from: string;
  to: string;
  /** Vehicles per hour at equilibrium. */
  volume: number;
  capacity: number;
  /** What the capacity would be with each kind of junction ahead. */
  withJunction: Record<CrossingStyle, number>;
  /** volume / capacity. Above 1 the road is over capacity. */
  saturation: number;
  /** Seconds to drive it at that load. */
  time: number;
  /** Seconds it would take with the road to yourself. */
  freeFlowTime: number;
  /** Seconds lost to congestion and junctions. */
  delay: number;
}

export interface Assignment {
  links: LinkFlow[];
  /** Representative route per movement at equilibrium. */
  trips: Trip[];
  /**
   * How far from a true equilibrium, as a fraction. Below ~1e-4 the answer is
   * converged; a large value means the iteration limit was hit first.
   */
  relativeGap: number;
  iterations: number;
  /** Total vehicle-hours spent travelling. The thing a scheme should reduce. */
  totalTravelTime: number;
}

/** The equilibrium itself, in plain lists: what the worker sends back. */
export interface Solution {
  volumes: number[];
  relativeGap: number;
  iterations: number;
  /** For each movement that can be made: its number, its time, and its links' numbers. */
  routes: Array<{ movement: number; time: number; path: Uint16Array | Uint32Array }>;
}

export const MAX_ITERATIONS = 40;
export const CONVERGENCE_GAP = 1e-4;

/**
 * Solve for user equilibrium with Frank-Wolfe.
 *
 * Each pass loads everyone onto the quickest paths at the current times, then
 * moves the existing flows part of the way towards that new pattern — the step
 * chosen by bisection on the Beckmann objective, which converges far faster
 * than the usual 1/k averaging.
 *
 * Plain Frank-Wolfe slows to a crawl near the answer, because each step undoes
 * part of the one before. So each new pattern is blended with the last, just
 * enough not to (the conjugate variant of Mitradjieva and Lindberg). A blend of
 * patterns that each carry everyone still carries everyone.
 */
export function assignTraffic(
  network: RoadNetwork,
  demand: Demand[],
  options: { maxIterations?: number; tolerance?: number; weather?: Weather } = {}
): Assignment {
  const links = buildLinks(network, options.weather ?? 'clear');
  return describe(links, demand, solve(links, demand, options));
}

/** The new pattern with as much of the last one in it as keeps the two steps from fighting. */
function blend(links: Link[], volumes: number[], times: number[], last: number[], quickest: number[]): number[] {
  let along = 0;
  let across = 0;
  links.forEach((link, i) => {
    const before = last[i] - volumes[i];
    if (before === 0) return;
    // How fast the time rises with one more vehicle an hour.
    const rise = linkTime(link, volumes[i] + 1) - times[i];
    along += before * rise * before;
    across += before * rise * (quickest[i] - volumes[i]);
  });
  // Nothing to put right, or nothing left of the last step to go by.
  if (!(across < 0) || !(along > 0)) return quickest;
  const share = Math.min(across / (across - along), 0.99);
  return quickest.map((q, i) => share * last[i] + (1 - share) * q);
}

/** The part that takes the time, on plain data, so that it can run in a worker. */
export function solve(
  links: Link[], demand: Demand[], options: { maxIterations?: number; tolerance?: number } = {}
): Solution {
  const maxIterations = options.maxIterations ?? MAX_ITERATIONS;
  const tolerance = options.tolerance ?? CONVERGENCE_GAP;

  const load = loader(links, demand);
  const timesAt = (volumes: number[]) => links.map((link, i) => linkTime(link, volumes[i]));

  // Start from an empty network: everyone on their free-flow quickest path.
  let volumes = load(timesAt(links.map(() => 0)));

  /*
    Relative gap: how much travel time everyone would save by all switching to
    the current quickest paths. At equilibrium nobody can improve, so it is
    zero.
  */
  const gapAt = (times: number[], target: number[]) => {
    let current = 0;
    let ideal = 0;
    times.forEach((t, i) => {
      current += t * volumes[i];
      ideal += t * target[i];
    });
    return current > 0 ? (current - ideal) / current : 0;
  };
  let iterations = 0;
  let last: number[] | null = null;

  for (let i = 0; i < maxIterations; i++) {
    iterations = i + 1;

    const times = timesAt(volumes);
    const quickest = load(times);
    if (gapAt(times, quickest) <= tolerance) break;

    const target: number[] = last ? blend(links, volumes, times, last, quickest) : quickest;
    last = target;

    // Directional derivative of the Beckmann objective at step size `step`.
    const slopeAt = (step: number) => {
      let slope = 0;
      links.forEach((link, i) => {
        const direction = target[i] - volumes[i];
        if (direction !== 0) slope += linkTime(link, volumes[i] + step * direction) * direction;
      });
      return slope;
    };

    let step = 1;
    if (slopeAt(1) > 0) {
      let low = 0;
      let high = 1;
      for (let bisect = 0; bisect < 24; bisect++) {
        const mid = (low + high) / 2;
        if (slopeAt(mid) > 0) high = mid;
        else low = mid;
      }
      step = (low + high) / 2;
    }

    volumes = volumes.map((x, i) => x + step * (target[i] - x));
  }

  // Representative routes at the converged times, for anything that needs to
  // draw a journey. Frank-Wolfe converges on link flows, not on a single route
  // per movement, so this is a reasonable stand-in rather than the real split.
  const finalTimes = timesAt(volumes);
  const numberOf = new Map(demand.map((movement, i) => [movement, i]));
  const routes: Solution['routes'] = [];
  const target = load(finalTimes, (movement, path, time) => routes.push({
    movement: numberOf.get(movement)!, time, path: links.length < 65536 ? Uint16Array.from(path) : Uint32Array.from(path)
  }));

  // Of these volumes, not of the ones before the last step.
  return { volumes, relativeGap: gapAt(finalTimes, target), iterations, routes };
}

/** A solution in terms of streets and journeys. */
export function describe(links: Link[], demand: Demand[], { volumes, routes, relativeGap, iterations }: Solution): Assignment {
  // One of each: thousands of journeys share the same few hundred stretches.
  const legs = links.map(l => ({ linkId: l.id.slice(0, -2), roadId: l.roadId, reversed: l.reversed }));
  const trips: Trip[] = routes.map(({ movement, time, path }) => {
    const { fromId, toId, flow } = demand[movement];
    const taken = Array.from(path);
    return {
      fromId, toId, flow,
      route: {
        legs: taken.map(i => legs[i]),
        nodes: [fromId, ...taken.map(i => links[i].to)],
        length: taken.reduce((sum, i) => sum + links[i].length, 0),
        time
      }
    };
  });

  const flows: LinkFlow[] = links.map((link, i) => {
    const volume = volumes[i];
    const time = linkTime(link, volume);
    return {
      linkId: link.id,
      roadId: link.roadId,
      reversed: link.reversed,
      length: link.length,
      crossings: link.crossings,
      from: link.from,
      to: link.to,
      volume,
      capacity: link.capacity,
      withJunction: link.withJunction,
      saturation: link.capacity > 0 ? volume / link.capacity : 0,
      time,
      freeFlowTime: link.freeFlowTime,
      delay: time - link.freeFlowTime
    };
  });

  const totalTravelTime = flows.reduce((sum, f) => sum + (f.volume * f.time) / 3600, 0);

  return { links: flows, trips, relativeGap, iterations, totalTravelTime };
}

/**
 * Demand for a given hour, from the same gravity model the trip layer uses.
 *
 * Distribution is done once at free-flow rather than re-derived as congestion
 * builds. A combined distribution-assignment model would feed the congested
 * times back into the choice of destination; that mostly matters when
 * congestion is severe enough to change where people go, not just how they
 * get there.
 */
export function demandForHour(
  network: RoadNetwork,
  locations: Location[],
  hour: number,
  occupantsPerVehicle: number,
  rate = 1
): Demand[] {
  return demandOver(buildTripGraph(network), locations, hour, occupantsPerVehicle, rate);
}

/** The same, for a graph already built. */
export function demandOver(
  graph: TripGraph, locations: Location[], hour: number, occupantsPerVehicle: number, rate = 1
): Demand[] {
  const trips = buildTrips(graph, zonesOf(tripEnds(locations, hour), locations, graph), occupantsPerVehicle);
  return trips.map(t => ({
    fromId: t.fromId,
    toId: t.toId,
    flow: t.flow * Math.max(0, rate)
  }));
}

/**
 * Convenience: demand and equilibrium in one call.
 *
 * @param rate scenario multiplier on demand. The same control that thins the
 *   traffic on screen also drives the model, so turning it up is a real
 *   stress test — "what does this network do if the city grows by half" — and
 *   not just a density knob. Without it the shipped layouts never approach
 *   capacity and every junction choice looks equally good.
 */
export function assignCity(
  network: RoadNetwork,
  locations: Location[],
  hour: number,
  occupantsPerVehicle: number,
  rate = 1,
  weather: Weather = 'clear'
): Assignment {
  return assignTraffic(
    network,
    demandForHour(network, locations, hour, occupantsPerVehicle, rate),
    { weather }
  );
}

/**
 * Colour for a link at a given volume/capacity ratio.
 *
 * The standard congestion banding a traffic study is presented in: free below
 * about half capacity, degrading through amber, red once demand exceeds what
 * the road can carry. Deliberately banded rather than a smooth gradient — the
 * thresholds are the point, and a continuous ramp invites reading precision
 * into a model that does not have it.
 */
export function congestionColour(saturation: number): string {
  if (saturation >= 1) return '#b91c1c';   // over capacity
  if (saturation >= 0.85) return '#ea580c'; // at capacity
  if (saturation >= 0.7) return '#f59e0b';  // busy
  if (saturation >= 0.5) return '#facc15';  // approaching
  if (saturation > 0) return '#22c55e';     // free flowing
  return '#94a3b8';                          // unused
}

export const CONGESTION_BANDS = [
  { from: 0.0, label: 'Free flowing', colour: '#22c55e' },
  { from: 0.5, label: 'Approaching', colour: '#facc15' },
  { from: 0.7, label: 'Busy', colour: '#f59e0b' },
  { from: 0.85, label: 'At capacity', colour: '#ea580c' },
  { from: 1.0, label: 'Over capacity', colour: '#b91c1c' }
] as const;

/**
 * Worst direction of each stretch of street, keyed by street link - what a
 * congestion overlay should show, since a stretch is a problem if either
 * direction is. By stretch, not street: one full block should not paint the
 * whole avenue red.
 */
export function worstSaturationByLink(assignment: Assignment): Map<string, number> {
  const worst = new Map<string, number>();
  for (const link of assignment.links) {
    const id = link.linkId.slice(0, -2);
    worst.set(id, Math.max(worst.get(id) ?? 0, link.saturation));
  }
  return worst;
}

/** The busiest stream through a crossing, or null if nothing reaches it. */
export function busiestThrough(crossing: Crossing, assignment: Assignment): LinkFlow | null {
  return assignment.links
    .filter(l => l.crossings.includes(crossing.key))
    .reduce<LinkFlow | null>((most, l) => (!most || l.volume > most.volume ? l : most), null);
}

/**
 * What each junction style would cost at this crossing, so the choice can be
 * made on numbers rather than on the look of it.
 */
export function compareCrossingStyles(
  crossing: Crossing,
  assignment: Assignment
): { style: CrossingStyle; capacity: number; delay: number; saturation: number }[] {
  // Busiest direction through this crossing sets the delay each style implies.
  const busiest = busiestThrough(crossing, assignment);
  const volume = busiest?.volume ?? 0;

  return (['signals', 'roundabout', 'bridge', 'underpass'] as CrossingStyle[]).map(style => {
    // The same figures the assignment itself works with: hill, weather and lanes included.
    const capacity = busiest?.withJunction[style] ?? 0;
    const saturation = capacity > 0 ? volume / capacity : 0;
    return { style, capacity, delay: crossingEffect(style, 1).delayAt(saturation), saturation };
  });
}
