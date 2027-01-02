import { useMemo, useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Stars } from '@react-three/drei';
import '../../render/atmosphere';
import { shadowSpread } from '../../render/softShadows';
import { surfaceUniforms } from '../../render/surface';
import { Sky, SkyLook } from './Sky';
import { SkyPalette, skyPalette } from './skyPalette';
import { useShallow } from 'zustand/react/shallow';
import { useCityStore } from '../../store/cityStore';
import { useSun } from '../../hooks/useSun';
import { PAINTED_EXTENT } from '../../utils/terrain';
import * as THREE from 'three';


/**
 * The key light, with its shadow map spent where the camera is looking.
 *
 * One map used to cover a fixed 900 m square, which is half a metre a texel
 * however close the view: at street level a lamp post's shadow was a blur and
 * a railing had none. The covered square now follows what the camera looks at
 * and shrinks as it moves in, so a close view gets shadows to match.
 *
 * It moves in whole texels, and its size in steps. Sliding smoothly would
 * resample every shadow edge each frame and set the whole city shimmering.
 */
function KeyLight({ direction, intensity, color, size }: {
  direction: THREE.Vector3; intensity: number; color: string; size: number;
}) {
  const stretch = PAINTED_EXTENT / 1600;
  // How far out the light is placed; only the direction carries meaning.
  const SUN_DISTANCE = 900 * stretch;
  const light = useRef<THREE.DirectionalLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  const scratch = useMemo(() => ({
    focus: new THREE.Vector3(), right: new THREE.Vector3(), up: new THREE.Vector3()
  }), []);

  const frame = useRef(0);
  useFrame(({ camera }) => {
    if (!light.current) return;
    /*
      Every other frame: the whole city is drawn again for it, and what moves in
      it goes a few centimetres in between. The light can move as it likes, as
      the map keeps the place it was drawn from.
    */
    const { shadow } = light.current;
    shadow.autoUpdate = false;
    shadow.needsUpdate = frame.current++ % 2 === 0;
    const { focus, right, up } = scratch;
    const controls = useCityStore.getState().cameraState.controls;
    focus.copy(controls?.target ?? focus.set(0, 0, 0));
    const distance = camera.position.distanceTo(focus);

    const step = 1.3;
    const wanted = Math.min(760 * stretch, Math.max(70, distance * 1.05));
    const half = step ** Math.ceil(Math.log(wanted) / Math.log(step));
    const texel = (half * 2) / size;

    // Axes of the shadow map, as three's lookAt will lay them out.
    right.crossVectors(THREE.Object3D.DEFAULT_UP, direction);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    up.crossVectors(direction, right);
    const snap = (axis: THREE.Vector3) => {
      const along = focus.dot(axis);
      focus.addScaledVector(axis, Math.round(along / texel) * texel - along);
    };
    snap(right);
    snap(up);

    target.position.copy(focus);
    target.updateMatrixWorld();
    light.current.position.copy(focus).addScaledVector(direction, SUN_DISTANCE);

    const camera2 = light.current.shadow.camera;
    if (camera2.right !== half) {
      camera2.left = camera2.bottom = -half;
      camera2.right = camera2.top = half;
      camera2.updateProjectionMatrix();
      shadow.needsUpdate = true;
      light.current.shadow.normalBias = texel * 1.6;
      // Contact-hardening shadows, where the map is fine enough to show them.
      light.current.shadow.radius = size > 2048 ? shadowSpread(SUN_DISTANCE * 2, texel) : 1;
    }
  });

  return (
    <>
      <primitive object={target} />
      <directionalLight
        // A light's shadow map cannot be resized once made.
        key={size}
        ref={light}
        target={target}
        intensity={intensity}
        color={color}
        castShadow
        shadow-mapSize={[size, size]}
        shadow-camera-near={1}
        shadow-camera-far={SUN_DISTANCE * 2}
        shadow-bias={-0.0003}
      />
    </>
  );
}

