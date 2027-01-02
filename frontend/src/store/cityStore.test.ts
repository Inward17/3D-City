// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { canUndoStreets, useCityStore } from './cityStore';
import { localRepo } from '../lib/localRepo';
import { Location } from '../types/city';
import { getEffectiveDimensions } from '../utils/buildingDimensions';

const loc = (over: Partial<Location> = {}): Location => ({
  id: 'l1',
  name: 'Test',
  type: 'Building',
  position: [0, 0, 0],
  description: '',
  ...over
});

/** Reset the store between tests; zustand keeps state across imports. */
function resetStore() {
  useCityStore.setState({
    locations: [],
    roads: [],
    selectedLocation: null,
    currentProjectId: null,
    saveProblem: null,
    activeSectors: [],
    isPlacingBuilding: false,
    isPlacingRoute: false,
    buildingTypeToPlace: null,
    routePoints: [],
    streetHistory: [],
    selectedRoad: null,
    crossingStyles: {},
    gradedRoads: [],
    roadTypeToPlace: 'secondary',
    cameraController: null
  });
}

beforeEach(() => {
  localStorage.clear();
  resetStore();
});

describe('addBuilding', () => {
  it('does nothing when no building type is selected', async () => {
    await useCityStore.getState().addBuilding([0, 0, 0], 'Nothing');
    expect(useCityStore.getState().locations).toHaveLength(0);
  });

  it('adopts the first active sector as its zone', async () => {
    // Without a zone the viewer filters the new building straight back out,
    // which is why placement appeared to do nothing.
    useCityStore.setState({
      buildingTypeToPlace: 'Hotel',
      activeSectors: ['commercial', 'healthcare']
    });

    await useCityStore.getState().addBuilding([10, 0, 20], 'New Hotel');

    const [created] = useCityStore.getState().locations;
    expect(created.zone).toBe('commercial');
  });

  it('builds it smaller when the plot is', async () => {
    useCityStore.setState({ buildingTypeToPlace: 'Hotel' });
    await useCityStore.getState().addBuilding([10, 0, 20], 'Narrow Hotel', { width: 14, depth: 12 });
    expect(useCityStore.getState().locations[0].design).toEqual({ width: 14, depth: 12 });
  });

  it('leaves the zone undefined when no sectors are active', async () => {
    useCityStore.setState({ buildingTypeToPlace: 'Hotel', activeSectors: [] });
    await useCityStore.getState().addBuilding([0, 0, 0], 'Orphan');
    expect(useCityStore.getState().locations[0].zone).toBeUndefined();
  });

  it('applies a colour based on the building type', async () => {
    useCityStore.setState({ buildingTypeToPlace: 'Hospital', activeSectors: ['healthcare'] });
    await useCityStore.getState().addBuilding([0, 0, 0], 'Clinic');
    expect(useCityStore.getState().locations[0].color).toBe('#f87171');
  });

  it('clears placement mode so a double click cannot place twice', async () => {
    useCityStore.setState({
      buildingTypeToPlace: 'Shop',
      isPlacingBuilding: true,
      activeSectors: ['commercial']
    });

    await useCityStore.getState().addBuilding([0, 0, 0], 'Shop');

    const state = useCityStore.getState();
    expect(state.isPlacingBuilding).toBe(false);
    expect(state.buildingTypeToPlace).toBeNull();
  });

  it('persists through the repository when a project is open', async () => {
    const project = await localRepo.createProject({
      name: 'P', description: '', model_type: 'planning', sectors: ['commercial'], theme: 'default'
    });
    useCityStore.setState({
      currentProjectId: project.id,
      buildingTypeToPlace: 'Hotel',
      activeSectors: ['commercial']
    });

    await useCityStore.getState().addBuilding([30, 0, 40], 'Stored Hotel');

    const { locations } = await localRepo.getCityData(project.id);
    expect(locations.map(l => l.name)).toContain('Stored Hotel');
  });
});

