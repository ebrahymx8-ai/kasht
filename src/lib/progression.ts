import {
  DEFAULT_INTERIOR_COLOR_ID,
  DEFAULT_PAINT_COLOR_ID,
  DEFAULT_RIM_COLOR_ID,
  DEFAULT_SAUDI_PLATE,
  sanitizeSaudiPlate,
  VEHICLE_CATALOG,
  VEHICLE_INTERIOR_SWATCHES,
  VEHICLE_PAINT_SWATCHES,
  VEHICLE_RIM_SWATCHES,
  type InteriorColorId,
  type PaintColorId,
  type RimColorId,
  type SaudiPlateConfig,
  type VehicleId,
} from './vehicles.ts';

export type HuntingSpecies = 'dhab' | 'jerboa' | 'hare' | 'pigeon';
export type WeaponId = 'shotgun' | 'air_rifle' | 'pistol';

export interface CaughtGameItem {
  species: HuntingSpecies;
  /** True when pigeon was captured alive (higher market value!) */
  live: boolean;
  /** Cargo slot weight consumed inside the vehicle trunk */
  weight: number;
}

export interface WeaponsProgress {
  activeWeapon: WeaponId;
  levels: Record<WeaponId, number>;
  scopeLevel: number;
  ammoInMag: Record<WeaponId, number>;
  ammoReserve: Record<WeaponId, number>;
}

export interface HuntingProgress {
  trunkInventory: CaughtGameItem[];
  carriedInventory: CaughtGameItem[];
  totalHunted: number;
  weapons: WeaponsProgress;
}

export interface GarageUpgrades {
  engineLevel: number;
  tiresLevel: number;
  suspensionLevel: number;
  winchLevel: number;
  cargoLevel: number;
  /** Unlocks diff-lock on vehicles that don't include factory diff-lock (e.g. starter Range Rover) */
  diffLockUnlocked: boolean;
}

export interface PlayerProgress {
  cashSar: number;
  rescueCount: number;
  ownedVehicles: VehicleId[];
  activeVehicleId: VehicleId;
  /** Per-vehicle exterior paint color persisted in localStorage */
  vehiclePaints: Partial<Record<VehicleId, PaintColorId>>;
  /** Per-vehicle interior upholstery color persisted in localStorage */
  vehicleInteriors: Partial<Record<VehicleId, InteriorColorId>>;
  /** Per-vehicle rim finish color persisted in localStorage */
  vehicleRims: Partial<Record<VehicleId, RimColorId>>;
  /** Per-vehicle Saudi license plate text/numbers persisted in localStorage */
  vehiclePlates: Partial<Record<VehicleId, SaudiPlateConfig>>;
  upgrades: GarageUpgrades;
  hunting: HuntingProgress;
}

export const PROGRESS_STORAGE_KEY = 'desert-offroad-web:progress:v1';
const STORAGE_KEY = PROGRESS_STORAGE_KEY;
const STARTER_VEHICLE_ID: VehicleId = VEHICLE_CATALOG[0].id;
const ALL_FREE_VEHICLE_IDS: readonly VehicleId[] = VEHICLE_CATALOG.filter(
  (v) => v.unlocked || v.priceSar <= 0,
).map((v) => v.id);
const VALID_VEHICLE_IDS = new Set<VehicleId>(VEHICLE_CATALOG.map((v) => v.id));
const VALID_PAINT_IDS = new Set<PaintColorId>(VEHICLE_PAINT_SWATCHES.map((p) => p.id));
const VALID_INTERIOR_IDS = new Set<InteriorColorId>(VEHICLE_INTERIOR_SWATCHES.map((p) => p.id));
const VALID_RIM_IDS = new Set<RimColorId>(VEHICLE_RIM_SWATCHES.map((p) => p.id));
const VALID_SPECIES = new Set<HuntingSpecies>(['dhab', 'jerboa', 'hare', 'pigeon']);
const VALID_WEAPONS = new Set<WeaponId>(['shotgun', 'air_rifle', 'pistol']);

export function createDefaultHuntingProgress(): HuntingProgress {
  return {
    trunkInventory: [],
    carriedInventory: [],
    totalHunted: 0,
    weapons: {
      activeWeapon: 'air_rifle',
      levels: { shotgun: 0, air_rifle: 0, pistol: 0 },
      scopeLevel: 0,
      ammoInMag: { shotgun: 5, air_rifle: 10, pistol: 12 },
      ammoReserve: { shotgun: 15, air_rifle: 30, pistol: 36 },
    },
  };
}

