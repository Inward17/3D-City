import { Location, Road } from '../types/city';
import { buildRoadNetwork, steepRoads } from './roadNetwork';
import { assignCity, Weather } from './assignment';
import { parcelsFor } from './parcels';
import { developmentCapacity } from './zoning';
import { getEffectiveDimensions } from './buildingDimensions';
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
  occupantsPerVehicle: 1.4,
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
    lengths would report every road twice and halve the apparent density. The
    same table gives each link its distance for the vehicle-kilometre total.
  */
  const lengthOf = new Map<string, number>();
  let networkLength = 0;

  for (const entry of network.roads) {
    let length = 0;
    for (let i = 1; i < entry.path.length; i++) {
      length += entry.path[i].distanceTo(entry.path[i - 1]);
    }
    lengthOf.set(entry.road.id, length);
    networkLength += length;
  }

  let vehicleKm = 0;
  let overCapacity = 0;

  for (const link of assignment.links) {
    vehicleKm += (link.volume * (lengthOf.get(link.roadId) ?? 0)) / 1000;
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
    networkLength,

    vehicleKm,
    vehicleHours,
    // Distance over time, which is the only honest way to state a network
    // speed: averaging link speeds weights a 40 m cul-de-sac the same as a
    // kilometre of main road.
    meanSpeed: vehicleHours > 0 ? vehicleKm / vehicleHours : 0,
    overCapacityShare:
      assignment.links.length > 0 ? overCapacity / assignment.links.length : 0,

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
  { key: 'landUtilisation', label: 'Land used', betterWhen: 'higher', unit: '%' },
  { key: 'roads', label: 'Roads', betterWhen: 'neutral', unit: '' },
  { key: 'networkLength', label: 'Network', betterWhen: 'neutral', unit: 'm' },
  { key: 'vehicleKm', label: 'Vehicle-km', betterWhen: 'lower', unit: 'km' },
  { key: 'vehicleHours', label: 'Vehicle-hours', betterWhen: 'lower', unit: 'h' },
  { key: 'meanSpeed', label: 'Mean speed', betterWhen: 'higher', unit: 'km/h' },
  { key: 'overCapacityShare', label: 'Links over capacity', betterWhen: 'lower', unit: '%' },
  { key: 'unbuildableRoads', label: 'Unbuildable roads', betterWhen: 'lower', unit: '' }
];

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

/** Total floorspace, for callers that only want the headline. */
export function totalFloorArea(locations: Location[]): number {
  return locations.reduce((sum, location) => {
    const dims = getEffectiveDimensions(location);
    return sum + dims.width * dims.depth * dims.floors;
  }, 0);
}
