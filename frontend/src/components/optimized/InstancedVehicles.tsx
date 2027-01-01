import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useShallow } from 'zustand/react/shallow';
import { useCityStore } from '../../store/cityStore';
import { Location, Road } from '../../types/city';
import * as THREE from 'three';
import { createCarGeometry, createBusGeometry, createTruckGeometry } from '../../utils/vehicleGeometries';
import { headingFromDirection } from '../../utils/vehicleHeading';
import {
  beamGeometry, beamMaterial, sprayGeometry, sprayMaterial, vehicleMaterial, vehicleUniforms
} from '../../render/vehicleMaterial';
import { useSun } from '../../hooks/useSun';
import { computeTrafficDemand, MAX_VEHICLES } from '../../utils/trafficDemand';
import { CAR, BUS, TRUCK } from '../../utils/scale';
import { Traffic, Vehicle } from '../../utils/traffic';
import { busiestTrips, tripsToDrivablePaths } from '../../utils/tripModel';
import { drivingSide } from '../../utils/drivingSide';
import { useAssignment } from '../../hooks/useAssignment';
import { useSpot } from '../../hooks/useSpot';

/** Journeys from each place that vehicles are put on. */
const TRIPS_DRIVEN = 12;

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

/** What is drawn of a vehicle besides where it is. */
interface Look {
  /** Angle its wheels have turned through. */
  roll: number;
  /** Speed last frame, and how hard it is braking, 0-1. */
  lastSpeed: number;
  braking: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const ACROSS = new THREE.Vector3(0, 0, 1);

/** Every vehicle of one kind: its body, its headlight beams and its spray. */
function InstancedVehicleType({
  type,
  config,
  vehicles
}: {
  type: string;
  config: VehicleConfig;
  vehicles: Vehicle[];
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

  const looks = useMemo(
    () => vehicles.map((): Look => ({ roll: 0, lastSpeed: 0, braking: 0 })),
    [vehicles]
  );

  // Drawing only: the whole fleet is stepped once, by the parent, before this.
  useFrame((_, delta) => {
    const mesh = body.current;
    if (!mesh) return;
    const dt = Math.min(delta, 0.1);
    const { matrix, position, scale, yaw, pitch } = scratch;
    let shown = 0;

    // Every vehicle keeps its own place in the mesh, and with it its colour. One
    // with no room to be put down yet is drawn at no size.
    vehicles.forEach((vehicle, i) => {
      if (!vehicle.wanted) return;
      shown = i + 1;
      if (!vehicle.active) {
        mesh.setMatrixAt(i, matrix.makeScale(0, 0, 0));
        return;
      }
      const look = looks[i];
      // The lane carries the street's height, bridges included, and the vehicle
      // is modelled from the ground up. Nose up or down with the road, or it
      // stands on a hill with one axle in the air.
      position.set(vehicle.x, vehicle.y, vehicle.z);
      yaw.setFromAxisAngle(UP, headingFromDirection(vehicle.dx, vehicle.dz));
      yaw.multiply(pitch.setFromAxisAngle(ACROSS, Math.atan(vehicle.climb)));

      // Not every car is the same model.
      const build = (i * 0.618) % 1;
      if (type === 'cars') scale.set(0.93 + build * 0.12, 0.97 + ((build * 5) % 1) * 0.13, 1);
      mesh.setMatrixAt(i, matrix.compose(position, yaw, scale));

      look.roll = (look.roll + (vehicle.speed * dt * 2) / config.size.wheelDiameter) % (Math.PI * 2);
      if (dt > 0) {
        const slowing = (look.lastSpeed - vehicle.speed) / dt;
        // On when slowing on purpose or held at a light; eased, or it flickers.
        const pressed = slowing > 0.6 || vehicle.speed < 0.4 ? 1 : 0;
        look.braking += (pressed - look.braking) * Math.min(1, dt * 9);
      }
      look.lastSpeed = vehicle.speed;
      parts.drive.setXYZW(i, look.roll, look.braking, build, vehicle.speed);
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
        castShadow receiveShadow frustumCulled={false}
      />
      {showBeams && (
        <instancedMesh ref={beams} args={[parts.beam, parts.light, MAX_VEHICLES]} frustumCulled={false} renderOrder={3} />
      )}
      {raining && (
        <instancedMesh ref={spray} args={[parts.mist, parts.water, MAX_VEHICLES]} frustumCulled={false} renderOrder={4} />
      )}
    </group>
  );
}

export function InstancedVehicles({ locations, roads }: InstancedVehiclesProps) {
  const { timeOfDay, trafficRate } = useCityStore(useShallow(s => ({
    timeOfDay: s.timeOfDay, trafficRate: s.trafficRate
  })));
  const { lampsOn } = useSun();
  const raining = useCityStore(s => s.weather === 'rain');
  // Dipped beams in rain as well as after dark, though they show less.
  useEffect(() => {
    vehicleUniforms.uLamps.value = lampsOn ? 1 : raining ? 0.35 : 0;
  }, [lampsOn, raining]);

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
  // The one the road ribbons are drawn from, including bridge elevation.
  const { network } = assignment;
  // On a big site, the journeys that pass where the viewer is; see useSpot.
  const spot = useSpot(1000);
  const trafficPaths = useMemo(() => {
    let { trips } = assignment;
    if (spot) {
      const here = new Set(network.links.filter(({ path }) =>
        path.some(p => Math.hypot(p.x - spot[0], p.z - spot[1]) < 600)).map(l => l.id));
      const passing = trips.filter(t => t.route.legs.some(l => here.has(l.linkId)));
      if (passing.length > 0) trips = passing;
    }
    return tripsToDrivablePaths(busiestTrips(trips, TRIPS_DRIVEN), network, driveOn);
  }, [assignment, network, driveOn, spot]);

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

  // Sized to MAX_VEHICLES and kept as demand changes; `wanted` decides how many
  // are out. Made afresh on every tick of the slider, everybody would jump.
  const { traffic, byType } = useMemo(() => {
    const traffic = new Traffic(trafficPaths, network, side);
    const byType = Object.fromEntries(Object.entries(VEHICLE_CONFIGS).map(([type, { size, speedFactor: [slow, fast] }]) =>
      [type, Array.from({ length: MAX_VEHICLES }, (_, i) =>
        traffic.add(size, slow + Math.random() * (fast - slow), type !== 'cars' || i % 2 === 0))]));
    return { traffic, byType };
  }, [trafficPaths, network, side]);

  useLayoutEffect(() => {
    for (const [type, pool] of Object.entries(byType)) {
      const count = demand.byType[type as keyof typeof demand.byType];
      pool.forEach((v, i) => { v.wanted = i < count; });
    }
  }, [byType, demand]);

  /*
    One step for the whole fleet, before anything draws: R3F runs frame
    callbacks in priority order, and this one's is negative.
  */
  useFrame((state, delta) => {
    // A long stall - a background tab, a slow first frame - is not one long step.
    traffic.step(Math.min(delta, 0.1), state.clock.elapsedTime);
  }, -1);

  if (trafficPaths.length === 0 || demand.vehicles === 0) return null;

  return (
    <group name="instanced-vehicles">
      {Object.entries(VEHICLE_CONFIGS).map(([type, config]) => (
        <InstancedVehicleType
          key={type}
          type={type}
          config={config}
          vehicles={byType[type]}
        />
      ))}
    </group>
  );
}