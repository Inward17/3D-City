import { useEffect, useRef, useState } from 'react';
import {
  Building, Trees, Landmark, UtensilsCrossed, Store, School,
  Cross as Hospital, Library, Coffee, Hotel, Route, Plus,
  ChevronDown, MousePointerClick, Undo2, X
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { canUndoStreets, useCityStore } from '../store/cityStore';
import { ROAD_TYPES } from './roadTypes';

const buildingTypes = [
  { type: 'Building', icon: Building, label: 'Office' },
  { type: 'Park', icon: Trees, label: 'Park' },
  { type: 'Museum', icon: Landmark, label: 'Museum' },
  { type: 'Restaurant', icon: UtensilsCrossed, label: 'Restaurant' },
  { type: 'Shop', icon: Store, label: 'Shop' },
  { type: 'School', icon: School, label: 'School' },
  { type: 'Hospital', icon: Hospital, label: 'Hospital' },
  { type: 'Library', icon: Library, label: 'Library' },
  { type: 'Cafe', icon: Coffee, label: 'Cafe' },
  { type: 'Hotel', icon: Hotel, label: 'Hotel' },
] as const;

export function AddMenu({ children }: { children?: React.ReactNode }) {
  const {
    isPlacingBuilding,
    setIsPlacingBuilding,
    buildingTypeToPlace,
    setBuildingTypeToPlace,
    isPlacingRoute,
    setIsPlacingRoute,
    roadTypeToPlace,
    setRoadTypeToPlace,
    routePoints,
    setRoutePoints,
    finishRoute,
    routeProblem,
    undoStreets
  } = useCityStore(useShallow(s => ({
    isPlacingBuilding: s.isPlacingBuilding, setIsPlacingBuilding: s.setIsPlacingBuilding,
    buildingTypeToPlace: s.buildingTypeToPlace, setBuildingTypeToPlace: s.setBuildingTypeToPlace,
    isPlacingRoute: s.isPlacingRoute, setIsPlacingRoute: s.setIsPlacingRoute,
    roadTypeToPlace: s.roadTypeToPlace, setRoadTypeToPlace: s.setRoadTypeToPlace,
    routePoints: s.routePoints, setRoutePoints: s.setRoutePoints, finishRoute: s.finishRoute,
    routeProblem: s.routeProblem, undoStreets: s.undoStreets
  })));
  const canUndo = useCityStore(canUndoStreets);

  // Drawing is done with the pointer on the ground; the keys save going back to
  // the panel for each step.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, button, dialog')) return;
      const s = useCityStore.getState();
      if (event.key === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey) {
        if (s.routePoints.length > 0) s.setRoutePoints(s.routePoints.slice(0, -1));
        else s.undoStreets();
      } else if (event.key === 'Enter' && s.isPlacingRoute) void s.finishRoute();
      else if (event.key === 'Escape' && s.isPlacingRoute) {
        if (s.routePoints.length > 0) s.setRoutePoints([]);
        else s.setIsPlacingRoute(false);
      } else if (event.key === 'Escape' && s.isSplittingRoad) s.setIsSplittingRoad(false);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const [showPlan, setShowPlan] = useState(false);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [showBuildingPanel, setShowBuildingPanel] = useState(false);

  // Escape closes whichever list is open and goes back to the button it came from.
  const opener = useRef<HTMLButtonElement>(null);
  const closeLists = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape' || (!isDropdownOpen && !showBuildingPanel)) return;
    event.stopPropagation();
    setIsDropdownOpen(false);
    setShowBuildingPanel(false);
    opener.current?.focus();
  };

  const cancelPlacement = () => {
    setIsPlacingBuilding(false);
    setBuildingTypeToPlace(null);
    setIsPlacingRoute(false);
  };

  // Placement raycasts against the ground plane, which works from any camera
  // angle — the old aerial-view requirement just blocked the feature.
  const handleAddBuildingClick = () => {
    setIsDropdownOpen(false);
    cancelPlacement();
    setShowBuildingPanel(true);
  };

  const handleAddRouteClick = () => {
    setIsDropdownOpen(false);
    cancelPlacement();
    setShowBuildingPanel(false);
    setIsPlacingRoute(true);
  };

  const handleBuildingSelect = (type: typeof buildingTypes[number]['type']) => {
    setBuildingTypeToPlace(type);
    setIsPlacingBuilding(true);
    setShowBuildingPanel(false);
  };

  const isPlacingAnything = isPlacingBuilding || isPlacingRoute;

  return (
    // Keys pressed on the buttons inside come up to here.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div onKeyDown={closeLists} className="flex min-h-0 w-[290px] max-w-full flex-col items-start gap-2">
      <div className="relative z-10 w-full shrink-0">
        {isPlacingAnything ? (
          <button
            onClick={cancelPlacement}
            className="btn-danger w-full shadow-lg"
          >
            <X className="h-4 w-4" />
            Cancel placement
          </button>
        ) : (
          <button
            ref={opener}
            type="button"
            aria-expanded={isDropdownOpen}
            aria-controls="add-menu"
            onClick={() => {
              setIsDropdownOpen(!isDropdownOpen);
              setShowBuildingPanel(false);
            }}
            className="btn-primary w-full !justify-between shadow-lg"
          >
            <span className="flex items-center gap-2">
              <Plus className="h-4 w-4" />
              Add to city
            </span>
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-200 ${isDropdownOpen ? 'rotate-180' : ''}`}
            />
          </button>
        )}

        {isDropdownOpen && !isPlacingAnything && (
          <div id="add-menu" className="panel absolute left-0 top-full z-30 mt-2 w-full overflow-hidden p-1">
            <button
              onClick={handleAddBuildingClick}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left
                         transition-colors hover:bg-slate-900/5 dark:hover:bg-white/5"
            >
              <Building className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
              <span>
                <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">
                  Add building
                </span>
                <span className="block text-xs text-slate-500 dark:text-slate-400">
                  Put it on a plot
                </span>
              </span>
            </button>
            <button
              onClick={handleAddRouteClick}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left
                         transition-colors hover:bg-slate-900/5 dark:hover:bg-white/5"
            >
              <Route className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
              <span>
                <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">
                  Add street
                </span>
                <span className="block text-xs text-slate-500 dark:text-slate-400">
                  Draw it on the ground
                </span>
              </span>
            </button>
          </div>
        )}
      </div>

      {showBuildingPanel && (
        <div className="panel w-full p-3">
          <div className="mb-2.5 flex items-center justify-between">
            <h3 className="panel-heading">Building type</h3>
            <button
              onClick={() => setShowBuildingPanel(false)}
              aria-label="Close building types"
              className="rounded p-0.5 text-slate-400 transition-colors hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="custom-scrollbar grid max-h-[320px] grid-cols-3 gap-1.5 overflow-y-auto pr-1">
            {buildingTypes.map(({ type, icon: Icon, label }) => (
              <button
                key={type}
                onClick={() => handleBuildingSelect(type)}
                className="flex flex-col items-center gap-1.5 rounded-lg border border-transparent
                           bg-slate-900/[0.03] p-2.5 transition-colors
                           hover:border-sky-400/50 hover:bg-sky-500/10
                           dark:bg-white/[0.04] dark:hover:bg-sky-500/10"
              >
                <Icon className="h-5 w-5 text-slate-500 dark:text-slate-400" />
                <span className="text-center text-[11px] font-medium leading-tight text-slate-600 dark:text-slate-300">
                  {label}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {isPlacingBuilding && (
        <div className="panel w-full p-3">
          <div className="mb-1 flex items-center gap-2">
            <MousePointerClick className="h-4 w-4 text-sky-500" />
            <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              Placing {buildingTypeToPlace}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Click an outlined plot: the building stands at its street front. Anywhere else snaps to a 10 m grid.
            Right-drag to pan, scroll to zoom. Or use the arrow keys, Shift for longer steps, and Enter.
          </p>
        </div>
      )}

      {isPlacingRoute && (
        <div className="panel w-full p-3">
          <div className="mb-2 flex items-center gap-2">
            <Route className="h-4 w-4 text-sky-600" />
            <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              Drawing street
            </span>
          </div>

          <div className="segment mb-2.5">
            {ROAD_TYPES.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => setRoadTypeToPlace(id)}
                aria-pressed={roadTypeToPlace === id}
                className={`segment-item flex-1 justify-center ${
                  roadTypeToPlace === id ? 'segment-item-active' : ''
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            {routePoints.length === 0
              ? 'Click the ground where the street starts. Points near a street land on it.'
              : 'Click each bend, then click the last point again to finish.'}{' '}
            Arrow keys and Enter work too.
          </p>

          {routeProblem && (
            <p role="alert" className="mt-2 text-xs font-medium text-rose-600 dark:text-rose-400">
              {routeProblem}
            </p>
          )}

          <div className="mt-2 flex gap-4">
            {routePoints.length > 1 && (
              <button
                type="button"
                onClick={() => void finishRoute()}
                className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-300"
              >
                Finish street
              </button>
            )}
            {routePoints.length > 0 && (
              <button
                type="button"
                onClick={() => setRoutePoints(routePoints.slice(0, -1))}
                className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-300"
              >
                Remove last point
              </button>
            )}
          </div>
        </div>
      )}

      {canUndo && routePoints.length === 0 && (
        <button type="button" onClick={undoStreets} title="Ctrl+Z" className="btn-ghost shrink-0">
          <Undo2 className="h-4 w-4" />
          Undo street change
        </button>
      )}

      {/* On a phone these would cover the whole city, so they fold away. */}
      <button
        type="button" onClick={() => setShowPlan(open => !open)} aria-expanded={showPlan}
        className={`btn-ghost w-full shrink-0 !justify-between sm:hidden ${showPlan ? 'btn-ghost-active' : ''}`}
      >
        Terrain and versions
        <ChevronDown className={`h-4 w-4 transition-transform duration-200 ${showPlan ? 'rotate-180' : ''}`} />
      </button>
      <div className={`custom-scrollbar min-h-0 w-full flex-col gap-2 overflow-y-auto sm:flex ${showPlan ? 'flex' : 'hidden'}`}>
        {children}
      </div>
    </div>
  );
}