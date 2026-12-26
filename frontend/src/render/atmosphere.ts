import * as THREE from 'three';

/**
 * Aerial perspective in place of flat fog.
 *
 * Haze is lit: towards the sun it glows with forward-scattered light, away from
 * it it takes the colour of the sky. Stock fog is one colour in every
 * direction, which is why distance looked like a grey wash.
 *
 * Done by replacing three's fog chunk, so every standard material gets it
 * without being touched. The sun's direction is read from the first directional
 * light, which a lit material already has; unlit ones fall back to plain fog.
 * The key light must therefore stay the first directional light in the scene.
 *
 * The falloff is exponential rather than linear. It reaches the horizon colour
 * exactly at `fogFar`, so the edge of the ground still meets the sky unseen.
 */
THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float fogReach = clamp( vFogDepth / fogFar, 0.0, 1.0 );
    float fogFactor = 1.0 - exp( -1.9 * fogReach * fogReach );
    fogFactor = mix( fogFactor, 1.0, smoothstep( 0.72, 1.0, fogReach ) );
  #endif
  vec3 fogTint = fogColor;
  #if defined( STANDARD ) && NUM_DIR_LIGHTS > 0
    float towardSun = max( dot( -normalize( vViewPosition ), directionalLights[ 0 ].direction ), 0.0 );
    fogTint += directionalLights[ 0 ].color * ( 0.045 * pow( towardSun, 6.0 ) + 0.012 * towardSun );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogTint, fogFactor );
#endif
`;

/** The same glow, for the sky shader, so haze and horizon agree. */
export const SUN_HAZE_GLSL = /* glsl */ `
  vec3 sunHaze(vec3 sunLight, float towardSun) {
    return sunLight * (0.045 * pow(towardSun, 6.0) + 0.012 * towardSun);
  }
`;
