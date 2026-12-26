import * as THREE from 'three';
import { PART } from '../utils/vehicleGeometries';
import { surfaceUniforms } from './surface';
import { noiseTexture } from './noiseTexture';

/**
 * What vehicles are made of, and the light and spray they throw.
 *
 * One material for a whole vehicle. Each triangle says which part it is, and
 * the shader gives it that part's finish: lacquered paint, glass, rubber,
 * bright metal, or a lamp that is on or off. `aDrive`, one per vehicle, is how
 * it is moving: wheel angle, braking, a fixed random number, and speed.
 */
export const vehicleUniforms = {
  /** Head and tail lamps, 0 off to 1 on. */
  uLamps: { value: 0 }
};

const is = (part: keyof typeof PART) => `(part == ${PART[part]})`;

export function vehicleMaterial(): THREE.MeshPhysicalMaterial {
  surfaceUniforms.uNoise.value ??= noiseTexture();
  const material = new THREE.MeshPhysicalMaterial({
    vertexColors: true, roughness: 0.4, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05
  });

  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, vehicleUniforms, {
      uNoise: surfaceUniforms.uNoise, uWet: surfaceUniforms.uWet, uSnow: surfaceUniforms.uSnow
    });

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        attribute float aPart;
        attribute vec3 aWheel;
        attribute vec4 aDrive;
        varying float vPart;
        varying vec3 vLocal;
        varying vec3 vUpward;
        varying vec4 vDrive;
      `)
      // The instance colour is the paint; it must not tint the tyres.
      .replace('#include <color_vertex>', '#include <color_vertex>\nif (aPart > 0.5) vColor = color;')
      .replace('#include <beginnormal_vertex>', /* glsl */ `
        #include <beginnormal_vertex>
        // Rolling towards +X carries the top of the wheel forward.
        float roll = aWheel.z > 0.0 ? -aDrive.x : 0.0;
        mat2 turn = mat2(cos(roll), sin(roll), -sin(roll), cos(roll));
        objectNormal.xy = turn * objectNormal.xy;
      `)
      .replace('#include <begin_vertex>', /* glsl */ `
        #include <begin_vertex>
        if (aWheel.z > 0.0) transformed.xy = aWheel.xy + turn * (transformed.xy - aWheel.xy);
        // The nose dips under braking; the wheels stay on the road.
        else transformed.y -= aDrive.y * transformed.x * 0.014;
        vPart = aPart;
        vDrive = aDrive;
        vLocal = transformed;
        vUpward = mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal;
      `);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        uniform sampler2D uNoise;
        uniform float uWet;
        uniform float uSnow;
        uniform float uLamps;
        varying float vPart;
        varying vec3 vLocal;
        varying vec3 vUpward;
        varying vec4 vDrive;
      `)
      .replace('#include <color_fragment>', /* glsl */ `
        #include <color_fragment>
        int part = int(vPart + 0.5);
        bool isPaint = ${is('paint')};
        bool isGlass = ${is('glass')} || ${is('saloon')};
        bool isLamp = ${is('headlamp')} || ${is('tailLamp')} || ${is('sign')};
        float up = normalize(vUpward).y;

        // Road film: thickest at the sills, gone by the windows, and more of it
        // on some vehicles than on others.
        float film = texture2D(uNoise, vLocal.xy * vec2(0.23, 0.6) + vDrive.z * 7.0).r;
        film *= (1.0 - smoothstep(0.25, 1.1, vLocal.y)) * (0.25 + vDrive.z * 0.6);
        film *= isGlass || isLamp ? 0.3 : 1.0;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.17, 0.145, 0.115), film);

        // Snow lies on the roof and bonnet; a warm screen is kept clear.
        float lying = uSnow * smoothstep(0.7, 0.95, up) * (isGlass || isLamp ? 0.0 : 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.84, 0.90), lying);
      `)
      .replace('#include <roughnessmap_fragment>', /* glsl */ `
        float roughnessFactor = isPaint ? 0.38 : isGlass ? 0.05 : ${is('rubber')} ? 0.92
          : ${is('metal')} ? 0.30 : ${is('trim')} ? 0.62 : 0.12;
        roughnessFactor = mix(roughnessFactor, 0.9, max(film, lying));
        roughnessFactor *= 1.0 - uWet * 0.45;
      `)
      .replace('#include <metalnessmap_fragment>', /* glsl */ `
        float metalnessFactor = isPaint ? 0.22 : isGlass ? 0.55 : ${is('metal')} ? 0.75 : 0.0;
        metalnessFactor *= 1.0 - max(film, lying);
      `)
      .replace('#include <emissivemap_fragment>', /* glsl */ `
        #include <emissivemap_fragment>
        if (${is('headlamp')}) totalEmissiveRadiance += vec3(1.0, 0.94, 0.82) * (0.08 + uLamps * 11.0);
        if (${is('tailLamp')}) totalEmissiveRadiance += vec3(1.0, 0.045, 0.02) * (uLamps * 1.6 + vDrive.y * 7.0);
        if (${is('saloon')}) {
          // Ceiling lights at the top of the glass, heads and seats at the bottom.
          float seats = texture2D(uNoise, vec2((vLocal.x + vLocal.z) * 0.21, vDrive.z)).g;
          float inside = smoothstep(1.3 + seats * 0.35, 1.5 + seats * 0.35, vLocal.y) * smoothstep(1.2, 2.5, vLocal.y);
          totalEmissiveRadiance += vec3(1.0, 0.86, 0.62) * uLamps * (0.06 + inside * 0.42);
        }
        if (${is('sign')}) {
          // Rows of amber dots, broken up into something like words.
          vec2 dot2 = fract(vec2(vLocal.x + vLocal.z, vLocal.y) * 28.0) - 0.5;
          float word = step(0.42, texture2D(uNoise, floor(vec2(vLocal.x + vLocal.z, vLocal.y) * 28.0) * 0.031 + vDrive.z).g);
          totalEmissiveRadiance += vec3(1.0, 0.45, 0.05) * smoothstep(0.42, 0.2, length(dot2)) * word * (1.4 + uLamps * 2.0);
        }
      `)
      // Lacquer belongs on the paint alone, and dirt or snow hides it.
      .replace('#include <lights_physical_fragment>', /* glsl */ `
        #include <lights_physical_fragment>
        material.clearcoat *= isPaint ? 1.0 - max(film, lying) : 0.0;
      `);
  };
  material.customProgramCacheKey = () => 'vehicle';
  return material;
}

