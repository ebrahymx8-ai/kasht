import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadCachedGltf, type CachedGltfAsset } from '../lib/glbCache.ts';
import {
  clamp,
  HUNTING_SHOP_ZONE,
  isInsideWorkshopBay,
  sampleDriveableHeight,
  sampleDuneHeight,
  STABLE_ZONE,
  WORKSHOP_ZONE,
  WORLD_RADIUS,
} from '../lib/terrain.ts';
import {
  savePlayerProgress,
  type CaughtGameItem,
  type HuntingSpecies,
  type PlayerProgress,
} from '../lib/progression.ts';
import { getEffectiveCargoCapacity, getVehicleSpec } from '../lib/vehicles.ts';
import type { VehicleState } from '../lib/vehiclePhysics.ts';
import type { OnFootState } from '../scene/playerOnFoot.ts';
import { getHarmonizedDustColorHex } from '../scene/desertEnvironment.ts';

export interface WildlifeSpec {
  readonly species: HuntingSpecies;
  readonly nameAr: string;
  readonly pluralAr: string;
  readonly weight: number;
  readonly priceSar: number;
  readonly livePriceSar?: number;
  readonly maxHp: number;
  readonly speed: number;
  readonly hitRadius: number;
  readonly markerHex: string;
}

export const WILDLIFE_SPECS: Record<HuntingSpecies, WildlifeSpec> = {
  dhab: {
    species: 'dhab',
    nameAr: 'ضب',
    pluralAr: 'ضبان',
    weight: 2,
    priceSar: 180,
    maxHp: 42,
    speed: 4.5,
    hitRadius: 0.62,
    markerHex: '#a3e635',
  },
  jerboa: {
    species: 'jerboa',
    nameAr: 'جربوع',
    pluralAr: 'جرابيع',
    weight: 1,
    priceSar: 110,
    maxHp: 18,
    speed: 7.2,
    hitRadius: 0.48,
    markerHex: '#fbbf24',
  },
  hare: {
    species: 'hare',
    nameAr: 'أرنب بري',
    pluralAr: 'أرانب',
    weight: 3,
    priceSar: 260,
    maxHp: 34,
    speed: 8.8,
    hitRadius: 0.65,
    markerHex: '#fb923c',
  },
  pigeon: {
    species: 'pigeon',
    nameAr: 'حمامة',
    pluralAr: 'حمام',
    weight: 1,
    priceSar: 90,
    livePriceSar: 165,
    maxHp: 15,
    speed: 10.6,
    hitRadius: 0.54,
    markerHex: '#38bdf8',
  },
};

export function getCaughtItemPriceSar(item: CaughtGameItem): number {
  const spec = WILDLIFE_SPECS[item.species];
  if (item.live && spec.livePriceSar) return spec.livePriceSar;
  return spec.priceSar;
}

export function getTotalWeight(items: readonly CaughtGameItem[]): number {
  let sum = 0;
  for (const item of items) sum += item.weight;
  return sum;
}

type AnimalState = 'patrol' | 'flee' | 'burrowed' | 'flying' | 'downed' | 'snatched' | 'respawning';

export interface AmbientPreyHandle {
  readonly id: number;
  readonly species: 'hare' | 'jerboa';
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface FalconPreyProvider {
  findPreyForFalcon(
    originX: number,
    originZ: number,
    focusX: number,
    focusZ: number,
    vehicleX: number,
    vehicleZ: number,
    excludeIds: ReadonlySet<number>,
  ): AmbientPreyHandle | null;
  getPreyWorldPosition(id: number): AmbientPreyHandle | null;
  alertPreyNearFalcon(x: number, z: number, radius: number): void;
  snatchPreyForFalcon(id: number, talonAnchor: THREE.Object3D): boolean;
  recycleSnatchedPrey(id: number): void;
}

interface DesertAnimal {
  id: number;
  species: HuntingSpecies;
  state: AnimalState;
  hp: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  homeX: number;
  homeZ: number;
  targetX: number;
  targetZ: number;
  stateTimer: number;
  animPhase: number;
  zigTimer: number;
  zigSign: number;
  /** Optional sky-predator (falcon) threat position & timer for directional scatter */
  predatorThreatX: number;
  predatorThreatZ: number;
  predatorAlertTimer: number;
  flightHeight: number;
  flightDuration: number;
  flightElapsed: number;
  root: THREE.Group;
  bodyGroup: THREE.Group;
  fallbackBody: THREE.Group;
  glbWrap?: THREE.Group;
  mixer?: THREE.AnimationMixer;
  idleAction?: THREE.AnimationAction;
  moveAction?: THREE.AnimationAction;
  leftWing?: THREE.Mesh;
  rightWing?: THREE.Mesh;
  burrowMesh?: THREE.Mesh;
  markerMesh: THREE.Mesh;
  markerMat: THREE.MeshBasicMaterial;
}

interface WildlifeGlbConfig {
  readonly modelPath: string;
  /** Y rotation (radians) needed so the model's head/nose faces -Z forward */
  readonly yawOffset: number;
  /** Target horizontal length (meters) for realistic desert hunting proportions */
  readonly targetLengthM: number;
  /** Uses SkeletonUtils.clone for SkinnedMesh rigs */
  readonly hasSkinnedMesh: boolean;
}

const WILDLIFE_GLB_CONFIG: Partial<Record<HuntingSpecies, WildlifeGlbConfig>> = {
  hare: {
    modelPath: '/models/rabbit.glb',
    yawOffset: Math.PI, // nose faces +Z -> rotate PI so front faces -Z forward
    targetLengthM: 0.78,
    hasSkinnedMesh: true,
  },
  jerboa: {
    modelPath: '/models/jerboa.glb',
    yawOffset: 0, // head/whiskers already face -Z, long tail extends +Z
    targetLengthM: 0.72,
    hasSkinnedMesh: false,
  },
  pigeon: {
    modelPath: '/models/pigeon.glb',
    yawOffset: Math.PI / 2, // head faces +X -> rotate +PI/2 so beak faces -Z forward
    targetLengthM: 0.46,
    hasSkinnedMesh: false,
  },
};

interface NormalizedWildlifeTemplate {
  scale: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  yawOffset: number;
}

function computeWildlifeNormalization(
  scene: THREE.Group,
  cfg: WildlifeGlbConfig,
): NormalizedWildlifeTemplate | null {
  const probe = new THREE.Group();
  const prevRotY = scene.rotation.y;
  const prevPos = scene.position.clone();
  const prevScale = scene.scale.clone();

  scene.position.set(0, 0, 0);
  scene.scale.set(1, 1, 1);
  scene.rotation.y = cfg.yawOffset;
  probe.add(scene);
  probe.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(probe);
  probe.remove(scene);
  scene.rotation.y = prevRotY;
  scene.position.copy(prevPos);
  scene.scale.copy(prevScale);

  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const horizLen = Math.max(size.z, size.x, 0.001);
  if (!Number.isFinite(horizLen) || horizLen < 1e-4) return null;

  const scale = cfg.targetLengthM / horizLen;
  return {
    scale,
    offsetX: -center.x * scale,
    offsetY: -box.min.y * scale, // Ground contact at exact Y = 0
    offsetZ: -center.z * scale,
    yawOffset: cfg.yawOffset,
  };
}

export interface HuntingHudState {
  carriedWeight: number;
  carriedCapacity: number;
  carriedCount: number;
  trunkWeight: number;
  trunkCapacity: number;
  trunkCount: number;
  canHarvest: boolean;
  harvestLabel: string;
  canCaptureLivePigeon: boolean;
  canLoadTrunk: boolean;
  trunkFullWarning: boolean;
  toastMessage: string | null;
}

export interface ShotHitResult {
  hit: boolean;
  killed: boolean;
  species?: HuntingSpecies;
  hitPoint?: THREE.Vector3;
}

const MAX_CARRY_WEIGHT = 4;
const HARVEST_RANGE_M = 3.8;
const LIVE_CAPTURE_RANGE_M = 4.2;
const TRUNK_INTERACT_RANGE_M = 4.0;

interface HareDustPuff {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
}

function buildDhabVisual(): { body: THREE.Group; burrow: THREE.Mesh } {
  const body = new THREE.Group();
  const skinMat = new THREE.MeshStandardMaterial({ color: '#9c8b55', roughness: 0.88, metalness: 0.02 });
  const spineMat = new THREE.MeshStandardMaterial({ color: '#6b5e35', roughness: 0.92 });

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.42, 5, 10), skinMat);
  torso.rotation.x = Math.PI / 2;
  torso.scale.set(1.2, 1, 0.72);
  torso.position.set(0, 0.14, 0);
  torso.castShadow = true;
  body.add(torso);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), skinMat);
  head.scale.set(1.05, 0.8, 1.25);
  head.position.set(0, 0.16, -0.34);
  head.castShadow = true;
  body.add(head);

  // Iconic thick spiny Dhab tail
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.56, 7), spineMat);
  tail.rotation.x = Math.PI / 2;
  tail.position.set(0, 0.11, 0.46);
  tail.castShadow = true;
  body.add(tail);

  const legGeo = new THREE.BoxGeometry(0.08, 0.11, 0.1);
  for (const [lx, lz] of [
    [-0.19, -0.14],
    [0.19, -0.14],
    [-0.19, 0.16],
    [0.19, 0.16],
  ]) {
    const leg = new THREE.Mesh(legGeo, spineMat);
    leg.position.set(lx, 0.06, lz);
    body.add(leg);
  }

  // Visible desert sand burrow mound + dark burrow entrance
  const burrowGeo = new THREE.CylinderGeometry(0.32, 0.65, 0.24, 10);
  const burrowMat = new THREE.MeshStandardMaterial({ color: '#7a5f3d', roughness: 0.96 });
  const burrow = new THREE.Mesh(burrowGeo, burrowMat);
  const hole = new THREE.Mesh(
    new THREE.CircleGeometry(0.24, 10),
    new THREE.MeshBasicMaterial({ color: '#1b140d' }),
  );
  hole.rotation.x = -Math.PI / 2;
  hole.position.y = 0.125;
  burrow.add(hole);

  return { body, burrow };
}

