"""
Turning OpenStreetMap into a city the viewer can hold.

This is the change that lets the app plan a real place rather than an invented
one. Everything downstream — gradients, trip generation, assignment, zoning —
already works on whatever locations and roads it is given, so importing a real
street network is mostly a matter of projecting coordinates and deciding what
counts as a building.

Kept apart from the HTTP call in `overpass.py` so the geometry can be tested
without a network, which matters because the projection and the road-class
mapping are where the mistakes actually live.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Iterable

#: Mean Earth radius, metres. WGS84 is an ellipsoid, but over a site a
#: kilometre or two across the difference is a few centimetres — far inside
#: the accuracy of anything here.
EARTH_RADIUS = 6_371_000.0


def project(
    lat: float, lng: float, center_lat: float, center_lng: float
) -> tuple[float, float]:
    """
    Local metres east and *north* of the site centre.

    An equirectangular projection about the centre, which over a site this size
    is indistinguishable from anything more careful. Longitude is scaled by
    cos(latitude) because meridians converge — omit it and a site at Pune's
    latitude comes out 5% too wide, which is enough to put a road through a
    building.
    """
    x = math.radians(lng - center_lng) * EARTH_RADIUS * math.cos(math.radians(center_lat))
    north = math.radians(lat - center_lat) * EARTH_RADIUS
    return x, north


#: OSM highway classes worth modelling, mapped to the viewer's three road
#: types. Anything not listed — footways, cycleways, tracks, driveways — is
#: dropped: the traffic model has no pedestrians, so including them would
#: invent a road network vehicles would then be routed onto.
HIGHWAY_CLASS: dict[str, str] = {
    "motorway": "main",
    "motorway_link": "main",
    "trunk": "main",
    "trunk_link": "main",
    "primary": "main",
    "primary_link": "main",
    "secondary": "secondary",
    "secondary_link": "secondary",
    "tertiary": "secondary",
    "tertiary_link": "secondary",
    "unclassified": "residential",
    "residential": "residential",
    "living_street": "residential",
    "service": "residential",
}

#: OSM building/amenity tags mapped to the viewer's location types, so an
#: imported hospital renders and generates trips as a hospital rather than as
#: an anonymous block.
BUILDING_TYPE: dict[str, str] = {
    "hospital": "Hospital",
    "clinic": "Hospital",
    "school": "School",
    "college": "School",
    "university": "School",
    "kindergarten": "School",
    "library": "Library",
    "museum": "Museum",
    "hotel": "Hotel",
    "restaurant": "Restaurant",
    "cafe": "Cafe",
    "retail": "Shop",
    "shop": "Shop",
    "supermarket": "Shop",
    "commercial": "Building",
    "office": "Building",
    "residential": "Building",
    "apartments": "Building",
    "house": "Building",
}

#: And onto planning zones, which is what drives both the trip model's
#: occupancy curves and the zoning code's limits.
ZONE_FOR_TYPE: dict[str, str] = {
    "Hospital": "healthcare",
    "School": "education",
    "Library": "education",
    "Museum": "commercial",
    "Hotel": "commercial",
    "Restaurant": "commercial",
    "Cafe": "commercial",
    "Shop": "commercial",
    "Building": "residential",
    "Park": "green",
}


@dataclass
class ImportedCity:
    locations: list[dict] = field(default_factory=list)
    roads: list[dict] = field(default_factory=list)
    #: Counts of what was seen and what survived, so an import that quietly
    #: dropped most of a suburb can be noticed rather than guessed at.
    stats: dict = field(default_factory=dict)


def _centroid(points: list[tuple[float, float]]) -> tuple[float, float]:
    """Area-weighted centroid of a closed way, falling back to the mean."""
    if len(points) < 3:
        xs = [p[0] for p in points] or [0.0]
        zs = [p[1] for p in points] or [0.0]
        return sum(xs) / len(xs), sum(zs) / len(zs)

    area = 0.0
    cx = 0.0
    cz = 0.0
    for i in range(len(points)):
        x0, z0 = points[i]
        x1, z1 = points[(i + 1) % len(points)]
        cross = x0 * z1 - x1 * z0
        area += cross
        cx += (x0 + x1) * cross
        cz += (z0 + z1) * cross

    if abs(area) < 1e-9:
        xs = [p[0] for p in points]
        zs = [p[1] for p in points]
        return sum(xs) / len(xs), sum(zs) / len(zs)

    area *= 0.5
    return cx / (6 * area), cz / (6 * area)


def _footprint(points: list[tuple[float, float]]) -> tuple[float, float]:
    """Width and depth of the axis-aligned box around a building outline."""
    if not points:
        return 20.0, 20.0
    xs = [p[0] for p in points]
    zs = [p[1] for p in points]
    return max(1.0, max(xs) - min(xs)), max(1.0, max(zs) - min(zs))


def _storeys(tags: dict[str, Any]) -> int:
    """
    Storeys, from whichever tag the mapper happened to use.

    `building:levels` is the common one; `height` in metres is next. Neither is
    reliably present, so the fallback is a low-rise default rather than
    anything clever — inventing a tower where the data is silent would be worse
    than being boring.
    """
    levels = tags.get("building:levels")
    if levels is not None:
        try:
            return max(1, int(float(str(levels).split(";")[0])))
        except (TypeError, ValueError):
            pass

    height = tags.get("height")
    if height is not None:
        try:
            return max(1, round(float(str(height).replace("m", "").strip()) / 3.5))
        except (TypeError, ValueError):
            pass

    return 2


def _building_type(tags: dict[str, Any]) -> str:
    for key in ("amenity", "building", "shop", "tourism", "office"):
        value = tags.get(key)
        if isinstance(value, str) and value in BUILDING_TYPE:
            return BUILDING_TYPE[value]
    return "Building"


def convert(
    elements: Iterable[dict],
    center_lat: float,
    center_lng: float,
    extent_m: float,
    max_buildings: int = 120,
) -> ImportedCity:
    """
    Build a city from raw Overpass elements.

    Buildings become locations at their centroid, sized from their footprint.
    Highways become roads between the nearest imported buildings to each end,
    because the viewer's road model connects *buildings*, not free nodes — a
    structural mismatch with OSM, and the one real compromise in this import.
    Roads whose ends resolve to the same building, or to nothing, are dropped.

    `max_buildings` exists because a dense city centre can return tens of
    thousands of footprints and the viewer renders every one. The largest are
    kept: they are the ones that dominate both the skyline and the trip model.
    """
    nodes: dict[int, tuple[float, float]] = {}
    ways: list[dict] = []

    for element in elements:
        if element.get("type") == "node":
            nodes[element["id"]] = (element["lat"], element["lon"])
        elif element.get("type") == "way":
            ways.append(element)

    def way_points(way: dict) -> list[tuple[float, float]]:
        points = []
        for node_id in way.get("nodes", []):
            latlng = nodes.get(node_id)
            if latlng is None:
                continue
            points.append(project(latlng[0], latlng[1], center_lat, center_lng))
        return points

    # --- buildings -------------------------------------------------------
    candidates: list[tuple[float, dict]] = []
    seen_ways = 0

    for way in ways:
        tags = way.get("tags") or {}
        if "building" not in tags and tags.get("amenity") not in BUILDING_TYPE:
            continue
        seen_ways += 1

        points = way_points(way)
        if len(points) < 3:
            continue

        x, z = _centroid(points)
        # -Z is north in the viewer, and `project` returns metres north.
        z = -z
        if abs(x) > extent_m or abs(z) > extent_m:
            continue

        width, depth = _footprint(points)
        if width > 400 or depth > 400:
            # A way this big is a landuse polygon that happens to carry a
            # building tag, not a building.
            continue

        kind = _building_type(tags)
        floors = _storeys(tags)

        candidates.append((
            width * depth,
            {
                "id": f"osm-w{way['id']}",
                "name": tags.get("name") or f"{kind} {way['id']}",
                "type": kind,
                "position": [round(x, 2), 0, round(z, 2)],
                "description": tags.get("name", ""),
                "zone": ZONE_FOR_TYPE.get(kind, "commercial"),
                "design": {
                    "width": round(min(80.0, max(8.0, width)), 1),
                    "depth": round(min(80.0, max(8.0, depth)), 1),
                    "floors": min(60, floors),
                },
            },
        ))

    candidates.sort(key=lambda pair: pair[0], reverse=True)
    locations = [entry for _, entry in candidates[:max_buildings]]

    # --- roads -----------------------------------------------------------
    def nearest(x: float, z: float) -> tuple[str | None, float]:
        best_id = None
        best = float("inf")
        for location in locations:
            dx = location["position"][0] - x
            dz = location["position"][2] - z
            distance = math.hypot(dx, dz)
            if distance < best:
                best = distance
                best_id = location["id"]
        return best_id, best

    roads: list[dict] = []
    pairs: set[tuple[str, str]] = set()
    highways_seen = 0

    for way in ways:
        tags = way.get("tags") or {}
        highway = tags.get("highway")
        if highway not in HIGHWAY_CLASS:
            continue
        highways_seen += 1

        points = way_points(way)
        if len(points) < 2:
            continue

        start = (points[0][0], -points[0][1])
        end = (points[-1][0], -points[-1][1])

        from_id, from_distance = nearest(*start)
        to_id, to_distance = nearest(*end)

        # A way whose end is nowhere near any imported building is describing a
        # part of the network this site does not contain.
        if from_id is None or to_id is None or from_id == to_id:
            continue
        if from_distance > 150 or to_distance > 150:
            continue

        key = (min(from_id, to_id), max(from_id, to_id))
        if key in pairs:
            continue
        pairs.add(key)

        length = sum(
            math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1])
            for i in range(len(points) - 1)
        )

        roads.append({
            "id": f"osm-r{way['id']}",
            "from": from_id,
            "to": to_id,
            "distance": round(length, 1),
            "type": HIGHWAY_CLASS[highway],
        })

    return ImportedCity(
        locations=locations,
        roads=roads,
        stats={
            "buildings_found": seen_ways,
            "buildings_kept": len(locations),
            "highways_found": highways_seen,
            "roads_kept": len(roads),
        },
    )
