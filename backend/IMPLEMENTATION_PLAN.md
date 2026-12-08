# Backend: real data, real models

Implementation plan for turning the simulator into something whose numbers can
be defended. Written against the repository as it stands in this branch.

---

## 0. The honest framing, first

The brief says "real ML algorithms". Most of what makes this system credible is
**not** machine learning, and pretending otherwise would produce a worse product:

| Problem | Right tool | Not |
|---|---|---|
| Traffic equilibrium | Convex optimisation (Frank–Wolfe) — already built | A neural net |
| Terrain | Measured elevation data (DEM) | Generated noise |
| Buildings, roads | OpenStreetMap / cadastral data | Procedural templates |
| Buildable area | Computational geometry + rules | Learned segmentation |
| Sun, shadows | Astronomy — already built | Anything learned |
| Trip **rates** | Statistical estimation from observed counts | Fixed textbook constants |
| Destination/mode **choice** | Discrete choice models (logit) | Hand-tuned weights |
| Interactive what-if at scale | **Surrogate model (GNN)** | Re-running the exact solver |
| Footprints where no OSM exists | **Segmentation from imagery** | Manual tracing |

ML earns its place in exactly four spots (§5). Everywhere else it would replace
a conservation law with a guess, and a planning tool that violates conservation
of vehicles is worthless regardless of how good its R².

**The governing rule for this whole plan:** physics and constraints stay
deterministic; ML estimates *parameters* and *accelerates search*. Never let a
learned model output a quantity that must balance.

---

## 1. Where we are

**Backend** (`backend/`) — FastAPI + MongoDB (motor/beanie). Auth, project CRUD,
and `project_generator.py`: hardcoded building templates placed on a radial
layout. No geospatial libraries, no ML libraries, no solver. **Entirely unused
by the frontend**, which persists to `localStorage`.

**Frontend** already contains a credible deterministic core, all pure and tested
(459 tests):

- `utils/terrain.ts` — synthetic heightfield, slope, gradient, cut/fill, raycast
- `utils/roadNetwork.ts` — routed centre-lines, crossings, bridge elevation
- `utils/tripModel.ts` — gravity distribution, Dijkstra on driving time
- `utils/assignment.ts` — link capacity, BPR, Frank–Wolfe user equilibrium,
  junction delay, weather and gradient effects
- `utils/solar.ts` — real solar position from latitude and day of year
- `utils/cityMetrics.ts` — occupancy model

This is the asset. The plan is **not** to rewrite it in Python — it is to feed
it real data and add the layers it cannot host in a browser.

---

## 2. Target architecture

```
                    ┌──────────────────────────────┐
  Browser  ◄──REST──┤  FastAPI (sync endpoints)    │
     │              │  - projects, scenarios       │
     │              │  - tile/extract serving      │
     │              └──────────────┬───────────────┘
     │                             │
     │              ┌──────────────▼───────────────┐
     └──tiles/──────┤  PostGIS  (vector + raster)  │
        extracts    │  - DEM, OSM, parcels, census │
                    └──────────────┬───────────────┘
                                   │
                    ┌──────────────▼───────────────┐
                    │  Celery workers (long jobs)  │
                    │  - ingest, assignment,       │
                    │    calibration, training     │
                    └──────────────────────────────┘
```

### Decision: move to PostGIS

MongoDB is the wrong store here and should be replaced before anything else is
built on it. Everything in this system is spatial: "buildings within this
bbox", "parcels intersecting this polygon", "elevation over this window",
"roads within 50 m of this line". PostGIS does these with an index; Mongo's
geo support does not extend to rasters at all, and DEM tiles are rasters.

Keep Mongo only if the project must ship without a migration — in which case
store geometry in PostGIS anyway and let Mongo keep user/project documents.
Running both is worse than migrating.

### Decision: two-tier compute

- **Interactive** (< 100 ms): served from precomputed extracts, run in the
  browser by the existing TypeScript modules.
- **Authoritative** (seconds to minutes): Celery jobs — full assignment,
  calibration, optimisation. Results cached per scenario hash.

The frontend must never block on the second tier. Job submit → poll → patch in
results.

---

## 3. Data layer — the "real data" part

Each source below replaces something currently invented.

### 3.1 Terrain (replaces `elevationAt`'s sine waves)

