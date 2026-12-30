import { useMemo } from 'react';
import { useCityStore } from '../../store/cityStore';
import { BoxGeometry, BufferGeometry } from 'three';
import { Location, Road } from '../../types/city';
import {
  createRoadRibbon, createCentreLine, createSideRibbon, createEmbankment, createDeckSlab
} from '../../utils/roadGeometry';
import { corridorSection } from '../../utils/corridor';
import { elevationAt } from '../../utils/terrain';
import { useRoadNetwork } from '../../hooks/useRoadNetwork';
import { useAssignment } from '../../hooks/useAssignment';
import { congestionColour, worstSaturationByLink } from '../../utils/assignment';
import { structureSpans, pointAlong } from '../../utils/roadCrossings';
import { GROUND_LAYER, groundLayer } from '../../utils/groundLayers';
import { surface as pbr } from '../../render/surface';
import { NetworkRoad, RoadGaps, roadGaps, RoadNetwork } from '../../utils/roadNetwork';
import { JunctionsLayer } from './Junctions';
import { Instances, Merged } from '../optimized/Batched';
import { place, Placed } from '../../utils/place';
import { ROAD_SURFACE_Y, ROAD_MARKING_Y } from '../../utils/scale';

interface RoadsLayerProps {
  locations: Location[];
  roads: Road[];
}

/** Part of a street, in metres along it, and how full it is. */
interface Stretch { from: number; to: number; saturation: number }

/** Data colours are read off, so the overlay gets no texture. */
const PLAIN = {};

const BOX = new BoxGeometry(1, 1, 1);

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

const present = <T,>(value: T | null): value is T => value !== null;

/** Every street in the city, one draw call for each material. */
function Streets({ network, locations, congestion }: {
  network: RoadNetwork; locations: Location[]; congestion: Map<string, Stretch[]> | null
}) {
  /*
    Which ground this geometry is standing on.

    The ribbon's edges and its footways take their height from `elevationAt` —
    the *finished* ground, earthworks included. Regrading a road changes the
    path first and installs its cutting a moment later, in an effect, so
    keying only on the path left every regraded road's edges at heights
    measured before the excavation existed: up to three metres out, which is
    what tore the pavements away from the road.
  */
  const groundEpoch = useCityStore(s => s.groundEpoch);

  const { surfaces, markings, banks, footways, lanes } = useMemo(() => {
    const gapsByRoad = roadGaps(network, locations);
    const built = network.roads
      .filter(entry => entry.path.length >= 2)
      .map(entry => ({
        type: entry.road.type,
        ...streetShapes(entry, congestion?.get(entry.road.id) ?? null, gapsByRoad.get(entry.road.id) ?? NO_GAPS)
      }));

    // By road type, or with the overlay on by how full the stretch is.
    const surfaces = new Map<string, BufferGeometry[]>();
    for (const { type, surfaces: own } of built) {
      for (const { geometry, saturation } of own) {
        const key = congestion ? congestionColour(saturation) : type;
        surfaces.set(key, [...(surfaces.get(key) ?? []), geometry]);
      }
    }
    return {
      surfaces: [...surfaces],
      markings: built.map(b => b.markings).filter(present),
      banks: built.flatMap(b => b.banks).filter(present),
      footways: built.filter(b => b.type !== 'residential').flatMap(b => b.footways).filter(present),
      lanes: built.filter(b => b.type === 'residential').flatMap(b => b.footways).filter(present)
    };
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch is not read here: it is the version of the module-level
     terrain that `elevationAt` samples, which the linter cannot see. Without
     it this memo never notices the ground being excavated underneath it. */
  }, [network, locations, congestion, groundEpoch]);

  return (
    <>
      <Merged shapes={banks} receiveShadow>
        <meshStandardMaterial color="#7d8478" roughness={0.9} metalness={0} side={2} {...groundLayer(GROUND_LAYER.bank)} {...pbr('ground')} />
      </Merged>
      {/* Main streets have painted kerbs; a residential lane's are bare. */}
      <Merged shapes={footways} receiveShadow>
        <meshStandardMaterial color="#8f8c86" roughness={0.95} metalness={0} {...groundLayer(GROUND_LAYER.footway)} {...pbr('footway')} />
      </Merged>
      <Merged shapes={lanes} receiveShadow>
        <meshStandardMaterial color="#8f8c86" roughness={0.95} metalness={0} {...groundLayer(GROUND_LAYER.footway)} {...pbr('concrete')} />
      </Merged>

      {/*
        With the congestion overlay on, the tarmac is banded by how much of the
        road's capacity is in use — the way a traffic study is presented. The
        surface is deliberately flattened to matte here so the banding reads as
        data rather than as wet asphalt.

        Otherwise it is dry whatever the weather: the surface shader does the
        wetting and the snow, by slope.
      */}
      {surfaces.map(([key, shapes]) => (
        <Merged key={key} shapes={shapes} receiveShadow castShadow>
          <meshStandardMaterial
            {...groundLayer(GROUND_LAYER.road)}
            {...(congestion ? PLAIN : pbr(`road-${key as Road['type']}`))}
            color={congestion ? key : '#5b5955'}
            roughness={congestion ? 0.9 : 0.85}
            metalness={0}
          />
        </Merged>
      ))}

      <Merged shapes={markings} receiveShadow>
        <meshStandardMaterial {...groundLayer(GROUND_LAYER.centreLine)} color="#e8e4d9" {...pbr('paint')} />
      </Merged>
    </>
  );
}

