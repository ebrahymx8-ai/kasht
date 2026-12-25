import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadCachedGltf } from '../lib/glbCache.ts';
import {
  getVehicleInteriorId,
  getVehiclePaintId,
  getVehiclePlateConfig,
  getVehicleRimId,
  savePlayerProgress,
  type PlayerProgress,
  type WeaponId,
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
import type { OnFootState } from '../scene/playerOnFoot.ts';

export const MAX_ROOM_PLAYERS = 4;
const BROADCAST_INTERVAL_S = 1 / 18; // ~18 Hz throttled state broadcast
const RIDE_PROMPT_RANGE_M = 5.6;
const PLAYER_MODEL_URL = '/models/player.glb';
const NAME_STORAGE_KEY = 'desert-offroad-web:player-name:v1';

export type PlayerMode = 'foot' | 'driver' | 'passenger';

export interface RemoteCustomization {
  paintId: PaintColorId;
  interiorId: InteriorColorId;
  rimId: RimColorId;
  plate: SaudiPlateConfig;
}

export interface MultiplayerPlayerState {
  id: string;
  name: string;
  mode: PlayerMode;
  vehicleId: VehicleId;
  /** 0 = driver, 1..3 = passenger seats */
  seatIndex: number;
  ridingWithId: string | null;
  pos: [number, number, number];
  rot: [number, number, number]; // [pitch, yaw, roll]
  vel: [number, number, number];
  steer: number;
  weaponId: WeaponId;
  isScoped: boolean;
  customization: RemoteCustomization;
  vehiclePos: [number, number, number];
  vehicleRot: [number, number, number];
  ts: number;
}

export interface RoomMemberInfo {
  id: string;
  name: string;
  isHost: boolean;
  isLocal: boolean;
  mode: PlayerMode;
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
  supabaseConfigured: boolean;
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

interface PresencePayload {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  mode: PlayerMode;
  vehicleId: VehicleId;
  seatIndex: number;
}

interface WalletEventPayload {
  type: 'wallet_sync' | 'wallet_delta';
  balanceSar: number;
  delta?: number;
  actorId: string;
  actorName: string;
}

interface RemotePeerRuntime {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  latest: MultiplayerPlayerState | null;
  // Smoothed visual transforms
  playerPos: THREE.Vector3;
  playerYaw: number;
  vehiclePos: THREE.Vector3;
  vehicleRot: THREE.Euler;
  vehicleSteer: number;
  wheelSpin: number;
  // 3D visuals
  playerRoot: THREE.Group;
  nameSprite: THREE.Sprite;
  nameTex: THREE.CanvasTexture;
  vehicleRig: OffroadRigVisual;
  mountedVehicleKey: string;
  playerGlbLoaded: boolean;
}

/** Local seat offsets inside vehicle space (-Z forward, +X right, left-hand drive) */
const SEAT_LOCAL_OFFSETS: readonly [number, number, number][] = [
  [-0.42, 0.34, -0.12], // 0: Driver
  [0.42, 0.34, -0.12], // 1: Front Passenger
  [-0.42, 0.36, 0.62], // 2: Rear Left Passenger
  [0.42, 0.36, 0.62], // 3: Rear Right Passenger
];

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
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 10), headMat);
  head.position.y = 1.48;
  head.castShadow = true;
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
    collisionImpact: 0,
  };
}

/**
 * Online Co-op Multiplayer manager for "كاشت" (Max 4 players per room):
 * - Uses Supabase Realtime Presence + Broadcast when VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY are set
 * - Clean offline/solo fallback so single-player always runs immediately without errors
 * - Supports riding together (1 driver + up to 3 passengers) OR driving separate vehicles
 * - Synchronizes a shared room wallet across rescues, "بيع الصيد" sales, and purchases
 */
export class MultiplayerManager {
  private readonly scene: THREE.Scene;
  private readonly progress: PlayerProgress;
  private readonly supabase: SupabaseClient | null;
  private readonly supabaseConfigured: boolean;

