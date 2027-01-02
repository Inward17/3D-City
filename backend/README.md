# 3D City Planner — local server

FastAPI service behind the planning assistant. It also has terrain, scenario and
OpenStreetMap import endpoints, which the front end no longer uses: the browser
does that work itself.

## Run it

With Docker, from the repository root: `docker compose up --build` (see the main README). Without it:

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate          # Windows
# source .venv/bin/activate     # macOS / Linux
pip install -r requirements.txt
python run.py
```

Listens on <http://localhost:8000>. Interactive API docs at
<http://localhost:8000/docs>. No database server, Redis or API key is needed:
scenarios and jobs live in SQLite, elevation rasters in `data/`.

## Endpoints

All under `/api/v1`.

| Method and path | What it does |
|---|---|
| `GET /scenarios`, `POST /scenarios` | List (`limit`, `offset`; without the cities) and create scenarios |
| `GET /scenarios/{id}`, `PATCH /scenarios/{id}`, `DELETE /scenarios/{id}` | Read, update (including its buildings and roads) or delete a scenario |
| `POST /scenarios/{id}/fork` | Copy a scenario to try a change |
| `POST /scenarios/{id}/terrain/ingest` | Fetch elevation for the site (runs as a job) |
| `GET /scenarios/{id}/terrain/meta`, `GET /scenarios/{id}/terrain/heightfield` | Heightfield description and raw heights |
| `POST /scenarios/{id}/osm/import` | Import buildings and streets from OpenStreetMap (runs as a job) |
| `GET /jobs/{id}` | Progress of a terrain or OSM job |
| `GET /assistant/status`, `POST /assistant/messages` | Planning assistant |

`/docs` is the authoritative list, with request and response shapes.

## Configuration

Set in the environment or in `backend/.env`, which can start as a copy of `.env.example`. All optional.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./data/city.db` | Scenario and job storage |
| `DATA_DIR` | `./data` | Where elevation rasters are written |
| `TERRAIN_TILE_URL` | AWS Terrarium tiles | Elevation tile source |
| `TERRAIN_ZOOM` | `13` | Tile zoom; about 18 m per pixel, near the ~30 m source data |
| `OVERPASS_URL` | `https://overpass-api.de/api/interpreter` | OpenStreetMap query service |
| `ANTHROPIC_API_KEY` | none | Turns the assistant on |
| `ASSISTANT_MODEL` | `claude-opus-5-5` | Model the assistant uses |
| `ASSISTANT_ALLOW_REMOTE` | `false` | The assistant only answers this machine unless set |
| `CORS_ORIGINS` | `["http://localhost:5173", "http://localhost:4173"]` | Browser origins allowed to call the API (JSON list) |
| `ALLOWED_HOSTS` | `["localhost", "127.0.0.1", "[::1]"]` | Host names the API answers to; add the server's own if other machines use it |

The API key never leaves the server.

## Layout

```
app/
├── main.py              App, CORS, routers
├── core/config.py       Settings
├── core/guard.py        Body size, and who may ask for changes
├── db/                  SQLAlchemy tables and session
├── api/routes/          scenarios, terrain, osm, jobs, assistant
└── services/
    ├── terrain/         Tile fetch, decode, heightfield
    ├── osm/             Overpass query, conversion to buildings and roads
    ├── jobs.py          Background job runner
    └── assistant.py     Claude tool loop
tests/                   pytest; never touches data/
```

## Tests

```bash
pytest
```

Install `requirements-dev.txt` first. `tests/conftest.py` points the database
and data directory at a temporary folder, so the suite never writes to `data/`.
Tests that fetch real tiles are skipped; run them with `pytest -m network`.

## Dependencies

`requirements.in` lists what the service imports. `requirements.txt` is written
from it, with every version and hash; the commands are at the top of the former.

## What it refuses

- Bodies over 2 MB, and changes asked for by pages of other sites.
- More than 20 jobs waiting. Jobs cut off by a restart are marked failed.
- More than 30 assistant turns a minute, or one longer than 240 seconds.
- An OpenStreetMap import over a plan changed since it was asked for. Map data
  is kept for an hour; `force=true` asks again.
