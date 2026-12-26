import { useMemo, useState, useEffect } from 'react';
import { Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useCityStore } from '../../store/cityStore';
import { raycastTerrain, elevationAt } from '../../utils/terrain';
import { snapToStreets, streetProblem } from '../../utils/drawStreet';
import { densify } from '../../utils/roadNetwork';
import { PlanPoint } from '../../utils/streets';

const COLOURS = { main: '#38bdf8', secondary: '#34d399', residential: '#fbbf24' };

/**
 * The street being drawn, before it is built: a marker where the next click
 * would land, and the line from the start to it - red where nothing could be
 * built, by the same rule the click is held to.
 */
export function RoutePreview() {
  const { isPlacingRoute, routeStart, roadTypeToPlace, locations, roads } = useCityStore();
  const { camera, gl } = useThree();
  const [cursor, setCursor] = useState<PlanPoint | null>(null);

  useEffect(() => {
    if (!isPlacingRoute) {
      setCursor(null);
      return;
    }

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const el = gl.domElement;

    const onMove = (event: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycastTerrain(raycaster.ray.origin, raycaster.ray.direction);
      if (!hit) return;
      const next = snapToStreets(hit.x, hit.z, roads);
      // Same landing point, same preview: most moves change nothing.
      setCursor(now => (now && now[0] === next[0] && now[1] === next[1] ? now : next));
    };

    el.addEventListener('pointermove', onMove);
    return () => el.removeEventListener('pointermove', onMove);
  }, [isPlacingRoute, roads, camera, gl]);

  const blocked = useMemo(
    () => !!routeStart && !!cursor &&
      streetProblem([routeStart, cursor], roadTypeToPlace, locations, roads) !== null,
    [routeStart, cursor, roadTypeToPlace, locations, roads]
  );

  if (!isPlacingRoute) return null;
  const colour = blocked ? '#ef4444' : COLOURS[roadTypeToPlace];
  const onGround = ([x, z]: PlanPoint) => new THREE.Vector3(x, elevationAt(x, z) + 1.2, z);
  const line = routeStart && cursor && (routeStart[0] !== cursor[0] || routeStart[1] !== cursor[1])
    ? densify([routeStart, cursor].map(([x, z]) => new THREE.Vector3(x, 0, z)), 8).map(p => onGround([p.x, p.z]))
    : null;

  return (
    <>
      {[routeStart, cursor].map((point, i) => point && (
        <mesh key={i} position={onGround(point)} raycast={() => null}>
          <sphereGeometry args={[1.8, 16, 12]} />
          <meshBasicMaterial color={colour} transparent opacity={0.9} />
        </mesh>
      ))}
      {line && <Line points={line} color={colour} lineWidth={4} transparent opacity={0.9} />}
    </>
  );
}