/** Light thrown on the road ahead, and faintly through the air to it. */
export function beamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...vehicleUniforms, uWet: surfaceUniforms.uWet },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -24,
    vertexShader: /* glsl */ `
      attribute vec3 aBeam;
      varying vec3 vBeam;
      varying float vAway;
      void main() {
        vBeam = aBeam;
        vec4 eye = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vAway = -eye.z;
        gl_Position = projectionMatrix * eye;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uLamps;
      uniform float uWet;
      varying vec3 vBeam;
      varying float vAway;
      void main() {
        // vBeam: along the beam 0-1, across it -1 to 1, and which of the two it is.
        // Clamped: a hair past 1 and pow() returns NaN, which bloom spreads to
        // the whole screen.
        float along = clamp(vBeam.x, 0.0, 1.0);
        float across = 1.0 - smoothstep(0.15, 1.0, abs(vBeam.y));
        float pool = across * smoothstep(0.0, 0.12, along) * pow(1.0 - along, 1.4) * mix(0.17, 0.26, uWet);
        float air = across * pow(1.0 - along, 2.2) * mix(0.05, 0.13, uWet);
        float alpha = mix(pool, air, step(0.5, vBeam.z)) * uLamps * (1.0 - smoothstep(180.0, 520.0, vAway));
        gl_FragColor = vec4(vec3(1.0, 0.92, 0.76), alpha);
      }
    `
  });
}

