import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createNoise3D } from 'simplex-noise';
import seedrandom from 'seedrandom';
import { surfaceUniforms } from './surface';

/**
 * Trees and bushes, grown rather than modelled.
 *
 * A canopy is several dozen cards of leaves scattered through a volume whose
 * outline is pushed in and out by noise, so it has boughs and gaps instead of
 * being a ball. Every card is lit as though it lay on the canopy's surface,
 * which is what makes the whole read as one rounded mass of leaves and not as
 * a heap of flat pictures.
 */
export type PlantKind = 'broadleaf' | 'columnar' | 'bush';

/** Sizes in metres at scale 1. */
const FORMS: Record<PlantKind, {
  trunk: number; radius: number; canopy: [number, number, number]; centre: number; cards: number; card: number;
}> = {
  // Rain tree, neem: the shade trees Indian streets are planted with.
  broadleaf: { trunk: 4.2, radius: 0.24, canopy: [3.3, 2.5, 3.3], centre: 5.7, cards: 58, card: 2.5 },
  // Mast tree (false ashoka): a narrow column of leaves nearly to the ground.
  columnar: { trunk: 2.2, radius: 0.16, canopy: [1.15, 4.1, 1.15], centre: 5.3, cards: 46, card: 1.7 },
  bush: { trunk: 0, radius: 0, canopy: [1.1, 0.8, 1.1], centre: 0.65, cards: 18, card: 1.25 }
};

export interface Plant { x: number; y: number; z: number; scale: number; turn: number; tint: number }

/** A spray of leaves, dense in the middle and ragged at the rim. */
function leafTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = seedrandom('leaves');
  for (let i = 0; i < 1000; i++) {
    const angle = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * size * 0.43;
    const light = 24 + rng() * 26 - (r / size) * 8;
    ctx.save();
    ctx.translate(size / 2 + Math.cos(angle) * r, size / 2 + Math.sin(angle) * r);
    ctx.rotate(rng() * Math.PI * 2);
    ctx.fillStyle = `hsl(${78 + rng() * 30}, ${26 + rng() * 18}%, ${light}%)`;
    ctx.beginPath();
    ctx.ellipse(0, 0, 5.2 + rng() * 3.4, 2 + rng() * 1.4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function canopyGeometry(kind: PlantKind): THREE.BufferGeometry {
  const form = FORMS[kind];
  const rng = seedrandom(kind);
  const noise = createNoise3D(seedrandom(`${kind}-shape`));
  const [rx, ry, rz] = form.canopy;
  /** How far the canopy reaches in a direction, as a multiple of its form. */
  const reach = (d: THREE.Vector3) => 0.86 + 0.26 * noise(d.x * 1.5, d.y * 1.5, d.z * 1.5);

  const direction = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const parts: THREE.BufferGeometry[] = [];

  for (let i = 0; i < form.cards; i++) {
    // Evenly over the sphere (golden spiral), so no side comes out bald.
    const y = 1 - (2 * (i + 0.5)) / form.cards;
    const angle = i * 2.399963 + rng() * 0.5;
    const flat = Math.sqrt(1 - y * y);
    direction.set(Math.cos(angle) * flat, y, Math.sin(angle) * flat);
    const depth = (i % 3 === 0 ? 0.5 : 0.86) * reach(direction);
    const at = new THREE.Vector3(direction.x * rx * depth, direction.y * ry * depth, direction.z * rz * depth);

    const size = form.card * (0.8 + rng() * 0.45);
    const card = new THREE.PlaneGeometry(size, size);
    matrix.makeRotationFromEuler(new THREE.Euler(rng() * Math.PI, rng() * Math.PI * 2, rng() * Math.PI));
    card.applyMatrix4(matrix);
    card.translate(at.x, at.y, at.z);
    parts.push(card);
  }

  // A dark heart behind the leaves, so daylight does not show through the middle.
  const core = new THREE.IcosahedronGeometry(1, 2);
  const p = core.attributes.position;
  for (let i = 0; i < p.count; i++) {
    direction.set(p.getX(i), p.getY(i), p.getZ(i)).normalize();
    const r = reach(direction) * 0.72;
    p.setXYZ(i, direction.x * rx * r, direction.y * ry * r, direction.z * rz * r);
  }
  // The leaf picture is solid at its centre.
  core.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(p.count * 2).fill(0.5), 2));
  parts.push(core);

  const merged = mergeGeometries(parts.map(g => (g.index ? g.toNonIndexed() : g)))!;
  // Light every leaf by where it is in the canopy, and shade it by how deep.
  const position = merged.attributes.position;
  const normal = merged.attributes.normal;
  const colour = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    direction.set(position.getX(i) / rx, position.getY(i) / ry, position.getZ(i) / rz);
    const depth = Math.min(1, direction.length());
    colour.fill(0.38 + 0.62 * depth * depth * (0.82 + 0.18 * direction.y), i * 3, i * 3 + 3);
    direction.y += 0.25;
    direction.normalize();
    normal.setXYZ(i, direction.x, direction.y, direction.z);
  }
  merged.setAttribute('color', new THREE.BufferAttribute(colour, 3));
  merged.translate(0, form.centre, 0);
  return merged;
}

