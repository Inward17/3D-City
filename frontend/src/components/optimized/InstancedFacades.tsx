import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { useCityStore } from '../../store/cityStore';
import { useSun } from '../../hooks/useSun';
import type { Location, Road } from '../../types/city';
import { usePlots } from '../../hooks/usePlots';
import { facing, Plot, Turn } from '../../utils/plots';
import { gardenWall } from '../../utils/yards';
import { facadeOf, FacadePart, FacadeWindow, litShare } from '../../utils/facade';
import { surface, surfaceUniforms } from '../../render/surface';
import type { Tile } from '../../utils/tiles';
import { useTiles } from '../../hooks/useTiles';
import { Within } from './Tiles';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * A window's frame, one unit wide and high, standing proud of the wall with a
 * sill and a mullion. The glass sits back inside it, which is what gives a
 * facade its depth: every pane is in the shade of its own reveal.
 */
function frameGeometry(): THREE.BufferGeometry {
  const bar = (x: number, y: number, z: number, sx: number, sy: number, sz: number) =>
    new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z);
  return mergeGeometries([
    bar(-0.5, 0, 0.09, 0.07, 1.06, 0.18), bar(0.5, 0, 0.09, 0.07, 1.06, 0.18),
    bar(0, 0.5, 0.09, 1.07, 0.06, 0.18), bar(0, 0, 0.06, 0.035, 1, 0.1),
    bar(0, -0.53, 0.15, 1.2, 0.06, 0.34)
  ]);
}

const FRAME = frameGeometry();
const GLASS = new THREE.PlaneGeometry(1, 1).translate(0, 0, 0.03);
const BOX = new THREE.BoxGeometry(1, 1, 1);
const TANK = new THREE.CylinderGeometry(0.5, 0.52, 1, 16).toNonIndexed();

/** Glass that reflects the sky, with a lit room behind some of it at night. */
function patchGlass(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.uNoise = surfaceUniforms.uNoise;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec4 aRoom;\nvarying vec4 vRoom;\nvarying vec2 vPane;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoom = aRoom;\nvPane = uv;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform sampler2D uNoise;\nvarying vec4 vRoom;\nvarying vec2 vPane;')
    .replace('#include <normal_fragment_maps>', /* glsl */ `
      #include <normal_fragment_maps>
      // No two panes hang quite true, so each mirrors a slightly different sky.
      normal = normalize(normal + (fract(vRoom.a * vec3(17.3, 31.7, 53.1)) - 0.5) * 0.035);
    `)
    .replace('#include <emissivemap_fragment>', /* glsl */ `
      #include <emissivemap_fragment>
      {
        // A blind drawn part way, and a ceiling light above darker furniture.
        float blind = step(1.0 - fract(vRoom.a * 7.7) * 0.7, vPane.y);
        float room = mix(0.35, 1.0, smoothstep(0.0, 0.95, vPane.y));
        room *= 0.7 + 0.6 * texture2D(uNoise, vPane * 0.13 + vRoom.a * 9.0).r;
        totalEmissiveRadiance += vRoom.rgb * mix(room, 0.62, blind);
      }
    `);
}

const LAMPS = ['#ffcf8a', '#ffdca8', '#ffc070', '#dfe8ff', '#fff0d0'].map(c => new THREE.Color(c));

/** How far off frames and sills are thinner than a pixel, and roof tanks and ledges, metres. */
const FRAMES_SEEN = 350;
const PARTS_SEEN = 1100;

interface Front { windows: FacadeWindow[]; parts: FacadePart[]; location: Location; turn: Turn }

