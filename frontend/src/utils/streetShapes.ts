import { Location, Road } from '../types/city';
import { corridorSection } from './corridor';
import { getEffectiveDimensions } from './buildingDimensions';
import { boxOf, Grid } from './grid';
import { structureSpans } from './roadCrossings';
import { createCentreLine, createEmbankment, createRoadRibbon, createSideRibbon } from './roadGeometry';
import { NetworkRoad, RoadGaps, roadGaps, RoadNetwork } from './roadNetwork';
import { ROAD_MARKING_Y, ROAD_SURFACE_Y } from './scale';

/** Part of a street, in metres along it, and how full it is. */
export interface Stretch { from: number; to: number; saturation: number }

/**
 * The shapes one street is made of.
 *
 * @param congestion volume over capacity for each stretch, or null with the
 *   overlay off.
 * @param gaps stretches where another road at the same level owns the ground:
 *   the footways, centre line and banks stop there, and at a building the
 *   lesser road's carriageway too. See roadGaps.
 */
function streetShapes({ road, path, bridges }: NetworkRoad, congestion: Stretch[] | null, gaps: RoadGaps) {
  const section = corridorSection(road.type);
  const sides = [1, -1] as const;
  // `null` height means "use each point's own y", so a road that has been
  // lifted over a crossing carries its deck profile into the geometry.
  return {
    // One ribbon, or one per stretch with the overlay on: each is the whole
    // street with everything but its own stretch left out.
    surfaces: (congestion ?? [{ from: 0, to: Infinity, saturation: 0 }]).flatMap(({ from, to, saturation }) => {
      const geometry = createRoadRibbon(
        path, section.carriagewayWidth, null, [...gaps.carriageway, [-1, from], [to, Infinity]], gaps.raised
      );
      return geometry ? [{ geometry, saturation }] : [];
    }),
    markings: road.type === 'residential'
      ? null
      : createCentreLine(path, ROAD_MARKING_Y - ROAD_SURFACE_Y, undefined, undefined, undefined, gaps.sides),
    /*
      The bank holding the road up where it has been graded above the ground.
      Null on a road that lies on the ground, which is most of them.

      Only a bridge's span stands on piers; its approach ramps are ninety metres
      of embankment either side, as any road climbing to a bridge is. Banking
      the whole road filled in the gap the bridge exists to leave and buried the
      road beneath it — and leaving the whole road unbanked was no better, since
      the ramps then ran through the air on nothing.
    */
    banks: sides.map(side => createEmbankment(
      path,
      section.edge * side,
      section.batter,
      [...structureSpans(path, bridges).map(span => [span.from, span.to] as [number, number]), ...gaps.banks],
      gaps.toeLimit
    )),
    /*
      A footway each side, sized to the road it serves: a residential lane
      gets a domestic pavement, an arterial one sized for the crowds an
      arterial carries.

      Two ribbons beside the carriageway rather than one slab beneath it.
      The single-slab version spanned the whole corridor and only showed at
      the margins because it sat *below* the tarmac — so the moment it was
      raised to kerb height it covered the road and turned every street
      grey. Separate ribbons can stand a kerb proud of the carriageway,
      which is what a pavement does, without ever overlapping it.
    */
    footways: sides.map(side => createSideRibbon(
      path, section.kerb * side, section.edge * side, section.kerbHeight, gaps.sides
    ))
  };
}

type Built = ReturnType<typeof streetShapes> & { type: Road['type'] };

/** How far from a street something can stand and still shape its banks and gaps, metres. */
const STREET_REACH = 60;

const written = new WeakMap<Location, { text: string; out: number }>();

let kept: { epoch: number; streets: Map<string, { from: string; built: Built }> } = { epoch: NaN, streets: new Map() };

/**
 * The shapes of every street, made again only for those an edit came near.
 *
 * An edit gives a new network, but nearly every street in it runs exactly where
 * it did, past the same streets and buildings.
 *
 * @param epoch which version of the ground they stand on
 */
export function streetsBuilt(
  network: RoadNetwork, locations: Location[], congestion: Map<string, Stretch[]> | null, epoch: number
): Built[] {
  const things = new Grid<string>(100);
  const roads = network.roads.filter(entry => entry.path.length >= 2);
  const boxes = roads.map(entry => {
    const { x0, z0, x1, z1 } = boxOf(entry.road.path);
    // A street may be routed off its drawn line, round a roundabout.
    const [w, n, e, s] = [x0 - STREET_REACH, z0 - STREET_REACH, x1 + STREET_REACH, z1 + STREET_REACH];
    things.add(JSON.stringify([
      entry.road.id, entry.road.type, entry.fromId, entry.toId, entry.path.map(p => [p.x, p.y, p.z])
    ]), x0, z0, x1, z1);
    return [w, n, e, s] as const;
  });
  for (const { point: { x, y }, ...c } of network.crossings) things.add(JSON.stringify([x, y, c]), x, y);
  for (const location of locations) {
    const { position: [x, , z], design, type, id } = location;
    let own = written.get(location);
    if (!own) {
      const { width, depth } = getEffectiveDimensions(location);
      written.set(location, own = { text: JSON.stringify([id, x, z, type, design]), out: Math.hypot(width, depth) / 2 });
    }
    const { text, out } = own;
    things.add(text, x - out, z - out, x + out, z + out);
  }

  const last = kept.epoch === epoch ? kept.streets : new Map<string, { from: string; built: Built }>();
  const from = roads.map((entry, i) =>
    `${things.near(...boxes[i]).join()}|${JSON.stringify(congestion?.get(entry.road.id) ?? null)}`);
  const changed = roads.filter((entry, i) => last.get(entry.road.id)?.from !== from[i]);
  const gaps = roadGaps(network, locations, changed);
  const streets = new Map(roads.map((entry, i) => {
    const own = gaps.get(entry.road.id);
    return [entry.road.id, own ? {
      from: from[i],
      built: { type: entry.road.type, ...streetShapes(entry, congestion?.get(entry.road.id) ?? null, own) }
    } : last.get(entry.road.id)!];
  }));
  kept = { epoch, streets };
  return [...streets.values()].map(s => s.built);
}
