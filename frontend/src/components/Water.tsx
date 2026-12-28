import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useCityStore } from '../store/cityStore';
import { GROUND_EXTENT, GROUND_SAMPLE, GROUND_SEGMENTS, waterscape } from '../utils/terrain';
import { surfaceUniforms } from '../render/surface';
import { noiseTexture } from '../render/noiseTexture';
import { mirrorUniforms, WaterMirror } from '../render/waterMirror';

/**
 * The surface of the rivers and lakes.
 *
 * Built on the ground mesh's own nodes, so the depth handed to the shader is
 * exact and the shoreline is wherever the two surfaces really cross.
 */
function waterGeometry(): THREE.BufferGeometry | null {
  const water = waterscape();
  if (!water) return null;

  const n = GROUND_SEGMENTS + 1;
  const half = GROUND_EXTENT / 2;
  const slot = new Map<number, number>();
  const position: number[] = [];
  const depth: number[] = [];
  const index: number[] = [];

  const vertex = (node: number) => {
    const known = slot.get(node);
    if (known !== undefined) return known;
    const i = node % n;
    const j = (node - i) / n;
    position.push(-half + i * GROUND_SAMPLE, water.level[node], -half + j * GROUND_SAMPLE);
    depth.push(water.level[node] - water.ground[node]);
    slot.set(node, slot.size);
    return slot.size - 1;
  };

  for (let j = 0; j < GROUND_SEGMENTS; j++) {
    for (let i = 0; i < GROUND_SEGMENTS; i++) {
      const [a, b, c, d] = [j * n + i, j * n + i + 1, (j + 1) * n + i, (j + 1) * n + i + 1];
      // Cells with any water in them; the rest of the level is under the ground.
      if (Math.max(water.shore[a], water.shore[b], water.shore[c], water.shore[d]) <= 0) continue;
      const [va, vb, vc, vd] = [vertex(a), vertex(b), vertex(c), vertex(d)];
      index.push(va, vc, vb, vc, vd, vb);
    }
  }
  if (index.length === 0) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(depth, 1));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Water as a standard material with moving normals.
 *
 * Starting from the physically based material rather than a shader of its own
 * gives it the sun's glint, reflection with a proper Fresnel falloff,
 * shadows and haze for nothing. What is added: two sets of waves sliding over
 * each other, turbid shallows darkening into deep water, foam at the edge, and
 * the banks and buildings mirrored in it where the sky alone used to be.
 */
