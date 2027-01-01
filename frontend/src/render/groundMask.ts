import type { Location } from '../types/city';
import type { RoadNetwork } from '../utils/roadNetwork';
import { corridorSection } from '../utils/corridor';
import { getEffectiveDimensions } from '../utils/buildingDimensions';
import { roundaboutRadii } from '../utils/roadCrossings';
import { PAINTED_EXTENT, waterDepthAt } from '../utils/terrain';
import { facing, Plot } from '../utils/plots';
import { doorOf, outwardOf, PATH_WIDTH, yardKind } from '../utils/yards';

/**
 * Where something is built, as a picture: red where nothing grows, green where
 * a plot is paved, blue where its garden is mown.
 *
 * Drawn once from the routed network and the real footprints, then read both by
 * the ground and grass shaders, thousands of times a frame, and by the tree
 * planting. Painting plots into the ground itself, rather than laying surfaces
 * on it, leaves nothing to show through or flicker.
 */

export interface GroundMask {
  canvas: HTMLCanvasElement;
  /** Built on, or under water. Everything beyond the picture is open ground. */
  blocked: (x: number, z: number) => boolean;
}

export function paintGroundMask(network: RoadNetwork, locations: Location[], plots: Plot[]): GroundMask {
  // Finer than a metre and a half everywhere, and than a metre in a district.
  const PIXELS = PAINTED_EXTENT > 1600 ? 4096 : 2048;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PIXELS;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const scale = PIXELS / PAINTED_EXTENT;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, PIXELS, PIXELS);
  ctx.setTransform(scale, 0, 0, scale, PIXELS / 2, PIXELS / 2);

  // Each colour adds to what is there, so a path is paving and garden at once.
  ctx.globalCompositeOperation = 'lighter';
  const streets = network.roads.map(r => r.road);
  for (const { ring, building } of plots) {
    if (!building) continue;
    const outline = new Path2D();
    ring.forEach((p, i) => (i ? outline.lineTo(p.x, p.z) : outline.moveTo(p.x, p.z)));
    outline.closePath();
    const paved = yardKind(building) === 'paved';
    ctx.fillStyle = paved ? '#ff0' : '#00f';
    ctx.fill(outline);
    if (yardKind(building) !== 'garden') continue;
    const turn = facing(building, streets);
    const [x, z] = doorOf(building, turn);
    const [fx, fz] = outwardOf(building, turn);
    ctx.save();
    ctx.clip(outline);
    ctx.lineWidth = PATH_WIDTH;
    ctx.strokeStyle = '#ff0';
    ctx.beginPath();
    ctx.moveTo(x, z);
    ctx.lineTo(x + fx * 60, z + fz * 60);
    ctx.stroke();
    ctx.restore();
  }

  ctx.strokeStyle = ctx.fillStyle = '#f00';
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
    const { width, depth, angle } = getEffectiveDimensions(location);
    ctx.save();
    ctx.translate(x, z);
    ctx.rotate(-angle);
    ctx.fillRect(-width / 2 - 2, -depth / 2 - 2, width + 4, depth + 4);
    ctx.restore();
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
