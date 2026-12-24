import * as THREE from 'three';
import { PisteBakeSample, PisteBakingInput, ProceduralTerrain } from './ProceduralTerrain.js';
import { GeoProjection } from './GeoProjection.js';
import { OSMSkiPiste } from './ResortDataService.js';
import { getOrangeNetTexture } from './AlpineSnowMaterial.js';

interface PisteCenterline {
  name: string;
  number: string;
  difficulty: string;
  halfWidth: number;
  color: number;
  points: THREE.Vector3[];
}

interface ProcessedPisteForProps {
  name: string;
  difficulty: string;
  colorHex: number;
  width: number;
  samples: PisteBakeSample[];
  reverseDownhill: boolean;
}

export interface FenceColliderSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

interface PolePlacement {
  x: number;
  y: number;
  z: number;
  hex: number;
  rightSide: boolean;
  yaw: number;
}

/**
 * Generador procedural de pistas de esquí a partir de OpenStreetMap:
 * - Hornea máscara, tangente 2D, surcos previos y colores de dificultad en la DataTexture del terreno.
 * - Coloca balizas (InstancedMesh) y redes naranjas continuas respetando los cruces de pistas
 *   para no invadir el interior de otras pistas adyacentes.
 */
export class ProceduralPistes {
  public group: THREE.Group = new THREE.Group();
  private centerlines: PisteCenterline[] = [];
  private bakingInputs: PisteBakingInput[] = [];
  private fenceSegments: FenceColliderSegment[] = [];
  private terrainRef: ProceduralTerrain;
  private aerialHighlight = false;

  private difficultyColors: Record<string, number> = {
    novice: 0x22c55e,       // Verde oficial
    easy: 0x3b82f6,         // Azul oficial
    intermediate: 0xef4444, // Roja oficial
    advanced: 0x0f172a,     // Negra oficial
    expert: 0x0f172a,
  };

  constructor(terrain: ProceduralTerrain, projection: GeoProjection, pistes: OSMSkiPiste[]) {
    this.terrainRef = terrain;
    this.buildPistesFromOSM(terrain, projection, pistes);
  }

