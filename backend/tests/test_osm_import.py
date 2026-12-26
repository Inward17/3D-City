"""
Importing OpenStreetMap.

Tested against fixed elements rather than the live API: the projection and the
classification are where the mistakes live, and a test that fails because a
public service was busy teaches nothing.
"""

from __future__ import annotations

import math

import pytest

from app.services.osm.convert import (
    HIGHWAY_CLASS, convert, project,
)
from app.services.osm.overpass import build_query

PUNE = (18.5204, 73.8567)


def node(node_id: int, lat: float, lng: float) -> dict:
    return {"type": "node", "id": node_id, "lat": lat, "lon": lng}


def way(way_id: int, node_ids: list[int], tags: dict) -> dict:
    return {"type": "way", "id": way_id, "nodes": node_ids, "tags": tags}


def square(start_id: int, lat: float, lng: float, size_deg: float = 0.0002):
    """A closed four-node way, as a building outline comes back."""
    coords = [
        (lat, lng),
        (lat, lng + size_deg),
        (lat + size_deg, lng + size_deg),
        (lat + size_deg, lng),
    ]
    nodes = [node(start_id + i, *coord) for i, coord in enumerate(coords)]
    ids = [n["id"] for n in nodes] + [start_id]
    return nodes, ids


class TestProjection:
    def test_the_centre_is_the_origin(self):
        assert project(PUNE[0], PUNE[1], *PUNE) == pytest.approx((0.0, 0.0), abs=1e-6)

    def test_east_is_positive_x(self):
        x, _ = project(PUNE[0], PUNE[1] + 0.01, *PUNE)
        assert x > 0

    def test_north_is_positive_before_the_viewer_flips_it(self):
        _, north = project(PUNE[0] + 0.01, PUNE[1], *PUNE)
        assert north > 0

    def test_converging_meridians_are_accounted_for(self):
        """
        Longitude degrees shrink towards the poles. Omitting cos(latitude)
        makes a site at Pune 5% too wide — enough to put a road through a
        building — and the error grows with latitude.
        """
        east, _ = project(PUNE[0], PUNE[1] + 0.01, *PUNE)
        expected = math.radians(0.01) * 6_371_000.0 * math.cos(math.radians(PUNE[0]))
        assert east == pytest.approx(expected, rel=1e-9)

        # Far north, the same longitude step is a much shorter distance.
        arctic = (78.0, 15.0)
        polar, _ = project(arctic[0], arctic[1] + 0.01, *arctic)
        assert polar < east / 2

    def test_a_degree_of_latitude_is_about_111_km(self):
        _, north = project(PUNE[0] + 1.0, PUNE[1], *PUNE)
        assert north == pytest.approx(111_195, rel=0.01)


