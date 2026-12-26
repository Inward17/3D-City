import { useRef, useMemo, useEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useCityStore } from '../../store/cityStore';
import { Crossing, roundaboutRadii } from '../../utils/roadCrossings';
import { RoadNetwork } from '../../utils/roadNetwork';
import { corridorSection, levelAtNearest } from '../../utils/corridor';
import { roadBearingAt } from '../../utils/signalStops';
import { aspectFor } from '../../utils/signalController';
import {
  Arm, createJunctionMarkings, createJunctionKerbs, stopBarDistance,
  signalGroupRotation, HEAD_TURN
} from '../../utils/junctionMarkings';
import { createTerrainDisc, crossingOverlapRadius, subdivide } from '../../utils/roadGeometry';
import { GROUND_LAYER, groundLayer } from '../../utils/groundLayers';
import { surface } from '../../render/surface';
import { Plants } from '../optimized/Plants';
import { KERB_HEIGHT } from '../../utils/footpath';
import { ROAD_WIDTH } from '../../utils/scale';
import { approachSide } from '../../utils/drivingSide';
import { LANES_PER_DIRECTION } from '../../utils/assignment';
import { elevationAt } from '../../utils/terrain';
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
    .map(id => network.roads.find(r => r.road.id === id)?.path)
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

function Roundabout({ crossing, network }: { crossing: Crossing; network: RoadNetwork }) {
  // Shared with routeAroundRoundabouts, so the tarmac and the driving line
  // describe the same circle.
  const { outer, island } = roundaboutRadii(crossing);
  const groundEpoch = useCityStore(s => s.groundEpoch);
  const arms = useMemo(() => armPathsOf(crossing, network), [crossing, network]);
  const base = levelAtNearest(arms, crossing.point.x, crossing.point.y);

  /*
    Draped over the carriageways, not laid flat. A roundabout is up to thirty
    metres across, which on this terrain is a metre of fall — see the tarmac
    patch at a signalised crossing for what a flat disc that size does.
  */
  const { carriageway, kerbRing } = useMemo(() => ({
    carriageway: dropOntoRoads(
      createTerrainDisc(crossing.point.x, crossing.point.y, island, outer, base),
      // Above the arms by more than they rise where they overlap outside it.
      arms, crossing.point.x, crossing.point.y, base, ROUNDABOUT_LIFT
    ),
    kerbRing: dropOntoRoads(
      createTerrainDisc(crossing.point.x, crossing.point.y, island - 0.6, island, base),
      arms, crossing.point.x, crossing.point.y, base, ROUNDABOUT_LIFT + 0.02
    )
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch versions the module-level terrain these are draped over. */
  }), [crossing.point.x, crossing.point.y, island, outer, base, arms, groundEpoch]);

  // One tree in the middle, where it cannot hide a vehicle already on the ring.
  const planting = useMemo(() => {
    const y = islandHeight(crossing, island) - 0.1;
    const ring = Math.max(1, island * 0.6);
    return {
      trees: [{ x: 0, y, z: 0, scale: Math.min(0.85, island / 7), turn: 0, tint: 0.5 }],
      bushes: Array.from({ length: 7 }, (_, i) => ({
        x: Math.cos(i * 0.898) * ring, y, z: Math.sin(i * 0.898) * ring, scale: 0.55, turn: i, tint: (i * 0.37) % 1
      }))
    };
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch versions the ground islandHeight measures. */
  }, [crossing, island, groundEpoch]);

  useEffect(() => () => {
    carriageway.dispose();
    kerbRing.dispose();
  }, [carriageway, kerbRing]);

  return (
    <group position={[crossing.point.x, base, crossing.point.y]}>
      {/* Circulating carriageway */}
      <mesh geometry={carriageway} receiveShadow>
        <meshStandardMaterial color="#5b5955" roughness={0.85} side={THREE.DoubleSide} {...groundLayer(GROUND_LAYER.junctionSurface)} {...surface('asphalt')} />
      </mesh>

      {/* Kerb around the island */}
      <mesh geometry={kerbRing}>
        <meshStandardMaterial color="#b9b5ad" roughness={0.85} side={THREE.DoubleSide} {...groundLayer(GROUND_LAYER.junctionKerb)} {...surface('concrete')} />
      </mesh>

      {/*
        Raised planted island. Tall enough to bridge the fall across its own
        width, so it reads as a kerbed island rather than a disc half sunk into
        the hill on the uphill side.
      */}
      <mesh position={[0, islandHeight(crossing, island) / 2, 0]} receiveShadow castShadow>
        <cylinderGeometry args={[island - 0.6, island - 0.6, islandHeight(crossing, island), 32]} />
        <meshStandardMaterial color="#7f8a78" roughness={0.9} {...surface('ground')} />
      </mesh>

      <Plants kind="broadleaf" plants={planting.trees} />
      <Plants kind="bush" plants={planting.bushes} />
    </group>
  );
}

