import { getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  onSnapshot,
  runTransaction,
  setDoc,
  updateDoc,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import * as THREE from 'three';
import {
  CHARACTER_IDS,
  getCharacterSpec,
  hasManualCharacterPreference,
  isValidCharacterId,
  pickRandomCharacterId,
  resolveAndLoadCharacterGltf,
  resolveInitialCharacterId,
  saveCharacterId,
  type CharacterId,
} from '../lib/characters.ts';
import {
  getVehicleInteriorId,
  getVehiclePaintId,
  getVehiclePlateConfig,
  getVehicleRimId,
  savePlayerProgress,
  type PlayerProgress,
} from '../lib/progression.ts';
import { clamp, sampleDriveableHeight } from '../lib/terrain.ts';
import {
  DEFAULT_VEHICLE_CONFIG,
  type RockObstacle,
  type VehicleState,
} from '../lib/vehiclePhysics.ts';
import {
  getInteriorSwatch,
  getPaintSwatch,
  getRimSwatch,
  getVehicleSpec,
  sanitizeSaudiPlate,
  type InteriorColorId,
  type PaintColorId,
  type RimColorId,
  type SaudiPlateConfig,
  type VehicleId,
} from '../lib/vehicles.ts';
import { createOffroadRig, type OffroadRigVisual } from '../scene/offroadRig.ts';
import type { VehicleAccessoryState } from '../scene/vehicleAccessories.ts';
import {
  applyHorseRiderPose,
  applyRelaxedStandingPose,
  applySeatedHumanoidPose,
  configureHumanoidBodyForSeat,
  getHumanoidHandWorldPositions,
  prepareNormalizedCharacterModel,
  resetHumanoidRigBones,
  type HumanoidRigBones,
} from '../scene/cabinOccupant.ts';
import type { OnFootState } from '../scene/playerOnFoot.ts';
import type { RoomWeatherSyncState } from '../scene/weatherSystem.ts';
import type { DesertHorseSystem, HorseGait } from './horses.ts';

export const MAX_ROOM_PLAYERS = 4;
/** Responsive Firestore sync: ~9 Hz while moving/steering, immediate on stop/mode change, 3.5s idle heartbeat */
const ACTIVE_WRITE_INTERVAL_S = 0.11;
const IDLE_HEARTBEAT_INTERVAL_S = 3.5;
const HEARTBEAT_STALE_MS = 20_000;
const RIDE_PROMPT_RANGE_M = 5.6;
const NAME_STORAGE_KEY = 'desert-offroad-web:player-name:v1';

function fallbackCharacterIdForPeer(peerId: string): CharacterId {
  let hash = 0;
  for (let i = 0; i < peerId.length; i++) {
    hash = (hash * 31 + peerId.charCodeAt(i)) | 0;
  }
  return CHARACTER_IDS[Math.abs(hash) % CHARACTER_IDS.length] ?? CHARACTER_IDS[0];
}

function round3(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0;
}

/**
 * Default Firebase project configuration for "كاشت" (`kasht-game`), overridden cleanly
 * whenever VITE_FIREBASE_* environment variables are provided.
 */
const DEFAULT_FIREBASE_CONFIG: FirebaseOptions = {
  apiKey: 'AIzaSyDeQnJOBg_mL625iCk0Z7esadvP5WQmyGE',
  authDomain: 'kasht-game.firebaseapp.com',
  projectId: 'kasht-game',
  storageBucket: 'kasht-game.firebasestorage.app',
  messagingSenderId: '129157638393',
  appId: '1:129157638393:web:16db91aea692bb83851a28',
  measurementId: 'G-MF10HFKNF4',
};

export function resolveFirebaseConfig(): FirebaseOptions {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  return {
    apiKey: env.VITE_FIREBASE_API_KEY?.trim() || DEFAULT_FIREBASE_CONFIG.apiKey,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || DEFAULT_FIREBASE_CONFIG.authDomain,
    projectId: env.VITE_FIREBASE_PROJECT_ID?.trim() || DEFAULT_FIREBASE_CONFIG.projectId,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || DEFAULT_FIREBASE_CONFIG.storageBucket,
    messagingSenderId:
      env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || DEFAULT_FIREBASE_CONFIG.messagingSenderId,
    appId: env.VITE_FIREBASE_APP_ID?.trim() || DEFAULT_FIREBASE_CONFIG.appId,
    measurementId:
      env.VITE_FIREBASE_MEASUREMENT_ID?.trim() || DEFAULT_FIREBASE_CONFIG.measurementId,
  };
}

let cachedFirebaseApp: FirebaseApp | null = null;
let cachedFirestore: Firestore | null = null;

function getOrInitFirestore(): Firestore | null {
  if (cachedFirestore) return cachedFirestore;
  try {
    const cfg = resolveFirebaseConfig();
    if (!cfg.apiKey || !cfg.projectId) return null;
    const existing = getApps();
    cachedFirebaseApp = existing.length > 0 ? existing[0] : initializeApp(cfg);
    cachedFirestore = getFirestore(cachedFirebaseApp);
    return cachedFirestore;
  } catch (err) {
    console.warn('[desert-offroad] Cloud Firestore init failed; running in solo/offline mode:', err);
    return null;
  }
}

export type PlayerMode = 'foot' | 'driver' | 'passenger' | 'horse';

export interface RemoteCustomization {
  paintId: PaintColorId;
  interiorId: InteriorColorId;
  rimId: RimColorId;
  plate: SaudiPlateConfig;
}

export interface MultiplayerPlayerState {
  id: string;
  name: string;
  joinedAt: number;
  mode: PlayerMode;
  characterId?: CharacterId;
  vehicleId: VehicleId;
  /** 0 = driver, 1..3 = passenger seats */
  seatIndex: number;
  ridingWithId: string | null;
  pos: [number, number, number];
  rot: [number, number, number]; // [pitch, yaw, roll]
  vel: [number, number, number];
  steer: number;
  isScoped: boolean;
  customization: RemoteCustomization;
  /** Synced headlights, blinkers/hazards, and openable hood/trunk/doors */
  accessories?: VehicleAccessoryState;
  vehiclePos: [number, number, number];
  vehicleRot: [number, number, number];
  horseId?: string | null;
  horsePos?: [number, number, number];
  horseYaw?: number;
  horseSpeed?: number;
  horseGait?: HorseGait;
  lastSeen: number;
}

interface RoomDocumentData {
  hostId: string;
  wallet: number;
  lastWalletDelta?: number;
  lastWalletActorId?: string;
  lastWalletActorName?: string;
  weather?: RoomWeatherSyncState;
  updatedAt: number;
}

export interface RoomMemberInfo {
  id: string;
  name: string;
  isHost: boolean;
  isLocal: boolean;
  mode: PlayerMode;
  characterId?: CharacterId;
  vehicleId: VehicleId;
  seatIndex: number;
}

export interface NearbyRideOffer {
  driverId: string;
  driverName: string;
  vehicleNameAr: string;
  seatIndex: number;
  distanceM: number;
}

export interface MultiplayerHudState {
  backendConfigured: boolean;
  connected: boolean;
  connecting: boolean;
  roomCode: string | null;
  isHost: boolean;
  players: RoomMemberInfo[];
  localMode: PlayerMode;
  ridingDriverId: string | null;
  ridingDriverName: string | null;
  ridingSeatIndex: number;
  nearbyRideOffer: NearbyRideOffer | null;
  sharedWalletSar: number | null;
  toastMessage: string | null;
}

interface RemotePeerRuntime {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  latest: MultiplayerPlayerState | null;
  lastSnapshotMs: number;
  // Smoothed 60 FPS interpolated transforms
  playerPos: THREE.Vector3;
  playerYaw: number;
  playerVel: THREE.Vector3;
  walkPhase: number;
  vehiclePos: THREE.Vector3;
  vehicleQuat: THREE.Quaternion;
  vehicleRot: THREE.Euler;
  vehicleVel: THREE.Vector3;
  vehicleSteer: number;
  wheelSpin: number;
  // 3D visuals (playerRoot holds seated/standing avatarGroup; nameSprite stays upright in world space above roof)
  playerRoot: THREE.Group;
  avatarGroup: THREE.Group;
  fallbackBody: THREE.Group;
  glbAvatarWrap: THREE.Group | null;
  glbModelRoot: THREE.Group | null;
  rigBones: HumanoidRigBones | null;
  loadedCharacterId: CharacterId | null;
  charLoadToken: number;
  mixer: THREE.AnimationMixer | null;
  idleAction: THREE.AnimationAction | null;
  walkAction: THREE.AnimationAction | null;
  hasLocomotionClips: boolean;
  mixerSuspended: boolean;
  animIdleWeight: number;
  animWalkWeight: number;
  nameSprite: THREE.Sprite;
  nameTex: THREE.CanvasTexture;
  vehicleRig: OffroadRigVisual;
  mountedVehicleKey: string;
  playerGlbLoaded: boolean;
}

export function generateRoomCode(): string {
  const num = 100 + Math.floor(Math.random() * 900);
  return `KSH-${num}`;
}

export function normalizeRoomCode(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!clean) return '';
  if (/^\d{3,4}$/.test(clean)) return `KSH-${clean}`;
  return clean.slice(0, 12);
}

