import { useCallback, useEffect, useState } from 'react';
import { useCityStore } from '../store/cityStore';
import { GROUND_SAMPLE, setHeightfield, setGeneratedSite, setSiteScale } from '../utils/terrain';
import { fetchHeights, levelGround, MeasuredGround, Site, TERRAIN_CREDIT, TERRAIN_NOTE } from '../lib/terrainTiles';
import { DemPatch, fillAround } from '../lib/demGround';
import { demStore } from '../lib/demStore';
import { SiteScale } from '../utils/siteScale';

/** Where a project is and how much ground it needs. */
export interface ProjectSite extends Site { scale: SiteScale }

/**
 * Put the viewer on the ground that is really at the project's location.
 *
 * It used to need a server, and even then only a button fetched it, so most
 * projects stood on one generated landscape wherever they were. Now opening a
 * project fetches its own. When that fails the generated ground stands in, and
 * it follows the location too, so two sites are never the same hills.
 *
 * An elevation file given to the project comes first, with the free data only
 * around it.
 *
 * `settled` turns true once the first attempt has ended, either way: the viewer
 * waits for it rather than building the city on one ground and then another.
 */
export function useTerrainLoader(site: ProjectSite | null, projectId: string | undefined) {
  const setTerrainStatus = useCityStore(s => s.setTerrainStatus);
  const status = useCityStore(s => s.terrain);
  const [settled, setSettled] = useState<ProjectSite | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Trying again, or changing the file, keeps the ground there is until the
  // next is ready: taking it away first rebuilt the whole city twice more.
  useEffect(() => {
    if (!site) return;
    setSiteScale(site.scale);
    setGeneratedSite(site);
    return () => {
      // The next project must not stand on this one's hills, even briefly.
      setHeightfield(null);
      setSiteScale('district');
    };
  }, [site, projectId]);

  useEffect(() => {
    if (!site) return;
    let current = true;
    setTerrainStatus({ state: 'loading' });

    groundFor(site, projectId)
      .then(({ ground, source, file }) => {
        if (!current) return;
        setHeightfield(ground.field);
        setTerrainStatus({
          state: 'measured', source, file,
          relief: ground.relief, datum: ground.datum, note: ground.note
        });
      })
      .catch(error => {
        if (!current) return;
        setHeightfield(null);
        setTerrainStatus({ state: 'error', message: describe(error) });
      })
      .finally(() => { if (current) setSettled(site); });

    return () => { current = false; };
  }, [site, projectId, attempt, setTerrainStatus]);

  /** Try again, or come back from generated ground. */
  const fetchTerrain = useCallback(() => setAttempt(n => n + 1), []);

  const useSynthetic = useCallback(() => {
    setHeightfield(null);
    setTerrainStatus({ state: 'synthetic' });
  }, [setTerrainStatus]);

  /** Stand the project on a file of the user's. Rejects, changing nothing, if it cannot be used. */
  const uploadTerrain = useCallback(async (file: File) => {
    if (!site || !projectId) throw new Error('Give this project a location first.');
    const patch = await readInBackground(file, site);
    await demStore.put(projectId, patch).catch(() => {
      throw new Error('This browser has no room to keep that ground.');
    });
    setAttempt(n => n + 1);
  }, [site, projectId]);

  const removeUpload = useCallback(async () => {
    if (!projectId) return;
    await demStore.remove(projectId);
    setAttempt(n => n + 1);
  }, [projectId]);

  return { status, settled: !site || settled === site, fetchTerrain, useSynthetic, uploadTerrain, removeUpload };
}

/** Longer than any file the reader accepts should need. */
const READ_LIMIT_MS = 120_000;

function readInBackground(file: File, site: ProjectSite): Promise<DemPatch> {
  const worker = new Worker(new URL('../lib/demWorker.ts', import.meta.url), { type: 'module' });
  let limit = 0;
  return new Promise<DemPatch>((resolve, reject) => {
    limit = window.setTimeout(() => reject(new Error('That file is taking too long to read. Try a smaller one.')), READ_LIMIT_MS);
    worker.onmessage = ({ data }) => (data.patch ? resolve(data.patch) : reject(new Error(data.problem)));
    worker.onerror = worker.onmessageerror = () => reject(new Error('That file could not be read. It may be too large for this computer.'));
    worker.postMessage({ file, name: file.name, site: { lat: site.lat, lng: site.lng }, scale: site.scale });
  }).finally(() => {
    window.clearTimeout(limit);
    worker.terminate();
  });
}

async function groundFor(
  site: Site, projectId: string | undefined
): Promise<{ ground: MeasuredGround; source: string; file?: string }> {
  // Private windows may refuse storage; the free data still works there.
  const patch = projectId ? await demStore.get(projectId).catch(() => undefined) : undefined;
  if (!patch) return { ground: levelGround(await fetchHeights(site), TERRAIN_NOTE(site)), source: TERRAIN_CREDIT };

  const moved = patch.site.lat !== site.lat || patch.site.lng !== site.lng;
  if (moved || (patch.sample ?? 10) !== GROUND_SAMPLE) {
    const note = `The project has ${moved ? 'moved' : 'changed size'} since ${patch.name} was added, so that file is not used. Upload it again for this site. ${TERRAIN_NOTE(site)}`;
    return { ground: levelGround(await fetchHeights(site), note), source: TERRAIN_CREDIT, file: patch.name };
  }

  const whole = patch.cover > 0.995;
  const around = whole ? null : await fetchHeights(site).catch(() => null);
  const spacing = patch.spacing < GROUND_SAMPLE ? `averaged to the ${GROUND_SAMPLE} m the ground is drawn at` : 'blended between';
  const note = `The file has a height every ${patch.spacing < 1 ? patch.spacing.toFixed(2) : Math.round(patch.spacing)} m, ${spacing}. ` +
    (whole ? 'It covers all the ground shown.'
      : `It covers ${Math.max(1, Math.round(patch.cover * 100))}% of the ground shown; the rest is ${around ? `${TERRAIN_CREDIT}, moved to match` : 'level, because the elevation service could not be reached'}.`);
  return {
    ground: levelGround(fillAround(patch, around), note),
    source: whole || !around ? patch.name : `${patch.name}, ${TERRAIN_CREDIT}`, file: patch.name
  };
}

function describe(error: unknown): string {
  // What `fetch` throws when it cannot reach the host at all.
  if (error instanceof TypeError) return 'The elevation service could not be reached';
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'The elevation service took too long';
  const text = error instanceof Error ? error.message : String(error);
  return text.charAt(0).toUpperCase() + text.slice(1);
}
