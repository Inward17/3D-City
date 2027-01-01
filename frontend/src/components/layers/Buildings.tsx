import { GROUND_LAYER, groundLayer } from '../../utils/groundLayers';
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useCityStore } from '../../store/cityStore';
import { groundLevelFor } from '../../utils/terrain';
import { createTerrainDisc, parkOuterRadius, PARK_PATH_WIDTH } from '../../utils/roadGeometry';
import { Location, Road } from '../../types/city';
import { InstancedFacades } from '../optimized/InstancedFacades';
import { Instances } from '../optimized/Batched';
import { place, Placed } from '../../utils/place';
import { surface } from '../../render/surface';
import { wallColour } from '../../utils/facade';
import { getEffectiveDimensions } from '../../utils/buildingDimensions';
import * as THREE from 'three';

interface BuildingsLayerProps {
  locations: Location[];
  roads: Road[];
}

const BOX = new THREE.BoxGeometry(1, 1, 1);
/** A cone with four sides, turned to square up with the footprint, is a hipped roof. */
const HIP = new THREE.ConeGeometry(1, 1, 4).rotateY(Math.PI / 4);

/** Part of a building's walls, and whose they are. */
interface Wall extends Placed { location: Location }

/** How high the plinth lifts a building off its platform. */
const PLINTH = 0.8;

/**
 * Plinths, walls and roofs for the whole city, a draw call apiece.
 *
 * The walls are also what is clicked: each instance knows its building.
 */
function Buildings({ buildings }: { buildings: Location[] }) {
  const selectedId = useCityStore(s => s.selectedLocation?.id);
  const groundEpoch = useCityStore(s => s.groundEpoch);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const { plinths, walls, hips } = useMemo(() => {
    const plinths: Placed[] = [];
    const walls: Wall[] = [];
    const hips: Placed[] = [];

    for (const location of buildings) {
      const { width, height, depth, angle } = getEffectiveDimensions(location);
      const [x, , z] = location.position;
      const ground = groundLevelFor(location);
      const top = ground + PLINTH + height;
      const colour = wallColour(location);
      const wall = (y: number, sx: number, sy: number, sz: number) => {
        walls.push({ matrix: place([x, y, z], angle, [sx, sy, sz]), colour, location });
      };

      // Slightly wider than the walls, so the building is seated in the grass.
      plinths.push({ matrix: place([x, ground + PLINTH / 2, z], angle, [width + 2.5, PLINTH, depth + 2.5]) });
      wall(ground + PLINTH + height / 2, width, height, depth);

      const roof = location.design?.roof;
      if (roof === 'pitched') {
        const spread = Math.max(width, depth) * 0.72;
        hips.push({ matrix: place([x, top + width * 0.22, z], angle, [spread, width * 0.45, spread]) });
      } else if (roof === 'stepped') {
        // Two setbacks, the classic tiered silhouette.
        wall(top + 1.6, width * 0.78, 3.2, depth * 0.78);
        wall(top + 4.4, width * 0.5, 3, depth * 0.5);
      }
    }
    return { plinths, walls, hips };
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch versions the module-level ground groundLevelFor reads. */
  }, [buildings, groundEpoch]);

  const ownerOf = (wall: Placed | undefined) => (wall as Wall | undefined)?.location;
  const lit = buildings.filter(l => l.id === selectedId || l.id === hoveredId);

  return (
    <>
      <Instances geometry={BOX} placed={plinths} castShadow receiveShadow>
        <meshStandardMaterial color="#8f8c86" roughness={0.9} {...surface('concrete')} />
      </Instances>

      <Instances
        geometry={BOX} placed={walls} castShadow receiveShadow
        onClick={(event, wall) => {
          const { isPlacingBuilding, isPlacingRoute, setSelectedLocation } = useCityStore.getState();
          // While placing a building, clicks belong to the ground plane.
          if (isPlacingBuilding) return;
          event.stopPropagation();
          // Turning the view ends in a click too.
          if (event.delta > 4) return;
          // A street cannot start or end in a building, nor on the ground behind it.
          if (isPlacingRoute) return;
          setSelectedLocation(ownerOf(wall) ?? null);
        }}
        onPointerOver={(event, wall) => {
          const { isPlacingBuilding, isPlacingRoute } = useCityStore.getState();
          if (isPlacingBuilding) return;
          event.stopPropagation();
          setHoveredId(ownerOf(wall)?.id ?? null);
          document.body.style.cursor = isPlacingRoute ? 'crosshair' : 'pointer';
        }}
        onPointerOut={() => {
          setHoveredId(null);
          document.body.style.cursor = 'auto';
        }}
      >
        <meshStandardMaterial roughness={0.85} {...surface('plaster')} />
      </Instances>

      <Instances geometry={HIP} placed={hips} castShadow>
        <meshStandardMaterial color="#8a4f3a" roughness={0.9} {...surface('roof')} />
      </Instances>

      {lit.map(location => <Highlight key={location.id} location={location} selected={location.id === selectedId} />)}
    </>
  );
}

