/** An [x, y, z] triple, as three.js and R3F expect for positions and scales. */
export type Vec3 = [number, number, number];

export type ZoneType =
  // City Planning Types
  | 'residential'
  | 'industrial'
  | 'commercial'
  | 'healthcare'
  | 'education'
  | 'government'
  | 'transportation'
  | 'green'
  // Corporate Campus Types
  | 'admin'
  | 'research'
  | 'conference'
  | 'cafeteria'
  | 'clinic'
  | 'parking'
  | 'security';

export type RoofStyle = 'flat' | 'pitched' | 'stepped';

/**
 * Per-building design overrides.
 *
 * Everything is optional: an absent field falls back to the type's default
 * footprint, so existing data keeps rendering exactly as before.
 */
export interface BuildingDesign {
  /** Footprint across X, in metres, before it is turned. */
  width?: number;
  /** Footprint across Z, in metres, before it is turned. */
  depth?: number;
  /**
   * Degrees it is turned from square to the map, anticlockwise from above.
   * 45 either way is every way a rectangle can stand.
   */
  angle?: number;
  /** Storey count; drives height at STOREY_HEIGHT metres each. */
  floors?: number;
  /** Overrides the facade colour. */
  color?: string;
  roof?: RoofStyle;
  /**
   * Occupant capacity, overriding the value derived from floor area.
   *
   * The geometric estimate is a reasonable default but can't know that a block
   * is half-empty, or that a depot holds far fewer people than its volume
   * suggests. Setting this pins the number; clearing it returns to the derived
   * value.
   */
  population?: number;
}

/** Every kind of building there is. */
export const BUILDING_TYPES = [
  'Building', 'Hospital', 'School', 'Library', 'Museum', 'Hotel', 'Restaurant', 'Cafe', 'Shop', 'Park'
] as const;

export interface Location {
  id: string;
  name: string;
  type: typeof BUILDING_TYPES[number];
  position: [number, number, number];
  description: string;
  color?: string;
  zone?: ZoneType;
  /** User customisations from the design editor. */
  design?: BuildingDesign;
}

/**
 * A street: a line on the ground in its own right.
 *
 * It used to be a pair of building ids, with the line worked out between them.
 * Cities are laid out the other way round - streets first, buildings on the
 * land left between them - so a street now owns its line, runs past buildings
 * rather than into them, and crosses as many other streets as it meets.
 */
export interface Road {
  id: string;
  name?: string;
  /** Centre-line in plan, as [x, z] points. */
  path: Array<[number, number]>;
  /**
   * The points it was drawn through, for dragging them again. `path` is what
   * they come to with the bends rounded. Absent on a street nobody has edited.
   */
  corners?: Array<[number, number]>;
  /** Length in metres; see streetLength. */
  distance: number;
  type: 'main' | 'secondary' | 'residential';
}

export interface CityData {
  locations: Location[];
  roads: Road[];
  modelType?: 'planning' | 'corporate';
}
