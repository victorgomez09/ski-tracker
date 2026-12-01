import * as THREE from 'three';
import { GeoProjection } from './GeoProjection.js';
import { ResortDataPayload } from './ResortDataService.js';
import { TerrariumDEM } from './TerrainTileLoader.js';
import {
  AlpineSnowUniforms,
  MAX_LIVE_TRACK_PTS,
  createAlpineSnowMaterial,
  smoothstep,
} from './AlpineSnowMaterial.js';

interface ElevationAnchor {
  x: number;
  z: number;
  h: number;
}

export interface PisteBakeSample {
  x: number;
  z: number;
  tx: number;
  tz: number;
  s: number;
}

export interface PisteBakingInput {
  width: number;
  color: number;
  samples: PisteBakeSample[];
}

interface LiveTrackPoint {
  x: number;
  z: number;
  tx: number;
  tz: number;
  curv: number;
}

/**
 * Topografía 3D en escala real 1:1 (1 unidad = 1 metro):
 * - Prioriza DEM satelital real (AWS Terrain Tiles Terrarium) para reproducir fielmente
 *   los picos, laderas y valles exactos de cualquier estación (Valdesquí, Valdezcaray, Baqueira, etc.).
 * - Si no hay conexión, recurre a interpolación orográfica desde las cotas de remontes/pistas.
 * - Renderiza la nieve mediante MeshStandardMaterial + shader GLSL alpino (sombras PCF reales,
 *   corduroy paralelo a cada pista, huellas 3D talladas en vivo, destellos cristalinos y tono lavanda).
 */
export class ProceduralTerrain {
  public mesh: THREE.Mesh;
  public width: number;
  public depth: number;
  public readonly segments: number;
  public verticalDropMeters = 420;
  public readonly snowUniforms: AlpineSnowUniforms;
  public readonly snowMaterial: THREE.MeshStandardMaterial;

  private demGrid: Float32Array | null = null;
  private demResolution = 0;
  private demMinAlt = 1860;
  private demMaxAlt = 2280;

  private awsDem: TerrariumDEM | null = null;
  private activeProjection: GeoProjection | null = null;
  private customAnchors: ElevationAnchor[] = [];
  private customVerticalDrop = 420;
  private useValdesquiPreset = true;

  private pisteTexSize = 1024;
  private pisteMaskFloat: Float32Array = new Float32Array(1024 * 1024);
  private pisteDataTex: THREE.DataTexture;
  private pisteColorTex: THREE.DataTexture;

  private liveTrackPts: LiveTrackPoint[] = [];
  private liveTrackPosArr: THREE.Vector2[] = [];
  private liveTrackDirArr: THREE.Vector3[] = [];
  private lastLiveX = 99999;
  private lastLiveZ = 99999;

