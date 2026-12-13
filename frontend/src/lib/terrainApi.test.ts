import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  loadTerrain, requestTerrainIngest, ensureScenario, pollJob,
  TerrainUnavailable, TerrainMeta
} from './terrainApi';
import { elevationAt, hasMeasuredTerrain, setHeightfield, terrainEpoch } from '../utils/terrain';

/*
  Talking to the backend.

  The governing requirement is that terrain is an *upgrade*, never a
  dependency: with no backend, an unreachable one, or a site that has not been
  ingested, the viewer must carry on with synthetic ground rather than break.
*/

const meta: TerrainMeta = {
  center_lat: 18.52, center_lng: 73.85, extent_m: 400, size: 3,
  spacing_m: 400, min_elevation: 10, max_elevation: 30, mean_elevation: 20,
  source: 'aws-terrarium', zoom: 13, note: 'grid spacing 400 m'
};

/** Nine samples: a plane rising to the east. */
const grid = Float32Array.from([10, 20, 30, 10, 20, 30, 10, 20, 30]);

function mockFetch(handlers: Record<string, () => Response | Promise<Response>>) {
  // Second parameter is untyped on purpose: the tests only read it back
  // through mock.calls, and naming it here would be an unused binding.
  return vi.fn(async (...args: unknown[]) => {
    const url = args[0] as string;
    for (const [fragment, handler] of Object.entries(handlers)) {
      if (url.includes(fragment)) return handler();
    }
    return new Response(null, { status: 404 });
  });
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200, headers: { 'content-type': 'application/json' }
  });

beforeEach(() => setHeightfield(null));
afterEach(() => {
  setHeightfield(null);
  vi.unstubAllGlobals();
});

describe('loadTerrain', () => {
  it('installs the grid so elevationAt uses it', async () => {
    vi.stubGlobal('fetch', mockFetch({
      '/terrain/meta': () => json(meta),
      '/terrain/heightfield': () => new Response(grid.buffer)
    }));

    const returned = await loadTerrain('scenario-1');

    expect(returned.source).toBe('aws-terrarium');
    expect(hasMeasuredTerrain()).toBe(true);
    // Middle sample of the middle row, which is the mean — so, the datum.
    expect(elevationAt(0, 0)).toBeCloseTo(0, 4);
  });

  it('renders around y = 0 rather than at height above sea level', async () => {
    /*
      What went wrong the first time real ground was loaded. The tiles measure
      from sea level and Pune is 558 m up, so the city was placed a third of a
      mile in the air: the camera ended up under the ground mesh, culled and
      invisible, looking at the buildings through half a kilometre of fog.
      Everything went white.
    */
    const highUp = { ...meta, mean_elevation: 558, min_elevation: 532, max_elevation: 573 };
    vi.stubGlobal('fetch', mockFetch({
      '/terrain/meta': () => json(highUp),
      '/terrain/heightfield': () => new Response(
        Float32Array.from([548, 558, 568, 548, 558, 568, 548, 558, 568]).buffer
      )
    }));

    await loadTerrain('pune');

    expect(Math.abs(elevationAt(0, 0))).toBeLessThan(60);
  });

  it('keeps relief and gradient exactly as measured', async () => {
    // Subtracting a constant must not flatten or tilt anything: only the datum
    // moves. Otherwise the road-gradient warnings would be quietly wrong.
    vi.stubGlobal('fetch', mockFetch({
      '/terrain/meta': () => json({ ...meta, mean_elevation: 20 }),
      '/terrain/heightfield': () => new Response(grid.buffer)
    }));

    await loadTerrain('scenario-1');

    // The source plane rises 20 m across 800 m, east to west.
    expect(elevationAt(400, 0) - elevationAt(-400, 0)).toBeCloseTo(20, 4);
  });

  it('leaves the reported elevations at sea level', async () => {
    // The metadata is what a flood or drainage question needs; only the
    // rendering datum shifts.
    vi.stubGlobal('fetch', mockFetch({
      '/terrain/meta': () => json({ ...meta, mean_elevation: 20 }),
      '/terrain/heightfield': () => new Response(grid.buffer)
    }));

    expect((await loadTerrain('scenario-1')).mean_elevation).toBe(20);
  });

  it('bumps the epoch so cached geometry is rebuilt', async () => {
    /*
      The trap this guards: the ground mesh and the road network are cached
      hard. Without a version change, loading real terrain would alter every
      future call and none of the geometry already built from the old surface.
    */
    const before = terrainEpoch();

    vi.stubGlobal('fetch', mockFetch({
      '/terrain/meta': () => json(meta),
      '/terrain/heightfield': () => new Response(grid.buffer)
    }));
    await loadTerrain('scenario-1');

    expect(terrainEpoch()).toBeGreaterThan(before);
  });

  it('reports a site with no terrain as unavailable, not as an error', async () => {
    // Nothing ingested yet is a normal state — the UI offers to fetch it.
    vi.stubGlobal('fetch', mockFetch({
      '/terrain/meta': () => new Response(null, { status: 404 })
    }));

    await expect(loadTerrain('nothing-here')).rejects.toBeInstanceOf(TerrainUnavailable);
    expect(hasMeasuredTerrain()).toBe(false);
  });

  it('leaves the viewer on synthetic ground when the backend is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('failed to fetch'); }));

    await expect(loadTerrain('scenario-1')).rejects.toThrow();
    expect(hasMeasuredTerrain()).toBe(false);
    // And elevation still works.
    expect(Number.isFinite(elevationAt(100, 100))).toBe(true);
  });

  it('refuses a truncated grid rather than installing zeros', async () => {
    vi.stubGlobal('fetch', mockFetch({
      '/terrain/meta': () => json(meta),
      '/terrain/heightfield': () => new Response(new Float32Array(4).buffer)
    }));

    await expect(loadTerrain('scenario-1')).rejects.toThrow(/expected/);
    expect(hasMeasuredTerrain()).toBe(false);
  });

  it('surfaces a server error', async () => {
    vi.stubGlobal('fetch', mockFetch({
      '/terrain/meta': () => new Response(null, { status: 500 })
    }));
    await expect(loadTerrain('scenario-1')).rejects.toThrow(/500/);
  });
});