class TestBuildings:
    def test_a_tagged_way_becomes_a_location(self):
        nodes, ids = square(1, PUNE[0], PUNE[1])
        elements = nodes + [way(100, ids, {"building": "yes", "name": "Block A"})]

        city = convert(elements, *PUNE, extent_m=1200)
        assert len(city.locations) == 1
        assert city.locations[0]["name"] == "Block A"

    def test_a_hospital_is_imported_as_a_hospital(self):
        """
        Type drives both the trip model's occupancy curve and the zoning
        limits, so an anonymous block would generate the wrong traffic and be
        held to the wrong code.
        """
        nodes, ids = square(1, PUNE[0], PUNE[1])
        elements = nodes + [way(100, ids, {"building": "yes", "amenity": "hospital"})]

        city = convert(elements, *PUNE, extent_m=1200)
        assert city.locations[0]["type"] == "Hospital"
        assert city.locations[0]["zone"] == "healthcare"

    def test_footprint_comes_from_the_outline(self):
        nodes, ids = square(1, PUNE[0], PUNE[1], size_deg=0.0005)
        elements = nodes + [way(100, ids, {"building": "yes"})]

        design = convert(elements, *PUNE, extent_m=1200).locations[0]["design"]
        # 0.0005 degrees of latitude is about 55 m.
        assert design["depth"] == pytest.approx(55, abs=6)

    def test_storeys_are_read_from_the_tags(self):
        nodes, ids = square(1, PUNE[0], PUNE[1])
        elements = nodes + [way(100, ids, {"building": "yes", "building:levels": "8"})]

        assert convert(elements, *PUNE, extent_m=1200).locations[0]["design"]["floors"] == 8

    def test_height_in_metres_is_converted_to_storeys(self):
        nodes, ids = square(1, PUNE[0], PUNE[1])
        elements = nodes + [way(100, ids, {"building": "yes", "height": "35"})]

        assert convert(elements, *PUNE, extent_m=1200).locations[0]["design"]["floors"] == 10

    def test_a_nonsense_level_tag_does_not_break_the_import(self):
        # OSM is crowd-sourced; "several" is a real value people have typed.
        nodes, ids = square(1, PUNE[0], PUNE[1])
        elements = nodes + [way(100, ids, {"building": "yes", "building:levels": "several"})]

        assert convert(elements, *PUNE, extent_m=1200).locations[0]["design"]["floors"] >= 1

    def test_buildings_outside_the_site_are_dropped(self):
        near, near_ids = square(1, PUNE[0], PUNE[1])
        far, far_ids = square(50, PUNE[0] + 0.5, PUNE[1])
        elements = near + far + [
            way(100, near_ids, {"building": "yes"}),
            way(101, far_ids, {"building": "yes"}),
        ]

        assert len(convert(elements, *PUNE, extent_m=1200).locations) == 1

    def test_landuse_polygons_masquerading_as_buildings_are_dropped(self):
        # A 600 m "building" is an industrial estate boundary, not a building.
        nodes, ids = square(1, PUNE[0], PUNE[1], size_deg=0.006)
        elements = nodes + [way(100, ids, {"building": "industrial"})]

        assert convert(elements, *PUNE, extent_m=2000).locations == []

    def test_the_largest_buildings_are_kept_when_capped(self):
        """
        A dense centre returns tens of thousands of footprints and the viewer
        draws every one. The big ones dominate both the skyline and the trips.
        """
        elements = []
        for i in range(6):
            nodes, ids = square(
                1 + i * 10, PUNE[0] + i * 0.0006, PUNE[1], size_deg=0.0001 * (i + 1)
            )
            elements += nodes + [way(100 + i, ids, {"building": "yes", "name": f"b{i}"})]

        city = convert(elements, *PUNE, extent_m=1200, max_buildings=2)
        assert len(city.locations) == 2
        assert {loc["name"] for loc in city.locations} == {"b5", "b4"}

    def test_a_way_with_no_geometry_is_skipped(self):
        # Nodes can be missing when a way straddles the query box.
        elements = [way(100, [1, 2, 3], {"building": "yes"})]
        assert convert(elements, *PUNE, extent_m=1200).locations == []


class TestRoads:
    def _two_buildings_and_a_street(self, highway: str = "residential"):
        a_nodes, a_ids = square(1, PUNE[0], PUNE[1])
        b_nodes, b_ids = square(20, PUNE[0] + 0.001, PUNE[1])
        street = [node(40, PUNE[0], PUNE[1]), node(41, PUNE[0] + 0.001, PUNE[1])]

        return (
            a_nodes + b_nodes + street + [
                way(100, a_ids, {"building": "yes"}),
                way(101, b_ids, {"building": "yes"}),
                way(200, [40, 41], {"highway": highway}),
            ]
        )

    def test_a_street_keeps_the_line_it_was_mapped_on(self):
        city = convert(self._two_buildings_and_a_street(), *PUNE, extent_m=1200)
        assert len(city.roads) == 1
        (x0, z0), (x1, z1) = city.roads[0]["path"]
        assert (x0, z0, x1) == (0, 0, 0)
        # Further north, so further along -z.
        assert z1 == pytest.approx(-math.radians(0.001) * 6_371_000.0, abs=0.1)

    def test_the_osm_class_decides_the_road_type(self):
        for highway, expected in [
            ("primary", "main"), ("secondary", "secondary"), ("residential", "residential")
        ]:
            city = convert(self._two_buildings_and_a_street(highway), *PUNE, extent_m=1200)
            assert city.roads[0]["type"] == expected

    def test_footways_and_cycleways_are_not_imported(self):
        """
        The traffic model has no pedestrians, so importing a footpath would
        invent a road that vehicles are then routed onto.
        """
        for highway in ["footway", "cycleway", "path", "steps"]:
            assert highway not in HIGHWAY_CLASS
            city = convert(self._two_buildings_and_a_street(highway), *PUNE, extent_m=1200)
            assert city.roads == []

    def test_a_street_needs_no_building_at_either_end(self):
        elements = [
            node(40, PUNE[0], PUNE[1]), node(41, PUNE[0] + 0.001, PUNE[1]),
            way(200, [40, 41], {"highway": "residential", "name": "Law College Road"}),
        ]
        roads = convert(elements, *PUNE, extent_m=1200).roads
        assert [r["name"] for r in roads] == ["Law College Road"]

    def test_a_street_wholly_off_the_site_is_dropped(self):
        elements = [
            node(40, PUNE[0] + 0.1, PUNE[1]), node(41, PUNE[0] + 0.101, PUNE[1]),
            way(200, [40, 41], {"highway": "residential"}),
        ]
        assert convert(elements, *PUNE, extent_m=1200).roads == []

    def test_road_length_follows_the_way_rather_than_its_endpoints(self):
        """A street that bends is longer than the straight line across it."""
        a_nodes, a_ids = square(1, PUNE[0], PUNE[1])
        b_nodes, b_ids = square(20, PUNE[0] + 0.001, PUNE[1])
        bend = [
            node(40, PUNE[0], PUNE[1]),
            node(41, PUNE[0] + 0.0005, PUNE[1] + 0.001),
            node(42, PUNE[0] + 0.001, PUNE[1]),
        ]
        elements = a_nodes + b_nodes + bend + [
            way(100, a_ids, {"building": "yes"}),
            way(101, b_ids, {"building": "yes"}),
            way(200, [40, 41, 42], {"highway": "residential"}),
        ]

        road = convert(elements, *PUNE, extent_m=1200).roads[0]
        straight = math.radians(0.001) * 6_371_000.0
        assert road["distance"] > straight * 1.2


