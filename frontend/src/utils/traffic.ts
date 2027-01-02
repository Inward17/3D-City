import { DEFAULT_DRIVER, DriverModel, desiredGap, stepVehicle } from './carFollowing';
import type { RoadNetwork } from './roadNetwork';
import { ROAD_WIDTH } from './scale';
import { aspectFor } from './signalController';
import { JunctionPass, junctionsAlong } from './signalStops';
import { DrivablePath, nextTripFrom, sampleByFlow } from './tripModel';

/**
 * The traffic on the streets, one step at a time.
 *
 * A driver watches the lane it is about to use, whoever is in it. Vehicles used
 * to be sorted into queues - one per street, one per arm of a junction - and
 * knew only those in their own, so anyone turning, merging, going round a
 * roundabout or starting a journey drove straight through the rest.
 *
 * Two rules keep them apart:
 *  - follow whatever is ahead in the lane, wherever it came from;
 *  - in a junction, keep out of the way of everyone who went in earlier.
 *
 * The second is what stops a knot: the one who has been in longest is never in
 * anyone's way but its own, so it always gets out, and then the next does.
 */

/** Spacing of the samples along a driving line, metres. */
const STEP = 2;
/** Room kept between two vehicles side by side. */
const ELBOW = 0.2;
/** How far to either side of a change of lane the move is spread, in samples. */
const EASE = 4;
/** A road this far above or below is a bridge, not the same street. */
const HEADROOM = 3;
/** Standing this long, seconds, is a knot and not a queue: longer than a red light. */
const STUCK = 120;

/** Side of the squares vehicles are looked up by, metres. */
const SQUARE = 40;
const squareOf = (i: number, j: number) => i * 65536 + j;
/** No vehicle is longer than this, metres. */
const LONGEST = 20;

export interface Vehicle extends Pose, Box {
  pathIndex: number;
  /** The journey after this one, known early so the driver can see into it. */
  nextIndex: number;
  /** Metres along the journey, to the middle of the vehicle. */
  position: number;
  speed: number;
  /** Multiplier on the street's free-flow speed. */
  speedFactor: number;
  /** Keeps to the lane by the kerb where there are two. */
  kerbLane: boolean;
  wanted: boolean;
  /** Wanted, and there was room to put it down. */
  active: boolean;
  driver: DriverModel;
  /** The junction it has been let into, until it is out the other side. */
  holds: JunctionPass | null;
  /** When it was let in, counted in vehicles. */
  turn: number;
  /** Who was in there first, and which of its next places each still has to pass. */
  yields: Yield[];
  /** Seconds it has stood still. */
  still: number;
}

/** Where something stands and which way it points: a unit direction in plan, and its slope. */
interface Pose { x: number; y: number; z: number; dx: number; dz: number; climb: number }
interface Box { length: number; width: number }

/** Would the two touch, standing like this? Boxes on the plan, by separating axes. */
export function touching(a: Pose, sizeA: Box, b: Pose, sizeB: Box, elbow = 0): boolean {
  if (Math.abs(a.y - b.y) > HEADROOM) return false;
  const [x, z] = [b.x - a.x, b.z - a.z];
  const [la, wa, lb, wb] = [sizeA.length / 2, sizeA.width / 2 + elbow, sizeB.length / 2, sizeB.width / 2];
  const cos = Math.abs(a.dx * b.dx + a.dz * b.dz);
  const sin = Math.abs(a.dx * b.dz - a.dz * b.dx);
  return Math.abs(x * a.dx + z * a.dz) < la + lb * cos + wb * sin
    && Math.abs(x * a.dz - z * a.dx) < wa + lb * sin + wb * cos
    && Math.abs(x * b.dx + z * b.dz) < lb + la * cos + wa * sin
    && Math.abs(x * b.dz - z * b.dx) < wb + la * sin + wa * cos;
}

interface Leader { gap: number; speed: number; who?: Vehicle }
const OPEN_ROAD: Leader = { gap: Infinity, speed: 0 };
const NOBODY: Vehicle[] = [];

/** One vehicle keeping out of another's way through a junction. */
interface Yield {
  to: Vehicle;
  pass: JunctionPass;
  /** The first of its own samples covered, then for each the last of the other's that touches it. */
  from: number;
  until: Int32Array;
}

/** A lane of a journey as evenly spaced points, with the junctions on it. */
interface Lane {
  points: Float32Array;
  last: number;
  length: number;
  passes: JunctionPass[];
}

/** Where across the carriageway a vehicle drives, from the centre-line. */
function laneOffset(halfWidth: number, kerbLane: boolean): number {
  if (halfWidth <= ROAD_WIDTH.secondary / 2) return halfWidth / 2;
  return halfWidth * (kerbLane ? 0.75 : 0.25);
}

