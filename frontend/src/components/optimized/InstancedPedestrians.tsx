import { useRef, useMemo, useEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { Location, Road } from '../../types/city';
import { useCityStore } from '../../store/cityStore';
import { useRoadNetwork } from '../../hooks/useRoadNetwork';
import { footwaysFor, walkAlong, paceFor, Footway } from '../../utils/footpath';
import { hashUnit } from '../../utils/buildingDimensions';

/**
 * People on the footways.
 *
 * Every trip in the model was a vehicle trip. Most journeys in a dense city
 * are made on foot, and a street with nobody walking on it reads as a road
 * corridor rather than a street — which is exactly the wrong impression for a
 * tool whose job is arguing about places people will use.
 *
 * They walk rather than mill about: a person on a pavement is going somewhere,
 * and random drift is more obviously wrong than plain steady movement.
 */

/** Ceiling on people drawn at once, so a dense hour cannot stall the frame. */
const MAX_PEOPLE = 900;

const BODY_HEIGHT = 1.1;
const HEAD_RADIUS = 0.12;

/** Muted clothing; saturated colours read as toys beside the buildings. */
const COAT_COLOURS = [
  '#3f4c63', '#6b4f3f', '#4a5a4a', '#7a4550',
  '#2f3b48', '#8a7a5c', '#55506b', '#3d5a63'
];

interface Walker {
  footway: number;
  /** Distance along the footway, metres. */
  distance: number;
  pace: number;
  colour: THREE.Color;
}

/**
 * A person: a tapered body and a head.
 *
 * Two meshes rather than a capsule because at this scale the head is the part
 * that reads as a person at all — a plain capsule at 40 m looks like a bollard.
 */
function createPersonGeometry(): THREE.BufferGeometry {
  const body = new THREE.CylinderGeometry(0.17, 0.22, BODY_HEIGHT, 6);
  body.translate(0, BODY_HEIGHT / 2, 0);

  const head = new THREE.SphereGeometry(HEAD_RADIUS, 6, 5);
  head.translate(0, BODY_HEIGHT + HEAD_RADIUS * 0.9, 0);

  // Merged by hand: two small buffers, and pulling in BufferGeometryUtils for
  // this alone is not worth the import.
  const combined = new THREE.BufferGeometry();
  const bodyPos = body.attributes.position.array as Float32Array;
  const headPos = head.attributes.position.array as Float32Array;
  const bodyIndex = Array.from(body.index!.array);
  const headIndex = Array.from(head.index!.array);

  const positions = new Float32Array(bodyPos.length + headPos.length);
  positions.set(bodyPos, 0);
  positions.set(headPos, bodyPos.length);

  const offset = bodyPos.length / 3;
  const indices = [...bodyIndex, ...headIndex.map(i => i + offset)];

  combined.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  combined.setIndex(indices);
  combined.computeVertexNormals();

  body.dispose();
  head.dispose();
  return combined;
}

export function InstancedPedestrians({
  locations,
  roads
}: {
  locations: Location[];
  roads: Road[];
}) {
  const timeOfDay = useCityStore(s => s.timeOfDay);
  const trafficRate = useCityStore(s => s.trafficRate);
  const network = useRoadNetwork(locations, roads);
  // Footways sit on the finished ground, so they move when it is excavated.
  const groundEpoch = useCityStore(s => s.groundEpoch);

  const meshRef = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(() => createPersonGeometry(), []);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const tempMatrix = useMemo(() => new THREE.Matrix4(), []);
  const tempPosition = useMemo(() => new THREE.Vector3(), []);
  const tempQuaternion = useMemo(() => new THREE.Quaternion(), []);
  const tempScale = useMemo(() => new THREE.Vector3(1, 1, 1), []);
  const upVector = useMemo(() => new THREE.Vector3(0, 1, 0), []);

  const footways = useMemo<Footway[]>(
    () => footwaysFor(network.roads, locations, timeOfDay, trafficRate),
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch is not read here: it is the version of the module-level
     terrain that `elevationAt` samples, which the linter cannot see. Without
     it this memo never notices the ground being excavated underneath it. */
    [network, locations, timeOfDay, trafficRate, groundEpoch]
  );

  /*
    People, spread along the footways they belong to.

    Seeded deterministically from an index rather than at random, so the crowd
    does not reshuffle every time the hour changes — only its size does.
  */
  const walkers = useMemo<Walker[]>(() => {
    const out: Walker[] = [];

    for (let f = 0; f < footways.length && out.length < MAX_PEOPLE; f++) {
      const footway = footways[f];
      for (let i = 0; i < footway.walkers && out.length < MAX_PEOPLE; i++) {
        const unit = hashUnit(`${f}:${i}`);
        out.push({
          footway: f,
          // Spread along the length, not bunched at the start.
          distance: (i / Math.max(1, footway.walkers)) * footway.length,
          // Half walk each way, as on any real pavement.
          pace: paceFor(unit) * (i % 2 === 0 ? 1 : -1),
          colour: new THREE.Color(COAT_COLOURS[Math.floor(unit * COAT_COLOURS.length)])
        });
      }
    }

    return out;
  }, [footways]);

  useFrame((_state, delta) => {
    if (!meshRef.current || walkers.length === 0) return;

    // A stalled tab would otherwise teleport everyone down the street at once.
    const step = Math.min(delta, 0.1);

    for (let i = 0; i < walkers.length; i++) {
      const walker = walkers[i];
      const footway = footways[walker.footway];
      if (!footway) continue;

      walker.distance += walker.pace * step;

      const { position, heading } = walkAlong(footway, walker.distance, tempPosition);

      tempQuaternion.setFromAxisAngle(
        upVector,
        // Facing the way they are going; the ones walking back face the other.
        walker.pace >= 0 ? heading : heading + Math.PI
      );
      tempMatrix.compose(position, tempQuaternion, tempScale);
      meshRef.current.setMatrixAt(i, tempMatrix);
      meshRef.current.setColorAt(i, walker.colour);
    }

    meshRef.current.count = walkers.length;
    meshRef.current.instanceMatrix.needsUpdate = true;
    if (meshRef.current.instanceColor) meshRef.current.instanceColor.needsUpdate = true;
  });

  if (walkers.length === 0) return null;

  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, undefined, MAX_PEOPLE]}
      castShadow
      frustumCulled={false}
    >
      {/* Coat colours are per instance. `vertexColors` asks for a per-vertex
          attribute this geometry has never had, which reads as black. */}
      <meshStandardMaterial roughness={0.85} metalness={0} />
    </instancedMesh>
  );
}
