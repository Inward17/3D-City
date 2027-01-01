import { Location, Road } from '../types/city';
import { buildRoadNetwork, steepRoads } from './roadNetwork';
import { assignCity, Weather } from './assignment';
import { PEOPLE_PER_CAR } from './trafficDemand';
import { parcelsFor } from './parcels';
import { developmentCapacity } from './zoning';
import { buildTripGraph, networkLength, reachable, tripEnds } from './tripModel';
import { CrossingStyle } from './roadCrossings';

/**
 * Measuring one plan against another.
 *
 * Planning is comparative — a proposal only means anything next to a baseline,
 * and usually next to doing nothing as well. The app could hold two versions
 * from the moment scenarios existed, but there was no way to say what the
 * difference between them actually *was*, which is the only reason to have two.
 *
 * Every figure below is read from a model that already exists rather than
 * invented for the comparison: the assignment for travel, the zoning code for
 * development, the terrain for buildability. A comparison that used its own
 * numbers would be able to disagree with the rest of the app.
 */

export interface ScenarioSummary {
  buildings: number;
  /** Total floorspace built, m². */
  floorArea: number;
  /** Floorspace the zoning code would allow on the same land, m². */
  permittedFloorArea: number;
  /** Built over permitted, 0..1. */
  landUtilisation: number;

  roads: number;
  /** Total carriageway length, metres. */
  networkLength: number;

  /** Vehicle-kilometres travelled in the modelled hour. */
  vehicleKm: number;
  /** Vehicle-hours spent, including congestion delay. */
  vehicleHours: number;
  /** Mean speed actually achieved, km/h. */
  meanSpeed: number;
  /** Share of links carrying more than their capacity, 0..1. */
  overCapacityShare: number;

  /** Buildings nobody can drive to from most of the city. */
  cutOff: number;
  /** People an hour whose trip has no road to take. */
  unservedTrips: number;

  /** Roads too steep to build on the current terrain. */
  unbuildableRoads: number;
}

export interface SummaryOptions {
  hour: number;
  occupantsPerVehicle: number;
  trafficRate: number;
  weather: Weather;
  crossingStyles: Record<string, CrossingStyle>;
  gradedRoads: string[];
}

export const DEFAULT_SUMMARY_OPTIONS: SummaryOptions = {
  hour: 8,
  occupantsPerVehicle: PEOPLE_PER_CAR,
  trafficRate: 1,
  weather: 'clear',
  crossingStyles: {},
  gradedRoads: []
};

/**
 * Everything about a plan worth putting next to another plan.
 *
 * Deliberately a flat set of scalars. A comparison of nested structures is a
 * comparison nobody reads; the point is a handful of numbers that each mean
 * something on their own.
 */
export function summarise(
  locations: Location[],
  roads: Road[],
  options: Partial<SummaryOptions> = {}
): ScenarioSummary {
  const settings = { ...DEFAULT_SUMMARY_OPTIONS, ...options };

  const network = buildRoadNetwork(
    locations, roads, settings.crossingStyles, settings.gradedRoads
  );

  const parcels = parcelsFor(locations, network);
  const capacity = developmentCapacity(
    locations
      .filter(l => parcels.has(l.id))
      .map(location => ({ location, parcel: parcels.get(location.id)! }))
  );

  const assignment = assignCity(
    network,
    locations,
    settings.hour,
    settings.occupantsPerVehicle,
    settings.trafficRate,
    settings.weather
  );

  /*
    Carriageway length per road, measured once.

    Links are directional — a two-way street is two of them — so summing link
    lengths would report every road twice and halve the apparent density.
  */
  const carriageway = networkLength(network);
  const { ids, unserved } = reachable(buildTripGraph(network), tripEnds(locations, settings.hour));

  let vehicleKm = 0;
  let overCapacity = 0;

  for (const link of assignment.links) {
    vehicleKm += (link.volume * link.length) / 1000;
    if (link.saturation > 1) overCapacity++;
  }

  // The assignment's own figure, rather than a second one computed here that
  // could disagree with the number the rest of the app reports.
  const vehicleHours = assignment.totalTravelTime;

  return {
    buildings: locations.length,
    floorArea: capacity.built,
    permittedFloorArea: capacity.permitted,
    landUtilisation: capacity.utilisation,

    roads: network.roads.length,
    networkLength: carriageway,

    vehicleKm,
    vehicleHours,
    // Distance over time, which is the only honest way to state a network
    // speed: averaging link speeds weights a 40 m cul-de-sac the same as a
    // kilometre of main road.
    meanSpeed: vehicleHours > 0 ? vehicleKm / vehicleHours : 0,
    overCapacityShare:
      assignment.links.length > 0 ? overCapacity / assignment.links.length : 0,

    cutOff: locations.length - ids.size,
    unservedTrips: Math.round(unserved * settings.trafficRate),

    unbuildableRoads: steepRoads(network).length
  };
}

