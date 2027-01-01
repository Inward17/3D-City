import { create } from 'zustand';
import { Location, Road, ZoneType, BuildingDesign } from '../types/city';
import { localRepo, newId } from '../lib/localRepo';
import { clampDesignToNeighbours, footprintOf, footprintsIntersect, isPlacementClear } from '../utils/buildingCollision';
import { buildingOn, PlanPoint, streetKeepOuts, streetLength } from '../utils/streets';
import { editProblem, streetProblem, streetProblems, TOO_SHORT } from '../utils/drawStreet';
import { carryStyles, cornersOf, reshapeStreet, roundCorners, splitStreet } from '../utils/editStreet';
import { getEffectiveDimensions } from '../utils/buildingDimensions';
import { dayOfYear as currentDayOfYear } from '../utils/solar';
import { terrainEpoch, groundEpoch, setEarthworks, Earthwork } from '../utils/terrain';
import { DriveOn, driveSideAt } from '../utils/drivingSide';

import type { CrossingStyle } from '../utils/roadCrossings';
import * as THREE from 'three';
import type { OrbitControls } from 'three-stdlib';

/** What ground the viewer is currently standing on. */
export type TerrainStatus =
  | { state: 'synthetic' }
  | { state: 'loading' }
  | {
      state: 'measured'; source: string; relief: number; datum: number; note: string;
      /** Name of the elevation file given to this project, if it has one. */
      file?: string;
    }
  | { state: 'error'; message: string };


export type CameraPreset = 'isometric' | 'aerial' | 'walkthrough' | 'cinematic' | 'free';

/**
 * Implemented by the in-scene camera rig (SmoothCameraControls) and registered
 * with the store on mount. The store owns the *intent* (which preset is active);
 * the controller owns the actual three.js transitions.
 */
export interface CameraController {
  animateToPreset: (preset: CameraPreset) => void;
  flyToLocation: (
    position: [number, number, number],
    offset?: [number, number, number]
  ) => void;
}

interface CameraState {
  preset: CameraPreset;
  isAnimating: boolean;
  camera: THREE.Camera | null;
  controls: OrbitControls | null;
}

/** Palette used for user-placed buildings so they don't all come out the same blue. */
const BUILDING_TYPE_COLORS: Partial<Record<Location['type'], string>> = {
  Building: '#60a5fa',
  Hospital: '#f87171',
  School: '#fbbf24',
  Library: '#a78bfa',
  Museum: '#c084fc',
  Hotel: '#38bdf8',
  Restaurant: '#fb923c',
  Cafe: '#f59e0b',
  Shop: '#34d399',
  Park: '#4ade80'
};

/** Where each kind of building belongs, the likeliest first. */
const ZONES_FOR: Partial<Record<Location['type'], ZoneType[]>> = {
  Hospital: ['healthcare', 'clinic'],
  School: ['education', 'research'],
  Library: ['education', 'research', 'government'],
  Museum: ['education', 'government', 'commercial'],
  Hotel: ['commercial', 'conference'],
  Restaurant: ['commercial', 'cafeteria'],
  Cafe: ['commercial', 'cafeteria'],
  Shop: ['commercial'],
  Park: ['green', 'residential']
};

export type GraphicsQuality = 'high' | 'low';
export type WaterStatus = 'generated' | 'loading' | 'mapped' | 'none' | 'unreachable';

const GRAPHICS_KEY = 'graphicsQuality';
export function hasChosenGraphics(): boolean {
  try {
    return localStorage.getItem(GRAPHICS_KEY) !== null;
  } catch {
    return false;
  }
}
function storedGraphics(): GraphicsQuality {
  try {
    return localStorage.getItem(GRAPHICS_KEY) === 'low' ? 'low' : 'high';
  } catch {
    return 'high';
  }
}

/** The streets as they stood before a change to them. */
interface StreetSnapshot {
  locations: Location[];
  roads: Road[];
  crossingStyles: Record<string, CrossingStyle>;
  gradedRoads: string[];
}

