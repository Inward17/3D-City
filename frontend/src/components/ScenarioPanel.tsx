import { ReactNode, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  AlertTriangle, Check, Copy, Download, Globe, Loader2, RotateCcw, Save, Scale, Trash2, type LucideIcon
} from 'lucide-react';
import { useCityStore } from '../store/cityStore';
import { useProjectStore } from '../store/projectStore';
import { localRepo } from '../lib/localRepo';
import { PlanVersion, projectDetails, StoredCity } from '../lib/planFile';
import { savePlanFile } from '../lib/savePlanFile';
import { importCity, OSM_CREDIT } from '../lib/osm';
import { SITE_SCALES, SiteScale } from '../utils/siteScale';
import { isImprovement, type Change } from '../utils/scenarioCompare';
import type { Comparison } from '../utils/compareWorker';
import { currentGround } from '../utils/terrain';

/**
 * Versions of a plan, what separates one from another, and the ways a whole
 * city comes in or goes out.
 *
 * The plan on screen is kept as it is worked on, so there is nothing to save in
 * the usual sense. What needs a button is keeping one moment of it: planning is
 * comparative, and a variant is only worth drawing next to what it varies.
 */

type Status =
  | { state: 'idle' }
  | { state: 'busy' | 'done' | 'error'; what: string };

/** What was done last, kept here because bringing in a plan of another size loads the page's view afresh. */
let told: { projectId?: string; status: Status } = { status: { state: 'idle' } };

