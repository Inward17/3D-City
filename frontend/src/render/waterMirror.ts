import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';

/**
 * The city, seen upside down in the river.
 *
 * The scene is drawn again from below the water, which only comes out right for
 * one flat level. A river falls as it goes, so the level is that of the nearest
 * water in view, and the shader lets the picture fade where the surface departs
 * from it.
 */
export const mirrorUniforms = {
  uMirror: { value: null as THREE.Texture | null },
  uMirrorMatrix: { value: new THREE.Matrix4() },
  uMirrorLevel: { value: 0 },
  /** 0 when there is nothing in it worth showing. */
  uMirrorOn: { value: 0 }
};

/**
 * Things too fine to make out in moving water, left out of the picture. The
 * grass alone is as much work as the rest of the city.
 */
export const notMirrored = new Set<THREE.Object3D>();

/** Beyond this the reflection is a few pixels tall and not worth a second look. */
const REACH = 1100;

export class WaterMirror {
  private reflector = new Reflector(new THREE.PlaneGeometry(1, 1), {
    textureWidth: 768, textureHeight: 432, multisample: 2, clipBias: 0.002
  });
  private frustum = new THREE.Frustum();
  private matrix = new THREE.Matrix4();
  private point = new THREE.Vector3();

  constructor() {
    this.reflector.rotation.x = -Math.PI / 2;
    mirrorUniforms.uMirror.value = this.reflector.getRenderTarget().texture;
  }

  /** Draw the reflection for this frame, if any of `samples` (x, y, z…) is in sight. */
  update(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, water: THREE.Object3D, samples: Float32Array) {
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    let nearest = REACH;
    let level = NaN;
    for (let i = 0; i < samples.length; i += 3) {
      this.point.fromArray(samples, i);
      const away = this.point.distanceTo(camera.position);
      if (away < nearest && this.frustum.containsPoint(this.point)) {
        nearest = away;
        level = this.point.y;
      }
    }
    const on = !Number.isNaN(level) && camera.position.y > level + 0.2;
    mirrorUniforms.uMirrorOn.value = on ? 1 : 0;
    if (!on) return;

    mirrorUniforms.uMirrorLevel.value = level;
    // Anywhere on the plane will do; under the camera keeps the numbers small.
    this.reflector.position.set(camera.position.x, level, camera.position.z);
    this.reflector.updateMatrixWorld();
    // The water would otherwise be reading the picture while it is being drawn.
    const hidden = [water, ...notMirrored].filter(o => o.visible);
    for (const o of hidden) o.visible = false;
    this.reflector.onBeforeRender(gl, scene, camera, this.reflector.geometry, this.reflector.material as THREE.Material, null!);
    for (const o of hidden) o.visible = true;
    // The helper works in the plane's own coordinates; the shader has world ones.
    const { textureMatrix } = (this.reflector.material as THREE.ShaderMaterial).uniforms;
    mirrorUniforms.uMirrorMatrix.value.copy(textureMatrix.value)
      .multiply(this.matrix.copy(this.reflector.matrixWorld).invert());
  }

  dispose() {
    mirrorUniforms.uMirrorOn.value = 0;
    mirrorUniforms.uMirror.value = null;
    this.reflector.geometry.dispose();
    this.reflector.dispose();
  }
}
