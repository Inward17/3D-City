import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import seedrandom from 'seedrandom';
import { useShallow } from 'zustand/react/shallow';
import { useCityStore } from '../store/cityStore';
import { Location } from '../types/city';
import { getEffectiveDimensions, turned } from '../utils/buildingDimensions';
import { groundLevelFor } from '../utils/terrain';
import { useSun } from '../hooks/useSun';
import { useUnmirrored } from '../hooks/useUnmirrored';
import { surfaceUniforms } from '../render/surface';
import { noiseTexture } from '../render/noiseTexture';
import { surface } from '../render/surface';

/**
 * Particles, moved entirely on the graphics card.
 *
 * Each has a random seed and the shader works out where it is from the time, so
 * thousands cost JavaScript nothing. Rain and snow used to be a React component
 * per drop, each running its own code every frame, and there were 900 of them
 * spread over the whole city: never enough to look like weather.
 *
 * Falling particles fill a box that travels with the camera but are fixed in
 * the world inside it. Fixed to the camera instead, the rain would slide along
 * with the view.
 */
const uniforms = {
  uTime: surfaceUniforms.uTime,
  uNoise: { value: null as THREE.Texture | null },
  /** Pixels per metre at one metre away. */
  uPixels: { value: 800 },
  uSunlight: { value: new THREE.Color() },
  uSunDirection: { value: new THREE.Vector3(0, 1, 0) },
  uAmbient: { value: new THREE.Color() }
};

const TRAVELLING = /* glsl */ `
  vec3 inBox(vec3 seed, vec3 velocity, vec3 box) {
    vec3 p = seed * box + velocity * uTime;
    return cameraPosition + mod(p - cameraPosition, box) - box * 0.5;
  }
`;

const RAIN = {
  vertexShader: /* glsl */ `
    attribute vec3 aSeed;
    attribute float aEnd;
    uniform float uTime;
    varying float vAlpha;
    ${TRAVELLING}
    void main() {
      vec3 velocity = vec3(1.6, -26.0 - aSeed.x * 7.0, 0.9);
      vec3 at = inBox(aSeed, velocity, vec3(110.0, 70.0, 110.0)) - normalize(velocity) * aEnd * 0.85;
      vec4 eye = viewMatrix * vec4(at, 1.0);
      vAlpha = (0.10 + 0.22 * aEnd) * smoothstep(0.6, 3.0, -eye.z) * (1.0 - smoothstep(35.0, 56.0, -eye.z));
      gl_Position = projectionMatrix * eye;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uAmbient;
    varying float vAlpha;
    void main() { gl_FragColor = vec4(uAmbient * 1.5, vAlpha); }
  `
};

/** Soft round grains: snow, and dust hanging in sunlight. */
const grains = (kind: 'snow' | 'dust') => ({
  vertexShader: /* glsl */ `
    attribute vec3 aSeed;
    uniform float uTime;
    uniform float uPixels;
    uniform vec3 uSunDirection;
    varying float vAlpha;
    varying float vGlow;
    ${TRAVELLING}
    void main() {
      ${kind === 'snow' ? /* glsl */ `
        vec3 box = vec3(95.0, 60.0, 95.0);
        vec3 at = inBox(aSeed, vec3(1.1, -1.9 - aSeed.y * 1.2, 0.6), box);
        at.xz += vec2(sin(uTime * 0.9 + aSeed.x * 40.0), cos(uTime * 0.7 + aSeed.z * 40.0)) * 0.7;
        float size = 0.045 + aSeed.x * 0.05;` : /* glsl */ `
        vec3 box = vec3(46.0, 22.0, 46.0);
        vec3 at = inBox(aSeed, vec3(0.35, -0.04, 0.22), box);
        at += vec3(sin(uTime * 0.5 + aSeed.y * 50.0), sin(uTime * 0.37 + aSeed.x * 50.0) * 0.6, cos(uTime * 0.43 + aSeed.z * 50.0)) * 0.5;
        float size = 0.012 + aSeed.x * 0.014;`}
      vec4 eye = viewMatrix * vec4(at, 1.0);
      float away = -eye.z;
      vAlpha = smoothstep(0.5, 2.0, away) * (1.0 - smoothstep(box.x * 0.36, box.x * 0.5, away));
      // Dust shows when it stands between the eye and the sun.
      vGlow = pow(max(dot(normalize(at - cameraPosition), uSunDirection), 0.0), 5.0);
      gl_PointSize = max(1.0, size * 2.0 * uPixels / away);
      gl_Position = projectionMatrix * eye;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uAmbient;
    uniform vec3 uSunlight;
    varying float vAlpha;
    varying float vGlow;
    void main() {
      float round = 1.0 - smoothstep(0.15, 0.5, length(gl_PointCoord - 0.5));
      ${kind === 'snow'
        ? 'gl_FragColor = vec4(uAmbient * 1.7 + uSunlight * 0.12, vAlpha * round * 0.9);'
        : 'gl_FragColor = vec4(uSunlight * (0.05 + vGlow * 0.55), vAlpha * round * (0.12 + vGlow * 0.6));'}
    }
  `
});

