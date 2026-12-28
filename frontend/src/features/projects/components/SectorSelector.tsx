import { Check } from 'lucide-react';
import { sectorsOf } from '../sectors';

/** Which kinds of building are part of the plan. */
export function SectorSelector({ modelType, selectedSectors, onChange }: {
  modelType: 'planning' | 'corporate';
  selectedSectors: string[];
  onChange: (sectors: string[]) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-1.5">
      {sectorsOf(modelType).map(({ id, label, icon: Icon }) => {
        const on = selectedSectors.includes(id);
        return (
          <button
            key={id}
            // Without this it would submit the form it sits in.
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? selectedSectors.filter(s => s !== id) : [...selectedSectors, id])}
            className={`flex min-h-10 min-w-0 items-center gap-2 rounded-md border px-2.5 py-2 text-left text-[13px] font-medium transition-colors ${on
              ? 'border-slate-700 bg-slate-900/[0.05] dark:border-slate-300 dark:bg-white/[0.07]'
              : 'border-[var(--rule)] text-slate-500 hover:border-slate-500 dark:text-slate-400'}`}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {on && <Check className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />}
          </button>
        );
      })}
    </div>
  );
}
