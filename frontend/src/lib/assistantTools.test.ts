// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
// The Python service's source, as text, via Vite - no Node APIs in an app test.
import backendSource from '../../../backend/app/services/assistant.py?raw';
import { runTool, ToolContext } from './assistantTools';
import { useCityStore } from '../store/cityStore';
import { cityPlanningData } from '../data/cityPlanningData';
import { answer as solve } from '../hooks/assignmentWorker';
import { networkFor } from '../hooks/useRoadNetwork';
import { buildLinks, describe as describeTraffic } from '../utils/assignment';
import { PEOPLE_PER_CAR } from '../utils/trafficDemand';
import { buildTripGraph } from '../utils/tripModel';
import { summarise } from '../utils/scenarioCompare';

/**
 * The assistant's tools, run against the real store and the real analyses.
 *
 * No model involved: these check that each tool does what its definition
 * promises Claude it does, refuses what the UI would refuse, and turns every
 * failure into a result Claude can read rather than an exception that ends the
 * conversation.
 */

const yes: ToolContext = { confirm: async () => true };
const no: ToolContext = { confirm: async () => false };

const parse = (content: string) => JSON.parse(content);

function loadTemplate() {
  const { locations, roads } = cityPlanningData;
  const sectors = [...new Set(locations.map(l => l.zone).filter(Boolean))] as string[];
  useCityStore.setState({
    locations: structuredClone(locations),
    roads: structuredClone(roads),
    activeSectors: sectors,
    crossingStyles: {},
    gradedRoads: [],
    currentProjectId: null,
    selectedLocation: null,
    buildingTypeToPlace: null,
    routePoints: [],
    roadTypeToPlace: 'secondary',
    timeOfDay: 12,
    weather: 'clear',
    trafficRate: 1
  });
}

beforeEach(loadTemplate);

