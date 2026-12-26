import * as THREE from 'three';
import { noiseTexture } from './noiseTexture';
import { ROAD_WIDTH } from '../utils/scale';

/** Side of the square of ground the plots are painted over, metres. */
export const MASK_EXTENT = 1600;

/**
 * Physically based surface detail for the scene's plain materials.
 *
 * Every surface was one flat colour with one roughness. Real ones vary at every
 * scale, and that variation - aggregate in tarmac, streaks down plaster, dry
 * patches in grass - is most of what the eye reads as "material". This adds it
 * to an ordinary MeshStandardMaterial in the shader, projected from world
 * position, so no mesh needs texture coordinates and neighbouring meshes line
 * up without a seam.
 *
 * The weather lives here too. Rain used to be blue discs floating at y = 0 and
 * snow a single flat sheet 1.4 km across at y = 0.02, which on any real hillside
 * cut straight through it. Wetness and snow are properties of a surface, so
 * every surface now works out its own from its slope.
 */
export type SurfaceKind =
  | 'ground' | 'asphalt' | 'concrete' | 'plaster' | 'roof' | 'bark'
  | 'road-main' | 'road-secondary' | 'road-residential' | 'footway' | 'paint' | 'steel';

/** Shared by reference with every patched material, so one write reaches all. */
export const surfaceUniforms = {
  uNoise: { value: null as THREE.Texture | null },
  /** What each plot is laid with; see groundMask. */
  uPlots: { value: null as THREE.Texture | null },
  /** 0 dry, 1 soaked. */
  uWet: { value: 0 },
  /** 0 bare, 1 snowed over. */
  uSnow: { value: 0 },
  uTime: { value: 0 },
  /** 1 draws five-metre contour lines on the ground. */
  uContours: { value: 0 }
};

/**
 * A carriageway: not just tarmac, but tarmac that has been driven on.
 *
 * Laid out from the ribbon's own coordinates - metres across from the
 * centre-line and metres along - so everything follows the road round its
 * bends. Tyres polish two tracks down each lane, engines drip between them,
 * the surface cracks and is patched, and the paint wears where it is run over.
 */
