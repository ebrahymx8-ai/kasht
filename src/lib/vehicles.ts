import type { GarageUpgrades } from './progression.ts';
import type { VehicleConfig } from './vehiclePhysics.ts';

export type VehicleId =
  | 'range_rover'
  | 'suv_4x4'
  | 'land_cruiser_j200'
  | 'land_cruiser_300'
  | 'defender_130'
  | 'ford_f150_raptor'
  | 'ram_1500_trx';

export type PaintColorId = 'black' | 'olive' | 'brown' | 'sand';

export interface PaintSwatch {
  readonly id: PaintColorId;
  readonly nameAr: string;
  readonly hex: string;
}

export const VEHICLE_PAINT_SWATCHES: readonly PaintSwatch[] = [
  { id: 'black', nameAr: 'أسود', hex: '#1a1a1a' },
  { id: 'olive', nameAr: 'زيتي', hex: '#4a5335' },
  { id: 'brown', nameAr: 'بني', hex: '#6b4423' },
  { id: 'sand', nameAr: 'رملي', hex: '#c2a878' },
];

export const DEFAULT_PAINT_COLOR_ID: PaintColorId = 'sand';

export function getPaintSwatch(id?: PaintColorId | null): PaintSwatch {
  return (
    VEHICLE_PAINT_SWATCHES.find((s) => s.id === id) ??
    VEHICLE_PAINT_SWATCHES[3] // Default Sand Beige (#c2a878)
  );
}

export type InteriorColorId = 'white' | 'red' | 'black' | 'navy';

export interface InteriorSwatch {
  readonly id: InteriorColorId;
  readonly nameAr: string;
  readonly hex: string;
}

export const VEHICLE_INTERIOR_SWATCHES: readonly InteriorSwatch[] = [
  { id: 'white', nameAr: 'أبيض', hex: '#f2efe9' },
  { id: 'red', nameAr: 'أحمر', hex: '#8f1d24' },
  { id: 'black', nameAr: 'أسود', hex: '#18191b' },
  { id: 'navy', nameAr: 'أزرق غامق', hex: '#162642' },
];

export const DEFAULT_INTERIOR_COLOR_ID: InteriorColorId = 'black';

export function getInteriorSwatch(id?: InteriorColorId | null): InteriorSwatch {
  return (
    VEHICLE_INTERIOR_SWATCHES.find((s) => s.id === id) ??
    VEHICLE_INTERIOR_SWATCHES[2] // Default Charcoal Black (#18191b)
  );
}

export type RimColorId = 'silver' | 'black' | 'gunmetal' | 'bronze';

export interface RimSwatch {
  readonly id: RimColorId;
  readonly nameAr: string;
  readonly hex: string;
  readonly metalness: number;
  readonly roughness: number;
}

export const VEHICLE_RIM_SWATCHES: readonly RimSwatch[] = [
  { id: 'silver', nameAr: 'فضي / كروم', hex: '#d8dce2', metalness: 0.9, roughness: 0.16 },
  { id: 'black', nameAr: 'أسود', hex: '#1a1b1d', metalness: 0.36, roughness: 0.44 },
  { id: 'gunmetal', nameAr: 'رمادي غامق', hex: '#43484f', metalness: 0.68, roughness: 0.28 },
  { id: 'bronze', nameAr: 'برونزي', hex: '#8c6d46', metalness: 0.74, roughness: 0.26 },
];

export const DEFAULT_RIM_COLOR_ID: RimColorId = 'silver';

export function getRimSwatch(id?: RimColorId | null): RimSwatch {
  return (
    VEHICLE_RIM_SWATCHES.find((s) => s.id === id) ??
    VEHICLE_RIM_SWATCHES[0] // Default Silver/Chrome
  );
}

export interface SaudiPlateConfig {
  /** 1-3 Arabic or Latin letters (e.g. 'ك ش ت' or 'KSA') */
  letters: string;
  /** 1-4 digits (e.g. '2030') */
  numbers: string;
  /** Toggle vertical Saudi green KSA flag/emblem strip on the plate side */
  showKsaStrip: boolean;
}

