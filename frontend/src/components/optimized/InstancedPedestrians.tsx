import { useRef, useMemo, useEffect, useLayoutEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { Location, Road } from '../../types/city';
import { useCityStore } from '../../store/cityStore';
import { useRoadNetwork } from '../../hooks/useRoadNetwork';
import { useSpot } from '../../hooks/useSpot';
import { footwaysFor, walkAlong, paceFor, Footway } from '../../utils/footpath';
import { hashUnit } from '../../utils/buildingDimensions';
import { personGeometry, STRIDE } from '../../utils/personGeometry';
import { personDepthMaterial, personMaterial } from '../../render/personMaterial';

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
  /** Fixed for this person: their build, skin, hair and what they carry. */
  seed: number;
}

export function InstancedPedestrians({
  locations,
  roads
}: {
  locations: Location[];
  roads: Road[];
}) {
  // Who is out goes by the hour, so a running clock changes nothing in between.
  const hour = useCityStore(s => Math.floor(s.timeOfDay));
  const trafficRate = useCityStore(s => s.trafficRate);
  const network = useRoadNetwork(locations, roads);
  const spot = useSpot(300);
  // Footways sit on the finished ground, so they move when it is excavated.
  const groundEpoch = useCityStore(s => s.groundEpoch);

  const meshRef = useRef<THREE.InstancedMesh>(null);
  const { geometry, material, depth, walk } = useMemo(() => {
    const geometry = personGeometry();
    const walk = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PEOPLE * 3), 3);
    walk.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aWalk', walk);
    return { geometry, material: personMaterial(), depth: personDepthMaterial(), walk };
  }, []);
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
    depth.dispose();
  }, [geometry, material, depth]);

  const tempMatrix = useMemo(() => new THREE.Matrix4(), []);
  const tempPosition = useMemo(() => new THREE.Vector3(), []);
  const tempQuaternion = useMemo(() => new THREE.Quaternion(), []);
  const tempScale = useMemo(() => new THREE.Vector3(1, 1, 1), []);
  const upVector = useMemo(() => new THREE.Vector3(0, 1, 0), []);

  const footways = useMemo<Footway[]>(
    () => footwaysFor(network, locations, hour, trafficRate),
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch is not read here: it is the version of the module-level
     terrain that `elevationAt` samples, which the linter cannot see. Without
     it this memo never notices the ground being excavated underneath it. */
    [network, locations, hour, trafficRate, groundEpoch]
  );

  /*
    People, spread along the footways they belong to.

    Seeded deterministically from an index rather than at random, so the crowd
    does not reshuffle every time the hour changes — only its size does.
  */
  const last = useRef({ network, people: new Map<string, Walker>() });
  const walkers = useMemo<Walker[]>(() => {
    const out: Walker[] = [];
    // Whoever is still out carries on from where they are.
    const before = last.current.network === network ? last.current.people : new Map<string, Walker>();
    const people = new Map<string, Walker>();

    // On a big site the nearest streets have the people; see useSpot.
    const order = footways.map((_, f) => f);
    if (spot) {
      const away = footways.map(({ line }) => Math.min(...line.map(p => Math.hypot(p.x - spot[0], p.z - spot[1]))));
      order.sort((a, b) => away[a] - away[b]);
    }

    for (const f of order) {
      if (out.length >= MAX_PEOPLE) break;
      const footway = footways[f];
      for (let i = 0; i < footway.walkers && out.length < MAX_PEOPLE; i++) {
        const id = `${f}:${i}`;
        const unit = hashUnit(id);
        const walker = before.get(id) ?? {
          footway: f,
          // Spread along the length, not bunched at the start.
          distance: (i / Math.max(1, footway.walkers)) * footway.length,
          // Half walk each way, as on any real pavement.
          pace: paceFor(unit) * (i % 2 === 0 ? 1 : -1),
          seed: hashUnit(`person ${f}:${i}`),
          colour: new THREE.Color(COAT_COLOURS[Math.floor(unit * COAT_COLOURS.length)])
        };
        people.set(id, walker);
        out.push(walker);
      }
    }

    last.current = { network, people };
    return out;
  }, [network, footways, spot]);

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    walkers.forEach((walker, i) => mesh.setColorAt(i, walker.colour));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [walkers]);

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
      const { seed } = walker;
      // From 1.56 m to 1.82 m, and some broader than others.
      const height = 0.9 + seed * 0.15;
      const build = height * (0.94 + ((seed * 11.3) % 1) * 0.16);
      tempScale.set(build, height, build);
      tempMatrix.compose(position, tempQuaternion, tempScale);
      // The feet turn over exactly as fast as the ground goes by.
      const travelled = walker.pace >= 0 ? walker.distance : -walker.distance;
      walk.setXYZ(i, (((travelled / (STRIDE * height)) + seed) % 1) * Math.PI * 2, seed, 1);
      meshRef.current.setMatrixAt(i, tempMatrix);
    }

    meshRef.current.count = walkers.length;
    meshRef.current.instanceMatrix.needsUpdate = true;
    walk.needsUpdate = true;
  });

  if (walkers.length === 0) return null;

  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, material, MAX_PEOPLE]}
      customDepthMaterial={depth}
      castShadow
      receiveShadow
      frustumCulled={false}
    />
  );
}
