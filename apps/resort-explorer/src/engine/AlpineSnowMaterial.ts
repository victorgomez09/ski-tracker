import * as THREE from 'three';

export const MAX_LIVE_TRACK_PTS = 64;

/** Generador pseudoaleatorio determinista (Mulberry32) para colocar vegetación y detalles reproducibles. */
export function createPRNG(seed: number): () => number {
  let s = seed >>> 0;
  return function () {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ruido Perlin 2D y FBM (Fractal Brownian Motion) para relieve alpino y rocas. */
export class AlpineNoise {
  private perm: Uint8Array;

  constructor(seed: number) {
    const rand = createPRNG(seed);
    this.perm = new Uint8Array(512);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  private fade(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  private lerp(a: number, b: number, t: number): number {
    return a + t * (b - a);
  }

  private grad(hash: number, x: number, y: number): number {
    const h = hash & 7;
    const u = h < 4 ? x : y;
    const v = h < 4 ? y : x;
    return ((h & 1) !== 0 ? -u : u) + ((h & 2) !== 0 ? -2.0 * v : 2.0 * v);
  }

  public noise(x: number, y: number): number {
    const X = Math.floor(x) & 255;
    const Y = Math.floor(y) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const u = this.fade(xf);
    const v = this.fade(yf);

    const aa = this.perm[this.perm[X] + Y];
    const ab = this.perm[this.perm[X] + Y + 1];
    const ba = this.perm[this.perm[X + 1] + Y];
    const bb = this.perm[this.perm[X + 1] + Y + 1];

    const x1 = this.lerp(this.grad(aa, xf, yf), this.grad(ba, xf - 1, yf), u);
    const x2 = this.lerp(this.grad(ab, xf, yf - 1), this.grad(bb, xf - 1, yf - 1), u);
    return this.lerp(x1, x2, v) * 0.45;
  }

  public fbm(x: number, y: number, octaves = 4): number {
    let sum = 0;
    let amp = 0.5;
    let freq = 1.0;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += this.noise(x * freq, y * freq) * amp;
      norm += amp;
      freq *= 2.02;
      amp *= 0.48;
    }
    return sum / norm;
  }
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0 || 1e-6)));
  return t * t * (3 - 2 * t);
}

/**
 * Hornea un degradado de color por altura directamente en los vértices de una geometría.
 */
/** Hornea un gradiente vertical de color por vértice sobre una BufferGeometry. */
export function bakeColoredGeometry(
  geo: THREE.BufferGeometry,
  bottomHex: number,
  topHex: number | null = null,
  minY = 0,
  maxY = 1
): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (g.attributes.uv) g.deleteAttribute('uv');
  if (g.attributes.uv2) g.deleteAttribute('uv2');

  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const c0 = new THREE.Color(bottomHex);
  const c1 = topHex !== null ? new THREE.Color(topHex) : c0;
  const cTmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = topHex !== null ? Math.max(0, Math.min(1, (y - minY) / (maxY - minY || 1))) : 0;
    cTmp.copy(c0).lerp(c1, t);
    col[i * 3] = cTmp.r;
    col[i * 3 + 1] = cTmp.g;
    col[i * 3 + 2] = cTmp.b;
  }

  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

let cachedOrangeNetTex: THREE.CanvasTexture | null = null;

/**
 * Genera una textura procedural de malla de seguridad naranja (0 KB de assets).
 */
/** Genera y cachea la textura de malla naranja para redes de seguridad. */
export function getOrangeNetTexture(): THREE.CanvasTexture {
  if (cachedOrangeNetTex) return cachedOrangeNetTex;

  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  ctx.fillStyle = '#e65c28';
  ctx.fillRect(0, 6, 128, 6);
  ctx.fillRect(0, 116, 128, 6);

  ctx.strokeStyle = '#ee6834';
  ctx.lineWidth = 2;
  for (let x = 0; x <= 128; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 8);
    ctx.lineTo(x, 120);
    ctx.stroke();
  }
  for (let y = 16; y <= 112; y += 16) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(128, y);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  cachedOrangeNetTex = tex;
  return tex;
}

