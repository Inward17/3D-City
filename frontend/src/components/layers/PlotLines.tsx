import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import { useCityStore } from '../../store/cityStore';
import { usePlots } from '../../hooks/usePlots';
import { Location, Road } from '../../types/city';
import { Plot } from '../../utils/plots';
import { elevationAt } from '../../utils/terrain';

/** A plot's boundary, laid over the ground. */
function outline({ ring }: Plot): Array<[number, number, number]> {
  return ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const steps = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / 5));
    const point = (t: number): [number, number, number] => {
      const [x, z] = [p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t];
      return [x, elevationAt(x, z) + 0.5, z];
    };
    return Array.from({ length: steps }, (_, s) => [point(s / steps), point((s + 1) / steps)]).flat();
  });
}

/** The empty plots while placing a building, and otherwise the selected one's. */
export function PlotLines({ locations, roads }: { locations: Location[]; roads: Road[] }) {
  const plots = usePlots(locations, roads);
  const isPlacing = useCityStore(s => s.isPlacingBuilding);
  const selected = useCityStore(s => s.selectedLocation?.id);
  const groundEpoch = useCityStore(s => s.groundEpoch);

  /* eslint-disable react-hooks/exhaustive-deps --
     groundEpoch versions the module-level ground the lines are laid on. */
  const points = useMemo(
    () => plots.filter(p => (isPlacing ? !p.building : selected && p.building?.id === selected)).flatMap(outline),
    [plots, isPlacing, selected, groundEpoch]
  );
  /* eslint-enable react-hooks/exhaustive-deps */

  if (points.length === 0) return null;
  return <Line points={points} segments color="#38bdf8" lineWidth={2} transparent opacity={0.85} raycast={() => null} />;
}
