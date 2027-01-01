"""
Importing a real place.

The change that lets the app plan somewhere that exists. Everything downstream
— gradients, trip generation, assignment, zoning — already works on whatever
locations and roads it is handed, so importing a real street network is mostly
projection and classification.

A job rather than a request: Overpass is a shared public service that can take
the better part of a minute for a dense site, and is rate limited per address.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.routes.scenarios import ScenarioId
from app.db.relational import SessionLocal, get_session
from app.db.tables import Scenario
from app.services import jobs
from app.services.osm import convert as osm_convert
from app.services.osm import overpass

router = APIRouter()


class ImportResponse(BaseModel):
    job_id: str
    status: str


@router.post("/{scenario_id}/osm/import", response_model=ImportResponse)
def import_osm(
    scenario_id: ScenarioId,
    max_buildings: int = Query(120, ge=1, le=2000),
    force: bool = False,
    session: Session = Depends(get_session),
):
    """
    Replace a scenario's city with what OpenStreetMap has for its site.

    Destructive on purpose, and only ever to the scenario named: importing on
    top of hand-drawn work would merge two unrelated cities into one. Fork
    first if the existing layout matters — that is what forking is for.
    """
    scenario = session.get(Scenario, scenario_id)
    if scenario is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "scenario not found")

    payload = {
        "scenario": scenario_id,
        "lat": round(scenario.center_lat, 6),
        "lng": round(scenario.center_lng, 6),
        "extent": scenario.extent_m,
        "max_buildings": max_buildings,
    }

    center_lat = scenario.center_lat
    center_lng = scenario.center_lng
    extent_m = scenario.extent_m
    as_requested = scenario.updated_at

    def run(ctx: jobs.JobContext) -> dict:
        ctx.progress(0.1, "querying OpenStreetMap")
        elements = overpass.fetch(center_lat, center_lng, extent_m, fresh=force)

        ctx.progress(0.6, f"converting {len(elements)} elements")
        city = osm_convert.convert(
            elements,
            center_lat=center_lat,
            center_lng=center_lng,
            extent_m=extent_m,
            max_buildings=max_buildings,
        )

        if not city.locations:
            raise RuntimeError(
                "OpenStreetMap has no mapped buildings for this site"
            )

        ctx.progress(0.9, "storing")
        # Written in its own session: the job runs on a worker thread long
        # after the request's session has been closed.
        with SessionLocal() as write_session:
            stored = write_session.get(Scenario, scenario_id)
            if stored is None:
                raise RuntimeError("scenario disappeared while importing")
            if stored.updated_at != as_requested:
                raise RuntimeError("the plan was changed during the import, so it was left as it is")
            stored.city = {
                "locations": city.locations,
                "roads": city.roads,
                "source": "openstreetmap",
            }
            write_session.commit()

        return city.stats

    job = jobs.submit("osm.import", payload, run, scenario_id, force=force)
    return ImportResponse(job_id=job.id, status=job.status.value)
