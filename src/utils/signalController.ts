/**
 * The signals themselves.
 *
 * One authority, deliberately. The lamp and the traffic were separate things
 * before: the head ran a cycle of its own while the traffic model held
 * vehicles on another, so the light went green with the queue in front of it
 * still being held. Patching the two to agree is not enough — as long as
 * "what the light shows" and "what the drivers obey" are two calculations,
 * they can drift apart again the moment either is touched.
 *
 * So there is exactly one function that decides what a stage is doing, and
 * everything else is expressed in terms of it. A driver is released precisely
 * when the lamp in front of them is not red, because that is the same call.
 */

export type SignalAspect = 'green' | 'amber' | 'red';

/**
 * Stage timing, in seconds.
 *
 * Written out rather than derived from a "green share", because the interval a
 * junction is *all* red matters and a share cannot express it. These are
 * ordinary urban values: a stage runs green, closes with amber, and then both
 * stages sit red for a moment while the junction clears.
 */
export const SIGNAL_TIMING = {
  green: 38,
  amber: 3,
  /** Both stages red, so the junction empties before the other side moves. */
  allRed: 4
} as const;

/** One stage's turn, from its green to the start of the other's. */
export const STAGE_TIME =
  SIGNAL_TIMING.green + SIGNAL_TIMING.amber + SIGNAL_TIMING.allRed;

/** A junction gives each of its two stages one turn per cycle. */
export const SIGNAL_CYCLE_TIME = STAGE_TIME * 2;

/**
 * What stage `phase` is showing at this moment.
 *
 * The only place a signal decision is made. Two stages, half a cycle apart, so
 * conflicting streams can never be released together — which is the one
 * failure a junction cannot have.
 */
export function aspectFor(time: number, phase: number): SignalAspect {
  const offset = phase === 0 ? 0 : STAGE_TIME;
  const position =
    (((time - offset) % SIGNAL_CYCLE_TIME) + SIGNAL_CYCLE_TIME) % SIGNAL_CYCLE_TIME;

  if (position < SIGNAL_TIMING.green) return 'green';
  if (position < SIGNAL_TIMING.green + SIGNAL_TIMING.amber) return 'amber';
  return 'red';
}

/**
 * May traffic on this stage move?
 *
 * Defined as "the lamp is not red" rather than recomputed, so the drivers
 * cannot disagree with the light they are looking at. Amber releases: a driver
 * already at the line carries on through it.
 */
export function isReleased(time: number, phase: number): boolean {
  return aspectFor(time, phase) !== 'red';
}

/** Fraction of the cycle a stage spends releasing traffic. Used by the delay model. */
export const EFFECTIVE_GREEN_SHARE =
  (SIGNAL_TIMING.green + SIGNAL_TIMING.amber) / SIGNAL_CYCLE_TIME;