describe('moving between projects', () => {
  const make = (name: string) =>
    localRepo.createProject({ name, description: '', model_type: 'planning', sectors: ['commercial'], theme: 'default' });

  it('leaves the last one behind, with what was selected and half drawn in it', async () => {
    const [a, b] = [await make('A'), await make('B')];
    await useCityStore.getState().fetchProjectData(a.id);
    useCityStore.setState({
      selectedLocation: useCityStore.getState().locations[0], isPlacingRoute: true, routePoints: [[0, 0]]
    });
    const slow = useCityStore.getState().fetchProjectData(a.id);
    const opened = useCityStore.getState().fetchProjectData(b.id);
    expect(useCityStore.getState()).toMatchObject({ locations: [], selectedLocation: null, isPlacingRoute: false, routePoints: [] });
    await Promise.all([slow, opened]);
    const ids = (await localRepo.getCityData(b.id)).locations.map(l => l.id);
    expect(useCityStore.getState().locations.map(l => l.id)).toEqual(ids);
    expect(useCityStore.getState().loading).toBe(false);
  });

  it('keeps what was built while another building was being saved', async () => {
    const project = await make('C');
    useCityStore.setState({ currentProjectId: project.id, activeSectors: ['industrial', 'education'], buildingTypeToPlace: 'School' });
    const saving = useCityStore.getState().addBuilding([400, 0, 400], 'Slow School');
    useCityStore.setState(s => ({ locations: [...s.locations, loc({ id: 'meanwhile' })] }));
    await saving;
    expect(useCityStore.getState().locations.map(l => l.id)).toContain('meanwhile');
    expect(useCityStore.getState().locations.at(-1)).toMatchObject({ name: 'Slow School', zone: 'education' });
  });
});

it('takes back a crossing style and a regrade', () => {
  const s = useCityStore.getState();
  s.setCrossingStyle('a~b', 'bridge');
  s.setGradedRoads(['a']);
  s.undoStreets();
  expect(useCityStore.getState()).toMatchObject({ crossingStyles: { 'a~b': 'bridge' }, gradedRoads: [] });
  s.undoStreets();
  expect(useCityStore.getState().crossingStyles).toEqual({});
});

describe('when storage fails', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('keeps the change on screen and says it was not saved', async () => {
    vi.spyOn(localRepo, 'setStreets').mockRejectedValue(new Error('No room left.'));
    useCityStore.setState({ currentProjectId: 'p' });
    useCityStore.getState().setGradedRoads(['r']);
    await vi.waitFor(() => expect(useCityStore.getState().saveProblem).toContain('No room left.'));
    expect(useCityStore.getState().gradedRoads).toEqual(['r']);
  });

  it('leaves nothing open to save over a project it could not read', async () => {
    vi.spyOn(localRepo, 'getCity').mockRejectedValue(new Error('broken'));
    useCityStore.setState({ currentProjectId: 'other', locations: [loc()] });
    await useCityStore.getState().fetchProjectData('p');
    expect(useCityStore.getState()).toMatchObject({ currentProjectId: null, locations: [], roads: [] });
    expect(useCityStore.getState().saveProblem).toBeTruthy();
  });

  it('keeps what is on screen when reading it a second time fails', async () => {
    vi.spyOn(localRepo, 'getCity').mockRejectedValue(new Error('broken'));
    useCityStore.setState({ currentProjectId: 'p', loading: false, locations: [loc()] });
    await useCityStore.getState().fetchProjectData('p');
    expect(useCityStore.getState()).toMatchObject({ currentProjectId: 'p', locations: [loc()], loading: false });
    expect(useCityStore.getState().saveProblem).toContain('another tab');
  });
});

describe('drawing a street', () => {
  const pick = (x: number, z: number) => useCityStore.getState().pickRoutePoint([x, z]);
  /** Click each point, and the last one twice. */
  const draw = async (...points: Array<[number, number]>) => {
    for (const p of points) await pick(...p);
    await pick(...points[points.length - 1]);
  };
  const state = () => useCityStore.getState();

  beforeEach(() => {
    useCityStore.setState({ locations: [], roads: [], isPlacingRoute: true });
  });

  it('builds one street through every point, with the bends rounded', async () => {
    useCityStore.setState({ roadTypeToPlace: 'main' });
    await pick(0, 0);
    await pick(200, 0);
    await pick(200, 200);
    expect(state().roads).toHaveLength(0);
    await pick(200, 200);
    const [road] = state().roads;
    expect(state().roads).toHaveLength(1);
    expect(road).toMatchObject({ corners: [[0, 0], [200, 0], [200, 200]], type: 'main', name: 'New Street 1' });
    expect(road.path.length).toBeGreaterThan(3);
    expect(road.distance).toBeLessThan(400);
    expect(state().routePoints).toEqual([]);
  });

  it('puts the start down when it is clicked again', async () => {
    await draw([0, 0]);
    expect(state().routePoints).toEqual([]);
    expect(state().roads).toHaveLength(0);
  });

  it('refuses a point through a building, says which, and keeps the rest', async () => {
    useCityStore.setState({ locations: [loc({ id: 'hall', name: 'Town Hall', position: [100, 0, 0] })] });
    await pick(0, 0);
    await pick(200, 0);
    expect(state().routeProblem).toContain('Town Hall');
    expect(state().routePoints).toEqual([[0, 0]]);
  });

  it('refuses to lay a street along another, or one too short', async () => {
    await draw([0, 0], [200, 0]);
    await draw([0, 0], [150, 0]);
    expect(state().roads).toHaveLength(1);
    useCityStore.setState({ routePoints: [] });
    await draw([0, 100], [10, 100]);
    expect(state().routeProblem).toMatch(/at least 20 m/);
  });

  it('forgets a half-drawn street on leaving route mode', async () => {
    await pick(0, 0);
    state().setIsPlacingRoute(false);
    expect(state().routePoints).toEqual([]);
  });

  it('keeps new buildings off it, and cannot be undone once one is up', async () => {
    await draw([0, 0], [300, 0]);
    expect(canUndoStreets(state())).toBe(true);
    useCityStore.setState({ buildingTypeToPlace: 'Shop' });
    await state().addBuilding([150, 0, 5], 'In the road');
    expect(state().locations).toHaveLength(0);
    await state().addBuilding([150, 0, 60], 'Beside it');
    expect(state().locations).toHaveLength(1);
    expect(canUndoStreets(state())).toBe(false);
  });
});

