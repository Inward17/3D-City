import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useCityStore } from '../../store/cityStore';
import { Crossing, roundaboutRadii } from '../../utils/roadCrossings';
import { RoadNetwork } from '../../utils/roadNetwork';
import { corridorSection, levelAtNearest, pathsNear } from '../../utils/corridor';
import { junctionArms } from '../../utils/junctionArms';
import { roadIn } from '../../utils/signalStops';
import { aspectFor } from '../../utils/signalController';
import {
  createJunctionMarkings, createJunctionKerbs, stopBarDistance,
  signalGroupRotation, HEAD_TURN
} from '../../utils/junctionMarkings';
import { createTerrainDisc, crossingOverlapRadius, subdivide } from '../../utils/roadGeometry';
import { GROUND_LAYER, groundLayer } from '../../utils/groundLayers';
import { surface } from '../../render/surface';
import { Plants } from '../optimized/Plants';
import { Instances, Merged } from '../optimized/Batched';
import { place, Placed } from '../../utils/place';
import { tilesOf } from '../../utils/tiles';
import { Within } from '../optimized/Tiles';
import { KERB_HEIGHT } from '../../utils/footpath';
import { approachSide } from '../../utils/drivingSide';
import { elevationAt, GROUND_SAMPLE } from '../../utils/terrain';
import { ROAD_SURFACE_Y } from '../../utils/scale';

/**
 * Intersection furniture, drawn at road crossings.
 *
 * This used to be placed at *buildings* — because roads connect buildings, the
 * old code treated every building where roads terminated as a junction. That
 * put a 22 m roundabout, complete with a raised island and three trees, right
 * through City Hall, and dropped signal poles inside other buildings'
 * footprints. Junction furniture only makes sense where two carriageways
 * actually cross.
 */

/**
 * How big a signal head is drawn, as a multiple of life size.
 *
 * Above 1 on purpose. A real signal head is about a metre tall on a 3.5 m
 * pole, which from the height this app is usually viewed at is a few pixels
 * and effectively invisible — and the aspect it is showing is the one thing
 * about a junction worth seeing.
 */
const SIGNAL_SCALE = 1.69;

/**
 * Centre-lines of the two roads that form a crossing.
 *
 * Every piece of junction furniture takes its level from these rather than from
 * the natural ground, because regrading stands a road on up to three and a half
 * metres of fill and a junction belongs to its roads.
 */
function armPathsOf(crossing: Crossing, network: RoadNetwork): THREE.Vector3[][] {
  return [crossing.primaryId, crossing.secondaryId]
    .map(id => roadIn(network, id)?.path)
    .filter((path): path is THREE.Vector3[] => path !== undefined);
}

/**
 * How tall to make a roundabout island so it clears the ground it stands on.
 *
 * A cylinder is flat-topped, so on a cross-fall it has to be at least as deep
 * as the ground falls across its own diameter or the uphill side is buried.
 */
function islandHeight(crossing: Crossing, island: number): number {
  const base = elevationAt(crossing.point.x, crossing.point.y);
  // Ground-relative on purpose: this is the fall across the island's own width.
  let deepest = 0;

  for (let a = 0; a < 12; a++) {
    const angle = (a / 12) * Math.PI * 2;
    deepest = Math.max(deepest, elevationAt(
      crossing.point.x + Math.cos(angle) * island,
      crossing.point.y + Math.sin(angle) * island
    ) - base);
  }

  return 0.6 + deepest;
}

/** Height of a roundabout's ring over the arms it joins. Clears RAISE_BY. */
const ROUNDABOUT_LIFT = 0.06;