export interface AlpineSnowUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uPisteData: { value: THREE.DataTexture };
  uPisteField: { value: THREE.DataTexture };
  uPisteContinuity: { value: THREE.DataTexture };
  uPisteColor: { value: THREE.DataTexture };
  uTerrainSize: { value: THREE.Vector2 };
  uSnowBright: { value: THREE.Color };
  uSnowMid: { value: THREE.Color };
  uPisteSnow: { value: THREE.Color };
  uShadowLavender: { value: THREE.Color };
  uGrooveAO: { value: THREE.Color };
  uIceTint: { value: THREE.Color };
  uGraniteColor: { value: THREE.Color };
  uCorduroyDepth: { value: number };
  uTrackDepth: { value: number };
  uLavenderStrength: { value: number };
  uRockAmount: { value: number };
  uGlitterIntensity: { value: number };
  uWetness: { value: number };
  uAerialHighlight: { value: number };
  uLivePts: { value: THREE.Vector4[] };
  uLiveCount: { value: number };
  uLiveBounds: { value: THREE.Vector4 };
}

/**
 * Material PBR alpino (MeshStandardMaterial + onBeforeCompile) con:
 * - Sombras reales PCFSoftShadowMap y luz hemisferica lavanda.
 * - Campo continuo RGBA16F (uPisteField: lateral, cos(s), sin(s), halfW) con filtrado hardware:
 *   corduroy y surcos en cada pista siguiendo su direccion exacta sin zig-zags ni cortes.
 * - Trazada viva en vec4[64], destellos cristalinos y resaltado aereo sin z-fighting.
 */
/**
 * Crea el material PBR personalizado de la nieve alpina (`onBeforeCompile`):
 * proyecta pistas pisadas (`uPisteField`), surcos de corduroy, huellas vivas del jugador,
 * rocas en pendiente y sombreado lavanda con destellos de nieve.
 */
