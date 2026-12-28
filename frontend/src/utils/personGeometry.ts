import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * A person, facing +X like the vehicles, feet at y = 0.
 *
 * Every vertex says what it is made of and which joint it hangs from, so the
 * shader can dress it and walk it: nine hundred people, one mesh, no skeletons.
 */
export const PERSON_PART = { coat: 0, skin: 1, trousers: 2, hair: 3, shoe: 4, bag: 5, umbrella: 6, stick: 7 } as const;

/** What a vertex hangs from. */
const LIMB = { body: 0, leg: 1, arm: 2 } as const;

export const PERSON_HEIGHT = 1.73;
/** Two steps, in metres: how far one turn of the walk cycle carries a person. */
export const STRIDE = 1.42;

const HIP = 0.92;
const KNEE = 0.5;
const SHOULDER = 1.4;
const ELBOW = 1.12;

type Part = keyof typeof PERSON_PART;
type Limb = { kind: keyof typeof LIMB; side: -1 | 1 };

function piece(source: THREE.BufferGeometry, part: Part, limb?: Limb): THREE.BufferGeometry {
  const geometry = source.index ? source.toNonIndexed() : source;
  geometry.deleteAttribute('uv');
  const n = geometry.attributes.position.count;
  const joint = new Float32Array(n * 3);
  if (limb && limb.kind !== 'body') {
    const [root, middle] = limb.kind === 'leg' ? [HIP, KNEE] : [SHOULDER, ELBOW];
    for (let i = 0; i < n; i++) joint.set([root, middle, LIMB[limb.kind] * limb.side], i * 3);
  }
  geometry.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(n).fill(PERSON_PART[part]), 1));
  geometry.setAttribute('aJoint', new THREE.BufferAttribute(joint, 3));
  return geometry;
}

/** A tapered tube standing on `from`, wider across the body than through it. */
const tube = (from: number, to: number, r0: number, r1: number, z = 0, deep = 1, sides = 7, open = true) =>
  new THREE.CylinderGeometry(r1, r0, to - from, sides, 1, open).scale(deep, 1, 1).translate(0, (from + to) / 2, z);

const ball = (r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, top = Math.PI) =>
  new THREE.SphereGeometry(r, 8, 6, 0, Math.PI * 2, 0, top).scale(sx, sy, sz).translate(x, y, z);

export function personGeometry(): THREE.BufferGeometry {
  const parts = [
    // Hips and coat: hem, waist, chest, and shoulders rounded off.
    piece(tube(0.8, 1.08, 0.185, 0.165, 0, 0.72, 9), 'coat'),
    piece(tube(1.08, 1.36, 0.165, 0.205, 0, 0.66, 9), 'coat'),
    piece(ball(0.205, 0, 1.36, 0, 0.66, 0.52, 1, Math.PI / 2), 'coat'),
    piece(tube(1.42, 1.54, 0.055, 0.05, 0, 1, 6), 'skin'),
    piece(ball(0.1, 0.012, 1.615, 0, 1, 1.18, 0.86), 'skin'),
    // A cap of hair, tipped back off the face.
    piece(ball(0.112, 0, 0, 0, 1, 1.12, 0.92, Math.PI * 0.56).rotateZ(0.42).translate(-0.006, 1.628, 0), 'hair'),
    piece(new THREE.BoxGeometry(0.13, 0.36, 0.27).translate(-0.19, 1.2, 0), 'bag'),
    piece(tube(1.1, 2.12, 0.012, 0.012, 0.17, 1, 4).translate(0.2, 0, 0), 'stick'),
    piece(new THREE.ConeGeometry(0.56, 0.2, 8, 1, true).translate(0.12, 2.06, 0.08), 'umbrella')
  ];
  for (const side of [-1, 1] as const) {
    const leg: Limb = { kind: 'leg', side };
    const arm: Limb = { kind: 'arm', side };
    parts.push(
      piece(tube(KNEE, 0.95, 0.066, 0.088, side * 0.085), 'trousers', leg),
      piece(tube(0.07, KNEE, 0.052, 0.066, side * 0.085), 'trousers', leg),
      piece(new THREE.BoxGeometry(0.25, 0.08, 0.092).translate(0.045, 0.04, side * 0.085), 'shoe', leg),
      piece(tube(ELBOW, 1.43, 0.046, 0.058, side * 0.235), 'coat', arm),
      piece(tube(0.88, ELBOW, 0.038, 0.046, side * 0.235), 'coat', arm),
      piece(ball(0.044, 0.005, 0.845, side * 0.235, 0.9, 1.35, 0.7), 'skin', arm)
    );
  }
  const merged = mergeGeometries(parts)!;
  parts.forEach(p => p.dispose());
  return merged;
}
