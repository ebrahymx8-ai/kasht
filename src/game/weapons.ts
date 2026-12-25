import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  savePlayerProgress,
  type PlayerProgress,
  type WeaponId,
} from '../lib/progression.ts';
import type { DesertHuntingSystem } from './hunting.ts';

export interface WeaponModelConfig {
  readonly url: string;
  readonly fallbackUrl: string;
  readonly targetLengthM: number;
  /** Euler angles [x, y, z] aligning each GLB so barrel points dead-level -Z forward and top faces +Y */
  readonly alignEuler: readonly [number, number, number];
  /** Per-weapon local position offset placing the weapon's grip squarely inside the right-hand palm */
  readonly handPosition: readonly [number, number, number];
  /** Per-weapon local Euler fine-tune [pitch, yaw, roll] keeping barrel dead-level in aim direction */
  readonly handRotation: readonly [number, number, number];
  /** Per-weapon local uniform scale fine-tune */
  readonly handScale: number;
}

export const WEAPON_MODEL_CONFIGS: Record<WeaponId, WeaponModelConfig> = {
  shotgun: {
    url: '/models/shotgun.glb',
    fallbackUrl: '/models/shotgun.glb.glb',
    targetLengthM: 0.9,
    alignEuler: [-0.19, Math.PI / 2, 0],
    handPosition: [0, 0.032, -0.13],
    handRotation: [0, 0, 0],
    handScale: 1.0,
  },
  air_rifle: {
    url: '/models/rifle.glb',
    fallbackUrl: '/models/rifle.glb.glb',
    targetLengthM: 1.05,
    // Actual skinned rifle.glb has +X muzzle and +Y top -> +PI/2 around Y maps +X -> -Z forward!
    alignEuler: [0, Math.PI / 2, 0],
    handPosition: [0, 0.032, -0.14],
    handRotation: [0, 0, 0],
    handScale: 1.0,
  },
  pistol: {
    url: '/models/pistol.glb',
    fallbackUrl: '/models/pistol.glb.glb',
    targetLengthM: 0.27,
    alignEuler: [0, -Math.PI / 2, 0],
    handPosition: [0, 0.052, -0.062],
    handRotation: [0, 0, 0],
    handScale: 1.0,
  },
};

const weaponGltfLoader = new GLTFLoader();
const weaponGlbCache = new Map<WeaponId, Promise<THREE.Group | null>>();

function tryLoadRawWeaponGlb(url: string): Promise<THREE.Group | null> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return Promise.resolve(null);
  }
  return fetch(url, { method: 'HEAD' })
    .then((res) => {
      const ct = res.headers.get('content-type') ?? '';
      if (!res.ok && res.status !== 405) {
        return null;
      }
      if (res.ok && ct.includes('text/html')) {
        return null;
      }
      return new Promise<THREE.Group | null>((resolve) => {
        weaponGltfLoader.load(
          url,
          (gltf: GLTF) => resolve(gltf.scene),
          undefined,
          (err) => {
            console.warn(`[desert-offroad] GLTFLoader failed for weapon ${url}:`, err);
            resolve(null);
          },
        );
      });
    })
    .catch((err) => {
      console.warn(`[desert-offroad] Fetch check failed for weapon ${url}:`, err);
      return null;
    });
}

/**
 * Bakes any static SkinnedMesh (such as rifle.glb's 12 armature-bound submeshes) into a clean
 * static THREE.Mesh in scene root space so skeleton bind-matrix/cloning bugs can never make the
 * weapon invisible or teleport it away.
 */