function buildJerboaVisual(): THREE.Group {
  const body = new THREE.Group();
  const furMat = new THREE.MeshStandardMaterial({ color: '#d4b483', roughness: 0.9 });
  const tipMat = new THREE.MeshStandardMaterial({ color: '#2b241d', roughness: 0.9 });

  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 8), furMat);
  torso.scale.set(0.95, 1.05, 1.25);
  torso.position.set(0, 0.26, 0);
  torso.castShadow = true;
  body.add(torso);

  // Tall desert ears
  const earGeo = new THREE.BoxGeometry(0.04, 0.18, 0.05);
  for (const sx of [-0.07, 0.07]) {
    const ear = new THREE.Mesh(earGeo, furMat);
    ear.position.set(sx, 0.44, -0.12);
    ear.rotation.z = sx * -2.2;
    body.add(ear);
  }

  // Long hopping hind legs
  const legGeo = new THREE.BoxGeometry(0.04, 0.24, 0.06);
  for (const sx of [-0.09, 0.09]) {
    const leg = new THREE.Mesh(legGeo, furMat);
    leg.position.set(sx, 0.12, 0.04);
    body.add(leg);
  }

  // Long counter-balance tufted tail
  const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.025, 0.54, 6), furMat);
  tail.rotation.x = Math.PI / 2 - 0.32;
  tail.position.set(0, 0.22, 0.34);
  body.add(tail);

  const tuft = new THREE.Mesh(new THREE.SphereGeometry(0.055, 6, 6), tipMat);
  tuft.position.set(0, 0.3, 0.59);
  body.add(tuft);

  return body;
}

function buildHareVisual(): THREE.Group {
  const body = new THREE.Group();
  const furMat = new THREE.MeshStandardMaterial({ color: '#b5936b', roughness: 0.9 });
  const bellyMat = new THREE.MeshStandardMaterial({ color: '#ebe2d0', roughness: 0.92 });

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.38, 6, 10), furMat);
  torso.rotation.x = Math.PI / 2;
  torso.position.set(0, 0.32, 0);
  torso.castShadow = true;
  body.add(torso);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), furMat);
  head.position.set(0, 0.44, -0.32);
  head.castShadow = true;
  body.add(head);

  const earGeo = new THREE.BoxGeometry(0.045, 0.28, 0.06);
  for (const sx of [-0.07, 0.07]) {
    const ear = new THREE.Mesh(earGeo, furMat);
    ear.position.set(sx, 0.65, -0.3);
    ear.rotation.x = -0.18;
    ear.rotation.z = sx * -1.4;
    body.add(ear);
  }

  const tail = new THREE.Mesh(new THREE.SphereGeometry(0.08, 6, 6), bellyMat);
  tail.position.set(0, 0.32, 0.36);
  body.add(tail);

  const legGeo = new THREE.BoxGeometry(0.07, 0.26, 0.09);
  for (const [lx, lz] of [
    [-0.12, -0.16],
    [0.12, -0.16],
    [-0.14, 0.18],
    [0.14, 0.18],
  ]) {
    const leg = new THREE.Mesh(legGeo, furMat);
    leg.position.set(lx, 0.13, lz);
    body.add(leg);
  }

  return body;
}

function buildPigeonVisual(): { body: THREE.Group; leftWing: THREE.Mesh; rightWing: THREE.Mesh } {
  const body = new THREE.Group();
  const featherMat = new THREE.MeshStandardMaterial({ color: '#9ca8b4', roughness: 0.82 });
  const wingMat = new THREE.MeshStandardMaterial({ color: '#6b7785', roughness: 0.85 });
  const neckMat = new THREE.MeshStandardMaterial({ color: '#4c6d63', roughness: 0.72 });

  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), featherMat);
  torso.scale.set(0.85, 0.9, 1.45);
  torso.position.set(0, 0.2, 0);
  torso.castShadow = true;
  body.add(torso);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), neckMat);
  head.position.set(0, 0.32, -0.17);
  body.add(head);

  const wingGeo = new THREE.BoxGeometry(0.32, 0.025, 0.18);
  const leftWing = new THREE.Mesh(wingGeo, wingMat);
  leftWing.position.set(-0.2, 0.24, 0);
  const rightWing = new THREE.Mesh(wingGeo, wingMat);
  rightWing.position.set(0.2, 0.24, 0);
  body.add(leftWing, rightWing);

  return { body, leftWing, rightWing };
}