/** Trunk with a flared foot and a few boughs reaching into the canopy. */
function trunkGeometry(kind: PlantKind): THREE.BufferGeometry | null {
  const form = FORMS[kind];
  if (form.trunk === 0) return null;
  const height = form.trunk + form.canopy[1] * 0.4;
  const trunk = new THREE.CylinderGeometry(form.radius * 0.55, form.radius, height, 8, 5);
  const p = trunk.attributes.position;
  const noise = createNoise3D(seedrandom(`${kind}-trunk`));
  for (let i = 0; i < p.count; i++) {
    const t = p.getY(i) / height + 0.5;
    const flare = 1 + 0.9 * Math.max(0, 0.18 - t) / 0.18;
    const lean = noise(t * 1.4, 0, 0) * 0.28 * t;
    p.setX(i, p.getX(i) * flare + lean);
    p.setZ(i, p.getZ(i) * flare + noise(0, t * 1.4, 5) * 0.28 * t);
  }
  trunk.translate(0, height / 2, 0);
  const boughs = kind === 'columnar' ? [] : [0.4, 2.3, 4.3].map((angle, i) => {
    const length = form.canopy[0] * 0.8;
    const bough = new THREE.CylinderGeometry(form.radius * 0.18, form.radius * 0.42, length, 5);
    bough.translate(0, length / 2, 0);
    bough.rotateZ(0.85 + i * 0.08);
    bough.rotateY(angle);
    bough.translate(0, form.trunk * (0.78 + i * 0.08), 0);
    return bough;
  });
  const merged = mergeGeometries([trunk, ...boughs])!;
  merged.computeVertexNormals();
  return merged;
}

export const windUniform = { value: 1 };

/** Bend with the wind: the higher, the further, with a flutter in the leaves. */
export const WIND_GLSL = /* glsl */ `
  {
    vec3 root = vec3(0.0);
    #ifdef USE_INSTANCING
      root = instanceMatrix[3].xyz;
    #endif
    float gust = sin(uTime * 0.9 + root.x * 0.021 + root.z * 0.017) * 0.6 + sin(uTime * 2.3 + root.x * 0.09) * 0.4;
    float lift = max(transformed.y, 0.0);
    transformed.x += uWind * gust * lift * lift * 0.0045;
    transformed.z += uWind * gust * lift * lift * 0.0028;
    float flutter = sin(uTime * 5.0 + transformed.x * 3.1 + transformed.z * 2.7 + root.x);
    transformed += normal * flutter * 0.045 * uWind * step(0.6, lift);
  }
`;

let library: Record<PlantKind, { canopy: THREE.BufferGeometry; trunk: THREE.BufferGeometry | null }> | null = null;
let leaves: THREE.MeshStandardMaterial | null = null;

export function plantLibrary() {
  library ??= {
    broadleaf: { canopy: canopyGeometry('broadleaf'), trunk: trunkGeometry('broadleaf') },
    columnar: { canopy: canopyGeometry('columnar'), trunk: trunkGeometry('columnar') },
    bush: { canopy: canopyGeometry('bush'), trunk: null }
  };
  return library;
}

export function leafMaterial(): THREE.MeshStandardMaterial {
  if (leaves) return leaves;
  leaves = new THREE.MeshStandardMaterial({
    map: leafTexture(), alphaTest: 0.42, side: THREE.DoubleSide, vertexColors: true, roughness: 0.72, metalness: 0
  });
  leaves.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {
      uTime: surfaceUniforms.uTime, uSnow: surfaceUniforms.uSnow, uWind: windUniform
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${WIND_GLSL}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uSnow;')
      .replace('#include <normal_fragment_begin>', `
        #include <normal_fragment_begin>
        // The back of a leaf card is lit like its front: both stand for foliage
        // facing outward, and three would otherwise flip one of them.
        if (faceDirection < 0.0) { normal = -normal; nonPerturbedNormal = normal; }
        {
          vec3 up = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.82, 0.88), uSnow * smoothstep(0.15, 0.75, dot(normal, up)));
        }
      `)
      // Leaves pass light: seen against the sun they glow yellow-green.
      .replace('#include <lights_fragment_end>', `
        #include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
          float through = pow(max(dot(-normalize(vViewPosition), directionalLights[0].direction), 0.0), 3.0);
          reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.0, 1.05, 0.45) * directLight.color * through * 0.35;
        #endif
      `);
  };
  leaves.customProgramCacheKey = () => 'leaves';
  return leaves;
}