describe('ensureScenario', () => {
  it('sends the site and the id the viewer already uses', async () => {
    const fetchMock = mockFetch({ '/scenarios': () => json({ id: 'p1' }) });
    vi.stubGlobal('fetch', fetchMock);

    await ensureScenario('p1', { lat: 51.5, lng: -0.12, extentM: 1200 });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.id).toBe('p1');
    expect(body.center_lat).toBe(51.5);
    expect(body.extent_m).toBe(1200);
  });

  it('throws when the backend rejects it', async () => {
    vi.stubGlobal('fetch', mockFetch({
      '/scenarios': () => new Response(null, { status: 422 })
    }));
    await expect(
      ensureScenario('p1', { lat: 0, lng: 0, extentM: 100 })
    ).rejects.toThrow(/422/);
  });
});

describe('ingest and polling', () => {
  it('returns the job id to poll', async () => {
    vi.stubGlobal('fetch', mockFetch({
      '/terrain/ingest': () => json({ job_id: 'job-7', status: 'queued' })
    }));
    expect(await requestTerrainIngest('s1')).toBe('job-7');
  });

  it('reads job progress', async () => {
    vi.stubGlobal('fetch', mockFetch({
      '/jobs/': () => json({
        id: 'job-7', status: 'running', progress: 0.5, detail: 'tile 2 of 4'
      })
    }));

    const job = await pollJob('job-7');
    expect(job.status).toBe('running');
    expect(job.progress).toBe(0.5);
  });

  it('carries a failure reason back', async () => {
    vi.stubGlobal('fetch', mockFetch({
      '/jobs/': () => json({
        id: 'job-8', status: 'failed', progress: 0, detail: '',
        error: 'TileFetchError: HTTP 503'
      })
    }));

    const job = await pollJob('job-8');
    expect(job.status).toBe('failed');
    expect(job.error).toContain('503');
  });
});
