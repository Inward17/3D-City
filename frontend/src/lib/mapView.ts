/** Metres round the equator, over the 512 pixels MapLibre draws it in at zoom 0. */
const METRES_PER_PIXEL = 40_075_016.686 / 512;
const METRES_PER_DEGREE = 111_320;

interface Point { x: number; y: number; z: number }

/**
 * The map camera that sees what the scene camera sees.
 *
 * Scene axes are x east, z south, y up, in metres from the site. Pitch is
 * measured from straight down and bearing clockwise from north.
 */
export function mapViewFor(
  camera: Point, target: Point, fovDegrees: number, viewportHeight: number,
  site: { latitude: number; longitude: number }
) {
  const [dx, dy, dz] = [target.x - camera.x, target.y - camera.y, target.z - camera.z];
  const distance = Math.hypot(dx, dy, dz) || 1;
  const cosLat = Math.cos((site.latitude * Math.PI) / 180);

  // Metres one pixel covers at the target, which fixes the zoom.
  const perPixel = (2 * distance * Math.tan((fovDegrees * Math.PI) / 360)) / Math.max(1, viewportHeight);

  return {
    center: [
      site.longitude + target.x / (METRES_PER_DEGREE * cosLat),
      site.latitude - target.z / METRES_PER_DEGREE
    ] as [number, number],
    zoom: Math.log2((METRES_PER_PIXEL * cosLat) / perPixel),
    pitch: Math.min(85, Math.max(0, (Math.atan2(Math.hypot(dx, dz), -dy) * 180) / Math.PI)),
    // North is -z. Looking along (dx, dz), east is dx and north is -dz.
    bearing: (Math.atan2(dx, -dz) * 180) / Math.PI
  };
}
