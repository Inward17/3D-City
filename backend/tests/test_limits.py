"""What the service refuses, limits and clears up after itself."""

import asyncio
import threading

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.api.routes import assistant as assistant_route
from app.core.config import settings
from app.core.guard import MAX_BODY_BYTES
from app.db.relational import SessionLocal
from app.db.tables import Job, JobStatus, Scenario
from app.main import app
from app.services import assistant, jobs
from app.services.osm import convert, overpass
from app.services.terrain import heightfield as hf
from app.services.terrain.tiles import TILE_PIXELS

SCENARIOS = "/api/v1/scenarios"


@pytest.fixture(scope="module")
def http():
    # Without the lifespan: leaving it stops the job runner the other tests use.
    from app.db.relational import init_relational_db

    init_relational_db()
    return TestClient(app, base_url="http://localhost")


def make(http, **extra):
    response = http.post(SCENARIOS, json={"name": "P", "center_lat": 18.5, "center_lng": 73.8, **extra})
    assert response.status_code == 201, response.text
    return response.json()["id"]


class TestGuard:
    def test_refuses_a_body_too_large_with_and_without_its_length(self, http):
        body = b'{"name": "' + b"x" * MAX_BODY_BYTES + b'"}'
        headers = {"content-type": "application/json"}
        assert http.post(SCENARIOS, content=body, headers=headers).status_code == 413
        assert http.post(SCENARIOS, content=iter([body]), headers=headers).status_code == 413

    @pytest.mark.parametrize("origin,allowed", [
        ("https://elsewhere.example", False), ("null", False),
        ("http://localhost:5173", True), ("http://localhost:8080", True), (None, True),
    ])
    def test_takes_changes_only_from_its_own_pages(self, http, origin, allowed):
        response = http.post(f"{SCENARIOS}/nope/fork", headers={"origin": origin} if origin else {})
        assert response.status_code == (404 if allowed else 403)


class TestScenarios:
    def test_null_and_odd_ids_are_refused_not_crashed_on(self, http):
        scenario = make(http)
        assert http.patch(f"{SCENARIOS}/{scenario}", json={"name": None}).status_code == 422
        assert http.patch(f"{SCENARIOS}/{scenario}", json={"description": ""}).json()["name"] == "P"
        assert http.get(f"{SCENARIOS}/..%5Csecret/terrain/meta").status_code == 422
        odd = {"id": "../x", "name": "P", "center_lat": 1, "center_lng": 1}
        assert http.post(SCENARIOS, json=odd).status_code == 422

    def test_deleting_lets_go_of_forks_and_files(self, http):
        base = make(http)
        fork = http.post(f"{SCENARIOS}/{base}/fork").json()["id"]
        binary, meta = hf.paths_for(settings.DATA_DIR, base)
        binary.parent.mkdir(parents=True, exist_ok=True)
        binary.write_bytes(b"x")
        meta.write_text("{}")
        http.delete(f"{SCENARIOS}/{base}")
        assert http.get(f"{SCENARIOS}/{fork}").json()["parent_id"] is None
        assert not binary.exists() and not meta.exists()

    def test_lists_in_pages_without_the_cities(self, http):
        make(http)
        make(http)
        first, second = (http.get(SCENARIOS, params={"limit": 1, "offset": n}).json() for n in (0, 1))
        assert len(first) == len(second) == 1 and first[0]["id"] != second[0]["id"]
        assert "city" not in first[0]


class TestJobs:
    def test_a_restart_closes_what_was_running(self, http):
        with SessionLocal() as session:
            session.add(Job(id="dead", kind="k", key=jobs.input_key({}), status=JobStatus.running))
            session.commit()
        jobs.fail_interrupted()
        assert jobs.get("dead").status is JobStatus.failed
        assert jobs.submit("k", {}, lambda ctx: {}).id != "dead"

    def test_the_queue_has_an_end(self, http, monkeypatch):
        monkeypatch.setattr(jobs, "MAX_WAITING", 1)
        jobs.fail_interrupted()
        go = threading.Event()
        try:
            jobs.submit("slow", {"n": 1}, lambda ctx: go.wait(10) and {})
            with pytest.raises(jobs.TooManyJobs):
                jobs.submit("slow", {"n": 2}, lambda ctx: {})
        finally:
            go.set()

    def test_an_import_leaves_a_plan_changed_meanwhile(self, http, monkeypatch):
        scenario = make(http)
        kept = {}
        monkeypatch.setattr(jobs, "submit", lambda kind, payload, fn, *a, **k: kept.update(run=fn) or Job(
            id="j", status=JobStatus.queued))
        elements = [
            {"type": "way", "id": 9, "nodes": [1, 2, 3, 4, 1], "tags": {"building": "yes"}},
            *({"type": "node", "id": i, "lat": 18.5 + a, "lon": 73.8 + b}
              for i, a, b in ((1, 0, 0), (2, 0, 2e-4), (3, 2e-4, 2e-4), (4, 2e-4, 0))),
        ]
        monkeypatch.setattr(overpass, "fetch", lambda *a, **k: elements)
        http.post(f"{SCENARIOS}/{scenario}/osm/import")
        http.patch(f"{SCENARIOS}/{scenario}", json={"city": {"mine": True}})
        with pytest.raises(RuntimeError, match="was changed"):
            kept["run"](jobs.JobContext("j"))
        with SessionLocal() as session:
            assert session.get(Scenario, scenario).city == {"mine": True}


