import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { SSAOPass } from 'three/examples/jsm/postprocessing/SSAOPass.js';
import { ProceduralTerrain } from './ProceduralTerrain.js';
import { ProceduralPistes } from './ProceduralPistes.js';
import { ProceduralLifts } from './ProceduralLifts.js';
import { ProceduralVegetation } from './ProceduralVegetation.js';
import { ProceduralPOIs } from './ProceduralPOIs.js';
import { GeoProjection } from './GeoProjection.js';
import { LiveWeatherInfo, ResortDataService, ResortDataPayload } from './ResortDataService.js';
import { ResortConfig } from './Bridge.js';
import { SkierCameraMode, SkierController, SkierInputState } from './SkierController.js';
import { TerrainTileLoader } from './TerrainTileLoader.js';
import { TacticalMinimap } from './TacticalMinimap.js';
import { WeatherAtmosphere, WeatherMode } from './WeatherAtmosphere.js';
import { DynamicTrafficCollider, MountainTraffic } from './MountainTraffic.js';
import { GraphicsConfig, GraphicsSettings, QualityPreset } from './GraphicsSettings.js';
import { MultiplayerManager, MultiplayerSessionConfig, PeerSummary } from './MultiplayerManager.js';

/** Parámetros configurables del shader alpino y atmósfera (guardados en localStorage). */
export interface ShaderPreset {
  sunAngle: number;
  lavenderStrength: number;
  corduroyDepth: number;
  trackDepth: number;
  rockAmount: number;
  wireframe: boolean;
}

export const DEFAULT_SHADER_PRESET: ShaderPreset = {
  sunAngle: 128,
  lavenderStrength: 0.4,
  corduroyDepth: 0.65,
  trackDepth: 1.1,
  rockAmount: 0,
  wireframe: false,
};

const SHADER_PRESET_STORAGE_KEY = 'resort-explorer-shader-preset-v1';

class MountainSSAOPass extends SSAOPass {
  constructor(scene: THREE.Scene, camera: THREE.Camera, private sky: THREE.Object3D) {
    super(scene, camera, 1, 1, 16);
    this.kernelRadius = 4;
  }

  override renderOverride(
    renderer: THREE.WebGLRenderer,
    material: THREE.Material,
    target: THREE.WebGLRenderTarget,
    clearColor?: THREE.ColorRepresentation,
    clearAlpha?: number
  ) {
    const visible = this.sky.visible;
    this.sky.visible = false;
    try {
      super.renderOverride(renderer, material, target, clearColor, clearAlpha);
    } finally {
      this.sky.visible = visible;
    }
  }
}

export function loadShaderPreset(): ShaderPreset {
  try {
    const raw = window.localStorage.getItem(SHADER_PRESET_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SHADER_PRESET };
    return { ...DEFAULT_SHADER_PRESET, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SHADER_PRESET };
  }
}

export function saveShaderPreset(preset: ShaderPreset) {
  try {
    window.localStorage.setItem(SHADER_PRESET_STORAGE_KEY, JSON.stringify(preset));
  } catch {
    // Ignorar en modo privado sin cuota
  }
}

/** Instantánea de estado que SceneManager emite a React (~16 Hz) para pintar el HUD sin tocar el DOM. */
export interface HudSnapshot {
  isReady: boolean;
  resortId: string;
  resortName: string;
  summitAltitude: number;
  baseAltitude: number;
  pistesCount: number;
  liveWeatherText: string;
  fps: number;
  drawCalls: number;
  mode: 'skier' | 'orbit';
  cameraMode: SkierCameraMode;
  riderMode: 'ski' | 'snowboard';
  speedKmh: number;
  altitudeMeters: number;
  slopePercent: number;
  pisteName: string;
  pisteColor: string;
  nearbyLiftName: string | null;
  ridingLiftName: string | null;
  jumpToast: string | null;
  crashed: { reason: string; remainingSec: number } | null;
  sessionDistanceKm: number;
  sessionDropMeters: number;
  sessionMaxSpeedKmh: number;
  sessionRuns: number;
  sessionTrackerEnabled: boolean;
  mpStatusText: string;
  mpStatusColor: string;
  controlsHint: string;
}

/**
 * Orquestador principal del motor 3D Three.js:
 * - Gestiona WebGLRenderer, escena, cámara, iluminación y bucle principal (`animate`).
 * - Construye y reconstruye terreno, pistas, remontes, vegetación, POIs, clima y tráfico IA.
 * - Mantiene desacoplada la UI React emitiendo `HudSnapshot` mediante `onHudChange`.
 */
