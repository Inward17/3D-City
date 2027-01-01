import { useEffect, useState } from 'react';
import type { Location, Road } from '../types/city';
import { localRepo } from '../lib/localRepo';
import { getEffectiveDimensions } from '../utils/buildingDimensions';
import { corridorSection } from '../utils/corridor';
import { boxOf } from '../utils/grid';
import { selectVisibleCity } from '../utils/selectVisibleCity';

/**
 * A project's own site plan: its real streets and buildings, from above.
 *
 * What tells two projects apart at a glance is their layout, so that is the
 * picture on the card.
 */
export function PlanThumb({ projectId, sectors, onCount }: {
  projectId: string; sectors: string[]; onCount?: (buildings: number) => void;
}) {
  const [city, setCity] = useState<{ locations: Location[]; roads: Road[] } | null>(null);

  useEffect(() => {
    let current = true;
    void localRepo.getCityData(projectId).then(all => {
      if (!current) return;
      const visible = selectVisibleCity(all.locations, all.roads, sectors);
      setCity(visible);
      onCount?.(visible.locations.length);
    });
    return () => { current = false; };
  }, [projectId, sectors, onCount]);

  const points = [
    ...(city?.roads.flatMap(r => r.path) ?? []),
    ...(city?.locations.map((l): [number, number] => [l.position[0], l.position[2]]) ?? [])
  ];
  const { x0: west, x1: east, z0: north, z1: south } = points.length > 0
    ? boxOf(points) : { x0: -200, x1: 200, z0: -200, z1: 200 };

  return (
    <svg
      // Fills the card; a plan that is wider or taller runs off its edges.
      viewBox={`${west} ${north} ${Math.max(1, east - west)} ${Math.max(1, south - north)}`}
      preserveAspectRatio="xMidYMid slice" aria-hidden="true"
      className="aspect-[8/5] w-full" style={{ background: 'var(--plan-paper)' }}
    >
      {city?.roads.map(r => (
        <polyline
          key={r.id} points={r.path.map(p => p.join(',')).join(' ')} fill="none"
          stroke="var(--plan-road)" strokeWidth={corridorSection(r.type).kerb * 2} strokeLinejoin="round"
        />
      ))}
      {city?.locations.map(l => {
        const { width, depth, angle } = getEffectiveDimensions(l);
        return (
          <rect
            key={l.id} x={l.position[0] - width / 2} y={l.position[2] - depth / 2} width={width} height={depth}
            transform={`rotate(${(-angle * 180) / Math.PI} ${l.position[0]} ${l.position[2]})`}
            fill={l.type === 'Park' ? 'var(--plan-park)' : 'var(--plan-building)'}
            stroke="var(--plan-contour-index)" strokeWidth="1.5"
          />
        );
      })}
    </svg>
  );
}
