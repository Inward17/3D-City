import { useState, useMemo } from 'react';
import {
  GitBranch, Save, Loader2, AlertTriangle, Check, Globe, Scale
} from 'lucide-react';
import { useCityStore } from '../store/cityStore';
import {
  forkScenario, saveCity, getScenario, importFromOsm, isStoredCity, Scenario
} from '../lib/scenarioApi';
import { pollJob } from '../lib/terrainApi';
import { summarise, compareScenarios, isImprovement, Change } from '../utils/scenarioCompare';

/**
 * Plans, and what separates one from another.
 *
 * Two things the app could not do. A city lived in localStorage, so it
 * belonged to one browser profile and vanished with the cache; and a variant
 * could only exist by overwriting the thing it was a variant of. Planning is
 * comparative, so that second one was not a missing convenience — it was the
 * reason the app could not be used for the job it describes.
 */

type Status =
  | { state: 'idle' }
  | { state: 'busy'; what: string }
  | { state: 'done'; what: string }
  | { state: 'error'; message: string };

const number = (value: number, unit: string) => {
  if (unit === '%') return `${(value * 100).toFixed(0)}%`;
  if (unit === 'km' || unit === 'h' || unit === 'km/h') return value.toFixed(1);
  if (value >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return Math.round(value).toLocaleString();
};

export function ScenarioPanel() {
  const locations = useCityStore(s => s.locations);
  const roads = useCityStore(s => s.roads);
  const crossingStyles = useCityStore(s => s.crossingStyles);
  const gradedRoads = useCityStore(s => s.gradedRoads);
  const projectId = useCityStore(s => s.currentProjectId);
  const weather = useCityStore(s => s.weather);
  const timeOfDay = useCityStore(s => s.timeOfDay);

  const [status, setStatus] = useState<Status>({ state: 'idle' });
  const [baseline, setBaseline] = useState<Scenario | null>(null);

  const options = useMemo(
    () => ({
      hour: Math.floor(timeOfDay),
      weather,
      crossingStyles,
      gradedRoads
    }),
    [timeOfDay, weather, crossingStyles, gradedRoads]
  );

  /*
    The comparison. Both plans are measured through the same models the rest of
    the app uses — the assignment for travel, the zoning code for development —
    so the difference reported here cannot disagree with what the panels beside
    it say.
  */
  const changes = useMemo<Change[]>(() => {
    if (!baseline || !isStoredCity(baseline.city)) return [];
    return compareScenarios(
      summarise(baseline.city.locations, baseline.city.roads, {
        ...options,
        crossingStyles: baseline.city.crossingStyles ?? {},
        gradedRoads: baseline.city.gradedRoads ?? []
      }),
      summarise(locations, roads, options)
    ).filter(change => change.delta !== 0);
  }, [baseline, locations, roads, options]);

  const currentCity = () => ({ locations, roads, crossingStyles, gradedRoads });

  const run = async (what: string, work: () => Promise<void>) => {
    setStatus({ state: 'busy', what });
    try {
      await work();
      setStatus({ state: 'done', what });
    } catch (error) {
      setStatus({
        state: 'error',
        message: error instanceof Error ? error.message : 'failed'
      });
    }
  };

  const onSave = () =>
    projectId && run('Saved', async () => { await saveCity(projectId, currentCity()); });

  const onFork = () =>
    projectId &&
    run('Forked', async () => {
      // Store what is on screen first: forking a stale copy would branch from
      // a plan nobody has been looking at.
      await saveCity(projectId, currentCity());
      const fork = await forkScenario(projectId, `${projectId} variant`);
      setBaseline(await getScenario(fork.parent_id ?? projectId));
    });

  const onCompare = () =>
    projectId &&
    run('Loaded baseline', async () => {
      const scenario = await getScenario(projectId);
      // Compare against what this plan was forked from where there is one, and
      // against its own last saved state otherwise.
      setBaseline(
        scenario.parent_id ? await getScenario(scenario.parent_id) : scenario
      );
    });

  const onImport = () =>
    projectId &&
    run('Imported', async () => {
      const { job_id } = await importFromOsm(projectId);

      // Overpass is a shared public service and a dense site takes the better
      // part of a minute, so this polls rather than blocking on the request.
      for (let attempt = 0; attempt < 90; attempt++) {
        const job = await pollJob(job_id);
        if (job.status === 'succeeded') return;
        if (job.status === 'failed') throw new Error(job.error ?? 'import failed');
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      throw new Error('import is taking longer than expected');
    });

  const busy = status.state === 'busy';

  return (
    <div className="panel w-[290px] p-3.5">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="panel-heading flex items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5" />
          Scenario
        </h3>
        {status.state === 'done' && (
          <span className="flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
            <Check className="h-3 w-3" /> {status.what}
          </span>
        )}
      </div>

      {!projectId && (
        <p className="mb-2.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          Open a project to save it, fork it, or compare it against another
          version.
        </p>
      )}

      {status.state === 'error' && (
        <p className="mb-2.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          <span>{status.message}</span>
        </p>
      )}

      <div className="grid grid-cols-2 gap-1.5">
        <Action onClick={onSave} disabled={!projectId || busy} icon={<Save className="h-3 w-3" />}>
          Save
        </Action>
        <Action onClick={onFork} disabled={!projectId || busy} icon={<GitBranch className="h-3 w-3" />}>
          Fork
        </Action>
        <Action onClick={onCompare} disabled={!projectId || busy} icon={<Scale className="h-3 w-3" />}>
          Compare
        </Action>
        <Action onClick={onImport} disabled={!projectId || busy} icon={<Globe className="h-3 w-3" />}>
          Import OSM
        </Action>
      </div>

      {busy && (
        <p className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
          <Loader2 className="h-3 w-3 animate-spin" /> Working…
        </p>
      )}

      {baseline && changes.length > 0 && (
        <div className="mt-2.5 border-t border-slate-900/[0.06] pt-2 dark:border-white/[0.06]">
          <p className="mb-1.5 text-[10px] text-slate-500 dark:text-slate-400">
            Against <span className="font-medium">{baseline.name}</span>
          </p>

          <ul className="space-y-0.5">
            {changes.slice(0, 6).map(change => {
              const better = isImprovement(change);
              return (
                <li
                  key={change.key}
                  className="flex items-baseline justify-between gap-2 text-[10px]"
                >
                  <span className="truncate text-slate-600 dark:text-slate-400">
                    {change.label}
                  </span>
                  <span
                    className={`shrink-0 font-medium tabular-nums ${
                      better === null
                        ? 'text-slate-500 dark:text-slate-400'
                        : better
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {change.delta > 0 ? '+' : '−'}
                    {number(Math.abs(change.delta), change.unit)}
                    {change.unit && change.unit !== '%' ? ` ${change.unit}` : ''}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {baseline && changes.length === 0 && (
        <p className="mt-2 text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
          Identical to {baseline.name} on every measure.
        </p>
      )}
    </div>
  );
}

function Action({
  onClick, disabled, icon, children
}: {
  onClick: () => void;
  disabled: boolean;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex items-center justify-center gap-1.5 rounded-md bg-slate-900/[0.05]
                 px-2 py-1.5 text-[11px] font-medium text-slate-700 transition-colors
                 hover:bg-slate-900/10 disabled:cursor-not-allowed disabled:opacity-40
                 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/10"
    >
      {icon}
      {children}
    </button>
  );
}
