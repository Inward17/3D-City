import * as THREE from 'three';
import { densify } from './roadNetwork';
import type { PlanPoint } from './streets';
import { elevationAt, raycastTerrain } from './terrain';

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

/** Where on the ground a pointer event points, or null when it is off it. */
export function pointerOnGround(event: PointerEvent, canvas: HTMLElement, camera: THREE.Camera) {
  const rect = canvas.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  return raycastTerrain(raycaster.ray.origin, raycaster.ray.direction);
}

/** A line in plan as one drawn just above the ground. */
export const overGround = (path: PlanPoint[]): THREE.Vector3[] =>
  densify(path.map(([x, z]) => new THREE.Vector3(x, 0, z)), 8)
    .map(p => p.setY(elevationAt(p.x, p.z) + 1.2));
