import type * as THREE from 'three';
import type { Location, Road, ZoneType } from '../types/city';
import { pavementWidthFor } from './scale';
import { BRIDGE_RAMP, bridgeSpans, Crossing, distanceOffStructure } from './roadCrossings';
import type { RoadNetwork } from './roadNetwork';
import { nearestOnStreet, PlanPoint, simplify } from './streets';

/**
 * The streets against the Indian Roads Congress's urban design codes.
 *
 * Reported, never enforced, like the zoning code. Only what the model really
 * draws is checked; the panel lists what is not.
 *
 * A main street is taken as a sub-arterial, a secondary one as a collector and
 * a residential one as a local street, all on plain ground (IRC:86 Table 3.1
 * allows lower speeds, so tighter bends, in the hills).
 */

export type RuleId = 'gradient' | 'ramp' | 'bend' | 'footway' | 'angle' | 'junctionSlope' | 'spacing' | 'roundabout';

/** In the order the panel lists them. `guide` is advice the code itself calls a rough guide. */
export const RULES: Record<RuleId, { title: string; source: string; guide?: true }> = {
  gradient: { title: 'Street too steep', source: 'IRC:86-2018, 9.2' },
  ramp: { title: 'Bridge ramp too steep', source: 'IRC:SP:90-2023, 4.13' },
  bend: { title: 'Bend too tight', source: 'IRC:86-2018, Table 8.2' },
  junctionSlope: { title: 'Junction on a slope', source: 'IRC:SP:41-1994, 2.4; IRC:65-2017, 6.12' },
  angle: { title: 'Streets meet at a sharp angle', source: 'IRC:SP:41-1994, 2.4' },
  roundabout: { title: 'Roundabout too small', source: 'IRC:65-2017, Table 6.1' },
  footway: { title: 'Footpath too narrow', source: 'IRC:103-2022, Table 2' },
  spacing: { title: 'Junctions close together', source: 'IRC:SP:41-1994, 8.2', guide: true }
};

export interface Finding {
  rule: RuleId;
  /** The street or the junction it is about. */
  roadId?: string;
  crossingKey?: string;
  /** Where it is worst, for the camera. */
  at: PlanPoint;
  found: string;
  limit: string;
}

const MAX_GRADE = 0.04;
/** Slopes to avoid across a junction, and across a roundabout. */
const JUNCTION_GRADE = 0.03;
const ROUNDABOUT_GRADE = 0.02;
/**
 * Length a slope is judged over, metres: the shortest crest or dip IRC:86
 * (Table 9.2) allows at 60 km/h. Anything shorter is a bump to smooth out, and
 * free elevation, with 30 m between samples, cannot be trusted on it anyway.
 */
const SLOPE_RUN = 40;
/** Metres either side of a junction where vehicles queue. */
const QUEUE = 20;

/**
 * Tightest bend at 60, 40 and 30 km/h, metres, with the road banked as steeply
 * as the code allows (7%). Banked less, a bend has to be wider still.
 */
const MIN_RADIUS: Record<Road['type'], number> = { main: 130, secondary: 60, residential: 30 };
const MIN_SPACING: Record<Road['type'], number> = { main: 360, secondary: 150, residential: 0 };
const MIN_ANGLE = 60;

/** Diameter over the outer kerb, for one lane in and for two. */
const ROUNDABOUT = { oneLane: 28, twoLane: 40 };

/** Clear walking width, metres: beside homes, and beside places people gather. */
const WALKING = { quiet: 2, busy: 2.5 };
const BUSY: ReadonlySet<ZoneType | undefined> = new Set<ZoneType>([
  'commercial', 'education', 'healthcare', 'clinic', 'green', 'transportation'
]);

/** Off by less than the rounding of what is shown is not a finding. */
const over = (value: number, limit: number) => value > limit + 0.0005;
const percent = (grade: number) => `${(grade * 100).toFixed(1)}%`;
const metres = (length: number) => `${length < 10 ? length.toFixed(1) : Math.round(length)} m`;

/** How far a corner may be cut and still be the street that was drawn, metres. */
const CORNER_CUT = 2.5;

/**
 * The tightest bend on a line, and where.
 *
 * A line has corners, not curves, so each is read as the curve it stands for:
 * one of a chain of chords, or on its own, the widest arc that stays within a
 * couple of metres of the corner.
 */
export function tightestBend(line: PlanPoint[]): { radius: number; at: PlanPoint } {
  const path = simplify(line, 0.5);
  let best = { radius: Infinity, at: path[0] };
  for (let i = 1; i < path.length - 1; i++) {
    const [[ax, az], [x, z], [bx, bz]] = [path[i - 1], path[i], path[i + 1]];
    const [ux, uz, vx, vz] = [x - ax, z - az, bx - x, bz - z];
    const turn = Math.abs(Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz));
    if (turn < 0.01) continue;
    const chords = (Math.hypot(ux, uz) + Math.hypot(vx, vz)) / 4 / Math.tan(turn / 2);
    const corner = CORNER_CUT / (1 / Math.cos(turn / 2) - 1);
    const radius = Math.min(chords, corner);
    if (radius < best.radius) best = { radius, at: path[i] };
  }
  return best;
}

