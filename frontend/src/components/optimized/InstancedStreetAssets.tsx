import { useRef, useMemo, useEffect } from 'react';
import { useCityStore } from '../../store/cityStore';
import { useSun } from '../../hooks/useSun';
import { Location, Road } from '../../types/city';
import { STREET_LAMP, BENCH } from '../../utils/scale';
import * as THREE from 'three';
import { surface } from '../../render/surface';
import { placeOnGround, waterDepthAt } from '../../utils/terrain';
import { Plants } from './Plants';
import { LampLight } from './LampLight';
import { Plant } from '../../render/foliage';
import {sampleAlongPath} from '../../utils/roadGeometry';
import { levelAt, corridorSection } from '../../utils/corridor';
import { distanceToNearestBuilding } from '../../utils/buildingCollision';
import { RoadNetwork } from '../../utils/roadNetwork';
import { roundaboutRadii } from '../../utils/roadCrossings';
import { onGround } from '../../utils/onGround';
import { useRoadNetwork } from '../../hooks/useRoadNetwork';
import { Grid } from '../../utils/grid';
import { tilesOf } from '../../utils/tiles';
import { Within } from './Tiles';

interface InstancedStreetAssetsProps {
  locations: Location[];
  roads: Road[];
}

type AssetType = 'streetLamps' | 'trees' | 'benches';

/*
  Street furniture, sized from scale.ts.

  These were previously invented by eye and were wildly out of proportion: a
  30 m street lamp (three storeys, topped with a 3 m glowing ball), and a 12 m
  bench with a 5 m backrest — longer than the bus driving past it. The render
  block also hard-coded its own copies of those dimensions inline, so the
  config above it was dead weight; there is now one source per asset.

  Spacing and kerb offsets are derived from the carriageway width plus pavement
  rather than arbitrary 25-40 m gaps that dropped lamps into neighbouring plots.
*/
const ASSETS: Record<AssetType, {
  spacing: number;
  /**
   * How far beyond the kerb the item stands, as a fraction of the pavement.
   *
   * Was a fixed distance worked out from the *secondary* carriageway, applied
   * to every road — so on a main road, which is half again as wide, the lamps
   * and benches stood in the running lane.
   */
  kerbFactor: number;
  /** Height of the primary mesh's centre above ground. */
  primaryY: number;
  /** Height of the secondary mesh's centre, when the asset has one. */
  secondaryY?: number;
}> = {
  streetLamps: {
    spacing: 30,
    kerbFactor: 0.5,
    primaryY: STREET_LAMP.height / 2,
    secondaryY: STREET_LAMP.height + STREET_LAMP.lanternRadius * 0.5
  },
  trees: {
    spacing: 18,
    kerbFactor: 1.4,
    primaryY: 0
  },
  benches: {
    spacing: 45,
    kerbFactor: 0.6,
    primaryY: BENCH.seatHeight
  }
};

/** How far off a lamp post is thinner than a pixel, metres. */
const FURNITURE_SEEN = 700;

/** Deterministic 0..1 per instance, so furniture doesn't reshuffle on rerender. */
function jitter(i: number, salt: number): number {
  const n = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return n - Math.floor(n);
}

/**
 * Place furniture along the roads, on the pavement.
 *
 * Taken from the street's own line, so the kerb offset turns with it round a
 * bend, and kept out of its junctions: there the footway turns the corner, and
 * a lamp every thirty metres would stand on the other street's tarmac.
 */