function Windows({ tile }: { tile: Tile<Front> }) {
  const windows = useMemo(() => tile.items.map(f => f.windows), [tile]);
  const locations = useMemo(() => tile.items.map(f => f.location), [tile]);
  const glass = useRef<THREE.InstancedMesh>(null);
  const frame = useRef<THREE.InstancedMesh>(null);
  const timeOfDay = useCityStore(s => s.timeOfDay);
  const { lampsOn } = useSun();
  const graphics = useCityStore(s => s.graphics);
  const count = windows.reduce((n, w) => n + w.length, 0);

  const geometry = useMemo(() => {
    const g = GLASS.clone();
    g.setAttribute('aRoom', new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, count) * 4), 4));
    return g;
  }, [count]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  useLayoutEffect(() => {
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const facing = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (const mesh of [glass.current, frame.current]) {
      if (!mesh) continue;
      windows.flat().forEach((w, i) => {
        // The frame's depth is in metres whatever the size of the opening.
        matrix.compose(position.set(w.x, w.y, w.z), facing.setFromAxisAngle(UP, w.angle), scale.set(w.width, w.height, 1));
        mesh.setMatrixAt(i, matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }, [windows, graphics]);

  /*
    Which rooms are lit is each pane's own fixed draw against how many should
    be at this hour, so dragging the clock turns lights on and off one by one
    instead of reshuffling them all.
  */
  useEffect(() => {
    const room = geometry.getAttribute('aRoom') as THREE.InstancedBufferAttribute;
    let i = 0;
    windows.forEach((own, b) => {
      const share = litShare(locations[b].type, timeOfDay, lampsOn);
      for (const w of own) {
        const lamp = LAMPS[Math.floor(w.draw * 97) % LAMPS.length];
        const strength = w.draw < share ? (lampsOn ? 1.7 + ((w.draw * 31) % 1) * 1.7 : 0.35) : 0;
        room.setXYZW(i++, lamp.r * strength, lamp.g * strength, lamp.b * strength, w.draw);
      }
    });
    room.needsUpdate = true;
  }, [geometry, windows, locations, timeOfDay, lampsOn]);

  if (count === 0) return null;
  return (
    <>
      <instancedMesh key={`glass-${count}`} ref={glass} args={[geometry, undefined, count]}>
        <meshStandardMaterial
          color="#64747f" metalness={0.72} roughness={0.07} envMapIntensity={1.15}
          onBeforeCompile={patchGlass} customProgramCacheKey={() => 'glass'}
        />
      </instancedMesh>
      {graphics === 'high' && (
        <Within tile={tile} reach={FRAMES_SEEN}>
        <instancedMesh key={`frame-${count}`} ref={frame} args={[FRAME, undefined, count]} receiveShadow>
          <meshStandardMaterial color="#d8d5cd" roughness={0.6} metalness={0.1} />
        </instancedMesh>
        </Within>
      )}
    </>
  );
}

function Parts({ parts, shape }: { parts: FacadePart[]; shape: FacadePart['shape'] }) {
  const own = useMemo(() => parts.filter(p => p.shape === shape), [parts, shape]);
  const tiles = useTiles(own, p => [p.x, p.z]);
  return <>{tiles.map(tile => <Within key={tile.key} tile={tile} reach={PARTS_SEEN}><PartsTile own={tile.items} shape={shape} /></Within>)}</>;
}

function PartsTile({ own, shape }: { own: FacadePart[]; shape: FacadePart['shape'] }) {
  const ref = useRef<THREE.InstancedMesh>(null);

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const turn = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    // Tilted first, then turned, so a panel leans the way its building faces.
    const angles = new THREE.Euler(0, 0, 0, 'YXZ');
    const colour = new THREE.Color();
    own.forEach((p, i) => {
      turn.setFromEuler(angles.set(p.tilt ?? 0, p.turn ?? 0, 0));
      mesh.setMatrixAt(i, matrix.compose(position.set(p.x, p.y, p.z), turn, scale.set(p.sx, p.sy, p.sz)));
      mesh.setColorAt(i, colour.set(p.colour));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [own]);

  if (own.length === 0) return null;
  return (
    <instancedMesh
      key={`${shape}-${own.length}`} ref={ref} args={[shape === 'box' ? BOX : TANK, undefined, own.length]}
      castShadow receiveShadow
    >
      <meshStandardMaterial roughness={shape === 'box' ? 0.82 : 0.5} {...surface('plaster')} />
    </instancedMesh>
  );
}

/** Every building's detail, in four draw calls a tile. */
export function InstancedFacades({ locations, roads }: { locations: Location[]; roads: Road[] }) {
  const plots = usePlots(locations, roads);
  // Buildings stand on the ground, so new ground moves everything on them.
  const groundEpoch = useCityStore(s => s.groundEpoch);
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch versions the module-level ground facadeOf measures from. */
  const kept = useMemo(() => ({ fronts: new WeakMap<Location, Front>(), walls: new WeakMap<Plot, FacadePart[]>() }), [groundEpoch]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- which way a building faces is by these streets.
  const turns = useMemo(() => new WeakMap<Location, Turn>(), [roads]);
  const turnOf = useCallback((l: Location) => {
    let turn = turns.get(l);
    if (turn === undefined) turns.set(l, turn = facing(l, roads));
    return turn;
  }, [turns, roads]);

  // Made again only for a building that changed, or that a street edit turned round.
  const facades = useMemo(() => locations.map(location => {
    const turn = turnOf(location);
    let front = kept.fronts.get(location);
    if (front?.turn !== turn) kept.fronts.set(location, front = { ...facadeOf(location, turn), location, turn });
    return front;
  }), [locations, turnOf, kept]);
  const walls = useMemo(() => plots.flatMap(plot => {
    if (!plot.building) return [];
    let wall = kept.walls.get(plot);
    if (!wall) kept.walls.set(plot, wall = gardenWall(plot, turnOf(plot.building)));
    return wall;
  }), [plots, turnOf, kept]);
  const fronts = useTiles(facades, ({ location: { position: [x, , z] } }) => [x, z]);
  const parts = useMemo(() => [...facades.flatMap(f => f.parts), ...walls], [facades, walls]);

  return (
    <group name="facades">
      {fronts.map(tile => <Windows key={tile.key} tile={tile} />)}
      <Parts parts={parts} shape="box" />
      <Parts parts={parts} shape="tank" />
    </group>
  );
}
