"""
Phase 1: scenarios and the job runner.

Runs against a throwaway SQLite file, so it needs no infrastructure. The
DATABASE_URL is redirected before the app modules import, because the engine is
created at import time.
"""

import os
import tempfile
import time
from pathlib import Path

import pytest

_tmp = Path(tempfile.mkdtemp(prefix="citytest-"))
os.environ["DATABASE_URL"] = f"sqlite:///{(_tmp / 'test.db').as_posix()}"
os.environ["DATA_DIR"] = str(_tmp)
os.environ["SECRET_KEY"] = "test-only-not-a-real-secret"

from fastapi.testclient import TestClient          # noqa: E402
from app.api.routes import jobs as jobs_routes     # noqa: E402
from app.api.routes import scenarios as scenario_routes  # noqa: E402
from app.db.relational import init_relational_db   # noqa: E402
from app.services import jobs                      # noqa: E402
from fastapi import FastAPI                        # noqa: E402


@pytest.fixture(scope="module")
def client():
    init_relational_db()
    app = FastAPI()
    app.include_router(scenario_routes.router, prefix="/api/v1/scenarios")
    app.include_router(jobs_routes.router, prefix="/api/v1/jobs")
    return TestClient(app)


def make_scenario(client, **overrides):
    payload = {
        "name": "Baseline",
        "description": "as existing",
        "center_lat": 18.5204,
        "center_lng": 73.8567,
        "extent_m": 1200,
        "city": {"locations": [{"id": "a"}], "roads": []},
    } | overrides
    response = client.post("/api/v1/scenarios", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


class TestScenarios:
    def test_creates_and_reads_back(self, client):
        created = make_scenario(client)
        fetched = client.get(f"/api/v1/scenarios/{created['id']}").json()
        assert fetched["name"] == "Baseline"
        assert fetched["center_lat"] == pytest.approx(18.5204)

    def test_rejects_an_impossible_location(self, client):
        response = client.post("/api/v1/scenarios", json={
            "name": "Nowhere", "center_lat": 120, "center_lng": 0,
        })
        assert response.status_code == 422

    def test_missing_scenario_is_404_not_500(self, client):
        assert client.get("/api/v1/scenarios/does-not-exist").status_code == 404

    def test_updates_in_place(self, client):
        created = make_scenario(client)
        response = client.patch(
            f"/api/v1/scenarios/{created['id']}", json={"name": "Renamed"}
        )
        assert response.status_code == 200
        assert response.json()["name"] == "Renamed"

    def test_deletes(self, client):
        created = make_scenario(client)
        assert client.delete(f"/api/v1/scenarios/{created['id']}").status_code == 204
        assert client.get(f"/api/v1/scenarios/{created['id']}").status_code == 404


class TestForking:
    def test_records_what_it_came_from(self, client):
        base = make_scenario(client)
        fork = client.post(f"/api/v1/scenarios/{base['id']}/fork").json()
        assert fork["parent_id"] == base["id"]
        assert fork["id"] != base["id"]

    def test_inherits_the_site(self, client):
        # A variant must sit on the same ground, or the comparison is worthless.
        base = make_scenario(client)
        fork = client.post(f"/api/v1/scenarios/{base['id']}/fork").json()
        assert fork["center_lat"] == base["center_lat"]
        assert fork["center_lng"] == base["center_lng"]
        assert fork["extent_m"] == base["extent_m"]

    def test_copies_the_city_rather_than_sharing_it(self, client):
        """
        The whole point of a fork is to change one and keep the other. A shared
        reference would silently defeat that.
        """
        base = make_scenario(client)
        fork = client.post(f"/api/v1/scenarios/{base['id']}/fork").json()

        client.patch(
            f"/api/v1/scenarios/{fork['id']}",
            json={"city": {"locations": [{"id": "a"}, {"id": "b"}], "roads": []}},
        )

        unchanged = client.get(f"/api/v1/scenarios/{base['id']}").json()
        assert len(unchanged["city"]["locations"]) == 1

    def test_takes_a_name(self, client):
        base = make_scenario(client)
        fork = client.post(
            f"/api/v1/scenarios/{base['id']}/fork", params={"name": "With bypass"}
        ).json()
        assert fork["name"] == "With bypass"

    def test_forking_nothing_is_404(self, client):
        assert client.post("/api/v1/scenarios/nope/fork").status_code == 404


def wait_for(job_id, client, timeout=10.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        body = client.get(f"/api/v1/jobs/{job_id}").json()
        if body["status"] in {"succeeded", "failed"}:
            return body
        time.sleep(0.02)
    raise AssertionError("job did not finish")


class TestJobs:
    def test_runs_and_returns_a_result(self, client):
        job = jobs.submit("test.add", {"a": 1}, lambda ctx: {"sum": 3})
        finished = wait_for(job.id, client)
        assert finished["status"] == "succeeded"
        assert finished["result"] == {"sum": 3}

    def test_records_a_failure_instead_of_hanging(self, client):
        def explode(ctx):
            raise ValueError("no good")

        job = jobs.submit("test.fail", {"n": 1}, explode)
        finished = wait_for(job.id, client)
        assert finished["status"] == "failed"
        assert "no good" in finished["error"]

    def test_reports_progress(self, client):
        def slow(ctx):
            ctx.progress(0.5, "halfway")
            return {"done": True}

        job = jobs.submit("test.progress", {"n": 2}, slow)
        finished = wait_for(job.id, client)
        assert finished["progress"] == pytest.approx(1.0)

    def test_identical_inputs_share_a_job(self, client):
        """Expensive work must not run twice because a UI re-rendered."""
        runs = []

        def count(ctx):
            runs.append(1)
            time.sleep(0.05)
            return {"runs": len(runs)}

        first = jobs.submit("test.dedup", {"same": True}, count)
        second = jobs.submit("test.dedup", {"same": True}, count)
        assert first.id == second.id

        wait_for(first.id, client)
        assert len(runs) == 1

    def test_different_inputs_do_not_share(self, client):
        a = jobs.submit("test.distinct", {"n": 1}, lambda ctx: {})
        b = jobs.submit("test.distinct", {"n": 2}, lambda ctx: {})
        assert a.id != b.id

    def test_key_ignores_dict_ordering(self):
        # Otherwise deduplication silently stops working the moment a caller
        # builds its payload in a different order.
        assert jobs.input_key({"a": 1, "b": 2}) == jobs.input_key({"b": 2, "a": 1})

    def test_force_reruns(self, client):
        runs = []
        first = jobs.submit("test.force", {"k": 1}, lambda ctx: runs.append(1) or {})
        wait_for(first.id, client)
        second = jobs.submit(
            "test.force", {"k": 1}, lambda ctx: runs.append(1) or {}, force=True
        )
        assert second.id != first.id

    def test_unknown_job_is_404(self, client):
        assert client.get("/api/v1/jobs/nope").status_code == 404


class TestClientSuppliedIds:
    def test_uses_the_id_it_was_given(self, client):
        response = client.post("/api/v1/scenarios", json={
            "id": "project-abc", "name": "Mine",
            "center_lat": 18.5, "center_lng": 73.8,
        })
        assert response.status_code == 201
        assert response.json()["id"] == "project-abc"

    def test_creating_the_same_id_twice_is_not_an_error(self, client):
        """Opening a project twice must not fail, and must not duplicate it."""
        payload = {
            "id": "project-idem", "name": "First",
            "center_lat": 1.0, "center_lng": 2.0,
        }
        first = client.post("/api/v1/scenarios", json=payload)
        second = client.post("/api/v1/scenarios", json={**payload, "name": "Second"})

        assert first.status_code == 201
        assert second.status_code == 201
        assert second.json()["id"] == "project-idem"
        # The original wins; a re-open is not an update.
        assert second.json()["name"] == "First"
