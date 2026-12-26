import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { leafMaterial, Plant, plantLibrary, PlantKind } from '../../render/foliage';
import { surface } from '../../render/surface';

const UP = new THREE.Vector3(0, 1, 0);

/** Every plant of one kind, in two draw calls however many there are. */
export function Plants({ kind, plants }: { kind: PlantKind; plants: Plant[] }) {
  const canopyRef = useRef<THREE.InstancedMesh>(null);
  const trunkRef = useRef<THREE.InstancedMesh>(null);
  const { canopy, trunk } = plantLibrary()[kind];
  const count = plants.length;

  const matrices = useMemo(() => {
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const turn = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    return plants.map(p => {
      turn.setFromAxisAngle(UP, p.turn);
      // Height varies a little apart from spread, so no two are the same shape.
      scale.set(p.scale, p.scale * (0.92 + ((p.tint * 7) % 1) * 0.2), p.scale);
      return matrix.compose(position.set(p.x, p.y, p.z), turn, scale).clone();
    });
  }, [plants]);

  useLayoutEffect(() => {
    const colour = new THREE.Color();
    for (const mesh of [canopyRef.current, trunkRef.current]) {
      if (!mesh) continue;
      matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
    const leaves = canopyRef.current;
    if (!leaves) return;
    plants.forEach((p, i) => {
      leaves.setColorAt(i, colour.setHSL(0.17 + p.tint * 0.08, 0.20, 0.52 + p.tint * 0.18));
    });
    if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
  }, [matrices, plants]);

  if (count === 0) return null;
  return (
    <group name={`plants-${kind}`}>
      <instancedMesh
        key={`leaves-${count}`} ref={canopyRef} args={[canopy, leafMaterial(), count]}
        castShadow receiveShadow dispose={null}
      />
      {trunk && (
        <instancedMesh key={`trunks-${count}`} ref={trunkRef} args={[trunk, undefined, count]} castShadow receiveShadow dispose={null}>
          <meshStandardMaterial color="#6b5642" roughness={0.9} {...surface('bark')} />
        </instancedMesh>
      )}
    </group>
  );
}
