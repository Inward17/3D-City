import { ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ThreeEvent } from '@react-three/fiber';
import type { Placed } from '../../utils/place';

/*
  Draw calls, not triangles, are what a frame of this city costs: each mesh is
  set up and sent to the graphics card on its own, and again for the shadows and
  again for the river's reflection. So anything there are many of goes through
  one of these two.
*/

interface InstancesProps {
  geometry: THREE.BufferGeometry;
  placed: Placed[];
  castShadow?: boolean;
  receiveShadow?: boolean;
  onClick?: (event: ThreeEvent<MouseEvent>) => void;
  onPointerOver?: (event: ThreeEvent<PointerEvent>) => void;
  onPointerOut?: (event: ThreeEvent<PointerEvent>) => void;
  /** The material. */
  children: ReactNode;
}

/** One shape in many places, in one draw call. The shape is shared, so never disposed. */
export function Instances({ geometry, placed, children, ...props }: InstancesProps) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const count = placed.length;

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const colour = new THREE.Color();
    placed.forEach((p, i) => {
      mesh.setMatrixAt(i, p.matrix);
      if (p.colour !== undefined) mesh.setColorAt(i, colour.set(p.colour));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    // Both are cached on first use, and culling and clicking go by them.
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
  }, [placed]);

  if (count === 0) return null;
  return (
    <instancedMesh key={count} ref={ref} args={[geometry, undefined, count]} dispose={null} {...props}>
      {children}
    </instancedMesh>
  );
}

/** Many shapes that share a material and never move, in one draw call. */
export function Merged({ shapes, children, ...props }: {
  shapes: THREE.BufferGeometry[];
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** The material. */
  children: ReactNode;
}) {
  const geometry = useMemo(() => (shapes.length === 0 ? null : mergeGeometries(shapes)), [shapes]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  if (!geometry) return null;
  return <mesh geometry={geometry} raycast={() => null} {...props}>{children}</mesh>;
}
