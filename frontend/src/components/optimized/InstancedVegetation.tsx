import { useDeferredValue, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { createNoise2D } from 'simplex-noise';
import seedrandom from 'seedrandom';
import { useCityStore } from '../../store/cityStore';
import { Location, Road } from '../../types/city';
import { onGround } from '../../utils/onGround';
import { useRoadNetwork } from '../../hooks/useRoadNetwork';
import { usePlots } from '../../hooks/usePlots';
import { distanceToFootprint, footprintOf } from '../../utils/buildingCollision';
import { Plot } from '../../utils/plots';
import { yardKind } from '../../utils/yards';
import { surfaceUniforms } from '../../render/surface';
import { elevationAt, GROUND_EXTENT, GROUND_SAMPLE, PAINTED_EXTENT, slopeAt, waterscape } from '../../utils/terrain';
import { hashUnit } from '../../utils/buildingDimensions';
import { parkOuterRadius } from '../../utils/roadGeometry';
import { GroundMask, paintGroundMask } from '../../render/groundMask';
import { Plant, PlantKind } from '../../render/foliage';
import { Plants } from './Plants';
import { GrassField } from './GrassField';


/**
 * Plant everything that is not on a street.
 *
 * Seeded, so the woods are the same every time a project is opened, and tested
 * one by one against what is built - adding a building clears the trees on its
 * plot and leaves the rest where they were.
 */
function plant(mask: GroundMask, locations: Location[], plots: Plot[]): Record<PlantKind, Plant[]> {
  const out: Record<PlantKind, Plant[]> = { broadleaf: [], columnar: [], bush: [] };
  // Woodland reaches this far out; beyond it haze hides single trees.
  const WILD_EXTENT = PAINTED_EXTENT * 0.6875;
  // Kept clearer than this round the middle, so the city itself stays visible.
  const TOWN = PAINTED_EXTENT * 0.2125;
  // Thinner over a bigger site: a ward's woods at a district's density would be a hundred thousand trees.
  const stretch = PAINTED_EXTENT / 1600;
  const rng = seedrandom('planting');
  const wood = createNoise2D(seedrandom('woodland'));

  const put = (kind: PlantKind, x: number, z: number, scale: number) => {
    // Every draw is taken whether or not the plant is, or one new building
    // would shift the random sequence and replant the entire site.
    const turn = rng() * Math.PI * 2;
    const tint = rng();
    if (mask.blocked(x, z) || mask.blocked(x + 3, z) || mask.blocked(x - 3, z) || mask.blocked(x, z + 3) || mask.blocked(x, z - 3)) return;
    // Sunk slightly, so a trunk on a slope has no gap under its downhill side.
    out[kind].push({ x, z, y: elevationAt(x, z) - 0.15, scale, turn, tint });
  };

  for (let i = 0; i < 9000 * stretch; i++) {
    const x = (rng() - 0.5) * 2 * WILD_EXTENT;
    const z = (rng() - 0.5) * 2 * WILD_EXTENT;
    const chance = rng();
    const size = rng();
    const isBush = rng() < 0.45;
    // Woods gather in clumps and thin out on steep ground and towards town.
    const clump = wood(x * 0.0032, z * 0.0032) * 0.7 + wood(x * 0.013, z * 0.013) * 0.3;
    const town = Math.min(1, Math.max(0.10, (Math.hypot(x, z) - TOWN) / 260));
    const density = Math.max(0, clump * 1.25 + 0.10) * town * (slopeAt(x, z) > 0.3 ? 0.35 : 1);
    if (chance > density) continue;
    if (isBush) put('bush', x, z, 0.8 + size * 1.1);
    else put('broadleaf', x, z, 0.75 + size * 0.75);
  }

  // Trees come down to drink.
  const water = waterscape();
  for (let i = 0; water && i < 1500 * stretch; i++) {
    const x = (rng() - 0.5) * 2 * WILD_EXTENT;
    const z = (rng() - 0.5) * 2 * WILD_EXTENT;
    const size = rng();
    const n = Math.sqrt(water.shore.length);
    const node = Math.round((z + GROUND_EXTENT / 2) / GROUND_SAMPLE) * n + Math.round((x + GROUND_EXTENT / 2) / GROUND_SAMPLE);
    const shore = water.shore[node];
    if (shore === undefined || shore > -6 || shore < -34) continue;
    put(size < 0.4 ? 'bush' : 'broadleaf', x, z, 0.8 + size * 0.5);
  }

  // Garden trees: one towards each corner of the plot, where there is room.
  for (const { ring, building } of plots) {
    if (!building || yardKind(building) !== 'garden') continue;
    const seed = seedrandom(building.id);
    const box = footprintOf(building);
    const middle = [0, 1].map(axis => ring.reduce((n, p) => n + (axis ? p.z : p.x), 0) / ring.length);
    for (const corner of ring) {
      const away = Math.hypot(corner.x - middle[0], corner.z - middle[1]) || 1;
      const inward = 5.5 + seed() * 2;
      const x = corner.x + ((middle[0] - corner.x) / away) * inward;
      const z = corner.z + ((middle[1] - corner.z) / away) * inward;
      const size = seed();
      if (distanceToFootprint(x, z, box) > 4.5) put(size < 0.35 ? 'columnar' : 'broadleaf', x, z, 0.55 + size * 0.3);
    }
  }

  const parks = locations.filter(l => l.type === 'Park');
  for (const park of parks) {
    const seed = seedrandom(park.id);
    const [px, , pz] = park.position;
    const outer = parkOuterRadius(park, parks);
    for (let i = 0; i < 22; i++) {
      const angle = (i / 22) * Math.PI * 2 + seed() * 0.2;
      // An avenue round the path, and loose groups on the lawn inside it.
      const radius = i % 2 === 0 ? outer - 4.5 : 11 + seed() * (outer - 19);
      put(i % 2 === 0 ? 'columnar' : 'broadleaf', px + Math.cos(angle) * radius, pz + Math.sin(angle) * radius, 0.75 + seed() * 0.3);
    }
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      put('bush', px + Math.cos(angle) * 9.6, pz + Math.sin(angle) * 9.6, 0.55 + hashUnit(`${park.id}${i}`) * 0.2);
    }
  }
  return out;
}

