import type { Location } from '../types/city';
import type { FacadePart } from './facade';
import { getEffectiveDimensions, hashUnit, turned } from './buildingDimensions';
import type { Plot, Turn } from './plots';
import { elevationAt } from './terrain';

/**
 * What is on a plot round its building.
 *
 * Shops, offices and stations open straight onto the street, so theirs is
 * paved from wall to footway. Homes, schools and hospitals stand in a mown
 * garden behind a low wall, with a path from the gate to the door.
 */
export type YardKind = 'paved' | 'garden' | 'park';

const GARDENS = ['residential', 'education', 'healthcare', 'research', 'clinic', 'government'];

export function yardKind(building: Location): YardKind {
  if (building.type === 'Park') return 'park';
  if (['Shop', 'Restaurant', 'Cafe'].includes(building.type)) return 'paved';
  return GARDENS.includes(building.zone ?? '') ? 'garden' : 'paved';
}

/** Unit vector out of the front door, as [x, z]. */
export const outwardOf = (building: Location, turn: Turn): [number, number] =>
  turned(getEffectiveDimensions(building).angle + (turn * Math.PI) / 2, 0, 1);

export const PATH_WIDTH = 5;
const WALL = { height: 1.05, thickness: 0.3, run: 3 };

/** The middle of the front wall, where the door is. */
export function doorOf(building: Location, turn: Turn): [number, number] {
  const { width, depth } = getEffectiveDimensions(building);
  const [fx, fz] = outwardOf(building, turn);
  const out = (turn % 2 ? width : depth) / 2;
  return [building.position[0] + fx * out, building.position[2] + fz * out];
}

/** The garden wall: round the whole plot, but for a gate in line with the door. */
export function gardenWall(plot: Plot, turn: Turn): FacadePart[] {
  const { building, ring } = plot;
  if (!building || yardKind(building) !== 'garden') return [];
  const [doorX, doorZ] = doorOf(building, turn);
  const [fx, fz] = outwardOf(building, turn);
  const colour = ['#b9b0a0', '#a8745a', '#c9c3b5'][Math.floor(hashUnit(`${building.id}:wall`) * 3)];
  const out: FacadePart[] = [];

  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const length = Math.hypot(q.x - p.x, q.z - p.z);
    // Two corners in one place leave no wall to build, and no direction to build it in.
    if (length < 1e-6) return;
    const pieces = Math.max(1, Math.round(length / WALL.run));
    const [dx, dz] = [(q.x - p.x) / length, (q.z - p.z) / length];
    for (let k = 0; k < pieces; k++) {
      const at = ((k + 0.5) / pieces) * length;
      // Just inside the boundary, so two neighbours' walls stand back to back.
      const x = p.x + dx * at - dz * WALL.thickness / 2;
      const z = p.z + dz * at + dx * WALL.thickness / 2;
      const ahead = (x - doorX) * fx + (z - doorZ) * fz;
      const aside = Math.abs((x - doorX) * fz - (z - doorZ) * fx);
      if (ahead > 0 && aside < PATH_WIDTH / 2 + WALL.run / 2) continue;
      // Level along each piece and stepped between them, as walls on a hill are.
      const half = length / pieces / 2;
      const ends = [-half, half].map(s => elevationAt(x + dx * s, z + dz * s));
      const foot = Math.min(...ends) - 0.3;
      const top = Math.max(...ends) + WALL.height;
      out.push({
        x, y: (foot + top) / 2, z, sx: length / pieces + 0.02, sy: top - foot, sz: WALL.thickness,
        turn: Math.atan2(-dz, dx), colour, shape: 'box'
      });
    }
  });
  return out;
}
