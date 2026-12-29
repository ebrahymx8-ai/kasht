import * as THREE from 'three';
import { clamp, sampleDuneHeight, WORKSHOP_ZONE } from '../lib/terrain.ts';
import { getHarmonizedDustColorHex } from './desertEnvironment.ts';
import {
  getSoftRadialMaskTexture,
  getWindStreakMaskTexture,
  RainSplashParticlePool,
} from './particlePool.ts';

export type WeatherPreset = 'auto' | 'sun' | 'rain' | 'night' | 'sandstorm' | 'dust_tornado';
export type DayPhaseId = 'dawn' | 'noon' | 'afternoon' | 'sunset' | 'dusk' | 'night';
export type TornadoPhase = 'idle' | 'warning' | 'ramp_up' | 'active' | 'fade_out';

export interface DustTornadoConfig {
  /** Enables recurring scheduled dust_tornado cycles (default true) */
  enabled: boolean;
  /** Interval between scheduled dust_tornado events in seconds (default 360s = 6 minutes) */
  intervalSeconds: number;
  /** Ramp-up duration in seconds (default 10s) */
  rampUpSeconds: number;
  /** Minimum active hold duration in seconds (default 35s) */
  minHoldSeconds: number;
  /** Maximum active hold duration in seconds (default 60s) */
  maxHoldSeconds: number;
  /** Fade-out duration in seconds (default 12s) */
  fadeOutSeconds: number;
  /** Pre-impact warning lead window in seconds (default 20s) */
  warningLeadSeconds: number;
  /** Storm visual & crosswind intensity multiplier (0.6 = light, 1.0 = normal, 1.4 = intense) */
  intensityScale: number;
  /** Optional procedural WebAudio desert wind/vortex rumble cue */
  audioEnabled: boolean;
}

export const DEFAULT_DUST_TORNADO_CONFIG: DustTornadoConfig = {
  enabled: true,
  intervalSeconds: 360,
  rampUpSeconds: 10,
  minHoldSeconds: 35,
  maxHoldSeconds: 60,
  fadeOutSeconds: 12,
  warningLeadSeconds: 20,
  intensityScale: 1.0,
  audioEnabled: true,
};

export interface RoomWeatherSyncState {
  preset: WeatherPreset;
  dayCount: number;
  timeOfDay: number;
  tornadoPhase: TornadoPhase;
  tornadoCycleTimer: number;
  tornadoPhaseTimer: number;
  tornadoHoldDuration: number;
  tornadoSeed: number;
  tornadoOriginX: number;
  tornadoOriginZ: number;
  tornadoDirX: number;
  tornadoDirZ: number;
  updatedAt: number;
}

