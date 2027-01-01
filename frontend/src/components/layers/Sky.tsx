import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { SUN_HAZE_GLSL } from '../../render/atmosphere';
import { noiseTexture } from '../../render/noiseTexture';
import { looksDifferent } from './skyPalette';
import { surfaceUniforms } from '../../render/surface';

/** Drawn round the eye and behind everything, so its size only has to fit between the camera's planes. */
const DOME_RADIUS = 4500;

export interface SkyLook {
  zenith: string;
  horizon: string;
  /** Unit vector towards the sun by day or the moon by night. */
  direction: [number, number, number];
  /** Colour of that light times its strength, as the scene's key light has it. */
  light: THREE.Color;
  night: boolean;
  /** Share of the sky under cloud, 0-1. */
  cloud: number;
}

/**
 * The sky, with a sun in it.
 *
 * Still a gradient between a zenith and a horizon colour rather than the
 * Preetham model drei's `<Sky>` uses, which is calibrated for a low sun and
 * returns white at the zenith when it stands overhead - where Pune's noon sun
 * always is. On top of that gradient go the things a real sky has: the glow
 * round the sun, its disc, and cloud lit from the sun's side.
 *
 * The horizon band is exactly the fog's colour plus the same sun haze the fog
 * adds, so distant ground fades into the sky with no line between them.
 */
const VERTEX = /* glsl */ `
  varying vec3 vDirection;
  void main() {
    vDirection = position;
    // Centred on the eye, so it can never be walked out of.
    gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uSun;
  uniform vec3 uLight;
  uniform float uNight;
  uniform float uCloud;
  uniform float uDisc;
  uniform float uTime;
  uniform sampler2D uNoise;
  varying vec3 vDirection;
  ${SUN_HAZE_GLSL}

  float cloudAt(vec2 p) {
    float n = texture2D(uNoise, p * 0.05 + uTime * 0.00022).r * 0.62;
    n += texture2D(uNoise, p * 0.13 - uTime * 0.00031).r * 0.26;
    n += texture2D(uNoise, p * 0.41 + uTime * 0.0005).r * 0.12;
    return n;
  }

  void main() {
    vec3 dir = normalize(vDirection);
    float up = max(dir.y, 0.0);
    float toward = max(dot(dir, uSun), 0.0);

    // Eased so the gradient gathers near the horizon, as the real sky's does.
    vec3 sky = mix(uHorizon, uZenith, pow(up, 0.55));
    sky += sunHaze(uLight, toward) * (1.0 - smoothstep(0.0, 0.45, up));
    // Forward scatter round the sun itself.
    sky += uLight * (0.10 * pow(toward, 48.0) + 0.05 * pow(toward, 9.0)) * mix(1.0, 0.4, uNight);

    // A cloud deck: a plane overhead, so clouds shrink towards the horizon.
    if (dir.y > 0.02 && uCloud > 0.0) {
      vec2 p = dir.xz / (dir.y + 0.12) * 2.6;
      float edge = mix(0.72, 0.34, uCloud);
      float body = cloudAt(p);
      float cover = smoothstep(edge, edge + 0.20, body);
      // Thinner towards the light means that side is lit.
      float lit = clamp(0.55 + (body - cloudAt(p + uSun.xz * 0.35)) * 3.2, 0.0, 1.0);
      vec3 shade = mix(uHorizon * 0.72, uHorizon * 1.05 + uLight * 0.20, lit);
      cover *= smoothstep(0.02, 0.16, dir.y) * 0.92;
      sky = mix(sky, shade + uLight * 0.10 * pow(toward, 10.0), cover);
      sky += uLight * uDisc * smoothstep(0.99984, 0.99990, toward) * (1.0 - cover) * mix(7.0, 2.2, uNight);
    } else {
      sky += uLight * uDisc * smoothstep(0.99984, 0.99990, toward) * mix(7.0, 2.2, uNight);
    }

    // Below the horizon only the reflection capture ever looks: the ground.
    sky = mix(sky, uHorizon * vec3(0.32, 0.34, 0.24), smoothstep(0.0, -0.12, dir.y) * (1.0 - uDisc));
    // Shade is lit by the sky and by everything the sky lights - walls, ground,
    // haze - which this capture has none of. Greying it stands in for them.
    sky = mix(sky, vec3(dot(sky, vec3(0.30, 0.59, 0.11))), (1.0 - uDisc) * 0.45);

    // A grain finer than one step of an 8-bit display, against banding.
    sky += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
    gl_FragColor = vec4(sky, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function skyMaterial(disc: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uSun: { value: new THREE.Vector3(0, 1, 0) },
      uLight: { value: new THREE.Color() },
      uNight: { value: 0 },
      uCloud: { value: 0 },
      uDisc: { value: disc ? 1 : 0 },
      uTime: surfaceUniforms.uTime,
      uNoise: { value: noiseTexture() }
    }
  });
}

function paint({ uniforms }: THREE.ShaderMaterial, look: SkyLook) {
  uniforms.uZenith.value.set(look.zenith);
  uniforms.uHorizon.value.set(look.horizon);
  uniforms.uSun.value.set(...look.direction).normalize();
  uniforms.uLight.value.copy(look.light);
  uniforms.uNight.value = look.night ? 1 : 0;
  uniforms.uCloud.value = look.cloud;
}

const DOME = new THREE.SphereGeometry(DOME_RADIUS, 48, 24);

/** Hidden, it still lights the scene; only the dome is not drawn. */
export function Sky({ look, visible = true }: { look: SkyLook; visible?: boolean }) {
  const { gl, scene } = useThree();
  const material = useMemo(() => skyMaterial(true), []);
  useEffect(() => () => material.dispose(), [material]);
  useLayoutEffect(() => paint(material, look), [material, look]);

  /*
    Light the scene with the sky itself.

    The sky is rendered into a cube and blurred by roughness (PMREM), and every
    standard material then takes its ambient light and its reflections from it:
    a wall facing the sunset is warm, one facing away is blue, glass and water
    show the actual sky. An ambient light is one colour from every direction,
    which is why shaded faces used to look like cut paper.

    Without the disc: at this resolution the sun would be a few absurdly bright
    texels, and the key light already stands for it.

    Taken again only when the sky has changed enough to see: with the clock
    running it was made afresh several times a second.
  */
  const capture = useRef<{ take: (look: SkyLook) => void; taken: SkyLook | null } | null>(null);
  useEffect(() => {
    const sky = new THREE.Scene();
    const captured = skyMaterial(false);
    sky.add(new THREE.Mesh(DOME, captured));
    const generator = new THREE.PMREMGenerator(gl);
    let target: THREE.WebGLRenderTarget | null = null;
    capture.current = {
      taken: null,
      take: now => {
        paint(captured, now);
        const before = target;
        target = generator.fromScene(sky, 0, 1, DOME_RADIUS * 2);
        scene.environment = target.texture;
        before?.dispose();
      }
    };
    return () => {
      capture.current = null;
      if (scene.environment === target?.texture) scene.environment = null;
      target?.dispose();
      generator.dispose();
      captured.dispose();
    };
  }, [gl, scene]);
  useEffect(() => {
    const camera = capture.current;
    if (!camera || (camera.taken && !looksDifferent(camera.taken, look))) return;
    camera.taken = look;
    camera.take(look);
  }, [gl, scene, look]);

  return <mesh visible={visible} geometry={DOME} material={material} frustumCulled={false} renderOrder={-10} />;
}
