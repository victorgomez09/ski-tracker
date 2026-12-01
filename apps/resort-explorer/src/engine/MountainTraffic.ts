import * as THREE from 'three';
import { ProceduralTerrain } from './ProceduralTerrain.js';
import { GeoProjection } from './GeoProjection.js';
import { OSMSkiPiste } from './ResortDataService.js';
import { SkierAvatar } from './SkierAvatar.js';
import { SnowParticles } from './SnowParticles.js';
import type { ProceduralLifts } from './ProceduralLifts.js';

export interface DynamicTrafficCollider {
  x: number;
  z: number;
  radius: number;
  kind: 'skier_ai' | 'snowcat';
}

/** Esquiador/snowboarder IA que recorre una pista con carving y suavizado exponencial. */
interface AISkierAgent {
  avatar: SkierAvatar;
  curve: THREE.CatmullRomCurve3;
  progress: number;
  speed: number;
  carvePhase: number;
  carveFreq: number;
  carveWidth: number;
  hasInit: boolean;
  smoothedPos: THREE.Vector3;
  smoothedQuat: THREE.Quaternion;
}

/** Rider IA sentado en un telesilla o arrastrado por un telesquí. */
interface AILiftRider {
  avatar: SkierAvatar;
  liftIdx: number;
  carrierIdx: number;
  seatOffsetX: number;
  isDrag: boolean;
}

/** Máquina pisanieves que patrulla pistas largas y refresca la nieve pisada (`groomArea`). */
interface SnowcatAgent {
  mesh: THREE.Group;
  beacon: THREE.Mesh;
  curve: THREE.CatmullRomCurve3;
  progress: number;
  direction: 1 | -1;
}

/**
 * Tráfico vivo en la montaña:
 * - Hasta 48 riders IA articulados (esquiadores y snowboarders) descendiendo por pistas reales
 *   con movimiento suavizado, giros de carving, flexión de rodillas, contra-rotación y estelas de nieve.
 * - Hasta 24 riders IA subiendo en los telesillas y telesquís (incluyendo asientos contiguos al jugador).
 * - 2-3 Máquinas pisanieves patrullando las pistas principales con faros, rotativo ámbar y estela de fresado.
 */
export class MountainTraffic {
  public group: THREE.Group = new THREE.Group();
  private terrain: ProceduralTerrain;
  private lifts?: ProceduralLifts;
  private aiSkiers: AISkierAgent[] = [];
  private aiLiftRiders: AILiftRider[] = [];
  private snowcats: SnowcatAgent[] = [];
  private particles: SnowParticles;
  private elapsed = 0;

  private readonly tmpSeatPos = new THREE.Vector3();
  private readonly tmpTargetPos = new THREE.Vector3();
  private readonly tmpTargetQuat = new THREE.Quaternion();
  private readonly tmpTargetEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(
    terrain: ProceduralTerrain,
    projection: GeoProjection,
    pistes: OSMSkiPiste[],
    lifts?: ProceduralLifts
  ) {
    this.terrain = terrain;
    this.lifts = lifts;
    this.particles = new SnowParticles();
    this.group.add(this.particles.points);
    this.buildTraffic(terrain, projection, pistes);
  }

  public rebuild(
    terrain: ProceduralTerrain,
    projection: GeoProjection,
    pistes: OSMSkiPiste[],
    lifts?: ProceduralLifts
  ) {
    this.terrain = terrain;
    if (lifts !== undefined) {
      this.lifts = lifts;
    }
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    this.aiSkiers = [];
    this.aiLiftRiders = [];
    this.snowcats = [];
    this.group.add(this.particles.points);
    this.buildTraffic(terrain, projection, pistes);
  }

