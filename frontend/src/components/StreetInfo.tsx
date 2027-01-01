import { Route, Scissors, Trash2, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useCityStore } from '../store/cityStore';
import { cornersOf } from '../utils/editStreet';
import { streetName } from '../utils/streets';
import { RoadFindings } from './RoadFindings';
import { ROAD_TYPES } from './roadTypes';

/** The selected street: its name and class, and what can be done to it. */
export function StreetInfo() {
  const {
    roads, selectedRoad, setSelectedRoad, roadProblem, isSplittingRoad, setIsSplittingRoad,
    editRoad, renameRoad, removeRoad
  } = useCityStore(useShallow(s => ({
    roads: s.roads, selectedRoad: s.selectedRoad, setSelectedRoad: s.setSelectedRoad,
    roadProblem: s.roadProblem, isSplittingRoad: s.isSplittingRoad,
    setIsSplittingRoad: s.setIsSplittingRoad, editRoad: s.editRoad, renameRoad: s.renameRoad,
    removeRoad: s.removeRoad
  })));
  const road = roads.find(r => r.id === selectedRoad);
  if (!road) return null;
  const hasBends = cornersOf(road).length > 2;

  return (
    <section aria-label="Street" className="panel custom-scrollbar min-h-0 w-[340px] max-w-full overflow-y-auto">
      <div className="flex items-center gap-2.5 px-4 pb-3 pt-3.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-500/15">
          <Route className="h-4 w-4 text-sky-600 dark:text-sky-400" />
        </span>
        <input
          key={`${road.id}:${road.name}`} aria-label="Street name" defaultValue={streetName(road)} maxLength={60}
          onBlur={e => renameRoad(road.id, e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          className="field min-w-0 flex-1 !px-2 !py-1 font-semibold"
        />
        <button
          type="button" onClick={() => setSelectedRoad(null)} aria-label="Close"
          className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-900/5 hover:text-slate-700 dark:hover:bg-white/5 dark:hover:text-slate-200"
        >
          <X size={16} />
        </button>
      </div>

      <div className="border-t border-slate-900/[0.07] px-4 py-3 dark:border-white/[0.08]">
        <div className="segment" role="group" aria-label="Street type">
          {ROAD_TYPES.map(({ id, label }) => (
            <button
              key={id} type="button" aria-pressed={road.type === id}
              onClick={() => road.type !== id && editRoad(road.id, { type: id })}
              className={`segment-item flex-1 justify-center ${road.type === id ? 'segment-item-active' : ''}`}
            >
              {label}
            </button>
          ))}
        </div>

        <p className="mt-2.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          {isSplittingRoad
            ? 'Click the street where it should be cut in two.'
            : `Drag a blue point to move it, or a white one to add a bend.${hasBends ? ' Double-click a bend to remove it.' : ''}`}
        </p>
        {roadProblem && (
          <p role="alert" className="mt-2 text-xs font-medium text-rose-600 dark:text-rose-400">{roadProblem}</p>
        )}
      </div>

      <RoadFindings roadId={road.id} />

      <div className="flex items-center justify-between border-t border-slate-900/[0.07] px-4 py-2.5 dark:border-white/[0.08]">
        <span className="text-xs tabular-nums text-slate-500 dark:text-slate-400">{road.distance} m</span>
        <span className="flex gap-1">
          <button
            type="button" aria-pressed={isSplittingRoad} onClick={() => setIsSplittingRoad(!isSplittingRoad)}
            className={`btn-ghost !px-2.5 !py-1 !text-xs ${isSplittingRoad ? 'btn-ghost-active' : ''}`}
          >
            <Scissors className="h-3.5 w-3.5" />
            {isSplittingRoad ? 'Cancel split' : 'Split'}
          </button>
          <button
            type="button" onClick={() => removeRoad(road.id)}
            className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-slate-500 transition-colors hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </button>
        </span>
      </div>
    </section>
  );
}
