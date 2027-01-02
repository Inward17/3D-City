import { Fragment, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  Bloom, BrightnessContrast, EffectComposer, FXAA, HueSaturation, N8AO, ToneMapping, Vignette
} from '@react-three/postprocessing';
import { EffectPass, GodRaysEffect, ToneMappingMode, type EffectComposer as Composer, type Pass } from 'postprocessing';
import * as THREE from 'three';
import { useCityStore } from '../../store/cityStore';
import { useSun } from '../../hooks/useSun';

/**
 * Shafts of light from the sun. Made here because the library's own component
 * makes a new effect, with its own buffers, every time it is drawn again and
 * never frees the last one.
 */
function SunShafts({ sun, golden }: { sun: THREE.Mesh; golden: boolean }) {
  const camera = useThree(s => s.camera);
  const effect = useMemo(
    () => new GodRaysEffect(camera, sun, { samples: 48, density: 0.94, decay: 0.93, clampMax: 1, resolutionScale: 0.5 }),
    [camera, sun]
  );
  useLayoutEffect(() => {
    effect.godRaysMaterial.weight = golden ? 0.5 : 0.28;
    effect.godRaysMaterial.exposure = golden ? 0.55 : 0.34;
  }, [effect, golden]);
  useEffect(() => () => effect.dispose(), [effect]);
  return <primitive object={effect} />;
}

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
 *
 * Over the street map only the film response and the smoothing are left. The
 * map is a separate element behind the canvas, which has to stay see-through.
 */
export function EnhancedPostProcessing({ overMap }: { overMap: boolean }) {
  const weather = useCityStore(s => s.weather);
  const graphics = useCityStore(s => s.graphics);
  const { sun, lampsOn: night } = useSun();
  const golden = sun.isUp && sun.elevation < 12;

  /*
    Shafts of light, when the sun is low enough to be in the picture. The
    effect smears the sun's glow outward and lets anything in front of it cut
    into the smear, so what is seen is the shadow of the skyline in the haze.
  */
  const [disc, setDisc] = useState<THREE.Mesh | null>(null);
  const shafts = !overMap && graphics === 'high' && weather === 'clear' && sun.isUp && sun.elevation < 42;
  useFrame(({ camera }) => {
    disc?.position.set(sun.direction[0], sun.direction[1], sun.direction[2]).multiplyScalar(4200).add(camera.position);
  });

  // The grade: cool and flat in bad weather, warm and rich at sunset.
  const saturation = weather === 'clear' ? (golden ? 0.12 : 0.08) : -0.14;
  const contrast = weather === 'clear' ? 0.07 : 0.02;
  const hue = weather === 'clear' && !night ? -0.01 : 0.015;

  // Nothing else frees these when the quality changes or the city is left.
  const [composer, setComposer] = useState<Composer | null>(null);
  const [ao, setAo] = useState<Pass | null>(null);
  useEffect(() => () => composer?.dispose(), [composer]);
  useEffect(() => () => ao?.dispose(), [ao]);

  /*
    A list rather than conditional children: EffectComposer types its children
    as elements only, and rejects the `false` a skipped condition leaves.
    Kept between renders, because a new list makes it rebuild every pass.

    And made anew all together when one changes. An effect with other settings
    is another effect, which goes to the end of the list: the glow after dark
    came after the film response, where nothing is brighter than white.
  */
  const effects = useMemo(() => {
    const tone = <ToneMapping key="tone" mode={ToneMappingMode.ACES_FILMIC} />;
    // The buffers smooth edges themselves, where the computer can afford it.
    const smooth = graphics === 'high' ? [] : [<FXAA key="smooth" />];
    if (overMap) return <Fragment key="map">{tone}{smooth}</Fragment>;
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
      tone,
      <HueSaturation key="grade" hue={hue} saturation={saturation} />,
      <BrightnessContrast key="contrast" brightness={night ? 0.02 : 0} contrast={contrast} />,
      <Vignette key="vignette" offset={0.28} darkness={0.42} />,
      ...smooth
    ];
    if (shafts && disc) {
      effects.unshift(
        <SunShafts key="shafts" sun={disc} golden={golden} />
      );
    }
    if (graphics === 'high') {
      effects.unshift(
        <N8AO ref={setAo} key="ao" halfRes aoRadius={6} distanceFalloff={1.2} intensity={2.2} quality="medium" color="black" />
      );
    }
    return <Fragment key={[graphics, night, golden, hue, saturation, contrast, shafts, disc?.id].join()}>{effects}</Fragment>;
  }, [overMap, graphics, night, golden, hue, saturation, contrast, shafts, disc]);

  // The composer joins effects into passes, and only takes the old ones off.
  useLayoutEffect(() => {
    const joined = composer?.passes.filter(pass => pass instanceof EffectPass) ?? [];
    return () => joined.forEach(pass => pass.dispose());
  }, [composer, effects]);

  return (
    <>
      {shafts && (
        <mesh ref={setDisc} frustumCulled={false} raycast={() => null}>
          <sphereGeometry args={[46, 20, 12]} />
          <meshBasicMaterial color={golden ? '#ffe2bd' : '#fff6ea'} transparent depthWrite={false} fog={false} />
        </mesh>
      )}
      <EffectComposer ref={setComposer} multisampling={graphics === 'high' ? 4 : 0} frameBufferType={THREE.HalfFloatType}>
        {effects}
      </EffectComposer>
    </>
  );
}
