import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ProceduralTerrain } from './ProceduralTerrain.js';
import { GeoProjection } from './GeoProjection.js';
import { OSMResortPOI } from './ResortDataService.js';
import { bakeColoredGeometry } from './AlpineSnowMaterial.js';
import { extractModelGeometry } from './LowPolyModel.js';

export interface BaseClusterAnchor {
  x: number;
  z: number;
}

interface BuildingModel {
  body: THREE.BufferGeometry;
  windows: THREE.BufferGeometry;
}

interface BuildingModels {
  lodge: BuildingModel;
  restaurant: BuildingModel;
  patrol: BuildingModel;
}

/**
 * Generador 3D de edificios, base y Puntos de Interés (POIs)
 * con geometría combinada y colores de vértice (1 solo draw call):
 * - Modelos low poly para alojamientos, restaurantes y primeros auxilios.
 * - Si la estación no trae POIs explícitos, genera un complejo de base.
 */
export class ProceduralPOIs {
  public group: THREE.Group = new THREE.Group();
  private windowMat: THREE.MeshStandardMaterial;
  private models: BuildingModels | null = null;
  private buildInputs: {
    terrain: ProceduralTerrain;
    projection: GeoProjection;
    pois: OSMResortPOI[];
    baseAnchor?: BaseClusterAnchor;
  };

