import * as THREE from 'three';
import { clamp } from '../lib/terrain.ts';
import type { WeatherSnapshot } from './weatherSystem.ts';

export type GraphicsQualityPreset = 'low' | 'high' | 'rt_lite';

export interface GraphicsPresetProfile {
  readonly id: GraphicsQualityPreset;
  readonly labelAr: string;
  readonly pixelRatioCap: number;
  readonly shadowMapSize: number;
  readonly shadowRadius: number;
  readonly shadowHalf: number;
  readonly dynamicProbeEnabled: boolean;
  readonly probeIntervalSec: number;
  readonly envIntensityScale: number;
  readonly bounceIntensity: number;
  readonly puddleGlintStrength: number;
  readonly aoOpacityScale: number;
  readonly particleBudgetScale: number;
}

export const GRAPHICS_PRESET_PROFILES: Record<GraphicsQualityPreset, GraphicsPresetProfile> = {
  low: {
    id: 'low',
    labelAr: 'جوال / خفيف',
    pixelRatioCap: 1.25,
    shadowMapSize: 1024,
    shadowRadius: 1.8,
    shadowHalf: 42,
    dynamicProbeEnabled: false,
    probeIntervalSec: 99,
    envIntensityScale: 0.78,
    bounceIntensity: 0.25,
    puddleGlintStrength: 0.45,
    aoOpacityScale: 0.58,
    particleBudgetScale: 0.55,
  },
  high: {
    id: 'high',
    labelAr: 'عالي',
    pixelRatioCap: 1.75,
    shadowMapSize: 2048,
    shadowRadius: 2.6,
    shadowHalf: 52,
    dynamicProbeEnabled: false,
    probeIntervalSec: 99,
    envIntensityScale: 1.12,
    bounceIntensity: 0.58,
    puddleGlintStrength: 0.85,
    aoOpacityScale: 0.85,
    particleBudgetScale: 0.85,
  },
  rt_lite: {
    id: 'rt_lite',
    labelAr: 'RT-Lite',
    pixelRatioCap: 2.0,
    shadowMapSize: 2048,
    shadowRadius: 3.1,
    shadowHalf: 46,
    dynamicProbeEnabled: true,
    probeIntervalSec: 0.55,
    envIntensityScale: 1.38,
    bounceIntensity: 0.92,
    puddleGlintStrength: 1.22,
    aoOpacityScale: 1.0,
    particleBudgetScale: 1.0,
  },
};

const STORAGE_KEY = 'kasht_graphics_preset_v1';

export function resolveInitialGraphicsPreset(isTouchMobile: boolean): GraphicsQualityPreset {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'low' || saved === 'high' || saved === 'rt_lite') {
      return saved;
    }
  } catch {
    // Ignore storage access errors cleanly
  }
  return isTouchMobile ? 'low' : 'rt_lite';
}

export function saveGraphicsPreset(preset: GraphicsQualityPreset): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, preset);
  } catch {
    // Ignore storage quota errors cleanly
  }
}

/**
 * Lightweight WebGL RT-Lite reflections & GI bounce pipeline:
 * - Maintains a throttled local `CubeCamera` + `PMREMGenerator` environment probe centered at the
 *   player's active vehicle (hood, glass, chrome grille, and rims catch live dunes, sky, workshop
 *   walls, and wet puddles during `RT-Lite`, falling back cleanly to the static PMREM on `Low`/`High`).
 * - Drives a zero-shadow-cost indirect desert sand / wet-puddle GI bounce light beneath the vehicle
 *   and focus area, harmonized to sun elevation, rain wetness, and night phases.
 */
