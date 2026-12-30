import { AlertTriangle } from 'lucide-react';
import { useRoadChecks } from '../hooks/useRoadChecks';
import { RULES } from '../utils/irc';

/** What the Indian road codes say about the selected street or junction. */
export function RoadFindings({ roadId, crossingKey }: { roadId?: string; crossingKey?: string }) {
  const findings = useRoadChecks().filter(f => (roadId ? f.roadId === roadId : f.crossingKey === crossingKey));
  if (findings.length === 0) return null;

  return (
    <div className="border-t border-slate-900/[0.07] px-4 py-3 dark:border-white/[0.08]">
      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-amber-800 dark:text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5" />
        Outside Indian road design codes
      </h3>
      <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
        {findings.map(f => (
          <li key={f.rule} title={RULES[f.rule].source}>
            {RULES[f.rule].title}: <span className="font-medium tabular-nums">{f.found}</span>
            <span className="text-slate-500 dark:text-slate-400">, {f.limit}{RULES[f.rule].guide ? ' suggested' : ''}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
