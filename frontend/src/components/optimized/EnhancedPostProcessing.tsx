import { useState } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  Bloom, BrightnessContrast, EffectComposer, GodRays, HueSaturation, N8AO, ToneMapping, Vignette
} from '@react-three/postprocessing';
import { BlendFunction, ToneMappingMode } from 'postprocessing';
import * as THREE from 'three';
import { useCityStore } from '../../store/cityStore';
import { useSun } from '../../hooks/useSun';

/**
 * The camera and the darkroom: everything between the lit scene and the screen.
 *
 * Order matters. The scene arrives in linear light with no upper limit. Contact
 * shadow is part of the scene, so it comes first; bloom is light spilling in the
 * lens, so it needs those unlimited values; then the film response (tone
 * mapping) brings them into range, and only then is there a picture to grade.
 *
 * Tone mapping has to be here and not on the renderer. The composer turns the
 * renderer's own off while it is mounted, so the ACES curve the canvas asks for
 * had never been applied: bright walls and windows simply clipped to white.
 */
export function EnhancedPostProcessing() {
  const { weather, graphics } = useCityStore();
  const { sun, lampsOn: night } = useSun();
  const golden = sun.isUp && sun.elevation < 12;

  /*
    Shafts of light, when the sun is low enough to be in the picture. The
    effect smears the sun's glow outward and lets anything in front of it cut
    into the smear, so what is seen is the shadow of the skyline in the haze.
  */
  const [disc, setDisc] = useState<THREE.Mesh | null>(null);
  const shafts = graphics === 'high' && weather === 'clear' && sun.isUp && sun.elevation < 42;
  useFrame(({ camera }) => {
    disc?.position.set(sun.direction[0], sun.direction[1], sun.direction[2]).multiplyScalar(4200).add(camera.position);
  });

  // The grade: cool and flat in bad weather, warm and rich at sunset.
  const saturation = weather === 'clear' ? (golden ? 0.12 : 0.08) : -0.14;
  const contrast = weather === 'clear' ? 0.07 : 0.02;
  const hue = weather === 'clear' && !night ? -0.01 : 0.015;

  /*
    A list rather than conditional children: EffectComposer types its children
    as elements only, and rejects the `false` a skipped condition leaves.
  */
  const effects = [
    <Bloom
      key="bloom"
      mipmapBlur
      intensity={night ? 0.9 : 0.35}
      // In scene light, where 1 is a fully lit white wall.
      luminanceThreshold={night ? 0.9 : 1.6}
      luminanceSmoothing={0.3}
      radius={0.72}
    />,
    <ToneMapping key="tone" mode={ToneMappingMode.ACES_FILMIC} />,
    <HueSaturation key="grade" hue={hue} saturation={saturation} />,
    <BrightnessContrast key="contrast" brightness={night ? 0.02 : 0} contrast={contrast} />,
    <Vignette key="vignette" offset={0.28} darkness={0.42} />
  ];
  if (shafts && disc) {
    effects.unshift(
      <GodRays
        key="shafts" sun={disc} blendFunction={BlendFunction.SCREEN}
        samples={48} density={0.94} decay={0.93} weight={golden ? 0.5 : 0.28} exposure={golden ? 0.55 : 0.34} clampMax={1}
        resolutionScale={0.5}
      />
    );
  }
  if (graphics === 'high') {
    effects.unshift(
      <N8AO key="ao" halfRes aoRadius={6} distanceFalloff={1.2} intensity={2.2} quality="medium" color="black" />
    );
  }

  return (
    <>
      {shafts && (
        <mesh ref={setDisc} frustumCulled={false} raycast={() => null}>
          <sphereGeometry args={[46, 20, 12]} />
          <meshBasicMaterial color={golden ? '#ffe2bd' : '#fff6ea'} transparent depthWrite={false} fog={false} />
        </mesh>
      )}
      <EffectComposer multisampling={graphics === 'high' ? 4 : 0} frameBufferType={THREE.HalfFloatType}>
        {effects}
      </EffectComposer>
    </>
  );
}
