"""
Terrain endpoints.

Ingest is a job because it makes a handful of network requests and resamples a
few hundred thousand points. Serving is a plain file read, because the client
downloads the grid once and samples it locally forever after.
"""

from __future__ import annotations

import threading

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.routes.scenarios import ScenarioId
from app.core.config import settings
from app.db.relational import SessionLocal, get_session
from app.db.tables import Scenario
from app.services import jobs
from app.services.terrain import heightfield as hf
from app.services.terrain.fetch import fetch_tile

router = APIRouter()

#: Samples along one edge of the delivered grid.
#:
#: 401 gives 6 m spacing over a 1200 m half-extent — finer than the road
#: sampling that consumes it, so a carriageway never sinks into a hilltop
#: between ground samples. 401 rather than 400 so the spacing divides evenly
#: and the centre of the site lands exactly on a sample.
DEFAULT_SIZE = 401
#: The source has a height every 18 m or so; more samples only take memory.
MAX_SIZE = 1025

#: One at a time: joining a big site's tiles takes a few hundred MB.
_building = threading.Lock()


class IngestResponse(BaseModel):
    job_id: str
    status: str


def _require_scenario(session: Session, scenario_id: str) -> Scenario:
    scenario = session.get(Scenario, scenario_id)
    if scenario is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "scenario not found")
    return scenario


@router.post("/{scenario_id}/terrain/ingest", response_model=IngestResponse)
def ingest_terrain(
    scenario_id: ScenarioId,
    size: int = Query(DEFAULT_SIZE, ge=2, le=MAX_SIZE),
    force: bool = False,
    session: Session = Depends(get_session),
):
    """Fetch real elevation for a scenario's site and store it as a heightfield."""
    scenario = _require_scenario(session, scenario_id)

    # Read now: the job runs after this request, and its session, are over.
    site = (scenario.center_lat, scenario.center_lng, scenario.extent_m)

    payload = {
        "scenario": scenario_id,
        "lat": round(scenario.center_lat, 6),
        "lng": round(scenario.center_lng, 6),
        "extent": scenario.extent_m,
        "size": size,
        "zoom": settings.TERRAIN_ZOOM,
    }

    def run(ctx: jobs.JobContext) -> dict:
        with _building:
            heights, meta = hf.build_heightfield(
                *site, size=size, zoom=settings.TERRAIN_ZOOM, fetch=fetch_tile, progress=ctx.progress
            )

        def still_there() -> bool:
            with SessionLocal() as check:
                return check.get(Scenario, scenario_id) is not None

        hf.save(settings.DATA_DIR, scenario_id, heights, meta, still_wanted=still_there)
        return {
            "min_elevation": meta.min_elevation,
            "max_elevation": meta.max_elevation,
            "mean_elevation": meta.mean_elevation,
            "relief": meta.max_elevation - meta.min_elevation,
            "spacing_m": meta.spacing_m,
            "note": hf.resolution_note(meta.zoom, meta.center_lat, meta.spacing_m),
        }

    job = jobs.submit("terrain.ingest", payload, run, scenario_id, force=force)
    return IngestResponse(job_id=job.id, status=job.status.value)


@router.get("/{scenario_id}/terrain/meta")
def terrain_meta(scenario_id: ScenarioId, session: Session = Depends(get_session)):
    """
    Grid description: where it is, how big, how coarse, and how much relief.

    Fetched before the binary so a client knows how to interpret the bytes —
    and so it can tell the user whether the detail is measured or interpolated.
    """
    _require_scenario(session, scenario_id)
    meta = hf.load_meta(settings.DATA_DIR, scenario_id)
    if meta is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "no terrain ingested for this scenario"
        )

    payload = meta.__dict__ | {
        "note": hf.resolution_note(meta.zoom, meta.center_lat, meta.spacing_m),
    }
    return payload


@router.get("/{scenario_id}/terrain/heightfield")
def terrain_heightfield(scenario_id: ScenarioId, session: Session = Depends(get_session)):
    """
    The grid itself: `size * size` little-endian float32 metres, row-major.

    Rows run north to south and columns west to east, matching the viewer's
    +X east / -Z north convention, so the client can index it without
    transposing.
    """
    _require_scenario(session, scenario_id)
    binary_path, _ = hf.paths_for(settings.DATA_DIR, scenario_id)
    if not binary_path.exists():
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "no terrain ingested for this scenario"
        )
    return FileResponse(
        binary_path,
        media_type="application/octet-stream",
        filename=f"{scenario_id}.f32",
    )