const road = (width: number, lanesEachWay: number) => /* glsl */ `
  float across = (vSurfUv.x - 0.5) * ${width.toFixed(1)};
  float along = vSurfUv.y;
  float laneWidth = ${(width / 2 / lanesEachWay).toFixed(3)};
  float blur = fwidth(across) + 1e-4;
  float inLane = mod(abs(across), laneWidth) - laneWidth * 0.5;
  float laneId = floor(abs(across) / laneWidth) * sign(across) + step(0.0, across) * 0.5;

  float grain = texture2D(uNoise, surfUv * 0.55).g;
  float wear = texture2D(uNoise, surfUv * 0.035).r;
  float broad = texture2D(uNoise, surfUv.yx * 0.011).r;
  float edgeAway = ${(width / 2).toFixed(1)} - abs(across);
  diffuseColor.rgb *= 0.80 + grain * 0.40 + (wear - 0.5) * 0.45 + (broad - 0.5) * 0.35;
  surfRough = 0.94 - wear * 0.16;
  surfBump = surfaceSlope(surfUv * 0.55) * 0.30;

  // Two polished tracks a lane, and what drips between them.
  float track = (1.0 - smoothstep(0.10, 0.48, abs(abs(inLane) - 0.76))) * (0.6 + wear * 0.5);
  diffuseColor.rgb *= 1.0 - track * 0.17;
  surfRough -= track * 0.17;
  surfBump *= 1.0 - track * 0.55;
  float drip = smoothstep(0.46, 0.74, texture2D(uNoise, vec2(across * 0.3, along * 0.045)).r);
  diffuseColor.rgb *= 1.0 - drip * (1.0 - smoothstep(0.08, 0.5, abs(inLane))) * 0.34;

  // Cracks: where broad noise crosses its middle value, a line wanders.
  float vein = texture2D(uNoise, surfUv * 0.060).r + (grain - 0.5) * 0.045;
  float crack = 1.0 - smoothstep(0.0, 0.006 + fwidth(vein), abs(vein - 0.5));
  crack *= smoothstep(0.50, 0.68, broad) * clamp(0.02 / blur, 0.0, 1.0);
  diffuseColor.rgb *= 1.0 - crack * 0.6;

  // Patches: a trench dug up and filled in with newer, darker tarmac.
  float bay = floor(along / 23.0);
  vec2 chance = texture2D(uNoise, vec2(bay * 0.173, laneId * 0.291)).rg;
  if (chance.g > 0.60) {
    vec2 fromPatch = abs(vec2(inLane - (chance.r - 0.5) * 0.7, along - (bay + 0.5) * 23.0));
    vec2 size = vec2(0.45 + chance.r * 0.7, 1.0 + chance.g * 3.0);
    float outside = max(fromPatch.x - size.x, fromPatch.y - size.y);
    float patched = 1.0 - smoothstep(-blur, blur, outside);
    float seal = 1.0 - smoothstep(0.035, 0.05 + blur, abs(outside));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.040, 0.040, 0.043) * (0.7 + grain * 0.6), patched * 0.75);
    diffuseColor.rgb *= 1.0 - seal * 0.5;
    surfRough = mix(surfRough, 0.82, patched);
    surfRough = mix(surfRough, 0.45, seal);
  }

  // Paint, thinned by age and by tyres.
  float paint = 0.0;
  paint = max(paint, 1.0 - smoothstep(0.06, 0.06 + blur, abs(edgeAway - 0.34)));
  ${lanesEachWay > 1 ? /* glsl */ `
    float dash = 1.0 - smoothstep(-0.03, 0.03, abs(mod(along, 7.0) - 3.5) - 1.4);
    paint = max(paint, (1.0 - smoothstep(0.06, 0.06 + blur, abs(abs(across) - laneWidth))) * dash);
  ` : ''}
  paint *= smoothstep(0.20, 0.52, grain * 0.55 + texture2D(uNoise, surfUv * 0.09).r * 0.55) * clamp(0.13 / blur, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.60, 0.59, 0.55), paint * 0.88);
  surfRough = mix(surfRough, 0.6, paint);

  // Dust and grit the traffic sweeps to the edge.
  float gutter = (1.0 - smoothstep(0.05, 0.85, edgeAway)) * (0.35 + wear * 0.65);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.165, 0.12), gutter * 0.42);

  // Manhole covers: cast iron, ribbed, in the middle of a lane.
  float run = floor(along / 47.0);
  float lid = texture2D(uNoise, vec2(run * 0.317, laneId * 0.417 + 0.2)).g;
  if (lid > 0.52) {
    float r = length(vec2(inLane - (lid - 0.7) * 1.5, along - (run + 0.5) * 47.0));
    float cover = 1.0 - smoothstep(0.34, 0.34 + blur, r);
    float rim = 1.0 - smoothstep(0.02, 0.03 + blur, abs(r - 0.37));
    vec2 rib = step(0.5, fract(surfUv * 11.0));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.070, 0.066, 0.062) * (0.8 + 0.45 * abs(rib.x - rib.y)), cover);
    diffuseColor.rgb *= 1.0 - rim * 0.65;
    surfRough = mix(surfRough, 0.42, cover);
  }

  // Tyres clear snow; water stands in the gutter.
  surfClear = track;
  surfPool = 0.11 * (1.0 - smoothstep(0.1, 0.9, edgeAway)) - track * 0.03;
`;