export function loadSavedPlayerName(): string {
  try {
    const saved = window.localStorage.getItem(NAME_STORAGE_KEY);
    if (saved && saved.trim().length > 0) return saved.trim().slice(0, 18);
  } catch {
    // Ignore storage read errors
  }
  return 'كاشت';
}

export function savePlayerName(name: string): string {
  const clean = name.trim().slice(0, 18) || 'كاشت';
  try {
    window.localStorage.setItem(NAME_STORAGE_KEY, clean);
  } catch {
    // Ignore storage write errors
  }
  return clean;
}

function createNameTagSprite(name: string, isHost: boolean): {
  sprite: THREE.Sprite;
  texture: THREE.CanvasTexture;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(18, 15, 12, 0.82)';
    ctx.strokeStyle = isHost ? 'rgba(240, 180, 84, 0.92)' : 'rgba(244, 198, 128, 0.55)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(10, 10, canvas.width - 20, canvas.height - 20, 16);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isHost ? '#fde68a' : '#f7efe2';
    ctx.font = 'bold 28px "Cairo", "Segoe UI", Tahoma, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = isHost ? `★ ${name}` : name;
    ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 2);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  const mat = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.9, 0.43, 1);
  sprite.position.set(0, 2.25, 0);
  sprite.renderOrder = 10;
  return { sprite, texture };
}

function buildRemotePlayerFallback(): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: '#d8cbb4', roughness: 0.85 });
  const headMat = new THREE.MeshStandardMaterial({ color: '#b88862', roughness: 0.8 });
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.78, 5, 10), bodyMat);
  torso.position.y = 0.68;
  torso.castShadow = true;
  torso.frustumCulled = false;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 10), headMat);
  head.position.y = 1.48;
  head.castShadow = true;
  head.frustumCulled = false;
  g.add(torso, head);
  return g;
}

