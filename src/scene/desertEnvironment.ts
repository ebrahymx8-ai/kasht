import * as THREE from 'three';
import {
  clamp,
  DESERT_ROCKS,
  DUNE_WAYPOINTS,
  HUNTING_SHOP_ZONE,
  sampleDuneHeight,
  sampleDuneNormal,
  sampleSandSoftness,
  sampleTerrain,
  STABLE_ZONE,
  WORKSHOP_RAMP_HALF_W,
  WORKSHOP_RAMP_LENGTH,
  WORKSHOP_SLAB_HALF_D,
  WORKSHOP_SLAB_HALF_W,
  WORKSHOP_SLAB_TOP_Y,
  WORKSHOP_ZONE,
  WORLD_RADIUS,
} from '../lib/terrain.ts';
import type { VehicleState } from '../lib/vehiclePhysics.ts';
import type { WeatherSnapshot } from './weatherSystem.ts';

export interface DesertEnvironment {
  sunLight: THREE.DirectionalLight;
  sunDirection: THREE.Vector3;
  setScopedMode(isScoped: boolean): void;
  /** Syncs 3-minute day/night sky, Rayleigh scattering, sun/moon lighting, rain wetness, sandstorm fog & exposure */
  applyWeather(weather: WeatherSnapshot, isScoped: boolean, renderer?: THREE.WebGLRenderer): void;
  /** Updates live GPU/CPU sand heightfield deformation under the 4 wheels & resets cleanly on demand */
  stepSandSimulation(dt: number, vehicleState: VehicleState): void;
  /** Stamps a single sand impression (e.g. galloping horse hooves) into the live sand heightfield */
  stampSandPoint(worldX: number, worldZ: number, radiusM: number, depthStrength: number): void;
  clearSandSimulation(): void;
  update(time: number, focusX: number, focusZ: number): void;
  dispose(): void;
}

export type SandThemeMode = 'red_sand' | 'classic_sand' | 'baseline_color';

export interface SandThemeConfig {
  readonly mode: SandThemeMode;
  readonly primaryTexturePath: string | null;
  readonly fallbackTexturePath: string | null;
  readonly detailTexturePath: string | null;
  readonly fallbackColorHex: string;
  readonly textureRepeat: number;
  readonly horizonHazeHex: string;
  readonly skirtColorHex: string;
  readonly hemiGroundHex: string;
  readonly dustColorHex: string;
  readonly dustSpriteInnerRgba: string;
  readonly dustSpriteMidRgba: string;
  readonly dustSpriteOuterRgba: string;
}

/** Max grass/ground patch blend strength in lower flats & hollows (`0` = pure sand, `1` = full ground/grass in flats) */
export const sandGrassBlend = 0.68;
/** Max terrain slope (`1 - normal.y`) where grass/ground can appear; steeper dune faces stay pure sand */
export const grassSlopeMax = 0.085;
/** Primary desert sand texture repeat count across the terrain */
export const terrainRepeat = 58;
/** Primary sand & ripple normalMap scale (boosted for crisp golden-hour dune relief & micro-displacement) */
export const normalScale = 2.25;
/** Terrain bumpMap relief scale combined alongside normalMap for tactile surface grain */
export const bumpScale = 0.84;

/**
 * Exposed terrain sand multipliers for easy tuning of tiling, height/slope/noise sand-to-grass
 * blending (`forrest_ground_01_diff_1k.jpg` in lower flats/hollows + `red_sand_diff_2k.jpg` / `color.jpg`
 * on dunes & crests), crisp multi-layer normal/bump/micro-detail relief, roughness contrast, and fog/dust harmony.
 */
export const SAND_TERRAIN_CONFIG = {
  /** Max grass/ground patch blend strength in lower flats & hollows */
  sandGrassBlend,
  /** Max terrain slope (`1 - normal.y`) where grass/ground patches blend in */
  grassSlopeMax,
  /** Primary desert sand texture repeat across terrain */
  terrainRepeat,
  /** Primary tangent-space normalMap scale (`1.6–2.4`) */
  normalScale,
  /** Secondary bumpMap scale combined on top of normalMap for visible grain */
  bumpScale,
  /** Multiplier for ground/grass Sobel normal relief relative to `normalScale` */
  groundNormalBoost: 1.15,
  /** Close-up high-frequency micro-detail repeat multiplier vs. primary repeat (prevents close-up blur) */
  microDetailRepeatMultiplier: 4.6,
  /** Close-up micro-grain normal strength relative to `normalScale` */
  microDetailNormalStrength: 0.56,
  /** Master tiling repeat multiplier for primary sand albedo (`1.0` = `terrainRepeat`) */
  tilingRepeatMultiplier: 1.0,
  /** Secondary detail/grass tiling ratio vs. primary albedo (non-integer prevents checkerboard tiling) */
  detailRepeatRatio: 1.37,
  /** Subtle desaturated micro-detail grain strength on sandy dunes (0..0.35) */
  detailBlendStrength: 0.18,
  /** Surface bump relief scale (mirrors `bumpScale`) */
  bumpReliefScale: bumpScale,
  /** Subtle wind-blown desert ripple micro-shading strength across sandy dune slopes */
  windRippleStrength: 0.08,
  /** FogExp2 density multiplier (`1.0` = default 0.0048 desert haze) */
  fogDensityMultiplier: 1.0,
  /** Fog & sky horizon tint harmony (`0` = neutral pale haze, `1.0` = full sand-tone harmony) */
  fogTintHarmony: 1.0,
  /** Dust particle tint harmony (`0` = neutral pale desert dust, `1.0` = full sand-tone harmony) */
  dustTintHarmony: 1.0,
} as const;

/**
 * Active terrain sand preset toggle:
 * - `'red_sand'`: Uses `/textures/sand/red_sand_diff_2k.jpg` (fallback `/textures/sand/color.jpg`) + desaturated `/textures/sand/forrest_ground_01_diff_1k.jpg` micro-detail/bump relief.
 * - `'classic_sand'`: Uses `/textures/sand/color.jpg` + desaturated micro-detail/bump relief.
 * - `'baseline_color'`: Reverts to untextured baseline sand color (`#d8be92`) anytime.
 */
export const ACTIVE_SAND_THEME: SandThemeMode = 'red_sand';

const NEUTRAL_HAZE_HEX = '#e3d5ba';
const NEUTRAL_DUST_HEX = '#c9b394';

export const SAND_THEME_PRESETS: Record<SandThemeMode, SandThemeConfig> = {
  red_sand: {
    mode: 'red_sand',
    primaryTexturePath: '/textures/sand/red_sand_diff_2k.jpg',
    fallbackTexturePath: '/textures/sand/color.jpg',
    detailTexturePath: '/textures/sand/forrest_ground_01_diff_1k.jpg',
    fallbackColorHex: '#b67b56',
    textureRepeat: 58,
    horizonHazeHex: '#e6c3a1',
    skirtColorHex: '#bd8560',
    hemiGroundHex: '#b07550',
    dustColorHex: '#c28962',
    dustSpriteInnerRgba: 'rgba(208, 152, 114, 0.48)',
    dustSpriteMidRgba: 'rgba(186, 130, 94, 0.22)',
    dustSpriteOuterRgba: 'rgba(170, 116, 82, 0.0)',
  },
  classic_sand: {
    mode: 'classic_sand',
    primaryTexturePath: '/textures/sand/color.jpg',
    fallbackTexturePath: null,
    detailTexturePath: '/textures/sand/forrest_ground_01_diff_1k.jpg',
    fallbackColorHex: '#d8be92',
    textureRepeat: 64,
    horizonHazeHex: '#e3d5ba',
    skirtColorHex: '#d8c5a0',
    hemiGroundHex: '#b6976c',
    dustColorHex: '#c2a57d',
    dustSpriteInnerRgba: 'rgba(214, 188, 150, 0.48)',
    dustSpriteMidRgba: 'rgba(198, 171, 132, 0.2)',
    dustSpriteOuterRgba: 'rgba(188, 160, 122, 0.0)',
  },
  baseline_color: {
    mode: 'baseline_color',
    primaryTexturePath: null,
    fallbackTexturePath: null,
    detailTexturePath: null,
    fallbackColorHex: '#d8be92',
    textureRepeat: 64,
    horizonHazeHex: '#e3d5ba',
    skirtColorHex: '#d8c5a0',
    hemiGroundHex: '#b6976c',
    dustColorHex: '#c2a57d',
    dustSpriteInnerRgba: 'rgba(214, 188, 150, 0.48)',
    dustSpriteMidRgba: 'rgba(198, 171, 132, 0.2)',
    dustSpriteOuterRgba: 'rgba(188, 160, 122, 0.0)',
  },
};

export function getActiveSandTheme(): SandThemeConfig {
  return SAND_THEME_PRESETS[ACTIVE_SAND_THEME];
}

export function getHarmonizedFogColorHex(): string {
  const theme = getActiveSandTheme();
  const c = new THREE.Color(NEUTRAL_HAZE_HEX).lerp(
    new THREE.Color(theme.horizonHazeHex),
    clamp(SAND_TERRAIN_CONFIG.fogTintHarmony, 0, 1),
  );
  return `#${c.getHexString()}`;
}

export function getHarmonizedDustColorHex(): string {
  const theme = getActiveSandTheme();
  const c = new THREE.Color(NEUTRAL_DUST_HEX).lerp(
    new THREE.Color(theme.dustColorHex),
    clamp(SAND_TERRAIN_CONFIG.dustTintHarmony, 0, 1),
  );
  return `#${c.getHexString()}`;
}

const TRACK_SAND_RED = new THREE.Color('#b87d57');
const TRACK_SAND_CLASSIC = new THREE.Color('#d4b98d');
const TRACK_GRASS_EARTH = new THREE.Color('#77714e');

function terrainHash21(px: number, pz: number): number {
  let x = px * 123.34;
  x = x - Math.floor(x);
  let z = pz * 456.21;
  z = z - Math.floor(z);
  const d = x * (x + 45.32) + z * (z + 45.32);
  x += d;
  z += d;
  const prod = x * z;
  return prod - Math.floor(prod);
}

function terrainNoise2D(px: number, pz: number): number {
  const ix = Math.floor(px);
  const iz = Math.floor(pz);
  let fx = px - ix;
  let fz = pz - iz;
  fx = fx * fx * (3 - 2 * fx);
  fz = fz * fz * (3 - 2 * fz);
  const a = terrainHash21(ix, iz);
  const b = terrainHash21(ix + 1, iz);
  const c = terrainHash21(ix, iz + 1);
  const d = terrainHash21(ix + 1, iz + 1);
  return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
}

/**
 * Samples the blended local terrain surface tint (matching the terrain shader's sand-to-grass
 * height, slope, and multi-octave noise blend) so tire ruts match the exact local sand/earth color.
 */
export function sampleTerrainSurfaceTint(
  x: number,
  z: number,
  y: number,
  normalY: number,
  outColor: THREE.Color,
): THREE.Color {
  const theme = getActiveSandTheme();
  outColor.copy(theme.mode === 'red_sand' ? TRACK_SAND_RED : TRACK_SAND_CLASSIC);

  if (theme.detailTexturePath) {
    const nMacro = terrainNoise2D(x * 0.022, z * 0.022);
    const nMid = terrainNoise2D(x * 0.068 + 13.7, z * 0.068 + 9.2);
    const patchNoise = nMacro * 0.68 + nMid * 0.32;

    const slope = clamp(1 - normalY, 0, 1);
    const slopeMask =
      1 - smoothstep01((slope - SAND_TERRAIN_CONFIG.grassSlopeMax * 0.25) / (SAND_TERRAIN_CONFIG.grassSlopeMax * 0.75));
    const heightBias = (patchNoise - 0.5) * 3.2;
    const heightMask = 1 - smoothstep01((y + heightBias + 2.4) / 5.8);
    const patchMask = smoothstep01((patchNoise - 0.32) / 0.42);
    const grassWeight = clamp(
      slopeMask * heightMask * patchMask * SAND_TERRAIN_CONFIG.sandGrassBlend,
      0,
      0.85,
    );
    outColor.lerp(TRACK_GRASS_EARTH, grassWeight);
  }

  return outColor;
}

function configureTiledTexture(
  tex: THREE.Texture,
  repeat: number,
  isColor: boolean,
): THREE.Texture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 16;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates seamless tileable 512x512 procedural desert sand ripple + fine quartz grain
 * tangent-space normalMap and varied roughnessMap so directional sunlight carves crisp
 * highlights and shadows across dunes, ripples, and close-up terrain without blur.
 */
function createProceduralSandDetailMaps(repeat: number): {
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
} {
  const size = 512;
  const heights = new Float32Array(size * size);

  const hash2 = (x: number, y: number): number => {
    const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return h - Math.floor(h);
  };

  const tileNoise = (u: number, v: number, freq: number): number => {
    const gx = u * freq;
    const gy = v * freq;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const fx = gx - ix;
    const fy = gy - iy;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const x0 = ((ix % freq) + freq) % freq;
    const y0 = ((iy % freq) + freq) % freq;
    const x1 = (x0 + 1) % freq;
    const y1 = (y0 + 1) % freq;
    const a = hash2(x0, y0);
    const b = hash2(x1, y0);
    const c = hash2(x0, y1);
    const d = hash2(x1, y1);
    return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const vRad = v * Math.PI * 2;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const uRad = u * Math.PI * 2;

      // Wind-carved asymmetric sand ripples with organic lateral undulation
      const warp =
        Math.sin(uRad * 2 + vRad * 1) * 0.55 +
        Math.cos(uRad * 3 - vRad * 2) * 0.28 +
        (tileNoise(u, v, 8) - 0.5) * 0.85;
      const phase = vRad * 14 + uRad * 3 + warp * 1.45;
      // Asymmetric dune ripple profile (steeper leeward crest + gentler windward slope)
      const ripple = Math.sin(phase) * 0.52 + Math.sin(phase * 2 + 0.55) * 0.16;

      // Secondary cross-ripples + medium grit + crisp fine quartz sand grain
      const medGrit = (tileNoise(u, v, 32) - 0.5) * 0.34;
      const fineGrit = (tileNoise(u, v, 96) - 0.5) * 0.24;
      const microGrain = (hash2(x, y) - 0.5) * 0.18;

      heights[y * size + x] = ripple * 0.58 + medGrit + fineGrit + microGrain;
    }
  }

  const normalData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const strength = 3.2;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      // 3x3 Sobel gradient for crisp tangent-space normal encoding
      const tl = heights[ym * size + xm];
      const t = heights[ym * size + x];
      const tr = heights[ym * size + xp];
      const l = heights[y * size + xm];
      const r = heights[y * size + xp];
      const bl = heights[yp * size + xm];
      const b = heights[yp * size + x];
      const br = heights[yp * size + xp];

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * 0.25 * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * 0.25 * strength;

      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      normalData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normalData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normalData[idx + 3] = 255;

      // Varied roughness: sunlit crests & quartz facets ~0.68-0.78, troughs & hollows ~0.88-0.98
      const h = heights[y * size + x];
      const sparkle = hash2(x + 19, y + 73);
      const roughNorm = clamp(0.86 - h * 0.17 - (sparkle > 0.93 ? 0.14 : 0), 0.64, 0.98);
      const rv = Math.round(roughNorm * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;
    }
  }

  const normalMap = new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat);
  normalMap.generateMipmaps = true;
  configureTiledTexture(normalMap, repeat, false);

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.generateMipmaps = true;
  configureTiledTexture(roughnessMap, repeat, false);

  return { normalMap, roughnessMap };
}

