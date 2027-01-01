import type * as THREE from 'three';
import type { OrbitControls } from 'three-stdlib';
import type { StateCreator } from 'zustand';
import type { Location } from '../types/city';
import { getEffectiveDimensions } from '../utils/buildingDimensions';
import type { CityStore } from './cityStore';

export type CameraPreset = 'isometric' | 'aerial' | 'walkthrough' | 'cinematic' | 'free';

/**
 * Implemented by the in-scene camera rig (SmoothCameraControls) and registered
 * with the store on mount. The store owns the *intent* (which preset is active);
 * the controller owns the actual three.js transitions.
 */
export interface CameraController {
  animateToPreset: (preset: CameraPreset) => void;
  flyToLocation: (
    position: [number, number, number],
    offset?: [number, number, number]
  ) => void;
}

interface CameraState {
  preset: CameraPreset;
  isAnimating: boolean;
  camera: THREE.Camera | null;
  controls: OrbitControls | null;
}

/** Where the camera is, and who moves it. */
export interface CameraSlice {
  flyToLocation: (location: Location) => void;
  cameraState: CameraState;
  cameraController: CameraController | null;
  setCameraRefs: (camera: THREE.Camera | null, controls: OrbitControls | null) => void;
  registerCameraController: (controller: CameraController | null) => void;
  setCameraTransitioning: (isAnimating: boolean) => void;
  animateToPreset: (preset: CameraPreset) => void;
  flyToCameraLocation: (
    position: [number, number, number],
    offset?: [number, number, number]
  ) => void;
}

export const cameraSlice: StateCreator<CityStore, [], [], CameraSlice> = (set, get) => ({
  cameraState: {
    preset: 'free',
    isAnimating: false,
    camera: null,
    controls: null
  },

  cameraController: null,

  setCameraRefs: (camera, controls) => {
    set(state => ({
      cameraState: {
        ...state.cameraState,
        camera,
        controls
      }
    }));
  },

  registerCameraController: (controller) => set({ cameraController: controller }),

  setCameraTransitioning: (isAnimating) => {
    // Called every frame by the rig; skip the update when nothing changed so we
    // don't re-render every subscriber 60 times a second.
    if (get().cameraState.isAnimating === isAnimating) return;
    set(state => ({
      cameraState: { ...state.cameraState, isAnimating }
    }));
  },

  flyToLocation: (location) => {
    /*
      Stand back far enough to see the whole building, and look at its middle
      rather than the pavement it stands on. The old fixed [10, 10, 10] offset
      put the camera inside anything bigger than a bungalow — selecting a tower
      dropped you in its lobby.
    */
    const { width, depth, height } = getEffectiveDimensions(location);
    const reach = Math.max(Math.hypot(width, depth), height);
    const distance = reach * 1.4 + 15;
    const [x, , z] = location.position;

    get().flyToCameraLocation(
      [x, height * 0.45, z],
      [distance * 0.62, distance * 0.55, distance * 0.62]
    );
  },

  animateToPreset: (newPreset: CameraPreset) => {
    const { cameraController } = get();

    // Record the intent even if the rig has not mounted yet, so UI that keys off
    // the active preset (AddMenu's aerial-view gate, the camera toolbar
    // highlight) stays correct.
    set(state => ({
      cameraState: { ...state.cameraState, preset: newPreset }
    }));

    cameraController?.animateToPreset(newPreset);
  },

  flyToCameraLocation: (
    position: [number, number, number],
    offset?: [number, number, number]
  ) => {
    const { cameraController } = get();
    cameraController?.flyToLocation(position, offset);
  },
});