function bakeStaticWeaponMeshes(sourceScene: THREE.Group): THREE.Group {
  const cloned = cloneSkinned(sourceScene) as THREE.Group;
  cloned.updateMatrixWorld(true);

  let hasSkinned = false;
  cloned.traverse((node) => {
    if (node instanceof THREE.SkinnedMesh) {
      hasSkinned = true;
    }
  });

  if (!hasSkinned) {
    // Remove embedded lights/cameras on non-skinned models cleanly
    const toRemove: THREE.Object3D[] = [];
    cloned.traverse((node) => {
      if (node instanceof THREE.Light || node instanceof THREE.Camera) {
        toRemove.push(node);
      }
    });
    for (const node of toRemove) {
      node.parent?.remove(node);
    }
    return cloned;
  }

  const bakedGroup = new THREE.Group();
  bakedGroup.name = 'weapon_baked_static';
  const tmpV = new THREE.Vector3();

  cloned.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const srcGeo = node.geometry;
    const posAttr = srcGeo.attributes.position;
    if (!posAttr || posAttr.count === 0) return;

    const geo = srcGeo.clone();
    const outPos = geo.attributes.position as THREE.BufferAttribute;

    if (node instanceof THREE.SkinnedMesh && node.skeleton) {
      node.skeleton.update();
      for (let i = 0; i < posAttr.count; i++) {
        tmpV.fromBufferAttribute(posAttr, i);
        node.applyBoneTransform(i, tmpV);
        tmpV.applyMatrix4(node.matrixWorld);
        outPos.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
      }
      geo.deleteAttribute('skinIndex');
      geo.deleteAttribute('skinWeight');
    } else {
      for (let i = 0; i < posAttr.count; i++) {
        tmpV.fromBufferAttribute(posAttr, i).applyMatrix4(node.matrixWorld);
        outPos.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
      }
    }

    outPos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    const staticMesh = new THREE.Mesh(geo, node.material);
    staticMesh.name = node.name;
    bakedGroup.add(staticMesh);
  });

  return bakedGroup;
}

/**
 * Normalizes a loaded weapon GLB scene into a clean, centered, forward-aligned (-Z) THREE.Group
 * at exact real-world length (`shotgun` 0.90m, `air_rifle` 1.05m, `pistol` 0.27m) with
 * visible=true, side=DoubleSide, castShadow=true, frustumCulled=false, and renderOrder=2.
 */
export function normalizeWeaponGlbScene(rawScene: THREE.Group, id: WeaponId): THREE.Group {
  const cfg = WEAPON_MODEL_CONFIGS[id];
  const staticScene = bakeStaticWeaponMeshes(rawScene);

  const alignWrap = new THREE.Group();
  alignWrap.name = `weapon_glb_align_${id}`;
  alignWrap.rotation.set(cfg.alignEuler[0], cfg.alignEuler[1], cfg.alignEuler[2]);
  alignWrap.add(staticScene);
  alignWrap.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(alignWrap);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);

  const normalizedRoot = new THREE.Group();
  normalizedRoot.name = `weapon_glb_${id}`;

  // Guard against degenerate/zero dimensions or extreme NaN scales
  if (Number.isFinite(maxDim) && maxDim > 1e-4 && maxDim < 1e7) {
    const scale = cfg.targetLengthM / maxDim;
    alignWrap.scale.setScalar(scale);
    alignWrap.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
  } else {
    console.warn(`[desert-offroad] Degenerate bounds on weapon GLB ${id} (maxDim=${maxDim}).`);
    alignWrap.scale.setScalar(1);
    alignWrap.position.set(0, 0, 0);
  }

  normalizedRoot.add(alignWrap);
  normalizedRoot.visible = true;
  normalizedRoot.scale.set(1, 1, 1);

  let meshCount = 0;
  normalizedRoot.traverse((obj) => {
    obj.visible = true;
    if (obj instanceof THREE.Mesh) {
      meshCount += 1;
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = false;
      obj.renderOrder = 2;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (mat instanceof THREE.Material) {
          mat.visible = true;
          mat.side = THREE.DoubleSide;
          if (mat instanceof THREE.MeshStandardMaterial) {
            // Ensure ultra-dark untextured rifle finishes stay readable under desert lighting
            if (id === 'air_rifle' && !mat.map) {
              const lum = mat.color.r * 0.3 + mat.color.g * 0.59 + mat.color.b * 0.11;
              if (lum < 0.04) {
                mat.color.set('#2c323a');
                mat.metalness = Math.max(mat.metalness, 0.55);
                mat.roughness = Math.min(mat.roughness, 0.45);
              }
            }
          }
          mat.needsUpdate = true;
        }
      }
    }
  });

  normalizedRoot.userData.meshCount = meshCount;
  normalizedRoot.updateMatrixWorld(true);
  return normalizedRoot;
}