/**
 * Synthesizes a crisp tangent-space normalMap via 3x3 Sobel luminance derivatives directly
 * from a loaded diffuse ground/detail texture (e.g. `forrest_ground_01_diff_1k.jpg`).
 */
function createNormalMapFromImage(
  image: CanvasImageSource,
  repeat: number,
  strength = 2.8,
): THREE.DataTexture | null {
  try {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, size, size);
    const pixels = ctx.getImageData(0, 0, size, size).data;

    const luma = new Float32Array(size * size);
    for (let i = 0; i < size * size; i++) {
      const p = i * 4;
      luma[i] = (pixels[p] * 0.299 + pixels[p + 1] * 0.587 + pixels[p + 2] * 0.114) / 255;
    }

    const normalData = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) % size;
        const xp = (x + 1) % size;

        const tl = luma[ym * size + xm];
        const t = luma[ym * size + x];
        const tr = luma[ym * size + xp];
        const l = luma[y * size + xm];
        const r = luma[y * size + xp];
        const bl = luma[yp * size + xm];
        const b = luma[yp * size + x];
        const br = luma[yp * size + xp];

        const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * 0.25 * strength;
        const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * 0.25 * strength;

        let nx = -dx;
        let ny = -dy;
        let nz = 1.0;
        const invLen = 1 / Math.hypot(nx, ny, nz);
        nx *= invLen;
        ny *= invLen;
        nz *= invLen;

        const idx = (y * size + x) * 4;
        normalData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
        normalData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        normalData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        normalData[idx + 3] = 255;
      }
    }

    const tex = new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat);
    tex.generateMipmaps = true;
    configureTiledTexture(tex, repeat, false);
    return tex;
  } catch {
    return null;
  }
}

/**
 * Generates procedural tileable stratified sandstone PBR normalMap & roughnessMap
 * so desert boulders & cliff outcrops catch sharp golden-hour grazing sunlight.
 */
function createProceduralRockMaps(): {
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
} {
  const size = 256;
  const heights = new Float32Array(size * size);
  const hash2 = (x: number, y: number): number => {
    const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return h - Math.floor(h);
  };

  for (let y = 0; y < size; y++) {
    const v = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;
      // Layered sedimentary sandstone striations + angular fracture crevices + coarse grit
      const strata =
        Math.sin(v * 11 + Math.sin(u * 2) * 0.7) * 0.45 +
        Math.cos(v * 23 + Math.sin(u * 3 + 1.2) * 0.5) * 0.25;
      const crack = Math.sin(u * 7 + v * 3) * Math.cos(u * 4 - v * 9) * 0.22;
      const grit = (hash2(x, y) - 0.5) * 0.26;
      heights[y * size + x] = strata + crack + grit;
    }
  }

  const normalData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const strength = 3.8;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp] - heights[y * size + xm]) * 0.5 * strength;
      const dy = (heights[yp * size + x] - heights[ym * size + x]) * 0.5 * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      normalData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normalData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normalData[idx + 3] = 255;

      const rv = Math.round(clamp(0.88 - heights[y * size + x] * 0.14, 0.72, 0.98) * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;
    }
  }

  const normalMap = new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat);
  normalMap.generateMipmaps = true;
  configureTiledTexture(normalMap, 2.5, false);

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.generateMipmaps = true;
  configureTiledTexture(roughnessMap, 2.5, false);

  return { normalMap, roughnessMap };
}

/**
 * Builds a layered, wind-sculpted desert sandstone boulder geometry with:
 * - Sharper horizontal sedimentary stratification shelves & wind-carved cliff relief
 * - Natural asymmetrical desert rock crags
 * - Broad grounded base that sinks cleanly into the dune without floating
 * - Warm sun-baked sandstone vertex colors (dark crevice base -> ochre strata -> pale sunlit cap)
 */
function createSculptedSandstoneGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1.0, 4);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const colors = new Float32Array(count * 3);

  const colBase = new THREE.Color('#664d37');
  const colMid = new THREE.Color('#9c7954');
  const colStrata = new THREE.Color('#bc9468');
  const colCap = new THREE.Color('#d4b68c');
  const tmp = new THREE.Color();

  for (let i = 0; i < count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const ang = Math.atan2(z, x);

    // Broaden lower skirt and gently flatten top like wind-eroded desert sandstone outcrops
    if (y < 0) {
      y *= 0.62;
      const skirtFlare = 1.0 + Math.abs(y) * 0.26;
      x *= skirtFlare;
      z *= skirtFlare;
    } else {
      y = Math.pow(y, 0.86) * 0.93;
    }

    // Sharper horizontal sedimentary strata shelves + organic angular cliff crag displacement
    const strata =
      0.105 * Math.sin(y * 12.5 + seed * 1.7) +
      0.058 * Math.cos(y * 25.0 + ang * 2.0 + seed);
    const crag =
      0.19 * Math.sin(x * 2.8 + seed * 2.1) * Math.cos(z * 2.5 - seed) +
      0.11 * Math.cos(x * 5.6 - z * 5.1 + y * 3.4 + seed * 1.3);

    const radialDisp = 1.0 + strata + crag;
    x *= radialDisp;
    z *= radialDisp;
    y += crag * 0.26;

    pos.setXYZ(i, x, y, z);

    // Stratified desert sandstone shading
    const heightT = clamp((y + 0.55) / 1.45, 0, 1);
    const band = 0.5 + 0.5 * Math.sin(y * 13.5 + seed * 1.7 + x * 1.2);
    tmp.copy(colBase).lerp(colMid, smoothstep01(heightT * 1.15));
    tmp.lerp(colStrata, band * 0.46 * heightT);
    tmp.lerp(colCap, clamp((heightT - 0.56) * 1.45, 0, 0.7));

    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Soft radial dark-sand contact shadow decal texture placed beneath sandstone boulders.
 */
function createRockContactShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(66, 48, 32, 0.62)');
    grad.addColorStop(0.58, 'rgba(78, 58, 39, 0.34)');
    grad.addColorStop(1, 'rgba(90, 70, 50, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function createArabicSignTexture(
  titleText: string,
  accentHex = '#e6a642',
  bgHex = '#1f1c18',
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);
    ctx.strokeStyle = 'rgba(230, 166, 66, 0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(22, 22, canvas.width - 44, canvas.height - 44);

    ctx.fillStyle = '#fbe8c4';
    ctx.font = 'bold 74px "Segoe UI", Tahoma, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(titleText, canvas.width / 2, canvas.height / 2 + 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a crisp Arabic desert workshop signboard texture ("ورشة الكراج").
 */
function createWorkshopSignTexture(): THREE.CanvasTexture {
  return createArabicSignTexture('ورشة الكراج', '#e6a642', '#1f1c18');
}

/**
 * Builds the 3D desert market stall / kiosk named "بيع الصيد" near the starting basin,
 * where players unload game from the vehicle trunk for cash and buy weapons, ammo & vehicle perks.
 */
function createHuntingKiosk(
  scene: THREE.Scene,
  disposables: Array<{ dispose(): void }>,
): { update(time: number): void } {
  const kx = HUNTING_SHOP_ZONE.x;
  const kz = HUNTING_SHOP_ZONE.z;
  const ky = sampleDuneHeight(kx, kz);

  const group = new THREE.Group();
  group.position.set(kx, ky, kz);
  group.rotation.y = HUNTING_SHOP_ZONE.yaw;
  scene.add(group);

  const woodMat = new THREE.MeshStandardMaterial({ color: '#7a5230', roughness: 0.88, metalness: 0.04 });
  const counterMat = new THREE.MeshStandardMaterial({ color: '#5c3c22', roughness: 0.84, metalness: 0.06 });
  const canopyMat = new THREE.MeshStandardMaterial({ color: '#8f3524', roughness: 0.82, metalness: 0.05 });
  const crateMat = new THREE.MeshStandardMaterial({ color: '#6b5335', roughness: 0.9 });
  const coolerMat = new THREE.MeshStandardMaterial({ color: '#d8e3eb', roughness: 0.45, metalness: 0.1 });
  const steelMat = new THREE.MeshStandardMaterial({ color: '#2b2f33', roughness: 0.65, metalness: 0.4 });
  const lanternMat = new THREE.MeshStandardMaterial({
    color: '#fff2c2',
    emissive: '#f5b041',
    emissiveIntensity: 1.1,
    roughness: 0.2,
  });
  const signTex = createArabicSignTexture('بيع الصيد', '#4ade80', '#18241b');
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.48, metalness: 0.12 });

  const deckGeo = new THREE.BoxGeometry(6.8, 0.34, 4.8);
  const deck = new THREE.Mesh(deckGeo, counterMat);
  deck.position.y = -0.11;
  deck.receiveShadow = true;
  group.add(deck);

  const postGeo = new THREE.BoxGeometry(0.22, 3.2, 0.22);
  for (const [px, pz] of [
    [-2.9, -1.9],
    [2.9, -1.9],
    [-2.9, 1.9],
    [2.9, 1.9],
  ]) {
    const post = new THREE.Mesh(postGeo, woodMat);
    post.position.set(px, 1.6, pz);
    post.castShadow = true;
    post.receiveShadow = true;
    group.add(post);
  }

  const backGeo = new THREE.BoxGeometry(6.0, 2.8, 0.18);
  const backWall = new THREE.Mesh(backGeo, woodMat);
  backWall.position.set(0, 1.45, -1.95);
  backWall.castShadow = true;
  backWall.receiveShadow = true;
  group.add(backWall);

  const counterGeo = new THREE.BoxGeometry(5.6, 1.05, 0.85);
  const counter = new THREE.Mesh(counterGeo, counterMat);
  counter.position.set(0, 0.58, 1.1);
  counter.castShadow = true;
  counter.receiveShadow = true;
  group.add(counter);

  const roofGeo = new THREE.BoxGeometry(7.2, 0.18, 5.2);
  const roof = new THREE.Mesh(roofGeo, canopyMat);
  roof.position.set(0, 3.28, 0.1);
  roof.rotation.x = 0.08;
  roof.castShadow = true;
  roof.receiveShadow = true;
  group.add(roof);

  const signGeo = new THREE.PlaneGeometry(3.8, 1.15);
  const signFront = new THREE.Mesh(signGeo, signMat);
  signFront.position.set(0, 3.55, 2.75);
  const signBack = new THREE.Mesh(signGeo, signMat);
  signBack.position.set(0, 3.55, -2.55);
  signBack.rotation.y = Math.PI;
  group.add(signFront, signBack);

  const coolerGeo = new THREE.BoxGeometry(0.95, 0.56, 0.58);
  const cooler = new THREE.Mesh(coolerGeo, coolerMat);
  cooler.position.set(-1.9, 0.34, 0.15);
  cooler.castShadow = true;
  group.add(cooler);

  const crateGeo = new THREE.BoxGeometry(0.7, 0.52, 0.7);
  const crate1 = new THREE.Mesh(crateGeo, crateMat);
  crate1.position.set(2.1, 0.32, -0.4);
  crate1.rotation.y = 0.25;
  crate1.castShadow = true;
  const crate2 = new THREE.Mesh(crateGeo, crateMat);
  crate2.position.set(2.2, 0.84, -0.45);
  crate2.rotation.y = -0.15;
  crate2.castShadow = true;
  group.add(crate1, crate2);

  const lanternGeo = new THREE.SphereGeometry(0.16, 10, 10);
  const lantern = new THREE.Mesh(lanternGeo, lanternMat);
  lantern.position.set(0, 2.75, 1.35);
  group.add(lantern);

  const mastGeo = new THREE.CylinderGeometry(0.055, 0.09, 10.5, 8);
  const mast = new THREE.Mesh(mastGeo, steelMat);
  mast.position.set(-3.3, 5.25, -2.1);
  mast.castShadow = true;
  group.add(mast);

  const bannerGeo = new THREE.PlaneGeometry(2.1, 0.9, 6, 1);
  bannerGeo.translate(1.05, 0, 0);
  const bannerMat = new THREE.MeshStandardMaterial({
    color: '#22c55e',
    roughness: 0.6,
    side: THREE.DoubleSide,
  });
  const banner = new THREE.Mesh(bannerGeo, bannerMat);
  banner.position.set(-3.3, 9.75, -2.1);
  group.add(banner);

  const ringGeo = new THREE.RingGeometry(HUNTING_SHOP_ZONE.radius - 0.28, HUNTING_SHOP_ZONE.radius, 48);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#4ade80',
    transparent: true,
    opacity: 0.4,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.y = 0.06;
  group.add(ring);

  disposables.push(
    woodMat,
    counterMat,
    canopyMat,
    crateMat,
    coolerMat,
    steelMat,
    lanternMat,
    signTex,
    signMat,
    deckGeo,
    postGeo,
    backGeo,
    counterGeo,
    roofGeo,
    signGeo,
    coolerGeo,
    crateGeo,
    lanternGeo,
    mastGeo,
    bannerGeo,
    bannerMat,
    ringGeo,
    ringMat,
  );

  return {
    update(time: number) {
      ringMat.opacity = 0.28 + 0.16 * (0.5 + 0.5 * Math.sin(time * 2.5 + 1.1));
      banner.rotation.y = Math.sin(time * 3.0 + 0.8) * 0.24;
    },
  };
}

/**
 * Builds the Arabian Desert Stable ("إسطبل الخيول") landmark grounded cleanly on the terrain heightmap:
 * mud-brick Najdi shelter with stall dividers, timber shade roof, fenced corral with wide open gate,
 * golden hay bales, stone water trough, hitching posts, warm glowing lanterns, tall banner, and Arabic signage.
 */