/** Tarmac ring, kerb and planted island of one roundabout, where they stand. */
function roundaboutParts(crossing: Crossing, network: RoadNetwork) {
  // Shared with the trip model, so the tarmac and the driving line
  // describe the same circle.
  const { outer, island } = roundaboutRadii(crossing);
  const { x: cx, y: cz } = crossing.point;
  const arms = armPathsOf(crossing, network);
  const base = levelAtNearest(arms, cx, cz);

  /*
    Draped over the carriageways, not laid flat. A roundabout is up to thirty
    metres across, which on this terrain is a metre of fall — see the tarmac
    patch at a signalised crossing for what a flat disc that size does.
  */
  const ring = (inner: number, edge: number, lift: number) =>
    dropOntoRoads(createTerrainDisc(cx, cz, inner, edge, base), arms, cx, cz, base, lift).translate(cx, base, cz);

  // One tree in the middle, where it cannot hide a vehicle already on the ring.
  const height = islandHeight(crossing, island);
  const y = base + height - 0.1;
  const spread = Math.max(1, island * 0.6);
  return {
    // Above the arms by more than they rise where they overlap outside it.
    carriageway: ring(island, outer, ROUNDABOUT_LIFT),
    kerb: ring(island - 0.6, island, ROUNDABOUT_LIFT + 0.02),
    /*
      Raised, and tall enough to bridge the fall across its own width, so it
      reads as a kerbed island rather than a disc half sunk into the hill on
      the uphill side.
    */
    island: new THREE.CylinderGeometry(island - 0.6, island - 0.6, height, 32).translate(cx, base + height / 2, cz),
    tree: { x: cx, y, z: cz, scale: Math.min(0.85, island / 7), turn: 0, tint: 0.5 },
    bushes: Array.from({ length: 7 }, (_, i) => ({
      x: cx + Math.cos(i * 0.898) * spread, y, z: cz + Math.sin(i * 0.898) * spread, scale: 0.55, turn: i, tint: (i * 0.37) % 1
    }))
  };
}

/** A signal: a post on the kerb, an arm over the lanes and a head on its end. */
interface Signal {
  post: Placed;
  arm: Placed;
  head: Placed;
  /** Red, amber, green. */
  lenses: [Placed, Placed, Placed];
  phase: 0 | 1;
}

const POST = new THREE.CylinderGeometry(0.09, 0.12, 5.2, 8);
/** A metre of mast arm, lying along z. */
const ARM = new THREE.CylinderGeometry(0.07, 0.07, 1, 6).rotateX(Math.PI / 2);
const HEAD = new THREE.BoxGeometry(0.34, 0.95, 0.28);
const LENS = new THREE.CircleGeometry(0.1, 12);
const LENS_COLOURS = ['#ff3b30', '#ffb020', '#2fd15a'];

/**
 * @param reach how far the mast arm carries the head out over the carriageway.
 * @param approach which kerb the post stands on, so the arm reaches the right way.
 */
function signalAt(
  position: [number, number, number], bearing: number, reach: number, approach: 1 | -1, phase: 0 | 1
): Signal {
  const root = place(position, signalGroupRotation(bearing), [SIGNAL_SCALE, SIGNAL_SCALE, SIGNAL_SCALE]);
  const on = (parent: THREE.Matrix4, child: THREE.Matrix4) => ({ matrix: parent.clone().multiply(child) });
  /*
    The head is turned square to the arm. The two do not point the same way:
    the arm reaches sideways over the lanes, and the head on the end of it has
    to look back down the road at the traffic it is controlling.
  */
  const end = on(root, place([0, 0, -reach * approach], HEAD_TURN)).matrix;
  return {
    post: on(root, place([0, 2.6, 0])),
    /*
      Reaching out over the carriageway. A head on a kerbside post is off to one
      side of a driver's view and hidden behind whatever is waiting in front;
      over the lane it is the thing they are looking at.
    */
    arm: on(root, place([0, 5.1, (-reach / 2) * approach], 0, [1, 1, reach])),
    head: on(end, place([0, 4.5, 0])),
    lenses: [on(end, place([0, 4.82, 0.16])), on(end, place([0, 4.5, 0.16])), on(end, place([0, 4.18, 0.16]))],
    phase
  };
}

