import { describe, expect, it } from 'vitest';
import { cityPlanningData } from '../data/cityPlanningData';
import type { DriveOn } from './drivingSide';
import { drivingSide } from './drivingSide';
import { assignCity } from './assignment';
import type { CrossingStyle } from './roadCrossings';
import { buildRoadNetwork } from './roadNetwork';
import { BUS, CAR, TRUCK } from './scale';
import { Traffic, Vehicle } from './traffic';
import { OCCUPANTS_PER_VEHICLE } from './trafficDemand';
import { tripsToDrivablePaths } from './tripModel';

const { locations, roads } = cityPlanningData;

/** The same dice every run. */
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** How deep two vehicles are inside one another, metres; zero when apart. */
function overlap(a: Vehicle, b: Vehicle): number {
  if (Math.abs(a.y - b.y) > 3) return 0;
  const [x, z] = [b.x - a.x, b.z - a.z];
  if (Math.hypot(x, z) > (a.length + b.length) / 2 + 2) return 0;
  let least = Infinity;
  for (const [ux, uz] of [[a.dx, a.dz], [-a.dz, a.dx], [b.dx, b.dz], [-b.dz, b.dx]]) {
    const half = (v: Vehicle) =>
      Math.abs(v.dx * ux + v.dz * uz) * v.length / 2 + Math.abs(-v.dz * ux + v.dx * uz) * v.width / 2;
    least = Math.min(least, half(a) + half(b) - Math.abs(x * ux + z * uz));
  }
  return Math.max(0, least);
}

function drive(style: CrossingStyle, count: number, seconds: number, driveOn: DriveOn = 'left', seed = 7) {
  const plain = buildRoadNetwork(locations, roads, {}, []);
  const network = buildRoadNetwork(locations, roads, Object.fromEntries(plain.crossings.map(c => [c.key, style])), []);
  const { trips } = assignCity(network, locations, 9, OCCUPANTS_PER_VEHICLE, 1, 'clear');
  const traffic = new Traffic(tripsToDrivablePaths(trips, network, driveOn), network, drivingSide(driveOn), dice(seed));
  const random = dice(seed + 1);
  for (let i = 0; i < count; i++) {
    const [size, slow] = i % 8 === 0 ? [BUS, 0.65] : i % 4 === 1 ? [TRUCK, 0.7] : [CAR, 0.95];
    traffic.add(size, slow + random() * 0.1, size !== CAR || i % 2 === 0).wanted = true;
  }

  const deepest = { depth: 0, at: 0, pair: '' };
  let [distance, longest] = [0, 0];
  const steps = seconds * 20;
  for (let s = 0; s < steps; s++) {
    traffic.step(1 / 20, s / 20);
    const out = traffic.vehicles.filter(v => v.active);
    for (const v of out) { distance += v.speed / 20; longest = Math.max(longest, v.still); }
    if (s % 4) continue;
    for (let i = 0; i < out.length; i++) for (let j = 0; j < i; j++) {
      const depth = overlap(out[i], out[j]);
      if (depth > deepest.depth) Object.assign(deepest, { depth, at: s / 20, pair: [out[i], out[j]].map(v => `len ${v.length} xz ${v.x.toFixed(1)},${v.z.toFixed(1)} dir ${v.dx.toFixed(2)},${v.dz.toFixed(2)} v ${v.speed.toFixed(1)} pos ${v.position.toFixed(1)} ${v.holds ? `${v.holds.key} ${v.holds.enter.toFixed(0)}-${v.holds.leave.toFixed(0)} turn ${v.turn}` : ''}`).join(' | ') });
    }
  }
  return { deepest, longest, shown: traffic.vehicles.filter(v => v.active).length, speed: distance / seconds / count };
}

describe('traffic', () => {
  const styles = [
    ['signals', 'left'], ['roundabout', 'left'], ['bridge', 'left'], ['signals', 'right'], ['roundabout', 'right']
  ] as const;

  it.each(styles)('never has two vehicles in one place, at %s keeping %s', (style, side) => {
    const run = drive(style, 163, 150, side);
    expect(run.shown).toBe(163);
    expect(run.deepest.depth, run.deepest.pair).toBeLessThan(0.05);
    // And not by standing still: nobody waits much longer than a red light.
    expect(run.longest).toBeLessThan(100);
    expect(run.speed).toBeGreaterThan(1.5);
  }, 60000);
});