function createDesertStable(
  scene: THREE.Scene,
  disposables: Array<{ dispose(): void }>,
): { update(time: number): void } {
  const sx = STABLE_ZONE.x;
  const sz = STABLE_ZONE.z;
  const sy = sampleDuneHeight(sx, sz);

  const group = new THREE.Group();
  group.name = 'desert_stable_landmark';
  group.position.set(sx, sy, sz);
  group.rotation.y = STABLE_ZONE.yaw;
  scene.add(group);

  const adobeMat = new THREE.MeshStandardMaterial({ color: '#b58458', roughness: 0.94, metalness: 0.02 });
  const adobeTrimMat = new THREE.MeshStandardMaterial({ color: '#9c6e44', roughness: 0.92, metalness: 0.02 });
  const timberMat = new THREE.MeshStandardMaterial({ color: '#5c3c22', roughness: 0.88, metalness: 0.04 });
  const plankMat = new THREE.MeshStandardMaterial({ color: '#785130', roughness: 0.86, metalness: 0.03 });
  const shadeMat = new THREE.MeshStandardMaterial({ color: '#8f6a42', roughness: 0.92, metalness: 0.02 });
  const hayMat = new THREE.MeshStandardMaterial({ color: '#d4a84f', roughness: 0.95, metalness: 0.0 });
  const twineMat = new THREE.MeshStandardMaterial({ color: '#4a3520', roughness: 0.9 });
  const stoneMat = new THREE.MeshStandardMaterial({ color: '#7a7064', roughness: 0.9, metalness: 0.05 });
  const waterMat = new THREE.MeshStandardMaterial({
    color: '#2b7a94',
    roughness: 0.14,
    metalness: 0.22,
  });
  const brassMat = new THREE.MeshStandardMaterial({ color: '#8a6830', roughness: 0.45, metalness: 0.65 });
  const lanternGlowMat = new THREE.MeshStandardMaterial({
    color: '#fff4cf',
    emissive: '#f5a623',
    emissiveIntensity: 1.5,
    roughness: 0.2,
  });
  const signTex = createArabicSignTexture('إسطبل الخيول', '#f5b041', '#23170d');
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.5, metalness: 0.1 });

  // Grounded packed-earth stable floor pad (embedded slightly into sand so zero edge floats)
  const padGeo = new THREE.BoxGeometry(13.2, 0.36, 6.2);
  const padMesh = new THREE.Mesh(padGeo, adobeTrimMat);
  padMesh.position.set(0, -0.13, -4.6);
  padMesh.receiveShadow = true;
  group.add(padMesh);

  // Mud-brick back wall + side walls + traditional Najdi stepped parapet
  const backWallGeo = new THREE.BoxGeometry(12.4, 3.35, 0.45);
  const backWall = new THREE.Mesh(backWallGeo, adobeMat);
  backWall.position.set(0, 1.65, -7.25);
  backWall.castShadow = true;
  backWall.receiveShadow = true;
  group.add(backWall);

  const sideWallGeo = new THREE.BoxGeometry(0.45, 3.15, 5.4);
  for (const sideX of [-6.0, 6.0]) {
    const sw = new THREE.Mesh(sideWallGeo, adobeMat);
    sw.position.set(sideX, 1.55, -4.6);
    sw.castShadow = true;
    sw.receiveShadow = true;
    group.add(sw);
  }

  // Interior timber stall dividers (creates 3 open Arabian horse stalls)
  const stallDivGeo = new THREE.BoxGeometry(0.16, 1.45, 3.8);
  for (const divX of [-2.0, 2.0]) {
    const div = new THREE.Mesh(stallDivGeo, plankMat);
    div.position.set(divX, 0.72, -5.2);
    div.castShadow = true;
    div.receiveShadow = true;
    group.add(div);
  }

  // Front timber support posts + overhanging shaded pergola roof
  const pillarGeo = new THREE.BoxGeometry(0.28, 3.35, 0.28);
  for (const px of [-5.85, -2.0, 2.0, 5.85]) {
    const pillar = new THREE.Mesh(pillarGeo, timberMat);
    pillar.position.set(px, 1.66, -1.95);
    pillar.castShadow = true;
    pillar.receiveShadow = true;
    group.add(pillar);
  }

  const roofGeo = new THREE.BoxGeometry(13.2, 0.22, 6.4);
  const roof = new THREE.Mesh(roofGeo, shadeMat);
  roof.position.set(0, 3.42, -4.55);
  roof.rotation.x = 0.055;
  roof.castShadow = true;
  roof.receiveShadow = true;
  group.add(roof);

  // Decorative wooden cross-beams beneath pergola overhang
  const beamGeo = new THREE.BoxGeometry(13.4, 0.16, 0.18);
  for (const bz of [-7.0, -4.5, -2.0]) {
    const beam = new THREE.Mesh(beamGeo, timberMat);
    beam.position.set(0, 3.22, bz);
    beam.castShadow = true;
    group.add(beam);
  }

  // Prominent Arabic signboard ("إسطبل الخيول") on front fascia & rear
  const signGeo = new THREE.PlaneGeometry(4.4, 1.15);
  const signFront = new THREE.Mesh(signGeo, signMat);
  signFront.position.set(0, 3.92, -1.35);
  const signBack = new THREE.Mesh(signGeo, signMat);
  signBack.position.set(0, 3.92, -7.52);
  signBack.rotation.y = Math.PI;
  group.add(signFront, signBack);

  // Warm hanging brass lanterns illuminating the stalls & entrance
  const lanternBodyGeo = new THREE.CylinderGeometry(0.11, 0.13, 0.28, 8);
  const lanternCapGeo = new THREE.ConeGeometry(0.18, 0.14, 8);
  const chainGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.42, 6);
  for (const lx of [-3.9, 0, 3.9]) {
    const chain = new THREE.Mesh(chainGeo, brassMat);
    chain.position.set(lx, 3.0, -1.95);
    const body = new THREE.Mesh(lanternBodyGeo, lanternGlowMat);
    body.position.set(lx, 2.72, -1.95);
    const cap = new THREE.Mesh(lanternCapGeo, brassMat);
    cap.position.set(lx, 2.9, -1.95);
    group.add(chain, body, cap);
  }

  // Shaded Wooden Corral Fence (open 5.8m front gate facing +Z so horses & players ride freely)
  const fencePostGeo = new THREE.CylinderGeometry(0.09, 0.11, 1.48, 7);
  const railGeoLong = new THREE.BoxGeometry(0.08, 0.11, 10.2);
  const railGeoFront = new THREE.BoxGeometry(4.4, 0.11, 0.08);

  const addFencePost = (px: number, pz: number): void => {
    const p = new THREE.Mesh(fencePostGeo, timberMat);
    p.position.set(px, 0.66, pz);
    p.castShadow = true;
    p.receiveShadow = true;
    group.add(p);
  };

  // Left & right corral fence sides (z = -1.8 to +8.4)
  for (const sideX of [-7.4, 7.4]) {
    for (const pz of [-1.8, 0.75, 3.3, 5.85, 8.4]) addFencePost(sideX, pz);
    for (const ry of [0.58, 1.12]) {
      const rail = new THREE.Mesh(railGeoLong, plankMat);
      rail.position.set(sideX, ry, 3.3);
      rail.castShadow = true;
      group.add(rail);
    }
  }
  // Front left & right wings leaving wide open gateway between x = -3.0 and x = +3.0
  for (const wingSign of [-1, 1]) {
    addFencePost(wingSign * 5.2, 8.4);
    addFencePost(wingSign * 3.0, 8.4);
    for (const ry of [0.58, 1.12]) {
      const rail = new THREE.Mesh(railGeoFront, plankMat);
      rail.position.set(wingSign * 5.2, ry, 8.4);
      rail.castShadow = true;
      group.add(rail);
    }
  }

  // Golden Hay Bales stacked beside the shelter & corral
  const hayGeo = new THREE.BoxGeometry(1.15, 0.56, 0.68);
  const twineGeo = new THREE.BoxGeometry(1.17, 0.58, 0.04);
  const hayPlacements: Array<[number, number, number, number]> = [
    [-4.8, 0.28, -5.8, 0.06],
    [-4.6, 0.28, -5.0, -0.09],
    [-4.7, 0.84, -5.4, 0.14],
    [5.8, 0.28, 1.4, 0.22],
    [5.9, 0.28, 2.2, -0.12],
    [5.85, 0.84, 1.8, 0.05],
  ];
  for (const [hx, hy, hz, hRot] of hayPlacements) {
    const bale = new THREE.Mesh(hayGeo, hayMat);
    bale.position.set(hx, hy, hz);
    bale.rotation.y = hRot;
    bale.castShadow = true;
    bale.receiveShadow = true;
    const band1 = new THREE.Mesh(twineGeo, twineMat);
    band1.position.z = -0.18;
    const band2 = new THREE.Mesh(twineGeo, twineMat);
    band2.position.z = 0.18;
    bale.add(band1, band2);
    group.add(bale);
  }

  // Stone/Timber Water Trough with shimmering water surface
  const troughBaseGeo = new THREE.BoxGeometry(2.3, 0.62, 0.92);
  const troughMesh = new THREE.Mesh(troughBaseGeo, stoneMat);
  troughMesh.position.set(-5.3, 0.3, 4.6);
  troughMesh.rotation.y = 0.08;
  troughMesh.castShadow = true;
  troughMesh.receiveShadow = true;
  const waterGeo = new THREE.PlaneGeometry(1.96, 0.64);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.y = 0.32;
  troughMesh.add(waterMesh);
  group.add(troughMesh);

  // Wooden Hitching Posts outside the open corral gate
  const hitchPostGeo = new THREE.CylinderGeometry(0.08, 0.095, 1.24, 7);
  const hitchBarGeo = new THREE.CylinderGeometry(0.055, 0.055, 3.1, 7);
  hitchBarGeo.rotateZ(Math.PI / 2);
  for (const hx of [-5.2, 5.2]) {
    const p1 = new THREE.Mesh(hitchPostGeo, timberMat);
    p1.position.set(hx - 1.35, 0.58, 10.1);
    p1.castShadow = true;
    const p2 = new THREE.Mesh(hitchPostGeo, timberMat);
    p2.position.set(hx + 1.35, 0.58, 10.1);
    p2.castShadow = true;
    const bar = new THREE.Mesh(hitchBarGeo, plankMat);
    bar.position.set(hx, 1.05, 10.1);
    bar.castShadow = true;
    group.add(p1, p2, bar);
  }

  // Tall Desert Landmark Mast & Waving Amber-Gold Banner so Stable is visible from dunes
  const mastGeo = new THREE.CylinderGeometry(0.055, 0.095, 11.4, 8);
  const mast = new THREE.Mesh(mastGeo, timberMat);
  mast.position.set(6.5, 5.65, -1.6);
  mast.castShadow = true;
  group.add(mast);

  const bannerGeo = new THREE.PlaneGeometry(2.3, 0.95, 6, 1);
  bannerGeo.translate(1.15, 0, 0);
  const bannerMat = new THREE.MeshStandardMaterial({
    color: '#d97706',
    roughness: 0.62,
    side: THREE.DoubleSide,
  });
  const banner = new THREE.Mesh(bannerGeo, bannerMat);
  banner.position.set(6.5, 10.65, -1.6);
  group.add(banner);

  disposables.push(
    adobeMat,
    adobeTrimMat,
    timberMat,
    plankMat,
    shadeMat,
    hayMat,
    twineMat,
    stoneMat,
    waterMat,
    brassMat,
    lanternGlowMat,
    signTex,
    signMat,
    padGeo,
    backWallGeo,
    sideWallGeo,
    stallDivGeo,
    pillarGeo,
    roofGeo,
    beamGeo,
    signGeo,
    lanternBodyGeo,
    lanternCapGeo,
    chainGeo,
    fencePostGeo,
    railGeoLong,
    railGeoFront,
    hayGeo,
    twineGeo,
    troughBaseGeo,
    waterGeo,
    hitchPostGeo,
    hitchBarGeo,
    mastGeo,
    bannerGeo,
    bannerMat,
  );

  return {
    update(time: number) {
      lanternGlowMat.emissiveIntensity = 1.35 + 0.28 * Math.sin(time * 4.2);
      banner.rotation.y = Math.sin(time * 2.8 + 0.4) * 0.26;
    },
  };
}

/**
 * Builds the upgraded physical 3D enclosed Desert Workshop Bay ("ورشة الكراج") near spawn:
 * - Flattened concrete service bay slab + gentle front drive-in ramp (+Z local)
 * - Enclosed corrugated metal back wall & left/right side walls matching WORKSHOP_WALL_OBSTACLES 1:1
 * - Wide ~9.8m front opening flanked by sturdy safety-striped corner pillars
 * - Shaded corrugated roof, interior shop lights, grounded mechanic props, Arabic signboard,
 *   glowing ~12.5m bay perimeter, and tall landmark beacon visible across the dunes.
 */
