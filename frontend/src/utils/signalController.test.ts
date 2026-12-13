import { describe, it, expect } from 'vitest';
import {
  aspectFor, isReleased, SIGNAL_TIMING, STAGE_TIME, SIGNAL_CYCLE_TIME,
  EFFECTIVE_GREEN_SHARE
} from './signalController';
import { SIGNAL_CYCLE, SIGNAL_GREEN_SHARE } from './assignment';

/*
  The signals.

  These exist because the lamp and the traffic were once two separate
  calculations. The head ran an 18-second cycle of its own while the traffic
  model held vehicles on a 90-second one, so the light went green with the
  queue in front of it still being held and nothing moved — which read as the
  vehicles being broken when the vehicles were the only part behaving.

  Patching two calculations to agree is not a fix; as long as there are two,
  they can drift again. There is now one, and these hold it to that.
*/

describe('one authority', () => {
  it('releases traffic exactly when the lamp stops being red', () => {
    // Not "the same answer" — the same call. `isReleased` is defined as the
    // aspect not being red, so the two cannot disagree.
    for (let t = 0; t < SIGNAL_CYCLE_TIME * 3; t += 0.25) {
      for (const phase of [0, 1]) {
        expect(isReleased(t, phase)).toBe(aspectFor(t, phase) !== 'red');
      }
    }
  });

  it('charges delay against the cycle the lights actually run', () => {
    /*
      The assignment model's Webster delay used its own 90-second cycle and
      0.45 green share while the lights ran an 18-second one. A route was
      charged for a junction that did not exist as described.
    */
    expect(SIGNAL_CYCLE).toBe(SIGNAL_CYCLE_TIME);
    expect(SIGNAL_GREEN_SHARE).toBe(EFFECTIVE_GREEN_SHARE);
  });
});

describe('the cycle', () => {
  it('gives each stage one turn, and the two turns fill the cycle', () => {
    expect(STAGE_TIME).toBe(
      SIGNAL_TIMING.green + SIGNAL_TIMING.amber + SIGNAL_TIMING.allRed
    );
    expect(SIGNAL_CYCLE_TIME).toBe(STAGE_TIME * 2);
  });

  it('runs green, then amber, then red, in that order', () => {
    expect(aspectFor(0, 0)).toBe('green');
    expect(aspectFor(SIGNAL_TIMING.green - 0.5, 0)).toBe('green');
    expect(aspectFor(SIGNAL_TIMING.green + 0.5, 0)).toBe('amber');
    expect(aspectFor(SIGNAL_TIMING.green + SIGNAL_TIMING.amber + 0.5, 0)).toBe('red');
  });

  it('holds each aspect for its stated time', () => {
    // Signals that flick between colours read as broken however correct the
    // underlying model is.
    const held: Record<string, number> = { green: 0, amber: 0, red: 0 };
    const stepsPerSecond = 20;
    for (let i = 0; i < SIGNAL_CYCLE_TIME * stepsPerSecond; i++) {
      held[aspectFor(i / stepsPerSecond, 0)] += 1 / stepsPerSecond;
    }

    expect(held.green).toBeCloseTo(SIGNAL_TIMING.green, 0);
    expect(held.amber).toBeCloseTo(SIGNAL_TIMING.amber, 0);
    // Its own all-red plus the whole of the other stage's turn.
    expect(held.red).toBeCloseTo(SIGNAL_TIMING.allRed + STAGE_TIME, 0);
  });

  it('changes no more than a handful of times a cycle', () => {
    /*
      Directly the complaint that prompted this: lights that "turn red and
      green very fast". Six changes in a 90-second cycle is one every fifteen
      seconds on average, and the long stages are far longer than that.
    */
    let changes = 0;
    let previous = aspectFor(0, 0);
    for (let t = 0; t < SIGNAL_CYCLE_TIME; t += 0.05) {
      const now = aspectFor(t, 0);
      if (now !== previous) changes++;
      previous = now;
    }

    expect(changes).toBeLessThanOrEqual(3);
    expect(SIGNAL_CYCLE_TIME).toBeGreaterThanOrEqual(60);
  });

  it('repeats every cycle', () => {
    for (let t = 0; t < SIGNAL_CYCLE_TIME; t += 0.5) {
      expect(aspectFor(t, 0)).toBe(aspectFor(t + SIGNAL_CYCLE_TIME, 0));
    }
  });

  it('survives a clock that has not started yet', () => {
    expect(aspectFor(-5, 0)).toBeDefined();
    expect(aspectFor(-STAGE_TIME - 1, 1)).toBe(aspectFor(STAGE_TIME - 1, 1));
  });
});

describe('conflicting stages', () => {
  it('never releases both at once', () => {
    // The one failure a junction cannot have.
    for (let t = 0; t < SIGNAL_CYCLE_TIME * 3; t += 0.1) {
      expect(isReleased(t, 0) && isReleased(t, 1)).toBe(false);
    }
  });

  it('empties the junction between stages', () => {
    /*
      Amber does not hand straight over. A vehicle that entered on amber needs
      the junction to itself for a moment, which is what the all-red is for —
      and a green share cannot express it, which is why the timing is written
      as seconds.
    */
    const handover = SIGNAL_TIMING.green + SIGNAL_TIMING.amber + 1;
    expect(aspectFor(handover, 0)).toBe('red');
    expect(aspectFor(handover, 1)).toBe('red');
  });

  it('gives both stages the same amount of green over a cycle', () => {
    const green = (phase: number) => {
      let total = 0;
      for (let i = 0; i < SIGNAL_CYCLE_TIME * 20; i++) {
        if (isReleased(i / 20, phase)) total += 1 / 20;
      }
      return total;
    };

    expect(green(0)).toBeCloseTo(green(1), 1);
  });
});
