import * as THREE from 'three';
import { ProceduralTerrain } from './ProceduralTerrain.js';
import { ProceduralPistes } from './ProceduralPistes.js';
import { RiderMode, SkierAvatar, SnowboardStance } from './SkierAvatar.js';
import { SnowParticles } from './SnowParticles.js';
import { SkiAudio } from './SkiAudio.js';
import { RideableLift } from './ProceduralLifts.js';

export interface WorldCircleCollider {
  x: number;
  z: number;
  radius: number;
  kind: 'tree' | 'rock' | 'pylon' | 'skier_ai' | 'snowcat';
}

export interface WorldFenceCollider {
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

export interface SkierInputState {
  left: boolean;
  right: boolean;
  tuck: boolean;
  brake: boolean;
}

export type SkierCameraMode = 'third_person' | 'first_person' | 'cinematic';

export interface SkierTelemetry {
  speedKmh: number;
  altitudeMeters: number;
  slopePercent: number;
  cameraMode: SkierCameraMode;
  riderMode: RiderMode;
  skidIntensity: number;
  steerInput: number;
  nearbyLiftName: string | null;
  ridingLiftName: string | null;
  isDragLift?: boolean;
  jumpCompleted: { airTimeSec: number; distanceMeters: number } | null;
  crashed: { reason: string; remainingSec: number } | null;
  sessionDistanceKm: number;
  sessionDropMeters: number;
  sessionMaxSpeedKmh: number;
  sessionRuns: number;
}

/**
 * Controlador físico de esquí y cámara de persecución en 3ª persona:
 * - Aceleración por gravedad proyectada sobre la pendiente real del terreno.
 * - Canteo / Carving con agarre lateral y pérdida de velocidad controlada en giros cerrados.
 * - Frenado derrapado (Hockey Stop) con estela de nieve en polvo.
 * - Cámara cinemática suavizada con inclinación lateral (roll) y FOV dinámico según velocidad.
 */
export class SkierController {
  public avatar: SkierAvatar;
  public particles: SnowParticles;
  public audio: SkiAudio;

  public position = new THREE.Vector3(180, 120, 260);
  public velocity = new THREE.Vector3(0, 0, -4);
  public heading = Math.PI; // Mirando hacia -Z (hacia el valle de Prado Llano)

  private terrain: ProceduralTerrain;
  private pistes?: ProceduralPistes;
  private input: SkierInputState = { left: false, right: false, tuck: false, brake: false };
  private cameraPos = new THREE.Vector3();
  private cameraLookAt = new THREE.Vector3();
  private currentRoll = 0;
  private currentCrouch = 0;
  private currentSkid = 0;
  private cameraRoll = 0;
  public isGrounded = true;

  private baseAltitudeMeters = 1860;
  private summitAltitudeMeters = 2280;
  private snowFrictionMultiplier = 1.0;
  private powderSprayMultiplier = 1.0;
  // Sobre pista pisada (en malla real) los esquís deslizan encima; fuera de pista se hunden ligeramente en el pow
  private readonly pisteSurfaceOffset = 0.02;
  private readonly powderSurfaceOffset = -0.025;
  private currentSurfaceOffset = 0.02;
  private smoothedSteer = 0;
  private baseSpawnPoint = new THREE.Vector3(240, 14, -400);
  private baseHeading = 0; // Mirando hacia +Z (hacia las pistas/cumbre desde Prado Llano)
  private summitSpawnPoint = new THREE.Vector3(160, 120, 240);
  private summitHeading = Math.PI;

  private rideableLifts: RideableLift[] = [];
  private nearbyLift: RideableLift | null = null;
  private ridingLift: {
    lift: RideableLift;
    progress: number;
    durationSec: number;
    speedMs: number;
    carrierIndex: number;
  } | null = null;

  private cameraMode: SkierCameraMode = 'third_person';
  private riderMode: RiderMode = 'ski';
  private snowboardStance: SnowboardStance = 'regular';
  private wasGrounded = true;
  private airTimeSec = 0;
  private airSpinAngle = 0;
  private landingImpact = 0;
  private animTime = 0;
  private jumpStartPos = new THREE.Vector3();
  private preLandVy = 0;

  public isCrashed = false;
  private crashElapsed = 0;
  private readonly crashDuration = 2.1;
  private crashReason = '';
  private crashTumbleDir = 1;
  private cameraShake = 0;
  private recoveryGraceSec = 0;
  private offPisteEdgeStress = 0;
  private sustainedTurnSec = 0;
  private lastSteerSign = 0;

  private readonly colliderCellSize = 28;
  private staticCircleGrid: Map<string, WorldCircleCollider[]> = new Map();
  private staticFenceGrid: Map<string, WorldFenceCollider[]> = new Map();

  private sessionDistanceMeters = 0;
  private sessionDropMeters = 0;
  private sessionMaxSpeedKmh = 0;
  private sessionRuns = 0;
  private currentRunDropMeters = 0;
  private runCountedForDescent = false;
  private lastSessionPos = new THREE.Vector3();
  private lastSessionAltMeters: number | null = null;

  constructor(terrain: ProceduralTerrain, pistes?: ProceduralPistes) {
    this.terrain = terrain;
    this.pistes = pistes;
    this.avatar = new SkierAvatar();
    this.particles = new SnowParticles();
    this.audio = new SkiAudio();

    this.bindKeyboard();
    this.respawnAtBase();
  }

  /** Registra los colisionadores estáticos de árboles, rocas, pilonas y vallas de pista. */
  public setStaticColliders(circles: WorldCircleCollider[], fences: WorldFenceCollider[]) {
    this.staticCircleGrid.clear();
    this.staticFenceGrid.clear();
    const cs = this.colliderCellSize;

    for (let i = 0; i < circles.length; i++) {
      const c = circles[i];
      const key = `${Math.floor(c.x / cs)},${Math.floor(c.z / cs)}`;
      let bucket = this.staticCircleGrid.get(key);
      if (!bucket) {
        bucket = [];
        this.staticCircleGrid.set(key, bucket);
      }
      bucket.push(c);
    }

    for (let i = 0; i < fences.length; i++) {
      const f = fences[i];
      const cx0 = Math.floor(Math.min(f.ax, f.bx) / cs);
      const cx1 = Math.floor(Math.max(f.ax, f.bx) / cs);
      const cz0 = Math.floor(Math.min(f.az, f.bz) / cs);
      const cz1 = Math.floor(Math.max(f.az, f.bz) / cs);
      for (let gx = cx0; gx <= cx1; gx++) {
        for (let gz = cz0; gz <= cz1; gz++) {
          const key = `${gx},${gz}`;
          let bucket = this.staticFenceGrid.get(key);
          if (!bucket) {
            bucket = [];
            this.staticFenceGrid.set(key, bucket);
          }
          bucket.push(f);
        }
      }
    }
  }