function createWorkshopBuilding(
  scene: THREE.Scene,
  disposables: Array<{ dispose(): void }>,
): {
  update(time: number): void;
} {
  const wx = WORKSHOP_ZONE.x;
  const wz = WORKSHOP_ZONE.z;
  const wy = sampleDuneHeight(wx, wz);

  const group = new THREE.Group();
  group.position.set(wx, wy, wz);
  group.rotation.y = WORKSHOP_ZONE.yaw;
  scene.add(group);

  const concreteMat = new THREE.MeshStandardMaterial({
    color: '#9e9585',
    roughness: 0.94,
    metalness: 0.02,
  });
  const wallMat = new THREE.MeshStandardMaterial({
    color: '#8f7d65', // Sun-weathered desert corrugated steel/sandstone panels
    roughness: 0.86,
    metalness: 0.14,
  });
  const wallDadoMat = new THREE.MeshStandardMaterial({
    color: '#46413b', // Dark oil-resistant lower masonry wainscot
    roughness: 0.9,
    metalness: 0.1,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: '#2e3236',
    roughness: 0.65,
    metalness: 0.48,
  });
  const hazardStripeMat = new THREE.MeshStandardMaterial({
    color: '#d99a26',
    roughness: 0.6,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: '#5a534a',
    roughness: 0.74,
    metalness: 0.34,
  });
  const fasciaMat = new THREE.MeshStandardMaterial({
    color: '#342f2a',
    roughness: 0.72,
    metalness: 0.3,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: '#1d1e20',
    roughness: 0.95,
  });
  const toolboxMat = new THREE.MeshStandardMaterial({
    color: '#b5382a',
    roughness: 0.45,
    metalness: 0.35,
  });
  const tankMat = new THREE.MeshStandardMaterial({
    color: '#2d6887',
    roughness: 0.48,
    metalness: 0.42,
  });
  const lampMat = new THREE.MeshStandardMaterial({
    color: '#fff6dd',
    emissive: '#ffdf9e',
    emissiveIntensity: 0.95,
    roughness: 0.2,
  });
  const signTex = createWorkshopSignTexture();
  const signMat = new THREE.MeshStandardMaterial({
    map: signTex,
    roughness: 0.5,
    metalness: 0.15,
  });

  // 1. Grounded concrete service bay slab + gentle front drive-in ramp (+Z open entrance)
  // Top surface aligns 1:1 with WORKSHOP_SLAB_TOP_Y (+0.10m) in sampleWorkshopFloor()
  const slabThickness = 0.72;
  const slabGeo = new THREE.BoxGeometry(
    WORKSHOP_SLAB_HALF_W * 2,
    slabThickness,
    WORKSHOP_SLAB_HALF_D * 2,
  );
  const slab = new THREE.Mesh(slabGeo, concreteMat);
  slab.position.y = WORKSHOP_SLAB_TOP_Y - slabThickness * 0.5;
  slab.receiveShadow = true;
  slab.castShadow = true;
  group.add(slab);

  const rampThickness = 0.2;
  const rampSlopeAngle = Math.atan2(WORKSHOP_SLAB_TOP_Y, WORKSHOP_RAMP_LENGTH);
  const rampGeo = new THREE.BoxGeometry(
    WORKSHOP_RAMP_HALF_W * 2,
    rampThickness,
    WORKSHOP_RAMP_LENGTH + 0.08,
  );
  const ramp = new THREE.Mesh(rampGeo, concreteMat);
  ramp.position.set(
    0,
    WORKSHOP_SLAB_TOP_Y * 0.5 - rampThickness * 0.5,
    WORKSHOP_SLAB_HALF_D + WORKSHOP_RAMP_LENGTH * 0.5,
  );
  ramp.rotation.x = rampSlopeAngle;
  ramp.receiveShadow = true;
  group.add(ramp);

  // Service bay center pit/guide markings
  const laneGeo = new THREE.PlaneGeometry(0.2, 8.2);
  laneGeo.rotateX(-Math.PI / 2);
  const laneMat = new THREE.MeshBasicMaterial({
    color: '#d9a441',
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  for (const lx of [-2.4, 2.4]) {
    const lane = new THREE.Mesh(laneGeo, laneMat);
    lane.position.set(lx, 0.11, 0.3);
    group.add(lane);
  }

  // 2. Enclosed Workshop Bay Walls (aligned 1:1 with WORKSHOP_WALL_OBSTACLES)
  // Back wall (z = -5.45)
  const backWallGeo = new THREE.BoxGeometry(11.4, 4.55, 0.46);
  const backWall = new THREE.Mesh(backWallGeo, wallMat);
  backWall.position.set(0, 2.35, -5.45);
  backWall.castShadow = true;
  backWall.receiveShadow = true;
  group.add(backWall);

  const backDadoGeo = new THREE.BoxGeometry(11.46, 1.15, 0.52);
  const backDado = new THREE.Mesh(backDadoGeo, wallDadoMat);
  backDado.position.set(0, 0.65, -5.45);
  backDado.receiveShadow = true;
  group.add(backDado);

  // Left & Right enclosed side walls (x = ±5.45)
  const sideWallGeo = new THREE.BoxGeometry(0.46, 4.55, 10.9);
  const sideDadoGeo = new THREE.BoxGeometry(0.52, 1.15, 10.94);
  for (const sx of [-5.45, 5.45]) {
    const sw = new THREE.Mesh(sideWallGeo, wallMat);
    sw.position.set(sx, 2.35, 0);
    sw.castShadow = true;
    sw.receiveShadow = true;
    group.add(sw);

    const sd = new THREE.Mesh(sideDadoGeo, wallDadoMat);
    sd.position.set(sx, 0.65, 0);
    sd.receiveShadow = true;
    group.add(sd);
  }

  // Vertical steel structural ribs along walls & front entrance corner pillars (wide ~9.8m opening!)
  const colGeo = new THREE.BoxGeometry(0.5, 4.7, 0.5);
  const stripeGeo = new THREE.BoxGeometry(0.56, 0.9, 0.56);
  for (const [cx, cz, isFront] of [
    [-5.3, -5.3, false],
    [5.3, -5.3, false],
    [-5.3, 0, false],
    [5.3, 0, false],
    [-5.3, 5.2, true],
    [5.3, 5.2, true],
  ] as const) {
    const col = new THREE.Mesh(colGeo, steelMat);
    col.position.set(cx, 2.4, cz);
    col.castShadow = true;
    col.receiveShadow = true;
    group.add(col);

    if (isFront) {
      const bumper = new THREE.Mesh(stripeGeo, hazardStripeMat);
      bumper.position.set(cx, 0.72, cz);
      bumper.castShadow = true;
      group.add(bumper);
    }
  }

  // 3. Shaded Corrugated Steel Roof & Front Header Fascia
  const roofGeo = new THREE.BoxGeometry(12.2, 0.28, 12.2);
  const roof = new THREE.Mesh(roofGeo, roofMat);
  roof.position.set(0, 4.82, 0.15);
  roof.rotation.x = 0.03; // Slight rear slope
  roof.castShadow = true;
  roof.receiveShadow = true;
  group.add(roof);

  const fasciaGeo = new THREE.BoxGeometry(12.2, 0.72, 0.34);
  const frontFascia = new THREE.Mesh(fasciaGeo, fasciaMat);
  frontFascia.position.set(0, 4.68, 5.65);
  frontFascia.castShadow = true;
  group.add(frontFascia);

  // Overhead shop LED work lights inside the bay
  const lampGeo = new THREE.BoxGeometry(3.2, 0.1, 0.28);
  for (const lz of [-2.4, 1.8]) {
    const lamp = new THREE.Mesh(lampGeo, lampMat);
    lamp.position.set(0, 4.58, lz);
    group.add(lamp);
  }

  // 4. Prominent Arabic Signboard ("ورشة الكراج") on front entrance canopy
  const signGeo = new THREE.PlaneGeometry(6.2, 1.5);
  const signFront = new THREE.Mesh(signGeo, signMat);
  signFront.position.set(0, 5.35, 5.86);
  group.add(signFront);

  const signBack = new THREE.Mesh(signGeo, signMat);
  signBack.position.set(0, 5.35, -5.8);
  signBack.rotation.y = Math.PI;
  group.add(signBack);

  // 5. Grounded Interior Workshop Props tucked along side/back walls (zero drive-in obstruction)
  const tirePropGeo = new THREE.TorusGeometry(0.42, 0.16, 10, 18);
  tirePropGeo.rotateX(Math.PI / 2);
  for (let t = 0; t < 3; t++) {
    const tire = new THREE.Mesh(tirePropGeo, tireMat);
    tire.position.set(-4.35, 0.26 + t * 0.31, -3.5 + (t === 2 ? 0.05 : 0));
    tire.castShadow = true;
    tire.receiveShadow = true;
    group.add(tire);
  }
  const leanTire = new THREE.Mesh(tirePropGeo, tireMat);
  leanTire.rotation.x = 0.24;
  leanTire.rotation.y = 0.5;
  leanTire.position.set(-4.3, 0.52, -2.35);
  leanTire.castShadow = true;
  group.add(leanTire);

  // Mechanic red rolling toolbox chest + workbench along back wall
  const workbenchGeo = new THREE.BoxGeometry(3.4, 0.92, 0.85);
  const workbench = new THREE.Mesh(workbenchGeo, steelMat);
  workbench.position.set(0, 0.56, -4.65);
  workbench.castShadow = true;
  workbench.receiveShadow = true;
  group.add(workbench);

  const toolboxGeo = new THREE.BoxGeometry(0.85, 1.12, 1.4);
  const toolbox = new THREE.Mesh(toolboxGeo, toolboxMat);
  toolbox.position.set(-4.45, 0.66, 0.85);
  toolbox.castShadow = true;
  toolbox.receiveShadow = true;
  group.add(toolbox);

  // Compressed air tank & spare fuel cans along right wall
  const tankGeo = new THREE.CylinderGeometry(0.32, 0.32, 1.3, 14);
  tankGeo.rotateX(Math.PI / 2);
  const tank = new THREE.Mesh(tankGeo, tankMat);
  tank.position.set(4.45, 0.44, -2.6);
  tank.castShadow = true;
  group.add(tank);

  const canGeo = new THREE.BoxGeometry(0.26, 0.5, 0.4);
  for (let c = 0; c < 3; c++) {
    const can = new THREE.Mesh(canGeo, toolboxMat);
    can.position.set(4.5, 0.35, 1.4 + c * 0.52);
    can.rotation.y = c * 0.28;
    can.castShadow = true;
    group.add(can);
  }

  // 6. Glowing Ground Zone Perimeter marking the ~12.5m workshop trigger zone
  const zoneRingGeo = new THREE.RingGeometry(WORKSHOP_ZONE.radius - 0.45, WORKSHOP_ZONE.radius, 56);
  zoneRingGeo.rotateX(-Math.PI / 2);
  const zoneRingMat = new THREE.MeshBasicMaterial({
    color: '#f0b454',
    transparent: true,
    opacity: 0.48,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const zoneRing = new THREE.Mesh(zoneRingGeo, zoneRingMat);
  zoneRing.position.set(0, 0.14, 0);
  zoneRing.renderOrder = 2;
  group.add(zoneRing);

  // 7. Tall Workshop Landmark Mast + Pulsing Beacon visible from across the dunes
  const tallMastGeo = new THREE.CylinderGeometry(0.05, 0.11, 12.0, 8);
  const tallMast = new THREE.Mesh(tallMastGeo, steelMat);
  tallMast.position.set(-5.6, 6.0, -5.6);
  tallMast.castShadow = true;
  group.add(tallMast);

  const beaconOrbGeo = new THREE.SphereGeometry(0.38, 12, 10);
  const beaconOrbMat = new THREE.MeshStandardMaterial({
    color: '#ffd06b',
    emissive: '#ff9d1c',
    emissiveIntensity: 1.6,
    roughness: 0.25,
  });
  const beaconOrb = new THREE.Mesh(beaconOrbGeo, beaconOrbMat);
  beaconOrb.position.set(-5.6, 12.15, -5.6);
  group.add(beaconOrb);

  const workshopFlagGeo = new THREE.PlaneGeometry(2.5, 1.08, 6, 1);
  workshopFlagGeo.translate(1.25, 0, 0);
  const workshopFlagMat = new THREE.MeshStandardMaterial({
    color: '#e59a24',
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const workshopFlag = new THREE.Mesh(workshopFlagGeo, workshopFlagMat);
  workshopFlag.position.set(-5.55, 10.9, -5.6);
  workshopFlag.castShadow = true;
  group.add(workshopFlag);

  disposables.push(
    concreteMat,
    wallMat,
    wallDadoMat,
    steelMat,
    hazardStripeMat,
    roofMat,
    fasciaMat,
    tireMat,
    toolboxMat,
    tankMat,
    lampMat,
    signTex,
    signMat,
    slabGeo,
    rampGeo,
    laneGeo,
    laneMat,
    backWallGeo,
    backDadoGeo,
    sideWallGeo,
    sideDadoGeo,
    colGeo,
    stripeGeo,
    roofGeo,
    fasciaGeo,
    lampGeo,
    signGeo,
    tirePropGeo,
    workbenchGeo,
    toolboxGeo,
    tankGeo,
    canGeo,
    zoneRingGeo,
    zoneRingMat,
    tallMastGeo,
    beaconOrbGeo,
    beaconOrbMat,
    workshopFlagGeo,
    workshopFlagMat,
  );

  return {
    update(time: number) {
      zoneRingMat.opacity = 0.34 + 0.22 * (0.5 + 0.5 * Math.sin(time * 2.6));
      beaconOrbMat.emissiveIntensity = 1.1 + 1.1 * (0.5 + 0.5 * Math.sin(time * 3.4));
      workshopFlag.rotation.y = 0.2 + Math.sin(time * 3.8) * 0.2;
    },
  };
}

/**
 * Golden-hour sunset desert sky gradient dome:
 * Deep desert cobalt zenith fading smoothly through warm champagne-apricot sky into glowing
 * golden sand-haze horizon that matches scene.fog seamlessly.
 */
function createDesertSky(sunDirection: THREE.Vector3, horizonHazeHex: string): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(900, 32, 24);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDirection.clone().normalize() },
      uZenithColor: { value: new THREE.Color('#3b6796') },
      uMidSkyColor: { value: new THREE.Color('#cfb090') },
      uHorizonColor: { value: new THREE.Color(horizonHazeHex) },
      uSunColor: { value: new THREE.Color('#ffe5b8') },
      uWarmGlowColor: { value: new THREE.Color('#f4a866') },
      uSunDiscVisible: { value: 1.0 },
      uRayleighStrength: { value: 0.34 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uZenithColor;
      uniform vec3 uMidSkyColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uSunColor;
      uniform vec3 uWarmGlowColor;
      uniform float uSunDiscVisible;
      uniform float uRayleighStrength;
      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = clamp(dir.y, 0.0, 1.0);
        vec3 col = mix(uHorizonColor, uMidSkyColor, smoothstep(0.015, 0.24, h));
        col = mix(col, uZenithColor, smoothstep(0.18, 0.82, h));

        // Physical Rayleigh + Mie atmospheric scattering around the sun/horizon
        vec3 sDir = normalize(uSunDir);
        float sunDot = max(dot(dir, sDir), 0.0);
        float rayleighPhase = 0.75 * (1.0 + sunDot * sunDot);
        float aboveHorizon = smoothstep(-0.04, 0.14, dir.y);
        float horizonBand = exp(-abs(dir.y) * 5.0);
        col = mix(col, uWarmGlowColor, pow(sunDot, 2.6) * uRayleighStrength * horizonBand * uSunDiscVisible);
        col = mix(col, uSunColor, pow(sunDot, 10.0) * 0.22 * rayleighPhase * aboveHorizon * uSunDiscVisible);
        col += uSunColor * pow(sunDot, 180.0) * 0.58 * aboveHorizon * uSunDiscVisible;
        col += uSunColor * smoothstep(0.9989, 0.9997, sunDot) * 1.15 * aboveHorizon * uSunDiscVisible;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(skyGeo, skyMat);
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Generates a golden-hour sunset PMREM environment map via PMREMGenerator so PBR vehicle bodies,
 * chrome grilles/mirrors, horse coats, leather saddles, and sand catch realistic sky/sunset reflections.
 */
function createGoldenHourPmrem(
  renderer: THREE.WebGLRenderer,
  sunDirection: THREE.Vector3,
  horizonHazeHex: string,
): THREE.WebGLRenderTarget | null {
  try {
    const pmremGen = new THREE.PMREMGenerator(renderer);
    pmremGen.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    const envSky = createDesertSky(sunDirection, horizonHazeHex);
    envSky.scale.setScalar(0.1);
    envScene.add(envSky);

    // Warm sunlit desert floor hemisphere bounce inside the environment probe
    const bounceGeo = new THREE.SphereGeometry(60, 16, 12, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5);
    const bounceMat = new THREE.MeshBasicMaterial({
      color: '#b87f56',
      side: THREE.BackSide,
    });
    const bounceMesh = new THREE.Mesh(bounceGeo, bounceMat);
    envScene.add(bounceMesh);

    // Bright golden sun disc key light source for crisp automotive/chrome specular highlights
    const sunOrbGeo = new THREE.SphereGeometry(6.5, 16, 12);
    const sunOrbMat = new THREE.MeshBasicMaterial({ color: '#fff1d0' });
    const sunOrb = new THREE.Mesh(sunOrbGeo, sunOrbMat);
    sunOrb.position.copy(sunDirection).multiplyScalar(55);
    envScene.add(sunOrb);

    const envRT = pmremGen.fromScene(envScene, 0.035);

    envSky.geometry.dispose();
    (envSky.material as THREE.Material).dispose();
    bounceGeo.dispose();
    bounceMat.dispose();
    sunOrbGeo.dispose();
    sunOrbMat.dispose();
    pmremGen.dispose();

    return envRT;
  } catch (err) {
    console.warn('[desert-offroad] Procedural golden-hour PMREM unavailable; using fallback lights:', err);
    return null;
  }
}

/**
 * Layer 4 Volumetric Light: Subtle sun-aligned atmospheric haze & crepuscular god-rays dome
 * clamped strictly so terrain, vehicles, wildlife, and `منظار` scope optics stay crystal clear.
 */
function createVolumetricSunHaze(sunDirection: THREE.Vector3): {
  mesh: THREE.Mesh;
  uniforms: {
    uSunDir: { value: THREE.Vector3 };
    uTime: { value: number };
    uStrength: { value: number };
  };
} {
  const geo = new THREE.SphereGeometry(780, 32, 20);
  const uniforms = {
    uSunDir: { value: sunDirection.clone().normalize() },
    uTime: { value: 0 },
    uStrength: { value: 1.0 },
  };
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    blending: THREE.AdditiveBlending,
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform float uStrength;
      varying vec3 vDir;

      void main() {
        vec3 dir = normalize(vDir);
        vec3 sDir = normalize(uSunDir);
        float sunCos = max(dot(dir, sDir), 0.0);

        // Build tangent basis around sun direction to project gentle volumetric god-ray shafts
        vec3 upRef = vec3(0.0, 1.0, 0.0);
        vec3 sRight = normalize(cross(upRef, sDir));
        vec3 sUp = cross(sDir, sRight);
        float lx = dot(dir, sRight);
        float ly = dot(dir, sUp);
        float rayAng = atan(ly, lx);

        float shaftA = 0.5 + 0.5 * sin(rayAng * 9.0 + uTime * 0.14);
        float shaftB = 0.5 + 0.5 * sin(rayAng * 17.0 - uTime * 0.09 + 1.4);
        float shafts = mix(0.62, 1.0, shaftA * 0.65 + shaftB * 0.35);

        float aboveGround = smoothstep(-0.04, 0.22, dir.y);
        float lowHaze = exp(-max(dir.y, 0.0) * 4.5);
        float rayGlow = pow(sunCos, 6.0) * shafts * 0.115 * aboveGround;
        float coreHaze = pow(sunCos, 24.0) * 0.09 * aboveGround;
        float dustBloom = pow(sunCos, 3.0) * lowHaze * 0.055;

        float intensity = clamp((rayGlow + coreHaze + dustBloom) * uStrength, 0.0, 0.18);
        vec3 warmCol = mix(vec3(0.96, 0.72, 0.44), vec3(1.0, 0.90, 0.70), pow(sunCos, 8.0));
        gl_FragColor = vec4(warmCol * intensity, intensity);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return { mesh, uniforms };
}

export function createDesertEnvironment(
  scene: THREE.Scene,
  renderer?: THREE.WebGLRenderer,
): DesertEnvironment {
  const disposables: Array<{ dispose(): void }> = [];
  let isDisposed = false;
  const sandTheme = getActiveSandTheme();
  const harmonizedFogHex = getHarmonizedFogColorHex();
  const baseThemeRepeat =
    sandTheme.mode === 'red_sand' ? SAND_TERRAIN_CONFIG.terrainRepeat : sandTheme.textureRepeat;
  const primaryRepeat = Math.max(8, baseThemeRepeat * SAND_TERRAIN_CONFIG.tilingRepeatMultiplier);
  const detailRepeat = primaryRepeat * SAND_TERRAIN_CONFIG.detailRepeatRatio;

  // Cinematic Golden-Hour / Sunset desert sun (~18 deg elevation) for rich dune shadows & warm rim highlights
  const sunDirection = new THREE.Vector3(-0.78, 0.31, -0.54).normalize();

  // Matching FogExp2 & background so distant dunes dissolve organically into golden desert horizon haze
  scene.fog = new THREE.FogExp2(harmonizedFogHex, 0.0046 * SAND_TERRAIN_CONFIG.fogDensityMultiplier);
  scene.background = new THREE.Color(harmonizedFogHex);

  // Layer 3: Golden-Hour Sunset PMREM Environment Map (with safe WebGL fallback)
  if (renderer) {
    const envRT = createGoldenHourPmrem(renderer, sunDirection, harmonizedFogHex);
    if (envRT) {
      scene.environment = envRT.texture;
      disposables.push(envRT);
    }
  }

  // Sky dome + Layer 4 subtle sun-aligned volumetric atmospheric haze / god-rays
  const skyMesh = createDesertSky(sunDirection, harmonizedFogHex);
  scene.add(skyMesh);
  disposables.push(skyMesh.geometry, skyMesh.material as THREE.Material);

  const volumetricHaze = createVolumetricSunHaze(sunDirection);
  scene.add(volumetricHaze.mesh);
  disposables.push(volumetricHaze.mesh.geometry, volumetricHaze.mesh.material as THREE.Material);
  let targetVolumetricStrength = 1.0;

  // Golden-hour balanced lighting: cool twilight-sky shadow fill + warm terracotta sand bounce
  const hemiLight = new THREE.HemisphereLight('#a8c8e8', sandTheme.hemiGroundHex, 0.86);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight('#ffe4bd', 2.15);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.radius = 2.6;
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 260;
  const shadowHalf = 52;
  sunLight.shadow.camera.left = -shadowHalf;
  sunLight.shadow.camera.right = shadowHalf;
  sunLight.shadow.camera.top = shadowHalf;
  sunLight.shadow.camera.bottom = -shadowHalf;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.032;
  sunLight.position.copy(sunDirection).multiplyScalar(115);
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Procedural Dune Terrain Mesh (higher 240x240 vertex density linked 1:1 to src/lib/terrain.ts)
  const terrainSize = WORLD_RADIUS * 2 + 40;
  const segments = 240;
  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, segments, segments);
  terrainGeo.rotateX(-Math.PI / 2);

  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  const vertexCount = posAttr.count;
  const colors = new Float32Array(vertexCount * 3);

  // Very gentle sunlit macro variation kept near white (#f3ece5..#ffffff) so neither sand nor grass maps wash out
  const colFirm = new THREE.Color('#f4eee8');
  const colGold = new THREE.Color('#fcf8f3');
  const colCrest = new THREE.Color('#ffffff');
  const colSlip = new THREE.Color('#efe5db');
  const tmpColor = new THREE.Color();

  for (let i = 0; i < vertexCount; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    const h = sampleDuneHeight(vx, vz);
    posAttr.setY(i, h);

    const normal = sampleDuneNormal(vx, vz);
    const softness = sampleSandSoftness(vx, vz, h, normal.y);

    const elevT = clamp((h + 5) / 17, 0, 1);
    const steepT = clamp((1 - normal.y) * 5.2, 0, 1);

    tmpColor.copy(colFirm).lerp(colGold, clamp(elevT * 0.85 + 0.18, 0, 1));
    tmpColor.lerp(colCrest, clamp((elevT - 0.55) * 1.4, 0, 0.72));
    tmpColor.lerp(colSlip, clamp(steepT * 0.55 * softness, 0, 0.48));

    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.setAttribute('uv1', terrainGeo.attributes.uv.clone());
  terrainGeo.computeVertexNormals();
  terrainGeo.computeTangents();

  const textureLoader = new THREE.TextureLoader();

  // Procedural seamless sand-ripple + fine quartz grain normalMap & varied roughnessMap
  const proceduralSandMaps = createProceduralSandDetailMaps(primaryRepeat);
  disposables.push(proceduralSandMaps.normalMap, proceduralSandMaps.roughnessMap);

  // Tactile desert sand PBR material: varied roughnessMap + crisp normalMap + bumpMap relief
  // + golden-hour HDRI fill lets directional sunlight carve dune crests, wind ripples, ground grit, and tire ruts.
  const terrainMat = new THREE.MeshPhysicalMaterial({
    color: sandTheme.primaryTexturePath ? '#ffffff' : sandTheme.fallbackColorHex,
    vertexColors: true,
    normalMap: proceduralSandMaps.normalMap,
    normalScale: new THREE.Vector2(SAND_TERRAIN_CONFIG.normalScale, SAND_TERRAIN_CONFIG.normalScale),
    roughnessMap: proceduralSandMaps.roughnessMap,
    roughness: 0.92,
    metalness: 0.0,
    specularIntensity: 0.34,
    envMapIntensity: 0.42,
  });

  // Neutral 1x1 placeholder textures so custom samplers are always valid on frame 1
  const neutralDetailTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  neutralDetailTex.needsUpdate = true;
  const neutralNormalTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  neutralNormalTex.needsUpdate = true;
  disposables.push(neutralDetailTex, neutralNormalTex);

  // Live Real-Time Sand Simulation Heightfield (256x256 toroidal world-wrapped RGBA DataTexture, 90m window)
  // R = tire rut depression depth, G = pushed-aside raised sand berm, B = churned loose sand factor
  const SAND_SIM_RES = 256;
  const SAND_SIM_WORLD_SIZE = 90.0;
  const SAND_SIM_TEXEL_M = SAND_SIM_WORLD_SIZE / SAND_SIM_RES;
  const sandSimData = new Uint8Array(SAND_SIM_RES * SAND_SIM_RES * 4);
  const sandSimTex = new THREE.DataTexture(sandSimData, SAND_SIM_RES, SAND_SIM_RES, THREE.RGBAFormat);
  sandSimTex.wrapS = THREE.RepeatWrapping;
  sandSimTex.wrapT = THREE.RepeatWrapping;
  sandSimTex.minFilter = THREE.LinearFilter;
  sandSimTex.magFilter = THREE.LinearFilter;
  sandSimTex.generateMipmaps = false;
  sandSimTex.colorSpace = THREE.NoColorSpace;
  sandSimTex.needsUpdate = true;
  disposables.push(sandSimTex);

  let sandSimCenterCellX = 0;
  let sandSimCenterCellZ = 0;
  let sandSimDirty = false;
  let sandErosionRow = 0;

  const clearSandCell = (cx: number, cz: number): void => {
    const tx = ((cx % SAND_SIM_RES) + SAND_SIM_RES) % SAND_SIM_RES;
    const tz = ((cz % SAND_SIM_RES) + SAND_SIM_RES) % SAND_SIM_RES;
    const idx = (tz * SAND_SIM_RES + tx) * 4;
    sandSimData[idx] = 0;
    sandSimData[idx + 1] = 0;
    sandSimData[idx + 2] = 0;
    sandSimData[idx + 3] = 255;
  };

  const scrollSandWindowTo = (focusX: number, focusZ: number): void => {
    const nextCellX = Math.floor(focusX / SAND_SIM_TEXEL_M);
    const nextCellZ = Math.floor(focusZ / SAND_SIM_TEXEL_M);
    const dx = nextCellX - sandSimCenterCellX;
    const dz = nextCellZ - sandSimCenterCellZ;
    if (dx === 0 && dz === 0) return;

    const half = SAND_SIM_RES >> 1;
    if (Math.abs(dx) >= half || Math.abs(dz) >= half) {
      sandSimData.fill(0);
      sandSimCenterCellX = nextCellX;
      sandSimCenterCellZ = nextCellZ;
      sandSimDirty = true;
      return;
    }

    // Clear only newly entered leading strips so tracks never wrap/ghost 90m ahead
    if (dx !== 0) {
      const step = Math.sign(dx);
      for (let s = 1; s <= Math.abs(dx); s++) {
        const edgeX = sandSimCenterCellX + step * (half - 1 + s);
        for (let z = sandSimCenterCellZ - half; z < sandSimCenterCellZ + half; z++) {
          clearSandCell(edgeX, z);
        }
      }
    }
    if (dz !== 0) {
      const step = Math.sign(dz);
      for (let s = 1; s <= Math.abs(dz); s++) {
        const edgeZ = sandSimCenterCellZ + step * (half - 1 + s);
        for (let x = nextCellX - half; x < nextCellX + half; x++) {
          clearSandCell(x, edgeZ);
        }
      }
    }
    sandSimCenterCellX = nextCellX;
    sandSimCenterCellZ = nextCellZ;
    sandSimDirty = true;
  };

  const stampSandImprint = (
    worldX: number,
    worldZ: number,
    radiusM: number,
    depthStrength: number,
    bermStrength: number,
  ): void => {
    const cx = worldX / SAND_SIM_TEXEL_M;
    const cz = worldZ / SAND_SIM_TEXEL_M;
    const half = (SAND_SIM_RES >> 1) - 4;
    if (Math.abs(cx - sandSimCenterCellX) > half || Math.abs(cz - sandSimCenterCellZ) > half) {
      return;
    }

    const outerR = Math.max(radiusM * 1.95, SAND_SIM_TEXEL_M * 1.4);
    const rCells = Math.ceil(outerR / SAND_SIM_TEXEL_M);
    const minX = Math.floor(cx) - rCells;
    const maxX = Math.floor(cx) + rCells;
    const minZ = Math.floor(cz) - rCells;
    const maxZ = Math.floor(cz) + rCells;

    const dep255 = clamp(depthStrength, 0, 1) * 255;
    const berm255 = clamp(bermStrength, 0, 1) * 255;

    for (let iz = minZ; iz <= maxZ; iz++) {
      const tz = ((iz % SAND_SIM_RES) + SAND_SIM_RES) % SAND_SIM_RES;
      const distZ = (iz + 0.5) * SAND_SIM_TEXEL_M - worldZ;
      for (let ix = minX; ix <= maxX; ix++) {
        const distX = (ix + 0.5) * SAND_SIM_TEXEL_M - worldX;
        const dist = Math.hypot(distX, distZ);
        if (dist > outerR) continue;

        const tx = ((ix % SAND_SIM_RES) + SAND_SIM_RES) % SAND_SIM_RES;
        const idx = (tz * SAND_SIM_RES + tx) * 4;
        const rNorm = dist / radiusM;

        if (rNorm < 1.0) {
          // Gaussian tire trench compression inside footprint
          const groove = Math.cos(rNorm * Math.PI * 0.5);
          const gVal = groove * groove * dep255;
          if (gVal > sandSimData[idx]) {
            sandSimData[idx] = Math.min(255, Math.round(gVal));
          }
          // Compress any existing berm inside the tire center back down
          sandSimData[idx + 1] = Math.round(sandSimData[idx + 1] * (1 - groove * 0.72));
          // Mark churned sand disturbance
          const churn = Math.min(255, Math.round(groove * dep255 * 1.15));
          if (churn > sandSimData[idx + 2]) sandSimData[idx + 2] = churn;
        } else {
          // Raised pushed-aside sand berm ring around the outer tire shoulder (1.0 .. 1.95 * radiusM)
          const ringT = (rNorm - 1.0) / 0.95;
          const ringBell = Math.sin(clamp(ringT, 0, 1) * Math.PI);
          const bVal = ringBell * berm255;
          if (bVal > sandSimData[idx + 1]) {
            sandSimData[idx + 1] = Math.min(255, Math.round(bVal));
          }
          const churn = Math.min(255, Math.round(ringBell * berm255 * 0.65));
          if (churn > sandSimData[idx + 2]) sandSimData[idx + 2] = churn;
        }
        sandSimData[idx + 3] = 255;
      }
    }
    sandSimDirty = true;
  };

  const detailUniforms = {
    uGrassMap: { value: neutralDetailTex as THREE.Texture },
    uHasGrassMap: { value: 0.0 },
    uGroundNormalMap: { value: neutralNormalTex as THREE.Texture },
    uHasGroundNormal: { value: 0.0 },
    uSunDir: { value: sunDirection.clone().normalize() },
    uRainWetness: { value: 0.0 },
    uSandDeformMap: { value: sandSimTex as THREE.Texture },
    uSandSimCenter: { value: new THREE.Vector2(0, 0) },
    uSandSimWorldSize: { value: SAND_SIM_WORLD_SIZE },
    uSandSimTexel: { value: 1.0 / SAND_SIM_RES },
    uDetailRepeatRatio: { value: SAND_TERRAIN_CONFIG.detailRepeatRatio },
    uSandGrassBlend: { value: clamp(SAND_TERRAIN_CONFIG.sandGrassBlend, 0, 1) },
    uGrassSlopeMax: { value: clamp(SAND_TERRAIN_CONFIG.grassSlopeMax, 0.01, 0.45) },
    uDetailBlendStrength: { value: clamp(SAND_TERRAIN_CONFIG.detailBlendStrength, 0, 0.4) },
    uWindRippleStrength: { value: clamp(SAND_TERRAIN_CONFIG.windRippleStrength, 0, 0.16) },
    uMicroDetailRepeat: { value: SAND_TERRAIN_CONFIG.microDetailRepeatMultiplier },
    uMicroDetailNormalStrength: { value: SAND_TERRAIN_CONFIG.microDetailNormalStrength },
    uGroundNormalBoost: { value: SAND_TERRAIN_CONFIG.groundNormalBoost },
  };

  // Seamless world-space height / slope / multi-octave noise sand-to-grass blend (kept intact)
  // paired with live GPU sand deformation heightfield (vertex depression + raised berms + finite-diff
  // rut normals), multi-layer normal/bump relief, and backlit dune-crest subsurface scattering.
  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms.uGrassMap = detailUniforms.uGrassMap;
    shader.uniforms.uHasGrassMap = detailUniforms.uHasGrassMap;
    shader.uniforms.uGroundNormalMap = detailUniforms.uGroundNormalMap;
    shader.uniforms.uHasGroundNormal = detailUniforms.uHasGroundNormal;
    shader.uniforms.uSunDir = detailUniforms.uSunDir;
    shader.uniforms.uRainWetness = detailUniforms.uRainWetness;
    shader.uniforms.uSandDeformMap = detailUniforms.uSandDeformMap;
    shader.uniforms.uSandSimCenter = detailUniforms.uSandSimCenter;
    shader.uniforms.uSandSimWorldSize = detailUniforms.uSandSimWorldSize;
    shader.uniforms.uSandSimTexel = detailUniforms.uSandSimTexel;
    shader.uniforms.uDetailRepeatRatio = detailUniforms.uDetailRepeatRatio;
    shader.uniforms.uSandGrassBlend = detailUniforms.uSandGrassBlend;
    shader.uniforms.uGrassSlopeMax = detailUniforms.uGrassSlopeMax;
    shader.uniforms.uDetailBlendStrength = detailUniforms.uDetailBlendStrength;
    shader.uniforms.uWindRippleStrength = detailUniforms.uWindRippleStrength;
    shader.uniforms.uMicroDetailRepeat = detailUniforms.uMicroDetailRepeat;
    shader.uniforms.uMicroDetailNormalStrength = detailUniforms.uMicroDetailNormalStrength;
    shader.uniforms.uGroundNormalBoost = detailUniforms.uGroundNormalBoost;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uSandDeformMap;
        uniform vec2 uSandSimCenter;
        uniform float uSandSimWorldSize;
        varying vec3 vTerrainWorldPos;
        varying float vTerrainNormalY;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 kashtPreWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vec2 kashtSimRel = abs(kashtPreWorld.xz - uSandSimCenter) / (uSandSimWorldSize * 0.5);
        float kashtSimMask = 1.0 - smoothstep(0.76, 0.96, max(kashtSimRel.x, kashtSimRel.y));
        if (kashtSimMask > 0.001) {
          vec2 kashtSimUv = kashtPreWorld.xz / uSandSimWorldSize;
          vec3 kashtDef = texture2D(uSandDeformMap, kashtSimUv).rgb;
          // Live vertex sand compression (-rut) & raised outer sand berms (+berm)
          transformed.y += (kashtDef.g * 0.14 - kashtDef.r * 0.22) * kashtSimMask;
        }
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainNormalY = normalize(mat3(modelMatrix) * objectNormal).y;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <map_pars_fragment>',
        `#include <map_pars_fragment>
        varying vec3 vTerrainWorldPos;
        varying float vTerrainNormalY;
        uniform sampler2D uGrassMap;
        uniform float uHasGrassMap;
        uniform sampler2D uGroundNormalMap;
        uniform float uHasGroundNormal;
        uniform vec3 uSunDir;
        uniform float uRainWetness;
        uniform sampler2D uSandDeformMap;
        uniform vec2 uSandSimCenter;
        uniform float uSandSimWorldSize;
        uniform float uSandSimTexel;
        uniform float uDetailRepeatRatio;
        uniform float uSandGrassBlend;
        uniform float uGrassSlopeMax;
        uniform float uDetailBlendStrength;
        uniform float uWindRippleStrength;
        uniform float uMicroDetailRepeat;
        uniform float uMicroDetailNormalStrength;
        uniform float uGroundNormalBoost;

        float kashtHash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float kashtNoise2D(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = kashtHash21(i);
          float b = kashtHash21(i + vec2(1.0, 0.0));
          float c = kashtHash21(i + vec2(0.0, 1.0));
          float d = kashtHash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `float kashtGrassWeight = 0.0;
        vec2 kashtFragSimRel = abs(vTerrainWorldPos.xz - uSandSimCenter) / (uSandSimWorldSize * 0.5);
        float kashtFragSimMask = 1.0 - smoothstep(0.76, 0.96, max(kashtFragSimRel.x, kashtFragSimRel.y));
        vec2 kashtFragSimUv = vTerrainWorldPos.xz / uSandSimWorldSize;
        vec3 kashtFragDef = kashtFragSimMask > 0.001
          ? texture2D(uSandDeformMap, kashtFragSimUv).rgb * kashtFragSimMask
          : vec3(0.0);
        #ifdef USE_MAP
          // Anti-tiling dual-scale desert sand sample eliminates checkerboard seams across wide dunes
          vec2 sandMacroUv = vec2(vMapUv.x * 0.37 - vMapUv.y * 0.14, vMapUv.x * 0.14 + vMapUv.y * 0.37) + vec2(0.19, 0.43);
          vec4 sandBase = texture2D(map, vMapUv);
          vec4 sandMacro = texture2D(map, sandMacroUv);
          vec3 sandCol = mix(sandBase.rgb, sandMacro.rgb, 0.22);

          vec3 blendedCol = sandCol;

          if (uHasGrassMap > 0.5) {
            vec2 gUv1 = vMapUv * uDetailRepeatRatio;
            vec2 gUv2 = vec2(gUv1.x * 0.53 + gUv1.y * 0.21, -gUv1.x * 0.21 + gUv1.y * 0.53) + vec2(0.31, 0.17);
            vec3 grassCol = mix(texture2D(uGrassMap, gUv1).rgb, texture2D(uGrassMap, gUv2).rgb, 0.28);
            float detailLuma = dot(grassCol, vec3(0.299, 0.587, 0.114));

            // Multi-octave world noise for natural feathered desert flats/hollows vegetation patches
            float nMacro = kashtNoise2D(vTerrainWorldPos.xz * 0.022);
            float nMid = kashtNoise2D(vTerrainWorldPos.xz * 0.068 + vec2(13.7, 9.2));
            float patchNoise = nMacro * 0.68 + nMid * 0.32;

            // Pure sand on steep dunes & crests; soft feathered grass/ground in lower flats & hollows
            float slope = clamp(1.0 - vTerrainNormalY, 0.0, 1.0);
            float slopeMask = 1.0 - smoothstep(uGrassSlopeMax * 0.25, uGrassSlopeMax, slope);
            float heightBias = (patchNoise - 0.5) * 3.2;
            float heightMask = 1.0 - smoothstep(-2.4, 3.4, vTerrainWorldPos.y + heightBias);
            float patchMask = smoothstep(0.32, 0.74, patchNoise + (detailLuma - 0.46) * 0.24);

            kashtGrassWeight = clamp(slopeMask * heightMask * patchMask * uSandGrassBlend, 0.0, 0.85);

            // Preserve subtle desaturated grit relief on pure sandy areas without tinting dunes green
            float sandGrit = 1.0 + (detailLuma - 0.48) * uDetailBlendStrength * (1.0 - kashtGrassWeight);
            sandCol *= clamp(sandGrit, 0.88, 1.12);

            blendedCol = mix(sandCol, grassCol, kashtGrassWeight);
          }

          // Subtle wind-blown desert ripples + crisp close-up micro-grain albedo modulation
          if (uWindRippleStrength > 0.001) {
            float rippleWave = sin(vMapUv.x * 22.0 + vMapUv.y * 8.5 + sin(vMapUv.y * 5.2) * 1.4);
            blendedCol *= (1.0 + rippleWave * uWindRippleStrength * (1.0 - kashtGrassWeight * 0.85));
          }

          // Live sand simulation shading + darker wet sand albedo response during rain (مطر)
          float kashtRutDarken = 1.0 - kashtFragDef.r * 0.22 - kashtFragDef.b * 0.06 + kashtFragDef.g * 0.05;
          blendedCol *= clamp(kashtRutDarken, 0.72, 1.06);
          blendedCol *= mix(1.0, 0.72, clamp(uRainWetness, 0.0, 1.0));

          diffuseColor.rgb *= blendedCol;
        #endif`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Keep grass/ground flats & freshly churned tire ruts matte, while rain creates glossy damp sheen
        roughnessFactor = clamp(mix(roughnessFactor, roughnessFactor + 0.07, kashtGrassWeight) + kashtFragDef.b * 0.06, 0.58, 0.98);
        roughnessFactor = mix(roughnessFactor, 0.36, clamp(uRainWetness, 0.0, 1.0) * 0.68);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_OBJECTSPACE
          normal = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          #ifdef FLIP_SIDED
            normal = - normal;
          #endif
          #ifdef DOUBLE_SIDED
            normal = normal * faceDirection;
          #endif
          normal = normalize( normalMatrix * normal );
        #elif defined( USE_NORMALMAP_TANGENTSPACE )
          // 1. Primary wind-sculpted desert sand ripple & grain tangent-space normal
          vec3 sandN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          sandN.xy *= normalScale;

          // 2. High-frequency close-up micro-grain normal pass so nearby terrain never blurs out
          vec2 microUv = vec2(
            vNormalMapUv.x * uMicroDetailRepeat + vNormalMapUv.y * (uMicroDetailRepeat * 0.27),
            -vNormalMapUv.x * (uMicroDetailRepeat * 0.27) + vNormalMapUv.y * uMicroDetailRepeat
          );
          vec3 microN = texture2D( normalMap, microUv ).xyz * 2.0 - 1.0;
          microN.xy *= (normalScale * uMicroDetailNormalStrength);
          vec3 mapN = normalize( vec3( sandN.xy + microN.xy, max( 0.05, sandN.z * microN.z ) ) );

          // 3. Blend Sobel-synthesized ground_detail normal (subtle grit on dunes, strong relief on grass flats)
          if ( uHasGroundNormal > 0.5 ) {
            vec2 gNormUv = vNormalMapUv * uDetailRepeatRatio;
            vec3 groundN = texture2D( uGroundNormalMap, gNormUv ).xyz * 2.0 - 1.0;
            groundN.xy *= (normalScale * uGroundNormalBoost);
            float groundNWeight = mix( 0.24, 0.92, kashtGrassWeight );
            mapN = normalize( vec3(
              mix( mapN.xy, mapN.xy * 0.45 + groundN.xy, groundNWeight ),
              max( 0.05, mapN.z * groundN.z )
            ) );
          }

          // 4. Real-time live Sand Simulation finite-difference 3D rut & berm normals!
          if ( kashtFragSimMask > 0.01 && (kashtFragDef.r + kashtFragDef.g + kashtFragDef.b) > 0.005 ) {
            vec3 dL = texture2D( uSandDeformMap, kashtFragSimUv + vec2(-uSandSimTexel, 0.0) ).rgb;
            vec3 dR = texture2D( uSandDeformMap, kashtFragSimUv + vec2( uSandSimTexel, 0.0) ).rgb;
            vec3 dD = texture2D( uSandDeformMap, kashtFragSimUv + vec2(0.0, -uSandSimTexel) ).rgb;
            vec3 dU = texture2D( uSandDeformMap, kashtFragSimUv + vec2(0.0,  uSandSimTexel) ).rgb;
            float hL = dL.g * 0.65 - dL.r;
            float hR = dR.g * 0.65 - dR.r;
            float hD = dD.g * 0.65 - dD.r;
            float hU = dU.g * 0.65 - dU.r;
            vec2 rutGrad = vec2(hL - hR, hU - hD) * (2.6 * kashtFragSimMask);
            mapN = normalize( vec3( mapN.xy + rutGrad, max( 0.15, mapN.z ) ) );
          }

          normal = normalize( tbn * mapN );
          #ifdef USE_BUMPMAP
            // Apply bumpMap ON TOP of normalMap so fine grain & twigs add crisp screen-space relief
            normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
          #endif
        #elif defined( USE_BUMPMAP )
          normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
        #endif`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // Subtle warm backlit Subsurface Scattering (SSS) along thin golden-hour dune crests
        vec3 kashtViewW = normalize(cameraPosition - vTerrainWorldPos);
        float kashtBackSun = pow(clamp(dot(kashtViewW, -normalize(uSunDir)), 0.0, 1.0), 3.4);
        float kashtCrestMask = smoothstep(1.0, 7.2, vTerrainWorldPos.y) * (1.0 - kashtGrassWeight * 0.88);
        float kashtRim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.1);
        reflectedLight.directDiffuse += vec3(0.98, 0.69, 0.40) * kashtBackSun * (0.35 + 0.65 * kashtRim) * kashtCrestMask * 0.22;`,
      );
  };
  terrainMat.customProgramCacheKey = () => 'kasht_desert_sand_sim_weather_v6';

  // Safe sand albedo texture loader (primary -> fallback texture -> solid baseline sand color)
  const applyBaselineSandColor = (): void => {
    if (isDisposed) return;
    terrainMat.map = null;
    terrainMat.color.set(sandTheme.fallbackColorHex);
    terrainMat.needsUpdate = true;
  };

  const loadSandAlbedo = (url: string, fallbackUrl: string | null): void => {
    const tex = textureLoader.load(
      url,
      (loadedTex) => {
        if (isDisposed) {
          loadedTex.dispose();
          return;
        }
        configureTiledTexture(loadedTex, primaryRepeat, true);
        terrainMat.map = loadedTex;
        terrainMat.color.set('#ffffff');
        terrainMat.needsUpdate = true;
      },
      undefined,
      () => {
        if (isDisposed) return;
        console.warn(`[desert-offroad] Sand texture unavailable at ${url}; using fallback.`);
        if (fallbackUrl) {
          loadSandAlbedo(fallbackUrl, null);
        } else {
          applyBaselineSandColor();
        }
      },
    );
    configureTiledTexture(tex, primaryRepeat, true);
    terrainMat.map = tex;
    disposables.push(tex);
  };

  if (sandTheme.primaryTexturePath) {
    loadSandAlbedo(sandTheme.primaryTexturePath, sandTheme.fallbackTexturePath);
  }

  // Secondary ground/grass texture (`forrest_ground_01_diff_1k.jpg`) -> sRGB color blend + Sobel normalMap + linear bumpMap
  if (sandTheme.detailTexturePath) {
    const detailUrl = sandTheme.detailTexturePath;
    const detailTex = textureLoader.load(
      detailUrl,
      (loadedDetail) => {
        if (isDisposed) {
          loadedDetail.dispose();
          return;
        }
        configureTiledTexture(loadedDetail, detailRepeat, true);
        detailUniforms.uGrassMap.value = loadedDetail;
        detailUniforms.uHasGrassMap.value = 1.0;

        // Synthesize a crisp tangent-space normalMap from ground_detail luminance gradients
        const groundNormalTex = createNormalMapFromImage(loadedDetail.image, detailRepeat, 2.9);
        if (groundNormalTex) {
          detailUniforms.uGroundNormalMap.value = groundNormalTex;
          detailUniforms.uHasGroundNormal.value = 1.0;
          disposables.push(groundNormalTex);
        }

        // Share image buffer for linear-space bumpMap relief layered on top of normalMap
        const bumpTex = new THREE.Texture(loadedDetail.image);
        configureTiledTexture(bumpTex, detailRepeat, false);
        terrainMat.bumpMap = bumpTex;
        terrainMat.bumpScale = SAND_TERRAIN_CONFIG.bumpScale;
        terrainMat.needsUpdate = true;
        disposables.push(bumpTex);
      },
      undefined,
      () => {
        if (!isDisposed) {
          console.warn(
            `[desert-offroad] Secondary grass/ground texture unavailable at ${detailUrl}; continuing with pure sand.`,
          );
        }
      },
    );
    disposables.push(detailTex);
  }

  // Optional normal map (`/textures/sand/normal.jpg` if added later) automatically boosts normalMap relief
  void fetch('/textures/sand/normal.jpg', { method: 'HEAD' })
    .then((res) => {
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.startsWith('image/') || isDisposed) return;
      const sandNormalMap = textureLoader.load('/textures/sand/normal.jpg', (tex) => {
        if (isDisposed) {
          tex.dispose();
          return;
        }
        configureTiledTexture(tex, primaryRepeat, false);
        terrainMat.normalMap = tex;
        terrainMat.normalScale = new THREE.Vector2(
          SAND_TERRAIN_CONFIG.normalScale,
          SAND_TERRAIN_CONFIG.normalScale,
        );
        terrainMat.needsUpdate = true;
      });
      disposables.push(sandNormalMap);
    })
    .catch(() => {
      // Optional normal map absent; bumpMap relief stays active
    });

  // Optional /textures/sand/ao.jpg if present (normal.jpg & roughness.jpg not required)
  void fetch('/textures/sand/ao.jpg', { method: 'HEAD' })
    .then((res) => {
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.startsWith('image/') || isDisposed) {
        return;
      }
      const sandAoMap = textureLoader.load('/textures/sand/ao.jpg', (tex) => {
        if (isDisposed) {
          tex.dispose();
          return;
        }
        configureTiledTexture(tex, primaryRepeat, false);
        terrainMat.aoMap = tex;
        terrainMat.aoMapIntensity = 0.85;
        terrainMat.needsUpdate = true;
      });
      disposables.push(sandAoMap);
    })
    .catch(() => {
      // Optional AO texture absent; continue cleanly
    });

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = true;
  scene.add(terrainMesh);
  disposables.push(terrainGeo, terrainMat);

  // Physical 3D Desert Workshop ("ورشة الكراج"), "بيع الصيد" Hunting Kiosk, & "إسطبل الخيول" Stable
  const workshop = createWorkshopBuilding(scene, disposables);
  let huntingKiosk: { update(time: number): void } | null = null;
  try {
    huntingKiosk = createHuntingKiosk(scene, disposables);
  } catch (err) {
    console.error('[desert-offroad] Failed to initialize "بيع الصيد" kiosk; continuing without kiosk mesh.', err);
    huntingKiosk = null;
  }
  let desertStable: { update(time: number): void } | null = null;
  try {
    desertStable = createDesertStable(scene, disposables);
  } catch (err) {
    console.error('[desert-offroad] Failed to initialize "إسطبل الخيول" stable; continuing without stable mesh.', err);
    desertStable = null;
  }

  // Subtle distant horizon desert floor skirt below the outer dune rim so fog transition has zero seam
  const skirtGeo = new THREE.RingGeometry(WORLD_RADIUS - 2, 860, 64);
  skirtGeo.rotateX(-Math.PI / 2);
  const skirtMat = new THREE.MeshLambertMaterial({ color: sandTheme.skirtColorHex });
  const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
  skirtMesh.position.y = 12;
  scene.add(skirtMesh);
  disposables.push(skirtGeo, skirtMat);

  // Realistic Off-Road Safety Whips / Dune Flags along crests and AI trail routes
  interface AnimatedWhipFlag {
    mastGroup: THREE.Group;
    pennantGeo: THREE.BufferGeometry;
    basePositions: Float32Array;
    phase: number;
  }
  const whipFlags: AnimatedWhipFlag[] = [];

  // Slender tapered fiberglass desert whip mast (6.2m tall for high visibility over dune ridges)
  const mastHeight = 6.2;
  const mastGeo = new THREE.CylinderGeometry(0.018, 0.042, mastHeight, 7, 6);
  mastGeo.translate(0, mastHeight * 0.5, 0);
  const mastMat = new THREE.MeshStandardMaterial({
    color: '#2c2c2e',
    roughness: 0.72,
    metalness: 0.25,
  });
  const baseCollarGeo = new THREE.CylinderGeometry(0.11, 0.16, 0.26, 8);
  const baseCollarMat = new THREE.MeshStandardMaterial({
    color: '#4a4640',
    roughness: 0.85,
    metalness: 0.3,
  });
  const tipCollarGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.22, 8);
  const tipCollarMat = new THREE.MeshStandardMaterial({
    color: '#e8e4d8',
    roughness: 0.45,
  });
  const flagMatRed = new THREE.MeshStandardMaterial({
    color: '#d94228',
    emissive: '#8f2c12',
    emissiveIntensity: 0.14,
    roughness: 0.78,
    side: THREE.DoubleSide,
  });
  const flagMatOrange = new THREE.MeshStandardMaterial({
    color: '#e87424',
    emissive: '#a44a14',
    emissiveIntensity: 0.14,
    roughness: 0.78,
    side: THREE.DoubleSide,
  });
  disposables.push(
    mastGeo,
    mastMat,
    baseCollarGeo,
    baseCollarMat,
    tipCollarGeo,
    tipCollarMat,
    flagMatRed,
    flagMatOrange,
  );

  for (let i = 0; i < DUNE_WAYPOINTS.length; i++) {
    const wp = DUNE_WAYPOINTS[i];
    const h = sampleDuneHeight(wp.x, wp.z);
    const rootFlagGroup = new THREE.Group();
    rootFlagGroup.position.set(wp.x, h - 0.08, wp.z);

    // Embedded ground mounting collar
    const baseCollar = new THREE.Mesh(baseCollarGeo, baseCollarMat);
    baseCollar.position.y = 0.12;
    rootFlagGroup.add(baseCollar);

    // Flexible whip mast pivot (gently sways in desert wind)
    const mastGroup = new THREE.Group();
    rootFlagGroup.add(mastGroup);

    const mast = new THREE.Mesh(mastGeo, mastMat);
    mast.castShadow = true;
    mastGroup.add(mast);

    const tipCollar = new THREE.Mesh(tipCollarGeo, tipCollarMat);
    tipCollar.position.y = mastHeight - 0.12;
    mastGroup.add(tipCollar);

    // Tapered triangular desert safety pennant with 8 horizontal segments for fluid wind ripple
    const flagLen = 1.65;
    const flagH = 0.72;
    const pennantGeo = new THREE.PlaneGeometry(flagLen, flagH, 8, 2);
    const pPos = pennantGeo.attributes.position as THREE.BufferAttribute;
    for (let vi = 0; vi < pPos.count; vi++) {
      const px = pPos.getX(vi) + flagLen * 0.5; // 0 at mast -> flagLen at tip
      const t = px / flagLen;
      const py = pPos.getY(vi) * (1.0 - t * 0.78); // Taper cleanly to a pennant point
      pPos.setXYZ(vi, px, py, 0);
    }
    pennantGeo.computeVertexNormals();
    disposables.push(pennantGeo);

    const basePositions = new Float32Array((pPos.array as Float32Array).length);
    basePositions.set(pPos.array as Float32Array);

    const pennant = new THREE.Mesh(pennantGeo, i % 2 === 0 ? flagMatRed : flagMatOrange);
    pennant.position.set(0.02, mastHeight - 0.52, 0);
    pennant.castShadow = true;
    mastGroup.add(pennant);

    whipFlags.push({
      mastGroup,
      pennantGeo,
      basePositions,
      phase: i * 1.37,
    });

    scene.add(rootFlagGroup);
  }

  // Solid Collidable Sculpted Sandstone Rocks (shared 1:1 with DESERT_ROCKS in terrain.ts & vehiclePhysics.ts)
  const rockVariants = [
    createSculptedSandstoneGeometry(1.3),
    createSculptedSandstoneGeometry(4.7),
    createSculptedSandstoneGeometry(9.2),
  ];
  const rockPbrMaps = createProceduralRockMaps();
  disposables.push(rockPbrMaps.normalMap, rockPbrMaps.roughnessMap);
  const rockMat = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    vertexColors: true,
    normalMap: rockPbrMaps.normalMap,
    normalScale: new THREE.Vector2(1.65, 1.65),
    roughnessMap: rockPbrMaps.roughnessMap,
    roughness: 0.94,
    metalness: 0.0,
    specularIntensity: 0.14,
    envMapIntensity: 0.36,
  });
  const shadowDecalTex = createRockContactShadowTexture();
  const shadowDecalMat = new THREE.MeshBasicMaterial({
    map: shadowDecalTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const shadowDecalGeo = new THREE.PlaneGeometry(2.6, 2.6);
  shadowDecalGeo.rotateX(-Math.PI / 2);

  disposables.push(...rockVariants, rockMat, shadowDecalTex, shadowDecalMat, shadowDecalGeo);

  const upVec = new THREE.Vector3(0, 1, 0);
  const slopeNormal = new THREE.Vector3();

  for (let i = 0; i < DESERT_ROCKS.length; i++) {
    const rock = DESERT_ROCKS[i];
    const geo = rockVariants[i % rockVariants.length];
    const mesh = new THREE.Mesh(geo, rockMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    // Embed boulder base firmly into the dune sand so it never floats on sloped terrain
    const n = sampleDuneNormal(rock.x, rock.z);
    slopeNormal.set(n.x, n.y, n.z).normalize();
    const slopeEmbed = (1 - n.y) * Math.max(rock.scaleX, rock.scaleZ) * 1.15;

    mesh.position.set(rock.x, rock.y + rock.scaleY * 0.22 - slopeEmbed, rock.z);
    mesh.rotation.set(
      ((rock.seed * 7) % 10 - 5) * 0.025,
      rock.rotY,
      ((rock.seed * 11) % 10 - 5) * 0.025,
    );
    mesh.scale.set(rock.scaleX, rock.scaleY, rock.scaleZ);
    scene.add(mesh);

    // Grounded contact shadow ring aligned with the dune slope right beneath the rock
    const contactShadow = new THREE.Mesh(shadowDecalGeo, shadowDecalMat);
    contactShadow.position.set(rock.x, rock.y + 0.02, rock.z);
    contactShadow.quaternion.setFromUnitVectors(upVec, slopeNormal);
    contactShadow.scale.set(rock.scaleX * 1.05, 1, rock.scaleZ * 1.05);
    contactShadow.renderOrder = 1;
    scene.add(contactShadow);
  }

  // Pre-allocated colors for zero-GC per-frame 3-minute day/night & weather sky/fog blending
  const skyUniforms = (skyMesh.material as THREE.ShaderMaterial).uniforms;
  const colZenithNoon = new THREE.Color('#2d6db5');
  const colZenithGold = new THREE.Color('#3b6796');
  const colZenithSunset = new THREE.Color('#283c6b');
  const colZenithNight = new THREE.Color('#060b18');
  const colZenithRain = new THREE.Color('#4a5664');
  const colZenithStorm = new THREE.Color('#a87948');

  const colMidNoon = new THREE.Color('#9cc4e2');
  const colMidGold = new THREE.Color('#cfb090');
  const colMidSunset = new THREE.Color('#d47f56');
  const colMidNight = new THREE.Color('#0f1b33');
  const colMidRain = new THREE.Color('#6c7886');
  const colMidStorm = new THREE.Color('#c28d54');

  const colHorizNoon = new THREE.Color(harmonizedFogHex);
  const colHorizSunset = new THREE.Color('#e69860');
  const colHorizNight = new THREE.Color('#132038');
  const colHorizRain = new THREE.Color('#7f8c99');
  const colHorizStorm = new THREE.Color('#c9945a');

  const colSunNoon = new THREE.Color('#fff7e6');
  const colSunSunset = new THREE.Color('#ff9d52');
  const colMoonLight = new THREE.Color('#8cb4e6');

  const tmpZenith = new THREE.Color();
  const tmpMid = new THREE.Color();
  const tmpHoriz = new THREE.Color();
  const tmpSunCol = new THREE.Color();
  const activeLightDir = sunDirection.clone();

  return {
    sunLight,
    sunDirection,
    setScopedMode(isScoped: boolean) {
      targetVolumetricStrength = isScoped ? 0.0 : 1.0;
      volumetricHaze.mesh.visible = !isScoped;
    },
    applyWeather(weather: WeatherSnapshot, isScoped: boolean, activeRenderer?: THREE.WebGLRenderer) {
      const sunY = weather.sunDir.y;
      const night = weather.nightFactor;
      const rain = weather.rainIntensity;
      const storm = weather.sandstormIntensity;

      // Golden/sunset band peaks when sun sits near the horizon (-0.06..+0.35)
      const goldenBand = clamp(1 - Math.abs(sunY - 0.14) / 0.28, 0, 1) * (1 - night * 0.75);
      const dayFactor = clamp(smoothstep01((sunY + 0.06) / 0.36), 0, 1);

      // 1. Blend Rayleigh sky dome palette smoothly across Dawn / Noon / Afternoon / Sunset / Dusk / Night
      tmpZenith.copy(colZenithNight).lerp(colZenithGold, dayFactor);
      tmpZenith.lerp(colZenithNoon, clamp((sunY - 0.35) / 0.5, 0, 1));
      tmpZenith.lerp(colZenithSunset, goldenBand * 0.55);

      tmpMid.copy(colMidNight).lerp(colMidGold, dayFactor);
      tmpMid.lerp(colMidNoon, clamp((sunY - 0.35) / 0.5, 0, 1));
      tmpMid.lerp(colMidSunset, goldenBand * 0.65);

      tmpHoriz.copy(colHorizNight).lerp(colHorizNoon, dayFactor);
      tmpHoriz.lerp(colHorizSunset, goldenBand * 0.62);

      // Layer Rain overcast & Sandstorm (عجاج) warm ochre atmospheric tints
      if (rain > 0.005) {
        const rainT = clamp(rain * 0.86, 0, 0.88);
        tmpZenith.lerp(colZenithRain, rainT * (1 - night * 0.65));
        tmpMid.lerp(colMidRain, rainT * (1 - night * 0.6));
        tmpHoriz.lerp(colHorizRain, rainT * (1 - night * 0.55));
      }
      if (storm > 0.005) {
        const stormT = clamp(storm * 0.92, 0, 0.94);
        tmpZenith.lerp(colZenithStorm, stormT * (1 - night * 0.65));
        tmpMid.lerp(colMidStorm, stormT * (1 - night * 0.6));
        tmpHoriz.lerp(colHorizStorm, stormT * (1 - night * 0.55));
      }

      skyUniforms.uSunDir.value.copy(weather.sunDir);
      skyUniforms.uZenithColor.value.copy(tmpZenith);
      skyUniforms.uMidSkyColor.value.copy(tmpMid);
      skyUniforms.uHorizonColor.value.copy(tmpHoriz);
      skyUniforms.uSunDiscVisible.value = clamp(
        (1 - night) * (1 - rain * 0.88) * (1 - storm * 0.85),
        0,
        1,
      );
      skyUniforms.uRayleighStrength.value = 0.24 + goldenBand * 0.32;

      // 2. Sync Sun / Moon Directional Light, Shadow Angle, and Hemisphere Fill
      const useMoon = sunY <= 0.03;
      if (useMoon) {
        activeLightDir.copy(weather.moonDir);
        if (activeLightDir.y < 0.22) activeLightDir.y = 0.22;
        activeLightDir.normalize();
        sunLight.color.copy(colMoonLight);
        const moonPower = clamp(0.62 * (1 - rain * 0.45) * (1 - storm * 0.55), 0.22, 0.65);
        sunLight.intensity = moonPower;
      } else {
        activeLightDir.copy(weather.sunDir);
        if (activeLightDir.y < 0.14) activeLightDir.y = 0.14;
        activeLightDir.normalize();
        tmpSunCol.copy(colSunNoon).lerp(colSunSunset, goldenBand * 0.78);
        sunLight.color.copy(tmpSunCol);
        const baseSunPower = 1.15 + clamp(sunY, 0, 1) * 1.25;
        sunLight.intensity = baseSunPower * (1 - rain * 0.52) * (1 - storm * 0.48);
      }
      sunDirection.copy(activeLightDir);
      detailUniforms.uSunDir.value.copy(activeLightDir);
      detailUniforms.uRainWetness.value = rain;

      hemiLight.color.copy(tmpMid).lerp(colSunNoon, dayFactor * 0.3);
      hemiLight.groundColor
        .set(sandTheme.hemiGroundHex)
        .multiplyScalar(0.32 + dayFactor * 0.68);
      hemiLight.intensity = (0.34 + dayFactor * 0.56) * (1 - rain * 0.16);

      // 3. Harmonized FogExp2 & Background (clamped gently inside منظار so scope optics remain usable!)
      if (scene.fog instanceof THREE.FogExp2) {
        scene.fog.color.copy(tmpHoriz);
        let targetDensity =
          (0.0046 + night * 0.0008 + rain * 0.0034 + storm * 0.0132) *
          SAND_TERRAIN_CONFIG.fogDensityMultiplier;
        if (isScoped) {
          targetDensity = Math.min(targetDensity, 0.0068);
        }
        scene.fog.density = targetDensity;
      }
      if (scene.background instanceof THREE.Color) {
        scene.background.copy(tmpHoriz);
      }
      skirtMat.color.copy(tmpHoriz);

      // 4. Volumetric sun haze dims cleanly at night, in rain, or inside منظار
      volumetricHaze.uniforms.uSunDir.value.copy(weather.sunDir);
      targetVolumetricStrength = isScoped
        ? 0.0
        : clamp((1 - night * 0.92) * (1 - rain * 0.85) * (1 + storm * 0.35), 0, 1.15);
      volumetricHaze.mesh.visible = !isScoped && targetVolumetricStrength > 0.02;

      // 5. Balanced ACESFilmicToneMapping exposure across bright noon, sunset, rain & moonlit night
      if (activeRenderer) {
        const targetExp = clamp(
          0.88 + dayFactor * 0.16 - rain * 0.06 - storm * 0.05,
          0.82,
          1.08,
        );
        activeRenderer.toneMappingExposure = targetExp;
      }
    },
    stepSandSimulation(dt: number, vehicleState: VehicleState) {
      const psiNorm = clamp((vehicleState.tirePressure - 10) / 30, 0, 1);
      const airDownWidthBoost = (1 - psiNorm) * 0.16;
      const diffBoost = vehicleState.diffLock ? 0.16 : 0;

      for (let w = 0; w < 4; w++) {
        const contact = vehicleState.wheelContacts[w];
        if (!contact.grounded) continue;
        const ts = sampleTerrain(contact.x, contact.z);
        // Zero sand deformation on the concrete workshop slab
        if (ts.softness <= 0.05) continue;

        const spinAbs = Math.abs(vehicleState.wheelAngularVel[w]);
        if (spinAbs < 0.25 && vehicleState.wheelSinks[w] < 0.03 && !vehicleState.digging) continue;

        const radiusM =
          0.38 + airDownWidthBoost + vehicleState.bogging * 0.14 + (vehicleState.digging ? 0.08 : 0);
        const depthStrength = clamp(
          (0.28 +
            vehicleState.wheelSinks[w] * 2.2 +
            vehicleState.bogging * 0.48 +
            vehicleState.wheelSlip[w] * 0.22 +
            diffBoost +
            (vehicleState.digging ? 0.35 : 0)) *
            clamp(ts.softness * 1.15, 0.45, 1.15),
          0.2,
          1.0,
        );
        const bermStrength = clamp(depthStrength * 0.88 + vehicleState.wheelSlip[w] * 0.18, 0.18, 1.0);
        stampSandImprint(contact.x, contact.z, radiusM, depthStrength, bermStrength);
      }

      // Gentle wind-blown desert sand healing (slowly softens very old tracks without erasing active ruts)
      if (dt > 0) {
        for (let r = 0; r < 2; r++) {
          const rowOff = sandErosionRow * SAND_SIM_RES * 4;
          for (let x = 0; x < SAND_SIM_RES; x++) {
            const idx = rowOff + x * 4;
            if (sandSimData[idx] > 0) sandSimData[idx] -= 1;
            if (sandSimData[idx + 1] > 0) sandSimData[idx + 1] -= 1;
            if (sandSimData[idx + 2] > 0) sandSimData[idx + 2] -= 1;
          }
          sandErosionRow = (sandErosionRow + 1) % SAND_SIM_RES;
          sandSimDirty = true;
        }
      }
    },
    stampSandPoint(worldX: number, worldZ: number, radiusM: number, depthStrength: number) {
      const ts = sampleTerrain(worldX, worldZ);
      if (ts.softness <= 0.05) return;
      stampSandImprint(worldX, worldZ, radiusM, depthStrength * ts.softness, depthStrength * 0.72 * ts.softness);
    },
    clearSandSimulation() {
      sandSimData.fill(0);
      sandSimDirty = true;
    },
    update(time: number, focusX: number, focusZ: number) {
      const safeX = Number.isFinite(focusX) ? focusX : 0;
      const safeZ = Number.isFinite(focusZ) ? focusZ : 0;
      scrollSandWindowTo(safeX, safeZ);
      detailUniforms.uSandSimCenter.value.set(
        sandSimCenterCellX * SAND_SIM_TEXEL_M,
        sandSimCenterCellZ * SAND_SIM_TEXEL_M,
      );
      if (sandSimDirty) {
        sandSimTex.needsUpdate = true;
        sandSimDirty = false;
      }
      const snappedX = Math.round(safeX * 2) / 2;
      const snappedZ = Math.round(safeZ * 2) / 2;
      const rawFocusY = sampleDuneHeight(snappedX, snappedZ);
      const focusY = Number.isFinite(rawFocusY) ? rawFocusY : 0;

      sunLight.target.position.set(snappedX, focusY, snappedZ);
      sunLight.position
        .copy(sunDirection)
        .multiplyScalar(115)
        .add(sunLight.target.position);
      sunLight.target.updateMatrixWorld();

      skyMesh.position.set(safeX, 0, safeZ);
      volumetricHaze.mesh.position.set(safeX, 0, safeZ);
      volumetricHaze.uniforms.uTime.value = time;
      volumetricHaze.uniforms.uStrength.value +=
        (targetVolumetricStrength - volumetricHaze.uniforms.uStrength.value) * 0.18;
      workshop.update(time);
      if (huntingKiosk) {
        try {
          huntingKiosk.update(time);
        } catch (err) {
          console.error('[desert-offroad] Hunting kiosk update failed; disabling kiosk animation.', err);
          huntingKiosk = null;
        }
      }
      if (desertStable) {
        try {
          desertStable.update(time);
        } catch (err) {
          console.error('[desert-offroad] Desert stable update failed; disabling stable animation.', err);
          desertStable = null;
        }
      }

      // Gently sway flexible whip masts and ripple pennants in the desert breeze
      for (let i = 0; i < whipFlags.length; i++) {
        const wf = whipFlags[i];
        const windGust = Math.sin(time * 1.8 + wf.phase) * 0.045 + Math.sin(time * 3.1 + wf.phase * 0.7) * 0.02;
        wf.mastGroup.rotation.z = -0.05 - windGust;
        wf.mastGroup.rotation.x = Math.cos(time * 1.4 + wf.phase) * 0.025;

        const pPos = wf.pennantGeo.attributes.position as THREE.BufferAttribute;
        const arr = pPos.array as Float32Array;
        const base = wf.basePositions;
        for (let vi = 0; vi < pPos.count; vi++) {
          const bx = base[vi * 3];
          const t = clamp(bx / 1.65, 0, 1);
          arr[vi * 3 + 2] =
            Math.sin(t * 7.5 - time * 6.8 + wf.phase) * 0.14 * t +
            Math.sin(t * 3.2 - time * 3.2 + wf.phase) * 0.07 * t;
        }
        pPos.needsUpdate = true;
      }
    },
    dispose() {
      isDisposed = true;
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}
