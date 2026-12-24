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
  heading: number;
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

  private pisteTexSize = 2048;
  private fieldTexSize = 1024;
  private pisteMaskFloat: Float32Array = new Float32Array(2048 * 2048);
  private pisteDataTex: THREE.DataTexture;
  private pisteFieldTex: THREE.DataTexture;
  private pisteContinuityTex: THREE.DataTexture;
  private pisteColorTex: THREE.DataTexture;

  private liveTrackPts: LiveTrackPoint[] = [];
  private liveTrackPtsArr: THREE.Vector4[] = [];
  private lastLiveX = 99999;
  private lastLiveZ = 99999;

  constructor(width = 1200, depth = 1200, segments = 340) {
    this.width = width;
    this.depth = depth;
    this.segments = segments;

    this.pisteDataTex = this.createEmptyDataTexture(this.pisteTexSize, [0, 128, 0, 0]);
    this.pisteFieldTex = this.createEmptyHalfFieldTexture(this.fieldTexSize);
    this.pisteContinuityTex = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat);
    this.pisteContinuityTex.needsUpdate = true;
    this.pisteColorTex = this.createEmptyDataTexture(this.pisteTexSize, [255, 255, 255, 0]);

    for (let i = 0; i < MAX_LIVE_TRACK_PTS; i++) {
      this.liveTrackPtsArr.push(new THREE.Vector4(99999, 99999, 0, 0));
    }

    this.snowUniforms = {
      uSunDir: { value: new THREE.Vector3(0.7, 0.35, -0.4).normalize() },
      uSunColor: { value: new THREE.Color(0xfff4e4) },
      uPisteData: { value: this.pisteDataTex },
      uPisteField: { value: this.pisteFieldTex },
      uPisteContinuity: { value: this.pisteContinuityTex },
      uPisteColor: { value: this.pisteColorTex },
      uTerrainSize: { value: new THREE.Vector2(width, depth) },
      uSnowBright: { value: new THREE.Color(0xffffff) },
      uSnowMid: { value: new THREE.Color(0xf0f2f9) },
      uPisteSnow: { value: new THREE.Color(0xf3f5fa) },
      uShadowLavender: { value: new THREE.Color(0xa6b2cf) },
      uGrooveAO: { value: new THREE.Color(0xb4bfd7) },
      uIceTint: { value: new THREE.Color(0xaebed8) },
      uGraniteColor: { value: new THREE.Color(0x525a66) },
      uCorduroyDepth: { value: 0.65 },
      uTrackDepth: { value: 1.10 },
      uLavenderStrength: { value: 0.40 },
      uRockAmount: { value: 0.0 },
      uGlitterIntensity: { value: 1.0 },
      uWetness: { value: 0 },
      uAerialHighlight: { value: 0.0 },
      uLivePts: { value: this.liveTrackPtsArr },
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

  private createEmptyHalfFieldTexture(size: number): THREE.DataTexture {
    const data = new Uint16Array(size * size * 4);
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  /** Carga una rejilla DEM externa y ajusta el relieve vertical del terreno. */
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

  /** Reconstruye la malla del terreno 1:1 para una estación usando DEM real (AWS/BD) o relieve sintético. */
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
   * Hornea todas las pistas reales de la estacion usando proyeccion continua por segmento (0 cortes):
   * - uPisteData: R = mascara pisada, GB = tangente 2D suavizada y dilatada, A = surcos continuos 2x2 SSAA.
   * - uPisteColor: RGB = color de dificultad oficial, A = factor de borde para Vista Aerea.
   */
  /** Hornea en texturas GPU (`uPisteField`, `uPisteData`, `uPisteColor`) las pistas, direcciones de surcos y colores. */
  public bakePisteData(pistes: PisteBakingInput[]) {
    const texSize = 2048;
    this.pisteTexSize = texSize;

    const total = texSize * texSize;
    const maskFloat = new Float32Array(total);
    const tanXFloat = new Float32Array(total);
    const tanZFloat = new Float32Array(total);
    const trackFloat = new Float32Array(total);
    const bestDistFloat = new Float32Array(total);
    bestDistFloat.fill(1e9);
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
    const trackVar = Math.max(0.75, cellSize * cellSize * 0.42);

    let activeMinX = texSize - 1;
    let activeMaxX = 0;
    let activeMinZ = texSize - 1;
    let activeMaxZ = 0;

    pistes.forEach((piste, pIdx) => {
      if (!piste.samples || piste.samples.length < 2) return;
      tmpCol.setHex(piste.color);
      const rByte = Math.round(tmpCol.r * 255);
      const gByte = Math.round(tmpCol.g * 255);
      const bByte = Math.round(tmpCol.b * 255);

      const halfW = piste.width * 0.5;
      const feather = Math.max(6.0, cellSize * 1.4);
      const maxR = halfW + feather;
      const ampBase = halfW * 0.48;
      const trkMaxLat = ampBase + 2.5 + cellSize;

      for (let sIdx = 0; sIdx < piste.samples.length - 1; sIdx++) {
        const A = piste.samples[sIdx];
        const B = piste.samples[sIdx + 1];
        const abx = B.x - A.x;
        const abz = B.z - A.z;
        const abLen2 = abx * abx + abz * abz;
        if (abLen2 < 1e-4) continue;

        const minWX = Math.min(A.x, B.x) - maxR;
        const maxWX = Math.max(A.x, B.x) + maxR;
        const minWZ = Math.min(A.z, B.z) - maxR;
        const maxWZ = Math.max(A.z, B.z) + maxR;

        const x0 = Math.max(0, Math.floor(((minWX + halfWWorld) / this.width) * texSize));
        const x1 = Math.min(texSize - 1, Math.ceil(((maxWX + halfWWorld) / this.width) * texSize));
        const z0 = Math.max(0, Math.floor(((minWZ + halfDWorld) / this.depth) * texSize));
        const z1 = Math.min(texSize - 1, Math.ceil(((maxWZ + halfDWorld) / this.depth) * texSize));

        if (x0 < activeMinX) activeMinX = x0;
        if (x1 > activeMaxX) activeMaxX = x1;
        if (z0 < activeMinZ) activeMinZ = z0;
        if (z1 > activeMaxZ) activeMaxZ = z1;

        const ds = B.s - A.s;
        for (let iz = z0; iz <= z1; iz++) {
          const wzCenter = ((iz + 0.5) / texSize - 0.5) * this.depth;
          for (let ix = x0; ix <= x1; ix++) {
            const wxCenter = ((ix + 0.5) / texSize - 0.5) * this.width;

            const t = Math.max(0, Math.min(1, ((wxCenter - A.x) * abx + (wzCenter - A.z) * abz) / abLen2));
            const dx = wxCenter - (A.x + abx * t);
            const dz = wzCenter - (A.z + abz * t);
            const distSq = dx * dx + dz * dz;
            if (distSq > maxR * maxR) continue;
            const dist = Math.sqrt(distSq);

            const mask = 1.0 - smoothstep(halfW - 3.2, maxR, dist);
            const idx = iz * texSize + ix;

            let tx = A.tx + (B.tx - A.tx) * t;
            let tz = A.tz + (B.tz - A.tz) * t;
            const tLen = Math.hypot(tx, tz) || 1;
            tx /= tLen;
            tz /= tLen;

            const curMask = maskFloat[idx];
            const isBetter =
              mask > curMask + 1e-4 ||
              (mask >= 0.995 && curMask >= 0.995 && dist < bestDistFloat[idx]);

            if (isBetter) {
              maskFloat[idx] = mask;
              bestDistFloat[idx] = dist;
              tanXFloat[idx] = tx;
              tanZFloat[idx] = tz;
              colorR[idx] = rByte;
              colorG[idx] = gByte;
              colorB[idx] = bByte;
              colorEdge[idx] = smoothstep(halfW * 0.62, halfW + 1.5, dist);
            }

            if (mask > 0.16 && dist < trkMaxLat) {
              const fade = smoothstep(0.16, 0.52, mask);
              const lx = -tz;
              const lz = tx;
              let trkSum = 0;

              for (let sy = -0.25; sy <= 0.25; sy += 0.5) {
                const wz = wzCenter + sy * cellSizeZ;
                for (let sx = -0.25; sx <= 0.25; sx += 0.5) {
                  const wx = wxCenter + sx * cellSizeX;
                  const ts = Math.max(0, Math.min(1, ((wx - A.x) * abx + (wz - A.z) * abz) / abLen2));
                  const sdx = wx - (A.x + abx * ts);
                  const sdz = wz - (A.z + abz * ts);
                  const lateral = sdx * lx + sdz * lz;
                  const v = A.s + ds * ts;

                  const c1 = Math.sin(v * 0.036 + pIdx * 1.7) * ampBase * 0.85;
                  const c2 = Math.cos(v * 0.048 - pIdx * 0.9) * ampBase * 0.72 + halfW * 0.12;
                  const c3 = Math.sin(v * 0.062 + 2.1 + pIdx) * ampBase * 0.58 - halfW * 0.16;

                  const d1 = Math.min(Math.abs(lateral - (c1 - 0.36)), Math.abs(lateral - (c1 + 0.36)));
                  const d2 = Math.min(Math.abs(lateral - (c2 - 0.36)), Math.abs(lateral - (c2 + 0.36)));
                  const d3 = Math.min(Math.abs(lateral - (c3 - 0.36)), Math.abs(lateral - (c3 + 0.36)));

                  trkSum += Math.max(
                    Math.exp(-(d1 * d1) / trackVar) * 0.92,
                    Math.exp(-(d2 * d2) / trackVar) * 0.82,
                    Math.exp(-(d3 * d3) / trackVar) * 0.72
                  );
                }
              }

              const trk = (trkSum * 0.25) * fade;
              if (trk > trackFloat[idx]) {
                trackFloat[idx] = trk;
              }
            }
          }
        }
      }
    });

    // Suavizado 3x3 de tangentes en interior + dilatacion 3px en bordes solo en bounding box activo
    let validMask = new Uint8Array(total);
    const smoothTX = new Float32Array(tanXFloat);
    const smoothTZ = new Float32Array(tanZFloat);

    const zStart = Math.max(1, activeMinZ - 3);
    const zEnd = Math.min(texSize - 2, activeMaxZ + 3);
    const xStart = Math.max(1, activeMinX - 3);
    const xEnd = Math.min(texSize - 2, activeMaxX + 3);

    if (zStart <= zEnd && xStart <= xEnd) {
      for (let iz = zStart; iz <= zEnd; iz++) {
        const row = iz * texSize;
        for (let ix = xStart; ix <= xEnd; ix++) {
          const idx = row + ix;
          if (maskFloat[idx] <= 0.01) continue;
          validMask[idx] = 1;
          let sx = tanXFloat[idx] * 4.0;
          let sz = tanZFloat[idx] * 4.0;
          if (maskFloat[idx - 1] > 0.01) { sx += tanXFloat[idx - 1]; sz += tanZFloat[idx - 1]; }
          if (maskFloat[idx + 1] > 0.01) { sx += tanXFloat[idx + 1]; sz += tanZFloat[idx + 1]; }
          if (maskFloat[idx - texSize] > 0.01) { sx += tanXFloat[idx - texSize]; sz += tanZFloat[idx - texSize]; }
          if (maskFloat[idx + texSize] > 0.01) { sx += tanXFloat[idx + texSize]; sz += tanZFloat[idx + texSize]; }
          const len = Math.hypot(sx, sz) || 1;
          smoothTX[idx] = sx / len;
          smoothTZ[idx] = sz / len;
        }
      }

      for (let pass = 0; pass < 3; pass++) {
        const nextValid = new Uint8Array(validMask);
        for (let iz = zStart; iz <= zEnd; iz++) {
          const row = iz * texSize;
          for (let ix = xStart; ix <= xEnd; ix++) {
            const idx = row + ix;
            if (validMask[idx]) continue;
            let sx = 0;
            let sz = 0;
            let cnt = 0;
            if (validMask[idx - 1]) { sx += smoothTX[idx - 1]; sz += smoothTZ[idx - 1]; cnt++; }
            if (validMask[idx + 1]) { sx += smoothTX[idx + 1]; sz += smoothTZ[idx + 1]; cnt++; }
            if (validMask[idx - texSize]) { sx += smoothTX[idx - texSize]; sz += smoothTZ[idx - texSize]; cnt++; }
            if (validMask[idx + texSize]) { sx += smoothTX[idx + texSize]; sz += smoothTZ[idx + texSize]; cnt++; }
            if (cnt > 0) {
              const len = Math.hypot(sx, sz) || 1;
              smoothTX[idx] = sx / len;
              smoothTZ[idx] = sz / len;
              nextValid[idx] = 1;
            }
          }
        }
        validMask = nextValid;
      }
    }

    const dataBytes = new Uint8Array(total * 4);
    const colorBytes = new Uint8Array(total * 4);

    for (let i = 0; i < total; i++) {
      const m = maskFloat[i];
      const tx = validMask[i] ? smoothTX[i] : 0.0;
      const tz = validMask[i] ? smoothTZ[i] : -1.0;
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

    // Hornear campo RGBA16F (HalfFloatType, filtrado lineal hardware) en 1024x1024:
    // R = lateral (m), G = cos(s*0.032), B = sin(s*0.032), A = halfW
    const fSize = this.fieldTexSize;
    const fTotal = fSize * fSize;
    const fBestScore = new Float32Array(fTotal);
    fBestScore.fill(-1);
    const fBestDist = new Float32Array(fTotal);
    fBestDist.fill(1e9);
    const fLat = new Float32Array(fTotal);
    const fCos = new Float32Array(fTotal);
    const fSin = new Float32Array(fTotal);
    const fHalfW = new Float32Array(fTotal);
    const fOwner = new Int32Array(fTotal);
    fOwner.fill(-1);
    const fTanX = new Uint8Array(fTotal);
    const fTanZ = new Uint8Array(fTotal);
    const fCell = Math.max(this.width / fSize, this.depth / fSize);

    pistes.forEach((piste, pisteIndex) => {
      if (!piste.samples || piste.samples.length < 2) return;
      const halfW = piste.width * 0.5;
      const feather = Math.max(6.0, cellSize * 1.4);
      const maxR = halfW + feather;
      const extR = maxR + fCell * 1.6;

      for (let sIdx = 0; sIdx < piste.samples.length - 1; sIdx++) {
        const A = piste.samples[sIdx];
        const B = piste.samples[sIdx + 1];
        const abx = B.x - A.x;
        const abz = B.z - A.z;
        const abLen2 = abx * abx + abz * abz;
        if (abLen2 < 1e-4) continue;

        const minWX = Math.min(A.x, B.x) - extR;
        const maxWX = Math.max(A.x, B.x) + extR;
        const minWZ = Math.min(A.z, B.z) - extR;
        const maxWZ = Math.max(A.z, B.z) + extR;

        const x0 = Math.max(0, Math.floor(((minWX + halfWWorld) / this.width) * fSize));
        const x1 = Math.min(fSize - 1, Math.ceil(((maxWX + halfWWorld) / this.width) * fSize));
        const z0 = Math.max(0, Math.floor(((minWZ + halfDWorld) / this.depth) * fSize));
        const z1 = Math.min(fSize - 1, Math.ceil(((maxWZ + halfDWorld) / this.depth) * fSize));
        const ds = B.s - A.s;

        for (let iz = z0; iz <= z1; iz++) {
          const wz = ((iz + 0.5) / fSize - 0.5) * this.depth;
          const row = iz * fSize;
          for (let ix = x0; ix <= x1; ix++) {
            const wx = ((ix + 0.5) / fSize - 0.5) * this.width;
            const t = Math.max(0, Math.min(1, ((wx - A.x) * abx + (wz - A.z) * abz) / abLen2));
            const dx = wx - (A.x + abx * t);
            const dz = wz - (A.z + abz * t);
            const distSq = dx * dx + dz * dz;
            if (distSq > extR * extR) continue;
            const dist = Math.sqrt(distSq);

            const score = 1.0 - smoothstep(halfW - 3.2, extR, dist);
            const idx = row + ix;
            const curScore = fBestScore[idx];
            if (score > curScore + 1e-4 || (score >= 0.995 && curScore >= 0.995 && dist < fBestDist[idx])) {
              let tx = A.tx + (B.tx - A.tx) * t;
              let tz = A.tz + (B.tz - A.tz) * t;
              const tLen = Math.hypot(tx, tz) || 1;
              tx /= tLen;
              tz /= tLen;
              const alongS = A.s + ds * t;
              const angle = alongS * 0.032;

              fBestScore[idx] = score;
              fBestDist[idx] = dist;
              fLat[idx] = dx * -tz + dz * tx;
              fCos[idx] = Math.cos(angle);
              fSin[idx] = Math.sin(angle);
              fHalfW[idx] = halfW;
              fOwner[idx] = pisteIndex;
              fTanX[idx] = Math.round((tx * 0.5 + 0.5) * 255);
              fTanZ[idx] = Math.round((tz * 0.5 + 0.5) * 255);
            }
          }
        }
      }
    });

    // Ocultar el fresado donde se mezclan pistas incompatibles evita interpolar direcciones en los cruces.
    const fieldSeams = new Uint8Array(fTotal);
    const checkSeam = (a: number, b: number, cellDistance: number) => {
      if (fOwner[a] < 0 || fOwner[b] < 0) return;
      const discontinuity = Math.abs(fLat[a] - fLat[b]) > cellDistance * 1.8 + 0.5;
      const ax = fTanX[a] / 127.5 - 1;
      const az = fTanZ[a] / 127.5 - 1;
      const bx = fTanX[b] / 127.5 - 1;
      const bz = fTanZ[b] / 127.5 - 1;
      const incompatible = fOwner[a] !== fOwner[b] && Math.abs(ax * bx + az * bz) < 0.96;
      if (discontinuity || incompatible) {
        fieldSeams[a] = 1;
        fieldSeams[b] = 1;
      }
    };
    for (let z = 0; z < fSize; z++) {
      for (let x = 0; x < fSize; x++) {
        const idx = z * fSize + x;
        if (fOwner[idx] < 0) continue;
        if (x + 1 < fSize) checkSeam(idx, idx + 1, this.width / fSize);
        if (z + 1 < fSize) checkSeam(idx, idx + fSize, this.depth / fSize);
      }
    }

    const continuity = new Uint8Array(fTotal);
    for (let z = 0; z < fSize; z++) {
      for (let x = 0; x < fSize; x++) {
        const idx = z * fSize + x;
        const nearSeam = fieldSeams[idx] ||
          (x > 0 && fieldSeams[idx - 1]) || (x + 1 < fSize && fieldSeams[idx + 1]) ||
          (z > 0 && fieldSeams[idx - fSize]) || (z + 1 < fSize && fieldSeams[idx + fSize]);
        if (fOwner[idx] >= 0 && !nearSeam) continuity[idx] = 255;
      }
    }

    const halfData = new Uint16Array(fTotal * 4);
    for (let i = 0; i < fTotal; i++) {
      if (fBestScore[i] < 0) continue;
      const i4 = i * 4;
      halfData[i4] = THREE.DataUtils.toHalfFloat(fLat[i]);
      halfData[i4 + 1] = THREE.DataUtils.toHalfFloat(fCos[i]);
      halfData[i4 + 2] = THREE.DataUtils.toHalfFloat(fSin[i]);
      halfData[i4 + 3] = THREE.DataUtils.toHalfFloat(fHalfW[i]);
    }

    this.pisteFieldTex.dispose();
    this.pisteFieldTex = new THREE.DataTexture(halfData, fSize, fSize, THREE.RGBAFormat, THREE.HalfFloatType);
    this.pisteFieldTex.magFilter = THREE.LinearFilter;
    this.pisteFieldTex.minFilter = THREE.LinearFilter;
    this.pisteFieldTex.generateMipmaps = false;
    this.pisteFieldTex.needsUpdate = true;

    this.pisteContinuityTex.dispose();
    this.pisteContinuityTex = new THREE.DataTexture(continuity, fSize, fSize, THREE.RedFormat);
    this.pisteContinuityTex.magFilter = THREE.LinearFilter;
    this.pisteContinuityTex.minFilter = THREE.LinearFilter;
    this.pisteContinuityTex.needsUpdate = true;

    this.snowUniforms.uPisteData.value = this.pisteDataTex;
    this.snowUniforms.uPisteField.value = this.pisteFieldTex;
    this.snowUniforms.uPisteContinuity.value = this.pisteContinuityTex;
    this.snowUniforms.uPisteColor.value = this.pisteColorTex;
  }

  /** Devuelve la intensidad de pista [0..1] en coordenadas locales (x, z) para evitar colocar árboles dentro. */
  public samplePisteMaskAt(x: number, z: number): number {
    const ix = Math.floor(((x + this.width * 0.5) / this.width) * this.pisteTexSize);
    const iz = Math.floor(((z + this.depth * 0.5) / this.depth) * this.pisteTexSize);
    if (ix < 0 || ix >= this.pisteTexSize || iz < 0 || iz >= this.pisteTexSize) return 0;
    return this.pisteMaskFloat[iz * this.pisteTexSize + ix];
  }

  public getPisteMarkerOffset(halfWidth: number): number {
    const cellSize = Math.max(this.width, this.depth) / this.pisteTexSize;
    const feather = Math.max(6, cellSize * 1.4);
    // Compensa el suavizado de la máscara y el tamaño de píxel sin entrar en pistas vecinas.
    return halfWidth + Math.max(2.5, feather * 0.55 - 1.76 + cellSize);
  }

  /** Limpia las huellas vivas grabadas en el terreno (al cambiar de estación). */
  public resetLiveTracks() {
    this.liveTrackPts = [];
    this.lastLiveX = 99999;
    this.lastLiveZ = 99999;
    this.snowUniforms.uLiveCount.value = 0;
    this.snowUniforms.uLiveBounds.value.set(99999, 99999, -99999, -99999);
  }

  /** Corta la continuidad del trazo vivo en el terreno (saltos, telesillas o teletransporte). */
  public breakLiveTrack() {
    this.lastLiveX = 99999;
    this.lastLiveZ = 99999;
  }

  /**
   * Regenera el fresado/corduroy tras el paso de una pisanieves eliminando huellas antiguas del jugador en su radio.
   */
  public groomArea(x: number, z: number, radius = 4.2) {
    if (this.liveTrackPts.length === 0) return;
    const rSq = radius * radius;
    const before = this.liveTrackPts.length;
    this.liveTrackPts = this.liveTrackPts.filter((p) => {
      const dx = p.x - x;
      const dz = p.z - z;
      return dx * dx + dz * dz > rSq;
    });
    if (this.liveTrackPts.length === before) return;

    if (this.liveTrackPts.length === 0) {
      this.resetLiveTracks();
      return;
    }

    let minX = 99999;
    let minZ = 99999;
    let maxX = -99999;
    let maxZ = -99999;
    for (let i = 0; i < this.liveTrackPts.length; i++) {
      const p = this.liveTrackPts[i];
      this.liveTrackPtsArr[i].set(p.x, p.z, p.heading, p.curv);
      if (p.x < minX) minX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.x > maxX) maxX = p.x;
      if (p.z > maxZ) maxZ = p.z;
    }
    this.snowUniforms.uLiveCount.value = this.liveTrackPts.length;
    this.snowUniforms.uLiveBounds.value.set(minX, minZ, maxX, maxZ);
  }

  /** Registra un nuevo punto de huella viva del jugador en el buffer circular del shader. */
  public pushLiveTrackPoint(x: number, z: number, heading: number, steerInput: number) {
    const dist = Math.hypot(x - this.lastLiveX, z - this.lastLiveZ);
    if (dist < 0.85) return;

    // Si venimos de un salto o teletransporte (> 10 m), iniciar trazo limpio sin conectar
    if (dist > 10.0 && this.lastLiveX < 90000) {
      this.lastLiveX = x;
      this.lastLiveZ = z;
      return;
    }

    const curv = Math.max(-1.2, Math.min(1.2, steerInput * 1.1));

    this.liveTrackPts.push({ x, z, heading, curv });
    if (this.liveTrackPts.length > MAX_LIVE_TRACK_PTS) {
      this.liveTrackPts.shift();
    }

    let minX = 99999;
    let minZ = 99999;
    let maxX = -99999;
    let maxZ = -99999;
    for (let i = 0; i < this.liveTrackPts.length; i++) {
      const p = this.liveTrackPts[i];
      this.liveTrackPtsArr[i].set(p.x, p.z, p.heading, p.curv);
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

  public setWetness(val: number) {
    this.snowUniforms.uWetness.value = val;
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

  /** Calcula la normal unitaria del terreno en (x, z) por diferencias finitas. */
  public getNormalAt(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    const e = 3.5;
    const hL = this.getElevationAt(x - e, z);
    const hR = this.getElevationAt(x + e, z);
    const hD = this.getElevationAt(x, z - e);
    const hU = this.getElevationAt(x, z + e);
    return out.set(hL - hR, 2.0 * e, hD - hU).normalize();
  }

  /** Devuelve la elevación exacta interpolada del terreno en (x, z) en metros locales. */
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

  /** Devuelve la altura exacta interpolada sobre los triángulos de la malla deformada (evita flotar o hundirse). */
  public getMeshElevationAt(x: number, z: number): number {
    const pos = this.mesh?.geometry?.attributes?.position;
    if (!pos) return this.getElevationAt(x, z);

    const seg = this.segments;
    const stride = seg + 1;
    const u = ((x + this.width * 0.5) / this.width) * seg;
    const v = ((z + this.depth * 0.5) / this.depth) * seg;

    if (u < 0 || u >= seg || v < 0 || v >= seg) {
      return this.getElevationAt(x, z);
    }

    const ix = Math.floor(u);
    const iz = Math.floor(v);
    const fx = u - ix;
    const fz = v - iz;

    const ha = pos.getY(iz * stride + ix);
    const hd = pos.getY(iz * stride + ix + 1);
    const hb = pos.getY((iz + 1) * stride + ix);
    const hc = pos.getY((iz + 1) * stride + ix + 1);

    if (fx + fz <= 1.0) {
      return ha + fx * (hd - ha) + fz * (hb - ha);
    }
    return hc + (1.0 - fx) * (hb - hc) + (1.0 - fz) * (hd - hc);
  }

  private calculateDataDrivenElevation(x: number, z: number): number {
    let weightedSum = 0;
    let weightTotal = 0;
    const smoothingSq = 180 * 180;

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

    const nx = x * 0.0035;
    const nz = z * 0.0035;
    const ridgeNoise =
      (Math.sin(nx * 2.1 + nz * 1.7) * 0.6 + Math.cos(nx * 4.3 - nz * 3.1) * 0.4) *
      (this.customVerticalDrop * 0.06);

    const distCenter = Math.hypot(x, z);
    const boundsFalloff = Math.max(0.15, 1.0 - Math.pow(distCenter / (this.width * 0.65), 3.0));

    return Math.max(14, (baseHeight + ridgeNoise) * boundsFalloff);
  }

  private calculateElevation(x: number, z: number): number {
    const zSlopeProgress = (z + 150) / 450;
    const generalSlope = Math.max(0, zSlopeProgress) * 98;

    const dxBola = x - 220;
    const dzBola = z - 290;
    const distBola = Math.sqrt(dxBola * dxBola + dzBola * dzBola);
    const domeBola = Math.max(0, 1.0 - distBola / 240);
    const hBola = Math.pow(domeBola, 1.7) * 88;

    const dxValde = x - (-210);
    const dzValde = z - 320;
    const distValde = Math.sqrt(dxValde * dxValde + dzValde * dzValde);
    const domeValde = Math.max(0, 1.0 - distValde / 260);
    const hValde = Math.pow(domeValde, 1.7) * 95;

    const lomaDist = Math.abs(x * 0.009);
    const lomaFactor = Math.exp(-lomaDist * lomaDist * 3.5);
    const lomaRidge = lomaFactor * Math.max(0, (z + 180) * 0.10);

    const distCenter = Math.sqrt(x * x + z * z);
    const boundsFalloff = Math.max(0, 1.0 - Math.pow(distCenter / (this.width * 0.72), 3.0));

    const nx = x * 0.004;
    const nz = z * 0.004;
    let micro = Math.sin(nx * 2.2 + nz * 1.8) * 8;
    micro += Math.cos(nx * 4.5 - nz * 3.2) * 4;

    const totalHeight = (generalSlope + hBola + hValde + lomaRidge + micro) * boundsFalloff;

    return Math.max(14, totalHeight + 14);
  }
}
