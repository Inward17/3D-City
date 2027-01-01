import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router';
import { CityScene } from './CityScene';
import { CityControls } from './CityControls';
import { AddMenu } from './AddMenu';
import { LocationInfo } from './LocationInfo';
import { SectorSelector } from '../features/projects/components/SectorSelector';
import { SectorAnalytics } from './SectorAnalytics';
import { LocationComments } from './LocationComments';
import { MiniMap } from './MiniMap';
import { DarkModeToggle } from './DarkModeToggle';
import { MapBackground } from './MapBackground';
import { CameraUIControls } from './CameraUIControls';
import {
  ArrowLeft, Loader2, Layers, BarChart3, MessageCircle, GitFork, SlidersHorizontal, MessagesSquare, ClipboardCheck, PanelsTopLeft
} from 'lucide-react';
import { AssistantPanel } from './AssistantPanel';
import { useAssistant } from '../hooks/useAssistant';
import { IntersectionPanel } from './IntersectionPanel';
import { IntersectionInfo } from './IntersectionInfo';
import { RoadChecksPanel } from './RoadChecksPanel';
import { StreetInfo } from './StreetInfo';
import { useProjectStore } from '../store/projectStore';
import { useTerrainLoader } from '../hooks/useTerrainLoader';
import { useWater } from '../hooks/useWater';
import { TerrainPanel } from './TerrainPanel';
import { ScenarioPanel } from './ScenarioPanel';
import { useShallow } from 'zustand/react/shallow';
import { notSaved, useCityStore } from '../store/cityStore';
import { savePlanFile } from '../lib/savePlanFile';
import { ErrorBoundary } from './ErrorBoundary';
import { onOtherTab } from '../lib/localRepo';
import { formatSite } from '../utils/formatSite';
import { selectVisibleCity } from '../utils/selectVisibleCity';

