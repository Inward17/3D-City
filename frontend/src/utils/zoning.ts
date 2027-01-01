import { Location, ZoneType } from '../types/city';
import { STOREY_HEIGHT, getEffectiveDimensions, turned } from './buildingDimensions';
import { footprintCorners, footprintOf } from './buildingCollision';

/**
 * Land, and what may be built on it.
 *
 * The model had this the wrong way round. A building was a free-standing
 * object with a size, and everything else — the roads, the neighbours — bent
 * around it. Real planning runs the other way: the land exists first, it comes
 * with rules, and the building is whatever fits inside them. Which is why the
 * question a planner actually asks — "can I get 12,000 m² of floorspace on
 * this plot?" — could not be posed at all.
 *
 * So a parcel is the unit here, and a building is a consequence of one.
 *
 * The rules below are a plausible generic code rather than any real
 * jurisdiction's. Every authority differs and most differ per overlay; the
 * point is that the constraint exists and binds, not that these are Pune's
 * numbers. `ZONING_CODE` is the single place to change to adopt a real one.
 */

export interface ZoningRule {
  /**
   * Floor area ratio: total floorspace divided by parcel area. The main
   * control on development intensity nearly everywhere, and the one that
   * decides whether a site is worth building on at all.
   */
  maxFloorAreaRatio: number;
  /** Absolute height cap, metres. Binds where FAR alone would not. */
  maxHeight: number;
  /** Share of the parcel the footprint may cover, 0..1. */
  maxCoverage: number;
  /** Distance the building must stand back from the road frontage, metres. */
  frontSetback: number;
  /** Distance from each of the other boundaries, metres. */
  sideSetback: number;
}

/*
  Denser and taller where the city wants intensity, looser where it does not.
  Green space is deliberately near-unbuildable rather than absent from the
  table: a park with no rule would silently inherit whatever the default was.
*/
export const ZONING_CODE: Record<ZoneType, ZoningRule> = {
  residential:    { maxFloorAreaRatio: 2.0, maxHeight: 45, maxCoverage: 0.45, frontSetback: 6, sideSetback: 4 },
  commercial:     { maxFloorAreaRatio: 4.0, maxHeight: 90, maxCoverage: 0.65, frontSetback: 4, sideSetback: 3 },
  industrial:     { maxFloorAreaRatio: 1.5, maxHeight: 30, maxCoverage: 0.60, frontSetback: 9, sideSetback: 6 },
  healthcare:     { maxFloorAreaRatio: 2.5, maxHeight: 50, maxCoverage: 0.50, frontSetback: 8, sideSetback: 6 },
  education:      { maxFloorAreaRatio: 1.8, maxHeight: 30, maxCoverage: 0.40, frontSetback: 8, sideSetback: 6 },
  government:     { maxFloorAreaRatio: 3.0, maxHeight: 60, maxCoverage: 0.55, frontSetback: 8, sideSetback: 5 },
  transportation: { maxFloorAreaRatio: 2.0, maxHeight: 40, maxCoverage: 0.70, frontSetback: 5, sideSetback: 4 },
  green:          { maxFloorAreaRatio: 0.05, maxHeight: 8, maxCoverage: 0.05, frontSetback: 10, sideSetback: 10 },

  // Campus zones. A single owner developing one site, so setbacks are about
  // circulation and servicing rather than protecting a neighbour's daylight.
  admin:          { maxFloorAreaRatio: 3.0, maxHeight: 60, maxCoverage: 0.55, frontSetback: 6, sideSetback: 5 },
  research:       { maxFloorAreaRatio: 2.5, maxHeight: 40, maxCoverage: 0.50, frontSetback: 8, sideSetback: 6 },
  conference:     { maxFloorAreaRatio: 2.0, maxHeight: 30, maxCoverage: 0.55, frontSetback: 6, sideSetback: 5 },
  cafeteria:      { maxFloorAreaRatio: 1.2, maxHeight: 15, maxCoverage: 0.50, frontSetback: 5, sideSetback: 4 },
  clinic:         { maxFloorAreaRatio: 1.5, maxHeight: 20, maxCoverage: 0.45, frontSetback: 6, sideSetback: 5 },
  parking:        { maxFloorAreaRatio: 2.5, maxHeight: 25, maxCoverage: 0.80, frontSetback: 3, sideSetback: 3 },
  security:       { maxFloorAreaRatio: 0.8, maxHeight: 12, maxCoverage: 0.40, frontSetback: 4, sideSetback: 3 }
};

