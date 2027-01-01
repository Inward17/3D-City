"""
Scenarios: the unit a plan is compared against.

Forking is the point. Planning is inherently comparative — a proposal only
means something next to a baseline — and until now there was one mutable city
with no way to hold two versions side by side.
"""

from __future__ import annotations

import copy
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, defer

from app.core.config import settings
from app.db.relational import get_session
from app.db.tables import Scenario
from app.services.terrain import heightfield

router = APIRouter()

#: Ids name files on disk, so nothing that means anything in a path.
ID_PATTERN = r"^[A-Za-z0-9_-]+$"
ScenarioId = Annotated[str, Path(min_length=1, max_length=36, pattern=ID_PATTERN)]


class ScenarioCreate(BaseModel):
    # Optional client-supplied id, so a viewer project and its backend scenario
    # can share one identifier instead of needing a mapping table on both
    # sides. Creating the same id twice returns the existing row rather than
    # failing, which makes "open a project" idempotent.
    id: Optional[str] = Field(default=None, min_length=1, max_length=36, pattern=ID_PATTERN)
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=5000)
    # The map projection the elevation tiles use runs out near the poles.
    center_lat: float = Field(ge=-84, le=84)
    center_lng: float = Field(ge=-180, le=180)
    extent_m: float = Field(default=1200.0, gt=0, le=20000)
    city: dict = Field(default_factory=dict)


class ScenarioUpdate(BaseModel):
    # Each may be left out, and none may be null: these defaults are never read.
    name: str = Field(default="", min_length=1, max_length=200)
    description: str = Field(default="", max_length=5000)
    city: dict = Field(default_factory=dict)


class ScenarioSummary(BaseModel):
    id: str
    name: str
    description: str
    parent_id: Optional[str]
    center_lat: float
    center_lng: float
    extent_m: float

    model_config = ConfigDict(from_attributes=True)


class ScenarioOut(ScenarioSummary):
    city: dict


@router.post("", response_model=ScenarioOut, status_code=status.HTTP_201_CREATED)
def create_scenario(payload: ScenarioCreate, session: Session = Depends(get_session)):
    fields = payload.model_dump(exclude_none=True)

    # Idempotent on a supplied id: opening the same project twice must not be
    # an error, and must not silently create a second scenario for it.
    if payload.id:
        existing = session.get(Scenario, payload.id)
        if existing is not None:
            return existing

    scenario = Scenario(**fields)
    session.add(scenario)
    session.commit()
    session.refresh(scenario)
    return scenario


@router.get("", response_model=list[ScenarioSummary])
def list_scenarios(
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    session: Session = Depends(get_session),
):
    """Newest first, without the cities themselves: each can be megabytes."""
    return list(session.scalars(
        select(Scenario).options(defer(Scenario.city))
        .order_by(Scenario.created_at.desc(), Scenario.id).limit(limit).offset(offset)
    ))


@router.get("/{scenario_id}", response_model=ScenarioOut)
def get_scenario(scenario_id: ScenarioId, session: Session = Depends(get_session)):
    scenario = session.get(Scenario, scenario_id)
    if scenario is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "scenario not found")
    return scenario


@router.patch("/{scenario_id}", response_model=ScenarioOut)
def update_scenario(
    scenario_id: ScenarioId, payload: ScenarioUpdate, session: Session = Depends(get_session)
):
    scenario = session.get(Scenario, scenario_id)
    if scenario is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "scenario not found")

    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(scenario, field, value)

    session.commit()
    session.refresh(scenario)
    return scenario


@router.post(
    "/{scenario_id}/fork", response_model=ScenarioOut, status_code=status.HTTP_201_CREATED
)
def fork_scenario(
    scenario_id: ScenarioId,
    name: Optional[str] = Query(default=None, min_length=1, max_length=200),
    session: Session = Depends(get_session),
):
    """
    Copy a scenario so a variant can be explored without losing the baseline.

    The city is deep-copied rather than shared: the whole purpose is to change
    one and keep the other, and a shared reference would quietly defeat that.
    The site itself is inherited, so a variant is always on the same ground and
    the comparison stays honest.
    """
    source = session.get(Scenario, scenario_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "scenario not found")

    fork = Scenario(
        name=name or f"{source.name[:190]} (variant)",
        description=source.description,
        parent_id=source.id,
        center_lat=source.center_lat,
        center_lng=source.center_lng,
        extent_m=source.extent_m,
        city=copy.deepcopy(source.city),
    )
    session.add(fork)
    session.commit()
    session.refresh(fork)
    return fork


@router.delete("/{scenario_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_scenario(scenario_id: ScenarioId, session: Session = Depends(get_session)):
    scenario = session.get(Scenario, scenario_id)
    if scenario is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "scenario not found")
    session.delete(scenario)
    session.commit()
    heightfield.remove(settings.DATA_DIR, scenario_id)