function sanitizeGameList(raw: unknown): CaughtGameItem[] {
  if (!Array.isArray(raw)) return [];
  const out: CaughtGameItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<CaughtGameItem>;
    if (typeof obj.species === 'string' && VALID_SPECIES.has(obj.species as HuntingSpecies)) {
      const weight =
        typeof obj.weight === 'number' && Number.isFinite(obj.weight)
          ? Math.max(1, Math.min(5, Math.round(obj.weight)))
          : obj.species === 'hare'
            ? 3
            : obj.species === 'dhab'
              ? 2
              : 1;
      out.push({
        species: obj.species as HuntingSpecies,
        live: Boolean(obj.live),
        weight,
      });
    }
  }
  return out;
}

function sanitizeHuntingProgress(raw: unknown): HuntingProgress {
  const def = createDefaultHuntingProgress();
  if (!raw || typeof raw !== 'object') return def;
  const h = raw as Partial<HuntingProgress>;
  const w = (h.weapons && typeof h.weapons === 'object' ? h.weapons : {}) as Partial<WeaponsProgress>;
  const levels = w.levels && typeof w.levels === 'object' ? w.levels : {};
  const ammoInMag = w.ammoInMag && typeof w.ammoInMag === 'object' ? w.ammoInMag : {};
  const ammoReserve = w.ammoReserve && typeof w.ammoReserve === 'object' ? w.ammoReserve : {};

  const clampAmmo = (v: unknown, fallback: number, maxVal: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(maxVal, Math.floor(v))) : fallback;

  return {
    trunkInventory: sanitizeGameList(h.trunkInventory),
    carriedInventory: sanitizeGameList(h.carriedInventory),
    totalHunted:
      typeof h.totalHunted === 'number' && Number.isFinite(h.totalHunted)
        ? Math.max(0, Math.floor(h.totalHunted))
        : 0,
    weapons: {
      activeWeapon:
        typeof w.activeWeapon === 'string' && VALID_WEAPONS.has(w.activeWeapon as WeaponId)
          ? (w.activeWeapon as WeaponId)
          : def.weapons.activeWeapon,
      levels: {
        shotgun: clampLevel((levels as Partial<Record<WeaponId, unknown>>).shotgun),
        air_rifle: clampLevel((levels as Partial<Record<WeaponId, unknown>>).air_rifle),
        pistol: clampLevel((levels as Partial<Record<WeaponId, unknown>>).pistol),
      },
      scopeLevel: clampLevel(w.scopeLevel),
      ammoInMag: {
        shotgun: clampAmmo((ammoInMag as Partial<Record<WeaponId, unknown>>).shotgun, def.weapons.ammoInMag.shotgun, 12),
        air_rifle: clampAmmo((ammoInMag as Partial<Record<WeaponId, unknown>>).air_rifle, def.weapons.ammoInMag.air_rifle, 20),
        pistol: clampAmmo((ammoInMag as Partial<Record<WeaponId, unknown>>).pistol, def.weapons.ammoInMag.pistol, 24),
      },
      ammoReserve: {
        shotgun: clampAmmo((ammoReserve as Partial<Record<WeaponId, unknown>>).shotgun, def.weapons.ammoReserve.shotgun, 120),
        air_rifle: clampAmmo((ammoReserve as Partial<Record<WeaponId, unknown>>).air_rifle, def.weapons.ammoReserve.air_rifle, 200),
        pistol: clampAmmo((ammoReserve as Partial<Record<WeaponId, unknown>>).pistol, def.weapons.ammoReserve.pistol, 240),
      },
    },
  };
}