export function createAlpineSnowMaterial(
  snowUniforms: AlpineSnowUniforms,
  wireframe = false
): THREE.MeshStandardMaterial {
  const detailUniforms = {
    uSnowDetailColor: { value: new THREE.Texture() },
    uSnowDetailNormal: { value: new THREE.Texture() },
    uSnowDetailColorReady: { value: 0 },
    uSnowDetailNormalReady: { value: 0 },
  };
  const loader = new THREE.TextureLoader();
  const loadDetail = (url: string, isColor: boolean) => {
    const texture = loader.load(
      url,
      () => {
        if (isColor) detailUniforms.uSnowDetailColorReady.value = 1;
        else detailUniforms.uSnowDetailNormalReady.value = 1;
      },
      undefined,
      (error) => console.error('No se pudo cargar la textura de nieve:', url, error)
    );
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    if (isColor) texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  };
  detailUniforms.uSnowDetailColor.value = loadDetail(
    new URL('../assets/snow/snow_02_diff_1k.jpg', import.meta.url).href,
    true
  );
  detailUniforms.uSnowDetailNormal.value = loadDetail(
    new URL('../assets/snow/snow_02_nor_gl_1k.jpg', import.meta.url).href,
    false
  );

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.85,
    metalness: 0.0,
    wireframe,
  });

  mat.customProgramCacheKey = () => 'valdesqui-alpine-snow-v8';

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, snowUniforms, detailUniforms);

    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
       varying vec3 vValWorldPos;
       varying vec3 vValWorldNormal;`
    );

    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
       vec4 valWP = modelMatrix * vec4(transformed, 1.0);
       vValWorldPos = valWP.xyz;
       vValWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      `#include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform sampler2D uPisteData;
        uniform sampler2D uPisteField;
        uniform sampler2D uPisteContinuity;
        uniform sampler2D uPisteColor;
        uniform sampler2D uSnowDetailColor;
        uniform sampler2D uSnowDetailNormal;
        uniform float uSnowDetailColorReady;
        uniform float uSnowDetailNormalReady;
        uniform vec2 uTerrainSize;
        uniform vec3 uSnowBright;
        uniform vec3 uSnowMid;
        uniform vec3 uPisteSnow;
        uniform vec3 uShadowLavender;
        uniform vec3 uGrooveAO;
        uniform vec3 uIceTint;
        uniform vec3 uGraniteColor;
        uniform float uCorduroyDepth;
        uniform float uTrackDepth;
        uniform float uLavenderStrength;
        uniform float uRockAmount;
        uniform float uGlitterIntensity;
        uniform float uWetness;
        uniform float uAerialHighlight;
        uniform vec4 uLivePts[${MAX_LIVE_TRACK_PTS}];
        uniform int uLiveCount;
        uniform vec4 uLiveBounds;

        varying vec3 vValWorldPos;
        varying vec3 vValWorldNormal;

        float vHash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }

        vec2 vHash22(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.xx + p3.yz) * p3.zy);
        }

        float vNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(vHash21(i), vHash21(i + vec2(1.0, 0.0)), f.x),
            mix(vHash21(i + vec2(0.0, 1.0)), vHash21(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }

        float vFbm(vec2 p) {
          float v = 0.0, a = 0.5;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 4; i++) {
            v += a * vNoise(p);
            p = rot * p * 2.02;
            a *= 0.48;
          }
          return v;
        }`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
        vec2 valDataUV = (vValWorldPos.xz + uTerrainSize * 0.5) / max(uTerrainSize, vec2(1.0));
        float valInBounds = step(0.002, valDataUV.x) * step(valDataUV.x, 0.998) *
                            step(0.002, valDataUV.y) * step(valDataUV.y, 0.998);
        vec4 valPisteSample = texture2D(uPisteData, valDataUV) * valInBounds;
        vec4 valFieldSample = texture2D(uPisteField, valDataUV) * valInBounds;

        float valPisteMask = valPisteSample.r;
        vec2 valTan2D = normalize(valPisteSample.gb * 2.0 - 1.0 + vec2(0.0, -0.0001));
        vec2 valLat2D = vec2(-valTan2D.y, valTan2D.x);

        float latCoord = valFieldSample.r;
        vec2 alongCS = valFieldSample.gb;
        float alongMag = length(alongCS);
        float hasField = step(0.45, alongMag) * step(2.0, valFieldSample.a);
        float groomContinuity = texture2D(uPisteContinuity, valDataUV).r;

        float fwLat = fwidth(latCoord);
        float fwFieldCS = fwidth(alongCS.x) + fwidth(alongCS.y);
        float seamFade = 1.0 - smoothstep(0.65, 2.1, fwFieldCS * 6.0 + max(0.0, fwLat - 0.65));

        float valMacro = vFbm(vValWorldPos.xz * 0.0075);
        float valWind = vNoise(vec2(
          dot(vValWorldPos.xz, vec2(0.86, 0.51)) * 0.035,
          dot(vValWorldPos.xz, vec2(-0.51, 0.86)) * 0.11
        ));
        float valGrooveAO = 0.0;
        float valCordCrest = 0.0;
        float valTrackGroove = valPisteSample.a * uTrackDepth * 0.72;
        float valTrackBerm = 0.0;
        vec2 valGradXZ = vec2(0.0);

        // Corduroy y franjas de pisapistas siguiendo la direccion exacta de cada pista
        if (valPisteMask > 0.02 && hasField > 0.5 && uCorduroyDepth > 0.005) {
          float passLocal = fract((latCoord + 500.0) / 4.8);
          float seamDist = min(passLocal, 1.0 - passLocal) * 4.8;
          float seamMask = 1.0 - smoothstep(0.0, 0.30, seamDist);

          float phase = latCoord * (6.2831853 / 0.38);
          float fwP = fwLat * (6.2831853 / 0.38);
          float cAA = (1.0 - smoothstep(0.95, 2.8, fwP)) * seamFade;

          float cWave = (cos(phase) + 0.24 * cos(2.0 * phase)) / 1.24;
          float cDeriv = (-sin(phase) - 0.48 * sin(2.0 * phase)) * 0.30;
          float cAmp = valPisteMask * cAA * uCorduroyDepth * groomContinuity * (1.0 - seamMask * 0.35);

          valGrooveAO = clamp(0.5 - 0.5 * cWave, 0.0, 1.0) * cAmp + seamMask * 0.14 * valPisteMask * seamFade * groomContinuity;
          valCordCrest = smoothstep(0.35, 0.95, cWave) * cAmp;
          valGradXZ += valLat2D * (cDeriv * cAmp * 0.58);
        }

        // Surcos paralelos de esqui en la direccion de cada pista (campo RGBA16F continuo)
        if (valPisteMask > 0.16 && hasField > 0.5 && uTrackDepth > 0.005) {
          float pHalfW = max(8.0, valFieldSample.a);
          float ampBase = pHalfW * 0.45;
          vec2 csN = alongCS / max(alongMag, 0.001);
          float sSin1 = csN.y;
          float sCos1 = csN.x;
          float sSin2 = 2.0 * sSin1 * sCos1;
          float sCos2 = sCos1 * sCos1 - sSin1 * sSin1;

          float groovePos1 = sSin1 * ampBase * 0.85;
          float groovePos2 = (sCos1 * 0.82 - sSin1 * 0.57) * ampBase * 0.72 + pHalfW * 0.12;
          float groovePos3 = (sSin2 * 0.90 + sCos2 * 0.43) * ampBase * 0.56 - pHalfW * 0.16;

          float railHalf = 0.24;
          float gd1L = latCoord - (groovePos1 - railHalf);
          float gd1R = latCoord - (groovePos1 + railHalf);
          float gd2L = latCoord - (groovePos2 - railHalf);
          float gd2R = latCoord - (groovePos2 + railHalf);
          float gd3L = latCoord - (groovePos3 - railHalf);
          float gd3R = latCoord - (groovePos3 + railHalf);

          float tAA = (1.0 - smoothstep(0.85, 2.6, fwLat * 4.0)) * seamFade;
          float grooveSigmaSq = 0.022 + fwLat * 0.04;

          float gv1L = exp(-(gd1L * gd1L) / grooveSigmaSq);
          float gv1R = exp(-(gd1R * gd1R) / grooveSigmaSq);
          float gv2L = exp(-(gd2L * gd2L) / grooveSigmaSq);
          float gv2R = exp(-(gd2R * gd2R) / grooveSigmaSq);
          float gv3L = exp(-(gd3L * gd3L) / grooveSigmaSq);
          float gv3R = exp(-(gd3R * gd3R) / grooveSigmaSq);

          float trkPeak = max(
            max(gv1L, gv1R) * 0.92,
            max(max(gv2L, gv2R) * 0.82, max(gv3L, gv3R) * 0.72)
          );
          float trkMask = smoothstep(0.16, 0.52, valPisteMask) * tAA;
          valTrackGroove = max(valTrackGroove * (1.0 - trkMask * 0.45), trkPeak * trkMask * uTrackDepth * 0.85);

          float trkSlope = (
            ((gd1L * gv1L + gd1R * gv1R) * 0.92 +
             (gd2L * gv2L + gd2R * gv2R) * 0.82 +
             (gd3L * gv3L + gd3R * gv3R) * 0.72) / max(grooveSigmaSq, 0.01)
          ) * 0.018 * trkMask * uTrackDepth;
          valGradXZ += valLat2D * trkSlope;
        }

        // Huellas 3D talladas en tiempo real por el jugador
       float liveFlatten = 0.0;
       if (uLiveCount >= 2 &&
           vValWorldPos.x >= uLiveBounds.x - 2.0 && vValWorldPos.z >= uLiveBounds.y - 2.0 &&
           vValWorldPos.x <= uLiveBounds.z + 2.0 && vValWorldPos.z <= uLiveBounds.w + 2.0) {
         float bestD = 999.0;
         float bestSigned = 0.0;
         vec2 bestLat = vec2(1.0, 0.0);
         float bestCurv = 0.0;

         for (int i = 0; i < ${MAX_LIVE_TRACK_PTS - 1}; i++) {
           if (i >= uLiveCount - 1) break;
           vec2 a = uLivePts[i].xy;
           vec2 b = uLivePts[i + 1].xy;
           vec2 ab = b - a;
           float abLen2 = dot(ab, ab);
           if (abLen2 < 0.001 || abLen2 > 144.0) continue;
           float t = clamp(dot(vValWorldPos.xz - a, ab) / abLen2, 0.0, 1.0);
           vec2 proj = a + ab * t;
           vec2 diff = vValWorldPos.xz - proj;
           float d = length(diff);
           if (d < bestD) {
             bestD = d;
             float hA = uLivePts[i].z;
             float hB = uLivePts[i + 1].z;
             vec2 dirA = vec2(sin(hA), cos(hA));
             vec2 dirB = vec2(sin(hB), cos(hB));
             vec2 segDir = normalize(mix(dirA, dirB, t) + vec2(1e-5, 0.0));
             vec2 segLat = vec2(-segDir.y, segDir.x);
             bestSigned = dot(diff, segLat);
             bestLat = segLat;
             bestCurv = mix(uLivePts[i].w, uLivePts[i + 1].w, t);
           }
         }

         if (bestD < 1.35) {
           float outerSign = bestCurv >= 0.0 ? -1.0 : 1.0;
           float curvMag = clamp(abs(bestCurv), 0.0, 1.2);
           float halfSep = 0.21;
           float halfW = 0.085 + curvMag * 0.03;

           float dL = bestSigned + halfSep;
           float dR = bestSigned - halfSep;
           float gL = exp(-(dL * dL) / (halfW * halfW * 1.4));
           float gR = exp(-(dR * dR) / (halfW * halfW * 1.4));
           float gPair = max(gL, gR) * uTrackDepth;

           float bDist = bestSigned - outerSign * (halfSep + halfW * 2.1);
           float bMask = exp(-(bDist * bDist) / (0.045 + curvMag * 0.04)) * (0.45 + curvMag * 0.65);

           liveFlatten = smoothstep(0.65, 0.18, abs(bestSigned));
           valTrackGroove = max(valTrackGroove, gPair * 1.15);
           valTrackBerm = max(valTrackBerm, bMask);

           float dH_dLat = (
             (2.0 * dL / (halfW * halfW)) * gL +
             (2.0 * dR / (halfW * halfW)) * gR
           ) * 0.045 * uTrackDepth - (bDist * 3.5) * bMask * 0.12;
           valGradXZ = mix(valGradXZ, bestLat * dH_dLat, liveFlatten);
         }
       }

       valGrooveAO *= (1.0 - liveFlatten);
       valCordCrest *= (1.0 - liveFlatten);

       vec3 offPisteCol = mix(uSnowMid, uSnowBright, smoothstep(0.15, 0.75, valMacro));
       offPisteCol *= 0.97 + valWind * 0.06;
       vec3 groomedCol = mix(uPisteSnow, uSnowBright, 0.55 + valMacro * 0.20);
       groomedCol = mix(groomedCol, uGrooveAO * 1.14, clamp(valGrooveAO * 0.19 * (0.45 + 0.55 * uLavenderStrength), 0.0, 0.25));
       groomedCol += vec3(0.012, 0.014, 0.017) * clamp(valCordCrest, 0.0, 1.0);
       groomedCol = mix(groomedCol, uIceTint * 1.07, clamp(valTrackGroove * 0.42 * (0.55 + 0.45 * uLavenderStrength), 0.0, 0.62));
       groomedCol += vec3(0.028, 0.030, 0.036) * clamp(valTrackBerm, 0.0, 1.0);

       vec3 finalSnowCol = mix(offPisteCol, groomedCol, valPisteMask);
       float detailFade = 1.0 - smoothstep(25.0, 100.0, length(cameraPosition - vValWorldPos));
       if (detailFade > 0.001 && uSnowDetailColorReady > 0.5) {
         vec3 detail = texture2D(uSnowDetailColor, vValWorldPos.xz / 2.0).rgb;
         finalSnowCol *= 1.0 + (dot(detail, vec3(0.299, 0.587, 0.114)) - 0.5) * 0.16 * detailFade * (1.0 - valPisteMask * 0.35);
       }

       if (uRockAmount > 0.005) {
         float slope = vValWorldNormal.y;
         float rockMask = (1.0 - smoothstep(0.62, 0.80, slope)) * (1.0 - valPisteMask) * uRockAmount;
         float rockTex = vFbm(vValWorldPos.xz * 0.06);
         vec3 granite = uGraniteColor * (0.78 + rockTex * 0.45);
         finalSnowCol = mix(finalSnowCol, granite, clamp(rockMask, 0.0, 0.92));
       }

       if (uAerialHighlight > 0.01 && valPisteMask > 0.02) {
         vec4 pColSample = texture2D(uPisteColor, valDataUV) * valInBounds;
         float edgeTint = mix(0.24, 0.82, pColSample.a);
         finalSnowCol = mix(finalSnowCol, pColSample.rgb, uAerialHighlight * valPisteMask * edgeTint);
       }

       diffuseColor.rgb = finalSnowCol;`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
       roughnessFactor = mix(0.87, 0.79, valPisteMask);
       roughnessFactor = mix(roughnessFactor, 0.42, clamp(valTrackGroove, 0.0, 1.0) * 0.85);
       roughnessFactor = mix(roughnessFactor, 0.92, clamp(valTrackBerm * 0.65, 0.0, 0.65));
       roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.75, clamp(uWetness, 0.0, 1.0));`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_maps>',
      `#include <normal_fragment_maps>
       {
         vec3 wPerturb = vec3(valGradXZ.x, 0.0, valGradXZ.y);
         if (detailFade > 0.001 && uSnowDetailNormalReady > 0.5) {
           vec2 snowNormal = texture2D(uSnowDetailNormal, vValWorldPos.xz / 2.0).xy * 2.0 - 1.0;
           wPerturb.xz += snowNormal * 0.12 * detailFade;
         }
         vec3 vPerturb = mat3(viewMatrix) * wPerturb;
         normal = normalize(normal - vPerturb);
       }`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
       {
         vec3 wN = normalize(vValWorldNormal);
         vec3 sDir = normalize(uSunDir);
         vec3 vDir = normalize(cameraPosition - vValWorldPos);
         float sunDot = dot(wN, sDir);

         float directLuma = dot(reflectedLight.directDiffuse, vec3(0.299, 0.587, 0.114));
         float shadowAmt = 1.0 - smoothstep(0.04, 0.44, directLuma);

         reflectedLight.directDiffuse *= vec3(1.025, 1.01, 0.99);
         vec3 lavBoost = mix(vec3(1.0), vec3(1.03, 0.92, 1.12), clamp(uLavenderStrength, 0.0, 1.5));
         reflectedLight.indirectDiffuse *= mix(vec3(1.0), lavBoost, shadowAmt);

         float wrap = smoothstep(-0.38, 0.52, sunDot) * 0.065;
         reflectedLight.indirectDiffuse += uShadowLavender * wrap * (0.4 + 0.6 * uLavenderStrength);

         float camDist = length(cameraPosition - vValWorldPos);
         float distFade = 1.0 - smoothstep(12.0, 165.0, camDist);
         float sunGate = smoothstep(0.08, 0.45, directLuma) * smoothstep(0.02, 0.35, sunDot);
         if (distFade > 0.01 && sunGate > 0.01 && uGlitterIntensity > 0.01) {
           vec3 H = normalize(sDir + vDir);
           vec2 cell1 = floor(vValWorldPos.xz * 7.0);
           vec2 rnd1 = vHash22(cell1) * 2.0 - 1.0;
           vec3 flake1 = normalize(wN + vec3(rnd1.x, 0.24, rnd1.y) * 0.65);
           float s1 = pow(max(dot(flake1, H), 0.0), 210.0);
           float crestBoost = 0.85 + valCordCrest * 0.75 + valTrackBerm * 0.45;
           reflectedLight.directSpecular += uSunColor * s1 * distFade * sunGate * crestBoost * 1.55 * uGlitterIntensity;
         }
       }`
    );
  };

  return mat;
}
