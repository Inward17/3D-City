import * as THREE from 'three';
import { MAX_ROAD_GRADE } from './terrain';
import { ROAD_WIDTH } from './scale';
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
 * practice either — 8% is the ceiling, so the drawing says 7.9%.
 */
const DESIGN_MARGIN = 0.99;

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
 */
export function regradeProfile(
  path: THREE.Vector3[],
  limit = MAX_ROAD_GRADE
): THREE.Vector3[] {
  if (path.length < 2) return path;

  const design = limit * DESIGN_MARGIN;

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
  for (let i = 1; i < level.length; i++) {
    level[i] = Math.max(level[i], level[i - 1] - design * run[i - 1]);
  }
  for (let i = level.length - 2; i >= 0; i--) {
    level[i] = Math.max(level[i], level[i + 1] - design * run[i]);
  }

  return path.map((p, i) => new THREE.Vector3(p.x, level[i], p.z));
}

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

  const add = (mean: number, length: number) => {
    const volume = Math.abs(mean) * length * width;
    if (mean < 0) cut += volume;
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
      add(start / 2, crossing * run);
      add(end / 2, (1 - crossing) * run);
      continue;
    }

    add((start + end) / 2, run);
  }

  return { cut, fill };
}

/** What regrading one road would cost, without applying it. */
export function gradingEstimate(
  path: THREE.Vector3[],
  roadType: Road['type'],
  limit = MAX_ROAD_GRADE
): Earthworks {
  return roadEarthworks(path, regradeProfile(path, limit), ROAD_WIDTH[roadType]);
}
