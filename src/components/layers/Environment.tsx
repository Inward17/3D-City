import { useMemo, useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { Stars } from '@react-three/drei';
import { skyPalette } from './skyPalette';
import { useCityStore } from '../../store/cityStore';
import { sunPosition } from '../../utils/solar';
import * as THREE from 'three';

/**
 * Sun elevation for a given hour. 6 = sunrise, 12 = noon, 18 = sunset.
 * Returns a unit-ish vector scaled out to sky distance.
 */
/** How far out the light is placed; only the direction carries meaning. */
const SUN_DISTANCE = 400;

/** Comfortably inside the camera's 6000 m far plane, outside the ground mesh. */
const DOME_RADIUS = 4500;

/**
 * The sky: a vertical gradient on the inside of a dome.
 *
 * Replaces drei's `<Sky>`, which renders the Preetham atmospheric model. That
 * model is calibrated for a sun low enough to scatter, and this app's default
 * site is Pune — where the noon sun stands 89° above the horizon. Evaluated at
 * that elevation it returns #f7fafb at the zenith: a white sky. It is not a
 * matter of tuning, either; three's own example parameters give #fbfdfd there,
 * and dropping the exposure to 0.25 still only reaches #eaeff2. The model is
 * simply outside its useful range with the sun overhead, which is precisely
 * where this app spends most of its time.
 *
 * A gradient cannot claim to be physically derived, but it is predictable at
 * every sun angle, and it extends to rain, snow and night — all of which
 * previously fell back to a flat background colour.
 */
function SkyDome({ zenith, horizon }: { zenith: string; horizon: string }) {
  const geometry = useMemo(() => {
    const sphere = new THREE.SphereGeometry(DOME_RADIUS, 32, 16);
    const position = sphere.attributes.position;
    const colours = new Float32Array(position.count * 3);

    const top = new THREE.Color(zenith);
    const bottom = new THREE.Color(horizon);
    const mixed = new THREE.Color();

    for (let i = 0; i < position.count; i++) {
      /*
        Blend by height up the dome, eased so the gradient concentrates near
        the horizon the way the real sky's does, instead of spreading evenly
        and leaving the band visible halfway up.
      */
      const up = Math.max(0, position.getY(i) / DOME_RADIUS);
      mixed.copy(bottom).lerp(top, Math.pow(up, 0.55));

      colours[i * 3] = mixed.r;
      colours[i * 3 + 1] = mixed.g;
      colours[i * 3 + 2] = mixed.b;
    }

    sphere.setAttribute('color', new THREE.BufferAttribute(colours, 3));
    return sphere;
  }, [zenith, horizon]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  return (
    <mesh geometry={geometry} frustumCulled={false}>
      <meshBasicMaterial
        vertexColors
        side={THREE.BackSide}
        fog={false}
        depthWrite={false}
        /*
          Untone-mapped, so the horizon is exactly the colour the fog is —
          which is also set without tone mapping, as a clear colour. Matching
          them is what removes the visible band where the ground's fogged edge
          met the sky.
        */
        toneMapped={false}
      />
    </mesh>
  );
}

export function EnvironmentLayer() {
  const { timeOfDay, weather, latitude, dayOfYear } = useCityStore();
  const { scene } = useThree();

  /*
    The real sun for this site and date, rather than a fixed east-west arc that
    put noon overhead everywhere on Earth on every day of the year. Sunrise and
    sunset now move with the season and the latitude, so the shadows a building
    casts are the ones it will actually cast.
  */
  const sun = useMemo(
    () => sunPosition(latitude, dayOfYear, timeOfDay),
    [latitude, dayOfYear, timeOfDay]
  );

  const isNight = !sun.isUp;
  // Low sun: warm light and long shadows, whatever the clock says.
  const isGolden = sun.isUp && sun.elevation < 12;

  const sunPositionVector = useMemo<[number, number, number]>(
    () => [
      sun.direction[0] * SUN_DISTANCE,
      // Keep the light above the horizon after dark so the moonlight stand-in
      // still shapes the buildings instead of lighting them from underneath.
      Math.max(sun.direction[1], 0.25) * SUN_DISTANCE,
      sun.direction[2] * SUN_DISTANCE
    ],
    [sun]
  );

  /*
    Night used to bottom out around 0.28 ambient with a 0.1 sun and a near-black
    fog colour, which crushed the whole city into an unreadable silhouette.
    The floor is now high enough to keep facades and streets legible while
    still reading clearly as night.
  */
  const ambientIntensity = useMemo(() => {
    let base = isNight ? 0.62 : 0.55;
    if (weather === 'rain') base *= 0.8;
    if (weather === 'snow') base *= 1.05;
    return base;
  }, [isNight, weather]);

  const sunIntensity = useMemo(() => {
    // At night this stands in for moonlight: enough to shape the buildings.
    let base = isNight ? 0.45 : isGolden ? 1.5 : 2.2;
    if (weather === 'rain') base *= 0.5;
    if (weather === 'snow') base *= 0.7;
    return base;
  }, [isNight, isGolden, weather]);

  const sunColor = isNight ? '#aebde8' : isGolden ? '#ffb375' : '#fff6e8';

  const config = useMemo(
    () => skyPalette(weather, isNight, isGolden),
    [weather, isNight, isGolden]
  );

  useEffect(() => {
    scene.fog = new THREE.Fog(config.horizon, config.near, config.far);
    // Backs the dome, so anything it does not cover still matches the horizon
    // rather than showing the page through a transparent canvas.
    scene.background = new THREE.Color(config.horizon);

    return () => {
      scene.fog = null;
    };
  }, [scene, config]);

  return (
    <>
      <ambientLight intensity={ambientIntensity} color={isNight ? '#5b6b8f' : '#ffffff'} />

      {/* Key light / sun. Shadow frustum sized to the city rather than the old
          ±100 box, which clipped shadows off most of the map. */}
      <directionalLight
        position={sunPositionVector}
        intensity={sunIntensity}
        color={sunColor}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-near={1}
        shadow-camera-far={1400}
        shadow-camera-left={-450}
        shadow-camera-right={450}
        shadow-camera-top={450}
        shadow-camera-bottom={-450}
        shadow-bias={-0.0005}
        shadow-normalBias={0.6}
      />

      {/* Sky bounce: cool from above, warm ground reflection below. */}
      <hemisphereLight
        color={isNight ? '#4a5f8f' : '#bfe0ff'}
        groundColor={isNight ? '#2a3550' : '#6b7d5a'}
        intensity={isNight ? 0.75 : 0.7}
      />

      {/* Subtle fill from the opposite side so shadowed faces aren't dead black. */}
      <directionalLight
        position={[-sunPositionVector[0], 180, -sunPositionVector[2]]}
        intensity={isNight ? 0.32 : 0.35}
        color={isNight ? '#7d92c4' : '#cfe4ff'}
      />

      <SkyDome zenith={config.zenith} horizon={config.horizon} />

      {isNight && weather === 'clear' && (
        <Stars radius={800} depth={120} count={2500} factor={5} saturation={0} fade speed={0.4} />
      )}

      {/* Street-level sodium glow at night, spread across the map rather than
          concentrated on the centre block. */}
      {isNight && (
        <>
          <pointLight position={[0, 70, 0]} intensity={2.6} color="#ffca6b" distance={700} decay={1.4} />
          <pointLight position={[230, 55, 230]} intensity={1.7} color="#ffb45c" distance={560} decay={1.4} />
          <pointLight position={[-230, 55, -230]} intensity={1.7} color="#ffb45c" distance={560} decay={1.4} />
          <pointLight position={[230, 55, -230]} intensity={1.4} color="#ffbe72" distance={520} decay={1.4} />
          <pointLight position={[-230, 55, 230]} intensity={1.4} color="#ffbe72" distance={520} decay={1.4} />
        </>
      )}
    </>
  );
}
