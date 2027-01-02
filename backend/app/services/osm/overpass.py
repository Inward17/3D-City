"""
Fetching from OpenStreetMap, via Overpass.

Kept to one small module so the conversion in `convert.py` can be tested with
no network at all — which is where the mistakes actually live, and which would
otherwise mean tests that fail because a public API was busy.
"""

from __future__ import annotations

import math
import threading
import time

import httpx

from app.core.config import settings


#: Answers kept by area, so that asking again for more or fewer buildings does
#: not ask the public server again. One question at a time, for the same reason.
_KEEP_SECONDS = 3600
_KEEP_AREAS = 4
_kept: dict[tuple[float, float, float], tuple[float, list[dict]]] = {}
_asking = threading.Lock()


class OverpassError(RuntimeError):
    pass


def build_query(
    center_lat: float, center_lng: float, extent_m: float, timeout: int = 60
) -> str:
    """
    Everything worth importing inside the site's bounding box.

    `way` only: relations describe multipolygon buildings with holes, which the
    viewer's single-footprint model cannot represent, and nodes carry no
    outline to take a size from. `out body; >; out skel qt;` is the standard
    incantation for "the ways, and then the nodes they need" — without the
    recursion the ways come back as bare id lists with no geometry.
    """
    # Latitude degrees are near enough constant; longitude ones shrink towards
    # the poles, so the box is widened by 1/cos(lat) to stay square on the
    # ground. Without it a site at high latitude imports a tall thin strip.
    lat_span = extent_m / 111_320.0
    lng_span = lat_span / max(0.05, math.cos(math.radians(center_lat)))

    south = center_lat - lat_span
    north = center_lat + lat_span
    west = center_lng - lng_span
    east = center_lng + lng_span

    # A site on the date line is a strip at each edge of the map.
    if west < -180:
        spans = [(west + 360, 180), (-180, east)]
    elif east > 180:
        spans = [(west, 180), (-180, east - 360)]
    else:
        spans = [(west, east)]
    ways = "\n".join(
        f'  way["{tag}"]({south:.6f},{w:.6f},{north:.6f},{e:.6f});'
        for w, e in spans for tag in ("building", "highway")
    )

    return f"""
[out:json][timeout:{timeout}];
(
{ways}
);
out body;
>;
out skel qt;
""".strip()


def fetch(
    center_lat: float, center_lng: float, extent_m: float, fresh: bool = False
) -> list[dict]:
    """What the map has for a site, asked for at most once an hour unless `fresh`."""
    area = (round(center_lat, 6), round(center_lng, 6), extent_m)


    def known() -> list[dict] | None:
        kept = None if fresh else _kept.get(area)
        return kept[1] if kept and time.monotonic() - kept[0] <= _KEEP_SECONDS else None

    # Looked up first without waiting for whoever is asking about somewhere else,
    # and again once it is our turn: they may have been asking about this.
    if (elements := known()) is not None:
        return elements
    with _asking:
        if (elements := known()) is None:
            elements = _ask(center_lat, center_lng, extent_m)
            _kept.pop(area, None)
            _kept[area] = (time.monotonic(), elements)
            while len(_kept) > _KEEP_AREAS:
                del _kept[next(iter(_kept))]
        return elements


def _ask(center_lat: float, center_lng: float, extent_m: float) -> list[dict]:
    """
    Run the query and return the raw elements.

    Errors are raised rather than swallowed into an empty city: importing
    nothing looks exactly like importing a genuinely empty site, and the two
    need to be distinguishable.
    """
    query = build_query(center_lat, center_lng, extent_m)

    try:
        response = httpx.post(
            settings.OVERPASS_URL,
            # Form-encoded under `data`, which is what the API documents. A raw
            # body is refused with a 406 that says nothing about why.
            data={"data": query},
            # Overpass asks that clients identify themselves, and turns away
            # some that do not. It is a volunteer-run shared service.
            headers={"User-Agent": settings.OVERPASS_USER_AGENT},
            timeout=settings.OVERPASS_TIMEOUT,
        )
    except httpx.HTTPError as exc:
        raise OverpassError(f"overpass request failed: {exc}") from exc

    if response.status_code == 429:
        raise OverpassError(
            "overpass is rate limiting this address; wait a minute and retry"
        )
    if response.status_code != 200:
        raise OverpassError(f"overpass returned HTTP {response.status_code}")

    try:
        payload = response.json()
    except ValueError as exc:
        raise OverpassError("overpass returned a body that was not JSON") from exc

    return payload.get("elements", [])