function buildLane(path: DrivablePath, passes: JunctionPass[], kerbLane: boolean, side: 1 | -1): Lane {
  const last = Math.max(1, Math.ceil(path.length / STEP));
  const across = new Float32Array(last + 1);
  let leg = 0;
  for (let i = 0; i <= last; i++) {
    const s = (i / last) * path.length;
    while (leg < path.legs.length - 1 && s > path.legs[leg].end) leg++;
    const [now, before] = [path.legs[leg], path.legs[leg - 1]];
    // A roundabout's own line is the middle of its ring. A vehicle eases on to
    // it once it is round the corner: any sooner, and it crosses into the other
    // half of the street it is leaving.
    const near = now.halfWidth > 0 || leg === 0 ? now
      : s - now.start < Math.min(EASE * STEP, (now.end - now.start) / 2) ? before
        : now.end - s < EASE * STEP ? path.legs[leg + 1] ?? now : now;
    const to = laneOffset(near.halfWidth, kerbLane);
    // Between two streets, part way from one lane to the other.
    const t = s >= now.start || !before ? 1 : (s - before.end) / (now.start - before.end);
    across[i] = t === 1 ? to : laneOffset(before.halfWidth, kerbLane) * (1 - t) + to * t;
  }

  const points = new Float32Array((last + 1) * 3);
  for (let i = 0; i <= last; i++) {
    let [sum, n] = [0, 0];
    for (let j = Math.max(0, i - EASE); j <= Math.min(last, i + EASE); j++, n++) sum += across[j];
    const shift = (sum / n) * side;
    const p = path.curve.getPointAt(i / last);
    const t = path.curve.getTangentAt(i / last);
    points.set([p.x - t.z * shift, p.y, p.z + t.x * shift], i * 3);
  }
  return { points, last, length: path.length, passes };
}

function read({ points, last }: Lane, at: number, k: number): number {
  // Past either end it carries straight on.
  const j = Math.max(0, Math.min(last - 1, Math.floor(at)));
  return points[j * 3 + k] + (points[j * 3 + 3 + k] - points[j * 3 + k]) * (at - j);
}

/**
 * A vehicle of this length standing at a sample along a lane, with both its
 * axles on the lane: round a corner its middle cuts inside, as a bus does.
 * Pinned by the middle, its nose swung out into the traffic beside it.
 */
function poseAt(lane: Lane, at: number, length: number, out: Pose): Pose {
  const reach = Math.max(0.5, (length * 0.3) / STEP);
  const [fx, fy, fz] = [read(lane, at + reach, 0), read(lane, at + reach, 1), read(lane, at + reach, 2)];
  const [bx, by, bz] = [read(lane, at - reach, 0), read(lane, at - reach, 1), read(lane, at - reach, 2)];
  const flat = Math.hypot(fx - bx, fz - bz) || 1;
  out.x = (fx + bx) / 2;
  out.y = (fy + by) / 2;
  out.z = (fz + bz) / 2;
  out.dx = (fx - bx) / flat;
  out.dz = (fz - bz) / flat;
  out.climb = (fy - by) / flat;
  return out;
}
const ghost: Pose = { x: 0, y: 0, z: 0, dx: 1, dz: 0, climb: 0 };

export class Traffic {
  readonly vehicles: Vehicle[] = [];
  private lanes = new Map<number, Lane>();
  private passes: JunctionPass[][] = [];
  private turns = 0;
  /** Who is in each square of ground, as of the start of this step. */
  private squares = new Map<number, Vehicle[]>();
  // Filled again for every vehicle of every frame, so not made again.
  private readonly nearby: Vehicle[] = [];
  private readonly moves: number[] = [];

  constructor(
    private paths: DrivablePath[],
    private network: RoadNetwork,
    private side: 1 | -1,
    private random: () => number = Math.random
  ) {}

  /** Add a vehicle to the pool. It is put on a street once it is wanted. */
  add(size: { length: number; width: number }, speedFactor: number, kerbLane: boolean): Vehicle {
    const vehicle: Vehicle = {
      pathIndex: 0, nextIndex: 0, position: 0, speed: 0, length: size.length, width: size.width, speedFactor, kerbLane,
      wanted: false, active: false, driver: DEFAULT_DRIVER, holds: null, turn: 0, yields: [], still: 0,
      x: 0, y: 0, z: 0, dx: 1, dz: 0, climb: 0
    };
    this.vehicles.push(vehicle);
    return vehicle;
  }

