import { useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { useCityStore } from '../store/cityStore';
import { PAINTED_EXTENT } from '../utils/terrain';
import { SITE_SCALES } from '../utils/siteScale';

/**
 * Roughly where the camera is looking, on a grid of `cell` metres.
 *
 * There are only so many people and vehicles, and spread over a ward nobody
 * would ever see one. So they are put where the viewer is. Null in a district,
 * which has enough of them for everywhere.
 */
export function useSpot(cell: number): [number, number] | null {
  const [spot, setSpot] = useState<[number, number] | null>(null);
  useFrame(() => {
    if (PAINTED_EXTENT <= SITE_SCALES.district.painted) return;
    const target = useCityStore.getState().cameraState.controls?.target;
    if (!target) return;
    const next: [number, number] = [Math.round(target.x / cell) * cell, Math.round(target.z / cell) * cell];
    // Well past the edge of the cell, or standing on one would flip between two.
    if (spot && Math.max(Math.abs(target.x - spot[0]), Math.abs(target.z - spot[1])) < cell * 0.75) return;
    if (!spot || next[0] !== spot[0] || next[1] !== spot[1]) setSpot(next);
  });
  return spot;
}
