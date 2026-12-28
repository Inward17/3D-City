import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useCityStore } from '../../store/cityStore';
import { Location, Road } from '../../types/city';
import * as THREE from 'three';
import { createCarGeometry, createBusGeometry, createTruckGeometry } from '../../utils/vehicleGeometries';
import { headingFromVector } from '../../utils/vehicleHeading';
import {
  beamGeometry, beamMaterial, sprayGeometry, sprayMaterial, vehicleMaterial, vehicleUniforms
} from '../../render/vehicleMaterial';
import { useSun } from '../../hooks/useSun';
import { computeTrafficDemand, MAX_VEHICLES } from '../../utils/trafficDemand';
import { CAR, BUS, TRUCK, ROAD_WIDTH } from '../../utils/scale';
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
  size: { length: number; height: number; width: number; wheelDiameter: number };
  colors: string[];
  count: number;
  /** Height of the headlamps, and of the rear axle behind the middle. */
  lamps: number;
  rearAxle: number;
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
    // Mostly white, silver and grey, as the cars on an Indian street are.
    colors: [
      '#e9e9e6', '#b4b8bb', '#e9e9e6', '#4a4f54', '#8f1d1a', '#e9e9e6', '#9a9ea1', '#1d2f4d',
      '#dcdcd6', '#22262a', '#6e4a2c', '#b4b8bb', '#2c5a77', '#e9e9e6', '#7d8186'
    ],
    lamps: 0.65,
    rearAxle: -1.36,
    count: 60,
    speedFactor: [0.85, 1.05]
  },
  buses: {
    size: BUS,
    colors: ['#a3251f', '#1f5f9e', '#c8761f', '#3f7a3a'],
    lamps: 0.82,
    rearAxle: -2.9,
    count: 15,
    speedFactor: [0.6, 0.72]
  },
  trucks: {
    size: TRUCK,
    colors: ['#b5541c', '#2c4f86', '#d8d6cd', '#7d211c', '#c79a2a'],
    lamps: 0.68,
    rearAxle: -2.6,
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
  /** How far out from the centre-line it is, easing between lanes. */
  offset?: number;
  /** Angle its wheels have turned through. */
  roll: number;
  /** Speed last frame, and how hard it is braking, 0-1. */
  lastSpeed: number;
  braking: number;
}

/**
 * Where across the carriageway a vehicle drives, from the centre-line.
 *
 * A main road has two lanes each way and the traffic used to straddle the line
 * between them. Heavy vehicles keep to the lane by the kerb; cars take either.
 */
function laneOffset(halfWidth: number, heavy: boolean, index: number): number {
  const twoLanes = halfWidth > ROAD_WIDTH.secondary / 2;
  if (!twoLanes) return halfWidth / 2;
  return halfWidth * (heavy || index % 2 === 0 ? 0.75 : 0.25);
}

const UP = new THREE.Vector3(0, 1, 0);
const ACROSS = new THREE.Vector3(0, 0, 1);