  /** Built the first time somebody drives it: a city has thousands of journeys and few are used. */
  private lane(index: number, kerbLane: boolean): Lane {
    const key = index * 2 + (kerbLane ? 1 : 0);
    let lane = this.lanes.get(key);
    if (!lane) {
      const path = this.paths[index];
      const passes = (this.passes[index] ??= junctionsAlong(path, this.network));
      this.lanes.set(key, lane = buildLane(path, passes, kerbLane, this.side));
    }
    return lane;
  }

  /** Where the vehicle's position puts it on the ground. */
  private place(v: Vehicle) {
    const lane = this.lane(v.pathIndex, v.kerbLane);
    poseAt(lane, (v.position / lane.length) * lane.last, v.length, v);
  }

  /** Is this spot clear of everybody, with some room in front and behind? */
  private clear(v: Vehicle, room: number): boolean {
    return this.vehicles.every(o => {
      if (o === v || !o.active || Math.abs(o.y - v.y) > HEADROOM) return true;
      const x = o.x - v.x;
      const z = o.z - v.z;
      const near = (o.length + v.length) / 2 + room;
      if (x * x + z * z > near * near) return true;
      const across = Math.abs(x * v.dz - z * v.dx);
      const aligned = Math.abs(o.dx * v.dx + o.dz * v.dz) > 0.95;
      return aligned && across > (o.width + v.width) / 2 + ELBOW;
    });
  }

  /**
   * Would it appear in a junction, or so close before one that it cut in ahead
   * of somebody already let through? They would then wait for each other.
   */
  private atJunction(v: Vehicle): boolean {
    return this.lane(v.pathIndex, v.kerbLane).passes.some(p =>
      v.position < p.leave + v.length && (v.position > p.enter - v.length
        || (v.position > p.enter - 30 && this.vehicles.some(o => o !== v && o.active && o.holds?.key === p.key))));
  }

  private start(v: Vehicle, pathIndex: number, position: number) {
    const path = this.paths[pathIndex];
    v.pathIndex = pathIndex;
    v.position = position;
    v.nextIndex = nextTripFrom(this.paths, path.toId, this.random(), path.legs[path.legs.length - 1]);
    v.driver = { ...DEFAULT_DRIVER, desiredSpeed: Math.max(1, path.speed * v.speedFactor) };
    this.place(v);
  }

  /** Put a vehicle on a street with room for it, away from the junctions. */
  private spawn(v: Vehicle) {
    v.active = false;
    v.holds = null;
    for (let i = 0; i < 6; i++) {
      const pathIndex = sampleByFlow(this.paths, this.random());
      this.start(v, pathIndex, this.random() * this.paths[pathIndex].length);
      if (this.atJunction(v) || !this.clear(v, 6)) continue;
      v.active = true;
      v.still = 0;
      v.speed = v.driver.desiredSpeed * 0.6;
      return;
    }
  }

  /** The end of a journey is the start of the next, if there is room to begin it. */
  private carryOn(v: Vehicle) {
    const { x, z, dx, dz, holds } = v;
    this.start(v, v.nextIndex, 0);
    v.holds = null;
    const onward = Math.hypot(v.x - x, v.z - z) < 1.5 && v.dx * dx + v.dz * dz > 0.9;
    if (onward || (!this.atJunction(v) && this.clear(v, 12))) {
      // Still at the junction it had been let into: it keeps its turn.
      const same = holds && onward && this.lane(v.pathIndex, v.kerbLane).passes.find(p => p.key === holds.key && p.enter < 30);
      if (same) this.admit(v, same, v.turn);
      return;
    }
    // No room to set off again. It has arrived, so it goes in, and another sets
    // out elsewhere; waiting in the street for a gap held up everyone behind.
    this.spawn(v);
  }

  /** A vehicle as it will stand all along its way out of a junction, from a sample on. */
  private sweep(v: Vehicle, from: number, pass: JunctionPass): Pose[] {
    const lane = this.lane(v.pathIndex, v.kerbLane);
    const out: Pose[] = [];
    const end = Math.min(lane.last, Math.ceil(((pass.leave + v.length / 2) / lane.length) * lane.last));
    for (let at = from; at <= end; at++) out.push(poseAt(lane, at, v.length, { ...ghost }));
    return out;
  }

  private sampleOf(v: Vehicle): number {
    const lane = this.lane(v.pathIndex, v.kerbLane);
    return (v.position / lane.length) * lane.last;
  }

