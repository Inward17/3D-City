import { describe, it, expect } from 'vitest';
import {
  DEFAULT_DRIVER, HARDEST_BRAKING, desiredGap, idmAcceleration, stepVehicle
} from './carFollowing';
import { SATURATION_FLOW_PER_LANE } from './assignment';

/*
  Car following.

  Every vehicle used to drive at its own constant speed straight through
  whatever was in front. The assignment model would report a road as congested
  and the vehicles on it carried on at the same pace, overlapping freely — so
  nothing on screen was evidence of anything, and queues, the one thing anybody
  recognises about traffic, could not form.
*/

describe('idmAcceleration', () => {
  it('accelerates towards the desired speed on an open road', () => {
    expect(idmAcceleration(0, Infinity, 0)).toBeGreaterThan(0);
  });

  it('stops accelerating once the desired speed is reached', () => {
    expect(idmAcceleration(DEFAULT_DRIVER.desiredSpeed, Infinity, 0)).toBeCloseTo(0, 6);
  });

  it('slows a vehicle that is over the desired speed', () => {
    expect(idmAcceleration(DEFAULT_DRIVER.desiredSpeed * 1.5, Infinity, 0))
      .toBeLessThan(0);
  });

  it('brakes for a slower vehicle in front', () => {
    // 20 m behind something barely moving, at speed: the only correct answer.
    expect(idmAcceleration(12, 20, 2)).toBeLessThan(0);
  });

  it('brakes harder the closer the vehicle in front is', () => {
    expect(idmAcceleration(12, 8, 2)).toBeLessThan(idmAcceleration(12, 25, 2));
  });

  it('ignores a leader far enough ahead to be irrelevant', () => {
    // Not exactly equal: the interaction term decays but never vanishes.
    expect(idmAcceleration(8, 400, 8)).toBeCloseTo(idmAcceleration(8, Infinity, 8), 2);
  });

  it('brakes hard rather than dividing by a zero gap', () => {
    // Should not arise, but a vehicle inserted onto an occupied road can start
    // inside one, and the answer there is unambiguous.
    expect(idmAcceleration(10, 0, 0)).toBeLessThan(0);
    expect(Number.isFinite(idmAcceleration(10, 0, 0))).toBe(true);
  });

  it('holds a steady gap behind a leader at the same speed', () => {
    // At equilibrium spacing the driver neither closes up nor drops back.
    const speed = 10;
    const gap = desiredGap(speed, 0);
    expect(Math.abs(idmAcceleration(speed, gap, speed))).toBeLessThan(0.35);
  });
});

describe('desiredGap', () => {
  it('keeps a standstill gap even when stopped', () => {
    expect(desiredGap(0, 0)).toBeCloseTo(DEFAULT_DRIVER.minimumGap, 6);
  });

  it('opens up with speed', () => {
    expect(desiredGap(20, 0)).toBeGreaterThan(desiredGap(5, 0));
  });

  it('opens up further when closing on the vehicle in front', () => {
    // The term that makes braking start early and smoothly instead of late.
    expect(desiredGap(15, 8)).toBeGreaterThan(desiredGap(15, 0));
  });

  it('never asks for a negative gap when pulling away from the leader', () => {
    expect(desiredGap(10, -30)).toBeGreaterThanOrEqual(0);
  });
});

describe('stepVehicle', () => {
  it('never reverses a vehicle brought to a stop', () => {
    const { speed, travelled } = stepVehicle(0.2, 1, 0, 1);
    expect(speed).toBeGreaterThanOrEqual(0);
    expect(travelled).toBeGreaterThanOrEqual(0);
  });

  it('does not let a braking vehicle overshoot into its leader', () => {
    /*
      The artefact the whole model exists to remove. Plain Euler integration
      moves at the *old* speed for the whole step, which at browser frame rates
      is enough to bury a stopping vehicle in the back of the one ahead.
    */
    let position = 0;
    let speed = 14;
    const leader = 30;

    for (let i = 0; i < 400; i++) {
      const gap = leader - position - 4.5;
      const stepped = stepVehicle(speed, gap, 0, 1 / 30);
      speed = stepped.speed;
      position += stepped.travelled;
      expect(position).toBeLessThan(leader);
    }
  });

  it('comes to rest a sensible distance behind a stopped vehicle', () => {
    let position = 0;
    let speed = 12;
    const leader = 100;

    for (let i = 0; i < 2000; i++) {
      const stepped = stepVehicle(speed, leader - position - 4.5, 0, 1 / 60);
      speed = stepped.speed;
      position += stepped.travelled;
    }

    expect(speed).toBeLessThan(0.1);
    const finalGap = leader - position - 4.5;
    expect(finalGap).toBeGreaterThan(0);
    expect(finalGap).toBeLessThan(DEFAULT_DRIVER.minimumGap + 1);
  });

  it('reaches roughly the desired speed on an open road', () => {
    let speed = 0;
    for (let i = 0; i < 4000; i++) {
      speed = stepVehicle(speed, Infinity, 0, 1 / 60).speed;
    }
    expect(speed).toBeCloseTo(DEFAULT_DRIVER.desiredSpeed, 1);
  });
});

describe('the model agrees with the capacities the assignment already uses', () => {
  it('saturates a lane at about the flow the network model assumes', () => {
    /*
      Both halves of the app have to mean the same thing by "a full lane".
      Steady-state IDM spacing at a given speed gives a flow of
      speed / (spacing + length); at urban speeds that should land near the
      1800 veh/h/lane the assignment charges.
    */
    const speed = DEFAULT_DRIVER.desiredSpeed;
    const length = 4.5;
    const spacing = desiredGap(speed, 0) + length;
    const flow = (speed / spacing) * 3600;

    expect(flow).toBeGreaterThan(SATURATION_FLOW_PER_LANE * 0.75);
    expect(flow).toBeLessThan(SATURATION_FLOW_PER_LANE * 1.3);
  });
});

describe('stopping', () => {
  it('never brakes harder than tyres allow', () => {
    for (const gap of [-1, 0, 0.01, 1, 5]) expect(idmAcceleration(14, gap, 0)).toBeGreaterThanOrEqual(-HARDEST_BRAKING);
  });

  it('covers only its braking distance when it stops part way through a step', () => {
    // From 2 m/s at 8 m/s² it is standing after a quarter of a second and 25 cm.
    expect(stepVehicle(2, 0.01, 0, 1)).toEqual({ speed: 0, travelled: 0.25 });
  });
});
