import { RiderMode, SnowboardStance } from './SkierAvatar.js';

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

export interface GraphicsConfig {
  preset: QualityPreset;
  pixelRatioMax: number;
  shadowsEnabled: boolean;
  shadowMapSize: number;
  drawDistance: number;
  treeCount: number;
  rockCount: number;
  trafficEnabled: boolean;
  sessionTrackerEnabled: boolean;
  riderMode: RiderMode;
  snowboardStance: SnowboardStance;
}

const PRESET_MAP: Record<QualityPreset, GraphicsConfig> = {
  low: {
    preset: 'low',
    pixelRatioMax: 1.0,
    shadowsEnabled: false,
    shadowMapSize: 512,
    drawDistance: 5000,
    treeCount: 1200,
    rockCount: 200,
    trafficEnabled: false,
    sessionTrackerEnabled: true,
    riderMode: 'ski',
    snowboardStance: 'regular',
  },
  medium: {
    preset: 'medium',
    pixelRatioMax: 1.25,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    drawDistance: 10000,
    treeCount: 2400,
    rockCount: 350,
    trafficEnabled: true,
    sessionTrackerEnabled: true,
    riderMode: 'ski',
    snowboardStance: 'regular',
  },
  high: {
    preset: 'high',
    pixelRatioMax: 1.75,
    shadowsEnabled: true,
    shadowMapSize: 2048,
    drawDistance: 18000,
    treeCount: 3600,
    rockCount: 520,
    trafficEnabled: true,
    sessionTrackerEnabled: true,
    riderMode: 'ski',
    snowboardStance: 'regular',
  },
  ultra: {
    preset: 'ultra',
    pixelRatioMax: 2.0,
    shadowsEnabled: true,
    shadowMapSize: 2048,
    drawDistance: 25000,
    treeCount: 4500,
    rockCount: 650,
    trafficEnabled: true,
    sessionTrackerEnabled: true,
    riderMode: 'ski',
    snowboardStance: 'regular',
  },
};

const STORAGE_KEY = 'ski_explorer_graphics_v1';

/**
 * Gestor de escalabilidad gráfica multi-dispositivo (Fase 10.13):
 * - Detecta automáticamente un perfil óptimo en móviles vs escritorio.
 * - Persiste preferencias en localStorage y permite ajustes en vivo sin recargar.
 */
export class GraphicsSettings {
  private config: GraphicsConfig;

  constructor() {
    this.config = this.loadInitialConfig();
  }

  /** Detecta automáticamente un preset inicial razonable según dispositivo y núcleos de CPU. */
  private detectDefaultPreset(): QualityPreset {
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 768;
    const cores = navigator.hardwareConcurrency || 4;
    if (isMobile) {
      return cores <= 4 ? 'low' : 'medium';
    }
    return cores >= 8 ? 'high' : 'medium';
  }

  /** Carga la configuración guardada en localStorage o usa el preset detectado por defecto. */
  private loadInitialConfig(): GraphicsConfig {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<GraphicsConfig>;
        const base = PRESET_MAP[parsed.preset || this.detectDefaultPreset()];
        return {
          ...base,
          ...parsed,
          sessionTrackerEnabled: parsed.sessionTrackerEnabled ?? true,
          riderMode: parsed.riderMode ?? 'ski',
          snowboardStance: parsed.snowboardStance ?? 'regular',
        };
      }
    } catch {
      // Ignorar errores de almacenamiento en WebView restringido
    }
    return { ...PRESET_MAP[this.detectDefaultPreset()] };
  }

  /** Devuelve una copia inmutable de la configuración gráfica actual. */
  public getConfig(): GraphicsConfig {
    return { ...this.config };
  }

  /** Aplica un preset completo (`low` | `medium` | `high` | `ultra`) y lo guarda. */
  public applyPreset(preset: QualityPreset): GraphicsConfig {
    this.config = { ...PRESET_MAP[preset] };
    this.save();
    return this.getConfig();
  }

  /** Actualiza parcialmente opciones individuales (sombras, distancia, modo rider, etc.) y guarda. */
  public updatePartial(partial: Partial<GraphicsConfig>): GraphicsConfig {
    this.config = { ...this.config, ...partial };
    this.save();
    return this.getConfig();
  }

  /** Persiste la configuración actual en localStorage de forma segura. */
  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
    } catch {
      // Silencioso
    }
  }
}