export function beamGeometry(length: number, width: number, lampHeight: number): THREE.BufferGeometry {
  const position: number[] = [];
  const beam: number[] = [];
  const quad = (corners: Array<[number, number, number, number, number]>, kind: number) => {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const [x, y, z, along, across] = corners[i];
      position.push(x, y, z);
      beam.push(along, across, kind);
    }
  };
  const start = length / 2;
  const [near, far] = [width * 0.62, 5.2];
  const steps = 6;
  const reach = 17;
  for (let s = 0; s < steps; s++) {
    const [a, b] = [s / steps, (s + 1) / steps];
    const half = (t: number) => near + (far - near) * t;
    // Split down the middle, so `across` falls away to both sides.
    for (const side of [-1, 1]) {
      quad([
        [start + a * reach, 0.13, 0, a, 0], [start + b * reach, 0.13, 0, b, 0],
        [start + b * reach, 0.13, side * half(b), b, side], [start + a * reach, 0.13, side * half(a), a, side]
      ], 0);
    }
  }
  // In the air: a shallow fan from each lamp, upright and flat.
  for (const lamp of [-1, 1]) {
    const z = lamp * width * 0.38;
    const end = start + 8;
    for (const side of [-1, 1]) {
      quad([[start, lampHeight, z, 0, 0], [end, lampHeight * 0.55, z, 1, 0], [end, lampHeight * 0.55, z + side * 1.4, 1, side], [start, lampHeight, z + side * 0.12, 0, side]], 1);
      quad([[start, lampHeight, z, 0, 0], [end, lampHeight * 0.55, z, 1, 0], [end, lampHeight * 0.55 + side * 0.6, z, 1, side], [start, lampHeight + side * 0.1, z, 0, side]], 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('aBeam', new THREE.Float32BufferAttribute(beam, 3));
  return geometry;
}

/** Water thrown up behind the wheels on a wet road. */
export function sprayMaterial(): THREE.ShaderMaterial {
  surfaceUniforms.uNoise.value ??= noiseTexture();
  return new THREE.ShaderMaterial({
    uniforms: { ...vehicleUniforms, uWet: surfaceUniforms.uWet, uTime: surfaceUniforms.uTime, uNoise: surfaceUniforms.uNoise },
    transparent: true, depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      attribute vec4 aDrive;
      uniform float uTime;
      varying vec2 vCorner;
      varying float vAlpha;
      varying float vSeed;
      uniform float uWet;
      void main() {
        float age = fract(aSeed.x + uTime * (1.3 + aSeed.y * 0.5));
        float speed = aDrive.w;
        // uv holds the wheel the drop came off; position, the corner of its card.
        vec3 from = vec3(uv.x, 0.15, uv.y);
        vec3 at = from + vec3(-age * (1.2 + speed * 0.28), age * (1.0 - age * 0.6) * 1.5 * (0.4 + aSeed.y), (aSeed.z - 0.5) * age * 1.3);
        vec4 eye = modelViewMatrix * instanceMatrix * vec4(at, 1.0);
        eye.xy += position.xy * (0.16 + age * 1.05);
        vCorner = position.xy;
        vSeed = aSeed.x;
        vAlpha = uWet * smoothstep(2.5, 11.0, speed) * smoothstep(0.0, 0.1, age) * (1.0 - age) * 0.34;
        gl_Position = projectionMatrix * eye;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uNoise;
      uniform float uLamps;
      varying vec2 vCorner;
      varying float vAlpha;
      varying float vSeed;
      void main() {
        float puff = 1.0 - smoothstep(0.1, 0.5, length(vCorner));
        puff *= smoothstep(0.25, 0.75, texture2D(uNoise, vCorner * 0.2 + vSeed * 3.0).r);
        gl_FragColor = vec4(mix(vec3(0.42, 0.46, 0.50), vec3(0.13, 0.14, 0.17), uLamps), vAlpha * puff);
      }
    `
  });
}

export function sprayGeometry(wheels: Array<{ x: number; z: number }>, each = 9): THREE.BufferGeometry {
  const position: number[] = [];
  const uv: number[] = [];
  const seed: number[] = [];
  wheels.forEach((wheel, w) => {
    for (let i = 0; i < each; i++) {
      const own = [0, 1, 2].map(k => Math.abs(Math.sin((w * 31 + i) * 12.9898 + k * 78.233) * 43758.5453) % 1);
      for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
        position.push(x, y, 0);
        uv.push(wheel.x, wheel.z);
        seed.push(...own);
      }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 3));
  return geometry;
}
