"""HTTP access to the tile source, kept apart so the geometry can be tested offline."""

from __future__ import annotations

import httpx

from app.core.config import settings
from app.services.terrain.tiles import TileRef


class TileFetchError(RuntimeError):
    pass


def fetch_tile(tile: TileRef) -> bytes:
    """
    Download one terrain tile.

    Errors are raised rather than swallowed into a blank tile: a silent hole in
    the terrain would show up much later as an inexplicably flat district, and
    be very hard to trace back to a failed request.
    """
    url = settings.TERRAIN_TILE_URL.format(z=tile.z, x=tile.x, y=tile.y)
    try:
        response = httpx.get(url, timeout=settings.TERRAIN_HTTP_TIMEOUT)
    except httpx.HTTPError as exc:
        raise TileFetchError(f"{url}: {exc}") from exc

    if response.status_code != 200:
        raise TileFetchError(f"{url}: HTTP {response.status_code}")
    return response.content
