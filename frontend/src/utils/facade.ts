import * as THREE from 'three';
import type { Location } from '../types/city';
import { getEffectiveDimensions, hashUnit, turned } from './buildingDimensions';
import { groundLevelFor } from './terrain';
import type { Turn } from './plots';

/**
 * Procedural buildings: everything hung on, set into or stood on the plain mass.
 *
 * A building is a box with a size, a use and an id. From those this works out
 * its windows, floor lines, cornice, balconies, door and the clutter on its
 * roof, always the same for the same building. It is layout only - positions
 * and sizes - so the renderer can draw a whole city's worth in a handful of
 * instanced calls, and a test can check it without one.
 */
export const PLINTH = 0.8;
/** Floor to floor, and window to window. */
const STOREY = 4;
const BAY = 3;

export interface FacadeWindow {
  x: number; y: number; z: number;
  /** Which wall it is in, as quarter turns from the building's front. */
  turn: Turn;
  /** Which way it faces, radians about Y from +Z. */
  angle: number;
  width: number; height: number;
  /** Stable 0-1 draw for this pane, compared with how many are lit. */
  draw: number;
}

export interface FacadePart {
  x: number; y: number; z: number;
  sx: number; sy: number; sz: number;
  /** Tilt about X, for solar panels. */
  tilt?: number;
  /** Turn about Y. */
  turn?: number;
  colour: string;
  shape: 'box' | 'tank';
}

/** Outward direction of each face, by quarter turn, before the building is turned. */
const FACING: Array<[number, number]> = [[0, 1], [1, 0], [0, -1], [-1, 0]];

const FINISHES = ['#c2a679', '#9a5d45', '#c2bcae', '#cfae72', '#7f8d90', '#b07d5c', '#a7a08f'];

/**
 * The wall colour a building is drawn in.
 *
 * A colour somebody chose is used as it is. The default ones are a key - red
 * for hospitals, blue for offices - bright enough to tell apart on the map and
 * nothing like paint on a wall, so they are taken most of the way to render
 * and brick while keeping the hue that makes them recognisable.
 */
export function wallColour(location: Location): THREE.Color {
  const chosen = location.design?.color;
  const colour = new THREE.Color(chosen || location.color || '#b3aca0');
  if (chosen) return colour;
  const vary = hashUnit(location.id);
  const hsl = { h: 0, s: 0, l: 0 };
  colour.getHSL(hsl);
  colour.setHSL(hsl.h, hsl.s * 0.16, 0.38 + vary * 0.17);
  // Then towards one of the renders and bricks walls are actually finished in.
  const finish = FINISHES[Math.floor(hashUnit(`${location.id}:finish`) * FINISHES.length)];
  return colour.lerp(new THREE.Color(finish), 0.72);
}

/** How many of a building's windows are lit at an hour, 0-1. */
export function litShare(type: Location['type'], timeOfDay: number, dark: boolean): number {
  if (dark) {
    const share = type === 'Hospital' ? 0.8 : type === 'Hotel' ? 0.65 : type === 'School' ? 0.15 : 0.5;
    // The city goes to bed; hospitals and hotels less so.
    const asleep = timeOfDay < 5 || timeOfDay > 23;
    return asleep && type !== 'Hospital' ? share * 0.35 : share;
  }
  return 0.12;
}

const HOMELY: Array<Location['type']> = ['Hotel'];
const SHOPFRONT: Array<Location['type']> = ['Shop', 'Restaurant', 'Cafe', 'Hotel', 'Building'];