  private buildTraffic(terrain: ProceduralTerrain, projection: GeoProjection, pistes: OSMSkiPiste[]) {
    const validCurves: THREE.CatmullRomCurve3[] = [];
    const fallbackPolygonCurves: THREE.CatmullRomCurve3[] = [];

    pistes.forEach((piste) => {
      const coords = piste.geometry_geojson?.coordinates;
      if (!coords || coords.length < 3) return;
      const pts: THREE.Vector3[] = coords.map((pt) => {
        const [x, z] = projection.project(pt[0], pt[1]);
        const y = terrain.getMeshElevationAt(x, z) + 0.04;
        return new THREE.Vector3(x, y, z);
      });

      const isClosedPolygon = pts[0].distanceTo(pts[pts.length - 1]) < 6.0;
      if (isClosedPolygon) {
        let highest = pts[0];
        let lowest = pts[0];
        for (const p of pts) {
          if (p.y > highest.y) highest = p;
          if (p.y < lowest.y) lowest = p;
        }
        if (highest.distanceTo(lowest) > 35) {
          const mid = highest.clone().lerp(lowest, 0.5);
          mid.y = terrain.getMeshElevationAt(mid.x, mid.z) + 0.04;
          fallbackPolygonCurves.push(new THREE.CatmullRomCurve3([highest.clone(), mid, lowest.clone()]));
        }
        return;
      }

      if (pts[0].y < pts[pts.length - 1].y) {
        pts.reverse();
      }
      validCurves.push(new THREE.CatmullRomCurve3(pts));
    });

    const curvesToUse = validCurves.length > 0 ? validCurves : fallbackPolygonCurves;
    const jacketColors = [0x0284c7, 0xf59e0b, 0x10b981, 0x8b5cf6, 0xec4899, 0xef4444, 0x06b6d4, 0xe11d48];

    if (curvesToUse.length > 0) {
      // 1. Riders IA articulados en pistas (hasta 36 riders, sombras en los 12 principales para mantener 60 FPS)
      const skierCount = Math.min(36, Math.max(14, curvesToUse.length * 2));

      for (let i = 0; i < skierCount; i++) {
        const curve = curvesToUse[(i * 3) % curvesToUse.length];
        const color = jacketColors[i % jacketColors.length];
        const avatar = new SkierAvatar(color);
        if (i % 3 === 1) {
          avatar.setRiderMode('snowboard', i % 2 === 0 ? 'regular' : 'goofy');
        }
        if (i < 12) {
          avatar.group.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) obj.castShadow = true;
          });
        }
        this.group.add(avatar.group);