describe('the two halves agree on what tools exist', () => {
  it('has an executor for every tool the backend offers Claude', async () => {
    /*
      The definitions Claude sees live in the Python service and the code that
      runs them lives here. Renaming one side without the other would leave
      Claude calling a tool that silently does nothing.
    */
    const names = [...backendSource.matchAll(/^\s*_tool\(\s*\n?\s*"([a-z_]+)"/gm)].map(m => m[1]);
    expect(names.length).toBeGreaterThan(10);

    for (const name of names) {
      const outcome = await runTool(name, {}, no);
      expect(outcome.content, name).not.toMatch(/has no tool called/);
    }
  });
});

describe('reading the plan', () => {
  it('lists every visible building and road with ids Claude can use', async () => {
    const overview = parse((await runTool('get_city_overview', {}, yes)).content);
    expect(overview.buildings.length).toBe(cityPlanningData.locations.length);
    expect(overview.roads.length).toBe(cityPlanningData.roads.length);
    expect(overview.buildings[0]).toMatchObject({ id: expect.any(String), x: expect.any(Number), z: expect.any(Number) });
    // Streets carry their names, so the answer can talk about places, not ids.
    expect(overview.roads[0]).toMatchObject({ name: '1st Avenue', path: expect.any(Array) });
  });

  it('gives a ward in parts, and finds the rest', async () => {
    const [one] = cityPlanningData.locations;
    useCityStore.setState({
      locations: Array.from({ length: 15_000 }, (_, i) => ({
        ...one, id: `b${i}`, name: `House ${i}`, type: 'Building' as const, position: [(i % 125) * 30, 0, Math.floor(i / 125) * 30] as [number, number, number]
      })),
      roads: []
    });
    const { content } = await runTool('get_city_overview', {}, yes);
    expect(content.length).toBeLessThan(50_000);
    const overview = parse(content);
    expect(overview.totals).toMatchObject({ buildings: 15_000, byType: { Building: 15_000 } });
    expect(overview.buildingsLeftOut).toContain('find_buildings');

    const near = await runTool('find_buildings', { name: '', type: 'any', x: 3000, z: 3000 }, yes);
    expect(near.content.length).toBeLessThan(50_000);
    expect(parse(near.content).buildings[0]).toMatchObject({ x: 3000, z: 3000 });
    const named = parse((await runTool('find_buildings', { name: 'house 14999', type: 'any', x: 0, z: 0 }, yes)).content);
    expect(named).toMatchObject({ matching: 1, buildings: [{ id: 'b14999' }] });
  });

  it('only shows what is drawn, not sectors that are switched off', async () => {
    useCityStore.setState({ activeSectors: [] });
    const overview = parse((await runTool('get_city_overview', {}, yes)).content);
    expect(overview.buildings).toHaveLength(0);
  });

  it('ranks the traffic report busiest first', async () => {
    const report = parse((await runTool('get_traffic_report', {}, yes)).content);
    const saturations = report.busiest.map((l: { saturation: number }) => l.saturation);
    expect(saturations).toEqual([...saturations].sort((a, b) => b - a));
    // The template is lightly loaded at noon - a few vehicles an hour per road -
    // so assert the shape, not a volume the plan does not have.
    expect(report.busiest.length).toBeGreaterThan(0);
    expect(report.busiest[0]).toMatchObject({ road: expect.stringMatching(/Avenue|Street/), direction: expect.stringMatching(/bound$/) });
    expect(report.busiest[0].vehiclesPerHour).toBeGreaterThanOrEqual(0);
    expect(report.totalVehicleHours).toBeGreaterThanOrEqual(0);
  });

  it('reports crossings with a delay for each style', async () => {
    const { crossings, total } = parse((await runTool('get_crossings', {}, yes)).content);
    expect(crossings).toHaveLength(total);
    expect(total).toBeGreaterThan(0);
    const road = crossings[0].roads[0].id;
    const on = parse((await runTool('get_crossings', { road_id: road }, yes)).content);
    expect(on.total).toBeLessThan(total);
    expect(on.crossings.every((c: typeof crossings[0]) => c.roads.some((r: { id: string }) => r.id === road))).toBe(true);
    expect(crossings[0].options.map((o: { style: string }) => o.style)).toContain('roundabout');
  });

  it('reports site issues as lists, empty when there are none', async () => {
    const issues = parse((await runTool('get_site_issues', {}, yes)).content);
    expect(Array.isArray(issues.steepRoads)).toBe(true);
    expect(Array.isArray(issues.zoningBreaches)).toBe(true);
  });
});

describe('traffic', () => {
  it('is measured the same way here and when versions are compared', async () => {
    const { locations, roads, timeOfDay } = useCityStore.getState();
    const report = parse((await runTool('get_traffic_report', {}, yes)).content);
    const compared = summarise(locations, roads, { hour: Math.floor(timeOfDay), trafficRate: 1, weather: 'clear' });
    expect(report.totalVehicleHours).toBeGreaterThan(0);
    expect(report.totalVehicleHours).toBeCloseTo(compared.vehicleHours, 1);

    // And as on screen, which is worked out somewhere else again.
    const network = networkFor(locations, roads, {}, [], useCityStore.getState().groundEpoch);
    const shown = solve({
      links: buildLinks(network, 'clear'), graph: buildTripGraph(network), locations, hour: Math.floor(timeOfDay), rate: 1, occupantsPerVehicle: PEOPLE_PER_CAR
    });
    const hours = describeTraffic(buildLinks(network, 'clear'), shown.demand, shown.solution).totalTravelTime;
    expect(hours).toBeCloseTo(compared.vehicleHours, 1);
  });
});

describe('add_building', () => {
  it('places a building and says so', async () => {
    const outcome = await runTool('add_building', { type: 'School', name: 'Riverside Primary', x: 900, z: 900 }, yes);
    expect(outcome.isError).toBeFalsy();
    expect(outcome.change).toMatch(/Riverside Primary/);
    expect(useCityStore.getState().locations.some(l => l.name === 'Riverside Primary')).toBe(true);
  });

  it('refuses a spot the UI would refuse, and names what is in the way', async () => {
    const occupied = cityPlanningData.locations[0];
    const outcome = await runTool('add_building', {
      type: 'Shop', name: 'Overlap', x: occupied.position[0], z: occupied.position[2]
    }, yes);

    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain(occupied.name);
    expect(useCityStore.getState().locations).toHaveLength(cityPlanningData.locations.length);
    // A refused placement must not leave placement mode armed for the next click.
    expect(useCityStore.getState().buildingTypeToPlace).toBeNull();
  });

  it('rejects a type that does not exist', async () => {
    const outcome = await runTool('add_building', { type: 'Castle', name: 'X', x: 900, z: 900 }, yes);
    expect(outcome.isError).toBe(true);
  });
});

describe('add_road', () => {
  const beyond = { from_x: 280, from_z: 0, to_x: 600, to_z: 0, road_class: 'main' };

  it('builds a street with the class and name asked for', async () => {
    const outcome = await runTool('add_road', { ...beyond, name: 'East Way' }, yes);
    expect(outcome.isError).toBeFalsy();
    expect(useCityStore.getState().roads.find(r => r.name === 'East Way')).toMatchObject({
      type: 'main', path: [[280, 0], [600, 0]]
    });
  });

  it('joins a street it ends beside', async () => {
    // 4th Avenue runs down x = 240.
    await runTool('add_road', { ...beyond, from_x: 245, from_z: 3, to_z: 3 }, yes);
    expect(useCityStore.getState().roads.at(-1)!.path[0]).toEqual([240, 3]);
  });

  it('refuses to run through a building or along a street, and says why', async () => {
    const through = await runTool('add_road', { from_x: -60, from_z: -30, to_x: 60, to_z: -30, road_class: 'secondary' }, yes);
    expect(through.isError).toBe(true);
    expect(through.content).toContain('City Hall');

    const along = await runTool('add_road', { from_x: -240, from_z: -210, to_x: 240, to_z: -210, road_class: 'secondary' }, yes);
    expect(along.isError).toBe(true);
    expect(along.content).toContain('1st Street');
  });
});

describe('remove_building', () => {
  const target = cityPlanningData.locations[0];

  it('asks first, and does nothing when the answer is no', async () => {
    let asked = '';
    const outcome = await runTool('remove_building', { building_id: target.id }, {
      confirm: async q => { asked = q.question; return false; }
    });

    expect(asked).toContain(target.name);
    expect(parse(outcome.content).removed).toBe(false);
    expect(outcome.change).toBeUndefined();
    expect(useCityStore.getState().locations.some(l => l.id === target.id)).toBe(true);
  });

  it('removes the building, and only the building, when approved', async () => {
    const outcome = await runTool('remove_building', { building_id: target.id }, yes);
    const state = useCityStore.getState();

    expect(parse(outcome.content).removed).toBe(true);
    expect(state.locations.some(l => l.id === target.id)).toBe(false);
    expect(state.roads).toHaveLength(cityPlanningData.roads.length);
  });
});

describe('the rest of the plan controls', () => {
  it('rebuilds a crossing, and refuses a key that does not exist', async () => {
    const { crossings: [crossing] } = parse((await runTool('get_crossings', {}, yes)).content);
    expect((await runTool('set_crossing_style', { crossing_key: 'nope', style: 'bridge' }, yes)).isError).toBe(true);

    const outcome = await runTool('set_crossing_style', { crossing_key: crossing.key, style: 'bridge' }, yes);
    expect(outcome.isError).toBeFalsy();
    expect(useCityStore.getState().crossingStyles[crossing.key]).toBe('bridge');
  });

  it('regrades roads and reports the earthworks each needs', async () => {
    const id = cityPlanningData.roads[0].id;
    const outcome = await runTool('regrade_roads', { road_ids: [id] }, yes);

    expect(useCityStore.getState().gradedRoads).toContain(id);
    expect(parse(outcome.content).earthworks[0]).toMatchObject({ roadId: id, cutM3: expect.any(Number), fillM3: expect.any(Number) });
    expect((await runTool('regrade_roads', { road_ids: ['nope'] }, yes)).isError).toBe(true);
  });

  it('leaves crossings and grades alone when the person says no', async () => {
    const { crossings: [crossing] } = parse((await runTool('get_crossings', {}, yes)).content);
    const styles = useCityStore.getState().crossingStyles;
    const graded = useCityStore.getState().gradedRoads;
    const bridge = await runTool('set_crossing_style', { crossing_key: crossing.key, style: 'bridge' }, no);
    const regrade = await runTool('regrade_roads', { road_ids: [cityPlanningData.roads[1].id] }, no);
    expect([bridge.change, regrade.change]).toEqual([undefined, undefined]);
    expect(useCityStore.getState().crossingStyles).toBe(styles);
    expect(useCityStore.getState().gradedRoads).toBe(graded);
  });

  it('sets the scene conditions within their ranges', async () => {
    await runTool('set_time_of_day', { hour: 17.5 }, yes);
    await runTool('set_weather', { weather: 'rain' }, yes);
    await runTool('set_traffic_level', { multiplier: 1.5 }, yes);

    const s = useCityStore.getState();
    expect([s.timeOfDay, s.weather, s.trafficRate]).toEqual([17.5, 'rain', 1.5]);
    expect((await runTool('set_time_of_day', { hour: 30 }, yes)).isError).toBe(true);
    expect((await runTool('set_traffic_level', { multiplier: 10 }, yes)).isError).toBe(true);
  });

  it('selects the building it focuses on', async () => {
    const target = cityPlanningData.locations[2];
    await runTool('focus_on_building', { building_id: target.id }, yes);
    expect(useCityStore.getState().selectedLocation?.id).toBe(target.id);
  });
});

describe('failures stay inside the conversation', () => {
  it('answers an unknown tool with an error result, not an exception', async () => {
    const outcome = await runTool('launch_rockets', {}, yes);
    expect(outcome.isError).toBe(true);
  });

  it('answers malformed arguments with an error result', async () => {
    for (const input of [null, 'text', 42, { x: 'not a number' }]) {
      const outcome = await runTool('add_building', input, yes);
      expect(outcome.isError).toBe(true);
    }
  });
});
