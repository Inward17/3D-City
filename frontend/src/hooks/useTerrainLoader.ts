import { useCallback, useEffect, useState } from 'react';
import { useCityStore } from '../store/cityStore';
import { setHeightfield, setGeneratedSite } from '../utils/terrain';
import { fetchGround, Site, TERRAIN_CREDIT } from '../lib/terrainTiles';

/**
 * Put the viewer on the ground that is really at the project's location.
 *
 * It used to need a server, and even then only a button fetched it, so most
 * projects stood on one generated landscape wherever they were. Now opening a
 * project fetches its own. When that fails the generated ground stands in, and
 * it follows the location too, so two sites are never the same hills.
 *
 * `settled` turns true once the first attempt has ended, either way: the viewer
 * waits for it rather than building the city on one ground and then another.
 */
export function useTerrainLoader(site: Site | null) {
  const setTerrainStatus = useCityStore(s => s.setTerrainStatus);
  const status = useCityStore(s => s.terrain);
  const [settled, setSettled] = useState<Site | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!site) return;
    let current = true;
    setGeneratedSite(site);
    setTerrainStatus({ state: 'loading' });

    fetchGround(site)
      .then(ground => {
        if (!current) return;
        setHeightfield(ground.field);
        setTerrainStatus({
          state: 'measured', source: TERRAIN_CREDIT,
          relief: ground.relief, datum: ground.datum, note: ground.note
        });
      })
      .catch(error => {
        if (!current) return;
        setHeightfield(null);
        setTerrainStatus({ state: 'error', message: describe(error) });
      })
      .finally(() => { if (current) setSettled(site); });

    return () => {
      current = false;
      // The next project must not stand on this one's hills, even briefly.
      setHeightfield(null);
    };
  }, [site, attempt, setTerrainStatus]);

  /** Try again, or come back from generated ground. */
  const fetchTerrain = useCallback(() => setAttempt(n => n + 1), []);

  const useSynthetic = useCallback(() => {
    setHeightfield(null);
    setTerrainStatus({ state: 'synthetic' });
  }, [setTerrainStatus]);

  return { status, settled: !site || settled === site, fetchTerrain, useSynthetic };
}

function describe(error: unknown): string {
  // What `fetch` throws when it cannot reach the host at all.
  if (error instanceof TypeError) return 'The elevation service could not be reached';
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'The elevation service took too long';
  const text = error instanceof Error ? error.message : String(error);
  return text.charAt(0).toUpperCase() + text.slice(1);
}