/** A line that can be asked for the point so many metres along it, on the plan. */
function measured(path: THREE.Vector3[]) {
  const marks = [0];
  for (let i = 1; i < path.length; i++) {
    marks.push(marks[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z));
  }
  const pointAt = (distance: number) => {
    let i = 1;
    while (i < marks.length - 1 && marks[i] < distance) i++;
    return path[i - 1].clone().lerp(path[i], (distance - marks[i - 1]) / (marks[i] - marks[i - 1] || 1));
  };
  return { length: marks[marks.length - 1], pointAt };
}

export function checkRoads(network: RoadNetwork, locations: Location[]): Finding[] {
  const found: Finding[] = [];
  const level = network.crossings.filter(c => c.overId === null);

  const busy = new Set(locations
    .filter(l => BUSY.has(l.zone))
    .map(l => network.access.get(l.id)?.roadId));
  const served = new Set([...network.access.values()].map(a => a.roadId));

  for (const { road, path, bridges } of network.roads) {
    const add = (rule: RuleId, at: PlanPoint, value: string, limit: string) =>
      found.push({ rule, roadId: road.id, at, found: value, limit });

    const spans = bridgeSpans(path, bridges);
    const { length, pointAt } = measured(path);
    const run = Math.min(SLOPE_RUN, length);
    const worst = { gradient: { grade: 0, at: road.path[0] }, ramp: { grade: 0, at: road.path[0] } };
    for (let from = 0; run > 0 && from <= length - run + 1e-6; from += 4) {
      const grade = Math.abs(pointAt(from + run).y - pointAt(from).y) / run;
      const part = worst[distanceOffStructure(spans, from + run / 2) < BRIDGE_RAMP ? 'ramp' : 'gradient'];
      if (grade <= part.grade) continue;
      const { x, z } = pointAt(from + run / 2);
      Object.assign(part, { grade, at: [x, z] });
    }
    for (const rule of ['gradient', 'ramp'] as const) {
      const { grade, at } = worst[rule];
      if (over(grade, MAX_GRADE)) add(rule, at, `${percent(grade)} over ${Math.round(run)} m`, 'at most 4%');
    }

    const bend = tightestBend(road.path);
    if (bend.radius < MIN_RADIUS[road.type] - 0.5) {
      add('bend', bend.at, `${metres(bend.radius)} radius`, `at least ${MIN_RADIUS[road.type]} m`);
    }

    // The whole footpath, before any lamp or tree takes its share.
    const width = pavementWidthFor(road.type);
    const needed = busy.has(road.id) ? WALKING.busy : WALKING.quiet;
    if (served.has(road.id) && width < needed) {
      const middle = path[Math.floor(path.length / 2)];
      add('footway', [middle.x, middle.z], metres(width), `at least ${metres(needed)}`);
    }

    const stops = level
      .filter(c => c.primaryId === road.id || c.secondaryId === road.id)
      .map(c => ({ c, along: nearestOnStreet(road.path, c.point.x, c.point.y).along }))
      .sort((a, b) => a.along - b.along);
    let tightest = { gap: Infinity, at: road.path[0] };
    for (let i = 1; i < stops.length; i++) {
      const gap = stops[i].along - stops[i - 1].along;
      const at: PlanPoint = [stops[i].c.point.x, stops[i].c.point.y];
      if (gap < tightest.gap) tightest = { gap, at };
    }
    if (tightest.gap < MIN_SPACING[road.type] - 0.5) {
      add('spacing', tightest.at, `${metres(tightest.gap)} apart`, `at least ${MIN_SPACING[road.type]} m`);
    }
  }

  const roadOf = new Map(network.roads.map(r => [r.road.id, r]));
  /** Steepest approach, on either street, where vehicles queue. */
  const slopeAt = ({ point, primaryId, secondaryId }: Crossing) =>
    Math.max(...[primaryId, secondaryId].flatMap(id => {
      const { road, path } = roadOf.get(id)!;
      const { length, pointAt } = measured(path);
      const at = nearestOnStreet(road.path, point.x, point.y).along;
      return [at - QUEUE, at + QUEUE].map(d =>
        d < 0 || d > length ? 0 : Math.abs(pointAt(d).y - pointAt(at).y) / QUEUE);
    }));

  for (const c of level) {
    const at: PlanPoint = [c.point.x, c.point.y];
    const add = (rule: RuleId, value: string, limit: string) =>
      found.push({ rule, crossingKey: c.key, at, found: value, limit });
    const round = c.style === 'roundabout';

    const slope = slopeAt(c);
    const flattest = round ? ROUNDABOUT_GRADE : JUNCTION_GRADE;
    if (over(slope, flattest)) add('junctionSlope', percent(slope), `at most ${flattest * 100}%`);

    const angle = Math.asin(Math.min(1, c.sin)) * 180 / Math.PI;
    if (angle < MIN_ANGLE - 0.5) add('angle', `${Math.round(angle)}°`, `at least ${MIN_ANGLE}°`);

    if (round) {
      const twoLane = [c.primaryId, c.secondaryId].some(id => roadOf.get(id)?.road.type === 'main');
      const needed = twoLane ? ROUNDABOUT.twoLane : ROUNDABOUT.oneLane;
      const across = c.roundaboutOuter * 2;
      if (across < needed - 0.5) add('roundabout', `${metres(across)} across`, `at least ${needed} m`);
    }
  }

  return found;
}
