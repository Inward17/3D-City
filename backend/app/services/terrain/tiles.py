"""
Real elevation, from public terrain tiles.

Replaces the frontend's synthetic heightfield — three summed sine waves — with
measured ground. Everything downstream of elevation (road gradients, building
platforms, cut and fill, drainage) was therefore measuring a decorative surface;
this is the change that makes those numbers refer to somewhere.

Source: the AWS "terrarium" tile set, PNG tiles on Web Mercator carrying height
in the colour channels. Global, public, no API key. The underlying data is
mostly SRTM (~30 m) with better coverage where national datasets exist.
"""

from __future__ import annotations

import io
import math
from dataclasses import dataclass
from typing import Iterable

import numpy as np

TILE_PIXELS = 256

#: Terrarium encodes height as (R * 256 + G + B / 256) - 32768 metres, which
#: spans -32768..~32768 m at 1/256 m resolution.
TERRARIUM_OFFSET = 32768.0

#: Metres per pixel at zoom 0 on the equator; halves with each zoom level.
EQUATOR_METRES_PER_PIXEL = 156543.03392804097


@dataclass(frozen=True)
class TileRef:
    z: int
    x: int
    y: int


def metres_per_pixel(zoom: int, latitude: float) -> float:
    """Ground resolution of a tile pixel at this zoom and latitude."""
    return EQUATOR_METRES_PER_PIXEL * math.cos(math.radians(latitude)) / (2 ** zoom)


def lonlat_to_pixel(lon: float, lat: float, zoom: int) -> tuple[float, float]:
    """
    Web Mercator pixel coordinates, in pixels from the top-left of the world.

    Fractional on purpose: sampling needs the position *within* a tile, and
    rounding here is what produces a heightfield quantised to whole pixels.
    """
    n = TILE_PIXELS * (2 ** zoom)
    x = (lon + 180.0) / 360.0 * n

    # Clamped just inside the poles, where the Mercator projection diverges.
    lat = max(min(lat, 85.05112878), -85.05112878)
    sin_lat = math.sin(math.radians(lat))
    y = (0.5 - math.log((1 + sin_lat) / (1 - sin_lat)) / (4 * math.pi)) * n

    return x, y


def pixel_to_lonlat(x: float, y: float, zoom: int) -> tuple[float, float]:
    """Inverse of `lonlat_to_pixel`, for checking round trips."""
    n = TILE_PIXELS * (2 ** zoom)
    lon = x / n * 360.0 - 180.0
    lat_rad = math.atan(math.sinh(math.pi * (1 - 2 * y / n)))
    return lon, math.degrees(lat_rad)


#: Most tiles one site may need, about 100 MB once joined together.
MAX_TILES = 400


def tiles_covering(
    min_lon: float, min_lat: float, max_lon: float, max_lat: float, zoom: int
) -> tuple[list[TileRef], int, int]:
    """
    Every tile touching a bounding box, plus the origin tile indices.

    Returns the tiles alongside the top-left tile's x and y so a caller can
    assemble them into one array without recomputing the offsets.
    """
    left, top = lonlat_to_pixel(min_lon, max_lat, zoom)
    right, bottom = lonlat_to_pixel(max_lon, min_lat, zoom)

    x0, x1 = int(math.floor(left / TILE_PIXELS)), int(math.floor(right / TILE_PIXELS))
    y0, y1 = int(math.floor(top / TILE_PIXELS)), int(math.floor(bottom / TILE_PIXELS))

    # Counted before the list is built: near a pole a small site spans millions.
    count = (x1 - x0 + 1) * (y1 - y0 + 1)
    if count > MAX_TILES:
        raise ValueError(f"this site needs {count} elevation tiles; the limit is {MAX_TILES}")

    span = 2 ** zoom
    tiles = [
        TileRef(zoom, x % span, min(max(y, 0), span - 1))
        for y in range(y0, y1 + 1)
        for x in range(x0, x1 + 1)
    ]
    return tiles, x0, y0


def decode_terrarium(png_bytes: bytes) -> np.ndarray:
    """
    Decode one terrarium tile to a 256x256 array of metres.

    Done in float64 rather than the source uint8s: the arithmetic overflows a
    byte immediately, and doing it in place would silently wrap heights.
    """
    from PIL import Image

    # PNG only: the tiles are nothing else, and Pillow's other decoders are attack surface.
    with Image.open(io.BytesIO(png_bytes), formats=["PNG"]) as image:
        rgb = np.asarray(image.convert("RGB"), dtype=np.float64)

    return rgb[:, :, 0] * 256.0 + rgb[:, :, 1] + rgb[:, :, 2] / 256.0 - TERRARIUM_OFFSET


def mosaic(
    tiles: Iterable[TileRef], images: dict[TileRef, np.ndarray], x0: int, y0: int
) -> np.ndarray:
    """Paste decoded tiles into one array covering the whole requested box."""
    tiles = list(tiles)
    if not tiles:
        raise ValueError("no tiles to assemble")

    def column(tile: TileRef) -> int:
        # Counted eastward from the first, past the date line and round again.
        return (tile.x - x0) % (2 ** tile.z)

    width = max(column(t) for t in tiles) + 1
    height = max(t.y for t in tiles) - y0 + 1

    # Nothing sensible to interpolate from where a tile is missing, so start at
    # sea level and let the caller notice the flat patch rather than a crash.
    # Half the size of float64, and still to a few millimetres on Everest.
    out = np.zeros((height * TILE_PIXELS, width * TILE_PIXELS), dtype=np.float32)

    for tile in tiles:
        data = images.get(tile)
        if data is None:
            continue
        row = (tile.y - y0) * TILE_PIXELS
        col = column(tile) * TILE_PIXELS
        out[row:row + TILE_PIXELS, col:col + TILE_PIXELS] = data

    return out


def sample_bilinear(grid: np.ndarray, xs: np.ndarray, ys: np.ndarray) -> np.ndarray:
    """
    Sample a grid at fractional pixel coordinates.

    Bilinear rather than nearest because the output spacing is finer than the
    source: nearest-neighbour would produce visible 30 m terraces across the
    ground, and a road crossing one would register a step change in gradient.
    """
    height, width = grid.shape

    x0 = np.clip(np.floor(xs).astype(int), 0, width - 1)
    y0 = np.clip(np.floor(ys).astype(int), 0, height - 1)
    x1 = np.clip(x0 + 1, 0, width - 1)
    y1 = np.clip(y0 + 1, 0, height - 1)

    fx = np.clip(xs - x0, 0.0, 1.0)
    fy = np.clip(ys - y0, 0.0, 1.0)

    top = grid[y0, x0] * (1 - fx) + grid[y0, x1] * fx
    bottom = grid[y1, x0] * (1 - fx) + grid[y1, x1] * fx
    return top * (1 - fy) + bottom * fy
