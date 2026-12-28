import * as THREE from 'three';
import { Road } from '../types/city';
import { ROAD_WIDTH, pavementWidthFor, ROAD_SURFACE_Y } from './scale';
import { elevationAt, EARTHWORK_BATTER } from './terrain';

/**
 * The road corridor: what it is made of across its width, and how high any
 * point on it sits.
 *
 * Both halves of that belong together, and both used to be spread around.
 *
 * The cross-section was implicit — every piece of geometry re-derived it from
 * `ROAD_WIDTH` and `pavementWidthFor` at its own call site, eight of them, and
 * they did not agree. The deck was built to the carriageway while the footway
 * ran two and a half metres beyond it, so a bridge left its pavements hanging
 * outside the parapet over nothing. The embankment measured to the carriageway
 * while the footway it carried sat a kerb higher, so the pavement's outer edge
 * overhung twelve centimetres of air for the length of every filled road.
 *
 * The height was worse. Four functions answered "how high is the corridor
 * here" — the centre-line's own `y`, a lateral blend beside it, a projection
 * onto the nearest road, and the raw ground — and their disagreements are the
 * bugs: 1.6 m between the bank and the footway, 1.38 m between a junction and
 * the roads meeting it.
 *
 * So: one section, and one rule for level, in one place.
 */

/** The step from carriageway up onto the footway. */
export const KERB_HEIGHT = 0.12;

/**
 * How far a lateral offset is allowed to follow the ground before the corridor
 * is treated as a structure and held flat across its width.
 *
 * A road lying on the hillside should tilt with it; a road standing on three
 * metres of fill, or on a bridge deck, should not. This is the distance over
 * which one becomes the other.
 */
const FOLLOW_RANGE = 1.5;

/** Named offsets across a road corridor, from the centre-line outwards. */
export interface CorridorSection {
  /** The centre-line. Zero, named so callers read as a section. */
  crown: 0;
  /** Edge of the carriageway, where the kerb stands. */
  kerb: number;
  /**
   * Outer edge of the footway — the edge of the corridor.
   *
   * The one number the deck, the parapet, the embankment and the junction
   * platform all need, and the one none of them used to share.
   */
  edge: number;
  /** Height of the footway above the carriageway. */
  kerbHeight: number;
  /** Horizontal run per unit of fall on an embankment. */
  batter: number;
  /** Kerb to kerb. */
  carriagewayWidth: number;
  /** One footway. */
  footwayWidth: number;
  /** Edge to edge, both footways included. */
  width: number;
}

/** The cross-section a road of this class is built to. */
export function corridorSection(type: Road['type']): CorridorSection {
  const carriagewayWidth = ROAD_WIDTH[type];
  const footwayWidth = pavementWidthFor(type);
  const kerb = carriagewayWidth / 2;

  return {
    crown: 0,
    kerb,
    edge: kerb + footwayWidth,
    kerbHeight: KERB_HEIGHT,
    batter: EARTHWORK_BATTER,
    carriagewayWidth,
    footwayWidth,
    width: (kerb + footwayWidth) * 2
  };
}

/**
 * Height of the finished corridor surface at a point beside a centre-line.
 *
 * Where the road lies on the ground the corridor tilts with it, so a wide
 * carriageway across a side-hill is not a horizontal strip buried on the uphill
 * side. Where the road stands on fill or on a deck it is held flat, because
 * that is what a made-up formation is.
 *
 * Never below the natural ground. Everything here is built on fill — a cutting
 * would have to be excavated out of a ground mesh sampled every ten metres,
 * far too coarse to hold one, so the hillside would simply be drawn over the
 * top. Enforcing it here rather than at each call site is the point: this is
 * the only function allowed to answer the question.
 *
 * @param centre the point on the road's centre-line this offset belongs to.
 */
export function levelAt(centre: THREE.Vector3, x: number, z: number): number {
  const groundUnderCentre = elevationAt(centre.x, centre.z);
  const lift = centre.y - groundUnderCentre;

  const follow = Math.max(0, Math.min(1, 1 - (lift - ROAD_SURFACE_Y) / FOLLOW_RANGE));
  const blended = centre.y + follow * (elevationAt(x, z) - groundUnderCentre);

  return Math.max(blended, elevationAt(x, z) + ROAD_SURFACE_Y);
}

/**
 * The centre-line point a world position belongs to, across several roads.
 *
 * Interpolated along the nearest segment rather than snapped to the nearest
 * vertex, so paint laid down the middle of a junction arm does not step from
 * one road sample to the next.
 */