/**
 * Manages 4 Arabian desert wildlife species (ضبان, جرابيع, أرانب, حمام) across scrub & dune zones,
 * harvesting/live-capture on foot, and vehicle trunk loading respecting `cargoCapacity`.
 */
export class DesertHuntingSystem implements FalconPreyProvider {
  private readonly scene: THREE.Scene;
  private readonly progress: PlayerProgress;
  private readonly animals: DesertAnimal[] = [];
  private readonly dustPuffs: HareDustPuff[] = [];
  private readonly dustGeo: THREE.SphereGeometry;

  private toastMessage: string | null = null;
  private toastTimer = 0;

  private nearestHarvestTarget: DesertAnimal | null = null;
  private nearestLivePigeon: DesertAnimal | null = null;
  private nearRearTrunk = false;
  private isDisposed = false;

  constructor(scene: THREE.Scene, progress: PlayerProgress) {
    this.scene = scene;
    this.progress = progress;
    this.dustGeo = new THREE.SphereGeometry(0.14, 6, 6);

    try {
      this.spawnInitialWildlife();
      this.preloadCustomWildlifeModels();
    } catch (err) {
      console.error('[desert-offroad] Desert wildlife spawner encountered an error:', err);
    }
  }

  /**
   * Loads cached custom wildlife GLBs (rabbit.glb, jerboa.glb, pigeon.glb) once per species
   * and mounts normalized instances onto all spawned animals of that species, keeping the
   * procedural fallback intact if any asset fails to load.
   */
  private preloadCustomWildlifeModels(): void {
    const entries = Object.entries(WILDLIFE_GLB_CONFIG) as Array<[HuntingSpecies, WildlifeGlbConfig]>;
    for (const [species, cfg] of entries) {
      void loadCachedGltf(cfg.modelPath)
        .then((asset) => {
          if (this.isDisposed || !asset) return;
          this.mountWildlifeAssetForSpecies(species, cfg, asset);
        })
        .catch((err) => {
          console.warn(`[desert-offroad] Custom wildlife GLB fallback active for ${species}:`, err);
        });
    }
  }

  private mountWildlifeAssetForSpecies(
    species: HuntingSpecies,
    cfg: WildlifeGlbConfig,
    asset: CachedGltfAsset,
  ): void {
    const norm = computeWildlifeNormalization(asset.scene, cfg);
    if (!norm) return;

    for (const animal of this.animals) {
      if (animal.species !== species || animal.glbWrap) continue;
      try {
        const cloned = (cfg.hasSkinnedMesh
          ? cloneSkinned(asset.scene)
          : asset.scene.clone(true)) as THREE.Group;
        cloned.rotation.y = norm.yawOffset;
        cloned.visible = true;
        cloned.traverse((node) => {
          node.visible = true;
          if (node instanceof THREE.Mesh) {
            node.castShadow = true;
            node.receiveShadow = true;
            // Prevent SkinnedMesh bounding-sphere culling glitches on rabbit.glb
            if (cfg.hasSkinnedMesh) {
              node.frustumCulled = false;
            }
          }
        });

        const wrap = new THREE.Group();
        wrap.name = `wildlife_glb_${species}_${animal.id}`;
        wrap.add(cloned);
        wrap.scale.setScalar(norm.scale);
        wrap.position.set(norm.offsetX, norm.offsetY, norm.offsetZ);

        // Attach embedded GLTF AnimationMixer if clips are included
        if (asset.animations.length > 0) {
          const mixer = new THREE.AnimationMixer(cloned);
          const moveClip =
            asset.animations.find((c) => /run|hop|jump|fly|flap|walk|move/i.test(c.name)) ??
            asset.animations[0];
          const idleClip =
            asset.animations.find((c) => /idle|stand|rest|perch/i.test(c.name)) ??
            asset.animations.find((c) => c !== moveClip) ??
            asset.animations[0];

          const idleAction = idleClip ? mixer.clipAction(idleClip) : undefined;
          const moveAction = moveClip ? mixer.clipAction(moveClip) : undefined;
          if (idleAction) {
            idleAction.enabled = true;
            idleAction.setEffectiveWeight(1);
            idleAction.play();
          }
          if (moveAction && moveAction !== idleAction) {
            moveAction.enabled = true;
            moveAction.setEffectiveWeight(0);
            moveAction.play();
          }
          animal.mixer = mixer;
          animal.idleAction = idleAction;
          animal.moveAction = moveAction;
        }

        animal.bodyGroup.add(wrap);
        animal.glbWrap = wrap;
        animal.fallbackBody.visible = false;
      } catch (err) {
        console.warn(`[desert-offroad] Failed to mount ${cfg.modelPath} on #${animal.id}:`, err);
      }
    }
  }

  private pickValidSpawnPoint(seed: number): { x: number; z: number } {
    for (let attempt = 0; attempt < 24; attempt++) {
      const idx = seed * 17 + attempt * 13;
      const angle = idx * 2.3999632;
      const radius = 34 + ((idx * 29) % 148);
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;

      if (isInsideWorkshopBay(x, z)) continue;
      if (Math.hypot(x - WORKSHOP_ZONE.x, z - WORKSHOP_ZONE.z) < WORKSHOP_ZONE.radius + 10) continue;
      if (Math.hypot(x - HUNTING_SHOP_ZONE.x, z - HUNTING_SHOP_ZONE.z) < HUNTING_SHOP_ZONE.radius + 8) {
        continue;
      }
      if (Math.hypot(x - STABLE_ZONE.x, z - STABLE_ZONE.z) < STABLE_ZONE.radius + 6) {
        continue;
      }
      return { x, z };
    }
    return { x: 45, z: -48 };
  }