export const DEFAULT_SAUDI_PLATE: SaudiPlateConfig = {
  letters: 'ك ش ت',
  numbers: '2030',
  showKsaStrip: true,
};

const ARABIC_DIGIT_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
};

export function sanitizeSaudiPlate(input?: Partial<SaudiPlateConfig> | null): SaudiPlateConfig {
  const rawLetters = typeof input?.letters === 'string' ? input.letters : DEFAULT_SAUDI_PLATE.letters;
  // Extract up to 3 Arabic or Latin letters (ignoring extra spaces/punctuation)
  const letterTokens = rawLetters
    .toUpperCase()
    .replace(/[^A-Z\u0621-\u064A]/g, '')
    .slice(0, 3)
    .split('');
  const letters = letterTokens.length > 0 ? letterTokens.join(' ') : DEFAULT_SAUDI_PLATE.letters;

  const rawNumbers = typeof input?.numbers === 'string' ? input.numbers : DEFAULT_SAUDI_PLATE.numbers;
  const westernDigits = rawNumbers
    .replace(/[٠-٩]/g, (ch) => ARABIC_DIGIT_MAP[ch] ?? ch)
    .replace(/[^0-9]/g, '')
    .slice(0, 4);
  const numbers = westernDigits.length > 0 ? westernDigits : DEFAULT_SAUDI_PLATE.numbers;

  const showKsaStrip =
    typeof input?.showKsaStrip === 'boolean' ? input.showKsaStrip : DEFAULT_SAUDI_PLATE.showKsaStrip;

  return { letters, numbers, showKsaStrip };
}

export function serializeSaudiPlateKey(plate: SaudiPlateConfig): string {
  const clean = sanitizeSaudiPlate(plate);
  return `${clean.letters}|${clean.numbers}|${clean.showKsaStrip ? '1' : '0'}`;
}

export interface VehicleSpec {
  readonly id: VehicleId;
  readonly nameAr: string;
  readonly tierAr: string;
  readonly engineLabel: string;
  readonly descriptionAr: string;
  readonly modelPath: string;
  readonly priceSar: number;
  /** True when the vehicle is unlocked and selectable for free (0 ريال) */
  readonly unlocked: boolean;
  /** Whether the vehicle comes with factory diff-lock enabled */
  readonly hasFactoryDiffLock: boolean;
  /** Whether the vehicle comes with a factory recovery winch for towing stuck_sand bots */
  readonly hasFactoryWinch: boolean;
  /** Factory winch pull capacity in kg (0 when no factory winch is installed) */
  readonly winchCapacity: number;
  /** Vehicle trunk cargo capacity in slot points (e.g. pigeon=1, jerboa=1, dhab=2, hare=3) */
  readonly cargoCapacity: number;
  /** Rotation around Y (radians) needed to orient the GLB nose toward -Z forward */
  readonly yawOffset: number;
  /** Target visual bumper-to-bumper length in meters when auto-scaling */
  readonly targetLength: number;
  /** Optional vertical lift tweak in meters to align tires cleanly with ground contact */
  readonly groundOffsetY?: number;
  /** Stat display percentages (0..100) for Garage UI */
  readonly stats: {
    power: number;
    sandGrip: number;
    clearance: number;
  };
  /** Physics overrides merged onto DEFAULT_VEHICLE_CONFIG */
  readonly physics: Partial<VehicleConfig>;
}

