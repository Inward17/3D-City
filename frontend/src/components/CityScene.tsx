import { Canvas, useThree } from '@react-three/fiber';
import { PerformanceMonitor, PerspectiveCamera } from '@react-three/drei';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { hasChosenGraphics, useCityStore } from '../store/cityStore';
import { EnvironmentLayer } from './layers/Environment';
import { BuildingsLayer } from './layers/Buildings';
import { PlotLines } from './layers/PlotLines';
import { RoadsLayer } from './layers/Roads';
import { RoutePreview } from './layers/RoutePreview';
import { StreetEditor } from './layers/StreetEditor';
import { UILayer } from './layers/UI';
import { SmoothCameraControls } from './optimized/SmoothCameraControls';
import { EnhancedPostProcessing } from './optimized/EnhancedPostProcessing';
import { InstancedVegetation } from './optimized/InstancedVegetation';
import { InstancedPedestrians } from './optimized/InstancedPedestrians';
import { InstancedStreetAssets } from './optimized/InstancedStreetAssets';
import { InstancedVehicles } from './optimized/InstancedVehicles';
import { Terrain } from './Terrain';
import { GROUND_EXTENT } from '../utils/terrain';
import { Water } from './Water';
import { Weather } from './Weather';
import { Location, Road } from '../types/city';
import * as THREE from 'three';

interface CitySceneProps {
  locations: Location[];
  roads: Road[];
  /**
   * Stop drawing frames while something opaque covers the scene.
   *
   * The scene used to be unmounted instead, whenever Analytics opened. That
   * threw away the WebGL context, every generated geometry and the camera, so
   * closing Analytics meant a black screen while it all rebuilt and a camera
   * back at its starting position with the selection gone. Pausing keeps all
   * of it and costs nothing.
   */
  paused?: boolean;
}

/** Loading is always slow; it says nothing about the computer. */
const SETTLING_MS = 8000;

/**
 * Drop to low detail if the frame rate stays under 28.
 *
 * Only for somebody who has never touched the switch - a choice, either way,
 * is theirs - and only for this visit, since a slow minute is not a slow
 * computer.
 */
function SlowComputerGuard() {
  const started = useRef(performance.now());
  return (
    <PerformanceMonitor
      bounds={() => [28, 200]}
      onDecline={() => {
        if (performance.now() - started.current < SETTLING_MS || hasChosenGraphics()) return;
        useCityStore.setState({ graphics: 'low' });
      }}
    />
  );
}

/** If the shaders have not reported ready by now, draw anyway and let it stall. */
const COMPILE_LIMIT_MS = 15000;

/**
 * Compile every shader in the scene before the first frame.
 *
 * Drawing a frame compiles its shaders one after another and freezes the page
 * until the last is done: four to seven seconds. Asked for all at once, the
 * driver compiles them side by side on its own threads.
 *
 * Has to come last in the scene, so that the sky's effect has lit it by now:
 * a shader is compiled for the lighting it finds.
 */
function CompileFirst({ onReady }: { onReady: () => void }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    // Frames are drawn into the composer's buffer, not onto the screen, and
    // the two need different shaders.
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    gl.setRenderTarget(target);
    const compiled = gl.compileAsync(scene, camera);
    gl.setRenderTarget(null);

    compiled.then(onReady, onReady);
    const limit = setTimeout(onReady, COMPILE_LIMIT_MS);
    return () => {
      clearTimeout(limit);
      target.dispose();
    };
  }, [gl, scene, camera, onReady]);
  return null;
}

function SceneContent({ locations, roads, onReady }: CitySceneProps & { onReady: () => void }) {
  const showGeoMap = useCityStore(s => s.showGeoMap);
  return (
    <Suspense fallback={null}>
      {/* Camera. Positioned for a city spanning ~±250 units; the old
          [20,20,20] / far=1000 put the viewer inside the first block with the
          far plane cutting through the map. */}
      <PerspectiveCamera
        makeDefault
        position={[260, 200, 260]}
        fov={55}
        near={1}
        far={GROUND_EXTENT * 1.5}
      />

      {/* Enhanced Camera Controls */}
      <SmoothCameraControls />

      {/* Environment layer - lighting, sky, fog */}
      <EnvironmentLayer />

      {/* Terrain base */}
      <Terrain />
      <Water />

      {/* Buildings layer - back to original with optimizations */}
      <BuildingsLayer locations={locations} roads={roads} />
      <PlotLines locations={locations} roads={roads} />

      {/* Roads layer - spline-based roads */}
      <RoadsLayer locations={locations} roads={roads} />

      {/* Rubber-band line while drawing a new route */}
      <RoutePreview />
      <StreetEditor locations={locations} roads={roads} />

      {/* Optimized instanced elements - single draw calls */}
      <InstancedStreetAssets locations={locations} roads={roads} />
      <InstancedVehicles locations={locations} roads={roads} />
      <InstancedVegetation locations={locations} roads={roads} />
      <InstancedPedestrians locations={locations} roads={roads} />
      <Weather locations={locations} />

      {/* UI layer - tooltips and overlays */}
      <UILayer locations={locations} />

      {/*
        Not over the map: the composer writes an opaque picture, and the map is
        a separate element behind this canvas. The renderer's own tone mapping
        takes over while it is away.
      */}
      {!showGeoMap && <EnhancedPostProcessing />}
      <SlowComputerGuard />
      <CompileFirst onReady={onReady} />
    </Suspense>
  );
}

export function CityScene({ locations, roads, paused = false }: CitySceneProps) {
  const [ready, setReady] = useState(false);
  const onReady = useCallback(() => setReady(true), []);
  return (
    <Canvas
      frameloop={paused || !ready ? 'never' : 'always'}
      shadows
      gl={{
        antialias: true,
        powerPreference: "high-performance",
        stencil: false,
        // Fix blurriness with proper pixel ratio
        pixelRatio: Math.min(window.devicePixelRatio, 2),
        // Ensure proper color space
        outputColorSpace: THREE.SRGBColorSpace,
        // Improve rendering quality
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.0
      }}
      performance={{ min: 0.5 }}
      dpr={[1, 2]}
      style={{ width: '100%', height: '100%' }}
    >
      <SceneContent locations={locations} roads={roads} onReady={onReady} />
    </Canvas>
  );
}