/**
 * Loads, caches, and normalizes `/models/shotgun.glb`, `/models/rifle.glb`, or `/models/pistol.glb`
 * via GLTFLoader, returning a clean clone or `null` gracefully on failure.
 */
export function loadWeaponGlbModel(id: WeaponId): Promise<THREE.Group | null> {
  let pending = weaponGlbCache.get(id);
  if (!pending) {
    const cfg = WEAPON_MODEL_CONFIGS[id];
    pending = tryLoadRawWeaponGlb(cfg.url)
      .then((scene) => scene ?? tryLoadRawWeaponGlb(cfg.fallbackUrl))
      .then((scene) => {
        if (!scene) {
          console.warn(
            `[desert-offroad] Weapon GLB unavailable at ${cfg.url}; keeping procedural fallback for ${id}.`,
          );
          return null;
        }
        return normalizeWeaponGlbScene(scene, id);
      })
      .catch((err) => {
        console.warn(`[desert-offroad] Failed to normalize weapon GLB ${id}:`, err);
        return null;
      });
    weaponGlbCache.set(id, pending);
  }

  return pending.then((cached) => (cached ? cached.clone(true) : null));
}

export interface WeaponSpec {
  readonly id: WeaponId;
  readonly keyHint: '1' | '2' | '3';
  readonly nameAr: string;
  readonly descAr: string;
  readonly pellets: number;
  readonly spreadRad: number;
  readonly baseDamage: number;
  readonly rangeM: number;
  readonly fireCooldown: number;
  readonly baseMagSize: number;
  readonly reloadTime: number;
  readonly supportsScope: boolean;
  readonly ammoPackSize: number;
  readonly ammoPackCostSar: number;
  readonly upgradeCosts: [number, number, number];
}

export const WEAPON_SPECS: Record<WeaponId, WeaponSpec> = {
  shotgun: {
    id: 'shotgun',
    keyHint: '1',
    nameAr: 'شدقن',
    descAr: 'رشاش صيد بانتشار واسع وقوة تدمير عالية للمسافات القريبة',
    pellets: 7,
    spreadRad: 0.058,
    baseDamage: 14,
    rangeM: 36,
    fireCooldown: 0.78,
    baseMagSize: 5,
    reloadTime: 1.5,
    supportsScope: false,
    ammoPackSize: 10,
    ammoPackCostSar: 75,
    upgradeCosts: [260, 480, 780],
  },
  air_rifle: {
    id: 'air_rifle',
    keyHint: '2',
    nameAr: 'ساكتون',
    descAr: 'بندقية صيد دقيقة للمسافات المتوسطة والبعيدة مع منظار زوم',
    pellets: 1,
    spreadRad: 0.004,
    baseDamage: 36,
    rangeM: 110,
    fireCooldown: 0.52,
    baseMagSize: 10,
    reloadTime: 1.25,
    supportsScope: true,
    ammoPackSize: 20,
    ammoPackCostSar: 65,
    upgradeCosts: [240, 440, 720],
  },
  pistol: {
    id: 'pistol',
    keyHint: '3',
    nameAr: 'فرد',
    descAr: 'سلاح احتياطي خفيف وسريع الإطلاق للمطاردات السريعة',
    pellets: 1,
    spreadRad: 0.02,
    baseDamage: 21,
    rangeM: 56,
    fireCooldown: 0.25,
    baseMagSize: 12,
    reloadTime: 1.0,
    supportsScope: false,
    ammoPackSize: 24,
    ammoPackCostSar: 60,
    upgradeCosts: [200, 380, 620],
  },
};