export function validateProgress(progress: PlayerProgress): PlayerProgress {
  if (!progress || typeof progress !== 'object') {
    return cloneDefaultProgress();
  }
  progress.cashSar =
    typeof progress.cashSar === 'number' && Number.isFinite(progress.cashSar)
      ? Math.max(0, Math.round(progress.cashSar))
      : 0;
  progress.rescueCount =
    typeof progress.rescueCount === 'number' && Number.isFinite(progress.rescueCount)
      ? Math.max(0, Math.round(progress.rescueCount))
      : 0;
  const ownedSet = new Set<VehicleId>([STARTER_VEHICLE_ID, ...ALL_FREE_VEHICLE_IDS]);
  if (Array.isArray(progress.ownedVehicles)) {
    for (const id of progress.ownedVehicles) {
      if (VALID_VEHICLE_IDS.has(id)) {
        ownedSet.add(id);
      }
    }
  }
  progress.ownedVehicles = Array.from(ownedSet);
  if (!ownedSet.has(progress.activeVehicleId)) {
    console.warn(
      `[desert-offroad] Invalid activeVehicleId "${String(progress.activeVehicleId)}"; falling back to ${STARTER_VEHICLE_ID}.`,
    );
    progress.activeVehicleId = STARTER_VEHICLE_ID;
  }
  const cleanPaints: Partial<Record<VehicleId, PaintColorId>> = {};
  if (progress.vehiclePaints && typeof progress.vehiclePaints === 'object') {
    for (const [vid, pid] of Object.entries(progress.vehiclePaints)) {
      if (
        VALID_VEHICLE_IDS.has(vid as VehicleId) &&
        typeof pid === 'string' &&
        VALID_PAINT_IDS.has(pid as PaintColorId)
      ) {
        cleanPaints[vid as VehicleId] = pid as PaintColorId;
      }
    }
  }
  progress.vehiclePaints = cleanPaints;

  const cleanInteriors: Partial<Record<VehicleId, InteriorColorId>> = {};
  if (progress.vehicleInteriors && typeof progress.vehicleInteriors === 'object') {
    for (const [vid, iid] of Object.entries(progress.vehicleInteriors)) {
      if (
        VALID_VEHICLE_IDS.has(vid as VehicleId) &&
        typeof iid === 'string' &&
        VALID_INTERIOR_IDS.has(iid as InteriorColorId)
      ) {
        cleanInteriors[vid as VehicleId] = iid as InteriorColorId;
      }
    }
  }
  progress.vehicleInteriors = cleanInteriors;

  const cleanRims: Partial<Record<VehicleId, RimColorId>> = {};
  if (progress.vehicleRims && typeof progress.vehicleRims === 'object') {
    for (const [vid, rid] of Object.entries(progress.vehicleRims)) {
      if (
        VALID_VEHICLE_IDS.has(vid as VehicleId) &&
        typeof rid === 'string' &&
        VALID_RIM_IDS.has(rid as RimColorId)
      ) {
        cleanRims[vid as VehicleId] = rid as RimColorId;
      }
    }
  }
  progress.vehicleRims = cleanRims;

  const cleanPlates: Partial<Record<VehicleId, SaudiPlateConfig>> = {};
  if (progress.vehiclePlates && typeof progress.vehiclePlates === 'object') {
    for (const [vid, pcfg] of Object.entries(progress.vehiclePlates)) {
      if (VALID_VEHICLE_IDS.has(vid as VehicleId) && pcfg && typeof pcfg === 'object') {
        cleanPlates[vid as VehicleId] = sanitizeSaudiPlate(pcfg);
      }
    }
  }
  progress.vehiclePlates = cleanPlates;
  const rawUpgrades =
    progress.upgrades && typeof progress.upgrades === 'object' ? progress.upgrades : DEFAULT_PROGRESS.upgrades;
  progress.upgrades = {
    engineLevel: clampLevel(rawUpgrades.engineLevel),
    tiresLevel: clampLevel(rawUpgrades.tiresLevel),
    suspensionLevel: clampLevel(rawUpgrades.suspensionLevel),
    winchLevel: clampLevel(rawUpgrades.winchLevel),
    cargoLevel: clampLevel(rawUpgrades.cargoLevel),
    diffLockUnlocked: Boolean(rawUpgrades.diffLockUnlocked),
  };
  progress.hunting = sanitizeHuntingProgress(progress.hunting);

  return progress;
}

export function getVehiclePaintId(progress: PlayerProgress, id: VehicleId): PaintColorId {
  return progress.vehiclePaints?.[id] ?? DEFAULT_PAINT_COLOR_ID;
}

export function getVehicleInteriorId(progress: PlayerProgress, id: VehicleId): InteriorColorId {
  return progress.vehicleInteriors?.[id] ?? DEFAULT_INTERIOR_COLOR_ID;
}

export function getVehicleRimId(progress: PlayerProgress, id: VehicleId): RimColorId {
  return progress.vehicleRims?.[id] ?? DEFAULT_RIM_COLOR_ID;
}

export function getVehiclePlateConfig(progress: PlayerProgress, id: VehicleId): SaudiPlateConfig {
  return sanitizeSaudiPlate(progress.vehiclePlates?.[id] ?? DEFAULT_SAUDI_PLATE);
}

