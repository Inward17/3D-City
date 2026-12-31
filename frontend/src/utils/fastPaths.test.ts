import { expect, it } from 'vitest';
import * as THREE from 'three';
import { cityPlanningData } from '../data/cityPlanningData';
import { assignCity } from './assignment';
import { levelAtNearest, pathsNear } from './corridor';
import { buildRoadNetwork } from './roadNetwork';
import { corridorSection } from './corridor';
import { stopBarDistance } from './junctionMarkings';
import { junctionsAlong } from './signalStops';
import { OCCUPANTS_PER_VEHICLE } from './trafficDemand';
import { tripsToDrivablePaths } from './tripModel';

/*
  Two shortcuts that took seconds off every edit. Each has to give the answer
  the long way round gives.
*/
const { locations, roads } = cityPlanningData;
const network = buildRoadNetwork(locations, roads, {}, []);

it('steps over the road between junctions without missing a signal', () => {
  const edge = (id: string) => corridorSection(network.roads.find(r => r.road.id === id)!.road.type).edge;
  const signals = network.crossings.filter(c => c.style === 'signals').map(c => ({
    ...c, reach: stopBarDistance(Math.max(edge(c.primaryId), edge(c.secondaryId)))
  }));
  const trips = assignCity(network, locations, 12, OCCUPANTS_PER_VEHICLE, 1, 'clear').trips.filter((_, i) => i % 15 === 0);
  const point = new THREE.Vector3();
  let met = 0;

  for (const path of tripsToDrivablePaths(trips, network, 'left')) {
    const expected: string[] = [];
    let inside: string[] = [];
    const steps = Math.max(2, Math.ceil(path.length / 2));
    for (let i = 0; i <= steps; i++) {
      path.curve.getPointAt(i / steps, point);
      const here = signals.filter(c => Math.hypot(point.x - c.point.x, point.z - c.point.y) <= c.reach).map(c => c.key);
      expected.push(...here.filter(key => !inside.includes(key)));
      inside = here;
    }
    expect(junctionsAlong(path, network).map(s => s.key).sort()).toEqual(expected.sort());
    met += expected.length;
  }
  expect(met).toBeGreaterThan(100);
});

it('levels a junction the same from the nearby road as from all of it', () => {
  for (const { point: { x, y: z }, primaryId, secondaryId } of network.crossings) {
    const arms = [primaryId, secondaryId].map(id => network.roads.find(r => r.road.id === id)!.path);
    const near = pathsNear(arms, x, z, 20);
    expect(near.flat().length).toBeLessThan(arms.flat().length);
    for (let i = 0; i < 200; i++) {
      const [angle, away] = [i * 2.4, 20 * Math.sqrt(i / 200)];
      const [px, pz] = [x + Math.cos(angle) * away, z + Math.sin(angle) * away];
      expect(levelAtNearest(near, px, pz)).toBeCloseTo(levelAtNearest(arms, px, pz), 9);
    }
  }
});
