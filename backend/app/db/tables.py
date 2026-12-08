"""
Relational tables.

Kept apart from `app/models/`, which holds the Beanie documents for the Mongo
store. Two ORMs in one package would be a standing invitation to import the
wrong `Project`.
"""

from __future__ import annotations

import enum
import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    JSON, DateTime, Enum, Float, ForeignKey, Index, String, Text
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.relational import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(timezone.utc)


class Scenario(Base):
    """
    One version of a plan.

    Planning is comparative — "this layout against that one, and against doing
    nothing" — and the app previously had no way to express that at all: one
    mutable city and no way to fork it. A scenario is the unit a result is
    attributed to, so every cached model run can be keyed by scenario rather
    than recomputed and lost.

    `parent_id` records what a scenario was forked from, which is what lets the
    UI show a variant next to its baseline.
    """

    __tablename__ = "scenarios"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")

    parent_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("scenarios.id", ondelete="SET NULL"), nullable=True
    )

    # Site location. The viewer works in local metres around this point, so it
    # is the anchor that ties the model to the real world — and the reason a
    # scenario can have real terrain at all.
    center_lat: Mapped[float] = mapped_column(Float)
    center_lng: Mapped[float] = mapped_column(Float)
    # Half-width of the modelled square, metres.
    extent_m: Mapped[float] = mapped_column(Float, default=1200.0)

    # The city itself: buildings, roads, crossing styles. JSON for now because
    # the viewer owns the shape and it is still moving; it becomes PostGIS
    # geometry when the network work lands.
    city: Mapped[dict] = mapped_column(JSON, default=dict)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )

    jobs: Mapped[list["Job"]] = relationship(
        back_populates="scenario", cascade="all, delete-orphan"
    )


class JobStatus(str, enum.Enum):
    queued = "queued"
    running = "running"
    succeeded = "succeeded"
    failed = "failed"


class Job(Base):
    """
    A long-running piece of work and its outcome.

    Terrain ingest, assignment and calibration all take longer than a request
    should. The contract is submit-then-poll, so the interactive tier never
    blocks on the authoritative one.

    `key` is a hash of the inputs. Two identical requests share a job rather
    than doing the work twice, which matters as soon as anything expensive is
    triggered by a UI that re-renders.
    """

    __tablename__ = "jobs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    kind: Mapped[str] = mapped_column(String(50))
    key: Mapped[str] = mapped_column(String(120), index=True)

    scenario_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("scenarios.id", ondelete="CASCADE"), nullable=True
    )

    status: Mapped[JobStatus] = mapped_column(
        Enum(JobStatus), default=JobStatus.queued, index=True
    )
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    detail: Mapped[str] = mapped_column(Text, default="")

    result: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )

    scenario: Mapped[Scenario | None] = relationship(back_populates="jobs")


# Deduplication looks up an existing job by kind and input hash, so index the
# pair rather than either column alone.
Index("ix_jobs_kind_key", Job.kind, Job.key)
