import { useEffect, useMemo, useRef, useState } from 'react';
import { useCityStore } from '../store/cityStore';
import { GROUND_EXTENT, setWater } from '../utils/terrain';
import { DryPad, GENERATED_RIVER, isNearWater, WaterShape } from '../utils/water';
import { getEffectiveDimensions } from '../utils/buildingDimensions';
import { fetchWater } from '../lib/waterTiles';

/**
 * Put water on whichever ground the city is standing on.
 *
 * Measured ground gets the rivers and lakes that are really there, from the
 * map. Generated ground is nowhere in particular, so it gets a river of its
 * own. If the map cannot be reached, real ground goes without: an invented
 * river on a real site would be worse than none.
 */
export function useWater(site: { lat: number; lng: number } | null) {
  const state = useCityStore(s => s.terrain.state);
  // While other ground is being fetched the old is still there, and so is its
  // water. Null before there has been any.
  const ground = useRef({ site, measured: null as boolean | null });
  if (ground.current.site !== site) ground.current = { site, measured: null };
  if (state !== 'loading') ground.current.measured = state === 'measured';
  const { measured } = ground.current;
  const locations = useCityStore(s => s.locations);
  const setWaterStatus = useCityStore(s => s.setWaterStatus);
  const [mapped, setMapped] = useState<WaterShape[] | null>(null);

  useEffect(() => {
    setMapped(null);
    if (!measured || !site) return;

    let current = true;
    setWaterStatus('loading');
    fetchWater(site.lat, site.lng, GROUND_EXTENT / 2)
      .then(shapes => { if (current) setMapped(shapes); })
      .catch(error => {
        console.warn('No water for this site:', error);
        if (current) setWaterStatus('unreachable');
      });
    return () => { current = false; };
  }, [measured, site, setWaterStatus]);

  const shapes = measured === null ? null : measured ? mapped : GENERATED_RIVER;

  /*
    Plots by the water, which it has to go round. Compared by value: moving a
    building across town must not re-cut the river and rebuild the ground.
  */
  const dryKey = useMemo(() => {
    if (!shapes) return '[]';
    const pads: DryPad[] = [];
    for (const location of locations) {
      const { width, depth } = getEffectiveDimensions(location);
      const radius = location.type === 'Park' ? 34 : Math.hypot(width, depth) / 2 + 6;
      const [x, , z] = location.position;
      if (isNearWater(shapes, x, z, radius + 20)) pads.push({ x, z, radius });
    }
    return JSON.stringify(pads);
  }, [shapes, locations]);

  useEffect(() => {
    if (!shapes) {
      setWater(null);
      return;
    }
    setWater({ shapes, level: measured ? null : 'low', dry: JSON.parse(dryKey) as DryPad[] });
    setWaterStatus(!measured ? 'generated' : shapes.length > 0 ? 'mapped' : 'none');
  }, [shapes, dryKey, measured, setWaterStatus]);

  // Leaving the project takes its river with it.
  useEffect(() => () => setWater(null), []);
}