/** Changes to streets that can be taken back. */
const HISTORY = 50;

/**
 * Can the last change to the streets be undone? Not once a building has gone up
 * or grown: it may stand where the street was.
 */
export const canUndoStreets = (s: Pick<CityStore, 'locations' | 'streetHistory'>): boolean =>
  s.streetHistory.length > 0 && s.streetHistory[s.streetHistory.length - 1].locations === s.locations;

interface CityStore {
  selectedLocation: Location | null;
  setSelectedLocation: (location: Location | null) => void;
  locations: Location[];
  setLocations: (locations: Location[]) => void;
  roads: Road[];
  setRoads: (roads: Road[]) => void;
  timeOfDay: number;
  setTimeOfDay: (time: number | ((prev: number) => number)) => void;
  weather: 'clear' | 'rain' | 'snow';
  setWeather: (weather: 'clear' | 'rain' | 'snow') => void;
  /** Colour the roads by how much of their capacity is used. */
  showCongestion: boolean;
  /** Draw a contour line on the ground every five metres. */
  showContours: boolean;
  setShowContours: (show: boolean) => void;
  /**
   * How much the renderer spends on looks. 'low' drops the effects a weak GPU
   * struggles with; the city, and every number about it, is the same.
   */
  graphics: GraphicsQuality;
  setGraphics: (graphics: GraphicsQuality) => void;
  /** Where the water on the ground came from. */
  water: WaterStatus;
  /** Announce that the ground module has changed underneath its users. */
  setWaterStatus: (water: WaterStatus) => void;
  /**
   * The Intersections list is open, so the pickable crossing markers are shown.
   *
   * Lives here rather than in CityViewer because the marker is drawn in the 3D
   * scene and the panel that gives it a purpose is in the DOM. Left as local
   * state, the markers had no way to know and so were simply always on — a ring
   * and an eight-metre post at every crossing, drawn with depth testing off so
   * they showed through the trees and buildings in front of them.
   */
  showIntersections: boolean;
  setShowCongestion: (show: boolean) => void;
  setShowIntersections: (show: boolean) => void;
  /**
   * Site latitude, degrees north. Drives the sun's height and path, so it
   * decides how long a shadow is and how long the day lasts.
   */
  latitude: number;
  setLatitude: (latitude: number) => void;
  /**
   * Site longitude, degrees east.
   *
   * Carried alongside the latitude because the two together decide which side
   * of the road the place drives on — a question a plan of Pune and a plan of
   * New York cannot both answer the same way.
   */
  longitude: number;
  setLongitude: (longitude: number) => void;
  /** Which side traffic keeps to here. Derived, never set directly. */
  driveOn: DriveOn;
  /** Day of the year being studied, 1-366. */
  dayOfYear: number;
  setDayOfYear: (day: number) => void;
  /**
   * Bumped whenever the ground changes.
   *
   * Geometry derived from elevation is cached hard — the ground mesh, the road
   * network, the assignment. They key off this so that loading measured
   * terrain rebuilds what was already built from the synthetic surface,
   * instead of only affecting future calls.
   */
  terrainEpoch: number;
  /**
   * Version of the ground *as built* — natural terrain plus road earthworks.
   * Anything standing on the ground keys on this; road routing keys on
   * `terrainEpoch`, so the two cannot invalidate each other in a loop.
   */
  groundEpoch: number;
  applyEarthworks: (works: Earthwork[]) => void;
  terrain: TerrainStatus;
  setTerrainStatus: (status: TerrainStatus) => void;
  /**
   * Multiplier on modelled traffic demand. 1 = the demand implied by the
   * buildings present; 0 clears the roads; 2 doubles it.
   */
  trafficRate: number;
  setTrafficRate: (rate: number) => void;
  showGeoMap: boolean;
  setShowGeoMap: (show: boolean) => void;
  isPlacingBuilding: boolean;
  setIsPlacingBuilding: (isPlacing: boolean) => void;
  isPlacingRoute: boolean;
  setIsPlacingRoute: (isPlacing: boolean) => void;
  buildingTypeToPlace: Location['type'] | null;
  setBuildingTypeToPlace: (type: Location['type'] | null) => void;
  /** `size` when it is built smaller than its type usually is. */
  addBuilding: (position: [number, number, number], name: string, size?: { width: number; depth: number; angle?: number }) => Promise<void>;
  removeLocation: (locationId: string) => Promise<void>;
  /** Apply design edits (footprint, floors, colour, roof) to a building. */
  updateLocationDesign: (locationId: string, design: Partial<BuildingDesign>) => void;
  /** Road class applied to the next route drawn. */
  roadTypeToPlace: Road['type'];
  setRoadTypeToPlace: (type: Road['type']) => void;
  /** The points of the street being drawn, so far. */
  routePoints: PlanPoint[];
  setRoutePoints: (points: PlanPoint[]) => void;
  /** Why the last street picked could not be built, for the person drawing it. */
  routeProblem: string | null;
  /** A point picked on the ground in route mode: the start, a bend, or the end. */
  pickRoutePoint: (point: PlanPoint) => Promise<void>;
  /** Build the street drawn so far. */
  finishRoute: () => Promise<void>;
  /** Build a street with these corners. Returns it, or why it cannot be built. */
  addStreet: (corners: PlanPoint[], type: Road['type'], name?: string) => Promise<Road | string>;
  /** Street whose panel and handles are showing. */
  selectedRoad: string | null;
  setSelectedRoad: (roadId: string | null) => void;
  /** The next click on the selected street cuts it in two there. */
  isSplittingRoad: boolean;
  setIsSplittingRoad: (isSplitting: boolean) => void;
  /** Why the last change to the selected street was refused. */
  roadProblem: string | null;
  /** Move a street's corners, or change its class. Refused changes leave it be. */
  editRoad: (roadId: string, change: { corners?: PlanPoint[]; type?: Road['type'] }) => void;
  renameRoad: (roadId: string, name: string) => void;
  splitRoad: (roadId: string, at: PlanPoint) => void;
  removeRoad: (roadId: string) => void;
  streetHistory: StreetSnapshot[];
  undoStreets: () => void;
  fetchProjectData: (
    projectId: string,
    modelType?: 'planning' | 'corporate',
    sectors?: string[]
  ) => Promise<void>;
  loading: boolean;
  /** Project currently open in the viewer; needed to persist placements. */
  currentProjectId: string | null;
  /** What could not be saved, until the user has seen it. */
  saveProblem: string | null;
  /** Sectors the viewer is showing; new buildings adopt the first of these. */
  activeSectors: string[];
  setActiveSectors: (sectors: string[]) => void;
  /** How each road crossing is resolved, keyed by crossingKey(). */
  crossingStyles: Record<string, CrossingStyle>;
  setCrossingStyle: (key: string, style: CrossingStyle) => void;
  /**
   * Roads cut and filled to a buildable gradient rather than left following
   * the raw hillside. Empty means every road hugs the ground, which is the
   * state of any project that predates regrading.
   */
  gradedRoads: string[];
  setGradedRoads: (roadIds: string[]) => void;
  /** Crossing currently selected in the viewer, if any. */
  selectedCrossing: string | null;
  setSelectedCrossing: (key: string | null) => void;
  flyToLocation: (location: Location) => void;
  // Camera controls state
  cameraState: CameraState;
  cameraController: CameraController | null;
  setCameraRefs: (camera: THREE.Camera | null, controls: OrbitControls | null) => void;
  registerCameraController: (controller: CameraController | null) => void;
  setCameraTransitioning: (isAnimating: boolean) => void;
  animateToPreset: (preset: CameraPreset) => void;
  flyToCameraLocation: (
    position: [number, number, number],
    offset?: [number, number, number]
  ) => void;
}

