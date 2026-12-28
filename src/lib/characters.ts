import { loadCachedGltf, type CachedGltfAsset } from './glbCache.ts';

export type CharacterId = 'char_adventurer' | 'char_casual' | 'char_tactical';

export interface CharacterSpec {
  readonly id: CharacterId;
  readonly nameAr: string;
  readonly shortLabelAr: string;
  /** Candidate model paths checked in order (.glb / .gltf) before falling back to player.glb */
  readonly modelCandidates: readonly string[];
  /** Target normalized standing height in meters (~1.78m) */
  readonly targetHeightM: number;
}

export const CHARACTER_CATALOG: readonly CharacterSpec[] = [
  {
    id: 'char_adventurer',
    nameAr: 'مغامر',
    shortLabelAr: 'مغامر',
    modelCandidates: ['/models/char_adventurer.glb', '/models/char_adventurer.gltf'],
    targetHeightM: 1.78,
  },
  {
    id: 'char_casual',
    nameAr: 'رحّالة / كاجوال',
    shortLabelAr: 'كاجوال',
    modelCandidates: ['/models/char_casual.glb', '/models/char_casual.gltf'],
    targetHeightM: 1.78,
  },
  {
    id: 'char_tactical',
    nameAr: 'تكتيكي / قنّاص',
    shortLabelAr: 'تكتيكي',
    modelCandidates: ['/models/char_tactical.glb', '/models/char_tactical.gltf'],
    targetHeightM: 1.78,
  },
];

export const CHARACTER_IDS: readonly CharacterId[] = CHARACTER_CATALOG.map((c) => c.id);
const FALLBACK_CHARACTER_CANDIDATES: readonly string[] = [
  '/models/player.glb',
  '/models/player.gltf',
];

const CHAR_ID_STORAGE_KEY = 'desert-offroad-web:character-id:v1';
const CHAR_MANUAL_STORAGE_KEY = 'desert-offroad-web:character-manual:v1';

export function isValidCharacterId(value: unknown): value is CharacterId {
  return (
    value === 'char_adventurer' || value === 'char_casual' || value === 'char_tactical'
  );
}

export function getCharacterSpec(id: CharacterId): CharacterSpec {
  return CHARACTER_CATALOG.find((c) => c.id === id) ?? CHARACTER_CATALOG[0];
}

/**
 * Picks a random character ID from the 3-model local pool, preferring characters NOT currently
 * present in `excludeIds` so co-op rooms avoid duplicate character models whenever possible.
 */
export function pickRandomCharacterId(excludeIds?: Iterable<CharacterId>): CharacterId {
  const excluded = new Set<CharacterId>();
  if (excludeIds) {
    for (const id of excludeIds) {
      if (isValidCharacterId(id)) excluded.add(id);
    }
  }
  const available = CHARACTER_IDS.filter((id) => !excluded.has(id));
  const pool = available.length > 0 ? available : CHARACTER_IDS;
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx] ?? CHARACTER_IDS[0];
}

export function getSavedCharacterId(): CharacterId | null {
  try {
    const raw = window.localStorage.getItem(CHAR_ID_STORAGE_KEY);
    return isValidCharacterId(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function hasManualCharacterPreference(): boolean {
  try {
    return window.localStorage.getItem(CHAR_MANUAL_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveCharacterId(id: CharacterId, manual = false): void {
  try {
    window.localStorage.setItem(CHAR_ID_STORAGE_KEY, id);
    if (manual) {
      window.localStorage.setItem(CHAR_MANUAL_STORAGE_KEY, '1');
    }
  } catch {
    // Ignore storage quota / private mode failures cleanly
  }
}

/**
 * Resolves the player's character on join: reuses their saved preference if present,
 * otherwise randomly assigns one of `char_adventurer`, `char_casual`, or `char_tactical`
 * and persists it immediately in `localStorage`.
 */
export function resolveInitialCharacterId(): CharacterId {
  const saved = getSavedCharacterId();
  if (saved) return saved;
  const assigned = pickRandomCharacterId();
  saveCharacterId(assigned, false);
  return assigned;
}

const resolvedUrlCache = new Map<string, string | null>();

async function probeModelUrl(url: string): Promise<boolean> {
  if (resolvedUrlCache.has(url)) {
    return resolvedUrlCache.get(url) !== null;
  }
  if (typeof fetch !== 'function') return true;
  try {
    const res = await fetch(url, { method: 'HEAD' });
    const ct = res.headers.get('content-type') ?? '';
    const ok = res.ok && !ct.includes('text/html');
    resolvedUrlCache.set(url, ok ? url : null);
    return ok;
  } catch {
    resolvedUrlCache.set(url, null);
    return false;
  }
}

/**
 * Resolves `.glb` / `.gltf` for the requested character ID and loads it via the shared GLTF cache,
 * automatically falling back to `/models/player.glb` if the character asset is missing or malformed.
 */
export async function resolveAndLoadCharacterGltf(
  id: CharacterId,
): Promise<{ asset: CachedGltfAsset; resolvedId: CharacterId | 'player'; url: string } | null> {
  const spec = getCharacterSpec(id);
  for (const url of spec.modelCandidates) {
    if (!(await probeModelUrl(url))) continue;
    const loaded = await loadCachedGltf(url);
    if (loaded) {
      return { asset: loaded, resolvedId: id, url };
    }
  }

  for (const fallbackUrl of FALLBACK_CHARACTER_CANDIDATES) {
    if (!(await probeModelUrl(fallbackUrl))) continue;
    const loaded = await loadCachedGltf(fallbackUrl);
    if (loaded) {
      console.warn(
        `[desert-offroad] Character "${id}" unavailable; fell back to ${fallbackUrl}.`,
      );
      return { asset: loaded, resolvedId: 'player', url: fallbackUrl };
    }
  }

  return null;
}