  /** Let a driver into a junction, behind everyone already in it, or in the turn it had. */
  private admit(v: Vehicle, pass: JunctionPass, turn = ++this.turns) {
    v.holds = pass;
    v.turn = turn;
    v.yields = [];
    for (const o of this.vehicles) {
      if (o === v || !o.active || o.holds?.key !== pass.key) continue;
      if (o.turn < turn) this.giveWay(v, o);
      else this.giveWay(o, v);
    }
  }

  /** Work out which of its places in the junction one vehicle must wait for another to pass. */
  private giveWay(v: Vehicle, to: Vehicle) {
    v.yields = v.yields.filter(y => y.to !== to);
    to.yields = to.yields.filter(y => y.to !== v);
    const [pass, theirPass] = [v.holds!, to.holds!];
    // Behind somebody from the same lane, following them is enough.
    if (this.sameLane(v, pass, to, theirPass)) return;
    const [from, start] = [Math.floor(this.sampleOf(v)), Math.floor(this.sampleOf(to))];
    const theirs = this.sweep(to, start, theirPass);
    const until = Int32Array.from(this.sweep(v, from, pass), m => {
      for (let j = theirs.length - 1; j >= 0; j--) if (touching(m, v, theirs[j], to, ELBOW)) return start + j;
      return -1;
    });
    if (until.some(u => u >= 0)) v.yields.push({ to, pass: theirPass, from, until });
  }

  /** How far it may go before it would be in the way of somebody who was in first. */
  private roomInJunction(v: Vehicle, pass: JunctionPass): number {
    v.yields = v.yields.filter(y => y.to.active && y.to.holds === y.pass);
    if (v.yields.length === 0) return Infinity;
    const lane = this.lane(v.pathIndex, v.kerbLane);
    const here = this.sampleOf(v);
    let room = Infinity;
    for (const { to, from, until } of v.yields) {
      const reached = this.sampleOf(to) - 1;
      for (let i = Math.max(0, Math.floor(here) - from); i < until.length; i++) {
        if (until[i] <= reached) continue;
        room = Math.min(room, ((from + i - 1 - here) * lane.length) / lane.last);
        break;
      }
    }
    // Nobody stops on a roundabout: they wait at the line until it is clear all the way.
    const toLine = pass.enter - v.position - v.length / 2;
    return pass.phase === null && toLine > -1 && room < Infinity ? Math.min(room, Math.max(0, toLine)) : room;
  }

  private sameLane(a: Vehicle, atA: JunctionPass, b: Vehicle, atB: JunctionPass): boolean {
    const point = (v: Vehicle, { enter }: JunctionPass) => {
      const lane = this.lane(v.pathIndex, v.kerbLane);
      return [read(lane, (enter / lane.length) * lane.last, 0), read(lane, (enter / lane.length) * lane.last, 2)];
    };
    const [[ax, az], [bx, bz]] = [point(a, atA), point(b, atB)];
    return Math.hypot(ax - bx, az - bz) < 2.5;
  }

  private sort() {
    for (const square of this.squares.values()) square.length = 0;
    for (const v of this.vehicles) {
      if (!v.active) continue;
      const key = squareOf(Math.floor(v.x / SQUARE), Math.floor(v.z / SQUARE));
      const square = this.squares.get(key);
      if (square) square.push(v);
      else this.squares.set(key, [v]);
    }
  }

  /** Bumper to bumper to whatever is ahead in the lane, and how fast that is going. */
  private ahead(v: Vehicle, look: number): Leader {
    const near = this.nearby;
    near.length = 0;
    const furthest = look + v.length + LONGEST;
    for (let i = Math.floor((v.x - furthest) / SQUARE); i <= (v.x + furthest) / SQUARE; i++) {
      for (let j = Math.floor((v.z - furthest) / SQUARE); j <= (v.z + furthest) / SQUARE; j++) {
        for (const o of this.squares.get(squareOf(i, j)) ?? NOBODY) {
          if (o === v || Math.abs(o.y - v.y) > HEADROOM * 2) continue;
          const reach = look + v.length + o.length;
          const x = o.x - v.x;
          const z = o.z - v.z;
          if (x * x + z * z > reach * reach) continue;
          const facing = o.dx * v.dx + o.dz * v.dz;
          // Close by and going the same way, the one in front goes first.
          if (facing > 0 && x * v.dx + z * v.dz <= 0 && Math.hypot(x, z) < (v.length + o.length) / 2 + 3) continue;
          near.push(o);
        }
      }
    }
    if (near.length === 0) return OPEN_ROAD;

    let lane = this.lane(v.pathIndex, v.kerbLane);
    let i = Math.ceil((v.position / lane.length) * lane.last);
    let along = (i / lane.last) * lane.length - v.position;
    let onNext = false;
    while (along < look) {
      if (i > lane.last) {
        if (onNext) break;
        onNext = true;
        const rest = lane;
        lane = this.lane(v.nextIndex, v.kerbLane);
        // Only if it carries on from here: a journey back the other way does not.
        const [e, p] = [rest.last * 3, lane.points];
        if (Math.hypot(p[0] - rest.points[e], p[2] - rest.points[e + 2]) > 3) break;
        i = 1;
      }
      const me = poseAt(lane, i, v.length, ghost);
      let found = OPEN_ROAD;
      for (const o of near) {
        if (!touching(me, v, o, o, ELBOW)) continue;
        const facing = o.dx * me.dx + o.dz * me.dz;
        // Oncoming traffic has its own half of the street.
        if (facing < -0.7) continue;
        const inside = (v.length + o.length) / 2 - ((o.x - me.x) * me.dx + (o.z - me.z) * me.dz);
        const gap = along - (facing > 0.95 ? inside : STEP);
        if (gap < found.gap) found = { gap, speed: Math.max(0, facing) * o.speed, who: o };
      }
      if (found.who) return found;
      i++;
      along += lane.length / lane.last;
    }
    return OPEN_ROAD;
  }

