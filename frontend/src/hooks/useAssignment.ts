import { useDeferredValue, useMemo } from 'react';
import { Location, Road } from '../types/city';
import { useCityStore } from '../store/cityStore';
import { RoadNetwork } from '../utils/roadNetwork';
import { useRoadNetwork } from './useRoadNetwork';
import { assignCity, Assignment, Weather } from '../utils/assignment';
import { OCCUPANTS_PER_VEHICLE } from '../utils/trafficDemand';

/**
 * The city's traffic at equilibrium, resolved once for whoever needs it.
 *
 * Same reasoning as useRoadNetwork: several consumers want this — the vehicles
 * driving the routes, the road ribbons coloured by how full they are, the
 * junction panel comparing what each style would cost — and they must all see
 * the same answer. Solving it separately per component would also be wasteful,
 * since an assignment costs far more than a road layout.
 */
/** An assignment, and the network its trips run over. */
type Routed = Assignment & { network: RoadNetwork };

let cache: {
  network: RoadNetwork;
  locations: Location[];
  hour: number;
  rate: number;
  weather: Weather;
  /** Ground version: road gradients feed link speed and capacity. */
  epoch: number;
  result: Routed;
} | null = null;

/**
 * After an edit this is the traffic of the city as it was, until the new city
 * has been drawn. Its trips go with its own network, not the latest one.
 */
export function useAssignment(latest: Location[], roads: Road[]): Routed {
  const now = useRoadNetwork(latest, roads);
  const { network, locations } = useDeferredValue(useMemo(() => ({ network: now, locations: latest }), [now, latest]));
  const timeOfDay = useCityStore(s => s.timeOfDay);
  const trafficRate = useCityStore(s => s.trafficRate);
  const weather = useCityStore(s => s.weather);
  const epoch = useCityStore(s => s.terrainEpoch);
  const hour = Math.floor(timeOfDay);

  return useMemo(() => {
    if (
      cache &&
      cache.network === network &&
      cache.locations === locations &&
      cache.hour === hour &&
      cache.rate === trafficRate &&
      cache.weather === weather &&
      cache.epoch === epoch
    ) {
      return cache.result;
    }

    const result = { ...assignCity(
      network, locations, hour, OCCUPANTS_PER_VEHICLE, trafficRate, weather
    ), network };
    cache = { network, locations, hour, rate: trafficRate, weather, epoch, result };
    return result;
  }, [network, locations, hour, trafficRate, weather, epoch]);
}