/** No street selected. */
const NO_ROAD = { selectedRoad: null, isSplittingRoad: false, roadProblem: null };

export const useCityStore = create<CityStore>((set, get) => ({
  selectedLocation: null,
  setSelectedLocation: (location) => {
    set({ selectedLocation: location, ...(location ? { ...NO_ROAD, selectedCrossing: null } : {}) });
    // Auto fly-to when selecting a location
    if (location) {
      get().flyToLocation(location);
    }
  },
  locations: [],
  setLocations: (locations) => set({ locations }),
  roads: [],
  setRoads: (roads) => set({ roads }),
  timeOfDay: 12,
  setTimeOfDay: (time) => set((state) => ({
    timeOfDay: typeof time === 'function' ? time(state.timeOfDay) : time
  })),
  weather: 'clear',
  setWeather: (weather) => set({ weather }),
  showCongestion: false,
  setShowCongestion: (showCongestion) => set({ showCongestion }),
  showIntersections: false,
  setShowIntersections: (showIntersections) => set({ showIntersections }),
  // Defaults match the project template's centre (Pune) until a project with
  // real coordinates is opened.
  latitude: 18.52,
  longitude: 73.86,
  driveOn: driveSideAt(18.52, 73.86),

  setLatitude: (latitude) => {
    const clamped = Math.max(-89, Math.min(89, latitude));
    set({ latitude: clamped, driveOn: driveSideAt(clamped, get().longitude) });
  },
  setLongitude: (longitude) => {
    const wrapped = Math.max(-180, Math.min(180, longitude));
    set({ longitude: wrapped, driveOn: driveSideAt(get().latitude, wrapped) });
  },
  dayOfYear: currentDayOfYear(new Date()),
  setDayOfYear: (day) => set({ dayOfYear: Math.max(1, Math.min(366, Math.round(day))) }),
  terrainEpoch: terrainEpoch(),
  groundEpoch: groundEpoch(),
  terrain: { state: 'synthetic' },
  setTerrainStatus: (terrain) =>
    set({ terrain, terrainEpoch: terrainEpoch(), groundEpoch: groundEpoch() }),

  applyEarthworks: (works) => {
    setEarthworks(works);
    const next = groundEpoch();
    // Only publish a real change. Re-announcing the same ground would rebuild
    // every mesh that keys on it, once per render, forever.
    if (next !== get().groundEpoch) set({ groundEpoch: next });
  },
  water: 'none',
  setWaterStatus: (water) =>
    set({ water, terrainEpoch: terrainEpoch(), groundEpoch: groundEpoch() }),
  showContours: false,
  setShowContours: (show) => set({ showContours: show }),
  graphics: storedGraphics(),
  setGraphics: (graphics) => {
    try { localStorage.setItem(GRAPHICS_KEY, graphics); } catch { /* private window */ }
    set({ graphics });
  },
  trafficRate: 1,
  setTrafficRate: (rate) => set({ trafficRate: Math.max(0, Math.min(3, rate)) }),
  showGeoMap: false,
  setShowGeoMap: (show) => set({ showGeoMap: show }),
  isPlacingBuilding: false,
  setIsPlacingBuilding: (isPlacing) => set({ isPlacingBuilding: isPlacing, ...(isPlacing ? NO_ROAD : {}) }),
  isPlacingRoute: false,
  // Leaving route mode must clear any half-finished pick, or re-entering it
  // would silently continue from a stale start point.
  setIsPlacingRoute: (isPlacing) =>
    set({ isPlacingRoute: isPlacing, routePoints: [], routeProblem: null, ...(isPlacing ? NO_ROAD : {}) }),
  roadTypeToPlace: 'secondary',
  setRoadTypeToPlace: (type) => set({ roadTypeToPlace: type }),
  routePoints: [],
  setRoutePoints: (points) => set({ routePoints: points, routeProblem: null }),
  routeProblem: null,
  ...NO_ROAD,
  // One selection at a time: they share the same corner of the screen.
  setSelectedRoad: (roadId) =>
    set({ ...NO_ROAD, selectedRoad: roadId, ...(roadId ? { selectedLocation: null, selectedCrossing: null } : {}) }),
  setIsSplittingRoad: (isSplitting) => set({ isSplittingRoad: isSplitting, roadProblem: null }),
  streetHistory: [],
  buildingTypeToPlace: null,
  setBuildingTypeToPlace: (type) => set({ buildingTypeToPlace: type }),
  loading: false,
  currentProjectId: null,
  saveProblem: null,
  activeSectors: [],
  setActiveSectors: (sectors) => set({ activeSectors: sectors }),
  crossingStyles: {},
  gradedRoads: [],
  selectedCrossing: null,
  // Buildings and intersections share the same corner of the screen, so only
  // one can be selected at a time.
  setSelectedCrossing: (key) =>
    set({ selectedCrossing: key, ...(key ? { ...NO_ROAD, selectedLocation: null } : {}) }),

  setCrossingStyle: (key, style) => {
    const { roads, crossingStyles, gradedRoads } = get();
    remember();
    putStreets({ roads, crossingStyles: { ...crossingStyles, [key]: style }, gradedRoads });
  },

  setGradedRoads: (gradedRoads) => {
    const { roads, crossingStyles } = get();
    remember();
    putStreets({ roads, crossingStyles, gradedRoads });
  },

  // Camera controls state
  cameraState: {
    preset: 'free',
    isAnimating: false,
    camera: null,
    controls: null
  },

  cameraController: null,

  setCameraRefs: (camera, controls) => {
    set(state => ({
      cameraState: {
        ...state.cameraState,
        camera,
        controls
      }
    }));
  },

  registerCameraController: (controller) => set({ cameraController: controller }),

  setCameraTransitioning: (isAnimating) => {
    // Called every frame by the rig; skip the update when nothing changed so we
    // don't re-render every subscriber 60 times a second.
    if (get().cameraState.isAnimating === isAnimating) return;
    set(state => ({
      cameraState: { ...state.cameraState, isAnimating }
    }));
  },

  flyToLocation: (location) => {
    /*
      Stand back far enough to see the whole building, and look at its middle
      rather than the pavement it stands on. The old fixed [10, 10, 10] offset
      put the camera inside anything bigger than a bungalow — selecting a tower
      dropped you in its lobby.
    */
    const { width, depth, height } = getEffectiveDimensions(location);
    const reach = Math.max(Math.hypot(width, depth), height);
    const distance = reach * 1.4 + 15;
    const [x, , z] = location.position;

    get().flyToCameraLocation(
      [x, height * 0.45, z],
      [distance * 0.62, distance * 0.55, distance * 0.62]
    );
  },

  animateToPreset: (newPreset: CameraPreset) => {
    const { cameraController } = get();

    // Record the intent even if the rig has not mounted yet, so UI that keys off
    // the active preset (AddMenu's aerial-view gate, the camera toolbar
    // highlight) stays correct.
    set(state => ({
      cameraState: { ...state.cameraState, preset: newPreset }
    }));

    cameraController?.animateToPreset(newPreset);
  },

  flyToCameraLocation: (
    position: [number, number, number],
    offset?: [number, number, number]
  ) => {
    const { cameraController } = get();
    cameraController?.flyToLocation(position, offset);
  },

  fetchProjectData: async (
    projectId: string,
    modelType?: 'planning' | 'corporate',
    sectors?: string[]
  ) => {
    // Reading the open project again must not count as loading: the viewer would
    // take the scene down and build it all again, camera and messages included.
    if (get().currentProjectId !== projectId) {
      // Nothing of the last project comes along: not its city, nor what was
      // selected in it, nor a street half drawn.
      set({
        loading: true, currentProjectId: projectId, saveProblem: null, locations: [], roads: [], streetHistory: [],
        selectedLocation: null, selectedCrossing: null, isPlacingBuilding: false, buildingTypeToPlace: null,
        isPlacingRoute: false, routePoints: [], routeProblem: null, ...NO_ROAD
      });
    }
    // Another may have been opened by the time this one has been read.
    const left = () => get().currentProjectId !== projectId;
    try {
      // Materialise any active sector's template buildings into storage, so
      // everything on screen has a real, stable id.
      const { locations, roads } = modelType && sectors
        ? await localRepo.ensureSectorLocations(projectId, modelType, sectors)
        : await localRepo.getCityData(projectId);
      const crossingStyles = await localRepo.getCrossingStyles(projectId);
      const gradedRoads = await localRepo.getGradedRoads(projectId);
      if (left()) return;
      const { selectedLocation } = get();
      set({
        locations, roads, crossingStyles, gradedRoads, selectedCrossing: null, streetHistory: [], ...NO_ROAD,
        selectedLocation: locations.find(l => l.id === selectedLocation?.id) ?? null
      });

      /*
        Adopt the site's real latitude, so the sun follows the path it takes
        there. The project has stored coordinates since it was created; nothing
        had ever read them.
      */
      const project = (await localRepo.listProjects()).find(p => p.id === projectId);
      if (left()) return;
      if (project?.center_lat != null) get().setLatitude(project.center_lat);
      if (project?.center_lng != null) get().setLongitude(project.center_lng);
    } catch (error) {
      console.error('Error loading project data:', error);
      if (left()) return;
      // With no project to save to, what is on screen cannot replace what could not be read.
      set({
        currentProjectId: null, locations: [], roads: [],
        saveProblem: 'This project could not be read, so nothing here will be saved. Reload the page to try again.'
      });
    } finally {
      if (!left() || get().currentProjectId === null) set({ loading: false });
    }
  },

  addBuilding: async (position, name, size) => {
    const { buildingTypeToPlace, locations, roads, currentProjectId, activeSectors } = get();
    if (!buildingTypeToPlace) return;

    // Refuse to stack a building on an existing footprint or a street. The placement ghost
    // already shows this as invalid, but a click can still arrive (a fast
    // double-click, or a caller that skipped the preview).
    if (!isPlacementClear(position, buildingTypeToPlace, locations, streetKeepOuts(roads), size)) return;

    // The viewer only renders locations whose zone is in the active sector set,
    // so a zone-less building would be placed and then immediately filtered out
    // of the scene. Of the sectors in view it takes the one that suits it, or
    // the first: a school does not belong to the industrial estate.
    const zone = (ZONES_FOR[buildingTypeToPlace]?.find(z => activeSectors.includes(z))
      ?? activeSectors[0]) as ZoneType | undefined;

    const draft: Omit<Location, 'id'> = {
      name,
      type: buildingTypeToPlace,
      position,
      description: `New ${buildingTypeToPlace.toLowerCase()} in the city.`,
      color: BUILDING_TYPE_COLORS[buildingTypeToPlace] ?? '#60a5fa',
      zone,
      ...(size ? { design: { width: size.width, depth: size.depth, ...(size.angle ? { angle: size.angle } : {}) } } : {})
    };

    // Clear placement mode straight away so a double-click can't place twice
    // while the write is in flight.
    set({ isPlacingBuilding: false, buildingTypeToPlace: null });

    let created: Location = { ...draft, id: `local-${Date.now()}` };

    if (currentProjectId) {
      try {
        created = await localRepo.addLocation(currentProjectId, draft);
      } catch (error) {
        notSaved(error);
      }
    }

    // The plan as it is now: more may have been built while this was being saved.
    if (get().currentProjectId === currentProjectId) set(s => ({ locations: [...s.locations, created] }));
  },

  removeLocation: async (locationId: string) => {
    const { locations, currentProjectId, selectedLocation } = get();
    const nextLocations = locations.filter(l => l.id !== locationId);

    set({
      locations: nextLocations,
      selectedLocation: selectedLocation?.id === locationId ? null : selectedLocation
    });

    if (!currentProjectId) return;

    try {
      await localRepo.deleteLocation(currentProjectId, locationId);
    } catch (error) {
      notSaved(error);
    }
  },

  updateLocationDesign: (locationId, design) => {
    const { locations, roads, selectedLocation, currentProjectId } = get();

    const target = locations.find(l => l.id === locationId);
    if (!target) return;

    /*
      Backstop against overlap. The editor already caps its sliders, but the
      store is the source of truth and must not be drivable into a state where
      two buildings, or a building and a street, occupy the same ground.
      Buildings off a real map may stand closer than that already, so one is
      never cut below the size it has, and may turn where it stands as long as
      it comes no closer than the gap to anything it was clear of, and into
      nothing it was not already in.
    */
    const nextDesign = { ...target.design, ...design };
    const updated = { ...target, design: nextDesign };
    const land = streetKeepOuts(roads);
    let standing = target;
    if ('angle' in design && (design.angle ?? 0) !== (target.design?.angle ?? 0)) {
      const turned = { ...target, design: { ...target.design, angle: design.angle } };
      const [before, after] = [footprintOf(target), footprintOf(turned)];
      const runsInto = locations.some(l => l.id !== locationId && [undefined, 0].some(gap =>
        footprintsIntersect(after, footprintOf(l), gap) && !footprintsIntersect(before, footprintOf(l), gap)));
      if (!runsInto && !(buildingOn(land, [turned]) && !buildingOn(land, [target]))) standing = turned;
      // No room to turn: then only whatever else was asked for.
      else if (Object.keys(design).length === 1) return;
      else nextDesign.angle = target.design?.angle;
    }
    if ('width' in design || 'depth' in design) {
      // Of the size it will be drawn: clearing a size goes back to the type's own.
      const wanted = getEffectiveDimensions(updated);
      const fitted = clampDesignToNeighbours(standing, locations, wanted, land);
      for (const axis of ['width', 'depth'] as const) {
        if (axis in design && fitted[axis] < wanted[axis]) nextDesign[axis] = fitted[axis];
      }
    }

    // Update state synchronously so the scene and the analytics respond as the
    // user drags a slider.
    set({
      locations: locations.map(l => (l.id === locationId ? updated : l)),
      selectedLocation: selectedLocation?.id === locationId ? updated : selectedLocation
    });

    if (!currentProjectId) return;

    // Persist in the background; a dropped write costs a design tweak, not the
    // interaction, so this deliberately doesn't block or revert the UI.
    void (async () => {
      try {
        await localRepo.updateLocation(currentProjectId, locationId, { design: nextDesign });
      } catch (error) {
        notSaved(error);
      }
    })();
  },

  pickRoutePoint: async (point) => {
    const { routePoints, roadTypeToPlace, locations, roads } = get();
    const last = routePoints[routePoints.length - 1];
    // The last point again, which a double click is, ends the street there.
    if (last && last[0] === point[0] && last[1] === point[1]) return get().finishRoute();

    const next = [...routePoints, point];
    // Said at the point that causes it, and that point not taken. How long the
    // street is can only be judged once it is finished.
    const problem = next.length < 2 ? undefined
      : streetProblems(next, roadTypeToPlace, locations, roads).find(p => p !== TOO_SHORT);
    set(problem ? { routeProblem: problem } : { routePoints: next, routeProblem: null });
  },

  finishRoute: async () => {
    const { routePoints, roadTypeToPlace } = get();
    // One point is no street: put it down.
    if (routePoints.length < 2) {
      set({ routePoints: [], routeProblem: null });
      return;
    }
    const built = await get().addStreet(routePoints, roadTypeToPlace);
    set(typeof built === 'string' ? { routeProblem: built } : { routePoints: [], routeProblem: null });
  },

  addStreet: async (corners, type, name) => {
    const { locations, roads } = get();
    const problem = streetProblem(corners, type, locations, roads);
    if (problem) return problem;

    // The first number not in use, so removing a street frees its name.
    let n = 1;
    while (roads.some(r => r.name === `New Street ${n}`)) n++;
    const { path } = roundCorners(corners, type);
    const created: Road = {
      id: newId(), name: name || `New Street ${n}`, type, corners, path, distance: Math.round(streetLength(path))
    };
    changeStreets([...roads, created]);
    return created;
  },

  editRoad: (roadId, { corners, type }) => {
    const { locations, roads } = get();
    const road = roads.find(r => r.id === roadId);
    if (!road) return;
    const changed = reshapeStreet(roads, roadId, corners ?? cornersOf(road), type);
    const problem = editProblem(changed, locations, roads);
    if (problem) {
      set({ roadProblem: problem });
      return;
    }
    changeStreets(roads.map(r => changed.find(c => c.id === r.id) ?? r));
  },

  renameRoad: (roadId, name) => {
    const { roads } = get();
    const trimmed = name.trim().slice(0, 60);
    if (!trimmed || roads.find(r => r.id === roadId)?.name === trimmed) return;
    changeStreets(roads.map(r => (r.id === roadId ? { ...r, name: trimmed } : r)));
  },

  splitRoad: (roadId, at) => {
    const { roads, crossingStyles, gradedRoads } = get();
    const parts = splitStreet(roads, roadId, at, newId(), crossingStyles);
    if (typeof parts === 'string') {
      set({ roadProblem: parts });
      return;
    }
    const [, second] = parts;
    changeStreets(
      roads.flatMap(r => (r.id === roadId ? parts : [r])),
      gradedRoads.includes(roadId) ? [...gradedRoads, second.id] : gradedRoads,
      { [second.id]: roadId }
    );
    set({ isSplittingRoad: false });
  },

  removeRoad: (roadId) => {
    changeStreets(get().roads.filter(r => r.id !== roadId));
    // Its junctions go with it.
    set({ ...NO_ROAD, selectedCrossing: null });
  },

  undoStreets: () => {
    const { streetHistory } = get();
    if (!canUndoStreets(get())) return;
    const { roads, crossingStyles, gradedRoads } = streetHistory[streetHistory.length - 1];
    putStreets({ roads, crossingStyles, gradedRoads });
    const { selectedRoad } = get();
    set({
      streetHistory: streetHistory.slice(0, -1), routeProblem: null, selectedCrossing: null, isSplittingRoad: false,
      selectedRoad: roads.some(r => r.id === selectedRoad) ? selectedRoad : null
    });
  }
}));

