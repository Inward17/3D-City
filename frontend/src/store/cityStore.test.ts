import { describe, it, expect, beforeEach } from 'vitest';
import { useCityStore } from './cityStore';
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
    activeSectors: [],
    isPlacingBuilding: false,
    isPlacingRoute: false,
    buildingTypeToPlace: null,
    routeStart: null,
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

describe('drawing a street', () => {
  const pick = (x: number, z: number) => useCityStore.getState().pickRoutePoint([x, z]);

  beforeEach(() => {
    useCityStore.setState({ locations: [], roads: [], routeStart: null, drawnRoadIds: [], isPlacingRoute: true });
  });

  it('takes the first point as the start, and builds on the second', async () => {
    await pick(0, 0);
    expect(useCityStore.getState().routeStart).toEqual([0, 0]);
    expect(useCityStore.getState().roads).toHaveLength(0);

    useCityStore.setState({ roadTypeToPlace: 'main' });
    await pick(300, 300);
    expect(useCityStore.getState().roads).toMatchObject([
      { path: [[0, 0], [300, 300]], distance: 424, type: 'main' }
    ]);
  });

  it('carries on from where the last street ended', async () => {
    await pick(0, 0);
    await pick(200, 0);
    await pick(200, 200);
    expect(useCityStore.getState().roads.map(r => r.path)).toEqual([[[0, 0], [200, 0]], [[200, 0], [200, 200]]]);
  });

  it('puts the start down when it is clicked again', async () => {
    await pick(0, 0);
    await pick(0, 0);
    expect(useCityStore.getState().routeStart).toBeNull();
    expect(useCityStore.getState().roads).toHaveLength(0);
  });

  it('refuses to run through a building, and says which', async () => {
    useCityStore.setState({ locations: [loc({ id: 'hall', name: 'Town Hall', position: [100, 0, 0] })] });
    await pick(0, 0);
    await pick(200, 0);
    expect(useCityStore.getState().roads).toHaveLength(0);
    expect(useCityStore.getState().routeProblem).toContain('Town Hall');
    // The start is kept, so another end can be tried.
    expect(useCityStore.getState().routeStart).toEqual([0, 0]);
  });

  it('refuses to lay a street along another', async () => {
    await pick(0, 0);
    await pick(200, 0);
    await pick(0, 0);
    expect(useCityStore.getState().roads).toHaveLength(1);
    expect(useCityStore.getState().routeProblem).toMatch(/runs along/);
  });

  it('names a new street, and frees the name when it goes', async () => {
    await pick(0, 0);
    await pick(200, 0);
    const [first] = useCityStore.getState().roads;
    expect(first.name).toBe('New Street 1');

    await useCityStore.getState().removeRoad(first.id);
    expect(useCityStore.getState().roads).toHaveLength(0);
    expect(useCityStore.getState().drawnRoadIds).toEqual([]);
  });

  it('persists the street through the repository', async () => {
    const project = await localRepo.createProject({
      name: 'P', description: '', model_type: 'planning', sectors: [], theme: 'default'
    });
    const before = (await localRepo.getCityData(project.id)).roads.length;
    useCityStore.setState({ currentProjectId: project.id });
    await pick(0, 0);
    await pick(300, 0);
    const stored = (await localRepo.getCityData(project.id)).roads;
    expect(stored).toHaveLength(before + 1);
    expect(stored[stored.length - 1].distance).toBe(300);
  });

  it('forgets a half-drawn street on leaving route mode', async () => {
    await pick(0, 0);
    useCityStore.getState().setIsPlacingRoute(false);
    expect(useCityStore.getState().routeStart).toBeNull();
  });

  it('keeps new buildings off it', async () => {
    await pick(0, 0);
    await pick(300, 0);
    useCityStore.setState({ buildingTypeToPlace: 'Shop' });
    await useCityStore.getState().addBuilding([150, 0, 5], 'In the road');
    expect(useCityStore.getState().locations).toHaveLength(0);
    await useCityStore.getState().addBuilding([150, 0, 60], 'Beside it');
    expect(useCityStore.getState().locations).toHaveLength(1);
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