  private readonly localPlayerId: string;
  private localPlayerName: string;
  private localJoinedAt = Date.now();

  private channel: RealtimeChannel | null = null;
  private roomCode: string | null = null;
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

  private readonly peers = new Map<string, RemotePeerRuntime>();
  private broadcastAccum = 0;
  private toastMessage: string | null = null;
  private toastTimer = 0;
  private onStateChanged: (() => void) | null = null;

  private readonly tmpSeatWorld = new THREE.Vector3();
  private readonly tmpSeatQuat = new THREE.Quaternion();
  private readonly tmpSeatEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(scene: THREE.Scene, progress: PlayerProgress) {
    this.scene = scene;
    this.progress = progress;
    this.lastObservedCashSar = progress.cashSar;
    this.localPlayerName = loadSavedPlayerName();
    this.localPlayerId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `p_${Math.random().toString(36).slice(2, 10)}`;

    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
    const url = env.VITE_SUPABASE_URL?.trim();
    const anonKey = env.VITE_SUPABASE_ANON_KEY?.trim();
    this.supabaseConfigured = Boolean(url && anonKey);

    if (this.supabaseConfigured && url && anonKey) {
      this.supabase = createClient(url, anonKey, {
        realtime: { params: { eventsPerSecond: 20 } },
      });
    } else {
      this.supabase = null;
    }
  }

  public setStateChangeListener(cb: () => void): void {
    this.onStateChanged = cb;
  }