function generateAssetPositions(
  network: RoadNetwork,
  locations: Location[],
  spacing: number,
  kerbFactor: number
) {
  const positions: THREE.Vector3[] = [];
  const rotations: number[] = [];

  const junctions = new Grid<{ x: number; z: number; clear: number }>(60);
  for (const c of network.crossings) {
    // The ring's outer edge, or the corners' reach past the carriageways.
    const clear = c.style === 'roundabout' ? roundaboutRadii(c).outer + 3 : c.junctionWidth;
    const { x, y: z } = c.point;
    junctions.add({ x, z, clear }, x - clear, z - clear, x + clear, z + clear);
  }

  for (const entry of network.roads) {
    // Measured from this road's own kerb, not from a one-size-fits-all figure.
    const offset =
      corridorSection(entry.road.type).kerb +
      corridorSection(entry.road.type).footwayWidth * kerbFactor;

    for (const { point, tangent } of sampleAlongPath(entry.path, spacing)) {
      // Right-hand normal in plan; the two sides are the two pavements.
      const perpendicular = new THREE.Vector2(-tangent.y, tangent.x);

      for (const side of [1, -1]) {
        const x = point.x + perpendicular.x * offset * side;
        const z = point.z + perpendicular.y * offset * side;

        /*
          Keep out of the buildings. Measured against real footprints rather
          than the old flat 18 m radius, which was smaller than the half-
          diagonal of anything above about 25 m across — so furniture stood
          inside the larger buildings.
        */
        if (distanceToNearestBuilding(x, z, locations, corridorSection(entry.road.type).footwayWidth) < Infinity) continue;
        if (junctions.around(x, z, 0).some(j => Math.hypot(j.x - x, j.z - z) < j.clear)) continue;
        // Trees grow beside the footway, and over a river there is no beside.
        if (kerbFactor > 1 && waterDepthAt(x, z) > 0) continue;

        positions.push(new THREE.Vector3(x, levelAt(point, x, z), z));
        rotations.push(Math.atan2(tangent.x, tangent.y) + (side > 0 ? 0 : Math.PI));
      }
    }
  }

  return { positions, rotations };
}

function InstancedAsset({
  type,
  positions,
  rotations
}: {
  type: AssetType;
  positions: THREE.Vector3[];
  rotations: number[];
}) {
  const mainMeshRef = useRef<THREE.InstancedMesh>(null);
  const secondaryMeshRef = useRef<THREE.InstancedMesh>(null);
  const { lampsOn: isNight } = useSun();
  const spec = ASSETS[type];
  const hasSecondary = spec.secondaryY !== undefined;

  useEffect(() => {
    if (!mainMeshRef.current) return;

    const tempMatrix = new THREE.Matrix4();
    const tempPosition = new THREE.Vector3();
    const tempQuaternion = new THREE.Quaternion();
    const tempScale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    positions.forEach((position, i) => {
      // Geometry is centred on its own origin, so the height offset comes from
      // the spec rather than the old hard-coded +6 / +12 / +32 magic numbers —
      // measured up from the ground the item stands on.
      placeOnGround(position, spec.primaryY, tempPosition);
      tempQuaternion.setFromAxisAngle(up, rotations[i]);
      tempScale.setScalar(0.92 + jitter(i, 1) * 0.16);

      tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
      mainMeshRef.current!.setMatrixAt(i, tempMatrix);
    });

    mainMeshRef.current.instanceMatrix.needsUpdate = true;
    mainMeshRef.current.count = positions.length;
    mainMeshRef.current.computeBoundingSphere();

    if (secondaryMeshRef.current && spec.secondaryY !== undefined) {
      positions.forEach((position, i) => {
        placeOnGround(position, spec.secondaryY!, tempPosition);
        tempQuaternion.setFromAxisAngle(up, rotations[i]);
        tempScale.setScalar(1);

        tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
        secondaryMeshRef.current!.setMatrixAt(i, tempMatrix);
      });

      secondaryMeshRef.current.instanceMatrix.needsUpdate = true;
      secondaryMeshRef.current.count = positions.length;
      secondaryMeshRef.current.computeBoundingSphere();
    }
  }, [positions, rotations, type, spec]);

  if (positions.length === 0) return null;

  const primaryMaterial =
    type === 'streetLamps' ? { color: '#4b5058', metalness: 0.7, roughness: 0.35 }
      : { color: '#7a5a3a', metalness: 0.05, roughness: 0.85 };

  return (
    <group name={`street-${type}`}>
      <instancedMesh
        ref={mainMeshRef}
        args={[undefined, undefined, Math.max(positions.length, 1)]}
        castShadow
        receiveShadow
      >
        {type === 'streetLamps' ? (
          <cylinderGeometry args={[STREET_LAMP.radius * 0.8, STREET_LAMP.radius, STREET_LAMP.height, 8]} />
        ) : (
          <boxGeometry args={[BENCH.length, 0.08, BENCH.depth]} />
        )}
        <meshStandardMaterial {...primaryMaterial} {...surface(type === 'streetLamps' ? 'steel' : 'bark')} />
      </instancedMesh>

      {hasSecondary && (
        <instancedMesh
          ref={secondaryMeshRef}
          args={[undefined, undefined, Math.max(positions.length, 1)]}
          castShadow
        >
          <sphereGeometry args={[STREET_LAMP.lanternRadius, 10, 8]} />
          <meshStandardMaterial
            color={isNight ? '#ffe9b0' : '#e8e8e8'}
            emissive={isNight ? '#ffcf6e' : '#000000'}
            emissiveIntensity={isNight ? 9 : 0}
            roughness={0.4}
          />
        </instancedMesh>
      )}
    </group>
  );
}

