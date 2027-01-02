import { useEffect, useMemo, useRef, useState } from 'react';
import { Line } from '@react-three/drei';
import { ThreeEvent, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useCityStore } from '../../store/cityStore';
import type { Location, Road } from '../../types/city';
import { editProblem, snapToStreets } from '../../utils/drawStreet';
import { cornersOf, endsOn, reshapeStreet, roundCorners } from '../../utils/editStreet';
import { PlanPoint, streetLength } from '../../utils/streets';
import { overGround, pointerOnGround } from '../../utils/pointerOnGround';

/** A side shorter than this has no room for another bend in it, metres. */
const ROOM_FOR_BEND = 60;

/** The selected street's line, and the points it is dragged by. */
export function StreetEditor({ locations, roads }: { locations: Location[]; roads: Road[] }) {
  const road = useCityStore(s => roads.find(r => r.id === s.selectedRoad));
  const splitting = useCityStore(s => s.isSplittingRoad);
  if (!road) return null;
  // A new line means new handles: nothing half dragged is carried over.
  return <Handles key={road.id} road={road} locations={locations} roads={roads} hidden={splitting} />;
}

function Handles({ road, locations, roads, hidden }: {
  road: Road; locations: Location[]; roads: Road[]; hidden: boolean;
}) {
  const editRoad = useCityStore(s => s.editRoad);
  // Versions the ground the line and handles are laid on.
  useCityStore(s => s.groundEpoch);
  const { camera, gl } = useThree();
  /** Where the corners would go if the drag ended now. */
  const [dragged, setDragged] = useState<PlanPoint[] | null>(null);

  const saved = useMemo(() => cornersOf(road), [road]);
  const corners = dragged ?? saved;
  const blocked = useMemo(
    () => !!dragged && editProblem(reshapeStreet(roads, road.id, dragged, undefined, locations), locations, roads) !== null,
    [dragged, roads, road.id, locations]
  );
  const line = useMemo(
    () => overGround(dragged ? roundCorners(dragged, road.type, locations).path : road.path), [dragged, road, locations]
  );

  /** Lets go of whatever is being dragged, changing nothing. */
  const letGo = useRef<(() => void) | null>(null);
  // The street can be deselected with a corner still in hand.
  useEffect(() => () => letGo.current?.(), []);

  /** @param at which corner; `added` when it is a new one on the side before it. */
  const drag = (event: ThreeEvent<PointerEvent>, at: number, added: boolean) => {
    if (event.nativeEvent.button !== 0) return;
    event.stopPropagation();
    const controls = useCityStore.getState().cameraState.controls;
    if (controls) controls.enabled = false;

    const isEnd = !added && (at === 0 || at === saved.length - 1);
    // An end lands on the streets it could meet. Not on one that ends on this
    // street: that one follows it.
    const targets = isEnd
      ? roads.filter(r => r.id !== road.id && !endsOn(r, road))
      : [];
    let next: PlanPoint[] | null = null;

    const onMove = (e: PointerEvent) => {
      const hit = pointerOnGround(e, gl.domElement, camera);
      if (!hit) return;
      const to = snapToStreets(hit.x, hit.z, targets);
      const now = next?.[at] ?? (added ? null : saved[at]);
      if (now && now[0] === to[0] && now[1] === to[1]) return;
      next = [...saved.slice(0, at), to, ...saved.slice(added ? at : at + 1)];
      setDragged(next);
    };
    // Ahead of the camera controls, which must see the button come up or they
    // would think it still held.
    const onEnd = (e: PointerEvent) => {
      release();
      setDragged(null);
      if (next && e.type === 'pointerup') editRoad(road.id, { corners: next });
    };
    const release = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
      if (controls) controls.enabled = true;
      letGo.current = null;
    };
    letGo.current?.();
    letGo.current = release;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
  };

  const colour = blocked ? '#ef4444' : '#38bdf8';
  return (
    <>
      <Line points={line} color={colour} lineWidth={5} transparent opacity={0.9} raycast={() => null} />
      {!hidden && corners.map((point, i) => (
        <Handle
          key={`corner-${i}`} at={point} size={1} colour={colour}
          onPointerDown={e => drag(e, i, false)}
          onDoubleClick={i > 0 && i < saved.length - 1
            ? () => editRoad(road.id, { corners: saved.filter((_, k) => k !== i) }) : undefined}
        />
      ))}
      {!hidden && !dragged && saved.slice(1).map((point, i) => streetLength([saved[i], point]) >= ROOM_FOR_BEND && (
        <Handle
          key={`side-${i}`} at={[(saved[i][0] + point[0]) / 2, (saved[i][1] + point[1]) / 2]}
          size={0.6} colour="#f8fafc" onPointerDown={e => drag(e, i + 1, true)}
        />
      ))}
    </>
  );
}

/** A ball to take hold of, the same size on screen from any distance. */
function Handle({ at, size, colour, onPointerDown, onDoubleClick }: {
  at: PlanPoint; size: number; colour: string;
  onPointerDown: (event: ThreeEvent<PointerEvent>) => void;
  onDoubleClick?: () => void;
}) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ camera }) => {
    const mesh = ref.current;
    if (mesh) mesh.scale.setScalar(size * Math.max(1.2, mesh.position.distanceTo(camera.position) * 0.011));
  });
  return (
    <mesh
      ref={ref} position={overGround([at])[0]} renderOrder={10}
      onPointerDown={onPointerDown}
      // The ground behind it would take the click as picking something else.
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => { e.stopPropagation(); onDoubleClick?.(); }}
      onPointerOver={e => { e.stopPropagation(); document.body.style.cursor = 'grab'; }}
      onPointerOut={() => { document.body.style.cursor = 'auto'; }}
    >
      <sphereGeometry args={[1, 16, 12]} />
      {/* Seen through buildings, or a corner behind one could not be found. */}
      <meshBasicMaterial color={colour} depthTest={false} transparent opacity={0.95} fog={false} />
    </mesh>
  );
}
