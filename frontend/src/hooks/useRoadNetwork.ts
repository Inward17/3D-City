import { useEffect, useMemo } from 'react';
import { Location, Road } from '../types/city';
import { useCityStore } from '../store/cityStore';
import { buildRoadNetwork, RoadNetwork, withBuildings } from '../utils/roadNetwork';
import { onGround } from '../utils/onGround';
import type { CrossingStyle } from '../utils/roadCrossings';

/**
 * The road network, resolved once for whoever needs it.
 *
 * Every consumer must see the *same* geometry. This has gone wrong three times
 * now, each time because two places built the network independently:
 *
 *   1. the ribbons had a decorative wobble while vehicles drove straight,
 *   2. the two were recomputed separately and drifted,
 *   3. the vehicle layer omitted the crossing styles argument, so it resolved
 *      every crossing as at-grade and drove cars underneath a raised bridge
 *      deck that the road layer had lifted.
 *
 * Reading the styles from the store here means a caller cannot forget them.
 */

/*
  Routing the whole network costs a few milliseconds, and useMemo is per
  component instance — so each call site paid it again on every design change.
  With four consumers that was most of a frame budget spent recomputing an
  identical answer. One shared slot, compared by reference (the store hands out
  stable arrays between updates), collapses them back to a single run.
*/
let cache: {
  locations: Location[];
  roads: Road[];
  styles: Record<string, string>;
  graded: string[];
  /** Which version of the ground this was routed over. */
  epoch: number;
  result: RoadNetwork;
} | null = null;

/** The network of this city, built again only if it is not the last one asked for. */
export function networkFor(
  buildings: Location[], roads: Road[], styles: Record<string, CrossingStyle>, graded: string[], epoch: number
): RoadNetwork {
  const locations = onGround(buildings);
  const streets = cache?.roads === roads && cache.styles === styles && cache.graded === graded && cache.epoch === epoch
    ? cache : null;
  if (streets?.locations !== locations) {
    cache = {
      locations, roads, styles, graded, epoch,
      result: (streets && withBuildings(streets.result, streets.locations, locations))
        ?? buildRoadNetwork(locations, roads, styles, graded)
    };
  }
  return cache!.result;
}

export function useRoadNetwork(locations: Location[], roads: Road[]): RoadNetwork {
  const crossingStyles = useCityStore(s => s.crossingStyles);
  // Regrading rewrites a road's vertical profile, so a network built before it
  // was applied is as stale as one built over the wrong terrain.
  const gradedRoads = useCityStore(s => s.gradedRoads);
  /*
    The *natural* epoch, not the finished one. Roads are routed over untouched
    ground and their earthworks are derived from the result, so keying on the
    finished ground would have the roads and their own excavations invalidating
    each other without ever settling.
  */
  const epoch = useCityStore(s => s.terrainEpoch);
  const applyEarthworks = useCityStore(s => s.applyEarthworks);

  const network = useMemo(
    () => networkFor(locations, roads, crossingStyles, gradedRoads, epoch),
    [locations, roads, crossingStyles, gradedRoads, epoch]
  );

  /*
    Dig the cuttings the graded roads need.

    In an effect rather than in the memo above: installing earthworks changes
    the ground, and changing the ground during a render that is computing the
    roads is how the two end up fighting. Idempotent, so the repeat calls from
    every consumer of this hook cost one comparison each.
  */
  useEffect(() => applyEarthworks(network.earthworks), [network, applyEarthworks]);

  return network;
}
