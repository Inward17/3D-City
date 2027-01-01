import { useMemo } from 'react';
import { checkRoads } from '../utils/irc';
import { useRoadNetwork } from './useRoadNetwork';
import { useVisibleCity } from './useVisibleCity';

/** Every street and junction against the Indian road codes, as things stand. */
export function useRoadChecks() {
  const { locations, roads } = useVisibleCity();
  const network = useRoadNetwork(locations, roads);
  return useMemo(() => checkRoads(network, locations), [network, locations]);
}