  constructor(width = 1200, depth = 1200, segments = 340) {
    this.width = width;
    this.depth = depth;
    this.segments = segments;

    this.pisteDataTex = this.createEmptyDataTexture(this.pisteTexSize, [0, 128, 0, 0]);
    this.pisteColorTex = this.createEmptyDataTexture(this.pisteTexSize, [255, 255, 255, 0]);

    for (let i = 0; i < MAX_LIVE_TRACK_PTS; i++) {
      this.liveTrackPosArr.push(new THREE.Vector2(99999, 99999));
      this.liveTrackDirArr.push(new THREE.Vector3(0, -1, 0));
    }

    this.snowUniforms = {
      uSunDir: { value: new THREE.Vector3(0.7, 0.35, -0.4).normalize() },
      uSunColor: { value: new THREE.Color(0xfff4e4) },
      uPisteData: { value: this.pisteDataTex },
      uPisteColor: { value: this.pisteColorTex },
      uTerrainSize: { value: new THREE.Vector2(width, depth) },
      uSnowBright: { value: new THREE.Color(0xfcfdff) },
      uSnowMid: { value: new THREE.Color(0xeef2fa) },
      uPisteSnow: { value: new THREE.Color(0xebf0f9) },
      uShadowLavender: { value: new THREE.Color(0x8e9ec8) },
      uGrooveAO: { value: new THREE.Color(0x98a9d4) },
      uIceTint: { value: new THREE.Color(0x9bb6df) },
      uGraniteColor: { value: new THREE.Color(0x525a66) },
      uCorduroyDepth: { value: 1.25 },
      uTrackDepth: { value: 1.30 },
      uLavenderStrength: { value: 0.90 },
      uRockAmount: { value: 0.0 },
      uGlitterIntensity: { value: 1.0 },
      uAerialHighlight: { value: 0.0 },
      uLivePos: { value: this.liveTrackPosArr },
      uLiveDir: { value: this.liveTrackDirArr },
      uLiveCount: { value: 0 },
      uLiveBounds: { value: new THREE.Vector4(99999, 99999, -99999, -99999) },
    };

    this.snowMaterial = createAlpineSnowMaterial(this.snowUniforms, false);

    const geometry = new THREE.PlaneGeometry(width, depth, segments, segments);
    geometry.rotateX(-Math.PI / 2);
    this.deformTerrain(geometry);

    this.mesh = new THREE.Mesh(geometry, this.snowMaterial);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = true;
  }

