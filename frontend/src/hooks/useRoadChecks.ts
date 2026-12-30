import { useMemo } from 'react';
import { useCityStore } from '../store/cityStore';
import { checkRoads } from '../utils/irc';
import { useRoadNetwork } from './useRoadNetwork';

/** Every street and junction against the Indian road codes, as things stand. */
export function useRoadChecks() {
  const locations = useCityStore(s => s.locations);
  const roads = useCityStore(s => s.roads);
  const network = useRoadNetwork(locations, roads);
  return useMemo(() => checkRoads(network, locations), [network, locations]);
}