export function InstancedStreetAssets({ locations: buildings, roads }: InstancedStreetAssetsProps) {
  const locations = onGround(buildings);
  // Same routed network the carriageways are drawn from, so the pavement
  // furniture follows exactly the road the user can see.
  const network = useRoadNetwork(locations, roads);

  /*
    Rebuilt when the ground changes, not only when the layout does.

    Everything here stands on `elevationAt`, which reports the *finished*
    ground — natural terrain plus any road earthworks. Regrading a road digs a
    cutting after the network has already been rebuilt, so a memo keyed only on
    the layout keeps positions measured against ground that no longer exists,
    and its contents end up buried or floating.
  */
  const groundEpoch = useCityStore(s => s.groundEpoch);

  const assetData = useMemo(() => {
    const out = {} as Record<AssetType, { positions: THREE.Vector3[]; rotations: number[] }>;
    (Object.keys(ASSETS) as AssetType[]).forEach(type => {
      out[type] = generateAssetPositions(
        network, locations, ASSETS[type].spacing, ASSETS[type].kerbFactor
      );
    });
    return out;
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch is not read here: it is the version of the module-level
     terrain that `elevationAt` samples, which the linter cannot see. Without
     it this memo never notices the ground being excavated underneath it. */
  }, [network, locations, groundEpoch]);

  const streetTrees = useMemo<Plant[]>(() => assetData.trees.positions.map((p, i) => ({
    x: p.x, y: p.y - 0.1, z: p.z,
    scale: 0.72 + jitter(i, 2) * 0.28, turn: jitter(i, 3) * Math.PI * 2, tint: jitter(i, 4)
  })), [assetData]);

  const { lampsOn } = useSun();

  const furniture = useMemo(() => (['streetLamps', 'benches'] as const).flatMap(type => {
    const { positions, rotations } = assetData[type];
    return tilesOf(positions.map((at, i) => ({ at, turn: rotations[i] })), ({ at }) => [at.x, at.z])
      .map(tile => ({ type, tile, positions: tile.items.map(t => t.at), rotations: tile.items.map(t => t.turn) }));
  }), [assetData]);

  return (
    <group name="instanced-street-assets">
      <Plants kind="broadleaf" plants={streetTrees} />
      {furniture.map(({ type, tile, positions, rotations }) => (
        <Within key={`${type}-${tile.key}`} tile={tile} reach={FURNITURE_SEEN}>
          {/* Keyed by how many there are: a mesh has room for as many as it was made with. */}
          <InstancedAsset key={positions.length} type={type} positions={positions} rotations={rotations} />
          {lampsOn && type === 'streetLamps' && <LampLight positions={positions} />}
        </Within>
      ))}
    </group>
  );
}