export class SceneManager {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private terrain!: ProceduralTerrain;
  private pistes!: ProceduralPistes;
  private lifts!: ProceduralLifts;
  private vegetation!: ProceduralVegetation;
  private pois!: ProceduralPOIs;
  private projection!: GeoProjection;
  private skier!: SkierController;
  private minimap!: TacticalMinimap;
  private multiplayer!: MultiplayerManager;
  private activeResortId = 'valdesqui';
  private activeResortName = 'Valdesquí';
  private weather!: WeatherAtmosphere;
  private traffic!: MountainTraffic;
  private sunLight!: THREE.DirectionalLight;
  private composer: EffectComposer | null = null;
  private ssaoPass: MountainSSAOPass | null = null;
  private outputPass: OutputPass | null = null;
  private graphicsSettings: GraphicsSettings = new GraphicsSettings();
  private activeLiveWeather: LiveWeatherInfo | null = null;
  private fpsFrames = 0;
  private fpsAccum = 0;
  private currentFps = 60;
  private isPaused = false;
  private jumpToastTimer: number | null = null;
  private dynamicTrafficBuffer: DynamicTrafficCollider[] = [];
  private clock = new THREE.Clock();
  private hudEmitAccum = 0;
  private lastNightState = false;
  private onHudChange?: (snap: HudSnapshot) => void;
  private hudSnapshot: HudSnapshot = {
    isReady: false,
    resortId: 'valdesqui',
    resortName: 'Valdesquí',
    summitAltitude: 2280,
    baseAltitude: 1860,
    pistesCount: 62,
    liveWeatherText: '🌐 Nieve Polvo',
    fps: 60,
    drawCalls: 0,
    mode: 'skier',
    cameraMode: 'third_person',
    riderMode: 'ski',
    speedKmh: 0,
    altitudeMeters: 1860,
    slopePercent: 0,
    pisteName: 'Base',
    pisteColor: '#e2e8f0',
    nearbyLiftName: null,
    ridingLiftName: null,
    jumpToast: null,
    crashed: null,
    sessionDistanceKm: 0,
    sessionDropMeters: 0,
    sessionMaxSpeedKmh: 0,
    sessionRuns: 0,
    sessionTrackerEnabled: true,
    mpStatusText: '👥 Amigos',
    mpStatusColor: '#bae6fd',
    controlsHint: 'WASD / Flechas carvear · Shift/J saltar · Espacio frenar · R base',
  };

  // Modo por defecto: esquiar; permite alternar a Vista Aérea para inspeccionar el terreno
  private mode: 'skier' | 'orbit' = 'skier';
  private orbitAngle = Math.PI;
  private orbitDistance = 1400;
  private orbitHeight = 650;
  private isPointerDown = false;
  private prevPointerX = 0;
  private prevPointerY = 0;

  constructor(canvas: HTMLCanvasElement, onHudChange?: (snap: HudSnapshot) => void) {
    this.canvas = canvas;
    this.onHudChange = onHudChange;

    // Proyección geoespacial inicial en escala real 1:1 (si ya hay estación activa)
    const resortData = ResortDataService.getActiveResort();
    this.projection = resortData
      ? new GeoProjection(resortData.longitude, resortData.latitude, 1.0)
      : new GeoProjection(-3.9745, 40.7997, 1.0);
    if (resortData?.bbox) {
      this.projection.setBounds(resortData.bbox[0], resortData.bbox[1], resortData.bbox[2], resortData.bbox[3]);
    }

    // Renderer con sombras suaves PCFSoftShadowMap y AgX Tone Mapping alpino
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping =
      (THREE as unknown as { AgXToneMapping?: THREE.ToneMapping }).AgXToneMapping !== undefined
        ? (THREE as unknown as { AgXToneMapping: THREE.ToneMapping }).AgXToneMapping
        : THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;

    // Scene con cielo alpino lavanda y niebla atmosférica
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xdce0f0);
    this.scene.fog = new THREE.FogExp2(0xdce0f0, 0.00048);

