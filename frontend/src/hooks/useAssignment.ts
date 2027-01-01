import { useEffect, useSyncExternalStore } from 'react';
import { Location, Road } from '../types/city';
import { useCityStore } from '../store/cityStore';
import { RoadNetwork } from '../utils/roadNetwork';
import { useRoadNetwork } from './useRoadNetwork';
import { Assignment, buildLinks, describe, Link, Weather } from '../utils/assignment';
import { buildTripGraph } from '../utils/tripModel';
import { PEOPLE_PER_CAR } from '../utils/trafficDemand';
import { answer, Answer, Question } from './assignmentWorker';

/**
 * The city's traffic at equilibrium, resolved once for whoever needs it.
 *
 * Same reasoning as useRoadNetwork: several consumers want this — the vehicles
 * driving the routes, the road ribbons coloured by how full they are, the
 * junction panel comparing what each style would cost — and they must all see
 * the same answer. Solving it separately per component would also be wasteful,
 * since an assignment costs far more than a road layout.
 *
 * So there is one answer, outside React, worked out in a worker. On a ward it
 * takes over a second, and it used to stop the page for that long every time
 * the clock passed the hour.
 */
/** An assignment, and the network its trips run over. */
type Routed = Assignment & { network: RoadNetwork };

interface Wanted { network: RoadNetwork; locations: Location[]; hour: number; rate: number; weather: Weather }

const NONE: Assignment = { links: [], trips: [], relativeGap: 0, iterations: 0, totalTravelTime: 0 };

let latest: Routed | null = null;
/** What was last asked for, whether or not the answer is in. */
let wanted: Wanted | null = null;
/** What the worker is busy with. */
let asked: { question: Wanted; links: Link[] } | null = null;
let worker: Worker | null = null;
const listeners = new Set<() => void>();

const same = (a: Wanted | null, b: Wanted) => a !== null && a.network === b.network
  && a.locations === b.locations && a.hour === b.hour && a.rate === b.rate && a.weather === b.weather;

function settle({ demand, solution }: Answer) {
  if (!asked) return;
  const { question, links } = asked;
  asked = null;
  latest = { ...describe(links, demand, solution), network: question.network };
  listeners.forEach(tell => tell());
  // The city moved on while this was being worked out.
  if (wanted && !same(question, wanted)) ask(wanted);
}

function ask(question: Wanted) {
  wanted = question;
  if (asked) return;
  const { network, locations, hour, rate, weather } = question;
  const links = buildLinks(network, weather);
  const message: Question = {
    links, graph: buildTripGraph(network), locations, hour, rate, occupantsPerVehicle: PEOPLE_PER_CAR
  };
  asked = { question, links };
  if (typeof Worker === 'undefined') {
    settle(answer(message));
    return;
  }
  if (!worker) {
    worker = new Worker(new URL('./assignmentWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Answer>) => settle(data);
  }
  // A worker that will not run costs the page a pause, not its traffic.
  worker.onerror = worker.onmessageerror = () => {
    worker?.terminate();
    worker = null;
    settle(answer(message));
  };
  worker.postMessage(message);
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => { listeners.delete(tell); };
};

/**
 * After an edit this is the traffic of the city as it was, until the new
 * answer is in. Its trips go with its own network, not the latest one.
 */
export function useAssignment(locations: Location[], roads: Road[]): Routed {
  // Built again when the ground changes, so its gradients are always current.
  const network = useRoadNetwork(locations, roads);
  const hour = useCityStore(s => Math.floor(s.timeOfDay));
  const rate = useCityStore(s => s.trafficRate);
  const weather = useCityStore(s => s.weather);

  useEffect(() => {
    const question = { network, locations, hour, rate, weather };
    if (!same(wanted, question)) ask(question);
  }, [network, locations, hour, rate, weather]);

  return useSyncExternalStore(subscribe, () => latest) ?? nothingYet(network);
}

let empty: Routed | null = null;
const nothingYet = (network: RoadNetwork): Routed =>
  (empty?.network === network ? empty : (empty = { ...NONE, network }));
