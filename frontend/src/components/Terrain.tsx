import { useCallback, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useCityStore } from '../store/cityStore';
import { ThreeEvent } from '@react-three/fiber';
import { Instances } from './optimized/Batched';
import { getBuildingDimensions, getEffectiveDimensions } from '../utils/buildingDimensions';
import { place, Placed } from '../utils/place';
import { useKeyboardCursor } from '../hooks/useKeyboardCursor';
import { useVisibleCity } from '../hooks/useVisibleCity';
import { usePlots } from '../hooks/usePlots';
import { Site, siteFor } from '../utils/plots';
import { corridorSection } from '../utils/corridor';
import { nearestOnStreet, streetKeepOuts } from '../utils/streets';
import { snapToStreets } from '../utils/drawStreet';
import { isPlacementClear, MIN_BUILDING_GAP } from '../utils/buildingCollision';
import * as THREE from 'three';
import { surface } from '../render/surface';
import {
  GROUND_EXTENT, GROUND_SEGMENTS,
  elevationAt, groundLevelFor, raycastTerrain, hillshadeAt, terrainStats, waterDepthAt
} from '../utils/terrain';

// The mesh's extent and spacing are owned by terrain.ts, which defines the
// ground as exactly this mesh's surface.


const BOX = new THREE.BoxGeometry(1, 1, 1);
const OUTLINE = new THREE.EdgesGeometry(BOX);

/** Snap placement to a grid so hand-placed buildings line up with each other. */
const GRID_STEP = 10;
const snap = (v: number) => Math.round(v / GRID_STEP) * GRID_STEP;

/**
 * The ground, built once for the life of the page.
 *
 * Deliberately module-level rather than a `useMemo` with a disposing cleanup.
 * StrictMode mounts a component, tears it down and mounts it again, but only
 * re-runs *effects* — a memo survives. So the cleanup disposed this geometry
 * while the mesh went on using it, which is a fine way to break the renderer in
 * development and nowhere else. It is a fixed, static asset; it has no reason
 * to belong to a component instance at all.
 */
let cachedGround: THREE.BufferGeometry | null = null;
let cachedEpoch = -1;

function groundGeometry(epoch: number): THREE.BufferGeometry {
  // Rebuilt when the ground itself changes — loading measured elevation has to
  // replace the mesh, not just the function future callers will use.
  if (cachedGround && cachedEpoch === epoch) return cachedGround;
  cachedGround?.dispose();

  const geometry = new THREE.PlaneGeometry(
    GROUND_EXTENT, GROUND_EXTENT, GROUND_SEGMENTS, GROUND_SEGMENTS
  );
  const position = geometry.attributes.position;
  const colours = new Float32Array(position.count * 3);

  /*
    Tints on the surface shader's grass, dry grass and rock, which are the
    ground's actual colours. Mid-grey leaves them as they are.
  */
  const valley = new THREE.Color().setRGB(0.42, 0.52, 0.42);
  const upland = new THREE.Color().setRGB(0.62, 0.56, 0.44);
  const shade = new THREE.Color();

  const { minHeight, maxHeight } = terrainStats();
  // Guard against a dead-flat site, where the ramp would divide by zero.
  const heightSpan = Math.max(1, maxHeight - minHeight);

  // The plane is rotated flat by the mesh, so its local Y is world -Z and its
  // local Z is world up.
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const z = -position.getY(i);
    const height = elevationAt(x, z);
    position.setZ(i, height);

    /*
      Height tint plus a baked hillshade. The scene's own sun cannot be relied
      on to reveal the landform: at the default site it stands 89° up at noon,
      lighting every slope equally, and the ground read as a flat green sheet
      however far it was actually displaced.

      The ramp is stretched over the ground's own range rather than the
      synthetic relief constant. Measured Pune terrain spans 37 m, not 60, so
      against the fixed figure it only ever reached 0.70 of the ramp — the
      upland tint was unreachable and every hillside stayed the same green.
    */
    const t = Math.min(1, Math.max(0, (height - minHeight) / heightSpan));
    shade.copy(valley).lerp(upland, t);
    shade.multiplyScalar(0.78 + 0.44 * hillshadeAt(x, z));
    // River bed and wet margin: silt, darker than the bank above it.
    const under = waterDepthAt(x, z);
    if (under > 0) shade.multiplyScalar(0.55);

    colours[i * 3] = shade.r;
    colours[i * 3 + 1] = shade.g;
    colours[i * 3 + 2] = shade.b;
  }

  position.needsUpdate = true;
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  geometry.computeVertexNormals();

  cachedGround = geometry;
  cachedEpoch = epoch;
  return geometry;
}

