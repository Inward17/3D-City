import * as THREE from 'three';
import { DESIGN_GRADE, EARTHWORK_BATTER } from './terrain';
import { corridorSection } from './corridor';
import { Road } from '../types/city';

/**
 * Regrading a road: cutting into the hill and filling the hollow so the
 * finished surface climbs at a gradient vehicles can manage.
 *
 * Roads in this model follow the ground exactly, which is why real elevation
 * turns so many of them unbuildable — the raw hillside is steeper than any
 * highway is allowed to be. Real roads do not follow the ground. They are
 * graded: earth is moved until the *road* meets its design gradient, and the
 * volume moved is the price of the alignment.
 *
 * So the fix for a steep road is not to hide the warning but to do what a
 * contractor would do, and report what it costs.
 */

/**
 * Designed a shade inside the limit.
 *
 * Building exactly to the maximum leaves a road that fails its own check the
 * moment anything is rounded, which is not how a gradient is specified in
 * practice either — 4% is the ceiling, so the drawing says 3.96%.
 */
const DESIGN_MARGIN = 0.99;

/**
 * Radii of the vertical curves a road is built with, metres: how gently it goes
 * over a crest and through a dip. Zero leaves a kink.
 */
export interface VerticalCurves {
  crest: number;
  dip: number;
}

/**
 * A vertical profile for this path that never exceeds `limit`.
 *
 * Built by taking the gradient the ground offers at each step and clamping it
 * to what a road may climb, then integrating back into levels. Where the
 * hillside is gentle the road is left exactly on it; where it is too steep the
 * road climbs as fast as it is allowed and the difference becomes cut or fill.
 * Falling behind the hill and staying behind it is not an artefact — it is
 * what a road that cannot climb as fast as the ground actually does.
 *
 * The horizontal alignment is untouched. Moving a road in plan changes what it
 * connects and what it runs past, which is a different decision; only levels
 * move here. Both ends are free to shift, because a road that has to descend
 * 11% overall cannot be fixed with both ends pinned, and its ends are
 * approaches to a building platform that is itself cut into the ground.
 *
 * @param limit one gradient for the whole road, or one for each piece of it.
 * @param curves how gently it has to bend up and down; not at all by default.
 */
export function regradeProfile(
  path: THREE.Vector3[],
  limit: number | number[] = DESIGN_GRADE.street,
  curves: VerticalCurves = { crest: 0, dip: 0 }
): THREE.Vector3[] {
  if (path.length < 2) return path;

  const design = (i: number) => (typeof limit === 'number' ? limit : limit[i]) * DESIGN_MARGIN;

  const run: number[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    run.push(Math.hypot(path[i + 1].x - path[i].x, path[i + 1].z - path[i].z));
  }

  /*
    The lowest profile that never exceeds the design gradient and never goes
    under the ground: every point of ground casts a cone of slope `design`, and
    the road rides the upper envelope of those cones. Two linear passes build
    it - each carries the highest cone so far forward, then backward.

    Built entirely on fill, the road never goes under the ground and the ground
    never has to be told about it: a cutting finer than the terrain mesh's ten
    metre sampling cannot be drawn, and hillside would show straight through
    the carriageway. The embankment beneath is drawn with the road.

    This used to integrate clamped gradients from the start and then slide the
    whole profile up until it cleared the ground. That has the same slopes but
    one datum for the whole road, so a single hill anywhere lifted every metre
    of it - the far end arrived at its building up to seven metres in the air,
    over the top of the other roads arriving there at ground level, and its
    banks and footways were drawn through theirs. The envelope leaves the road
    on the ground wherever the ground allows, ends included.
  */
  const level = path.map(p => p.y);
  /*
    Each step leaves a road that already passes alone and never lifts one above
    its highest point, so going round again settles. It takes more than one
    round only where the gradient allowed changes along the road.
  */
  for (let round = 0; round < 50; round++) {
    const before = [...level];
    for (let i = 1; i < level.length; i++) {
      level[i] = Math.max(level[i], level[i - 1] - design(i - 1) * run[i - 1]);
    }
    for (let i = level.length - 2; i >= 0; i--) {
      level[i] = Math.max(level[i], level[i + 1] - design(i) * run[i]);
    }
    if (curves.crest > 0) roundCrests(level, run, design, curves.crest);
    if (curves.dip > 0) roundDips(level, run, curves.dip);
    if (level.every((y, i) => y - before[i] < 1e-4)) break;
  }

  return path.map((p, i) => new THREE.Vector3(p.x, level[i], p.z));
}

/**
 * Ease the road over each crest by raising its shoulders.
 *
 * The usual way is to shave the top off, but nothing here may go below the
 * ground. So the curve is laid touching the crest and the road falls away along
 * it, down to the steepest slope allowed. Highest crest first, so that a lower
 * one it covers is not built twice.
 */
