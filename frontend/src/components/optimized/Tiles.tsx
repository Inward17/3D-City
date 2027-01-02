import { ReactNode, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Tile } from '../../utils/tiles';

/**
 * A tile's detail, while the camera is near enough to see it.
 *
 * @param reach how far off the detail stops being visible, metres
 * @param lazy whether to leave making it until the camera first comes near
 * @param far what stands in for it from further away, if anything has to
 */
export function Within({ tile, reach, lazy = false, far, children }: {
  tile: Tile<unknown>; reach: number; lazy?: boolean; far?: ReactNode; children: ReactNode;
}) {
  const near = useRef<THREE.Group>(null);
  const beyond = useRef<THREE.Group>(null);
  const [made, setMade] = useState(!lazy || !tile.centre);
  useFrame(({ camera: { position: { x, y, z } } }) => {
    if (!tile.centre) return;
    const [cx, cz] = tile.centre;
    // To the nearest corner of the tile, or its near side would lose detail first.
    const close = Math.hypot(x - cx, y, z - cz) - tile.side * Math.SQRT1_2 < reach;
    if (close && !made) setMade(true);
    if (near.current) near.current.visible = close;
    if (beyond.current) beyond.current.visible = !close;
  });
  return (
    <>
      <group ref={near}>{made && children}</group>
      {far && tile.centre && <group ref={beyond}>{far}</group>}
    </>
  );
}