export function InstancedVegetation(city: { locations: Location[]; roads: Road[] }) {
  // Planted in a turn of its own, after the edit itself is on screen.
  const locations = useDeferredValue(onGround(city.locations));
  const roads = useDeferredValue(city.roads);
  const network = useRoadNetwork(locations, roads);
  const plots = usePlots(locations, roads);
  const graphics = useCityStore(s => s.graphics);
  const showGeoMap = useCityStore(s => s.showGeoMap);
  /*
    Rebuilt when the ground changes, not only when the layout does: trees stand
    on `elevationAt`, and loading real terrain or water moves it.
  */
  const groundEpoch = useCityStore(s => s.groundEpoch);

  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch versions the module-level ground the mask reads water from. */
  const mask = useMemo(() => paintGroundMask(network, locations, plots), [network, locations, plots, groundEpoch]);
  const plants = useMemo(() => plant(mask, locations, plots), [mask, locations, plots]);

  // One picture for the ground to paint plots from and the grass to avoid.
  useEffect(() => {
    const texture = new THREE.CanvasTexture(mask.canvas);
    texture.flipY = false;
    texture.anisotropy = 4;
    surfaceUniforms.uPlots.value = texture;
    surfaceUniforms.uPlotsSide.value = PAINTED_EXTENT;
    return () => { surfaceUniforms.uPlots.value = null; texture.dispose(); };
  }, [mask]);

  // The map has its own woods; ours would float over it.
  if (showGeoMap) return null;
  return (
    <group name="vegetation">
      {(Object.keys(plants) as PlantKind[]).map(kind => (
        <Plants key={kind} kind={kind} plants={plants[kind]} />
      ))}
      {graphics === 'high' && <GrassField />}
    </group>
  );
}
