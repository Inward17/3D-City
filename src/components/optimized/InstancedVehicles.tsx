import { useRef, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { useCityStore } from '../../store/cityStore';
import { Location, Road } from '../../types/city';
import * as THREE from 'three';
import { createCarGeometry, createBusGeometry, createTruckGeometry } from '../../utils/vehicleGeometries';
import { headingFromVector } from '../../utils/vehicleHeading';
import { computeTrafficDemand, MAX_VEHICLES } from '../../utils/trafficDemand';
import { CAR, BUS, TRUCK } from '../../utils/scale';
import {
  DEFAULT_DRIVER, DriverModel, FollowerState, advanceQueue
} from '../../utils/carFollowing';
import { isReleased } from '../../utils/signalController';
import { signalStopsAlong, nextRedStop, SignalStop } from '../../utils/signalStops';
import {
  tripsToDrivablePaths, sampleByFlow, nextTripFrom, DrivablePath, legAt
} from '../../utils/tripModel';
import { drivingSide } from '../../utils/drivingSide';
import { useRoadNetwork } from '../../hooks/useRoadNetwork';
import { useAssignment } from '../../hooks/useAssignment';

interface InstancedVehiclesProps {
  locations: Location[];
  roads: Road[];
}

// Vehicle configurations
interface VehicleConfig {
  /*
    The vehicle's real dimensions, named rather than a bare tuple.

    It was `geometry: number[]`, indexed by position, and the car-following
    model read index 2 for the length — which is the *width*. A bus was
    modelled as 2.55 m long instead of 12 m, so the traffic behind it parked
    inside it. An unnamed tuple is how that mistake is possible at all.
  */
  size: { length: number; height: number; width: number };
  colors: string[];
  count: number;
  /** Range of multipliers applied to the road's free-flow speed. */
  speedFactor: number[];
}

/*
  Colours are muted towards realistic paintwork; the previous set was pure
  #ff4444 / #44ff44 primaries which read as toys next to the muted buildings.
  `count` is retained only as a mix hint — the actual number on screen comes
  from computeTrafficDemand.

  `speedFactor` scales the road's free-flow speed: a bus or a truck is slower
  than the cars around it and accelerates worse. It replaces `speedRange`, which
  was in fractions-of-road per second — so the same "speed" meant 63 km/h on a
  350 m road and 18 km/h on a 100 m one, and every vehicle crossed every road in
  the same number of seconds regardless of how long it was.
*/
const VEHICLE_CONFIGS: Record<string, VehicleConfig> = {
  cars: {
    size: CAR,
    colors: ['#b8332f', '#2f4f7a', '#c9ccd1', '#31363b', '#7a8a99', '#3d6b4a'],
    count: 60,
    speedFactor: [0.85, 1.05]
  },
  buses: {
    size: BUS,
    colors: ['#2f6cb5', '#c8761f', '#5a8f3c'],
    count: 15,
    speedFactor: [0.6, 0.72]
  },
  trucks: {
    size: TRUCK,
    colors: ['#7a5230', '#57457f', '#4a6b35'],
    count: 25,
    speedFactor: [0.65, 0.8]
  }
};

// Vehicle data structure
interface VehicleData {
  pathIndex: number;
  /** Fraction of the current trip completed, 0..1. */
  /** Multiplier on the trip's free-flow speed, not a speed itself. */
  speedFactor: number;
  /**
   * Position and speed, owned by the car-following model.
   *
   * Held by reference and mutated in place by `advanceQueue`, so there is no
   * copying back and no way to pair a vehicle with another one's result.
   */
  state: FollowerState;
  color: string;
  active: boolean;
}

// Individual vehicle type component
function InstancedVehicleType({
  type,
  config,
  vehicleData,
  trafficPaths,
  side
}: {
  type: string;
  config: VehicleConfig;
  vehicleData: VehicleData[];
  trafficPaths: DrivablePath[];
  /** Which side of its own direction of travel a vehicle keeps to. */
  side: 1 | -1;
}) {
  const meshRef = useRef<THREE.InstancedMesh>(null);

  // Time of day is no longer applied to speed here: it now drives how many
  // vehicles exist (via computeTrafficDemand), and multiplying speed as well
  // double-counted the effect — rush hour made the few remaining cars sprint.

  const upVector = useMemo(() => new THREE.Vector3(0, 1, 0), []);
  const tempMatrix = useMemo(() => new THREE.Matrix4(), []);
  const tempPosition = useMemo(() => new THREE.Vector3(), []);
  const tempQuaternion = useMemo(() => new THREE.Quaternion(), []);
  const tempScale = useMemo(() => new THREE.Vector3(1, 1, 1), []);

  const geometry = useMemo(() => {
    if (type === 'cars') return createCarGeometry();
    if (type === 'buses') return createBusGeometry();
    if (type === 'trucks') return createTruckGeometry();
    const size = VEHICLE_CONFIGS[type]?.size ?? CAR;
    return new THREE.BoxGeometry(size.length, size.height, size.width);
  }, [type]);

  /*
    Drawing only. The whole fleet is stepped once, by the parent, before any of
    these run — see `stepFleet`. Each vehicle type used to step its own
    vehicles, which meant cars, buses and lorries kept three separate sets of
    queues and could not see one another at all: a bus and a car on the same
    street drove straight through each other.
  */
  useFrame(() => {
    if (!meshRef.current || trafficPaths.length === 0) return;

    let activeCount = 0;

    vehicleData.forEach((vehicle, i) => {
      if (!vehicle.active || !trafficPaths[vehicle.pathIndex]) return;
      const path = trafficPaths[vehicle.pathIndex];

      const progress = path.length > 0
        ? Math.min(1, Math.max(0, vehicle.state.position / path.length))
        : 1;

      // Geometry is modelled from the ground up, so the origin sits on the road
      // surface. The curve already carries the surface height — including the
      // ramp over any bridge — so the point's own y is used rather than a flat
      // constant, which would drive vehicles through the deck.
      tempPosition.copy(path.curve.getPointAt(progress));

      /*
        Heading. See headingFromVector for why this is atan2(-dz, dx) and not
        atan2(dx, dz) — the latter aligns +Z with travel and left every vehicle
        broadside to its direction of motion.
      */
      const tangent = path.curve.getTangentAt(progress);

      /*
        Over into its own lane.

        The curve is the road's centreline, and both directions run along it —
        so without this every vehicle drove down the middle and oncoming
        traffic passed through itself head-on. Half a carriageway to the side
        puts each direction on its own half, which is also what makes a queue
        on one approach read as a queue rather than as a column in the road.
      */
      const lane = legAt(path, vehicle.state.position);
      if (lane) {
        const shift = (lane.halfWidth / 2) * side;
        tempPosition.x += -tangent.z * shift;
        tempPosition.z += tangent.x * shift;
      }
      tempQuaternion.setFromAxisAngle(upVector, headingFromVector(tangent));

      tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
      meshRef.current!.setMatrixAt(activeCount, tempMatrix);

      const colorIndex = i % config.colors.length;
      meshRef.current!.setColorAt(activeCount, new THREE.Color(config.colors[colorIndex]));

      activeCount++;
    });

    if (meshRef.current) {
      meshRef.current.instanceMatrix.needsUpdate = true;
      if (meshRef.current.instanceColor) meshRef.current.instanceColor.needsUpdate = true;
      meshRef.current.count = activeCount;
    }
  });

  return (
    <instancedMesh
      ref={meshRef}
      // Allocated for the whole pool; `count` is set each frame to the number
      // of active vehicles, so the rate control costs no reallocation.
      args={[geometry, undefined, MAX_VEHICLES]}
      castShadow
    >
      <meshStandardMaterial
        metalness={0.6}
        roughness={0.4}
        vertexColors={true}
      />
    </instancedMesh>
  );
}

/**
 * How this vehicle drives on this route.
 *
 * Desired speed comes from the road — the assignment model already derived a
 * free-flow speed for it — scaled by the vehicle class, so a lorry trails the
 * cars on the same street instead of keeping pace with them. Everything else
 * is ordinary urban driving.
 */
function driverFor(path: DrivablePath, speedFactor: number): DriverModel {
  return {
    ...DEFAULT_DRIVER,
    desiredSpeed: Math.max(1, path.speed * speedFactor)
  };
}


/**
 * Step the whole fleet one frame.
 *
 * Once, for every vehicle of every type together. Each type used to step its
 * own, which gave cars, buses and lorries three separate sets of queues: a bus
 * and a car on the same street were never in the same queue and drove straight
 * through one another.
 */
function stepFleet(
  fleet: VehicleData[],
  trafficPaths: DrivablePath[],
  stopsByPath: SignalStop[][],
  queues: Map<string, FollowerState[]>,
  held: Array<{ vehicle: VehicleData; offset: number }>,
  clock: number,
  step: number
): void {
  for (const queue of queues.values()) queue.length = 0;
  held.length = 0;

  /*
    Whose company a vehicle keeps.

    Waiting at a signal, it is whatever is approaching that arm. Otherwise it
    is whatever else is on the same road going the same way — *not* whatever
    shares its whole journey, which is almost nothing: a couple of hundred
    routes run over a couple of dozen roads, so route-mates were rare and
    vehicles drove through each other.

    Either way the position is re-measured from that group's own origin, so
    vehicles from unrelated journeys share one coordinate and can queue.
  */
  for (const vehicle of fleet) {
    if (!vehicle.active || !trafficPaths[vehicle.pathIndex]) continue;

    const stop = nextRedStop(
      stopsByPath[vehicle.pathIndex] ?? [], vehicle.state.position, clock,
      // The same call the lamp makes, so a driver is released exactly when the
      // light in front of them stops being red.
      isReleased
    );

    const leg = stop ? null : legAt(trafficPaths[vehicle.pathIndex], vehicle.state.position);

    const key = stop
      ? stop.arm
      : leg
        ? `road:${leg.roadId}:${leg.reversed}`
        : `route:${vehicle.pathIndex}`;

    const offset = stop ? stop.distance : leg ? leg.start : 0;

    let queue = queues.get(key);
    if (!queue) {
      queue = [];
      queues.set(key, queue);
    }

    if (offset !== 0) {
      vehicle.state.position -= offset;
      held.push({ vehicle, offset });
    }

    queue.push(vehicle.state);
  }

  for (const [key, queue] of queues) {
    if (queue.length === 0) continue;

    // A signal's stop line sits at zero in its arm's coordinate; a road has
    // nothing ahead of its traffic but the traffic itself.
    const openRoad = key.startsWith('road:') || key.startsWith('route:');
    advanceQueue(queue, step, DEFAULT_DRIVER, openRoad ? null : 0);
  }

  // Back onto each vehicle's own journey.
  for (const { vehicle, offset } of held) vehicle.state.position += offset;

  for (const vehicle of fleet) {
    if (!vehicle.active) continue;
    const path = trafficPaths[vehicle.pathIndex];
    if (!path) continue;

    // Arrived: drive on from here, rather than reappearing across the city.
    if (vehicle.state.position >= path.length) {
      vehicle.pathIndex = nextTripFrom(trafficPaths, path.toId, Math.random());
      const next = trafficPaths[vehicle.pathIndex];
      vehicle.state.position = 0;

      /*
        Speed is carried across the join rather than reset. A vehicle turning
        from one street into the next does not stop to do it, and zeroing it
        here put a phantom standstill at every building on the map.
      */
      if (next) vehicle.state.driver = driverFor(next, vehicle.speedFactor);
    }
  }
}

export function InstancedVehicles({ locations, roads }: InstancedVehiclesProps) {
  const { timeOfDay, trafficRate } = useCityStore();

  // Same network the road ribbons are drawn from, including bridge elevation.
  const network = useRoadNetwork(locations, roads);
  // Where in the world this site is decides which side its traffic keeps to.
  const side = drivingSide(useCityStore(s => s.driveOn));

  /*
    Journeys, not roads. Each path runs from one building to another, so where a
    building stands decides which roads carry its traffic — previously every
    road got the same share regardless.

    Routes come from the equilibrium assignment rather than the free-flow
    shortest path, so vehicles visibly avoid a road once it is full and a
    junction change redirects them.
  */
  const assignment = useAssignment(locations, roads);
  const trafficPaths = useMemo(
    () => tripsToDrivablePaths(assignment.trips, network, locations),
    [assignment, network, locations]
  );

  /*
    How many vehicles to show. Previously a hard-coded 60/15/25 regardless of
    how large the city was; now derived from occupant demand so adding
    buildings — or floors, via the design editor — puts more traffic on the
    roads, scaled by the user's rate control.
  */
  const demand = useMemo(
    () => computeTrafficDemand(locations, roads, timeOfDay, trafficRate),
    [locations, roads, timeOfDay, trafficRate]
  );

  /*
    Vehicle pool. Sized to MAX_VEHICLES and kept stable across demand changes:
    the instanced mesh allocates for the pool once, and `active` decides how
    many are drawn. Rebuilding this array on every slider tick would teleport
    every vehicle back to a new random position.
  */
  /*
    Where each route meets a signal, measured once for the whole fleet. Walking
    a curve looking for junctions is far too expensive to repeat every frame,
    and doing it per vehicle type would repeat identical work three times.
  */
  const stopsByPath = useMemo(
    () => trafficPaths.map(path => signalStopsAlong(path, network)),
    [trafficPaths, network]
  );

  const vehiclePool = useMemo(() => {
    const data: Record<string, VehicleData[]> = {};

    Object.entries(VEHICLE_CONFIGS).forEach(([type, config]) => {
      const [slow, fast] = config.speedFactor;
      data[type] = Array.from({ length: MAX_VEHICLES }, (_, i) => {
        // Seeded from the flow distribution so the first frame already shows
        // busy movements carrying more vehicles than quiet ones.
        const pathIndex = sampleByFlow(trafficPaths, Math.random());
        const path = trafficPaths[pathIndex];
        const speedFactor = slow + Math.random() * (fast - slow);

        return {
          pathIndex,
          speedFactor,
          color: config.colors[i % config.colors.length],
          active: false,
          state: {
            // Spread along the route, and already up to speed: starting every
            // vehicle from rest would open with the whole city accelerating
            // away from its junctions at once.
            position: Math.random() * (path?.length ?? 0),
            speed: (path?.speed ?? DEFAULT_DRIVER.desiredSpeed) * speedFactor,
            length: config.size.length,
            driver: path ? driverFor(path, speedFactor) : DEFAULT_DRIVER
          }
        };
      });
    });

    return data;
  }, [trafficPaths]);

  // Flip the active flags to match current demand, in place.
  const vehicleData = useMemo(() => {
    const counts: Record<string, number> = {
      cars: demand.byType.cars,
      buses: demand.byType.buses,
      trucks: demand.byType.trucks
    };

    Object.entries(vehiclePool).forEach(([type, pool]) => {
      const wanted = counts[type] ?? 0;
      pool.forEach((v, i) => { v.active = i < wanted; });
    });

    return vehiclePool;
  }, [vehiclePool, demand]);

  /*
    One simulation for the whole fleet, run before anything draws.

    The negative priority is what guarantees that: R3F runs frame callbacks in
    priority order, so every vehicle has been stepped by the time the three
    instanced meshes come to place their matrices.
  */
  const queues = useRef(new Map<string, FollowerState[]>());
  const held = useRef<Array<{ vehicle: VehicleData; offset: number }>>([]);
  const fleet = useMemo(() => Object.values(vehicleData).flat(), [vehicleData]);

  useFrame((state, delta) => {
    if (trafficPaths.length === 0) return;

    stepFleet(
      fleet, trafficPaths, stopsByPath, queues.current, held.current,
      state.clock.elapsedTime,
      // A long stall — a background tab, a slow first frame — would otherwise
      // be integrated as one enormous step and fire every vehicle through its
      // leader before the model could react.
      Math.min(delta, 0.1)
    );
  }, -1);

  if (trafficPaths.length === 0 || demand.vehicles === 0) return null;

  return (
    <group name="instanced-vehicles">
      {Object.entries(VEHICLE_CONFIGS).map(([type, config]) => (
        <InstancedVehicleType
          key={type}
          type={type}
          config={config}
          vehicleData={vehicleData[type] || []}
          trafficPaths={trafficPaths}
          side={side}
        />
      ))}
    </group>
  );
}