export const DEFAULT_PROGRESS: PlayerProgress = {
  cashSar: 0,
  rescueCount: 0,
  ownedVehicles: [...ALL_FREE_VEHICLE_IDS],
  activeVehicleId: 'range_rover',
  vehiclePaints: {},
  vehicleInteriors: {},
  vehicleRims: {},
  vehiclePlates: {},
  upgrades: {
    engineLevel: 0,
    tiresLevel: 0,
    suspensionLevel: 0,
    winchLevel: 0,
    cargoLevel: 0,
    diffLockUnlocked: false,
  },
  hunting: createDefaultHuntingProgress(),
};

export function loadPlayerProgress(): PlayerProgress {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return cloneDefaultProgress();
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneDefaultProgress();
    const parsed = JSON.parse(raw) as Partial<PlayerProgress> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn('[desert-offroad] Saved progress in localStorage was malformed; using defaults.');
      return cloneDefaultProgress();
    }

    const rawOwned = Array.isArray(parsed.ownedVehicles) ? parsed.ownedVehicles : [];
    const ownedSet = new Set<VehicleId>([STARTER_VEHICLE_ID, ...ALL_FREE_VEHICLE_IDS]);
    for (const id of rawOwned) {
      if (typeof id === 'string' && VALID_VEHICLE_IDS.has(id as VehicleId)) {
        ownedSet.add(id as VehicleId);
      }
    }
    const ownedVehicles = Array.from(ownedSet);

    const activeVehicleId: VehicleId =
      typeof parsed.activeVehicleId === 'string' &&
      ownedSet.has(parsed.activeVehicleId as VehicleId)
        ? (parsed.activeVehicleId as VehicleId)
        : 'range_rover';

    return validateProgress({
      cashSar:
        typeof parsed.cashSar === 'number' && Number.isFinite(parsed.cashSar)
          ? Math.max(0, Math.round(parsed.cashSar))
          : 0,
      rescueCount:
        typeof parsed.rescueCount === 'number' && Number.isFinite(parsed.rescueCount)
          ? Math.max(0, Math.round(parsed.rescueCount))
          : 0,
      ownedVehicles,
      activeVehicleId,
      vehiclePaints:
        parsed.vehiclePaints && typeof parsed.vehiclePaints === 'object'
          ? { ...parsed.vehiclePaints }
          : {},
      vehicleInteriors:
        parsed.vehicleInteriors && typeof parsed.vehicleInteriors === 'object'
          ? { ...parsed.vehicleInteriors }
          : {},
      vehicleRims:
        parsed.vehicleRims && typeof parsed.vehicleRims === 'object'
          ? { ...parsed.vehicleRims }
          : {},
      vehiclePlates:
        parsed.vehiclePlates && typeof parsed.vehiclePlates === 'object'
          ? { ...parsed.vehiclePlates }
          : {},
      upgrades: {
        engineLevel: clampLevel(parsed.upgrades?.engineLevel),
        tiresLevel: clampLevel(parsed.upgrades?.tiresLevel),
        suspensionLevel: clampLevel(parsed.upgrades?.suspensionLevel),
        winchLevel: clampLevel(parsed.upgrades?.winchLevel),
        cargoLevel: clampLevel(parsed.upgrades?.cargoLevel),
        diffLockUnlocked: Boolean(parsed.upgrades?.diffLockUnlocked),
      },
      hunting: sanitizeHuntingProgress(parsed.hunting),
    });
  } catch (err) {
    console.warn('[desert-offroad] Failed to parse localStorage progress; falling back to defaults.', err);
    return cloneDefaultProgress();
  }
}

export function resetPlayerProgressStorage(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage removal errors cleanly
  }
}

export function savePlayerProgress(progress: PlayerProgress): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // Ignore quota/storage errors cleanly
  }
}

function clampLevel(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(3, Math.floor(v)));
}

function cloneDefaultProgress(): PlayerProgress {
  return {
    cashSar: DEFAULT_PROGRESS.cashSar,
    rescueCount: DEFAULT_PROGRESS.rescueCount,
    ownedVehicles: [...DEFAULT_PROGRESS.ownedVehicles],
    activeVehicleId: DEFAULT_PROGRESS.activeVehicleId,
    vehiclePaints: {},
    vehicleInteriors: {},
    vehicleRims: {},
    vehiclePlates: {},
    upgrades: { ...DEFAULT_PROGRESS.upgrades },
    hunting: createDefaultHuntingProgress(),
  };
}
