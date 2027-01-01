import { useEffect, useRef } from 'react';
import type { Object3D } from 'three';
import { notMirrored } from '../render/waterMirror';

/** A ref for something the river's reflection leaves out. */
export function useUnmirrored<T extends Object3D>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const object = ref.current;
    if (!object) return;
    notMirrored.add(object);
    return () => { notMirrored.delete(object); };
  }, []);
  return ref;
}
