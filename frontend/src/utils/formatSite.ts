/** A site's coordinates as a drawing would print them. */
export const formatSite = (lat: number, lng: number) =>
  `${Math.abs(lat).toFixed(4)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lng).toFixed(4)}° ${lng < 0 ? 'W' : 'E'}`;

/**
 * Coordinates as somebody would paste them from a map: "18.5204, 73.8567".
 * Null when they are not a place.
 */
export function parseSite(text: string): { lat: number; lng: number } | null {
  const parts = text.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 2 || !parts.every(Number.isFinite)) return null;
  const [lat, lng] = parts;
  // Mercator, and with it the map and the elevation tiles, stops at 85 degrees.
  return Math.abs(lat) <= 85 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}