  public setAltitudeRange(baseAlt: number, summitAlt: number) {
    this.baseAltitudeMeters = baseAlt;
    this.summitAltitudeMeters = summitAlt;
  }

  /**
   * Ajusta la física de deslizamiento y estela de nieve según el parte real de la estación.
   */
  public setSnowCondition(condition: string) {
    if (condition === 'powder') {
      this.snowFrictionMultiplier = 1.15;
      this.powderSprayMultiplier = 1.65;
    } else if (condition === 'hard_packed') {
      this.snowFrictionMultiplier = 0.78;
      this.powderSprayMultiplier = 0.75;
    } else if (condition === 'spring' || condition === 'wet') {
      this.snowFrictionMultiplier = 1.35;
      this.powderSprayMultiplier = 0.85;
    } else {
      this.snowFrictionMultiplier = 1.0;
      this.powderSprayMultiplier = 1.0;
    }
  }

  public setRideableLifts(lifts: RideableLift[]) {
    this.ridingLift?.lift.endRide?.();
    this.avatar.exitLiftPose();
    this.rideableLifts = lifts;
    this.nearbyLift = null;
    this.ridingLift = null;
  }

  private getStandardLiftSpeedMs(liftType: string): number {
    switch (liftType) {
      case 'magic_carpet':
        return 1.8; // ~6.5 km/h (cinta transportadora)
      case 'rope_tow':
        return 2.5; // ~9 km/h (telecuerda)
      case 'drag_lift':
      case 't-bar':
      case 'platter':
        return 4.2; // ~15 km/h (telesquí / arrastre)
      case 'gondola':
      case 'cable_car':
        return 7.0; // ~25 km/h (telecabina)
      case 'chair_lift':
      default:
        return 5.5; // ~20 km/h (telesilla desembragable estándar)
    }
  }

  /** Embarca al jugador en el remonte cercano si está dentro del radio de embarque. */
  public boardNearbyLift(): boolean {
    if (this.ridingLift || !this.nearbyLift) return false;
    const dist = this.nearbyLift.startPos.distanceTo(this.nearbyLift.endPos);
    const speedMs = this.nearbyLift.speedMs || this.getStandardLiftSpeedMs(this.nearbyLift.liftType);
    const durationSec = Math.max(8, dist / speedMs);
    const carrierIndex = this.nearbyLift.beginRide ? this.nearbyLift.beginRide() : -1;
    this.ridingLift = {
      lift: this.nearbyLift,
      progress: carrierIndex >= 0 ? 0.02 : 0,
      durationSec,
      speedMs,
      carrierIndex,
    };
    this.velocity.set(0, 0, 0);
    this.input = { left: false, right: false, tuck: false, brake: false };
    return true;
  }

  /** Adelanta el viaje en remonte y suelta al jugador directamente en la estación superior. */
  public skipLiftRide() {
    if (!this.ridingLift) return;
    const { lift } = this.ridingLift;
    lift.endRide?.();
    this.ridingLift = null;
    this.avatar.exitLiftPose();

    // Aparecer justo en el desembarque superior mirando cuesta abajo hacia la base
    const exitHeading = Math.atan2(lift.startPos.x - lift.endPos.x, lift.startPos.z - lift.endPos.z);
    const exitY = this.terrain.getMeshElevationAt(lift.endPos.x, lift.endPos.z) + this.pisteSurfaceOffset;
    this.spawnAt(lift.endPos.x, exitY, lift.endPos.z, exitHeading, 3.0);
  }

  public setSpawnPoints(
    baseX: number,
    baseZ: number,
    baseHeading: number,
    summitX: number,
    summitZ: number,
    summitHeading: number
  ) {
    this.baseSpawnPoint.set(baseX, this.terrain.getElevationAt(baseX, baseZ), baseZ);
    this.baseHeading = baseHeading;
    this.summitSpawnPoint.set(summitX, this.terrain.getElevationAt(summitX, summitZ), summitZ);
    this.summitHeading = summitHeading;
  }

  public setInput(key: keyof SkierInputState, active: boolean) {
    if (this.ridingLift || this.isCrashed) {
      this.input = { left: false, right: false, tuck: false, brake: false };
      return;
    }
    this.input[key] = active;
  }

  /** Recupera al esquiador tras una caída (manual o al agotarse el temporizador) con breve inmunidad. */
  public recoverFromCrash() {
    if (!this.isCrashed) return;
    this.isCrashed = false;
    this.crashElapsed = 0;
    this.recoveryGraceSec = 1.6;
    this.offPisteEdgeStress = 0;
    this.avatar.exitCrashPose();
    this.avatar.group.visible = this.cameraMode !== 'first_person';

    const surfaceY = this.terrain.getMeshElevationAt(this.position.x, this.position.z) + this.pisteSurfaceOffset;
    this.position.y = surfaceY;
    this.isGrounded = true;
    this.wasGrounded = true;
    this.airTimeSec = 0;
    this.airSpinAngle = 0;
    const forward = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    this.velocity.copy(forward).multiplyScalar(2.4);
  }

  /** Dispara el estado de caída (Crash & Recovery): suelta esquís si va rápido y reproduce sonido de impacto. */
  private triggerCrash(reason: string, tumbleDir = 1) {
    if (this.isCrashed || this.ridingLift || this.recoveryGraceSec > 0) return;
    this.isCrashed = true;
    this.crashElapsed = 0;
    this.crashReason = reason;
    this.crashTumbleDir = tumbleDir >= 0 ? 1 : -1;
    this.cameraShake = 1.0;
    this.offPisteEdgeStress = 0;
    this.input = { left: false, right: false, tuck: false, brake: false };

    const horiz = Math.hypot(this.velocity.x, this.velocity.z);
    if (horiz > 14) {
      const s = 14 / horiz;
      this.velocity.x *= s;
      this.velocity.z *= s;
    }

    // Estela densa de nieve en polvo 360 grados en el punto de caída
    for (let k = 0; k < 4; k++) {
      const ang = (k / 4) * Math.PI * 2 + Math.random() * 0.6;
      const burstDir = new THREE.Vector3(Math.sin(ang), 0.35, Math.cos(ang));
      this.particles.emit(this.position, burstDir, 1.9 * this.powderSprayMultiplier, 12);
    }
    this.audio.playCrashImpact(Math.min(1.3, 0.7 + horiz / 18));
  }

  public respawnAtBase() {
    const spawnY = this.terrain.getMeshElevationAt(this.baseSpawnPoint.x, this.baseSpawnPoint.z) + this.pisteSurfaceOffset;
    this.spawnAt(this.baseSpawnPoint.x, spawnY, this.baseSpawnPoint.z, this.baseHeading, 0);
  }

  public respawnAtSummit() {
    const spawnY = this.terrain.getMeshElevationAt(this.summitSpawnPoint.x, this.summitSpawnPoint.z) + this.pisteSurfaceOffset;
    this.spawnAt(this.summitSpawnPoint.x, spawnY, this.summitSpawnPoint.z, this.summitHeading, 5.0);
  }

