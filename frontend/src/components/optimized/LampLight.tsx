import { useLayoutEffect, useRef } from 'react';
import * as THREE from 'three';
import { STREET_LAMP } from '../../utils/scale';
import { gradientAt } from '../../utils/terrain';

/**
 * What a street lamp's light looks like in the air and on the ground.
 *
 * Real lights would each light every pixel in the scene, and there are several
 * hundred lamps. So the beam is a cone that is brighter where the eye looks
 * through more of it, and the pool is a soft disc on the pavement; both only
 * ever add light, in one draw call each.
 */
const VARYINGS = /* glsl */ `
  varying vec3 vAt;
  varying vec3 vNormalEye;
  varying vec3 vEye;
`;
const VERTEX = /* glsl */ `
  ${VARYINGS}
  void main() {
    vAt = position;
    vec4 eye = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    vNormalEye = normalize(normalMatrix * mat3(instanceMatrix) * normal);
    vEye = eye.xyz;
    gl_Position = projectionMatrix * eye;
  }
`;
const common = {
  vertexShader: VERTEX, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  uniforms: { uColour: { value: new THREE.Color('#ffc873') } }
};
const HEIGHT = STREET_LAMP.height;
const RADIUS = 4.6;

const BEAM = new THREE.ShaderMaterial({
  ...common, side: THREE.DoubleSide,
  fragmentShader: /* glsl */ `
    ${VARYINGS}
    uniform vec3 uColour;
    void main() {
      // Clamped: a hair below zero, pow() is undefined and draws black specks.
      float up = clamp(vAt.y / ${HEIGHT.toFixed(1)}, 0.0, 1.0);
      float through = pow(abs(dot(normalize(vNormalEye), normalize(vEye))), 1.6);
      float haze = 1.0 - smoothstep(220.0, 700.0, -vEye.z);
      gl_FragColor = vec4(uColour, through * pow(up, 1.5) * 0.17 * haze);
    }
  `
});
const POOL = new THREE.ShaderMaterial({
  ...common, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -20,
  fragmentShader: /* glsl */ `
    ${VARYINGS}
    uniform vec3 uColour;
    void main() {
      float r = length(vAt.xz) / ${(RADIUS * 1.9).toFixed(2)};
      gl_FragColor = vec4(uColour, pow(max(0.0, 1.0 - r), 2.0) * 0.34);
    }
  `
});
const CONE = new THREE.ConeGeometry(RADIUS, HEIGHT, 24, 1, true).translate(0, HEIGHT / 2, 0);
const DISC = new THREE.CircleGeometry(RADIUS * 1.9, 28).rotateX(-Math.PI / 2);

export function LampLight({ positions }: { positions: THREE.Vector3[] }) {
  const beam = useRef<THREE.InstancedMesh>(null);
  const pool = useRef<THREE.InstancedMesh>(null);

  useLayoutEffect(() => {
    if (!beam.current || !pool.current) return;
    const matrix = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    const slope = new THREE.Vector3();
    const at = new THREE.Vector3();
    positions.forEach((p, i) => {
      beam.current!.setMatrixAt(i, matrix.makeTranslation(p.x, p.y, p.z));
      const [dx, dz] = gradientAt(p.x, p.z, 5);
      turn.setFromUnitVectors(up, slope.set(-dx, 1, -dz).normalize());
      pool.current!.setMatrixAt(i, matrix.compose(at.copy(p).setY(p.y + 0.16), turn, one));
    });
    for (const mesh of [beam.current, pool.current]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }, [positions]);

  if (positions.length === 0) return null;
  return (
    <>
      <instancedMesh key={`beam-${positions.length}`} ref={beam} args={[CONE, BEAM, positions.length]} dispose={null} renderOrder={3} />
      <instancedMesh key={`pool-${positions.length}`} ref={pool} args={[DISC, POOL, positions.length]} dispose={null} renderOrder={2} />
    </>
  );
}
