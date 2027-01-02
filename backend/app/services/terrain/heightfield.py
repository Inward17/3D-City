"""
Turn tiles into the heightfield the viewer samples.

The frontend calls `elevationAt(x, z)` synchronously tens of thousands of times
per frame's worth of geometry — once per ground vertex, per road sample, per
tree, per raycast step. It can never become a network call. So the server ships
*data* and the client keeps sampling locally: one download, then the same pure
function it has always had.

The grid is in the viewer's own coordinates — metres east and metres south of
the site centre — so nothing downstream needs to know about map projections.
"""

from __future__ import annotations

import json
import math
import os
import tempfile
import threading
from dataclasses import dataclass, asdict
from pathlib import Path

import numpy as np

from app.services.terrain.tiles import (
    TileRef, decode_terrarium, lonlat_to_pixel, metres_per_pixel, mosaic,
    sample_bilinear, tiles_covering, TILE_PIXELS,
)

#: Metres per degree of latitude. Good to a few parts per thousand, which over
#: a site a couple of kilometres across is far below the DEM's own error.
METRES_PER_DEGREE_LAT = 111_320.0


@dataclass(frozen=True)
class HeightfieldMeta:
    """Everything the client needs to sample the grid it just downloaded."""

    center_lat: float
    center_lng: float
    #: Half-width of the covered square, in metres.
    extent_m: float
    #: Samples along one edge.
    size: int
    #: Metres between samples.
    spacing_m: float
    min_elevation: float
    max_elevation: float
    mean_elevation: float
    source: str
    zoom: int


def local_to_lonlat(
    x: float, z: float, center_lat: float, center_lng: float
) -> tuple[float, float]:
    """
    Viewer metres to longitude and latitude.

    Scene convention, matching the frontend: +X is east, **-Z is north**. Getting
    that sign wrong mirrors the terrain north-to-south, which is invisible on
    synthetic ground and very obvious on a real place.
    """
    lat = center_lat + (-z) / METRES_PER_DEGREE_LAT
    metres_per_degree_lon = METRES_PER_DEGREE_LAT * math.cos(math.radians(center_lat))
    lon = center_lng + x / metres_per_degree_lon
    return lon, lat


def build_heightfield(
    center_lat: float,
    center_lng: float,
    extent_m: float,
    size: int,
    zoom: int,
    fetch,
    progress=None,
) -> tuple[np.ndarray, HeightfieldMeta]:
    """
    Sample real elevation onto a regular grid in viewer coordinates.

    @param fetch callable taking a TileRef and returning PNG bytes. Injected so
        the geometry can be tested without a network.
    """
    if size < 2:
        raise ValueError("heightfield needs at least 2 samples per edge")

    # Corners of the modelled square, in longitude/latitude.
    corners = [
        local_to_lonlat(sx * extent_m, sz * extent_m, center_lat, center_lng)
        for sx in (-1, 1)
        for sz in (-1, 1)
    ]
    lons = [c[0] for c in corners]
    lats = [c[1] for c in corners]

    tiles, x0, y0 = tiles_covering(min(lons), min(lats), max(lons), max(lats), zoom)

    images: dict[TileRef, np.ndarray] = {}
    for index, tile in enumerate(tiles):
        images[tile] = decode_terrarium(fetch(tile)).astype(np.float32)
        if progress:
            progress((index + 1) / len(tiles), f"tile {index + 1} of {len(tiles)}")

    grid = mosaic(tiles, images, x0, y0)

    # Grid of sample points across the site, then their pixel coordinates in
    # the mosaic. Vectorised because this is 90,000+ points for a normal site.
    axis = np.linspace(-extent_m, extent_m, size)
    xs, zs = np.meshgrid(axis, axis, indexing="xy")

    lat_grid = center_lat + (-zs) / METRES_PER_DEGREE_LAT
    lon_grid = center_lng + xs / (
        METRES_PER_DEGREE_LAT * math.cos(math.radians(center_lat))
    )

    n = TILE_PIXELS * (2 ** zoom)
    px = (lon_grid + 180.0) / 360.0 * n

    clamped = np.clip(lat_grid, -85.05112878, 85.05112878)
    sin_lat = np.sin(np.radians(clamped))
    py = (0.5 - np.log((1 + sin_lat) / (1 - sin_lat)) / (4 * np.pi)) * n

    heights = sample_bilinear(
        grid, px - x0 * TILE_PIXELS, py - y0 * TILE_PIXELS
    ).astype(np.float32)

    meta = HeightfieldMeta(
        center_lat=center_lat,
        center_lng=center_lng,
        extent_m=extent_m,
        size=size,
        spacing_m=(2 * extent_m) / (size - 1),
        min_elevation=float(heights.min()),
        max_elevation=float(heights.max()),
        mean_elevation=float(heights.mean()),
        source="aws-terrarium",
        zoom=zoom,
    )
    return heights, meta


def resolution_note(zoom: int, latitude: float, spacing_m: float) -> str:
    """
    Say plainly whether the grid is carrying real detail or interpolating.

    A 4 m grid over 30 m source data looks precise and is not. Anything built
    on this should be able to state which it is.
    """
    source = metres_per_pixel(zoom, latitude)
    if spacing_m < source:
        return (
            f"grid spacing {spacing_m:.1f} m is finer than the ~{source:.0f} m "
            "source; intermediate values are interpolated, not measured"
        )
    return f"grid spacing {spacing_m:.1f} m at ~{source:.0f} m source resolution"


def paths_for(data_dir: Path, scenario_id: str) -> tuple[Path, Path]:
    directory = Path(data_dir) / "terrain"
    return directory / f"{scenario_id}.f32", directory / f"{scenario_id}.json"


#: One writer at a time, so the grid and its description are of the same ground.
#: ponytail: one lock for every scenario; the writes take milliseconds.
_writing = threading.Lock()


def _replace(path: Path, data: bytes) -> None:
    """Write a file whole or not at all: a reader never meets half of one."""
    handle, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(handle, "wb") as file:
            file.write(data)
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise


def remove(data_dir: Path, scenario_id: str) -> None:
    """Delete a scenario's ground, if it has any."""
    with _writing:
        for path in paths_for(data_dir, scenario_id):
            path.unlink(missing_ok=True)


def save(
    data_dir: Path, scenario_id: str, heights: np.ndarray, meta: HeightfieldMeta,
    still_wanted=lambda: True,
):
    """
    Write the grid as raw little-endian float32 plus JSON metadata.

    Raw rather than an image format because the client reads it straight into a
    Float32Array — no decode step, no precision loss, and the byte order is
    fixed so it does not depend on the machine that wrote it.

    @param still_wanted asked while nothing else can write or remove, so a
        scenario deleted at this moment does not leave its ground behind.
    """
    binary_path, meta_path = paths_for(data_dir, scenario_id)
    with _writing:
        if not still_wanted():
            raise RuntimeError("scenario disappeared while its ground was being read")
        binary_path.parent.mkdir(parents=True, exist_ok=True)
        _replace(binary_path, heights.astype("<f4").tobytes())
        _replace(meta_path, json.dumps(asdict(meta), indent=2).encode())
    return binary_path, meta_path


def load_meta(data_dir: Path, scenario_id: str) -> HeightfieldMeta | None:
    _, meta_path = paths_for(data_dir, scenario_id)
    if not meta_path.exists():
        return None
    return HeightfieldMeta(**json.loads(meta_path.read_text()))