/**
 * Pick against the height function instead of the mesh.
 *
 * three.js raycasting scans every triangle, and this one has 180,000 of them.
 * With a pointer handler attached that ran on every mouse move and cost about
 * 11 ms — most of a frame — which is what made the view stutter. Solving the
 * ray against the surface is a few dozen samples instead.
 *
 * Declared as a function rather than an arrow because three.js calls it as a
 * method, and the intersection has to report the mesh as `this`.
 */
function raycastGround(
  this: THREE.Object3D,
  raycaster: THREE.Raycaster,
  intersects: THREE.Intersection[]
) {
  const hit = raycastTerrain(raycaster.ray.origin, raycaster.ray.direction);
  if (!hit) return;

  const point = new THREE.Vector3(hit.x, hit.y, hit.z);
  intersects.push({
    distance: raycaster.ray.origin.distanceTo(point),
    point,
    object: this
  });
}

export function Terrain() {
  const {
    isPlacingBuilding, isPlacingRoute, buildingTypeToPlace, addBuilding, pickRoutePoint,
    showGeoMap, locations, roads
  } = useCityStore(useShallow(s => ({
    isPlacingBuilding: s.isPlacingBuilding, isPlacingRoute: s.isPlacingRoute,
    buildingTypeToPlace: s.buildingTypeToPlace, addBuilding: s.addBuilding,
    pickRoutePoint: s.pickRoutePoint, showGeoMap: s.showGeoMap, locations: s.locations, roads: s.roads
  })));
  const [ghost, setGhost] = useState<Site | null>(null);
  const placingRef = useRef(false);

  /** The street whose footways or carriageway cover this point, if any. */
  const streetAt = useCallback((x: number, z: number) => roads.find(r =>
    nearestOnStreet(r.path, x, z).distance <= corridorSection(r.type).edge)?.id ?? null, [roads]);

  const epoch = useCityStore(s => s.groundEpoch);
  const ground = useMemo(() => groundGeometry(epoch), [epoch]);

  // Shared table rather than a local copy — this component used to carry its
  // own duplicate of the footprint sizes, which drifted from the real ones.
  const dims = useMemo(() => {
    const d = getBuildingDimensions(buildingTypeToPlace ?? 'Building');
    return { w: ghost?.width ?? d.width, h: d.height, d: ghost?.depth ?? d.depth };
  }, [buildingTypeToPlace, ghost]);

  // The same city the plots are drawn for: they are worked out for one at a time.
  const visible = useVisibleCity();
  const plots = usePlots(visible.locations, visible.roads);
  /** On the empty plot under the pointer, or else on the grid. */
  const siteAt = useCallback((x: number, z: number): Site => {
    const type = buildingTypeToPlace ?? 'Building';
    const onPlot = siteFor(plots, x, z, type);
    return onPlot.position[0] === x && onPlot.position[2] === z ? siteFor([], snap(x), snap(z), type) : onPlot;
  }, [plots, buildingTypeToPlace]);

  const streetLand = useMemo(() => streetKeepOuts(roads), [roads]);

  const unseen = useMemo<Placed[]>(() => {
    if (!isPlacingBuilding) return [];
    const seen = new Set(visible.locations);
    return locations.filter(l => !seen.has(l)).map(l => {
      const { width, height, depth, angle } = getEffectiveDimensions(l);
      const [x, , z] = l.position;
      return { matrix: place([x, groundLevelFor(l) + height / 2, z], angle, [width, height, depth]) };
    });
  }, [isPlacingBuilding, locations, visible]);

  /** Does the ghost currently sit clear of every building and street? */
  const ghostIsValid = useMemo(() => {
    if (!ghost || !buildingTypeToPlace) return true;
    return isPlacementClear(ghost.position, buildingTypeToPlace, locations, streetLand, ghost);
  }, [ghost, buildingTypeToPlace, locations, streetLand]);

  const placeAt = useCallback(async (x: number, z: number) => {
    if (placingRef.current) return;
    const site = siteAt(x, z);
    // An occupied spot does nothing; the ghost has already shown it as invalid,
    // so silently ignoring is less jarring than an error.
    if (buildingTypeToPlace && !isPlacementClear(site.position, buildingTypeToPlace, locations, streetLand, site)) return;

    placingRef.current = true;
    setGhost(null);
    try {
      await addBuilding(site.position, `New ${buildingTypeToPlace ?? 'Building'}`, site);
    } finally {
      placingRef.current = false;
    }
  }, [buildingTypeToPlace, addBuilding, locations, streetLand, siteAt]);

  useKeyboardCursor(isPlacingBuilding, (x, z) => setGhost(siteAt(x, z)), (x, z) => { void placeAt(x, z); });

  const handleTerrainClick = useCallback(
    async (event: ThreeEvent<MouseEvent>) => {
      if (isPlacingRoute) {
        // A drag to pan ends in a click too; only a still one picks a point.
        if (event.delta > 4) return;
        event.stopPropagation();
        await pickRoutePoint(snapToStreets(event.point.x, event.point.z, roads));
        return;
      }
      if (!isPlacingBuilding) {
        if (event.delta > 4) return;
        const { selectedRoad, isSplittingRoad, splitRoad, setSelectedRoad } = useCityStore.getState();
        if (isSplittingRoad && selectedRoad) splitRoad(selectedRoad, [event.point.x, event.point.z]);
        else setSelectedRoad(streetAt(event.point.x, event.point.z));
        return;
      }
      event.stopPropagation();
      // `point` comes from the analytic raycast above, so it is already on the
      // visible ground rather than on a flat plane through it.
      await placeAt(event.point.x, event.point.z);
    },
    [isPlacingBuilding, isPlacingRoute, pickRoutePoint, roads, placeAt, streetAt]
  );

  const handlePointerMove = useCallback(
    (event: ThreeEvent<PointerEvent>) => {
      if (!isPlacingBuilding) {
        // Only when nothing stands in front: that has a cursor of its own.
        if (!isPlacingRoute && event.buttons === 0 && event.intersections[0]?.object === event.eventObject) {
          document.body.style.cursor = streetAt(event.point.x, event.point.z) ? 'pointer' : 'auto';
        }
        if (ghost) setGhost(null);
        return;
      }
      setGhost(siteAt(event.point.x, event.point.z));
    },
    [isPlacingBuilding, isPlacingRoute, ghost, siteAt, streetAt]
  );

  return (
    <group>
      {/* Ground. Also the placement target: it's the only thing under the
          cursor across most of the map, so clicks land here. */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0, 0]}
        geometry={ground}
        raycast={raycastGround}
        onClick={handleTerrainClick}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setGhost(null)}
        receiveShadow
      >
        {showGeoMap ? (
          <meshBasicMaterial visible={false} />
        ) : (
          <meshStandardMaterial vertexColors roughness={0.9} metalness={0} {...surface('ground')} />
        )}
      </mesh>

      {/* Buildings of sectors that are switched off still have their ground. */}
      {isPlacingBuilding && unseen.length > 0 && (
        <Instances geometry={BOX} placed={unseen}>
          <meshBasicMaterial color="#94a3b8" transparent opacity={0.25} depthWrite={false} />
        </Instances>
      )}

      {/* Placement ghost. Red means the footprint would overlap a neighbour, so
          the click will be ignored. */}
      {isPlacingBuilding && ghost && (
        <group position={[
          ghost.position[0],
          groundLevelFor({ position: ghost.position, design: { width: dims.w, depth: dims.d, angle: ghost.angle } }),
          ghost.position[2]
        ]} rotation={[0, ((ghost.angle ?? 0) * Math.PI) / 180, 0]}>
          <mesh position={[0, dims.h / 2, 0]} geometry={BOX} scale={[dims.w, dims.h, dims.d]}>
            <meshStandardMaterial
              color={ghostIsValid ? '#38bdf8' : '#f87171'}
              transparent
              opacity={0.35}
              emissive={ghostIsValid ? '#38bdf8' : '#ef4444'}
              emissiveIntensity={0.4}
              depthWrite={false}
            />
          </mesh>
          {/* Footprint outline on the ground */}
          <lineSegments position={[0, 0.15, 0]} geometry={OUTLINE} scale={[dims.w, 0.1, dims.d]}>
            <lineBasicMaterial color={ghostIsValid ? '#7dd3fc' : '#fca5a5'} />
          </lineSegments>

          {/* Required clearance ring, so it's obvious why a spot is refused. */}
          {!ghostIsValid && (
            <mesh position={[0, 0.2, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <ringGeometry
                args={[
                  Math.max(dims.w, dims.d) / 2 + MIN_BUILDING_GAP - 1,
                  Math.max(dims.w, dims.d) / 2 + MIN_BUILDING_GAP,
                  40
                ]}
              />
              <meshBasicMaterial color="#ef4444" transparent opacity={0.7} side={THREE.DoubleSide} />
            </mesh>
          )}
        </group>
      )}
    </group>
  );
}
