import * as THREE from 'three';
import { LiveWeatherInfo } from './ResortDataService.js';
import { PisteBakingInput, ProceduralTerrain } from './ProceduralTerrain.js';

export type WeatherPreset = 'sunny' | 'sunset' | 'snow' | 'rain' | 'night';
export type WeatherMode = 'live' | 'dry' | 'snow' | 'random';

interface WeatherState {
  bgColor: THREE.Color;
  skyZenith: THREE.Color;
  skyMid: THREE.Color;
  skyHorizon: THREE.Color;
  sunGlow: THREE.Color;
  fogColor: THREE.Color;
  fogDensity: number;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  hemiIntensity: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  sunDir: THREE.Vector3;
  bounceColor: THREE.Color;
  bounceIntensity: number;
  headlampIntensity: number;
  snowOpacity: number;
  rainOpacity: number;
  glitterIntensity: number;
}

/**
 * Sistema de atmósfera alpina, cúpula de cielo procedural y clima dinámico:
 * - Cúpula de cielo GLSL con gradiente cenit/horizonte y halo solar.
 * - Luz hemisférica con rebote nival lavanda y luz solar con sombras PCF estabilizadas (snapping).
 * - Polvo de nieve en suspensión (spindrift) + precipitaciones dinámicas (nieve/lluvia) + foco nocturno.
 */
export class WeatherAtmosphere {
  private scene: THREE.Scene;
  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private bounceLight: THREE.DirectionalLight;
  private headlamp: THREE.SpotLight;
  private headlampTarget: THREE.Object3D;

  private skyDome: THREE.Mesh;
  private environmentScene = new THREE.Scene();
  private environmentGenerator: THREE.PMREMGenerator;
  private environmentTarget: THREE.WebGLRenderTarget | null = null;
  private environmentEnabled = false;
  private environmentElapsed = 0;
  private environmentColors = Array.from({ length: 4 }, () => new THREE.Color());
  private environmentSunDir = new THREE.Vector3();
  private skyUniforms: {
    uZenithColor: { value: THREE.Color };
    uMidColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uSunGlow: { value: THREE.Color };
  };

  // Polvo de nieve en suspensión (spindrift)
  private dustPoints: THREE.Points;
  private dustMaterial: THREE.PointsMaterial;
  private dustOffsets: Float32Array;
  private dustPositions: Float32Array;
  private readonly dustCount = 320;
  private readonly dustBox = 140;

  // Nieve precipitando
  private snowPoints: THREE.Points;
  private snowMaterial: THREE.PointsMaterial;
  private snowPositions: Float32Array;
  private readonly snowCount = 2400;
  private readonly snowBoxXZ = 90;
  private readonly snowBoxY = 55;

  // Lluvia
  private rainLines: THREE.LineSegments;
  private rainMaterial: THREE.LineBasicMaterial;
  private rainPositions: Float32Array;
  private readonly rainCount = 1800;
  private readonly rainBoxXZ = 80;
  private readonly rainBoxY = 50;

  private terrain: ProceduralTerrain | null = null;
  private isAerialView = false;
  private sunAngleDeg = 128;
  private lavenderStrength = 0.40;
  private shadowAnchor = new THREE.Vector3(0, 80, 0);

  private currentPreset: WeatherPreset = 'sunny';
  private randomActive = false;
  private randomTimer = 0;
  private randomInterval = 32;

  private currentState: WeatherState;
  private targetState: WeatherState;