class TestDateLine:
    def test_ground_runs_across_it(self):
        # Tiles numbered 0 (the far west of the map) lie just east of it.
        def fetch(tile):
            from tests.test_terrain import encode_terrarium
            return encode_terrarium(np.full((TILE_PIXELS, TILE_PIXELS), 10.0 if tile.x == 0 else 50.0))

        for lng in (179.9999, -179.9999):
            heights, _ = hf.build_heightfield(0.0, lng, 500, 11, 13, fetch)
            assert heights[5, 0] == pytest.approx(50, abs=0.1)
            assert heights[5, -1] == pytest.approx(10, abs=0.1)

    def test_neighbours_across_it_are_near(self):
        east, _ = convert.project(0, -179.999, 0, 179.999)
        assert east == pytest.approx(222, abs=2)

    def test_the_map_is_asked_for_both_sides(self):
        query = overpass.build_query(0, 180, 1000)
        assert ",180.000000);" in query and ",-180.000000," in query
        assert query.count('way["building"]') == 2
        assert overpass.build_query(0, 0, 1000).count('way["building"]') == 1


def test_the_map_is_asked_once_for_an_area(monkeypatch):
    asked = []
    monkeypatch.setattr(overpass, "_ask", lambda *a: asked.append(a) or [])
    overpass.fetch(1, 2, 300)
    overpass.fetch(1, 2, 300)
    assert len(asked) == 1
    overpass.fetch(1, 2, 300, fresh=True)
    assert len(asked) == 2


def test_a_failed_write_leaves_the_old_ground(tmp_path, monkeypatch):
    path = tmp_path / "a"
    path.write_bytes(b"old")

    def no_room(*_):
        raise OSError("no room")

    monkeypatch.setattr(hf.os, "replace", no_room)
    with pytest.raises(OSError):
        hf._replace(path, b"new")
    assert [p.name for p in tmp_path.iterdir()] == ["a"] and path.read_bytes() == b"old"


class TestAssistant:
    @pytest.fixture(autouse=True)
    def _ready(self, monkeypatch):
        monkeypatch.setattr(assistant_route, "_require_local", lambda request: None)
        assistant_route._started.clear()

    def ask(self, http, content):
        return http.post("/api/v1/assistant/messages", json={"messages": [{"role": "user", "content": content}]})

    def test_takes_words_and_tool_results_only(self, http, monkeypatch):
        async def respond(messages):
            return {"content": []}
        monkeypatch.setattr(assistant, "respond", respond)
        assert self.ask(http, [{"type": "tool_result", "tool_use_id": "a", "content": "{}"}]).status_code == 200
        picture = {"type": "image", "source": {"type": "url", "url": "https://example.com/a.png"}}
        assert self.ask(http, [picture]).status_code == 422
        assert self.ask(http, [{"type": "tool_result", "tool_use_id": "a", "content": [picture]}]).status_code == 422

    def test_gives_up_in_time_and_counts_turns(self, http, monkeypatch):
        async def respond(messages):
            await asyncio.sleep(5)
        monkeypatch.setattr(assistant, "respond", respond)
        monkeypatch.setattr(assistant, "TURN_SECONDS", 0.01)
        monkeypatch.setattr(assistant, "MAX_TURNS_PER_MINUTE", 1)
        assert self.ask(http, "hi").status_code == 504
        assert self.ask(http, "hi").status_code == 429


def test_ground_is_not_written_for_a_scenario_deleted_meanwhile(tmp_path):

    with pytest.raises(RuntimeError):
        hf.save(tmp_path, "gone", np.zeros((2, 2)), None, still_wanted=lambda: False)
    assert list(tmp_path.rglob("*")) == []


def test_a_known_area_does_not_wait_for_somebody_elses_question(monkeypatch):

    monkeypatch.setattr(overpass, "_ask", lambda *_: [{"id": 1}])
    overpass.fetch(18.5, 73.8, 500)
    with overpass._asking:
        # Would wait for ever if it queued.
        assert overpass.fetch(18.5, 73.8, 500) == [{"id": 1}]