  private createEmptyDataTexture(size: number, rgba: [number, number, number, number]): THREE.DataTexture {
    const bytes = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      const i4 = i * 4;
      bytes[i4] = rgba[0];
      bytes[i4 + 1] = rgba[1];
      bytes[i4 + 2] = rgba[2];
      bytes[i4 + 3] = rgba[3];
    }
    const tex = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  }

  public loadDEMGrid(grid: Float32Array, resolution: number, minAlt = 1860, maxAlt = 2280) {
    this.demGrid = grid;
    this.demResolution = resolution;
    this.demMinAlt = minAlt;
    this.demMaxAlt = maxAlt;

    const geometry = this.mesh.geometry as THREE.PlaneGeometry;
    this.deformTerrain(geometry);
    geometry.attributes.position.needsUpdate = true;
    geometry.computeVertexNormals();
  }

  /**
   * Reconstruye la montaña abarcando el dominio completo de la estación (10 o 270+ pistas)
   * usando elevación satelital real de AWS Terrarium si está disponible.
   */
  public rebuildFromResort(projection: GeoProjection, data: ResortDataPayload, awsDem: TerrariumDEM | null = null) {
    this.demGrid = null;
    this.awsDem = awsDem;
    this.activeProjection = projection;
    const isValdesqui = data.id === 'valdesqui' || data.name.toLowerCase().includes('valdesqu');
    this.useValdesquiPreset = isValdesqui && !awsDem;
    this.customAnchors = [];

    const verticalDrop = Math.max(120, (data.summit_altitude || 2250) - (data.base_altitude || 1800));
    this.customVerticalDrop = verticalDrop;
    this.verticalDropMeters = verticalDrop;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    let demMin = Infinity;
    let demMax = -Infinity;

    const scanCoord = (lon: number, lat: number) => {
      const [px, pz] = projection.project(lon, lat);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;

      if (awsDem) {
        const elev = awsDem.sampleElevation(lon, lat);
        if (elev < demMin) demMin = elev;
        if (elev > demMax) demMax = elev;
      }
    };

    (data.lifts || []).forEach((lift) => {
      const coords = lift.geometry_geojson?.coordinates;
      if (!coords || coords.length < 2) return;
      coords.forEach((pt) => scanCoord(pt[0], pt[1]));

      if (!awsDem) {
        const [sx, sz] = projection.project(coords[0][0], coords[0][1]);
        const [ex, ez] = projection.project(coords[coords.length - 1][0], coords[coords.length - 1][1]);
        this.customAnchors.push({ x: sx, z: sz, h: 14 });
        this.customAnchors.push({ x: (sx + ex) * 0.5, z: (sz + ez) * 0.5, h: 14 + verticalDrop * 0.52 });
        this.customAnchors.push({ x: ex, z: ez, h: 14 + verticalDrop });
      }
    });

    (data.pistes || []).forEach((piste) => {
      const coords = piste.geometry_geojson?.coordinates;
      if (!coords || coords.length < 2) return;
      coords.forEach((pt, idx) => {
        scanCoord(pt[0], pt[1]);
        if (!awsDem && (data.lifts || []).length === 0 && (idx === 0 || idx === coords.length - 1)) {
          const [px, pz] = projection.project(pt[0], pt[1]);
          const h = idx === 0 ? 14 + verticalDrop * 0.85 : 14;
          this.customAnchors.push({ x: px, z: pz, h });
        }
      });
    });

    if (!isFinite(minX)) {
      minX = -600;
      maxX = 600;
      minZ = -600;
      maxZ = 600;
    }

    if (awsDem && isFinite(demMin) && isFinite(demMax)) {
      this.demMinAlt = demMin;
      this.demMaxAlt = demMax;
      this.verticalDropMeters = Math.max(80, demMax - demMin);
    }

    // Abarcar toda la estación completa con margen amplio de valle y cumbre
    const maxAbs = Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minZ), Math.abs(maxZ), 600);
    const newSize = Math.max(1600, Math.min(22000, Math.ceil((maxAbs * 2.6) / 200) * 200));
    this.width = newSize;
    this.depth = newSize;
    this.snowUniforms.uTerrainSize.value.set(this.width, this.depth);

    const oldGeom = this.mesh.geometry;
    const newGeom = new THREE.PlaneGeometry(newSize, newSize, this.segments, this.segments);
    newGeom.rotateX(-Math.PI / 2);
    this.deformTerrain(newGeom);

    this.mesh.geometry = newGeom;
    oldGeom.dispose();
    this.resetLiveTracks();
  }

  /**
   * Hornea todas las pistas reales de la estación en las DataTextures del shader:
   * - uPisteData: R = máscara pisada, GB = tangente 2D (para corduroy paralelo), A = trazadas pre-horneadas.
   * - uPisteColor: RGB = color de dificultad oficial, A = factor de borde para Vista Aérea.
   */
  public bakePisteData(pistes: PisteBakingInput[]) {
    const texSize = 2048;
    this.pisteTexSize = texSize;

    const total = texSize * texSize;
    const maskFloat = new Float32Array(total);
    const tanXFloat = new Float32Array(total);
    const tanZFloat = new Float32Array(total);
    const trackFloat = new Float32Array(total);
    const colorR = new Uint8Array(total);
    const colorG = new Uint8Array(total);
    const colorB = new Uint8Array(total);
    const colorEdge = new Float32Array(total);

    const halfWWorld = this.width * 0.5;
    const halfDWorld = this.depth * 0.5;
    const cellSizeX = this.width / texSize;
    const cellSizeZ = this.depth / texSize;
    const cellSize = Math.max(cellSizeX, cellSizeZ);
    const tmpCol = new THREE.Color();

    pistes.forEach((piste, pIdx) => {
      if (!piste.samples || piste.samples.length < 2) return;
      tmpCol.setHex(piste.color);
      const rByte = Math.round(tmpCol.r * 255);
      const gByte = Math.round(tmpCol.g * 255);
      const bByte = Math.round(tmpCol.b * 255);

      const halfW = piste.width * 0.5;
      const feather = Math.max(5.5, cellSize * 1.4);
      const maxR = halfW + feather;
      const rCellsX = Math.ceil(maxR / cellSizeX) + 1;
      const rCellsZ = Math.ceil(maxR / cellSizeZ) + 1;

      for (let sIdx = 0; sIdx < piste.samples.length; sIdx++) {
        const smp = piste.samples[sIdx];
        const nextSmp = piste.samples[Math.min(piste.samples.length - 1, sIdx + 1)];
        const prevSmp = piste.samples[Math.max(0, sIdx - 1)];
        const segHalf = Math.max(
          7.0,
          Math.hypot(nextSmp.x - prevSmp.x, nextSmp.z - prevSmp.z) * 0.45
        );

        const gx = ((smp.x + halfWWorld) / this.width) * texSize;
        const gz = ((smp.z + halfDWorld) / this.depth) * texSize;
        const cx = Math.floor(gx);
        const cz = Math.floor(gz);

        const x0 = Math.max(0, cx - rCellsX);
        const x1 = Math.min(texSize - 1, cx + rCellsX);
        const z0 = Math.max(0, cz - rCellsZ);
        const z1 = Math.min(texSize - 1, cz + rCellsZ);

        const lx = -smp.tz;
        const lz = smp.tx;

        for (let iz = z0; iz <= z1; iz++) {
          const wz = (iz / texSize - 0.5) * this.depth;
          const dz = wz - smp.z;
          for (let ix = x0; ix <= x1; ix++) {
            const wx = (ix / texSize - 0.5) * this.width;
            const dx = wx - smp.x;

            const along = dx * smp.tx + dz * smp.tz;
            if (Math.abs(along) > segHalf) continue;

            const lateral = dx * lx + dz * lz;
            const absLat = Math.abs(lateral);
            if (absLat > maxR) continue;

            const mask = 1.0 - smoothstep(halfW - 3.0, maxR, absLat);
            const idx = iz * texSize + ix;

            if (mask > maskFloat[idx]) {
              maskFloat[idx] = mask;
              tanXFloat[idx] = smp.tx;
              tanZFloat[idx] = smp.tz;
              colorR[idx] = rByte;
              colorG[idx] = gByte;
              colorB[idx] = bByte;
              colorEdge[idx] = smoothstep(halfW * 0.62, halfW + 1.5, absLat);
            }

            // Pre-hornear trazadas sinusoidales dobles de carving en el canal Alfa
            if (mask > 0.25) {
              const v = smp.s + along;
              const ampBase = halfW * 0.52;
              const c1 = Math.sin(v * 0.042 + pIdx * 1.7) * ampBase * 0.85;
              const c2 = Math.cos(v * 0.056 - pIdx * 0.9) * ampBase * 0.72 + halfW * 0.14;
              const c3 = Math.sin(v * 0.072 + 2.1 + pIdx) * ampBase * 0.58 - halfW * 0.18;

              const d1 = Math.min(Math.abs(lateral - (c1 - 0.45)), Math.abs(lateral - (c1 + 0.45)));
              const d2 = Math.min(Math.abs(lateral - (c2 - 0.45)), Math.abs(lateral - (c2 + 0.45)));
              const d3 = Math.min(Math.abs(lateral - (c3 - 0.45)), Math.abs(lateral - (c3 + 0.45)));
              const trackVar = Math.max(0.36, cellSize * cellSize * 0.22);

              const trk =
                Math.max(
                  Math.exp(-(d1 * d1) / trackVar) * 0.92,
                  Math.exp(-(d2 * d2) / trackVar) * 0.84,
                  Math.exp(-(d3 * d3) / trackVar) * 0.72
                ) * mask;

              if (trk > trackFloat[idx]) {
                trackFloat[idx] = trk;
              }
            }
          }
        }
      }
    });

    const dataBytes = new Uint8Array(total * 4);
    const colorBytes = new Uint8Array(total * 4);
    for (let i = 0; i < total; i++) {
      const m = maskFloat[i];
      const tx = m > 0.01 ? tanXFloat[i] : 0.0;
      const tz = m > 0.01 ? tanZFloat[i] : -1.0;
      const i4 = i * 4;
      dataBytes[i4] = Math.round(Math.max(0, Math.min(1, m)) * 255);
      dataBytes[i4 + 1] = Math.round((tx * 0.5 + 0.5) * 255);
      dataBytes[i4 + 2] = Math.round((tz * 0.5 + 0.5) * 255);
      dataBytes[i4 + 3] = Math.round(Math.max(0, Math.min(1, trackFloat[i])) * 255);

      colorBytes[i4] = m > 0.01 ? colorR[i] : 255;
      colorBytes[i4 + 1] = m > 0.01 ? colorG[i] : 255;
      colorBytes[i4 + 2] = m > 0.01 ? colorB[i] : 255;
      colorBytes[i4 + 3] = Math.round(Math.max(0, Math.min(1, colorEdge[i])) * 255);
    }

    this.pisteMaskFloat = maskFloat;

    this.pisteDataTex.dispose();
    this.pisteDataTex = new THREE.DataTexture(dataBytes, texSize, texSize, THREE.RGBAFormat);
    this.pisteDataTex.magFilter = THREE.LinearFilter;
    this.pisteDataTex.minFilter = THREE.LinearMipmapLinearFilter;
    this.pisteDataTex.generateMipmaps = true;
    this.pisteDataTex.needsUpdate = true;

    this.pisteColorTex.dispose();
    this.pisteColorTex = new THREE.DataTexture(colorBytes, texSize, texSize, THREE.RGBAFormat);
    this.pisteColorTex.magFilter = THREE.LinearFilter;
    this.pisteColorTex.minFilter = THREE.LinearMipmapLinearFilter;
    this.pisteColorTex.generateMipmaps = true;
    this.pisteColorTex.needsUpdate = true;

    this.snowUniforms.uPisteData.value = this.pisteDataTex;
    this.snowUniforms.uPisteColor.value = this.pisteColorTex;
  }

  public samplePisteMaskAt(x: number, z: number): number {
    const ix = Math.floor(((x + this.width * 0.5) / this.width) * this.pisteTexSize);
    const iz = Math.floor(((z + this.depth * 0.5) / this.depth) * this.pisteTexSize);
    if (ix < 0 || ix >= this.pisteTexSize || iz < 0 || iz >= this.pisteTexSize) return 0;
    return this.pisteMaskFloat[iz * this.pisteTexSize + ix];
  }

  public resetLiveTracks() {
    this.liveTrackPts = [];
    this.lastLiveX = 99999;
    this.lastLiveZ = 99999;
    this.snowUniforms.uLiveCount.value = 0;
    this.snowUniforms.uLiveBounds.value.set(99999, 99999, -99999, -99999);
  }

  public breakLiveTrack() {
    this.lastLiveX = 99999;
    this.lastLiveZ = 99999;
  }

  public pushLiveTrackPoint(x: number, z: number, heading: number, steerInput: number) {
    const dist = Math.hypot(x - this.lastLiveX, z - this.lastLiveZ);
    if (dist < 1.35) return;

    // Si venimos de un salto o teletransporte (> 10 m), iniciar trazo limpio sin conectar
    if (dist > 10.0 && this.lastLiveX < 90000) {
      this.lastLiveX = x;
      this.lastLiveZ = z;
      return;
    }

    const tx = Math.sin(heading);
    const tz = Math.cos(heading);
    const curv = Math.max(-1.2, Math.min(1.2, steerInput * 1.1));

    this.liveTrackPts.push({ x, z, tx, tz, curv });
    if (this.liveTrackPts.length > MAX_LIVE_TRACK_PTS) {
      this.liveTrackPts.shift();
    }

    let minX = 99999;
    let minZ = 99999;
    let maxX = -99999;
    let maxZ = -99999;
    for (let i = 0; i < this.liveTrackPts.length; i++) {
      const p = this.liveTrackPts[i];
      this.liveTrackPosArr[i].set(p.x, p.z);
      this.liveTrackDirArr[i].set(p.tx, p.tz, p.curv);
      if (p.x < minX) minX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.x > maxX) maxX = p.x;
      if (p.z > maxZ) maxZ = p.z;
    }

    this.snowUniforms.uLiveCount.value = this.liveTrackPts.length;
    this.snowUniforms.uLiveBounds.value.set(minX, minZ, maxX, maxZ);
    this.lastLiveX = x;
    this.lastLiveZ = z;
  }

  public setSunDirection(dir: THREE.Vector3) {
    this.snowUniforms.uSunDir.value.copy(dir).normalize();
  }

  public setSunColor(color: THREE.Color) {
    this.snowUniforms.uSunColor.value.copy(color);
  }

  public setCorduroyDepth(val: number) {
    this.snowUniforms.uCorduroyDepth.value = val;
  }

  public setTrackDepth(val: number) {
    this.snowUniforms.uTrackDepth.value = val;
  }

  public setLavenderStrength(val: number) {
    this.snowUniforms.uLavenderStrength.value = val;
  }

  public setRockAmount(val: number) {
    this.snowUniforms.uRockAmount.value = val;
  }

  public setGlitterIntensity(val: number) {
    this.snowUniforms.uGlitterIntensity.value = val;
  }

  public setAerialHighlight(enabled: boolean) {
    this.snowUniforms.uAerialHighlight.value = enabled ? 1.0 : 0.0;
  }

  public setWireframe(enabled: boolean) {
    this.snowMaterial.wireframe = enabled;
  }

  private deformTerrain(geometry: THREE.PlaneGeometry) {
    const positions = geometry.attributes.position;
    const vertex = new THREE.Vector3();

    for (let i = 0; i < positions.count; i++) {
      vertex.fromBufferAttribute(positions, i);
      const h = this.getElevationAt(vertex.x, vertex.z);
      positions.setY(i, h);
    }

    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }

  public getNormalAt(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    const e = 3.5;
    const hL = this.getElevationAt(x - e, z);
    const hR = this.getElevationAt(x + e, z);
    const hD = this.getElevationAt(x, z - e);
    const hU = this.getElevationAt(x, z + e);
    return out.set(hL - hR, 2.0 * e, hD - hU).normalize();
  }

  public getElevationAt(x: number, z: number): number {
    if (this.awsDem && this.activeProjection) {
      const [lon, lat] = this.activeProjection.unproject(x, z);
      const realAlt = this.awsDem.sampleElevation(lon, lat);
      return Math.max(4, realAlt - this.demMinAlt + 14);
    }

    if (this.demGrid && this.demResolution > 0) {
      const u = ((x + this.width / 2) / this.width) * (this.demResolution - 1);
      const v = ((z + this.depth / 2) / this.depth) * (this.demResolution - 1);

      if (u >= 0 && u <= this.demResolution - 1 && v >= 0 && v <= this.demResolution - 1) {
        const x0 = Math.floor(u);
        const x1 = Math.min(this.demResolution - 1, x0 + 1);
        const z0 = Math.floor(v);
        const z1 = Math.min(this.demResolution - 1, z0 + 1);

        const fx = u - x0;
        const fz = v - z0;

        const h00 = this.demGrid[z0 * this.demResolution + x0];
        const h10 = this.demGrid[z0 * this.demResolution + x1];
        const h01 = this.demGrid[z1 * this.demResolution + x0];
        const h11 = this.demGrid[z1 * this.demResolution + x1];

        const top = h00 * (1 - fx) + h10 * fx;
        const bottom = h01 * (1 - fx) + h11 * fx;
        const realAltitude = top * (1 - fz) + bottom * fz;

        const norm = Math.max(0, Math.min(1, (realAltitude - this.demMinAlt) / (this.demMaxAlt - this.demMinAlt)));
        return 14 + norm * 155;
      }
    }

    if (!this.useValdesquiPreset && this.customAnchors.length > 0) {
      return this.calculateDataDrivenElevation(x, z);
    }

    return this.calculateElevation(x, z);
  }

  private calculateDataDrivenElevation(x: number, z: number): number {
    // Interpolación suave IDW sobre los puntos reales de remontes y pistas de la estación
    let weightedSum = 0;
    let weightTotal = 0;
    const smoothingSq = 180 * 180; // Suaviza transiciones para laderas esquiables naturales

    for (let i = 0; i < this.customAnchors.length; i++) {
      const a = this.customAnchors[i];
      const dx = x - a.x;
      const dz = z - a.z;
      const distSq = dx * dx + dz * dz + smoothingSq;
      const w = 1.0 / distSq;
      weightedSum += w * a.h;
      weightTotal += w;
    }

    const baseHeight = weightTotal > 0 ? weightedSum / weightTotal : 14;

    // Micro-relieve montañoso natural acorde a la escala de la estación
    const nx = x * 0.0035;
    const nz = z * 0.0035;
    const ridgeNoise =
      (Math.sin(nx * 2.1 + nz * 1.7) * 0.6 + Math.cos(nx * 4.3 - nz * 3.1) * 0.4) *
      (this.customVerticalDrop * 0.06);

    const distCenter = Math.hypot(x, z);
    const boundsFalloff = Math.max(0.15, 1.0 - Math.pow(distCenter / (this.width * 0.65), 3.0));

    return Math.max(14, (baseHeight + ridgeNoise) * boundsFalloff);
  }

  /**
   * Modelo orográfico exacto de Valdesquí:
   * Las cumbres están en z > 0 (Sur). El valle bajo está en z < 0 (Norte).
   */
  private calculateElevation(x: number, z: number): number {
    // 1. Pendiente general del anfiteatro: sube hacia el sur (z > 0)
    const zSlopeProgress = (z + 150) / 450;
    const generalSlope = Math.max(0, zSlopeProgress) * 98;

    // 2. Pico Bola del Mundo (Sureste / x ~ +220, z ~ +290, cota 2.265 m)
    const dxBola = x - 220;
    const dzBola = z - 290;
    const distBola = Math.sqrt(dxBola * dxBola + dzBola * dzBola);
    const domeBola = Math.max(0, 1.0 - distBola / 240);
    const hBola = Math.pow(domeBola, 1.7) * 88;

    // 3. Pico Valdemartín (Suroeste / x ~ -210, z ~ +320, cota 2.280 m)
    const dxValde = x - (-210);
    const dzValde = z - 320;
    const distValde = Math.sqrt(dxValde * dxValde + dzValde * dzValde);
    const domeValde = Math.max(0, 1.0 - distValde / 260);
    const hValde = Math.pow(domeValde, 1.7) * 95;

    // 4. Loma central divisoria (La Loma) que desciende hacia Prado Llano
    const lomaDist = Math.abs(x * 0.009);
    const lomaFactor = Math.exp(-lomaDist * lomaDist * 3.5);
    const lomaRidge = lomaFactor * Math.max(0, (z + 180) * 0.10);

    // 5. Suavizado de bordes del mapa
    const distCenter = Math.sqrt(x * x + z * z);
    const boundsFalloff = Math.max(0, 1.0 - Math.pow(distCenter / (this.width * 0.72), 3.0));

    // 6. Micro-relieve granítico de Guadarrama
    const nx = x * 0.004;
    const nz = z * 0.004;
    let micro = Math.sin(nx * 2.2 + nz * 1.8) * 8;
    micro += Math.cos(nx * 4.5 - nz * 3.2) * 4;

    const totalHeight = (generalSlope + hBola + hValde + lomaRidge + micro) * boundsFalloff;

    // Cota base mínima en Prado Llano
    return Math.max(14, totalHeight + 14);
  }
}