describe('editing a street', () => {
  const state = () => useCityStore.getState();
  const [ew, ns] = [
    { id: 'ew', name: 'East', path: [[-200, 0], [200, 0]] as Array<[number, number]>, distance: 400, type: 'main' as const },
    { id: 'ns', name: 'North', path: [[-100, -100], [-100, 100]] as Array<[number, number]>, distance: 200, type: 'main' as const }
  ];
  let projectId = '';

  beforeEach(async () => {
    const project = await localRepo.createProject({ name: 'P', description: '', model_type: 'planning', sectors: [], theme: 'default' });
    projectId = project.id;
    useCityStore.setState({
      currentProjectId: projectId, roads: [ew, ns], crossingStyles: { 'ew~ns': 'bridge' }, gradedRoads: ['ew']
    });
  });

  it('splits it, keeps its junctions and grading, stores all three, and undoes them', async () => {
    state().splitRoad('ew', [100, 3]);
    const [first, second] = state().roads;
    expect([first.path, second.path]).toEqual([[[-200, 0], [100, 0]], [[100, 0], [200, 0]]]);
    expect(state().gradedRoads).toEqual(['ew', second.id]);
    expect(state().crossingStyles).toEqual({ 'ew~ns': 'bridge' });
    expect(await localRepo.getCity(projectId)).toMatchObject({ roads: state().roads, crossingStyles: state().crossingStyles, gradedRoads: state().gradedRoads });

    state().undoStreets();
    expect(state().roads).toEqual([ew, ns]);
    expect((await localRepo.getCity(projectId)).roads).toEqual([ew, ns]);
  });

  it('bends it, or says why not and leaves it', () => {
    state().editRoad('ew', { corners: [[-200, 0], [60, 40], [200, 0]] });
    expect(state().roads[0].corners).toHaveLength(3);
    const bent = state().roads;
    state().editRoad('ew', { corners: [[-200, 0], [60, 40], [50, 40], [200, 0]] });
    expect(state().roadProblem).toMatch(/too sharp/);
    expect(state().roads).toBe(bent);
  });

  it('renames, reclasses and removes it', () => {
    state().renameRoad('ew', '  High Street ');
    state().editRoad('ew', { type: 'residential' });
    expect(state().roads[0]).toMatchObject({ name: 'High Street', type: 'residential' });
    state().renameRoad('ew', '   ');
    expect(state().roads[0].name).toBe('High Street');
    state().removeRoad('ew');
    expect([state().roads.map(r => r.id), state().crossingStyles, state().gradedRoads]).toEqual([['ns'], {}, []]);
  });
});

describe('turning a building', () => {
  const turn = (neighbourX: number, angle: number) => {
    useCityStore.setState({
      locations: [
        loc({ design: { width: 20, depth: 20 } }),
        loc({ id: 'l2', position: [neighbourX, 0, 0], design: { width: 20, depth: 20 } })
      ]
    });
    useCityStore.getState().updateLocationDesign('l1', { angle });
    return useCityStore.getState().locations[0].design?.angle;
  };

  it('turns where there is room', () => expect(turn(60, 45)).toBe(45));
  it('keeps the gap to a neighbour it was clear of', () => expect(turn(27, 45)).toBeUndefined());
  // Real buildings stand closer than the gap; that is no leave to overlap them.
  it('never turns into a neighbour already inside the gap', () => {
    expect(turn(22, 5)).toBe(5);
    expect(turn(22, 45)).toBeUndefined();
  });
});

