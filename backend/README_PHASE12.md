# Phases 1 & 2 — scenarios, jobs, and real terrain

## Run it

```bash
cd backend
python -m venv .venv && .venv/Scripts/python -m pip install -r requirements.txt
.venv/Scripts/python -m uvicorn app.main:app --reload --port 8000
```

No database, no Redis, no API keys. SQLite and the filesystem are the defaults;
`MONGODB_URL` is now optional, so the legacy project endpoints simply switch off
when it is unset instead of preventing startup.

## Try it

```bash
# A real place
curl -X POST localhost:8000/api/v1/scenarios -H 'content-type: application/json' \
  -d '{"name":"Pune baseline","center_lat":18.5204,"center_lng":73.8567,"extent_m":1200}'

# Fetch its real elevation (returns a job id)
curl -X POST localhost:8000/api/v1/scenarios/<id>/terrain/ingest

curl localhost:8000/api/v1/jobs/<job_id>
curl localhost:8000/api/v1/scenarios/<id>/terrain/meta
```

## Tests

```bash
.venv/Scripts/python -m pytest tests -q          # all 55
.venv/Scripts/python -m pytest tests -q -k "not real and not end_to_end"   # offline only
```

`test_terrain_real.py` and `test_end_to_end.py` need the internet; everything
else runs offline against a synthetic tile source.

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./data/city.db` | Point at Postgres for anything shared |
| `DATA_DIR` | `./data` | Heightfields land here |
| `TERRAIN_ZOOM` | `13` | ~18 m/px; matches the ~30 m source |
| `SECRET_KEY` | random per process | **Set this in any real deployment** |
| `MONGODB_URL` | unset | Legacy endpoints off when absent |