/** @param front the side with the door in it: the one facing the street. */
export function facadeOf(location: Location, front: Turn = 0): { windows: FacadeWindow[]; parts: FacadePart[] } {
  const windows: FacadeWindow[] = [];
  const parts: FacadePart[] = [];
  if (location.type === 'Park') return { windows, parts };

  const { width, depth, height, angle } = getEffectiveDimensions(location);
  const base = groundLevelFor(location) + PLINTH;
  const roof = location.design?.roof ?? 'flat';
  const draw = (key: string) => hashUnit(`${location.id}:${key}`);
  const character = draw('character');
  const balconies = HOMELY.includes(location.type) || location.zone === 'residential';
  const shop = SHOPFRONT.includes(location.type);

  /** Everything is laid out round the origin, square to it; this puts it where the building is. */
  const stand = () => {
    for (const p of [...windows, ...parts]) {
      const [x, z] = turned(angle, p.x, p.z);
      p.x = location.position[0] + x;
      p.z = location.position[2] + z;
    }
    for (const p of parts) p.turn = angle;
    return { windows, parts };
  };

  const trim = `#${wallColour(location).lerp(new THREE.Color('#cfc8ba'), 0.55).getHexString()}`;
  const dark = `#${wallColour(location).multiplyScalar(0.42).getHexString()}`;

  const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, colour: string, tilt = 0) =>
    parts.push({ x, y: base + y, z, sx, sy, sz, colour, tilt, shape: 'box' });

  /** A box on a face, given across it, up it and out from it. */
  const onFace = (
    turn: Turn, across: number, y: number, out: number,
    sx: number, sy: number, sz: number, colour: string
  ) => {
    const [fx, fz] = FACING[turn];
    const wall = (turn % 2 === 0 ? depth : width) / 2 + out;
    // Across runs along +X for the front and turns with the face.
    const x = fx * wall + fz * across;
    const z = fz * wall - fx * across;
    box(x, y, z, turn % 2 === 0 ? sx : sz, sy, turn % 2 === 0 ? sz : sx, colour);
  };

  // --- Windows ---------------------------------------------------------------
  // As many as fit under the cornice; any fewer leaves a blank band up there.
  const rows = Math.max(1, Math.floor((height - 1.35) / STOREY));
  for (const turn of [0, 1, 2, 3] as const) {
    const length = turn % 2 === 0 ? width : depth;
    const bays = Math.max(1, Math.floor(length / BAY));
    const [fx, fz] = FACING[turn];
    const wall = (turn % 2 === 0 ? depth : width) / 2;

    for (let row = 0; row < rows; row++) {
      for (let bay = 0; bay < bays; bay++) {
        const across = (bay - (bays - 1) / 2) * BAY;
        const ground = row === 0;
        // The way in takes the middle of the front.
        if (ground && turn === front && Math.abs(across) < 2.6) continue;

        const y = row * STOREY + (ground ? 2.6 : 3);
        windows.push({
          x: fx * wall + fz * across,
          y: base + y,
          z: fz * wall - fx * across,
          turn,
          angle: angle + (turn * Math.PI) / 2,
          width: ground && shop ? 2.7 : 1.9,
          height: ground && shop ? 3.0 : 2.3,
          draw: draw(`${turn}:${row}:${bay}`)
        });

        const side = draw(`ac:${turn}:${row}:${bay}`);
        if (!ground && balconies && turn % 2 === front % 2 && (bay + Math.floor(character * 2)) % 2 === 0) {
          onFace(turn, across, y - 1.35, 0.65, 2.7, 0.16, 1.3, trim);
          onFace(turn, across, y - 0.42, 1.27, 2.7, 0.07, 0.07, dark);
          for (let bar = -4; bar <= 4; bar++) onFace(turn, across + bar * 0.32, y - 0.84, 1.27, 0.04, 0.86, 0.04, dark);
        } else if (!ground && side < 0.16) {
          // Split air-conditioning units, wherever a tenant wanted one.
          onFace(turn, across + 0.5, y - 1.55, 0.26, 0.9, 0.62, 0.42, '#c9ccc9');
        }
      }
    }
  }

  // --- Lines round the building ------------------------------------------------
  box(0, 0.55, 0, width + 0.36, 1.1, depth + 0.36, dark);
  for (let row = 1; row < rows + 1; row++) {
    const y = row * STOREY + 0.9;
    if (y < height - 1) box(0, y, 0, width + 0.22, 0.2, depth + 0.22, trim);
  }
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    box((sx * width) / 2, height / 2, (sz * depth) / 2, 0.55, height, 0.55, trim);
  }
  box(0, height - 0.2, 0, width + 0.9, 0.45, depth + 0.9, trim);

  // --- The way in --------------------------------------------------------------
  onFace(front, 0, 1.7, 0.02, 3.4, 3.4, 0.2, '#20282d');
  onFace(front, 0, 1.7, 0.14, 0.09, 3.3, 0.06, trim);
  onFace(front, 0, 3.62, 1.05, 5.2, 0.24, 2.3, trim);
  onFace(front, 0, 0.08, 1.4, 4.6, 0.16, 2.6, '#8f8c86');

  // --- The roof ------------------------------------------------------------------
  if (roof !== 'flat') return stand();

  const top = height + 0.02;
  box(0, top + 0.05, 0, width - 0.2, 0.14, depth - 0.2, '#8a8781');
  for (const turn of [0, 1, 2, 3] as const) {
    onFace(turn, 0, top + 0.55, -0.16, turn % 2 === 0 ? width : depth, 1.1, 0.32, trim);
  }

  // Stair and lift head-room, off centre.
  const [hx, hz] = [(draw('hx') - 0.5) * width * 0.4, (draw('hz') - 0.5) * depth * 0.4];
  box(hx, top + 1.5, hz, 4.4, 3, 3.6, trim);
  box(hx, top + 3.1, hz, 4.9, 0.22, 4.1, '#8a8781');

  // Water tanks: one or two on a stand, on nearly every roof in the country.
  const tanks = 1 + Math.floor(draw('tanks') * 2.2);
  for (let i = 0; i < tanks; i++) {
    const x = -Math.sign(hx || 1) * width * 0.28 + (i - (tanks - 1) / 2) * 2.5;
    const z = -Math.sign(hz || 1) * depth * 0.3;
    box(x, top + 0.45, z, 2.1, 0.8, 2.1, '#8a8781');
    parts.push({
      x, y: base + top + 1.75, z, sx: 1.9, sy: 1.8, sz: 1.9,
      colour: character > 0.45 ? '#1c1f22' : '#e4e2da', shape: 'tank'
    });
  }

  // Solar panels, tilted to the south, or cooling plant if there are none.
  const rowsOfPlant = Math.max(1, Math.floor(depth / 9));
  for (let r = 0; r < rowsOfPlant; r++) {
    for (let i = 0; i < Math.floor(width / 5); i++) {
      const x = -width / 2 + 3.2 + i * 3.1;
      const z = depth / 2 - 3.4 - r * 3.4;
      if (Math.abs(x - hx) < 4 && Math.abs(z - hz) < 3.6) continue;
      if (Math.hypot(x + Math.sign(hx || 1) * width * 0.28, z + Math.sign(hz || 1) * depth * 0.3) < 3.6) continue;
      if (character < 0.55) box(x, top + 0.85, z, 2.7, 0.08, 1.7, '#141c33', 0.32);
      else if (draw(`plant${r}${i}`) > 0.45) box(x, top + 0.75, z, 1.7, 1.3, 1.3, '#b4b7b5');
    }
  }
  return stand();
}
