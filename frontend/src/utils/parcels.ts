import { Location, Road } from '../types/city';
import { KeepOut } from './buildingCollision';
import { getEffectiveDimensions, turned } from './buildingDimensions';
import { RoadNetwork, roadKeepOuts } from './roadNetwork';
import { cityPlots, facing, Plot } from './plots';
import { Parcel } from './zoning';
import { Grid } from './grid';
import { keepOutGrid } from './streets';

/**
 * Working out where one plot of land ends and the next begins.
 *
 * A building in a block stands on one of its plots (plots.ts). Outside any
 * block there is no such line to go by, so land there belongs to the building
 * nearest it, up to the kerb. That is roughly how a block subdivides in practice, and — crucially —
 * it makes parcel area depend on layout. Move two buildings apart and both get
 * more land and more floorspace; crowd them and the code starts to bind. The
 * geometry of the plan drives the numbers, which is the whole point.
 */

/** Widest a single plot may get, metres from centre to boundary. */
const MAX_HALF_EXTENT = 60;

/** Narrowest, so a hemmed-in building still has *some* land recorded. */
const MIN_HALF_EXTENT = 5;

/** Step used when growing a boundary outward, metres. */
const STEP = 1;

const DIRECTIONS = [
  { name: 'east' as const, dx: 1, dz: 0 },
  { name: 'west' as const, dx: -1, dz: 0 },
  { name: 'south' as const, dx: 0, dz: 1 },
  { name: 'north' as const, dx: 0, dz: -1 }
];

/** Does this point fall inside any road corridor? */
function onRoad(x: number, z: number, keepOuts: KeepOut[]): boolean {
  for (const keep of keepOuts) {
    if (Math.hypot(x - keep.x, z - keep.z) < keep.radius) return true;
  }
  return false;
}

/**
 * How far the land runs in one direction before it hits a road or a
 * neighbour's claim.
 *
 * The neighbour test is a half-way rule: land is the nearer building's. Walking
 * out in steps rather than solving it analytically because the boundary is the
 * first of several unrelated constraints to bite, and the answer only needs to
 * be good to about a metre.
 */
function reachIn(
  from: Location,
  direction: { dx: number; dz: number },
  others: Location[],
  keepOuts: KeepOut[]
): number {
  const originX = from.position[0];
  const originZ = from.position[2];

  for (let distance = MIN_HALF_EXTENT; distance <= MAX_HALF_EXTENT; distance += STEP) {
    const x = originX + direction.dx * distance;
    const z = originZ + direction.dz * distance;

    if (onRoad(x, z, keepOuts)) return distance - STEP;

    for (const other of others) {
      const dx = x - other.position[0];
      const dz = z - other.position[2];
      // Closer to a neighbour than to its own building: past the halfway line.
      if (Math.hypot(dx, dz) < distance) return distance - STEP;
    }
  }

  return MAX_HALF_EXTENT;
}

/**
 * The plot of a building outside any block.
 *
 * Deliberately not centred on the building: a plot squeezed on one side and
 * open on the other is the normal case, and centring would throw away the
 * asymmetry that decides where the building can actually sit.
 */
export function parcelFor(
  location: Location,
  locations: Location[],
  keepOuts: KeepOut[]
): Parcel {
  // Nothing further off than this can have a say in where the land ends.
  const near = (x: number, z: number, reach: number) =>
    Math.hypot(x - location.position[0], z - location.position[2]) < MAX_HALF_EXTENT + reach;
  const others = locations.filter(l => l.id !== location.id && near(l.position[0], l.position[2], MAX_HALF_EXTENT));
  const land = keepOuts.filter(k => near(k.x, k.z, k.radius));

  const reach = {
    east: reachIn(location, DIRECTIONS[0], others, land),
    west: reachIn(location, DIRECTIONS[1], others, land),
    south: reachIn(location, DIRECTIONS[2], others, land),
    north: reachIn(location, DIRECTIONS[3], others, land)
  };

  const width = reach.east + reach.west;
  const depth = reach.north + reach.south;

  /*
    The frontage is whichever boundary the road is nearest — the side the plot
    is addressed from, and so the one that takes the deeper setback. Shortest
    reach wins, because the road is what stopped the land growing that way.
  */
  const frontage = (Object.entries(reach) as Array<[Parcel['frontage'], number]>)
    .reduce((best, entry) => (entry[1] < best[1] ? entry : best))[0];

  return {
    x: location.position[0] + (reach.east - reach.west) / 2,
    z: location.position[2] + (reach.south - reach.north) / 2,
    width,
    depth,
    frontage
  };
}

/** The land a building has when it stands on one of a block's plots. */
function parcelOn({ ring, area }: Plot, building: Location, streets: Road[]): Parcel {
  // Measured the way the building stands, as its width and depth are.
  const { angle } = getEffectiveDimensions(building);
  const own = ring.map(p => turned(-angle, p.x, p.z));
  const xs = own.map(p => p[0]);
  const zs = own.map(p => p[1]);
  const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const [x, z] = turned(angle, (minX + maxX) / 2, (minZ + maxZ) / 2);
  return {
    x, z, width: maxX - minX, depth: maxZ - minZ, area, angle,
    frontage: (['south', 'east', 'north', 'west'] as const)[facing(building, streets)]
  };
}

/** One building's land, given the city's plots, without working out the rest. */
export function parcelOf(
  location: Location,
  locations: Location[],
  network: RoadNetwork,
  plots: Plot[]
): Parcel {
  const plot = plots.find(p => p.building?.id === location.id);
  return plot ? parcelOn(plot, location, network.roads.map(r => r.road)) : parcelFor(location, locations, roadKeepOuts(network));
}

/** Every building's plot, sharing one road-corridor computation. */
export function parcelsFor(
  locations: Location[],
  network: RoadNetwork
): Map<string, Parcel> {
  const keepOuts = roadKeepOuts(network);
  const parcels = new Map<string, Parcel>();

  const streets = network.roads.map(r => r.road);
  for (const plot of cityPlots(network, locations)) {
    if (plot.building) parcels.set(plot.building.id, parcelOn(plot, plot.building, streets));
  }
  // Filed by place: a ward's ten thousand buildings against its eighty thousand
  // stretches of street, each with each, took half a minute.
  const land = keepOutGrid(keepOuts);
  const buildings = new Grid<Location>(60);
  for (const l of locations) buildings.add(l, l.position[0], l.position[2]);
  for (const location of locations) {
    if (parcels.has(location.id)) continue;
    const [x, , z] = location.position;
    const reach = MAX_HALF_EXTENT * 2;
    parcels.set(location.id, parcelFor(location, buildings.around(x, z, reach), land.around(x, z, MAX_HALF_EXTENT)));
  }

  return parcels;
}

/** Convenience for callers that hold raw city data rather than a network. */
export type ParcelInputs = { locations: Location[]; roads: Road[] };
