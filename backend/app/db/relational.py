"""
Relational store for scenarios and jobs.

Separate from the Mongo document store, which holds the legacy project
documents. The two do not overlap: anything that needs transactions, foreign
keys or a migration path lives here.

SQLite is the default so the service runs with no infrastructure. The only
SQLite-specific concession is `check_same_thread`, needed because jobs run on a
worker thread (see services/jobs.py); everything else is portable to Postgres
by changing DATABASE_URL alone.
"""

from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.core.config import settings


class Base(DeclarativeBase):
    """Declarative base for every relational table."""


def _engine_kwargs(url: str) -> dict:
    if url.startswith("sqlite"):
        # The job runner touches the database from a worker thread.
        return {"connect_args": {"check_same_thread": False}}
    # Recycle connections so a pooled Postgres connection dropped by the server
    # surfaces as a reconnect rather than as a failed request.
    return {"pool_pre_ping": True}


engine = create_engine(settings.DATABASE_URL, **_engine_kwargs(settings.DATABASE_URL))

SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def init_relational_db() -> None:
    """
    Create the schema if it does not exist.

    `create_all` rather than Alembic, deliberately: the schema is new and has no
    deployments to migrate. Adding a migration tool before there is anything to
    migrate is ceremony. The moment this schema ships anywhere that holds data
    worth keeping, add Alembic and stamp the current revision as the baseline.
    """
    if settings.DATABASE_URL.startswith("sqlite:///"):
        # Make sure the directory for the database file exists.
        raw = settings.DATABASE_URL.replace("sqlite:///", "", 1)
        Path(raw).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)

    # Imported for their side effect of registering with Base.metadata.
    from app.db import tables  # noqa: F401

    Base.metadata.create_all(bind=engine)


def get_session():
    """FastAPI dependency yielding a session that always closes."""
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()
