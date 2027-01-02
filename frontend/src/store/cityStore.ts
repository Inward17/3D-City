import { create } from 'zustand';
import { Location, ZoneType, BuildingDesign } from '../types/city';
import { localRepo, newId } from '../lib/localRepo';
import type { Comment, Comments } from '../lib/comments';
import { clampDesignToNeighbours, footprintOf, footprintsIntersect, isPlacementClear } from '../utils/buildingCollision';
import { buildingOn, streetKeepOuts } from '../utils/streets';
import { getEffectiveDimensions } from '../utils/buildingDimensions';
import { dayOfYear as currentDayOfYear } from '../utils/solar';
import { terrainEpoch, groundEpoch, setEarthworks, Earthwork } from '../utils/terrain';
import { DriveOn, driveSideAt } from '../utils/drivingSide';
import { cameraSlice, CameraSlice } from './cameraSlice';
import { saveFailed } from './saveFailed';
import { NO_ROAD, streetSlice, StreetSlice } from './streetSlice';

export type { CameraController, CameraPreset } from './cameraSlice';
export { canUndoStreets } from './streetSlice';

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

export interface CityStore extends StreetSlice, CameraSlice {
  selectedLocation: Location | null;
  setSelectedLocation: (location: Location | null) => void;
  locations: Location[];
  setLocations: (locations: Location[]) => void;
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
  fetchProjectData: (
    projectId: string,
    modelType?: 'planning' | 'corporate',
    sectors?: string[]
  ) => Promise<void>;
  /** What has been said about each building. */
  comments: Comments;
  /** Fails, with nothing changed, if they could not be saved. */
  setComments: (locationId: string, comments: Comment[]) => Promise<void>;
  loading: boolean;
  /** Project currently open in the viewer; needed to persist placements. */
  currentProjectId: string | null;
  /** What could not be saved, until the user has seen it. */
  saveProblem: string | null;
  /** Sectors the viewer is showing; new buildings adopt the first of these. */
  activeSectors: string[];
  setActiveSectors: (sectors: string[]) => void;
  /** Crossing currently selected in the viewer, if any. */
  selectedCrossing: string | null;
  setSelectedCrossing: (key: string | null) => void;
}

export const useCityStore = create<CityStore>((set, get, store) => ({
  ...streetSlice(set, get, store),
  ...cameraSlice(set, get, store),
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
  buildingTypeToPlace: null,
  setBuildingTypeToPlace: (type) => set({ buildingTypeToPlace: type }),
  comments: {},
  setComments: async (locationId, comments) => {
    const { currentProjectId } = get();
    if (currentProjectId) await localRepo.setComments(currentProjectId, locationId, comments);
    if (get().currentProjectId === currentProjectId) set(s => ({ comments: { ...s.comments, [locationId]: comments } }));
  },
  loading: false,
  currentProjectId: null,
  saveProblem: null,
  activeSectors: [],
  setActiveSectors: (sectors) => set({ activeSectors: sectors }),
  selectedCrossing: null,
  // Buildings and intersections share the same corner of the screen, so only
  // one can be selected at a time.
  setSelectedCrossing: (key) =>
    set({ selectedCrossing: key, ...(key ? { ...NO_ROAD, selectedLocation: null } : {}) }),

  fetchProjectData: async (
    projectId: string,
    modelType?: 'planning' | 'corporate',
    sectors?: string[]
  ) => {
    // Reading the open project again must not count as loading: the viewer would
    // take the scene down and build it all again, camera and messages included.
    const again = get().currentProjectId === projectId && !get().loading;
    if (get().currentProjectId !== projectId) {
      // Nothing of the last project comes along: not its city, nor what was
      // selected in it, nor a street half drawn.
      set({
        loading: true, currentProjectId: projectId, saveProblem: null, locations: [], roads: [], comments: {}, streetHistory: [],
        selectedLocation: null, selectedCrossing: null, isPlacingBuilding: false, buildingTypeToPlace: null,
        isPlacingRoute: false, routePoints: [], routeProblem: null, ...NO_ROAD
      });
    }
    // Another may have been opened by the time this one has been read.
    const left = () => get().currentProjectId !== projectId;
    try {
      // Materialise any active sector's template buildings into storage, so
      // everything on screen has a real, stable id.
      const { locations, roads, crossingStyles, gradedRoads, comments = {} } = modelType && sectors
        ? await localRepo.ensureSectorLocations(projectId, modelType, sectors)
        : await localRepo.getCity(projectId);
      if (left()) return;
      const { selectedLocation } = get();
      set({
        locations, roads, crossingStyles, gradedRoads, comments, selectedCrossing: null, streetHistory: [], ...NO_ROAD,
        selectedLocation: locations.find(l => l.id === selectedLocation?.id) ?? null
      });

      /*
        Adopt the site's real latitude, so the sun follows the path it takes
        there. The project has stored coordinates since it was created; nothing
        had ever read them.
      */
      const project = await localRepo.getProject(projectId);
      if (left()) return;
      if (project?.center_lat != null) get().setLatitude(project.center_lat);
      if (project?.center_lng != null) get().setLongitude(project.center_lng);
    } catch (error) {
      console.error('Error loading project data:', error);
      if (left()) return;
      // Read before, and still on screen: that is worth keeping, and exporting.
      if (again) {
        notRead(error);
        return;
      }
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

    const created: Location = { ...draft, id: newId() };

    if (currentProjectId) {
      try {
        await localRepo.addLocation(currentProjectId, created);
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
        await localRepo.updateLocation(currentProjectId, locationId, { design: nextDesign }, updated);
      } catch (error) {
        notSaved(error);
      }
    })();
  },

}));

/** Say that what another tab did could not be read. */
export function notRead(error: unknown) {
  console.error('Not read:', error);
  useCityStore.setState({
    saveProblem: 'This plan was changed in another tab, and the change could not be read. What is on screen may be out of date: reload the page.'
  });
}

/** Say that a change is on screen but not in storage. */
export const notSaved = (error: unknown) => useCityStore.setState(saveFailed(error));

// A handle for scripts that drive the running app, such as screenshot runs.
// Importing this module again from the console can yield a second copy of it.
if (import.meta.env.DEV) {
  (window as unknown as { cityStore?: typeof useCityStore }).cityStore = useCityStore;
}
