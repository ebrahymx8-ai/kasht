import * as THREE from 'three';
import { clamp, sampleDuneHeight } from '../lib/terrain.ts';

export type WeatherPreset = 'auto' | 'sun' | 'rain' | 'night' | 'sandstorm';
export type DayPhaseId = 'dawn' | 'noon' | 'afternoon' | 'sunset' | 'dusk' | 'night';

export interface WeatherSnapshot {
  preset: WeatherPreset;
  dayCount: number;
  /** 0..1 continuous day progress (180s full cycle) */
  timeOfDay: number;
  phaseId: DayPhaseId;
  phaseLabelAr: string;
  /** 0..1 active rain intensity */
  rainIntensity: number;
  /** 0..1 active sandstorm (غبار / عجاج) intensity */
  sandstormIntensity: number;
  /** 0..1 night darkness factor (0 = daytime, 1 = deep night) */
  nightFactor: number;
  /** Sun normalized direction vector (world space) */
  sunDir: THREE.Vector3;
  /** Moon normalized direction vector (world space) */
  moonDir: THREE.Vector3;
  /** True during المغرب / العشا / الليل / الفجر, rain, or low-visibility عجاج */
  autoHeadlightsRecommended: boolean;
  /** 0..1 subtle wind camera buffeting during عجاج */
  windBuffet: number;
  /** Arabic label of current active weather condition */
  weatherLabelAr: string;
}

/** Full 3-minute (180 second) real-time Arabian desert day/night cycle */
export const DAY_CYCLE_SECONDS = 180;

const PHASE_LABELS_AR: Record<DayPhaseId, string> = {
  dawn: 'الفجر',
  noon: 'الظهر',
  afternoon: 'العصر',
  sunset: 'المغرب',
  dusk: 'العشا',
  night: 'الليل',
};

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

export function getDayPhaseFromTime(t: number): DayPhaseId {
  const u = ((t % 1) + 1) % 1;
  if (u < 0.14) return 'dawn';
  if (u < 0.36) return 'noon';
  if (u < 0.56) return 'afternoon';
  if (u < 0.67) return 'sunset';
  if (u < 0.78) return 'dusk';
  return 'night';
}

function createMoonDiscTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half - 6, half - 6, 4, half, half, half);
    grad.addColorStop(0, 'rgba(252, 250, 240, 1.0)');
    grad.addColorStop(0.72, 'rgba(226, 232, 240, 0.96)');
    grad.addColorStop(0.92, 'rgba(195, 210, 232, 0.45)');
    grad.addColorStop(1, 'rgba(180, 200, 228, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Subtle lunar maria / craters
    ctx.fillStyle = 'rgba(148, 158, 175, 0.22)';
    const craters: Array<[number, number, number]> = [
      [half - 14, half - 10, 13],
      [half + 12, half - 16, 9],
      [half + 16, half + 8, 15],
      [half - 8, half + 16, 11],
      [half + 2, half - 2, 7],
    ];
    for (const [cx, cy, cr] of craters) {
      ctx.beginPath();
      ctx.arc(cx, cy, cr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSoftHaloTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 4, half, half, half);
    grad.addColorStop(0, 'rgba(225, 238, 255, 0.65)');
    grad.addColorStop(0.35, 'rgba(175, 205, 245, 0.22)');
    grad.addColorStop(1, 'rgba(140, 180, 235, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSandStreakTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 32;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    grad.addColorStop(0, 'rgba(228, 178, 122, 0.56)');
    grad.addColorStop(0.55, 'rgba(204, 148, 92, 0.24)');
    grad.addColorStop(1, 'rgba(184, 128, 76, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface RainDropSlot {
  x: number;
  y: number;
  z: number;
  speedY: number;
  len: number;
}

interface SandStreakSlot {
  x: number;
  y: number;
  z: number;
  speed: number;
  scaleX: number;
  scaleY: number;
  phase: number;
}

/**
 * Manages the 3-minute Arabian desert day/night cycle (`dayCount`, 6 phases), crisp twinkling
 * starfield dome, moon disc & halo, rain droplet streaks (`مطر`), and scheduled 2-day desert
 * sandstorms (`غبار` / `عجاج` every `dayCount % 2 === 0` during `الظهر`/`العصر`).
 */
export class DesertWeatherSystem {
  private readonly scene: THREE.Scene;
  private preset: WeatherPreset = 'auto';
  private dayCount = 1;
  // Start in late العصر (golden hour) so initial scene looks iconic, then cycles through sunset -> night -> dawn -> noon
  private timeOfDay = 0.46;
  private rainIntensity = 0;
  private sandstormIntensity = 0;
  private isScoped = false;

  // Celestial objects (starfield dome + moon disc & atmospheric halo)
  private readonly starPoints: THREE.Points;
  private readonly starUniforms: {
    uTime: { value: number };
    uOpacity: { value: number };
  };
  private readonly moonGroup: THREE.Group;
  private readonly moonDiscMat: THREE.SpriteMaterial;
  private readonly moonHaloMat: THREE.SpriteMaterial;

  // Rain streaks (420 slanted line segments in camera/focus volume)
  private readonly rainCount = 420;
  private readonly rainDrops: RainDropSlot[] = [];
  private readonly rainGeo: THREE.BufferGeometry;
  private readonly rainMat: THREE.LineBasicMaterial;
  private readonly rainLines: THREE.LineSegments;

  // Wind-driven عجاج blowing sand streak pool (220 InstancedMesh ribbons)
  private readonly sandCount = 220;
  private readonly sandSlots: SandStreakSlot[] = [];
  private readonly sandGeo: THREE.PlaneGeometry;
  private readonly sandMat: THREE.MeshBasicMaterial;
  private readonly sandMesh: THREE.InstancedMesh;
  private readonly tmpDummy = new THREE.Object3D();

  private readonly sunDir = new THREE.Vector3(-0.78, 0.31, -0.54).normalize();
  private readonly moonDir = new THREE.Vector3(0.78, -0.31, 0.54).normalize();
  private readonly disposables: Array<{ dispose(): void }> = [];

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // 1. Twinkling Starfield Hemisphere Dome (900 crisp desert stars, always behind weather/clouds)
    const starCount = 900;
    const starPositions = new Float32Array(starCount * 3);
    const starSizes = new Float32Array(starCount);
    const starPhases = new Float32Array(starCount);
    const starColors = new Float32Array(starCount * 3);
    const cTmp = new THREE.Color();

    for (let i = 0; i < starCount; i++) {
      // Uniform upper hemisphere distribution above horizon
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const sinPhi = 0.08 + v * 0.92; // Stay cleanly above desert horizon
      const cosPhi = Math.sqrt(Math.max(0, 1 - sinPhi * sinPhi));
      const r = 840;

      starPositions[i * 3] = Math.cos(theta) * cosPhi * r;
      starPositions[i * 3 + 1] = sinPhi * r;
      starPositions[i * 3 + 2] = Math.sin(theta) * cosPhi * r;

      starSizes[i] = 1.6 + Math.pow(Math.random(), 2.2) * 3.4;
      starPhases[i] = Math.random() * Math.PI * 2;

      // Natural warm-white / pale blue-white star spectral tints
      const tint = Math.random();
      if (tint < 0.25) cTmp.set('#d4e4ff');
      else if (tint < 0.5) cTmp.set('#fff3db');
      else cTmp.set('#ffffff');
      starColors[i * 3] = cTmp.r;
      starColors[i * 3 + 1] = cTmp.g;
      starColors[i * 3 + 2] = cTmp.b;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSizes, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhases, 1));
    starGeo.setAttribute('color', new THREE.BufferAttribute(starColors, 3));

    this.starUniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
    };

    const starMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      uniforms: this.starUniforms,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aPhase;
        uniform float uTime;
        varying vec3 vColor;
        varying float vTwinkle;
        void main() {
          vColor = color;
          vTwinkle = 0.65 + 0.35 * sin(uTime * (1.8 + fract(aPhase) * 2.4) + aPhase);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * (360.0 / max(100.0, -mvPos.z));
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying vec3 vColor;
        varying float vTwinkle;
        void main() {
          vec2 uv = gl_PointCoord - vec2(0.5);
          float d = length(uv);
          if (d > 0.5) discard;
          float core = smoothstep(0.5, 0.08, d);
          float alpha = core * vTwinkle * uOpacity;
          gl_FragColor = vec4(vColor, alpha);
        }
      `,
    });

    this.starPoints = new THREE.Points(starGeo, starMat);
    this.starPoints.frustumCulled = false;
    this.starPoints.renderOrder = 0;
    this.starPoints.visible = false;
    scene.add(this.starPoints);
    this.disposables.push(starGeo, starMat);

    // 2. Moon Disc & Atmospheric Halo
    const moonTex = createMoonDiscTexture();
    const haloTex = createSoftHaloTexture();
    this.moonDiscMat = new THREE.SpriteMaterial({
      map: moonTex,
      color: '#f8fafc',
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    this.moonHaloMat = new THREE.SpriteMaterial({
      map: haloTex,
      color: '#b8d4f8',
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    const moonDisc = new THREE.Sprite(this.moonDiscMat);
    moonDisc.scale.set(44, 44, 1);
    const moonHalo = new THREE.Sprite(this.moonHaloMat);
    moonHalo.scale.set(165, 165, 1);

    this.moonGroup = new THREE.Group();
    this.moonGroup.add(moonHalo, moonDisc);
    this.moonGroup.renderOrder = 1;
    this.moonGroup.visible = false;
    scene.add(this.moonGroup);
    this.disposables.push(moonTex, haloTex, this.moonDiscMat, this.moonHaloMat);

    // 3. Rain Streaks (LineSegments volume around focus)
    const rainPositions = new Float32Array(this.rainCount * 2 * 3);
    for (let i = 0; i < this.rainCount; i++) {
      this.rainDrops.push({
        x: (Math.random() - 0.5) * 42,
        y: Math.random() * 24,
        z: (Math.random() - 0.5) * 42,
        speedY: 22 + Math.random() * 8,
        len: 0.75 + Math.random() * 0.55,
      });
    }
    this.rainGeo = new THREE.BufferGeometry();
    this.rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
    this.rainMat = new THREE.LineBasicMaterial({
      color: '#cbd5e1',
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(this.rainGeo, this.rainMat);
    this.rainLines.frustumCulled = false;
    this.rainLines.renderOrder = 4;
    this.rainLines.visible = false;
    scene.add(this.rainLines);
    this.disposables.push(this.rainGeo, this.rainMat);

    // 4. Directional Blowing Sand Streaks for عجاج (InstancedMesh billboard ribbons)
    const streakTex = createSandStreakTexture();
    this.sandGeo = new THREE.PlaneGeometry(4.4, 0.95);
    this.sandMat = new THREE.MeshBasicMaterial({
      map: streakTex,
      color: '#d8a368',
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.sandMesh = new THREE.InstancedMesh(this.sandGeo, this.sandMat, this.sandCount);
    this.sandMesh.frustumCulled = false;
    this.sandMesh.renderOrder = 4;
    this.sandMesh.visible = false;

    for (let i = 0; i < this.sandCount; i++) {
      this.sandSlots.push({
        x: (Math.random() - 0.5) * 58,
        y: 0.6 + Math.random() * 11.5,
        z: (Math.random() - 0.5) * 58,
        speed: 19 + Math.random() * 12,
        scaleX: 0.7 + Math.random() * 1.15,
        scaleY: 0.6 + Math.random() * 0.85,
        phase: Math.random() * Math.PI * 2,
      });
    }
    scene.add(this.sandMesh);
    this.disposables.push(streakTex, this.sandGeo, this.sandMat);
  }

  public setPreset(preset: WeatherPreset): void {
    this.preset = preset;
    if (preset === 'night') {
      // Jump straight into crisp moonlit night so the player sees stars & moon immediately
      this.timeOfDay = 0.86;
    } else if (preset === 'sun' && getDayPhaseFromTime(this.timeOfDay) === 'night') {
      this.timeOfDay = 0.42;
    }
  }

  public getPreset(): WeatherPreset {
    return this.preset;
  }

  public setScopedMode(scoped: boolean): void {
    this.isScoped = scoped;
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    focusX: number,
    focusY: number,
    focusZ: number,
  ): WeatherSnapshot {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;

    // 1. Advance 3-minute full day/night clock (held at selected sky only when preset forces night/sun)
    if (this.preset === 'night') {
      // Gently drift across starry night sky
      this.timeOfDay = 0.84 + 0.08 * Math.sin(elapsedSeconds * 0.04);
    } else if (this.preset === 'sun') {
      // Keep sunny golden/midday cycle progressing smoothly between 0.22 (الظهر) and 0.52 (العصر)
      this.timeOfDay += safeDt / (DAY_CYCLE_SECONDS * 1.8);
      if (this.timeOfDay > 0.54 || this.timeOfDay < 0.2) {
        this.timeOfDay = 0.24;
      }
    } else {
      // Continuous 180-second (3 minute) full cycle across all 6 Arabian phases
      this.timeOfDay += safeDt / DAY_CYCLE_SECONDS;
      if (this.timeOfDay >= 1.0) {
        this.timeOfDay -= 1.0;
        this.dayCount += 1;
      }
    }

    const phaseId = getDayPhaseFromTime(this.timeOfDay);

    // 2. Compute smooth Sun & Moon celestial arc:
    // t = 0.04 sunrise (horizon), t = 0.31 zenith noon, t = 0.62 sunset (horizon), t = 0.86 midnight nadir
    const solarAngle = (this.timeOfDay - 0.04) * Math.PI * 2;
    const sunElev = Math.sin(solarAngle); // +1 at noon, -1 at midnight
    const sunAzim = Math.cos(solarAngle);
    this.sunDir.set(-sunAzim * 0.84, sunElev * 0.92, -0.44 - sunAzim * 0.14).normalize();

    // Moon rises opposite the sun with slight seasonal declination tilt so it shines high across night sky
    this.moonDir.set(sunAzim * 0.78, -sunElev * 0.88 + 0.08, 0.42 + sunAzim * 0.12).normalize();

    const nightFactor = clamp(smoothstep01((-this.sunDir.y + 0.12) / 0.34), 0, 1);

    // 3. Scheduled 2-Day Sandstorm (غبار / عجاج): triggers automatically every even day (dayCount % 2 === 0)
    // during الظهر / العصر (timeOfDay 0.28..0.52 -> ~6s ramp-in, ~32s peak, ~6s fade-out)
    let targetSandstorm = 0;
    let targetRain = 0;

    if (this.preset === 'rain') {
      targetRain = 1.0;
    } else if (this.preset === 'sandstorm') {
      targetSandstorm = 1.0;
    } else if (this.preset === 'auto') {
      if (this.dayCount % 2 === 0 && this.timeOfDay >= 0.28 && this.timeOfDay <= 0.52) {
        const rampIn = smoothstep01((this.timeOfDay - 0.28) / 0.036);
        const fadeOut = 1 - smoothstep01((this.timeOfDay - 0.484) / 0.036);
        targetSandstorm = clamp(Math.min(rampIn, fadeOut), 0, 1);
      }
    }

    const weatherAlpha = 1 - Math.exp(-1.2 * safeDt);
    this.rainIntensity += (targetRain - this.rainIntensity) * weatherAlpha;
    this.sandstormIntensity += (targetSandstorm - this.sandstormIntensity) * weatherAlpha;
    if (this.rainIntensity < 0.004 && targetRain === 0) this.rainIntensity = 0;
    if (this.sandstormIntensity < 0.004 && targetSandstorm === 0) this.sandstormIntensity = 0;

    // 4. Update Starfield Dome & Moon Disc/Halo (occluded by rain, sandstorm & dimmed inside منظار)
    const skyClarity = clamp(
      (1 - this.rainIntensity * 0.88) * (1 - this.sandstormIntensity * 0.94),
      0,
      1,
    );
    const scopeAtten = this.isScoped ? 0.35 : 1.0;
    const starVis = smoothstep01((nightFactor - 0.28) / 0.55) * skyClarity * scopeAtten;

    this.starPoints.position.set(focusX, 0, focusZ);
    this.starUniforms.uTime.value = elapsedSeconds;
    this.starUniforms.uOpacity.value = starVis;
    this.starPoints.visible = starVis > 0.01;

    const moonAbove = smoothstep01((this.moonDir.y + 0.02) / 0.22);
    const moonVis = smoothstep01((nightFactor - 0.18) / 0.5) * moonAbove * skyClarity * scopeAtten;
    this.moonGroup.position
      .copy(this.moonDir)
      .multiplyScalar(780)
      .add(new THREE.Vector3(focusX, 0, focusZ));
    this.moonDiscMat.opacity = moonVis * 0.95;
    this.moonHaloMat.opacity = moonVis * 0.52;
    this.moonGroup.visible = moonVis > 0.01;

    // 5. Update Falling Rain Streaks (`مطر`, hidden inside منظار)
    const showRain = this.rainIntensity > 0.02 && !this.isScoped;
    this.rainLines.visible = showRain;
    if (showRain) {
      this.rainMat.opacity = clamp(this.rainIntensity * 0.44, 0, 0.48);
      const posArr = (this.rainGeo.attributes.position as THREE.BufferAttribute).array as Float32Array;
      const windX = 3.2;
      const windZ = 1.4;
      const halfSpan = 21;

      for (let i = 0; i < this.rainCount; i++) {
        const d = this.rainDrops[i];
        d.x += windX * safeDt;
        d.y -= d.speedY * safeDt;
        d.z += windZ * safeDt;

        // Keep drops wrapped smoothly inside the 42m box around the player
        if (d.x - focusX > halfSpan) d.x -= halfSpan * 2;
        if (d.x - focusX < -halfSpan) d.x += halfSpan * 2;
        if (d.z - focusZ > halfSpan) d.z -= halfSpan * 2;
        if (d.z - focusZ < -halfSpan) d.z += halfSpan * 2;

        if (d.y < focusY - 4 || d.y > focusY + 24) {
          d.x = focusX + (Math.random() - 0.5) * halfSpan * 2;
          d.z = focusZ + (Math.random() - 0.5) * halfSpan * 2;
          d.y = focusY + 14 + Math.random() * 10;
        }

        const base = i * 6;
        posArr[base] = d.x;
        posArr[base + 1] = d.y;
        posArr[base + 2] = d.z;
        posArr[base + 3] = d.x - windX * 0.032 * d.len;
        posArr[base + 4] = d.y + d.len;
        posArr[base + 5] = d.z - windZ * 0.032 * d.len;
      }
      (this.rainGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }

    // 6. Update Directional Blowing Sand Streaks (`غبار / عجاج`, clamped gently in منظار so optics stay usable)
    const showSand = this.sandstormIntensity > 0.03;
    this.sandMesh.visible = showSand;
    if (showSand) {
      this.sandMat.opacity = clamp(
        this.sandstormIntensity * (this.isScoped ? 0.08 : 0.34),
        0,
        0.36,
      );
      const halfSpan = 29;
      const windDirX = 0.91;
      const windDirZ = 0.41;
      const windYaw = Math.atan2(windDirX, windDirZ);

      for (let i = 0; i < this.sandCount; i++) {
        const s = this.sandSlots[i];
        const v = s.speed * (0.55 + this.sandstormIntensity * 0.65);
        s.x += windDirX * v * safeDt;
        s.z += windDirZ * v * safeDt;

        if (s.x - focusX > halfSpan) s.x -= halfSpan * 2;
        if (s.x - focusX < -halfSpan) s.x += halfSpan * 2;
        if (s.z - focusZ > halfSpan) s.z -= halfSpan * 2;
        if (s.z - focusZ < -halfSpan) s.z += halfSpan * 2;

        const floorY = sampleDuneHeight(s.x, s.z);
        const yWorld = floorY + s.y + Math.sin(elapsedSeconds * 2.4 + s.phase) * 0.45;

        this.tmpDummy.position.set(s.x, yWorld, s.z);
        this.tmpDummy.rotation.set(0, windYaw + Math.PI * 0.5, 0.06);
        this.tmpDummy.scale.set(
          s.scaleX * (0.8 + this.sandstormIntensity * 0.65),
          s.scaleY * (0.7 + this.sandstormIntensity * 0.5),
          1,
        );
        this.tmpDummy.updateMatrix();
        this.sandMesh.setMatrixAt(i, this.tmpDummy.matrix);
      }
      this.sandMesh.instanceMatrix.needsUpdate = true;
    }

    // 7. Auto-headlights recommendation & Arabic weather label
    const isLowLightPhase =
      phaseId === 'sunset' || phaseId === 'dusk' || phaseId === 'night' || phaseId === 'dawn';
    const autoHeadlightsRecommended =
      isLowLightPhase || this.rainIntensity > 0.25 || this.sandstormIntensity > 0.32;

    const windBuffet =
      this.sandstormIntensity > 0.12
        ? clamp(
            this.sandstormIntensity * (0.65 + 0.35 * Math.sin(elapsedSeconds * 2.3)),
            0,
            1,
          )
        : 0;

    let weatherLabelAr = 'صافي';
    if (this.sandstormIntensity > 0.22) weatherLabelAr = 'عجاج / غبار';
    else if (this.rainIntensity > 0.22) weatherLabelAr = 'مطر';
    else if (nightFactor > 0.65) weatherLabelAr = 'ليل صافي';

    return {
      preset: this.preset,
      dayCount: this.dayCount,
      timeOfDay: this.timeOfDay,
      phaseId,
      phaseLabelAr: PHASE_LABELS_AR[phaseId],
      rainIntensity: this.rainIntensity,
      sandstormIntensity: this.sandstormIntensity,
      nightFactor,
      sunDir: this.sunDir,
      moonDir: this.moonDir,
      autoHeadlightsRecommended,
      windBuffet,
      weatherLabelAr,
    };
  }

  public dispose(): void {
    this.scene.remove(this.starPoints, this.moonGroup, this.rainLines, this.sandMesh);
    for (const d of this.disposables) d.dispose();
  }
}