| | |
|---|---|
| Source | Copernicus DEM GLO-30 (global, 30 m, free) → national LiDAR where available (UK 1 m, India CartoDEM 30 m) |
| Format | Cloud-Optimised GeoTIFF in object storage; `raster2pgsql` into PostGIS for analysis |
| Library | `rasterio`, `rioxarray`, `pyproj` |
| Output to client | A resampled heightfield patch for the project bbox — see §6 |

Derived rasters computed once per project at ingest:

- **Slope / aspect** — `numpy` gradient on the DEM
- **Hillshade** — replaces the baked cartographic shading
- **Flow accumulation + TWI** — `richdem` or `pysheds`. This is what gives real
  drainage analysis: where water collects, which plots flood.
- **Cut/fill** — already implemented client-side; keep, now over real ground

**Acceptance:** for a known site, sampled elevations match an independent source
(e.g. Open-Elevation) within the DEM's stated vertical error.

### 3.2 Buildings and roads (replaces the hardcoded templates)

| | |
|---|---|
| Source | OpenStreetMap via Overpass API or Geofabrik extracts |
| Library | `osmnx` (network + footprints), `pyrosm` (fast PBF parsing) |
| Roads | `highway=*` → class, `lanes`, `maxspeed`, `oneway`, `junction` |
| Buildings | footprint polygon, `building:levels`, `height`, `building=*` → use class |

This is a substantial upgrade to the road model: real networks have **turns**,
one-way streets and true junction nodes. The current model has roads between
building centres and almost no genuine intersections — the structural weakness
I flagged earlier. Real OSM geometry fixes it at the source.

`osmnx` also gives the graph directly, with `u,v,key` edges — map this onto the
existing `Link` structure in `assignment.ts`.

### 3.3 Free / buildable area (new capability)

Not a single dataset — a computed layer, which is why it belongs on the server:

```
buildable = parcel
          − building footprints (+ setback)
          − road corridors (+ verge)
          − water, protected land, easements
          − slope > threshold
          − flood extent (from TWI or published flood maps)
```

`shapely` / `geopandas` for the boolean ops; store the result as a polygon per
parcel with an attached area and a **buildability score** (§4.3).

**This is the single most valuable new output** for a planning tool: "where can
I actually build, how much of it is there, and what is it worth".

### 3.4 Population and employment (replaces the occupancy curves)

| | |
|---|---|
| Population | WorldPop 100 m raster (global) or national census at output-area level |
| Employment | OSM POIs as a weak proxy; national business registers where available |
| Trip rates | NHTS / national travel survey; ITE Trip Generation as fallback |

The current `occupancyFactor` curves are stated assumptions with no empirical
basis. Real population rasters give productions; POI/employment gives
attractions. This is the input to §5.1.

### 3.5 Weather (replaces the three-state toggle)

| | |
|---|---|
| Historical | ERA5 reanalysis via Copernicus CDS — hourly, 1979–present |
| Forecast | Open-Meteo (free, no key) |

The project already stores `center_lat`/`center_lng`. Real climate normals give
rainfall frequency, wind rose and temperature distribution for the actual site,
which turns the existing weather→capacity coupling from a demo into an annual
risk figure: *"this junction fails on the 8% of days with heavy rain"*.

### 3.6 Ground truth for calibration (without this, nothing can be validated)

- Traffic counts: national count APIs, or user-uploaded CSV
- Speeds: HERE/TomTom APIs, or Uber Movement style open data
- Transit: GTFS feeds

**Everything in §5 depends on this.** A model with no observations cannot be
calibrated and its outputs should be labelled as scenario comparison only.

---

## 4. Deterministic model layer

Built server-side in Python, mirroring and extending the TypeScript.

### 4.1 Network model
Real graph from OSM. Add **turn penalties** and **junction delay** at node
level (currently only mid-span crossings are modelled). Signal timings from
Webster or, where known, actual controller data.

### 4.2 Four-step demand model
The frontend has steps 1, 2 and 4. Add step 3:

1. **Generation** — trips per zone from population/employment (§5.1 calibrates)
2. **Distribution** — gravity, or destination choice logit
3. **Mode choice** — *new*: multinomial logit over car / transit / walk / cycle,
   with utility from travel time, cost, and parking. Needs GTFS for transit
   skims. This is what lets the tool answer "what if we add a bus lane".
4. **Assignment** — port `assignment.ts`; upgrade Frank–Wolfe to bi-conjugate
   FW for faster convergence on large networks.

