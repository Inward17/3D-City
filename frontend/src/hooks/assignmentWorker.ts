import { Demand, demandOver, Link, solve, Solution } from '../utils/assignment';
import type { Location } from '../types/city';
import type { TripGraph } from '../utils/tripModel';

export interface Question {
  links: Link[];
  graph: TripGraph;
  locations: Location[];
  hour: number;
  occupantsPerVehicle: number;
  rate: number;
}
export interface Answer { demand: Demand[]; solution: Solution }

/** Who goes where, and by which streets once they have all had their say. */
export function answer({ links, graph, locations, hour, occupantsPerVehicle, rate }: Question): Answer {
  const demand = demandOver(graph, locations, hour, occupantsPerVehicle, rate);
  return { demand, solution: solve(links, demand) };
}

// A ward takes seconds to settle; here the page stays usable meanwhile.
if (typeof document === 'undefined') {
  self.onmessage = ({ data }: MessageEvent<Question>) => self.postMessage(answer(data));
}
