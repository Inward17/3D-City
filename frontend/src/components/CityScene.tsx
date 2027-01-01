import { Canvas, useThree } from '@react-three/fiber';
import { PerformanceMonitor, PerspectiveCamera } from '@react-three/drei';
import { memo, Suspense, useEffect, useRef, useState } from 'react';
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
 * computer. Put in the scene once it is being drawn: opening a big site takes
 * longer than any allowance for it.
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
function CompileFirst({ toScreen, onReady }: { toScreen: boolean; onReady: (toScreen: boolean) => void }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    // Frames are drawn into the composer's buffer, not onto the screen, except
    // over the street map, and the two need different shaders.
    const target = toScreen ? null : new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    gl.setRenderTarget(target);
    const compiling = gl.compile(scene, camera);
    gl.setRenderTarget(null);

    // Three's own compileAsync waits like this too, but never comes back if
    // part of the scene is replaced meanwhile and its material let go.
    const started = performance.now();
    const check = setInterval(() => {
      for (const material of compiling) {
        const { currentProgram } = gl.properties.get(material) as { currentProgram?: { isReady: () => boolean } };
        if (!currentProgram || currentProgram.isReady()) compiling.delete(material);
      }
      if (compiling.size > 0 && performance.now() - started < COMPILE_LIMIT_MS) return;
      clearInterval(check);
      onReady(toScreen);
    }, 10);
    return () => {
      clearInterval(check);
      target?.dispose();
    };
  }, [gl, scene, camera, toScreen, onReady]);
  return null;
}

function SceneContent({ locations, roads, showGeoMap, ready, onReady }: CitySceneProps & {
  showGeoMap: boolean; ready: boolean; onReady: (toScreen: boolean) => void;
}) {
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
      {ready && <SlowComputerGuard />}
      <CompileFirst toScreen={showGeoMap} onReady={onReady} />
    </Suspense>
  );
}

/** The shadows and the grass are written for WebGL 2. Asked once: a browser allows few contexts. */
let webgl2: boolean | null = null;
const hasWebgl2 = () => (webgl2 ??= document.createElement('canvas').getContext('webgl2') !== null);

/** Drawn again only for another city: the page around it changes far more often. */
export const CityScene = memo(function CityScene({ locations, roads, paused = false }: CitySceneProps) {
  if (!hasWebgl2()) throw new Error('This browser has no WebGL 2.');
  const showGeoMap = useCityStore(s => s.showGeoMap);
  /** What the shaders are compiled for: the street map needs its own set. */
  const [readyFor, setReadyFor] = useState<boolean | null>(null);
  const ready = readyFor === showGeoMap;

  /*
    The graphics card can drop everything it holds: a driver restart, a laptop
    waking, too many tabs. The scene then has to be built again, since pictures
    drawn on the card, the sky's light among them, do not come back with it.
  */
  const [lost, setLost] = useState(false);
  const [build, setBuild] = useState(0);
  const restart = () => {
    setReadyFor(null);
    setLost(false);
    setBuild(b => b + 1);
  };
  if (lost) {
    return (
      <div role="alert" className="grid h-full place-content-center justify-items-center gap-3 px-6 text-center text-sm text-[var(--muted)]">
        <p>The graphics card stopped drawing the city. Your plan is safe.</p>
        <button type="button" className="btn-ghost" onClick={restart}>Draw it again</button>
      </div>
    );
  }

  return (
    <Canvas
      key={build}
      onCreated={({ gl }) => {
        const canvas = gl.domElement;
        // Leaving the page drops the context too, with the canvas already gone.
        canvas.addEventListener('webglcontextlost', () => { if (canvas.isConnected) setLost(true); });
      }}
      frameloop={paused || !ready ? 'never' : 'always'}
      shadows
      gl={{
        // The composer smooths edges itself; the screen only gets its picture.
        antialias: false,
        powerPreference: "high-performance",
        stencil: false,
        // Ensure proper color space
        outputColorSpace: THREE.SRGBColorSpace,
        // Improve rendering quality
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.0
      }}
      dpr={[1, 2]}
      style={{ width: '100%', height: '100%' }}
    >
      <SceneContent locations={locations} roads={roads} showGeoMap={showGeoMap} ready={ready} onReady={setReadyFor} />
    </Canvas>
  );
});
