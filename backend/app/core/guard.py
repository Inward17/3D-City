"""
Two checks made on every request before any route sees it.

Written against ASGI itself because a body has to be counted as it arrives:
by the time a route has it, it is already in memory.
"""

from __future__ import annotations

from urllib.parse import urlsplit

from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

#: The same as nginx allows (frontend/nginx.conf).
MAX_BODY_BYTES = 2_000_000


class RequestGuard:
    """
    Refuse bodies too large to be a plan, and changes asked for by other sites.

    CORS stops another site reading an answer, not sending the request: a page
    anywhere can make a browser here POST, and an import needs no body at all.
    Browsers put the page's own address on such requests; programs send none
    and are let through.
    """

    def __init__(self, app, origins: list[str]):
        self.app = app
        self.origins = set(origins)

    def _from_elsewhere(self, scope, headers: Headers) -> bool:
        origin = headers.get("origin")
        if scope["method"] in {"GET", "HEAD", "OPTIONS"} or origin is None or origin in self.origins:
            return False
        # The page and the API on one host, as behind nginx, whatever the port.
        return urlsplit(origin).hostname != urlsplit(f"//{headers.get('host', '')}").hostname

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        headers = Headers(scope=scope)
        if self._from_elsewhere(scope, headers):
            return await JSONResponse({"detail": "Not from this site."}, 403)(scope, receive, send)

        length = headers.get("content-length", "")
        if length.isdigit() and int(length) > MAX_BODY_BYTES:
            return await JSONResponse({"detail": "That is too large."}, 413)(scope, receive, send)

        read = 0

        async def counted():
            nonlocal read
            message = await receive()
            read += len(message.get("body", b""))
            if read > MAX_BODY_BYTES:
                raise HTTPException(413, "That is too large.")
            return message

        await self.app(scope, counted, send)
