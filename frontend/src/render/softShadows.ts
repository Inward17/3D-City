import * as THREE from 'three';

/**
 * Shadows that soften with distance from what casts them.
 *
 * The sun is a disc, not a point, so a shadow is sharp where a wall meets the
 * ground and blurred far from the top of a tower. First the map is searched for
 * what is in the way and how far off it is; that distance gives the width of
 * the blur, and the shadow is then averaged over it.
 *
 * The key light sets `shadow.radius` to the blur's width in texels for a
 * blocker at the far end of its range, so the shader needs no scale of its own.
 * Where the blur is finer than the map can show, three's own filter is left to
 * do the job.
 */
const SOFT = /* glsl */ `
  /** How much of the sun gets past, or -1 to leave it to the plain filter. */
  float softShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowRadius, vec3 at ) {
    float lit = - 1.0;
    // Eight looks for a blocker, sixteen for its shadow, on a spiral turned
    // differently at each pixel: fine grain in place of bands.
    if ( shadowRadius > 40.0 ) {
      vec2 texel = 1.0 / shadowMapSize;
      float turn = 6.2832 * fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
      // As far as a tall building's shadow could spread, and no more.
      float look = min( shadowRadius * 0.09, 14.0 );
      float blocker = 0.0;
      float blockers = 0.0;
      for ( int i = 0; i < 8; i ++ ) {
        float a = float( i ) * 2.399963 + turn;
        vec2 uv = at.xy + vec2( cos( a ), sin( a ) ) * sqrt( ( float( i ) + 0.5 ) / 8.0 ) * look * texel;
        float depth = unpackRGBAToDepth( textureLod( shadowMap, uv, 0.0 ) );
        if ( depth < at.z ) { blocker += depth; blockers += 1.0; }
      }
      float spread = min( shadowRadius * ( at.z - blocker / max( blockers, 1.0 ) ), 14.0 );
      if ( blockers < 0.5 ) {
        lit = 1.0;
      } else if ( spread > 1.5 ) {
        lit = 0.0;
        for ( int i = 0; i < 16; i ++ ) {
          float a = float( i ) * 2.399963 + turn;
          vec2 uv = at.xy + vec2( cos( a ), sin( a ) ) * sqrt( ( float( i ) + 0.5 ) / 16.0 ) * spread * texel;
          lit += step( at.z, unpackRGBAToDepth( textureLod( shadowMap, uv, 0.0 ) ) ) / 16.0;
        }
      }
    }
    return lit;
  }
`;

const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
if (!chunk.includes('softShadow')) {
  THREE.ShaderChunk.shadowmap_pars_fragment = chunk
    .replace('float getShadow(', `${SOFT}\n\tfloat getShadow(`)
    // The first is the directional light's; point lights have a function of their own.
    .replace('if ( frustumTest ) {', `
      float soft = frustumTest ? softShadow( shadowMap, shadowMapSize, shadowRadius, shadowCoord.xyz ) : - 1.0;
      if ( soft >= 0.0 ) shadow = soft;
      if ( frustumTest && soft < 0.0 ) {`);
}

/** Width of the sun as a slope, a little over the real 0.0093 for hazy air. */
const SUN_WIDTH = 0.013;

/** `shadow.radius` for a map with texels this big, over this range of depth. */
export const shadowSpread = (range: number, texel: number) => (SUN_WIDTH * range) / texel;