const number = (value: number, unit: string) => {
  if (unit === '%') return `${(value * 100).toFixed(0)}%`;
  if (unit === 'km' || unit === 'h' || unit === 'km/h') return value.toFixed(1);
  if (unit === '/h') return `${Math.round(value).toLocaleString()}/h`;
  if (value >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return Math.round(value).toLocaleString();
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Every sector a city has buildings in, on top of the ones already on show. */
const sectorsFor = (city: StoredCity, active: string[] = []) =>
  [...new Set([...active, ...city.locations.flatMap(l => (l.zone ? [l.zone] : []))])];

export function ScenarioPanel() {
  const navigate = useNavigate();
  const locations = useCityStore(s => s.locations);
  const roads = useCityStore(s => s.roads);
  const crossingStyles = useCityStore(s => s.crossingStyles);
  const gradedRoads = useCityStore(s => s.gradedRoads);
  const projectId = useCityStore(s => s.currentProjectId);
  const weather = useCityStore(s => s.weather);
  const hour = useCityStore(s => Math.floor(s.timeOfDay));
  const trafficRate = useCityStore(s => s.trafficRate);
  const comments = useCityStore(s => s.comments);
  const project = useProjectStore(s => s.projects.find(p => p.id === projectId));
  const replaceCity = useProjectStore(s => s.replaceCity);
  const createProjectWith = useProjectStore(s => s.createProjectWith);

  const [status, setStatus] = useState<Status>(() => (told.projectId === projectId && told.status.state === 'done' ? told.status : { state: 'idle' }));
  const [versions, setVersions] = useState<PlanVersion[]>([]);
  const [name, setName] = useState('');
  const [comparing, setComparing] = useState<string | null>(null);
  /** The one thing waiting for a second press: a version's id, or the import. */
  const [confirming, setConfirming] = useState<string | null>(null);
  /** How much of the town to bring in. */
  const [scale, setScale] = useState<SiteScale>('district');

  useEffect(() => {
    if (projectId) void localRepo.listVersions(projectId).then(setVersions);
  }, [projectId]);

  const baseline = versions.find(v => v.id === comparing);

  /*
    Both plans are measured through the same models the rest of the app uses, so
    the difference reported here cannot disagree with the panels beside it.
    After an edit the last answer stays up until the new one is in.
  */
  const [compared, setCompared] = useState<{ to: PlanVersion; changes: Change[] | null } | null>(null);
  const groundEpoch = useCityStore(s => s.groundEpoch);
  useEffect(() => {
    if (!baseline) return;
    const at = { hour, weather, trafficRate };
    const { city } = baseline;
    const worker = new Worker(new URL('../utils/compareWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Change[]>) =>
      setCompared({ to: baseline, changes: data.filter(change => change.delta !== 0) });
    worker.onerror = () => setCompared({ to: baseline, changes: null });
    worker.postMessage({
      baseline: [city.locations, city.roads, { ...at, crossingStyles: city.crossingStyles, gradedRoads: city.gradedRoads }],
      variant: [locations, roads, { ...at, crossingStyles, gradedRoads }],
      ground: currentGround()
    } satisfies Comparison);
    return () => worker.terminate();
  }, [baseline, locations, roads, hour, weather, trafficRate, crossingStyles, gradedRoads, groundEpoch]);

  if (!projectId || !project) return null;

  const city: StoredCity = { locations, roads, crossingStyles, gradedRoads, comments };

  const run = async (busy: string, work: () => Promise<string>) => {
    setConfirming(null);
    setStatus({ state: 'busy', what: busy });
    try {
      const status: Status = { state: 'done', what: await work() };
      told = { projectId, status };
      setStatus(status);
    } catch (error) {
      setStatus({ state: 'error', what: error instanceof Error ? error.message : 'That did not work.' });
    }
  };

  const keep = async (label: string) => {
    const version = await localRepo.saveVersion(projectId, label, city, project.scale);
    setVersions(list => [...list, version]);
    return version;
  };

  const onSave = () => run('Saving…', async () => {
    const version = await keep(name.trim() || `Version ${versions.length + 1}`);
    setName('');
    return `Saved ${version.name}`;
  });

  const onRestore = (version: PlanVersion) => run('Restoring…', async () => {
    await replaceCity(projectId, version.city, {
      sectors: sectorsFor(version.city, project.sectors), scale: version.scale
    });
    return `Back to ${version.name}`;
  });

  const onDelete = (version: PlanVersion) => run('Deleting…', async () => {
    await localRepo.deleteVersion(projectId, version.id);
    setVersions(list => list.filter(v => v.id !== version.id));
    return `Deleted ${version.name}`;
  });

  const onCopy = () => run('Copying…', async () => {
    const copy = await createProjectWith({ ...projectDetails(project), name: `${project.name} (copy)` }, city);
    void navigate(`/project/${copy}`);
    return 'This is the copy';
  });

  const site = project.center_lat != null && project.center_lng != null
    ? { lat: project.center_lat, lng: project.center_lng } : null;

  const onImport = () => site && run('Asking OpenStreetMap. This can take a minute…', async () => {
    const imported = await importCity(site, scale);
    // What was here is kept first, so the import can be undone.
    await keep('Before map import');
    await replaceCity(
      projectId,
      { locations: imported.locations, roads: imported.roads, crossingStyles: {}, gradedRoads: [] },
      { sectors: sectorsFor({ ...city, locations: imported.locations }, project.sectors), scale }
    );
    return `${imported.roads.length} streets and ${imported.locations.length} of ${imported.found.buildings} buildings`;
  });

  const busy = status.state === 'busy';

  return (
    <section className="panel w-full shrink-0 p-3.5" aria-label="Versions">
      <h3 className="panel-heading mb-2.5">Versions</h3>

      <form className="relative flex gap-1.5" onSubmit={e => { e.preventDefault(); void onSave(); }}>
        <label htmlFor="version-name" className="sr-only">Version name</label>
        <input
          id="version-name" value={name} onChange={e => setName(e.target.value)} maxLength={60}
          placeholder={`Version ${versions.length + 1}`} className="field min-w-0 flex-1 !py-1.5 text-xs"
        />
        <button type="submit" disabled={busy} className="btn-small">
          <Save className="h-3.5 w-3.5" /> Save
        </button>
      </form>

      {status.state !== 'idle' && (
        <p
          role="status"
          className={`mt-2 flex items-start gap-1.5 text-xs leading-relaxed ${
            status.state === 'error' ? 'text-amber-700 dark:text-amber-400'
              : status.state === 'done' ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'}`}
        >
          {status.state === 'busy' ? <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />
            : status.state === 'done' ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
          <span>{status.what}</span>
        </p>
      )}

      {versions.length === 0 ? (
        <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          Save the plan as it stands, change something, then compare the two.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-900/[0.07] dark:divide-white/[0.08]">
          {[...versions].reverse().map(version => (
            <li key={version.id} className="py-2">
              <div className="flex items-center gap-1">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-slate-800 dark:text-slate-100">{version.name}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{when(version.savedAt)}</p>
                </div>
                <RowAction
                  icon={Scale} label={`Compare with ${version.name}`} pressed={comparing === version.id}
                  onClick={() => setComparing(comparing === version.id ? null : version.id)}
                />
                <RowAction
                  icon={RotateCcw} label={`Restore ${version.name}`} disabled={busy}
                  onClick={() => setConfirming(`restore ${version.id}`)}
                />
                <RowAction
                  icon={Trash2} label={`Delete ${version.name}`} disabled={busy}
                  onClick={() => setConfirming(`delete ${version.id}`)}
                />
              </div>

              {confirming === `restore ${version.id}` && (
                <Confirm
                  question="This replaces the plan on screen. Save it first if you want it back."
                  yes="Restore" onYes={() => void onRestore(version)} onNo={() => setConfirming(null)}
                />
              )}
              {confirming === `delete ${version.id}` && (
                <Confirm
                  question="Delete this version? It cannot be brought back."
                  yes="Delete" onYes={() => void onDelete(version)} onNo={() => setConfirming(null)}
                />
              )}

              {comparing === version.id && (
                compared?.to !== version ? (
                  <p role="status" className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">Comparing…</p>
                ) : !compared.changes ? (
                  <p role="alert" className="mt-1.5 text-xs text-rose-700 dark:text-rose-400">The two could not be compared.</p>
                ) : compared.changes.length === 0 ? (
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">The same on every measure.</p>
                ) : (
                  <dl className="mt-1.5 grid gap-0.5" aria-label={`Now, against ${version.name}`}>
                    {compared.changes.map(change => {
                      const better = isImprovement(change);
                      return (
                        <div key={change.key} className="flex items-baseline justify-between gap-2 text-[11px]">
                          <dt className="truncate text-slate-600 dark:text-slate-400">{change.label}</dt>
                          <dd className={`shrink-0 font-medium tabular-nums ${
                            better === null ? 'text-slate-600 dark:text-slate-300'
                              : better ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}
                          >
                            {change.delta > 0 ? '+' : '−'}{number(Math.abs(change.delta), change.unit)}
                            {change.unit && !['%', '/h'].includes(change.unit) ? ` ${change.unit}` : ''}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                )
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-2.5 grid grid-cols-2 gap-1.5 border-t border-slate-900/[0.07] pt-3 dark:border-white/[0.08]">
        <button type="button" className="btn-small" disabled={busy} onClick={() => void onCopy()}>
          <Copy className="h-3.5 w-3.5" /> Duplicate
        </button>
        <button type="button" className="btn-small" onClick={() => savePlanFile(project, city)}>
          <Download className="h-3.5 w-3.5" /> Export file
        </button>
        <button
          type="button" className="btn-small col-span-2" disabled={busy || !site}
          onClick={() => setConfirming('import')}
        >
          <Globe className="h-3.5 w-3.5" /> Import the real streets here
        </button>
      </div>
      {confirming === 'import' && (
        <Confirm
          question="Brings in the streets and largest buildings from OpenStreetMap, in place of this plan. This plan is saved as a version first."
          yes="Import" onYes={() => void onImport()} onNo={() => setConfirming(null)}
        >
          <label className="mt-2 flex items-center justify-between gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
            Area
            <select value={scale} onChange={e => setScale(e.target.value as SiteScale)} className="field min-w-0 !px-2 !py-1 text-xs">
              {(Object.keys(SITE_SCALES) as SiteScale[]).map(id => (
                <option key={id} value={id}>{SITE_SCALES[id].label}, {SITE_SCALES[id].half / 500} km across</option>
              ))}
            </select>
          </label>
          {scale === 'ward' && (
            <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
              Thousands of buildings: opening it and each street edit take a few seconds, and it needs a good graphics card.
            </p>
          )}
        </Confirm>
      )}
      {roads.some(r => r.id.startsWith('osm-')) && (
        <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">Streets and buildings {OSM_CREDIT}</p>
      )}
    </section>
  );
}

function RowAction({ icon: Icon, label, onClick, disabled, pressed }: {
  icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean; pressed?: boolean;
}) {
  return (
    <button
      type="button" onClick={onClick} disabled={disabled} aria-label={label} aria-pressed={pressed} title={label}
      className={`icon-btn ${pressed ? 'icon-btn-active' : ''}`}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
}

function Confirm({ question, yes, onYes, onNo, children }: {
  question: string; yes: string; onYes: () => void; onNo: () => void; children?: ReactNode;
}) {
  return (
    <div role="alertdialog" aria-label={question} className="mt-2 rounded-md bg-slate-900/[0.05] p-2.5 dark:bg-white/[0.06]">
      <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">{question}</p>
      {children}
      <div className="mt-2 flex gap-1.5">
        <button type="button" onClick={onYes} autoFocus className="btn-small btn-small-strong">{yes}</button>
        <button type="button" onClick={onNo} className="btn-small">Cancel</button>
      </div>
    </div>
  );
}