  /** Limpia las mallas y colisionadores actuales y reconstruye todas las pistas de una nueva estación. */
  public rebuild(terrain: ProceduralTerrain, projection: GeoProjection, pistes: OSMSkiPiste[]) {
    this.terrainRef = terrain;
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
      child.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        if (m.material) {
          if (Array.isArray(m.material)) {
            m.material.forEach((mat) => {
              if (!mat.userData?.shared) mat.dispose();
            });
          } else if (!m.material.userData?.shared) {
            m.material.dispose();
          }
        }
      });
    }

    this.buildPistesFromOSM(terrain, projection, pistes);
  }

  private getBaseWidth(diffKey: string, pisteName: string): number {
    const nameLower = (pisteName || '').toLowerCase();
    if (nameLower.includes('pradera') || nameLower.includes('prado') || nameLower.includes('debutantes')) return 56;
    if (nameLower.includes('bola')) return 50;
    if (nameLower.includes('estadio') || nameLower.includes('loma')) return 40;
    if (nameLower.includes('valdemart') || nameLower.includes('quinta')) return 34;

    switch (diffKey) {
      case 'novice':
        return 44;
      case 'easy':
        return 36;
      case 'intermediate':
        return 32;
      case 'advanced':
      case 'expert':
        return 26;
      default:
        return 32;
    }
  }

  public getPisteMaterials(): THREE.ShaderMaterial[] {
    return [];
  }

  public getBakingData(): PisteBakingInput[] {
    return this.bakingInputs;
  }

  public getFenceSegments(): FenceColliderSegment[] {
    return this.fenceSegments;
  }

  public getPisteAt(x: number, z: number): { name: string; number: string; difficulty: string; color: number } | null {
    let best: PisteCenterline | null = null;
    let bestDistSq = Infinity;

    for (let i = 0; i < this.centerlines.length; i++) {
      const p = this.centerlines[i];
      const maxDist = p.halfWidth + 4.5;
      const maxDistSq = maxDist * maxDist;

      for (let j = 0; j < p.points.length - 1; j++) {
        const a = p.points[j];
        const b = p.points[j + 1];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const lenSq = abx * abx + abz * abz;
        let t = 0;
        if (lenSq > 1e-5) {
          t = Math.max(0, Math.min(1, ((x - a.x) * abx + (z - a.z) * abz) / lenSq));
        }
        const px = a.x + t * abx;
        const pz = a.z + t * abz;
        const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (dSq <= maxDistSq && dSq < bestDistSq) {
          bestDistSq = dSq;
          best = p;
        }
      }
    }

    return best
      ? { name: best.name, number: best.number, difficulty: best.difficulty, color: best.color }
      : null;
  }

  /** Activa el resaltado de pistas para vista aérea/orbital. */
  public setAerialHighlight(enabled: boolean) {
    this.aerialHighlight = enabled;
    this.terrainRef.setAerialHighlight(enabled);
  }

  /** Procesa las polilíneas OSM, hornea la máscara de pistas en el terreno y genera balizas y redes. */
  private buildPistesFromOSM(terrain: ProceduralTerrain, projection: GeoProjection, pistes: OSMSkiPiste[]) {
    this.centerlines = [];
    this.bakingInputs = [];
    this.fenceSegments = [];
    const processed: ProcessedPisteForProps[] = [];

    pistes.forEach((piste, index) => {
      if (!piste.geometry_geojson || !Array.isArray(piste.geometry_geojson.coordinates)) return;
      const coords = piste.geometry_geojson.coordinates;
      if (coords.length < 2) return;

      const pisteNumber = this.extractPisteNumber(piste.name, index + 1);
      const item = this.samplePiste(terrain, projection, piste, pisteNumber);
      if (item) processed.push(item);
    });

    // 1. Hornear primero todas las pistas en la DataTexture del terreno
    terrain.bakePisteData(this.bakingInputs);
    terrain.setAerialHighlight(this.aerialHighlight);

    // 2. Colocar balizas y redes naranjas en perimetro exterior + barreras a ambos lados en pistas juntas/cercanas
    const poles: PolePlacement[] = [];
    const netStrips: THREE.Vector3[][] = [];
    processed.forEach((p, idx) => this.collectPolesAndNets(terrain, p, idx, processed, poles, netStrips));

    this.buildInstancedPoles(poles);
    this.buildMergedSafetyNets(netStrips);
  }

  private extractPisteNumber(name: string, fallbackIndex: number): string {
    const match = (name || '').match(/\b(\d{1,3})\b/);
    return match ? match[1] : String(fallbackIndex);
  }

  private samplePiste(
    terrain: ProceduralTerrain,
    projection: GeoProjection,
    piste: OSMSkiPiste,
    pisteNumber: string
  ): ProcessedPisteForProps | null {
    const coords = piste.geometry_geojson.coordinates;
    const diffKey = (piste.difficulty || 'easy').toLowerCase();
    const pisteColor = this.difficultyColors[diffKey] || 0x3b82f6;
    const baseWidth = this.getBaseWidth(diffKey, piste.name);

    const vectors: THREE.Vector3[] = [];
    for (const pt of coords) {
      const [x, z] = projection.project(pt[0], pt[1]);
      const y = terrain.getElevationAt(x, z);
      vectors.push(new THREE.Vector3(x, y, z));
    }

    if (vectors.length < 2) return null;
    const first = vectors[0];
    const last = vectors[vectors.length - 1];
    const reverseDownhill = Math.abs(first.y - last.y) < 0.1
      ? first.z > last.z || (first.z === last.z && first.x > last.x)
      : first.y < last.y;

    const curve = new THREE.CatmullRomCurve3(vectors);
    const curveLen = Math.max(10, curve.getLength());
    const bakeCount = Math.max(60, Math.min(300, Math.round(curveLen / 5)));

    const samples: PisteBakeSample[] = [];
    for (let i = 0; i <= bakeCount; i++) {
      const t = i / bakeCount;
      const pt = curve.getPointAt(t);
      const tan = curve.getTangentAt(t);
      const len2 = Math.hypot(tan.x, tan.z) || 1;
      samples.push({
        x: pt.x,
        z: pt.z,
        tx: tan.x / len2,
        tz: tan.z / len2,
        s: t * curveLen,
      });
    }

    this.bakingInputs.push({
      width: baseWidth,
      color: pisteColor,
      samples,
    });

    const sampleCount = Math.max(24, Math.min(180, vectors.length * 3));
    const curvePoints = curve.getPoints(sampleCount);

    this.centerlines.push({
      name: piste.name || `Pista ${pisteNumber}`,
      number: pisteNumber,
      difficulty: diffKey,
      halfWidth: baseWidth * 0.55,
      color: pisteColor,
      points: curvePoints,
    });

    return {
      name: piste.name || `Pista ${pisteNumber}`,
      difficulty: diffKey,
      colorHex: pisteColor,
      width: baseWidth,
      samples,
      reverseDownhill,
    };
  }

  private findParallelNeighbor(
    s: PisteBakeSample,
    side: 1 | -1,
    hwA: number,
    pIdx: number,
    allPistes: ProcessedPisteForProps[]
  ): { gap: number; offsetDist: number; diffDifficulty: boolean } | null {
    const lx = -s.tz * side;
    const lz = s.tx * side;
    const pA = allPistes[pIdx];
    let bestGap = Infinity;
    let bestCenterDist = 0;
    let bestHwB = 0;
    let bestDiffDifficulty = false;

    for (let pBIdx = 0; pBIdx < allPistes.length; pBIdx++) {
      if (pBIdx === pIdx) continue;
      const pB = allPistes[pBIdx];
      if (pB.samples.length < 4) continue;
      const hwB = pB.width * 0.5;

      // No bloquear bifurcaciones o accesos cerca de los extremos de la pista vecina
      const bStart = pB.samples[0];
      const bEnd = pB.samples[pB.samples.length - 1];
      if (
        Math.hypot(s.x - bStart.x, s.z - bStart.z) < 24 ||
        Math.hypot(s.x - bEnd.x, s.z - bEnd.z) < 24
      ) {
        continue;
      }

      for (let j = 0; j < pB.samples.length - 1; j++) {
        const A = pB.samples[j];
        const B = pB.samples[j + 1];
        const abx = B.x - A.x;
        const abz = B.z - A.z;
        const abLen2 = abx * abx + abz * abz;
        if (abLen2 < 1e-4) continue;

        const t = Math.max(0, Math.min(1, ((s.x - A.x) * abx + (s.z - A.z) * abz) / abLen2));
        const px = A.x + abx * t;
        const pz = A.z + abz * t;
        const vx = px - s.x;
        const vz = pz - s.z;

        const sideProj = vx * lx + vz * lz;
        if (sideProj < Math.max(12, hwA * 0.65)) continue;

        const centerDist = Math.hypot(vx, vz);
        if (centerDist < Math.max(22, (hwA + hwB) * 0.80)) continue;

        const gap = centerDist - (hwA + hwB);
        if (gap < -4.0 || gap > 12.0) continue;

        let btx = A.tx + (B.tx - A.tx) * t;
        let btz = A.tz + (B.tz - A.tz) * t;
        const bLen = Math.hypot(btx, btz) || 1;
        btx /= bLen;
        btz /= bLen;

        const parallelDot = Math.abs(s.tx * btx + s.tz * btz);
        if (parallelDot >= 0.78 && gap < bestGap) {
          bestGap = gap;
          bestCenterDist = centerDist;
          bestHwB = hwB;
          bestDiffDifficulty = pB.difficulty !== pA.difficulty;
        }
      }
    }

    if (bestGap === Infinity) return null;
    if (bestGap >= 3.5) {
      return { gap: bestGap, offsetDist: hwA + 1.0, diffDifficulty: bestDiffDifficulty };
    }
    const seamDist = bestCenterDist * (hwA / (hwA + bestHwB));
    return {
      gap: bestGap,
      offsetDist: Math.max(hwA * 0.65, seamDist - 0.85),
      diffDifficulty: bestDiffDifficulty,
    };
  }

  private collectPolesAndNets(
    terrain: ProceduralTerrain,
    piste: ProcessedPisteForProps,
    pIdx: number,
    allPistes: ProcessedPisteForProps[],
    poles: PolePlacement[],
    netStrips: THREE.Vector3[][]
  ) {
    const hwA = piste.width * 0.5;
    const markerWidth = terrain.getPisteMarkerOffset(hwA);
    const netWidth = hwA + 1.2;
    const step = Math.max(4, Math.min(7, Math.floor(piste.samples.length / 18)));
    const nLen = piste.samples.length;
    const adjStart = Math.floor(nLen * 0.14);

    const tryPushPole = (px: number, pz: number, s: PisteBakeSample, side: 1 | -1) => {
      const minSep = 12;
      const minSepSq = minSep * minSep;
      for (let k = poles.length - 1; k >= 0; k--) {
        const dx = poles[k].x - px;
        const dz = poles[k].z - pz;
        if (dx * dx + dz * dz < minSepSq) return;
      }
      poles.push({
        x: px,
        y: terrain.getMeshElevationAt(px, pz),
        z: pz,
        hex: piste.colorHex,
        rightSide: side === (piste.reverseDownhill ? 1 : -1),
        yaw: Math.atan2(s.tx, s.tz) + (piste.reverseDownhill ? Math.PI : 0),
      });
    };

    // Balizas solo en los límites exteriores, sin bloquear cruces ni pistas vecinas.
    for (let i = 2; i < nLen - 2; i += step) {
      const s = piste.samples[i];

      for (const side of [1, -1] as const) {
        const lx = -s.tz * side;
        const lz = s.tx * side;
        const xOuter = s.x + lx * markerWidth;
        const zOuter = s.z + lz * markerWidth;

        if (terrain.samplePisteMaskAt(xOuter, zOuter) < 0.45) {
          tryPushPole(xOuter, zOuter, s, side);
        }
      }
    }

    // Redes naranjas unicamente en los limites exteriores expuestos (nunca en medio de dos pistas)
    // const isMajorExposed =
    //   piste.difficulty === 'intermediate' ||
    //   piste.difficulty === 'advanced' ||
    //   piste.difficulty === 'expert';
    const defaultSide: 1 | -1 = /valdemart/i.test(piste.name) ? -1 : 1;

    if (nLen >= 24) {
      const strip: THREE.Vector3[] = [];
      const iStart = adjStart;
      const iEndExp = Math.floor(nLen * 0.8);

      const flushStrip = () => {
        if (strip.length >= 2) netStrips.push(strip.slice());
        strip.length = 0;
      };

      for (let i = iStart; i <= iEndExp; i += 2) {
        const s = piste.samples[i];
        const lx = -s.tz * defaultSide;
        const lz = s.tx * defaultSide;
        const nx = s.x + lx * (netWidth + 1.4);
        const nz = s.z + lz * (netWidth + 1.4);

        const neighborHere = this.findParallelNeighbor(s, defaultSide, hwA, pIdx, allPistes);
        if (!neighborHere && terrain.samplePisteMaskAt(nx, nz) < 0.42) {
          const pt = new THREE.Vector3(nx, terrain.getElevationAt(nx, nz), nz);
          if (strip.length > 0 && pt.distanceTo(strip[strip.length - 1]) > 26) {
            flushStrip();
          }
          strip.push(pt);
        } else {
          flushStrip();
        }
      }
      flushStrip();
    }
  }

  /** Construye balizas instanciadas con puntera naranja y disco en el lado derecho bajando. */
  private buildInstancedPoles(poles: PolePlacement[]) {
    if (poles.length === 0) return;

    const poleGeo = new THREE.CylinderGeometry(0.06, 0.07, 2.15, 8);
    poleGeo.translate(0, 1.0, 0);
    const poleMat = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.05 });
    const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, poles.length);
    poleInst.castShadow = true;

    const rightPoles = poles.filter((pole) => pole.rightSide);
    const capGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.75, 8);
    capGeo.translate(0, 1.65, 0);
    const capInst = new THREE.InstancedMesh(
      capGeo,
      new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.5 }),
      rightPoles.length
    );
    const discGeo = new THREE.CylinderGeometry(0.30, 0.30, 0.06, 16);
    discGeo.rotateX(Math.PI / 2);
    discGeo.translate(0, 2.30, 0);
    const discInst = new THREE.InstancedMesh(
      discGeo,
      new THREE.MeshStandardMaterial({ roughness: 0.55 }),
      rightPoles.length
    );

    const dummy = new THREE.Object3D();
    const tmpColor = new THREE.Color();

    poles.forEach((p, i) => {
      dummy.position.set(p.x, p.y - 0.15, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poleInst.setMatrixAt(i, dummy.matrix);
      tmpColor.setHex(p.hex);
      poleInst.setColorAt(i, tmpColor);
    });

    poleInst.instanceMatrix.needsUpdate = true;
    if (poleInst.instanceColor) poleInst.instanceColor.needsUpdate = true;
    this.group.add(poleInst);

    rightPoles.forEach((p, i) => {
      dummy.position.set(p.x, p.y - 0.15, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.updateMatrix();
      capInst.setMatrixAt(i, dummy.matrix);
      discInst.setMatrixAt(i, dummy.matrix);
      discInst.setColorAt(i, tmpColor.setHex(p.hex));
    });
    if (rightPoles.length > 0) {
      capInst.instanceMatrix.needsUpdate = true;
      discInst.instanceMatrix.needsUpdate = true;
      if (discInst.instanceColor) discInst.instanceColor.needsUpdate = true;
      this.group.add(capInst, discInst);
    } else {
      capGeo.dispose();
      discGeo.dispose();
      capInst.material.dispose();
      discInst.material.dispose();
    }
  }

  /** Fusiona todas las redes de seguridad naranjas en una sola malla BufferGeometry. */
  private buildMergedSafetyNets(netStrips: THREE.Vector3[][]) {
    if (netStrips.length === 0) return;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    let vOff = 0;

    netStrips.forEach((pts) => {
      if (pts.length < 2) return;
      let run = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (i > 0) run += p.distanceTo(pts[i - 1]);
        positions.push(p.x, p.y - 0.1, p.z);
        positions.push(p.x, p.y + 1.15, p.z);
        uvs.push(run * 0.38, 0, run * 0.38, 1);
      }
      for (let i = 0; i < pts.length - 1; i++) {
        this.fenceSegments.push({ ax: pts[i].x, az: pts[i].z, bx: pts[i + 1].x, bz: pts[i + 1].z });
        const a = vOff + i * 2;
        indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
      vOff += pts.length * 2;
    });

    if (positions.length === 0) return;

    const netGeo = new THREE.BufferGeometry();
    netGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    netGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    netGeo.setIndex(indices);
    netGeo.computeVertexNormals();

    const netMesh = new THREE.Mesh(
      netGeo,
      new THREE.MeshStandardMaterial({
        map: getOrangeNetTexture(),
        transparent: true,
        alphaTest: 0.2,
        side: THREE.DoubleSide,
        roughness: 0.82,
      })
    );
    netMesh.castShadow = true;
    this.group.add(netMesh);
  }
}
