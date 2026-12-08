import { Heightfield, setHeightfield } from '../utils/terrain';

/**
 * Fetching measured terrain from the backend.
 *
 * The contract is deliberately "ship data, not answers": the server sends a
 * heightfield once and the viewer samples it locally forever after. Anything
 * else is impossible — `elevationAt` is called synchronously tens of thousands
 * of times to build a single frame's geometry.
 */

export interface TerrainMeta {
  center_lat: number;
  center_lng: number;
  extent_m: number;
  size: number;
  spacing_m: number;
  min_elevation: number;
  max_elevation: number;
  mean_elevation: number;
  source: string;
  zoom: number;
  /** Plain-language statement of whether the detail is measured or interpolated. */
  note: string;
}

/*
  Backend location.

  Read from the environment when one is provided, but with a working default —
  never a hard requirement. A missing VITE_ variable took the whole deployed app
  down once before; terrain is optional, so its absence must degrade to
  synthetic ground rather than to a blank screen.
*/
export const DEFAULT_API_BASE =
  (import.meta.env?.VITE_API_BASE as string | undefined) ??
  'http://localhost:8000/api/v1';

export class TerrainUnavailable extends Error {}

/**
 * Load the heightfield for a scenario and install it.
 *
 * Returns the metadata so a caller can report the source and its resolution.
 * Throws `TerrainUnavailable` when the scenario has no terrain yet — a normal
 * state, not a failure: it means ingest has not run.
 */
export async function loadTerrain(
  scenarioId: string,
  apiBase = DEFAULT_API_BASE
): Promise<TerrainMeta> {
  const metaResponse = await fetch(`${apiBase}/scenarios/${scenarioId}/terrain/meta`);
  if (metaResponse.status === 404) {
    throw new TerrainUnavailable('no terrain ingested for this scenario');
  }
  if (!metaResponse.ok) {
    throw new Error(`terrain metadata: HTTP ${metaResponse.status}`);
  }

  const meta = (await metaResponse.json()) as TerrainMeta;

  const gridResponse = await fetch(
    `${apiBase}/scenarios/${scenarioId}/terrain/heightfield`
  );
  if (!gridResponse.ok) {
    throw new Error(`terrain heightfield: HTTP ${gridResponse.status}`);
  }

  const buffer = await gridResponse.arrayBuffer();
  setHeightfield(toHeightfield(meta, buffer));
  return meta;
}

/**
 * Turn the raw response into a sampler, checking it is the size it claims.
 *
 * A truncated download would otherwise read past the end of the array and
 * silently produce zeros — a flat district with no error anywhere.
 */
export function toHeightfield(meta: TerrainMeta, buffer: ArrayBuffer): Heightfield {
  const expected = meta.size * meta.size * Float32Array.BYTES_PER_ELEMENT;
  if (buffer.byteLength !== expected) {
    throw new Error(
      `heightfield is ${buffer.byteLength} bytes, expected ${expected} ` +
      `for a ${meta.size}x${meta.size} grid`
    );
  }

  /*
    The server writes little-endian explicitly, so this is safe on any client.
    DataView would be correct but is an order of magnitude slower to read, and
    every browser this runs in is little-endian anyway — so read directly and
    keep the check above as the guard that the bytes are what we asked for.
  */
  const heights = new Float32Array(buffer);

  /*
    Bring the ground to the viewer's datum.

    The backend ships height above sea level, which is the right thing to
    store — it is what the tiles mean, and it is what a drainage or flood
    question needs. It is the wrong thing to render: the scene is built around
    y = 0, and Pune sits at 558 m, so loading real terrain lifted the entire
    city a third of a mile into the air. The camera was left underneath the
    ground mesh — invisible, being backface-culled — looking at the buildings
    through half a kilometre of fog, which washed the whole scene white.

    Only the mean is removed, so every relative quantity that matters here —
    relief, gradient, cut and fill — is untouched. Absolute elevation stays in
    the metadata for anything that genuinely needs sea level.
  */
  const datum = meta.mean_elevation;
  for (let i = 0; i < heights.length; i++) heights[i] -= datum;

  return {
    extentM: meta.extent_m,
    size: meta.size,
    spacingM: meta.spacing_m,
    heights
  };
}

/**
 * Register the site, so terrain can be fetched for it.
 *
 * The scenario id is the viewer's own project id, and creating one twice is
 * deliberately not an error — opening a project repeatedly must be harmless.
 */
export async function ensureScenario(
  scenarioId: string,
  site: { lat: number; lng: number; extentM: number },
  name = 'Viewer project',
  apiBase = DEFAULT_API_BASE
): Promise<void> {
  const response = await fetch(`${apiBase}/scenarios`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: scenarioId,
      name,
      center_lat: site.lat,
      center_lng: site.lng,
      extent_m: site.extentM
    })
  });
  if (!response.ok) throw new Error(`scenario: HTTP ${response.status}`);
}

/** Ask the backend to fetch elevation for a scenario. Returns a job id. */
export async function requestTerrainIngest(
  scenarioId: string,
  apiBase = DEFAULT_API_BASE
): Promise<string> {
  const response = await fetch(
    `${apiBase}/scenarios/${scenarioId}/terrain/ingest`,
    { method: 'POST' }
  );
  if (!response.ok) throw new Error(`ingest: HTTP ${response.status}`);
  return (await response.json()).job_id as string;
}

export interface JobState {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  progress: number;
  detail: string;
  result?: Record<string, unknown> | null;
  error?: string | null;
}

export async function pollJob(
  jobId: string,
  apiBase = DEFAULT_API_BASE
): Promise<JobState> {
  const response = await fetch(`${apiBase}/jobs/${jobId}`);
  if (!response.ok) throw new Error(`job: HTTP ${response.status}`);
  return (await response.json()) as JobState;
}
