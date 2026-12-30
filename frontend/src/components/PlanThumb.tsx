import { useEffect, useState } from 'react';
import type { Location, Road } from '../types/city';
import { localRepo } from '../lib/localRepo';
import { getEffectiveDimensions } from '../utils/buildingDimensions';
import { corridorSection } from '../utils/corridor';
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
    ...(city?.locations.map(l => [l.position[0], l.position[2]]) ?? [])
  ];
  const range = (axis: 0 | 1) => points.length === 0 ? [-200, 200] as const
    : [Math.min(...points.map(p => p[axis])), Math.max(...points.map(p => p[axis]))] as const;
  const [west, east] = range(0);
  const [north, south] = range(1);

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
