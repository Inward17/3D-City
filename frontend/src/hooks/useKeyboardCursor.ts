import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { Vector3 } from 'three';
import { useCityStore } from '../store/cityStore';

/** Metres one press moves, and with Shift held. */
const STEP = 10;
const LEAP = 50;

const TURNS: Record<string, number> = { ArrowUp: 0, ArrowRight: 1, ArrowDown: 2, ArrowLeft: 3 };

/**
 * The way an arrow points on the plan, along whichever axis is nearest to it on
 * screen, so that the grid can be followed from any angle. Null for other keys.
 *
 * @param ahead where the camera looks, as [x, z].
 */
export function arrowStep(key: string, [ax, az]: [number, number]): [number, number] | null {
  const turn = TURNS[key];
  if (turn === undefined) return null;
  let [x, z] = Math.abs(ax) > Math.abs(az) ? [Math.sign(ax), 0] : [0, Math.sign(az) || -1];
  for (let i = 0; i < turn; i++) [x, z] = [-z, x];
  return [x + 0, z + 0];
}

/**
 * Pointing at the ground without a pointer: arrow keys move, Enter picks.
 *
 * Starts from the middle of the view. Enter belongs to it only once it has been
 * moved, and until the focus or the mouse goes elsewhere: before that, and
 * after, the key does whatever it otherwise would.
 */
export function useKeyboardCursor(active: boolean, onMove: (x: number, z: number) => void, onPick: (x: number, z: number) => void) {
  const camera = useThree(s => s.camera);
  const handlers = useRef({ onMove, onPick });
  useEffect(() => { handlers.current = { onMove, onPick }; });

  useEffect(() => {
    if (!active) return;
    let at: [number, number] | null = null;
    const letGo = () => { at = null; };

    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, dialog')) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const controls = useCityStore.getState().cameraState.controls;
      const ahead = camera.getWorldDirection(new Vector3());
      const step = arrowStep(event.key, [ahead.x, ahead.z]);
      if (step) {
        const far = event.shiftKey ? LEAP : STEP;
        const from = at ?? [controls?.target.x ?? 0, controls?.target.z ?? 0];
        at = [from[0] + step[0] * far, from[1] + step[1] * far];
        // The view comes along before it leaves the picture.
        const shown = new Vector3(at[0], controls?.target.y ?? 0, at[1]).project(camera);
        if (controls && Math.max(Math.abs(shown.x), Math.abs(shown.y)) > 0.7) {
          const by = new Vector3(step[0] * far, 0, step[1] * far);
          controls.target.add(by);
          camera.position.add(by);
        }
        handlers.current.onMove(...at);
      } else if (event.key === 'Enter' && at) handlers.current.onPick(...at);
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    window.addEventListener('keydown', onKey, true);
    window.addEventListener('focusin', letGo);
    window.addEventListener('pointermove', letGo);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('focusin', letGo);
      window.removeEventListener('pointermove', letGo);
    };
  }, [active, camera]);
}
