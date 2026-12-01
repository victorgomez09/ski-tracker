import * as THREE from 'three';
import { LiveWeatherInfo } from './ResortDataService.js';
import { ProceduralTerrain } from './ProceduralTerrain.js';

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
  private lavenderStrength = 0.90;
  private shadowAnchor = new THREE.Vector3(0, 80, 0);

  private currentPreset: WeatherPreset = 'sunny';
  private randomActive = false;
  private randomTimer = 0;
  private randomInterval = 32;

  private currentState: WeatherState;
  private targetState: WeatherState;

  constructor(
    scene: THREE.Scene,
    hemiLight: THREE.HemisphereLight,
    sunLight: THREE.DirectionalLight,
    bounceLight: THREE.DirectionalLight
  ) {
    this.scene = scene;
    this.hemiLight = hemiLight;
    this.sunLight = sunLight;
    this.bounceLight = bounceLight;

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
            col += uSunGlow * pow(sunDot, 10.0) * 0.12;
            col += uSunGlow * pow(sunDot, 160.0) * 0.28;
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      })
    );
    this.skyDome.frustumCulled = false;
    this.skyDome.renderOrder = -1;
    this.scene.add(this.skyDome);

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

  public bindTerrain(terrain: ProceduralTerrain) {
    this.terrain = terrain;
    this.applyStateToScene(this.currentState);
  }

  public setAerialView(enabled: boolean) {
    this.isAerialView = enabled;
    this.applyStateToScene(this.currentState);
  }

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
        bgColor: new THREE.Color(0xcbd5e1),
        skyZenith: new THREE.Color(0x9fb0c7),
        skyMid: new THREE.Color(0xcbd5e1),
        skyHorizon: new THREE.Color(0xdbe3ed),
        sunGlow: new THREE.Color(0xe2e8f0),
        fogColor: new THREE.Color(0xdbe3ed),
        fogDensity: 0.00105,
        hemiSkyColor: new THREE.Color(0xeef2f7),
        hemiGroundColor: new THREE.Color(0x94a3b8),
        hemiIntensity: 1.15,
        sunColor: new THREE.Color(0xf8fafc),
        sunIntensity: 0.85,
        sunDir: this.computeSunDirFromAngle(this.sunAngleDeg, 28.0),
        bounceColor: new THREE.Color(0xe2e8f0),
        bounceIntensity: 0.2,
        headlampIntensity: 0,
        snowOpacity: 0.88,
        rainOpacity: 0,
        glitterIntensity: 0.15,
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

    // 'sunny' (Estética Alpina Sierra de Guadarrama)
    return {
      bgColor: new THREE.Color(0xdce0f0),
      skyZenith: new THREE.Color(0x8fa6d6),
      skyMid: new THREE.Color(0xd0d4ea),
      skyHorizon: new THREE.Color(0xe5e6f3),
      sunGlow: new THREE.Color(0xfff5e4),
      fogColor: new THREE.Color(0xdce0f0),
      fogDensity: 0.00048,
      hemiSkyColor: new THREE.Color(0xe4ecff),
      hemiGroundColor: new THREE.Color(0x7b8db8),
      hemiIntensity: 1.02,
      sunColor: new THREE.Color(0xfff4e4),
      sunIntensity: 1.72,
      sunDir: this.computeSunDirFromAngle(this.sunAngleDeg, 22.5),
      bounceColor: new THREE.Color(0xdce6fa),
      bounceIntensity: 0.0,
      headlampIntensity: 0,
      snowOpacity: 0,
      rainOpacity: 0,
      glitterIntensity: 1.0,
    };
  }

  private syncSunLightTransform(sunDir: THREE.Vector3) {
    const snap = 6.0;
    const sx = Math.round(this.shadowAnchor.x / snap) * snap;
    const sy = Math.round(this.shadowAnchor.y / snap) * snap;
    const sz = Math.round(this.shadowAnchor.z / snap) * snap;

    this.sunLight.target.position.set(sx, sy, sz);
    this.sunLight.position.set(
      sx + sunDir.x * 750,
      sy + sunDir.y * 750,
      sz + sunDir.z * 750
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
    const effectiveFogDensity = this.isAerialView ? Math.min(0.00010, s.fogDensity * 0.20) : s.fogDensity;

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
    this.hemiLight.intensity = s.hemiIntensity;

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

    // Sincronizar shader de nieve del terreno
    if (this.terrain) {
      this.terrain.setSunDirection(s.sunDir);
      this.terrain.setSunColor(s.sunColor);
      this.terrain.setGlitterIntensity(s.glitterIntensity);
    }
  }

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

  public setPreset(preset: WeatherPreset) {
    this.currentPreset = preset;
    this.targetState = this.buildPresetState(preset);
  }

  /**
   * Adapta la escena 3D automáticamente al clima real y hora actual de la estación.
   */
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
      this.targetState.bgColor.setHex(0xc4d4e4);
      this.targetState.skyZenith.setHex(0x96abc4);
      this.targetState.skyMid.setHex(0xc5d2e2);
      this.targetState.skyHorizon.setHex(0xd6e1ed);
      this.targetState.fogColor.setHex(0xd6e1ed);
      this.targetState.fogDensity = 0.00052;
      this.targetState.sunIntensity = 1.15;
      this.targetState.glitterIntensity = 0.35;
    }
  }

  private wrapCoord(val: number, min: number, size: number): number {
    return min + (((val - min) % size + size) % size);
  }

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