function makeSyntheticVehicleState(
  pos: THREE.Vector3,
  rot: THREE.Euler,
  steer: number,
  wheelSpin: number,
): VehicleState {
  const mkContact = () => ({
    x: pos.x,
    y: pos.y,
    z: pos.z,
    normal: { x: 0, y: 1, z: 0 },
    grounded: true,
    softness: 0.5,
  });
  return {
    position: { x: pos.x, y: pos.y, z: pos.z },
    velocity: { x: 0, y: 0, z: 0 },
    heading: rot.y,
    pitch: rot.x,
    roll: rot.z,
    pitchVel: 0,
    rollVel: 0,
    yawRate: 0,
    steerAngle: steer,
    wheelLoads: [1, 1, 1, 1],
    suspensionOffsets: [0, 0, 0, 0],
    wheelSpins: [wheelSpin, wheelSpin, wheelSpin, wheelSpin],
    wheelAngularVel: [0, 0, 0, 0],
    wheelSlip: [0, 0, 0, 0],
    wheelDriven: [false, false, true, true],
    throttleInput: 0,
    wheelSinks: [0, 0, 0, 0],
    wheelContacts: [mkContact(), mkContact(), mkContact(), mkContact()],
    tirePressure: 25,
    diffLock: false,
    bogging: 0,
    rpm: 1200,
    speedKmh: 0,
    forwardSpeed: 0,
    gear: '1',
    braking: false,
    digging: false,
    sidewallWarning: false,
    tireHeat: 0,
    flipped: false,
    diffLockTrapped: false,
    needsSteerSaw: false,
    bogRockState: {
      active: false,
      rockMomentum: 0,
      reversals: 0,
      lastDir: 0,
      singleGearSpinSec: 0,
      surgeActive: false,
    },
    collisionImpact: 0,
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, errMsg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(errMsg)), ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Online Co-op Multiplayer manager for "كاشت" (Max 4 players per room) backed by
 * Firebase Cloud Firestore (`firebase/firestore`):
 * - Room doc: `rooms/{roomCode}` -> `{ hostId, wallet, updatedAt }`
 * - Players subcollection: `rooms/{roomCode}/players/{playerId}`
 * - Live `onSnapshot` listeners + quota-friendly throttled writes (~4 Hz moving / 4s idle heartbeat)
 * - Automatic `beforeunload`/`pagehide` removal + 20s stale-heartbeat pruning
 * - Hard 4-player cap with simultaneous-join tie-breaker and Host re-election
 * - Atomic `runTransaction` shared room wallet across rescues, "بيع الصيد" sales, and purchases
 * - Shared vehicle riding (1 driver + seats 1..3) + separate customized GLB rigs + solo fallback
 */
export class MultiplayerManager {
  private readonly scene: THREE.Scene;
  private readonly progress: PlayerProgress;
  private readonly localVehicleRig: OffroadRigVisual | null;
  private readonly horseSystem: DesertHorseSystem | null;
  private readonly db: Firestore | null;
  private readonly backendConfigured: boolean;

  private readonly localPlayerId: string;
  private localPlayerName: string;
  private localCharacterId: CharacterId;
  private localJoinedAt = Date.now();
  private onLocalCharacterAssigned: ((id: CharacterId) => void) | null = null;

  private roomCode: string | null = null;
  private roomHostId: string | null = null;
  private roomDocRef: DocumentReference<DocumentData> | null = null;
  private localPlayerDocRef: DocumentReference<DocumentData> | null = null;
  private unsubRoom: Unsubscribe | null = null;
  private unsubPlayers: Unsubscribe | null = null;

  private isHost = false;
  private connected = false;
  private connecting = false;
  private isDisposed = false;

  // Shared riding state for local player
  private ridingDriverId: string | null = null;
  private ridingSeatIndex = 0;
  private nearbyRideOffer: NearbyRideOffer | null = null;

  // Shared room wallet sync
  private sharedWalletSar: number | null = null;
  private lastObservedCashSar: number;
  private lastAppliedRoomUpdatedAt = 0;

  // Responsive Firestore write throttle state (~9 Hz moving, immediate on stop/steer/mode change)
  private writeAccum = 0;
  private timeSinceLastWrite = 0;
  private lastSentSig = '';
  private lastSentPos = new THREE.Vector3();
  private lastSentYaw = 0;
  private lastSentSteer = 0;
  private lastSentMoving = false;
  private writeInFlight = false;
  private writeStartedMs = 0;

  private readonly peers = new Map<string, RemotePeerRuntime>();
  private toastMessage: string | null = null;
  private toastTimer = 0;
  private onStateChanged: (() => void) | null = null;
  private onRemoteWeatherSync: ((sync: RoomWeatherSyncState) => void) | null = null;
  private lastWeatherWriteMs = 0;
  private lastWeatherWriteSig = '';
  private lastAppliedWeatherUpdatedAt = 0;

  private readonly tmpSeatWorld = new THREE.Vector3();
  private readonly tmpSeatQuat = new THREE.Quaternion();
  private readonly tmpRemoteHandLeft = new THREE.Vector3();
  private readonly tmpRemoteHandRight = new THREE.Vector3();
  private readonly tmpTargetQuat = new THREE.Quaternion();
  private readonly tmpTargetEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  private readonly handleUnloadCleanup = (): void => {
    if (this.localPlayerDocRef) {
      void deleteDoc(this.localPlayerDocRef).catch(() => {});
    }
  };

  constructor(
    scene: THREE.Scene,
    progress: PlayerProgress,
    localVehicleRig: OffroadRigVisual | null = null,
    horseSystem: DesertHorseSystem | null = null,
    initialCharacterId?: CharacterId,
  ) {
    this.scene = scene;
    this.progress = progress;
    this.localVehicleRig = localVehicleRig;
    this.horseSystem = horseSystem;
    this.lastObservedCashSar = progress.cashSar;
    this.localPlayerName = loadSavedPlayerName();
    this.localCharacterId = initialCharacterId ?? resolveInitialCharacterId();
    this.localPlayerId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `p_${Math.random().toString(36).slice(2, 10)}`;

    this.db = getOrInitFirestore();
    this.backendConfigured = this.db !== null;

    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', this.handleUnloadCleanup);
      window.addEventListener('pagehide', this.handleUnloadCleanup);
    }
  }

  public setStateChangeListener(cb: () => void): void {
    this.onStateChanged = cb;
  }

  public setRemoteWeatherListener(cb: (sync: RoomWeatherSyncState) => void): void {
    this.onRemoteWeatherSync = cb;
  }

  public isWeatherAuthoritative(): boolean {
    return !this.connected || this.isHost;
  }

  /**
   * Publishes host-authoritative weather & 6-minute `dust_tornado` cycle state to `rooms/{roomCode}`
   * (throttled every 4s or immediately on preset/phase change to stay gentle on Firestore quotas).
   */
  public syncLocalWeatherIfHost(sync: RoomWeatherSyncState): void {
    if (!this.connected || !this.isHost || !this.roomDocRef) return;
    const now = performance.now();
    const sig = `${sync.preset}|${sync.tornadoPhase}|${sync.tornadoSeed}|${sync.dayCount}`;
    if (sig === this.lastWeatherWriteSig && now - this.lastWeatherWriteMs < 4000) {
      return;
    }
    this.lastWeatherWriteSig = sig;
    this.lastWeatherWriteMs = now;
    void updateDoc(this.roomDocRef, { weather: sync }).catch(() => {
      // Ignore transient network errors; next throttle tick retries cleanly
    });
  }

  public setLocalCharacterAssignedListener(cb: (id: CharacterId) => void): void {
    this.onLocalCharacterAssigned = cb;
  }

  public getLocalCharacterId(): CharacterId {
    return this.localCharacterId;
  }

  public setLocalCharacterId(id: CharacterId): void {
    if (this.localCharacterId === id) return;
    this.localCharacterId = id;
    this.lastSentSig = ''; // Force immediate Firestore sync of newly selected character
  }

  public isBackendConfigured(): boolean {
    return this.backendConfigured;
  }

  public getPlayerName(): string {
    return this.localPlayerName;
  }

  public setPlayerName(name: string): void {
    this.localPlayerName = savePlayerName(name);
  }

  public isLocalPassenger(): boolean {
    return this.ridingDriverId !== null;
  }

  public showToast(msg: string, duration = 3.8): void {
    this.toastMessage = msg;
    this.toastTimer = duration;
    this.onStateChanged?.();
  }

  public async createRoom(playerName?: string): Promise<{ ok: boolean; code?: string; errorAr?: string }> {
    if (playerName) this.setPlayerName(playerName);
    const code = generateRoomCode();
    const res = await this.joinRoom(code, this.localPlayerName, true);
    if (res.ok && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code).catch(() => {});
    }
    return { ...res, code };
  }

  public async joinRoom(
    rawCode: string,
    playerName?: string,
    asHost = false,
  ): Promise<{ ok: boolean; errorAr?: string }> {
    if (playerName) this.setPlayerName(playerName);
    const code = normalizeRoomCode(rawCode);
    if (!code) {
      return { ok: false, errorAr: 'أدخل كود الغرفة أولاً (مثال: KSH-482)' };
    }

    if (!this.db || !this.backendConfigured) {
      const msg = 'تعذّر تهيئة Firestore — تستمر اللعبة في الوضع الفردي بشكل طبيعي';
      this.showToast(msg, 4.2);
      return { ok: false, errorAr: msg };
    }

    await this.leaveRoom(false);

    this.connecting = true;
    this.roomCode = code;
    this.localJoinedAt = Date.now();
    this.lastAppliedRoomUpdatedAt = 0;
    this.lastSentSig = '';
    this.writeAccum = 0;
    this.timeSinceLastWrite = 0;
    this.onStateChanged?.();

    const rDocRef = doc(this.db, 'rooms', code);
    const pColRef = collection(this.db, 'rooms', code, 'players');
    const myPlayerRef = doc(this.db, 'rooms', code, 'players', this.localPlayerId);

    try {
      // 1. Check current active players & prune stale ghosts (> 20s) before joining (hard 4-player cap)
      const [roomSnap, playersSnap] = await withTimeout(
        Promise.all([getDoc(rDocRef), getDocs(pColRef)]),
        7500,
        'انتهت مهلة الاتصال بـ Cloud Firestore',
      );

      const now = Date.now();
      const activeOthers: MultiplayerPlayerState[] = [];
      const staleRefs: DocumentReference<DocumentData>[] = [];

      playersSnap.forEach((docSnap) => {
        const pid = docSnap.id;
        if (pid === this.localPlayerId) return;
        const pdata = docSnap.data() as Partial<MultiplayerPlayerState>;
        const lastSeen = typeof pdata.lastSeen === 'number' ? pdata.lastSeen : 0;
        if (now - lastSeen > HEARTBEAT_STALE_MS) {
          staleRefs.push(docSnap.ref);
        } else {
          activeOthers.push({ ...(pdata as MultiplayerPlayerState), id: pid });
        }
      });

      for (const staleRef of staleRefs) {
        void deleteDoc(staleRef).catch(() => {});
      }

      if (activeOthers.length >= MAX_ROOM_PLAYERS) {
        const fullMsg = 'الغرفة ممتلئة (الحد الأقصى 4 لاعبين)';
        await this.leaveRoom(false);
        this.showToast(fullMsg, 4.5);
        return { ok: false, errorAr: fullMsg };
      }

      // Avoid duplicate character models in the same room whenever an unused character is available
      if (!hasManualCharacterPreference()) {
        const usedCharIds = activeOthers
          .map((p) => p.characterId)
          .filter((cid): cid is CharacterId => isValidCharacterId(cid));
        if (usedCharIds.includes(this.localCharacterId)) {
          const uniqueChar = pickRandomCharacterId(usedCharIds);
          if (uniqueChar !== this.localCharacterId) {
            this.localCharacterId = uniqueChar;
            saveCharacterId(uniqueChar, false);
            this.onLocalCharacterAssigned?.(uniqueChar);
          }
        }
      }

      // 2. Initialize or join room document (`rooms/{roomCode}`: hostId, wallet, updatedAt)
      const existingRoom = roomSnap.exists() ? (roomSnap.data() as Partial<RoomDocumentData>) : null;
      const existingHostActive =
        existingRoom?.hostId && activeOthers.some((p) => p.id === existingRoom.hostId);

      if (existingRoom && existingHostActive) {
        this.roomHostId = existingRoom.hostId!;
        this.isHost = false;
        const syncedWallet =
          typeof existingRoom.wallet === 'number' && Number.isFinite(existingRoom.wallet)
            ? Math.max(0, Math.round(existingRoom.wallet))
            : this.progress.cashSar;
        this.sharedWalletSar = syncedWallet;
        this.progress.cashSar = syncedWallet;
        this.lastObservedCashSar = syncedWallet;
        this.lastAppliedRoomUpdatedAt =
          typeof existingRoom.updatedAt === 'number' ? existingRoom.updatedAt : now;
        savePlayerProgress(this.progress);
      } else {
        // Fresh room or previous host departed -> claim host cleanly
        this.roomHostId = this.localPlayerId;
        this.isHost = asHost || !existingHostActive;
        const initWallet =
          existingRoom && typeof existingRoom.wallet === 'number' && Number.isFinite(existingRoom.wallet)
            ? Math.max(0, Math.round(existingRoom.wallet))
            : Math.max(0, Math.round(this.progress.cashSar));
        this.sharedWalletSar = initWallet;
        this.progress.cashSar = initWallet;
        this.lastObservedCashSar = initWallet;
        this.lastAppliedRoomUpdatedAt = now;
        savePlayerProgress(this.progress);

        await setDoc(
          rDocRef,
          {
            hostId: this.roomHostId,
            wallet: initWallet,
            lastWalletDelta: 0,
            lastWalletActorId: this.localPlayerId,
            lastWalletActorName: this.localPlayerName,
            updatedAt: now,
          } satisfies RoomDocumentData,
          { merge: true },
        );
      }

      // 3. Write initial player document under `rooms/{roomCode}/players/{playerId}`
      const vid = this.progress.activeVehicleId;
      const initialPlayerDoc: MultiplayerPlayerState = {
        id: this.localPlayerId,
        name: this.localPlayerName,
        joinedAt: this.localJoinedAt,
        mode: 'driver',
        characterId: this.localCharacterId,
        vehicleId: vid,
        seatIndex: 0,
        ridingWithId: null,
        pos: [0, 1.5, 0],
        rot: [0, 0, 0],
        vel: [0, 0, 0],
        steer: 0,
        isScoped: false,
        customization: {
          paintId: getVehiclePaintId(this.progress, vid),
          interiorId: getVehicleInteriorId(this.progress, vid),
          rimId: getVehicleRimId(this.progress, vid),
          plate: getVehiclePlateConfig(this.progress, vid),
        },
        vehiclePos: [0, 1.5, 0],
        vehicleRot: [0, 0, 0],
        lastSeen: now,
      };
      await setDoc(myPlayerRef, initialPlayerDoc);

      // 4. Attach real-time Firestore `onSnapshot` listeners for room wallet & players subcollection
      this.roomDocRef = rDocRef;
      this.localPlayerDocRef = myPlayerRef;

      this.unsubRoom = onSnapshot(
        rDocRef,
        (docSnap) => {
          if (!docSnap.exists()) return;
          this.handleRoomDocUpdate(docSnap.data() as Partial<RoomDocumentData>);
        },
        (err) => {
          console.warn('[desert-offroad] Firestore room snapshot error:', err);
        },
      );

      this.unsubPlayers = onSnapshot(
        pColRef,
        (querySnap) => {
          const list: MultiplayerPlayerState[] = [];
          const staleToPrune: DocumentReference<DocumentData>[] = [];
          const checkNow = Date.now();
          querySnap.forEach((d) => {
            const data = d.data() as Partial<MultiplayerPlayerState>;
            const lastSeen = typeof data.lastSeen === 'number' ? data.lastSeen : 0;
            if (d.id !== this.localPlayerId && checkNow - lastSeen > HEARTBEAT_STALE_MS) {
              staleToPrune.push(d.ref);
              return;
            }
            list.push({ ...(data as MultiplayerPlayerState), id: d.id });
          });
          for (const staleRef of staleToPrune) {
            void deleteDoc(staleRef).catch(() => {});
          }
          this.handlePlayersListUpdate(list);
        },
        (err) => {
          console.warn('[desert-offroad] Firestore players snapshot error:', err);
        },
      );

      this.connected = true;
      this.connecting = false;
      this.showToast(
        this.isHost
          ? `تم إنشاء الغرفة ${code} (تم نسخ الكود)`
          : `تم الانضمام إلى الغرفة ${code}`,
        3.8,
      );
      this.onStateChanged?.();
      return { ok: true };
    } catch (err) {
      console.warn('[desert-offroad] Cloud Firestore joinRoom failed:', err);
      const errMsg =
        'تعذّر الاتصال بغرفة Firestore — تحقق من الإنترنت أو قواعد Firestore (تستمر اللعبة فردياً)';
      await this.leaveRoom(false);
      this.showToast(errMsg, 4.5);
      return { ok: false, errorAr: errMsg };
    }
  }

  public async leaveRoom(notify = true): Promise<void> {
    this.ridingDriverId = null;
    this.ridingSeatIndex = 0;
    this.nearbyRideOffer = null;
    this.connected = false;
    this.connecting = false;
    this.isHost = false;
    this.roomHostId = null;
    this.lastWeatherWriteSig = '';
    this.lastWeatherWriteMs = 0;
    this.lastAppliedWeatherUpdatedAt = 0;
    const prevCode = this.roomCode;
    this.roomCode = null;
    this.sharedWalletSar = null;

    if (this.unsubRoom) {
      this.unsubRoom();
      this.unsubRoom = null;
    }
    if (this.unsubPlayers) {
      this.unsubPlayers();
      this.unsubPlayers = null;
    }

    if (this.localPlayerDocRef) {
      const myRef = this.localPlayerDocRef;
      this.localPlayerDocRef = null;
      try {
        await deleteDoc(myRef);
      } catch {
        // Ignore delete errors on offline leave
      }
    }

    this.roomDocRef = null;

    for (const id of Array.from(this.peers.keys())) {
      this.removePeer(id);
    }

    if (notify && prevCode) {
      this.showToast(`تم الخروج من الغرفة ${prevCode}`, 3.0);
    }
    this.onStateChanged?.();
  }

  private handleRoomDocUpdate(data: Partial<RoomDocumentData>): void {
    if (!this.connected && !this.connecting) return;

    if (typeof data.hostId === 'string' && data.hostId) {
      this.roomHostId = data.hostId;
      this.isHost = data.hostId === this.localPlayerId;
      for (const peer of this.peers.values()) {
        peer.isHost = peer.id === this.roomHostId;
      }
    }

    const updatedAt = typeof data.updatedAt === 'number' ? data.updatedAt : 0;
    if (
      typeof data.wallet === 'number' &&
      Number.isFinite(data.wallet) &&
      updatedAt > this.lastAppliedRoomUpdatedAt
    ) {
      this.lastAppliedRoomUpdatedAt = updatedAt;
      const nextBalance = Math.max(0, Math.round(data.wallet));
      this.sharedWalletSar = nextBalance;
      this.progress.cashSar = nextBalance;
      this.lastObservedCashSar = nextBalance;
      savePlayerProgress(this.progress);

      if (
        data.lastWalletActorId &&
        data.lastWalletActorId !== this.localPlayerId &&
        typeof data.lastWalletDelta === 'number' &&
        data.lastWalletDelta > 0
      ) {
        this.showToast(
          `+${data.lastWalletDelta} ريال للمحفظة المشتركة (${data.lastWalletActorName || 'لاعب'})`,
          3.2,
        );
      }
    }

    if (
      !this.isHost &&
      data.weather &&
      typeof data.weather.updatedAt === 'number' &&
      data.weather.updatedAt > this.lastAppliedWeatherUpdatedAt
    ) {
      this.lastAppliedWeatherUpdatedAt = data.weather.updatedAt;
      this.onRemoteWeatherSync?.(data.weather);
    }

    this.onStateChanged?.();
  }

  private handlePlayersListUpdate(activeEntries: MultiplayerPlayerState[]): void {
    if (!this.connected && !this.connecting) return;

    // Hard 4-player cap tie-breaker for simultaneous joins: reject 5th+ newest joiner
    if (activeEntries.length > MAX_ROOM_PLAYERS) {
      activeEntries.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0) || a.id.localeCompare(b.id));
      const allowedIds = new Set(activeEntries.slice(0, MAX_ROOM_PLAYERS).map((e) => e.id));
      if (!allowedIds.has(this.localPlayerId)) {
        void this.leaveRoom(false).then(() => {
          this.showToast('الغرفة ممتلئة (الحد الأقصى 4 لاعبين)', 4.5);
        });
        return;
      }
    }

    // Re-elect Host automatically if previous host left the subcollection
    if (activeEntries.length > 0 && (!this.roomHostId || !activeEntries.some((e) => e.id === this.roomHostId))) {
      activeEntries.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0) || a.id.localeCompare(b.id));
      const newHostId = activeEntries[0].id;
      this.roomHostId = newHostId;
      this.isHost = newHostId === this.localPlayerId;
      if (this.isHost && this.roomDocRef) {
        void updateDoc(this.roomDocRef, {
          hostId: this.localPlayerId,
          updatedAt: Date.now(),
        }).catch(() => {});
      }
    }

    // Simultaneous-join duplicate guard: if an earlier joiner already holds our auto-assigned character, pick an unused one
    if (!hasManualCharacterPreference()) {
      const earlierUsed: CharacterId[] = [];
      for (const entry of activeEntries) {
        if (entry.id === this.localPlayerId) continue;
        if (!isValidCharacterId(entry.characterId)) continue;
        const entryJoined = entry.joinedAt || 0;
        if (
          entryJoined < this.localJoinedAt ||
          (entryJoined === this.localJoinedAt && entry.id.localeCompare(this.localPlayerId) < 0)
        ) {
          earlierUsed.push(entry.characterId);
        }
      }
      if (earlierUsed.includes(this.localCharacterId)) {
        const allRemoteChars = activeEntries
          .filter((e) => e.id !== this.localPlayerId && isValidCharacterId(e.characterId))
          .map((e) => e.characterId as CharacterId);
        const replacement = pickRandomCharacterId(allRemoteChars);
        if (replacement !== this.localCharacterId) {
          this.localCharacterId = replacement;
          saveCharacterId(replacement, false);
          this.lastSentSig = '';
          this.onLocalCharacterAssigned?.(replacement);
        }
      }
    }

    const activePeerIds = new Set<string>();
    for (const entry of activeEntries) {
      if (entry.id === this.localPlayerId) continue;
      activePeerIds.add(entry.id);
      this.handleRemoteState(entry);
    }

    for (const id of Array.from(this.peers.keys())) {
      if (!activePeerIds.has(id)) {
        this.removePeer(id);
      }
    }

    this.onStateChanged?.();
  }

  private applySharedWalletDelta(delta: number): void {
    if (!this.db || !this.roomDocRef || !this.connected || delta === 0) return;
    const roomRef = this.roomDocRef;
    const now = Date.now();
    this.lastAppliedRoomUpdatedAt = now;
    const actorId = this.localPlayerId;
    const actorName = this.localPlayerName;
    const fallbackBase = Math.max(0, Math.round(this.progress.cashSar - delta));

    void runTransaction(this.db, async (tx) => {
      const snap = await tx.get(roomRef);
      const curData = snap.exists() ? (snap.data() as Partial<RoomDocumentData>) : null;
      const curWallet =
        curData && typeof curData.wallet === 'number' && Number.isFinite(curData.wallet)
          ? curData.wallet
          : fallbackBase;
      const nextWallet = Math.max(0, Math.round(curWallet + delta));
      tx.set(
        roomRef,
        {
          hostId: curData?.hostId || this.roomHostId || actorId,
          wallet: nextWallet,
          lastWalletDelta: delta,
          lastWalletActorId: actorId,
          lastWalletActorName: actorName,
          updatedAt: now,
        } satisfies RoomDocumentData,
        { merge: true },
      );
      return nextWallet;
    })
      .then((committedWallet) => {
        this.sharedWalletSar = committedWallet;
        this.progress.cashSar = committedWallet;
        this.lastObservedCashSar = committedWallet;
        savePlayerProgress(this.progress);
        this.onStateChanged?.();
      })
      .catch((err) => {
        console.warn('[desert-offroad] Firestore shared wallet transaction failed:', err);
      });
  }

  private createPeer(entry: MultiplayerPlayerState): RemotePeerRuntime {
    const isPeerHost = entry.id === this.roomHostId;
    const playerRoot = new THREE.Group();
    playerRoot.name = `remote_player_${entry.id}`;

    // Dedicated avatar container posed either standing (on foot) or seated inside the vehicle cabin
    const avatarGroup = new THREE.Group();
    avatarGroup.name = `remote_avatar_${entry.id}`;
    const fallbackBody = buildRemotePlayerFallback();
    avatarGroup.add(fallbackBody);
    playerRoot.add(avatarGroup);
    this.scene.add(playerRoot);

    // Mount nameSprite directly in scene space so it stays upright above the vehicle roof without pitch/roll tilt
    const { sprite: nameSprite, texture: nameTex } = createNameTagSprite(
      entry.name || 'لاعب',
      isPeerHost,
    );
    nameSprite.visible = false;
    this.scene.add(nameSprite);

    const vehicleRig = createOffroadRig(DEFAULT_VEHICLE_CONFIG, { enableSpotlights: false });
    vehicleRig.root.visible = false;
    this.scene.add(vehicleRig.root);

    const peer: RemotePeerRuntime = {
      id: entry.id,
      name: entry.name || 'لاعب',
      isHost: isPeerHost,
      joinedAt: entry.joinedAt || Date.now(),
      latest: null,
      lastSnapshotMs: performance.now(),
      playerPos: new THREE.Vector3(0, 1, 0),
      playerYaw: 0,
      playerVel: new THREE.Vector3(0, 0, 0),
      walkPhase: 0,
      vehiclePos: new THREE.Vector3(0, 1, 0),
      vehicleQuat: new THREE.Quaternion(),
      vehicleRot: new THREE.Euler(0, 0, 0, 'YXZ'),
      vehicleVel: new THREE.Vector3(0, 0, 0),
      vehicleSteer: 0,
      wheelSpin: 0,
      playerRoot,
      avatarGroup,
      fallbackBody,
      glbAvatarWrap: null,
      glbModelRoot: null,
      rigBones: null,
      loadedCharacterId: null,
      charLoadToken: 0,
      mixer: null,
      idleAction: null,
      walkAction: null,
      hasLocomotionClips: false,
      mixerSuspended: false,
      animIdleWeight: 1,
      animWalkWeight: 0,
      nameSprite,
      nameTex,
      vehicleRig,
      mountedVehicleKey: '',
      playerGlbLoaded: false,
    };
    this.peers.set(entry.id, peer);

    const targetCharId: CharacterId = isValidCharacterId(entry.characterId)
      ? entry.characterId
      : fallbackCharacterIdForPeer(entry.id);
    this.loadPeerCharacterModel(peer, targetCharId);

    return peer;
  }

  private loadPeerCharacterModel(peer: RemotePeerRuntime, charId: CharacterId): void {
    if (peer.loadedCharacterId === charId) return;
    peer.loadedCharacterId = charId;
    const token = ++peer.charLoadToken;
    const spec = getCharacterSpec(charId);

    void resolveAndLoadCharacterGltf(charId).then((resolved) => {
      if (this.isDisposed || !this.peers.has(peer.id) || token !== peer.charLoadToken || !resolved) {
        return;
      }
      try {
        if (peer.mixer) {
          peer.mixer.stopAllAction();
          if (peer.glbModelRoot) {
            peer.mixer.uncacheRoot(peer.glbModelRoot);
          }
          peer.mixer = null;
          peer.idleAction = null;
          peer.walkAction = null;
          peer.hasLocomotionClips = false;
        }
        if (peer.glbAvatarWrap) {
          peer.avatarGroup.remove(peer.glbAvatarWrap);
          peer.glbAvatarWrap = null;
          peer.glbModelRoot = null;
        }

        const targetH = spec.targetHeightM || 1.78;
        const { wrap, model, rigBones } = prepareNormalizedCharacterModel(
          resolved.asset.scene,
          targetH,
        );
        peer.fallbackBody.visible = false;
        peer.avatarGroup.add(wrap);
        peer.glbAvatarWrap = wrap;
        peer.glbModelRoot = model;
        peer.rigBones = rigBones;
        peer.mixerSuspended = false;

        if (resolved.asset.animations.length > 0) {
          const clips = resolved.asset.animations;
          const isPoseOrDeath = (name: string): boolean => /t-?pose|a-?pose|dead|death|die/i.test(name);
          const idleClip =
            clips.find((cl) => /(\||^|_)idle(_animation)?$/i.test(cl.name)) ??
            clips.find((cl) => /idle|stand|breath/i.test(cl.name) && !isPoseOrDeath(cl.name)) ??
            null;
          const walkClip =
            clips.find((cl) => /(\||^|_)walk$/i.test(cl.name)) ??
            clips.find(
              (cl) => /walk|jog|stride|run/i.test(cl.name) && !/side|back|left|right/i.test(cl.name),
            ) ??
            null;
          if (idleClip || walkClip) {
            const mixer = new THREE.AnimationMixer(model);
            peer.mixer = mixer;
            peer.idleAction = idleClip ? mixer.clipAction(idleClip) : null;
            peer.walkAction = walkClip ? mixer.clipAction(walkClip) : null;
            peer.hasLocomotionClips = Boolean(peer.walkAction && peer.walkAction !== peer.idleAction);
            peer.animIdleWeight = 1;
            peer.animWalkWeight = 0;
            if (peer.idleAction) {
              peer.idleAction.enabled = true;
              peer.idleAction.setEffectiveWeight(1);
              peer.idleAction.play();
            }
            if (peer.walkAction && peer.walkAction !== peer.idleAction) {
              peer.walkAction.enabled = true;
              peer.walkAction.setEffectiveWeight(0);
              peer.walkAction.play();
            }
          }
        }

        if (!peer.mixer && peer.rigBones) {
          applyRelaxedStandingPose(wrap, peer.rigBones, 0, 0);
        }
        peer.playerGlbLoaded = true;
      } catch {
        // Keep capsule fallback cleanly
      }
    });
  }

  private removePeer(id: string): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    if (this.ridingDriverId === id) {
      this.ridingDriverId = null;
      this.ridingSeatIndex = 0;
      this.showToast('غادر السائق الغرفة — نزلت من المركبة بأمان', 3.4);
    }
    if (peer.mixer) {
      peer.mixer.stopAllAction();
      if (peer.glbModelRoot) {
        peer.mixer.uncacheRoot(peer.glbModelRoot);
      }
      peer.mixer = null;
    }
    this.scene.remove(peer.playerRoot);
    this.scene.remove(peer.nameSprite);
    peer.nameTex.dispose();
    (peer.nameSprite.material as THREE.SpriteMaterial).dispose();
    this.scene.remove(peer.vehicleRig.root);
    peer.vehicleRig.dispose();
    this.peers.delete(id);
    this.onStateChanged?.();
  }

  private handleRemoteState(snapshot: MultiplayerPlayerState): void {
    if (!snapshot.id || snapshot.id === this.localPlayerId) return;
    let peer = this.peers.get(snapshot.id);
    if (!peer) {
      if (this.peers.size >= MAX_ROOM_PLAYERS - 1) return;
      peer = this.createPeer(snapshot);
    }

    const isFirstSnapshot = peer.latest === null;
    const prevSnapshot = peer.latest;
    const prevSnapshotMs = peer.lastSnapshotMs;
    const nowMs = performance.now();
    peer.latest = snapshot;
    peer.lastSnapshotMs = nowMs;
    peer.name = snapshot.name || peer.name;
    peer.isHost = snapshot.id === this.roomHostId;
    if (isValidCharacterId(snapshot.characterId) && peer.loadedCharacterId !== snapshot.characterId) {
      this.loadPeerCharacterModel(peer, snapshot.characterId);
    }

    const pos = Array.isArray(snapshot.pos) ? snapshot.pos : [0, 1, 0];
    const rot = Array.isArray(snapshot.rot) ? snapshot.rot : [0, 0, 0];
    const vel = Array.isArray(snapshot.vel) ? snapshot.vel : [0, 0, 0];
    const vPos = Array.isArray(snapshot.vehiclePos) ? snapshot.vehiclePos : pos;
    const vRot = Array.isArray(snapshot.vehicleRot) ? snapshot.vehicleRot : rot;
    peer.vehicleVel.set(vel[0] || 0, vel[1] || 0, vel[2] || 0);

    // Estimate on-foot velocity from consecutive snapshots for smooth walking glide
    if (prevSnapshot && snapshot.mode === 'foot' && prevSnapshot.mode === 'foot') {
      const dtSnap = clamp((nowMs - prevSnapshotMs) / 1000, 0.05, 1.0);
      const prevP = Array.isArray(prevSnapshot.pos) ? prevSnapshot.pos : pos;
      peer.playerVel.set(
        clamp(((pos[0] || 0) - (prevP[0] || 0)) / dtSnap, -8, 8),
        0,
        clamp(((pos[2] || 0) - (prevP[2] || 0)) / dtSnap, -8, 8),
      );
    } else {
      peer.playerVel.set(0, 0, 0);
    }

    if (isFirstSnapshot) {
      peer.playerPos.set(pos[0] || 0, pos[1] || 1, pos[2] || 0);
      peer.playerYaw = rot[1] || 0;
      peer.vehiclePos.set(vPos[0] || 0, vPos[1] || 1, vPos[2] || 0);
      peer.vehicleRot.set(vRot[0] || 0, vRot[1] || 0, vRot[2] || 0, 'YXZ');
      peer.vehicleQuat.setFromEuler(peer.vehicleRot);
    }

    // Mount or update remote vehicle GLB & saved exterior/interior/rim/plate customization
    const cust = snapshot.customization;
    const plate = sanitizeSaudiPlate(cust?.plate);
    const vehicleId = snapshot.vehicleId || 'range_rover';
    const vehicleKey = `${vehicleId}|${cust?.paintId}|${cust?.interiorId}|${cust?.rimId}|${plate.letters}|${plate.numbers}|${plate.showKsaStrip}`;
    if (peer.mountedVehicleKey !== vehicleKey) {
      const prevVehicleId = peer.mountedVehicleKey.split('|')[0];
      peer.mountedVehicleKey = vehicleKey;
      const spec = getVehicleSpec(vehicleId);
      const paintHex = getPaintSwatch(cust?.paintId).hex;
      const interiorHex = getInteriorSwatch(cust?.interiorId).hex;
      const rim = getRimSwatch(cust?.rimId);
      if (prevVehicleId !== vehicleId) {
        peer.vehicleRig.setVehicle(spec, {
          paintHex,
          interiorHex,
          rim,
          plate,
        });
      } else {
        peer.vehicleRig.setPaintColor(paintHex);
        peer.vehicleRig.setInteriorColor(interiorHex);
        peer.vehicleRig.setRimColor(rim);
        peer.vehicleRig.setLicensePlate(plate);
      }
    }
  }

  private findFirstOpenSeat(driverId: string): number | null {
    const taken = new Set<number>([0]);
    for (const peer of this.peers.values()) {
      if (peer.latest?.mode === 'passenger' && peer.latest.ridingWithId === driverId) {
        taken.add(peer.latest.seatIndex);
      }
    }
    for (let s = 1; s < MAX_ROOM_PLAYERS; s++) {
      if (!taken.has(s)) return s;
    }
    return null;
  }

  /**
   * Attempts to board a nearby driven remote vehicle as a passenger (seat 1..3),
   * or exits safely beside the driver's vehicle if currently riding as a passenger.
   */
  public togglePassengerRide(
    onFoot: OnFootState,
  ): { action: 'boarded' | 'exited' | 'none'; exitPos?: { x: number; y: number; z: number; yaw: number } } {
    if (this.ridingDriverId !== null) {
      const driver = this.peers.get(this.ridingDriverId);
      let exitX = onFoot.x;
      let exitZ = onFoot.z;
      let exitYaw = onFoot.heading;
      if (driver) {
        const rightX = Math.cos(driver.vehicleRot.y);
        const rightZ = -Math.sin(driver.vehicleRot.y);
        const sideSign = this.ridingSeatIndex % 2 === 1 ? 1 : -1;
        exitX = driver.vehiclePos.x + rightX * sideSign * 2.4;
        exitZ = driver.vehiclePos.z + rightZ * sideSign * 2.4;
        exitYaw = driver.vehicleRot.y;
      }
      this.ridingDriverId = null;
      this.ridingSeatIndex = 0;
      this.lastSentSig = ''; // Force immediate Firestore state write
      this.showToast('نزلت من مركبة الفريق', 2.4);
      this.onStateChanged?.();
      return {
        action: 'exited',
        exitPos: {
          x: exitX,
          y: sampleDriveableHeight(exitX, exitZ),
          z: exitZ,
          yaw: exitYaw,
        },
      };
    }

    if (!onFoot.active || !this.nearbyRideOffer) {
      return { action: 'none' };
    }

    const offer = this.nearbyRideOffer;
    const seat = this.findFirstOpenSeat(offer.driverId);
    if (seat === null) {
      this.showToast('لا توجد مقاعد فارغة في هذه المركبة', 3.0);
      return { action: 'none' };
    }

    this.ridingDriverId = offer.driverId;
    this.ridingSeatIndex = seat;
    this.lastSentSig = ''; // Force immediate Firestore state write
    this.showToast(`ركبت مع ${offer.driverName} — اضغط V للنزول بأي وقت`, 3.2);
    this.onStateChanged?.();
    return { action: 'boarded' };
  }

  /** Returns the current driver's world vehicle & interior cabin seat transform when local player rides as passenger */
  public getRidingVehiclePose(): {
    vehiclePos: THREE.Vector3;
    vehicleQuat: THREE.Quaternion;
    vehicleYaw: number;
    seatPos: THREE.Vector3;
    seatScale: number;
  } | null {
    if (!this.ridingDriverId) return null;
    const driver = this.peers.get(this.ridingDriverId);
    if (!driver || driver.latest?.mode !== 'driver') return null;

    const seatIdx = clamp(this.ridingSeatIndex, 1, 3);
    const seatInfo = driver.vehicleRig.getSeatWorldTransform(seatIdx, this.tmpSeatWorld, this.tmpSeatQuat);

    return {
      vehiclePos: driver.vehiclePos,
      vehicleQuat: this.tmpSeatQuat,
      vehicleYaw: driver.vehicleRot.y,
      seatPos: this.tmpSeatWorld,
      seatScale: seatInfo.scale,
    };
  }

  /** Circle collision bounds for remote driven vehicles (excluding any vehicle local player rides in) */
  public getRemoteVehicleObstacles(): RockObstacle[] {
    const out: RockObstacle[] = [];
    for (const peer of this.peers.values()) {
      if (!peer.latest || peer.latest.mode === 'passenger') continue;
      if (peer.id === this.ridingDriverId) continue;
      out.push({
        x: peer.vehiclePos.x,
        z: peer.vehiclePos.z,
        radius: 1.9,
      });
    }
    return out;
  }

  public update(
    dt: number,
    vehicleState: VehicleState,
    onFoot: OnFootState,
    isScoped: boolean,
  ): MultiplayerHudState {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    this.toastTimer = Math.max(0, this.toastTimer - safeDt);
    if (this.toastTimer <= 0) this.toastMessage = null;

    // 1. Detect local cash changes & sync Shared Room Wallet atomically via Firestore transaction
    if (this.connected && this.sharedWalletSar !== null) {
      const cashDelta = this.progress.cashSar - this.lastObservedCashSar;
      if (cashDelta !== 0) {
        this.sharedWalletSar = Math.max(0, this.sharedWalletSar + cashDelta);
        this.progress.cashSar = this.sharedWalletSar;
        this.lastObservedCashSar = this.sharedWalletSar;
        savePlayerProgress(this.progress);
        this.applySharedWalletDelta(cashDelta);
      }
    } else {
      this.lastObservedCashSar = this.progress.cashSar;
    }

    // 2. If riding as passenger, verify driver is still driving in the room
    if (this.ridingDriverId) {
      const driver = this.peers.get(this.ridingDriverId);
      if (!driver || driver.latest?.mode !== 'driver') {
        this.ridingDriverId = null;
        this.ridingSeatIndex = 0;
        this.showToast('توقف السائق — نزلت من المركبة', 3.0);
      }
    }

    // 3. Smooth 60 FPS frame-by-frame interpolation (Pass A: drivers & on-foot; Pass B: passengers locked to host matrix)
    const nowMs = performance.now();
    const vehiclePosAlpha = 1 - Math.exp(-12.5 * safeDt);
    const vehicleRotAlpha = 1 - Math.exp(-13.0 * safeDt);
    const footPosAlpha = 1 - Math.exp(-14.0 * safeDt);
    let bestOffer: NearbyRideOffer | null = null;
    const passengerPeers: RemotePeerRuntime[] = [];
    const activeRemoteHorseIds = new Set<string>();

    for (const peer of this.peers.values()) {
      const snap = peer.latest;
      if (!snap) {
        peer.playerRoot.visible = false;
        peer.avatarGroup.visible = false;
        peer.nameSprite.visible = false;
        peer.vehicleRig.root.visible = false;
        continue;
      }

      if (snap.mode === 'passenger' && snap.ridingWithId) {
        passengerPeers.push(peer);
        continue;
      }

      const vPos = Array.isArray(snap.vehiclePos) ? snap.vehiclePos : snap.pos;
      const vRot = Array.isArray(snap.vehicleRot) ? snap.vehicleRot : snap.rot;
      const extrapT = clamp((nowMs - peer.lastSnapshotMs) / 1000, 0, 0.28);

      const prevVx = peer.vehiclePos.x;
      const prevVz = peer.vehiclePos.z;
      const targetVx = (vPos?.[0] ?? 0) + clamp(peer.vehicleVel.x * extrapT, -4.5, 4.5);
      const targetVz = (vPos?.[2] ?? 0) + clamp(peer.vehicleVel.z * extrapT, -4.5, 4.5);
      const sampledGroundY = sampleDriveableHeight(targetVx, targetVz);
      const rawVy = vPos?.[1] ?? sampledGroundY + 0.9;
      const targetVy = Math.max(rawVy, sampledGroundY + 0.68);

      peer.vehiclePos.x += (targetVx - peer.vehiclePos.x) * vehiclePosAlpha;
      peer.vehiclePos.y += (targetVy - peer.vehiclePos.y) * vehiclePosAlpha;
      peer.vehiclePos.z += (targetVz - peer.vehiclePos.z) * vehiclePosAlpha;

      // Smooth quaternion slerp eliminates rotation jitter/snapping
      this.tmpTargetEuler.set(vRot?.[0] ?? 0, vRot?.[1] ?? 0, vRot?.[2] ?? 0, 'YXZ');
      this.tmpTargetQuat.setFromEuler(this.tmpTargetEuler);
      peer.vehicleQuat.slerp(this.tmpTargetQuat, vehicleRotAlpha);
      peer.vehicleRot.setFromQuaternion(peer.vehicleQuat, 'YXZ');
      peer.vehicleSteer += ((snap.steer ?? 0) - peer.vehicleSteer) * vehicleRotAlpha;

      const movedDist = Math.hypot(peer.vehiclePos.x - prevVx, peer.vehiclePos.z - prevVz);
      peer.wheelSpin += movedDist / 0.44;

      peer.vehicleRig.root.visible = true;
      if (snap.accessories) {
        peer.vehicleRig.setAccessoryState(snap.accessories);
      }
      peer.vehicleRig.update(
        makeSyntheticVehicleState(peer.vehiclePos, peer.vehicleRot, peer.vehicleSteer, peer.wheelSpin),
        safeDt,
      );

      if (snap.mode === 'foot') {
        const pPos = Array.isArray(snap.pos) ? snap.pos : vPos;
        const pRot = Array.isArray(snap.rot) ? snap.rot : vRot;
        const prevPx = peer.playerPos.x;
        const prevPz = peer.playerPos.z;
        const targetPx = (pPos?.[0] ?? 0) + clamp(peer.playerVel.x * extrapT * 0.65, -1.2, 1.2);
        const targetPz = (pPos?.[2] ?? 0) + clamp(peer.playerVel.z * extrapT * 0.65, -1.2, 1.2);
        const targetPy = sampleDriveableHeight(targetPx, targetPz);

        peer.playerPos.x += (targetPx - peer.playerPos.x) * footPosAlpha;
        peer.playerPos.y += (targetPy - peer.playerPos.y) * footPosAlpha;
        peer.playerPos.z += (targetPz - peer.playerPos.z) * footPosAlpha;

        const targetPYaw = pRot?.[1] ?? 0;
        const pYawDiff = Math.atan2(
          Math.sin(targetPYaw - peer.playerYaw),
          Math.cos(targetPYaw - peer.playerYaw),
        );
        peer.playerYaw += pYawDiff * footPosAlpha;

        const footSpeed =
          safeDt > 1e-4 ? Math.hypot(peer.playerPos.x - prevPx, peer.playerPos.z - prevPz) / safeDt : 0;
        const speedRatio = clamp(footSpeed / 4.6, 0, 1);
        if (speedRatio > 0.08) {
          peer.walkPhase += safeDt * (7.2 + speedRatio * 3.8);
        } else {
          peer.walkPhase *= Math.exp(-8 * safeDt);
        }

        if (peer.mixer && peer.mixerSuspended) {
          if (peer.rigBones) resetHumanoidRigBones(peer.rigBones);
          peer.mixerSuspended = false;
          if (peer.idleAction) {
            peer.idleAction.reset().setEffectiveWeight(1).play();
          }
          if (peer.walkAction && peer.walkAction !== peer.idleAction) {
            peer.walkAction.reset().setEffectiveWeight(0).play();
          }
        }
        configureHumanoidBodyForSeat(peer.avatarGroup, peer.rigBones, false, 1);
        const peerBlend = 1 - Math.exp(-8.5 * safeDt);
        if (peer.mixer && peer.hasLocomotionClips) {
          const targetWalk = speedRatio > 0.08 ? 1 : 0;
          peer.animWalkWeight += (targetWalk - peer.animWalkWeight) * peerBlend;
          peer.animIdleWeight += (1 - targetWalk - peer.animIdleWeight) * peerBlend;
          peer.idleAction?.setEffectiveWeight(peer.animIdleWeight);
          if (peer.walkAction) {
            peer.walkAction.setEffectiveWeight(peer.animWalkWeight);
            peer.walkAction.timeScale = clamp(0.75 + speedRatio * 0.55, 0.65, 1.4);
          }
          peer.mixer.update(safeDt);
          peer.avatarGroup.position.y = 0;
        } else if (peer.mixer && peer.idleAction) {
          peer.animIdleWeight += (1 - peer.animIdleWeight) * peerBlend;
          peer.idleAction.setEffectiveWeight(peer.animIdleWeight);
          peer.mixer.update(safeDt);
          peer.avatarGroup.position.y =
            speedRatio > 0.08 ? Math.abs(Math.sin(peer.walkPhase)) * 0.05 * speedRatio : 0;
          peer.avatarGroup.rotation.z =
            speedRatio > 0.08 ? Math.sin(peer.walkPhase) * 0.03 * speedRatio : 0;
        } else {
          if (peer.glbAvatarWrap && peer.rigBones) {
            applyRelaxedStandingPose(peer.glbAvatarWrap, peer.rigBones, speedRatio, peer.walkPhase);
          }
          peer.avatarGroup.position.y = speedRatio > 0.08 ? Math.abs(Math.sin(peer.walkPhase)) * 0.045 : 0;
        }

        peer.playerRoot.visible = true;
        peer.avatarGroup.visible = true;
        peer.playerRoot.quaternion.identity();
        peer.playerRoot.position.copy(peer.playerPos);
        peer.playerRoot.rotation.set(0, peer.playerYaw, 0);

        peer.nameSprite.visible = true;
        peer.nameSprite.position.set(peer.playerPos.x, peer.playerPos.y + 2.22, peer.playerPos.z);
      } else if (snap.mode === 'horse' && snap.horseId && this.horseSystem) {
        // Remote player riding a shared desert horse: sync horse transform & seat rider in saddle
        activeRemoteHorseIds.add(snap.horseId);
        const hPos = Array.isArray(snap.horsePos) ? snap.horsePos : snap.pos;
        const hYaw = typeof snap.horseYaw === 'number' ? snap.horseYaw : snap.rot?.[1] ?? 0;
        const hSpeed = typeof snap.horseSpeed === 'number' ? snap.horseSpeed : 0;
        const synced = this.horseSystem.applyRemoteHorseRider(
          snap.horseId,
          peer.id,
          [hPos?.[0] ?? 0, hPos?.[1] ?? 0, hPos?.[2] ?? 0],
          hYaw,
          hSpeed,
          safeDt,
          snap.horseGait,
        );
        if (synced) {
          if (peer.mixer && !peer.mixerSuspended) {
            peer.mixer.stopAllAction();
            peer.mixerSuspended = true;
            if (peer.rigBones) resetHumanoidRigBones(peer.rigBones);
          }
          peer.playerRoot.visible = true;
          peer.playerRoot.scale.set(1, 1, 1);
          peer.avatarGroup.visible = true;
          if (peer.glbAvatarWrap) peer.glbAvatarWrap.visible = true;
          peer.playerRoot.position.copy(synced.saddlePos);
          peer.playerRoot.quaternion.copy(synced.saddleQuat);
          configureHumanoidBodyForSeat(peer.avatarGroup, peer.rigBones, true, 1.0);
          peer.playerRoot.updateMatrixWorld(true);
          if (peer.glbAvatarWrap && peer.rigBones) {
            applyHorseRiderPose(peer.glbAvatarWrap, peer.rigBones, 0, synced.pitch, synced.speedRatio);
            peer.playerRoot.updateMatrixWorld(true);
          }
          if (
            getHumanoidHandWorldPositions(
              peer.playerRoot,
              peer.rigBones,
              this.tmpRemoteHandLeft,
              this.tmpRemoteHandRight,
            )
          ) {
            this.horseSystem.updateRemoteHorseReins(
              snap.horseId,
              this.tmpRemoteHandLeft,
              this.tmpRemoteHandRight,
              0,
            );
          }
          peer.nameSprite.visible = true;
          peer.nameSprite.position.set(synced.saddlePos.x, synced.saddlePos.y + 1.42, synced.saddlePos.z);
        } else {
          peer.playerRoot.visible = false;
          peer.nameSprite.visible = false;
        }
      } else {
        // Remote driver visibly SEATED inside the cabin (seat 0 behind steering wheel, never on roof / never T-pose!)
        if (peer.mixer && !peer.mixerSuspended) {
          peer.mixer.stopAllAction();
          peer.mixerSuspended = true;
          if (peer.rigBones) resetHumanoidRigBones(peer.rigBones);
        }
        const seatInfo = peer.vehicleRig.getSeatWorldTransform(0, this.tmpSeatWorld, this.tmpSeatQuat);
        peer.playerRoot.visible = true;
        peer.avatarGroup.visible = true;
        peer.playerRoot.position.copy(this.tmpSeatWorld);
        peer.playerRoot.quaternion.copy(this.tmpSeatQuat);
        configureHumanoidBodyForSeat(peer.avatarGroup, peer.rigBones, true, seatInfo.scale);
        if (peer.glbAvatarWrap && peer.rigBones) {
          applySeatedHumanoidPose(peer.glbAvatarWrap, peer.rigBones, true, peer.vehicleSteer);
        }

        const roofWorldY = peer.vehiclePos.y + peer.vehicleRig.getRoofTopLocalY();
        peer.nameSprite.visible = true;
        peer.nameSprite.position.set(peer.vehiclePos.x, roofWorldY + 0.76, peer.vehiclePos.z);

        if (onFoot.active && !this.ridingDriverId) {
          const dist = Math.hypot(onFoot.x - peer.vehiclePos.x, onFoot.z - peer.vehiclePos.z);
          if (dist <= RIDE_PROMPT_RANGE_M) {
            const openSeat = this.findFirstOpenSeat(peer.id);
            if (openSeat !== null && (!bestOffer || dist < bestOffer.distanceM)) {
              bestOffer = {
                driverId: peer.id,
                driverName: peer.name,
                vehicleNameAr: getVehicleSpec(snap.vehicleId).nameAr,
                seatIndex: openSeat,
                distanceM: dist,
              };
            }
          }
        }
      }
    }

    // Pass B: Remote passengers locked directly to their host driver's freshly interpolated vehicle matrix
    for (const peer of passengerPeers) {
      const snap = peer.latest;
      if (!snap || !snap.ridingWithId) continue;

      peer.vehicleRig.root.visible = false;
      const seatIdx = clamp(snap.seatIndex || 1, 1, 3);
      const isRidingWithLocal = snap.ridingWithId === this.localPlayerId;
      const hostPeer = isRidingWithLocal ? null : this.peers.get(snap.ridingWithId) ?? null;
      const hostRig = isRidingWithLocal ? this.localVehicleRig : hostPeer?.vehicleRig ?? null;

      if (hostRig) {
        if (peer.mixer && !peer.mixerSuspended) {
          peer.mixer.stopAllAction();
          peer.mixerSuspended = true;
          if (peer.rigBones) resetHumanoidRigBones(peer.rigBones);
        }
        const seatInfo = hostRig.getSeatWorldTransform(seatIdx, this.tmpSeatWorld, this.tmpSeatQuat);
        peer.playerRoot.visible = true;
        peer.avatarGroup.visible = true;
        peer.playerRoot.position.copy(this.tmpSeatWorld);
        peer.playerRoot.quaternion.copy(this.tmpSeatQuat);
        configureHumanoidBodyForSeat(peer.avatarGroup, peer.rigBones, true, seatInfo.scale);
        if (peer.glbAvatarWrap && peer.rigBones) {
          applySeatedHumanoidPose(peer.glbAvatarWrap, peer.rigBones, false, 0);
        }

        const hostCenterX = isRidingWithLocal ? vehicleState.position.x : hostPeer!.vehiclePos.x;
        const hostCenterY = isRidingWithLocal ? vehicleState.position.y : hostPeer!.vehiclePos.y;
        const hostCenterZ = isRidingWithLocal ? vehicleState.position.z : hostPeer!.vehiclePos.z;
        const roofWorldY = hostCenterY + hostRig.getRoofTopLocalY();

        // Cleanly stacked multi-occupant nameplates above roof (0.56m step prevents any badge overlap)
        peer.nameSprite.visible = true;
        peer.nameSprite.position.set(hostCenterX, roofWorldY + 0.76 + seatIdx * 0.56, hostCenterZ);
      } else {
        peer.playerRoot.visible = false;
        peer.avatarGroup.visible = false;
        peer.nameSprite.visible = false;
      }
    }
    this.horseSystem?.syncActiveRemoteHorseIds(activeRemoteHorseIds);
    this.nearbyRideOffer = bestOffer;

    // 4. Responsive Firestore state writes (~9 Hz moving, immediate on stop/direction/mode change, 3.5s idle heartbeat)
    const horseSync = this.horseSystem?.getMountedSyncSnapshot() ?? null;
    const localMode: PlayerMode = this.ridingDriverId
      ? 'passenger'
      : horseSync
        ? 'horse'
        : onFoot.active
          ? 'foot'
          : 'driver';

    // Safety release if an earlier Firestore write stalled > 1.2s on flaky mobile network
    if (this.writeInFlight && nowMs - this.writeStartedMs > 1200) {
      this.writeInFlight = false;
    }

    if (this.connected && this.localPlayerDocRef && !this.writeInFlight) {
      this.writeAccum += safeDt;
      this.timeSinceLastWrite += safeDt;

      const vid = this.progress.activeVehicleId;
      const paintId = getVehiclePaintId(this.progress, vid);
      const interiorId = getVehicleInteriorId(this.progress, vid);
      const rimId = getVehicleRimId(this.progress, vid);
      const plate = getVehiclePlateConfig(this.progress, vid);
      const ridePose = this.getRidingVehiclePose();

      const curX = horseSync
        ? horseSync.x
        : ridePose
          ? ridePose.seatPos.x
          : onFoot.active
            ? onFoot.x
            : vehicleState.position.x;
      const curY = horseSync
        ? horseSync.y
        : ridePose
          ? ridePose.seatPos.y
          : onFoot.active
            ? onFoot.y
            : vehicleState.position.y;
      const curZ = horseSync
        ? horseSync.z
        : ridePose
          ? ridePose.seatPos.z
          : onFoot.active
            ? onFoot.z
            : vehicleState.position.z;
      const curYaw = horseSync
        ? horseSync.yaw
        : ridePose
          ? ridePose.vehicleYaw
          : onFoot.active
            ? onFoot.heading
            : vehicleState.heading;
      const curSteer = vehicleState.steerAngle;
      const isMovingNow =
        (horseSync ? Math.abs(horseSync.speedMs) > 0.25 : false) ||
        Math.hypot(vehicleState.velocity.x, vehicleState.velocity.z) > 0.25 ||
        Math.hypot(curX - this.lastSentPos.x, curZ - this.lastSentPos.z) > 0.04;

      const acc = this.localVehicleRig?.getAccessoryState();
      const accSig = acc
        ? `${acc.headlights}|${acc.blinker}|${acc.hoodOpen ? 1 : 0}${acc.trunkOpen ? 1 : 0}${acc.doorFLOpen ? 1 : 0}${acc.doorFROpen ? 1 : 0}`
        : '';
      const sig = `${localMode}|${this.localCharacterId}|${vid}|${this.ridingDriverId ?? ''}|${this.ridingSeatIndex}|${horseSync?.horseId ?? ''}|${horseSync?.gait ?? ''}|${isScoped ? 1 : 0}|${paintId}|${interiorId}|${rimId}|${plate.letters}|${plate.numbers}|${accSig}`;
      const movedEnough =
        Math.hypot(curX - this.lastSentPos.x, curY - this.lastSentPos.y, curZ - this.lastSentPos.z) > 0.035 ||
        Math.abs(Math.atan2(Math.sin(curYaw - this.lastSentYaw), Math.cos(curYaw - this.lastSentYaw))) > 0.025 ||
        Math.abs(curSteer - this.lastSentSteer) > 0.1;
      const discreteChanged =
        sig !== this.lastSentSig || (this.lastSentMoving && !isMovingNow);

      const shouldWrite =
        discreteChanged ||
        ((movedEnough || isMovingNow) && this.writeAccum >= ACTIVE_WRITE_INTERVAL_S) ||
        this.timeSinceLastWrite >= IDLE_HEARTBEAT_INTERVAL_S;

      if (shouldWrite) {
        this.writeAccum = 0;
        this.timeSinceLastWrite = 0;
        this.lastSentSig = sig;
        this.lastSentPos.set(curX, curY, curZ);
        this.lastSentYaw = curYaw;
        this.lastSentSteer = curSteer;
        this.lastSentMoving = isMovingNow;
        this.writeInFlight = true;
        this.writeStartedMs = nowMs;

        const payload: MultiplayerPlayerState = {
          id: this.localPlayerId,
          name: this.localPlayerName,
          joinedAt: this.localJoinedAt,
          mode: localMode,
          characterId: this.localCharacterId,
          vehicleId: vid,
          seatIndex: this.ridingDriverId ? this.ridingSeatIndex : 0,
          ridingWithId: this.ridingDriverId,
          pos: [round3(curX), round3(curY), round3(curZ)],
          rot: ridePose
            ? [0, round3(ridePose.vehicleYaw), 0]
            : onFoot.active
              ? [0, round3(onFoot.heading), 0]
              : [round3(vehicleState.pitch), round3(vehicleState.heading), round3(vehicleState.roll)],
          vel: [
            round3(vehicleState.velocity.x),
            round3(vehicleState.velocity.y),
            round3(vehicleState.velocity.z),
          ],
          steer: round3(curSteer),
          isScoped,
          customization: {
            paintId,
            interiorId,
            rimId,
            plate,
          },
          ...(acc ? { accessories: acc } : {}),
          vehiclePos: [
            round3(vehicleState.position.x),
            round3(vehicleState.position.y),
            round3(vehicleState.position.z),
          ],
          vehicleRot: [
            round3(vehicleState.pitch),
            round3(vehicleState.heading),
            round3(vehicleState.roll),
          ],
          horseId: horseSync?.horseId ?? null,
          horsePos: horseSync ? [round3(horseSync.x), round3(horseSync.y), round3(horseSync.z)] : undefined,
          horseYaw: horseSync ? round3(horseSync.yaw) : undefined,
          horseSpeed: horseSync ? round3(horseSync.speedMs) : undefined,
          horseGait: horseSync ? horseSync.gait : undefined,
          lastSeen: Date.now(),
        };

        void setDoc(this.localPlayerDocRef, payload, { merge: true })
          .catch(() => {
            // Ignore transient write errors; next tick retries cleanly
          })
          .finally(() => {
            this.writeInFlight = false;
          });
      }
    }

    // 5. Build HUD snapshot
    const players: RoomMemberInfo[] = this.connected
      ? [
          {
            id: this.localPlayerId,
            name: this.localPlayerName,
            isHost: this.isHost,
            isLocal: true,
            mode: localMode,
            vehicleId: this.progress.activeVehicleId,
            seatIndex: this.ridingDriverId ? this.ridingSeatIndex : 0,
          },
          ...Array.from(this.peers.values()).map((p) => ({
            id: p.id,
            name: p.name,
            isHost: p.isHost,
            isLocal: false,
            mode: p.latest?.mode ?? ('driver' as PlayerMode),
            vehicleId: p.latest?.vehicleId ?? ('range_rover' as VehicleId),
            seatIndex: p.latest?.seatIndex ?? 0,
          })),
        ]
      : [];

    const ridingDriverName = this.ridingDriverId
      ? this.peers.get(this.ridingDriverId)?.name ?? null
      : null;

    return {
      backendConfigured: this.backendConfigured,
      connected: this.connected,
      connecting: this.connecting,
      roomCode: this.roomCode,
      isHost: this.isHost,
      players,
      localMode,
      ridingDriverId: this.ridingDriverId,
      ridingDriverName,
      ridingSeatIndex: this.ridingSeatIndex,
      nearbyRideOffer: this.nearbyRideOffer,
      sharedWalletSar: this.sharedWalletSar,
      toastMessage: this.toastMessage,
    };
  }

  public dispose(): void {
    this.isDisposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.handleUnloadCleanup);
      window.removeEventListener('pagehide', this.handleUnloadCleanup);
    }
    void this.leaveRoom(false);
  }
}
