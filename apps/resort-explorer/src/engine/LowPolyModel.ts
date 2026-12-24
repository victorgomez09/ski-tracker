import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export function extractModelGeometry(
  scene: THREE.Group,
  includeMaterial: (material: THREE.MeshStandardMaterial) => boolean = () => true,
  vertexColors = true,
  colorForMaterial: (material: THREE.MeshStandardMaterial) => THREE.Color = (material) => material.color
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  scene.updateMatrixWorld(true);
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    if (!(object.material instanceof THREE.MeshStandardMaterial)) {
      throw new Error('El modelo contiene un material incompatible.');
    }
    if (!includeMaterial(object.material)) return;

    const source = object.geometry.index ? object.geometry.toNonIndexed() : object.geometry.clone();
    const positions = source.getAttribute('position');
    const normals = source.getAttribute('normal');
    if (!positions || !normals) {
      source.dispose();
      throw new Error('El modelo no contiene posiciones o normales.');
    }
    const vertices: number[] = [];
    const normalValues: number[] = [];
    const colors: number[] = [];
    const color = colorForMaterial(object.material);
    for (let i = 0; i < positions.count; i++) {
      vertices.push(positions.getX(i), positions.getY(i), positions.getZ(i));
      normalValues.push(normals.getX(i), normals.getY(i), normals.getZ(i));
      if (vertexColors) colors.push(color.r, color.g, color.b);
    }
    source.dispose();

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normalValues, 3));
    if (vertexColors) geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.applyMatrix4(object.matrixWorld);
    parts.push(geometry);
  });

  if (parts.length === 0) throw new Error('El modelo no contiene geometría compatible.');
  const merged = mergeGeometries(parts, false);
  parts.forEach((geometry) => geometry.dispose());
  return merged;
}

export async function loadModelGeometry(
  url: string,
  colorForMaterial?: (material: THREE.MeshStandardMaterial) => THREE.Color
): Promise<THREE.BufferGeometry> {
  const gltf = await new GLTFLoader().loadAsync(url);
  return extractModelGeometry(gltf.scene, undefined, true, colorForMaterial);
}