/** One signal head: pole, housing and three lenses. */
function SignalHead({
  position,
  bearing,
  phase,
  reach,
  approach
}: {
  position: [number, number, number];
  bearing: number;
  phase: 0 | 1;
  /** How far the mast arm carries the head out over the carriageway. */
  reach: number;
  /** Which kerb the post stands on, so the arm reaches the right way. */
  approach: 1 | -1;
}) {
  const redRef = useRef<THREE.MeshStandardMaterial>(null);
  const amberRef = useRef<THREE.MeshStandardMaterial>(null);
  const greenRef = useRef<THREE.MeshStandardMaterial>(null);

  useFrame((state) => {
    /*
      The same answer the drivers are acting on, from the same function. These
      were computed separately once: the head ran an 18-second cycle of its own
      while the traffic model held vehicles on a 90-second one, so the lamp
      went green with the queue in front of it still being held and nothing
      moved. A light that disagrees with the traffic makes correct behaviour
      look broken.
    */
    const aspect = aspectFor(state.clock.getElapsedTime(), phase);
    const green = aspect === 'green';
    const amber = aspect === 'amber';
    const red = aspect === 'red';

    const set = (
      m: React.RefObject<THREE.MeshStandardMaterial>,
      on: boolean,
      colour: string
    ) => {
      if (!m.current) return;
      m.current.emissiveIntensity = on ? 4 : 0.05;
      m.current.color.set(on ? colour : '#2a2a2a');
    };

    set(redRef, red, '#ff3b30');
    set(amberRef, amber, '#ffb020');
    set(greenRef, green, '#2fd15a');
  });

  return (
    <group
      position={position}
      rotation={[0, signalGroupRotation(bearing), 0]}
      scale={SIGNAL_SCALE}
    >
      {/* Post on the kerb */}
      <mesh position={[0, 2.6, 0]} castShadow>
        <cylinderGeometry args={[0.09, 0.12, 5.2, 8]} />
        <meshStandardMaterial color="#5a6069" metalness={0.6} roughness={0.45} {...surface('steel')} />
      </mesh>

      {/*
        Mast arm reaching out over the carriageway. A head on a kerbside post
        is off to one side of a driver's view and hidden behind whatever is
        waiting in front; over the lane it is the thing they are looking at.
      */}
      <mesh
        position={[0, 5.1, (-reach / 2) * approach]}
        rotation={[Math.PI / 2, 0, 0]}
        castShadow
      >
        <cylinderGeometry args={[0.07, 0.07, reach, 6]} />
        <meshStandardMaterial color="#5a6069" metalness={0.6} roughness={0.45} {...surface('steel')} />
      </mesh>

      {/*
        The head, turned square to the arm.

        The two do not point the same way, which is what was wrong before: the
        arm reaches sideways over the lanes, and the head on the end of it has
        to look back down the road at the traffic it is controlling. Left
        square to the arm it stared across the carriageway instead.
      */}
      <group position={[0, 0, -reach * approach]} rotation={[0, HEAD_TURN, 0]}>
        <mesh position={[0, 4.5, 0]} castShadow>
          <boxGeometry args={[0.34, 0.95, 0.28]} />
          <meshStandardMaterial color="#22262c" roughness={0.7} />
        </mesh>

        {/* Lenses, top to bottom: red, amber, green */}
        <mesh position={[0, 4.82, 0.16]}>
          <circleGeometry args={[0.1, 12]} />
          <meshStandardMaterial ref={redRef} emissive="#ff3b30" emissiveIntensity={0.05} toneMapped={false} />
        </mesh>
        <mesh position={[0, 4.5, 0.16]}>
          <circleGeometry args={[0.1, 12]} />
          <meshStandardMaterial ref={amberRef} emissive="#ffb020" emissiveIntensity={0.05} toneMapped={false} />
        </mesh>
        <mesh position={[0, 4.18, 0.16]}>
          <circleGeometry args={[0.1, 12]} />
          <meshStandardMaterial ref={greenRef} emissive="#2fd15a" emissiveIntensity={0.05} toneMapped={false} />
        </mesh>
      </group>
    </group>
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
    position.setY(i, levelAtNearest(arms, x, z) - baseY + lift);
  }

  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

function SignalisedCrossing({
  crossing,
  network
}: {
  crossing: Crossing;
  network: RoadNetwork;
}) {
  /*
    The platform reaches to the outer edge of the widest corridor meeting here.

    It was `junctionWidth * 0.75` — a separate guess at a dimension the corridor
    section already states exactly, and one that stopped short of the footway on
    every arm.
  */
  const half = Math.max(...[crossing.primaryId, crossing.secondaryId].map(id =>
    corridorSection(
      network.roads.find(r => r.road.id === id)?.road.type ?? 'secondary'
    ).edge
  ));
  const groundEpoch = useCityStore(s => s.groundEpoch);

  /*
    The junction's own level, taken from the carriageways that form it. Not from
    `elevationAt`: a regraded road stands on fill, and a junction pinned to the
    hillside beneath one sits well below the road it is supposed to serve.
  */
  const armPaths = useMemo(() => armPathsOf(crossing, network), [crossing, network]);
  const base = levelAtNearest(armPaths, crossing.point.x, crossing.point.y);

  // Which side of the road this site drives on decides which half of each arm
  // the paint goes on and which kerb the signals stand on.
  const approach = approachSide(useCityStore(s => s.driveOn));

  /*
    The four arms, on the axes the roads actually run.

    They used to be placed on fixed local bearings of 0, 90, 180 and 270, which
    have nothing to do with where the roads go — so a head could face down a
    grass verge, and the stage it displayed had no relation to the traffic in
    front of it. Phase comes from which road the arm belongs to, matching what
    the vehicles are obeying.
  */
  const { arms, tarmac, markings, kerbs } = useMemo(() => {
    const roadFor = (roadId: string) =>
      network.roads.find(r => r.road.id === roadId)?.road.type ?? 'secondary';

    const primary = roadBearingAt(
      network, crossing.primaryId, crossing.point.x, crossing.point.y
    ) ?? 0;
    const secondary = roadBearingAt(
      network, crossing.secondaryId, crossing.point.x, crossing.point.y
    ) ?? primary + Math.PI / 2;

    const primaryType = roadFor(crossing.primaryId);
    const secondaryType = roadFor(crossing.secondaryId);

    const arm = (bearing: number, type: keyof typeof ROAD_WIDTH, phase: 0 | 1) => ({
      bearing,
      halfWidth: corridorSection(type).kerb,
      lanes: LANES_PER_DIRECTION[type] ?? 1,
      phase
    });

    const built: Array<Arm & { phase: 0 | 1 }> = [
      arm(primary, primaryType, 0),
      arm(primary + Math.PI, primaryType, 0),
      arm(secondary, secondaryType, 1),
      arm(secondary + Math.PI, secondaryType, 1)
    ];

    /*
      Both pieces are laid onto the ground rather than left flat: they reach
      far enough out along the approaches for the terrain to matter.
    */
    const onRoads = (geometry: THREE.BufferGeometry | null, lift: number) =>
      geometry && dropOntoRoads(geometry, armPaths, crossing.point.x, crossing.point.y, base, lift);

    return {
      arms: built,
      /*
        The platform itself is draped too. It was a flat circleGeometry — a
        twenty-one metre disc held at one height, buried three quarters of a
        metre on the uphill side and floating over a metre on the downhill one.
        A circle is a fan of triangles about its centre, so the surface cutting
        through it came out as radiating teeth around every junction.
      */
      tarmac: dropOntoRoads(
        createTerrainDisc(crossing.point.x, crossing.point.y, 0, Math.max(half, crossingOverlapRadius(
          corridorSection(primaryType).kerb, corridorSection(secondaryType).kerb, secondary - primary
        )), base),
        armPaths, crossing.point.x, crossing.point.y, base, 0.015
      ),
      markings: onRoads(
        createJunctionMarkings(built, half, approach), 0.03
      ),
      kerbs: onRoads(
        createJunctionKerbs(built, half, corridorSection('secondary').footwayWidth),
        KERB_HEIGHT
      )
    };
    /* eslint-disable-next-line react-hooks/exhaustive-deps --
       groundEpoch is not read here: it is the version of the module-level
       terrain these vertices are dropped onto, which the linter cannot see. */
  }, [crossing, network, half, approach, armPaths, base, groundEpoch]);

  useEffect(() => () => {
    tarmac.dispose();
    markings?.dispose();
    kerbs?.dispose();
  }, [tarmac, markings, kerbs]);

  return (
    <group position={[crossing.point.x, base, crossing.point.y]}>
      {/*
        Tarmac patch covering the overlap of the two carriageways.

        Draped over the ground like the kerbs and the paint beside it. It was a
        flat circleGeometry — a twenty-one metre disc held at the height of its
        own centre, which on this terrain is buried three quarters of a metre on
        the uphill side and floating over a metre on the downhill one. A circle
        is a fan of triangles about its centre, so the hillside cutting through
        it came out as the ring of radiating teeth around every junction.
      */}
      <mesh geometry={tarmac} receiveShadow>
        <meshStandardMaterial color="#5b5955" roughness={0.85} side={THREE.DoubleSide} {...groundLayer(GROUND_LAYER.junctionSurface)} {...surface('asphalt')} />
      </mesh>

      {/*
        Kerbed corners. What actually gives a crossroads its shape: the footway
        turns each corner on a radius and the tarmac is the rounded square left
        between them.
      */}
      {kerbs && (
        <mesh geometry={kerbs} receiveShadow>
          <meshStandardMaterial color="#8f8c86" roughness={0.9} side={THREE.DoubleSide} {...groundLayer(GROUND_LAYER.junctionKerb)} {...surface('concrete')} />
        </mesh>
      )}

      {/*
        Stop bars and crossings, drawn from the same figures the traffic model
        holds vehicles at — so the paint is where the simulation stops, not
        near it.
      */}
      {markings && (
        <mesh geometry={markings} receiveShadow>
          <meshStandardMaterial
            color="#e8e4d9"
            side={THREE.DoubleSide}
            {...surface('paint')}
            {...groundLayer(GROUND_LAYER.junctionPaint)}
          />
        </mesh>
      )}

      {arms.map(({ bearing, halfWidth, phase }, i) => (
        <SignalHead
          key={i}
          /*
            On the kerb beside the approach, so a driver waiting at the bar
            sees the head for their own arm. Which kerb that is follows the
            side of the road traffic keeps to — the same constant the stop bar
            and the arrows use, so the signal never ends up on the far side of
            the road from the traffic it controls.
          */
          position={[
            Math.cos(bearing) * stopBarDistance(half)
              - Math.sin(bearing) * approach * (halfWidth + 1.4),
            0,
            Math.sin(bearing) * stopBarDistance(half)
              + Math.cos(bearing) * approach * (halfWidth + 1.4)
          ]}
          bearing={bearing}
          reach={halfWidth}
          approach={approach}
          phase={phase}
        />
      ))}
    </group>
  );
}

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
    e.stopPropagation();
    setSelectedCrossing(selected ? null : crossing.key);
  };

  return (
    <group position={[crossing.point.x, base, crossing.point.y]}>
      {/* Hit target */}
      <mesh
        position={[0, ROAD_SURFACE_Y + 0.3, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        onClick={select}
        onPointerOver={(e) => { e.stopPropagation(); document.body.style.cursor = 'pointer'; }}
        onPointerOut={() => { document.body.style.cursor = 'auto'; }}
        visible={false}
      >
        <circleGeometry args={[radius, 24]} />
        <meshBasicMaterial />
      </mesh>

      <mesh
        position={[0, ROAD_SURFACE_Y + 0.25, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        raycast={() => null}
        visible={visible}
      >
        <ringGeometry args={[radius * 0.82, radius, 32]} />
        <meshBasicMaterial
          color={selected ? '#38bdf8' : '#94a3b8'}
          transparent
          opacity={selected ? 0.95 : 0.4}
          side={THREE.DoubleSide}
          depthTest={false}
        />
      </mesh>

      {/* Post, so the marker is visible from a low angle too. */}
      <mesh position={[0, 4, 0]} raycast={() => null} visible={visible}>
        <cylinderGeometry args={[0.25, 0.25, 8, 6]} />
        <meshBasicMaterial
          color={selected ? '#38bdf8' : '#94a3b8'}
          transparent
          opacity={selected ? 0.85 : 0.3}
          depthTest={false}
        />
      </mesh>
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
  const crossings = network.crossings;

  return (
    <group name="intersections">
      {crossings.map(crossing => (
        <group key={crossing.key}>
          {crossing.style === 'roundabout' && (
            <Roundabout crossing={crossing} network={network} />
          )}
          {crossing.style === 'signals' && (
            <SignalisedCrossing crossing={crossing} network={network} />
          )}
          <CrossingMarker
            crossing={crossing}
            network={network}
            selected={selectedCrossing === crossing.key}
            visible={showIntersections || selectedCrossing === crossing.key}
          />
        </group>
      ))}
    </group>
  );
}