  constructor(
    terrain: ProceduralTerrain,
    projection: GeoProjection,
    pois: OSMResortPOI[] = [],
    baseAnchor?: BaseClusterAnchor
  ) {
    this.windowMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      emissive: 0xffb347,
      emissiveIntensity: 0,
      roughness: 0.25,
    });
    this.buildInputs = { terrain, projection, pois, baseAnchor };
    this.buildPOIs(terrain, projection, pois, baseAnchor);
    this.loadModels();
  }

  /** Activa o apaga la iluminación cálida de las ventanas de refugios y edificios base en modo noche. */
  public setNightMode(enabled: boolean) {
    this.windowMat.emissiveIntensity = enabled ? 1.65 : 0;
  }

  /** Limpia las mallas actuales de POIs y reconstruye los edificios sobre el nuevo terreno. */
  public rebuild(
    terrain: ProceduralTerrain,
    projection: GeoProjection,
    pois: OSMResortPOI[] = [],
    baseAnchor?: BaseClusterAnchor
  ) {
    this.buildInputs = { terrain, projection, pois, baseAnchor };
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
      child.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        if (m.material) {
          if (Array.isArray(m.material)) {
            m.material.forEach((mat) => {
              if (mat !== this.windowMat) mat.dispose();
            });
          } else if (m.material !== this.windowMat) {
            m.material.dispose();
          }
        }
      });
    }
    this.buildPOIs(terrain, projection, pois, baseAnchor);
  }

  private loadModels() {
    const loader = new GLTFLoader();
    const urls = [
      new URL('../assets/buildings/lodge-hall.glb', import.meta.url).href,
      new URL('../assets/buildings/mountain-restaurant.glb', import.meta.url).href,
      new URL('../assets/buildings/patrol-hut.glb', import.meta.url).href,
    ];
    Promise.all(urls.map((url) => loader.loadAsync(url)))
      .then(([lodge, restaurant, patrol]) => {
        this.models = {
          lodge: this.prepareModel(lodge),
          restaurant: this.prepareModel(restaurant),
          patrol: this.prepareModel(patrol),
        };
        const { terrain, projection, pois, baseAnchor } = this.buildInputs;
        this.rebuild(terrain, projection, pois, baseAnchor);
      })
      .catch((error: unknown) => {
        console.error('No se pudieron cargar los modelos de edificios; se mantienen los edificios procedurales.', error);
      });
  }

  private prepareModel(gltf: GLTF): BuildingModel {
    return {
      body: extractModelGeometry(gltf.scene, (material) => material.name !== 'ice'),
      windows: extractModelGeometry(gltf.scene, (material) => material.name === 'ice', false),
    };
  }

  private appendModel(
    model: BuildingModel,
    x: number,
    y: number,
    z: number,
    rotation: number,
    scale: number,
    parts: THREE.BufferGeometry[],
    windowParts: THREE.BufferGeometry[]
  ) {
    const matrix = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y - 0.4, z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotation),
      new THREE.Vector3(scale, scale, scale)
    );
    parts.push(model.body.clone().applyMatrix4(matrix));
    windowParts.push(model.windows.clone().applyMatrix4(matrix));
  }

  /** Fusiona geometrías de edificios de POIs y del núcleo base para renderizarlos en mínimas llamadas. */
  private buildPOIs(
    terrain: ProceduralTerrain,
    projection: GeoProjection,
    pois: OSMResortPOI[],
    baseAnchor?: BaseClusterAnchor
  ) {
    const parts: THREE.BufferGeometry[] = [];
    const windowParts: THREE.BufferGeometry[] = [];
    const list = pois.slice(0, 45);

    if (list.length === 0 && baseAnchor) {
      this.appendBaseCluster(terrain, baseAnchor.x, baseAnchor.z, parts, windowParts);
    }

    list.forEach((poi, idx) => {
      const [x, z] = projection.project(poi.longitude, poi.latitude);
      const y = terrain.getElevationAt(x, z);
      const rot = ((idx % 5) - 2) * 0.08;

      if (poi.category === 'parking') {
        const park = new THREE.BoxGeometry(46, 0.4, 24);
        park.rotateY(rot);
        park.translate(x, y + 0.1, z);
        parts.push(bakeColoredGeometry(park, 0x626b7a, 0x7b8596, y, y + 0.4));
        park.dispose();
        return;
      }

      if (poi.category === 'viewpoint') {
        const deck = new THREE.CylinderGeometry(3.4, 3.8, 0.8, 8);
        deck.translate(x, y + 0.2, z);
        parts.push(bakeColoredGeometry(deck, 0x6b584b, 0xdce2ee, y - 0.2, y + 0.6));
        deck.dispose();
        return;
      }

      if (this.models) {
        const model = poi.category === 'first_aid'
          ? this.models.patrol
          : poi.category === 'restaurant' || poi.category === 'cafe'
            ? this.models.restaurant
            : this.models.lodge;
        const scale = poi.category === 'hotel' ? 1.35 : poi.category === 'first_aid' ? 1.2 : 1;
        this.appendModel(model, x, y, z, rot, scale, parts, windowParts);
        return;
      }

      if (poi.category === 'first_aid') {
        const w = 10;
        const h = 4.6;
        const d = 8;
        const wall = new THREE.BoxGeometry(w, h, d);
        wall.rotateY(rot);
        wall.translate(x, y + h * 0.5 - 0.5, z);
        parts.push(bakeColoredGeometry(wall, 0xd8e0ec, 0xf8fafc, y, y + h));
        wall.dispose();

        const roof = new THREE.ConeGeometry(w * 0.76, 3.2, 4);
        roof.rotateY(Math.PI * 0.25 + rot);
        roof.scale(1, 1, d / w);
        roof.translate(x, y + h + 1.1, z);
        parts.push(bakeColoredGeometry(roof, 0xd93829, 0xf2f5fc, y + h, y + h + 2.7));
        roof.dispose();
        return;
      }

      const isLarge = poi.category === 'restaurant' || poi.category === 'cafe' || poi.category === 'hotel';
      const w = isLarge ? 26 : 16;
      const h = isLarge ? 6.5 : 4.8;
      const d = isLarge ? 13 : 10;

      const wall = new THREE.BoxGeometry(w, h, d);
      wall.rotateY(rot);
      wall.translate(x, y + h * 0.5 - 0.5, z);
      parts.push(bakeColoredGeometry(wall, 0x6b584b, 0x9c8675, y, y + h));
      wall.dispose();

      const maxDim = Math.max(w, d);
      const roof = new THREE.ConeGeometry(maxDim * 0.76, isLarge ? 4.2 : 3.2, 4);
      roof.rotateY(Math.PI * 0.25 + rot);
      roof.scale(w / maxDim, 1, d / maxDim);
      roof.translate(x, y + h + (isLarge ? 1.6 : 1.1), z);
      parts.push(bakeColoredGeometry(roof, 0x3b424d, 0xf2f5fc, y + h, y + h + (isLarge ? 3.5 : 2.6)));
      roof.dispose();

      const win = new THREE.BoxGeometry(w * 0.68, 1.3, d + 0.16);
      win.rotateY(rot);
      win.translate(x, y + h * 0.55, z);
      const windowGeometry = win.toNonIndexed();
      windowGeometry.deleteAttribute('uv');
      windowParts.push(windowGeometry);
      win.dispose();
    });

    if (windowParts.length > 0) {
      const mergedWin = mergeGeometries(windowParts, false);
      windowParts.forEach((g) => g.dispose());
      const winMesh = new THREE.Mesh(mergedWin, this.windowMat);
      this.group.add(winMesh);
    }

    if (parts.length === 0) return;

    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());

    const mesh = new THREE.Mesh(
      merged,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05 })
    );
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  /** Añade el conjunto de chalets y servicios en la cota base junto al remonte principal. */
  private appendBaseCluster(
    terrain: ProceduralTerrain,
    bx: number,
    bz: number,
    parts: THREE.BufferGeometry[],
    windowParts: THREE.BufferGeometry[]
  ) {
    const chalets = [
      { ox: 22, oz: -28, w: 34, h: 7.5, d: 15, rot: 0.08, model: 'lodge' as const, scale: 1.5 },
      { ox: -26, oz: -22, w: 22, h: 6.2, d: 13, rot: -0.05, model: 'restaurant' as const, scale: 1 },
      { ox: 58, oz: -42, w: 20, h: 5.5, d: 12, rot: 0.12, model: 'lodge' as const, scale: 1 },
    ];

    chalets.forEach((c) => {
      const cx = bx + c.ox;
      const cz = bz + c.oz;
      if (terrain.samplePisteMaskAt(cx, cz) > 0.35) return;
      const y = terrain.getElevationAt(cx, cz);

      if (this.models) {
        this.appendModel(this.models[c.model], cx, y, cz, c.rot, c.scale, parts, windowParts);
        return;
      }

      const wall = new THREE.BoxGeometry(c.w, c.h, c.d);
      wall.rotateY(c.rot);
      wall.translate(cx, y + c.h * 0.5 - 0.5, cz);
      parts.push(bakeColoredGeometry(wall, 0x6b584b, 0x9c8675, y, y + c.h));
      wall.dispose();

      const maxDim = Math.max(c.w, c.d);
      const roof = new THREE.ConeGeometry(maxDim * 0.76, 4.6, 4);
      roof.rotateY(Math.PI * 0.25 + c.rot);
      roof.scale(c.w / maxDim, 1, c.d / maxDim);
      roof.translate(cx, y + c.h + 1.8, cz);
      parts.push(bakeColoredGeometry(roof, 0x3b424d, 0xf2f5fc, y + c.h, y + c.h + 3.8));
      roof.dispose();

      const win = new THREE.BoxGeometry(c.w * 0.68, 1.4, c.d + 0.16);
      win.rotateY(c.rot);
      win.translate(cx, y + c.h * 0.56, cz);
      const windowGeometry = win.toNonIndexed();
      windowGeometry.deleteAttribute('uv');
      windowParts.push(windowGeometry);
      win.dispose();
    });

    const parkX = bx;
    const parkZ = bz - 72;
    if (terrain.samplePisteMaskAt(parkX, parkZ) < 0.25) {
      const parkY = terrain.getElevationAt(parkX, parkZ);
      const park = new THREE.BoxGeometry(110, 0.4, 46);
      park.translate(parkX, parkY + 0.1, parkZ);
      parts.push(bakeColoredGeometry(park, 0x626b7a, 0x7b8596, parkY, parkY + 0.4));
      park.dispose();
    }
  }
}
