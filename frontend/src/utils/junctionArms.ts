import { Crossing } from './roadCrossings';
import { RoadNetwork } from './roadNetwork';
import { Arm } from './junctionMarkings';
import { corridorSection } from './corridor';
import { LANES_PER_DIRECTION } from './assignment';
import { roadBearingAt } from './signalStops';
import { nearestOnStreet, streetLength } from './streets';

/** How far a street must run on past a junction to be an arm of it. */
const ARM_REACH = 20;

export interface JunctionArms {
  /** One for each way out of the junction. Phase 0 is the primary road's. */
  arms: Array<Arm & { phase: 0 | 1 }>;
  /** Bearing of each road through it, whichever way it was drawn. */
  primary: number;
  secondary: number;
}

/**
 * The ways out of a junction: four at a crossroads, three where a street ends
 * on another. An arm drawn where no street goes put a stop line, a signal and a
 * gap in the kerb on the far side of every T-junction.
 */
export function junctionArms(crossing: Crossing, network: RoadNetwork): JunctionArms {
  const { x, y: z } = crossing.point;
  const primary = roadBearingAt(network, crossing.primaryId, x, z) ?? 0;
  const secondary = roadBearingAt(network, crossing.secondaryId, x, z) ?? primary + Math.PI / 2;

  const armsOf = (roadId: string, bearing: number, phase: 0 | 1) => {
    const road = network.roads.find(r => r.road.id === roadId)?.road;
    const type = road?.type ?? 'secondary';
    const { along } = road ? nearestOnStreet(road.path, x, z) : { along: Infinity };
    const ahead = road ? streetLength(road.path) - along : Infinity;
    const arm = (towards: number) => ({
      bearing: towards, halfWidth: corridorSection(type).kerb, edge: corridorSection(type).edge, lanes: LANES_PER_DIRECTION[type] ?? 1, phase
    });
    return [
      ...(ahead >= ARM_REACH ? [arm(bearing)] : []),
      ...(along >= ARM_REACH ? [arm(bearing + Math.PI)] : [])
    ];
  };

  return {
    arms: [...armsOf(crossing.primaryId, primary, 0), ...armsOf(crossing.secondaryId, secondary, 1)],
    primary,
    secondary
  };
}