/** Steam off rooftop vents and kitchen flues, and water thrown by a fountain. */
const emitted = (kind: 'steam' | 'spray') => ({
  vertexShader: /* glsl */ `
    attribute vec3 aSource;
    attribute vec3 aSeed;
    uniform float uTime;
    uniform float uPixels;
    varying float vAge;
    varying float vSeed;
    void main() {
      vSeed = aSeed.x;
      ${kind === 'steam' ? /* glsl */ `
        float age = fract(aSeed.x + uTime * (0.10 + aSeed.y * 0.04));
        vec3 at = aSource + vec3((aSeed.yz - 0.5) * 0.8, 0.0).xzy;
        at += vec3(3.4, 0.0, 2.0) * age * age * (0.7 + aSeed.z * 0.6);
        at.y += age * (6.5 + aSeed.y * 2.5);
        at.xz += vec2(sin(age * 9.0 + aSeed.x * 30.0), cos(age * 8.0 + aSeed.y * 30.0)) * age * 0.7;
        float size = 0.7 + age * 3.2;` : /* glsl */ `
        // A thrown drop: up at launch speed, back down under gravity.
        float ring = step(0.35, aSeed.z);
        float speed = mix(8.2, 6.0, ring) * (0.92 + aSeed.x * 0.16);
        float age = fract(aSeed.x * 7.0 + uTime * 9.81 / (2.0 * speed));
        float t = age * 2.0 * speed / 9.81;
        float angle = floor(aSeed.y * 12.0) / 12.0 * 6.2831853 + (aSeed.x - 0.5) * 0.09;
        vec2 outward = vec2(cos(angle), sin(angle));
        vec3 at = aSource;
        at.xz += outward * mix((aSeed.y - 0.5) * 0.5 * t, 3.5 - 2.2 * t, ring);
        at.y += speed * t - 4.905 * t * t;
        float size = 0.05 + aSeed.y * 0.06 + age * 0.07;`}
      vAge = age;
      vec4 eye = viewMatrix * vec4(at, 1.0);
      gl_PointSize = clamp(size * uPixels / -eye.z, 1.0, 256.0);
      gl_Position = projectionMatrix * eye;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uAmbient;
    uniform vec3 uSunlight;
    uniform sampler2D uNoise;
    varying float vAge;
    varying float vSeed;
    void main() {
      float round = 1.0 - smoothstep(0.1, 0.5, length(gl_PointCoord - 0.5));
      ${kind === 'steam' ? /* glsl */ `
        float wisp = texture2D(uNoise, gl_PointCoord * 0.22 + vSeed * 5.0).r;
        float alpha = round * smoothstep(0.25, 0.8, wisp) * smoothstep(0.0, 0.12, vAge) * (1.0 - vAge) * 0.17;
        gl_FragColor = vec4(uAmbient * 1.5 + uSunlight * 0.16, alpha);` : /* glsl */ `
        gl_FragColor = vec4(uAmbient * 1.4 + uSunlight * 0.22, round * 0.62);`}
    }
  `
});

const material = (shader: { vertexShader: string; fragmentShader: string }, additive = false) =>
  new THREE.ShaderMaterial({
    ...shader, uniforms, transparent: true, depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending
  });

function seeds(count: number, seed: string, repeat = 1): Float32Array {
  const rng = seedrandom(seed);
  const out = new Float32Array(count * repeat * 3);
  for (let i = 0; i < count; i++) {
    const own = [rng(), rng(), rng()];
    for (let r = 0; r < repeat; r++) out.set(own, (i * repeat + r) * 3);
  }
  return out;
}

function useDisposable<T extends { dispose(): void }>(make: () => T, ...keys: unknown[]): T {
  /* eslint-disable-next-line react-hooks/exhaustive-deps -- `keys` stand for what `make` reads. */
  const value = useMemo(make, keys);
  useEffect(() => () => value.dispose(), [value]);
  return value;
}

function Rain({ count }: { count: number }) {
  const geometry = useDisposable(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 6), 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seeds(count, 'rain', 2), 3));
    g.setAttribute('aEnd', new THREE.BufferAttribute(Float32Array.from({ length: count * 2 }, (_, i) => i % 2), 1));
    return g;
  }, count);
  const shader = useDisposable(() => material(RAIN), 'rain');
  return <lineSegments geometry={geometry} material={shader} frustumCulled={false} renderOrder={5} />;
}

function Grains({ kind, count }: { kind: 'snow' | 'dust'; count: number }) {
  const geometry = useDisposable(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seeds(count, kind), 3));
    return g;
  }, `${kind}${count}`);
  const shader = useDisposable(() => material(grains(kind), kind === 'dust'), kind);
  return <points geometry={geometry} material={shader} frustumCulled={false} renderOrder={5} />;
}

