import { useMemo } from 'react';
import { useCityStore } from '../store/cityStore';
import { darknessAt, sunAt } from '../utils/solar';

/**
 * Where the sun is now, and how dark that makes it.
 *
 * Street lamps, windows and the sky used to go by the clock - night was after
 * six - while the sun itself set by season and latitude. In midwinter the two
 * disagreed for an hour, and the city sat unlit in the dark.
 */
export function useSun() {
  const latitude = useCityStore(s => s.latitude);
  const longitude = useCityStore(s => s.longitude);
  const dayOfYear = useCityStore(s => s.dayOfYear);
  const timeOfDay = useCityStore(s => s.timeOfDay);
  return useMemo(() => {
    const sun = sunAt(latitude, longitude, dayOfYear, timeOfDay);
    const darkness = darknessAt(sun.elevation);
    return { sun, darkness, lampsOn: darkness > 0.3 };
  }, [latitude, longitude, dayOfYear, timeOfDay]);
}
