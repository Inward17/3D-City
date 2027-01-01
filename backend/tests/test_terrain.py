"""
Terrain geometry, offline.

Everything here uses a synthetic tile source, so the projection and sampling
maths are tested without depending on a network or on a third party's data
staying put. The real-data checks live in test_terrain_real.py.
"""

import math

import numpy as np
import pytest

from app.services.terrain import tiles
from app.services.terrain.heightfield import (
    METRES_PER_DEGREE_LAT, build_heightfield, local_to_lonlat, resolution_note,
)


def encode_terrarium(heights: np.ndarray) -> bytes:
    """Inverse of the decoder, so a test can build a tile of known heights."""
    from PIL import Image

    raw = np.clip(heights + tiles.TERRARIUM_OFFSET, 0, 65535.99)
    r = np.floor(raw / 256).astype(np.uint8)
    g = np.floor(raw - r.astype(np.float64) * 256).astype(np.uint8)
    b = np.floor((raw - np.floor(raw)) * 256).astype(np.uint8)

    image = Image.fromarray(np.dstack([r, g, b]).astype(np.uint8), mode="RGB")
    import io as _io

    buffer = _io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def flat_source(value: float):
    def fetch(_tile):
        return encode_terrarium(np.full((tiles.TILE_PIXELS, tiles.TILE_PIXELS), value))
    return fetch


class TestTileLimit:
    def test_refuses_a_site_at_the_pole_without_listing_its_tiles(self):
        with pytest.raises(ValueError, match="limit"):
            build_heightfield(90, 0, 1200, 3, 13, flat_source(0))

    def test_takes_the_largest_site_allowed_at_ordinary_latitudes(self):
        corner = local_to_lonlat(20000, -20000, 60, 10)
        other = local_to_lonlat(-20000, 20000, 60, 10)
        assert len(tiles.tiles_covering(other[0], other[1], corner[0], corner[1], 13)[0]) <= tiles.MAX_TILES


class TestTerrariumEncoding:
    def test_round_trips_a_range_of_heights(self):
        for height in [-400.0, 0.0, 1.5, 560.0, 8848.0]:
            tile = np.full((tiles.TILE_PIXELS, tiles.TILE_PIXELS), height)
            decoded = tiles.decode_terrarium(encode_terrarium(tile))
            assert abs(float(decoded[0, 0]) - height) < 0.02

    def test_handles_below_sea_level(self):
        # Death Valley and the Dead Sea are both negative; an unsigned decode
        # would wrap them into the tens of thousands.
        decoded = tiles.decode_terrarium(
            encode_terrarium(np.full((tiles.TILE_PIXELS, tiles.TILE_PIXELS), -86.0))
        )
        assert float(decoded[0, 0]) < 0

    def test_decodes_a_full_tile(self):
        decoded = tiles.decode_terrarium(
            encode_terrarium(np.zeros((tiles.TILE_PIXELS, tiles.TILE_PIXELS)))
        )
        assert decoded.shape == (tiles.TILE_PIXELS, tiles.TILE_PIXELS)


class TestProjection:
    def test_pixel_round_trip(self):
        for lon, lat in [(0, 0), (73.85, 18.52), (-104.99, 39.74), (4.9, 52.37)]:
            x, y = tiles.lonlat_to_pixel(lon, lat, 13)
            back_lon, back_lat = tiles.pixel_to_lonlat(x, y, 13)
            assert abs(back_lon - lon) < 1e-6
            assert abs(back_lat - lat) < 1e-6

    def test_x_increases_eastward(self):
        west, _ = tiles.lonlat_to_pixel(0, 45, 13)
        east, _ = tiles.lonlat_to_pixel(1, 45, 13)
        assert east > west

    def test_y_increases_southward(self):
        # Web Mercator counts pixels down from the north pole.
        _, north = tiles.lonlat_to_pixel(0, 60, 13)
        _, south = tiles.lonlat_to_pixel(0, 30, 13)
        assert south > north

    def test_clamps_at_the_poles(self):
        # The projection diverges at ±90°; it must produce a number anyway.
        _, y = tiles.lonlat_to_pixel(0, 89.999, 13)
        assert math.isfinite(y)

    def test_resolution_halves_each_zoom(self):
        assert tiles.metres_per_pixel(12, 0) == pytest.approx(
            tiles.metres_per_pixel(13, 0) * 2
        )

    def test_resolution_shrinks_towards_the_poles(self):
        assert tiles.metres_per_pixel(13, 60) < tiles.metres_per_pixel(13, 0)


