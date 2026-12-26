import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import seedrandom from 'seedrandom';
import { useCityStore } from '../../store/cityStore';
import { GROUND_EXTENT, GROUND_SAMPLE, GROUND_SEGMENTS, elevationAt, waterscape } from '../../utils/terrain';
import { GroundMask, MASK_EXTENT } from '../../render/groundMask';
import { surfaceUniforms } from '../../render/surface';
import { windUniform } from '../../render/foliage';

/** Side of the square of grass that travels with the camera, in metres. */
const PATCH = 150;
const TUFTS = 90_000;
const BLADES = 5;
/** Above this height a blade is thinner than a pixel, so none are drawn. */
const CEILING = 60;

/** The finished ground at every node, for the vertex shader to stand grass on. */
function groundTexture(): THREE.DataTexture {
  const n = GROUND_SEGMENTS + 1;
  const half = GROUND_EXTENT / 2;
  const water = waterscape();
  const data = new Float32Array(n * n * 2);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const height = water?.ground[k]
        // The last row and column lie on the mesh's edge, just outside its cells.
        ?? elevationAt(Math.min(half - 0.01, -half + i * GROUND_SAMPLE), Math.min(half - 0.01, -half + j * GROUND_SAMPLE));
      data[k * 2] = height;
      data[k * 2 + 1] = water && water.shore[k] > -GROUND_SAMPLE ? water.level[k] - height : -5;
    }
  }
  const texture = new THREE.DataTexture(data, n, n, THREE.RGFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

function tuftGeometry(): THREE.InstancedBufferGeometry {
  const rng = seedrandom('grass');
  const position: number[] = [];
  for (let b = 0; b < BLADES; b++) {
    const angle = (b / BLADES) * Math.PI * 2 + rng();
    const lean = 0.05 + rng() * 0.16;
    const out = rng() * 0.16;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const width = 0.024 + rng() * 0.016;
    const height = 0.16 + rng() * 0.22;
    const [x, z] = [c * out, s * out];
    position.push(x - s * width, 0, z + c * width, x + s * width, 0, z - c * width, x + c * lean, height, z + s * lean);
  }
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  const seed = new Float32Array(TUFTS * 4);
  for (let i = 0; i < seed.length; i++) seed[i] = rng();
  geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
  geometry.instanceCount = TUFTS;
  return geometry;
}

/**
 * Grass round the camera.
 *
 * One fixed set of tufts, each of which repeats every PATCH metres in both
 * directions; the shader draws whichever copy is nearest the eye, stood on the
 * ground read from a texture. So a few hundred thousand blades cover a site
 * that would need tens of millions, and nothing is updated from JavaScript.
 */
export function GrassField({ mask }: { mask: GroundMask }) {
  const mesh = useRef<THREE.Mesh>(null);
  const epoch = useCityStore(s => s.groundEpoch);
  const geometry = useMemo(() => tuftGeometry(), []);
  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     epoch versions the module-level ground the texture is read from. */
  const ground = useMemo(() => groundTexture(), [epoch]);
  const maskTexture = useMemo(() => {
    const texture = new THREE.CanvasTexture(mask.canvas);
    texture.flipY = false;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    return texture;
  }, [mask]);

  const uniforms = useMemo(() => ({
    uGround: { value: null as THREE.Texture | null },
    uMask: { value: null as THREE.Texture | null },
    uEye: { value: new THREE.Vector3() },
    uTime: surfaceUniforms.uTime, uNoise: surfaceUniforms.uNoise,
    uSnow: surfaceUniforms.uSnow, uWind: windUniform
  }), []);

  const material = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.85, metalness: 0 });
    m.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', /* glsl */ `
          #include <common>
          attribute vec4 aSeed;
          uniform sampler2D uGround;
          uniform sampler2D uMask;
          uniform sampler2D uNoise;
          uniform vec3 uEye;
          uniform float uTime;
          uniform float uWind;
          varying vec3 vBlade;

          // Height and water depth on the triangles the ground is drawn with.
          vec2 groundAt(vec2 p) {
            vec2 g = (p + ${(GROUND_EXTENT / 2).toFixed(1)}) / ${GROUND_SAMPLE.toFixed(1)};
            ivec2 c = clamp(ivec2(floor(g)), ivec2(0), ivec2(${GROUND_SEGMENTS - 1}));
            vec2 f = g - vec2(c);
            vec2 h00 = texelFetch(uGround, c, 0).rg;
            vec2 h10 = texelFetch(uGround, c + ivec2(1, 0), 0).rg;
            vec2 h01 = texelFetch(uGround, c + ivec2(0, 1), 0).rg;
            vec2 h11 = texelFetch(uGround, c + ivec2(1, 1), 0).rg;
            return f.x + f.y <= 1.0
              ? h00 + f.x * (h10 - h00) + f.y * (h01 - h00)
              : h11 + (1.0 - f.x) * (h01 - h11) + (1.0 - f.y) * (h10 - h11);
          }
        `)
        .replace('#include <begin_vertex>', /* glsl */ `
          const float PATCH = ${PATCH.toFixed(1)};
          vec2 spot = uEye.xz + mod(aSeed.xy * PATCH - uEye.xz, PATCH) - PATCH * 0.5;
          vec2 land = groundAt(spot);
          vec2 inMask = spot / ${MASK_EXTENT.toFixed(1)} + 0.5;
          float built = all(greaterThan(inMask, vec2(0.0))) && all(lessThan(inMask, vec2(1.0)))
            ? textureLod(uMask, inMask, 0.0).r : 0.0;

          // The same patches the ground shader paints, so the two agree.
          float patches = textureLod(uNoise, spot * 0.0021, 0.0).r;
          float meso = textureLod(uNoise, spot.yx * 0.017, 0.0).r;
          float dryness = smoothstep(0.38, 0.72, patches * 0.65 + meso * 0.35);
          float bare = smoothstep(0.72, 0.9, meso);

          float away = distance(spot, uEye.xz) / (PATCH * 0.5);
          float size = (0.65 + aSeed.z * 0.75) * (1.0 - dryness * 0.3);
          size *= (1.0 - smoothstep(0.55, 1.0, away)) * step(built, 0.15) * step(land.y, 0.0) * (1.0 - bare * 0.85);
          // Reeds: tall growth on the wet margin.
          float margin = smoothstep(-2.4, -0.7, land.y) * step(land.y, 0.0);
          size *= 1.0 + margin * step(0.45, aSeed.w) * 3.2;

          float turn = aSeed.w * 6.2831853;
          vec3 transformed = position;
          transformed.xz = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * transformed.xz;
          float gust = textureLod(uNoise, spot * 0.012 + uTime * vec2(0.03, 0.018), 0.0).r - 0.35;
          transformed.xz += vec2(0.85, 0.5) * gust * uWind * position.y * 0.75;
          transformed = transformed * size + vec3(spot.x, land.x, spot.y);

          vec3 lush = vec3(0.10, 0.17, 0.045);
          vec3 dry = vec3(0.30, 0.265, 0.12);
          vBlade = mix(lush, dry, dryness * 0.9) * (0.75 + position.y * 2.6) * (0.85 + aSeed.z * 0.45);
        `);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vBlade;\nuniform float uSnow;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = mix(vBlade, vec3(0.75, 0.79, 0.85), uSnow * 0.8);')
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nif (faceDirection < 0.0) normal = -normal;');
    };
    m.customProgramCacheKey = () => 'grass';
    return m;
  }, [uniforms]);

  useEffect(() => { uniforms.uGround.value = ground; return () => ground.dispose(); }, [ground, uniforms]);
  useEffect(() => { uniforms.uMask.value = maskTexture; return () => maskTexture.dispose(); }, [maskTexture, uniforms]);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);

  useFrame(({ camera }) => {
    if (!mesh.current) return;
    // Centred a little ahead of the eye: grass behind it is wasted.
    const ahead = camera.getWorldDirection(uniforms.uEye.value).setY(0).normalize().multiplyScalar(PATCH * 0.32);
    uniforms.uEye.value.copy(ahead).add(camera.position);
    mesh.current.visible = camera.position.y - elevationAt(camera.position.x, camera.position.z) < CEILING;
  });

  return <mesh ref={mesh} geometry={geometry} material={material} frustumCulled={false} receiveShadow />;
}