  private spawnInitialWildlife(): void {
    const spawnPlan: HuntingSpecies[] = [
      'dhab', 'dhab', 'dhab', 'dhab', 'dhab',
      'jerboa', 'jerboa', 'jerboa', 'jerboa', 'jerboa',
      'hare', 'hare', 'hare', 'hare', 'hare',
      'pigeon', 'pigeon', 'pigeon', 'pigeon', 'pigeon', 'pigeon',
    ];

    const markerGeo = new THREE.OctahedronGeometry(0.24, 0);

    for (let i = 0; i < spawnPlan.length; i++) {
      try {
        const species = spawnPlan[i];
        const spec = WILDLIFE_SPECS[species];

        // Group pigeons in 2 readable flocks near scrub/rock zones
        let home = this.pickValidSpawnPoint(i + 1);
        if (species === 'pigeon' && i > 15) {
          const flockAnchor = this.pickValidSpawnPoint(i % 2 === 0 ? 16 : 19);
          home = {
            x: flockAnchor.x + Math.cos(i * 1.9) * 4.5,
            z: flockAnchor.z + Math.sin(i * 1.9) * 4.5,
          };
        }

        const root = new THREE.Group();
        const bodyGroup = new THREE.Group();
        let fallbackBody: THREE.Group;
        let leftWing: THREE.Mesh | undefined;
        let rightWing: THREE.Mesh | undefined;
        let burrowMesh: THREE.Mesh | undefined;

        const rawHomeY = sampleDuneHeight(home.x, home.z);
        const startY = Number.isFinite(rawHomeY) ? rawHomeY : 0;

        if (species === 'dhab') {
          const built = buildDhabVisual();
          fallbackBody = built.body;
          burrowMesh = built.burrow;
          burrowMesh.position.set(home.x, startY + 0.08, home.z);
          this.scene.add(burrowMesh);
        } else if (species === 'jerboa') {
          fallbackBody = buildJerboaVisual();
        } else if (species === 'hare') {
          fallbackBody = buildHareVisual();
        } else {
          const built = buildPigeonVisual();
          fallbackBody = built.body;
          leftWing = built.leftWing;
          rightWing = built.rightWing;
        }

        bodyGroup.add(fallbackBody);
        root.add(bodyGroup);

        // Subtle floating diamond marker above animal so desert wildlife is readable across dunes
        const markerMat = new THREE.MeshBasicMaterial({
          color: spec.markerHex,
          transparent: true,
          opacity: 0.72,
        });
        const markerMesh = new THREE.Mesh(markerGeo, markerMat);
        markerMesh.position.y = 1.45;
        root.add(markerMesh);

        root.position.set(home.x, startY, home.z);
        this.scene.add(root);

        this.animals.push({
          id: i,
          species,
          state: 'patrol',
          hp: spec.maxHp,
          x: home.x,
          y: startY,
          z: home.z,
          heading: (i * 1.37) % (Math.PI * 2),
          homeX: home.x,
          homeZ: home.z,
          targetX: home.x + 4,
          targetZ: home.z + 4,
          stateTimer: 1.5 + (i % 4),
          animPhase: i * 0.9,
          zigTimer: 0.4,
          zigSign: i % 2 === 0 ? 1 : -1,
          predatorThreatX: 0,
          predatorThreatZ: 0,
          predatorAlertTimer: 0,
          flightHeight: 0,
          flightDuration: 4.5,
          flightElapsed: 0,
          root,
          bodyGroup,
          fallbackBody,
          leftWing,
          rightWing,
          burrowMesh,
          markerMesh,
          markerMat,
        });
      } catch (err) {
        console.warn(`[desert-offroad] Skipped wildlife entity #${i} due to spawn error:`, err);
      }
    }
  }

  private showToast(msg: string, duration = 3.2): void {
    this.toastMessage = msg;
    this.toastTimer = duration;
  }

  private spawnHareDustPuff(x: number, y: number, z: number): void {
    if (this.dustPuffs.length >= 28) return;
    const mat = new THREE.MeshBasicMaterial({
      color: getHarmonizedDustColorHex(),
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.dustGeo, mat);
    mesh.position.set(x, y + 0.14, z);
    this.scene.add(mesh);
    this.dustPuffs.push({
      mesh,
      mat,
      vx: (Math.random() - 0.5) * 0.8,
      vy: 0.65 + Math.random() * 0.45,
      vz: (Math.random() - 0.5) * 0.8,
      age: 0,
      maxAge: 0.65,
    });
  }

  /**
   * Alerts nearby wildlife when a gunshot fires (dhabs dive for burrows, jerboas zig-zag, pigeons take flight).
   */
  public notifyGunshot(originX: number, originZ: number, radius = 38): void {
    for (const a of this.animals) {
      if (a.state === 'downed' || a.state === 'snatched' || a.state === 'respawning' || a.state === 'burrowed') {
        continue;
      }
      const d = Math.hypot(a.x - originX, a.z - originZ);
      if (d > radius) continue;

      if (a.species === 'pigeon' && a.state !== 'flying') {
        this.launchPigeonFlight(a, originX, originZ);
      } else if (a.state !== 'flee') {
        a.state = 'flee';
        a.stateTimer = a.species === 'dhab' ? 7.0 : 5.5;
      }
    }
  }

  /**
   * Selects a nearby grounded desert hare (rabbit) or jerboa for a soaring falcon's ambient stoop,
   * staying clear of the player's vehicle cabin, workshop bay, and stable corral.
   */
  public findPreyForFalcon(
    originX: number,
    originZ: number,
    focusX: number,
    focusZ: number,
    vehicleX: number,
    vehicleZ: number,
    excludeIds: ReadonlySet<number>,
  ): AmbientPreyHandle | null {
    let best: DesertAnimal | null = null;
    let bestScore = Infinity;

    for (const a of this.animals) {
      if (a.species !== 'hare' && a.species !== 'jerboa') continue;
      if (a.state !== 'patrol' && a.state !== 'flee') continue;
      if (excludeIds.has(a.id)) continue;

      // Stay well clear of the player's vehicle cabin, enclosed workshop bay, and stable corral
      const distVehicle = Math.hypot(a.x - vehicleX, a.z - vehicleZ);
      if (distVehicle < 11.5) continue;
      if (isInsideWorkshopBay(a.x, a.z)) continue;
      if (Math.hypot(a.x - WORKSHOP_ZONE.x, a.z - WORKSHOP_ZONE.z) < WORKSHOP_ZONE.radius + 6) continue;
      if (Math.hypot(a.x - STABLE_ZONE.x, a.z - STABLE_ZONE.z) < STABLE_ZONE.radius + 4) continue;

      const distFalcon = Math.hypot(a.x - originX, a.z - originZ);
      const distFocus = Math.hypot(a.x - focusX, a.z - focusZ);
      if (distFalcon > 135 || distFocus > 125 || distFocus < 12) continue;

      // Prefer prey clearly visible to the player (~24..75m away) and reachable by this falcon
      const idealFocusPenalty = Math.abs(distFocus - 44) * 0.75;
      const score = distFalcon * 0.65 + idealFocusPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = a;
      }
    }

    if (!best) return null;
    return {
      id: best.id,
      species: best.species as 'hare' | 'jerboa',
      x: best.x,
      y: best.y,
      z: best.z,
    };
  }

  public getPreyWorldPosition(id: number): AmbientPreyHandle | null {
    const a = this.animals.find((item) => item.id === id);
    if (!a || (a.species !== 'hare' && a.species !== 'jerboa')) return null;
    if (a.state !== 'patrol' && a.state !== 'flee') return null;
    return {
      id: a.id,
      species: a.species,
      x: a.x,
      y: a.y,
      z: a.z,
    };
  }

  /**
   * Triggers a lively alert/scatter response on nearby rabbits & jerboas (and startles perched pigeons)
   * when a falcon locks on or dives low overhead.
   */
  public alertPreyNearFalcon(x: number, z: number, radius = 22): void {
    for (const a of this.animals) {
      if (a.state !== 'patrol' && a.state !== 'flee') continue;
      const d = Math.hypot(a.x - x, a.z - z);
      if (d > radius) continue;

      if (a.species === 'pigeon') {
        this.launchPigeonFlight(a, x, z);
      } else if (a.species === 'hare' || a.species === 'jerboa') {
        a.state = 'flee';
        a.stateTimer = Math.max(a.stateTimer, 4.8);
        a.predatorThreatX = x;
        a.predatorThreatZ = z;
        a.predatorAlertTimer = 4.8;
      }
    }
  }