function Emitters({ kind, sources, each }: { kind: 'steam' | 'spray'; sources: THREE.Vector3[]; each: number }) {
  const geometry = useDisposable(() => {
    const count = sources.length * each;
    const g = new THREE.BufferGeometry();
    const at = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) sources[Math.floor(i / each)].toArray(at, i * 3);
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    g.setAttribute('aSource', new THREE.BufferAttribute(at, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seeds(count, kind), 3));
    return g;
  }, sources, each);
  const shader = useDisposable(() => material(emitted(kind)), kind);
  if (sources.length === 0) return null;
  return <points geometry={geometry} material={shader} frustumCulled={false} renderOrder={4} />;
}

/** The basin the spray falls back into. */
function Fountain({ at }: { at: THREE.Vector3 }) {
  return (
    <group position={at}>
      <mesh position={[0, 0.15, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[5, 5.3, 1.1, 40, 1, true]} />
        <meshStandardMaterial color="#a8a196" roughness={0.85} side={THREE.DoubleSide} {...surface('concrete')} />
      </mesh>
      <mesh position={[0, 0.7, 0]} rotation={[-Math.PI / 2, 0, 0]} castShadow receiveShadow>
        <ringGeometry args={[4.55, 5.2, 40]} />
        <meshStandardMaterial color="#b7b0a4" roughness={0.8} {...surface('concrete')} />
      </mesh>
      <mesh position={[0, 0.45, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <circleGeometry args={[4.6, 40]} />
        <meshStandardMaterial color="#1f4a50" roughness={0.06} envMapIntensity={1.4} />
      </mesh>
      <mesh position={[0, 0.7, 0]} castShadow>
        <cylinderGeometry args={[0.35, 0.6, 1.6, 14]} />
        <meshStandardMaterial color="#a8a196" roughness={0.8} {...surface('concrete')} />
      </mesh>
    </group>
  );
}

export function Weather({ locations }: { locations: Location[] }) {
  const { weather, graphics } = useCityStore(useShallow(s => ({
    weather: s.weather, graphics: s.graphics
  })));
  const groundEpoch = useCityStore(s => s.groundEpoch);
  const { size, camera } = useThree();
  const { sun } = useSun();

  useEffect(() => {
    uniforms.uNoise.value = noiseTexture();
    uniforms.uSunDirection.value.set(...(sun.direction)).normalize();
    const low = Math.max(0, 1 - sun.elevation / 28);
    uniforms.uSunlight.value.set('#fff3e2').lerp(new THREE.Color('#ff9a4d'), low)
      .multiplyScalar(sun.isUp ? (weather === 'clear' ? 3 : 0.7) : 0.15);
    uniforms.uAmbient.value.set(sun.isUp ? '#8fa3b5' : '#2c3850').multiplyScalar(weather === 'snow' ? 1.1 : 0.85);
  }, [sun, weather]);

  useFrame(({ gl }) => {
    // Point sizes are in the screen's own pixels, not the page's.
    uniforms.uPixels.value = gl.getPixelRatio() * (size.height / 2) * camera.projectionMatrix.elements[5];
  });

  const fountains = useMemo(
    () => locations.filter(l => l.type === 'Park')
      .map(l => new THREE.Vector3(l.position[0], groundLevelFor(l), l.position[2])),
    /* eslint-disable-next-line react-hooks/exhaustive-deps --
       groundEpoch versions the ground groundLevelFor measures. */
    [locations, groundEpoch]
  );
  const spray = useMemo(() => fountains.map(f => f.clone().add(new THREE.Vector3(0, 0.6, 0))), [fountains]);

  // Kitchens and plant rooms that run all day.
  const vents = useMemo(
    () => locations.filter(l => ['Restaurant', 'Cafe', 'Hotel', 'Hospital'].includes(l.type)).map(l => {
      const { width, depth, height, angle } = getEffectiveDimensions(l);
      const [x, z] = turned(angle, width * 0.22, depth * 0.18);
      return new THREE.Vector3(l.position[0] + x, groundLevelFor(l) + height + 2.2, l.position[2] + z);
    }),
    /* eslint-disable-next-line react-hooks/exhaustive-deps -- as above. */
    [locations, groundEpoch]
  );

  // Left out of the river; the stone of a fountain is not.
  const particles = useUnmirrored<THREE.Group>();
  const share = graphics === 'high' ? 1 : 0.4;
  return (
    <>
    <group name="particles" ref={particles}>
      {weather === 'rain' && <Rain count={Math.round(14_000 * share)} />}
      {weather === 'snow' && <Grains kind="snow" count={Math.round(16_000 * share)} />}
      {weather === 'clear' && sun.isUp && graphics === 'high' && <Grains kind="dust" count={800} />}
      <Emitters kind="steam" sources={vents} each={26} />
      <Emitters kind="spray" sources={spray} each={Math.round(700 * share)} />
    </group>
    {fountains.map((at, i) => <Fountain key={i} at={at} />)}
    </>
  );
}