    // Camera con plano lejano amplio (25 km) para dominios de hasta 270+ pistas
    this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.5, 25000);

    // Iluminación
    this.setupLighting();
    this.applyGraphicsConfig(this.graphicsSettings.getConfig());

    // Desbloquear audio al interactuar con teclado o puntero + controles de cámara aérea
    const unlockAudio = () => {
      if (this.skier && this.mode === 'skier') this.skier.audio.start();
    };
    window.addEventListener('pointerdown', unlockAudio, { once: true });
    window.addEventListener('keydown', unlockAudio, { once: true });
    this.setupOrbitInputs();
    window.addEventListener('resize', this.onResize.bind(this));

    // Inicializar mundo solo si ya hay una estación activa; si no, esperar a applyResortData()
    if (resortData) {
      this.initWorld(resortData);
    }

    // Si viene ?resortId=, ?resort= o ?estacion= desde la app móvil o URL, cargar estación + DEM real
    const urlParams = new URLSearchParams(window.location.search);
    const resortParam = urlParams.get('resortId') || urlParams.get('resort') || urlParams.get('estacion');
    if (resortParam) {
      ResortDataService.fetchFromBackend(resortParam).then((liveData) => {
        if (liveData) {
          this.applyResortData(liveData);
        } else if (resortData) {
          this.applyResortData(resortData);
        }
      });
    }

    // Animación
    this.animate = this.animate.bind(this);
    requestAnimationFrame(this.animate);
  }

  private setupLighting() {
    const hemiLight = new THREE.HemisphereLight(0xe4ecff, 0x7b8db8, 1.02);
    this.scene.add(hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff4e4, 1.72);
    this.sunLight.position.set(450, 800, 350);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 2200;
    const shadowHalf = 320;
    this.sunLight.shadow.camera.left = -shadowHalf;
    this.sunLight.shadow.camera.right = shadowHalf;
    this.sunLight.shadow.camera.top = shadowHalf;
    this.sunLight.shadow.camera.bottom = -shadowHalf;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.08;
    this.sunLight.shadow.radius = 2.4;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    const bounceSnowLight = new THREE.DirectionalLight(0xdce6fa, 0.0);
    bounceSnowLight.position.set(-400, 120, -400);
    this.scene.add(bounceSnowLight);

    this.weather = new WeatherAtmosphere(this.scene, this.renderer, hemiLight, this.sunLight, bounceSnowLight);
  }

  /** Inicializa todos los sistemas 3D de la montaña una vez seleccionada una estación. */
  private initWorld(resortData: ResortDataPayload) {

    this.terrain = new ProceduralTerrain(2600, 2600, 340);
    this.scene.add(this.terrain.mesh);
    this.weather?.bindTerrain(this.terrain);

    this.pistes = new ProceduralPistes(this.terrain, this.projection, resortData.pistes);
    this.scene.add(this.pistes.group);
    this.weather?.rebuildSlopeInfrastructure(this.terrain, this.pistes.getBakingData());

    this.lifts = new ProceduralLifts(this.terrain, this.projection, resortData.lifts, true);
    this.scene.add(this.lifts.group);

    this.vegetation = new ProceduralVegetation(this.terrain, 4500, 650);
    this.scene.add(this.vegetation.group);

    const initialSpawns = this.computeResortSpawns(resortData);
    this.pois = new ProceduralPOIs(this.terrain, this.projection, resortData.pois || [], {
      x: initialSpawns.baseX,
      z: initialSpawns.baseZ,
    });
    this.scene.add(this.pois.group);

    this.traffic = new MountainTraffic(this.terrain, this.projection, resortData.pistes, this.lifts);
    this.scene.add(this.traffic.group);

    // Aplicar perfil gráfico inicial detectado según dispositivo + preset de shader guardado (10.18)
    this.applyGraphicsConfig(this.graphicsSettings.getConfig());
    this.applyShaderPreset(loadShaderPreset());

    this.multiplayer = new MultiplayerManager((status, peerCount) => {
      if (status === 'connected') {
        this.hudSnapshot.mpStatusText = peerCount > 0 ? `👥 ${peerCount + 1} en sala` : '🟢 Sala activa';
        this.hudSnapshot.mpStatusColor = '#34d399';
      } else if (status === 'connecting') {
        this.hudSnapshot.mpStatusText = '⏳ Conectando...';
        this.hudSnapshot.mpStatusColor = '#fbbf24';
      } else {
        this.hudSnapshot.mpStatusText = '👥 Amigos';
        this.hudSnapshot.mpStatusColor = '#bae6fd';
      }
      this.onHudChange?.({ ...this.hudSnapshot });
    });
    this.scene.add(this.multiplayer.group);
    this.activeResortId = resortData.id;
    this.activeResortName = resortData.name;

    // Controlador del esquiador siempre activo para empezar a esquiar al llegar a la estación
    this.skier = new SkierController(this.terrain, this.pistes);
    this.skier.setAltitudeRange(resortData.base_altitude, resortData.summit_altitude);
    this.skier.setRideableLifts(this.lifts.getRideableLifts());
    this.skier.setSpawnPoints(
      initialSpawns.baseX,
      initialSpawns.baseZ,
      initialSpawns.baseHeading,
      initialSpawns.summitX,
      initialSpawns.summitZ,
      initialSpawns.summitHeading
    );
    this.skier.respawnAtBase();
    this.syncSkierColliders();
    this.skier.avatar.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
      }
    });
    this.scene.add(this.skier.avatar.group);
    this.scene.add(this.skier.particles.points);

    this.minimap = new TacticalMinimap((tx, tz, heading) => {
      this.terrain?.breakLiveTrack();
      this.skier.teleportTo(tx, tz, heading);
      if (this.mode === 'orbit') {
        this.setMode('skier');
      }
    });
    this.minimap.setResortData(resortData, this.projection, this.terrain);

    this.hudSnapshot.isReady = true;
    this.hudSnapshot.controlsHint = 'WASD / Flechas carvear · Shift/J saltar · Espacio frenar · R base';
    this.emitHud();
  }

  private emitHud() {
    this.onHudChange?.({ ...this.hudSnapshot });
  }

  /**
   * Carga una nueva estación (o la inicial si `this.terrain` aún no existía):
   * calcula bounds, descarga el DEM real y reconstruye pistas, remontes, vegetación y clima.
   */
  public async applyResortData(data: ResortDataPayload) {
    ResortDataService.setActiveResort(data);
    this.activeResortId = data.id;
    this.activeResortName = data.name;

    if (!this.terrain) {
      this.projection = new GeoProjection(data.longitude, data.latitude, 1.0);
      if (data.bbox) {
        this.projection.setBounds(data.bbox[0], data.bbox[1], data.bbox[2], data.bbox[3]);
      }
      this.initWorld(data);
    }

    // 1. Calcular el bounding box geográfico completo de TODA la estación (pistas + remontes)
    const bounds = this.computeFullGeoBounds(data);
    this.projection.setBounds(bounds.minLon, bounds.minLat, bounds.maxLon, bounds.maxLat);

    // 2. Cargar DEM real (primero desde caché PostgreSQL, si no existe desde AWS Terrarium)
    const padLon = Math.max(0.01, (bounds.maxLon - bounds.minLon) * 0.25);
    const padLat = Math.max(0.01, (bounds.maxLat - bounds.minLat) * 0.25);
    const awsDem = await TerrainTileLoader.loadForResort(
      data.id,
      bounds.minLon - padLon,
      bounds.minLat - padLat,
      bounds.maxLon + padLon,
      bounds.maxLat + padLat,
      ResortDataService.getApiBaseUrl()
    );

    const isValdesqui = data.id === 'valdesqui' || data.name.toLowerCase().includes('valdesqu');

    // 3. Reconstruir montaña real abarcando toda la estación completa
    if (this.terrain) {
      this.terrain.rebuildFromResort(this.projection, data, awsDem);
      this.orbitDistance = Math.max(900, this.terrain.width * 0.62);
      this.orbitHeight = Math.max(450, this.terrain.verticalDropMeters + this.terrain.width * 0.25);
    }

    // 4. Reconstruir pistas, remontes, POIs y vegetación sobre la topografía real
    if (this.pistes && data.pistes) {
      this.pistes.rebuild(this.terrain, this.projection, data.pistes);
    }
    if (this.lifts && data.lifts) {
      this.lifts.rebuild(this.terrain, this.projection, data.lifts, isValdesqui);
    }
    const spawns = this.computeResortSpawns(data);
    if (this.pois) {
      this.pois.rebuild(this.terrain, this.projection, data.pois || [], {
        x: spawns.baseX,
        z: spawns.baseZ,
      });
    }
    if (this.traffic && data.pistes) {
      this.traffic.rebuild(this.terrain, this.projection, data.pistes, this.lifts);
    }
    this.terrain?.resetLiveTracks();
    if (this.vegetation && this.terrain) {
      this.vegetation.rebuild(this.terrain);
    }

    // 5. Colocar al esquiador directamente en la base de la estación listo para esquiar
    if (this.skier) {
      this.skier.setAltitudeRange(data.base_altitude, data.summit_altitude);
      this.skier.setRideableLifts(this.lifts ? this.lifts.getRideableLifts() : []);
      this.skier.setSpawnPoints(
        spawns.baseX,
        spawns.baseZ,
        spawns.baseHeading,
        spawns.summitX,
        spawns.summitZ,
        spawns.summitHeading
      );
      this.skier.respawnAtBase();
      this.syncSkierColliders();
    }

    if (this.minimap) {
      this.minimap.setResortData(data, this.projection, this.terrain);
    }

    this.hudSnapshot.isReady = true;
    this.applyResortConfig({
      id: data.id,
      name: data.name,
      summitAltitude: data.summit_altitude,
      baseAltitude: data.base_altitude,
      pistesCount: data.pistes?.length,
    });

    // 6. Consultar clima en tiempo real y parte de nieve de la estación
    ResortDataService.fetchLiveWeather(data.id, data.latitude, data.longitude).then((liveWeather) => {
      if (liveWeather) {
        this.activeLiveWeather = liveWeather;
        this.weather?.applyLiveWeather(liveWeather);
        this.skier?.setSnowCondition(liveWeather.snowCondition);
        this.updateLiveWeatherBadge(liveWeather);
      }
    });
  }

  private updateLiveWeatherBadge(info: LiveWeatherInfo) {
    const depthStr = info.snowDepthCm > 0 ? ` · ${info.snowDepthCm} cm` : '';
    const freshStr = info.snowfallTodayCm > 0.5 ? ` (+${info.snowfallTodayCm.toFixed(0)} cm hoy)` : '';
    this.hudSnapshot.liveWeatherText = `🌡️ ${info.temperatureC}°C · ❄️ ${info.snowConditionLabel}${depthStr}${freshStr} · 💨 ${info.windSpeedKmh} km/h`;
    this.emitHud();
  }

  private computeFullGeoBounds(data: ResortDataPayload) {
    if (data.bbox) {
      return {
        minLon: data.bbox[0],
        minLat: data.bbox[1],
        maxLon: data.bbox[2],
        maxLat: data.bbox[3],
      };
    }

    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;

    const scan = (lon: number, lat: number) => {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    };

    (data.pistes || []).forEach((p) => (p.geometry_geojson?.coordinates || []).forEach((pt) => scan(pt[0], pt[1])));
    (data.lifts || []).forEach((l) => (l.geometry_geojson?.coordinates || []).forEach((pt) => scan(pt[0], pt[1])));

    if (!isFinite(minLon)) {
      return {
        minLon: data.longitude - 0.015,
        minLat: data.latitude - 0.015,
        maxLon: data.longitude + 0.015,
        maxLat: data.latitude + 0.015,
      };
    }

    return { minLon, minLat, maxLon, maxLat };
  }

  private computeResortSpawns(data: ResortDataPayload) {
    let baseX = 0;
    let baseZ = 0;
    let summitX = 0;
    let summitZ = 200;

    let lowestLiftY = Infinity;
    let highestY = -Infinity;
    let mainLiftTopX = 0;
    let mainLiftTopZ = 0;
    const liftBases: Array<{ x: number; z: number; y: number; isChair: boolean }> = [];

    // 1. Localizar la base del remonte principal y su dirección de subida hacia el corazón de la montaña
    (data.lifts || []).forEach((lift) => {
      const coords = lift.geometry_geojson?.coordinates;
      if (!coords || coords.length < 2) return;
      const [sx, sz] = this.projection.project(coords[0][0], coords[0][1]);
      const [ex, ez] = this.projection.project(coords[coords.length - 1][0], coords[coords.length - 1][1]);
      const sy = this.terrain.getElevationAt(sx, sz);
      const ey = this.terrain.getElevationAt(ex, ez);
      const isChair = lift.lift_type === 'chair_lift' || lift.lift_type === 'gondola' || lift.lift_type === 'cable_car';

      liftBases.push({ x: sx, z: sz, y: sy, isChair });

      // Priorizar la base de un remonte principal en cota baja (zona de llegada/taquillas)
      const effectiveY = isChair ? sy - 8 : sy;
      if (effectiveY < lowestLiftY) {
        lowestLiftY = effectiveY;
        baseX = sx;
        baseZ = sz;
        mainLiftTopX = ex;
        mainLiftTopZ = ez;
      }
      if (ey > highestY) {
        highestY = ey;
        summitX = ex;
        summitZ = ez;
      }
    });

    // Si no hay remontes, usar pistas
    if (liftBases.length === 0) {
      let lowestPisteY = Infinity;
      (data.pistes || []).forEach((piste) => {
        const coords = piste.geometry_geojson?.coordinates;
        if (!coords || coords.length < 2) return;
        coords.forEach((pt) => {
          const [px, pz] = this.projection.project(pt[0], pt[1]);
          const py = this.terrain.getElevationAt(px, pz);
          if (py < lowestPisteY) {
            lowestPisteY = py;
            baseX = px;
            baseZ = pz;
          }
          if (py > highestY) {
            highestY = py;
            summitX = px;
            summitZ = pz;
          }
        });
      });
    }

    // 2. Si hay POIs de llegada en la base (taquillas, alquiler, cafetería), situar el spawn entre ellos y el remonte
    const baseServicePOIs = (data.pois || []).filter((poi) =>
      ['info', 'rental', 'cafe', 'restaurant', 'ski_school'].includes(poi.category)
    );
    if (baseServicePOIs.length > 0 && liftBases.length > 0) {
      let bestPoi: { x: number; z: number } | null = null;
      let bestDist = 140; // Radio máximo de plaza base (140 m desde el remonte principal)
      baseServicePOIs.forEach((poi) => {
        const [px, pz] = this.projection.project(poi.longitude, poi.latitude);
        const d = Math.hypot(px - baseX, pz - baseZ);
        if (d < bestDist) {
          bestDist = d;
          bestPoi = { x: px, z: pz };
        }
      });
      if (bestPoi) {
        // Punto intermedio en la explanada entre los servicios y el primer remonte
        baseX = baseX * 0.6 + (bestPoi as { x: number; z: number }).x * 0.4;
        baseZ = baseZ * 0.6 + (bestPoi as { x: number; z: number }).z * 0.4;
      }
    }

    // 3. Asegurar que el esquiador aparezca en nieve despejada (~22 m frente/lateral al remonte, sin solaparse)
    const dirX = summitX - baseX;
    const dirZ = summitZ - baseZ;
    const len = Math.hypot(dirX, dirZ) || 1;
    const fwdX = dirX / len;
    const fwdZ = dirZ / len;
    const rightX = -fwdZ;
    const rightZ = fwdX;

    const isTooCloseToLift = (x: number, z: number) =>
      liftBases.some((lb) => Math.hypot(x - lb.x, z - lb.z) < 20);

    if (isTooCloseToLift(baseX, baseZ)) {
      const candidates = [
        { x: baseX + rightX * 22, z: baseZ + rightZ * 22 },
        { x: baseX - rightX * 22, z: baseZ - rightZ * 22 },
        { x: baseX - fwdX * 24, z: baseZ - fwdZ * 24 },
        { x: baseX + rightX * 30 - fwdX * 14, z: baseZ + rightZ * 30 - fwdZ * 14 },
      ];
      const safe = candidates.find((c) => !isTooCloseToLift(c.x, c.z));
      if (safe) {
        baseX = safe.x;
        baseZ = safe.z;
      }
    }

    // Orientar la vista desde la explanada de llegada directamente hacia el centro de la montaña / remonte principal
    const focusX = liftBases.length > 0 ? mainLiftTopX * 0.65 : summitX * 0.65;
    const focusZ = liftBases.length > 0 ? mainLiftTopZ * 0.65 : summitZ * 0.65;
    const toMountain = Math.atan2(focusX - baseX, focusZ - baseZ);
    const toBase = Math.atan2(baseX - summitX, baseZ - summitZ);

    return {
      baseX,
      baseZ,
      baseHeading: toMountain,
      summitX,
      summitZ,
      summitHeading: toBase,
    };
  }

  public applyResortConfig(config: ResortConfig) {
    if (config.id) this.hudSnapshot.resortId = config.id;
    this.hudSnapshot.resortName = config.name;
    this.hudSnapshot.summitAltitude = config.summitAltitude;
    this.hudSnapshot.baseAltitude = config.baseAltitude;
    if (config.pistesCount) {
      this.hudSnapshot.pistesCount = config.pistesCount;
    }
    this.emitHud();
  }

  public setSkierInput(key: keyof SkierInputState, active: boolean) {
    if (this.skier) {
      this.skier.setInput(key, active);
    }
  }

  public respawnSkier(target: 'base' | 'summit' = 'base') {
    this.terrain?.breakLiveTrack();
    if (this.skier) {
      if (target === 'summit') {
        this.skier.respawnAtSummit();
      } else {
        this.skier.respawnAtBase();
      }
    }
  }

  public getShaderPreset(): ShaderPreset {
    return loadShaderPreset();
  }

  public applyShaderPreset(partial: Partial<ShaderPreset>): ShaderPreset {
    const next: ShaderPreset = { ...loadShaderPreset(), ...partial };
    saveShaderPreset(next);
    this.setSunAngle(next.sunAngle);
    this.setLavenderStrength(next.lavenderStrength);
    this.setCorduroyDepth(next.corduroyDepth);
    this.setTrackDepth(next.trackDepth);
    this.setRockAmount(next.rockAmount);
    this.setShaderWireframe(next.wireframe);
    return next;
  }

  public setSunAngle(deg: number) {
    this.weather?.setSunAngle(deg);
  }

  public setLavenderStrength(val: number) {
    this.weather?.setLavenderStrength(val);
  }

  public setCorduroyDepth(val: number) {
    this.terrain?.setCorduroyDepth(val);
  }

  public setTrackDepth(val: number) {
    this.terrain?.setTrackDepth(val);
  }

  public setRockAmount(val: number) {
    this.terrain?.setRockAmount(val);
  }

  public setShaderWireframe(enabled: boolean) {
    this.terrain?.setWireframe(enabled);
    this.vegetation?.setWireframe(enabled);
  }

  public getDrawCalls(): number {
    return this.renderer.info.render.calls;
  }

  public getGraphicsConfig(): GraphicsConfig {
    return this.graphicsSettings.getConfig();
  }

  public getCurrentFps(): number {
    return this.currentFps;
  }

  public setGraphicsPreset(preset: QualityPreset): GraphicsConfig {
    const cfg = this.graphicsSettings.applyPreset(preset);
    this.applyGraphicsConfig(cfg);
    return cfg;
  }

  public updateGraphicsOption(partial: Partial<GraphicsConfig>): GraphicsConfig {
    const cfg = this.graphicsSettings.updatePartial(partial);
    this.applyGraphicsConfig(cfg);
    return cfg;
  }

  private applyGraphicsConfig(cfg: GraphicsConfig) {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cfg.pixelRatioMax));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.weather.setEnvironmentEnabled(cfg.preset !== 'low');
    this.configurePostProcessing(cfg.preset === 'high' || cfg.preset === 'ultra');

    this.renderer.shadowMap.enabled = cfg.shadowsEnabled;
    if (this.sunLight) {
      this.sunLight.castShadow = cfg.shadowsEnabled;
      if (this.sunLight.shadow.mapSize.width !== cfg.shadowMapSize) {
        this.sunLight.shadow.mapSize.width = cfg.shadowMapSize;
        this.sunLight.shadow.mapSize.height = cfg.shadowMapSize;
        if (this.sunLight.shadow.map) {
          this.sunLight.shadow.map.dispose();
          this.sunLight.shadow.map = null;
        }
      }
    }

    if (this.camera.far !== cfg.drawDistance) {
      this.camera.far = cfg.drawDistance;
      this.camera.updateProjectionMatrix();
    }

    if (this.vegetation) {
      this.vegetation.setLODCounts(cfg.treeCount, cfg.rockCount);
      this.syncSkierColliders();
    }

    if (this.traffic) {
      this.traffic.group.visible = cfg.trafficEnabled;
    }

    const trackerEnabled = cfg.sessionTrackerEnabled !== false;
    if (this.minimap) {
      this.minimap.setSessionTrailEnabled(trackerEnabled);
    }
    this.hudSnapshot.sessionTrackerEnabled = trackerEnabled;

    if (this.skier) {
      this.skier.setRiderMode(cfg.riderMode || 'ski', cfg.snowboardStance || 'regular');
      this.hudSnapshot.riderMode = cfg.riderMode || 'ski';
    }
    this.emitHud();
  }

  private configurePostProcessing(enabled: boolean) {
    if (enabled && !this.composer) {
      this.composer = new EffectComposer(this.renderer);
      this.composer.renderTarget1.samples = 2;
      this.composer.renderTarget2.samples = 2;
      this.ssaoPass = new MountainSSAOPass(this.scene, this.camera, this.weather.getSkyDome());
      this.outputPass = new OutputPass();
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.composer.addPass(this.ssaoPass);
      this.composer.addPass(this.outputPass);
    } else if (!enabled && this.composer) {
      this.ssaoPass?.dispose();
      this.ssaoPass?.ssaoMaterial.dispose();
      this.ssaoPass?.noiseTexture.dispose();
      this.outputPass?.dispose();
      this.composer.dispose();
      this.composer = null;
      this.ssaoPass = null;
      this.outputPass = null;
    }
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(window.innerWidth, window.innerHeight);
    }
  }

  private renderScene() {
    if (this.composer && this.ssaoPass) {
      const uniforms = this.ssaoPass.ssaoMaterial.uniforms;
      uniforms.cameraNear.value = this.camera.near;
      uniforms.cameraFar.value = this.camera.far;
      uniforms.cameraProjectionMatrix.value.copy(this.camera.projectionMatrix);
      uniforms.cameraInverseProjectionMatrix.value.copy(this.camera.projectionMatrixInverse);
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  public setWeatherMode(mode: WeatherMode | 'night' | 'sunset') {
    if (!this.weather) return;
    this.weather.setRandomDynamic(mode === 'random');

    if (mode === 'live') {
      if (this.activeLiveWeather) {
        this.weather.applyLiveWeather(this.activeLiveWeather);
      } else {
        this.weather.setPreset('sunny');
      }
    } else if (mode === 'dry') {
      this.weather.setPreset('sunny');
    } else if (mode === 'snow') {
      this.weather.setPreset('snow');
    } else if (mode === 'night') {
      this.weather.setPreset('night');
    } else if (mode === 'sunset') {
      this.weather.setPreset('sunset');
    }
  }

  private syncSkierColliders() {
    if (!this.skier) return;
    const vegColliders = this.vegetation ? this.vegetation.getColliders() : [];
    const liftColliders = this.lifts ? this.lifts.getPylonColliders() : [];
    const fenceSegs = this.pistes ? this.pistes.getFenceSegments() : [];
    this.skier.setStaticColliders([...vegColliders, ...liftColliders], fenceSegs);
  }

  public recoverSkierCrash() {
    this.skier?.recoverFromCrash();
  }

  public boardNearbyLift() {
    if (this.skier) this.skier.boardNearbyLift();
  }

  public skipLiftRide() {
    if (this.skier) this.skier.skipLiftRide();
  }

  public cycleCameraMode() {
    return this.skier ? this.skier.cycleCameraMode() : 'third_person';
  }

  public setPaused(paused: boolean) {
    this.isPaused = paused;
    if (paused) {
      this.skier?.audio.stop();
    } else {
      this.clock.getDelta();
    }
  }

  public getPaused(): boolean {
    return this.isPaused;
  }

  public getActiveResortInfo(): { id: string; name: string } {
    return { id: this.activeResortId, name: this.activeResortName };
  }

  public connectMultiplayer(cfg: MultiplayerSessionConfig) {
    this.multiplayer?.connect(cfg);
  }

  public disconnectMultiplayer() {
    this.multiplayer?.disconnect();
  }

  public getMultiplayerRoomId(): string | null {
    return this.multiplayer?.getRoomId() ?? null;
  }

  public getMultiplayerPeers(): PeerSummary[] {
    return this.multiplayer ? this.multiplayer.getPeersForUI() : [];
  }

  public teleportToPeer(userId: string): boolean {
    if (!this.multiplayer || !this.skier) return false;
    const pos = this.multiplayer.getPeerPosition(userId);
    if (!pos) return false;
    this.terrain?.breakLiveTrack();
    this.skier.teleportTo(pos.x, pos.z, pos.heading);
    if (this.mode === 'orbit') this.setMode('skier');
    return true;
  }

  public setMode(mode: 'skier' | 'orbit') {
    this.mode = mode;
    const isOrbit = mode === 'orbit';
    this.hudSnapshot.mode = mode;
    this.hudSnapshot.controlsHint = isOrbit
      ? 'Arrastra para rotar · Rueda/Pellizca para zoom'
      : 'WASD / Flechas carvear · Shift/J saltar · Espacio frenar · R base';

    if (this.pistes) {
      this.pistes.setAerialHighlight(isOrbit);
    }
    if (this.weather) {
      this.weather.setAerialView(isOrbit);
    }

    if (this.skier) {
      if (isOrbit) {
        this.skier.audio.stop();
        this.camera.fov = 45;
        this.camera.updateProjectionMatrix();
        this.updateOrbitCamera();
      } else {
        this.skier.audio.start();
      }
    }
    this.emitHud();
  }

  private setupOrbitInputs() {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'orbit') return;
      this.isPointerDown = true;
      this.prevPointerX = e.clientX;
      this.prevPointerY = e.clientY;
    });

    window.addEventListener('pointermove', (e) => {
      if (this.mode !== 'orbit' || !this.isPointerDown) return;
      const dx = e.clientX - this.prevPointerX;
      const dy = e.clientY - this.prevPointerY;
      this.prevPointerX = e.clientX;
      this.prevPointerY = e.clientY;

      this.orbitAngle -= dx * 0.006;
      this.orbitHeight = Math.max(80, Math.min(6000, this.orbitHeight - dy * 2.5));
      this.updateOrbitCamera();
    });

    window.addEventListener('pointerup', () => {
      this.isPointerDown = false;
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.mode !== 'orbit') return;
        this.orbitDistance = Math.max(250, Math.min(12000, this.orbitDistance + e.deltaY * 1.2));
        this.updateOrbitCamera();
      },
      { passive: true }
    );
  }

  private updateOrbitCamera() {
    const cx = Math.sin(this.orbitAngle) * this.orbitDistance;
    const cz = Math.cos(this.orbitAngle) * this.orbitDistance;
    this.camera.position.set(cx, this.orbitHeight, cz);
    this.camera.lookAt(0, (this.terrain?.verticalDropMeters || 300) * 0.4, 0);
  }

  private onResize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.composer?.setSize(window.innerWidth, window.innerHeight);
  }

  private animate() {
    requestAnimationFrame(this.animate);

    const delta = this.clock.getDelta();

    this.fpsFrames++;
    this.fpsAccum += delta;
    if (this.fpsAccum >= 0.5) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsFrames = 0;
      this.fpsAccum = 0;
      this.hudSnapshot.fps = this.currentFps;
      this.hudSnapshot.drawCalls = this.renderer.info.render.calls;
    }

    if (this.isPaused) {
      this.renderScene();
      return;
    }

    if (this.lifts) {
      this.lifts.update(delta);
    }
    if (this.traffic && this.traffic.group.visible) {
      this.traffic.update(delta);
    }

    let forceEmitHud = false;

    if (this.mode === 'skier' && this.skier) {
      const dynamicColliders = this.traffic ? this.traffic.getDynamicColliders(this.dynamicTrafficBuffer) : [];
      const telemetry = this.skier.update(delta, this.camera, dynamicColliders);
      if ((telemetry.ridingLiftName && !telemetry.isDragLift) || !this.skier.isGrounded || telemetry.crashed) {
        this.terrain?.breakLiveTrack();
      } else {
        this.terrain?.pushLiveTrackPoint(
          this.skier.position.x,
          this.skier.position.z,
          this.skier.heading,
          telemetry.steerInput
        );
      }
      // Seguir al esquiador con el frustum de sombras estabilizado (snapping)
      this.weather?.setShadowAnchor(this.skier.position);
      if (this.minimap) {
        this.minimap.update(this.skier.position.x, this.skier.position.z, this.skier.heading);
      }
      if (this.multiplayer) {
        const pose = this.skier.getPoseSnapshot();
        this.multiplayer.sendLocalState({
          x: this.skier.position.x,
          y: this.skier.position.y,
          z: this.skier.position.z,
          heading: this.skier.heading,
          speedKmh: telemetry.speedKmh,
          riderMode: telemetry.riderMode,
          stance: this.skier.getSnowboardStance(),
          roll: pose.roll,
          crouch: pose.crouch,
          skidAngle: pose.skidAngle,
          isGrounded: pose.isGrounded,
          ridingLiftName: pose.ridingLiftName,
        });
        this.multiplayer.update(delta);
        this.minimap?.setRemotePeers(this.multiplayer.getPeersForUI());
      }

      this.hudSnapshot.speedKmh = telemetry.speedKmh;
      this.hudSnapshot.altitudeMeters = telemetry.altitudeMeters;
      this.hudSnapshot.slopePercent = telemetry.slopePercent;
      this.hudSnapshot.sessionDistanceKm = telemetry.sessionDistanceKm;
      this.hudSnapshot.sessionDropMeters = telemetry.sessionDropMeters;
      this.hudSnapshot.sessionMaxSpeedKmh = telemetry.sessionMaxSpeedKmh;
      this.hudSnapshot.sessionRuns = telemetry.sessionRuns;
      this.hudSnapshot.cameraMode = telemetry.cameraMode;
      this.hudSnapshot.riderMode = telemetry.riderMode;
      this.hudSnapshot.nearbyLiftName = telemetry.nearbyLiftName;
      this.hudSnapshot.ridingLiftName = telemetry.ridingLiftName;

      const prevCrashed = Boolean(this.hudSnapshot.crashed);
      this.hudSnapshot.crashed = telemetry.crashed;
      if (prevCrashed !== Boolean(telemetry.crashed)) {
        forceEmitHud = true;
      }

      if (this.pistes) {
        if (telemetry.ridingLiftName) {
          this.hudSnapshot.pisteColor = '#38bdf8';
          this.hudSnapshot.pisteName = `🚡 ${telemetry.ridingLiftName}`;
        } else {
          const activePiste = this.pistes.getPisteAt(this.skier.position.x, this.skier.position.z);
          if (activePiste) {
            const hex = `#${activePiste.color.toString(16).padStart(6, '0')}`;
            this.hudSnapshot.pisteColor = hex === '#0f172a' ? '#94a3b8' : hex;
            this.hudSnapshot.pisteName = activePiste.name;
          } else {
            this.hudSnapshot.pisteColor = '#e2e8f0';
            this.hudSnapshot.pisteName = 'Fuera de pista';
          }
        }
      }

      if (telemetry.jumpCompleted) {
        this.hudSnapshot.jumpToast = `🚀 +${telemetry.jumpCompleted.airTimeSec}s AIRE · ${telemetry.jumpCompleted.distanceMeters} m`;
        forceEmitHud = true;
        if (this.jumpToastTimer) window.clearTimeout(this.jumpToastTimer);
        this.jumpToastTimer = window.setTimeout(() => {
          this.hudSnapshot.jumpToast = null;
          this.emitHud();
        }, 2200);
      }
    } else if (this.mode === 'orbit') {
      if (!this.isPointerDown) {
        this.orbitAngle += 0.0008;
        this.updateOrbitCamera();
      }
      this.weather?.setShadowAnchor(new THREE.Vector3(0, (this.terrain?.verticalDropMeters || 300) * 0.4, 0));
    }


    if (this.weather) {
      const skierPos = this.mode === 'skier' && this.skier ? this.skier.position : undefined;
      const skierHeading = this.mode === 'skier' && this.skier ? this.skier.heading : 0;
      this.weather.update(delta, this.camera.position, skierPos, skierHeading);
      const nightActive = this.weather.isNightActive();
      if (nightActive !== this.lastNightState) {
        this.lastNightState = nightActive;
        this.lifts?.setNightMode(nightActive);
        this.pois?.setNightMode(nightActive);
      }
      if (this.skier) {
        const precip = this.weather.getPrecipitationLevel();
        this.skier.audio.setWeatherAmbience(precip.snow, precip.rain);
      }
    }

    this.hudEmitAccum += delta;
    if (forceEmitHud || this.hudEmitAccum >= 0.06) {
      this.hudEmitAccum = 0;
      this.emitHud();
    }

    this.renderScene();
  }
}