  /**
   * Snatches a grounded rabbit/jerboa cleanly into the diving falcon's talon anchor.
   */
  public snatchPreyForFalcon(id: number, talonAnchor: THREE.Object3D): boolean {
    const a = this.animals.find((item) => item.id === id);
    if (!a || (a.species !== 'hare' && a.species !== 'jerboa')) return false;
    if (a.state !== 'patrol' && a.state !== 'flee') return false;

    a.state = 'snatched';
    a.stateTimer = 0;
    a.markerMesh.visible = false;
    a.bodyGroup.visible = true;
    a.bodyGroup.position.set(0, 0, 0);
    a.bodyGroup.rotation.set(0.24, 0, 0);
    a.bodyGroup.scale.set(1, 1, 1);

    // Parent directly to falcon's talon anchor with dangling offset underneath claws
    talonAnchor.add(a.root);
    a.root.visible = true;
    a.root.position.set(0, -0.22, 0.04);
    a.root.rotation.set(0.18, 0, 0);
    return true;
  }

  /**
   * Cleanly detaches a carried rabbit/jerboa after the falcon climbs away and recycles it
   * back into the ambient desert wildlife pool so total animal populations stay balanced.
   */
  public recycleSnatchedPrey(id: number): void {
    const a = this.animals.find((item) => item.id === id);
    if (!a) return;
    if (a.root.parent !== this.scene) {
      this.scene.add(a.root);
    }
    a.root.visible = false;
    a.root.position.set(a.homeX, sampleDuneHeight(a.homeX, a.homeZ), a.homeZ);
    a.root.rotation.set(0, 0, 0);
    a.bodyGroup.position.set(0, 0, 0);
    a.bodyGroup.rotation.set(0, 0, 0);
    a.bodyGroup.scale.set(1, 1, 1);
    a.state = 'respawning';
    a.stateTimer = 7.5 + Math.random() * 5.5;
  }

  private launchPigeonFlight(a: DesertAnimal, threatX: number, threatZ: number): void {
    const awayAngle = Math.atan2(a.x - threatX, a.z - threatZ) + (Math.random() - 0.5) * 0.9;
    const flightDist = 26 + Math.random() * 22;
    a.targetX = clamp(a.x + Math.sin(awayAngle) * flightDist, -(WORLD_RADIUS - 25), WORLD_RADIUS - 25);
    a.targetZ = clamp(a.z + Math.cos(awayAngle) * flightDist, -(WORLD_RADIUS - 25), WORLD_RADIUS - 25);
    if (Math.hypot(a.targetX - WORKSHOP_ZONE.x, a.targetZ - WORKSHOP_ZONE.z) < 18) {
      a.targetX += 24;
    }
    a.homeX = a.targetX;
    a.homeZ = a.targetZ;
    a.state = 'flying';
    a.flightElapsed = 0;
    a.flightDuration = 3.4 + Math.random() * 1.4;
    a.flightHeight = 6.5 + Math.random() * 4.0;
  }

  /**
   * Evaluates a weapon projectile ray against all active wildlife targets.
   */
  public applyShotRay(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxRange: number,
    damage: number,
    extraRadius = 0.25,
  ): ShotHitResult {
    if (
      !Number.isFinite(origin.x) ||
      !Number.isFinite(origin.y) ||
      !Number.isFinite(origin.z) ||
      !Number.isFinite(direction.x) ||
      !Number.isFinite(direction.y) ||
      !Number.isFinite(direction.z)
    ) {
      return { hit: false, killed: false };
    }
    let bestAnimal: DesertAnimal | null = null;
    let bestDist = maxRange;
    const hitPoint = new THREE.Vector3();

    for (const a of this.animals) {
      if (a.state === 'downed' || a.state === 'respawning' || a.state === 'burrowed') continue;
      const spec = WILDLIFE_SPECS[a.species];
      const cx = a.x;
      const cy = a.y + 0.35;
      const cz = a.z;

      const toX = cx - origin.x;
      const toY = cy - origin.y;
      const toZ = cz - origin.z;
      const proj = toX * direction.x + toY * direction.y + toZ * direction.z;
      if (proj < 0.4 || proj > bestDist) continue;

      const px = origin.x + direction.x * proj;
      const py = origin.y + direction.y * proj;
      const pz = origin.z + direction.z * proj;
      const distSq = (cx - px) ** 2 + (cy - py) ** 2 + (cz - pz) ** 2;
      const hitR = spec.hitRadius + extraRadius;

      if (distSq <= hitR * hitR) {
        bestDist = proj;
        bestAnimal = a;
        hitPoint.set(px, py, pz);
      }
    }

    if (!bestAnimal) {
      return { hit: false, killed: false };
    }

    bestAnimal.hp -= damage;
    if (bestAnimal.hp <= 0) {
      bestAnimal.hp = 0;
      bestAnimal.state = 'downed';
      bestAnimal.stateTimer = 55; // Remains harvestable for 55 seconds
      bestAnimal.y = sampleDriveableHeight(bestAnimal.x, bestAnimal.z);
      bestAnimal.bodyGroup.rotation.set(0, 0, Math.PI * 0.48);
      bestAnimal.bodyGroup.position.set(0, 0.12, 0);
      bestAnimal.bodyGroup.scale.set(1, 1, 1);
      const spec = WILDLIFE_SPECS[bestAnimal.species];
      this.showToast(`أصبت ${spec.nameAr}! اقترب واضغط H لالتقاطه`, 3.4);
      return { hit: true, killed: true, species: bestAnimal.species, hitPoint };
    }

    // Wounded animal flees immediately
    if (bestAnimal.species === 'pigeon') {
      this.launchPigeonFlight(bestAnimal, origin.x, origin.z);
    } else {
      bestAnimal.state = 'flee';
      bestAnimal.stateTimer = 6.5;
    }
    return { hit: true, killed: false, species: bestAnimal.species, hitPoint };
  }