const SHADE: Record<SurfaceKind, string> = {
  'road-main': road(ROAD_WIDTH.main, 2),
  'road-secondary': road(ROAD_WIDTH.secondary, 1),
  'road-residential': road(ROAD_WIDTH.residential, 1),
  /*
    Grass, dry grass, bare soil and rock, chosen by noise and slope. Two scales
    of noise, because one repeats visibly from the air.
  */
  ground: /* glsl */ `
    float patches = texture2D(uNoise, vSurfPos.xz * 0.0021).r;
    float meso = texture2D(uNoise, vSurfPos.zx * 0.017).r;
    float grain = texture2D(uNoise, vSurfPos.xz * 0.21).g;
    vec3 lush = vec3(0.085, 0.135, 0.038);
    vec3 dry = vec3(0.245, 0.225, 0.105);
    vec3 soil = vec3(0.19, 0.135, 0.085);
    vec3 rock = vec3(0.23, 0.22, 0.20);
    vec3 grass = mix(lush, dry, smoothstep(0.38, 0.72, patches * 0.65 + meso * 0.35));
    grass = mix(grass, soil, smoothstep(0.72, 0.9, meso) * 0.55);
    float steep = 1.0 - surfN.y;
    grass = mix(grass, rock, smoothstep(0.10, 0.26, steep + (meso - 0.5) * 0.08));

    vec2 inPlots = vSurfPos.xz / ${MASK_EXTENT.toFixed(1)} + 0.5;
    vec3 plot = all(lessThan(abs(inPlots - 0.5), vec2(0.5))) ? texture2D(uPlots, inPlots).rgb : vec3(0.0);
    float paved = smoothstep(0.4, 0.6, plot.g);
    float mown = smoothstep(0.4, 0.6, plot.b) * (1.0 - paved);
    // Mown grass: greener and more even, in the stripes a mower leaves.
    float stripe = smoothstep(-0.2, 0.2, sin(vSurfPos.x * 1.9 + meso * 1.5));
    grass = mix(grass, mix(lush, vec3(0.13, 0.175, 0.055), 0.35 + patches * 0.5) * (0.93 + stripe * 0.14), mown);
    // Paving: slabs a metre and a half across, stained and uneven in colour.
    vec2 slabs = vSurfPos.xz / 1.5;
    vec2 fromJoint = 0.5 - abs(fract(slabs) - 0.5);
    float soft = max(fwidth(slabs.x), fwidth(slabs.y));
    float joint = (1.0 - smoothstep(0.012, 0.02 + soft, min(fromJoint.x, fromJoint.y))) * clamp(0.03 / (soft + 0.01), 0.0, 1.0);
    float slab = texture2D(uNoise, floor(slabs) * 0.137).g;
    vec3 paving = vec3(0.235, 0.225, 0.205) * (0.85 + (slab - 0.5) * 0.25 + (meso - 0.5) * 0.5) * (1.0 - joint * 0.4);
    grass = mix(grass, paving, paved);
    // The vertex colour carries the hillshade and height tint as a multiplier.
    diffuseColor.rgb = grass * (0.72 + grain * 0.56) * diffuseColor.rgb * 2.0;
    surfRough = 0.96;
    surfBump = surfaceSlope(surfUv * 0.16) * 0.55 + surfaceSlope(surfUv * 0.023) * 0.35;
    surfBump *= 1.0 - paved * 0.75;
    if (uContours > 0.0) {
      float line = abs(fract(vSurfPos.y / 5.0 - 0.5) - 0.5) * 5.0 / max(fwidth(vSurfPos.y), 1e-4);
      diffuseColor.rgb *= 1.0 - uContours * 0.55 * (1.0 - smoothstep(0.6, 1.6, line));
    }
  `,
  asphalt: /* glsl */ `
    float grain = texture2D(uNoise, surfUv * 0.55).g;
    float wear = texture2D(uNoise, surfUv * 0.035).r;
    float patchy = texture2D(uNoise, surfUv.yx * 0.011).r;
    diffuseColor.rgb *= 0.78 + grain * 0.42 + (wear - 0.5) * 0.5 + (patchy - 0.5) * 0.35;
    surfRough = 0.94 - wear * 0.22;
    surfBump = surfaceSlope(surfUv * 0.55) * 0.30;
  `,
  // Paving slabs: a joint every 0.9 m, slightly off-colour slab to slab.
  concrete: /* glsl */ `
    float grain = texture2D(uNoise, surfUv * 0.32).g;
    float stain = texture2D(uNoise, surfUv * 0.045).r;
    vec2 cell = surfUv / 0.9;
    vec2 edge = abs(fract(cell) - 0.5);
    float width = 0.02 + max(fwidth(cell.x), fwidth(cell.y));
    float joint = smoothstep(0.5 - width, 0.5, max(edge.x, edge.y)) * clamp(0.06 / width, 0.0, 1.0);
    float slab = texture2D(uNoise, floor(cell) * 0.137).g;
    diffuseColor.rgb *= (0.82 + grain * 0.2 + (stain - 0.5) * 0.35 + (slab - 0.5) * 0.18) * (1.0 - joint * 0.45);
    surfRough = 0.88 - stain * 0.12;
    surfBump = surfaceSlope(surfUv * 0.32) * 0.22;
  `,
  /*
    Paving with a kerb painted black and white, as main streets' kerbs are here.
    The ribbon's first column is the kerb: nothing across it, only along.
  */
  footway: '',
  // Road paint: the tarmac shows through where tyres have worn it off.
  paint: /* glsl */ `
    float grain = texture2D(uNoise, surfUv * 0.55).g;
    float worn = smoothstep(0.20, 0.50, grain * 0.55 + texture2D(uNoise, surfUv * 0.09).r * 0.55);
    diffuseColor.rgb = mix(vec3(0.075, 0.073, 0.070), vec3(0.60, 0.59, 0.55) * (0.88 + grain * 0.24), 0.12 + worn * 0.88);
    surfRough = 0.78 - worn * 0.16;
    surfBump = surfaceSlope(surfUv * 0.55) * 0.18;
  `,
  // Galvanised and painted steel: streaked with dirt, and rusty near the foot.
  steel: /* glsl */ `
    float along = vSurfPos.x + vSurfPos.z;
    float streak = texture2D(uNoise, vec2(along * 0.9, vSurfPos.y * 0.05)).r;
    float speck = texture2D(uNoise, vec2(along, vSurfPos.y) * 0.4).g;
    float rust = smoothstep(0.60, 0.74, speck * 0.6 + streak * 0.4);
    diffuseColor.rgb *= 0.75 + streak * 0.5;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.065, 0.028), rust * 0.55);
    surfRough = clamp(roughness + (streak - 0.5) * 0.3 + rust * 0.4, 0.2, 1.0);
  `,
  // Weathering runs downward, so the streaks are stretched along the wall.
  plaster: /* glsl */ `
    float grain = texture2D(uNoise, surfUv * 0.28).g;
    float streak = texture2D(uNoise, surfUv * vec2(0.11, 0.012)).r;
    float stain = texture2D(uNoise, surfUv * 0.021).r;
    diffuseColor.rgb *= 0.90 + (grain - 0.5) * 0.14 + (streak - 0.5) * 0.24 + (stain - 0.5) * 0.18;
    surfRough = 0.86 - stain * 0.14;
    surfBump = surfaceSlope(surfUv * 0.28) * 0.16;
  `,
  roof: /* glsl */ `
    float grain = texture2D(uNoise, surfUv * 0.4).g;
    float stain = texture2D(uNoise, surfUv * 0.05).r;
    diffuseColor.rgb *= 0.72 + grain * 0.28 + stain * 0.42;
    surfRough = 0.93;
    surfBump = surfaceSlope(surfUv * 0.4) * 0.28;
  `,
  bark: /* glsl */ `
    float ridge = texture2D(uNoise, surfUv * vec2(0.9, 0.12)).g;
    diffuseColor.rgb *= 0.55 + ridge * 0.9;
    surfRough = 0.96;
    surfBump = surfaceSlope(surfUv * vec2(0.9, 0.12)) * 0.6;
  `
};

