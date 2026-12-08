"""Job status. Submit-then-poll, so the interactive tier never blocks."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel

from app.services import jobs

router = APIRouter()


class JobOut(BaseModel):
    id: str
    kind: str
    status: str
    progress: float
    detail: str
    result: Optional[dict] = None
    error: Optional[str] = None


@router.get("/{job_id}", response_model=JobOut)
def get_job(job_id: str):
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "job not found")
    return JobOut(
        id=job.id,
        kind=job.kind,
        status=job.status.value,
        progress=job.progress,
        detail=job.detail,
        result=job.result,
        error=job.error,
    )