export interface Change {
  key: keyof ScenarioSummary;
  label: string;
  baseline: number;
  variant: number;
  /** Signed difference, variant minus baseline. */
  delta: number;
  /** Proportional change, or null where the baseline is zero. */
  relative: number | null;
  /**
   * Whether an increase is an improvement.
   *
   * Stated per measure rather than assumed, because it genuinely differs: more
   * floorspace is usually the point of a scheme, more vehicle-hours never is.
   */
  betterWhen: 'higher' | 'lower' | 'neutral';
  unit: string;
}

const MEASURES: Array<{
  key: keyof ScenarioSummary;
  label: string;
  betterWhen: Change['betterWhen'];
  unit: string;
}> = [
  { key: 'buildings', label: 'Buildings', betterWhen: 'neutral', unit: '' },
  { key: 'floorArea', label: 'Floorspace', betterWhen: 'higher', unit: 'm²' },
  { key: 'landUtilisation', label: 'Allowed floorspace used', betterWhen: 'higher', unit: '%' },
  { key: 'roads', label: 'Roads', betterWhen: 'neutral', unit: '' },
  { key: 'networkLength', label: 'Network', betterWhen: 'neutral', unit: 'm' },
  { key: 'vehicleKm', label: 'Vehicle-km', betterWhen: 'lower', unit: 'km' },
  { key: 'vehicleHours', label: 'Vehicle-hours', betterWhen: 'lower', unit: 'h' },
  { key: 'meanSpeed', label: 'Mean speed', betterWhen: 'higher', unit: 'km/h' },
  { key: 'overCapacityShare', label: 'Links over capacity', betterWhen: 'lower', unit: '%' },
  { key: 'cutOff', label: 'Buildings cut off', betterWhen: 'lower', unit: '' },
  { key: 'unservedTrips', label: 'Trips with no way there', betterWhen: 'lower', unit: '/h' },
  { key: 'unbuildableRoads', label: 'Unbuildable roads', betterWhen: 'lower', unit: '' }
];

/** What falls by itself when people cannot make their trips. */
const TRAVEL: ReadonlySet<keyof ScenarioSummary> = new Set<keyof ScenarioSummary>([
  'vehicleKm', 'vehicleHours', 'meanSpeed', 'overCapacityShare'
]);

/** Every measure that differs between two plans, largest relative change first. */
export function compareScenarios(
  baseline: ScenarioSummary,
  variant: ScenarioSummary
): Change[] {
  return MEASURES
    .map(measure => {
      const from = baseline[measure.key];
      const to = variant[measure.key];

      return {
        ...measure,
        // Less traffic because people are cut off is no improvement.
        betterWhen: TRAVEL.has(measure.key) && variant.unservedTrips > baseline.unservedTrips
          ? 'neutral' as const : measure.betterWhen,
        baseline: from,
        variant: to,
        delta: to - from,
        // Undefined rather than infinite where there was nothing to grow from:
        // "up 300%" from zero is not a fact about the plan.
        relative: from === 0 ? null : (to - from) / Math.abs(from)
      };
    })
    .sort((a, b) => Math.abs(b.relative ?? 0) - Math.abs(a.relative ?? 0));
}

/**
 * Whether a change is an improvement, on its own terms.
 *
 * Returns null for measures where the app has no business having an opinion —
 * more buildings is neither good nor bad without knowing what was wanted.
 */
export function isImprovement(change: Change): boolean | null {
  if (change.betterWhen === 'neutral' || change.delta === 0) return null;
  return change.betterWhen === 'higher' ? change.delta > 0 : change.delta < 0;
}
