import { useCityStore } from '../store/cityStore';
import { selectVisibleCity } from '../utils/selectVisibleCity';

/**
 * The buildings and streets on screen, for anything that reports on them.
 *
 * The same arrays the scene is drawn from, not only equal ones: the network,
 * the plots and the traffic are each kept for the last city they were asked
 * about, and a panel asking about another had them worked out again in turns.
 */
export function useVisibleCity() {
  const locations = useCityStore(s => s.locations);
  const roads = useCityStore(s => s.roads);
  const activeSectors = useCityStore(s => s.activeSectors);
  return selectVisibleCity(locations, roads, activeSectors);
}
