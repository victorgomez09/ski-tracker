import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ProceduralTerrain } from './ProceduralTerrain.js';
import { AlpineNoise, bakeColoredGeometry, createPRNG } from './AlpineSnowMaterial.js';

export interface StaticObstacleCollider {
  x: number;
  z: number;
  radius: number;
  kind: 'tree' | 'rock';
}

/**
 * Vegetación alpina procedural estilo Sierra de Guadarrama (0 KB de assets):
 * - Pinos silvestres de 3 niveles con nieve acumulada y variación HSL por instancia.
 * - Piornos subalpinos nevados en la banda superior a la cota del bosque.
 * - Rocas graníticas nevadas dispersas en cotas altas.
 * - Evita automáticamente pistas pisadas y pendientes extremas mediante la máscara y normales del terreno.
 */
export class ProceduralVegetation {
  public group: THREE.Group = new THREE.Group();
  public instancedMesh: THREE.InstancedMesh;
  public piornosMesh: THREE.InstancedMesh;
  public rocksMesh: THREE.InstancedMesh;

  private readonly vegMaterial: THREE.MeshStandardMaterial;
  private readonly maxTrees: number;
  private readonly maxPiornos = 650;
  private readonly maxRocks: number;
  private readonly noise = new AlpineNoise(28080);
  private treeColliders: StaticObstacleCollider[] = [];
  private rockColliders: StaticObstacleCollider[] = [];
  private activeTreeLimit = 0;
  private activeRockLimit = 0;