class TestStats:
    def test_reports_what_was_found_and_what_survived(self):
        """
        An import that quietly dropped most of a suburb should be noticeable
        rather than something to be guessed at.
        """
        nodes, ids = square(1, PUNE[0], PUNE[1])
        elements = nodes + [way(100, ids, {"building": "yes"})]

        stats = convert(elements, *PUNE, extent_m=1200).stats
        assert stats["buildings_found"] == 1
        assert stats["buildings_kept"] == 1
        assert "roads_kept" in stats


class TestQuery:
    def test_asks_for_buildings_and_highways(self):
        query = build_query(*PUNE, extent_m=1200)
        assert '["building"]' in query
        assert '["highway"]' in query

    def test_recurses_to_the_nodes_the_ways_need(self):
        # Without the recursion the ways come back as bare id lists and every
        # outline is empty.
        query = build_query(*PUNE, extent_m=1200)
        assert ">;" in query

    def test_the_box_stays_square_on_the_ground(self):
        """
        Longitude degrees shrink towards the poles, so a box built from equal
        degree spans imports a tall thin strip at high latitude.
        """
        query = build_query(78.0, 15.0, extent_m=1200)
        box = query.split("(")[2].split(")")[0]
        south, west, north, east = (float(v) for v in box.split(","))

        assert (east - west) > (north - south) * 4

    def test_a_bigger_site_asks_for_a_bigger_box(self):
        small = build_query(*PUNE, extent_m=500)
        large = build_query(*PUNE, extent_m=5000)
        assert small != large


class TestRequestFormat:
    """
    How the request is sent, which is not incidental.

    Overpass refuses a raw body with a bare `406 Not Acceptable` that says
    nothing about why, and turns away some clients that do not identify
    themselves. Both were found the hard way against the live service.
    """

    def test_the_query_is_form_encoded_under_data(self, monkeypatch):
        import app.services.osm.overpass as overpass

        captured = {}

        class Response:
            status_code = 200

            @staticmethod
            def json():
                return {"elements": []}

        def fake_post(url, **kwargs):
            captured.update(kwargs)
            return Response()

        monkeypatch.setattr(overpass.httpx, "post", fake_post)
        overpass.fetch(*PUNE, extent_m=1200)

        assert "data" in captured.get("data", {})
        assert "content" not in captured

    def test_the_client_identifies_itself(self, monkeypatch):
        import app.services.osm.overpass as overpass

        captured = {}

        class Response:
            status_code = 200

            @staticmethod
            def json():
                return {"elements": []}

        monkeypatch.setattr(
            overpass.httpx, "post",
            lambda url, **kwargs: (captured.update(kwargs), Response())[1],
        )
        overpass.fetch(*PUNE, extent_m=1200)

        assert captured["headers"]["User-Agent"]

    def test_rate_limiting_says_so_rather_than_failing_obscurely(self, monkeypatch):
        import app.services.osm.overpass as overpass

        class Response:
            status_code = 429

        monkeypatch.setattr(overpass.httpx, "post", lambda url, **kwargs: Response())

        with pytest.raises(overpass.OverpassError, match="rate limit"):
            overpass.fetch(*PUNE, extent_m=1200)

    def test_an_empty_import_is_distinguishable_from_a_failed_one(self, monkeypatch):
        """
        Swallowing an error into an empty city makes a broken request look
        exactly like a genuinely unmapped site.
        """
        import app.services.osm.overpass as overpass

        class Response:
            status_code = 500

        monkeypatch.setattr(overpass.httpx, "post", lambda url, **kwargs: Response())

        with pytest.raises(overpass.OverpassError, match="500"):
            overpass.fetch(*PUNE, extent_m=1200)
