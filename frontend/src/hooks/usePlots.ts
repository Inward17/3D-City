import { useMemo } from 'react';
import { Location, Road } from '../types/city';
import { cityPlots, Plot } from '../utils/plots';
import type { RoadNetwork } from '../utils/roadNetwork';
import { onGround } from '../utils/onGround';
import { useRoadNetwork } from './useRoadNetwork';

/** One shared slot, as for the network: every layer asks for the same plots. */
let cache: { network: RoadNetwork; locations: Location[]; plots: Plot[] } | null = null;

export function usePlots(buildings: Location[], roads: Road[]): Plot[] {
  const locations = onGround(buildings);
  const network = useRoadNetwork(locations, roads);
  return useMemo(() => {
    if (cache?.network !== network || cache.locations !== locations) {
      cache = { network, locations, plots: cityPlots(network, locations) };
    }
    return cache.plots;
  }, [network, locations]);
}
