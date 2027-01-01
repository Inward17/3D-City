import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { leafMaterial, Plant, plantLibrary, PlantKind } from '../../render/foliage';
import { surface } from '../../render/surface';
import { Tile, tilesOf } from '../../utils/tiles';
import { Within } from './Tiles';

const UP = new THREE.Vector3(0, 1, 0);

/** How far off leaves are smaller than a pixel, metres. */
const LEAVES_SEEN = 450;

/** What a plant is from further away: a lump of the size of its canopy. */
const lumps = new Map<PlantKind, THREE.BufferGeometry>();
function lumpOf(kind: PlantKind): THREE.BufferGeometry {
  let lump = lumps.get(kind);
  if (!lump) {
    const { canopy } = plantLibrary()[kind];
    canopy.computeBoundingBox();
    const [size, middle] = [canopy.boundingBox!.getSize(new THREE.Vector3()), canopy.boundingBox!.getCenter(new THREE.Vector3())];
    // Leaves thin out towards the edge, so a solid shape has to be smaller to look as big.
    lump = new THREE.IcosahedronGeometry(0.42, 0).scale(size.x, size.y, size.z).translate(middle.x, middle.y, middle.z);
    lumps.set(kind, lump);
  }
  return lump;
}


/** Every plant of one kind, in two draw calls a tile however many there are. */
export function Plants({ kind, plants }: { kind: PlantKind; plants: Plant[] }) {
  const tiles = useMemo(() => tilesOf(plants, p => [p.x, p.z]), [plants]);
  return <group name={`plants-${kind}`}>{tiles.map(tile => <PlantsTile key={tile.key} kind={kind} tile={tile} />)}</group>;
}

function PlantsTile({ kind, tile }: { kind: PlantKind; tile: Tile<Plant> }) {
  const plants = tile.items;
  const lumpRef = useRef<THREE.InstancedMesh>(null);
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
    for (const mesh of [canopyRef.current, trunkRef.current, lumpRef.current]) {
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
    <Within
      tile={tile} reach={LEAVES_SEEN}
      far={(
        <instancedMesh key={`lumps-${count}`} ref={lumpRef} args={[lumpOf(kind), undefined, count]} dispose={null}>
          <meshStandardMaterial color="#56663a" roughness={1} />
        </instancedMesh>
      )}
    >
      <instancedMesh
        key={`leaves-${count}`} ref={canopyRef} args={[canopy, leafMaterial(), count]}
        castShadow receiveShadow dispose={null}
      />
      {trunk && (
        <instancedMesh key={`trunks-${count}`} ref={trunkRef} args={[trunk, undefined, count]} castShadow receiveShadow dispose={null}>
          <meshStandardMaterial color="#6b5642" roughness={0.9} {...surface('bark')} />
        </instancedMesh>
      )}
    </Within>
  );
}