describe('removeLocation', () => {
  const a = loc({ id: 'a' });
  const b = loc({ id: 'b', position: [100, 0, 0] });
  const c = loc({ id: 'c', position: [200, 0, 0] });

  beforeEach(() => {
    useCityStore.setState({
      locations: [a, b, c],
      roads: [{ id: 'r1', path: [[0, 40], [200, 40]], distance: 200, type: 'main' }]
    });
  });

  it('removes the building', async () => {
    await useCityStore.getState().removeLocation('a');
    expect(useCityStore.getState().locations.map(l => l.id)).toEqual(['b', 'c']);
  });

  it('leaves the street it stood on', async () => {
    await useCityStore.getState().removeLocation('a');
    expect(useCityStore.getState().roads.map(r => r.id)).toEqual(['r1']);
  });

  it('clears the selection when the selected building is deleted', async () => {
    useCityStore.setState({ selectedLocation: a });
    await useCityStore.getState().removeLocation('a');
    expect(useCityStore.getState().selectedLocation).toBeNull();
  });

  it('keeps a different selection intact', async () => {
    useCityStore.setState({ selectedLocation: c });
    await useCityStore.getState().removeLocation('a');
    expect(useCityStore.getState().selectedLocation?.id).toBe('c');
  });
});

describe('camera preset intent', () => {
  it('records the preset even with no camera rig mounted', () => {
    // AddMenu's aerial gate and the toolbar highlight both key off this, and
    // it used to be written only by a rig that the UI never called.
    useCityStore.getState().animateToPreset('aerial');
    expect(useCityStore.getState().cameraState.preset).toBe('aerial');
  });

  it('delegates to the registered controller', () => {
    const calls: string[] = [];
    useCityStore.getState().registerCameraController({
      animateToPreset: (p) => calls.push(p),
      flyToLocation: () => calls.push('fly')
    });

    useCityStore.getState().animateToPreset('cinematic');
    useCityStore.getState().flyToCameraLocation([1, 2, 3]);

    expect(calls).toEqual(['cinematic', 'fly']);
  });

  it('does not throw when no controller is registered', () => {
    expect(() => useCityStore.getState().flyToCameraLocation([0, 0, 0])).not.toThrow();
  });
});

describe('framing a selected building', () => {
  /** Where the camera and its orbit target end up when `location` is selected. */
  function frame(location: Location) {
    let seen: { position: number[]; offset?: number[] } | null = null;
    useCityStore.getState().registerCameraController({
      animateToPreset: () => {},
      flyToLocation: (position, offset) => { seen = { position, offset }; }
    });

    useCityStore.getState().flyToLocation(location);
    useCityStore.getState().registerCameraController(null);

    const { position, offset } = seen!;
    return {
      target: position,
      // Camera sits at target + offset; only the horizontal reach matters for
      // "am I inside the building".
      horizontal: Math.hypot(offset![0], offset![2]),
      height: position[1] + offset![1]
    };
  }

  const building = (over: Partial<Location> = {}): Location => ({
    id: 'b', name: 'b', type: 'Building', position: [0, 0, 0],
    description: '', zone: 'commercial', ...over
  });

  it('stands outside the footprint rather than inside it', () => {
    // The old fixed [10, 10, 10] offset sat well within a 40 m-wide tower.
    for (const width of [8, 20, 40, 80]) {
      const b = building({ design: { width, depth: width } });
      const { horizontal } = frame(b);
      expect(horizontal, `camera inside a ${width} m building`)
        .toBeGreaterThan(Math.hypot(width, width) / 2);
    }
  });

  it('backs off further for a taller building', () => {
    const low = frame(building({ design: { floors: 1 } })).horizontal;
    const tall = frame(building({ design: { floors: 40 } })).horizontal;
    expect(tall).toBeGreaterThan(low);
  });

  it('looks at the middle of the building, not the ground', () => {
    const b = building({ design: { floors: 20 } });
    const { target } = frame(b);
    expect(target[1]).toBeGreaterThan(0);
    expect(target[1]).toBeLessThan(getEffectiveDimensions(b).height);
  });

  it('keeps the camera above the target', () => {
    expect(frame(building({ design: { floors: 30 } })).height)
      .toBeGreaterThan(0);
  });

  it('stays within the orbit controls’ range', () => {
    // controls.minDistance = 8, maxDistance = 1600.
    for (const floors of [1, 60]) {
      const { horizontal } = frame(building({ design: { floors } }));
      expect(horizontal).toBeGreaterThan(8);
      expect(horizontal).toBeLessThan(1600);
    }
  });
});
