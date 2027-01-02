"""
The planning assistant's endpoints.

Two of them: one that says whether the assistant is set up, which costs
nothing, and one that runs a single turn of the conversation. The browser
drives the loop - it calls the turn endpoint, runs any tools Claude asked for
against the open plan, and calls again with the results.
"""

from __future__ import annotations

import asyncio
import time
from collections import deque
from typing import Any, Literal, Union

import anthropic
from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field, model_validator

from app.core.config import settings
from app.services import assistant

router = APIRouter()

#: When the turns of the last day began.
_started: deque[float] = deque()

# Requests from this machine. Where the service is bound more widely, anyone on
# the network could otherwise run turns on the configured key.
_LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def _require_local(request: Request) -> None:
    if settings.ASSISTANT_ALLOW_REMOTE:
        return
    host = request.client.host if request.client else None
    if host not in _LOOPBACK:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "The assistant only answers requests from this machine. Set "
            "ASSISTANT_ALLOW_REMOTE=true to allow others.",
        )


class Message(BaseModel):
    role: Literal["user", "assistant"]
    # A string, or content blocks echoed back exactly as the API returned them.
    content: Union[str, list[dict[str, Any]]]

    @model_validator(mode="after")
    def _only_what_the_viewer_sends(self) -> "Message":
        """Words and tool results. Anything else, a picture or a web address to
        read, is somebody spending the key on work of their own."""
        for block in [] if isinstance(self.content, str) else self.content:
            kind = block.get("type")
            if not isinstance(kind, str) or (self.role == "user" and not (
                (kind == "text" and isinstance(block.get("text"), str))
                or (kind == "tool_result" and isinstance(block.get("content"), str))
            )):
                raise ValueError("a message may hold only text and tool results")
        return self


class TurnRequest(BaseModel):
    messages: list[Message] = Field(min_length=1, max_length=assistant.MAX_MESSAGES)


class StatusResponse(BaseModel):
    configured: bool
    model: str


@router.get("/status", response_model=StatusResponse)
def get_status(request: Request) -> StatusResponse:
    _require_local(request)
    return StatusResponse(configured=assistant.is_configured(), model=settings.ASSISTANT_MODEL)


@router.post("/messages")
async def post_turn(body: TurnRequest, request: Request) -> dict:
    _require_local(request)

    if len(await request.body()) > assistant.MAX_REQUEST_BYTES:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            "This conversation is too long to continue. Start a new one.",
        )
    if body.messages[0].role != "user":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "A conversation starts with the person.")

    _count_turn()
    messages = [m.model_dump() for m in body.messages]

    # Most specific first, so a retryable failure is never reported as a
    # permanent one or the other way round.
    try:
        # Cancelled when the time is up, so nothing carries on, or costs, unseen.
        async with asyncio.timeout(assistant.TURN_SECONDS):
            return await _while_wanted(request, messages)
    except TimeoutError as exc:
        raise HTTPException(
            status.HTTP_504_GATEWAY_TIMEOUT,
            "The assistant took too long to answer. Ask again more narrowly.",
        ) from exc
    except assistant.AssistantNotConfigured as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from exc
    except anthropic.AuthenticationError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "The Claude API rejected the key. Check ANTHROPIC_API_KEY in backend/.env.",
        ) from exc
    except anthropic.PermissionDeniedError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            f"The key cannot use {settings.ASSISTANT_MODEL}.",
        ) from exc
    except anthropic.RateLimitError as exc:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Rate limited by the Claude API. Wait a moment and try again.",
        ) from exc
    except anthropic.BadRequestError as exc:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"The Claude API refused the request: {exc.message}",
        ) from exc
    except anthropic.APIStatusError as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            f"The Claude API returned an error ({exc.status_code}). Try again shortly.",
        ) from exc
    except anthropic.APIConnectionError as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "Could not reach the Claude API. Check the network connection.",
        ) from exc


async def _while_wanted(request: Request, messages: list[dict]) -> dict:
    """Claude's turn, given up as soon as nobody is waiting for it: it is paid for."""
    turn = asyncio.create_task(assistant.respond(messages))
    try:
        while not (await asyncio.wait({turn}, timeout=1))[0]:
            if await request.is_disconnected():
                # Nobody hears this; it only ends the request.
                raise HTTPException(status.HTTP_408_REQUEST_TIMEOUT, "The browser stopped waiting.")
        return turn.result()
    finally:
        turn.cancel()


def _count_turn() -> None:
    now = time.monotonic()
    while _started and now - _started[0] > 86_400:
        _started.popleft()
    if len(_started) >= assistant.MAX_TURNS_PER_DAY:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "The assistant has been asked as much as it may be in one day. Try again tomorrow.",
        )
    if sum(now - at <= 60 for at in _started) >= assistant.MAX_TURNS_PER_MINUTE:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "The assistant has been asked too much in the last minute. Wait a little.",
        )
    _started.append(now)