/** Light added over one building's walls, and a ring round it once selected. */
function Highlight({ location, selected }: { location: Location; selected: boolean }) {
  const { width, height, depth, angle } = getEffectiveDimensions(location);
  return (
    <group position={[location.position[0], groundLevelFor(location), location.position[2]]} rotation={[0, angle, 0]}>
      <mesh geometry={BOX} position={[0, height / 2 + PLINTH, 0]} scale={[width, height, depth]} raycast={() => null}>
        <meshBasicMaterial
          color={selected ? '#38bdf8' : '#7dd3fc'} opacity={selected ? 0.55 : 0.25}
          transparent blending={THREE.AdditiveBlending} depthWrite={false} fog={false}
          polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-2}
        />
      </mesh>
      {selected && (
        <mesh position={[0, 0.9, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
          <ringGeometry args={[width * 0.85, width * 0.98, 48]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.75} side={THREE.DoubleSide} />
        </mesh>
      )}
    </group>
  );
}

function Park({ location, outer }: { location: Location; outer: number }) {
  const { selectedLocation, setSelectedLocation, isPlacingBuilding } = useCityStore(useShallow(s => ({
    selectedLocation: s.selectedLocation, setSelectedLocation: s.setSelectedLocation,
    isPlacingBuilding: s.isPlacingBuilding
  })));
  const isSelected = selectedLocation?.id === location.id;

  const level = groundLevelFor(location);

  /*
    A park is open ground, so it follows the terrain rather than standing on a
    levelled platform the way a building does. Drawn as flat circles it missed
    the real surface by over a metre at the rim.
  */
  const { lawn, path } = useMemo(() => ({
    lawn: createTerrainDisc(location.position[0], location.position[2], 0, outer - PARK_PATH_WIDTH, level),
    path: createTerrainDisc(location.position[0], location.position[2], outer - PARK_PATH_WIDTH, outer, level)
  }), [location.position, level, outer]);

  useEffect(() => () => { lawn.dispose(); path.dispose(); }, [lawn, path]);

  return (
    <group position={[location.position[0], level, location.position[2]]}>
      {/*
        Below the carriageway, not above it. Roads run onto every lawn to reach
        their building, and at +12 cm the lawn lay 4 cm above the tarmac's +8,
        so the last thirty metres of every road vanished under grass up close
        and flickered with it from further out. The layer order decides ties.
      */}
      <mesh
        geometry={lawn}
        position={[0, 0.02, 0]}
        receiveShadow
        onClick={(e) => {
          if (isPlacingBuilding) return;
          e.stopPropagation();
          setSelectedLocation(location);
        }}
      >
        <meshStandardMaterial
          color={isSelected ? '#4ade80' : '#3f8f52'}
          roughness={0.95}
          emissive="#22c55e"
          emissiveIntensity={isSelected ? 0.3 : 0}
          {...groundLayer(GROUND_LAYER.lawn)}
        />
      </mesh>
      {/* Path ring around the lawn */}
      <mesh geometry={path} position={[0, 0.035, 0]}>
        <meshStandardMaterial color="#8b7a5e" roughness={1} side={THREE.DoubleSide} {...groundLayer(GROUND_LAYER.lawnPath)} />
      </mesh>
    </group>
  );
}

export function BuildingsLayer({ locations, roads }: BuildingsLayerProps) {
  const buildings = useMemo(() => locations.filter(loc => loc.type !== 'Park'), [locations]);
  const parks = useMemo(() => locations.filter(loc => loc.type === 'Park'), [locations]);

  return (
    <>
      <Buildings buildings={buildings} />

      {/* Windows, cornices, balconies, rooftop plant */}
      <InstancedFacades roads={roads} locations={locations} />

      {parks.map(location => (
        <Park key={location.id} location={location} outer={parkOuterRadius(location, parks)} />
      ))}

    </>
  );
}
