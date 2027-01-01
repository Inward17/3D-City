"""
Network-backed sanity check against places with known elevations.

Marked separately because it needs the internet; the geometry itself is
covered offline in test_terrain.py.
"""
import numpy as np
import pytest

from app.services.terrain.fetch import fetch_tile
from app.services.terrain.heightfield import build_heightfield, METRES_PER_DEGREE_LAT

pytestmark = pytest.mark.network

# Somewhere well-known, its published elevation, and how far off we accept.
# Tolerances are wide: the source is ~30 m SRTM, and "the elevation of a city"
# is a range rather than a number.
PLACES = [
    ("Pune, India",        18.5204,   73.8567,   560,  120),
    ("Death Valley, USA",  36.2468, -116.8143,   -60,  120),
    ("Amsterdam",          52.3676,    4.9041,     2,   40),
    ("Denver, USA",        39.7392, -104.9903,  1609,  150),
]


@pytest.mark.parametrize("name,lat,lng,expected,tolerance", PLACES)
def test_elevation_matches_reality(name, lat, lng, expected, tolerance):
    heights, meta = build_heightfield(
        center_lat=lat, center_lng=lng, extent_m=300, size=33,
        zoom=13, fetch=fetch_tile,
    )
    centre = float(heights[heights.shape[0] // 2, heights.shape[1] // 2])
    assert abs(centre - expected) < tolerance, (
        f"{name}: got {centre:.0f} m, expected about {expected} m"
    )


def test_mountain_is_higher_than_coast():
    """Ordering must hold even if absolute values drift with the data source."""
    def centre_of(lat, lng):
        heights, _ = build_heightfield(
            center_lat=lat, center_lng=lng, extent_m=200, size=17,
            zoom=13, fetch=fetch_tile,
        )
        return float(heights[heights.shape[0] // 2, heights.shape[1] // 2])

    assert centre_of(27.9881, 86.9250) > centre_of(52.3676, 4.9041) + 3000


def test_terrain_has_real_relief_where_it_should():
    """A mountain site must not come back as a flat plane."""
    heights, meta = build_heightfield(
        center_lat=46.5197, center_lng=7.9660,   # Swiss Alps
        extent_m=1500, size=65, zoom=13, fetch=fetch_tile,
    )
    assert meta.max_elevation - meta.min_elevation > 300


def test_north_is_negative_z():
    """
    The scene convention is that -Z is north, so row 0 of the grid must be the
    *northern* edge. Get it wrong and the whole terrain is mirrored — invisible
    on synthetic ground, and wrong everywhere on a real site.

    Checked against the projection rather than against remembered geography: an
    independent sample taken a known distance north must match that edge.
    """
    lat, lng, extent = 46.5197, 7.9660, 1500      # Swiss Alps, plenty of relief
    heights, _ = build_heightfield(
        center_lat=lat, center_lng=lng, extent_m=extent, size=33,
        zoom=13, fetch=fetch_tile,
    )
    middle_column = heights.shape[1] // 2

    north_lat = lat + extent / METRES_PER_DEGREE_LAT
    probe, _ = build_heightfield(
        center_lat=north_lat, center_lng=lng, extent_m=30, size=3,
        zoom=13, fetch=fetch_tile,
    )

    assert abs(float(heights[0, middle_column]) - float(probe[1, 1])) < 40
    # And the southern edge must be a different place entirely.
    assert abs(float(heights[-1, middle_column]) - float(probe[1, 1])) > 40
