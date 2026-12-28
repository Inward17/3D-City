import { create } from 'zustand';
import { Location, Road, ZoneType, BuildingDesign } from '../types/city';
import { localRepo } from '../lib/localRepo';
import { clampDesignToNeighbours, isPlacementClear } from '../utils/buildingCollision';
import { PlanPoint, streetKeepOuts, streetLength } from '../utils/streets';
import { streetProblem } from '../utils/drawStreet';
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
  | { state: 'measured'; source: string; relief: number; datum: number; note: string }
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
  addBuilding: (position: [number, number, number], name: string, size?: { width: number; depth: number }) => Promise<void>;
  removeLocation: (locationId: string) => Promise<void>;
  /** Apply design edits (footprint, floors, colour, roof) to a building. */
  updateLocationDesign: (locationId: string, design: Partial<BuildingDesign>) => void;
  /** Road class applied to the next route drawn. */
  roadTypeToPlace: Road['type'];
  setRoadTypeToPlace: (type: Road['type']) => void;
  /** Where the street being drawn starts; null means "pick a start". */
  routeStart: PlanPoint | null;
  setRouteStart: (point: PlanPoint | null) => void;
  /** Why the last street picked could not be built, for the person drawing it. */
  routeProblem: string | null;
  /** Streets drawn since route mode was entered, for undoing them. */
  drawnRoadIds: string[];
  /** A point picked on the ground in route mode: the start, then each next end. */
  pickRoutePoint: (point: PlanPoint) => Promise<void>;
  /** Build a street along this line. Returns it, or why it cannot be built. */
  addStreet: (path: PlanPoint[], type: Road['type'], name?: string) => Promise<Road | string>;
  removeRoad: (roadId: string) => Promise<void>;
  fetchProjectData: (
    projectId: string,
    modelType?: 'planning' | 'corporate',
    sectors?: string[]
  ) => Promise<void>;
  loading: boolean;
  /** Project currently open in the viewer; needed to persist placements. */
  currentProjectId: string | null;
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
  setCameraRefs: (camera: THREE.Camera, controls: OrbitControls) => void;
  registerCameraController: (controller: CameraController | null) => void;
  setCameraTransitioning: (isAnimating: boolean) => void;
  animateToPreset: (preset: CameraPreset) => void;
  flyToCameraLocation: (
    position: [number, number, number],
    offset?: [number, number, number]
  ) => void;
}