  public isSupabaseConfigured(): boolean {
    return this.supabaseConfigured;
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

    if (!this.supabase || !this.supabaseConfigured) {
      const msg =
        'الأونلاين غير مُعد حالياً (أضف VITE_SUPABASE_URL و VITE_SUPABASE_ANON_KEY للاتصال — تستمر اللعبة فردياً بشكل طبيعي)';
      this.showToast(msg, 4.5);
      return { ok: false, errorAr: msg };
    }

    await this.leaveRoom(false);

    this.connecting = true;
    this.roomCode = code;
    this.isHost = asHost;
    this.localJoinedAt = Date.now();
    this.sharedWalletSar = this.progress.cashSar;
    this.lastObservedCashSar = this.progress.cashSar;
    this.onStateChanged?.();

    const channelName = `kasht:room:${code}`;
    const channel = this.supabase.channel(channelName, {
      config: {
        presence: { key: this.localPlayerId },
        broadcast: { self: false },
      },
    });
    this.channel = channel;

    return new Promise<{ ok: boolean; errorAr?: string }>((resolve) => {
      let settled = false;
      const finish = (result: { ok: boolean; errorAr?: string }): void => {
        if (settled) return;
        settled = true;
        this.connecting = false;
        this.onStateChanged?.();
        resolve(result);
      };

      channel.on('presence', { event: 'sync' }, () => {
        this.handlePresenceSync();
      });

      channel.on('presence', { event: 'join' }, ({ key }) => {
        if (key && key !== this.localPlayerId && this.isHost && this.sharedWalletSar !== null) {
          this.sendWalletEvent({
            type: 'wallet_sync',
            balanceSar: this.sharedWalletSar,
            actorId: this.localPlayerId,
            actorName: this.localPlayerName,
          });
        }
      });

      channel.on('presence', { event: 'leave' }, ({ key }) => {
        if (key && key !== this.localPlayerId) {
          this.removePeer(key);
        }
      });

      channel.on('broadcast', { event: 'player_state' }, ({ payload }) => {
        if (!payload || typeof payload !== 'object') return;
        this.handleRemoteState(payload as MultiplayerPlayerState);
      });

      channel.on('broadcast', { event: 'wallet_event' }, ({ payload }) => {
        if (!payload || typeof payload !== 'object') return;
        this.handleWalletEvent(payload as WalletEventPayload);
      });

      channel.subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          // Enforce hard 4-player cap BEFORE tracking presence
          const stateMap = channel.presenceState<PresencePayload>();
          const existingOtherIds = Object.keys(stateMap).filter((k) => k !== this.localPlayerId);
          if (existingOtherIds.length >= MAX_ROOM_PLAYERS) {
            const fullMsg = 'الغرفة ممتلئة (الحد الأقصى 4 لاعبين)';
            await this.leaveRoom(false);
            this.showToast(fullMsg, 4.5);
            finish({ ok: false, errorAr: fullMsg });
            return;
          }

          // If joining an existing room that already has a host, keep host flag false
          const anyExistingHost = existingOtherIds.some((k) =>
            (stateMap[k] ?? []).some((entry) => entry.isHost),
          );
          if (anyExistingHost) {
            this.isHost = false;
          } else if (existingOtherIds.length === 0) {
            this.isHost = true;
          }

          await channel.track({
            id: this.localPlayerId,
            name: this.localPlayerName,
            isHost: this.isHost,
            joinedAt: this.localJoinedAt,
            mode: 'driver',
            vehicleId: this.progress.activeVehicleId,
            seatIndex: 0,
          } satisfies PresencePayload);

          this.connected = true;
          this.showToast(
            this.isHost
              ? `تم إنشاء الغرفة ${code} (تم نسخ الكود)`
              : `تم الانضمام إلى الغرفة ${code}`,
            3.6,
          );
          finish({ ok: true });
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          const errMsg = 'تعذّر الاتصال بغرفة الأونلاين — تحقق من الإنترنت أو إعدادات Supabase';
          await this.leaveRoom(false);
          this.showToast(errMsg, 4.2);
          finish({ ok: false, errorAr: errMsg });
        }
      });
    });
  }

  public async leaveRoom(notify = true): Promise<void> {
    this.ridingDriverId = null;
    this.ridingSeatIndex = 0;
    this.nearbyRideOffer = null;
    this.connected = false;
    this.connecting = false;
    this.isHost = false;
    const prevCode = this.roomCode;
    this.roomCode = null;
    this.sharedWalletSar = null;

    for (const id of Array.from(this.peers.keys())) {
      this.removePeer(id);
    }

    if (this.channel && this.supabase) {
      const ch = this.channel;
      this.channel = null;
      try {
        await ch.untrack();
      } catch {
        // Ignore untrack error
      }
      try {
        await this.supabase.removeChannel(ch);
      } catch {
        // Ignore removeChannel error
      }
    }

    if (notify && prevCode) {
      this.showToast(`تم الخروج من الغرفة ${prevCode}`, 3.0);
    }
    this.onStateChanged?.();
  }

  private handlePresenceSync(): void {
    if (!this.channel) return;
    const stateMap = this.channel.presenceState<PresencePayload>();
    const allEntries: PresencePayload[] = [];
    for (const [key, list] of Object.entries(stateMap)) {
      if (Array.isArray(list) && list.length > 0) {
        allEntries.push({ ...list[0], id: list[0].id || key });
      }
    }

    // Hard 4-player cap tie-breaker for simultaneous joins: reject 5th+ newest joiner
    if (allEntries.length > MAX_ROOM_PLAYERS) {
      allEntries.sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
      const allowedIds = new Set(allEntries.slice(0, MAX_ROOM_PLAYERS).map((e) => e.id));
      if (!allowedIds.has(this.localPlayerId)) {
        void this.leaveRoom(false).then(() => {
          this.showToast('الغرفة ممتلئة (الحد الأقصى 4 لاعبين)', 4.5);
        });
        return;
      }
    }

    // Re-elect host if original host left
    if (allEntries.length > 0 && !allEntries.some((e) => e.isHost)) {
      allEntries.sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
      if (allEntries[0].id === this.localPlayerId && !this.isHost) {
        this.isHost = true;
        void this.channel.track({
          id: this.localPlayerId,
          name: this.localPlayerName,
          isHost: true,
          joinedAt: this.localJoinedAt,
          mode: this.ridingDriverId ? 'passenger' : 'driver',
          vehicleId: this.progress.activeVehicleId,
          seatIndex: this.ridingDriverId ? this.ridingSeatIndex : 0,
        } satisfies PresencePayload);
      }
    }

    const activePeerIds = new Set<string>();
    for (const entry of allEntries) {
      if (entry.id === this.localPlayerId) continue;
      activePeerIds.add(entry.id);
      const existing = this.peers.get(entry.id);
      if (existing) {
        existing.name = entry.name || existing.name;
        existing.isHost = Boolean(entry.isHost);
      } else {
        this.createPeer(entry);
      }
    }

    for (const id of Array.from(this.peers.keys())) {
      if (!activePeerIds.has(id)) {
        this.removePeer(id);
      }
    }

    this.onStateChanged?.();
  }

  private createPeer(entry: PresencePayload): RemotePeerRuntime {
    const playerRoot = new THREE.Group();
    playerRoot.name = `remote_player_${entry.id}`;
    const fallbackBody = buildRemotePlayerFallback();
    playerRoot.add(fallbackBody);

    const { sprite: nameSprite, texture: nameTex } = createNameTagSprite(
      entry.name || 'لاعب',
      Boolean(entry.isHost),
    );
    playerRoot.add(nameSprite);
    this.scene.add(playerRoot);

    const vehicleRig = createOffroadRig(DEFAULT_VEHICLE_CONFIG);
    vehicleRig.root.visible = false;
    this.scene.add(vehicleRig.root);

    const peer: RemotePeerRuntime = {
      id: entry.id,
      name: entry.name || 'لاعب',
      isHost: Boolean(entry.isHost),
      joinedAt: entry.joinedAt || Date.now(),
      latest: null,
      playerPos: new THREE.Vector3(0, 1, 0),
      playerYaw: 0,
      vehiclePos: new THREE.Vector3(0, 1, 0),
      vehicleRot: new THREE.Euler(0, 0, 0, 'YXZ'),
      vehicleSteer: 0,
      wheelSpin: 0,
      playerRoot,
      nameSprite,
      nameTex,
      vehicleRig,
      mountedVehicleKey: '',
      playerGlbLoaded: false,
    };
    this.peers.set(entry.id, peer);

    // Load /models/player.glb for remote player cleanly
    void loadCachedGltf(PLAYER_MODEL_URL).then((asset) => {
      if (this.isDisposed || !this.peers.has(entry.id) || !asset) return;
      try {
        const model = cloneSkinned(asset.scene) as THREE.Group;
        model.rotation.y = Math.PI;
        model.traverse((n) => {
          n.visible = true;
          if (n instanceof THREE.Mesh) {
            n.castShadow = true;
            n.receiveShadow = true;
            n.frustumCulled = false;
          }
        });
        const wrap = new THREE.Group();
        wrap.add(model);
        wrap.updateMatrixWorld(true);
        const b = new THREE.Box3().setFromObject(wrap);
        const s = b.getSize(new THREE.Vector3());
        const c = b.getCenter(new THREE.Vector3());
        if (s.y > 0.05) {
          const sc = 1.8 / s.y;
          wrap.scale.setScalar(sc);
          wrap.position.set(-c.x * sc, -b.min.y * sc, -c.z * sc);
        }
        fallbackBody.visible = false;
        playerRoot.add(wrap);
        peer.playerGlbLoaded = true;
      } catch {
        // Keep capsule fallback cleanly
      }
    });

    return peer;
  }

  private removePeer(id: string): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    if (this.ridingDriverId === id) {
      this.ridingDriverId = null;
      this.ridingSeatIndex = 0;
      this.showToast('غادر السائق الغرفة — نزلت من المركبة بأمان', 3.4);
    }
    this.scene.remove(peer.playerRoot);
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
      peer = this.createPeer({
        id: snapshot.id,
        name: snapshot.name || 'لاعب',
        isHost: false,
        joinedAt: Date.now(),
        mode: snapshot.mode,
        vehicleId: snapshot.vehicleId,
        seatIndex: snapshot.seatIndex,
      });
    }

    const isFirstSnapshot = peer.latest === null;
    peer.latest = snapshot;
    peer.name = snapshot.name || peer.name;

    if (isFirstSnapshot) {
      peer.playerPos.set(snapshot.pos[0], snapshot.pos[1], snapshot.pos[2]);
      peer.playerYaw = snapshot.rot[1];
      peer.vehiclePos.set(snapshot.vehiclePos[0], snapshot.vehiclePos[1], snapshot.vehiclePos[2]);
      peer.vehicleRot.set(snapshot.vehicleRot[0], snapshot.vehicleRot[1], snapshot.vehicleRot[2], 'YXZ');
    }

    // Mount or update remote vehicle GLB & saved exterior/interior/rim/plate customization
    const cust = snapshot.customization;
    const plate = sanitizeSaudiPlate(cust?.plate);
    const vehicleKey = `${snapshot.vehicleId}|${cust?.paintId}|${cust?.interiorId}|${cust?.rimId}|${plate.letters}|${plate.numbers}|${plate.showKsaStrip}`;
    if (peer.mountedVehicleKey !== vehicleKey) {
      const prevVehicleId = peer.mountedVehicleKey.split('|')[0];
      peer.mountedVehicleKey = vehicleKey;
      const spec = getVehicleSpec(snapshot.vehicleId);
      const paintHex = getPaintSwatch(cust?.paintId).hex;
      const interiorHex = getInteriorSwatch(cust?.interiorId).hex;
      const rim = getRimSwatch(cust?.rimId);
      if (prevVehicleId !== snapshot.vehicleId) {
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

  private sendWalletEvent(payload: WalletEventPayload): void {
    if (!this.channel || !this.connected) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'wallet_event',
      payload,
    });
  }

  private handleWalletEvent(ev: WalletEventPayload): void {
    if (!this.connected || ev.actorId === this.localPlayerId) return;
    if (!Number.isFinite(ev.balanceSar)) return;
    const nextBalance = Math.max(0, Math.round(ev.balanceSar));
    this.sharedWalletSar = nextBalance;
    this.progress.cashSar = nextBalance;
    this.lastObservedCashSar = nextBalance;
    savePlayerProgress(this.progress);

    if (ev.type === 'wallet_delta' && typeof ev.delta === 'number' && ev.delta > 0) {
      this.showToast(`+${ev.delta} ريال للمحفظة المشتركة (${ev.actorName})`, 3.2);
    }
    this.onStateChanged?.();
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
    this.showToast(`ركبت مع ${offer.driverName} — اضغط V للنزول بأي وقت`, 3.2);
    this.onStateChanged?.();
    return { action: 'boarded' };
  }

  /** Returns the current driver's world vehicle transform when local player is riding as passenger */
  public getRidingVehiclePose(): {
    vehiclePos: THREE.Vector3;
    vehicleYaw: number;
    seatPos: THREE.Vector3;
  } | null {
    if (!this.ridingDriverId) return null;
    const driver = this.peers.get(this.ridingDriverId);
    if (!driver || driver.latest?.mode !== 'driver') return null;

    const offset = SEAT_LOCAL_OFFSETS[clamp(this.ridingSeatIndex, 1, 3)];
    this.tmpSeatQuat.setFromEuler(driver.vehicleRot);
    this.tmpSeatWorld
      .set(offset[0], offset[1], offset[2])
      .applyQuaternion(this.tmpSeatQuat)
      .add(driver.vehiclePos);

    return {
      vehiclePos: driver.vehiclePos,
      vehicleYaw: driver.vehicleRot.y,
      seatPos: this.tmpSeatWorld,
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
    activeWeaponId: WeaponId,
    isScoped: boolean,
  ): MultiplayerHudState {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    this.toastTimer = Math.max(0, this.toastTimer - safeDt);
    if (this.toastTimer <= 0) this.toastMessage = null;

    // 1. Detect local cash changes & sync Shared Room Wallet across peers
    if (this.connected && this.sharedWalletSar !== null) {
      const cashDelta = this.progress.cashSar - this.lastObservedCashSar;
      if (cashDelta !== 0) {
        this.sharedWalletSar = Math.max(0, this.sharedWalletSar + cashDelta);
        this.progress.cashSar = this.sharedWalletSar;
        this.lastObservedCashSar = this.sharedWalletSar;
        savePlayerProgress(this.progress);
        this.sendWalletEvent({
          type: 'wallet_delta',
          delta: cashDelta,
          balanceSar: this.sharedWalletSar,
          actorId: this.localPlayerId,
          actorName: this.localPlayerName,
        });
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

    // 3. Interpolate all remote peers & their vehicles smoothly
    const lerpAlpha = Math.min(1, safeDt * 12.0);
    let bestOffer: NearbyRideOffer | null = null;

    for (const peer of this.peers.values()) {
      const snap = peer.latest;
      if (!snap) {
        peer.playerRoot.visible = false;
        peer.vehicleRig.root.visible = false;
        continue;
      }

      // Interpolate peer's own vehicle transform
      const prevVx = peer.vehiclePos.x;
      const prevVz = peer.vehiclePos.z;
      peer.vehiclePos.x += (snap.vehiclePos[0] - peer.vehiclePos.x) * lerpAlpha;
      peer.vehiclePos.y += (snap.vehiclePos[1] - peer.vehiclePos.y) * lerpAlpha;
      peer.vehiclePos.z += (snap.vehiclePos[2] - peer.vehiclePos.z) * lerpAlpha;

      const yawDiff = Math.atan2(
        Math.sin(snap.vehicleRot[1] - peer.vehicleRot.y),
        Math.cos(snap.vehicleRot[1] - peer.vehicleRot.y),
      );
      peer.vehicleRot.x += (snap.vehicleRot[0] - peer.vehicleRot.x) * lerpAlpha;
      peer.vehicleRot.y += yawDiff * lerpAlpha;
      peer.vehicleRot.z += (snap.vehicleRot[2] - peer.vehicleRot.z) * lerpAlpha;
      peer.vehicleSteer += (snap.steer - peer.vehicleSteer) * lerpAlpha;

      const movedDist = Math.hypot(peer.vehiclePos.x - prevVx, peer.vehiclePos.z - prevVz);
      peer.wheelSpin += movedDist / 0.44;

      if (snap.mode === 'passenger' && snap.ridingWithId) {
        // Hide remote passenger's own car and seat their avatar cleanly inside their driver's vehicle
        peer.vehicleRig.root.visible = false;
        const hostVehiclePos =
          snap.ridingWithId === this.localPlayerId
            ? new THREE.Vector3(vehicleState.position.x, vehicleState.position.y, vehicleState.position.z)
            : this.peers.get(snap.ridingWithId)?.vehiclePos ?? null;
        const hostVehicleEuler =
          snap.ridingWithId === this.localPlayerId
            ? this.tmpSeatEuler.set(vehicleState.pitch, vehicleState.heading, vehicleState.roll, 'YXZ')
            : this.peers.get(snap.ridingWithId)?.vehicleRot ?? null;

        if (hostVehiclePos && hostVehicleEuler) {
          const seatOff = SEAT_LOCAL_OFFSETS[clamp(snap.seatIndex, 1, 3)];
          this.tmpSeatQuat.setFromEuler(hostVehicleEuler);
          this.tmpSeatWorld
            .set(seatOff[0], seatOff[1] - 0.55, seatOff[2])
            .applyQuaternion(this.tmpSeatQuat)
            .add(hostVehiclePos);
          peer.playerRoot.visible = true;
          peer.playerRoot.position.copy(this.tmpSeatWorld);
          peer.playerRoot.rotation.y = hostVehicleEuler.y;
          peer.nameSprite.position.y = 1.95;
        } else {
          peer.playerRoot.visible = false;
        }
      } else {
        // Show peer's customized 3D GLB vehicle
        peer.vehicleRig.root.visible = true;
        peer.vehicleRig.update(
          makeSyntheticVehicleState(peer.vehiclePos, peer.vehicleRot, peer.vehicleSteer, peer.wheelSpin),
        );

        if (snap.mode === 'foot') {
          peer.playerPos.x += (snap.pos[0] - peer.playerPos.x) * lerpAlpha;
          peer.playerPos.y += (snap.pos[1] - peer.playerPos.y) * lerpAlpha;
          peer.playerPos.z += (snap.pos[2] - peer.playerPos.z) * lerpAlpha;
          const pYawDiff = Math.atan2(
            Math.sin(snap.rot[1] - peer.playerYaw),
            Math.cos(snap.rot[1] - peer.playerYaw),
          );
          peer.playerYaw += pYawDiff * lerpAlpha;
          peer.playerRoot.visible = true;
          peer.playerRoot.position.copy(peer.playerPos);
          peer.playerRoot.rotation.y = peer.playerYaw;
          peer.nameSprite.position.y = 2.25;
        } else {
          // Driver seated inside cabin (show floating name tag cleanly above roof)
          peer.playerRoot.visible = true;
          const seatOff = SEAT_LOCAL_OFFSETS[0];
          this.tmpSeatQuat.setFromEuler(peer.vehicleRot);
          this.tmpSeatWorld
            .set(seatOff[0], seatOff[1] - 0.55, seatOff[2])
            .applyQuaternion(this.tmpSeatQuat)
            .add(peer.vehiclePos);
          peer.playerRoot.position.copy(this.tmpSeatWorld);
          peer.playerRoot.rotation.y = peer.vehicleRot.y;
          peer.nameSprite.position.y = 2.15;

          // Offer passenger boarding when local player is on foot nearby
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
    }
    this.nearbyRideOffer = bestOffer;

    // 4. Broadcast local player state at ~18 Hz when connected
    const localMode: PlayerMode = this.ridingDriverId
      ? 'passenger'
      : onFoot.active
        ? 'foot'
        : 'driver';

    if (this.connected && this.channel) {
      this.broadcastAccum += safeDt;
      if (this.broadcastAccum >= BROADCAST_INTERVAL_S) {
        this.broadcastAccum = 0;
        const vid = this.progress.activeVehicleId;
        const ridePose = this.getRidingVehiclePose();

        const payload: MultiplayerPlayerState = {
          id: this.localPlayerId,
          name: this.localPlayerName,
          mode: localMode,
          vehicleId: vid,
          seatIndex: this.ridingDriverId ? this.ridingSeatIndex : 0,
          ridingWithId: this.ridingDriverId,
          pos: ridePose
            ? [ridePose.seatPos.x, ridePose.seatPos.y, ridePose.seatPos.z]
            : onFoot.active
              ? [onFoot.x, onFoot.y, onFoot.z]
              : [vehicleState.position.x, vehicleState.position.y, vehicleState.position.z],
          rot: ridePose
            ? [0, ridePose.vehicleYaw, 0]
            : onFoot.active
              ? [0, onFoot.heading, 0]
              : [vehicleState.pitch, vehicleState.heading, vehicleState.roll],
          vel: [vehicleState.velocity.x, vehicleState.velocity.y, vehicleState.velocity.z],
          steer: vehicleState.steerAngle,
          weaponId: activeWeaponId,
          isScoped,
          customization: {
            paintId: getVehiclePaintId(this.progress, vid),
            interiorId: getVehicleInteriorId(this.progress, vid),
            rimId: getVehicleRimId(this.progress, vid),
            plate: getVehiclePlateConfig(this.progress, vid),
          },
          vehiclePos: [vehicleState.position.x, vehicleState.position.y, vehicleState.position.z],
          vehicleRot: [vehicleState.pitch, vehicleState.heading, vehicleState.roll],
          ts: Date.now(),
        };

        void this.channel.send({
          type: 'broadcast',
          event: 'player_state',
          payload,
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
      supabaseConfigured: this.supabaseConfigured,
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
    void this.leaveRoom(false);
  }
}
