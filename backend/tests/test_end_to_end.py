"""
The whole contract, once: create a scenario, ingest real elevation, serve it,
and decode it the way the browser will.

This is the acceptance test for phases 1 and 2 together. It needs the network.
"""
import os
import struct
import tempfile
import time
from pathlib import Path

import pytest

_tmp = Path(tempfile.mkdtemp(prefix="citye2e-"))
os.environ["DATABASE_URL"] = f"sqlite:///{(_tmp / 'e2e.db').as_posix()}"
os.environ["DATA_DIR"] = str(_tmp)
os.environ["SECRET_KEY"] = "test-only"

from fastapi import FastAPI                          # noqa: E402
from fastapi.testclient import TestClient            # noqa: E402

from app.api.routes import jobs as jobs_routes       # noqa: E402
from app.api.routes import scenarios as scenario_routes  # noqa: E402
from app.api.routes import terrain as terrain_routes # noqa: E402
from app.db.relational import init_relational_db     # noqa: E402


@pytest.fixture(scope="module")
def client():
    init_relational_db()
    app = FastAPI()
    app.include_router(scenario_routes.router, prefix="/api/v1/scenarios")
    app.include_router(terrain_routes.router, prefix="/api/v1/scenarios")
    app.include_router(jobs_routes.router, prefix="/api/v1/jobs")
    return TestClient(app)


def test_scenario_to_sampled_terrain(client):
    # 1. A site in the real world.
    scenario = client.post("/api/v1/scenarios", json={
        "name": "Pune baseline",
        "center_lat": 18.5204, "center_lng": 73.8567, "extent_m": 1200,
    }).json()

    # 2. Ask for its elevation.
    job_id = client.post(
        f"/api/v1/scenarios/{scenario['id']}/terrain/ingest?size=201"
    ).json()["job_id"]

    deadline = time.time() + 120
    while time.time() < deadline:
        job = client.get(f"/api/v1/jobs/{job_id}").json()
        if job["status"] in {"succeeded", "failed"}:
            break
        time.sleep(0.2)

    assert job["status"] == "succeeded", job.get("error")

    # Pune sits around 560 m; the site must not come back at sea level.
    assert 400 < job["result"]["mean_elevation"] < 700
    assert job["result"]["relief"] > 5      # real ground is never perfectly flat

    # 3. Metadata describes the grid, and says whether it is interpolating.
    meta = client.get(f"/api/v1/scenarios/{scenario['id']}/terrain/meta").json()
    assert meta["size"] == 201
    assert meta["spacing_m"] == pytest.approx(2400 / 200)
    assert "interpolated" in meta["note"]   # 12 m grid over ~18 m source

    # 4. The binary is exactly the size the client will expect.
    grid = client.get(f"/api/v1/scenarios/{scenario['id']}/terrain/heightfield")
    assert grid.status_code == 200
    assert len(grid.content) == meta["size"] ** 2 * 4

    # 5. Decode it the way the browser does: little-endian float32, row-major.
    values = struct.unpack(f"<{meta['size'] ** 2}f", grid.content)
    assert min(values) == pytest.approx(meta["min_elevation"], abs=0.01)
    assert max(values) == pytest.approx(meta["max_elevation"], abs=0.01)

    # 6. The centre sample is the site itself.
    mid = meta["size"] // 2
    centre = values[mid * meta["size"] + mid]
    assert abs(centre - 560) < 150


def test_terrain_before_ingest_is_404_not_a_crash(client):
    scenario = client.post("/api/v1/scenarios", json={
        "name": "Not ingested", "center_lat": 0, "center_lng": 0,
    }).json()
    assert client.get(
        f"/api/v1/scenarios/{scenario['id']}/terrain/meta"
    ).status_code == 404


def test_ingest_for_a_missing_scenario_is_404(client):
    assert client.post(
        "/api/v1/scenarios/nope/terrain/ingest"
    ).status_code == 404
