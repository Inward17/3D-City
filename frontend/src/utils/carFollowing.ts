/**
 * Vehicles that respond to the ones in front of them.
 *
 * Until now every vehicle drove at its own constant speed, straight through
 * whatever was ahead. Flow was an average pushed onto the screen: the
 * assignment model said a road was congested and the vehicles on it carried on
 * at the same pace, overlapping freely. Nothing on screen was evidence of
 * anything, and the one thing anybody actually recognises about traffic —
 * queues, and the way they grow backwards from the obstruction — could not
 * appear at all.
 *
 * The model here is Treiber's Intelligent Driver Model, which is the standard
 * car-following formulation: a driver accelerates towards a desired speed and
 * brakes for the gap in front, with the braking term rising sharply as the gap
 * closes. It is collision-free by construction and it reproduces stop-and-go
 * waves without anything being scripted.
 */

export interface DriverModel {
  /** Speed the driver would hold on an empty road, m/s. */
  desiredSpeed: number;
  /** Comfortable acceleration, m/s². */
  acceleration: number;
  /** Comfortable deceleration, m/s². Positive. */
  braking: number;
  /** Bumper-to-bumper gap kept when stopped, m. */
  minimumGap: number;
  /** Time gap held to the vehicle in front, seconds. */
  headway: number;
}

/**
 * Everyday driving, and the reason the numbers look like this.
 *
 * A 1.4 s headway and a 2 m standstill gap are the usual calibration for urban
 * traffic and put saturation flow at roughly 1800 vehicles an hour per lane —
 * which is the figure the assignment model already uses for its capacities.
 * The two halves of the app therefore agree about what a lane can carry.
 */
export const DEFAULT_DRIVER: DriverModel = {
  desiredSpeed: 13.9,
  acceleration: 1.2,
  braking: 1.8,
  minimumGap: 2,
  headway: 1.4
};

/** The hardest a car brakes on a dry road, m/s². Without it a close gap asked for hundreds. */
export const HARDEST_BRAKING = 8;

/** Free-acceleration exponent. 4 is Treiber's value and is rarely varied. */
const DELTA = 4;

/**
 * Gap a driver wants at this speed and closing rate, in metres.
 *
 * The last term is the whole point of the model: approaching a slower vehicle,
 * the desired gap opens up in proportion to how fast the gap is closing, so
 * braking begins early and smoothly rather than at the last moment.
 */
export function desiredGap(
  speed: number,
  closingSpeed: number,
  driver: DriverModel = DEFAULT_DRIVER
): number {
  const dynamic =
    (speed * closingSpeed) / (2 * Math.sqrt(driver.acceleration * driver.braking));

  return Math.max(
    0,
    driver.minimumGap + Math.max(0, speed * driver.headway + dynamic)
  );
}

/**
 * Acceleration for one vehicle this instant, m/s².
 *
 * @param gap bumper-to-bumper distance to the vehicle in front, metres.
 *   Pass Infinity for an open road.
 * @param leaderSpeed speed of that vehicle, m/s.
 */
export function idmAcceleration(
  speed: number,
  gap: number,
  leaderSpeed: number,
  driver: DriverModel = DEFAULT_DRIVER
): number {
  const free = 1 - Math.pow(Math.max(0, speed) / driver.desiredSpeed, DELTA);

  if (!Number.isFinite(gap)) return driver.acceleration * free;

  /*
    A gap of zero would divide by nothing. It should not arise — the model
    keeps vehicles apart — but a vehicle inserted onto an occupied road can
    start inside one, and the answer there is unambiguously "brake hard".
  */
  if (gap <= 0) return -HARDEST_BRAKING;

  const interaction = Math.pow(
    desiredGap(speed, speed - leaderSpeed, driver) / gap,
    2
  );

  return Math.max(-HARDEST_BRAKING, driver.acceleration * (free - interaction));
}

/**
 * One step of the simulation for a single vehicle.
 *
 * Ballistic rather than Euler: position uses the average of the old and new
 * speeds. Plain Euler integration lets a decelerating vehicle overshoot into
 * the one ahead at the frame rates a browser actually delivers, which is
 * exactly the artefact this whole model exists to remove.
 */
export function stepVehicle(
  speed: number,
  gap: number,
  leaderSpeed: number,
  delta: number,
  driver: DriverModel = DEFAULT_DRIVER
): { speed: number; travelled: number } {
  const acceleration = idmAcceleration(speed, gap, leaderSpeed, driver);

  // A vehicle brought to a stop stays stopped; without the floor it reverses.
  const next = Math.max(0, speed + acceleration * delta);
  // Standing still before the step is over, it covers only its braking distance.
  const travelled = next === 0 && acceleration < 0
    ? (speed * speed) / (-2 * acceleration)
    : ((speed + next) / 2) * delta;

  return { speed: next, travelled };
}
