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
 * Vegetación alpina procedural estilo Sierra de Guadarrama:
 * - Pinos nevados de varios niveles y variación HSL por instancia.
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

  /** Construye un pino facetado con ramas y capas de nieve irregulares. */
  private createSnowyPineGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];

    const trunk = new THREE.CylinderGeometry(0.17, 0.29, 1.8, 7);
    trunk.translate(0, 0.85, 0);
    parts.push(bakeColoredGeometry(trunk, 0x453830, 0x675143, 0, 1.7));

    const sides = 10;
    const tiers = [
      { y: 1.05, radius: 1.78, height: 2.05 },
      { y: 1.90, radius: 1.50, height: 1.95 },
      { y: 2.72, radius: 1.20, height: 1.78 },
      { y: 3.48, radius: 0.91, height: 1.58 },
      { y: 4.18, radius: 0.62, height: 1.70 },
    ];
    const branchColor = new THREE.Color(0x354f46);
    const snowColor = new THREE.Color(0xe4edf4);

    tiers.forEach(({ y, radius, height }, tier) => {
      const positions: number[] = [];
      const colors: number[] = [];
      const indices: number[] = [];
      const rings = [
        { y: 0, radius: 0.55, snow: false },
        { y: 0.09, radius: 1, snow: false },
        { y: 0.34, radius: 0.72, snow: false },
        { y: 0.34, radius: 0.75, snow: true },
        { y: 0.45, radius: 0.69, snow: true },
        { y: 1, radius: 0.015, snow: true },
      ];

      rings.forEach((ring, ringIndex) => {
        for (let i = 0; i < sides; i++) {
          const angle = i * Math.PI * 2 / sides + tier * 0.43;
          const wave = Math.sin(i * 2.1 + tier * 1.7);
          const edge = ringIndex === 2 || ringIndex === 3 ? wave * 0.045 : 0;
          const r = radius * ring.radius * (1 + wave * 0.055);
          positions.push(Math.cos(angle) * r, y + height * (ring.y + edge), Math.sin(angle) * r);
          const color = (ring.snow ? snowColor : branchColor).clone().multiplyScalar(0.94 + 0.06 * Math.cos(angle + tier));
          colors.push(color.r, color.g, color.b);
        }
      });

      for (let ring = 0; ring < rings.length - 1; ring++) {
        for (let i = 0; i < sides; i++) {
          const a = ring * sides + i;
          const b = ring * sides + (i + 1) % sides;
          const c = a + sides;
          const d = b + sides;
          indices.push(a, c, b, b, c, d);
        }
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      parts.push(geometry.toNonIndexed());
      geometry.dispose();
    });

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
