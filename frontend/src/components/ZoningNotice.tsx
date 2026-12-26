import { useMemo } from 'react';
import { Scale, AlertTriangle } from 'lucide-react';
import { Location } from '../types/city';
import { useCityStore } from '../store/cityStore';
import { useRoadNetwork } from '../hooks/useRoadNetwork';
import { roadKeepOuts } from '../utils/roadNetwork';
import { parcelFor, parcelsFor } from '../utils/parcels';
import { checkCompliance, ruleFor, parcelArea, permittedFloors } from '../utils/zoning';

/**
 * What the land under this building permits.
 *
 * Reported rather than enforced. A scheme that breaches the code is a normal
 * thing to draw — arguing about exactly that is half of planning — so the
 * panel says which rule is broken and by how much, and leaves the decision
 * where it belongs.
 */
export function ZoningNotice({ location }: { location: Location }) {
  const locations = useCityStore(s => s.locations);
  const roads = useCityStore(s => s.roads);
  const network = useRoadNetwork(locations, roads);

  const parcel = useMemo(
    () => parcelsFor(locations, network).get(location.id) ?? parcelFor(location, locations, roadKeepOuts(network)),
    [location, locations, network]
  );

  const rule = ruleFor(location);
  const compliance = checkCompliance(location, parcel);
  const area = parcelArea(parcel);

  const headroom = compliance.permittedFloorArea - compliance.floorArea;

  return (
    <div className="border-t border-slate-900/[0.06] px-4 py-3 dark:border-white/[0.06]">
      <h4 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        <Scale className="h-3 w-3" />
        Planning
      </h4>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <dt className="text-slate-500 dark:text-slate-400">Plot</dt>
        <dd className="text-right font-medium tabular-nums text-slate-700 dark:text-slate-200">
          {Math.round(area).toLocaleString()} m²
        </dd>

        <dt className="text-slate-500 dark:text-slate-400">Floorspace</dt>
        <dd className="text-right font-medium tabular-nums text-slate-700 dark:text-slate-200">
          {Math.round(compliance.floorArea).toLocaleString()} m²
        </dd>

        <dt className="text-slate-500 dark:text-slate-400">
          Ratio <span className="text-slate-400 dark:text-slate-500">(max {rule.maxFloorAreaRatio.toFixed(1)})</span>
        </dt>
        <dd
          className={`text-right font-medium tabular-nums ${
            compliance.floorAreaRatio > rule.maxFloorAreaRatio
              ? 'text-red-600 dark:text-red-400'
              : 'text-slate-700 dark:text-slate-200'
          }`}
        >
          {compliance.floorAreaRatio.toFixed(2)}
        </dd>

        <dt className="text-slate-500 dark:text-slate-400">
          Cover <span className="text-slate-400 dark:text-slate-500">(max {Math.round(rule.maxCoverage * 100)}%)</span>
        </dt>
        <dd
          className={`text-right font-medium tabular-nums ${
            compliance.coverage > rule.maxCoverage
              ? 'text-red-600 dark:text-red-400'
              : 'text-slate-700 dark:text-slate-200'
          }`}
        >
          {Math.round(compliance.coverage * 100)}%
        </dd>
      </dl>

      {compliance.breaches.length > 0 ? (
        <div className="mt-2 rounded-md bg-red-500/10 p-2">
          <p className="flex items-start gap-1.5 text-[11px] font-medium leading-relaxed text-red-600 dark:text-red-400">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span>Would not be consented as drawn.</span>
          </p>
          <ul className="mt-1 space-y-0.5 pl-[18px]">
            {compliance.breaches.map(breach => (
              <li
                key={breach}
                className="list-disc text-[10px] leading-relaxed text-slate-600 marker:text-red-400 dark:text-slate-400"
              >
                {breach}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        /*
          Unused allowance is worth saying out loud. A site well inside its
          limits is the commonest finding in a plan review, and the app had no
          way to surface it.
        */
        <p className="mt-2 text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
          Within the code, with {Math.round(headroom).toLocaleString()} m² of
          unused allowance — about {Math.max(0, permittedFloors(parcel, rule,
            Math.max(1, compliance.coverage * area)) - (compliance.floorArea /
            Math.max(1, compliance.coverage * area)))
            .toFixed(0)} more storeys on this footprint.
        </p>
      )}
    </div>
  );
}
