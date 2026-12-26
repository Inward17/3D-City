import type { Location } from '../types/city';
import type { RoadNetwork } from '../utils/roadNetwork';
import { corridorSection } from '../utils/corridor';
import { getEffectiveDimensions } from '../utils/buildingDimensions';
import { roundaboutRadii } from '../utils/roadCrossings';
import { waterDepthAt } from '../utils/terrain';

/**
 * Where something is built, as a picture.
 *
 * Drawn once from the routed network and the real footprints, then read both by
 * the grass shader, thousands of times a frame, and by the tree planting. The
 * planting used to test against the straight line between the two buildings a
 * road joins, so wherever a road bent, trees grew in it.
 */
export const MASK_EXTENT = 1600;
const PIXELS = 2048;

export interface GroundMask {
  canvas: HTMLCanvasElement;
  /** Built on, or under water. Everything beyond the picture is open ground. */
  blocked: (x: number, z: number) => boolean;
}

export function paintGroundMask(network: RoadNetwork, locations: Location[]): GroundMask {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PIXELS;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const scale = PIXELS / MASK_EXTENT;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, PIXELS, PIXELS);
  ctx.setTransform(scale, 0, 0, scale, PIXELS / 2, PIXELS / 2);

  ctx.strokeStyle = ctx.fillStyle = '#fff';
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const { path, road } of network.roads) {
    ctx.lineWidth = corridorSection(road.type).edge * 2 + 1.5;
    ctx.beginPath();
    path.forEach((p, i) => (i ? ctx.lineTo(p.x, p.z) : ctx.moveTo(p.x, p.z)));
    ctx.stroke();
  }
  for (const crossing of network.crossings) {
    const radius = crossing.style === 'roundabout' ? roundaboutRadii(crossing).outer : crossing.junctionWidth;
    ctx.beginPath();
    ctx.arc(crossing.point.x, crossing.point.y, radius + 4, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const location of locations) {
    // A park is grass; only its fountain is not.
    const [x, , z] = location.position;
    if (location.type === 'Park') {
      ctx.beginPath();
      ctx.arc(x, z, 7.5, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    const { width, depth } = getEffectiveDimensions(location);
    ctx.fillRect(x - width / 2 - 2, z - depth / 2 - 2, width + 4, depth + 4);
  }

  const { data } = ctx.getImageData(0, 0, PIXELS, PIXELS);
  return {
    canvas,
    blocked: (x, z) => {
      const px = Math.floor(x * scale + PIXELS / 2);
      const py = Math.floor(z * scale + PIXELS / 2);
      const painted = px >= 0 && py >= 0 && px < PIXELS && py < PIXELS && data[(py * PIXELS + px) * 4] > 100;
      return painted || waterDepthAt(x, z) > 0;
    }
  };
}
