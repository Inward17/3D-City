import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR, BUS, TRUCK } from './scale';

/**
 * Vehicle meshes, built to the real dimensions in `scale.ts`.
 *
 * Two conventions matter here:
 *
 *  - **Forward is +X.** The instancing code rotates by `atan2(-dz, dx)` to put
 *    this axis on the travel direction (see vehicleHeading).
 *  - **The origin is at road level**, between the wheels. Geometry is built
 *    upward from y = 0, so an instance placed on the road surface has its tyres
 *    touching it.
 *
 * Each vehicle is one mesh, so a whole class of them is one draw call. What
 * each triangle is made of travels with it as `aPart`, and the material (see
 * render/vehicleMaterial) turns that into paint, glass, rubber or a lamp.
 * `aWheel` carries a wheel's centre and radius, so the shader can turn it.
 */
export const PART = {
  paint: 0, glass: 1, rubber: 2, metal: 3, headlamp: 4, tailLamp: 5, trim: 6,
  /** Glass with passengers behind it: lit from inside after dark. */
  saloon: 7,
  /** A destination board. */
  sign: 8
} as const;

const COLOUR: Record<keyof typeof PART, string> = {
  paint: '#ffffff',   // tinted per instance
  glass: '#1a2126', rubber: '#141415', metal: '#b9bcc0', headlamp: '#e6ebee',
  tailLamp: '#7a1210', trim: '#1b1c1e', saloon: '#1f272c', sign: '#1a1206'
};

type Wheel = { x: number; r: number };

/** Ready a shape for merging: flat list of triangles, creased, and labelled. */
function piece(source: THREE.BufferGeometry, part: keyof typeof PART, colour = COLOUR[part], wheel?: Wheel) {
  const flat = source.index ? source.toNonIndexed() : source;
  const geometry = toCreasedNormals(flat, 0.6);
  geometry.deleteAttribute('uv');
  const n = geometry.attributes.position.count;
  const c = new THREE.Color(colour);
  const colours = new Float32Array(n * 3);
  const parts = new Float32Array(n).fill(PART[part]);
  const wheels = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    colours.set([c.r, c.g, c.b], i * 3);
    if (wheel) wheels.set([wheel.x, wheel.r, wheel.r], i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  geometry.setAttribute('aPart', new THREE.BufferAttribute(parts, 1));
  geometry.setAttribute('aWheel', new THREE.BufferAttribute(wheels, 3));
  return geometry;
}

const box = (
  part: keyof typeof PART, x: number, y: number, z: number, sx: number, sy: number, sz: number, colour?: string
) => piece(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), part, colour);

/** The same thing on both flanks. */
const pair = (make: (side: 1 | -1) => THREE.BufferGeometry) => [make(1), make(-1)];

/** A side profile given thickness across the vehicle, with rounded edges. */
function profile(shape: THREE.Shape, width: number, bevel: number): THREE.BufferGeometry {
  const depth = width - bevel * 2;
  return new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 10,
    // Rounded inward: the outline given is the outline got, or it swallows the lamps.
    bevelOffset: -bevel
  }).translate(0, 0, -depth / 2);
}

function polygon(points: Array<[number, number]>): THREE.Shape {
  const shape = new THREE.Shape();
  points.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
  shape.closePath();
  return shape;
}

/** Lean the sides in above a height, as every car's cabin does. */
function tumblehome(geometry: THREE.BufferGeometry, from: number, lean: number) {
  const p = geometry.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) * (1 - Math.max(0, p.getY(i) - from) * lean));
  return geometry;
}

/**
 * Tyre, rim and spokes for every axle.
 *
 * The spokes are not decoration: without something uneven on it, a wheel that
 * turns looks exactly like one that does not.
 */
function wheelSet(diameter: number, halfTrack: number, tyre: number, axles: number[]): THREE.BufferGeometry[] {
  const r = diameter / 2;
  const across = (g: THREE.BufferGeometry) => g.rotateX(Math.PI / 2);
  return axles.flatMap(x => pair(side => {
    const wheel = { x, r };
    const face = tyre / 2;
    // A lathe, for the rounded shoulders a cylinder lacks.
    const section = [
      [r * 0.6, -face], [r * 0.93, -face], [r, -face * 0.7], [r, face * 0.7], [r * 0.93, face], [r * 0.6, face]
    ].map(([px, py]) => new THREE.Vector2(px, py));
    const parts = [piece(across(new THREE.LatheGeometry(section, 22)), 'rubber', undefined, wheel)];
    parts.push(piece(across(new THREE.CylinderGeometry(r * 0.62, r * 0.62, tyre * 0.5, 18)), 'trim', '#2a2b2d', wheel));
    parts.push(piece(across(new THREE.CylinderGeometry(r * 0.17, r * 0.2, tyre * 0.82, 10)), 'metal', undefined, wheel));
    for (let i = 0; i < 5; i++) {
      parts.push(piece(
        new THREE.BoxGeometry(r * 0.17, r * 0.5, tyre * 0.1)
          .translate(0, r * 0.36, side * tyre * 0.33).rotateZ((i / 5) * Math.PI * 2),
        'metal', undefined, wheel
      ));
    }
    return mergeGeometries(parts)!.translate(x, r, side * halfTrack);
  }));
}