export const WEAPON_ORDER: readonly WeaponId[] = ['shotgun', 'air_rifle', 'pistol'];
export const SCOPE_UPGRADE_COSTS: readonly [number, number, number] = [220, 420, 680];

export function getEffectiveMagSize(id: WeaponId, level: number): number {
  const base = WEAPON_SPECS[id].baseMagSize;
  return base + level * (id === 'shotgun' ? 1 : 2);
}

export function getScopeZoomFactor(scopeLevel: number): number {
  return 2.4 + scopeLevel * 0.9; // 2.4x (24 deg FOV) -> 3.3x -> 4.2x -> 5.1x
}

export interface WeaponHudState {
  activeWeapon: WeaponId;
  ammoInMag: number;
  magSize: number;
  ammoReserve: number;
  reloading: boolean;
  reloadProgress: number;
  scoped: boolean;
  scopeZoom: number;
  supportsScope: boolean;
  hitMarkerTimer: number;
}

interface TracerEffect {
  line: THREE.Line;
  mat: THREE.LineBasicMaterial;
  age: number;
  maxAge: number;
}

/**
 * Handles 3 switchable on-foot desert hunting weapons (شدقن, ساكتون + منظار, فرد),
 * ammo & reload state persisted in localStorage, ballistics rays, tracer visuals, and synthesized audio.
 */
export class WeaponSystem {
  private readonly scene: THREE.Scene;
  private readonly progress: PlayerProgress;
  private readonly tracers: TracerEffect[] = [];

  private fireCooldownTimer = 0;
  private reloadTimer = 0;
  private reloadDuration = 1.2;
  private scoped = false;
  private hitMarkerTimer = 0;
  private audioCtx: AudioContext | null = null;

  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpPelletDir = new THREE.Vector3();

  constructor(scene: THREE.Scene, progress: PlayerProgress) {
    this.scene = scene;
    this.progress = progress;
  }

  public getActiveWeapon(): WeaponId {
    return this.progress.hunting.weapons.activeWeapon;
  }

  public isScoped(): boolean {
    return this.scoped && WEAPON_SPECS[this.getActiveWeapon()].supportsScope;
  }

  public getTargetFov(defaultFootFov = 58): number {
    if (!this.isScoped()) return defaultFootFov;
    const lv = this.progress.hunting.weapons.scopeLevel;
    // Exact 24 deg FOV at base scope level; tightens cleanly with scope upgrades
    const fov = lv <= 0 ? 24 : Math.max(12, 24 / (1 + lv * 0.25));
    return Number.isFinite(fov) ? Math.max(12, Math.min(85, fov)) : 24;
  }

  public exitScope(): void {
    this.scoped = false;
  }

  public selectWeapon(id: WeaponId): void {
    if (this.progress.hunting.weapons.activeWeapon === id) return;
    this.progress.hunting.weapons.activeWeapon = id;
    this.reloadTimer = 0;
    if (!WEAPON_SPECS[id].supportsScope) {
      this.scoped = false;
    }
    savePlayerProgress(this.progress);
  }

  public toggleScope(): boolean {
    const active = this.getActiveWeapon();
    if (!WEAPON_SPECS[active].supportsScope) {
      this.scoped = false;
      return false;
    }
    this.scoped = !this.scoped;
    return this.scoped;
  }

  public reload(): boolean {
    if (this.reloadTimer > 0) return false;
    const w = this.progress.hunting.weapons;
    const id = w.activeWeapon;
    const maxMag = getEffectiveMagSize(id, w.levels[id]);
    if (w.ammoInMag[id] >= maxMag || w.ammoReserve[id] <= 0) {
      return false;
    }
    this.reloadDuration = WEAPON_SPECS[id].reloadTime;
    this.reloadTimer = this.reloadDuration;
    this.scoped = false;
    this.playSynthSound('reload');
    return true;
  }