/** Every signal in the city. Heads on the same phase share their lamps. */
function Signals({ signals }: { signals: Signal[] }) {
  // Kept here and not as elements: a big site draws its signals in tiles, and
  // each tile would have a lamp of its own that nothing switched.
  const lamps = useMemo(() => [0, 1].flatMap(() => LENS_COLOURS.map(emissive =>
    new THREE.MeshStandardMaterial({ emissive, emissiveIntensity: 0.05, toneMapped: false }))), []);
  useEffect(() => () => lamps.forEach(lamp => lamp.dispose()), [lamps]);

  useFrame(({ clock }) => {
    /*
      The same answer the drivers are acting on, from the same function. These
      were computed separately once: the head ran an 18-second cycle of its own
      while the traffic model held vehicles on a 90-second one, so the lamp
      went green with the queue in front of it still being held and nothing
      moved. A light that disagrees with the traffic makes correct behaviour
      look broken.
    */
    for (const phase of [0, 1] as const) {
      const lit = ['red', 'amber', 'green'].indexOf(aspectFor(clock.elapsedTime, phase));
      LENS_COLOURS.forEach((colour, i) => {
        const lamp = lamps[phase * 3 + i];
        if (lamp.userData.lit === (i === lit)) return;
        lamp.userData.lit = i === lit;
        lamp.emissiveIntensity = i === lit ? 4 : 0.05;
        lamp.color.set(i === lit ? colour : '#2a2a2a');
      });
    }
  });

  const parts = useMemo(() => ({
    posts: signals.map(s => s.post),
    arms: signals.map(s => s.arm),
    heads: signals.map(s => s.head),
    lenses: ([0, 1] as const).flatMap(phase => LENS_COLOURS.map((_, i) =>
      signals.filter(s => s.phase === phase).map(s => s.lenses[i])))
  }), [signals]);

  return (
    <>
      <Instances geometry={POST} placed={parts.posts} castShadow>
        <meshStandardMaterial color="#5a6069" metalness={0.6} roughness={0.45} {...surface('steel')} />
      </Instances>
      <Instances geometry={ARM} placed={parts.arms} castShadow>
        <meshStandardMaterial color="#5a6069" metalness={0.6} roughness={0.45} {...surface('steel')} />
      </Instances>
      <Instances geometry={HEAD} placed={parts.heads} castShadow>
        <meshStandardMaterial color="#22262c" roughness={0.7} />
      </Instances>
      {parts.lenses.map((placed, i) => (
        <Instances key={i} geometry={LENS} placed={placed} material={lamps[i]} />
      ))}
    </>
  );
}

/**
 * Lay a flat piece of junction geometry onto the roads it belongs to.
 *
 * The paint is built flat, in the junction's own frame, and a junction's
 * markings reach nearly thirty metres out along each approach — far enough for
 * the ground to fall away by metres. Placed at the junction's own height the
 * whole lot floated over the far end of every arm, or sank into it.
 *
 * Measured against the road surface rather than the natural ground. Those are
 * the same thing only until a road is regraded: fill lifts a carriageway by up
 * to three and a half metres, and the junction drawn on the hillside underneath
 * it then sat over a metre low, with the raised road slicing through it.
 *
 * @param arms centre-lines of the roads meeting here.
 * @param baseY the height the parent group already sits at, which each vertex's
 *   own surface height is measured against.
 */