  /**
   * Handles the dedicated on-foot hunting interaction (`H` / `X` / HUD button):
   * 1. Load carried game into the rear vehicle trunk (`شنطة السيارة`) respecting `cargoCapacity`.
   * 2. Harvest downed wildlife on foot.
   * 3. Capture a perched pigeon alive when close on foot!
   */
  public triggerOnFootInteract(onFoot: OnFootState, _vehicleState: VehicleState): boolean {
    if (!onFoot.active) return false;

    const hunting = this.progress.hunting;
    const activeSpec = getVehicleSpec(this.progress.activeVehicleId);
    const trunkCapacity = getEffectiveCargoCapacity(activeSpec, this.progress.upgrades);

    // Priority 1: Standing at the vehicle trunk with carried game -> load into شنطة السيارة
    if (this.nearRearTrunk && hunting.carriedInventory.length > 0) {
      let loadedCount = 0;
      const remaining: CaughtGameItem[] = [];
      let currentTrunkWeight = getTotalWeight(hunting.trunkInventory);

      for (const item of hunting.carriedInventory) {
        if (currentTrunkWeight + item.weight <= trunkCapacity) {
          hunting.trunkInventory.push(item);
          currentTrunkWeight += item.weight;
          loadedCount++;
        } else {
          remaining.push(item);
        }
      }

      hunting.carriedInventory = remaining;
      savePlayerProgress(this.progress);

      if (loadedCount > 0 && remaining.length === 0) {
        this.showToast(
          `تم تحميل الصيد في شنطة السيارة (${currentTrunkWeight}/${trunkCapacity}) — توجه لـ "بيع الصيد"`,
          3.8,
        );
        return true;
      }
      if (loadedCount > 0) {
        this.showToast(
          `تم تحميل ${loadedCount} والشنطة ممتلئة (${currentTrunkWeight}/${trunkCapacity}) — طوّر سعة السيارة!`,
          4.2,
        );
        return true;
      }

      this.showToast(
        `شنطة ${activeSpec.nameAr} ممتلئة (${currentTrunkWeight}/${trunkCapacity})! بِع الصيد أو طوّر السعة`,
        4.2,
      );
      return false;
    }

    // Priority 2: Harvest downed game
    const carriedWeight = getTotalWeight(hunting.carriedInventory);
    if (this.nearestHarvestTarget) {
      const a = this.nearestHarvestTarget;
      const spec = WILDLIFE_SPECS[a.species];
      if (carriedWeight + spec.weight > MAX_CARRY_WEIGHT) {
        this.showToast(
          `لا يمكنك حمل المزيد (${carriedWeight}/${MAX_CARRY_WEIGHT}) — ارجع لشنطة السيارة لتحميل الصيد`,
          3.8,
        );
        return false;
      }

      hunting.carriedInventory.push({ species: a.species, live: false, weight: spec.weight });
      hunting.totalHunted += 1;
      savePlayerProgress(this.progress);

      a.state = 'respawning';
      a.stateTimer = 32;
      a.root.visible = false;
      this.showToast(`تم التقاط ${spec.nameAr} (+${spec.weight} سعة) — حمّله في شنطة السيارة`, 3.4);
      return true;
    }

    // Priority 3: Live capture perched pigeon!
    if (this.nearestLivePigeon) {
      const p = this.nearestLivePigeon;
      const spec = WILDLIFE_SPECS.pigeon;
      if (carriedWeight + spec.weight > MAX_CARRY_WEIGHT) {
        this.showToast(
          `لا يمكنك حمل المزيد (${carriedWeight}/${MAX_CARRY_WEIGHT}) — ارجع لشنطة السيارة`,
          3.8,
        );
        return false;
      }

      hunting.carriedInventory.push({ species: 'pigeon', live: true, weight: spec.weight });
      hunting.totalHunted += 1;
      savePlayerProgress(this.progress);

      p.state = 'respawning';
      p.stateTimer = 34;
      p.root.visible = false;
      this.showToast(`أمسكت حمامة حية! (قيمة أعلى: ${spec.livePriceSar} ريال) — حمّلها بالشنطة`, 3.8);
      return true;
    }

    return false;
  }