        this.aiSkiers.push({
          avatar,
          curve,
          progress: Math.random(),
          speed: 0.013 + Math.random() * 0.018,
          carvePhase: Math.random() * Math.PI * 2,
          carveFreq: 1.6 + Math.random() * 1.0,
          carveWidth: 2.6 + Math.random() * 2.8,
          hasInit: false,
          smoothedPos: new THREE.Vector3(),
          smoothedQuat: new THREE.Quaternion(),
        });
      }

      // 2. Máquinas pisanieves en las pistas más largas
      const sortedCurves = [...curvesToUse].sort((a, b) => b.getLength() - a.getLength());
      const catCount = Math.min(3, sortedCurves.length);
      for (let c = 0; c < catCount; c++) {
        const { mesh, beacon } = this.createSnowcatMesh();
        this.group.add(mesh);
        this.snowcats.push({
          mesh,
          beacon,
          curve: sortedCurves[c],
          progress: c * 0.32 + 0.08,
          direction: c % 2 === 0 ? 1 : -1,
        });
      }
    }

    // 3. Riders IA subiendo en telesillas y telesquís (sin castShadow para no penalizar FPS)
    if (this.lifts) {
      const liftCount = this.lifts.getAnimatedLiftCount();
      let liftRiderSeq = 0;
      const maxLiftRiders = 42;

      for (let lIdx = 0; lIdx < liftCount && liftRiderSeq < maxLiftRiders; lIdx++) {
        const info = this.lifts.getLiftCarrierInfo(lIdx);
        if (!info || info.halfCount <= 0) continue;

        const slotsPerLift = Math.min(info.isDrag ? 3 : 6, info.halfCount);
        for (let s = 0; s < slotsPerLift && liftRiderSeq < maxLiftRiders; s++) {
          const carrierIdx = Math.floor((s / slotsPerLift) * info.halfCount);
          const seatOffsetX = info.isDrag ? 0 : s % 2 === 0 ? -0.52 : 0.52;

          const color = jacketColors[(liftRiderSeq + 2) % jacketColors.length];
          const avatar = new SkierAvatar(color);
          if (liftRiderSeq % 4 === 1) {
            avatar.setRiderMode('snowboard', liftRiderSeq % 2 === 0 ? 'regular' : 'goofy');
          }
          this.group.add(avatar.group);

          this.aiLiftRiders.push({
            avatar,
            liftIdx: lIdx,
            carrierIdx,
            seatOffsetX,
            isDrag: info.isDrag,
          });
          liftRiderSeq++;
        }
      }
    }
  }

  private createSnowcatMesh(): { mesh: THREE.Group; beacon: THREE.Mesh } {
    const cat = new THREE.Group();
    const redMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45, metalness: 0.2 });
    const trackMat = new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.9 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, metalness: 0.8, roughness: 0.15 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.85, roughness: 0.3 });

    [-1.35, 1.35].forEach((ox) => {
      const track = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.75, 4.2), trackMat);
      track.position.set(ox, 0.38, 0);
      cat.add(track);
    });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.6, 3.8), redMat);
    chassis.position.set(0, 0.8, 0);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.35, 2.0), redMat);
    cabin.position.set(0, 1.75, 0.4);
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.85, 2.06), glassMat);
    windshield.position.set(0, 1.82, 0.4);

    const blade = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.9, 0.25), steelMat);
    blade.position.set(0, 0.5, 2.35);
    const tiller = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.45, 0.8), redMat);
    tiller.position.set(0, 0.32, -2.35);

    const lightMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
    [-0.7, 0.7].forEach((lx) => {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.16, 0.1), lightMat);
      lamp.position.set(lx, 2.3, 1.42);
      cat.add(lamp);
    });

    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.22, 8), beaconMat);
    beacon.position.set(0, 2.55, 0.4);

    cat.add(chassis, cabin, windshield, blade, tiller, beacon);
    return { mesh: cat, beacon };
  }

  public getDynamicColliders(out: DynamicTrafficCollider[] = []): DynamicTrafficCollider[] {
    out.length = 0;
    if (!this.group.visible) return out;
    for (let i = 0; i < this.aiSkiers.length; i++) {
      const p = this.aiSkiers[i].avatar.group.position;
      out.push({ x: p.x, z: p.z, radius: 0.85, kind: 'skier_ai' });
    }
    for (let i = 0; i < this.snowcats.length; i++) {
      const p = this.snowcats[i].mesh.position;
      out.push({ x: p.x, z: p.z, radius: 2.35, kind: 'snowcat' });
    }
    return out;
  }

  public update(dt: number) {
    const clampedDt = Math.min(dt, 0.05);
    this.elapsed += clampedDt;

    const up = new THREE.Vector3(0, 1, 0);
    const posLerp = 1 - Math.exp(-12 * clampedDt);
    const rotSlerp = 1 - Math.exp(-8.5 * clampedDt);

    // 1. Animar riders IA con slalom suavizado y estela de nieve
    this.aiSkiers.forEach((agent, idx) => {
      const prevProgress = agent.progress;
      agent.progress = (agent.progress + agent.speed * clampedDt) % 1.0;
      if (agent.progress < prevProgress) {
        agent.hasInit = false;
      }

      const pt = agent.curve.getPointAt(agent.progress);
      const tangent = agent.curve.getTangentAt(agent.progress);
      const flatForward = new THREE.Vector3(tangent.x, 0, tangent.z).normalize();
      const right = new THREE.Vector3(-flatForward.z, 0, flatForward.x).normalize();

      const phase = this.elapsed * agent.carveFreq + agent.carvePhase;
      const carveOffset = Math.sin(phase) * agent.carveWidth;
      const carveSlope = Math.cos(phase);

      this.tmpTargetPos.copy(pt).addScaledVector(right, carveOffset);
      this.tmpTargetPos.y = this.terrain.getMeshElevationAt(this.tmpTargetPos.x, this.tmpTargetPos.z) + 0.02;

      const steer = carveSlope * 0.85;
      const yaw = Math.atan2(flatForward.x, flatForward.z) + carveSlope * 0.36;
      const slopePitch = -Math.asin(Math.max(-0.6, Math.min(0.6, tangent.y)));
      this.tmpTargetEuler.set(slopePitch, yaw, 0, 'YXZ');
      this.tmpTargetQuat.setFromEuler(this.tmpTargetEuler);

      if (!agent.hasInit) {
        agent.smoothedPos.copy(this.tmpTargetPos);
        agent.smoothedQuat.copy(this.tmpTargetQuat);
        agent.hasInit = true;
      } else {
        agent.smoothedPos.lerp(this.tmpTargetPos, posLerp);
        agent.smoothedQuat.slerp(this.tmpTargetQuat, rotSlerp);
      }

      agent.avatar.group.position.copy(agent.smoothedPos);
      agent.avatar.group.quaternion.copy(agent.smoothedQuat);

      const roll = -carveSlope * 0.42;
      agent.avatar.updatePose({
        roll,
        crouch: 0.22 + Math.abs(carveSlope) * 0.25,
        skidAngle: carveSlope * 0.12,
        steerInput: steer,
        speedMs: 14,
        isGrounded: true,
        landingImpact: 0,
        isPushing: false,
        timeSec: this.elapsed + idx * 0.37,
      });

      if (Math.abs(carveSlope) > 0.72 && Math.random() < 0.32) {
        const sprayDir = right.clone().multiplyScalar(carveSlope > 0 ? -1 : 1);
        this.particles.emit(agent.smoothedPos, sprayDir, 0.55, 1);
      }
    });

    // 2. Animar riders IA en telesillas y telesquís (suben junto al jugador)
    if (this.lifts) {
      for (let i = 0; i < this.aiLiftRiders.length; i++) {
        const rider = this.aiLiftRiders[i];
        const info = this.lifts.getLiftCarrierInfo(rider.liftIdx);
        if (!info) continue;

        // Si el jugador va en un telesquí en esa percha, ocultar IA en esa percha para no solaparse
        if (rider.isDrag && info.activeRiderCarrier === rider.carrierIdx) {
          rider.avatar.group.visible = false;
          continue;
        }
        rider.avatar.group.visible = true;

        const pose = this.lifts.getCarrierWorldPose(rider.liftIdx, rider.carrierIdx, this.tmpSeatPos);
        if (!pose) continue;

        if (!pose.isDrag && rider.seatOffsetX !== 0) {
          this.tmpSeatPos.x += Math.cos(pose.yaw) * rider.seatOffsetX;
          this.tmpSeatPos.z -= Math.sin(pose.yaw) * rider.seatOffsetX;
        }

        rider.avatar.group.position.copy(this.tmpSeatPos);
        rider.avatar.group.rotation.set(pose.sway, pose.yaw, pose.sway * 0.4, 'YXZ');
        rider.avatar.updateLiftPose(pose.isDrag ? 'drag' : 'chair', this.elapsed + i * 0.8);
      }
    }

    // 3. Animar pisanieves ida y vuelta con estela de fresado
    const blinkOn = Math.sin(this.elapsed * 10) > 0;
    this.snowcats.forEach((cat) => {
      cat.progress += cat.direction * 0.004 * clampedDt;
      if (cat.progress >= 0.96) {
        cat.progress = 0.96;
        cat.direction = -1;
      } else if (cat.progress <= 0.04) {
        cat.progress = 0.04;
        cat.direction = 1;
      }

      const pt = cat.curve.getPointAt(cat.progress);
      pt.y = this.terrain.getMeshElevationAt(pt.x, pt.z) + 0.02;
      const tangent = cat.curve.getTangentAt(cat.progress).multiplyScalar(cat.direction);
      cat.mesh.position.copy(pt);
      const pitch = -Math.asin(Math.max(-0.5, Math.min(0.5, tangent.y)));
      cat.mesh.rotation.set(pitch, Math.atan2(tangent.x, tangent.z), 0, 'YXZ');
      cat.beacon.visible = blinkOn;
      this.terrain.groomArea(pt.x, pt.z, 4.2);

      if (Math.random() < 0.4) {
        const rearPos = pt.clone().addScaledVector(tangent, -2.4);
        this.particles.emit(rearPos, up, 0.35, 1);
      }
    });

    this.particles.update(clampedDt);
  }
}
