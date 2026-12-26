import { streetName } from '../utils/streets';
import { useMemo } from 'react';
import {
  Mountain, Loader2, AlertTriangle, Download, RotateCcw, Waves, Wrench
} from 'lucide-react';
import { TerrainStatus, WaterStatus, useCityStore } from '../store/cityStore';
import { WATER_CREDIT } from '../lib/waterTiles';
import { useRoadNetwork } from '../hooks/useRoadNetwork';
import { steepRoads } from '../utils/roadNetwork';
import { gradingEstimate } from '../utils/roadGrading';
import { MAX_ROAD_GRADE } from '../utils/terrain';

/** Where the rivers and lakes came from, said as plainly as the ground's. */
const WATER_NOTE: Record<WaterStatus, string> = {
  generated: 'The river is generated, like the ground.',
  loading: 'Looking up rivers and lakes…',
  mapped: `Real rivers and lakes: ${WATER_CREDIT}. Depths are assumed.`,
  none: 'No rivers or lakes on the map here.',
  unreachable: 'Rivers and lakes could not be loaded; the map service did not answer.'
};

/** Cubic metres, abbreviated once the figure stops being worth reading exactly. */
const volume = (cubicMetres: number) =>
  cubicMetres >= 10_000
    ? `${(cubicMetres / 1000).toFixed(1)}k m³`
    : `${Math.round(cubicMetres).toLocaleString()} m³`;

/**
 * What ground the model is standing on, and how to change it.
 *
 * Worth surfacing rather than hiding: every number derived from elevation —
 * road gradients, cut and fill, drainage — means something different depending
 * on whether the ground was measured or invented, and the user is the only one
 * who can tell which they need.
 */
