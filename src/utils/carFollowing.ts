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
  if (gap <= 0) return -driver.braking * 2;

  const interaction = Math.pow(
    desiredGap(speed, speed - leaderSpeed, driver) / gap,
    2
  );

  return driver.acceleration * (free - interaction);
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
  const travelled = Math.max(0, ((speed + next) / 2) * delta);

  return { speed: next, travelled };
}

/**
 * The obstruction a red light presents.
 *
 * Modelled as a stationary vehicle on the stop line rather than as a rule of
 * its own, which is the standard trick and gets the queue for free: drivers
 * brake for a stopped leader, and the driver behind brakes for them, so the
 * queue grows backwards at the right speed without anybody computing it.
 *
 * @param distance metres from the vehicle to the stop line.
 */
export function signalGap(distance: number): { gap: number; leaderSpeed: number } {
  return { gap: Math.max(0, distance), leaderSpeed: 0 };
}

/**
 * Gap between a vehicle and the one in front of it on the same road.
 *
 * Both are given as distance travelled along a shared path, so this is where
 * the ordering matters: a vehicle follows whoever is next ahead on its own
 * road, and nobody else.
 *
 * @param vehicleLength bumper-to-bumper length taken off the spacing.
 */
export function gapBetween(
  position: number,
  leaderPosition: number,
  vehicleLength: number
): number {
  return leaderPosition - position - vehicleLength;
}

export interface FollowerState {
  /** Distance travelled along the path, metres. */
  position: number;
  speed: number;
  length: number;
  /**
   * This driver's own parameters, where they differ from the queue's.
   *
   * A bus and a car share a street but not a desired speed, and giving the
   * whole queue one set would make a lorry keep pace with the traffic it is
   * supposed to be holding up.
   */
  driver?: DriverModel;
}

/**
 * Advance a queue of vehicles sharing one path, nose to tail.
 *
 * Ordered front to back so each vehicle sees where its leader *was* this step
 * rather than where it has just moved to. Updating in the other order lets a
 * follower read a gap that has already opened and accelerate into space its
 * leader has not actually vacated yet.
 *
 * @param stopLine where a red light holds traffic. A function is resolved for
 *   each vehicle separately — which it has to be: drivers on one road are not
 *   all approaching the same junction, and a single figure taken from the
 *   leader releases everybody behind the moment the leader clears it.
 */
export function advanceQueue(
  vehicles: FollowerState[],
  delta: number,
  driver: DriverModel = DEFAULT_DRIVER,
  stopLine: number | null | ((position: number) => number | null) = null
): void {
  const order = [...vehicles].sort((a, b) => b.position - a.position);

  for (let i = 0; i < order.length; i++) {
    const vehicle = order[i];
    const leader = order[i - 1];

    let gap = leader
      ? gapBetween(vehicle.position, leader.position, leader.length)
      : Infinity;
    let leaderSpeed = leader ? leader.speed : 0;

    /*
      A red light ahead competes with the vehicle in front: whichever is nearer
      is what the driver actually reacts to. Past the line the signal is behind
      them and no longer applies.
    */
    const line = typeof stopLine === 'function' ? stopLine(vehicle.position) : stopLine;

    if (line !== null && line > vehicle.position) {
      const toLine = signalGap(line - vehicle.position);
      if (toLine.gap < gap) {
        gap = toLine.gap;
        leaderSpeed = toLine.leaderSpeed;
      }
    }

    const stepped = stepVehicle(
      vehicle.speed, gap, leaderSpeed, delta, vehicle.driver ?? driver
    );
    vehicle.speed = stepped.speed;
    vehicle.position += stepped.travelled;
  }
}