export const VEHICLE_CATALOG: readonly VehicleSpec[] = [
  {
    id: 'range_rover',
    nameAr: 'رنج روفر',
    tierAr: 'المركبة الأساسية',
    engineLabel: 'V4',
    descriptionAr: 'مركبة البداية — تنسيم كفرات فقط (قفل الدفرنس مقفل حتى الترقية)',
    modelPath: '/models/rig.glb',
    priceSar: 0,
    unlocked: true,
    hasFactoryDiffLock: false,
    hasFactoryWinch: false,
    winchCapacity: 0,
    cargoCapacity: 2,
    yawOffset: Math.PI,
    targetLength: 4.75,
    stats: { power: 55, sandGrip: 58, clearance: 62 },
    physics: {
      mass: 2150,
      maxDriveForce: 19800,
      maxReverseForce: 11800,
      restSuspensionLength: 0.78,
      maxSuspensionTravel: 0.22,
    },
  },
  {
    id: 'suv_4x4',
    nameAr: 'جيب 4x4',
    tierAr: 'فئة عملية',
    engineLabel: 'V4 4x4',
    descriptionAr: 'دفع رباعي خفيف مع قفل دفرنس أساسي مناسب للطعوس المتوسطة',
    modelPath: '/models/suv_4x4.glb',
    priceSar: 0,
    unlocked: true,
    hasFactoryDiffLock: true,
    hasFactoryWinch: false,
    winchCapacity: 0,
    cargoCapacity: 4,
    yawOffset: Math.PI,
    targetLength: 4.8,
    stats: { power: 64, sandGrip: 68, clearance: 68 },
    physics: {
      mass: 2050,
      maxDriveForce: 21200,
      maxReverseForce: 12600,
      restSuspensionLength: 0.8,
      maxSuspensionTravel: 0.23,
    },
  },
  {
    id: 'land_cruiser_j200',
    nameAr: 'لاندكروزر J200',
    tierAr: 'فئة متوسطة V6',
    engineLabel: 'V6',
    descriptionAr: 'ثبات عالي وعزم قوي لتسلق الطعوس وسحب السيارات المغرزة',
    modelPath: '/models/land_cruiser_j200.glb',
    priceSar: 0,
    unlocked: true,
    hasFactoryDiffLock: true,
    hasFactoryWinch: true,
    winchCapacity: 3800,
    cargoCapacity: 7,
    yawOffset: Math.PI,
    targetLength: 4.95,
    stats: { power: 76, sandGrip: 78, clearance: 74 },
    physics: {
      mass: 2350,
      maxDriveForce: 23800,
      maxReverseForce: 14200,
      restSuspensionLength: 0.81,
      maxSuspensionTravel: 0.24,
    },
  },
  {
    id: 'land_cruiser_300',
    nameAr: 'لاندكروزر 300',
    tierAr: 'فئة عليا V6 تيربو',
    engineLabel: 'V6 TT',
    descriptionAr: 'أداء صحراوي متطور مع استجابة سريعة وثبات ممتاز على الكثبان',
    modelPath: '/models/land_cruiser_300.glb',
    priceSar: 0,
    unlocked: true,
    hasFactoryDiffLock: true,
    hasFactoryWinch: true,
    winchCapacity: 4200,
    cargoCapacity: 10,
    yawOffset: Math.PI,
    targetLength: 4.95,
    stats: { power: 84, sandGrip: 85, clearance: 78 },
    physics: {
      mass: 2320,
      maxDriveForce: 25600,
      maxReverseForce: 15200,
      restSuspensionLength: 0.82,
      maxSuspensionTravel: 0.25,
    },
  },
  {
    id: 'defender_130',
    nameAr: 'ديفندر 130',
    tierAr: 'رحلات ثقيلة وارتفاع عالي',
    engineLabel: 'V6 EXP',
    descriptionAr: 'خلوص أرضي عالي جداً وتحمل ممتاز للتغريز والرمال العميقة',
    modelPath: '/models/defender_130.glb',
    priceSar: 0,
    unlocked: true,
    hasFactoryDiffLock: true,
    hasFactoryWinch: true,
    winchCapacity: 4600,
    cargoCapacity: 14,
    yawOffset: Math.PI,
    targetLength: 5.1,
    stats: { power: 86, sandGrip: 92, clearance: 94 },
    physics: {
      mass: 2480,
      maxDriveForce: 26800,
      maxReverseForce: 16000,
      restSuspensionLength: 0.86,
      maxSuspensionTravel: 0.27,
    },
  },
  {
    id: 'ford_f150_raptor',
    nameAr: 'فورد رابتر',
    tierAr: 'وحش الصحراء V8',
    engineLabel: 'V8',
    descriptionAr: 'عزم V8 جبار ونظام تعليق طويل المدى للسرعة وسحب السيارات الثقيلة',
    modelPath: '/models/ford_f150_raptor.glb',
    priceSar: 0,
    unlocked: true,
    hasFactoryDiffLock: true,
    hasFactoryWinch: true,
    winchCapacity: 5500,
    cargoCapacity: 18,
    yawOffset: 0, // ford_f150_raptor.glb already faces -Z forward
    targetLength: 5.2,
    stats: { power: 98, sandGrip: 94, clearance: 90 },
    physics: {
      mass: 2420,
      maxDriveForce: 29500,
      maxReverseForce: 17500,
      restSuspensionLength: 0.85,
      maxSuspensionTravel: 0.28,
    },
  },
  {
    id: 'ram_1500_trx',
    nameAr: 'رام TRX',
    tierAr: 'وحش الصحراء V8 سوبرتشارج',
    engineLabel: 'V8 SC',
    descriptionAr: 'رام 1500 TRX 2021 بمحرك V8 سوبرتشارج، ونش سحب قوي، وخلوص عالي وصندوق واسع للصيد',
    modelPath: '/models/2021_ram_1500_trx.glb',
    priceSar: 0,
    unlocked: true,
    hasFactoryDiffLock: true,
    hasFactoryWinch: true,
    winchCapacity: 5800,
    cargoCapacity: 20,
    yawOffset: Math.PI, // 2021_ram_1500_trx.glb front grille faces +Z -> PI aligns nose to -Z
    targetLength: 5.25,
    groundOffsetY: 0.055, // Keep bottom of TRX tires cleanly flush on top of sand without sinking
    stats: { power: 100, sandGrip: 95, clearance: 92 },
    physics: {
      mass: 2520,
      maxDriveForce: 30800,
      maxReverseForce: 18200,
      restSuspensionLength: 0.86,
      maxSuspensionTravel: 0.29,
    },
  },
];