export function createCarGeometry(): THREE.BufferGeometry {
  const { width, wheelDiameter } = CAR;
  const r = wheelDiameter / 2;
  const axle = 1.36;
  const half = width / 2;
  const arch = r + 0.06;

  // Sill, wheel arches, nose, bonnet, waistline and boot, nose to the right.
  const side = new THREE.Shape();
  side.moveTo(-2.18, 0.3);
  side.lineTo(-axle - arch, 0.26);
  side.absarc(-axle, r - 0.02, arch, Math.PI, 0, true);
  side.lineTo(axle - arch, 0.22);
  side.absarc(axle, r - 0.02, arch, Math.PI, 0, true);
  side.lineTo(2.12, 0.26);
  side.quadraticCurveTo(2.25, 0.42, 2.2, 0.62);
  side.quadraticCurveTo(2.1, 0.78, 1.75, 0.84);
  side.lineTo(0.95, 0.93);
  side.lineTo(-1.75, 0.97);
  side.quadraticCurveTo(-2.18, 0.96, -2.24, 0.72);
  side.lineTo(-2.24, 0.45);
  side.closePath();

  const cabin: Array<[number, number]> = [[1.02, 0.9], [0.3, 1.39], [-1.0, 1.42], [-1.88, 0.94]];
  const lean = 0.42;
  // One each side: right across, they would paint over the windscreen.
  const pillar = (points: Array<[number, number]>) => pair(s =>
    piece(tumblehome(profile(polygon(points), 0.07, 0).translate(0, 0, s * 0.77), 0.95, lean), 'paint'));

  return mergeGeometries([
    piece(profile(side, width, 0.07), 'paint'),
    piece(tumblehome(profile(polygon(cabin), 1.58, 0.02), 0.95, lean), 'glass'),
    // Roof skin and the pillars holding it up.
    piece(tumblehome(profile(polygon([[0.36, 1.37], [0.24, 1.44], [-0.98, 1.475], [-1.14, 1.37]]), 1.62, 0.03), 0.95, lean), 'paint'),
    ...pillar([[1.06, 0.92], [0.33, 1.42], [0.25, 1.42], [0.94, 0.92]]),
    ...pillar([[-0.34, 0.92], [-0.34, 1.42], [-0.43, 1.42], [-0.45, 0.92]]),
    ...pillar([[-1.42, 0.92], [-1.0, 1.42], [-1.12, 1.42], [-1.95, 0.92]]),

    // Nose: grille, lamps, bumper, plate. Tail: the same the other way round.
    box('trim', 2.225, 0.56, 0, 0.05, 0.14, 0.86),
    box('trim', 2.2, 0.32, 0, 0.12, 0.14, 1.5),
    box('trim', -2.27, 0.34, 0, 0.1, 0.14, 1.5),
    box('metal', 2.262, 0.42, 0, 0.012, 0.11, 0.48, '#e8e8e2'),
    box('metal', -2.318, 0.62, 0, 0.012, 0.11, 0.48, '#e8e8e2'),
    ...pair(s => box('headlamp', 2.15, 0.65, s * 0.66, 0.14, 0.13, 0.36)),
    ...pair(s => box('tailLamp', -2.275, 0.76, s * 0.7, 0.09, 0.16, 0.3)),

    // Flanks: door shuts, handles, sill and mirrors.
    ...pair(s => box('trim', 0.86, 0.62, s * (half + 0.001), 0.012, 0.56, 0.008)),
    ...pair(s => box('trim', -0.4, 0.62, s * (half + 0.001), 0.012, 0.6, 0.008)),
    ...pair(s => box('trim', -1.12, 0.74, s * (half + 0.001), 0.012, 0.36, 0.008)),
    ...pair(s => box('trim', 0, 0.25, s * (half - 0.03), 1.9, 0.1, 0.06)),
    ...pair(s => box('metal', -0.22, 0.8, s * (half + 0.012), 0.16, 0.025, 0.025)),
    ...pair(s => box('metal', -0.98, 0.8, s * (half + 0.012), 0.16, 0.025, 0.025)),
    ...pair(s => box('paint', 0.72, 0.99, s * (half + 0.03), 0.12, 0.11, 0.17)),

    ...wheelSet(wheelDiameter, half - 0.13, 0.21, [axle, -axle])
  ])!;
}

