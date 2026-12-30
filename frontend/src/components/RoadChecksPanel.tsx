import { ChevronRight, ClipboardCheck, X } from 'lucide-react';
import { useRoadChecks } from '../hooks/useRoadChecks';
import { useCityStore } from '../store/cityStore';
import { Finding, RuleId, RULES } from '../utils/irc';
import { streetName } from '../utils/streets';

/** Every street and junction outside the Indian road codes, rule by rule. */
export function RoadChecksPanel({ onClose }: { onClose: () => void }) {
  const findings = useRoadChecks();
  const { roads, selectedRoad, selectedCrossing, setSelectedRoad, setSelectedCrossing, flyToCameraLocation } = useCityStore();

  const streetOf = (id: string) => streetName(roads.find(r => r.id === id));
  const nameOf = ({ roadId, crossingKey }: Finding) =>
    roadId ? streetOf(roadId) : crossingKey!.split('~').slice(0, 2).map(streetOf).join(' and ');

  const show = (f: Finding) => {
    if (f.roadId) setSelectedRoad(f.roadId);
    else setSelectedCrossing(f.crossingKey!);
    flyToCameraLocation([f.at[0], 0, f.at[1]]);
  };

  return (
    <section aria-label="Road checks" className="panel flex min-h-0 w-[340px] max-w-full flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 pb-2 pt-3.5">
        <h3 className="panel-heading flex items-center gap-1.5">
          <ClipboardCheck className="h-3.5 w-3.5" />
          Indian road design checks
        </h3>
        <button type="button" onClick={onClose} aria-label="Close" className="icon-btn">
          <X size={16} />
        </button>
      </div>

      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {findings.length === 0 && (
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            {roads.length === 0 ? 'There are no streets to check yet.' : 'Every street and junction is within the limits checked here.'}
          </p>
        )}

        {(Object.keys(RULES) as RuleId[]).map(rule => {
          const broken = findings.filter(f => f.rule === rule);
          if (broken.length === 0) return null;
          const { title, source, guide } = RULES[rule];
          return (
            <details key={rule} className="group border-b border-slate-900/[0.07] dark:border-white/[0.08]">
              <summary className="flex cursor-pointer list-none items-center gap-2 py-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 [&::-webkit-details-marker]:hidden">
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform group-open:rotate-90" />
                <span className="flex-1">
                  {title}
                  {guide && <span className="font-normal text-slate-500 dark:text-slate-400"> (advice)</span>}
                </span>
                <span className="tabular-nums">{broken.length}</span>
              </summary>
              <p className="pb-1.5 pl-[22px] text-[11px] text-slate-500 dark:text-slate-400">{source}</p>
              <ul className="pb-2.5 pl-[14px]">
                {broken.map(f => {
                  const selected = f.roadId ? f.roadId === selectedRoad : f.crossingKey === selectedCrossing;
                  return (
                    <li key={f.roadId ?? f.crossingKey}>
                      <button
                        type="button" onClick={() => show(f)} aria-pressed={selected}
                        className={`w-full rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                          selected ? 'bg-sky-500/10' : 'hover:bg-slate-900/5 dark:hover:bg-white/5'
                        }`}
                      >
                        <span className="block truncate text-slate-800 dark:text-slate-100">{nameOf(f)}</span>
                        <span className="block tabular-nums text-slate-500 dark:text-slate-400">{f.found}, {f.limit}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </details>
          );
        })}

        <p className="mt-3 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          Limits are for flat ground, with Main as a sub-arterial, Secondary as a collector and Local as a local street.
          Not checked: medians, camber, banking, sight distance, crests and dips, cycle tracks.
        </p>
      </div>
    </section>
  );
}