const NO_GAPS: RoadGaps = { sides: [], banks: [], carriageway: [], raised: [], toeLimit: (_x, _z, _nx, _nz, reach) => reach };

/** Longest clear bay between piers before the deck wants another one. */
const BRIDGE_BAY = 32;

/** Depth of the deck structure below the running surface. */
const DECK_THICKNESS = 0.9;

/**
 * Piers and parapets for a bridged road.
 *
 * The deck itself is part of the road ribbon (the road's own points were raised
 * by elevatePath); this adds the structure that makes it read as a bridge
 * rather than a road inexplicably floating in the air.
 *
 * Scoped to the road's spans. It used to take every point with `y` above half a
 * metre, an *absolute* height, which is meaningless the moment the site has
 * real terrain: on ground running from −8 m to +12 m that caught eighty metres
 * of road lying flat on a hillside, and drew parapet walls and a pier along it.
 */
function bridgeParts(entry: NetworkRoad): { boxes: Placed[]; slabs: BufferGeometry[] } {
  const boxes: Placed[] = [];
  const slabs: BufferGeometry[] = [];
  const section = corridorSection(entry.road.type);

  // Where each of the road's own points falls along it, to pick out the
  // stretches that are on structure.
  const along = [0];
  for (let i = 1; i < entry.path.length; i++) {
    along.push(along[i - 1] + Math.hypot(
      entry.path[i].x - entry.path[i - 1].x,
      entry.path[i].z - entry.path[i - 1].z
    ));
  }

  for (const span of structureSpans(entry.path, entry.bridges)) {
    const deck = [
      pointAlong(entry.path, span.from),
      ...entry.path.filter((_, i) => along[i] > span.from && along[i] < span.to),
      pointAlong(entry.path, span.to)
    ];

    /*
      The structure under the span, sized to the whole corridor.

      Off the bridge the footway is carried by the embankment; over the span
      that embankment is gapped so the road below can pass, and nothing used
      to take its place. The deck was built to the carriageway alone, leaving
      the pavements cantilevered over nothing outside the parapet.
    */
    const slab = createDeckSlab(deck, section.edge, DECK_THICKNESS);
    if (slab) slabs.push(slab);

    /*
      A pier every bay or so — but never inside a crossing's opening, which
      is the whole gap the bridge exists to leave. A short single span gets
      none at all and simply bears on the embankment at either end, which is
      what a beam bridge does.
    */
    const bays = Math.max(1, Math.round((span.to - span.from) / BRIDGE_BAY));

    for (let bay = 1; bay < bays; bay++) {
      const at = span.from + ((span.to - span.from) * bay) / bays;
      if (span.crossings.some(c => Math.abs(at - c.at) < c.half)) continue;

      const p = pointAlong(entry.path, at);
      const ground = elevationAt(p.x, p.z);
      if (p.y - ground < 1) continue;

      const height = p.y - ground;
      boxes.push(
        { matrix: place([p.x, (p.y + ground) / 2, p.z], 0, [3.2, height, 3.2]), colour: '#98958e' },
        // A cap spreading under the deck.
        { matrix: place([p.x, p.y - 0.3, p.z], 0, [section.edge * 1.6, 0.6, 4.2]), colour: '#8d8a84' }
      );
    }

    /*
      A parapet along each side, at the edge of the corridor, outboard of the
      footway. At the kerb line it guarded the carriageway and left the
      pavement outside it, over the drop.
    */
    for (let i = 1; i < deck.length; i++) {
      const [prev, p] = [deck[i - 1], deck[i]];
      const dx = p.x - prev.x;
      const dz = p.z - prev.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      for (const side of [-1, 1]) {
        const out = (section.edge * side) / len;
        boxes.push({
          matrix: place(
            [(p.x + prev.x) / 2 + dz * out, (p.y + prev.y) / 2 + 0.55, (p.z + prev.z) / 2 - dx * out],
            Math.atan2(dx, dz), [0.25, 1.1, len]
          ),
          colour: '#b5b2ab'
        });
      }
    }
  }
  return { boxes, slabs };
}

