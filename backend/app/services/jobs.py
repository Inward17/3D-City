"""
Background work.

The plan called for Celery and Redis. This is deliberately smaller: a thread
pool and a status table. Two extra services is a real operational cost, and
nothing here needs what Celery actually provides — multi-machine fan-out,
retries across restarts, scheduled work. What *is* needed is: don't block the
request, survive being polled, and don't run the same job twice.

The interface is the part that matters. `submit()` returns a job id and
everything else goes through the table, so replacing the executor with Celery
later touches this file and nothing else. Making that swap easy is worth more
than making it now.

Known ceiling: work is lost if the process dies mid-job, and it does not scale
past one machine. Both are fine for a single-node deployment and both are the
signal to move to Celery.
"""

from __future__ import annotations

import hashlib
import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Optional

from fastapi import HTTPException, status as http_status
from sqlalchemy import func, select, update

from app.db.relational import SessionLocal
from app.db.tables import Job, JobStatus

logger = logging.getLogger(__name__)

# Terrain ingest is network-bound and assignment is CPU-bound; a small pool
# suits both without letting a burst of requests saturate the machine.
_executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="job")

# Overpass and the tile server are shared; a longer queue only keeps people
# waiting for work they have given up on.
MAX_WAITING = 20

# Guards the check-then-create in submit(), which is otherwise a race: two
# simultaneous identical requests would both miss the lookup and both enqueue.
_submit_lock = threading.Lock()

JobFn = Callable[["JobContext"], dict]


class TooManyJobs(HTTPException):
    def __init__(self) -> None:
        super().__init__(
            http_status.HTTP_503_SERVICE_UNAVAILABLE,
            "Too much work is waiting already. Try again in a few minutes.",
            headers={"Retry-After": "60"},
        )


def fail_interrupted() -> None:
    """
    Close jobs the last run of the server left unfinished.

    Nothing is working on them any more, and an identical request would be
    handed the dead job for ever instead of starting a new one. Call it once,
    at start-up, before any job is submitted.
    """
    with SessionLocal() as session:
        session.execute(
            update(Job)
            .where(Job.status.in_([JobStatus.queued, JobStatus.running]))
            .values(status=JobStatus.failed, error="The server restarted before this finished.")
        )
        session.commit()


def input_key(payload: dict) -> str:
    """
    Stable hash of a job's inputs.

    Sorted keys so that equal inputs always produce an equal key regardless of
    dict ordering — otherwise deduplication silently stops working.
    """
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode()).hexdigest()[:32]


class JobContext:
    """Handle passed to a running job so it can report progress."""

    def __init__(self, job_id: str):
        self.job_id = job_id

    def progress(self, fraction: float, detail: str = "") -> None:
        with SessionLocal() as session:
            job = session.get(Job, self.job_id)
            if job is None:
                return
            job.progress = max(0.0, min(1.0, fraction))
            if detail:
                job.detail = detail
            session.commit()


def submit(
    kind: str,
    payload: dict,
    fn: JobFn,
    scenario_id: Optional[str] = None,
    force: bool = False,
) -> Job:
    """
    Queue work, or return the existing job for identical inputs.

    @param force re-run even when a matching job already succeeded. Needed when
        the *source* may have changed while the inputs did not.
    """
    key = input_key(payload)

    with _submit_lock:
        with SessionLocal() as session:
            if not force:
                existing = session.scalar(
                    select(Job)
                    .where(Job.kind == kind, Job.key == key)
                    .where(Job.status != JobStatus.failed)
                    .order_by(Job.created_at.desc())
                )
                if existing is not None:
                    return existing

            waiting = session.scalar(
                select(func.count()).select_from(Job)
                .where(Job.status.in_([JobStatus.queued, JobStatus.running]))
            )
            if waiting >= MAX_WAITING:
                raise TooManyJobs()

            job = Job(kind=kind, key=key, scenario_id=scenario_id)
            session.add(job)
            session.commit()
            session.refresh(job)
            job_id = job.id
            detached = job

        _executor.submit(_run, job_id, fn)
        return detached


def _run(job_id: str, fn: JobFn) -> None:
    with SessionLocal() as session:
        job = session.get(Job, job_id)
        if job is None:
            return
        job.status = JobStatus.running
        session.commit()

    try:
        result = fn(JobContext(job_id))
        status, error = JobStatus.succeeded, None
    except Exception as exc:  # noqa: BLE001 - the failure belongs to the caller
        # Logged as well as stored: a job that fails inside a worker thread is
        # otherwise completely silent on the server.
        logger.exception("job %s failed", job_id)
        result, status, error = None, JobStatus.failed, f"{type(exc).__name__}: {exc}"

    with SessionLocal() as session:
        job = session.get(Job, job_id)
        if job is None:
            return
        job.status = status
        job.result = result
        job.error = error
        job.progress = 1.0 if status is JobStatus.succeeded else job.progress
        session.commit()


def get(job_id: str) -> Optional[Job]:
    with SessionLocal() as session:
        return session.get(Job, job_id)


def shutdown(wait: bool = True) -> None:
    """Stop accepting work and optionally drain what is running."""
    _executor.shutdown(wait=wait)


def run_now(fn: JobFn) -> dict[str, Any]:
    """
    Run a job body synchronously.

    For tests and for command-line ingest, where the indirection of polling
    adds nothing.
    """
    return fn(JobContext(job_id="inline"))