/** Every vehicle of one kind: its body, its headlight beams and its spray. */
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
  const body = useRef<THREE.InstancedMesh>(null);
  const beams = useRef<THREE.InstancedMesh>(null);
  const spray = useRef<THREE.InstancedMesh>(null);
  const { lampsOn } = useSun();
  const raining = useCityStore(s => s.weather === 'rain');
  const showBeams = lampsOn || raining;

  // Time of day is no longer applied to speed here: it now drives how many
  // vehicles exist (via computeTrafficDemand), and multiplying speed as well
  // double-counted the effect — rush hour made the few remaining cars sprint.

  const scratch = useMemo(() => ({
    matrix: new THREE.Matrix4(), position: new THREE.Vector3(), scale: new THREE.Vector3(1, 1, 1),
    yaw: new THREE.Quaternion(), pitch: new THREE.Quaternion()
  }), []);

  const parts = useMemo(() => {
    const drive = new THREE.InstancedBufferAttribute(new Float32Array(MAX_VEHICLES * 4), 4);
    drive.setUsage(THREE.DynamicDrawUsage);
    const shape = type === 'buses' ? createBusGeometry() : type === 'trucks' ? createTruckGeometry() : createCarGeometry();
    const { length, width } = config.size;
    const beam = beamGeometry(length, width, config.lamps);
    const mist = sprayGeometry([-1, 1].map(s => ({ x: config.rearAxle, z: s * (width / 2 - 0.2) })));
    // The one attribute, on every mesh that needs it: written once a frame.
    shape.setAttribute('aDrive', drive);
    mist.setAttribute('aDrive', drive);
    return {
      drive, shape, beam, mist,
      paint: vehicleMaterial(), light: beamMaterial(), water: sprayMaterial()
    };
  }, [type, config]);

  useEffect(() => () => {
    for (const p of [parts.shape, parts.beam, parts.mist, parts.paint, parts.light, parts.water]) p.dispose();
  }, [parts]);

  // Paint never changes, so it is set once rather than every frame.
  useLayoutEffect(() => {
    const colours = config.colors.map(c => new THREE.Color(c));
    for (let i = 0; i < MAX_VEHICLES; i++) body.current?.setColorAt(i, colours[(i * 7) % colours.length]);
    if (body.current?.instanceColor) body.current.instanceColor.needsUpdate = true;
  }, [config]);

  // Beams and spray ride on the bodies' own matrices.
  useLayoutEffect(() => {
    for (const mesh of [beams.current, spray.current]) {
      if (mesh && body.current) mesh.instanceMatrix = body.current.instanceMatrix;
    }
  }, [showBeams, raining, parts]);

  /*
    Drawing only. The whole fleet is stepped once, by the parent, before any of
    these run — see `stepFleet`. Each vehicle type used to step its own
    vehicles, which meant cars, buses and lorries kept three separate sets of
    queues and could not see one another at all: a bus and a car on the same
    street drove straight through each other.
  */
  useFrame((_, delta) => {
    const mesh = body.current;
    if (!mesh || trafficPaths.length === 0) return;
    const dt = Math.min(delta, 0.1);
    const { matrix, position, scale, yaw, pitch } = scratch;
    let shown = 0;

    // `active` fills the pool from the front, so an instance keeps its place,
    // and with it its colour.
    vehicleData.forEach((vehicle, i) => {
      const path = trafficPaths[vehicle.pathIndex];
      if (!vehicle.active || !path) return;
      const { state } = vehicle;

      const progress = path.length > 0 ? Math.min(1, Math.max(0, state.position / path.length)) : 1;
      // The curve carries the road's height, bridges included, and the vehicle
      // is modelled from the ground up, so its own y is all that is needed.
      position.copy(path.curve.getPointAt(progress));
      const tangent = path.curve.getTangentAt(progress);

      const leg = legAt(path, state.position);
      if (leg) {
        const wanted = laneOffset(leg.halfWidth, type !== 'cars', i);
        // Drift across over a second or so; turning into a narrower street used
        // to jump the vehicle sideways between one frame and the next.
        vehicle.offset = vehicle.offset === undefined
          ? wanted
          : vehicle.offset + (wanted - vehicle.offset) * Math.min(1, dt * 1.6);
      }
      const shift = (vehicle.offset ?? 0) * side;
      position.x += -tangent.z * shift;
      position.z += tangent.x * shift;

      /*
        Heading. See headingFromVector for why this is atan2(-dz, dx) and not
        atan2(dx, dz) — the latter aligns +Z with travel and left every vehicle
        broadside to its direction of motion. Then nose up or down with the
        road: they used to stay level on a hill, with one axle in the air.
      */
      yaw.setFromAxisAngle(UP, headingFromVector(tangent));
      yaw.multiply(pitch.setFromAxisAngle(ACROSS, Math.asin(Math.max(-1, Math.min(1, tangent.y)))));

      // Not every car is the same model.
      const build = (i * 0.618) % 1;
      if (type === 'cars') scale.set(0.93 + build * 0.12, 0.97 + ((build * 5) % 1) * 0.13, 1);
      mesh.setMatrixAt(shown, matrix.compose(position, yaw, scale));

      vehicle.roll = (vehicle.roll + (state.speed * dt * 2) / config.size.wheelDiameter) % (Math.PI * 2);
      if (dt > 0) {
        const slowing = (vehicle.lastSpeed - state.speed) / dt;
        // On when slowing on purpose or held at a light; eased, or it flickers.
        const pressed = slowing > 0.6 || state.speed < 0.4 ? 1 : 0;
        vehicle.braking += (pressed - vehicle.braking) * Math.min(1, dt * 9);
      }
      vehicle.lastSpeed = state.speed;
      parts.drive.setXYZW(shown, vehicle.roll, vehicle.braking, build, state.speed);
      shown++;
    });

    mesh.instanceMatrix.needsUpdate = true;
    parts.drive.needsUpdate = true;
    for (const each of [mesh, beams.current, spray.current]) if (each) each.count = shown;
  });

  return (
    <group>
      {/*
        Allocated for the whole pool; `count` is set each frame to the number of
        active vehicles, so the rate control costs no reallocation. Never culled:
        the bounds three.js works out are of wherever they were first drawn.
      */}
      <instancedMesh
        ref={body} args={[parts.shape, parts.paint, MAX_VEHICLES]}
        castShadow receiveShadow frustumCulled={false} dispose={null}
      />
      {showBeams && (
        <instancedMesh ref={beams} args={[parts.beam, parts.light, MAX_VEHICLES]} frustumCulled={false} renderOrder={3} dispose={null} />
      )}
      {raining && (
        <instancedMesh ref={spray} args={[parts.mist, parts.water, MAX_VEHICLES]} frustumCulled={false} renderOrder={4} dispose={null} />
      )}
    </group>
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
  stopsOn: (pathIndex: number) => SignalStop[],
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
      stopsOn(vehicle.pathIndex), vehicle.state.position, clock,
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

    // Along the street for one on a street: journeys join it at different places.
    const offset = stop ? stop.distance : leg ? leg.start - leg.along : 0;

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
      vehicle.pathIndex = nextTripFrom(
        trafficPaths, path.toId, Math.random(), path.legs[path.legs.length - 1]
      );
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
  const { lampsOn } = useSun();
  const raining = useCityStore(s => s.weather === 'rain');
  // Dipped beams in rain as well as after dark, though they show less.
  useEffect(() => {
    vehicleUniforms.uLamps.value = lampsOn ? 1 : raining ? 0.35 : 0;
  }, [lampsOn, raining]);

  // Same network the road ribbons are drawn from, including bridge elevation.
  const network = useRoadNetwork(locations, roads);
  // Where in the world this site is decides which side its traffic keeps to.
  const driveOn = useCityStore(s => s.driveOn);
  const side = drivingSide(driveOn);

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
    () => tripsToDrivablePaths(assignment.trips, network, driveOn),
    [assignment, network, driveOn]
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
    Where a route meets a signal, measured the first time a vehicle takes it.
    A city has thousands of routes and a few hundred vehicles, so measuring
    them all up front was seconds of work on every edit, nearly all for routes
    nobody was driving.
  */
  const stopsOn = useMemo(() => {
    const known: SignalStop[][] = [];
    return (i: number) => (known[i] ??= signalStopsAlong(trafficPaths[i], network));
  }, [trafficPaths, network]);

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
          roll: 0,
          lastSpeed: 0,
          braking: 0,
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
      fleet, trafficPaths, stopsOn, queues.current, held.current,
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