  constructor(terrain: ProceduralTerrain, count = 4500, rockCount = 650) {
    this.maxTrees = count;
    this.maxRocks = rockCount;

    this.vegMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.0,
      flatShading: true,
    });

    const pineGeometry = this.createSnowyPineGeometry();
    this.instancedMesh = new THREE.InstancedMesh(pineGeometry, this.vegMaterial, count);
    this.instancedMesh.castShadow = true;
    this.instancedMesh.receiveShadow = true;

    const piornoGeom = bakeColoredGeometry(
      new THREE.IcosahedronGeometry(1.1, 1).scale(1.25, 0.62, 1.15).translate(0, 0.38, 0),
      0x444f59,
      0xe5ebf7,
      0.05,
      0.95
    );
    this.piornosMesh = new THREE.InstancedMesh(piornoGeom, this.vegMaterial, this.maxPiornos);
    this.piornosMesh.receiveShadow = true;

    const rockGeom = bakeColoredGeometry(
      new THREE.DodecahedronGeometry(1.4, 1),
      0x454d58,
      0xd8e0ec,
      -0.6,
      1.2
    );
    this.rocksMesh = new THREE.InstancedMesh(rockGeom, this.vegMaterial, rockCount);
    this.rocksMesh.castShadow = true;
    this.rocksMesh.receiveShadow = true;

    this.group.add(this.instancedMesh, this.piornosMesh, this.rocksMesh);
    this.populateAll(terrain);
  }

  /** Regenera toda la vegetación (pinos, piornos y rocas) adaptada al terreno activo. */
  public rebuild(terrain: ProceduralTerrain) {
    this.populateAll(terrain);
  }

  /** Activa o desactiva el modo wireframe en los materiales de vegetación. */
  public setWireframe(enabled: boolean) {
    this.vegMaterial.wireframe = enabled;
  }

  /**
   * Ajusta al instante el número de árboles y rocas renderizados según el perfil gráfico.
   */
  public setLODCounts(treeCount: number, rockCount: number) {
    const safeTrees = Math.max(0, Math.min(this.maxTrees, treeCount));
    const safeRocks = Math.max(0, Math.min(this.maxRocks, rockCount));
    this.activeTreeLimit = safeTrees;
    this.activeRockLimit = safeRocks;
    this.instancedMesh.count = safeTrees;
    this.piornosMesh.count = Math.min(this.maxPiornos, Math.round((safeTrees / Math.max(1, this.maxTrees)) * this.maxPiornos));
    this.rocksMesh.count = safeRocks;
  }

  /** Devuelve los colisionadores circulares activos de árboles y rocas visibles según el LOD. */
  public getColliders(): StaticObstacleCollider[] {
    const tCount = this.activeTreeLimit > 0 ? Math.min(this.activeTreeLimit, this.treeColliders.length) : this.treeColliders.length;
    const rCount = this.activeRockLimit > 0 ? Math.min(this.activeRockLimit, this.rockColliders.length) : this.rockColliders.length;
    return [
      ...this.treeColliders.slice(0, tCount),
      ...this.rockColliders.slice(0, rCount),
    ];
  }

  /** Construye la geometría fusionada de un pino nevado con tronco y tres copas cónicas. */
  private createSnowyPineGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];

    const trunk = new THREE.CylinderGeometry(0.18, 0.32, 1.8, 5);
    trunk.translate(0, 0.85, 0);
    parts.push(bakeColoredGeometry(trunk, 0x453830, 0x5c4b40, 0, 1.7));

    const c1 = new THREE.ConeGeometry(1.9, 2.8, 6);
    c1.translate(0, 2.6, 0);
    parts.push(bakeColoredGeometry(c1, 0x33443c, 0xd8e2f0, 1.2, 3.9));

    const c2 = new THREE.ConeGeometry(1.4, 2.4, 6);
    c2.rotateY(0.5);
    c2.translate(0, 4.1, 0);
    parts.push(bakeColoredGeometry(c2, 0x3f5249, 0xeef2fb, 3.0, 5.2));

    const c3 = new THREE.ConeGeometry(0.85, 1.8, 6);
    c3.rotateY(1.1);
    c3.translate(0, 5.3, 0);
    parts.push(bakeColoredGeometry(c3, 0x76879c, 0xf8fafe, 4.4, 6.2));

    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return merged;
  }

  /** Distribuye árboles, matorrales de altura y rocas evitando pistas pisadas mediante la máscara del terreno. */
  private populateAll(terrain: ProceduralTerrain) {
    this.treeColliders = [];
    this.rockColliders = [];
    const rand = createPRNG(407945);
    const dummy = new THREE.Object3D();
    const tmpColor = new THREE.Color();
    const nTmp = new THREE.Vector3();

    const spreadX = terrain.width * 0.86;
    const spreadZ = terrain.depth * 0.86;
    const treeLineMaxY = 14 + terrain.verticalDropMeters * 0.48;
    const piornoMaxY = treeLineMaxY + Math.max(45, terrain.verticalDropMeters * 0.24);
    const minRockY = 14 + terrain.verticalDropMeters * 0.42;

    let treesPlaced = 0;
    let piornosPlaced = 0;
    let attempts = 0;
    const maxAttempts = this.maxTrees * 18;

    while ((treesPlaced < this.maxTrees || piornosPlaced < this.maxPiornos) && attempts < maxAttempts) {
      attempts++;
      const x = (rand() - 0.5) * spreadX;
      const z = (rand() - 0.5) * spreadZ;

      // Nunca invadir pistas pisadas ni bordes inmediatos
      if (terrain.samplePisteMaskAt(x, z) > 0.05) continue;

      terrain.getNormalAt(x, z, nTmp);
      if (nTmp.y < 0.72) continue;

      const y = terrain.getElevationAt(x, z);
      const localTreeLine = treeLineMaxY + this.noise.fbm(x * 0.006, z * 0.006, 2) * 18.0;

      if (y >= 10 && y < localTreeLine && treesPlaced < this.maxTrees) {
        const cluster = this.noise.fbm(x * 0.011 + 1.5, z * 0.011 - 2.1, 3);
        if (cluster > -0.18 || rand() < 0.3) {
          const s = 0.85 + rand() * 1.15;
          dummy.position.set(x, y - 0.4, z);
          dummy.rotation.set((rand() - 0.5) * 0.06, rand() * Math.PI * 2, (rand() - 0.5) * 0.06);
          dummy.scale.set(s, s * (0.9 + rand() * 0.35), s);
          dummy.updateMatrix();
          this.instancedMesh.setMatrixAt(treesPlaced, dummy.matrix);

          tmpColor
            .setRGB(1, 1, 1)
            .offsetHSL((rand() - 0.5) * 0.03, (rand() - 0.5) * 0.08, (rand() - 0.5) * 0.14);
          this.instancedMesh.setColorAt(treesPlaced, tmpColor);
          this.treeColliders.push({ x, z, radius: 0.72 * s, kind: 'tree' });
          treesPlaced++;
        }
      } else if (y >= localTreeLine && y < piornoMaxY && piornosPlaced < this.maxPiornos && rand() < 0.25) {
        const s = 0.7 + rand() * 1.1;
        dummy.position.set(x, y - 0.2, z);
        dummy.rotation.set(0, rand() * Math.PI * 2, 0);
        dummy.scale.set(s, s * 0.85, s);
        dummy.updateMatrix();
        this.piornosMesh.setMatrixAt(piornosPlaced, dummy.matrix);
        tmpColor.setRGB(1, 1, 1);
        this.piornosMesh.setColorAt(piornosPlaced, tmpColor);
        piornosPlaced++;
      }
    }

    for (let j = treesPlaced; j < this.maxTrees; j++) {
      dummy.position.set(0, -500, 0);
      dummy.scale.set(0.01, 0.01, 0.01);
      dummy.updateMatrix();
      this.instancedMesh.setMatrixAt(j, dummy.matrix);
    }
    this.instancedMesh.instanceMatrix.needsUpdate = true;
    if (this.instancedMesh.instanceColor) this.instancedMesh.instanceColor.needsUpdate = true;

    for (let j = piornosPlaced; j < this.maxPiornos; j++) {
      dummy.position.set(0, -500, 0);
      dummy.scale.set(0.01, 0.01, 0.01);
      dummy.updateMatrix();
      this.piornosMesh.setMatrixAt(j, dummy.matrix);
    }
    this.piornosMesh.instanceMatrix.needsUpdate = true;
    if (this.piornosMesh.instanceColor) this.piornosMesh.instanceColor.needsUpdate = true;

    // Rocas graníticas nevadas en cotas altas fuera de pista
    let rocksPlaced = 0;
    const rockSpreadX = terrain.width * 0.72;
    const rockSpreadZ = terrain.depth * 0.72;
    for (let i = 0; i < this.maxRocks * 10 && rocksPlaced < this.maxRocks; i++) {
      const x = (rand() - 0.5) * rockSpreadX;
      const z = (rand() - 0.5) * rockSpreadZ;
      if (terrain.samplePisteMaskAt(x, z) > 0.05) continue;

      const y = terrain.getElevationAt(x, z);
      if (y >= minRockY) {
        const rx = 0.7 + rand() * 1.4;
        const ry = 0.5 + rand() * 0.9;
        const rz = 0.7 + rand() * 1.4;
        dummy.position.set(x, y - 0.45, z);
        dummy.scale.set(rx, ry, rz);
        dummy.rotation.set(rand() * 0.5, rand() * Math.PI * 2, rand() * 0.5);
        dummy.updateMatrix();
        this.rocksMesh.setMatrixAt(rocksPlaced, dummy.matrix);
        tmpColor.setRGB(1, 1, 1);
        this.rocksMesh.setColorAt(rocksPlaced, tmpColor);
        this.rockColliders.push({ x, z, radius: Math.max(rx, rz) * 1.12, kind: 'rock' });
        rocksPlaced++;
      }
    }

    for (let j = rocksPlaced; j < this.maxRocks; j++) {
      dummy.position.set(0, -500, 0);
      dummy.scale.set(0.01, 0.01, 0.01);
      dummy.updateMatrix();
      this.rocksMesh.setMatrixAt(j, dummy.matrix);
    }
    this.rocksMesh.instanceMatrix.needsUpdate = true;
    if (this.rocksMesh.instanceColor) this.rocksMesh.instanceColor.needsUpdate = true;
  }
}
