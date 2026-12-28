import * as THREE from 'three';
import { PERSON_PART } from '../utils/personGeometry';
import { surfaceUniforms } from './surface';
import { noiseTexture } from './noiseTexture';

/**
 * How a person moves, and what they are made of.
 *
 * `aWalk`, one per person: where they are in their stride (radians), a fixed
 * random number that chooses their skin, hair, trousers and what they carry,
 * and how long their stride is, 0 standing to 1 walking.
 */
const is = (part: keyof typeof PERSON_PART) => `(abs(aPart - ${PERSON_PART[part]}.0) < 0.5)`;

const POSE_PARS = /* glsl */ `
  attribute float aPart;
  attribute vec3 aJoint;
  attribute vec3 aWalk;
  uniform float uWet;
  mat2 bend(float a) { return mat2(cos(a), sin(a), -sin(a), cos(a)); }
  bool hasUmbrella() { return uWet > 0.35 && fract(aWalk.y * 7.13) < 0.7; }

  void pose(inout vec3 p, inout vec3 n) {
    float limb = abs(aJoint.z);
    if (limb > 0.5) {
      float side = sign(aJoint.z);
      // Arms swing against the legs.
      float phase = aWalk.x + (side > 0.0 ? 0.0 : 3.14159) + (limb > 1.5 ? 3.14159 : 0.0);
      float swing, fold;
      if (limb < 1.5) {
        swing = sin(phase) * 0.46 * aWalk.z;
        // The knee folds as the leg comes through, and is straight as it lands.
        fold = -(0.06 + 0.95 * pow(max(0.0, cos(phase)), 1.5)) * aWalk.z;
      } else {
        swing = sin(phase) * 0.38 * aWalk.z;
        fold = 0.28 + 0.2 * max(0.0, sin(phase));
        if (side > 0.0 && hasUmbrella()) { swing = 0.12; fold = 1.75; }
      }
      if (p.y < aJoint.y + 0.001) {
        p.xy = vec2(0.0, aJoint.y) + bend(fold) * (p.xy - vec2(0.0, aJoint.y));
        n.xy = bend(fold) * n.xy;
      }
      p.xy = vec2(0.0, aJoint.x) + bend(swing) * (p.xy - vec2(0.0, aJoint.x));
      n.xy = bend(swing) * n.xy;
    }
    // What this one is not carrying shrinks to nothing inside them.
    bool missing = (${is('bag')} && fract(aWalk.y * 3.7) > 0.35)
      || ((${is('umbrella')} || ${is('stick')}) && !hasUmbrella());
    if (missing) p = vec3(0.0, 1.0, 0.0);
    // Highest as one leg passes the other, lowest with both on the ground.
    p.y -= (0.5 - 0.5 * cos(aWalk.x * 2.0)) * 0.045 * aWalk.z;
  }
`;

const uniforms = () => {
  surfaceUniforms.uNoise.value ??= noiseTexture();
  return { uNoise: surfaceUniforms.uNoise, uWet: surfaceUniforms.uWet, uSnow: surfaceUniforms.uSnow };
};

