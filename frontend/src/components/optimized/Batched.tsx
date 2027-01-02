import { ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ThreeEvent } from '@react-three/fiber';
import type { Placed } from '../../utils/place';
import { tilesOf } from '../../utils/tiles';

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
  /** Given the thing that was clicked or pointed at, too. */
  onClick?: (event: ThreeEvent<MouseEvent>, placed: Placed | undefined) => void;
  onPointerOver?: (event: ThreeEvent<PointerEvent>, placed: Placed | undefined) => void;
  onPointerOut?: (event: ThreeEvent<PointerEvent>) => void;
  /** A material the caller keeps, for one that changes: every tile wears the same one. */
  material?: THREE.Material;
  /** Or the material as an element, of which each tile makes its own. */
  children?: ReactNode;
}

/** One shape in many places, a draw call for each tile. The shape is shared, so never disposed. */
export function Instances({ placed, ...props }: InstancesProps) {
  const tiles = useMemo(() => tilesOf(placed, p => [p.matrix.elements[12], p.matrix.elements[14]]), [placed]);
  return <>{tiles.map(tile => <InstancesTile key={tile.key} placed={tile.items} {...props} />)}</>;
}

function InstancesTile({ geometry, placed, children, onClick, onPointerOver, ...props }: InstancesProps) {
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
    <instancedMesh
      key={count} ref={ref} args={[geometry, undefined, count]} {...props}
      onClick={onClick && (event => onClick(event, placed[event.instanceId ?? -1]))}
      onPointerOver={onPointerOver && (event => onPointerOver(event, placed[event.instanceId ?? -1]))}
    >
      {children}
    </instancedMesh>
  );
}

interface MergedProps {
  shapes: THREE.BufferGeometry[];
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** The material. */
  children: ReactNode;
}

/** Many shapes that share a material and never move, a draw call for each tile. */
export function Merged({ shapes, ...props }: MergedProps) {
  const tiles = useMemo(() => tilesOf(shapes, s => {
    const at = s.attributes.position;
    // A shape is filed by its middle vertex: near enough, as each tile is measured whole.
    const middle = at.count >> 1;
    return [at.getX(middle), at.getZ(middle)];
  }), [shapes]);
  return <>{tiles.map(tile => <MergedTile key={tile.key} shapes={tile.items} {...props} />)}</>;
}

function MergedTile({ shapes, children, ...props }: MergedProps) {
  const geometry = useMemo(() => mergeGeometries(shapes), [shapes]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  if (!geometry) return null;
  return <mesh geometry={geometry} raycast={() => null} {...props}>{children}</mesh>;
}