export function EnvironmentLayer() {
  const { weather, graphics, showGeoMap } = useCityStore(useShallow(s => ({
    weather: s.weather, graphics: s.graphics, showGeoMap: s.showGeoMap
  })));
  const { scene } = useThree();

  /*
    The real sun for this site and date, rather than a fixed east-west arc that
    put noon overhead everywhere on Earth on every day of the year. Sunrise and
    sunset now move with the season and the latitude, so the shadows a building
    casts are the ones it will actually cast.
  */
  const { sun, darkness } = useSun();
  const isNight = !sun.isUp;

  const direction = useMemo(
    () => new THREE.Vector3(
      sun.direction[0],
      // Keep the light above the horizon after dark so the moonlight stand-in
      // still shapes the buildings instead of lighting them from underneath.
      Math.max(sun.direction[1], sun.isUp ? 0.03 : 0.35),
      sun.direction[2]
    ).normalize(),
    [sun]
  );

  const sunIntensity = useMemo(() => {
    // Through more and more air as it sinks; then, once it is properly dark,
    // moonlight: enough to shape the buildings.
    let base = sun.isUp ? 3.4 * (0.35 + 0.65 * Math.min(1, sun.elevation / 14)) : 0.55 * darkness;
    if (weather === 'rain') base *= isNight ? 0.6 : 0.16;
    if (weather === 'snow') base *= isNight ? 0.9 : 0.34;
    return base;
  }, [sun, darkness, isNight, weather]);

  /*
    Warmth comes on with the sun's height rather than at a threshold. Lower sun
    shines through more air, which takes the blue out first.
  */
  const sunColor = useMemo(() => {
    if (isNight) return '#aebde8';
    const low = 1 - Math.min(1, Math.max(0, sun.elevation / 28));
    return `#${new THREE.Color('#fff3e2').lerp(new THREE.Color('#ff9a4d'), low ** 1.5).getHexString()}`;
  }, [isNight, sun.elevation]);

  // Day fades to gold and gold to night, instead of switching at a threshold.
  const config = useMemo(() => {
    const gold = Math.min(1, Math.max(0, (20 - sun.elevation) / 14));
    const mix = (a: SkyPalette, b: SkyPalette, t: number): SkyPalette => {
      const blend = (x: string, y: string) => `#${new THREE.Color(x).lerp(new THREE.Color(y), t).getHexString()}`;
      return {
        horizon: blend(a.horizon, b.horizon), zenith: blend(a.zenith, b.zenith),
        near: a.near + (b.near - a.near) * t, far: a.far + (b.far - a.far) * t
      };
    };
    const lit = mix(skyPalette(weather, false, false), skyPalette(weather, false, true), gold);
    return mix(lit, skyPalette('clear', true, false), darkness);
  }, [weather, sun.elevation, darkness]);

  const look = useMemo<SkyLook>(() => ({
    zenith: config.zenith,
    horizon: config.horizon,
    direction: direction.toArray(),
    light: new THREE.Color(sunColor).multiplyScalar(sunIntensity),
    night: isNight,
    cloud: weather === 'clear' ? (isNight ? 0.25 : 0.42) : 1
  }), [config, direction, sunColor, sunIntensity, isNight, weather]);

  // Weather soaks in and dries out over a few seconds rather than switching.
  const showContours = useCityStore(s => s.showContours);
  useFrame((_, delta) => {
    const ease = Math.min(1, delta * 1.2);
    surfaceUniforms.uTime.value += Math.min(delta, 0.1);
    surfaceUniforms.uWet.value += ((weather === 'rain' ? 1 : 0) - surfaceUniforms.uWet.value) * ease;
    surfaceUniforms.uSnow.value += ((weather === 'snow' ? 1 : 0) - surfaceUniforms.uSnow.value) * ease;
    surfaceUniforms.uContours.value = showContours ? 1 : 0;
  });

  // One fog for good: every material is looked at again when it is another one.
  const fog = useMemo(() => new THREE.Fog('#ffffff'), []);
  useEffect(() => {
    scene.fog = fog;
    return () => { scene.fog = null; };
  }, [scene, fog]);

  useEffect(() => {
    fog.color.set(config.horizon);
    [fog.near, fog.far] = [config.near, config.far].map(d => (d * PAINTED_EXTENT) / 1600);
    // Backs the dome, so anything it does not cover still matches the horizon
    // rather than showing the page through a transparent canvas.
    // Over the map there is nothing to back: the map is the ground and sky.
    scene.background = showGeoMap ? null : new THREE.Color(config.horizon);
  }, [scene, fog, config, showGeoMap]);

  return (
    <>
      {/* First, because the haze reads the sun from the first directional light. */}
      <KeyLight
        direction={direction}
        intensity={sunIntensity}
        color={sunColor}
        size={graphics === 'high' ? 4096 : 2048}
      />

      {/*
        A little light from nowhere. The sky does the ambient lighting now; this
        only keeps the city legible after dark, which matters more here than
        how dark a night really is.
      */}
      <ambientLight intensity={0.12 + darkness * 1.25} color={isNight ? '#6b7ba3' : '#dfe9f5'} />
      <hemisphereLight
        color={isNight ? '#4a5f8f' : '#bfe0ff'}
        groundColor={isNight ? '#2a3550' : '#6b7d5a'}
        intensity={0.22 + darkness * 1.1}
      />

      <Sky look={look} visible={!showGeoMap} />

      {darkness > 0.6 && weather === 'clear' && (
        <Stars radius={800} depth={120} count={2500} factor={5} saturation={0} fade speed={0.4} />
      )}
    </>
  );
}