/** The code that applies where a location has no zone recorded. */
export const DEFAULT_ZONE: ZoneType = 'commercial';

export function ruleFor(location: Pick<Location, 'zone'>): ZoningRule {
  return ZONING_CODE[location.zone ?? DEFAULT_ZONE];
}

/**
 * A plot of land.
 *
 * The setback rules see the rectangle round it; the area is the plot's own.
 * Where the two come from is in parcels.ts.
 */
export interface Parcel {
  /** Centre, in world metres. */
  x: number;
  z: number;
  width: number;
  depth: number;
  /** Which side faces the road, and so takes the front setback. */
  frontage: 'north' | 'south' | 'east' | 'west';
  /** Its true area, where it is not a rectangle. */
  area?: number;
  /** How far the plot is turned, radians about Y. None outside a block. */
  angle?: number;
}

export const parcelArea = (parcel: Parcel): number => parcel.area ?? parcel.width * parcel.depth;

/**
 * The largest footprint permitted on a parcel, after setbacks and coverage.
 *
 * Two separate constraints, both binding. Setbacks fix where a building may
 * stand; coverage limits how much of what is left it may fill. A wide shallow
 * parcel is usually held by the setbacks, a large square one by coverage.
 */
export function buildableFootprint(parcel: Parcel, rule: ZoningRule): {
  width: number;
  depth: number;
} {
  let { width, depth } = insideSetbacks(parcel, rule);

  const allowed = parcelArea(parcel) * rule.maxCoverage;
  if (width * depth > allowed && width * depth > 0) {
    // Shrink both axes together, so a plot held by coverage keeps the
    // proportions the setbacks gave it rather than becoming a sliver.
    const scale = Math.sqrt(allowed / (width * depth));
    width *= scale;
    depth *= scale;
  }

  return { width, depth };
}

/** The part of a plot inside its setback lines. */
function insideSetbacks(parcel: Parcel, rule: ZoningRule): { width: number; depth: number } {
  const frontOnDepth = parcel.frontage === 'north' || parcel.frontage === 'south';

  // The frontage takes the deeper setback once; the opposite boundary and both
  // flanks take the side setback.
  const acrossFront = frontOnDepth
    ? parcel.depth - rule.frontSetback - rule.sideSetback
    : parcel.width - rule.frontSetback - rule.sideSetback;
  const acrossSide = frontOnDepth
    ? parcel.width - 2 * rule.sideSetback
    : parcel.depth - 2 * rule.sideSetback;

  return {
    width: Math.max(0, frontOnDepth ? acrossSide : acrossFront),
    depth: Math.max(0, frontOnDepth ? acrossFront : acrossSide)
  };
}

/** How far a building reaches over the setback lines of its plot, metres. */
function overSetback(location: Pick<Location, 'id' | 'type' | 'design' | 'position'>, parcel: Parcel, rule: ZoningRule): number {
  const { width, depth } = insideSetbacks(parcel, rule);
  // The side on the street stands further back, so the middle moves away from it.
  const shift = (rule.frontSetback - rule.sideSetback) / 2;
  const [cx, cz] = { north: [0, shift], south: [0, -shift], east: [-shift, 0], west: [shift, 0] }[parcel.frontage];
  return Math.max(...footprintCorners(footprintOf(location)).map(([x, z]) => {
    const [dx, dz] = turned(-(parcel.angle ?? 0), x - parcel.x, z - parcel.z);
    return Math.max(Math.abs(dx - cx) - width / 2, Math.abs(dz - cz) - depth / 2);
  }));
}

