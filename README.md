# 3D City Planner

Plan a district on the ground it stands on. Lay out buildings and streets on real terrain, grade the steep ones to a gentle 4%, choose how each junction works, and watch traffic settle into the routes people would actually take. Everything runs and saves in your browser.

**Live demo:** [3d-city.pages.dev](https://3d-city.pages.dev/) (front end only; see [What runs where](#what-runs-where))

![React 18](https://img.shields.io/badge/React-18-149eca?logo=react&logoColor=white)
![Three.js r160](https://img.shields.io/badge/Three.js-r160-000?logo=three.js)
![TypeScript 5](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white)
![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)
![Docker](https://img.shields.io/badge/Docker-compose-2496ed?logo=docker&logoColor=white)
![Tests: Vitest + pytest](https://img.shields.io/badge/tests-Vitest%20%2B%20pytest-6e9f18?logo=vitest&logoColor=white)

---

## Contents

- [What it does](#what-it-does)
- [Quick start](#quick-start)
- [What runs where](#what-runs-where)
- [Configuration](#configuration)
- [Accessibility](#accessibility)
- [How it works](#how-it-works)
- [Project structure](#project-structure)
- [Testing](#testing)
- [Limits](#limits)
- [Deployment](#deployment)
- [Contributing](#contributing)
- [License](#license)

---

## What it does

**Site and ground**
- Pick the site on a map. Its latitude and longitude set the sun path, which side of the road traffic keeps to, and which terrain to fetch.
- Measured elevation loads with the project (AWS Terrarium tiles, about 30 m between samples over India). If it cannot be reached, the city stands on generated ground, different for every site.
- Upload your own elevation file, such as a drone survey, as a GeoTIFF in WGS 84 or UTM. The free data fills the ground around it, moved to match its heights.
- Rivers and lakes come with it, from the map: real ones on measured ground, a generated river on generated ground. Roads bridge them, and buildings cannot be placed in them.
- Turn on the street map to see the plan over the real place, to scale.
- Import the real streets and largest buildings from OpenStreetMap for a district (1 km across), a neighbourhood (2 km) or a ward (5 km), or start from a city or campus template laid out on a street grid.

**Streets and junctions**
- Streets come first and buildings stand in the blocks between them. Draw one by clicking its start, its bends and its end. It snaps to existing streets, forms a junction wherever it meets one, and is refused if a building is in the way, a bend is too sharp or two junctions would be too close.
- Click a street to change it: drag its points, add or remove bends, rename it, change its class, split it in two or delete it. Side streets that end on it follow, and junction choices are kept. Undo with Ctrl+Z.
- Streets follow the ground, with carriageway, kerbed footways and embankments.
- Streets steeper than 8% are flagged. Regrading puts them on fill at 4%, the most IRC:86-2018 allows in a city, with 3% at junctions and 2% at roundabouts, and curves over crests and through dips long enough to see and stop in. Bridge ramps count towards it. Banks are 1 in 3, or a retaining wall beside a building, and the fill is priced before you agree.
- Each crossing can run on signals, as a roundabout, as a bridge or as an underpass. Bridge spans lengthen with the crossing's skew; roundabouts size themselves to the buildings and junctions around them.

**Blocks and plots**
- The land inside each loop of streets is a block, and every block divides into plots that front a street. Boundaries run between the buildings already there; draw a street through a block and it becomes two.
- Pick a building type and the empty plots light up. Click one and the building stands at the building line, facing the street, made smaller if the plot is.
- Homes, schools and hospitals get a walled garden with a gate and a path to the door; shops and offices are paved to the footway.

**Traffic**
- Trips leave each building at the hour you choose, from occupancy curves by building type.
- Drivers re-route until nobody can save time by switching (user equilibrium, solved by Frank–Wolfe); a road slows as it fills along the BPR curve.
- Vehicles on screen follow the car in front (Intelligent Driver Model), so queues grow back from the stop line. They give way to whoever entered a junction or roundabout first, and never overlap. The signal lamps and the vehicles obey one controller.
- Rain and snow cut road capacity by Highway Capacity Manual adjustment factors.

**Indian road design checks**
- *Road checks* lists the streets and junctions outside the Indian Roads Congress codes, rule by rule, and takes you to each: steepness, bends and their banking, and how far a driver can see over crests, through dips and past buildings (IRC:86-2018), bridge ramps (IRC:SP:90-2023), junction slope, angle and spacing (IRC:SP:41-1994), roundabout size (IRC:65-2017) and footpath width (IRC:103-2022). Steep streets and blind crests can be regraded from the same panel.
- A selected street or junction shows its own findings. Nothing is blocked.

**View**
- Press `H`, or the button beside the camera bar, to hide the top bar and side panels and see only the city.

**Buildings, land and sun**
- Design buildings: floors, footprint, angle, facade and roof. Collision checks keep footprints and road corridors clear, and a solver finds the largest building that fits a plot.
- Each building is checked against a zoning code for floor area, height, cover and setbacks on its own plot.
- The sun sits where it really is for the site, date and hour, so shadows are the ones a building would cast.

**Looks**
- Cars, buses and lorries are modelled in code: lacquered paint, glass, turning wheels, brake lights that follow the driver model, headlight beams after dark, spray behind the wheels in rain, and snow on the roof.
- Roads show their use: polished tyre tracks, oil drips, cracks, patches, manhole covers, worn paint and painted kerbs. Traffic keeps its tracks clear of snow.
- People on the footways are modelled too: they walk in step with their pace, dress differently, put umbrellas up in rain, and have skin that softens the edge of a shadow.
- Rivers mirror the city, and shadows blur with distance from what casts them.
- Physically based materials for tarmac, paving, plaster and ground, generated in the shader, so there are no texture downloads. Rain wets them and leaves puddles; snow settles by slope.
- Procedural buildings: framed windows, cornices, balconies, rooftop tanks and solar panels, with rooms that light up at dusk.
- A sky with sun, moon and cloud that also lights the scene, haze that glows towards the sun, light shafts, and lamp beams at night.
- Trees and grass drawn in bulk and moved by wind on the graphics card.
- *High detail* turns the costliest effects off; the app does it by itself if the frame rate stays low.

**Versions, files and assistant**
- Save a version, change one thing, and compare travel time, floor area and earthworks. Restore any version, or duplicate the project.
- Export a plan to a file and open it in another browser.
- A planning assistant (Claude), available on request, works through the same tools you do: add a building, find the steepest streets, compare junction styles. It asks before it changes or removes anything already built, and its changes to streets and junctions can be undone.

---

## Quick start

### With Docker

Requirements: **Docker** with Compose.

```bash
git clone https://github.com/Inward17/3D-City.git
cd 3D-City
docker compose up --build
```

Open <http://localhost:8080>. The API and its docs are at <http://localhost:8000/docs>. The API's own data persists in the `planner-data` volume.

To turn on the planning assistant, put `ANTHROPIC_API_KEY=...` in a `.env` file next to `docker-compose.yml` before starting. Both ports are bound to `127.0.0.1`, so only this computer can reach them, and therefore only you can use the key. That binding is the only thing keeping it private: requests reach the server through nginx, so Docker turns off the server's own check that they come from this machine (`ASSISTANT_ALLOW_REMOTE`). Put a sign-in in front before opening the ports to anyone else.

### Without Docker

Requirements: **Node.js 22.13+**. For the planning assistant, **Python 3.13** as well.

```bash
git clone https://github.com/Inward17/3D-City.git
cd 3D-City/frontend
npm install
npm run dev
```

Open <http://localhost:5173>. Projects save in the browser (IndexedDB); there is no account and no sign-in.

To run the assistant's server as well:

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate          # Windows
# source .venv/bin/activate     # macOS / Linux
pip install -r requirements.txt
python run.py
```

It listens on <http://localhost:8000>, with API docs at <http://localhost:8000/docs>.

---

## What runs where

Everything but the planning assistant runs in the browser: the 3D view, layout, traffic, grading, sun, zoning, versions and plan files. The browser fetches four things itself, with no key: map tiles and rivers from OpenFreeMap, elevation from AWS Terrain Tiles, streets and buildings from the Overpass API when you import them, and the typefaces from Google Fonts. Each of those services sees the visitor's IP address, and the first three the area asked about.

The assistant needs the Python server in `backend/`, because it holds the API key. A site built without `VITE_API_BASE` shows a contact link in its place. The server also still has terrain, scenario and import endpoints, which the front end no longer uses.

---

## Configuration

**Front end** (`frontend/.env`, optional):

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_BASE` | `http://localhost:8000/api/v1` in development, none in a build | The assistant's server |
| `VITE_CONTACT_URL` | an email to the maintainer | Where "Contact us" goes: a page or a `mailto:` address |

**Local server** (`backend/.env`, optional):

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./data/city.db` | Scenario and job storage |
| `TERRAIN_ZOOM` | `13` | Terrarium tile zoom used for elevation |
| `ANTHROPIC_API_KEY` | none | Enables the planning assistant |
| `ASSISTANT_MODEL` | `claude-opus-5-5` | Model the assistant uses |
| `ASSISTANT_ALLOW_REMOTE` | `false`; `true` under Docker | The assistant only answers requests from this machine unless set |
| `CORS_ORIGINS` | `["http://localhost:5173", "http://localhost:4173"]` | Browser origins allowed to call the API |
| `ALLOWED_HOSTS` | `["localhost", "127.0.0.1"]` | Host names the API answers to; add the server's own if other machines use it |

In Docker the front end reaches the API through nginx at `/api`, so no CORS setup is needed there.

The API key stays on the server. It is never sent to the browser.

---

## Accessibility

What is in place:
- Light and dark themes, following the system setting until you choose one.
- Visible focus rings on buttons, links and form controls.
- Labels on icon-only buttons for screen readers.
- A skip-to-content link on the landing page.
- The landing page's animated site plan stops when the system asks for reduced motion, and pauses whenever it is off screen.
- Dialogs hold the focus, close with Escape and are announced as dialogs.
- Buttons that switch something on say whether it is on.
- Layouts reflow to a single column at phone width with no sideways scrolling.

Known gaps:
- The 3D scene itself is a canvas. A screen reader cannot read what is in it; the side panels (building details, intersections, analytics) carry the same information as text.
- Moving the camera needs a mouse, trackpad or touch.
- Colour carries meaning in the congestion overlay; it does not yet have a pattern or text alternative.

Reports of barriers are welcome as issues.

---

## How it works

```
Location ──► Terrain (heightfield, ~30 m)
                │
Streets   ──► Road network ──► Junctions (signals / roundabout / bridge / underpass)
                │                       │
                ▼                       ▼
         Corridor geometry       Traffic assignment (Frank–Wolfe, BPR)
         (carriageway, kerbs,           │
          footways, banks)              ▼
                │                Vehicles (IDM car following, one signal controller)
                ▼
          Ground stack: every surface ordered by height and depth bias,
          checked by an overlap audit test on real terrain
```

Design notes worth knowing:
- **Fill only.** Roads are never cut below the ground: the terrain mesh is sampled every 10 m, too coarse to hold a cutting, so hillside would be drawn over the carriageway.
- **The ground is the drawn mesh.** Heights are read from the same triangulated surface that is rendered, so nothing floats or sinks between samples.
- **One answer per question.** Junction levels, bridge spans, signal states and lane sides are each computed in one place and shared by everything that needs them.

---

## Project structure

```
3D-City/
├── frontend/                 React + Three.js app (Vite)
│   ├── src/
│   │   ├── components/       3D scene layers and UI panels
│   │   │   └── layers/       Roads, junctions, buildings, terrain, environment
│   │   ├── features/         Landing page, projects list, project forms
│   │   ├── hooks/            Network, traffic, terrain and assistant hooks
│   │   ├── lib/              Local storage and server clients
│   │   ├── render/           Shaders: surfaces, haze, noise, foliage
│   │   ├── store/            Zustand state
│   │   └── utils/            The models: roads, junctions, grading, traffic,
│   │                         signals, solar, zoning, terrain
│   ├── public/               Static files
│   ├── Dockerfile            Build, then serve with nginx
│   └── nginx.conf            SPA routing and the /api proxy
├── backend/                  FastAPI service
│   ├── app/                  Routes and services
│   ├── tests/                pytest suite
│   └── Dockerfile
├── docker-compose.yml        Both, on localhost:8080 and :8000
└── LICENSE
```

---

## Testing

```bash
cd frontend
npm run typecheck         # TypeScript
npm run lint              # ESLint
npm test                  # Vitest
npm run test:coverage

cd ../backend
pip install --require-hashes -r requirements-dev.txt
pytest                    # local server; add -m network for the tests that use public services
```

Notable suites:

| Suite | Covers |
|---|---|
| `groundStack.test.ts` | Every ground surface against every other: wrong-order and coplanar overlaps, for signals, roundabouts and bridges. Set `REAL_TERRAIN=<heightfield.f32>` to run it on measured ground. |
| `water.test.ts` | Shorelines, river beds and banks, bridges over water, no building in a river |
| `plots.test.ts` | Blocks, division into plots, siting and facing |
| `demFile.test.ts` | Elevation files: position, orientation, gaps, refusals, joining the ground around |
| `streets.test.ts` | Template grids, driving lines, T-junctions, rules for drawing a street |
| `editStreet.test.ts` | Rounded bends, reshaping, splitting, junction choices carried over |
| `roadNetwork.test.ts` | Network build, junction levelling, bridges, roundabouts, gradients |
| `irc.test.ts` | Indian road code limits: slopes, bends, sight distance, junctions, roundabouts, footpaths |
| `traffic.test.ts` | A full fleet driven for 150 s: no vehicle ever touches another, and none is stuck |
| `assignment.test.ts` | Equilibrium convergence, junction delay, weather |
| `roadGrading.test.ts` | Slope-limited profiles and earthworks |
| `signalController.test.ts` | One controller for lamps and vehicles |
| `solar.test.ts` | Sun position, shadow ratio, polar edge cases |

---

## Limits

- The numbers are estimates for comparing options. They do not replace a survey, a traffic count or an engineer's sign-off.
- Free elevation has about 30 m between samples over India: right for the slope across a site, too coarse for a kerb or a drain. An uploaded survey is averaged to the 10 m the ground is drawn at (20 m on a ward), so it gives true slopes and levels, not kerbs. It stays in the browser: an exported or copied plan does not carry it.
- The map says where water is, not how deep. River depth, bank height and bridge clearance are assumed, so this is not a flood model.
- The zoning rules are a generic code, not any city's regulations.
- The road checks use the codes' limits for flat ground and treat Main as a sub-arterial, Secondary as a collector and Local as a local street. Slopes are averaged over 40 m. Medians, camber and cycle tracks are not checked.
- A ward is heavy. With 1,000 streets and 10,000 buildings it takes about 25 seconds to load fully, and each street edit is followed by several seconds of pauses. On a site of more than 400 streets, the earthworks for regrading are not costed in advance. Far from the camera, buildings lose their window frames, trees become plain shapes, and vehicles and people are placed only near where you look.
- Projects live in the browser's storage. Clearing site data clears them too, so export the ones that matter.
- A map import is a starting point: streets that would put two junctions within 30 m are left out, which costs an old town about a quarter of its street length and a grid city next to nothing. At most 100 streets and the 600 largest buildings are kept for a district, 400 and 5,000 for a neighbourhood, 1,500 and 15,000 for a ward, and each building is drawn as the rectangle that fits it best, turned the way it really stands.

---

## Deployment

The front end is a static Vite build:

```bash
cd frontend
npm run build      # output in frontend/dist/
```

It runs on Cloudflare as a Worker that only serves files; `wrangler.jsonc` sends every path that is not a file to `index.html`, so client-side routes load directly. To set it up, create a Worker from the repository in the Cloudflare dashboard with:

| Setting | Value |
|---|---|
| Worker name | `3d-city-planner`, as in `wrangler.jsonc` |
| Root directory | `frontend` |
| Build command | `npm run typecheck && npm run lint && npm test && npm run build` |
| Deploy command | `npx wrangler deploy` |
| Build variable | `NODE_VERSION` = `22` (Wrangler needs 22.19 or newer) |

Every push to `main` is then checked, and goes live only if everything passes. Set `VITE_API_BASE` as a build variable only if you host the assistant's server.

---

## Contributing

1. Fork the repository and create a branch: `git checkout -b feat/your-change`
2. In `frontend/`, run `npm run typecheck`, `npm run lint` and `npm test`; in `backend/`, run `pytest`.
3. Open a pull request describing what changed and why. GitHub runs the same checks on it.

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).

Maps and water from [OpenFreeMap](https://openfreemap.org), © [OpenMapTiles](https://openmaptiles.org), data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Elevation from [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/).