export function CityViewer() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { projects, unopenable, fetchProjects, updateProject } = useProjectStore();
  /** Every project here has been read, so one that is missing is not coming. */
  const [looked, setLooked] = useState(false);
  const {
    locations: userLocations,
    roads: userRoads,
    fetchProjectData,
    loading,
    selectedLocation,
    showGeoMap,
    setActiveSectors,
    showIntersections,
    setShowIntersections,
    saveProblem
  } = useCityStore(useShallow(s => ({
    locations: s.locations, roads: s.roads, fetchProjectData: s.fetchProjectData, loading: s.loading,
    selectedLocation: s.selectedLocation, showGeoMap: s.showGeoMap, setActiveSectors: s.setActiveSectors,
    showIntersections: s.showIntersections, setShowIntersections: s.setShowIntersections,
    saveProblem: s.saveProblem
  })));
  const [showSectorPanel, setShowSectorPanel] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [mobileControls, setMobileControls] = useState(false);
  const [showAssistant, setShowAssistant] = useState(false);
  const [showChecks, setShowChecks] = useState(false);
  /** Top bar and side panels put away, leaving the city and the camera bar. */
  const [bare, setBare] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]');
      if (e.key.toLowerCase() !== 'h' || e.ctrlKey || e.metaKey || e.altKey || e.repeat || typing) return;
      setBare(b => !b);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  /*
    Owned here rather than by the panel, so closing the panel does not end
    the conversation - and a turn already running finishes in the background.
  */
  const assistant = useAssistant(id);

  const [showComments, setShowComments] = useState(false);
  const [commentsLocationId, setCommentsLocationId] = useState<string | null>(null);

  // Memoize project to prevent unnecessary re-renders
  const project = useMemo(() =>
    projects.find(p => p.id === id),
    [projects, id]);

  // Tabs were all "Vite + React + TS"; name the one that is open.
  useEffect(() => {
    if (project?.name) document.title = `${project.name} · 3D City Planner`;
  }, [project?.name]);

  // Memoize active sectors based on project id and sectors
  const activeSectors = useMemo(() =>
    project?.sectors || [],
    [project?.sectors]);

  // Initial data fetching
  useEffect(() => {
    fetchProjects().catch(error => console.error('Projects could not be read:', error)).finally(() => setLooked(true));
  }, [fetchProjects]);

  // Changed in another tab: read it again, or the next change made here would
  // put back what this tab remembers.
  useEffect(() => onOtherTab(changed => {
    if (changed === id) fetchProjects().catch(notSaved);
  }), [id, fetchProjects]);

  // Refetch when the sector selection changes too: newly activated sectors need
  // their template buildings materialised into storage before they can render.
  useEffect(() => {
    if (id && project) {
      void fetchProjectData(id, project.model_type, project.sectors || []);
    }
  }, [id, project, fetchProjectData]);

  // Memoised, because a new object would mean a new site and a new download.
  const site = useMemo(
    () => (project?.center_lat != null && project?.center_lng != null
      ? { lat: project.center_lat, lng: project.center_lng, scale: project.scale ?? 'district' as const }
      : null),
    [project?.center_lat, project?.center_lng, project?.scale]
  );
  const streetSelected = useCityStore(s => s.selectedRoad !== null);
  const terrain = useTerrainLoader(site, project?.id);
  useWater(site);

  // The sun's path and the side traffic drives on follow from where this is.
  // Both were worked out from a latitude nothing ever set, so every project on
  // Earth had Pune's sun.
  useEffect(() => {
    if (!site) return;
    const { setLatitude, setLongitude } = useCityStore.getState();
    setLatitude(site.lat);
    setLongitude(site.lng);
  }, [site]);

  // Mirror the viewer's sector selection into the store so newly placed
  // buildings can adopt a zone that's actually visible.
  useEffect(() => {
    setActiveSectors(activeSectors);
  }, [activeSectors, setActiveSectors]);

  /*
    Storage is the single source of truth for what's in the city. Template
    buildings for the active sectors are materialised into storage on load
    (see localRepo.ensureSectorLocations), so this view no longer merges the
    static template in on top — doing both drew every seeded building twice and
    left the on-screen ids unmatched by anything in the store, which is why
    route drawing had nothing to connect to.
  */
  const { combinedLocations, combinedRoads } = useMemo(() => {
    if (!project || !userLocations || !userRoads) {
      return { combinedLocations: [], combinedRoads: [] };
    }

    const visible = selectVisibleCity(userLocations, userRoads, activeSectors);
    return { combinedLocations: visible.locations, combinedRoads: visible.roads };
  }, [project, userLocations, userRoads, activeSectors]);

  if (!project && looked) {
    const reason = unopenable.find(p => p.id === id)?.reason;
    return (
      <div className="grid min-h-screen place-content-center justify-items-center gap-4 px-6 text-center">
        <h1 className="page-title">{reason ? 'This project cannot be opened' : 'Project not found'}</h1>
        <p className="max-w-md text-sm leading-relaxed text-[var(--muted)]">
          {reason ? `It was made by another version of the planner: ${reason}.`
            : 'Projects are kept in the browser they were made in. This one is not in this browser, or has been deleted.'}
        </p>
        <Link to="/projects" className="btn-primary">All projects</Link>
      </div>
    );
  }

  // Wait for the ground too: laying the city out on one landscape and then
  // moving it to another costs twice the work and looks like a fault.
  if (!project || loading || !terrain.settled) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div role="status" className="flex items-center gap-2 text-sm text-[var(--muted)]">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span>{project && site && !terrain.settled ? `Fetching the ground at ${formatSite(site.lat, site.lng)}` : 'Opening project'}</span>
        </div>
      </div>
    );
  }

  const handleSectorChange = async (sectors: string[]) => {
    if (project) {
      await updateProject(project.id, {
        sectors,
        updated_at: new Date().toISOString()
      }).catch(notSaved);
    }
  };

  const handleLocationComments = (locationId: string) => {
    setCommentsLocationId(locationId);
    setShowComments(true);
  };

  const exportPlan = () => {
    const { locations, roads, crossingStyles, gradedRoads } = useCityStore.getState();
    savePlanFile(project, { locations, roads, crossingStyles, gradedRoads });
  };

  return (
    <div id="city-viewer-container" className="flex h-screen w-full flex-col">
      {saveProblem && (
        <div role="alert" className="z-30 flex flex-wrap items-center justify-between gap-3 bg-rose-700 px-4 py-2 text-sm text-white">
          <span>{saveProblem}</span>
          <span className="flex gap-4">
            {/* Without an open project there is nothing on screen worth keeping. */}
            {useCityStore.getState().currentProjectId && (
              <button type="button" className="font-semibold underline" onClick={exportPlan}>Export the plan</button>
            )}
            <button type="button" className="font-semibold underline" onClick={() => useCityStore.setState({ saveProblem: null })}>Dismiss</button>
          </span>
        </div>
      )}
      {/* Analytics is closed from the top bar, so that keeps it. */}
      <header className={`z-20 border-b border-[var(--rule)] bg-[var(--paper)] ${bare && !showAnalytics ? 'hidden' : ''}`}>
        <div className="flex items-center justify-between gap-2 px-3 py-2.5 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <button
              onClick={() => navigate('/projects')}
              className="btn-ghost !px-2.5"
              aria-label="Back to projects"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate font-display text-base font-semibold leading-tight">
                {project.name}
              </h1>
              {/* Metadata, not navigation: on a phone the title needs the room. */}
              <p className="hidden items-center gap-1.5 whitespace-nowrap text-xs text-slate-500 dark:text-slate-400 sm:flex">
                {combinedLocations.length} buildings, {combinedRoads.length} streets
                {site && <span className="font-mono text-[11px]"> · {formatSite(site.lat, site.lng)}</span>}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2 [&>button]:max-lg:!px-2.5">
            <DarkModeToggle />
            <button
              onClick={() => {
                setShowAssistant(!showAssistant);
                setShowChecks(false);
                setShowIntersections(false);
                setShowSectorPanel(false);
                // On a phone the column is folded away; open it with the panel.
                if (!showAssistant) setMobileControls(true);
              }}
              className={`btn-ghost ${showAssistant ? 'btn-ghost-active' : ''}`}
              aria-pressed={showAssistant}
            >
              <MessagesSquare className="h-4 w-4" />
              <span className="sr-only lg:not-sr-only">Assistant</span>
            </button>
            <button
              onClick={() => setShowAnalytics(!showAnalytics)}
              aria-pressed={showAnalytics}
              className={`btn-ghost ${showAnalytics ? 'btn-ghost-active' : ''}`}
            >
              <BarChart3 className="h-4 w-4" />
              <span className="sr-only lg:not-sr-only">Analytics</span>
            </button>
            {selectedLocation && (
              <button
                onClick={() => handleLocationComments(selectedLocation.id)}
                className="btn-ghost"
              >
                <MessageCircle className="h-4 w-4" />
                <span className="sr-only lg:not-sr-only">Comments</span>
              </button>
            )}
            <button
              onClick={() => { setShowIntersections(!showIntersections); setShowSectorPanel(false); setShowAssistant(false); setShowChecks(false); }}
              aria-pressed={showIntersections}
              className={`btn-ghost ${showIntersections ? 'btn-ghost-active' : ''}`}
            >
              <GitFork className="h-4 w-4" />
              <span className="sr-only lg:not-sr-only">Intersections</span>
            </button>
            <button
              onClick={() => {
                setShowChecks(!showChecks);
                setShowIntersections(false);
                setShowSectorPanel(false);
                setShowAssistant(false);
                if (!showChecks) setMobileControls(true);
              }}
              className={`btn-ghost ${showChecks ? 'btn-ghost-active' : ''}`}
              aria-pressed={showChecks}
            >
              <ClipboardCheck className="h-4 w-4" />
              <span className="sr-only lg:not-sr-only">Road checks</span>
            </button>
            <button
              onClick={() => { setShowSectorPanel(!showSectorPanel); setShowIntersections(false); setShowAssistant(false); setShowChecks(false); }}
              aria-pressed={showSectorPanel}
              className={`btn-ghost ${showSectorPanel ? 'btn-ghost-active' : ''}`}
            >
              <Layers className="h-4 w-4" />
              <span className="sr-only lg:not-sr-only">Sectors</span>
            </button>
          </div>
        </div>
      </header>

      <div className="relative min-h-0 flex-grow">
        {showGeoMap && <MapBackground />}
        {/*
          The scene stays mounted for the life of the page. It used to be
          swapped out for Analytics, which destroyed the WebGL context and the
          camera along with it — a black screen on the way back and the view
          reset to its start. Analytics now covers it and the scene pauses.
        */}
        <div className="absolute inset-0">
          {/* No graphics, or a part of the scene that failed: the panels around it still work. */}
          <ErrorBoundary
            fallback={
              <p role="alert" className="grid h-full place-content-center px-6 text-center text-sm text-[var(--muted)]">
                The 3D view could not be shown. Reload the page, and check that the browser has hardware acceleration on.
              </p>
            }
          >
            <CityScene locations={combinedLocations} roads={combinedRoads} paused={showAnalytics} />
          </ErrorBoundary>
        </div>

        {/*
          Overlay chrome. One grid decides where every panel goes.

          Each panel used to position itself with `absolute` into a corner of
          its own choosing, so nothing stopped two of them claiming the same
          space: the controls ran under the mini map at every common screen
          height (140 px of them unreachable at 1366×768), the Sectors and
          Intersections lists landed half on top of the controls, and the
          camera bar slid under the mini map on a tablet. The controls panel
          even capped its height with `100vh - 20rem`, a guess at how tall the
          mini map was.

          Here a panel only says how big it is; the grid says where. A column
          that runs out of height scrolls its panel instead of overlapping the
          next one. The grid ignores the pointer so the canvas behind it still
          takes drags; each panel takes it back.
        */}
        {!showAnalytics && (
          <div
            className="pointer-events-none absolute inset-0 z-10 grid grid-cols-1
                       grid-rows-[minmax(0,1fr)_auto] gap-3 p-3
                       sm:grid-cols-[minmax(0,max-content)_minmax(0,1fr)_minmax(0,max-content)] sm:p-4"
          >
            <aside
              aria-label="Build"
              className={`col-start-1 row-start-1 flex min-h-0 flex-col items-start gap-3
                          xl:row-span-2 [&>*]:pointer-events-auto ${mobileControls ? 'max-sm:hidden' : ''}
                          ${bare ? '!hidden' : ''}`}
            >
              <AddMenu>
                <TerrainPanel
                  status={terrain.status}
                  onFetch={terrain.fetchTerrain}
                  onUseSynthetic={terrain.useSynthetic}
                  onUpload={terrain.uploadTerrain}
                  onRemoveUpload={terrain.removeUpload}
                />
                <ScenarioPanel />
              </AddMenu>
              {/* Whatever is selected sits at the foot of the column. The street
                  panel is short, so it is the menus above that give way. */}
              <div className={`mt-auto flex max-w-full flex-col ${streetSelected ? 'shrink-0' : 'min-h-0'}`}>
                <LocationInfo />
                <IntersectionInfo />
                <StreetInfo />
              </div>
            </aside>

            <aside
              aria-label="View"
              className={`${mobileControls ? 'absolute inset-x-3 top-3 bottom-20 flex' : 'hidden'}
                          min-h-0 flex-col items-end gap-3
                          sm:static sm:col-start-3 sm:row-start-1 sm:flex xl:row-span-2
                          [&>*]:pointer-events-auto ${bare ? '!hidden' : ''}`}
            >
              {/*
                The header's Intersections and Sectors buttons swap what this
                column shows, rather than dropping a second panel on top of the
                first and leaving half of it peeking out underneath.
              */}
              {showAssistant ? (
                <AssistantPanel assistant={assistant} onClose={() => setShowAssistant(false)} />
              ) : showChecks ? (
                <RoadChecksPanel onClose={() => setShowChecks(false)} />
              ) : showIntersections ? (
                <IntersectionPanel onClose={() => setShowIntersections(false)} />
              ) : showSectorPanel ? (
                <div className="panel custom-scrollbar min-h-0 w-[23rem] max-w-full overflow-y-auto p-4">
                  <h3 className="panel-heading mb-3">Active sectors</h3>
                  <SectorSelector
                    modelType={project.model_type}
                    selectedSectors={activeSectors}
                    onChange={handleSectorChange}
                  />
                  <p className="mt-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                    A building you place joins the sector that suits it, or else the first one switched on.
                  </p>
                </div>
              ) : (
                <CityControls />
              )}
              <div className="mt-auto hidden sm:block">
                <MiniMap
                  locations={combinedLocations}
                  roads={combinedRoads}
                />
              </div>
            </aside>

            <div
              className="col-start-1 row-start-2 flex min-w-0 items-center justify-center gap-2
                         sm:col-span-3 xl:col-span-1 xl:col-start-2 [&>*]:pointer-events-auto"
            >
              <CameraUIControls />
              {/* Hidden, not removed, so a panel comes back as it was left. */}
              <button
                type="button"
                onClick={() => setBare(!bare)}
                aria-pressed={bare}
                aria-label="Hide panels"
                title={bare ? 'Show panels (H)' : 'Hide panels (H)'}
                className={`btn-ghost shrink-0 !px-2.5 ${bare ? 'btn-ghost-active' : ''}`}
              >
                <PanelsTopLeft className="h-4 w-4" />
              </button>
              {/* On a phone the view controls fold away behind one button. */}
              <button
                type="button"
                onClick={() => setMobileControls(open => !open)}
                aria-expanded={mobileControls}
                aria-label={mobileControls ? 'Hide view controls' : 'Show view controls'}
                className={`btn-ghost shrink-0 !px-2.5 sm:hidden ${bare ? 'hidden' : ''} ${mobileControls ? 'btn-ghost-active' : ''}`}
              >
                <SlidersHorizontal className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {showAnalytics && (
          <div className="absolute inset-0 z-20 overflow-y-auto bg-[var(--paper)] p-6">
            <div className="mx-auto max-w-7xl">
              <div className="mb-6">
                <h2 className="page-title mb-1">
                  Analytics
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Sector performance, usage patterns and city metrics
                </p>
              </div>
              <SectorAnalytics
                locations={combinedLocations}
                roads={combinedRoads}
                activeSectors={activeSectors}
                modelType={project.model_type}
              />
            </div>
          </div>
        )}
      </div>

      {/* Comments Modal */}
      {showComments && commentsLocationId && selectedLocation && (
        <LocationComments
          key={commentsLocationId}
          projectId={project.id}
          locationId={commentsLocationId}
          locationName={selectedLocation.name}
          onClose={() => {
            setShowComments(false);
            setCommentsLocationId(null);
          }}
        />
      )}
    </div>
  );
}