function Bridges({ network }: { network: RoadNetwork }) {
  const groundEpoch = useCityStore(s => s.groundEpoch);
  const { boxes, slabs } = useMemo(() => {
    const parts = network.roads.map(bridgeParts);
    return { boxes: parts.flatMap(p => p.boxes), slabs: parts.flatMap(p => p.slabs) };
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     groundEpoch versions the module-level terrain that `elevationAt` reads,
     which the linter cannot see. Without it the piers keep the length they
     had over whatever ground was loaded when they were first built. */
  }, [network, groundEpoch]);

  return (
    <>
      <Merged shapes={slabs} castShadow receiveShadow>
        <meshStandardMaterial color="#a19e97" roughness={0.85} side={2} {...pbr('plaster')} />
      </Merged>
      <Instances geometry={BOX} placed={boxes} castShadow receiveShadow>
        <meshStandardMaterial roughness={0.87} {...pbr('plaster')} />
      </Instances>
    </>
  );
}

export function RoadsLayer({ locations, roads }: RoadsLayerProps) {

  /*
    Lay every street on the ground, then look for places two of them cross and
    lift one onto a bridge where asked. Both passes have to happen here
    rather than inside each road, because a crossing is a property of the pair.
  */
  const network = useRoadNetwork(locations, roads);

  // Volume/capacity per stretch, for the congestion overlay. Both directions
  // collapse to the worse of the two: it is a problem if either way is.
  const showCongestion = useCityStore(s => s.showCongestion);
  const assignment = useAssignment(locations, roads);
  const congestion = useMemo(() => {
    if (!showCongestion) return null;
    const worst = worstSaturationByLink(assignment);
    const byRoad = new Map<string, Stretch[]>();
    for (const link of network.links) {
      const stretch = { from: link.start, to: link.end, saturation: worst.get(link.id) ?? 0 };
      byRoad.set(link.roadId, [...(byRoad.get(link.roadId) ?? []), stretch]);
    }
    return byRoad;
  }, [showCongestion, assignment, network]);

  return (
    <>
      <Streets network={network} locations={locations} congestion={congestion} />
      <Bridges network={network} />
      <JunctionsLayer network={network} />
    </>
  );
}