class TestTileCover:
    def test_small_box_needs_few_tiles(self):
        covering, _, _ = tiles.tiles_covering(73.84, 18.51, 73.87, 18.53, 13)
        assert 1 <= len(covering) <= 4

    def test_bigger_box_needs_more(self):
        small, _, _ = tiles.tiles_covering(73.84, 18.51, 73.87, 18.53, 13)
        large, _, _ = tiles.tiles_covering(73.5, 18.2, 74.2, 18.9, 13)
        assert len(large) > len(small)

    def test_covers_every_corner(self):
        box = (73.80, 18.48, 73.90, 18.58)
        covering, x0, y0 = tiles.tiles_covering(*box, 13)
        known = {(t.x, t.y) for t in covering}

        for lon in (box[0], box[2]):
            for lat in (box[1], box[3]):
                px, py = tiles.lonlat_to_pixel(lon, lat, 13)
                assert (
                    int(px // tiles.TILE_PIXELS), int(py // tiles.TILE_PIXELS)
                ) in known


class TestLocalCoordinates:
    def test_east_increases_longitude(self):
        lon_east, _ = local_to_lonlat(1000, 0, 18.52, 73.85)
        lon_here, _ = local_to_lonlat(0, 0, 18.52, 73.85)
        assert lon_east > lon_here

    def test_negative_z_is_north(self):
        # The convention the whole viewer is built on.
        _, lat_north = local_to_lonlat(0, -1000, 18.52, 73.85)
        _, lat_here = local_to_lonlat(0, 0, 18.52, 73.85)
        assert lat_north > lat_here

    def test_a_kilometre_north_is_about_a_kilometre(self):
        _, lat = local_to_lonlat(0, -1000, 0, 0)
        assert lat * METRES_PER_DEGREE_LAT == pytest.approx(1000, rel=1e-9)

    def test_longitude_degrees_shrink_with_latitude(self):
        near_equator, _ = local_to_lonlat(1000, 0, 0, 0)
        far_north, _ = local_to_lonlat(1000, 0, 60, 0)
        assert far_north > near_equator * 1.9   # 1/cos(60) = 2


class TestBuildHeightfield:
    def test_flat_source_gives_flat_ground(self):
        heights, meta = build_heightfield(
            18.52, 73.85, 500, 33, 13, fetch=flat_source(123.0)
        )
        assert heights.shape == (33, 33)
        assert np.allclose(heights, 123.0, atol=0.05)
        assert meta.min_elevation == pytest.approx(123.0, abs=0.05)

    def test_reports_the_grid_it_produced(self):
        heights, meta = build_heightfield(
            18.52, 73.85, 600, 41, 13, fetch=flat_source(10.0)
        )
        assert meta.size == 41
        assert meta.spacing_m == pytest.approx(1200 / 40)
        assert heights.shape == (meta.size, meta.size)

    def test_is_float32(self):
        # The client reads these bytes straight into a Float32Array.
        heights, _ = build_heightfield(0, 0, 200, 9, 13, fetch=flat_source(1.0))
        assert heights.dtype == np.float32

    def test_refuses_a_degenerate_grid(self):
        with pytest.raises(ValueError):
            build_heightfield(0, 0, 100, 1, 13, fetch=flat_source(0.0))

    def test_fetches_each_tile_once(self):
        calls = []
        base = flat_source(5.0)

        def counting(tile):
            calls.append((tile.x, tile.y))
            return base(tile)

        build_heightfield(18.52, 73.85, 800, 65, 13, fetch=counting)
        assert len(calls) == len(set(calls))

    def test_reports_progress(self):
        seen = []
        build_heightfield(
            18.52, 73.85, 500, 17, 13,
            fetch=flat_source(0.0),
            progress=lambda fraction, detail: seen.append(fraction),
        )
        assert seen and seen[-1] == pytest.approx(1.0)


class TestBilinearSampling:
    def test_interpolates_between_samples(self):
        grid = np.array([[0.0, 10.0], [0.0, 10.0]])
        halfway = tiles.sample_bilinear(grid, np.array([0.5]), np.array([0.0]))
        assert halfway[0] == pytest.approx(5.0)

    def test_hits_the_corners_exactly(self):
        grid = np.array([[1.0, 2.0], [3.0, 4.0]])
        for (x, y), expected in {
            (0, 0): 1.0, (1, 0): 2.0, (0, 1): 3.0, (1, 1): 4.0
        }.items():
            got = tiles.sample_bilinear(grid, np.array([x]), np.array([y]))
            assert got[0] == pytest.approx(expected)

    def test_clamps_outside_the_grid(self):
        # Sampling off the edge must give the edge value, not an index error.
        grid = np.array([[1.0, 2.0], [3.0, 4.0]])
        got = tiles.sample_bilinear(grid, np.array([-5.0]), np.array([-5.0]))
        assert got[0] == pytest.approx(1.0)


class TestResolutionNote:
    def test_says_when_it_is_interpolating(self):
        note = resolution_note(zoom=13, latitude=18.5, spacing_m=6.0)
        assert "interpolated" in note

    def test_says_nothing_alarming_when_it_is_not(self):
        note = resolution_note(zoom=13, latitude=18.5, spacing_m=40.0)
        assert "interpolated" not in note
