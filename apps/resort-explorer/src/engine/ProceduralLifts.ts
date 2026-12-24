import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ProceduralTerrain } from './ProceduralTerrain.js';
import { GeoProjection } from './GeoProjection.js';
import { OSMSkiLift } from './ResortDataService.js';
import { bakeColoredGeometry } from './AlpineSnowMaterial.js';
import { loadModelGeometry } from './LowPolyModel.js';

export interface CarrierWorldPose {
  cablePos: THREE.Vector3;
  seatPos: THREE.Vector3;
  yaw: number;
  sway: number;
  progress: number;
  isDrag: boolean;
}

export interface RideableLift {
  id: string;
  name: string;
  liftType: string;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  uphillCurve: THREE.CatmullRomCurve3;
  isChair: boolean;
  isDrag: boolean;
  speedMs: number;
  beginRide?: () => number;
  endRide?: () => void;
  getCarrierPose?: (carrierIndex: number) => CarrierWorldPose | null;
}

interface AnimatedLiftEntry {
  id: string;
  upCurve: THREE.CatmullRomCurve3;
  downCurve: THREE.CatmullRomCurve3;
  yaw: number;
  offset: number;
  count: number;
  speed: number;
  phaseOffset: number;
  isDrag: boolean;
  activeRiderCarrier: number;
}

export interface LiftPylonCollider {
  x: number;
  z: number;
  radius: number;
  kind: 'pylon';
}

const LIFT_COLORS = [0xe05d2c, 0x2563eb, 0x16a34a, 0x3b82f6, 0xd97706];

/**
 * Generador de remontes mecánicos (Geometría Combinada + InstancedMesh):
 * - Estaciones terminales al principio y al final de cada remonte (pórtico/hangar nevado, polea de 2.6 m,
 *   plataforma enterrada y caseta de operador lateral en 1 solo draw call).
 * - Todas las pilonas intermedias en 1 solo InstancedMesh.
 * - Sillas (telesillas) y perchas (telesquís) en InstancedMesh separados con sincronización real de embarque.
 * - Todos los cables con catenaria parabólica y giros en polea combinados en 1 sola malla.
 */