/** Say that a change is on screen but not in storage. Stays until it is dismissed. */
export function notSaved(error: unknown) {
  console.error('Not saved:', error);
  const why = error instanceof Error && error.message ? ` ${error.message}` : '';
  useCityStore.setState({ saveProblem: `Your last change was not saved.${why}` });
}

/** Show these streets and store them. */
function putStreets(streets: Pick<StreetSnapshot, 'roads' | 'crossingStyles' | 'gradedRoads'>) {
  const { currentProjectId } = useCityStore.getState();
  useCityStore.setState({ ...streets, roadProblem: null });
  if (!currentProjectId) return;
  void localRepo.setStreets(currentProjectId, streets)
    .catch(notSaved);
}

/** Keep the streets as they are now, to come back to. */
function remember() {
  const { locations, roads, crossingStyles, gradedRoads, streetHistory } = useCityStore.getState();
  useCityStore.setState({
    streetHistory: [...streetHistory, { locations, roads, crossingStyles, gradedRoads }].slice(-HISTORY)
  });
}

/**
 * The one way the streets change once a project is open, so that every change
 * can be undone and none loses what was chosen for a junction.
 *
 * @param origin the street each new one was part of; see carryStyles.
 */
function changeStreets(roads: Road[], graded?: string[], origin?: Record<string, string>) {
  const { roads: before, crossingStyles, gradedRoads } = useCityStore.getState();
  remember();
  putStreets({
    roads,
    crossingStyles: carryStyles(before, roads, crossingStyles, origin),
    gradedRoads: (graded ?? gradedRoads).filter(id => roads.some(r => r.id === id))
  });
}

// A handle for scripts that drive the running app, such as screenshot runs.
// Importing this module again from the console can yield a second copy of it.
if (import.meta.env.DEV) {
  (window as unknown as { cityStore?: typeof useCityStore }).cityStore = useCityStore;
}
