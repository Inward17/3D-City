import type { StateCreator } from 'zustand';
import { Location, Road } from '../types/city';
import { localRepo, newId } from '../lib/localRepo';
import { PlanPoint, streetLength } from '../utils/streets';
import { editProblem, streetProblem, streetProblems, TOO_SHORT } from '../utils/drawStreet';
import { carryStyles, cornersOf, reshapeStreet, roundCorners, splitStreet } from '../utils/editStreet';
import type { CrossingStyle } from '../utils/roadCrossings';
import { saveFailed } from './saveFailed';
import type { CityStore } from './cityStore';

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

/** No street selected. */
export const NO_ROAD = { selectedRoad: null, isSplittingRoad: false, roadProblem: null };

/** The streets, what is built where they cross, and every way of changing them. */
export interface StreetSlice {
  roads: Road[];
  setRoads: (roads: Road[]) => void;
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
}

export const streetSlice: StateCreator<CityStore, [], [], StreetSlice> = (set, get) => {
  /** Show these streets and store them. */
  const putStreets = (streets: Pick<StreetSnapshot, 'roads' | 'crossingStyles' | 'gradedRoads'>) => {
    const { currentProjectId } = get();
    set({ ...streets, roadProblem: null });
    if (!currentProjectId) return;
    void localRepo.setStreets(currentProjectId, streets)
      .catch(error => set(saveFailed(error)));
  };

  /** Keep the streets as they are now, to come back to. */
  const remember = () => {
    const { locations, roads, crossingStyles, gradedRoads, streetHistory } = get();
    set({
      streetHistory: [...streetHistory, { locations, roads, crossingStyles, gradedRoads }].slice(-HISTORY)
    });
  };

  /**
   * The one way the streets change once a project is open, so that every change
   * can be undone and none loses what was chosen for a junction.
   *
   * @param origin the street each new one was part of; see carryStyles.
   */
  const changeStreets = (roads: Road[], graded?: string[], origin?: Record<string, string>) => {
    const { roads: before, crossingStyles, gradedRoads } = get();
    remember();
    putStreets({
      roads,
      crossingStyles: carryStyles(before, roads, crossingStyles, origin),
      gradedRoads: (graded ?? gradedRoads).filter(id => roads.some(r => r.id === id))
    });
  };

  return {
    roads: [],
    setRoads: (roads) => set({ roads }),
    ...NO_ROAD,
    roadTypeToPlace: 'secondary',
    setRoadTypeToPlace: (type) => set({ roadTypeToPlace: type }),
    routePoints: [],
    setRoutePoints: (points) => set({ routePoints: points, routeProblem: null }),
    routeProblem: null,
    // One selection at a time: they share the same corner of the screen.
    setSelectedRoad: (roadId) =>
      set({ ...NO_ROAD, selectedRoad: roadId, ...(roadId ? { selectedLocation: null, selectedCrossing: null } : {}) }),
    setIsSplittingRoad: (isSplitting) => set({ isSplittingRoad: isSplitting, roadProblem: null }),
    streetHistory: [],
    crossingStyles: {},
    gradedRoads: [],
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
      const { path } = roundCorners(corners, type, locations);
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
      const changed = reshapeStreet(roads, roadId, corners ?? cornersOf(road), type, locations);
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
  };
};
