import type * as THREE from 'three';
import type { Location, Road, ZoneType } from '../types/city';
import { Footprint, footprintGrid, footprintsIntersect } from './buildingCollision';
import type { Grid } from './grid';
import { pavementWidthFor, ROAD_WIDTH } from './scale';
import { bridgeSpans, Crossing, ONE_LANE_ROUNDABOUT, riseAt } from './roadCrossings';
import type { VerticalCurves } from './roadGrading';
import type { RoadNetwork } from './roadNetwork';
import { nearestOnStreet, PlanPoint, simplify } from './streets';
import { DESIGN_GRADE, QUEUE, sourceElevationAt } from './terrain';

/**
 * The streets against the Indian Roads Congress's urban design codes.
 *
 * Reported, never enforced, like the zoning code. Only what the model really
 * draws is checked; the panel lists what is not.
 *
 * A main street is taken as a sub-arterial, a secondary one as a collector and
 * a residential one as a local street. Speeds, and with them bends and sight
 * distances, come down on rolling ground and in the hills (Table 3.1).
 */

export type RuleId = 'gradient' | 'ramp' | 'crest' | 'dip' | 'bend' | 'view' | 'banking'
  | 'footway' | 'angle' | 'junctionSlope' | 'spacing' | 'roundabout';

/** In the order the panel lists them. `guide` is advice the code itself calls a rough guide. */
export const RULES: Record<RuleId, { title: string; source: string; guide?: true }> = {
  gradient: { title: 'Street too steep', source: 'IRC:86-2018, 9.2' },
  ramp: { title: 'Bridge ramp too steep', source: 'IRC:SP:90-2023, 4.13' },
  bend: { title: 'Bend too tight', source: 'IRC:86-2018, Table 8.2' },
  view: { title: 'Building hides the road round a bend', source: 'IRC:86-2018, 7.1 and 8.4' },
  crest: { title: 'Crest hides the road ahead', source: 'IRC:86-2018, 7.1 and 9.3.1' },
  junctionSlope: { title: 'Junction on a slope', source: 'IRC:SP:41-1994, 2.4; IRC:65-2017, 6.12' },
  angle: { title: 'Streets meet at a sharp angle', source: 'IRC:SP:41-1994, 2.4' },
  roundabout: { title: 'Roundabout too small', source: 'IRC:65-2017, Table 6.1' },
  footway: { title: 'Footpath too narrow', source: 'IRC:103-2022, Table 2' },
  spacing: { title: 'Junctions close together', source: 'IRC:SP:41-1994, 8.2', guide: true },
  // The code lets a lit street off this one, and these are lit until the power fails.
  dip: { title: 'Dip cuts headlights short', source: 'IRC:86-2018, 7.2 and 9.3.2', guide: true },
  // The model draws every street flat across, so this is what to build, not a fault in the plan.
  banking: { title: 'Bend to be banked', source: 'IRC:86-2018, 8.2', guide: true }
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

/**
 * Length a slope is judged over, metres: the shortest crest or dip IRC:86
 * (Table 9.2) allows at 60 km/h. Anything shorter is a bump to smooth out, and
 * free elevation, with 30 m between samples, cannot be trusted on it anyway.
 */
const SLOPE_RUN = 40;

/**
 * Design speed, km/h, on plain, rolling and hilly ground (Table 3.1). Which it
 * is goes by how steeply the ground falls across the street: under 10%, under
 * 25%, or more (IRC:73).
 */
const SPEEDS: Record<Road['type'], [number, number, number]> = {
  main: [60, 50, 40], secondary: [40, 40, 30], residential: [30, 30, 20]
};
/**
 * By design speed, metres. `radius`: the tightest bend, banked as steeply as
 * the code allows (Table 8.2). `sight`: what it takes to stop (Table 7.1).
 * `unbanked`: the bend beyond which 2.5% of camber will do (Table 8.1).
 */
const BY_SPEED: Record<number, { radius: number; sight: number; unbanked: number }> = {
  60: { radius: 130, sight: 80, unbanked: 640 },
  50: { radius: 90, sight: 60, unbanked: 450 },
  40: { radius: 60, sight: 45, unbanked: 280 },
  30: { radius: 30, sight: 30, unbanked: 160 },
  20: { radius: 15, sight: 20, unbanked: 70 }
};
const MAX_BANKING = 0.07;

/** The tightest bend to draw on a street of this class, on plain ground. A little over, so that rounding does not fail it. */
export const bendRadius = (type: Road['type']): number => BY_SPEED[SPEEDS[type][0]].radius * 1.05;

const MIN_SPACING: Record<Road['type'], number> = { main: 360, secondary: 150, residential: 0 };
const MIN_ANGLE = 60;

/** Diameter over the outer kerb, for one lane in and for two. */
const ROUNDABOUT = { oneLane: ONE_LANE_ROUNDABOUT, twoLane: 40 };

/** Clear walking width, metres: beside homes, and beside places people gather. */
const WALKING = { quiet: 2, busy: 2.5 };
/** The least a footpath gives up to lamps, signs and bollards. */
const UTILITIES = 0.5;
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

/** How far to either side the ground is looked at to say what country it is, metres. */
const COUNTRY = 50;

/** Design speed of a street on the ground it crosses. */
function designSpeed(type: Road['type'], length: number, pointAt: (along: number) => THREE.Vector3): number {
  let [fall, count] = [0, 0];
  for (let along = 0; along + 1 <= length; along += 25) {
    const [a, b] = [pointAt(along), pointAt(along + 1)];
    const [nx, nz] = [(a.z - b.z) * COUNTRY, (b.x - a.x) * COUNTRY];
    fall += Math.abs(sourceElevationAt(a.x + nx, a.z + nz) - sourceElevationAt(a.x - nx, a.z - nz)) / (2 * COUNTRY);
    count++;
  }
  const cross = count > 0 ? fall / count : 0;
  return SPEEDS[type][cross < 0.1 ? 0 : cross < 0.25 ? 1 : 2];
}

/** Height of a driver's eye, of the thing in the road, and of the headlights, metres. */
const [EYE, OBJECT, HEADLIGHT] = [1.2, 0.15, 0.75];
/** Headlights throw one degree above the line of the road. */
const BEAM = Math.tan(Math.PI / 180);

/** Built a little gentler than needed, so that rounding does not fail it. */
const CURVE_MARGIN = 1.05;

/**
 * The curves over crests and through dips that let a street be seen along for as
 * far as it takes to stop on it: 9.3 of IRC:86, solved for the radius.
 */
export function curvesFor(type: Road['type'], path: THREE.Vector3[]): VerticalCurves {
  const { length, pointAt } = measured(path);
  const { sight } = BY_SPEED[designSpeed(type, length, pointAt)];
  return {
    crest: CURVE_MARGIN * sight ** 2 / (2 * (Math.sqrt(EYE) + Math.sqrt(OBJECT)) ** 2),
    dip: CURVE_MARGIN * sight ** 2 / (2 * (HEADLIGHT + sight * BEAM))
  };
}

type Look = 'crest' | 'dip' | 'view';

/**
 * The least that can be seen along a street, both ways, and where from.
 *
 * Lines of sight are drawn on the street itself instead of measuring its
 * curves, so a hump, a kink and a proper curve are all judged by what they
 * hide. Only shortfalls within the stopping distance are returned.
 */
function shortestViews(
  length: number, pointAt: (along: number) => THREE.Vector3, sight: number, lane: number, buildings: Grid<Footprint>
): Partial<Record<Look, { seen: number; at: PlanPoint }>> {
  const worst: Partial<Record<Look, { seen: number; at: PlanPoint }>> = {};
  // About every four metres, and exactly at the stopping distance.
  const step = sight / Math.round(sight / 4);
  const forward = Array.from({ length: Math.floor(length / step) + 1 }, (_, i) => pointAt(i * step));
  const [xs, zs] = [forward.map(p => p.x), forward.map(p => p.z)];
  const near = buildings.near(
    Math.min(...xs) - sight / 2, Math.min(...zs) - sight / 2, Math.max(...xs) + sight / 2, Math.max(...zs) + sight / 2
  ).filter(box =>
    forward.some(p => Math.hypot(p.x - box.x, p.z - box.z) < sight / 2 + Math.hypot(box.width, box.depth) / 2));

  for (const line of [forward, [...forward].reverse()]) {
    // Either side: which one is the inside of the bend depends on the bend.
    const lanes = near.length === 0 ? [] : [lane, -lane].map(offset => line.map((p, i): PlanPoint => {
      const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
      const run = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      return [p.x - (b.z - a.z) / run * offset, p.z + (b.x - a.x) / run * offset];
    }));

    for (let i = 0; i + 1 < line.length; i++) {
      const { x, y, z } = line[i];
      // Few of the buildings along the street can stand in any one view down it.
      const around = near.filter(box => Math.hypot(x - box.x, z - box.z) < sight + lane + Math.hypot(box.width, box.depth) / 2);
      const note = (look: Look, seen: number) => {
        if (seen < (worst[look]?.seen ?? sight)) worst[look] = { seen, at: [x, z] };
      };
      const climb = (line[i + 1].y - y) / step;
      const open: Record<Look, boolean> = { crest: true, dip: true, view: true };
      let horizon = -Infinity;
      for (let j = i + 1; j < line.length && (j - i) * step <= sight + 1e-6; j++) {
        const away = (j - i) * step;
        const rise = line[j].y - y;
        if (open.crest && (rise + OBJECT - EYE) / away < horizon) { open.crest = false; note('crest', away - step); }
        horizon = Math.max(horizon, (rise - EYE) / away);
        if (open.dip && rise > HEADLIGHT + (climb + BEAM) * away) { open.dip = false; note('dip', away - step); }
        // On a straight the line of sight stays on the road, and nothing stands there.
        const middle = line[(i + j) >> 1];
        const strays = Math.hypot((x + line[j].x) / 2 - middle.x, (z + line[j].z) / 2 - middle.z) > step;
        if (open.view && strays && around.length > 0 && lanes.some(l => hidden(l[i], l[j], around))) { open.view = false; note('view', away - step); }
      }
    }
  }
  return worst;
}

/** Whether a building stands between two places on the plan. */
const hidden = ([ax, az]: PlanPoint, [bx, bz]: PlanPoint, boxes: Footprint[]) => {
  const line: Footprint = {
    x: (ax + bx) / 2, z: (az + bz) / 2, width: Math.hypot(bx - ax, bz - az), depth: 0, angle: Math.atan2(az - bz, bx - ax)
  };
  return boxes.some(box => footprintsIntersect(line, box, 0));
};

export function checkRoads(network: RoadNetwork, locations: Location[]): Finding[] {
  const found: Finding[] = [];
  const level = network.crossings.filter(c => c.overId === null);

  const busy = new Set(locations
    .filter(l => BUSY.has(l.zone))
    .map(l => network.access.get(l.id)?.roadId));
  // A park is open ground: it hides nothing.
  const solid = footprintGrid(locations.filter(l => l.type !== 'Park'));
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
      const part = worst[riseAt(spans, from + run / 2) > 0 ? 'ramp' : 'gradient'];
      if (grade <= part.grade) continue;
      const { x, z } = pointAt(from + run / 2);
      Object.assign(part, { grade, at: [x, z] });
    }
    for (const rule of ['gradient', 'ramp'] as const) {
      const { grade, at } = worst[rule];
      if (over(grade, DESIGN_GRADE.street)) add(rule, at, `${percent(grade)} over ${Math.round(run)} m`, 'at most 4%');
    }

    const speed = designSpeed(road.type, length, pointAt);
    const { radius, sight, unbanked } = BY_SPEED[speed];
    const bend = tightestBend(road.path);
    if (bend.radius < radius - 0.5) {
      add('bend', bend.at, `${metres(bend.radius)} radius`, `at least ${radius} m at ${speed} km/h`);
    } else if (bend.radius < unbanked) {
      const banking = Math.min(MAX_BANKING, speed ** 2 / (225 * bend.radius));
      add('banking', bend.at, `${metres(bend.radius)} radius`, `${percent(banking)} at ${speed} km/h`);
    }

    const views = shortestViews(length, pointAt, sight, ROAD_WIDTH[road.type] / 4, solid);
    for (const look of ['view', 'crest', 'dip'] as const) {
      const short = views[look];
      if (short) add(look, short.at, `${metres(short.seen)} ${look === 'dip' ? 'lit' : 'seen'}`, `at least ${sight} m at ${speed} km/h`);
    }

    const width = pavementWidthFor(road.type) - UTILITIES;
    const needed = busy.has(road.id) ? WALKING.busy : WALKING.quiet;
    if (served.has(road.id) && width < needed) {
      const middle = path[Math.floor(path.length / 2)];
      add('footway', [middle.x, middle.z], `${metres(width)} to walk in`, `at least ${metres(needed)}`);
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
    const flattest = DESIGN_GRADE[round ? 'roundabout' : 'junction'];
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
