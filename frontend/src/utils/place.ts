import * as THREE from 'three';

/** One instance of a shape: where, and in what colour if they differ. */
export interface Placed { matrix: THREE.Matrix4; colour?: THREE.ColorRepresentation }

/** A matrix from where something stands, its turn about the vertical and its size. */
export function place(
  [x, y, z]: [number, number, number], turn = 0, [sx, sy, sz]: [number, number, number] = [1, 1, 1]
): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(turn).scale(new THREE.Vector3(sx, sy, sz)).setPosition(x, y, z);
}