function patchWater(shader: THREE.WebGLProgramParametersWithUniforms) {
  Object.assign(shader.uniforms, {
    uNoise: surfaceUniforms.uNoise, uTime: surfaceUniforms.uTime, uWet: surfaceUniforms.uWet,
    ...mirrorUniforms
  });

  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', /* glsl */ `
      #include <common>
      attribute float aDepth;
      varying float vDepth;
      varying vec3 vWaterPos;
      uniform float uTime;
    `)
    .replace('#include <begin_vertex>', /* glsl */ `
      #include <begin_vertex>
      vDepth = aDepth;
      // A slow swell, dying away in the shallows so it never lifts off the bank.
      float swell = clamp(aDepth / 3.0, 0.0, 1.0) * 0.09;
      transformed.y += swell * (sin(position.x * 0.11 + uTime * 0.9) + cos(position.z * 0.13 - uTime * 0.7));
      vWaterPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
    `);

  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', /* glsl */ `
      #include <common>
      uniform sampler2D uNoise;
      uniform float uTime;
      uniform float uWet;
      uniform sampler2D uMirror;
      uniform mat4 uMirrorMatrix;
      uniform float uMirrorLevel;
      uniform float uMirrorOn;
      varying float vDepth;
      varying vec3 vWaterPos;
    `)
    .replace('#include <color_fragment>', /* glsl */ `
      #include <color_fragment>
      vec3 shallow = vec3(0.115, 0.125, 0.070);
      vec3 deep = vec3(0.012, 0.042, 0.048);
      float reach = smoothstep(0.0, 3.4, vDepth);
      diffuseColor.rgb = mix(shallow, deep, reach);
      diffuseColor.a = mix(0.45, 0.97, smoothstep(0.0, 1.5, vDepth));

      // Foam: a broken line that breathes in and out along the shore.
      float lap = 0.32 + 0.14 * sin(uTime * 0.8 + texture2D(uNoise, vWaterPos.xz * 0.013).r * 12.0);
      float broken = texture2D(uNoise, vWaterPos.xz * 0.16 + uTime * 0.012).g;
      float foam = (1.0 - smoothstep(0.0, lap, vDepth)) * smoothstep(0.42, 0.72, broken);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55, 0.57, 0.54), foam * 0.75);
      diffuseColor.a = max(diffuseColor.a, foam * 0.85);
    `)
    .replace('#include <roughnessmap_fragment>', /* glsl */ `
      #include <roughnessmap_fragment>
      roughnessFactor = mix(roughnessFactor, 0.8, foam);
    `)
    .replace('#include <lights_fragment_maps>', /* glsl */ `
      #include <lights_fragment_maps>
      {
        // Waves push the picture about, mostly up and down as on real water.
        vec4 at = uMirrorMatrix * vec4(vWaterPos.x, uMirrorLevel, vWaterPos.z, 1.0);
        vec3 tilt = (vec4(normal, 0.0) * viewMatrix).xyz;
        vec2 uv = at.xy / at.w + tilt.xz * vec2(0.05, 0.12);
        float there = uMirrorOn * (1.0 - smoothstep(0.4, 2.2, abs(vWaterPos.y - uMirrorLevel))) * (1.0 - foam);
        vec2 inside = smoothstep(vec2(0.0), vec2(0.03), uv) * smoothstep(vec2(0.0), vec2(0.03), 1.0 - uv);
        // Clamped: one lamp or the sun itself would sparkle on every wave.
        vec3 seen = min(texture2D(uMirror, uv).rgb, vec3(6.0));
        radiance = mix(radiance, seen, there * inside.x * inside.y);
      }
    `)
    .replace('#include <normal_fragment_maps>', /* glsl */ `
      #include <normal_fragment_maps>
      {
        vec2 a = texture2D(uNoise, vWaterPos.xz * 0.021 + uTime * vec2(0.0052, 0.0031)).ba - 0.5;
        vec2 b = texture2D(uNoise, vWaterPos.zx * 0.057 - uTime * vec2(0.0083, 0.0061)).ba - 0.5;
        vec2 rain = texture2D(uNoise, vWaterPos.xz * 0.9 + uTime * vec2(0.4, -0.3)).ba - 0.5;
        vec2 wave = a * 0.24 + b * 0.16 + rain * 0.22 * uWet;
        // Waves too small to see still roughen the reflection, not the outline.
        wave *= 1.0 / (1.0 + length(vViewPosition) * 0.0016);
        normal = normalize((viewMatrix * vec4(wave.x, 1.0, wave.y, 0.0)).xyz);
      }
    `);
}

export function Water() {
  const epoch = useCityStore(s => s.groundEpoch);
  const showGeoMap = useCityStore(s => s.showGeoMap);

  /* eslint-disable-next-line react-hooks/exhaustive-deps --
     epoch versions the module-level ground the geometry is read from. */
  const geometry = useMemo(() => waterGeometry(), [epoch]);
  useEffect(() => () => geometry?.dispose(), [geometry]);

  /** A few hundred points of the surface, to find the water in view. */
  const samples = useMemo(() => {
    const all = geometry?.attributes.position;
    if (!all) return new Float32Array();
    const step = Math.max(1, Math.floor(all.count / 400));
    return Float32Array.from(
      { length: Math.floor(all.count / step) * 3 }, (_, i) => all.array[Math.floor(i / 3) * step * 3 + (i % 3)]
    );
  }, [geometry]);

  const mesh = useRef<THREE.Mesh>(null);
  const reflecting = useCityStore(s => s.graphics === 'high') && geometry !== null && !showGeoMap;
  const mirror = useRef<WaterMirror | null>(null);
  useEffect(() => {
    if (!reflecting) return;
    mirror.current = new WaterMirror();
    return () => { mirror.current?.dispose(); mirror.current = null; };
  }, [reflecting]);
  useFrame(({ gl, scene, camera }) => {
    if (mesh.current) mirror.current?.update(gl, scene, camera, mesh.current, samples);
  });

  if (!geometry || showGeoMap) return null;
  surfaceUniforms.uNoise.value ??= noiseTexture();

  return (
    <mesh ref={mesh} geometry={geometry} receiveShadow name="water">
      <meshStandardMaterial
        transparent
        roughness={0.09}
        metalness={0}
        envMapIntensity={1.5}
        onBeforeCompile={patchWater}
        customProgramCacheKey={() => 'water'}
      />
    </mesh>
  );
}