  public update(
    dt: number,
    elapsedTime: number,
    vehicleState: VehicleState,
    onFoot: OnFootState,
  ): HuntingHudState {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    dt = safeDt;
    this.toastTimer = Math.max(0, this.toastTimer - dt);
    if (this.toastTimer <= 0) this.toastMessage = null;

    const focusX = onFoot.active ? onFoot.x : vehicleState.position.x;
    const focusZ = onFoot.active ? onFoot.z : vehicleState.position.z;

    // Rear bumper trunk position of active vehicle (nose faces -Z -> rear trunk is at +2.35m along -fwd)
    const fwdX = -Math.sin(vehicleState.heading);
    const fwdZ = -Math.cos(vehicleState.heading);
    const trunkX = vehicleState.position.x - fwdX * 2.35;
    const trunkZ = vehicleState.position.z - fwdZ * 2.35;
    this.nearRearTrunk =
      onFoot.active && Math.hypot(onFoot.x - trunkX, onFoot.z - trunkZ) <= TRUNK_INTERACT_RANGE_M;

    let closestDowned: DesertAnimal | null = null;
    let closestDownedDist = HARVEST_RANGE_M;
    let closestLivePigeon: DesertAnimal | null = null;
    let closestPigeonDist = LIVE_CAPTURE_RANGE_M;

    for (const a of this.animals) {
      const spec = WILDLIFE_SPECS[a.species];
      const distToVehicle = Math.hypot(a.x - vehicleState.position.x, a.z - vehicleState.position.z);
      const distToFoot = onFoot.active ? Math.hypot(a.x - onFoot.x, a.z - onFoot.z) : Infinity;
      const distToFocus = Math.hypot(a.x - focusX, a.z - focusZ);

      if (a.state === 'snatched') {
        // Carried aloft inside a falcon's talons — keep marker hidden & add gentle struggling dangle
        a.markerMesh.visible = false;
        a.bodyGroup.visible = true;
        a.bodyGroup.rotation.z = Math.sin(elapsedTime * 11.5 + a.id) * 0.14;
        a.bodyGroup.rotation.x = 0.24 + Math.cos(elapsedTime * 8.0 + a.id) * 0.08;
        if (a.mixer) {
          a.mixer.update(dt * 1.1);
        }
        continue;
      }

      if (a.state === 'respawning') {
        a.stateTimer -= dt;
        if (a.stateTimer <= 0) {
          const pt = this.pickValidSpawnPoint(a.id + Math.floor(elapsedTime));
          a.homeX = pt.x;
          a.homeZ = pt.z;
          a.x = pt.x;
          a.z = pt.z;
          a.y = sampleDuneHeight(pt.x, pt.z);
          a.hp = spec.maxHp;
          a.state = 'patrol';
          a.stateTimer = 2.0;
          a.predatorAlertTimer = 0;
          if (a.root.parent !== this.scene) {
            this.scene.add(a.root);
          }
          a.root.rotation.set(0, a.heading, 0);
          a.bodyGroup.rotation.set(0, 0, 0);
          a.bodyGroup.position.set(0, 0, 0);
          a.bodyGroup.scale.set(1, 1, 1);
          a.root.visible = true;
          if (a.burrowMesh) {
            a.burrowMesh.position.set(a.homeX, sampleDuneHeight(a.homeX, a.homeZ) + 0.08, a.homeZ);
          }
        }
        continue;
      }

      if (a.state === 'downed') {
        a.stateTimer -= dt;
        if (a.stateTimer <= 0) {
          a.state = 'respawning';
          a.stateTimer = 18;
          a.root.visible = false;
          continue;
        }
        a.markerMesh.visible = true;
        a.markerMat.color.set('#4ade80');
        a.markerMesh.position.y = 1.05 + Math.sin(elapsedTime * 5.0 + a.id) * 0.18;
        a.markerMesh.rotation.y = elapsedTime * 3.0;
        if (onFoot.active && distToFoot < closestDownedDist) {
          closestDownedDist = distToFoot;
          closestDowned = a;
        }
        continue;
      }

      if (a.state === 'burrowed') {
        // Dhab hiding inside its sand burrow until danger passes
        a.stateTimer -= dt;
        a.bodyGroup.visible = false;
        a.markerMesh.visible = false;
        if (a.stateTimer <= 0 && distToFocus > 16) {
          a.state = 'patrol';
          a.stateTimer = 3.0;
          a.bodyGroup.visible = true;
        }
        continue;
      }

      a.bodyGroup.visible = true;

      // Threat detection (vehicles scare wildlife from further away than walking slowly on foot!)
      const vehicleThreatRange = a.species === 'pigeon' ? 14 : 18;
      const footThreatRange = a.species === 'pigeon' ? 2.1 : a.species === 'dhab' ? 11 : 12.5;
      const vehicleThreat = distToVehicle < vehicleThreatRange && vehicleState.speedKmh > 3.5;
      const footThreat = distToFoot < footThreatRange;

      if (a.state === 'patrol' && (vehicleThreat || footThreat)) {
        const threatX = distToFoot < distToVehicle ? onFoot.x : vehicleState.position.x;
        const threatZ = distToFoot < distToVehicle ? onFoot.z : vehicleState.position.z;
        if (a.species === 'pigeon') {
          this.launchPigeonFlight(a, threatX, threatZ);
        } else {
          a.state = 'flee';
          a.stateTimer = a.species === 'dhab' ? 7.5 : 5.5;
        }
      }

      if (a.state === 'flying') {
        // Pigeon graceful elevated flight arc with takeoff climb, glide & landing flare
        a.flightElapsed += dt;
        const t = clamp(a.flightElapsed / a.flightDuration, 0, 1);
        const dx = a.targetX - a.x;
        const dz = a.targetZ - a.z;
        const step = spec.speed * dt;
        const rem = Math.hypot(dx, dz) || 0.001;
        a.x += (dx / rem) * Math.min(step, rem);
        a.z += (dz / rem) * Math.min(step, rem);
        a.heading = Math.atan2(-dx, -dz);

        const groundY = sampleDuneHeight(a.x, a.z);
        const flap = Math.sin(elapsedTime * 22 + a.id);
        a.y = groundY + Math.sin(t * Math.PI) * a.flightHeight;

        // Wing flap on fallback mesh + realistic climb/glide/bank/landing posture on pigeon.glb
        if (a.leftWing) a.leftWing.rotation.z = flap * 0.78;
        if (a.rightWing) a.rightWing.rotation.z = -flap * 0.78;

        const climbPitch = t < 0.3 ? 0.34 : t > 0.78 ? 0.24 : -0.06;
        a.bodyGroup.rotation.x = climbPitch;
        a.bodyGroup.rotation.z = Math.sin(elapsedTime * 2.8 + a.id) * 0.22;
        a.bodyGroup.position.y = flap * 0.045;
        if (a.glbWrap && !a.mixer) {
          a.bodyGroup.scale.set(1 + Math.abs(flap) * 0.16, 1 - Math.abs(flap) * 0.05, 1);
        }

        if (t >= 1 || rem < 1.2) {
          a.state = 'patrol';
          a.stateTimer = 4.0;
          a.y = sampleDuneHeight(a.x, a.z);
          a.bodyGroup.rotation.set(0, 0, 0);
          a.bodyGroup.position.set(0, 0, 0);
          a.bodyGroup.scale.set(1, 1, 1);
          if (a.leftWing) a.leftWing.rotation.z = 0;
          if (a.rightWing) a.rightWing.rotation.z = 0;
        }
      } else if (a.state === 'flee') {
        a.stateTimer -= dt;
        a.predatorAlertTimer = Math.max(0, a.predatorAlertTimer - dt);
        const threatX =
          a.predatorAlertTimer > 0
            ? a.predatorThreatX
            : distToFoot < distToVehicle
              ? onFoot.x
              : vehicleState.position.x;
        const threatZ =
          a.predatorAlertTimer > 0
            ? a.predatorThreatZ
            : distToFoot < distToVehicle
              ? onFoot.z
              : vehicleState.position.z;

        if (a.species === 'dhab') {
          // Dhab sprints back to its burrow hole and hides inside
          const dx = a.homeX - a.x;
          const dz = a.homeZ - a.z;
          const distBurrow = Math.hypot(dx, dz);
          if (distBurrow < 0.85) {
            a.state = 'burrowed';
            a.stateTimer = 11.5;
            a.x = a.homeX;
            a.z = a.homeZ;
          } else {
            a.x += (dx / distBurrow) * spec.speed * dt;
            a.z += (dz / distBurrow) * spec.speed * dt;
            a.heading = Math.atan2(-dx, -dz);
            a.animPhase += dt * 13;
            a.bodyGroup.rotation.y = Math.sin(a.animPhase) * 0.22;
          }
        } else if (a.species === 'jerboa') {
          // Jerboa erratic zig-zag hops!
          a.zigTimer -= dt;
          if (a.zigTimer <= 0) {
            a.zigTimer = 0.45 + Math.random() * 0.45;
            a.zigSign = -a.zigSign;
          }
          const awayAng = Math.atan2(a.x - threatX, a.z - threatZ) + a.zigSign * 0.62;
          a.x += Math.sin(awayAng) * spec.speed * dt;
          a.z += Math.cos(awayAng) * spec.speed * dt;
          a.heading = Math.atan2(-Math.sin(awayAng), -Math.cos(awayAng));
          a.animPhase += dt * 14.5;
          const hop = Math.abs(Math.sin(a.animPhase));
          a.bodyGroup.position.y = hop * 0.72;
          a.bodyGroup.rotation.x = Math.cos(a.animPhase) * 0.24;
          a.bodyGroup.rotation.z = -a.zigSign * 0.14;
          a.bodyGroup.scale.set(1, 0.92 + hop * 0.14, 1);
        } else {
          // Desert Hare fast bounding sprint with sand dust puffs
          const awayAng = Math.atan2(a.x - threatX, a.z - threatZ) + Math.sin(elapsedTime * 2.6 + a.id) * 0.28;
          a.x += Math.sin(awayAng) * spec.speed * dt;
          a.z += Math.cos(awayAng) * spec.speed * dt;
          a.heading = Math.atan2(-Math.sin(awayAng), -Math.cos(awayAng));
          a.animPhase += dt * 16;
          const bound = Math.abs(Math.sin(a.animPhase));
          a.bodyGroup.position.y = bound * 0.45;
          a.bodyGroup.rotation.x = Math.cos(a.animPhase) * 0.22;
          a.bodyGroup.rotation.z = 0;
          a.bodyGroup.scale.set(1, 0.94 + bound * 0.1, 1.04 - bound * 0.06);
          if (Math.random() < dt * 7.5) {
            this.spawnHareDustPuff(a.x, a.y, a.z);
          }
        }

        if (a.stateTimer <= 0 && a.state === 'flee') {
          a.state = 'patrol';
          a.stateTimer = 2.5;
          a.bodyGroup.position.set(0, 0, 0);
          a.bodyGroup.rotation.set(0, 0, 0);
          a.bodyGroup.scale.set(1, 1, 1);
        }
      } else {
        // Patrol near home burrow/scrub
        a.stateTimer -= dt;
        if (a.stateTimer <= 0) {
          a.stateTimer = 2.5 + Math.random() * 3.5;
          const r = a.species === 'dhab' ? 4.5 : a.species === 'pigeon' ? 3.2 : 9.0;
          const ang = Math.random() * Math.PI * 2;
          a.targetX = a.homeX + Math.cos(ang) * r;
          a.targetZ = a.homeZ + Math.sin(ang) * r;
        }
        const dx = a.targetX - a.x;
        const dz = a.targetZ - a.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.45) {
          const pSpeed = spec.speed * 0.34;
          a.x += (dx / dist) * pSpeed * dt;
          a.z += (dz / dist) * pSpeed * dt;
          a.heading = Math.atan2(-dx, -dz);
          a.animPhase += dt * 7.5;
          if (a.species === 'jerboa') {
            a.bodyGroup.position.y = Math.abs(Math.sin(a.animPhase)) * 0.26;
            a.bodyGroup.rotation.x = Math.cos(a.animPhase) * 0.14;
          } else if (a.species === 'hare') {
            a.bodyGroup.position.y = Math.abs(Math.sin(a.animPhase)) * 0.16;
            a.bodyGroup.rotation.x = Math.cos(a.animPhase) * 0.1;
          } else if (a.species === 'pigeon') {
            a.bodyGroup.position.y = Math.abs(Math.sin(a.animPhase * 1.4)) * 0.03;
            a.bodyGroup.rotation.x = Math.sin(a.animPhase * 1.4) * 0.08;
          } else {
            a.bodyGroup.position.y = 0;
            a.bodyGroup.rotation.y = Math.sin(a.animPhase) * 0.12;
          }
          a.bodyGroup.rotation.z = 0;
          a.bodyGroup.scale.set(1, 1, 1);
        } else {
          a.bodyGroup.position.set(0, 0, 0);
          a.bodyGroup.rotation.set(0, 0, 0);
          a.bodyGroup.scale.set(1, 1, 1);
        }

        // Check perched pigeon live-capture proximity on foot
        if (a.species === 'pigeon' && onFoot.active && distToFoot < closestPigeonDist) {
          closestPigeonDist = distToFoot;
          closestLivePigeon = a;
        }
      }

      // Drive embedded GLTF AnimationMixer when present
      if (a.mixer) {
        const isActiveMove = a.state === 'flee' || a.state === 'flying';
        if (a.idleAction && a.moveAction && a.moveAction !== a.idleAction) {
          a.moveAction.setEffectiveWeight(isActiveMove ? 1 : 0.2);
          a.idleAction.setEffectiveWeight(isActiveMove ? 0 : 0.8);
          a.moveAction.timeScale = a.state === 'flee' || a.state === 'flying' ? 1.4 : 0.85;
        }
        a.mixer.update(dt);
      }

      // Keep wildlife outside workshop & kiosk pads and inside desert bounds
      const wDist = Math.hypot(a.x - WORKSHOP_ZONE.x, a.z - WORKSHOP_ZONE.z);
      if (wDist < WORKSHOP_ZONE.radius + 4) {
        const push = (WORKSHOP_ZONE.radius + 4) / Math.max(wDist, 0.1);
        a.x = WORKSHOP_ZONE.x + (a.x - WORKSHOP_ZONE.x) * push;
        a.z = WORKSHOP_ZONE.z + (a.z - WORKSHOP_ZONE.z) * push;
      }
      const rad = Math.hypot(a.x, a.z);
      if (rad > WORLD_RADIUS - 18) {
        const s = (WORLD_RADIUS - 18) / rad;
        a.x *= s;
        a.z *= s;
      }

      if (a.state !== 'flying') {
        const sampledY = sampleDuneHeight(a.x, a.z);
        a.y = Number.isFinite(sampledY) ? sampledY : 0;
      }

      if (
        !Number.isFinite(a.x) ||
        !Number.isFinite(a.y) ||
        !Number.isFinite(a.z) ||
        !Number.isFinite(a.heading)
      ) {
        a.x = Number.isFinite(a.homeX) ? a.homeX : 45;
        a.z = Number.isFinite(a.homeZ) ? a.homeZ : -48;
        const resetY = sampleDuneHeight(a.x, a.z);
        a.y = Number.isFinite(resetY) ? resetY : 0;
        a.heading = 0;
        a.state = 'patrol';
      }

      a.root.position.set(a.x, a.y, a.z);
      a.root.rotation.y = a.heading;

      // Readable marker within 72m
      const showMarker = distToFocus < 72;
      a.markerMesh.visible = showMarker;
      if (showMarker) {
        a.markerMat.color.set(
          a === closestLivePigeon ? '#38bdf8' : spec.markerHex,
        );
        a.markerMesh.position.y = 1.35 + Math.sin(elapsedTime * 3.5 + a.id) * 0.16;
        a.markerMesh.rotation.y = elapsedTime * 2.0;
      }
    }