export function createBusGeometry(): THREE.BufferGeometry {
  const { length, height, width, wheelDiameter } = BUS;
  const [front, back] = [length / 2, -length / 2];
  const half = width / 2;
  const r = wheelDiameter / 2;
  const axles = [front - 2.6, back + 3.1];
  const arch = r + 0.08;
  const roof = height - 0.2;

  const side = new THREE.Shape();
  side.moveTo(back + 0.1, 0.36);
  for (const x of [...axles].reverse()) {
    side.lineTo(x - arch, 0.32);
    side.absarc(x, r, arch, Math.PI, 0, true);
  }
  side.lineTo(front - 0.1, 0.32);
  side.quadraticCurveTo(front, 0.6, front - 0.04, 1.3);
  side.lineTo(front - 0.14, roof - 0.2);
  side.quadraticCurveTo(front - 0.2, roof, front - 0.5, roof);
  side.lineTo(back + 0.3, roof);
  side.quadraticCurveTo(back + 0.08, roof, back + 0.08, roof - 0.25);
  side.closePath();

  // Six bays of window a side, with body-coloured pillars left between them.
  const bays = 6;
  const run = length - 2.3;
  const bay = run / bays;
  const panes = Array.from({ length: bays }, (_, i) => back + 0.75 + bay * (i + 0.5));

  return mergeGeometries([
    piece(profile(side, width, 0.1), 'paint'),
    ...panes.flatMap(x => pair(s => box('saloon', x, 1.88, s * (half + 0.005), bay - 0.16, 0.98, 0.02))),
    box('saloon', front - 0.06, 1.72, 0, 0.1, 1.25, width - 0.34),
    box('saloon', back + 0.06, 2.0, 0, 0.05, 0.7, width - 0.7),
    box('sign', front - 0.1, 2.62, 0, 0.1, 0.26, width - 0.7),
    box('sign', 1.2, 2.56, half + 0.012, 1.5, 0.2, 0.02),

    // A white waistband, the skirt, and doors on the kerb side.
    ...pair(s => box('paint', -0.1, 1.16, s * (half + 0.004), length - 0.9, 0.16, 0.012)).map(g => recolour(g, '#e9e6dd')),
    ...pair(s => box('trim', front - 5.6, 0.36, s * (half - 0.02), 5.2, 0.12, 0.06)),
    box('trim', front - 1.2, 1.35, -half - 0.008, 1.1, 1.98, 0.02),
    box('saloon', front - 1.47, 1.5, -half - 0.02, 0.46, 1.5, 0.012),
    box('saloon', front - 0.93, 1.5, -half - 0.02, 0.46, 1.5, 0.012),
    box('trim', back + 5.4, 1.35, -half - 0.008, 1.1, 1.98, 0.02),
    box('saloon', back + 5.67, 1.5, -half - 0.02, 0.46, 1.5, 0.012),
    box('saloon', back + 5.13, 1.5, -half - 0.02, 0.46, 1.5, 0.012),

    // Roof plant, bumpers, lamps, mirrors, plates.
    piece(new THREE.BoxGeometry(2.6, 0.2, 1.6).translate(-1.4, roof + 0.1, 0), 'metal', '#c9ccca'),
    piece(new THREE.BoxGeometry(1.4, 0.16, 1.4).translate(2.6, roof + 0.08, 0), 'metal', '#c9ccca'),
    box('trim', front - 0.02, 0.48, 0, 0.1, 0.24, width - 0.2),
    box('trim', back + 0.05, 0.5, 0, 0.1, 0.24, width - 0.2),
    box('trim', back + 0.04, 1.05, 0, 0.04, 0.6, 1.5),
    box('metal', front + 0.035, 0.48, 0, 0.012, 0.13, 0.52, '#e8e8e2'),
    ...pair(s => box('headlamp', front - 0.01, 0.82, s * 0.92, 0.06, 0.2, 0.4)),
    ...pair(s => box('tailLamp', back + 0.03, 1.1, s * 1.1, 0.05, 0.5, 0.16)),
    ...pair(s => box('trim', front - 0.02, 2.1, s * (half + 0.12), 0.1, 0.42, 0.16)),

    ...wheelSet(wheelDiameter, half - 0.2, 0.3, axles)
  ])!;
}

/** Fixed colour for part of a vehicle the instance's own paint must not tint. */
function recolour(geometry: THREE.BufferGeometry, colour: string) {
  const c = new THREE.Color(colour);
  const colours = geometry.attributes.color as THREE.BufferAttribute;
  for (let i = 0; i < colours.count; i++) colours.setXYZ(i, c.r, c.g, c.b);
  (geometry.attributes.aPart.array as Float32Array).fill(PART.trim);
  return geometry;
}