SHADE.footway = /* glsl */ `
  ${SHADE.concrete}
  if (vSurfUv.x < 0.045) {
    float block = vSurfUv.y / 1.2;
    float soft = fwidth(block) + 0.02;
    float white = smoothstep(0.25 - soft, 0.25 + soft, abs(fract(block) - 0.5));
    white = mix(white, 0.5, clamp(soft * 1.6 - 0.2, 0.0, 1.0));
    float flaked = smoothstep(0.24, 0.46, texture2D(uNoise, surfUv * 0.35 + vSurfUv.y * 0.07).g);
    vec3 painted = mix(vec3(0.028), vec3(0.62, 0.61, 0.57), white) * (0.8 + stain * 0.3);
    diffuseColor.rgb = mix(diffuseColor.rgb, painted, 0.35 + 0.6 * flaked);
    surfRough = 0.66;
    surfBump *= 0.4;
  }
`;

/** How much a surface pools water; walls and bark only darken. */
const PUDDLES: Record<SurfaceKind, number> = {
  ground: 0.55, asphalt: 1, concrete: 0.8, plaster: 0, roof: 0.7, bark: 0,
  'road-main': 1, 'road-secondary': 1, 'road-residential': 1, footway: 0.8, paint: 1, steel: 0
};

const VERTEX_PARS = /* glsl */ `
  varying vec3 vSurfPos;
  varying vec3 vSurfNormal;
  varying vec2 vSurfUv;
`;

const VERTEX_MAIN = /* glsl */ `
  {
    vec4 surfWorld = vec4(transformed, 1.0);
    vec3 surfDirection = objectNormal;
    #ifdef USE_INSTANCING
      surfWorld = instanceMatrix * surfWorld;
      surfDirection = mat3(instanceMatrix) * surfDirection;
    #endif
    vSurfPos = (modelMatrix * surfWorld).xyz;
    vSurfUv = uv;
    vSurfNormal = normalize(mat3(modelMatrix) * surfDirection);
  }
`;