function roundCrests(level: number[], run: number[], design: (i: number) => number, radius: number): void {
  const slope = (i: number) => (level[i + 1] - level[i]) / run[i];
  const inner = level.map((_, i) => i).slice(1, -1).sort((a, b) => level[b] - level[a]);

  for (const top of inner) {
    const bend = (i: number) => (run[i - 1] + run[i]) / 2 / radius;
    const [arriving, leaving, most] = [slope(top - 1), slope(top), bend(top)];
    if (arriving - leaving <= most + 1e-9) continue;
    // Level at the top, or on a climb or a descent as near to level as it can be.
    const middle = Math.min(Math.max(0, leaving + most / 2), arriving - most / 2);

    // Only downhill of it: a curve carried on uphill would rise past the crest.
    let [y, fall] = [level[top], most / 2 - middle];
    for (let i = top; fall >= 0 && i < run.length; i++) {
      if (i > top) fall += bend(i);
      fall = Math.min(fall, design(i));
      y -= fall * run[i];
      level[i + 1] = Math.max(level[i + 1], y);
    }
    [y, fall] = [level[top], most / 2 + middle];
    for (let i = top; fall >= 0 && i > 0; i--) {
      if (i < top) fall += bend(i);
      fall = Math.min(fall, design(i - 1));
      y -= fall * run[i - 1];
      level[i - 1] = Math.max(level[i - 1], y);
    }
  }
}

/**
 * Fill each dip up to a curve of this radius.
 *
 * Take that curve away from the road and a dip gentle enough becomes a hump, so
 * what is wanted is a string pulled tight over the top of what is left.
 */
function roundDips(level: number[], run: number[], radius: number): void {
  const along = [0];
  for (const length of run) along.push(along[along.length - 1] + length);
  const curve = along.map(x => x * x / (2 * radius));
  const bent = level.map((y, i) => y - curve[i]);

  const string: number[] = [];
  const slope = (a: number, b: number) => (bent[b] - bent[a]) / (along[b] - along[a]);
  for (let i = 0; i < level.length; i++) {
    while (string.length > 1 && slope(string[string.length - 2], string[string.length - 1]) <= slope(string[string.length - 1], i)) {
      string.pop();
    }
    string.push(i);
  }
  for (let s = 1; s < string.length; s++) {
    const [a, b] = [string[s - 1], string[s]];
    for (let i = a + 1; i < b; i++) level[i] = Math.max(level[i], bent[a] + slope(a, b) * (along[i] - along[a]) + curve[i]);
  }
}

/**
 * Metres out per metre down of the side of a cutting. Ground that has never been
 * moved stands steeper than a bank that was tipped there.
 */
export const CUT_BATTER = 1.5;

export interface Earthworks {
  /** Material dug out, in cubic metres. */
  cut: number;
  /** Material brought in, in cubic metres. */
  fill: number;
}

/**
 * Earth moved to get from the natural ground to the graded profile.
 *
 * Trapezoidal between samples, which at the 8 m spacing roads are sampled at
 * is well inside the accuracy anything here claims. Cut and fill are reported
 * separately because they are not interchangeable on site: a scheme that
 * balances is far cheaper than one that has to import or cart away.
 */
export function roadEarthworks(
  natural: THREE.Vector3[],
  graded: THREE.Vector3[],
  width: number
): Earthworks {
  let cut = 0;
  let fill = 0;

  // The street itself, and a bank sloping down from each side of it: over a
  // stretch whose depth runs evenly from a to b, the mean of h² is (a²+ab+b²)/3.
  const add = (a: number, b: number, length: number) => {
    const volume = (Math.abs(a + b) / 2 * width + (a + b < 0 ? CUT_BATTER : EARTHWORK_BATTER) * (a * a + a * b + b * b) / 3) * length;
    if (a + b < 0) cut += volume;
    else fill += volume;
  };

  for (let i = 0; i < natural.length - 1; i++) {
    const run = Math.hypot(
      natural[i + 1].x - natural[i].x,
      natural[i + 1].z - natural[i].z
    );
    if (run <= 0) continue;

    const start = graded[i].y - natural[i].y;
    const end = graded[i + 1].y - natural[i + 1].y;

    if (start < 0 !== end < 0 && start !== end) {
      /*
        The road crosses the natural ground inside this segment — coming out of
        cut and into fill. Averaging across the whole segment would let the two
        cancel and report no earthworks for a stretch that needs both, so split
        at the crossing and measure each triangle.
      */
      const crossing = start / (start - end);
      add(start, 0, crossing * run);
      add(0, end, (1 - crossing) * run);
      continue;
    }

    add(start, end, run);
  }

  return { cut, fill };
}

/**
 * What going from one road network to another would move, street by street.
 *
 * The whole network, because regrading one street lifts the ones it meets.
 */
export function earthworksBetween(
  before: Array<{ road: Road; path: THREE.Vector3[] }>,
  after: Array<{ road: Road; path: THREE.Vector3[] }>
): Map<string, Earthworks> {
  const old = new Map(before.map(r => [r.road.id, r.path]));
  return new Map(after.map(({ road, path }) =>
    [road.id, roadEarthworks(old.get(road.id) ?? path, path, corridorSection(road.type).width)]));
}