export function TerrainPanel({
  status,
  onFetch,
  onUseSynthetic
}: {
  status: TerrainStatus;
  onFetch: () => void;
  onUseSynthetic: () => void;
}) {
  const locations = useCityStore(s => s.locations);
  const roads = useCityStore(s => s.roads);
  const water = useCityStore(s => s.water);
  const gradedRoads = useCityStore(s => s.gradedRoads);
  const setGradedRoads = useCityStore(s => s.setGradedRoads);

  // Shared cache, so this costs nothing the scene was not computing anyway.
  const network = useRoadNetwork(locations, roads);

  /*
    Roads the ground will not allow.

    This is the first thing real elevation actually tells you: a layout drawn
    on generated ground can be quietly impossible on the real hillside, and
    the app would otherwise present an 11% road as if it were fine.
  */
  const tooSteep = useMemo(() => steepRoads(network), [network]);

  const nameOf = (id: string) => streetName(roads.find(r => r.id === id));

  /*
    What regrading these roads would actually involve.

    Costed rather than asserted: the button says how much earth has to move,
    because that is the thing a planner would want to know before agreeing to
    it. A road that needs ten thousand cubic metres moved is a different
    proposition from one that needs two hundred, and "fix it" alone hides that.
  */
  const suggestion = useMemo(() => {
    const steepIds = new Set(tooSteep.map(r => r.roadId));
    let cut = 0;
    let fill = 0;

    for (const entry of network.roads) {
      if (!steepIds.has(entry.road.id)) continue;
      const works = gradingEstimate(entry.path, entry.road.type);
      cut += works.cut;
      fill += works.fill;
    }

    return { roadIds: [...steepIds], cut, fill };
  }, [network, tooSteep]);

  const applyGrading = () => {
    // Union, so fixing a second batch later does not un-grade the first.
    setGradedRoads([...new Set([...gradedRoads, ...suggestion.roadIds])]);
  };

  return (
    <div className="panel w-[290px] p-3.5">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="panel-heading flex items-center gap-1.5">
          <Mountain className="h-3.5 w-3.5" />
          Terrain
        </h3>
        <Badge status={status} />
      </div>

      {status.state === 'measured' && (
        <dl className="mb-2.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
          <dt className="text-slate-500 dark:text-slate-400">Relief</dt>
          <dd className="text-right font-medium tabular-nums text-slate-700 dark:text-slate-200">
            {status.relief.toFixed(0)} m
          </dd>
          <dt className="text-slate-500 dark:text-slate-400">Source</dt>
          <dd className="text-right font-medium text-slate-700 dark:text-slate-200">
            {status.source}
          </dd>
        </dl>
      )}

      {/*
        Say plainly whether the detail is measured or interpolated. A 6 m grid
        over 30 m source data looks precise and is not, and anything built on
        it should be read with that in mind.
      */}
      {status.state === 'measured' && (
        <p className="mb-2.5 text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
          {status.note}
        </p>
      )}

      <p className="mb-2.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
        <Waves className="mt-0.5 h-3 w-3 shrink-0" />
        <span>{WATER_NOTE[water]}</span>
      </p>

      {status.state === 'synthetic' && (
        <p className="mb-2.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          Standing on generated ground. Fetch real elevation for this site to
          make gradients and earthworks refer to somewhere.
        </p>
      )}

      {status.state === 'error' && (
        <p className="mb-2.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          <span>{status.message} — still using generated ground.</span>
        </p>
      )}

      {tooSteep.length > 0 && (
        <div className="mb-2.5 rounded-md bg-red-500/10 p-2">
          <p className="flex items-start gap-1.5 text-[11px] font-medium leading-relaxed text-red-600 dark:text-red-400">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span>
              {tooSteep.length === 1 ? '1 road is' : `${tooSteep.length} roads are`}{' '}
              too steep to build — over {Math.round(MAX_ROAD_GRADE * 100)}%.
            </span>
          </p>

          <ul className="mt-1.5 space-y-0.5">
            {tooSteep.slice(0, 3).map(road => (
              <li
                key={road.roadId}
                className="flex items-baseline justify-between gap-2 text-[10px] text-slate-600 dark:text-slate-400"
              >
                <span className="truncate">
                  {nameOf(road.roadId)}
                </span>
                <span className="shrink-0 font-medium tabular-nums text-red-600 dark:text-red-400">
                  {(road.steepest * 100).toFixed(1)}%
                </span>
              </li>
            ))}
            {tooSteep.length > 3 && (
              <li className="text-[10px] text-slate-500 dark:text-slate-500">
                and {tooSteep.length - 3} more
              </li>
            )}
          </ul>

          <p className="mt-1.5 text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
            Measured at the worst pitch, not the average — a road is limited by
            its steepest section.
          </p>
        </div>
      )}

      {/*
        The fix. Offered as a costed proposal rather than a silent correction:
        regrading is real construction, and the volume is the part a planner
        would argue about.
      */}
      {tooSteep.length > 0 && (
        <div className="mb-2.5 rounded-md border border-sky-500/25 bg-sky-500/[0.07] p-2">
          <p className="flex items-start gap-1.5 text-[11px] font-medium leading-relaxed text-sky-700 dark:text-sky-300">
            <Wrench className="mt-0.5 h-3 w-3 shrink-0" />
            <span>Regrade to {Math.round(MAX_ROAD_GRADE * 100)}%</span>
          </p>

          <p className="mt-1 text-[10px] leading-relaxed text-slate-600 dark:text-slate-400">
            Cuts into the rises and fills the hollows until the surface meets a
            buildable gradient. The route is unchanged — only its levels move.
          </p>

          <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px]">
            <dt className="text-slate-500 dark:text-slate-400">Cut</dt>
            <dd className="text-right font-medium tabular-nums text-slate-700 dark:text-slate-200">
              {volume(suggestion.cut)}
            </dd>
            <dt className="text-slate-500 dark:text-slate-400">Fill</dt>
            <dd className="text-right font-medium tabular-nums text-slate-700 dark:text-slate-200">
              {volume(suggestion.fill)}
            </dd>
          </dl>

          <button
            type="button"
            onClick={applyGrading}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded
                       bg-sky-500 px-2.5 py-1.5 text-[11px] font-medium text-white
                       transition-colors hover:bg-sky-600"
          >
            <Wrench className="h-3 w-3" />
            Fix {suggestion.roadIds.length === 1
              ? 'this road'
              : `these ${suggestion.roadIds.length} roads`}
          </button>
        </div>
      )}

      {/*
        Regrading is stored, survives a reload and changes the model's numbers,
        so it needs a way back that does not depend on the user remembering
        which roads were touched.
      */}
      {gradedRoads.length > 0 && (
        <div className="mb-2.5 flex items-baseline justify-between gap-2 text-[10px]">
          <span className="text-slate-500 dark:text-slate-400">
            {gradedRoads.length} road{gradedRoads.length === 1 ? '' : 's'} regraded
          </span>
          <button
            type="button"
            onClick={() => setGradedRoads([])}
            className="font-medium text-slate-500 underline underline-offset-2
                       transition-colors hover:text-slate-700 dark:hover:text-slate-300"
          >
            restore natural ground
          </button>
        </div>
      )}

      <div className="flex gap-1.5">
        <button
          type="button"
          onClick={onFetch}
          disabled={status.state === 'loading'}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-md
                     bg-sky-500 px-2.5 py-1.5 text-[11px] font-medium text-white
                     transition-colors hover:bg-sky-600 disabled:cursor-not-allowed
                     disabled:bg-slate-300 dark:disabled:bg-slate-700"
        >
          {status.state === 'loading' ? (
            <><Loader2 className="h-3 w-3 animate-spin" /> Fetching…</>
          ) : (
            <><Download className="h-3 w-3" /> Real elevation</>
          )}
        </button>

        {status.state === 'measured' && (
          <button
            type="button"
            onClick={onUseSynthetic}
            title="Return to generated ground"
            className="flex items-center justify-center rounded-md bg-slate-900/[0.05]
                       px-2.5 py-1.5 text-[11px] font-medium text-slate-600
                       transition-colors hover:bg-slate-900/10 dark:bg-white/[0.06]
                       dark:text-slate-300 dark:hover:bg-white/10"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}

function Badge({ status }: { status: TerrainStatus }) {
  const label = {
    synthetic: 'generated',
    loading: 'loading',
    measured: 'measured',
    error: 'unavailable'
  }[status.state];

  const tone =
    status.state === 'measured'
      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
      : status.state === 'error'
        ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
        : 'bg-slate-900/[0.06] text-slate-500 dark:bg-white/[0.08] dark:text-slate-400';

  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${tone}`}>
      {label}
    </span>
  );
}