export function createTruckGeometry(): THREE.BufferGeometry {
  const { length, height, width, wheelDiameter } = TRUCK;
  const [front, back] = [length / 2, -length / 2];
  const half = width / 2;
  const r = wheelDiameter / 2;
  const axles = [front - 1.35, back + 2.75, back + 1.6];
  const cabBack = front - 2.35;
  const deck = 1.12;
  const cargo = { from: back + 0.05, to: cabBack - 0.22 };
  const cargoLength = cargo.to - cargo.from;
  const cargoMiddle = (cargo.from + cargo.to) / 2;

  const cab = new THREE.Shape();
  cab.moveTo(cabBack, 0.62);
  cab.lineTo(axles[0] - r - 0.1, 0.62);
  cab.absarc(axles[0], r, r + 0.1, Math.PI - 0.15, 0.15, true);
  cab.lineTo(front - 0.06, 0.5);
  cab.lineTo(front, 1.35);
  cab.lineTo(front - 0.26, 2.42);
  cab.quadraticCurveTo(front - 0.34, 2.62, front - 0.62, 2.64);
  cab.lineTo(cabBack, 2.68);
  cab.closePath();

  // Pressed ribs down the box, and its frame.
  const ribs = Array.from({ length: 11 }, (_, i) => cargo.from + (cargoLength * (i + 0.5)) / 11);

  return mergeGeometries([
    piece(profile(cab, width - 0.1, 0.08), 'paint'),
    piece(polygonBox([[front + 0.015, 1.42], [front - 0.225, 2.36], [front - 0.245, 2.36], [front - 0.02, 1.42]], width - 0.42), 'glass'),
    ...pair(s => piece(
      profile(polygon([[front - 0.28, 1.45], [front - 0.48, 2.3], [front - 1.35, 2.3], [front - 1.35, 1.45]]), 0.02, 0)
        .translate(0, 0, s * (half - 0.045)), 'glass')),
    ...pair(s => box('trim', front - 1.45, 1.55, s * (half - 0.046), 0.014, 1.7, 0.01)),
    // Wind deflector over the cab.
    piece(polygonBox([[front - 0.75, 2.66], [cabBack + 0.1, 3.3], [cabBack + 0.02, 3.3], [cabBack + 0.02, 2.66]], width - 0.5), 'paint'),

    // Load box, chassis rails, tank and side guards.
    box('trim', cargoMiddle, (deck + height) / 2, 0, cargoLength, height - deck, width, '#d9d8d2'),
    ...ribs.flatMap(x => pair(s => box('trim', x, (deck + height) / 2, s * (half + 0.012), 0.07, height - deck - 0.24, 0.03, '#c4c3bd'))),
    ...pair(s => box('metal', cargoMiddle, deck + 0.05, s * (half + 0.016), cargoLength, 0.12, 0.04, '#8d8f90')),
    ...pair(s => box('metal', cargoMiddle, height - 0.05, s * (half + 0.016), cargoLength, 0.1, 0.04, '#8d8f90')),
    box('trim', cargo.from - 0.01, (deck + height) / 2, 0, 0.03, height - deck - 0.2, 0.04),
    ...pair(s => box('trim', -0.6, 0.86, s * 0.42, length - 1.6, 0.24, 0.12)),
    ...pair(s => box('trim', 0.35, 0.62, s * (half - 0.1), 2.0, 0.34, 0.05)),
    box('metal', 1.0, 0.72, half - 0.42, 0.95, 0.46, 0.5, '#9b9fa2'),

    box('trim', front + 0.0, 0.62, 0, 0.14, 0.3, width - 0.14),
    box('trim', front + 0.015, 1.1, 0, 0.03, 0.34, width - 0.7),
    box('trim', back + 0.06, 0.62, 0, 0.1, 0.14, width - 0.2),
    box('metal', front + 0.076, 0.62, 0, 0.012, 0.13, 0.52, '#e8e8e2'),
    ...pair(s => box('headlamp', front + 0.045, 0.68, s * 0.95, 0.08, 0.17, 0.34)),
    ...pair(s => box('tailLamp', back + 0.02, 0.92, s * 1.0, 0.05, 0.16, 0.36)),
    ...pair(s => box('trim', front - 0.16, 2.02, s * (half + 0.09), 0.1, 0.5, 0.2)),

    ...wheelSet(wheelDiameter, half - 0.17, 0.3, axles)
  ])!;
}

const polygonBox = (points: Array<[number, number]>, width: number) => profile(polygon(points), width, 0);