export function getVehicleSpec(id: VehicleId): VehicleSpec {
  return VEHICLE_CATALOG.find((v) => v.id === id) ?? VEHICLE_CATALOG[0];
}

export function isVehicleDiffLockEnabled(spec: VehicleSpec, upgrades: GarageUpgrades): boolean {
  return spec.hasFactoryDiffLock || upgrades.diffLockUnlocked;
}

export function getEffectiveWinchCapacity(spec: VehicleSpec, upgrades: GarageUpgrades): number {
  return spec.winchCapacity + upgrades.winchLevel * 1800;
}

export function getEffectiveCargoCapacity(spec: VehicleSpec, upgrades: GarageUpgrades): number {
  return spec.cargoCapacity + (upgrades.cargoLevel ?? 0) * 3;
}

export function hasVehicleWinch(spec: VehicleSpec, upgrades: GarageUpgrades): boolean {
  return (spec.hasFactoryWinch || upgrades.winchLevel >= 1) && getEffectiveWinchCapacity(spec, upgrades) > 0;
}

/**
 * Computes effective VehicleConfig overrides combining the selected vehicle spec
 * with purchased Garage upgrades.
 */
export function buildEffectivePhysicsOverrides(
  spec: VehicleSpec,
  upgrades: GarageUpgrades,
): Partial<VehicleConfig> {
  const base = spec.physics;
  const engineMult = 1 + upgrades.engineLevel * 0.08;
  const suspBonus = upgrades.suspensionLevel * 0.025;
  const travelBonus = upgrades.suspensionLevel * 0.018;

  return {
    ...base,
    maxDriveForce: Math.round((base.maxDriveForce ?? 19800) * engineMult),
    maxReverseForce: Math.round((base.maxReverseForce ?? 11800) * engineMult),
    restSuspensionLength: (base.restSuspensionLength ?? 0.78) + suspBonus,
    maxSuspensionTravel: (base.maxSuspensionTravel ?? 0.22) + travelBonus,
    diffLockAllowed: isVehicleDiffLockEnabled(spec, upgrades),
    sandTireBonus: upgrades.tiresLevel * 0.07,
  };
}