  public teleportTo(x: number, z: number, heading = this.heading) {
    this.ridingLift?.lift.endRide?.();
    this.ridingLift = null;
    this.avatar.exitLiftPose();
    const y = this.terrain.getElevationAt(x, z) + this.pisteSurfaceOffset;
    this.spawnAt(x, y, z, heading, 0);
  }

  public cycleCameraMode(): SkierCameraMode {
    const order: SkierCameraMode[] = ['third_person', 'first_person', 'cinematic'];
    const idx = order.indexOf(this.cameraMode);
    this.cameraMode = order[(idx + 1) % order.length];
    this.avatar.group.visible = this.cameraMode !== 'first_person';
    return this.cameraMode;
  }

  public getCameraMode(): SkierCameraMode {
    return this.cameraMode;
  }

  public setRiderMode(mode: RiderMode, stance: SnowboardStance = this.snowboardStance) {
    this.riderMode = mode;
    this.snowboardStance = stance;
    this.avatar.setRiderMode(mode, stance);
  }

  public getRiderMode(): RiderMode {
    return this.riderMode;
  }

  public getSnowboardStance(): SnowboardStance {
    return this.snowboardStance;
  }

  public getPoseSnapshot() {
    return {
      roll: this.currentRoll,
      crouch: this.currentCrouch,
      skidAngle: this.currentSkid,
      isGrounded: this.isGrounded,
      ridingLiftName: this.ridingLift ? this.ridingLift.lift.name : '',
    };
  }

  private spawnAt(x: number, y: number, z: number, heading: number, initialSpeed: number) {
    this.avatar.exitLiftPose();
    this.avatar.exitCrashPose();
    this.isCrashed = false;
    this.crashElapsed = 0;
    this.cameraShake = 0;
    this.recoveryGraceSec = 0.8;
    this.offPisteEdgeStress = 0;
    this.position.set(x, y, z);
    this.heading = heading;
    const forward = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    this.velocity.copy(forward).multiplyScalar(initialSpeed);
    this.currentRoll = 0;
    this.currentCrouch = 0;
    this.currentSkid = 0;
    this.cameraRoll = 0;
    this.isGrounded = true;
    this.wasGrounded = true;
    this.airTimeSec = 0;
    this.airSpinAngle = 0;
    this.lastSessionPos.copy(this.position);
    this.lastSessionAltMeters = null;
    this.currentRunDropMeters = 0;
    this.runCountedForDescent = false;

    this.avatar.group.position.copy(this.position);
    this.avatar.group.rotation.set(0, this.heading, 0);
    this.avatar.group.visible = this.cameraMode !== 'first_person';

    // Inicializar cámara justo detrás del esquiador
    this.cameraPos.copy(this.position).addScaledVector(forward, -11).add(new THREE.Vector3(0, 4.5, 0));
    this.cameraLookAt.copy(this.position).addScaledVector(forward, 7);
  }