function dropOntoRoads(
  source: THREE.BufferGeometry,
  arms: THREE.Vector3[][],
  centreX: number,
  centreZ: number,
  baseY: number,
  lift: number
): THREE.BufferGeometry {
  /*
    Split first, so every piece is draped at the same density. A stop line or
    kerb corner is a few long quads; dropped only at their corners they cut
    straight across the finer junction surface and sank under it, by up to
    nineteen centimetres.
  */
  const geometry = subdivide(source, 1.5);
  source.dispose();
  const position = geometry.attributes.position as THREE.BufferAttribute;
  let radius = 0;
  for (let i = 0; i < position.count; i++) radius = Math.max(radius, Math.hypot(position.getX(i), position.getZ(i)));
  const nearby = pathsNear(arms, centreX, centreZ, radius);

  for (let i = 0; i < position.count; i++) {
    const x = centreX + position.getX(i);
    const z = centreZ + position.getZ(i);

    /*
      One rule, in one place. Along the arms the carriageway wins — a regraded
      road stands on fill and its junction stands with it. In the corners, where
      the platform reaches past the carriageway onto verge that can stand half a
      metre above it, the ground wins and the corner reads as the kerb turning
      up. `levelAt` enforces both, so nothing here has to remember to.
    */
    position.setY(i, levelAtNearest(nearby, x, z) - baseY + lift);
  }

  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

/** Tarmac, kerbs, paint and signals of one signalised crossing, where they stand. */
function crossingParts(crossing: Crossing, network: RoadNetwork, approach: 1 | -1) {
  const roadFor = (roadId: string) =>
    roadIn(network, roadId)?.road.type ?? 'secondary';
  const primaryType = roadFor(crossing.primaryId);
  const secondaryType = roadFor(crossing.secondaryId);
  // The platform reaches to the outer edge of the widest corridor meeting here.
  const half = Math.max(corridorSection(primaryType).edge, corridorSection(secondaryType).edge);

  /*
    The junction's own level, taken from the carriageways that form it. Not from
    `elevationAt`: a regraded road stands on fill, and a junction pinned to the
    hillside beneath one sits well below the road it is supposed to serve.
  */
  const { x: cx, y: cz } = crossing.point;
  const armPaths = armPathsOf(crossing, network);
  const base = levelAtNearest(armPaths, cx, cz);

  /*
    The arms, on the axes the roads actually run - see junctionArms. Phase comes
    from which road the arm belongs to, matching what the vehicles are obeying.
  */
  const { arms, primary, secondary } = junctionArms(crossing, network);

  /*
    Every piece is laid onto the roads rather than left flat, the platform
    included: they reach far enough out along the approaches for the terrain to
    matter. As a flat disc the platform was buried three quarters of a metre on
    the uphill side and floated over a metre on the downhill one.
  */
  const onRoads = (geometry: THREE.BufferGeometry | null, lift: number) =>
    geometry && dropOntoRoads(geometry, armPaths, cx, cz, base, lift).translate(cx, base, cz);

  return {
    tarmac: onRoads(createTerrainDisc(cx, cz, 0, Math.max(half, crossingOverlapRadius(
      corridorSection(primaryType).kerb, corridorSection(secondaryType).kerb, secondary - primary
    )), base), 0.015)!,
    /*
      Stop bars and crossings, drawn from the same figures the traffic model
      holds vehicles at — so the paint is where the simulation stops, not
      near it.
    */
    markings: onRoads(createJunctionMarkings(arms, half, approach), 0.03),
    /*
      Kerbed corners. What actually gives a crossroads its shape: the footway
      turns each corner on a radius and the tarmac is the rounded square left
      between them.
    */
    kerbs: onRoads(createJunctionKerbs(arms, half, corridorSection('secondary').footwayWidth), KERB_HEIGHT),
    /*
      On the kerb beside the approach, so a driver waiting at the bar sees the
      head for their own arm. Which kerb that is follows the side of the road
      traffic keeps to — the same constant the stop bar and the arrows use, so
      the signal never ends up on the far side of the road from the traffic it
      controls.
    */
    signals: arms.map(({ bearing, halfWidth, phase }) => signalAt([
      cx + Math.cos(bearing) * stopBarDistance(half) - Math.sin(bearing) * approach * (halfWidth + 1.4),
      base,
      cz + Math.sin(bearing) * stopBarDistance(half) + Math.cos(bearing) * approach * (halfWidth + 1.4)
    ], bearing, halfWidth, approach, phase))
  };
}

/** Furthest a junction's own surfaces come from its middle, metres. */
const JUNCTION_REACH = 45;

const kept = new Map<string, { made: string; parts: unknown }>();

/**
 * What a junction is made of, made again only if something under it changed.
 * An edit rebuilds the network whole, but leaves nearly every junction as it was.
 */
function remembered<T>(crossing: Crossing, network: RoadNetwork, approach: 1 | -1, make: () => T): T {
  const { key, style, point: { x, y: z }, roundaboutOuter } = crossing;
  const under: number[] = [];
  for (let i = Math.floor((x - JUNCTION_REACH) / GROUND_SAMPLE); i * GROUND_SAMPLE <= x + JUNCTION_REACH + GROUND_SAMPLE; i++) {
    for (let j = Math.floor((z - JUNCTION_REACH) / GROUND_SAMPLE); j * GROUND_SAMPLE <= z + JUNCTION_REACH + GROUND_SAMPLE; j++) {
      under.push(elevationAt(i * GROUND_SAMPLE, j * GROUND_SAMPLE));
    }
  }
  const made = JSON.stringify([
    style, x, z, roundaboutOuter, approach, under, [crossing.primaryId, crossing.secondaryId].map(id => {
      const entry = roadIn(network, id);
      return entry && [entry.road.type, entry.road.path, pathsNear([entry.path], x, z, JUNCTION_REACH)];
    })
  ]);
  const last = kept.get(key);
  if (last?.made === made) return last.parts as T;
  const parts = make();
  // More than any one site has, so these are left from others.
  if (kept.size > 5000) kept.clear();
  kept.set(key, { made, parts });
  return parts;
}

const present = <T,>(value: T | null): value is T => value !== null;

/** How far off a junction is no more than two streets crossing, metres. */
const JUNCTIONS_SEEN = 900;

/** All the junctions, those far from the camera left until it comes near. */
function JunctionSurfaces({ network }: { network: RoadNetwork }) {
  const tiles = useMemo(() => tilesOf(
    network.crossings.filter(c => c.style === 'signals' || c.style === 'roundabout'), c => [c.point.x, c.point.y]
  ), [network]);
  return (
    <>
      {tiles.map(tile => (
        <Within key={tile.key} tile={tile} reach={JUNCTIONS_SEEN} lazy>
          <JunctionTile crossings={tile.items} network={network} />
        </Within>
      ))}
    </>
  );
}

/** Some junctions' surfaces and furniture, one draw call for each material. */
function JunctionTile({ crossings, network }: { crossings: Crossing[]; network: RoadNetwork }) {
  const groundEpoch = useCityStore(s => s.groundEpoch);
  // Which side of the road this site drives on decides which half of each arm
  // the paint goes on and which kerb the signals stand on.
  const approach = approachSide(useCityStore(s => s.driveOn));

  const parts = useMemo(() => {
    const signalised = crossings.filter(c => c.style === 'signals').map(c => remembered(c, network, approach, () => crossingParts(c, network, approach)));
    const round = crossings.filter(c => c.style === 'roundabout').map(c => remembered(c, network, approach, () => roundaboutParts(c, network)));
    return {
      tarmac: [...signalised.map(p => p.tarmac), ...round.map(p => p.carriageway)],
      kerbs: signalised.map(p => p.kerbs).filter(present),
      markings: signalised.map(p => p.markings).filter(present),
      signals: signalised.flatMap(p => p.signals),
      ringKerbs: round.map(p => p.kerb),
      islands: round.map(p => p.island),
      trees: round.map(p => p.tree),
      bushes: round.flatMap(p => p.bushes)
    };
    /* eslint-disable-next-line react-hooks/exhaustive-deps --
       groundEpoch is not read here: it is the version of the module-level
       terrain these vertices are dropped onto, which the linter cannot see. */
  }, [crossings, network, approach, groundEpoch]);

  return (
    <>
      <Merged shapes={parts.tarmac} receiveShadow>
        <meshStandardMaterial color="#5b5955" roughness={0.85} side={THREE.DoubleSide} {...groundLayer(GROUND_LAYER.junctionSurface)} {...surface('asphalt')} />
      </Merged>
      <Merged shapes={parts.kerbs} receiveShadow>
        <meshStandardMaterial color="#8f8c86" roughness={0.9} side={THREE.DoubleSide} {...groundLayer(GROUND_LAYER.junctionKerb)} {...surface('concrete')} />
      </Merged>
      <Merged shapes={parts.markings} receiveShadow>
        <meshStandardMaterial color="#e8e4d9" side={THREE.DoubleSide} {...surface('paint')} {...groundLayer(GROUND_LAYER.junctionPaint)} />
      </Merged>
      <Merged shapes={parts.ringKerbs}>
        <meshStandardMaterial color="#b9b5ad" roughness={0.85} side={THREE.DoubleSide} {...groundLayer(GROUND_LAYER.junctionKerb)} {...surface('concrete')} />
      </Merged>
      {/* Merged, not instanced: an instanced version of the ground shader would
          have to be compiled the moment the first roundabout is chosen. */}
      <Merged shapes={parts.islands} castShadow receiveShadow>
        <meshStandardMaterial color="#7f8a78" roughness={0.9} {...surface('ground')} />
      </Merged>
      <Plants kind="broadleaf" plants={parts.trees} />
      <Plants kind="bush" plants={parts.bushes} />
      <Signals signals={parts.signals} />
    </>
  );
}

const DISC = new THREE.CircleGeometry(1, 24);
const RING = new THREE.RingGeometry(0.82, 1, 32);
const PIN = new THREE.CylinderGeometry(0.25, 0.25, 8, 6);

/**
 * Selectable marker for a crossing.
 *
 * The visible ring is thin, so the click target is a separate invisible disc
 * covering the whole intersection — a 1.5 m band of ring is very hard to hit
 * from a shallow camera angle. A post makes the marker findable when looking
 * across the city rather than down at it.
 */
function CrossingMarker({ crossing, network, selected, visible }: {
  crossing: Crossing;
  network: RoadNetwork;
  selected: boolean;
  /**
   * Draw the ring and post.
   *
   * The hit target stays regardless, so clicking an intersection in the scene
   * still opens its panel — that was itself a fix, and hiding the marker
   * outright would undo it. Only the ring and post come and go.
   */
  visible: boolean;
}) {
  const setSelectedCrossing = useCityStore(s => s.setSelectedCrossing);
  const radius = crossing.junctionWidth * 0.9;
  const base = levelAtNearest(armPathsOf(crossing, network), crossing.point.x, crossing.point.y);

  const select = (e: { stopPropagation: () => void }) => {
    // While something is being placed, the click belongs to the ground.
    const { isPlacingRoute, isPlacingBuilding } = useCityStore.getState();
    if (isPlacingRoute || isPlacingBuilding) return;
    e.stopPropagation();
    setSelectedCrossing(selected ? null : crossing.key);
  };

  return (
    <group position={[crossing.point.x, base, crossing.point.y]}>
      {/* Hit target */}
      <mesh
        geometry={DISC} scale={radius}
        position={[0, ROAD_SURFACE_Y + 0.3, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        onClick={select}
        onPointerOver={(e) => { e.stopPropagation(); document.body.style.cursor = 'pointer'; }}
        onPointerOut={() => { document.body.style.cursor = 'auto'; }}
        visible={false}
      >
        <meshBasicMaterial />
      </mesh>

      {visible && (
      <mesh
        geometry={RING} scale={radius}
        position={[0, ROAD_SURFACE_Y + 0.25, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        raycast={() => null}
      >
        <meshBasicMaterial
          color={selected ? '#38bdf8' : '#94a3b8'}
          transparent
          opacity={selected ? 0.95 : 0.4}
          side={THREE.DoubleSide}
          depthTest={false}
        />
      </mesh>
      )}

      {/* Post, so the marker is visible from a low angle too. */}
      {visible && (
      <mesh geometry={PIN} position={[0, 4, 0]} raycast={() => null}>
        <meshBasicMaterial
          color={selected ? '#38bdf8' : '#94a3b8'}
          transparent
          opacity={selected ? 0.85 : 0.3}
          depthTest={false}
        />
      </mesh>
      )}
    </group>
  );
}

export function JunctionsLayer({ network }: { network: RoadNetwork }) {
  const selectedCrossing = useCityStore(s => s.selectedCrossing);
  /*
    Markers are an editing tool, so they appear while the user is editing
    intersections and not otherwise.

    They were unconditional: a translucent ring up to twenty-five metres across
    and an eight-metre post at every crossing, both drawn with depth testing off
    so they punched through the roads, trees and buildings in front of them. That
    is right for picking something out of a crowded scene and wrong for simply
    looking at the city, which is what it does the rest of the time.
  */
  const showIntersections = useCityStore(s => s.showIntersections);

  return (
    <group name="intersections">
      <JunctionSurfaces network={network} />
      {network.crossings.map(crossing => (
        <CrossingMarker
          key={crossing.key}
          crossing={crossing}
          network={network}
          selected={selectedCrossing === crossing.key}
          visible={showIntersections || selectedCrossing === crossing.key}
        />
      ))}
    </group>
  );
}
