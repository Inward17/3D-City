import { useMemo } from 'react';
import { useCityStore } from '../store/cityStore';
import { earthworksBetween } from '../utils/roadGrading';
import { buildRoadNetwork } from '../utils/roadNetwork';
import { useRoadNetwork } from './useRoadNetwork';
import { useVisibleCity } from './useVisibleCity';

/** The most streets a site may have for the earthworks to be worked out as you go. */
const COSTED_STREETS = 400;

/**
 * What regrading these streets would move, and the means to do it.
 *
 * Costed on the whole network, since a raised street takes the ones it meets
 * up with it; cut and fill are null on a site too big for that. Null when none of them is left to regrade.
 */
export function useRegrade(ids: string[]) {
  const { locations, roads } = useVisibleCity();
  const crossingStyles = useCityStore(s => s.crossingStyles);
  const gradedRoads = useCityStore(s => s.gradedRoads);
  const setGradedRoads = useCityStore(s => s.setGradedRoads);
  const network = useRoadNetwork(locations, roads);
  const wanted = [...new Set(ids)].filter(id => !gradedRoads.includes(id)).sort();
  const key = wanted.join();

  return useMemo(() => {
    if (!key) return null;
    const chosen = key.split(',');
    const next = [...gradedRoads, ...chosen];
    // On a big site the figures would add a second to every edit, so it does without.
    const works = roads.length > COSTED_STREETS ? null : [...earthworksBetween(
      network.roads, buildRoadNetwork(locations, roads, crossingStyles, next).roads
    ).values()];
    return {
      streets: chosen.length,
      cut: works && works.reduce((sum, w) => sum + w.cut, 0),
      fill: works && works.reduce((sum, w) => sum + w.fill, 0),
      apply: () => setGradedRoads(next)
    };
  }, [key, network, locations, roads, crossingStyles, gradedRoads, setGradedRoads]);
}

/** Cubic metres, abbreviated once the figure stops being worth reading exactly. */
export const volume = (cubicMetres: number) =>
  cubicMetres >= 10_000
    ? `${(cubicMetres / 1000).toFixed(1)}k m³`
    : `${Math.round(cubicMetres).toLocaleString()} m³`;