const FRAGMENT_PARS = /* glsl */ `
  varying vec3 vSurfPos;
  varying vec3 vSurfNormal;
  varying vec2 vSurfUv;
  uniform sampler2D uNoise;
  uniform sampler2D uPlots;
  uniform float uWet;
  uniform float uSnow;
  uniform float uTime;
  uniform float uContours;
  vec2 surfBump = vec2(0.0);
  float surfRough = 0.9;
  float surfPuddle = 0.0;
  /** Kept clear of snow by traffic, and readier to hold water. */
  float surfClear = 0.0;
  float surfPool = 0.0;
  vec2 surfaceSlope(vec2 uv) { return texture2D(uNoise, uv).ba - 0.5; }
`;

/**
 * Props that turn a meshStandardMaterial into the given surface. Spread them:
 *
 *   <meshStandardMaterial color="#2b3038" {...surface('asphalt')} />
 */
export function surface(kind: SurfaceKind) {
  surfaceUniforms.uNoise.value ??= noiseTexture();
  return SURFACES[kind];
}

const SURFACES = Object.fromEntries(
  (Object.keys(SHADE) as SurfaceKind[]).map(kind => [kind, {
    onBeforeCompile: (shader: THREE.WebGLProgramParametersWithUniforms) => patch(shader, kind),
    // Without this every patched material would share the first one's program.
    customProgramCacheKey: () => `surface-${kind}`
  }])
) as Record<SurfaceKind, {
  onBeforeCompile: (shader: THREE.WebGLProgramParametersWithUniforms) => void;
  customProgramCacheKey: () => string;
}>;

function patch(shader: THREE.WebGLProgramParametersWithUniforms, kind: SurfaceKind) {
  Object.assign(shader.uniforms, surfaceUniforms);

  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_MAIN}`);

  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
    .replace('#include <color_fragment>', /* glsl */ `
      #include <color_fragment>
      vec3 surfN = normalize(vSurfNormal);
      // Undersides and back faces of double-sided strips still weather as tops.
      surfN.y = abs(surfN.y);
      vec3 surfAxis = abs(surfN);
      // Project along whichever axis the surface faces most nearly.
      vec2 surfUv = surfAxis.y > 0.6 ? vSurfPos.xz
        : surfAxis.x > surfAxis.z ? vSurfPos.zy : vSurfPos.xy;
      {
        ${SHADE[kind]}
      }

      // --- Rain -------------------------------------------------------------
      float surfLevel = smoothstep(0.93, 0.995, surfN.y);
      float hollow = texture2D(uNoise, surfUv * 0.028).r;
      surfPuddle = uWet * surfLevel * ${PUDDLES[kind].toFixed(2)} * smoothstep(0.56, 0.66, hollow + surfPool);
      diffuseColor.rgb *= 1.0 - uWet * 0.42;
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.45, surfPuddle);
      surfRough = mix(surfRough, surfRough * 0.5, uWet);
      surfRough = mix(surfRough, 0.05, surfPuddle);
      // Standing water is flat, bar the ripples falling rain puts on it.
      vec2 ripple = surfaceSlope(vSurfPos.xz * 0.9 + uTime * vec2(0.31, 0.17))
        + surfaceSlope(vSurfPos.zx * 1.3 - uTime * vec2(0.23, 0.29));
      surfBump = mix(surfBump * (1.0 - uWet * 0.4), ripple * 0.10, surfPuddle);

      // --- Snow: settles on what faces up, thinly at first --------------------
      float drift = texture2D(uNoise, vSurfPos.xz * 0.05).r;
      float surfSnow = uSnow * smoothstep(0.55, 0.85, surfN.y + (drift - 0.5) * 0.35)
        * ${kind === 'asphalt' || kind === 'paint' || kind.startsWith('road-') ? 'smoothstep(0.30, 0.6, drift) * (1.0 - surfClear * 0.85)' : '1.0'};
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.84, 0.90), surfSnow);
      surfRough = mix(surfRough, 0.8, surfSnow);
      surfBump *= 1.0 - surfSnow * 0.6;
    `)
    .replace('#include <roughnessmap_fragment>', /* glsl */ `
      #include <roughnessmap_fragment>
      // The material's own roughness still counts, as a multiplier about 0.85.
      roughnessFactor = clamp(surfRough * roughness / 0.85, 0.04, 1.0);
    `)
    .replace('#include <normal_fragment_maps>', /* glsl */ `
      #include <normal_fragment_maps>
      {
        vec3 tilt = surfAxis.y > 0.6 ? vec3(surfBump.x, 0.0, surfBump.y)
          : surfAxis.x > surfAxis.z ? vec3(0.0, surfBump.y, surfBump.x)
          : vec3(surfBump.x, surfBump.y, 0.0);
        normal = normalize(normal + (viewMatrix * vec4(tilt, 0.0)).xyz);
      }
    `);
}
