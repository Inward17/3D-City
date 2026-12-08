import { useCallback, useEffect, useRef } from 'react';
import { useCityStore } from '../store/cityStore';
import { setHeightfield } from '../utils/terrain';
import {
  TerrainUnavailable, ensureScenario, loadTerrain, pollJob, requestTerrainIngest
} from '../lib/terrainApi';

/**
 * Put the viewer on real ground when the backend can supply it.
 *
 * Deliberately best-effort. The app has always worked with no backend at all
 * and must keep doing so: if the service is down, unreachable, or has no
 * terrain for this site yet, the synthetic surface stays and nothing else
 * changes. Real elevation is an upgrade, not a dependency.
 *
 * @param projectId doubles as the backend scenario id, so a project and its
 *   terrain share one identifier and nothing has to store a mapping.
 */
export function useTerrainLoader(
  projectId: string | null,
  site: { lat: number; lng: number; extentM: number } | null
) {
  const setTerrainStatus = useCityStore(s => s.setTerrainStatus);
  const status = useCityStore(s => s.terrain);

  // Guards against a second attempt while one is in flight, and against
  // re-running for a project already loaded — the effect's dependencies change
  // more often than the project does.
  const attempted = useRef<string | null>(null);

  const load = useCallback(
    async (id: string, ingestIfMissing: boolean) => {
      setTerrainStatus({ state: 'loading' });
      try {
        const meta = await loadTerrain(id);
        setTerrainStatus({
          state: 'measured',
          source: meta.source,
          relief: meta.max_elevation - meta.min_elevation,
          note: meta.note
        });
        return;
      } catch (error) {
        if (!(error instanceof TerrainUnavailable) || !ingestIfMissing) {
          setHeightfield(null);
          setTerrainStatus(
            error instanceof TerrainUnavailable
              ? { state: 'synthetic' }
              : { state: 'error', message: describe(error) }
          );
          return;
        }
      }

      // Nothing stored yet: register the site and fetch its elevation. This is
      // the slow path — a handful of tile downloads — so it runs as a job and
      // is polled rather than awaited in one request.
      try {
        if (site) await ensureScenario(id, site);
        const jobId = await requestTerrainIngest(id);

        for (let attempt = 0; attempt < 300; attempt++) {
          const job = await pollJob(jobId);
          if (job.status === 'succeeded') break;
          if (job.status === 'failed') throw new Error(job.error ?? 'ingest failed');
          await new Promise(resolve => setTimeout(resolve, 400));
        }

        const meta = await loadTerrain(id);
        setTerrainStatus({
          state: 'measured',
          source: meta.source,
          relief: meta.max_elevation - meta.min_elevation,
          note: meta.note
        });
      } catch (error) {
        setHeightfield(null);
        setTerrainStatus({ state: 'error', message: describe(error) });
      }
    },
    [setTerrainStatus, site]
  );

  /*
    On open, try to *use* terrain but never to create it. Ingest reaches out to
    a third-party tile service, and doing that unprompted for every project
    opened would be a surprising amount of traffic on someone else's behalf.
    Fetching it is one button away instead.
  */
  useEffect(() => {
    if (!projectId || attempted.current === projectId) return;
    attempted.current = projectId;

    void load(projectId, false);

    return () => {
      // Leaving the project returns the viewer to synthetic ground, so the next
      // one does not briefly stand on the last one's hills.
      setHeightfield(null);
    };
  }, [projectId, load]);

  /** Fetch real elevation for this site, then install it. */
  const fetchTerrain = useCallback(() => {
    if (!projectId) return;
    void load(projectId, true);
  }, [projectId, load]);

  /** Drop back to the synthetic surface. */
  const useSynthetic = useCallback(() => {
    setHeightfield(null);
    setTerrainStatus({ state: 'synthetic' });
  }, [setTerrainStatus]);

  return { status, fetchTerrain, useSynthetic };
}

function describe(error: unknown): string {
  if (error instanceof TypeError) {
    // What `fetch` throws when it cannot reach the host at all.
    return 'backend unreachable';
  }
  return error instanceof Error ? error.message : String(error);
}
