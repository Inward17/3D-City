import * as THREE from 'three';
import seedrandom from 'seedrandom';

/**
 * One tiling noise texture, shared by every surface, the water and the clouds.
 *
 *   R   broad fractal noise: patches, stains, clouds
 *   G   fine grain: aggregate, plaster, soil
 *   BA  slope of a mix of the two, as a tangent-space normal's xy
 *
 * Generated rather than downloaded: nothing to license, nothing to fetch, and
 * the app still runs offline. A texture rather than noise evaluated in the
 * shader because it can be mipmapped - procedural noise sampled at a grazing
 * angle a kilometre away is sparkling static, and a mip chain is exactly the
 * filter that prevents it.
 */
const SIZE = 256;

/** Value noise on a lattice that wraps after `cells`, so the tile has no seam. */
function wrappingNoise(cells: number, seed: string) {
  const rng = seedrandom(seed);
  const lattice = Float32Array.from({ length: cells * cells }, () => rng());
  const at = (x: number, y: number) => lattice[(y % cells) * cells + (x % cells)];
  const ease = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

  return (u: number, v: number) => {
    const x = u * cells;
    const y = v * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = ease(x - x0);
    const fy = ease(y - y0);
    const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
    const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
    return top * (1 - fy) + bottom * fy;
  };
}

function fractal(cells: number, octaves: number, seed: string) {
  const layers = Array.from({ length: octaves }, (_, o) => wrappingNoise(cells << o, `${seed}${o}`));
  return (u: number, v: number) => {
    let sum = 0;
    let weight = 0;
    layers.forEach((layer, o) => {
      const w = 0.5 ** o;
      sum += layer(u, v) * w;
      weight += w;
    });
    return sum / weight;
  };
}

/** Stretch to the full 0-1 range; averaged octaves otherwise huddle round 0.5. */
function normalise(values: Float32Array) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) { min = Math.min(min, v); max = Math.max(max, v); }
  for (let i = 0; i < values.length; i++) values[i] = (values[i] - min) / (max - min || 1);
}

export function noisePixels(size = SIZE): Uint8Array {
  const broadAt = fractal(4, 5, 'broad');
  const grainAt = fractal(32, 3, 'grain');
  const broad = new Float32Array(size * size);
  const grain = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      broad[y * size + x] = broadAt(x / size, y / size);
      grain[y * size + x] = grainAt(x / size, y / size);
    }
  }
  normalise(broad);
  normalise(grain);

  const height = (x: number, y: number) => {
    const i = ((y + size) % size) * size + ((x + size) % size);
    return broad[i] * 0.6 + grain[i] * 0.4;
  };
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const strength = 2.2;
      pixels[i * 4] = byte(broad[i]);
      pixels[i * 4 + 1] = byte(grain[i]);
      pixels[i * 4 + 2] = byte(0.5 + (height(x - 1, y) - height(x + 1, y)) * strength);
      pixels[i * 4 + 3] = byte(0.5 + (height(x, y - 1) - height(x, y + 1)) * strength);
    }
  }
  return pixels;
}

let texture: THREE.DataTexture | null = null;

/** Built on first use and kept for the life of the page. */
export function noiseTexture(): THREE.DataTexture {
  if (texture) return texture;
  texture = new THREE.DataTexture(noisePixels(), SIZE, SIZE, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}