/**
 * How many storeys the code allows on this footprint.
 *
 * FAR is a budget of floorspace, so the taller a building the smaller its plate
 * has to be — squeezing the footprint buys height, which is exactly the
 * trade-off a developer is making and the one the app could not previously
 * express.
 */
export function permittedFloors(
  parcel: Parcel,
  rule: ZoningRule,
  footprintArea: number
): number {
  if (footprintArea <= 0) return 0;

  const byFloorSpace = Math.floor(
    (parcelArea(parcel) * rule.maxFloorAreaRatio) / footprintArea
  );
  const byHeight = Math.floor(rule.maxHeight / STOREY_HEIGHT);

  return Math.max(0, Math.min(byFloorSpace, byHeight));
}

export interface Compliance {
  /** Floorspace built, m². */
  floorArea: number;
  /** Floorspace the code allows on this parcel, m². */
  permittedFloorArea: number;
  floorAreaRatio: number;
  coverage: number;
  height: number;
  breaches: string[];
}

/**
 * Whether a building as designed would actually be consented.
 *
 * Reported rather than enforced. A scheme that breaches the code is a normal
 * thing to draw — half of planning is arguing about exactly that — and the app
 * should say so plainly instead of quietly preventing it.
 */
export function checkCompliance(
  location: Pick<Location, 'id' | 'type' | 'design' | 'zone' | 'position'>,
  parcel: Parcel
): Compliance {
  const rule = ruleFor(location);
  if (location.type === 'Park') {
    // Open ground. The size it has is only how much of it is laid out.
    return { floorArea: 0, permittedFloorArea: 0, floorAreaRatio: 0, coverage: 0, height: 0, breaches: [] };
  }
  const dims = getEffectiveDimensions(location);

  const footprint = dims.width * dims.depth;
  const floorArea = footprint * dims.floors;
  const area = parcelArea(parcel);

  const floorAreaRatio = area > 0 ? floorArea / area : 0;
  const coverage = area > 0 ? footprint / area : 0;

  const over = overSetback(location, parcel, rule);
  const breaches: string[] = [];

  if (floorAreaRatio > rule.maxFloorAreaRatio + 1e-6) {
    breaches.push(
      `floor area ratio ${floorAreaRatio.toFixed(2)} over the ${rule.maxFloorAreaRatio.toFixed(2)} limit`
    );
  }
  if (dims.height > rule.maxHeight + 1e-6) {
    breaches.push(`height ${dims.height.toFixed(0)} m over the ${rule.maxHeight} m limit`);
  }
  if (coverage > rule.maxCoverage + 1e-6) {
    breaches.push(
      `site coverage ${(coverage * 100).toFixed(0)}% over the ${(rule.maxCoverage * 100).toFixed(0)}% limit`
    );
  }
  if (over > 0.05) breaches.push(`stands ${over.toFixed(1)} m over the setback line`);

  return {
    floorArea,
    permittedFloorArea: area * rule.maxFloorAreaRatio,
    floorAreaRatio,
    coverage,
    height: dims.height,
    breaches
  };
}

/**
 * Development capacity of a set of parcels, whatever is currently drawn on
 * them.
 *
 * The number a planner is usually after: how much this land could take under
 * the present code. Comparing it against what is built is what identifies
 * where a plan is under-using its own allocation.
 */
export function developmentCapacity(
  parcels: Array<{ location: Pick<Location, 'id' | 'type' | 'design' | 'zone' | 'position'>; parcel: Parcel }>
): { built: number; permitted: number; utilisation: number } {
  let built = 0;
  let permitted = 0;

  for (const { location, parcel } of parcels) {
    const compliance = checkCompliance(location, parcel);
    built += compliance.floorArea;
    permitted += compliance.permittedFloorArea;
  }

  return {
    built,
    permitted,
    utilisation: permitted > 0 ? built / permitted : 0
  };
}
