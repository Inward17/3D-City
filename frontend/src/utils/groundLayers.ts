/**
 * The stack of surfaces laid on the ground, in the order they must show.
 *
 * A dozen kinds of geometry lie within a few centimetres of the terrain - lawns,
 * banks, footways, carriageways, centre lines, junction surfaces, kerbs, paint.
 * They used to be separated by height alone: a centimetre or two each, and in
 * places none at all. The depth buffer cannot tell surfaces that close apart
 * at any real distance - with the camera's near plane at 1 m, the smallest
 * difference it resolves is 5 mm at 300 m, 2 cm at 600 m and 6 cm at 1 km - so
 * from an overview most of them collapsed into one depth and flickered against
 * each other.
 *
 * Height still decides up close, and it has to agree with this order: a layer
 * listed higher must never lie physically lower where the two overlap. What
 * this adds is a depth bias that breaks the ties height cannot, measured in
 * depth-buffer steps rather than metres, so it holds at every distance. The
 * step is small on purpose; a large bias lets the ground show through the foot
 * of whatever stands on it.
 */
export const GROUND_LAYER = {
  lawn: 1,
  lawnPath: 2,
  bank: 2,
  footway: 3,
  road: 4,
  centreLine: 5,
  junctionSurface: 6,
  // Paint under the kerbs, because the kerbs stand on it: where the stop line
  // runs into a corner, the kerb is ten centimetres above it.
  junctionPaint: 7,
  junctionKerb: 8
} as const;

export type GroundLayer = (typeof GROUND_LAYER)[keyof typeof GROUND_LAYER];

/** Material props placing a surface at its layer. Spread onto the material. */
export function groundLayer(layer: GroundLayer) {
  return {
    polygonOffset: true,
    // Negative pulls toward the camera. Factor scales with the surface's slope
    // on screen, where flicker is worst at grazing angles; units add a constant
    // number of depth steps.
    polygonOffsetFactor: -layer,
    polygonOffsetUnits: -layer * 2
  };
}