  private bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyC') {
        this.cycleCameraMode();
        return;
      }
      if (this.ridingLift) {
        if (e.code === 'Space') {
          this.skipLiftRide();
        }
        return; // Bloquear giro, impulso, frenada y respawn mientras se sube en cualquier remonte
      }
      if (this.isCrashed) {
        if ((e.code === 'Space' || e.code === 'Enter') && this.crashElapsed >= 0.45) {
          this.recoverFromCrash();
        } else if (e.code === 'KeyR') {
          this.respawnAtBase();
        }
        return;
      }
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.input.left = true;
      if (e.code === 'ArrowRight' || e.code === 'KeyD') this.input.right = true;
      if (e.code === 'ArrowUp' || e.code === 'KeyW') this.input.tuck = true;
      if (e.code === 'ArrowDown' || e.code === 'KeyS' || e.code === 'Space') this.input.brake = true;
      if (e.code === 'KeyJ' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.triggerJump();
      if (e.code === 'KeyE') this.boardNearbyLift();
      if (e.code === 'KeyR') this.respawnAtBase();
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.input.left = false;
      if (e.code === 'ArrowRight' || e.code === 'KeyD') this.input.right = false;
      if (e.code === 'ArrowUp' || e.code === 'KeyW') this.input.tuck = false;
      if (e.code === 'ArrowDown' || e.code === 'KeyS' || e.code === 'Space') this.input.brake = false;
    });
  }

  public triggerJump() {
    if (!this.isGrounded || this.ridingLift || this.isCrashed) return;
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    this.velocity.y = Math.max(this.velocity.y, 0) + 6.4 + Math.min(2.6, horizSpeed * 0.12);
    this.position.y += 0.18;
    this.isGrounded = false;
    this.airSpinAngle = 0;
  }

  /** Resuelve colisiones contra árboles, rocas, tráfico IA y vallas laterales de pista. */
  private resolveCollisions(dynamicColliders: WorldCircleCollider[]) {
    const riderRadius = 0.55;
    const cs = this.colliderCellSize;
    const gcx = Math.floor(this.position.x / cs);
    const gcz = Math.floor(this.position.z / cs);
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);

    const resolveCircleHit = (col: WorldCircleCollider, crashSpeedThreshold: number, reason: string) => {
      const dx = this.position.x - col.x;
      const dz = this.position.z - col.z;
      const minDist = col.radius + riderRadius;
      const dSq = dx * dx + dz * dz;
      if (dSq >= minDist * minDist) return;

      const d = Math.sqrt(dSq) || 0.001;
      const nx = dx / d;
      const nz = dz / d;
      this.position.x = col.x + nx * (minDist + 0.08);
      this.position.z = col.z + nz * (minDist + 0.08);

      const vn = this.velocity.x * nx + this.velocity.z * nz;
      if (vn < 0) {
        const bounce = horizSpeed >= crashSpeedThreshold ? 1.35 : 1.15;
        this.velocity.x -= nx * vn * bounce;
        this.velocity.z -= nz * vn * bounce;
      }

      if (horizSpeed >= crashSpeedThreshold && this.recoveryGraceSec <= 0) {
        const cross = Math.sin(this.heading) * nz - Math.cos(this.heading) * nx;
        this.triggerCrash(reason, cross >= 0 ? 1 : -1);
      } else {
        this.velocity.x *= 0.65;
        this.velocity.z *= 0.65;
      }
    };

    // 1. Obstáculos estáticos en cuadrícula espacial 3x3 (árboles, rocas, pilonas)
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bucket = this.staticCircleGrid.get(`${gcx + ox},${gcz + oz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const c = bucket[i];
          const reason =
            c.kind === 'pylon'
              ? 'Impacto contra pilona de remonte'
              : c.kind === 'rock'
              ? 'Impacto contra roca'
              : 'Impacto contra árbol';
          resolveCircleHit(c, 7.5, reason);
          if (this.isCrashed) return;
        }
      }
    }

    // 2. Vallas / redes de seguridad
    const fenceRad = 0.62;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const fBucket = this.staticFenceGrid.get(`${gcx + ox},${gcz + oz}`);
        if (!fBucket) continue;
        for (let i = 0; i < fBucket.length; i++) {
          const f = fBucket[i];
          const abx = f.bx - f.ax;
          const abz = f.bz - f.az;
          const abLen2 = abx * abx + abz * abz;
          if (abLen2 < 1e-4) continue;
          const t = Math.max(0, Math.min(1, ((this.position.x - f.ax) * abx + (this.position.z - f.az) * abz) / abLen2));
          const px = f.ax + abx * t;
          const pz = f.az + abz * t;
          const dx = this.position.x - px;
          const dz = this.position.z - pz;
          const dSq = dx * dx + dz * dz;
          if (dSq >= fenceRad * fenceRad) continue;

          const d = Math.sqrt(dSq) || 0.001;
          const nx = dx / d;
          const nz = dz / d;
          this.position.x = px + nx * (fenceRad + 0.08);
          this.position.z = pz + nz * (fenceRad + 0.08);
          const vn = this.velocity.x * nx + this.velocity.z * nz;
          if (vn < 0) {
            this.velocity.x -= nx * vn * 1.45;
            this.velocity.z -= nz * vn * 1.45;
          }
          if (horizSpeed >= 10.5 && this.recoveryGraceSec <= 0) {
            this.triggerCrash('Impacto contra valla de seguridad', this.smoothedSteer >= 0 ? 1 : -1);
            return;
          }
          this.velocity.x *= 0.55;
          this.velocity.z *= 0.55;
        }
      }
    }

    // 3. Tráfico IA en pistas (esquiadores IA y máquinas pisanieves)
    for (let i = 0; i < dynamicColliders.length; i++) {
      const c = dynamicColliders[i];
      const thresh = c.kind === 'snowcat' ? 5.0 : 9.0;
      const reason = c.kind === 'snowcat' ? 'Colisión con máquina pisanieves' : 'Colisión en pista';
      resolveCircleHit(c, thresh, reason);
      if (this.isCrashed) return;
    }
  }

  /** Paso principal de física, remontes, colisiones, cámara multi-modo y telemetría por frame. */
  public update(
    dt: number,
    camera: THREE.PerspectiveCamera,
    dynamicColliders: WorldCircleCollider[] = []
  ): SkierTelemetry {
    const clampedDt = Math.min(dt, 0.05);
    this.animTime += clampedDt;
    if (this.recoveryGraceSec > 0) {
      this.recoveryGraceSec = Math.max(0, this.recoveryGraceSec - clampedDt);
    }
    this.cameraShake *= Math.exp(-5.5 * clampedDt);

    // MODO REMONTANDO: el esquiador viaja sentado en la silla o sujeto a la percha hacia la cumbre
    if (this.ridingLift) {
      const { lift, carrierIndex } = this.ridingLift;
      const carrierPose = carrierIndex >= 0 && lift.getCarrierPose ? lift.getCarrierPose(carrierIndex) : null;

      if (carrierPose) {
        this.ridingLift.progress = carrierPose.progress;
      } else {
        this.ridingLift.progress += clampedDt / this.ridingLift.durationSec;
      }

      if (this.ridingLift.progress >= 0.98) {
        this.skipLiftRide();
      } else {
        const pt = new THREE.Vector3();
        if (carrierPose) {
          if (lift.isChair) {
            pt.copy(carrierPose.seatPos);
            this.heading = carrierPose.yaw;
            this.isGrounded = false;
            this.avatar.group.position.copy(pt);
            this.avatar.group.rotation.set(carrierPose.sway, carrierPose.yaw, carrierPose.sway * 0.4, 'YXZ');
            this.avatar.updateLiftPose('chair', this.animTime);
          } else {
            pt.set(
              carrierPose.cablePos.x,
              this.terrain.getElevationAt(carrierPose.cablePos.x, carrierPose.cablePos.z) + this.pisteSurfaceOffset,
              carrierPose.cablePos.z
            );
            this.heading = carrierPose.yaw;
            this.isGrounded = true;

            const eps = 1.2;
            const gx = (this.terrain.getElevationAt(pt.x + eps, pt.z) - this.terrain.getElevationAt(pt.x - eps, pt.z)) / (2 * eps);
            const gz = (this.terrain.getElevationAt(pt.x, pt.z + eps) - this.terrain.getElevationAt(pt.x, pt.z - eps)) / (2 * eps);
            const nrm = new THREE.Vector3(-gx, 1, -gz).normalize();
            const fwd = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
            const sFwd = fwd.projectOnPlane(nrm).normalize();
            const sRight = new THREE.Vector3().crossVectors(nrm, sFwd).normalize();
            const rotMat = new THREE.Matrix4().makeBasis(sRight, nrm, sFwd);
            this.avatar.group.position.copy(pt);
            this.avatar.group.quaternion.setFromRotationMatrix(rotMat);
            this.avatar.updateLiftPose('drag', this.animTime);
          }
        } else {
          const curvePt = lift.uphillCurve.getPointAt(this.ridingLift.progress);
          const tangent = lift.uphillCurve.getTangentAt(this.ridingLift.progress);
          pt.copy(curvePt);
          pt.y =
            this.terrain.getElevationAt(pt.x, pt.z) +
            (lift.liftType === 'magic_carpet' ? 0.35 : this.pisteSurfaceOffset);
          this.heading = Math.atan2(tangent.x, tangent.z);
          this.isGrounded = true;
          this.avatar.group.position.copy(pt);
          this.avatar.group.rotation.set(0, this.heading, 0);
          this.avatar.updateLiftPose('carpet', this.animTime);
        }

        this.position.copy(pt);
        this.particles.update(clampedDt);
        this.audio.update(4, 0, false);

        const forward = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
        const rightVec = new THREE.Vector3(forward.z, 0, -forward.x);
        let desiredCam: THREE.Vector3;
        let desiredLook: THREE.Vector3;

        if (this.cameraMode === 'first_person') {
          const eyeY = lift.isChair ? 0.72 : 1.62;
          desiredCam = pt.clone().add(new THREE.Vector3(0, eyeY, 0)).addScaledVector(forward, 0.2);
          desiredLook = desiredCam.clone().addScaledVector(forward, 14).add(new THREE.Vector3(0, -1.8, 0));
          this.cameraPos.copy(desiredCam);
          this.cameraLookAt.lerp(desiredLook, 1 - Math.exp(-12 * clampedDt));
        } else if (this.cameraMode === 'cinematic') {
          desiredCam = pt.clone().addScaledVector(forward, -6.5).addScaledVector(rightVec, 3.8).add(new THREE.Vector3(0, 1.8, 0));
          desiredLook = pt.clone().add(new THREE.Vector3(0, lift.isChair ? 0.3 : 1.0, 0));
          this.cameraPos.lerp(desiredCam, 1 - Math.exp(-6 * clampedDt));
          this.cameraLookAt.lerp(desiredLook, 1 - Math.exp(-8 * clampedDt));
        } else {
          desiredCam = pt.clone().addScaledVector(forward, -8.5).addScaledVector(rightVec, 1.8).add(new THREE.Vector3(0, 2.8, 0));
          desiredLook = pt.clone().addScaledVector(forward, 5).add(new THREE.Vector3(0, lift.isChair ? 0.2 : 1.0, 0));
          this.cameraPos.lerp(desiredCam, 1 - Math.exp(-6 * clampedDt));
          this.cameraLookAt.lerp(desiredLook, 1 - Math.exp(-8 * clampedDt));
        }

        camera.position.copy(this.cameraPos);
        camera.lookAt(this.cameraLookAt);

        const verticalRange = Math.max(1, this.terrain.verticalDropMeters || 420);
        const normElev = Math.max(0, Math.min(1, (this.position.y - 14) / verticalRange));
        const altitudeMeters = Math.round(
          this.baseAltitudeMeters + normElev * (this.summitAltitudeMeters - this.baseAltitudeMeters)
        );
        this.lastSessionPos.copy(this.position);
        this.lastSessionAltMeters = null;
        this.currentRunDropMeters = 0;
        this.runCountedForDescent = false;
        return {
          speedKmh: Math.round(this.ridingLift.speedMs * 3.6),
          altitudeMeters,
          slopePercent: 0,
          cameraMode: this.cameraMode,
          riderMode: this.riderMode,
          skidIntensity: 0,
          steerInput: 0,
          nearbyLiftName: null,
          ridingLiftName: `${lift.name} (${Math.round(this.ridingLift.progress * 100)}%)`,
          isDragLift: lift.isDrag,
          jumpCompleted: null,
          crashed: null,
          sessionDistanceKm: Number((this.sessionDistanceMeters / 1000).toFixed(2)),
          sessionDropMeters: Math.round(this.sessionDropMeters),
          sessionMaxSpeedKmh: Math.round(this.sessionMaxSpeedKmh),
          sessionRuns: this.sessionRuns,
        };
      }
    }

    // MODO CAÍDA (crashed): deslizamiento por inercia, polvo denso, sacudida de cámara y recuperación
    if (this.isCrashed) {
      this.crashElapsed += clampedDt;
      const eps = 1.2;
      const gx =
        (this.terrain.getElevationAt(this.position.x + eps, this.position.z) -
          this.terrain.getElevationAt(this.position.x - eps, this.position.z)) /
        (2 * eps);
      const gz =
        (this.terrain.getElevationAt(this.position.x, this.position.z + eps) -
          this.terrain.getElevationAt(this.position.x, this.position.z - eps)) /
        (2 * eps);
      const normal = new THREE.Vector3(-gx, 1, -gz).normalize();

      // Deslizamiento desacelerado sobre la pendiente
      this.velocity.x += -gx * 5.2 * clampedDt;
      this.velocity.z += -gz * 5.2 * clampedDt;
      const tumbleDrag = Math.exp(-2.15 * clampedDt);
      this.velocity.x *= tumbleDrag;
      this.velocity.z *= tumbleDrag;

      this.position.x += this.velocity.x * clampedDt;
      this.position.z += this.velocity.z * clampedDt;

      const boundX = this.terrain.width * 0.47;
      const boundZ = this.terrain.depth * 0.47;
      this.position.x = Math.max(-boundX, Math.min(boundX, this.position.x));
      this.position.z = Math.max(-boundZ, Math.min(boundZ, this.position.z));
      this.position.y = this.terrain.getMeshElevationAt(this.position.x, this.position.z) + 0.02;
      this.isGrounded = true;

      const slideSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      if (slideSpeed > 1.4 && Math.random() < 0.7) {
        const upDir = new THREE.Vector3((Math.random() - 0.5) * 0.8, 0.5, (Math.random() - 0.5) * 0.8);
        this.particles.emit(this.position, upDir, 1.4, 3);
      }
      this.particles.update(clampedDt);
      this.audio.update(slideSpeed, 0.9, true);

      const forward = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
      const slopeForward = forward.clone().projectOnPlane(normal).normalize();
      const slopeRight = new THREE.Vector3().crossVectors(normal, slopeForward).normalize();
      const rotMatrix = new THREE.Matrix4().makeBasis(slopeRight, normal, slopeForward);
      this.avatar.group.position.copy(this.position);
      this.avatar.group.quaternion.setFromRotationMatrix(rotMatrix);
      this.avatar.group.visible = this.cameraMode !== 'first_person';
      this.avatar.updateCrashPose(this.crashElapsed, this.crashTumbleDir);

      // Cámara con sacudida sutil que decae rápidamente
      const camDesired = this.position.clone()
        .addScaledVector(forward, -8.5)
        .addScaledVector(slopeRight, 2.2)
        .add(new THREE.Vector3(0, 3.4, 0));
      const camGroundY = this.terrain.getElevationAt(camDesired.x, camDesired.z);
      if (camDesired.y < camGroundY + 1.8) camDesired.y = camGroundY + 1.8;
      this.cameraPos.lerp(camDesired, 1 - Math.exp(-6 * clampedDt));
      this.cameraLookAt.lerp(this.position.clone().add(new THREE.Vector3(0, 0.6, 0)), 1 - Math.exp(-8 * clampedDt));

      camera.position.copy(this.cameraPos);
      if (this.cameraShake > 0.01) {
        camera.position.x += Math.sin(this.animTime * 47) * 0.22 * this.cameraShake;
        camera.position.y += Math.cos(this.animTime * 53) * 0.16 * this.cameraShake;
      }
      camera.lookAt(this.cameraLookAt);

      const stepDist = this.position.distanceTo(this.lastSessionPos);
      if (stepDist > 0.02 && stepDist < 30) {
        this.sessionDistanceMeters += stepDist;
      }
      this.lastSessionPos.copy(this.position);

      const verticalRange = Math.max(1, this.terrain.verticalDropMeters || 420);
      const normElev = Math.max(0, Math.min(1, (this.position.y - 14) / verticalRange));
      const altitudeMeters = Math.round(this.baseAltitudeMeters + normElev * (this.summitAltitudeMeters - this.baseAltitudeMeters));
      this.lastSessionAltMeters = altitudeMeters;

      const remainingSec = Math.max(0, Number((this.crashDuration - this.crashElapsed).toFixed(1)));
      const crashTelemetry: SkierTelemetry = {
        speedKmh: Math.round(slideSpeed * 3.6),
        altitudeMeters,
        slopePercent: Math.round(Math.hypot(gx, gz) * 100),
        cameraMode: this.cameraMode,
        riderMode: this.riderMode,
        skidIntensity: 1,
        steerInput: 0,
        nearbyLiftName: null,
        ridingLiftName: null,
        jumpCompleted: null,
        crashed: { reason: this.crashReason, remainingSec },
        sessionDistanceKm: Number((this.sessionDistanceMeters / 1000).toFixed(2)),
        sessionDropMeters: Math.round(this.sessionDropMeters),
        sessionMaxSpeedKmh: Math.round(this.sessionMaxSpeedKmh),
        sessionRuns: this.sessionRuns,
      };

      if (this.crashElapsed >= this.crashDuration) {
        this.recoverFromCrash();
        crashTelemetry.crashed = null;
      }
      return crashTelemetry;
    }

    // Detectar si está cerca de la base de algún remonte (radio 28m)
    this.nearbyLift = null;
    let bestDistSq = 28 * 28;
    for (let i = 0; i < this.rideableLifts.length; i++) {
      const l = this.rideableLifts[i];
      const dx = this.position.x - l.startPos.x;
      const dz = this.position.z - l.startPos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        this.nearbyLift = l;
      }
    }

    // 1. Calcular pendiente del terreno mediante diferencias finitas
    const eps = 1.2;
    const hRight = this.terrain.getElevationAt(this.position.x + eps, this.position.z);
    const hLeft = this.terrain.getElevationAt(this.position.x - eps, this.position.z);
    const hFwd = this.terrain.getElevationAt(this.position.x, this.position.z + eps);
    const hBack = this.terrain.getElevationAt(this.position.x, this.position.z - eps);

    const gradX = (hRight - hLeft) / (2 * eps);
    const gradZ = (hFwd - hBack) / (2 * eps);

    // Normal de la superficie y vector caída de pendiente (fall line)
    const normal = new THREE.Vector3(-gradX, 1, -gradZ).normalize();

    // 2. Dirección de giro fluida (carving steering con inercia suave)
    const rawSteer = (this.input.left ? 1 : 0) - (this.input.right ? 1 : 0);
    this.smoothedSteer = THREE.MathUtils.lerp(this.smoothedSteer, rawSteer, 1 - Math.exp(-6.5 * clampedDt));
    const steerInput = this.smoothedSteer;
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const turnRate = (1.65 + Math.min(1.0, horizSpeed / 18) * 0.45) * (this.input.brake ? 1.25 : 1.0);
    this.heading += steerInput * turnRate * clampedDt;

    // Duración del giro sostenido en la misma dirección:
    // - Giros cortos (slalom rápido): `sustainedTurnSec` se mantiene bajo -> conserva inercia y acelera en la línea de caída.
    // - Giros anchos/sostenidos: `sustainedTurnSec` crece -> mayor rozamiento de canto y reducción de velocidad.
    const steerSign = Math.abs(rawSteer) > 0.1 ? Math.sign(rawSteer) : 0;
    if (steerSign !== 0 && steerSign === this.lastSteerSign && horizSpeed > 2.5) {
      this.sustainedTurnSec = Math.min(2.5, this.sustainedTurnSec + clampedDt);
    } else {
      this.sustainedTurnSec = Math.max(0, this.sustainedTurnSec - clampedDt * 3.5);
    }
    if (steerSign !== 0) {
      this.lastSteerSign = steerSign;
    }

    const forward = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    const right = new THREE.Vector3(forward.z, 0, -forward.x);

    // 3. Física de gravedad, agarre de cantos y resistencia aerodinámica
    if (this.isGrounded) {
      const gravity = 7.2;
      const slopeAccelX = -gradX * gravity;
      const slopeAccelZ = -gradZ * gravity;

      this.velocity.x += slopeAccelX * clampedDt;
      this.velocity.z += slopeAccelZ * clampedDt;

      // Descomponer velocidad en componente longitudinal (deslizamiento) y lateral (derrape)
      const vForward = this.velocity.x * forward.x + this.velocity.z * forward.z;
      const vRight = this.velocity.x * right.x + this.velocity.z * right.z;

      // Agarre lateral de cantos sin generar energía artificial extra
      const baseGrip = this.riderMode === 'snowboard' ? 6.2 : 7.5;
      const edgeGrip = this.input.brake ? 2.6 : baseGrip;
      const retainedRight = vRight * Math.exp(-edgeGrip * clampedDt);
      const wideTurnFactor = Math.max(0, Math.min(1, (this.sustainedTurnSec - 0.35) / 1.1));
      const redirectRatio = this.input.brake ? 0.04 : THREE.MathUtils.lerp(0.22, 0.04, wideTurnFactor);
      const totalIncomingSpeed = Math.hypot(vForward, vRight);
      const rawRedirected = vForward + Math.abs(vRight - retainedRight) * redirectRatio;
      const redirectedForward =
        vForward >= 0 ? Math.min(totalIncomingSpeed, rawRedirected) : rawRedirected;

      // Fricción de nieve + rozamiento de canto en giros anchos + resistencia aerodinámica
      const baseSnowDrag = (this.input.brake ? 2.4 : this.input.tuck ? 0.022 : 0.042) * this.snowFrictionMultiplier;
      const carveDrag = Math.abs(steerInput) * (0.008 + wideTurnFactor * 0.11);
      const aeroDrag = (this.input.tuck ? 0.0032 : 0.0052) * horizSpeed;
      const totalFriction = baseSnowDrag + carveDrag + aeroDrag;

      const finalForward = redirectedForward * Math.exp(-totalFriction * clampedDt);
      this.velocity.x = forward.x * finalForward + right.x * retainedRight;
      this.velocity.z = forward.z * finalForward + right.z * retainedRight;

      // Empuje suave inicial si está parado en llano y pulsa avanzar (W/Up)
      if (this.input.tuck && horizSpeed < 6) {
        this.velocity.x += forward.x * 4.5 * clampedDt;
        this.velocity.z += forward.z * 4.5 * clampedDt;
      }
    } else {
      // En el aire: gravedad vertical y mínima resistencia
      this.velocity.y -= 16.0 * clampedDt;
      this.velocity.x *= Math.exp(-0.02 * clampedDt);
      this.velocity.z *= Math.exp(-0.02 * clampedDt);
    }

    // Limitar velocidad máxima realista (~95 km/h = 26.4 m/s)
    const maxSpeed = this.input.tuck ? 26.5 : 22.0;
    const newHorizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (newHorizSpeed > maxSpeed) {
      const scale = maxSpeed / newHorizSpeed;
      this.velocity.x *= scale;
      this.velocity.z *= scale;
    }

    // 4. Integrar posición y colisión con el terreno
    this.position.x += this.velocity.x * clampedDt;
    this.position.z += this.velocity.z * clampedDt;
    this.position.y += this.velocity.y * clampedDt;

    // Mantener dentro de los límites dinámicos de la estación completa
    const boundX = this.terrain.width * 0.47;
    const boundZ = this.terrain.depth * 0.47;
    if (Math.abs(this.position.x) > boundX) {
      this.position.x = Math.sign(this.position.x) * boundX;
      this.velocity.x *= -0.3;
    }
    if (Math.abs(this.position.z) > boundZ) {
      this.position.z = Math.sign(this.position.z) * boundZ;
      this.velocity.z *= -0.3;
    }

    const onGroomedPiste = this.pistes ? this.pistes.getPisteAt(this.position.x, this.position.z) !== null : true;
    const targetOffset = onGroomedPiste ? this.pisteSurfaceOffset : this.powderSurfaceOffset;
    this.currentSurfaceOffset = THREE.MathUtils.lerp(this.currentSurfaceOffset, targetOffset, 1 - Math.exp(-10 * clampedDt));

    const surfaceY = this.terrain.getMeshElevationAt(this.position.x, this.position.z) + this.currentSurfaceOffset;
    this.preLandVy = this.velocity.y;
    if (this.position.y <= surfaceY + 0.12) {
      this.position.y = surfaceY;
      this.velocity.y = (this.velocity.x * gradX + this.velocity.z * gradZ);
      this.isGrounded = true;
    } else {
      this.isGrounded = false;
    }

    // Colisiones con obstáculos estáticos, vallas y tráfico IA
    this.resolveCollisions(dynamicColliders);

    // Pérdida de canto en fuera de pista (Catch an Edge) por giro/frenazo extremo a alta velocidad
    if (!this.isCrashed && this.isGrounded && !onGroomedPiste && this.recoveryGraceSec <= 0) {
      const hardEdgeMove = newHorizSpeed > 12.0 && Math.abs(steerInput) > 0.60 && (this.input.brake || newHorizSpeed > 18.5);
      if (hardEdgeMove) {
        this.offPisteEdgeStress += clampedDt * (this.input.brake ? 6.5 : 2.8);
        if (this.offPisteEdgeStress >= 1.0) {
          this.triggerCrash('Pérdida de canto en fuera de pista', steerInput >= 0 ? 1 : -1);
        }
      } else {
        this.offPisteEdgeStress = Math.max(0, this.offPisteEdgeStress - clampedDt * 2.5);
      }
    } else {
      this.offPisteEdgeStress = Math.max(0, this.offPisteEdgeStress - clampedDt * 2.5);
    }

    // Detección de saltos, trucos en el aire y aterrizajes desequilibrados
    let jumpCompleted: { airTimeSec: number; distanceMeters: number } | null = null;
    if (this.wasGrounded && !this.isGrounded) {
      this.airTimeSec = 0;
      this.airSpinAngle = 0;
      this.jumpStartPos.copy(this.position);
    } else if (!this.isGrounded) {
      this.airTimeSec += clampedDt;
      this.airSpinAngle += steerInput * 6.2 * clampedDt;
    } else if (!this.wasGrounded && this.isGrounded) {
      const spinMisalign = Math.abs(Math.sin(this.airSpinAngle));
      const badLanding =
        (this.airTimeSec >= 0.32 && spinMisalign > 0.72) ||
        (this.airTimeSec >= 1.15 && this.preLandVy < -14.5);

      if (badLanding && !this.isCrashed && this.recoveryGraceSec <= 0) {
        this.triggerCrash('Aterrizaje desequilibrado', this.airSpinAngle >= 0 ? 1 : -1);
      } else {
        if (this.airTimeSec >= 0.25) {
          this.landingImpact = Math.min(1, this.airTimeSec * 0.9);
          const burstDir = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
          this.particles.emit(this.position, burstDir, 1.35 * this.powderSprayMultiplier, 12);
        }
        if (this.airTimeSec >= 0.45) {
          const dist = Math.hypot(this.position.x - this.jumpStartPos.x, this.position.z - this.jumpStartPos.z);
          if (dist >= 3) {
            jumpCompleted = {
              airTimeSec: Number(this.airTimeSec.toFixed(1)),
              distanceMeters: Math.round(dist),
            };
          }
        }
      }
      this.airTimeSec = 0;
      this.airSpinAngle = 0;
    }
    this.wasGrounded = this.isGrounded;
    this.landingImpact *= Math.exp(-7.5 * clampedDt);
    if (this.isGrounded) {
      this.airSpinAngle = THREE.MathUtils.lerp(this.airSpinAngle, 0, 1 - Math.exp(-12 * clampedDt));
    }

    // 5. Animar avatar (orientación a la pendiente, canteo, huevo, contra-rotación y hockey stop)
    const targetRoll = -steerInput * Math.min(0.35, newHorizSpeed * 0.035);
    const targetCrouch = this.input.tuck ? 1.0 : this.input.brake ? 0.35 : 0.1;
    const targetSkid = this.input.brake ? (steerInput !== 0 ? steerInput * 0.95 : 0.85) : 0;

    const poseLerp = 1 - Math.exp(-10 * clampedDt);
    this.currentRoll = THREE.MathUtils.lerp(this.currentRoll, targetRoll, poseLerp);
    this.currentCrouch = THREE.MathUtils.lerp(this.currentCrouch, targetCrouch, poseLerp);
    this.currentSkid = THREE.MathUtils.lerp(this.currentSkid, targetSkid, poseLerp);

    const prevAvatarY = this.avatar.group.position.y;
    this.avatar.group.position.x = this.position.x;
    this.avatar.group.position.z = this.position.z;
    if (this.isGrounded && Math.abs(this.position.y - prevAvatarY) < 1.5) {
      this.avatar.group.position.y = THREE.MathUtils.lerp(
        prevAvatarY,
        this.position.y,
        1 - Math.exp(-20 * clampedDt)
      );
    } else {
      this.avatar.group.position.y = this.position.y;
    }

    // Alinear el avatar suavemente con el vector forward y la normal del terreno
    const slopeForward = forward.clone().projectOnPlane(normal).normalize();
    const slopeRight = new THREE.Vector3().crossVectors(normal, slopeForward).normalize();
    const rotMatrix = new THREE.Matrix4().makeBasis(slopeRight, normal, slopeForward);
    const targetQuat = new THREE.Quaternion().setFromRotationMatrix(rotMatrix);
    this.avatar.group.quaternion.slerp(targetQuat, 1 - Math.exp(-9.5 * clampedDt));
    this.avatar.updatePose({
      roll: this.currentRoll,
      crouch: this.currentCrouch,
      skidAngle: this.currentSkid + this.airSpinAngle,
      steerInput,
      speedMs: newHorizSpeed,
      isGrounded: this.isGrounded,
      landingImpact: this.landingImpact,
      isPushing: this.input.tuck && newHorizSpeed < 6.5 && this.isGrounded,
      timeSec: this.animTime,
    });

    // 6. Partículas de nieve en polvo al carvear o frenar (intensificadas en nieve polvo y snowboard)
    const carveIntensity = Math.min(1, (Math.abs(steerInput) * 0.65 + (this.input.brake ? 1.0 : 0)) * (newHorizSpeed / 12));
    const boardSprayFactor = this.riderMode === 'snowboard' ? 1.25 : 1.0;
    if (this.isGrounded && newHorizSpeed > 2.5 && carveIntensity > 0.15) {
      const sprayDir = right.clone().multiplyScalar(steerInput >= 0 ? 1 : -1);
      const emitCount = Math.min(10, Math.ceil(carveIntensity * 5 * this.powderSprayMultiplier * boardSprayFactor));
      this.particles.emit(this.position, sprayDir, carveIntensity * this.powderSprayMultiplier * boardSprayFactor, emitCount);
    }
    this.particles.update(clampedDt);

    // 7. Audio procedural
    this.audio.update(newHorizSpeed, carveIntensity, this.isGrounded);

    // 8. Cámara dinámica multi-modo (3ª Persona / 1ª Persona Casco / Cinematográfica)
    const velDir = newHorizSpeed > 1.5
      ? new THREE.Vector3(this.velocity.x, 0, this.velocity.z).normalize()
      : forward;
    const camDir = forward.clone().lerp(velDir, 0.5).normalize();

    const camSmooth = 1 - Math.exp(-7.5 * clampedDt);
    let desiredCamPos: THREE.Vector3;
    let desiredLookAt: THREE.Vector3;
    let targetFov = 45 + (newHorizSpeed / 26) * 14;

    if (this.cameraMode === 'first_person') {
      desiredCamPos = this.position.clone().add(new THREE.Vector3(0, 1.62, 0)).addScaledVector(camDir, 0.25);
      desiredLookAt = desiredCamPos.clone().addScaledVector(slopeForward, 14.0).add(new THREE.Vector3(0, -0.35, 0));
      targetFov = 68 + (newHorizSpeed / 26) * 12;
      this.cameraPos.copy(desiredCamPos);
      this.cameraLookAt.lerp(desiredLookAt, 1 - Math.exp(-16 * clampedDt));
    } else if (this.cameraMode === 'cinematic') {
      const camDistance = 7.4 + (newHorizSpeed / 25) * 2.2;
      desiredCamPos = this.position.clone()
        .addScaledVector(camDir, -camDistance)
        .addScaledVector(right, 3.6)
        .add(new THREE.Vector3(0, 2.0, 0));
      const camGroundY = this.terrain.getElevationAt(desiredCamPos.x, desiredCamPos.z);
      if (desiredCamPos.y < camGroundY + 1.4) {
        desiredCamPos.y = camGroundY + 1.4;
      }
      desiredLookAt = this.position.clone()
        .addScaledVector(camDir, 4.5)
        .add(new THREE.Vector3(0, 1.15, 0));
      this.cameraPos.lerp(desiredCamPos, camSmooth);
      this.cameraLookAt.lerp(desiredLookAt, 1 - Math.exp(-10 * clampedDt));
    } else {
      const camDistance = 9.5 + (newHorizSpeed / 25) * 3.5;
      const camHeight = 3.8 + (newHorizSpeed / 25) * 0.8;
      desiredCamPos = this.position.clone()
        .addScaledVector(camDir, -camDistance)
        .add(new THREE.Vector3(0, camHeight, 0));

      const camGroundY = this.terrain.getElevationAt(desiredCamPos.x, desiredCamPos.z);
      if (desiredCamPos.y < camGroundY + 2.0) {
        desiredCamPos.y = camGroundY + 2.0;
      }
      const lookHeight = newHorizSpeed < 2.0 ? 2.4 : 1.3;
      desiredLookAt = this.position.clone()
        .addScaledVector(camDir, 7.0)
        .add(new THREE.Vector3(0, lookHeight, 0));
      this.cameraPos.lerp(desiredCamPos, camSmooth);
      this.cameraLookAt.lerp(desiredLookAt, 1 - Math.exp(-10 * clampedDt));
    }

    camera.position.copy(this.cameraPos);
    camera.lookAt(this.cameraLookAt);

    // Inclinación sutil (roll) de cámara al carvear y FOV dinámico con la velocidad
    const rollScale = this.cameraMode === 'first_person' ? 0.32 : 0.22;
    this.cameraRoll = THREE.MathUtils.lerp(this.cameraRoll, this.currentRoll * rollScale, camSmooth);
    camera.rotateZ(this.cameraRoll);

    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, camSmooth);
      camera.updateProjectionMatrix();
    }

    // Calcular altitud real en metros (escala 1:1 respecto al terreno)
    const verticalRange = Math.max(1, this.terrain.verticalDropMeters || 420);
    const normElev = Math.max(0, Math.min(1, (this.position.y - 14) / verticalRange));
    const altitudeMeters = Math.round(this.baseAltitudeMeters + normElev * (this.summitAltitudeMeters - this.baseAltitudeMeters));

    // Acumular métricas de sesión en vivo (distancia, desnivel bajado, vel. máx y bajadas)
    const speedKmh = Math.round(newHorizSpeed * 3.6);
    const stepDist = this.position.distanceTo(this.lastSessionPos);
    if (stepDist > 0.05 && stepDist < 40) {
      this.sessionDistanceMeters += stepDist;
    }
    this.lastSessionPos.copy(this.position);

    if (speedKmh > this.sessionMaxSpeedKmh) {
      this.sessionMaxSpeedKmh = speedKmh;
    }

    if (this.lastSessionAltMeters !== null) {
      const altDelta = this.lastSessionAltMeters - altitudeMeters;
      if (altDelta > 0 && altDelta < 25) {
        this.sessionDropMeters += altDelta;
        this.currentRunDropMeters += altDelta;
        if (!this.runCountedForDescent && this.currentRunDropMeters >= 35) {
          this.sessionRuns += 1;
          this.runCountedForDescent = true;
        }
      }
    }
    this.lastSessionAltMeters = altitudeMeters;

    const slopePercent = Math.round(Math.hypot(gradX, gradZ) * 100);

    return {
      speedKmh,
      altitudeMeters,
      slopePercent,
      cameraMode: this.cameraMode,
      riderMode: this.riderMode,
      skidIntensity: carveIntensity,
      steerInput,
      nearbyLiftName: this.nearbyLift ? this.nearbyLift.name : null,
      ridingLiftName: null,
      jumpCompleted,
      crashed: this.isCrashed ? { reason: this.crashReason, remainingSec: this.crashDuration } : null,
      sessionDistanceKm: Number((this.sessionDistanceMeters / 1000).toFixed(2)),
      sessionDropMeters: Math.round(this.sessionDropMeters),
      sessionMaxSpeedKmh: Math.round(this.sessionMaxSpeedKmh),
      sessionRuns: this.sessionRuns,
    };
  }
}