export class RtLiteReflectionPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly baseEnvironment: THREE.Texture | null;
  private readonly giBounceLight: THREE.PointLight;

  private preset: GraphicsQualityPreset;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private cubeRenderTarget: THREE.WebGLCubeRenderTarget | null = null;
  private cubeCamera: THREE.CubeCamera | null = null;
  private currentPmremTarget: THREE.WebGLRenderTarget | null = null;

  private probeTimer = 0;
  private lastProbePos = new THREE.Vector3(9999, 9999, 9999);
  private lastProbePhase = '';
  private probeFailed = false;

  private readonly tmpWarmBounce = new THREE.Color('#e09e62');
  private readonly tmpWetBounce = new THREE.Color('#8ea9c4');
  private readonly tmpNightBounce = new THREE.Color('#32486b');
  private readonly tmpBounceCol = new THREE.Color();

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    initialPreset: GraphicsQualityPreset,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.baseEnvironment = scene.environment;
    this.preset = initialPreset;

    // Subtle indirect desert sand GI bounce light positioned low near the active vehicle/focus
    this.giBounceLight = new THREE.PointLight('#e09e62', 0.85, 22, 1.5);
    this.giBounceLight.castShadow = false;
    this.giBounceLight.position.set(0, 0.95, 0);
    scene.add(this.giBounceLight);

    this.ensureProbeResourcesIfNeeded();
  }

  private ensureProbeResourcesIfNeeded(): void {
    const profile = GRAPHICS_PRESET_PROFILES[this.preset];
    if (!profile.dynamicProbeEnabled || this.probeFailed || this.cubeCamera) return;
    try {
      this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
      this.pmremGenerator.compileCubemapShader();
      this.cubeRenderTarget = new THREE.WebGLCubeRenderTarget(128, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        type: THREE.UnsignedByteType,
      });
      this.cubeCamera = new THREE.CubeCamera(0.85, 340, this.cubeRenderTarget);
    } catch (err) {
      this.probeFailed = true;
      console.warn('[desert-offroad] Dynamic RT-Lite cubemap probe unavailable; using base PMREM:', err);
    }
  }

  public getPreset(): GraphicsQualityPreset {
    return this.preset;
  }

  public getProfile(): GraphicsPresetProfile {
    return GRAPHICS_PRESET_PROFILES[this.preset];
  }

  public setPreset(nextPreset: GraphicsQualityPreset): GraphicsPresetProfile {
    this.preset = nextPreset;
    const profile = GRAPHICS_PRESET_PROFILES[nextPreset];

    if (profile.dynamicProbeEnabled) {
      this.ensureProbeResourcesIfNeeded();
      // Trigger an immediate probe capture on next frame
      this.probeTimer = profile.probeIntervalSec;
    } else if (this.baseEnvironment) {
      // Restore fast static PMREM environment when switching to High or Low/Mobile
      this.scene.environment = this.baseEnvironment;
    }

    return profile;
  }

  /**
   * Updates the indirect desert sand GI bounce light every frame and refreshes the throttled
   * local `CubeCamera` + `PMREMGenerator` probe in `RT-Lite` mode with zero vehicle self-occlusion.
   */
  public update(
    dt: number,
    vehiclePos: { x: number; y: number; z: number },
    vehicleRoot: THREE.Object3D,
    weather: WeatherSnapshot,
    groundWetness: number,
    isScoped: boolean,
  ): void {
    const profile = GRAPHICS_PRESET_PROFILES[this.preset];
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;

    // 1. Update warm sand / damp-puddle GI bounce fill light near the active vehicle chassis
    const dayFactor = clamp(1 - weather.nightFactor, 0, 1);
    const stormAtten = clamp(1 - Math.max(weather.sandstormIntensity, weather.tornadoIntensity) * 0.45, 0.35, 1);
    this.tmpBounceCol
      .copy(this.tmpWarmBounce)
      .lerp(this.tmpWetBounce, clamp(groundWetness * 0.65, 0, 0.65))
      .lerp(this.tmpNightBounce, clamp(weather.nightFactor * 0.82, 0, 0.82));
    this.giBounceLight.color.copy(this.tmpBounceCol);
    // Keep indirect sand bounce light underneath the undercarriage so it never washes out cabin glass from inside
    this.giBounceLight.position.set(vehiclePos.x, vehiclePos.y - 0.55, vehiclePos.z);
    this.giBounceLight.intensity =
      profile.bounceIntensity * 0.62 * (0.28 + dayFactor * 0.85) * stormAtten * (1 + groundWetness * 0.2);

    // 2. Throttled local cubemap reflection probe (RT-Lite only; skipped during binoculars zoom)
    if (
      !profile.dynamicProbeEnabled ||
      this.probeFailed ||
      isScoped ||
      !this.cubeCamera ||
      !this.cubeRenderTarget ||
      !this.pmremGenerator
    ) {
      return;
    }

    this.probeTimer += safeDt;
    const movedDist = Math.hypot(
      vehiclePos.x - this.lastProbePos.x,
      vehiclePos.z - this.lastProbePos.z,
    );
    const phaseKey = `${weather.phaseId}_${weather.preset}_${Math.round(groundWetness * 4)}`;
    const needsCapture =
      this.probeTimer >= profile.probeIntervalSec ||
      (movedDist > 4.0 && this.probeTimer >= 0.22) ||
      phaseKey !== this.lastProbePhase;

    if (!needsCapture) return;

    this.probeTimer = 0;
    this.lastProbePos.set(vehiclePos.x, vehiclePos.y, vehiclePos.z);
    this.lastProbePhase = phaseKey;

    try {
      const prevVis = vehicleRoot.visible;
      vehicleRoot.visible = false;

      this.cubeCamera.position.set(vehiclePos.x, vehiclePos.y + 1.15, vehiclePos.z);
      this.cubeCamera.update(this.renderer, this.scene);

      vehicleRoot.visible = prevVis;

      const nextPmrem = this.pmremGenerator.fromCubemap(this.cubeRenderTarget.texture);
      this.scene.environment = nextPmrem.texture;
      if (this.currentPmremTarget) {
        this.currentPmremTarget.dispose();
      }
      this.currentPmremTarget = nextPmrem;
    } catch (err) {
      this.probeFailed = true;
      if (this.baseEnvironment) {
        this.scene.environment = this.baseEnvironment;
      }
      console.warn('[desert-offroad] RT-Lite probe capture failed; reverting to base PMREM:', err);
    }
  }

  public dispose(): void {
    this.scene.remove(this.giBounceLight);
    if (this.baseEnvironment && this.scene.environment !== this.baseEnvironment) {
      this.scene.environment = this.baseEnvironment;
    }
    this.currentPmremTarget?.dispose();
    this.cubeRenderTarget?.dispose();
    this.pmremGenerator?.dispose();
    this.currentPmremTarget = null;
    this.cubeRenderTarget = null;
    this.pmremGenerator = null;
    this.cubeCamera = null;
  }
}