  public fire(camera: THREE.Camera, hunting: DesertHuntingSystem | null): boolean {
    try {
      if (!hunting || this.fireCooldownTimer > 0 || this.reloadTimer > 0) return false;

      const w = this.progress.hunting.weapons;
      const id = w.activeWeapon;
      const spec = WEAPON_SPECS[id];

      if (w.ammoInMag[id] <= 0) {
        if (w.ammoReserve[id] > 0) {
          this.reload();
        } else {
          this.playSynthSound('empty');
        }
        return false;
      }

      camera.getWorldPosition(this.tmpOrigin);
      camera.getWorldDirection(this.tmpDir);
      if (
        !Number.isFinite(this.tmpOrigin.x) ||
        !Number.isFinite(this.tmpOrigin.y) ||
        !Number.isFinite(this.tmpOrigin.z) ||
        this.tmpDir.lengthSq() < 1e-6
      ) {
        return false;
      }
      this.tmpDir.normalize();
      this.tmpRight.crossVectors(this.tmpDir, THREE.Object3D.DEFAULT_UP);
      if (this.tmpRight.lengthSq() < 1e-6) {
        this.tmpRight.set(1, 0, 0);
      } else {
        this.tmpRight.normalize();
      }
      this.tmpUp.crossVectors(this.tmpRight, this.tmpDir).normalize();

      w.ammoInMag[id] -= 1;
      savePlayerProgress(this.progress);
      this.fireCooldownTimer = spec.fireCooldown;
      this.playSynthSound(id);

      const dmgMult = 1 + w.levels[id] * 0.22;
      const pelletDamage = spec.baseDamage * dmgMult;
      const effectiveSpread = this.isScoped() ? spec.spreadRad * 0.25 : spec.spreadRad;
      let anyHit = false;

      for (let i = 0; i < spec.pellets; i++) {
        const sx = (Math.random() - 0.5) * 2 * effectiveSpread;
        const sy = (Math.random() - 0.5) * 2 * effectiveSpread;
        this.tmpPelletDir
          .copy(this.tmpDir)
          .addScaledVector(this.tmpRight, sx)
          .addScaledVector(this.tmpUp, sy)
          .normalize();

        const res = hunting.applyShotRay(
          this.tmpOrigin,
          this.tmpPelletDir,
          spec.rangeM,
          pelletDamage,
          id === 'shotgun' ? 0.34 : 0.22,
        );

        const startPt = this.tmpOrigin
          .clone()
          .addScaledVector(this.tmpDir, 0.7)
          .addScaledVector(this.tmpUp, -0.14)
          .addScaledVector(this.tmpRight, this.isScoped() ? 0 : 0.16);
        const endPt = res.hitPoint
          ? res.hitPoint.clone()
          : this.tmpOrigin.clone().addScaledVector(this.tmpPelletDir, Math.min(spec.rangeM, 42));

        this.spawnTracer(startPt, endPt, res.hit ? '#f87171' : '#fde68a');
        if (res.hit) anyHit = true;
      }

      hunting.notifyGunshot(this.tmpOrigin.x, this.tmpOrigin.z, id === 'air_rifle' ? 28 : 42);
      if (anyHit) {
        this.hitMarkerTimer = 0.24;
      }
      if (w.ammoInMag[id] === 0 && w.ammoReserve[id] > 0) {
        this.reload();
      }
      return true;
    } catch (err) {
      console.error('[desert-offroad] WeaponSystem.fire error:', err);
      return false;
    }
  }