export function nearestCentre(
  paths: THREE.Vector3[][],
  x: number,
  z: number
): THREE.Vector3 | null {
  // Squared distances and plain numbers until the end: draping one junction
  // asks this tens of thousands of times.
  let nearest = Infinity;
  let [fx, fy, fz] = [0, 0, 0];

  for (const path of paths) {
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const lengthSq = dx * dx + dz * dz;

      const along = lengthSq === 0
        ? 0
        : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lengthSq));

      const px = a.x + along * dx;
      const pz = a.z + along * dz;
      const distance = (x - px) * (x - px) + (z - pz) * (z - pz);

      if (distance < nearest) {
        nearest = distance;
        fx = px;
        fy = a.y + (b.y - a.y) * along;
        fz = pz;
      }
    }
  }

  return nearest === Infinity ? null : new THREE.Vector3(fx, fy, fz);
}

/**
 * Height of the corridor at a world point, finding the road it belongs to.
 *
 * For anything not built along a single known centre-line — junction platforms,
 * kerbed corners, the paint across a crossroads. Falls back to the ground where
 * no road reaches, so geometry that overruns the end of an arm still lands on
 * something.
 */
export function levelAtNearest(
  paths: THREE.Vector3[][],
  x: number,
  z: number
): number {
  /*
    The highest of the roads meeting here, not just the nearest one's. Each
    road's carriageway tilts with the ground under its own centre-line, so at a
    junction on a side-hill the two disagree off their centres - the junction
    surface following only the nearest let the other carriageway show through
    it by up to 18 cm. A surface laid over both has to clear both - but only
    the roads whose corridor actually reaches here: far down one arm, the
    other road's level extrapolated sideways means nothing.

    Faded out rather than cut off at that reach. A step in this surface is
    drawn differently by every piece draped over it - each interpolates across
    the step between its own vertices - so the junction paint stood up to 31 cm
    above a kerb corner where one arm dropped out.
  */
  const nearest = nearestCentre(paths, x, z);
  if (nearest === null) return elevationAt(x, z) + ROAD_SURFACE_Y;

  /*
    Every stretch of road within reach, not just the nearest point of each:
    a road routed round a roundabout passes the same spot twice - on its
    approach and on the ring - at different heights, and the nearer of the two
    is not necessarily the higher. The ring lay 86 cm under an approach.
  */
  const base = levelAt(nearest, x, z);
  const reach = corridorSection('main').edge;
  let level = base;
  for (const path of paths) {
    for (let i = 0; i < path.length - 1; i++) {
      // Only stretches the point lies beside. Past a stretch's end its nearest
      // point is that end, which on a steep road is the road further uphill.
      const a = path[i];
      const b = path[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1);
      if (t <= 0 || t >= 1) continue;
      const away = Math.hypot(a.x + t * dx - x, a.z + t * dz - z);
      if (away >= reach) continue;
      const centre = new THREE.Vector3(a.x + t * dx, a.y + t * (b.y - a.y), a.z + t * dz);
      const weight = Math.min(1, (reach - away) / ARM_FADE);
      level = Math.max(level, base + weight * (levelAt(centre, x, z) - base));
    }
  }
  return level;
}

/**
 * The stretches of these roads that can matter to a surface around a point.
 *
 * `levelAtNearest` gives the same answers from these as from the whole roads,
 * for any position within `radius` of the point. A junction asks it about
 * thousands of positions, all within a few metres, along roads that run for
 * hundreds.
 */
export function pathsNear(paths: THREE.Vector3[][], x: number, z: number, radius: number): THREE.Vector3[][] {
  const centre = nearestCentre(paths, x, z);
  if (!centre) return paths;
  // The road nearest any such position is at most this far from it...
  const nearest = radius + Math.hypot(centre.x - x, centre.z - z);
  // ...and the position itself up to `radius` from the point.
  const within = radius + Math.max(nearest, corridorSection('main').edge) + 0.01;

  const pieces: THREE.Vector3[][] = [];
  for (const path of paths) {
    let piece: THREE.Vector3[] = [];
    for (let i = 0; i < path.length - 1; i++) {
      const near = nearestCentre([[path[i], path[i + 1]]], x, z)!;
      if (Math.hypot(near.x - x, near.z - z) > within) {
        piece = [];
        continue;
      }
      if (piece.length === 0) pieces.push(piece = [path[i]]);
      piece.push(path[i + 1]);
    }
  }
  return pieces;
}

/** Distance over which a junction arm's level fades out past its reach. */
const ARM_FADE = 3;