### 4.3 Site suitability
Weighted overlay over: slope, aspect (solar gain), flood risk, accessibility
(from the network skims), distance to services, existing land use. Output a
raster score plus a ranked list of candidate parcels. Start with explicit
weights the user can see and edit — replaced by §5.4 only once there is data to
learn from.

### 4.4 Environmental
- **Shadow study** — already have solar position; add ray-cast shadow volumes
  over the real building set, report hours-of-sun per facade and per open space
- **Urban heat island** — surface-type raster (roof/asphalt/vegetation/water)
  → simple energy balance. Cheap and directly actionable.
- **Wind** — honest note: proper pedestrian wind comfort needs CFD, which is
  out of scope. Offer a *qualitative* wind-shadow heuristic and label it as such,
  or integrate an external CFD service later.

---

## 5. Where ML actually goes

Ranked by value-to-risk. Each has: method, training data, and — critically —
what it is not allowed to do.

### 5.1 Trip generation calibration ★ do first
**Problem** — fixed trip rates per land use are the weakest assumption in the
whole model.
**Method** — gradient boosting (`LightGBM`) predicting trips/hour from
[floor area, use class, population density, employment density, transit
accessibility, parking supply].
**Training data** — observed counts (§3.6) + land-use features.
**Constraint** — output feeds *generation only*. Conservation is enforced
downstream by the assignment, which is deterministic.
**Acceptance** — beats fixed ITE rates on held-out zones by RMSE; **split by
geography, never randomly** (spatial autocorrelation makes a random split
wildly optimistic).

### 5.2 OD matrix estimation from counts ★ do second
**Problem** — the gravity model is an assumption; real OD is unobserved.
**Method** — classic inverse problem: find the OD matrix that (a) reproduces
observed link counts under assignment and (b) stays close to a prior. Solve
by bi-level optimisation or Bayesian estimation (`PyMC`).
**Why it matters** — this is how real transport models are built. It turns the
prior gravity matrix into something anchored to measurement.
**Acceptance** — **GEH < 5 on ≥ 85% of counted links**, the industry criterion.

### 5.3 Assignment surrogate ★★ the enabling one
**Problem** — equilibrium assignment takes seconds. Any *search over layouts*
needs thousands of evaluations, so it's infeasible exactly.
**Method** — Graph Neural Network (`PyTorch Geometric`): node/edge features
(capacity, free-flow time, gradient, junction type, demand) → link volumes.
Trained on tens of thousands of exact assignment runs over perturbed networks
(generate the training set with the solver you already have — this is the rare
case where training data is free and unlimited).
**Payoff** — milliseconds per evaluation. This unlocks:
- interactive what-if as the user drags a building
- genuine **optimisation**: search layouts/junction types against an objective
**Constraint** — surrogate for *search*, exact solver for *verification*.
Every result shown as a final answer must be re-run exactly.
**Acceptance** — top-k link rankings agree with exact; ≥100× speedup; and the
optimisation loop's chosen designs verify as improvements under the exact model.

### 5.4 Learned suitability (replaces hand-weighted MCDA)
**Method** — positive-unlabelled learning on where development *actually*
happened, given the physical features. Reveals implicit preferences rather than
imposing the analyst's guesses.
**Risk** — learns historical bias, including discriminatory patterns. Must be
presented alongside the explicit-weight model, never instead of it.

### 5.5 Building footprint extraction (only where OSM is sparse)
**Method** — segmentation (Segment Anything, or a U-Net on satellite tiles) →
polygonise → regularise. Use `SAM` zero-shot before training anything.
**Only worth it** for sites with poor OSM coverage. Check coverage first.

### 5.6 Short-term traffic forecasting (needs sensors — likely defer)
ST-GNN over sensor time series. Genuinely useful for "real-time forecasting",
but requires a live sensor feed the project does not have. **Do not build until
a data source exists.**

### Explicitly not recommended
- **LLM-generated city layouts.** Plausible-looking, unvalidatable, and the
  physical models already give a better objective to optimise against.
- **End-to-end learned traffic simulation.** Loses conservation, unfalsifiable,
  strictly worse than the solver already written.

---

## 6. Frontend integration — the constraint that shapes everything

`elevationAt(x, z)` is called **synchronously, ~90,000 times** just to build the
ground mesh, plus once per road sample, per tree, per lamp, per raycast step. It
cannot become a network call. Same for the road network: `buildRoadNetwork` runs
on every design edit.

