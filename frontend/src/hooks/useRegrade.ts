import { useMemo } from 'react';
import { useCityStore } from '../store/cityStore';
import { earthworksBetween } from '../utils/roadGrading';
import { buildRoadNetwork } from '../utils/roadNetwork';
import { useRoadNetwork } from './useRoadNetwork';

/**
 * What regrading these streets would move, and the means to do it.
 *
 * Costed on the whole network, since a raised street takes the ones it meets
 * up with it. Null when none of them is left to regrade.
 */
export function useRegrade(ids: string[]) {
  const { locations, roads, crossingStyles, gradedRoads, setGradedRoads } = useCityStore();
  const network = useRoadNetwork(locations, roads);
  const wanted = [...new Set(ids)].filter(id => !gradedRoads.includes(id)).sort();
  const key = wanted.join();

  return useMemo(() => {
    if (!key) return null;
    const chosen = key.split(',');
    const next = [...gradedRoads, ...chosen];
    const works = [...earthworksBetween(
      network.roads, buildRoadNetwork(locations, roads, crossingStyles, next).roads
    ).values()];
    return {
      streets: chosen.length,
      cut: works.reduce((sum, w) => sum + w.cut, 0),
      fill: works.reduce((sum, w) => sum + w.fill, 0),
      apply: () => setGradedRoads(next)
    };
  }, [key, network, locations, roads, crossingStyles, gradedRoads, setGradedRoads]);
}

/** Cubic metres, abbreviated once the figure stops being worth reading exactly. */
export const volume = (cubicMetres: number) =>
  cubicMetres >= 10_000
    ? `${(cubicMetres / 1000).toFixed(1)}k m³`
    : `${Math.round(cubicMetres).toLocaleString()} m³`;