  /** Metres it may go on for before a line it must wait at, or Infinity. */
  private lineAhead(v: Vehicle, clock: number, leader: Leader): number {
    const front = v.position + v.length / 2;
    if (v.holds && v.position - v.length / 2 > v.holds.leave) v.holds = null;
    if (v.holds) {
      // Stuck behind somebody who came in later: they go through on its turn.
      const o = leader.who;
      if (o && o.holds?.key === v.holds.key && o.turn > v.turn && v.speed < 0.5) {
        const [first, second] = [v.turn, o.turn];
        v.turn = second;
        this.admit(o, o.holds, first);
        this.admit(v, v.holds, second);
      }
      return this.roomInJunction(v, v.holds);
    }

    const pass = this.lane(v.pathIndex, v.kerbLane).passes.find(p => p.leave > v.position && p.enter > v.position - 1);
    if (!pass) return Infinity;
    const toLine = pass.enter - front;
    const braking = (v.speed * v.speed) / (2 * v.driver.braking);
    const light = pass.phase === null ? 'green' : aspectFor(clock, pass.phase);
    if (light === 'red') return toLine;
    // Too far off to have to decide yet.
    if (toLine > braking + 6) return Infinity;
    if (light === 'amber' && toLine > braking * 0.6) return toLine;
    // Room to get out the other side, or it would stand across everyone's way.
    const out = pass.leave - front + v.length + 2;
    if (leader.gap < out && leader.speed < 2) return toLine;
    // Nor before the one in front has been let in.
    if (leader.gap < pass.leave - front - 2 && leader.who?.holds?.key !== pass.key) return toLine;
    this.admit(v, pass);
    return this.roomInJunction(v, pass);
  }

  step(delta: number, clock: number) {
    if (this.paths.length === 0) return;
    let tries = 0;
    for (const v of this.vehicles) {
      if (!v.wanted) { v.active = false; v.holds = null; }
      // A few each frame: laying out a journey for all of them at once is a stall.
      else if (!v.active && tries < 10) { tries++; this.spawn(v); }
    }

    this.sort();
    const { moves } = this;
    moves.length = 0;
    for (const v of this.vehicles) {
      if (!v.active) continue;
      const look = Math.max(45, desiredGap(v.speed, v.speed, v.driver) + 5);
      const leader = this.ahead(v, look);
      const line = this.lineAhead(v, clock, leader);
      // Stops with its bumper about a metre short of the line, not the two it
      // leaves to another vehicle.
      const [gap, speed] = line + 1 < leader.gap ? [line + 1, 0] : [leader.gap, leader.speed];
      const next = stepVehicle(v.speed, gap, speed, delta, v.driver);
      // However hard it has to brake, never into what is in front.
      const room = Math.max(0, Math.min(line, leader.gap - 0.3 + leader.speed * delta));
      if (next.travelled > room) moves.push(Math.min(next.speed, speed), room);
      else moves.push(next.speed, next.travelled);
    }

    let m = 0;
    for (const v of this.vehicles) {
      if (!v.active) continue;
      const [speed, travelled] = [moves[m++], moves[m++]];
      v.speed = speed;
      v.position += travelled;
      v.still = speed < 0.1 ? v.still + delta : 0;
      // ponytail: a knot nobody can leave is untied by moving one of them on;
      // real drivers would reverse.
      if (v.still > STUCK) this.spawn(v);
      else if (v.position >= this.paths[v.pathIndex].length) this.carryOn(v);
      else this.place(v);
    }
  }
}