  // Infraestructura alpina 10.18: Cañones de nieve artificial + Torres de focos nocturnos
  private infraGroup: THREE.Group = new THREE.Group();
  private cannonNozzles: Array<{ x: number; y: number; z: number; dx: number; dz: number }> = [];
  private cannonPlumes: THREE.Points | null = null;
  private cannonPlumePositions: Float32Array | null = null;
  private cannonPlumeVelocities: Float32Array | null = null;
  private cannonPlumeAges: Float32Array | null = null;
  private cannonPlumeMat: THREE.PointsMaterial | null = null;
  private floodLampMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    emissive: 0xfff0c2,
    emissiveIntensity: 0,
    roughness: 0.25,
  });
  private floodPointLights: THREE.PointLight[] = [];

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    hemiLight: THREE.HemisphereLight,
    sunLight: THREE.DirectionalLight,
    bounceLight: THREE.DirectionalLight
  ) {
    this.scene = scene;
    this.hemiLight = hemiLight;
    this.sunLight = sunLight;
    this.bounceLight = bounceLight;
    this.environmentGenerator = new THREE.PMREMGenerator(renderer);

    // 1. Cúpula de cielo procedural (sigue a la cámara para no sufrir clipping con drawDistance)
    this.skyUniforms = {
      uZenithColor: { value: new THREE.Color(0x8fa6d6) },
      uMidColor: { value: new THREE.Color(0xd0d4ea) },
      uHorizonColor: { value: new THREE.Color(0xe5e6f3) },
      uSunDir: { value: this.computeSunDirFromAngle(this.sunAngleDeg, 22.5) },
      uSunGlow: { value: new THREE.Color(0xfff5e4) },
    };

    this.skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(3600, 36, 24),
      new THREE.ShaderMaterial({
        uniforms: this.skyUniforms,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        vertexShader: `
          varying vec3 vSkyDir;
          void main() {
            vSkyDir = normalize(position);
            vec4 wp = modelMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: `
          uniform vec3 uZenithColor;
          uniform vec3 uMidColor;
          uniform vec3 uHorizonColor;
          uniform vec3 uSunDir;
          uniform vec3 uSunGlow;
          varying vec3 vSkyDir;
          void main() {
            vec3 dir = normalize(vSkyDir);
            float h = clamp(dir.y, 0.0, 1.0);
            vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.22, h));
            col = mix(col, uZenithColor, smoothstep(0.18, 0.72, h));
            float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
            col += uSunGlow * pow(sunDot, 10.0) * 0.09;
            col += uSunGlow * pow(sunDot, 160.0) * 0.16;
            gl_FragColor = vec4(col, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `,
      })
    );
    this.skyDome.frustumCulled = false;
    this.skyDome.renderOrder = -1;
    this.scene.add(this.skyDome);
    this.environmentScene.add(new THREE.Mesh(this.skyDome.geometry, this.skyDome.material));

    // 2. Foco frontal nocturno
    this.headlamp = new THREE.SpotLight(0xfffbeb, 0, 95, Math.PI / 4.5, 0.45, 1.2);
    this.headlampTarget = new THREE.Object3D();
    this.scene.add(this.headlamp);
    this.scene.add(this.headlampTarget);
    this.headlamp.target = this.headlampTarget;

    // 3. Polvo de nieve en suspensión (spindrift)
    this.dustOffsets = new Float32Array(this.dustCount * 3);
    this.dustPositions = new Float32Array(this.dustCount * 3);
    for (let i = 0; i < this.dustCount; i++) {
      this.dustOffsets[i * 3] = (Math.random() - 0.5) * this.dustBox;
      this.dustOffsets[i * 3 + 1] = (Math.random() - 0.5) * 45;
      this.dustOffsets[i * 3 + 2] = (Math.random() - 0.5) * this.dustBox;
    }
    const dustGeom = new THREE.BufferGeometry();
    dustGeom.setAttribute('position', new THREE.BufferAttribute(this.dustPositions, 3));
    this.dustMaterial = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 0.55,
      map: this.createSoftFlakeTexture(),
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.dustPoints = new THREE.Points(dustGeom, this.dustMaterial);
    this.dustPoints.frustumCulled = false;
    this.scene.add(this.dustPoints);

    // 4. Sistema de nieve uniforme anclado a cámara
    this.snowPositions = new Float32Array(this.snowCount * 3);
    for (let i = 0; i < this.snowCount; i++) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * this.snowBoxXZ;
      this.snowPositions[i * 3 + 1] = Math.random() * this.snowBoxY - 20;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * this.snowBoxXZ;
    }

    const snowGeom = new THREE.BufferGeometry();
    snowGeom.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    this.snowMaterial = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 0.34,
      map: this.createSoftFlakeTexture(),
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });

    this.snowPoints = new THREE.Points(snowGeom, this.snowMaterial);
    this.snowPoints.visible = false;
    this.snowPoints.frustumCulled = false;
    this.scene.add(this.snowPoints);

    // 5. Sistema de lluvia uniforme anclado a cámara
    this.rainPositions = new Float32Array(this.rainCount * 6);
    for (let i = 0; i < this.rainCount; i++) {
      const rx = (Math.random() - 0.5) * this.rainBoxXZ;
      const ry = Math.random() * this.rainBoxY - 18;
      const rz = (Math.random() - 0.5) * this.rainBoxXZ;
      const idx = i * 6;
      this.rainPositions[idx] = rx;
      this.rainPositions[idx + 1] = ry;
      this.rainPositions[idx + 2] = rz;
      this.rainPositions[idx + 3] = rx - 0.14;
      this.rainPositions[idx + 4] = ry + 1.25;
      this.rainPositions[idx + 5] = rz;
    }

    const rainGeom = new THREE.BufferGeometry();
    rainGeom.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    this.rainMaterial = new THREE.LineBasicMaterial({
      color: 0xcbd5e1,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });

    this.rainLines = new THREE.LineSegments(rainGeom, this.rainMaterial);
    this.rainLines.visible = false;
    this.rainLines.frustumCulled = false;
    this.scene.add(this.rainLines);

    this.currentState = this.buildPresetState('sunny');
    this.targetState = this.buildPresetState('sunny');
    this.applyStateToScene(this.currentState);
  }

  private computeSunDirFromAngle(azimDeg: number, elevDeg: number): THREE.Vector3 {
    const azimRad = THREE.MathUtils.degToRad(azimDeg);
    const elevRad = THREE.MathUtils.degToRad(elevDeg);
    return new THREE.Vector3(
      Math.cos(elevRad) * Math.sin(azimRad),
      Math.sin(elevRad),
      Math.cos(elevRad) * Math.cos(azimRad)
    ).normalize();
  }

  private createSoftFlakeTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.55, 'rgba(248, 250, 252, 0.78)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 32, 32);
    return new THREE.CanvasTexture(canvas);
  }

  /** Vincula el terreno activo para sincronizar dirección solar, color y sombreado lavanda. */
  public bindTerrain(terrain: ProceduralTerrain) {
    this.terrain = terrain;
    this.applyStateToScene(this.currentState);
  }

  /** Indica si la iluminación nocturna está activa (usado para encender focos y ventanas de chalets). */
  public isNightActive(): boolean {
    return this.currentState.headlampIntensity > 0.25;
  }

  /**
   * Construye cañones de nieve artificial en cotas bajas/medias y torres de focos nocturnos
   * junto a las pistas principales de base (Fase 10.18).
   */
  /** Genera cañones de nieve artificial y torres de focos nocturnos a lo largo de las pistas. */
  public rebuildSlopeInfrastructure(terrain: ProceduralTerrain, pistes: PisteBakingInput[]) {
    if (!this.infraGroup.parent) {
      this.scene.add(this.infraGroup);
    }
    while (this.infraGroup.children.length > 0) {
      const child = this.infraGroup.children[0];
      this.infraGroup.remove(child);
      child.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        if (m.material && m.material !== this.floodLampMat) {
          if (Array.isArray(m.material)) m.material.forEach((mt) => mt.dispose());
          else m.material.dispose();
        }
      });
    }
    this.cannonNozzles = [];
    this.cannonPlumes = null;
    this.cannonPlumePositions = null;
    this.cannonPlumeVelocities = null;
    this.cannonPlumeAges = null;
    this.cannonPlumeMat = null;
    this.floodPointLights = [];

    const maxCannonY = 14 + terrain.verticalDropMeters * 0.52;
    const maxLightY = 14 + terrain.verticalDropMeters * 0.36;
    const cannonSpots: Array<{ x: number; y: number; z: number; yaw: number; dx: number; dz: number }> = [];
    const lightSpots: Array<{ x: number; y: number; z: number; yaw: number }> = [];

    for (let p = 0; p < pistes.length; p++) {
      const piste = pistes[p];
      if (!piste.samples || piste.samples.length < 10) continue;
      const hw = piste.width * 0.5 + 2.2;
      const step = Math.max(8, Math.floor(piste.samples.length / 5));

      for (let i = 4; i < piste.samples.length - 4; i += step) {
        const s = piste.samples[i];
        const side = (i + p) % 2 === 0 ? 1 : -1;
        const lx = -s.tz * side;
        const lz = s.tx * side;
        const ex = s.x + lx * hw;
        const ez = s.z + lz * hw;
        if (terrain.samplePisteMaskAt(ex, ez) > 0.45) continue;

        const ey = terrain.getElevationAt(ex, ez);
        const yaw = Math.atan2(-lx, -lz); // Apuntando hacia el interior de la pista

        if (ey <= maxCannonY && cannonSpots.length < 18) {
          const tooClose = cannonSpots.some((c) => Math.hypot(c.x - ex, c.z - ez) < 55);
          if (!tooClose) {
            cannonSpots.push({ x: ex, y: ey, z: ez, yaw, dx: -lx, dz: -lz });
          }
        }
        if (ey <= maxLightY && lightSpots.length < 14) {
          const tooClose = lightSpots.some((l) => Math.hypot(l.x - ex, l.z - ez) < 48);
          if (!tooClose) {
            lightSpots.push({ x: ex, y: ey, z: ez, yaw });
          }
        }
      }
    }

    const dummy = new THREE.Object3D();

    // 1. Cañones de nieve artificial (torreta amarilla + tubo lanzador)
    if (cannonSpots.length > 0) {
      const baseGeo = new THREE.CylinderGeometry(0.22, 0.32, 1.9, 6);
      baseGeo.translate(0, 0.95, 0);
      const baseInst = new THREE.InstancedMesh(
        baseGeo,
        new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.45, metalness: 0.25 }),
        cannonSpots.length
      );
      const barrelGeo = new THREE.CylinderGeometry(0.32, 0.22, 1.35, 8);
      barrelGeo.rotateX(Math.PI * 0.36);
      barrelGeo.translate(0, 2.05, 0.35);
      const barrelInst = new THREE.InstancedMesh(
        barrelGeo,
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.38, metalness: 0.55 }),
        cannonSpots.length
      );

      cannonSpots.forEach((c, idx) => {
        dummy.position.set(c.x, c.y - 0.1, c.z);
        dummy.rotation.set(0, c.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        baseInst.setMatrixAt(idx, dummy.matrix);
        barrelInst.setMatrixAt(idx, dummy.matrix);
        this.cannonNozzles.push({
          x: c.x + c.dx * 0.95,
          y: c.y + 2.35,
          z: c.z + c.dz * 0.95,
          dx: c.dx,
          dz: c.dz,
        });
      });
      baseInst.instanceMatrix.needsUpdate = true;
      barrelInst.instanceMatrix.needsUpdate = true;
      this.infraGroup.add(baseInst, barrelInst);

      // Plumas de partículas de nieve artificial
      const ptsPerCannon = 16;
      const totalPts = this.cannonNozzles.length * ptsPerCannon;
      this.cannonPlumePositions = new Float32Array(totalPts * 3);
      this.cannonPlumeVelocities = new Float32Array(totalPts * 3);
      this.cannonPlumeAges = new Float32Array(totalPts);

      for (let i = 0; i < totalPts; i++) {
        this.cannonPlumeAges[i] = Math.random() * 1.4;
        const noz = this.cannonNozzles[i % this.cannonNozzles.length];
        const i3 = i * 3;
        this.cannonPlumePositions[i3] = noz.x;
        this.cannonPlumePositions[i3 + 1] = noz.y;
        this.cannonPlumePositions[i3 + 2] = noz.z;
        this.cannonPlumeVelocities[i3] = noz.dx * (5.5 + Math.random() * 2.5) + (Math.random() - 0.5) * 1.4;
        this.cannonPlumeVelocities[i3 + 1] = 2.6 + Math.random() * 1.4;
        this.cannonPlumeVelocities[i3 + 2] = noz.dz * (5.5 + Math.random() * 2.5) + (Math.random() - 0.5) * 1.4;
      }

      const plumeGeom = new THREE.BufferGeometry();
      plumeGeom.setAttribute('position', new THREE.BufferAttribute(this.cannonPlumePositions, 3));
      this.cannonPlumeMat = new THREE.PointsMaterial({
        color: 0xf8fafc,
        size: 1.05,
        map: this.createSoftFlakeTexture(),
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      });
      this.cannonPlumes = new THREE.Points(plumeGeom, this.cannonPlumeMat);
      this.cannonPlumes.frustumCulled = false;
      this.infraGroup.add(this.cannonPlumes);
    }

    // 2. Torres de focos nocturnos en pistas bajas/base
    if (lightSpots.length > 0) {
      const poleGeo = new THREE.CylinderGeometry(0.14, 0.22, 8.5, 6);
      poleGeo.translate(0, 4.25, 0);
      const poleInst = new THREE.InstancedMesh(
        poleGeo,
        new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.6, metalness: 0.5 }),
        lightSpots.length
      );
      const headGeo = new THREE.BoxGeometry(1.1, 0.42, 0.45);
      headGeo.translate(0, 8.45, 0.2);
      const headInst = new THREE.InstancedMesh(headGeo, this.floodLampMat, lightSpots.length);

      lightSpots.forEach((l, idx) => {
        dummy.position.set(l.x, l.y - 0.2, l.z);
        dummy.rotation.set(0, l.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        poleInst.setMatrixAt(idx, dummy.matrix);
        headInst.setMatrixAt(idx, dummy.matrix);

        if (idx % 3 === 0 && this.floodPointLights.length < 4) {
          const pLight = new THREE.PointLight(0xffefc2, 0, 58, 1.4);
          pLight.position.set(l.x, l.y + 8.0, l.z);
          this.infraGroup.add(pLight);
          this.floodPointLights.push(pLight);
        }
      });
      poleInst.instanceMatrix.needsUpdate = true;
      headInst.instanceMatrix.needsUpdate = true;
      this.infraGroup.add(poleInst, headInst);
    }
  }

  /** Oculta partículas de nieve/lluvia cercanas en vista orbital aérea. */
  public setAerialView(enabled: boolean) {
    this.isAerialView = enabled;
    const shadowHalf = enabled ? 1600 : 320;
    const camera = this.sunLight.shadow.camera;
    camera.left = camera.bottom = -shadowHalf;
    camera.right = camera.top = shadowHalf;
    camera.far = enabled ? 5000 : 2200;
    camera.updateProjectionMatrix();
    this.applyStateToScene(this.currentState);
  }

  public getSkyDome(): THREE.Mesh {
    return this.skyDome;
  }

  public setEnvironmentEnabled(enabled: boolean) {
    if (this.environmentEnabled === enabled) return;
    this.environmentEnabled = enabled;
    if (enabled) {
      this.updateEnvironment(true);
    } else {
      this.scene.environment = null;
      this.environmentTarget?.dispose();
      this.environmentTarget = null;
    }
    this.applyStateToScene(this.currentState);
  }

  private updateEnvironment(force = false) {
    if (!this.environmentEnabled) return;
    const colors = [this.currentState.skyZenith, this.currentState.skyMid,
      this.currentState.skyHorizon, this.currentState.sunGlow];
    const changed = colors.some((color, i) =>
      Math.max(
        Math.abs(color.r - this.environmentColors[i].r),
        Math.abs(color.g - this.environmentColors[i].g),
        Math.abs(color.b - this.environmentColors[i].b)
      ) > 0.02
    ) || this.currentState.sunDir.distanceToSquared(this.environmentSunDir) > 0.0025;
    if (!force && !changed) return;

    const target = this.environmentGenerator.fromScene(this.environmentScene, 0, 0.1, 5000, { size: 128 });
    const previous = this.environmentTarget;
    this.environmentTarget = target;
    this.scene.environment = target.texture;
    this.scene.environmentIntensity = 0.3;
    previous?.dispose();
    colors.forEach((color, i) => this.environmentColors[i].copy(color));
    this.environmentSunDir.copy(this.currentState.sunDir);
  }

  /** Ajusta el azimut solar en grados y actualiza la posición de la luz direccional y el cielo. */
  public setSunAngle(deg: number) {
    this.sunAngleDeg = deg;
    const elev = this.currentPreset === 'sunset' ? 11.0 : this.currentPreset === 'night' ? 35.0 : 22.5;
    const dir = this.computeSunDirFromAngle(deg, elev);
    this.targetState.sunDir.copy(dir);
    this.currentState.sunDir.copy(dir);
    this.applyStateToScene(this.currentState);
  }

  public setLavenderStrength(val: number) {
    this.lavenderStrength = val;
    this.terrain?.setLavenderStrength(val);
    this.applyStateToScene(this.currentState);
  }

  public setShadowAnchor(pos: THREE.Vector3) {
    this.shadowAnchor.copy(pos);
    this.syncSunLightTransform(this.currentState.sunDir);
  }

  public getPrecipitationLevel(): { snow: number; rain: number } {
    return {
      snow: this.currentState.snowOpacity,
      rain: this.currentState.rainOpacity,
    };
  }

  private buildPresetState(preset: WeatherPreset): WeatherState {
    if (preset === 'sunset') {
      return {
        bgColor: new THREE.Color(0xe9b69a),
        skyZenith: new THREE.Color(0x6c7fb3),
        skyMid: new THREE.Color(0xdba29c),
        skyHorizon: new THREE.Color(0xf5cbb0),
        sunGlow: new THREE.Color(0xffb478),
        fogColor: new THREE.Color(0xebd0c0),
        fogDensity: 0.00032,
        hemiSkyColor: new THREE.Color(0xf5d6c6),
        hemiGroundColor: new THREE.Color(0x7c7ba6),
        hemiIntensity: 0.88,
        sunColor: new THREE.Color(0xff9c6e),
        sunIntensity: 1.65,
        sunDir: this.computeSunDirFromAngle(this.sunAngleDeg, 11.0),
        bounceColor: new THREE.Color(0xd8b4fe),
        bounceIntensity: 0.25,
        headlampIntensity: 0,
        snowOpacity: 0,
        rainOpacity: 0,
        glitterIntensity: 0.9,
      };
    }

    if (preset === 'snow') {
      return {
        bgColor: new THREE.Color(0xd8d2e3),
        skyZenith: new THREE.Color(0xb9b0ce),
        skyMid: new THREE.Color(0xd4cbe0),
        skyHorizon: new THREE.Color(0xe5dfea),
        sunGlow: new THREE.Color(0xf1e8f2),
        fogColor: new THREE.Color(0xded7e7),
        fogDensity: 0.00105,
        hemiSkyColor: new THREE.Color(0xece5f3),
        hemiGroundColor: new THREE.Color(0xa6a0bd),
        hemiIntensity: 1.25,
        sunColor: new THREE.Color(0xe5dff0),
        sunIntensity: 0.58,
        sunDir: this.computeSunDirFromAngle(this.sunAngleDeg, 28.0),
        bounceColor: new THREE.Color(0xd7c9ed),
        bounceIntensity: 0.28,
        headlampIntensity: 0,
        snowOpacity: 0.88,
        rainOpacity: 0,
        glitterIntensity: 0.08,
      };
    }

    if (preset === 'rain') {
      return {
        bgColor: new THREE.Color(0x94a3b8),
        skyZenith: new THREE.Color(0x64748b),
        skyMid: new THREE.Color(0x94a3b8),
        skyHorizon: new THREE.Color(0xb0becf),
        sunGlow: new THREE.Color(0xcbd5e1),
        fogColor: new THREE.Color(0xb0becf),
        fogDensity: 0.0009,
        hemiSkyColor: new THREE.Color(0xcbd5e1),
        hemiGroundColor: new THREE.Color(0x64748b),
        hemiIntensity: 0.95,
        sunColor: new THREE.Color(0xe2e8f0),
        sunIntensity: 0.72,
        sunDir: this.computeSunDirFromAngle(this.sunAngleDeg, 28.0),
        bounceColor: new THREE.Color(0x94a3b8),
        bounceIntensity: 0.15,
        headlampIntensity: 0,
        snowOpacity: 0,
        rainOpacity: 0.72,
        glitterIntensity: 0.08,
      };
    }

    if (preset === 'night') {
      return {
        bgColor: new THREE.Color(0x070d1d),
        skyZenith: new THREE.Color(0x050a18),
        skyMid: new THREE.Color(0x0b152d),
        skyHorizon: new THREE.Color(0x162447),
        sunGlow: new THREE.Color(0x60a5fa),
        fogColor: new THREE.Color(0x0b152d),
        fogDensity: 0.00075,
        hemiSkyColor: new THREE.Color(0x3b5998),
        hemiGroundColor: new THREE.Color(0x1e293b),
        hemiIntensity: 0.52,
        sunColor: new THREE.Color(0x93c5fd),
        sunIntensity: 0.55,
        sunDir: this.computeSunDirFromAngle(this.sunAngleDeg, 35.0),
        bounceColor: new THREE.Color(0x1e3a8a),
        bounceIntensity: 0.15,
        headlampIntensity: 4.5,
        snowOpacity: 0,
        rainOpacity: 0,
        glitterIntensity: 0.25,
      };
    }

    // Luz diurna difusa con rebote lavanda sobre la nieve.
    return {
      bgColor: new THREE.Color(0xd8d2e3),
      skyZenith: new THREE.Color(0xb9b0ce),
      skyMid: new THREE.Color(0xd4cbe0),
      skyHorizon: new THREE.Color(0xe7e0eb),
      sunGlow: new THREE.Color(0xf4eaf0),
      fogColor: new THREE.Color(0xe2dbe9),
      fogDensity: 0.00052,
      hemiSkyColor: new THREE.Color(0xece5f3),
      hemiGroundColor: new THREE.Color(0xa6a0bd),
      hemiIntensity: 1.42,
      sunColor: new THREE.Color(0xf5f2fa),
      sunIntensity: 1.12,
      sunDir: this.computeSunDirFromAngle(this.sunAngleDeg, 22.5),
      bounceColor: new THREE.Color(0xd7c9ed),
      bounceIntensity: 0.24,
      headlampIntensity: 0,
      snowOpacity: 0,
      rainOpacity: 0,
      glitterIntensity: 0.28,
    };
  }

  private syncSunLightTransform(sunDir: THREE.Vector3) {
    const snap = 6.0;
    const distance = this.isAerialView ? 2400 : 750;
    const sx = Math.round(this.shadowAnchor.x / snap) * snap;
    const sy = Math.round(this.shadowAnchor.y / snap) * snap;
    const sz = Math.round(this.shadowAnchor.z / snap) * snap;

    this.sunLight.target.position.set(sx, sy, sz);
    this.sunLight.position.set(
      sx + sunDir.x * distance,
      sy + sunDir.y * distance,
      sz + sunDir.z * distance
    );
    this.sunLight.target.updateMatrixWorld();
  }

  private applyStateToScene(s: WeatherState) {
    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(s.bgColor);
    } else {
      this.scene.background = s.bgColor.clone();
    }

    // En Vista Aérea lejana, atenuar la niebla para ver toda la montaña nítida
    const effectiveFogDensity = this.isAerialView ? Math.min(0.00010, s.fogDensity * 0.20) : s.fogDensity * 1.12;

    const fog = this.scene.fog as THREE.FogExp2 | null;
    if (fog) {
      fog.color.copy(s.fogColor);
      fog.density = effectiveFogDensity;
    }

    // Cúpula del cielo
    this.skyUniforms.uZenithColor.value.copy(s.skyZenith);
    this.skyUniforms.uMidColor.value.copy(s.skyMid);
    this.skyUniforms.uHorizonColor.value.copy(s.skyHorizon);
    this.skyUniforms.uSunGlow.value.copy(s.sunGlow);
    this.skyUniforms.uSunDir.value.copy(s.sunDir);

    // Luz hemisférica con tono lavanda ajustable
    this.hemiLight.color.copy(s.hemiSkyColor);
    const neutralGround = new THREE.Color(0xa6aec2);
    this.hemiLight.groundColor.copy(neutralGround).lerp(s.hemiGroundColor, Math.min(1, this.lavenderStrength));
    this.hemiLight.intensity = s.hemiIntensity * (this.environmentEnabled ? 0.85 : 1);

    // Luz solar principal + rebote sutil
    this.sunLight.color.copy(s.sunColor);
    this.sunLight.intensity = s.sunIntensity;
    this.syncSunLightTransform(s.sunDir);

    this.bounceLight.color.copy(s.bounceColor);
    this.bounceLight.intensity = s.bounceIntensity;
    this.headlamp.intensity = s.headlampIntensity;

    // Precipitación y spindrift
    this.snowMaterial.opacity = s.snowOpacity;
    this.snowPoints.visible = s.snowOpacity > 0.01;

    this.rainMaterial.opacity = s.rainOpacity;
    this.rainLines.visible = s.rainOpacity > 0.01;

    this.dustPoints.visible = s.snowOpacity < 0.35 && s.rainOpacity < 0.2;
    this.dustMaterial.opacity = s.headlampIntensity > 0.5 ? 0.16 : 0.42;

    // Iluminación nocturna en torres de focos y modo nieve artificial en cañones
    const isNight = s.headlampIntensity > 0.25;
    this.floodLampMat.emissiveIntensity = isNight ? 2.4 : 0;
    for (let i = 0; i < this.floodPointLights.length; i++) {
      this.floodPointLights[i].intensity = isNight ? 26 : 0;
    }
    if (this.cannonPlumes) {
      this.cannonPlumes.visible = s.snowOpacity < 0.30 && s.rainOpacity < 0.10;
    }

    // Sincronizar shader de nieve del terreno
    if (this.terrain) {
      this.terrain.setSunDirection(s.sunDir);
      this.terrain.setSunColor(s.sunColor);
      this.terrain.setGlitterIntensity(s.glitterIntensity);
      this.terrain.setWetness(s.rainOpacity);
    }
  }

  /** Activa o desactiva la transición automática aleatoria entre estados meteorológicos. */
  public setRandomDynamic(enabled: boolean) {
    this.randomActive = enabled;
    this.randomTimer = 0;
    if (enabled) {
      this.pickNextRandomWeather();
    }
  }

  private pickNextRandomWeather() {
    const options: WeatherPreset[] = ['sunny', 'sunset', 'snow', 'rain', 'night'];
    const filtered = options.filter((o) => o !== this.currentPreset);
    const next = filtered[Math.floor(Math.random() * filtered.length)];
    this.setPreset(next);
    this.randomInterval = 28 + Math.random() * 14;
  }

  /** Cambia el preset climático objetivo (`sunny`, `snow`, `sunset`, `night`, etc.). */
  public setPreset(preset: WeatherPreset) {
    this.currentPreset = preset;
    this.targetState = this.buildPresetState(preset);
  }

  /**
   * Adapta la escena 3D automáticamente al clima real y hora actual de la estación.
   */
  /** Traduce los datos reales de Open-Meteo/backend al preset atmosférico correspondiente. */
  public applyLiveWeather(info: LiveWeatherInfo) {
    const hour = new Date().getHours();
    const isNight = hour < 7 || hour >= 21;
    const isSunset = (hour >= 18 && hour < 21) || (hour >= 7 && hour < 9);
    const code = info.weatherCode;

    const isSnowing = info.snowfallTodayCm > 0.3 || (code >= 71 && code <= 77) || code === 85 || code === 86;
    const isRaining =
      !isSnowing && ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || (code >= 95 && code <= 99));
    const isFoggy = code === 45 || code === 48;
    const isOvercast = code === 3;

    if (isNight) {
      this.setPreset('night');
      if (isSnowing) this.targetState.snowOpacity = 0.78;
      else if (isRaining) this.targetState.rainOpacity = 0.65;
      return;
    }

    if (isSnowing) {
      this.setPreset('snow');
      return;
    }

    if (isRaining) {
      this.setPreset('rain');
      return;
    }

    if (isSunset) {
      this.setPreset('sunset');
      return;
    }

    this.setPreset('sunny');
    if (isFoggy) {
      this.targetState.bgColor.setHex(0xcbd5e1);
      this.targetState.skyZenith.setHex(0xa8b5c7);
      this.targetState.skyMid.setHex(0xcfd8e3);
      this.targetState.skyHorizon.setHex(0xdbe3ed);
      this.targetState.fogColor.setHex(0xdbe3ed);
      this.targetState.fogDensity = 0.0013;
      this.targetState.sunIntensity = 1.05;
      this.targetState.glitterIntensity = 0.2;
    } else if (isOvercast) {
      this.targetState.bgColor.setHex(0xd8d2e3);
      this.targetState.skyZenith.setHex(0xb9b0ce);
      this.targetState.skyMid.setHex(0xd4cbe0);
      this.targetState.skyHorizon.setHex(0xe5dfea);
      this.targetState.fogColor.setHex(0xded7e7);
      this.targetState.fogDensity = 0.00052;
      this.targetState.hemiSkyColor.setHex(0xece5f3);
      this.targetState.hemiGroundColor.setHex(0xa6a0bd);
      this.targetState.hemiIntensity = 1.22;
      this.targetState.sunColor.setHex(0xe5dff0);
      this.targetState.sunIntensity = 0.58;
      this.targetState.bounceColor.setHex(0xd7c9ed);
      this.targetState.bounceIntensity = 0.28;
      this.targetState.glitterIntensity = 0.08;
    }
  }

  private wrapCoord(val: number, min: number, size: number): number {
    return min + (((val - min) % size + size) % size);
  }

  /** Interpola cielo, niebla, luces, precipitación y chorros de cañones en cada frame. */
  public update(dt: number, cameraPos: THREE.Vector3, skierPos?: THREE.Vector3, skierHeading = 0) {
    const clampedDt = Math.min(dt, 0.05);

    this.skyDome.position.copy(cameraPos);

    if (this.randomActive) {
      this.randomTimer += clampedDt;
      if (this.randomTimer >= this.randomInterval) {
        this.randomTimer = 0;
        this.pickNextRandomWeather();
      }
    }

    const speed = this.randomActive ? 0.22 : 1.8;
    const alpha = 1 - Math.exp(-speed * clampedDt);

    const c = this.currentState;
    const t = this.targetState;
    c.bgColor.lerp(t.bgColor, alpha);
    c.skyZenith.lerp(t.skyZenith, alpha);
    c.skyMid.lerp(t.skyMid, alpha);
    c.skyHorizon.lerp(t.skyHorizon, alpha);
    c.sunGlow.lerp(t.sunGlow, alpha);
    c.fogColor.lerp(t.fogColor, alpha);
    c.fogDensity = THREE.MathUtils.lerp(c.fogDensity, t.fogDensity, alpha);
    c.hemiSkyColor.lerp(t.hemiSkyColor, alpha);
    c.hemiGroundColor.lerp(t.hemiGroundColor, alpha);
    c.hemiIntensity = THREE.MathUtils.lerp(c.hemiIntensity, t.hemiIntensity, alpha);
    c.sunColor.lerp(t.sunColor, alpha);
    c.sunIntensity = THREE.MathUtils.lerp(c.sunIntensity, t.sunIntensity, alpha);
    c.sunDir.lerp(t.sunDir, alpha).normalize();
    c.bounceColor.lerp(t.bounceColor, alpha);
    c.bounceIntensity = THREE.MathUtils.lerp(c.bounceIntensity, t.bounceIntensity, alpha);
    c.headlampIntensity = THREE.MathUtils.lerp(c.headlampIntensity, t.headlampIntensity, alpha);
    c.snowOpacity = THREE.MathUtils.lerp(c.snowOpacity, t.snowOpacity, alpha);
    c.rainOpacity = THREE.MathUtils.lerp(c.rainOpacity, t.rainOpacity, alpha);
    c.glitterIntensity = THREE.MathUtils.lerp(c.glitterIntensity, t.glitterIntensity, alpha);

    this.applyStateToScene(c);
    this.environmentElapsed += clampedDt;
    if (this.environmentElapsed >= 1) {
      this.environmentElapsed = 0;
      this.updateEnvironment();
    }

    // Actualizar foco nocturno delante del esquiador
    if (c.headlampIntensity > 0.05 && skierPos) {
      const fwdX = Math.sin(skierHeading);
      const fwdZ = Math.cos(skierHeading);
      this.headlamp.position.set(skierPos.x, skierPos.y + 1.85, skierPos.z);
      this.headlampTarget.position.set(
        skierPos.x + fwdX * 22,
        skierPos.y - 1.5,
        skierPos.z + fwdZ * 22
      );
    }

    // Polvo de nieve en suspensión alrededor de la cámara
    if (this.dustPoints.visible) {
      const dPos = this.dustPoints.geometry.attributes.position.array as Float32Array;
      const halfBox = this.dustBox * 0.5;
      for (let i = 0; i < this.dustCount; i++) {
        const i3 = i * 3;
        this.dustOffsets[i3] += 2.2 * clampedDt;
        this.dustOffsets[i3 + 1] -= 1.2 * clampedDt;
        this.dustOffsets[i3 + 2] += 1.0 * clampedDt;
        if (this.dustOffsets[i3] > halfBox) this.dustOffsets[i3] -= this.dustBox;
        if (this.dustOffsets[i3 + 1] < -18) this.dustOffsets[i3 + 1] += 45;
        if (this.dustOffsets[i3 + 2] > halfBox) this.dustOffsets[i3 + 2] -= this.dustBox;
        dPos[i3] = cameraPos.x + this.dustOffsets[i3];
        dPos[i3 + 1] = cameraPos.y + this.dustOffsets[i3 + 1];
        dPos[i3 + 2] = cameraPos.z + this.dustOffsets[i3 + 2];
      }
      this.dustPoints.geometry.attributes.position.needsUpdate = true;
    }

    // Copos de nieve precipitando alrededor de la cámara
    if (this.snowPoints.visible) {
      const minX = cameraPos.x - this.snowBoxXZ * 0.5;
      const minY = cameraPos.y - 20;
      const minZ = cameraPos.z - this.snowBoxXZ * 0.5;

      for (let i = 0; i < this.snowCount; i++) {
        const ix = i * 3;
        const driftX = -2.2 + ((i % 7) - 3) * 0.32;
        const fallY = 7.0 + (i % 5) * 0.7;
        const driftZ = ((i % 5) - 2) * 0.38;

        this.snowPositions[ix] = this.wrapCoord(this.snowPositions[ix] + driftX * clampedDt, minX, this.snowBoxXZ);
        this.snowPositions[ix + 1] = this.wrapCoord(this.snowPositions[ix + 1] - fallY * clampedDt, minY, this.snowBoxY);
        this.snowPositions[ix + 2] = this.wrapCoord(this.snowPositions[ix + 2] + driftZ * clampedDt, minZ, this.snowBoxXZ);
      }
      this.snowPoints.geometry.attributes.position.needsUpdate = true;
    }

    // Plumas de nieve artificial disparadas por los cañones
    if (
      this.cannonPlumes?.visible &&
      this.cannonPlumePositions &&
      this.cannonPlumeVelocities &&
      this.cannonPlumeAges &&
      this.cannonNozzles.length > 0
    ) {
      const totalPts = this.cannonPlumeAges.length;
      for (let i = 0; i < totalPts; i++) {
        this.cannonPlumeAges[i] += clampedDt;
        const i3 = i * 3;
        if (this.cannonPlumeAges[i] >= 1.4) {
          this.cannonPlumeAges[i] = 0;
          const noz = this.cannonNozzles[i % this.cannonNozzles.length];
          this.cannonPlumePositions[i3] = noz.x;
          this.cannonPlumePositions[i3 + 1] = noz.y;
          this.cannonPlumePositions[i3 + 2] = noz.z;
          this.cannonPlumeVelocities[i3] = noz.dx * (5.5 + Math.random() * 2.5) + (Math.random() - 0.5) * 1.4;
          this.cannonPlumeVelocities[i3 + 1] = 2.6 + Math.random() * 1.4;
          this.cannonPlumeVelocities[i3 + 2] = noz.dz * (5.5 + Math.random() * 2.5) + (Math.random() - 0.5) * 1.4;
        } else {
          this.cannonPlumeVelocities[i3 + 1] -= 3.6 * clampedDt;
          this.cannonPlumePositions[i3] += this.cannonPlumeVelocities[i3] * clampedDt;
          this.cannonPlumePositions[i3 + 1] += this.cannonPlumeVelocities[i3 + 1] * clampedDt;
          this.cannonPlumePositions[i3 + 2] += this.cannonPlumeVelocities[i3 + 2] * clampedDt;
        }
      }
      this.cannonPlumes.geometry.attributes.position.needsUpdate = true;
    }

    // Gotas de lluvia alrededor de la cámara
    if (this.rainLines.visible) {
      const minX = cameraPos.x - this.rainBoxXZ * 0.5;
      const minY = cameraPos.y - 18;
      const minZ = cameraPos.z - this.rainBoxXZ * 0.5;

      for (let i = 0; i < this.rainCount; i++) {
        const idx = i * 6;
        const windX = -3.2;
        const fallY = 27.0 + (i % 4) * 2.5;

        const x = this.wrapCoord(this.rainPositions[idx] + windX * clampedDt, minX, this.rainBoxXZ);
        const y = this.wrapCoord(this.rainPositions[idx + 1] - fallY * clampedDt, minY, this.rainBoxY);
        const z = this.wrapCoord(this.rainPositions[idx + 2], minZ, this.rainBoxXZ);

        this.rainPositions[idx] = x;
        this.rainPositions[idx + 1] = y;
        this.rainPositions[idx + 2] = z;
        this.rainPositions[idx + 3] = x - 0.14;
        this.rainPositions[idx + 4] = y + 1.25;
        this.rainPositions[idx + 5] = z;
      }
      this.rainLines.geometry.attributes.position.needsUpdate = true;
    }
  }
}
