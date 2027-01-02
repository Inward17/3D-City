import { useCallback, useMemo, useState, useEffect } from 'react';
import { Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { useShallow } from 'zustand/react/shallow';
import { useCityStore } from '../../store/cityStore';
import { snapToStreets, streetProblems, TOO_SHORT } from '../../utils/drawStreet';
import { useKeyboardCursor } from '../../hooks/useKeyboardCursor';
import { roundCorners } from '../../utils/editStreet';
import { overGround, pointerOnGround } from '../../utils/pointerOnGround';
import { PlanPoint } from '../../utils/streets';

const COLOURS = { main: '#38bdf8', secondary: '#34d399', residential: '#fbbf24' };

/**
 * The street being drawn, before it is built: a marker at each point and where
 * the next click would land, and the line through them - red where nothing could
 * be built, by the same rule the click is held to.
 */
export function RoutePreview() {
  const { isPlacingRoute, routePoints, roadTypeToPlace, locations, roads, pickRoutePoint } = useCityStore(useShallow(s => ({
    isPlacingRoute: s.isPlacingRoute, routePoints: s.routePoints, roadTypeToPlace: s.roadTypeToPlace,
    locations: s.locations, roads: s.roads, pickRoutePoint: s.pickRoutePoint
  })));
  const { camera, gl } = useThree();
  const [cursor, setCursor] = useState<PlanPoint | null>(null);

  const point = useCallback((x: number, z: number) => {
    const next = snapToStreets(x, z, roads);
    // Same landing point, same preview: most moves change nothing.
    setCursor(now => (now && now[0] === next[0] && now[1] === next[1] ? now : next));
  }, [roads]);

  useEffect(() => {
    if (!isPlacingRoute) {
      setCursor(null);
      return;
    }
    const el = gl.domElement;
    const onMove = (event: PointerEvent) => {
      const hit = pointerOnGround(event, el, camera);
      if (!hit) return;
      point(hit.x, hit.z);
    };

    el.addEventListener('pointermove', onMove);
    return () => el.removeEventListener('pointermove', onMove);
  }, [isPlacingRoute, point, camera, gl]);

  useKeyboardCursor(isPlacingRoute, point, (x, z) => { void pickRoutePoint(snapToStreets(x, z, roads)); });

  const points = useMemo(() => {
    const last = routePoints[routePoints.length - 1];
    const moved = cursor && !(last && last[0] === cursor[0] && last[1] === cursor[1]);
    return moved ? [...routePoints, cursor] : routePoints;
  }, [routePoints, cursor]);

  const blocked = useMemo(
    () => points.length > 1 && streetProblems(points, roadTypeToPlace, locations, roads).some(p => p !== TOO_SHORT),
    [points, roadTypeToPlace, locations, roads]
  );

  if (!isPlacingRoute) return null;
  const colour = blocked ? '#ef4444' : COLOURS[roadTypeToPlace];

  return (
    <>
      {points.map((point, i) => (
        <mesh key={i} position={overGround([point])[0]} raycast={() => null}>
          <sphereGeometry args={[1.8, 16, 12]} />
          <meshBasicMaterial color={colour} transparent opacity={0.9} />
        </mesh>
      ))}
      {points.length > 1 && (
        <Line points={overGround(roundCorners(points, roadTypeToPlace, locations).path)} color={colour} lineWidth={4} transparent opacity={0.9} />
      )}
    </>
  );
}