export interface WeatherSnapshot {
  preset: WeatherPreset;
  dayCount: number;
  /** 0..1 continuous day progress (180s full cycle) */
  timeOfDay: number;
  phaseId: DayPhaseId;
  phaseLabelAr: string;
  /** 0..1 active rain intensity */
  rainIntensity: number;
  /** 0..1 active sandstorm (غبار / عجاج) intensity (includes dust_tornado storm haze) */
  sandstormIntensity: number;
  /** 0..1.35 low-lying drifting sand (سافي) intensity across dune crests & troughs */
  safiIntensity: number;
  /** 0..1.4 active dust_tornado vortex & gust intensity */
  tornadoIntensity: number;
  /** Current dust_tornado state machine phase */
  tornadoPhase: TornadoPhase;
  /** Seconds until next scheduled dust_tornado ramp-up (0 while active) */
  tornadoSecondsUntilImpact: number;
  /** Seconds remaining in active/ramp/fade dust_tornado event (0 while idle/warning) */
  tornadoSecondsRemaining: number;
  /** One-shot warning / impact toast string when entering warning or impact */
  tornadoWarningToast: string | null;
  /** Normalized world XZ wind direction vector for physics crosswind & particle streaks */
  windDirX: number;
  windDirZ: number;
  /** 0..1.4 gusting directional crosswind strength */
  windStrength: number;
  /** Current world position of the swirling vortex column (null if inactive) */
  vortexWorldPos: { x: number; z: number } | null;
  /** 0..1 night darkness factor (0 = daytime, 1 = deep night) */
  nightFactor: number;
  /** Sun normalized direction vector (world space) */
  sunDir: THREE.Vector3;
  /** Moon normalized direction vector (world space) */
  moonDir: THREE.Vector3;
  /** True during المغرب / العشا / الليل / الفجر, rain, عجاج, or dust_tornado */
  autoHeadlightsRecommended: boolean;
  /** 0..1 subtle wind camera buffeting during عجاج / dust_tornado */
  windBuffet: number;
  /** Arabic label of current active weather condition */
  weatherLabelAr: string;
  /** Active tornado frequency/intensity/audio configuration */
  tornadoConfig: DustTornadoConfig;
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

function seededUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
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

/**
 * Soft multi-strand windblown sand-drift ("سافي") streak texture.
 * Alpha reaches strict 0.0 well inside all four borders so quads never show hard edges.
 */
function createSafiStreakTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, w, h);

    // Layered soft elliptical filaments simulating fine drifting sand ribbons
    const strands: Array<[number, number, number, number, number]> = [
      [w * 0.5, h * 0.5, w * 0.46, h * 0.34, 0.52],
      [w * 0.42, h * 0.42, w * 0.34, h * 0.2, 0.38],
      [w * 0.58, h * 0.57, w * 0.35, h * 0.21, 0.36],
      [w * 0.36, h * 0.62, w * 0.26, h * 0.14, 0.24],
      [w * 0.64, h * 0.38, w * 0.25, h * 0.14, 0.24],
    ];
    for (const [cx, cy, rx, ry, peakAlpha] of strands) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, ry / rx);
      const grad = ctx.createRadialGradient(0, 0, 1, 0, 0, rx);
      grad.addColorStop(0, `rgba(255, 248, 236, ${peakAlpha})`);
      grad.addColorStop(0.45, `rgba(248, 232, 206, ${(peakAlpha * 0.52).toFixed(3)})`);
      grad.addColorStop(0.82, `rgba(235, 210, 175, ${(peakAlpha * 0.14).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(225, 195, 155, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(-rx, -rx, rx * 2, rx * 2);
      ctx.restore();
    }

    // Apply smooth elliptical border-zeroing vignette via destination-in
    ctx.globalCompositeOperation = 'destination-in';
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(1, h / w);
    const maskGrad = ctx.createRadialGradient(0, 0, w * 0.1, 0, 0, w * 0.48);
    maskGrad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    maskGrad.addColorStop(0.65, 'rgba(255, 255, 255, 0.85)');
    maskGrad.addColorStop(0.92, 'rgba(255, 255, 255, 0.18)');
    maskGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = maskGrad;
    ctx.fillRect(-w * 0.5, -w * 0.5, w, w);
    ctx.restore();
    ctx.globalCompositeOperation = 'source-over';
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Soft feathered wind-elongated sand grain speck for low-altitude saltating سافي */
function createSafiGrainTexture(): THREE.CanvasTexture {
  const w = 64;
  const h = 32;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(1, h / w);
    const grad = ctx.createRadialGradient(0, 0, 1, 0, 0, w * 0.46);
    grad.addColorStop(0, 'rgba(255, 248, 234, 0.92)');
    grad.addColorStop(0.45, 'rgba(244, 224, 192, 0.46)');
    grad.addColorStop(1, 'rgba(225, 195, 155, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(-w * 0.5, -w * 0.5, w, w);
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Lightweight procedural WebAudio desert wind & dust-vortex cue (zero external audio files).
 * Safely unlocks on first user pointer/keyboard gesture and disposes cleanly on unmount.
 */
class TornadoAudioCue {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private rumbleOsc: OscillatorNode | null = null;
  private rumbleGain: GainNode | null = null;
  private unlocked = false;
  private disposed = false;

  private readonly onUserGesture = (): void => {
    this.unlocked = true;
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  };

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.onUserGesture, { passive: true });
      window.addEventListener('keydown', this.onUserGesture, { passive: true });
    }
  }

  private ensureGraph(): void {
    if (this.ctx || this.disposed || !this.unlocked || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      // Looping 2-second brown/pink desert wind noise buffer
      const bufLen = ctx.sampleRate * 2;
      const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      let lastOut = 0;
      for (let i = 0; i < bufLen; i++) {
        const white = Math.random() * 2 - 1;
        lastOut = (lastOut + 0.03 * white) / 1.03;
        data[i] = clamp(lastOut * 3.1, -1, 1);
      }

      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;

      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 340;
      windFilter.Q.value = 0.85;

      const masterGain = ctx.createGain();
      masterGain.gain.value = 0;

      // Subtle sub-bass swirling vortex rumble
      const rumbleOsc = ctx.createOscillator();
      rumbleOsc.type = 'triangle';
      rumbleOsc.frequency.value = 56;

      const rumbleGain = ctx.createGain();
      rumbleGain.gain.value = 0;

      noiseSrc.connect(windFilter);
      windFilter.connect(masterGain);
      rumbleOsc.connect(rumbleGain);
      rumbleGain.connect(masterGain);
      masterGain.connect(ctx.destination);

      noiseSrc.start();
      rumbleOsc.start();

      this.ctx = ctx;
      this.masterGain = masterGain;
      this.windFilter = windFilter;
      this.rumbleOsc = rumbleOsc;
      this.rumbleGain = rumbleGain;
    } catch {
      // Ignore WebAudio restrictions cleanly
    }
  }

  public update(intensity: number, gustWave: number, enabled: boolean): void {
    if (this.disposed) return;
    if (!enabled || intensity <= 0.015) {
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2);
      }
      return;
    }

    this.ensureGraph();
    if (!this.ctx || !this.masterGain || !this.windFilter || !this.rumbleOsc || !this.rumbleGain) {
      return;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    const now = this.ctx.currentTime;
    const clampedInt = clamp(intensity, 0, 1.4);
    this.masterGain.gain.setTargetAtTime(clampedInt * 0.14, now, 0.18);
    this.windFilter.frequency.setTargetAtTime(240 + clampedInt * 320 + gustWave * 140, now, 0.15);
    this.rumbleOsc.frequency.setTargetAtTime(48 + clampedInt * 20 + gustWave * 8, now, 0.2);
    this.rumbleGain.gain.setTargetAtTime(clampedInt * 0.22, now, 0.2);
  }

  public dispose(): void {
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.onUserGesture);
      window.removeEventListener('keydown', this.onUserGesture);
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.windFilter = null;
      this.rumbleOsc = null;
      this.rumbleGain = null;
    }
  }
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

interface AirborneSandGrain {
  x: number;
  y: number;
  z: number;
  speed: number;
  phase: number;
}

interface SafiSheetSlot {
  x: number;
  z: number;
  baseClearance: number;
  speed: number;
  scaleX: number;
  scaleY: number;
  rollTilt: number;
  phase: number;
}

interface SafiGrainSlot {
  x: number;
  z: number;
  speed: number;
  maxHop: number;
  hopFreq: number;
  scaleX: number;
  scaleY: number;
  phase: number;
}

interface VortexDebrisSlot {
  angle: number;
  heightNorm: number;
  radiusOffset: number;
  angularSpeed: number;
  riseSpeed: number;
}

interface VortexShellLayer {
  mesh: THREE.Mesh;
  uniforms: {
    uTime: { value: number };
    uOpacity: { value: number };
    uNightFactor: { value: number };
    uColorCore: { value: THREE.Color };
    uColorEdge: { value: THREE.Color };
    uSwirlSpeed: { value: number };
    uNoiseScale: { value: number };
    uBendAmp: { value: number };
  };
}

/**
 * Creates a soft-edged, noise-distorted swirling dust funnel shell (zero boxy/sharp cylinder edges).
 */
function createVortexFunnelLayer(
  topRadius: number,
  bottomRadius: number,
  height: number,
  radialSegments: number,
  heightSegments: number,
  swirlSpeed: number,
  noiseScale: number,
  bendAmp: number,
  colorCoreHex: string,
  colorEdgeHex: string,
): { layer: VortexShellLayer; geo: THREE.BufferGeometry; mat: THREE.ShaderMaterial } {
  const geo = new THREE.CylinderGeometry(
    topRadius,
    bottomRadius,
    height,
    radialSegments,
    heightSegments,
    true,
  );
  // Shift geometry so y = 0 sits at the ground base and y = height at the cloud top
  geo.translate(0, height * 0.5, 0);

  const uniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uNightFactor: { value: 0 },
    uColorCore: { value: new THREE.Color(colorCoreHex) },
    uColorEdge: { value: new THREE.Color(colorEdgeHex) },
    uSwirlSpeed: { value: swirlSpeed },
    uNoiseScale: { value: noiseScale },
    uBendAmp: { value: bendAmp },
  };

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uSwirlSpeed;
      uniform float uBendAmp;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying float vHeightT;

      void main() {
        vUv = uv;
        float h = clamp(uv.y, 0.0, 1.0);
        vHeightT = h;

        // Graceful trumpet flare (narrow agile base -> sweeping wide dusty crown)
        float flare = 0.72 + 0.56 * pow(h, 1.45);
        vec3 p = position;
        p.x *= flare;
        p.z *= flare;

        // Organic helical S-curve sway along the column height
        float swayPhase = h * 3.6 - uTime * (1.35 * uSwirlSpeed);
        p.x += sin(swayPhase) * uBendAmp * (0.2 + 0.8 * h);
        p.z += cos(swayPhase * 0.85 + 1.1) * uBendAmp * (0.2 + 0.8 * h);

        // Subtle radial breathing turbulence
        float ripple = sin(atan(p.z, p.x) * 4.0 + h * 9.0 - uTime * 3.8 * uSwirlSpeed);
        p.xz += normalize(p.xz + vec2(1e-4)) * ripple * (0.45 + h * 1.4);

        vec4 worldPos = modelMatrix * vec4(p, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uNightFactor;
      uniform vec3 uColorCore;
      uniform vec3 uColorEdge;
      uniform float uSwirlSpeed;
      uniform float uNoiseScale;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying float vHeightT;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float valueNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float val = 0.0;
        float amp = 0.55;
        for (int i = 0; i < 4; i++) {
          val += amp * valueNoise(p);
          p = p * 2.03 + vec2(7.1, 3.7);
          amp *= 0.5;
        }
        return val;
      }

      void main() {
        // Helical scrolling UV noise (seamless around circumference via polar-wrapped streaks)
        float angle = vUv.x * 6.2831853;
        float spin = uTime * uSwirlSpeed;
        vec2 swirlUv = vec2(
          sin(angle + vHeightT * 5.2 - spin * 1.9) * uNoiseScale,
          vHeightT * (uNoiseScale * 2.1) - spin * 0.65
        );
        vec2 swirlUv2 = vec2(
          cos(angle - vHeightT * 3.8 + spin * 1.2) * (uNoiseScale * 1.35),
          vHeightT * (uNoiseScale * 3.2) - spin * 1.15
        );

        float n1 = fbm(swirlUv);
        float n2 = fbm(swirlUv2);
        float dustDensity = smoothstep(0.24, 0.84, n1 * 0.62 + n2 * 0.48);

        // Soft silhouette Fresnel fade so cylinder sides NEVER look sharp, boxy, or rim-hard
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndv = abs(dot(normalize(vWorldNormal), viewDir));
        float edgeFeather = pow(smoothstep(0.08, 0.68, ndv), 1.25);

        // Smooth top & bottom vertical feathering into dunes and desert sky (zero dark top cap)
        float bottomFade = smoothstep(0.0, 0.16, vHeightT);
        float topFade = pow(1.0 - smoothstep(0.44, 0.98, vHeightT), 1.4);

        float alpha = dustDensity * edgeFeather * bottomFade * topFade * uOpacity;
        if (alpha < 0.004) discard;

        vec3 dayCol = mix(uColorCore, uColorEdge, clamp(vHeightT * 0.72 + n2 * 0.35, 0.0, 1.0));
        vec3 nightCol = dayCol * vec3(0.32, 0.36, 0.46);
        vec3 col = mix(dayCol, nightCol, clamp(uNightFactor * 0.78, 0.0, 0.78));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return { layer: { mesh, uniforms }, geo, mat };
}

/**
 * Manages the 3-minute Arabian desert day/night cycle (`dayCount`, 6 phases), crisp twinkling
 * starfield dome, moon disc & halo, rain droplet streaks (`مطر`), scheduled 2-day sandstorms,
 * AND the recurring 6-minute (360s) host-authoritative `dust_tornado` sandstorm vortex event
 * with multi-layered swirling funnel shaders, airborne sand particles, camera-tied wind streaks,
 * crosswind physics vectors, HUD countdown/warnings, and optional procedural WebAudio cue.
 */
const SAND_DAY_STREAK_COLOR = new THREE.Color('#d8a368');
const SAND_NIGHT_STREAK_COLOR = new THREE.Color('#384254');
const AIRBORNE_DAY_COLOR = new THREE.Color('#dfb076');
const AIRBORNE_NIGHT_COLOR = new THREE.Color('#3b4658');

export class DesertWeatherSystem {
  private readonly scene: THREE.Scene;
  private preset: WeatherPreset = 'auto';
  private dayCount = 1;
  // Start in late العصر (golden hour) so initial scene looks iconic, then cycles through sunset -> night -> dawn -> noon
  private timeOfDay = 0.46;
  private rainIntensity = 0;
  private sandstormIntensity = 0;
  private safiIntensity = 0;
  private isScoped = false;

  // Recurring 6-minute (360s) dust_tornado state machine
  private tornadoConfig: DustTornadoConfig = { ...DEFAULT_DUST_TORNADO_CONFIG };
  private tornadoPhase: TornadoPhase = 'idle';
  private tornadoCycleTimer = 0;
  private tornadoPhaseTimer = 0;
  private tornadoHoldDuration = 46;
  private tornadoSeed = 17;
  private tornadoIntensity = 0;
  private tornadoOriginX = 64;
  private tornadoOriginZ = -58;
  private tornadoDirX = -0.86;
  private tornadoDirZ = 0.51;
  private warningToastDispatched = false;
  private impactToastDispatched = false;
  private pendingToast: string | null = null;

  // Optional procedural WebAudio wind/vortex rumble cue
  private readonly audioCue = new TornadoAudioCue();

  // Celestial objects (starfield dome + moon disc & atmospheric halo)
  private readonly starPoints: THREE.Points;
  private readonly starUniforms: {
    uTime: { value: number };
    uOpacity: { value: number };
  };
  private readonly moonGroup: THREE.Group;
  private readonly moonDiscMat: THREE.SpriteMaterial;
  private readonly moonHaloMat: THREE.SpriteMaterial;

  // Rain streaks (420 slanted line segments in camera/focus volume) + wet-ground splash rings/droplets
  private readonly rainCount = 420;
  private readonly rainDrops: RainDropSlot[] = [];
  private readonly rainGeo: THREE.BufferGeometry;
  private readonly rainMat: THREE.LineBasicMaterial;
  private readonly rainLines: THREE.LineSegments;
  private readonly rainSplashes: RainSplashParticlePool;

  // Wind-driven blowing sand streak pool (260 soft radial InstancedMesh streaks tied to focus/camera)
  private readonly sandCount = 260;
  private readonly sandSlots: SandStreakSlot[] = [];
  private readonly sandGeo: THREE.PlaneGeometry;
  private readonly sandMat: THREE.MeshBasicMaterial;
  private readonly sandMesh: THREE.InstancedMesh;

  // Dense camera-tied airborne sand particle cloud (420 soft radial grains, single draw call)
  private readonly airborneCount = 420;
  private readonly airborneGrains: AirborneSandGrain[] = [];
  private readonly airborneGeo: THREE.BufferGeometry;
  private readonly airborneMat: THREE.PointsMaterial;
  private readonly airbornePoints: THREE.Points;

  // Low-lying ground-hugging drifting sand ("سافي") ribbons + skimming sand grains
  private readonly safiSheetCount = 175;
  private readonly safiSheets: SafiSheetSlot[] = [];
  private readonly safiSheetGeo: THREE.PlaneGeometry;
  private readonly safiSheetUniforms: {
    uMap: { value: THREE.Texture };
    uTime: { value: number };
    uOpacity: { value: number };
    uNightFactor: { value: number };
    uCameraPos: { value: THREE.Vector3 };
    uFocusPos: { value: THREE.Vector3 };
    uWorkshopPos: { value: THREE.Vector2 };
    uWorkshopRadius: { value: number };
    uColorLight: { value: THREE.Color };
    uColorWarm: { value: THREE.Color };
  };
  private readonly safiSheetMat: THREE.ShaderMaterial;
  private readonly safiSheetMesh: THREE.InstancedMesh;

  private readonly safiGrainCount = 220;
  private readonly safiGrains: SafiGrainSlot[] = [];
  private readonly safiGrainGeo: THREE.PlaneGeometry;
  private readonly safiGrainUniforms: {
    uMap: { value: THREE.Texture };
    uOpacity: { value: number };
    uNightFactor: { value: number };
    uCameraPos: { value: THREE.Vector3 };
    uFocusPos: { value: THREE.Vector3 };
    uWorkshopPos: { value: THREE.Vector2 };
    uWorkshopRadius: { value: number };
    uColor: { value: THREE.Color };
  };
  private readonly safiGrainMat: THREE.ShaderMaterial;
  private readonly safiGrainMesh: THREE.InstancedMesh;

  // Multi-layered swirling dust_tornado vortex assembly (3 concentric funnel layers + ground collar + debris spiral)
  private readonly vortexGroup: THREE.Group;
  private readonly vortexLayers: VortexShellLayer[] = [];
  private readonly vortexCollarUniforms: {
    uTime: { value: number };
    uOpacity: { value: number };
    uNightFactor: { value: number };
  };
  private readonly vortexDebrisCount = 280;
  private readonly vortexDebris: VortexDebrisSlot[] = [];
  private readonly vortexDebrisGeo: THREE.BufferGeometry;
  private readonly vortexDebrisMat: THREE.PointsMaterial;
  private readonly vortexDebrisPoints: THREE.Points;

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
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const sinPhi = 0.08 + v * 0.92;
      const cosPhi = Math.sqrt(Math.max(0, 1 - sinPhi * sinPhi));
      const r = 840;

      starPositions[i * 3] = Math.cos(theta) * cosPhi * r;
      starPositions[i * 3 + 1] = sinPhi * r;
      starPositions[i * 3 + 2] = Math.sin(theta) * cosPhi * r;

      starSizes[i] = 1.6 + Math.pow(Math.random(), 2.2) * 3.4;
      starPhases[i] = Math.random() * Math.PI * 2;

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
    this.rainSplashes = new RainSplashParticlePool(scene);

    // 4. Directional Blowing Sand Streaks (InstancedMesh soft radial ribbons tied to camera/focus)
    const streakTex = getWindStreakMaskTexture();
    this.sandGeo = new THREE.PlaneGeometry(4.6, 0.92);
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
        y: 0.5 + Math.random() * 11.5,
        z: (Math.random() - 0.5) * 58,
        speed: 20 + Math.random() * 14,
        scaleX: 0.7 + Math.random() * 1.25,
        scaleY: 0.55 + Math.random() * 0.85,
        phase: Math.random() * Math.PI * 2,
      });
    }
    scene.add(this.sandMesh);
    this.disposables.push(this.sandGeo, this.sandMat);

    // 5. Dense Airborne Sand Grain Particle Cloud (camera-tied mobile-friendly Points using shared soft radial mask)
    const puffTex = getSoftRadialMaskTexture();
    const airbornePos = new Float32Array(this.airborneCount * 3);
    for (let i = 0; i < this.airborneCount; i++) {
      this.airborneGrains.push({
        x: (Math.random() - 0.5) * 46,
        y: 0.3 + Math.random() * 14,
        z: (Math.random() - 0.5) * 46,
        speed: 14 + Math.random() * 16,
        phase: Math.random() * Math.PI * 2,
      });
    }
    this.airborneGeo = new THREE.BufferGeometry();
    this.airborneGeo.setAttribute('position', new THREE.BufferAttribute(airbornePos, 3));
    this.airborneMat = new THREE.PointsMaterial({
      map: puffTex,
      color: '#dfb076',
      size: 0.65,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.airbornePoints = new THREE.Points(this.airborneGeo, this.airborneMat);
    this.airbornePoints.frustumCulled = false;
    this.airbornePoints.renderOrder = 4;
    this.airbornePoints.visible = false;
    scene.add(this.airbornePoints);
    this.disposables.push(this.airborneGeo, this.airborneMat);

    // 5b. Low-Lying Ground-Hugging Drifting Sand ("سافي") Feathered Sheet Ribbons + Skimming Grains
    const baseDustColor = new THREE.Color(getHarmonizedDustColorHex());
    const safiLightColor = baseDustColor.clone().lerp(new THREE.Color('#f2d6ae'), 0.38);
    const safiWarmColor = baseDustColor.clone().lerp(new THREE.Color('#c88b55'), 0.25);

    const safiStreakTex = createSafiStreakTexture();
    this.safiSheetGeo = new THREE.PlaneGeometry(7.8, 1.38, 8, 1);
    // Lay ribbon gently flat along XZ (width along X = wind axis, thickness across Z) with slight crest arch
    this.safiSheetGeo.rotateX(-Math.PI * 0.5);
    const sPosAttr = this.safiSheetGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < sPosAttr.count; i++) {
      const lx = sPosAttr.getX(i);
      const u = clamp((lx + 3.9) / 7.8, 0, 1);
      const arch = Math.sin(u * Math.PI) * 0.16;
      sPosAttr.setY(i, sPosAttr.getY(i) + arch);
    }
    sPosAttr.needsUpdate = true;

    const safiSeedArr = new Float32Array(this.safiSheetCount * 2);
    for (let i = 0; i < this.safiSheetCount; i++) {
      this.safiSheets.push({
        x: (Math.random() - 0.5) * 96,
        z: (Math.random() - 0.5) * 96,
        baseClearance: 0.15 + Math.random() * 0.44,
        speed: 10.5 + Math.random() * 11.5,
        scaleX: 0.78 + Math.random() * 1.12,
        scaleY: 0.72 + Math.random() * 0.95,
        rollTilt: 0.16 + Math.random() * 0.22,
        phase: Math.random() * Math.PI * 2,
      });
      safiSeedArr[i * 2] = Math.random() * Math.PI * 2;
      safiSeedArr[i * 2 + 1] = 0.65 + Math.random() * 0.35;
    }
    this.safiSheetGeo.setAttribute('aSafiSeed', new THREE.InstancedBufferAttribute(safiSeedArr, 2));

    this.safiSheetUniforms = {
      uMap: { value: safiStreakTex },
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uNightFactor: { value: 0 },
      uCameraPos: { value: new THREE.Vector3(0, 4, 10) },
      uFocusPos: { value: new THREE.Vector3(0, 0, 0) },
      uWorkshopPos: { value: new THREE.Vector2(WORKSHOP_ZONE.x, WORKSHOP_ZONE.z) },
      uWorkshopRadius: { value: WORKSHOP_ZONE.radius + 3.0 },
      uColorLight: { value: safiLightColor },
      uColorWarm: { value: safiWarmColor },
    };

    this.safiSheetMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      uniforms: this.safiSheetUniforms,
      vertexShader: /* glsl */ `
        attribute vec2 aSafiSeed;
        uniform float uTime;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec2 vSeed;

        void main() {
          vUv = uv;
          vSeed = aSafiSeed;
          vec3 p = position;
          // Gentle wind-whipped ripple along the ground-skimming sand veil
          float wave = sin(uv.x * 5.2 - uTime * 3.6 + aSafiSeed.x);
          p.y += wave * 0.085 * sin(uv.x * 3.14159265);
          vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uTime;
        uniform float uOpacity;
        uniform float uNightFactor;
        uniform vec3 uCameraPos;
        uniform vec3 uFocusPos;
        uniform vec2 uWorkshopPos;
        uniform float uWorkshopRadius;
        uniform vec3 uColorLight;
        uniform vec3 uColorWarm;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec2 vSeed;

        void main() {
          // Strict analytic feathered border mask -> mathematically 0.0 at all quad edges
          float edgeX = pow(sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265), 1.45);
          float edgeY = pow(sin(clamp(vUv.y, 0.0, 1.0) * 3.14159265), 1.65);
          float edgeMask = edgeX * edgeY;

          // Dual-layer flowing wisp sampling for organic drifting sand filaments
          vec2 uvA = vec2(fract(vUv.x - uTime * 0.42 + vSeed.x * 0.16), vUv.y);
          vec2 uvB = vec2(fract(vUv.x * 1.35 - uTime * 0.68 - vSeed.x * 0.23), clamp(vUv.y * 0.9 + 0.05, 0.0, 1.0));
          float wispA = texture2D(uMap, uvA).a;
          float wispB = texture2D(uMap, uvB).a;
          float wisp = clamp(wispA * 0.68 + wispB * 0.52, 0.0, 1.0);

          // Camera & vehicle/windshield proximity clear-zone: never render a bright flat sheet in front of the windshield or headlights
          float camDist = length(uCameraPos - vWorldPos);
          float focusDist = length(uFocusPos.xz - vWorldPos.xz);
          float nearFade = smoothstep(7.0, 18.0, camDist) * smoothstep(4.8, 11.8, focusDist);
          float farFade = 1.0 - smoothstep(32.0, 56.0, camDist);

          // Shelter inside enclosed workshop bay
          float wsDist = length(vWorldPos.xz - uWorkshopPos);
          float wsFade = smoothstep(uWorkshopRadius - 3.5, uWorkshopRadius + 4.5, wsDist);

          float alpha = wisp * edgeMask * nearFade * farFade * wsFade * vSeed.y * uOpacity;
          if (alpha < 0.004) discard;

          vec3 dayCol = mix(uColorWarm, uColorLight, clamp(wispA * 0.75 + 0.15, 0.0, 1.0));
          vec3 nightCol = dayCol * vec3(0.24, 0.29, 0.38);
          vec3 col = mix(dayCol, nightCol, clamp(uNightFactor * 0.88, 0.0, 0.88));
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.safiSheetMesh = new THREE.InstancedMesh(
      this.safiSheetGeo,
      this.safiSheetMat,
      this.safiSheetCount,
    );
    this.safiSheetMesh.frustumCulled = false;
    this.safiSheetMesh.renderOrder = 3;
    this.safiSheetMesh.visible = false;
    scene.add(this.safiSheetMesh);
    this.disposables.push(safiStreakTex, this.safiSheetGeo, this.safiSheetMat);

    // 5c. Low-Altitude Skimming Sand Grains (InstancedMesh saltating right above terrain heightmap)
    const safiGrainTex = createSafiGrainTexture();
    this.safiGrainGeo = new THREE.PlaneGeometry(0.48, 0.095);
    this.safiGrainGeo.rotateX(-Math.PI * 0.34);

    for (let i = 0; i < this.safiGrainCount; i++) {
      this.safiGrains.push({
        x: (Math.random() - 0.5) * 76,
        z: (Math.random() - 0.5) * 76,
        speed: 14.0 + Math.random() * 14.5,
        maxHop: 0.24 + Math.random() * 0.72,
        hopFreq: 2.8 + Math.random() * 3.8,
        scaleX: 0.65 + Math.random() * 1.15,
        scaleY: 0.7 + Math.random() * 0.85,
        phase: Math.random() * Math.PI * 2,
      });
    }

    this.safiGrainUniforms = {
      uMap: { value: safiGrainTex },
      uOpacity: { value: 0 },
      uNightFactor: { value: 0 },
      uCameraPos: { value: new THREE.Vector3(0, 4, 10) },
      uFocusPos: { value: new THREE.Vector3(0, 0, 0) },
      uWorkshopPos: { value: new THREE.Vector2(WORKSHOP_ZONE.x, WORKSHOP_ZONE.z) },
      uWorkshopRadius: { value: WORKSHOP_ZONE.radius + 2.5 },
      uColor: { value: safiLightColor.clone() },
    };

    this.safiGrainMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      uniforms: this.safiGrainUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uOpacity;
        uniform float uNightFactor;
        uniform vec3 uCameraPos;
        uniform vec3 uFocusPos;
        uniform vec2 uWorkshopPos;
        uniform float uWorkshopRadius;
        uniform vec3 uColor;
        varying vec2 vUv;
        varying vec3 vWorldPos;

        void main() {
          float texAlpha = texture2D(uMap, vUv).a;
          float camDist = length(uCameraPos - vWorldPos);
          float focusDist = length(uFocusPos.xz - vWorldPos.xz);
          float nearFade = smoothstep(5.4, 13.5, camDist) * smoothstep(3.8, 8.8, focusDist);
          float farFade = 1.0 - smoothstep(26.0, 46.0, camDist);
          float wsDist = length(vWorldPos.xz - uWorkshopPos);
          float wsFade = smoothstep(uWorkshopRadius - 3.0, uWorkshopRadius + 3.5, wsDist);

          float alpha = texAlpha * nearFade * farFade * wsFade * uOpacity;
          if (alpha < 0.005) discard;

          vec3 nightCol = uColor * vec3(0.26, 0.31, 0.42);
          vec3 col = mix(uColor, nightCol, clamp(uNightFactor * 0.85, 0.0, 0.85));
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.safiGrainMesh = new THREE.InstancedMesh(
      this.safiGrainGeo,
      this.safiGrainMat,
      this.safiGrainCount,
    );
    this.safiGrainMesh.frustumCulled = false;
    this.safiGrainMesh.renderOrder = 3;
    this.safiGrainMesh.visible = false;
    scene.add(this.safiGrainMesh);
    this.disposables.push(safiGrainTex, this.safiGrainGeo, this.safiGrainMat);

    // 6. Multi-Layered Swirling Dust Tornado Vortex Assembly
    this.vortexGroup = new THREE.Group();
    this.vortexGroup.name = 'desert_dust_tornado_vortex';
    this.vortexGroup.visible = false;

    const layerConfigs: Array<[number, number, number, number, number, number, number, number, string, string]> = [
      // Inner dense funnel core
      [14, 3.8, 76, 32, 24, 1.45, 2.4, 3.2, '#b97b42', '#d7a268'],
      // Mid swirling dust sheath (counter-phased noise & wider flare)
      [25, 7.6, 86, 32, 22, 1.05, 1.9, 4.4, '#c78a4e', '#e2b27c'],
      // Outer atmospheric sand veil (ultra-soft feathered envelope)
      [38, 13.5, 96, 28, 18, 0.72, 1.5, 5.6, '#d39a60', '#e8c092'],
    ];

    for (const cfg of layerConfigs) {
      const built = createVortexFunnelLayer(...cfg);
      this.vortexLayers.push(built.layer);
      this.vortexGroup.add(built.layer.mesh);
      this.disposables.push(built.geo, built.mat);
    }

    // Soft radial swirling ground-dust collar hugging the dunes beneath the funnel
    this.vortexCollarUniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uNightFactor: { value: 0 },
    };
    const collarGeo = new THREE.CircleGeometry(34, 40);
    collarGeo.rotateX(-Math.PI / 2);
    const collarMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: this.vortexCollarUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uOpacity;
        uniform float uNightFactor;
        varying vec2 vUv;
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          if (r > 1.0) discard;
          float ang = atan(p.y, p.x);
          float swirl = 0.5 + 0.5 * sin(ang * 4.0 - r * 11.0 + uTime * 3.2);
          float swirl2 = 0.5 + 0.5 * cos(ang * 7.0 + r * 8.0 - uTime * 4.1);
          float outerSoft = pow(smoothstep(1.0, 0.12, r), 1.65);
          float ring = outerSoft * (0.55 + 0.45 * smoothstep(0.0, 0.25, r));
          float alpha = ring * (0.55 + 0.45 * (swirl * 0.6 + swirl2 * 0.4)) * uOpacity;
          if (alpha < 0.004) discard;
          vec3 dayCol = mix(vec3(0.76, 0.53, 0.31), vec3(0.88, 0.69, 0.47), r);
          vec3 col = mix(dayCol, dayCol * vec3(0.34, 0.38, 0.48), clamp(uNightFactor * 0.78, 0.0, 0.78));
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const collarMesh = new THREE.Mesh(collarGeo, collarMat);
    collarMesh.position.y = 0.45;
    collarMesh.frustumCulled = false;
    collarMesh.renderOrder = 3;
    this.vortexGroup.add(collarMesh);
    this.disposables.push(collarGeo, collarMat);

    // Swirling vortex sand/debris particle spiral
    const debrisPos = new Float32Array(this.vortexDebrisCount * 3);
    for (let i = 0; i < this.vortexDebrisCount; i++) {
      this.vortexDebris.push({
        angle: Math.random() * Math.PI * 2,
        heightNorm: Math.random(),
        radiusOffset: 0.8 + Math.random() * 1.15,
        angularSpeed: 2.2 + Math.random() * 2.8,
        riseSpeed: 0.08 + Math.random() * 0.14,
      });
    }
    this.vortexDebrisGeo = new THREE.BufferGeometry();
    this.vortexDebrisGeo.setAttribute('position', new THREE.BufferAttribute(debrisPos, 3));
    this.vortexDebrisMat = new THREE.PointsMaterial({
      map: puffTex,
      color: '#e0af74',
      size: 2.6,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.vortexDebrisPoints = new THREE.Points(this.vortexDebrisGeo, this.vortexDebrisMat);
    this.vortexDebrisPoints.frustumCulled = false;
    this.vortexDebrisPoints.renderOrder = 4;
    this.vortexGroup.add(this.vortexDebrisPoints);
    this.disposables.push(this.vortexDebrisGeo, this.vortexDebrisMat);

    scene.add(this.vortexGroup);
  }

  public setPreset(preset: WeatherPreset): void {
    const prev = this.preset;
    this.preset = preset;
    if (preset === 'night') {
      this.timeOfDay = 0.86;
    } else if (preset === 'sun' && getDayPhaseFromTime(this.timeOfDay) === 'night') {
      this.timeOfDay = 0.42;
    } else if (preset === 'dust_tornado' && prev !== 'dust_tornado') {
      if (this.tornadoPhase === 'idle' || this.tornadoPhase === 'warning') {
        this.startTornadoEvent(0, 0);
      }
    } else if (prev === 'dust_tornado' && preset !== 'dust_tornado' && preset !== 'auto') {
      // Switching explicitly to sun/rain/night cleanly fades out an active forced tornado
      if (this.tornadoPhase === 'ramp_up' || this.tornadoPhase === 'active') {
        this.tornadoPhase = 'fade_out';
        this.tornadoPhaseTimer = 0;
      }
    }
  }

  public getPreset(): WeatherPreset {
    return this.preset;
  }

  public getTornadoConfig(): DustTornadoConfig {
    return { ...this.tornadoConfig };
  }

  public updateTornadoConfig(partial: Partial<DustTornadoConfig>): DustTornadoConfig {
    if (typeof partial.enabled === 'boolean') this.tornadoConfig.enabled = partial.enabled;
    if (typeof partial.intervalSeconds === 'number' && Number.isFinite(partial.intervalSeconds)) {
      this.tornadoConfig.intervalSeconds = clamp(partial.intervalSeconds, 30, 1800);
      if (this.tornadoCycleTimer >= this.tornadoConfig.intervalSeconds) {
        this.tornadoCycleTimer = Math.max(0, this.tornadoConfig.intervalSeconds - 15);
      }
    }
    if (typeof partial.intensityScale === 'number' && Number.isFinite(partial.intensityScale)) {
      this.tornadoConfig.intensityScale = clamp(partial.intensityScale, 0.35, 1.6);
    }
    if (typeof partial.audioEnabled === 'boolean') {
      this.tornadoConfig.audioEnabled = partial.audioEnabled;
    }
    return this.getTornadoConfig();
  }

  /** Immediately triggers a full dust_tornado lifecycle (ramp-up -> 35..60s active -> fade-out) */
  public triggerDustTornadoNow(focusX = 0, focusZ = 0): void {
    this.startTornadoEvent(focusX, focusZ);
  }

  private startTornadoEvent(focusX: number, focusZ: number): void {
    this.tornadoSeed += 1;
    const u1 = seededUnit(this.tornadoSeed * 1.7 + 3);
    const u2 = seededUnit(this.tornadoSeed * 2.9 + 11);
    const u3 = seededUnit(this.tornadoSeed * 4.3 + 23);

    this.tornadoHoldDuration = Math.round(
      this.tornadoConfig.minHoldSeconds +
        u1 * (this.tornadoConfig.maxHoldSeconds - this.tornadoConfig.minHoldSeconds),
    );
    this.tornadoPhase = 'ramp_up';
    this.tornadoPhaseTimer = 0;
    this.tornadoCycleTimer = this.tornadoConfig.intervalSeconds;
    this.warningToastDispatched = true;
    this.impactToastDispatched = false;

    // Pick a sweeping desert path offset ~48..70m away so the vortex moves across the dunes visibly
    // without parking directly over the player or blocking the enclosed workshop bay
    const sweepAngle = u2 * Math.PI * 2;
    this.tornadoDirX = Math.cos(sweepAngle);
    this.tornadoDirZ = Math.sin(sweepAngle);
    const perpX = -this.tornadoDirZ;
    const perpZ = this.tornadoDirX;
    const lateralSide = u3 > 0.5 ? 1 : -1;
    const lateralDist = 42 + u1 * 22;

    this.tornadoOriginX = focusX - this.tornadoDirX * 72 + perpX * lateralSide * lateralDist;
    this.tornadoOriginZ = focusZ - this.tornadoDirZ * 72 + perpZ * lateralSide * lateralDist;
    this.pendingToast = '🌪️ بدأ إعصار رملي (عجاج دوّار) — تمسّك بالقيادة وشغّل الدفرنس!';
    this.impactToastDispatched = true;
  }

  public exportSyncState(): RoomWeatherSyncState {
    return {
      preset: this.preset,
      dayCount: this.dayCount,
      timeOfDay: this.timeOfDay,
      tornadoPhase: this.tornadoPhase,
      tornadoCycleTimer: this.tornadoCycleTimer,
      tornadoPhaseTimer: this.tornadoPhaseTimer,
      tornadoHoldDuration: this.tornadoHoldDuration,
      tornadoSeed: this.tornadoSeed,
      tornadoOriginX: this.tornadoOriginX,
      tornadoOriginZ: this.tornadoOriginZ,
      tornadoDirX: this.tornadoDirX,
      tornadoDirZ: this.tornadoDirZ,
      updatedAt: Date.now(),
    };
  }

  /** Applies host-authoritative weather & dust_tornado cycle state on non-host co-op clients */
  public applyRemoteSyncState(sync: RoomWeatherSyncState): void {
    if (!sync || typeof sync.timeOfDay !== 'number') return;
    this.preset = sync.preset;
    this.dayCount = Math.max(1, Math.round(sync.dayCount || 1));
    this.timeOfDay = ((sync.timeOfDay % 1) + 1) % 1;
    const prevPhase = this.tornadoPhase;
    this.tornadoPhase = sync.tornadoPhase;
    this.tornadoCycleTimer = Math.max(0, sync.tornadoCycleTimer || 0);
    this.tornadoPhaseTimer = Math.max(0, sync.tornadoPhaseTimer || 0);
    this.tornadoHoldDuration = clamp(
      sync.tornadoHoldDuration || 45,
      this.tornadoConfig.minHoldSeconds,
      this.tornadoConfig.maxHoldSeconds,
    );
    this.tornadoSeed = sync.tornadoSeed || this.tornadoSeed;
    this.tornadoOriginX = Number.isFinite(sync.tornadoOriginX) ? sync.tornadoOriginX : 64;
    this.tornadoOriginZ = Number.isFinite(sync.tornadoOriginZ) ? sync.tornadoOriginZ : -58;
    this.tornadoDirX = Number.isFinite(sync.tornadoDirX) ? sync.tornadoDirX : -0.86;
    this.tornadoDirZ = Number.isFinite(sync.tornadoDirZ) ? sync.tornadoDirZ : 0.51;

    if (prevPhase !== 'warning' && sync.tornadoPhase === 'warning') {
      this.pendingToast = '⚠️ تحذير: إعصار رملي يقترب من الصحراء خلال ثوانٍ!';
    } else if (prevPhase !== 'ramp_up' && prevPhase !== 'active' && sync.tornadoPhase === 'ramp_up') {
      this.pendingToast = '🌪️ بدأ إعصار رملي (عجاج دوّار) — رياح جانبية قوية!';
    }
  }

  public setScopedMode(scoped: boolean): void {
    this.isScoped = scoped;
  }

  public setQualityBudget(scale: number): void {
    this.rainSplashes.setBudgetScale(scale);
    const safiRatio = clamp(scale, 0.45, 1.0);
    this.safiSheetMesh.count = Math.max(64, Math.round(this.safiSheetCount * safiRatio));
    this.safiGrainMesh.count = Math.max(80, Math.round(this.safiGrainCount * safiRatio));
    this.sandMesh.count = Math.max(100, Math.round(this.sandCount * safiRatio));
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    focusX: number,
    focusY: number,
    focusZ: number,
    isAuthoritative = true,
    cameraPos?: THREE.Vector3,
  ): WeatherSnapshot {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
    this.pendingToast = null;

    // 1. Advance 3-minute full day/night clock (held at selected sky only when preset forces night/sun)
    if (this.preset === 'night') {
      this.timeOfDay = 0.84 + 0.08 * Math.sin(elapsedSeconds * 0.04);
    } else if (this.preset === 'sun') {
      this.timeOfDay += safeDt / (DAY_CYCLE_SECONDS * 1.8);
      if (this.timeOfDay > 0.54 || this.timeOfDay < 0.2) {
        this.timeOfDay = 0.24;
      }
    } else {
      this.timeOfDay += safeDt / DAY_CYCLE_SECONDS;
      if (this.timeOfDay >= 1.0) {
        this.timeOfDay -= 1.0;
        this.dayCount += 1;
      }
    }

    const phaseId = getDayPhaseFromTime(this.timeOfDay);

    // 2. Compute smooth Sun & Moon celestial arc
    const solarAngle = (this.timeOfDay - 0.04) * Math.PI * 2;
    const sunElev = Math.sin(solarAngle);
    const sunAzim = Math.cos(solarAngle);
    this.sunDir.set(-sunAzim * 0.84, sunElev * 0.92, -0.44 - sunAzim * 0.14).normalize();
    this.moonDir.set(sunAzim * 0.78, -sunElev * 0.88 + 0.08, 0.42 + sunAzim * 0.12).normalize();

    const nightFactor = clamp(smoothstep01((-this.sunDir.y + 0.12) / 0.34), 0, 1);

    // 3. Recurring 6-Minute (360s) dust_tornado State Machine (10s ramp-up -> 35..60s hold -> 12s fade-out)
    const cfg = this.tornadoConfig;
    const autoTornadoAllowed = cfg.enabled && (this.preset === 'auto' || this.preset === 'dust_tornado');
    let rawTornadoIntensity = 0;
    let secondsUntilImpact = Math.max(0, cfg.intervalSeconds - this.tornadoCycleTimer);
    let secondsRemaining = 0;

    if (this.tornadoPhase === 'idle' || this.tornadoPhase === 'warning') {
      if (autoTornadoAllowed) {
        if (this.preset === 'dust_tornado' && isAuthoritative) {
          this.startTornadoEvent(focusX, focusZ);
        } else {
          this.tornadoCycleTimer += safeDt;
          secondsUntilImpact = Math.max(0, cfg.intervalSeconds - this.tornadoCycleTimer);

          if (secondsUntilImpact <= 0) {
            if (isAuthoritative) {
              this.startTornadoEvent(focusX, focusZ);
            } else {
              // Non-host waits gracefully at 0s until host snapshot advances phase (with 3s fallback)
              if (this.tornadoCycleTimer >= cfg.intervalSeconds + 3.0) {
                this.startTornadoEvent(focusX, focusZ);
              } else {
                this.tornadoPhase = 'warning';
              }
            }
          } else if (secondsUntilImpact <= cfg.warningLeadSeconds) {
            this.tornadoPhase = 'warning';
            if (!this.warningToastDispatched) {
              this.warningToastDispatched = true;
              this.pendingToast = `⚠️ تحذير: إعصار رملي قادم خلال ${Math.ceil(secondsUntilImpact)} ثانية!`;
            }
          } else {
            this.tornadoPhase = 'idle';
            this.warningToastDispatched = false;
          }
        }
      } else {
        this.tornadoPhase = 'idle';
        this.warningToastDispatched = false;
      }
    }

    if (this.tornadoPhase === 'ramp_up') {
      this.tornadoPhaseTimer += safeDt;
      const t = clamp(this.tornadoPhaseTimer / Math.max(1, cfg.rampUpSeconds), 0, 1);
      rawTornadoIntensity = smoothstep01(t);
      secondsUntilImpact = 0;
      secondsRemaining =
        Math.max(0, cfg.rampUpSeconds - this.tornadoPhaseTimer) +
        this.tornadoHoldDuration +
        cfg.fadeOutSeconds;

      if (this.tornadoPhaseTimer >= cfg.rampUpSeconds) {
        this.tornadoPhase = 'active';
        this.tornadoPhaseTimer = 0;
        if (!this.impactToastDispatched) {
          this.impactToastDispatched = true;
          this.pendingToast = '🌪️ الإعصار الرملي في ذروته — انتبه للرياح الجانبية!';
        }
      }
    } else if (this.tornadoPhase === 'active') {
      this.tornadoPhaseTimer += safeDt;
      // Hold indefinitely if user explicitly selected the dust_tornado preset, otherwise hold 35..60s
      const holdLimit = this.preset === 'dust_tornado' ? Number.POSITIVE_INFINITY : this.tornadoHoldDuration;
      const gustPulse = 0.92 + 0.08 * Math.sin(elapsedSeconds * 1.9) + 0.05 * Math.cos(elapsedSeconds * 3.4);
      rawTornadoIntensity = clamp(gustPulse, 0.84, 1.06);
      secondsUntilImpact = 0;
      secondsRemaining =
        this.preset === 'dust_tornado'
          ? 60
          : Math.max(0, this.tornadoHoldDuration - this.tornadoPhaseTimer) + cfg.fadeOutSeconds;

      if (this.tornadoPhaseTimer >= holdLimit) {
        this.tornadoPhase = 'fade_out';
        this.tornadoPhaseTimer = 0;
      }
    } else if (this.tornadoPhase === 'fade_out') {
      this.tornadoPhaseTimer += safeDt;
      const t = clamp(this.tornadoPhaseTimer / Math.max(1, cfg.fadeOutSeconds), 0, 1);
      rawTornadoIntensity = 1 - smoothstep01(t);
      secondsUntilImpact = 0;
      secondsRemaining = Math.max(0, cfg.fadeOutSeconds - this.tornadoPhaseTimer);

      if (this.tornadoPhaseTimer >= cfg.fadeOutSeconds) {
        this.tornadoPhase = 'idle';
        this.tornadoPhaseTimer = 0;
        this.tornadoCycleTimer = 0;
        this.warningToastDispatched = false;
        this.impactToastDispatched = false;
        rawTornadoIntensity = 0;
        secondsUntilImpact = cfg.intervalSeconds;
        secondsRemaining = 0;
      }
    }

    const targetTornado = clamp(rawTornadoIntensity * cfg.intensityScale, 0, 1.45);
    this.tornadoIntensity += (targetTornado - this.tornadoIntensity) * (1 - Math.exp(-3.5 * safeDt));
    if (this.tornadoIntensity < 0.004 && targetTornado === 0) this.tornadoIntensity = 0;

    // 4. Rain & Baseline Scheduled 2-Day Sandstorm (blended cleanly with dust_tornado)
    let targetSandstorm = 0;
    let targetRain = 0;

    if (this.preset === 'rain') {
      targetRain = 1.0;
    } else if (this.preset === 'sandstorm') {
      targetSandstorm = 1.0;
    } else if (this.preset === 'dust_tornado') {
      targetSandstorm = clamp(this.tornadoIntensity * 0.92, 0, 1);
    } else if (this.preset === 'auto') {
      if (this.dayCount % 2 === 0 && this.timeOfDay >= 0.28 && this.timeOfDay <= 0.52) {
        const rampIn = smoothstep01((this.timeOfDay - 0.28) / 0.036);
        const fadeOut = 1 - smoothstep01((this.timeOfDay - 0.484) / 0.036);
        targetSandstorm = clamp(Math.min(rampIn, fadeOut), 0, 1);
      }
      targetSandstorm = Math.max(targetSandstorm, clamp(this.tornadoIntensity * 0.95, 0, 1));
    }

    const weatherAlpha = 1 - Math.exp(-1.4 * safeDt);
    this.rainIntensity += (targetRain - this.rainIntensity) * weatherAlpha;
    this.sandstormIntensity += (targetSandstorm - this.sandstormIntensity) * weatherAlpha;
    if (this.rainIntensity < 0.004 && targetRain === 0) this.rainIntensity = 0;
    if (this.sandstormIntensity < 0.004 && targetSandstorm === 0) this.sandstormIntensity = 0;

    // 5. Update Multi-Layered Swirling Dust Tornado Vortex Mesh
    const vortexActive = this.tornadoIntensity > 0.015;
    this.vortexGroup.visible = vortexActive;
    let vortexWorldPos: { x: number; z: number } | null = null;

    // Base directional desert wind vector (twists smoothly when vortex sweeps past)
    let windDirX = 0.89;
    let windDirZ = 0.45;

    if (vortexActive) {
      // Total elapsed seconds inside current tornado event drives smooth desert travel across dunes
      const eventElapsed =
        this.tornadoPhase === 'ramp_up'
          ? this.tornadoPhaseTimer
          : this.tornadoPhase === 'active'
            ? cfg.rampUpSeconds + this.tornadoPhaseTimer
            : cfg.rampUpSeconds + this.tornadoHoldDuration + this.tornadoPhaseTimer;

      // Sweeping curved path across dunes (2.6 m/s drift + gentle S-meander)
      const perpX = -this.tornadoDirZ;
      const perpZ = this.tornadoDirX;
      const meander = Math.sin(eventElapsed * 0.16 + this.tornadoSeed) * 18.0;
      let vx = this.tornadoOriginX + this.tornadoDirX * (eventElapsed * 2.65) + perpX * meander;
      let vz = this.tornadoOriginZ + this.tornadoDirZ * (eventElapsed * 2.65) + perpZ * meander;

      // Keep vortex within visible scenic range (~140m) and gently steer around the enclosed workshop bay
      const distToWorkshop = Math.hypot(vx - WORKSHOP_ZONE.x, vz - WORKSHOP_ZONE.z);
      if (distToWorkshop < 28) {
        const push = (28 - distToWorkshop) / Math.max(distToWorkshop, 0.01);
        vx += (vx - WORKSHOP_ZONE.x) * push;
        vz += (vz - WORKSHOP_ZONE.z) * push;
      }

      // Gently keep the moving vortex within scenic driving horizon if player drives very far away
      const dxFocus = vx - focusX;
      const dzFocus = vz - focusZ;
      const distFocus = Math.hypot(dxFocus, dzFocus);
      if (distFocus > 155) {
        const pull = 125 / distFocus;
        vx = focusX + dxFocus * pull;
        vz = focusZ + dzFocus * pull;
      }

      vortexWorldPos = { x: vx, z: vz };

      const groundY = sampleDuneHeight(vx, vz);
      const scaleHoriz = 0.55 + clamp(this.tornadoIntensity, 0, 1.2) * 0.52;
      const scaleVert = 0.65 + clamp(this.tornadoIntensity, 0, 1.2) * 0.42;
      this.vortexGroup.position.set(vx, groundY - 1.2, vz);
      this.vortexGroup.scale.set(scaleHoriz, scaleVert, scaleHoriz);

      const scopeDim = this.isScoped ? 0.35 : 1.0;
      const layerOpacities = [0.56, 0.38, 0.22];
      for (let i = 0; i < this.vortexLayers.length; i++) {
        const layer = this.vortexLayers[i];
        layer.uniforms.uTime.value = elapsedSeconds;
        layer.uniforms.uNightFactor.value = nightFactor;
        layer.uniforms.uOpacity.value = clamp(
          this.tornadoIntensity * layerOpacities[i] * scopeDim,
          0,
          0.68,
        );
      }
      this.vortexCollarUniforms.uTime.value = elapsedSeconds;
      this.vortexCollarUniforms.uNightFactor.value = nightFactor;
      this.vortexCollarUniforms.uOpacity.value = clamp(this.tornadoIntensity * 0.54 * scopeDim, 0, 0.62);

      // Animate swirling funnel debris particles
      const dPosArr = (this.vortexDebrisGeo.attributes.position as THREE.BufferAttribute)
        .array as Float32Array;
      for (let i = 0; i < this.vortexDebrisCount; i++) {
        const d = this.vortexDebris[i];
        d.angle += d.angularSpeed * (0.75 + this.tornadoIntensity * 0.65) * safeDt;
        d.heightNorm += d.riseSpeed * safeDt;
        if (d.heightNorm > 1) d.heightNorm -= 1;

        const h = d.heightNorm;
        const rad = (5.2 + Math.pow(h, 1.35) * 24.0) * d.radiusOffset;
        const yLocal = 1.0 + h * 76.0;
        const swayX = Math.sin(h * 3.6 - elapsedSeconds * 1.4) * 3.4 * (0.2 + 0.8 * h);
        const swayZ = Math.cos(h * 3.1 - elapsedSeconds * 1.1) * 3.4 * (0.2 + 0.8 * h);

        dPosArr[i * 3] = Math.cos(d.angle) * rad + swayX;
        dPosArr[i * 3 + 1] = yLocal;
        dPosArr[i * 3 + 2] = Math.sin(d.angle) * rad + swayZ;
      }
      (this.vortexDebrisGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      this.vortexDebrisMat.opacity = clamp(this.tornadoIntensity * 0.52 * scopeDim, 0, 0.58);

      // Compute directional crosswind blending ambient gust + tangential vortex inflow near the funnel
      const relX = focusX - vx;
      const relZ = focusZ - vz;
      const relDist = Math.hypot(relX, relZ);
      const proximity = clamp(1 - relDist / 145, 0, 1);
      if (relDist > 1.0) {
        // CCW tangential wind around the funnel + slight desert storm drift
        const tangX = -relZ / relDist;
        const tangZ = relX / relDist;
        windDirX = this.tornadoDirX * (0.55 - 0.35 * proximity) + tangX * (0.45 + 0.55 * proximity);
        windDirZ = this.tornadoDirZ * (0.55 - 0.35 * proximity) + tangZ * (0.45 + 0.55 * proximity);
        const wLen = Math.hypot(windDirX, windDirZ) || 1;
        windDirX /= wLen;
        windDirZ /= wLen;
      } else {
        windDirX = this.tornadoDirX;
        windDirZ = this.tornadoDirZ;
      }
    }

    // 6. Update Starfield Dome & Moon Disc/Halo
    const effectiveDust = Math.max(this.sandstormIntensity, clamp(this.tornadoIntensity, 0, 1));
    const skyClarity = clamp((1 - this.rainIntensity * 0.88) * (1 - effectiveDust * 0.94), 0, 1);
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

    // 7. Update Falling Rain Streaks (`مطر`, hidden inside منظار)
    const showRain = this.rainIntensity > 0.02 && !this.isScoped;
    this.rainLines.visible = showRain;
    if (showRain) {
      this.rainMat.opacity = clamp(this.rainIntensity * 0.44, 0, 0.48);
      const posArr = (this.rainGeo.attributes.position as THREE.BufferAttribute).array as Float32Array;
      const rWindX = 3.2;
      const rWindZ = 1.4;
      const halfSpan = 21;

      for (let i = 0; i < this.rainCount; i++) {
        const d = this.rainDrops[i];
        d.x += rWindX * safeDt;
        d.y -= d.speedY * safeDt;
        d.z += rWindZ * safeDt;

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
        posArr[base + 3] = d.x - rWindX * 0.032 * d.len;
        posArr[base + 4] = d.y + d.len;
        posArr[base + 5] = d.z - rWindZ * 0.032 * d.len;
      }
      (this.rainGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }

    // 7b. Wet-Ground Rain Splash Ripple Rings & Micro-Droplets during `مطر` (hidden in منظار)
    const camYawApprox = cameraPos ? Math.atan2(focusX - cameraPos.x, focusZ - cameraPos.z) : 0;
    this.rainSplashes.update(safeDt, this.rainIntensity, focusX, focusZ, this.isScoped, camYawApprox);

    // 8. Update Camera-Tied Directional Blowing Sand Streaks + Airborne Sand Particles
    const showSand = effectiveDust > 0.03;
    this.sandMesh.visible = showSand;
    this.airbornePoints.visible = showSand && !this.isScoped;

    if (showSand) {
      const camX = cameraPos ? cameraPos.x : focusX;
      const camY = cameraPos ? cameraPos.y : focusY + 3.6;
      const camZ = cameraPos ? cameraPos.z : focusZ + 8.5;
      const gustSpeedMult = 0.6 + effectiveDust * 0.75 + this.tornadoIntensity * 0.45;
      // Darken blowing dust streaks & airborne grains cleanly at night so they never glow like bright flat sheets
      const nightTintMix = clamp(nightFactor * 0.84, 0, 0.84);
      this.sandMat.color.copy(SAND_DAY_STREAK_COLOR).lerp(SAND_NIGHT_STREAK_COLOR, nightTintMix);
      this.sandMat.opacity = clamp(
        (effectiveDust * 0.3 + this.tornadoIntensity * 0.12) *
          (this.isScoped ? 0.22 : 1.0) *
          (1 - nightFactor * 0.32),
        0,
        0.42,
      );
      const halfSpan = 29;
      const windYaw = Math.atan2(windDirX, windDirZ);

      for (let i = 0; i < this.sandCount; i++) {
        const s = this.sandSlots[i];
        const v = s.speed * gustSpeedMult;
        s.x += windDirX * v * safeDt;
        s.z += windDirZ * v * safeDt;

        if (s.x - focusX > halfSpan) s.x -= halfSpan * 2;
        if (s.x - focusX < -halfSpan) s.x += halfSpan * 2;
        if (s.z - focusZ > halfSpan) s.z -= halfSpan * 2;
        if (s.z - focusZ < -halfSpan) s.z += halfSpan * 2;

        const floorY = sampleDuneHeight(s.x, s.z);
        const yWorld = floorY + s.y + Math.sin(elapsedSeconds * 2.8 + s.phase) * 0.55;

        // Exclude dust streak quads near the camera, windshield, or headlight beam origin
        const camDist = Math.hypot(s.x - camX, yWorld - camY, s.z - camZ);
        const focusDist = Math.hypot(s.x - focusX, s.z - focusZ);
        const nearClear =
          smoothstep01((camDist - 8.5) / 8.0) * smoothstep01((focusDist - 5.8) / 6.2);

        this.tmpDummy.position.set(s.x, yWorld, s.z);
        this.tmpDummy.rotation.set(0, windYaw + Math.PI * 0.5, 0.07);
        if (nearClear < 0.02) {
          this.tmpDummy.scale.set(0.0001, 0.0001, 0.0001);
        } else {
          this.tmpDummy.scale.set(
            s.scaleX * (0.85 + effectiveDust * 0.72 + this.tornadoIntensity * 0.3) * nearClear,
            s.scaleY * (0.68 + effectiveDust * 0.48) * nearClear,
            1,
          );
        }
        this.tmpDummy.updateMatrix();
        this.sandMesh.setMatrixAt(i, this.tmpDummy.matrix);
      }
      this.sandMesh.instanceMatrix.needsUpdate = true;

      if (!this.isScoped) {
        const grainPos = (this.airborneGeo.attributes.position as THREE.BufferAttribute)
          .array as Float32Array;
        const gSpan = 23;
        this.airborneMat.color.copy(AIRBORNE_DAY_COLOR).lerp(AIRBORNE_NIGHT_COLOR, nightTintMix);
        this.airborneMat.opacity = clamp(
          (effectiveDust * 0.34 + this.tornadoIntensity * 0.24) * (1 - nightFactor * 0.28),
          0,
          0.56,
        );
        for (let i = 0; i < this.airborneCount; i++) {
          const g = this.airborneGrains[i];
          const gv = g.speed * gustSpeedMult;
          g.x += windDirX * gv * safeDt;
          g.z += windDirZ * gv * safeDt;
          g.y += Math.sin(elapsedSeconds * 3.1 + g.phase) * 1.4 * safeDt;

          if (g.x - focusX > gSpan) g.x -= gSpan * 2;
          if (g.x - focusX < -gSpan) g.x += gSpan * 2;
          if (g.z - focusZ > gSpan) g.z -= gSpan * 2;
          if (g.z - focusZ < -gSpan) g.z += gSpan * 2;
          if (g.y < 0.35 || g.y > 15.5) g.y = 0.6 + Math.random() * 12;

          const floorY = sampleDuneHeight(g.x, g.z);
          const gy = floorY + g.y;
          const camDist = Math.hypot(g.x - camX, gy - camY, g.z - camZ);
          grainPos[i * 3] = g.x;
          // Push grains inside the 7.5m camera/windshield bubble out of view so no large bright sprite blooms on the glass
          grainPos[i * 3 + 1] = camDist < 7.5 ? -999 : gy;
          grainPos[i * 3 + 2] = g.z;
        }
        (this.airborneGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      }
    }

    // 8b. Low-Lying Ground-Hugging Drifting Sand ("سافي") across Dune Crests & Troughs
    const gustWave = 0.65 + 0.35 * Math.sin(elapsedSeconds * 2.4) + 0.15 * Math.cos(elapsedSeconds * 4.3);
    const warningSafi =
      this.tornadoPhase === 'warning'
        ? clamp(1 - secondsUntilImpact / Math.max(1, cfg.warningLeadSeconds), 0, 1) * 0.42
        : 0;
    const targetSafi = clamp(
      Math.max(
        this.sandstormIntensity * 0.94,
        this.tornadoIntensity * 1.08,
        warningSafi,
      ) * (0.76 + 0.24 * gustWave),
      0,
      1.35,
    );
    this.safiIntensity += (targetSafi - this.safiIntensity) * (1 - Math.exp(-2.8 * safeDt));
    if (this.safiIntensity < 0.005 && targetSafi === 0) this.safiIntensity = 0;

    const showSafi = this.safiIntensity > 0.025;
    this.safiSheetMesh.visible = showSafi;
    this.safiGrainMesh.visible = showSafi;

    if (showSafi) {
      const camX = cameraPos ? cameraPos.x : focusX;
      const camY = cameraPos ? cameraPos.y : focusY + 3.6;
      const camZ = cameraPos ? cameraPos.z : focusZ + 8.5;

      const safiWindMult = 0.58 + this.safiIntensity * 0.85 + this.tornadoIntensity * 0.38;
      const safiWindYaw = Math.atan2(-windDirZ, windDirX); // Aligns ribbon +X axis along (windDirX, windDirZ)
      const safiSheetSpan = 48;

      this.safiSheetUniforms.uTime.value = elapsedSeconds * (0.85 + this.safiIntensity * 0.45);
      this.safiSheetUniforms.uNightFactor.value = nightFactor;
      this.safiSheetUniforms.uCameraPos.value.set(camX, camY, camZ);
      this.safiSheetUniforms.uFocusPos.value.set(focusX, focusY, focusZ);
      // Kept translucent & strongly clamped inside منظار so terrain, ruts & wildlife stay clear
      this.safiSheetUniforms.uOpacity.value = this.isScoped
        ? clamp(this.safiIntensity * 0.11, 0, 0.14)
        : clamp(this.safiIntensity * 0.42, 0, 0.5);

      for (let i = 0; i < this.safiSheetCount; i++) {
        const s = this.safiSheets[i];
        const v = s.speed * safiWindMult;
        s.x += windDirX * v * safeDt;
        s.z += windDirZ * v * safeDt;

        if (s.x - focusX > safiSheetSpan) s.x -= safiSheetSpan * 2;
        if (s.x - focusX < -safiSheetSpan) s.x += safiSheetSpan * 2;
        if (s.z - focusZ > safiSheetSpan) s.z -= safiSheetSpan * 2;
        if (s.z - focusZ < -safiSheetSpan) s.z += safiSheetSpan * 2;

        const hCenter = sampleDuneHeight(s.x, s.z);
        const hAhead = sampleDuneHeight(s.x + windDirX * 2.2, s.z + windDirZ * 2.2);
        const hBehind = sampleDuneHeight(s.x - windDirX * 2.2, s.z - windDirZ * 2.2);
        const slopePitch = clamp(Math.atan2(hAhead - hBehind, 4.4), -0.42, 0.42);
        // Crest lift: sand plumes stream slightly higher off exposed dune crests
        const crestCurvature = Math.max(0, hCenter - 0.5 * (hAhead + hBehind));
        const crestLift = clamp(crestCurvature * 1.45, 0, 0.34);

        const yWorld =
          hCenter +
          s.baseClearance +
          crestLift +
          Math.sin(elapsedSeconds * 2.1 + s.phase) * 0.08;

        this.tmpDummy.position.set(s.x, yWorld, s.z);
        // YXZ order: face wind direction, tilt along dune slope, slight bank for 3D depth
        this.tmpDummy.rotation.order = 'YXZ';
        this.tmpDummy.rotation.set(s.rollTilt, safiWindYaw, slopePitch);
        this.tmpDummy.scale.set(
          s.scaleX * (0.88 + this.safiIntensity * 0.42),
          1,
          s.scaleY * (0.85 + this.safiIntensity * 0.28),
        );
        this.tmpDummy.updateMatrix();
        this.safiSheetMesh.setMatrixAt(i, this.tmpDummy.matrix);
      }
      this.safiSheetMesh.instanceMatrix.needsUpdate = true;

      // Update low-altitude skimming sand grains (saltation hopping across dunes)
      const grainSpan = 38;
      this.safiGrainUniforms.uNightFactor.value = nightFactor;
      this.safiGrainUniforms.uCameraPos.value.set(camX, camY, camZ);
      this.safiGrainUniforms.uFocusPos.value.set(focusX, focusY, focusZ);
      this.safiGrainUniforms.uOpacity.value = this.isScoped
        ? clamp(this.safiIntensity * 0.08, 0, 0.1)
        : clamp(this.safiIntensity * 0.54, 0, 0.62);

      for (let i = 0; i < this.safiGrainCount; i++) {
        const g = this.safiGrains[i];
        const gv = g.speed * safiWindMult;
        g.x += windDirX * gv * safeDt;
        g.z += windDirZ * gv * safeDt;

        if (g.x - focusX > grainSpan) g.x -= grainSpan * 2;
        if (g.x - focusX < -grainSpan) g.x += grainSpan * 2;
        if (g.z - focusZ > grainSpan) g.z -= grainSpan * 2;
        if (g.z - focusZ < -grainSpan) g.z += grainSpan * 2;

        const floorY = sampleDuneHeight(g.x, g.z);
        const hopY = Math.abs(Math.sin(elapsedSeconds * g.hopFreq + g.phase)) * g.maxHop;
        const hAhead = sampleDuneHeight(g.x + windDirX * 1.1, g.z + windDirZ * 1.1);
        const grainSlope = clamp(Math.atan2(hAhead - floorY, 1.1), -0.45, 0.45);

        this.tmpDummy.position.set(g.x, floorY + 0.06 + hopY, g.z);
        this.tmpDummy.rotation.order = 'YXZ';
        this.tmpDummy.rotation.set(0, safiWindYaw, grainSlope);
        this.tmpDummy.scale.set(
          g.scaleX * (0.85 + this.safiIntensity * 0.55),
          g.scaleY,
          1,
        );
        this.tmpDummy.updateMatrix();
        this.safiGrainMesh.setMatrixAt(i, this.tmpDummy.matrix);
      }
      this.safiGrainMesh.instanceMatrix.needsUpdate = true;
      this.tmpDummy.rotation.order = 'XYZ';
    }

    // 9. Gust wave, optional WebAudio cue, auto-headlights & Arabic labels
    const windStrength = clamp(
      this.tornadoIntensity * gustWave + this.sandstormIntensity * 0.32 * gustWave,
      0,
      1.45,
    );

    this.audioCue.update(
      Math.max(this.tornadoIntensity, this.sandstormIntensity * 0.55),
      gustWave,
      cfg.audioEnabled,
    );

    const isLowLightPhase =
      phaseId === 'sunset' || phaseId === 'dusk' || phaseId === 'night' || phaseId === 'dawn';
    const autoHeadlightsRecommended =
      isLowLightPhase ||
      this.rainIntensity > 0.25 ||
      this.sandstormIntensity > 0.32 ||
      this.tornadoIntensity > 0.2;

    const windBuffet =
      effectiveDust > 0.12
        ? clamp(
            (this.tornadoIntensity * 0.92 + this.sandstormIntensity * 0.55) *
              (0.62 + 0.38 * Math.sin(elapsedSeconds * 2.6)),
            0,
            1.15,
          )
        : 0;

    let weatherLabelAr = 'صافي';
    if (this.tornadoIntensity > 0.18 || this.tornadoPhase === 'ramp_up' || this.tornadoPhase === 'active') {
      weatherLabelAr = 'إعصار رملي';
    } else if (this.tornadoPhase === 'warning') {
      weatherLabelAr = 'تحذير إعصار';
    } else if (this.sandstormIntensity > 0.22) {
      weatherLabelAr = 'عجاج / غبار';
    } else if (this.rainIntensity > 0.22) {
      weatherLabelAr = 'مطر';
    } else if (nightFactor > 0.65) {
      weatherLabelAr = 'ليل صافي';
    }

    return {
      preset: this.preset,
      dayCount: this.dayCount,
      timeOfDay: this.timeOfDay,
      phaseId,
      phaseLabelAr: PHASE_LABELS_AR[phaseId],
      rainIntensity: this.rainIntensity,
      sandstormIntensity: this.sandstormIntensity,
      safiIntensity: this.safiIntensity,
      tornadoIntensity: this.tornadoIntensity,
      tornadoPhase: this.tornadoPhase,
      tornadoSecondsUntilImpact: secondsUntilImpact,
      tornadoSecondsRemaining: secondsRemaining,
      tornadoWarningToast: this.pendingToast,
      windDirX,
      windDirZ,
      windStrength,
      vortexWorldPos,
      nightFactor,
      sunDir: this.sunDir,
      moonDir: this.moonDir,
      autoHeadlightsRecommended,
      windBuffet,
      weatherLabelAr,
      tornadoConfig: { ...this.tornadoConfig },
    };
  }

  public dispose(): void {
    this.audioCue.dispose();
    this.rainSplashes.dispose();
    this.scene.remove(
      this.starPoints,
      this.moonGroup,
      this.rainLines,
      this.sandMesh,
      this.airbornePoints,
      this.safiSheetMesh,
      this.safiGrainMesh,
      this.vortexGroup,
    );
    for (const d of this.disposables) d.dispose();
  }
}