export function personMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, side: THREE.DoubleSide });

  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms());
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        ${POSE_PARS}
        varying float vPart;
        varying vec3 vBody;
        varying float vSeed;
        varying vec3 vUpward;
      `)
      .replace('#include <beginnormal_vertex>', /* glsl */ `
        #include <beginnormal_vertex>
        vec3 posed = position;
        pose(posed, objectNormal);
      `)
      .replace('#include <begin_vertex>', /* glsl */ `
        vec3 transformed = posed;
        vPart = aPart;
        vBody = position;
        vSeed = aWalk.y;
        vUpward = mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal;
      `);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        uniform sampler2D uNoise;
        uniform float uWet;
        uniform float uSnow;
        varying float vPart;
        varying vec3 vBody;
        varying float vSeed;
        varying vec3 vUpward;
        vec3 oneOf(float at, vec3 a, vec3 b, vec3 c, vec3 d) {
          float i = floor(fract(at) * 4.0);
          return i < 0.5 ? a : i < 1.5 ? b : i < 2.5 ? c : d;
        }
      `)
      .replace('#include <color_fragment>', /* glsl */ `
        #include <color_fragment>
        int part = int(vPart + 0.5);
        bool isSkin = part == ${PERSON_PART.skin};
        bool isCloth = part == ${PERSON_PART.coat} || part == ${PERSON_PART.trousers} || part == ${PERSON_PART.bag};
        if (isSkin) diffuseColor.rgb = oneOf(vSeed * 5.3, vec3(0.42, 0.235, 0.145), vec3(0.27, 0.135, 0.075), vec3(0.56, 0.35, 0.235), vec3(0.135, 0.066, 0.04));
        else if (part == ${PERSON_PART.trousers}) diffuseColor.rgb = oneOf(vSeed * 9.1, vec3(0.035, 0.045, 0.075), vec3(0.03), vec3(0.19, 0.155, 0.10), vec3(0.07, 0.085, 0.12));
        else if (part == ${PERSON_PART.hair}) diffuseColor.rgb = oneOf(vSeed * 13.7, vec3(0.012, 0.010, 0.010), vec3(0.03, 0.018, 0.012), vec3(0.012), vec3(0.20, 0.19, 0.18));
        else if (part == ${PERSON_PART.shoe}) diffuseColor.rgb = oneOf(vSeed * 17.9, vec3(0.02), vec3(0.09, 0.05, 0.03), vec3(0.5), vec3(0.03));
        else if (part == ${PERSON_PART.bag}) diffuseColor.rgb = oneOf(vSeed * 21.3, vec3(0.05, 0.06, 0.07), vec3(0.17, 0.10, 0.05), vec3(0.03, 0.07, 0.10), vec3(0.20, 0.05, 0.04));
        else if (part == ${PERSON_PART.umbrella}) diffuseColor.rgb = oneOf(vSeed * 25.1, vec3(0.018), vec3(0.03, 0.05, 0.11), vec3(0.22, 0.03, 0.035), vec3(0.018));
        else if (part == ${PERSON_PART.stick}) diffuseColor.rgb = vec3(0.25);

        // Folds and weave, so cloth is not one flat colour.
        float fold = texture2D(uNoise, vBody.zy * vec2(1.9, 0.7) + vBody.x * 0.8 + vSeed * 5.0).r;
        if (isCloth) diffuseColor.rgb *= 0.66 + fold * 0.68;

        float soaked = uWet * (isCloth || part == ${PERSON_PART.hair} ? 1.0 : 0.25);
        diffuseColor.rgb *= 1.0 - soaked * 0.38;
        float lying = uSnow * smoothstep(0.45, 0.95, normalize(vUpward).y) * (isSkin ? 0.0 : 0.85);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.84, 0.90), lying);
      `)
      .replace('#include <roughnessmap_fragment>', /* glsl */ `
        float roughnessFactor = isSkin ? 0.52 : isCloth ? 0.92 : part == ${PERSON_PART.hair} ? 0.45 : 0.5;
        roughnessFactor *= 1.0 - uWet * 0.4 * (1.0 - lying);
      `)
      /*
        Skin lets light in and out again a little way off, red furthest. On a
        figure this size that shows in one place: the edge of the shadow, which
        is soft and warm rather than a hard line. So the light is allowed to
        wrap past the edge, by a different amount for each colour.
      */
      .replace('#include <lights_fragment_end>', /* glsl */ `
        #include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
          if (isSkin) {
            vec3 reach = vec3(0.50, 0.20, 0.11);
            float facing = dot(normal, directionalLights[0].direction);
            vec3 wrapped = max((facing + reach) / ((1.0 + reach) * (1.0 + reach)), 0.0);
            vec3 beneath = max(wrapped - max(facing, 0.0), 0.0);
            // And through what is thin, seen against the sun.
            float through = pow(max(dot(-normalize(vViewPosition), directionalLights[0].direction), 0.0), 4.0) * 0.25;
            reflectedLight.directDiffuse += (beneath + through * vec3(1.0, 0.28, 0.14))
              * diffuseColor.rgb * directionalLights[0].color * RECIPROCAL_PI;
          }
        #endif
      `);
  };
  material.customProgramCacheKey = () => 'person';
  return material;
}

/** The same pose for the shadow, or a walking person would cast a standing one. */
export function personDepthMaterial(): THREE.MeshDepthMaterial {
  const material = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms());
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${POSE_PARS}`)
      .replace('#include <begin_vertex>', /* glsl */ `
        #include <begin_vertex>
        vec3 unused = vec3(0.0, 1.0, 0.0);
        pose(transformed, unused);
      `);
  };
  material.customProgramCacheKey = () => 'person-depth';
  return material;
}
