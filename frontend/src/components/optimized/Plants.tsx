import { useLayoutEffect, useRef } from 'react';
import * as THREE from 'three';
import { leafMaterial, Plant, plantLibrary, PlantKind } from '../../render/foliage';
import { surface } from '../../render/surface';
import { Tile } from '../../utils/tiles';
import { useTiles } from '../../hooks/useTiles';
import { Within } from './Tiles';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Side of the tiles leaves are drawn in, metres. Leaves are most of what a
 * wooded ward costs to draw, so they are left out more finely than all else.
 */
const LEAF_TILE = 200;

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

const at = (p: Plant): [number, number] => [p.x, p.z];
const same = (a: Plant, b: Plant) =>
  a.x === b.x && a.y === b.y && a.z === b.z && a.scale === b.scale && a.turn === b.turn && a.tint === b.tint;

/** Every plant of one kind: lumps far off, and close by leaves and trunks. */
export function Plants({ kind, plants }: { kind: PlantKind; plants: Plant[] }) {
  const tiles = useTiles(plants, at, undefined, same);
  return (
    <group name={`plants-${kind}`}>
      {tiles.map(tile => (
        <Within key={tile.key} tile={tile} reach={LEAVES_SEEN} lazy far={<Lumps kind={kind} plants={tile.items} />}>
          <Close kind={kind} tile={tile} />
        </Within>
      ))}
    </group>
  );
}

/** A tile some of which is near enough for leaves, in smaller ones that each are or are not. */
function Close({ kind, tile }: { kind: PlantKind; tile: Tile<Plant> }) {
  const tiles = useTiles(tile.items, at, LEAF_TILE, same);
  return tiles.map(t => (
    <Within key={t.key} tile={t} reach={LEAVES_SEEN} far={<Lumps kind={kind} plants={t.items} />}>
      <Leaves kind={kind} plants={t.items} />
    </Within>
  ));
}

function placed(plants: Plant[]): THREE.Matrix4[] {
  const position = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  return plants.map(p => {
    turn.setFromAxisAngle(UP, p.turn);
    // Height varies a little apart from spread, so no two are the same shape.
    scale.set(p.scale, p.scale * (0.92 + ((p.tint * 7) % 1) * 0.2), p.scale);
    return new THREE.Matrix4().compose(position.set(p.x, p.y, p.z), turn, scale);
  });
}

function stand(mesh: THREE.InstancedMesh | null, matrices: THREE.Matrix4[]) {
  if (!mesh) return;
  matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
}

function Lumps({ kind, plants }: { kind: PlantKind; plants: Plant[] }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => stand(mesh.current, placed(plants)), [plants]);
  return (
    <instancedMesh key={plants.length} ref={mesh} args={[lumpOf(kind), undefined, plants.length]}>
      <meshStandardMaterial color="#56663a" roughness={1} />
    </instancedMesh>
  );
}

function Leaves({ kind, plants }: { kind: PlantKind; plants: Plant[] }) {
  const canopyRef = useRef<THREE.InstancedMesh>(null);
  const trunkRef = useRef<THREE.InstancedMesh>(null);
  const { canopy, trunk } = plantLibrary()[kind];
  const count = plants.length;

  useLayoutEffect(() => {
    const matrices = placed(plants);
    stand(trunkRef.current, matrices);
    const leaves = canopyRef.current;
    if (!leaves) return;
    stand(leaves, matrices);
    const colour = new THREE.Color();
    plants.forEach((p, i) => {
      leaves.setColorAt(i, colour.setHSL(0.17 + p.tint * 0.08, 0.20, 0.52 + p.tint * 0.18));
    });
    if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
  }, [plants]);

  return (
    <>
      <instancedMesh
        key={`leaves-${count}`} ref={canopyRef} args={[canopy, leafMaterial(), count]}
        castShadow receiveShadow
      />
      {trunk && (
        <instancedMesh key={`trunks-${count}`} ref={trunkRef} args={[trunk, undefined, count]} castShadow receiveShadow>
          <meshStandardMaterial color="#6b5642" roughness={0.9} {...surface('bark')} />
        </instancedMesh>
      )}
    </>
  );
}