export class ProceduralLifts {
  public group: THREE.Group = new THREE.Group();
  private animatedLifts: AnimatedLiftEntry[] = [];
  private pylonInst: THREE.InstancedMesh | null = null;
  private chairInst: THREE.InstancedMesh | null = null;
  private platterInst: THREE.InstancedMesh | null = null;
  private liftModels: { pylon: THREE.BufferGeometry; chair: THREE.BufferGeometry } | null = null;
  private rideableLifts: RideableLift[] = [];
  private pylonColliders: LiftPylonCollider[] = [];
  private nightWindowMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    emissive: 0xffb347,
    emissiveIntensity: 0,
    roughness: 0.2,
  });
  private elapsed = 0;

  private readonly dummy = new THREE.Object3D();
  private readonly liftPos = new THREE.Vector3();
  private readonly seatOffsetVec = new THREE.Vector3();
  private readonly swayEuler = new THREE.Euler();

  constructor(terrain: ProceduralTerrain, projection: GeoProjection, lifts: OSMSkiLift[], includeBolaAntennas = true) {
    this.buildLiftsFromOSM(terrain, projection, lifts, includeBolaAntennas);
    this.loadLiftModels();
  }

  private loadLiftModels() {
    const towerUrl = new URL('../assets/lifts/chairlift-tower.glb', import.meta.url).href;
    const chairUrl = new URL('../assets/lifts/chairlift-chair.glb', import.meta.url).href;
    const white = new THREE.Color(0xffffff);
    Promise.all([
      loadModelGeometry(towerUrl),
      loadModelGeometry(chairUrl, (material) => material.name === 'red' ? white : material.color),
    ]).then(([pylon, chair]) => {
      pylon.scale(2.6 / 1.6, 13.5 / 8, 1);
      chair.translate(0, -2.7, 0);
      this.liftModels = { pylon, chair };
      if (this.pylonInst) this.replaceGeometry(this.pylonInst, pylon);
      if (this.chairInst) this.replaceGeometry(this.chairInst, chair);
    }).catch((error: unknown) => {
      console.error('No se pudieron cargar los modelos de remonte; se mantienen los modelos procedurales.', error);
    });
  }

  private replaceGeometry(mesh: THREE.InstancedMesh, geometry: THREE.BufferGeometry) {
    mesh.geometry.dispose();
    mesh.geometry = geometry.clone();
    mesh.boundingBox = null;
    mesh.boundingSphere = null;
  }

  /** Devuelve la lista de remontes montables por el jugador con sus curvas y callbacks de pose. */
  public getRideableLifts(): RideableLift[] {
    return this.rideableLifts;
  }

  /** Devuelve el número total de remontes animados en la estación. */
  public getAnimatedLiftCount(): number {
    return this.animatedLifts.length;
  }

  /** Devuelve metadatos de los vehículos de subida de un remonte (para ubicar riders IA). */
  public getLiftCarrierInfo(liftIdx: number): { isDrag: boolean; halfCount: number; activeRiderCarrier: number; name: string } | null {
    const lift = this.animatedLifts[liftIdx];
    if (!lift) return null;
    const rideable = this.rideableLifts[liftIdx];
    return {
      isDrag: lift.isDrag,
      halfCount: Math.floor(lift.count / 2),
      activeRiderCarrier: lift.activeRiderCarrier,
      name: rideable?.name || `Remonte ${liftIdx + 1}`,
    };
  }

  /** Calcula la posición de asiento, orientación y balanceo de un vehículo (silla/percha) concreto. */
  public getCarrierWorldPose(
    liftIdx: number,
    carrierIdx: number,
    outSeatPos: THREE.Vector3
  ): { yaw: number; sway: number; progress: number; isDrag: boolean } | null {
    const lift = this.animatedLifts[liftIdx];
    if (!lift || carrierIdx < 0 || carrierIdx >= lift.count) return null;
    const pose = this.computeCarrierPose(lift, carrierIdx);
    outSeatPos.copy(pose.seatPos);
    return {
      yaw: pose.yaw,
      sway: pose.sway,
      progress: pose.progress,
      isDrag: pose.isDrag,
    };
  }

  /** Devuelve los colisionadores circulares de las pilonas de todos los remontes. */
  public getPylonColliders(): LiftPylonCollider[] {
    return this.pylonColliders;
  }

  /** Enciende o apaga las ventanas iluminadas de las casetas de embarque en modo noche. */
  public setNightMode(enabled: boolean) {
    this.nightWindowMat.emissiveIntensity = enabled ? 1.75 : 0;
  }

  /** Limpia los remontes actuales y los reconstruye a partir de los trazados OSM de una estación. */
  public rebuild(terrain: ProceduralTerrain, projection: GeoProjection, lifts: OSMSkiLift[], includeBolaAntennas = false) {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
      child.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        if (m.material) {
          if (Array.isArray(m.material)) {
            m.material.forEach((mat) => {
              if (mat !== this.nightWindowMat) mat.dispose();
            });
          } else if (m.material !== this.nightWindowMat) {
            m.material.dispose();
          }
        }
      });
    }
    this.animatedLifts = [];
    this.pylonInst = null;
    this.chairInst = null;
    this.platterInst = null;
    this.rideableLifts = [];
    this.pylonColliders = [];

    this.buildLiftsFromOSM(terrain, projection, lifts, includeBolaAntennas);
  }

  private getCarrierU(lift: AnimatedLiftEntry, c: number): number {
    const half = lift.count / 2;
    const isUp = c < half;
    const idx = isUp ? c : c - half;
    const raw = (idx / half) + this.elapsed * lift.speed + lift.phaseOffset;
    return ((raw % 1.0) + 1.0) % 1.0;
  }

  private beginCarrierRide(lift: AnimatedLiftEntry): number {
    const half = lift.count / 2;
    let bestC = 0;
    let bestDiff = Infinity;
    const targetU = 0.02;

    for (let c = 0; c < half; c++) {
      const u = this.getCarrierU(lift, c);
      let diff = targetU - u;
      if (diff > 0.5) diff -= 1.0;
      if (diff < -0.5) diff += 1.0;
      if (Math.abs(diff) < Math.abs(bestDiff)) {
        bestDiff = diff;
        bestC = c;
      }
    }

    lift.phaseOffset += bestDiff;
    lift.activeRiderCarrier = bestC;
    return bestC;
  }

  private computeCarrierPose(lift: AnimatedLiftEntry, c: number): CarrierWorldPose {
    const half = lift.count / 2;
    const isUp = c < half;
    const u = this.getCarrierU(lift, c);
    const cablePos = (isUp ? lift.upCurve : lift.downCurve).getPointAt(u, new THREE.Vector3());
    const sway = Math.sin(this.elapsed * 1.4 + c * 1.1) * (lift.isDrag ? 0.02 : 0.035);
    const yaw = isUp ? lift.yaw : lift.yaw + Math.PI;

    this.swayEuler.set(sway, yaw, sway * 0.4, 'YXZ');
    this.seatOffsetVec.set(0, lift.isDrag ? -6.8 : -2.11, lift.isDrag ? 0 : 0.04).applyEuler(this.swayEuler);
    const seatPos = cablePos.clone().add(this.seatOffsetVec);

    return {
      cablePos,
      seatPos,
      yaw,
      sway,
      progress: u,
      isDrag: lift.isDrag,
    };
  }

  /** Avanza la posición de todas las sillas/perchas instanciadas y gira las poleas motrices. */
  public update(deltaTime: number) {
    this.elapsed += deltaTime;

    let chairsDirty = false;
    let plattersDirty = false;

    for (let l = 0; l < this.animatedLifts.length; l++) {
      const lift = this.animatedLifts[l];
      const targetInst = lift.isDrag ? this.platterInst : this.chairInst;
      if (!targetInst) continue;

      const half = lift.count / 2;
      for (let c = 0; c < lift.count; c++) {
        const isUp = c < half;
        const u = this.getCarrierU(lift, c);
        (isUp ? lift.upCurve : lift.downCurve).getPointAt(u, this.liftPos);

        // Si el jugador está subiendo en esta percha concreta, ocultar la percha de instancia (usa la suya en la mano)
        if (lift.isDrag && lift.activeRiderCarrier === c) {
          this.dummy.position.copy(this.liftPos);
          this.dummy.scale.set(0.001, 0.001, 0.001);
          this.dummy.updateMatrix();
          targetInst.setMatrixAt(lift.offset + c, this.dummy.matrix);
        } else {
          const sway = Math.sin(this.elapsed * 1.4 + c * 1.1) * (lift.isDrag ? 0.02 : 0.035);
          this.dummy.position.copy(this.liftPos);
          this.dummy.rotation.set(sway, isUp ? lift.yaw : lift.yaw + Math.PI, sway * 0.4, 'YXZ');
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          targetInst.setMatrixAt(lift.offset + c, this.dummy.matrix);
        }
      }

      if (lift.isDrag) plattersDirty = true;
      else chairsDirty = true;
    }

    if (chairsDirty && this.chairInst) this.chairInst.instanceMatrix.needsUpdate = true;
    if (plattersDirty && this.platterInst) this.platterInst.instanceMatrix.needsUpdate = true;
  }

  private buildLiftsFromOSM(
    terrain: ProceduralTerrain,
    projection: GeoProjection,
    lifts: OSMSkiLift[],
    includeBolaAntennas: boolean
  ) {
    const pylonMatrices: THREE.Matrix4[] = [];
    const cableGeos: THREE.BufferGeometry[] = [];
    const stationGeos: THREE.BufferGeometry[] = [];
    const hutWinGeos: THREE.BufferGeometry[] = [];
    const auxGeos: THREE.BufferGeometry[] = [];
    const chairColorPerLift: Array<{ offset: number; count: number; color: number }> = [];
    const platterColorPerLift: Array<{ offset: number; count: number; color: number }> = [];
    let totalChairs = 0;
    let totalPlatters = 0;

    let bolaSummitPos: THREE.Vector3 | null = null;

    lifts.forEach((lift, liftIdx) => {
      if (!lift.geometry_geojson || !Array.isArray(lift.geometry_geojson.coordinates)) return;
      const coords = lift.geometry_geojson.coordinates;
      if (coords.length < 2) return;

      const firstPt = coords[0];
      const lastPt = coords[coords.length - 1];

      const [sx, sz] = projection.project(firstPt[0], firstPt[1]);
      const [ex, ez] = projection.project(lastPt[0], lastPt[1]);

      const sy = terrain.getElevationAt(sx, sz);
      const ey = terrain.getElevationAt(ex, ez);

      const startPos = sy <= ey ? new THREE.Vector3(sx, sy, sz) : new THREE.Vector3(ex, ey, ez);
      const endPos = sy <= ey ? new THREE.Vector3(ex, ey, ez) : new THREE.Vector3(sx, sy, sz);

      if (/bola\s*del\s*mundo/i.test(lift.name || '')) {
        bolaSummitPos = endPos.clone();
      }

      const horizDelta = new THREE.Vector3(endPos.x - startPos.x, 0, endPos.z - startPos.z);
      const totalDistance = horizDelta.length();
      if (totalDistance < 25) return;

      // Cintas transportadoras de debutantes (Magic Carpet)
      if (lift.lift_type === 'magic_carpet') {
        this.appendMagicCarpetGeometry(startPos, endPos, terrain, totalDistance, auxGeos);
        this.rideableLifts.push({
          id: lift.id,
          name: lift.name || 'Cinta',
          liftType: lift.lift_type,
          startPos: startPos.clone(),
          endPos: endPos.clone(),
          uphillCurve: new THREE.CatmullRomCurve3([
            startPos.clone().add(new THREE.Vector3(0, 0.4, 0)),
            endPos.clone().add(new THREE.Vector3(0, 0.4, 0)),
          ]),
          isChair: false,
          isDrag: false,
          speedMs: 1.8,
        });
        return;
      }

      // Telecuerda básico (< 65 m)
      if (lift.lift_type === 'rope_tow' || totalDistance < 65) {
        this.appendRopeTowGeometry(startPos, endPos, terrain, auxGeos);
        this.rideableLifts.push({
          id: lift.id,
          name: lift.name || 'Telecuerda',
          liftType: lift.lift_type,
          startPos: startPos.clone(),
          endPos: endPos.clone(),
          uphillCurve: new THREE.CatmullRomCurve3([
            startPos.clone().add(new THREE.Vector3(0, 0.06, 0)),
            endPos.clone().add(new THREE.Vector3(0, 0.06, 0)),
          ]),
          isChair: false,
          isDrag: false,
          speedMs: 2.5,
        });
        return;
      }

      const isChair = lift.lift_type === 'chair_lift' || lift.lift_type === 'gondola' || lift.lift_type === 'cable_car';
      const isGondola = lift.lift_type === 'gondola' || lift.lift_type === 'cable_car';
      const isDrag = !isChair;

      const dir = horizDelta.clone().normalize();
      const right = new THREE.Vector3(-dir.z, 0, dir.x);
      const yaw = Math.atan2(dir.x, dir.z);

      const cableHalfSep = 2.6;
      const terminalCableY = isDrag ? 4.4 : 4.8;
      const pylonScaleY = isDrag ? 0.62 : 1.0;
      const pylonCableY = isDrag ? 7.9 : 12.9;

      // 1. Estaciones terminales al principio (base) y al final (cumbre)
      this.appendTerminalStationGeometry(startPos, yaw, isChair, isGondola, true, stationGeos, hutWinGeos);
      this.appendTerminalStationGeometry(endPos, yaw + Math.PI, isChair, isGondola, false, stationGeos, hutWinGeos);

      // 2. Pilonas intermedias (margen de 28 m para despejar las estaciones terminales)
      const bufferDist = totalDistance > 110 ? 28 : totalDistance * 0.22;
      const usableDist = Math.max(10, totalDistance - bufferDist * 2);
      const midPylonCount = Math.max(1, Math.min(16, Math.round(usableDist / 75)));

      const pylonPts: THREE.Vector3[] = [];
      for (let i = 0; i < midPylonCount; i++) {
        const frac = midPylonCount === 1 ? 0.5 : i / (midPylonCount - 1);
        const distAlong = bufferDist + frac * usableDist;
        const t = distAlong / totalDistance;
        const px = THREE.MathUtils.lerp(startPos.x, endPos.x, t);
        const pz = THREE.MathUtils.lerp(startPos.z, endPos.z, t);
        const pVec = new THREE.Vector3(px, terrain.getElevationAt(px, pz), pz);
        pylonPts.push(pVec);

        this.dummy.position.set(pVec.x, pVec.y - 0.6, pVec.z);
        this.dummy.rotation.set(0, yaw, 0);
        this.dummy.scale.set(1, pylonScaleY, 1);
        this.dummy.updateMatrix();
        pylonMatrices.push(this.dummy.matrix.clone());
        this.pylonColliders.push({ x: pVec.x, z: pVec.z, radius: 1.05, kind: 'pylon' });
      }

      // 3. Cables con catenaria parabólica conectando terminales con pilonas
      const nodes: Array<{ pos: THREE.Vector3; cableH: number }> = [
        { pos: startPos, cableH: terminalCableY },
        ...pylonPts.map((p) => ({ pos: p, cableH: pylonCableY })),
        { pos: endPos, cableH: terminalCableY },
      ];

      const upPts: THREE.Vector3[] = [];
      const dnPts: THREE.Vector3[] = [];
      const ridePts: THREE.Vector3[] = [];

      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const dist = a.pos.distanceTo(b.pos);
        const sagMax = Math.min(isDrag ? 1.8 : 4.2, dist * (isDrag ? 0.018 : 0.038));
        for (let s = 0; s < 8; s++) {
          const t = s / 8;
          const sag = 4.0 * t * (1.0 - t) * sagMax;
          const pt = new THREE.Vector3().lerpVectors(a.pos, b.pos, t);
          pt.y += THREE.MathUtils.lerp(a.cableH, b.cableH, t) - sag;
          const upP = pt.clone().addScaledVector(right, cableHalfSep);
          upPts.push(upP);
          dnPts.push(pt.clone().addScaledVector(right, -cableHalfSep));
          ridePts.push(upP.clone().add(new THREE.Vector3(0, isDrag ? -6.8 : -2.11, 0)));
        }
      }
      const endNode = nodes[nodes.length - 1];
      const endCenter = endNode.pos.clone().add(new THREE.Vector3(0, endNode.cableH, 0));
      const endUp = endCenter.clone().addScaledVector(right, cableHalfSep);
      upPts.push(endUp);
      dnPts.push(endCenter.clone().addScaledVector(right, -cableHalfSep));
      ridePts.push(endUp.clone().add(new THREE.Vector3(0, isDrag ? -6.8 : -2.11, 0)));
      dnPts.reverse();

      const upCurve = new THREE.CatmullRomCurve3(upPts);
      const downCurve = new THREE.CatmullRomCurve3(dnPts);
      const tubeSegs = Math.max(60, Math.min(120, Math.round(totalDistance / 8)));
      const tUp = new THREE.TubeGeometry(upCurve, tubeSegs, 0.08, 4, false);
      const tDn = new THREE.TubeGeometry(downCurve, tubeSegs, 0.08, 4, false);
      cableGeos.push(bakeColoredGeometry(tUp, 0x353f4f), bakeColoredGeometry(tDn, 0x353f4f));
      tUp.dispose();
      tDn.dispose();

      // Giro semicircular del cable alrededor de las poleas terminales (radio 2.6 m)
      this.appendBullwheelCableWrap(startPos.clone().add(new THREE.Vector3(0, terminalCableY, 0)), dir, right, cableHalfSep, true, cableGeos);
      this.appendBullwheelCableWrap(endCenter, dir, right, cableHalfSep, false, cableGeos);

      const carrierCount = Math.max(10, Math.min(36, Math.round(totalDistance / 36) * 2));
      const colorHex = LIFT_COLORS[liftIdx % LIFT_COLORS.length];
      const speedMs = isGondola ? 7.0 : isChair ? 5.5 : 4.2;
      const curveLen = Math.max(40, upCurve.getLength());
      const speedProgress = speedMs / curveLen;

      const offset = isDrag ? totalPlatters : totalChairs;
      const entry: AnimatedLiftEntry = {
        id: lift.id,
        upCurve,
        downCurve,
        yaw,
        offset,
        count: carrierCount,
        speed: speedProgress,
        phaseOffset: 0,
        isDrag,
        activeRiderCarrier: -1,
      };
      this.animatedLifts.push(entry);

      if (isDrag) {
        platterColorPerLift.push({ offset, count: carrierCount, color: colorHex });
        totalPlatters += carrierCount;
      } else {
        chairColorPerLift.push({ offset, count: carrierCount, color: colorHex });
        totalChairs += carrierCount;
      }

      this.rideableLifts.push({
        id: lift.id,
        name: lift.name || 'Remonte',
        liftType: lift.lift_type,
        startPos: startPos.clone(),
        endPos: endPos.clone(),
        uphillCurve: new THREE.CatmullRomCurve3(ridePts),
        isChair,
        isDrag,
        speedMs,
        beginRide: () => this.beginCarrierRide(entry),
        endRide: () => {
          entry.activeRiderCarrier = -1;
        },
        getCarrierPose: (carrierIdx: number) => this.computeCarrierPose(entry, carrierIdx),
      });
    });

    // 1. Malla única combinada de TODAS las estaciones terminales
    if (stationGeos.length > 0) {
      const mergedStations = mergeGeometries(stationGeos, false);
      stationGeos.forEach((g) => g.dispose());
      const stationsMesh = new THREE.Mesh(
        mergedStations,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.14 })
      );
      stationsMesh.castShadow = true;
      stationsMesh.receiveShadow = true;
      this.group.add(stationsMesh);
    }

    if (hutWinGeos.length > 0) {
      const mergedWin = mergeGeometries(hutWinGeos, false);
      hutWinGeos.forEach((g) => g.dispose());
      this.group.add(new THREE.Mesh(mergedWin, this.nightWindowMat));
    }

    // 2. InstancedMesh de TODAS las pilonas intermedias
    if (pylonMatrices.length > 0) {
      const pylonGeo = this.liftModels?.pylon.clone() ?? this.createPylonGeometry();
      const pylonInst = new THREE.InstancedMesh(
        pylonGeo,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.2 }),
        pylonMatrices.length
      );
      pylonInst.castShadow = true;
      pylonMatrices.forEach((mat, i) => pylonInst.setMatrixAt(i, mat));
      pylonInst.instanceMatrix.needsUpdate = true;
      this.pylonInst = pylonInst;
      this.group.add(pylonInst);
    }

    // 3. InstancedMesh de TODAS las sillas (telesillas)
    if (totalChairs > 0) {
      const chairGeo = this.liftModels?.chair.clone() ?? this.createChairGeometry();
      const chairInst = new THREE.InstancedMesh(
        chairGeo,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.76, metalness: 0.12 }),
        totalChairs
      );
      chairInst.castShadow = true;

      const tmpColor = new THREE.Color();
      chairColorPerLift.forEach((entry) => {
        tmpColor.setHex(entry.color);
        for (let c = 0; c < entry.count; c++) {
          chairInst.setColorAt(entry.offset + c, tmpColor);
        }
      });
      if (chairInst.instanceColor) chairInst.instanceColor.needsUpdate = true;
      this.chairInst = chairInst;
      this.group.add(chairInst);
    }

    // 4. InstancedMesh de TODAS las perchas (telesquís)
    if (totalPlatters > 0) {
      const platterGeo = this.createPlatterGeometry();
      const platterInst = new THREE.InstancedMesh(
        platterGeo,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.15 }),
        totalPlatters
      );
      platterInst.castShadow = true;

      const tmpColor = new THREE.Color();
      platterColorPerLift.forEach((entry) => {
        tmpColor.setHex(entry.color);
        for (let c = 0; c < entry.count; c++) {
          platterInst.setColorAt(entry.offset + c, tmpColor);
        }
      });
      if (platterInst.instanceColor) platterInst.instanceColor.needsUpdate = true;
      this.platterInst = platterInst;
      this.group.add(platterInst);
    }

    // 5. Malla única combinada de TODOS los cables
    if (cableGeos.length > 0) {
      const mergedCables = mergeGeometries(cableGeos, false);
      cableGeos.forEach((g) => g.dispose());
      const cablesMesh = new THREE.Mesh(
        mergedCables,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.25 })
      );
      this.group.add(cablesMesh);
    }

    // 6. Cintas transportadoras / telecuerdas auxiliares combinados
    if (auxGeos.length > 0) {
      const mergedAux = mergeGeometries(auxGeos, false);
      auxGeos.forEach((g) => g.dispose());
      const auxMesh = new THREE.Mesh(
        mergedAux,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.18 })
      );
      auxMesh.castShadow = true;
      this.group.add(auxMesh);
    }

    // 7. Antenas de la Bola del Mundo
    if (includeBolaAntennas) {
      this.buildBolaAntennas(terrain, bolaSummitPos);
    }
  }

  /**
   * Estación terminal de embarque/desembarque al principio o final del remonte.
   */
  private appendTerminalStationGeometry(
    pos: THREE.Vector3,
    yaw: number,
    isChair: boolean,
    isGondola: boolean,
    isBase: boolean,
    outGeos: THREE.BufferGeometry[],
    outWinGeos: THREE.BufferGeometry[]
  ) {
    const localParts: THREE.BufferGeometry[] = [];

    const pushPart = (geo: THREE.BufferGeometry, bottomHex: number, topHex: number | null, minY: number, maxY: number) => {
      localParts.push(bakeColoredGeometry(geo, bottomHex, topHex, minY, maxY));
      geo.dispose();
    };

    if (isChair) {
      const plinth = new THREE.BoxGeometry(8.2, 4.2, 11.5);
      plinth.translate(0, -1.85, 0);
      pushPart(plinth, 0x5c6675, 0x9aa4b5, -3.9, 0.25);

      const deck = new THREE.BoxGeometry(7.8, 0.25, 11.0);
      deck.translate(0, 0.22, 0);
      pushPart(deck, 0x3b4452, 0x546072, 0.1, 0.35);

      [-3.15, 3.15].forEach((px) => {
        [-2.2, 2.2].forEach((pz) => {
          const col = new THREE.BoxGeometry(0.55, 5.1, 0.65);
          col.translate(px, 2.65, pz);
          pushPart(col, 0x455163, 0x67758a, 0.2, 5.2);
        });
      });

      const wheel = new THREE.CylinderGeometry(2.6, 2.6, 0.34, 18);
      wheel.translate(0, 4.8, 0);
      pushPart(wheel, 0x2e3746, 0x4b586e, 4.6, 5.0);

      const hub = new THREE.CylinderGeometry(0.65, 0.75, 0.9, 10);
      hub.translate(0, 4.9, 0);
      pushPart(hub, 0x3b4759, 0x677488, 4.4, 5.4);

      const canopyW = isGondola ? 7.8 : 7.2;
      const canopyH = isGondola ? 2.2 : 1.75;
      const canopyL = isGondola ? 10.6 : 9.4;
      const canopyY = 5.05 + canopyH * 0.5;

      const body = new THREE.BoxGeometry(canopyW, canopyH, canopyL);
      body.translate(0, canopyY, 0);
      pushPart(body, 0x2d3a4d, 0x4c5d75, 5.0, canopyY + canopyH * 0.5);

      const band = new THREE.BoxGeometry(canopyW + 0.12, canopyH * 0.42, canopyL * 0.78);
      band.translate(0, canopyY - 0.1, 0);
      pushPart(band, 0x1c2533, 0x324156, canopyY - 0.5, canopyY + 0.4);

      const roof = new THREE.BoxGeometry(canopyW + 0.6, 0.65, canopyL + 0.6);
      roof.translate(0, canopyY + canopyH * 0.5 + 0.3, 0);
      pushPart(roof, 0xd8e0ef, 0xfcfdff, canopyY + canopyH * 0.5, canopyY + canopyH * 0.5 + 0.65);

      [-3.65, 3.65].forEach((bx) => {
        const rail = new THREE.BoxGeometry(0.14, 0.95, 6.2);
        rail.translate(bx, 0.78, 0.5);
        pushPart(rail, 0xd95626, 0xe8743b, 0.3, 1.3);
      });
    } else {
      const plinth = new THREE.BoxGeometry(6.8, 3.6, 5.2);
      plinth.translate(0, -1.6, 0);
      pushPart(plinth, 0x5c6675, 0x9aa4b5, -3.4, 0.2);

      const mast = new THREE.CylinderGeometry(0.32, 0.48, 4.8, 8);
      mast.translate(0, 2.5, 0);
      pushPart(mast, 0x455163, 0x68768b, 0.2, 4.9);

      const wheel = new THREE.CylinderGeometry(2.6, 2.6, 0.28, 16);
      wheel.translate(0, 4.4, 0);
      pushPart(wheel, 0x2e3746, 0x4b586e, 4.2, 4.6);

      const hood = new THREE.BoxGeometry(6.0, 0.9, 3.2);
      hood.translate(0, 4.95, 0);
      pushPart(hood, 0x3b424d, 0xf2f5fc, 4.5, 5.4);
    }

    // Caseta de operador lateral
    const hutX = isBase ? -4.9 : 4.9;
    const hutZ = 0.8;
    const hutPlinth = new THREE.BoxGeometry(3.0, 3.6, 3.6);
    hutPlinth.translate(hutX, -1.5, hutZ);
    pushPart(hutPlinth, 0x677488, 0xa2aec0, -3.3, 0.3);

    const hutWall = new THREE.BoxGeometry(2.6, 2.5, 3.2);
    hutWall.translate(hutX, 1.5, hutZ);
    pushPart(hutWall, 0x6b584b, 0x9c8675, 0.25, 2.75);

    const winX = hutX + (isBase ? 1.32 : -1.32);
    const hutWin = new THREE.BoxGeometry(0.12, 1.05, 2.0);
    hutWin.translate(winX, 1.85, hutZ);
    const winCopy = hutWin.clone();
    winCopy.rotateY(yaw);
    winCopy.translate(pos.x, pos.y, pos.z);
    outWinGeos.push(winCopy);
    hutWin.dispose();

    const hutRoof = new THREE.ConeGeometry(2.55, 1.65, 4);
    hutRoof.rotateY(Math.PI * 0.25);
    hutRoof.scale(0.95, 1, 1.15);
    hutRoof.translate(hutX, 3.55, hutZ);
    pushPart(hutRoof, 0x3b424d, 0xf2f5fc, 2.75, 4.35);

    const mergedLocal = mergeGeometries(localParts, false);
    localParts.forEach((g) => g.dispose());

    mergedLocal.rotateY(yaw);
    mergedLocal.translate(pos.x, pos.y, pos.z);
    outGeos.push(mergedLocal);
  }

  private appendBullwheelCableWrap(
    center: THREE.Vector3,
    dir: THREE.Vector3,
    right: THREE.Vector3,
    radius: number,
    isBase: boolean,
    outGeos: THREE.BufferGeometry[]
  ) {
    const pts: THREE.Vector3[] = [];
    const sign = isBase ? -1 : 1;
    const steps = 8;
    for (let i = 0; i <= steps; i++) {
      const ang = (i / steps) * Math.PI;
      const lat = Math.cos(ang) * radius;
      const fwd = Math.sin(ang) * radius * sign;
      pts.push(
        center
          .clone()
          .addScaledVector(right, lat)
          .addScaledVector(dir, fwd)
      );
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const wrap = new THREE.TubeGeometry(curve, 12, 0.08, 4, false);
    outGeos.push(bakeColoredGeometry(wrap, 0x353f4f));
    wrap.dispose();
  }

  private createPylonGeometry(): THREE.BufferGeometry {
    const pylonParts: THREE.BufferGeometry[] = [];
    const pBase = new THREE.BoxGeometry(1.7, 2.2, 1.7);
    pBase.translate(0, 0.7, 0);
    pylonParts.push(bakeColoredGeometry(pBase, 0x677488, 0xd8e0ef, 0, 1.8));
    pBase.dispose();

    const pMast = new THREE.CylinderGeometry(0.26, 0.48, 13.5, 6);
    pMast.translate(0, 7.0, 0);
    pylonParts.push(bakeColoredGeometry(pMast, 0x455163, 0x68768b, 0.5, 13.5));
    pMast.dispose();

    const pCross = new THREE.BoxGeometry(5.6, 0.42, 0.45);
    pCross.translate(0, 13.4, 0);
    pylonParts.push(bakeColoredGeometry(pCross, 0x505d72, 0xe4ebf8, 13.2, 13.6));
    pCross.dispose();

    for (const x of [-2.6, 2.6]) {
      for (const z of [-0.32, 0.32]) {
        const wheel = new THREE.CylinderGeometry(0.22, 0.22, 0.12, 8);
        wheel.rotateZ(Math.PI / 2);
        wheel.translate(x, 13.55, z);
        pylonParts.push(bakeColoredGeometry(wheel, 0x263244));
        wheel.dispose();
      }
    }

    const merged = mergeGeometries(pylonParts, false);
    pylonParts.forEach((g) => g.dispose());
    return merged;
  }

  private createChairGeometry(): THREE.BufferGeometry {
    const chairParts: THREE.BufferGeometry[] = [];
    const cBar = new THREE.BoxGeometry(0.1, 2.2, 0.1);
    cBar.translate(0, -1.1, 0);
    chairParts.push(bakeColoredGeometry(cBar, 0x3b4759));
    cBar.dispose();

    const cSeat = new THREE.BoxGeometry(1.85, 0.18, 0.75);
    cSeat.translate(0, -2.2, 0);
    chairParts.push(bakeColoredGeometry(cSeat, 0xffffff));
    cSeat.dispose();

    const cBack = new THREE.BoxGeometry(1.85, 0.82, 0.14);
    cBack.translate(0, -1.75, -0.32);
    chairParts.push(bakeColoredGeometry(cBack, 0x374151));
    cBack.dispose();

    const safetyBar = new THREE.BoxGeometry(1.9, 0.075, 0.075);
    safetyBar.translate(0, -1.58, 0.34);
    chairParts.push(bakeColoredGeometry(safetyBar, 0x94a3b8));
    safetyBar.dispose();
    for (const x of [-0.91, 0.91]) {
      const armrest = new THREE.BoxGeometry(0.075, 0.075, 0.68);
      armrest.translate(x, -1.58, 0);
      chairParts.push(bakeColoredGeometry(armrest, 0x94a3b8));
      armrest.dispose();
    }

    const merged = mergeGeometries(chairParts, false);
    chairParts.forEach((g) => g.dispose());
    return merged;
  }

  private createPlatterGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];

    const drum = new THREE.BoxGeometry(0.22, 0.34, 0.28);
    drum.translate(0, -0.1, 0);
    parts.push(bakeColoredGeometry(drum, 0x3b4759));
    drum.dispose();

    const rod = new THREE.CylinderGeometry(0.025, 0.02, 6.75, 6);
    rod.translate(0, -3.48, 0);
    parts.push(bakeColoredGeometry(rod, 0xcbd5e1));
    rod.dispose();

    const disc = new THREE.CylinderGeometry(0.20, 0.20, 0.08, 10);
    disc.translate(0, -6.88, 0);
    parts.push(bakeColoredGeometry(disc, 0xffffff));
    disc.dispose();

    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return merged;
  }

  private appendMagicCarpetGeometry(
    startPos: THREE.Vector3,
    endPos: THREE.Vector3,
    terrain: ProceduralTerrain,
    distance: number,
    outGeos: THREE.BufferGeometry[]
  ) {
    const samples = Math.max(8, Math.round(distance / 6));
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= samples; i++) {
      const alpha = i / samples;
      const x = THREE.MathUtils.lerp(startPos.x, endPos.x, alpha);
      const z = THREE.MathUtils.lerp(startPos.z, endPos.z, alpha);
      points.push(new THREE.Vector3(x, terrain.getElevationAt(x, z) + 0.3, z));
    }
    const curve = new THREE.CatmullRomCurve3(points);
    const belt = new THREE.TubeGeometry(curve, samples * 3, 0.85, 4, false);
    outGeos.push(bakeColoredGeometry(belt, 0x262f3d));
    belt.dispose();

    const arch = new THREE.TorusGeometry(1.2, 0.09, 6, 12, Math.PI);
    const a1 = arch.clone();
    a1.translate(points[0].x, points[0].y + 0.5, points[0].z);
    outGeos.push(bakeColoredGeometry(a1, 0x7a889c));
    a1.dispose();

    const last = points[points.length - 1];
    const a2 = arch.clone();
    a2.translate(last.x, last.y + 0.5, last.z);
    outGeos.push(bakeColoredGeometry(a2, 0x7a889c));
    a2.dispose();
    arch.dispose();
  }

  private appendRopeTowGeometry(
    startPos: THREE.Vector3,
    endPos: THREE.Vector3,
    terrain: ProceduralTerrain,
    outGeos: THREE.BufferGeometry[]
  ) {
    const post = new THREE.CylinderGeometry(0.12, 0.15, 2.2, 6);
    const p1 = post.clone();
    p1.translate(startPos.x, startPos.y + 1.0, startPos.z);
    outGeos.push(bakeColoredGeometry(p1, 0x455163, 0x8b98ab, startPos.y, startPos.y + 2.1));
    p1.dispose();

    const p2 = post.clone();
    p2.translate(endPos.x, endPos.y + 1.0, endPos.z);
    outGeos.push(bakeColoredGeometry(p2, 0x455163, 0x8b98ab, endPos.y, endPos.y + 2.1));
    p2.dispose();
    post.dispose();

    const midX = (startPos.x + endPos.x) * 0.5;
    const midZ = (startPos.z + endPos.z) * 0.5;
    const ropeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(startPos.x, startPos.y + 1.2, startPos.z),
      new THREE.Vector3(midX, terrain.getElevationAt(midX, midZ) + 1.3, midZ),
      new THREE.Vector3(endPos.x, endPos.y + 1.2, endPos.z),
    ]);
    const rope = new THREE.TubeGeometry(ropeCurve, 20, 0.04, 4, false);
    outGeos.push(bakeColoredGeometry(rope, 0x353f4f));
    rope.dispose();
  }

  private buildBolaAntennas(terrain: ProceduralTerrain, summitHint: THREE.Vector3 | null) {
    const bx = summitHint ? summitHint.x - 16 : 220;
    const bz = summitHint ? summitHint.z + 18 : 290;
    const by = terrain.getElevationAt(bx, bz);

    const parts: THREE.BufferGeometry[] = [];

    const bldg = new THREE.BoxGeometry(24, 5.5, 11);
    bldg.translate(0, 2.75, 0);
    parts.push(bakeColoredGeometry(bldg, 0x9aa3b2, 0xdce2ee, 0, 5.5));
    bldg.dispose();

    const bldgRoof = new THREE.BoxGeometry(25, 1.2, 12);
    bldgRoof.translate(0, 6.0, 0);
    parts.push(bakeColoredGeometry(bldgRoof, 0xe8edf8, 0xfcfdff, 5.4, 6.6));
    bldgRoof.dispose();

    [-10, 0, 10].forEach((ox, idx) => {
      const hScale = idx === 1 ? 1.12 : 0.96;
      const basePed = new THREE.CylinderGeometry(2.3, 2.9, 6.5 * hScale, 10);
      basePed.translate(ox, 3.25 * hScale, 0);
      parts.push(bakeColoredGeometry(basePed, 0x8c95a3, 0xcbd3e0, 0, 6.5 * hScale));
      basePed.dispose();

      const bands = 6;
      const bandH = 3.2 * hScale;
      let curY = 6.5 * hScale;
      for (let b = 0; b < bands; b++) {
        const rBot = 2.15 - b * 0.14;
        const rTop = 2.15 - (b + 1) * 0.14;
        const seg = new THREE.CylinderGeometry(rTop, rBot, bandH, 10);
        seg.translate(ox, curY + bandH * 0.5, 0);
        const colHex = b % 2 === 0 ? 0xd93829 : 0xf4f6fa;
        parts.push(bakeColoredGeometry(seg, colHex));
        seg.dispose();
        curY += bandH;
      }

      const cone = new THREE.ConeGeometry(1.32, 7.5 * hScale, 10);
      cone.translate(ox, curY + 3.75 * hScale, 0);
      parts.push(bakeColoredGeometry(cone, 0xd93829, 0xf8fafc, curY, curY + 7.5 * hScale));
      cone.dispose();
    });

    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());

    const mesh = new THREE.Mesh(
      merged,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.12 })
    );
    mesh.position.set(bx, by - 0.8, bz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }
}