    // Update hare escape dust puffs
    for (let i = this.dustPuffs.length - 1; i >= 0; i--) {
      const p = this.dustPuffs[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        this.scene.remove(p.mesh);
        p.mat.dispose();
        this.dustPuffs.splice(i, 1);
        continue;
      }
      const t = p.age / p.maxAge;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.scale.setScalar(1 + t * 2.4);
      p.mat.opacity = 0.45 * (1 - t);
    }

    this.nearestHarvestTarget = closestDowned;
    this.nearestLivePigeon = closestLivePigeon;

    const hunting = this.progress.hunting;
    const activeSpec = getVehicleSpec(this.progress.activeVehicleId);
    const trunkCapacity = getEffectiveCargoCapacity(activeSpec, this.progress.upgrades);
    const trunkWeight = getTotalWeight(hunting.trunkInventory);
    const carriedWeight = getTotalWeight(hunting.carriedInventory);

    let harvestLabel = '';
    if (this.nearRearTrunk && hunting.carriedInventory.length > 0) {
      harvestLabel = `تحميل الصيد في الشنطة (${trunkWeight}/${trunkCapacity})`;
    } else if (closestDowned) {
      harvestLabel = `التقاط ${WILDLIFE_SPECS[closestDowned.species].nameAr}`;
    } else if (closestLivePigeon) {
      harvestLabel = 'إمساك الحمامة حية';
    }

    return {
      carriedWeight,
      carriedCapacity: MAX_CARRY_WEIGHT,
      carriedCount: hunting.carriedInventory.length,
      trunkWeight,
      trunkCapacity,
      trunkCount: hunting.trunkInventory.length,
      canHarvest: Boolean(closestDowned),
      harvestLabel,
      canCaptureLivePigeon: Boolean(!closestDowned && closestLivePigeon),
      canLoadTrunk: this.nearRearTrunk && hunting.carriedInventory.length > 0,
      trunkFullWarning:
        this.nearRearTrunk &&
        hunting.carriedInventory.length > 0 &&
        trunkWeight + hunting.carriedInventory[0].weight > trunkCapacity,
      toastMessage: this.toastMessage,
    };
  }

  public dispose(): void {
    this.isDisposed = true;
    for (const a of this.animals) {
      a.mixer?.stopAllAction();
      this.scene.remove(a.root);
      if (a.burrowMesh) this.scene.remove(a.burrowMesh);
    }
    for (const p of this.dustPuffs) {
      this.scene.remove(p.mesh);
      p.mat.dispose();
    }
    this.dustGeo.dispose();
  }
}