export const useCityStore = create<CityStore>((set, get) => ({
  selectedLocation: null,
  setSelectedLocation: (location) => {
    set({ selectedLocation: location, selectedCrossing: location ? null : get().selectedCrossing });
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
  setIsPlacingBuilding: (isPlacing) => set({ isPlacingBuilding: isPlacing }),
  isPlacingRoute: false,
  // Leaving route mode must clear any half-finished pick, or re-entering it
  // would silently continue from a stale start point.
  setIsPlacingRoute: (isPlacing) =>
    set({ isPlacingRoute: isPlacing, routeStart: null, routeProblem: null, drawnRoadIds: [] }),
  roadTypeToPlace: 'secondary',
  setRoadTypeToPlace: (type) => set({ roadTypeToPlace: type }),
  routeStart: null,
  setRouteStart: (point) => set({ routeStart: point, routeProblem: null }),
  routeProblem: null,
  drawnRoadIds: [],
  buildingTypeToPlace: null,
  setBuildingTypeToPlace: (type) => set({ buildingTypeToPlace: type }),
  loading: false,
  currentProjectId: null,
  activeSectors: [],
  setActiveSectors: (sectors) => set({ activeSectors: sectors }),
  crossingStyles: {},
  gradedRoads: [],
  selectedCrossing: null,
  // Buildings and intersections share the same corner of the screen, so only
  // one can be selected at a time.
  setSelectedCrossing: (key) =>
    set({ selectedCrossing: key, selectedLocation: key ? null : get().selectedLocation }),

  setCrossingStyle: (key, style) => {
    const { crossingStyles, currentProjectId } = get();
    const next = { ...crossingStyles, [key]: style };
    set({ crossingStyles: next });

    if (!currentProjectId) return;
    void localRepo
      .setCrossingStyles(currentProjectId, next)
      .catch(error => console.error('Failed to persist crossing style:', error));
  },

  setGradedRoads: (roadIds) => {
    const { currentProjectId } = get();
    set({ gradedRoads: roadIds });

    if (!currentProjectId) return;
    void localRepo
      .setGradedRoads(currentProjectId, roadIds)
      .catch(error => console.error('Failed to persist road grading:', error));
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
    set(s => ({ loading: s.loading || s.currentProjectId !== projectId, currentProjectId: projectId }));
    try {
      // Materialise any active sector's template buildings into storage, so
      // everything on screen has a real, stable id.
      const { locations, roads } = modelType && sectors
        ? await localRepo.ensureSectorLocations(projectId, modelType, sectors)
        : await localRepo.getCityData(projectId);
      const crossingStyles = await localRepo.getCrossingStyles(projectId);
      const gradedRoads = await localRepo.getGradedRoads(projectId);
      set({ locations, roads, crossingStyles, gradedRoads, selectedCrossing: null });

      /*
        Adopt the site's real latitude, so the sun follows the path it takes
        there. The project has stored coordinates since it was created; nothing
        had ever read them.
      */
      const project = (await localRepo.listProjects()).find(p => p.id === projectId);
      if (project?.center_lat != null) get().setLatitude(project.center_lat);
      if (project?.center_lng != null) get().setLongitude(project.center_lng);
    } catch (error) {
      console.error('Error loading project data:', error);
    } finally {
      set({ loading: false });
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
    // of the scene. Adopt the first active sector by default.
    const zone = (activeSectors[0] as ZoneType | undefined) ?? undefined;

    const draft: Omit<Location, 'id'> = {
      name,
      type: buildingTypeToPlace,
      position,
      description: `New ${buildingTypeToPlace.toLowerCase()} in the city.`,
      color: BUILDING_TYPE_COLORS[buildingTypeToPlace] ?? '#60a5fa',
      zone,
      ...(size ? { design: { width: size.width, depth: size.depth } } : {})
    };

    // Clear placement mode straight away so a double-click can't place twice
    // while the write is in flight.
    set({ isPlacingBuilding: false, buildingTypeToPlace: null });

    let created: Location = { ...draft, id: `local-${Date.now()}` };

    if (currentProjectId) {
      try {
        created = await localRepo.addLocation(currentProjectId, draft);
      } catch (error) {
        console.error('Failed to persist building, keeping it locally:', error);
      }
    }

    set({ locations: [...locations, created] });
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
      console.error('Failed to delete building from storage:', error);
    }
  },

  updateLocationDesign: (locationId, design) => {
    const { locations, roads, selectedLocation, currentProjectId } = get();

    const target = locations.find(l => l.id === locationId);
    if (!target) return;

    // Backstop against overlap. The editor already caps its sliders, but the
    // store is the source of truth and must not be drivable into a state where
    // two buildings, or a building and a street, occupy the same ground.
    const fitted = clampDesignToNeighbours(target, locations, {
      width: design.width,
      depth: design.depth
    }, streetKeepOuts(roads));

    const nextDesign = {
      ...target.design,
      ...design,
      ...(design.width != null ? { width: fitted.width } : {}),
      ...(design.depth != null ? { depth: fitted.depth } : {})
    };
    const updated = { ...target, design: nextDesign };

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
        console.error('Failed to persist building design:', error);
      }
    })();
  },

  pickRoutePoint: async (point) => {
    const { routeStart, roadTypeToPlace, drawnRoadIds } = get();

    if (!routeStart) {
      set({ routeStart: point, routeProblem: null });
      return;
    }
    // Clicking the start again puts it down rather than making a zero-length
    // street.
    if (routeStart[0] === point[0] && routeStart[1] === point[1]) {
      set({ routeStart: null, routeProblem: null });
      return;
    }

    const built = await get().addStreet([routeStart, point], roadTypeToPlace);
    if (typeof built === 'string') {
      set({ routeProblem: built });
      return;
    }
    // Carry on from this end, so a run can be drawn without starting again.
    set({ routeStart: point, routeProblem: null, drawnRoadIds: [...drawnRoadIds, built.id] });
  },

  addStreet: async (path, type, name) => {
    const { locations, roads, currentProjectId } = get();
    const problem = streetProblem(path, type, locations, roads);
    if (problem) return problem;

    // The first number not in use, so removing a street frees its name.
    let n = 1;
    while (roads.some(r => r.name === `New Street ${n}`)) n++;
    const draft: Omit<Road, 'id'> = {
      name: name || `New Street ${n}`, path, type, distance: Math.round(streetLength(path))
    };

    let created: Road = { ...draft, id: `local-road-${Date.now()}` };
    if (currentProjectId) {
      try {
        created = await localRepo.addRoad(currentProjectId, draft);
      } catch (error) {
        console.error('Failed to persist road, keeping it locally:', error);
      }
    }
    set({ roads: [...get().roads, created] });
    return created;
  },

  removeRoad: async (roadId) => {
    const { roads, currentProjectId, drawnRoadIds } = get();
    set({
      roads: roads.filter(r => r.id !== roadId),
      drawnRoadIds: drawnRoadIds.filter(id => id !== roadId),
      // Its junctions go with it, and the next street may not start from it.
      selectedCrossing: null,
      routeStart: null,
      routeProblem: null
    });
    if (!currentProjectId) return;
    try {
      await localRepo.deleteRoad(currentProjectId, roadId);
    } catch (error) {
      console.error('Failed to delete road from storage:', error);
    }
  }
}));

// A handle for scripts that drive the running app, such as screenshot runs.
// Importing this module again from the console can yield a second copy of it.
if (import.meta.env.DEV) {
  (window as unknown as { cityStore?: typeof useCityStore }).cityStore = useCityStore;
}