**Therefore the backend ships data, not answers, to the interactive tier:**

```
GET /api/v1/projects/{id}/terrain     → Float32 heightfield + bbox + spacing
GET /api/v1/projects/{id}/network     → nodes, links, geometry (GeoJSON)
GET /api/v1/projects/{id}/parcels     → buildable polygons + scores
POST /api/v1/projects/{id}/assign     → job id     (authoritative tier)
GET  /api/v1/jobs/{job}               → status / result
```

Client-side, `terrain.ts` changes from *generating* heights to *sampling* the
delivered field:

```ts
// Same signature — every caller is unchanged.
export function elevationAt(x: number, z: number): number {
  return heightfield ? sampleBilinear(heightfield, x, z) : syntheticFallback(x, z);
}
```

**This is the key insight for the migration:** because the existing modules are
pure functions behind narrow signatures, real data can be swapped in behind
them without touching the renderer, the trip model or the assignment. Keep the
synthetic generator as the offline/demo fallback.

The Python and TypeScript assignment implementations must agree. Add a
**cross-language conformance test**: fixed network JSON → both solvers → link
volumes within tolerance. Without it they will silently diverge, which is the
single most likely long-term failure of this architecture.

---

## 7. Validation regime

Non-negotiable, and the thing that separates a forecast from a picture.

- **Geographic cross-validation** for every learned model. Never random splits.
- **GEH statistic** for assigned vs observed link flows (< 5 on 85% of links).
- **Backtesting**: hold out a year, predict it, compare.
- **Sensitivity analysis**: report which inputs each output is most fragile to.
- **Every number in the UI carries provenance**: measured / modelled /
  assumed, with the error bar where one exists.

A model without an error bar must be labelled a scenario comparison, not a
forecast.

---

## 8. Phases

| Phase | Deliverable | Acceptance | Rough effort |
|---|---|---|---|
| **1. Foundation** | PostGIS, Celery, job API, scenario model, Alembic migrations | A scenario can be forked, stored, retrieved | 1–2 wks |
| **2. Terrain** | DEM ingest, derived rasters, heightfield endpoint, client sampler | Real elevations within DEM error; frontend renders real ground | 1–2 wks |
| **3. OSM** | Road + building ingest, real network graph, replaces templates | A real place loads and looks like itself | 2 wks |
| **4. Buildable area** | Parcel geometry, exclusion stack, area + score | Areas reconcile against manual GIS measurement | 1–2 wks |
| **5. Assignment (server)** | Port + extend, cross-language conformance test | TS and Python agree within tolerance | 2 wks |
| **6. Calibration** | Count ingest, OD estimation (§5.2), trip-rate model (§5.1) | GEH < 5 on 85% of counted links | 3–4 wks |
| **7. Mode choice** | GTFS skims, logit model | Mode shares match survey within a few points | 2–3 wks |
| **8. Surrogate** | GNN + training pipeline over solver-generated data | ≥100× speedup, top-k agreement | 3–4 wks |
| **9. Optimisation** | Layout/junction search using surrogate, exact verification | Proposed schemes verify as improvements | 2–3 wks |
| **10. Environment** | Shadow study, heat island | Shadows match a known reference case | 2 wks |

Phases 1–5 are prerequisites and contain no ML. **That ordering is deliberate:**
ML trained on synthetic data would learn the synthetic generator, not the world.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| No ground-truth counts available | Phases 1–5 still deliver; label outputs "comparative, uncalibrated" and say so in the UI |
| TS and Python solvers diverge | Cross-language conformance test in CI from day one |
| Surrogate trusted as an answer | Architecturally forbid it: exact verification before any result is shown |
| OSM coverage poor at the site | Check coverage during phase 3; §5.5 only if genuinely needed |
| Scope: CFD, real-time sensors | Explicitly out until a data source exists |
| Learned suitability encodes historic bias | Always show the explicit-weight model alongside |

---

## 10. Immediate next three

1. Stand up PostGIS + Celery alongside the existing FastAPI app; add the
   scenario model (fork/compare), which the product needs regardless.
2. DEM ingest for one real site end to end, and swap `elevationAt` to sample it.
   This proves the whole "backend ships data, frontend stays interactive"
   contract on the smallest possible slice.
3. Write the cross-language conformance test *before* porting the assignment.