  private spawnTracer(start: THREE.Vector3, end: THREE.Vector3, colorHex: string): void {
    if (
      !Number.isFinite(start.x) ||
      !Number.isFinite(start.y) ||
      !Number.isFinite(start.z) ||
      !Number.isFinite(end.x) ||
      !Number.isFinite(end.y) ||
      !Number.isFinite(end.z)
    ) {
      return;
    }
    const geo = new THREE.BufferGeometry().setFromPoints([start, end]);
    const mat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.78,
    });
    const line = new THREE.Line(geo, mat);
    this.scene.add(line);
    this.tracers.push({ line, mat, age: 0, maxAge: 0.14 });
  }

  private playSynthSound(kind: WeaponId | 'reload' | 'empty'): void {
    try {
      if (typeof window === 'undefined') return;
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!this.audioCtx) this.audioCtx = new AudioCtor();
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
      }

      const ctx = this.audioCtx;
      const now = ctx.currentTime;
      const gain = ctx.createGain();
      gain.connect(ctx.destination);

      if (kind === 'reload' || kind === 'empty') {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(kind === 'reload' ? 520 : 210, now);
        osc.frequency.exponentialRampToValueAtTime(kind === 'reload' ? 840 : 140, now + 0.08);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
        osc.connect(gain);
        osc.start(now);
        osc.stop(now + 0.1);
        return;
      }

      // Crisp short percussive gunshot noise burst
      const dur = kind === 'shotgun' ? 0.22 : kind === 'air_rifle' ? 0.09 : 0.12;
      const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp((-i / data.length) * (kind === 'shotgun' ? 4.2 : 7.5));
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = kind === 'shotgun' ? 920 : kind === 'air_rifle' ? 2400 : 1650;
      src.connect(filter);
      filter.connect(gain);
      gain.gain.setValueAtTime(kind === 'shotgun' ? 0.22 : 0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.start(now);
    } catch {
      // Ignore audio autoplay blocks cleanly
    }
  }

  public update(dt: number, onFootActive: boolean): WeaponHudState {
    dt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    if (!onFootActive) {
      this.scoped = false;
      this.reloadTimer = 0;
    }

    this.fireCooldownTimer = Math.max(0, this.fireCooldownTimer - dt);
    this.hitMarkerTimer = Math.max(0, this.hitMarkerTimer - dt);

    if (this.reloadTimer > 0) {
      this.reloadTimer = Math.max(0, this.reloadTimer - dt);
      if (this.reloadTimer === 0) {
        const w = this.progress.hunting.weapons;
        const id = w.activeWeapon;
        const maxMag = getEffectiveMagSize(id, w.levels[id]);
        const needed = Math.max(0, maxMag - w.ammoInMag[id]);
        const take = Math.min(needed, w.ammoReserve[id]);
        w.ammoInMag[id] += take;
        w.ammoReserve[id] -= take;
        savePlayerProgress(this.progress);
      }
    }

    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.age += dt;
      if (tr.age >= tr.maxAge) {
        this.scene.remove(tr.line);
        tr.line.geometry.dispose();
        tr.mat.dispose();
        this.tracers.splice(i, 1);
      } else {
        tr.mat.opacity = 0.78 * (1 - tr.age / tr.maxAge);
      }
    }

    const w = this.progress.hunting.weapons;
    const id = w.activeWeapon;
    const maxMag = getEffectiveMagSize(id, w.levels[id]);

    return {
      activeWeapon: id,
      ammoInMag: w.ammoInMag[id],
      magSize: maxMag,
      ammoReserve: w.ammoReserve[id],
      reloading: this.reloadTimer > 0,
      reloadProgress:
        this.reloadTimer > 0 ? 1 - this.reloadTimer / Math.max(0.01, this.reloadDuration) : 0,
      scoped: this.isScoped(),
      scopeZoom: getScopeZoomFactor(w.scopeLevel),
      supportsScope: WEAPON_SPECS[id].supportsScope,
      hitMarkerTimer: this.hitMarkerTimer,
    };
  }

  public dispose(): void {
    for (const tr of this.tracers) {
      this.scene.remove(tr.line);
      tr.line.geometry.dispose();
      tr.mat.dispose();
    }
    this.audioCtx?.close().catch(() => {});
  }
}
