import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadCachedGltf, type CachedGltfAsset } from '../lib/glbCache.ts';
import {
  clamp,
  DESERT_ROCKS,
  sampleDriveableHeight,
  STABLE_ZONE,
  WORKSHOP_WALL_OBSTACLES,
  WORLD_RADIUS,
  type OrientedBoxObstacle,
} from '../lib/terrain.ts';
import type { RockObstacle } from '../lib/vehiclePhysics.ts';
import { getHarmonizedDustColorHex } from '../scene/desertEnvironment.ts';
import { getContactAoTexture } from '../scene/particlePool.ts';
import type { OnFootState } from '../scene/playerOnFoot.ts';
import type { WeatherSnapshot } from '../scene/weatherSystem.ts';

export type HorseGait = 'idle' | 'walk' | 'trot' | 'gallop';

export interface HorseRideInput {
  /** +1 forward, -1 reverse/back */
  moveZ: number;
  /** +1 steer left, -1 steer right */
  steer: number;
  /** True when Shift/Space/touch gallop button is held */
  sprint: boolean;
}

export interface HorseHudState {
  mounted: boolean;
  mountedHorseId: string | null;
  mountedHorseNameAr: string;
  speedKmh: number;
  gait: HorseGait;
  /** 0..1 horse stamina */
  stamina: number;
  /** 0..1 tornado/storm agitation level of mounted horse */
  panicLevel: number;
  nearbyHorseId: string | null;
  nearbyHorseNameAr: string;
  nearbyHorseDistM: number;
  nearbyHorseOccupiedByRemote: boolean;
  /** Distance & relative heading arrow to the Desert Stable landmark ("إسطبل الخيول") */
  stableDistanceM: number;
  stableRelativeAngleRad: number;
  toastMessage: string | null;
}

export interface MountedHorseSyncState {
  horseId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speedMs: number;
  gait: HorseGait;
}

interface HorseCoatSpec {
  readonly id: string;
  readonly nameAr: string;
  readonly coatHex: string;
  /** Subtle tint multiplier applied to cloned Akhal_Teke_Baked_Mat so each stallion is distinct */
  readonly glbCoatTintHex: string;
  readonly maneHex: string;
  readonly muzzleHex: string;
  readonly blanketHex: string;
  readonly hasWhiteBlaze: boolean;
  /** Initial spawn offset in STABLE_ZONE local space */
  readonly localX: number;
  readonly localZ: number;
  readonly localYaw: number;
}

const ARABIAN_HORSE_SPECS: readonly HorseCoatSpec[] = [
  {
    id: 'saqr',
    nameAr: 'صقر',
    coatHex: '#6b3b20',
    glbCoatTintHex: '#cf9e7c',
    maneHex: '#1b1410',
    muzzleHex: '#4f2c18',
    blanketHex: '#9c2d1f',
    hasWhiteBlaze: true,
    localX: -3.8,
    localZ: 1.6,
    localYaw: 0.35,
  },
  {
    id: 'shihab',
    nameAr: 'شهاب',
    coatHex: '#ebe4da',
    glbCoatTintHex: '#eef2f5',
    maneHex: '#cfc6b8',
    muzzleHex: '#b8ada0',
    blanketHex: '#1d4d6b',
    hasWhiteBlaze: false,
    localX: 0.2,
    localZ: 3.4,
    localYaw: -0.25,
  },
  {
    id: 'adham',
    nameAr: 'أدهم',
    coatHex: '#201e1d',
    glbCoatTintHex: '#736358',
    maneHex: '#121111',
    muzzleHex: '#191716',
    blanketHex: '#8c1d18',
    hasWhiteBlaze: true,
    localX: 3.9,
    localZ: 2.0,
    localYaw: -0.65,
  },
  {
    id: 'obayan',
    nameAr: 'عبيان',
    coatHex: '#bc8844',
    glbCoatTintHex: '#ffffff',
    maneHex: '#e8dcc4',
    muzzleHex: '#966b34',
    blanketHex: '#5c3317',
    hasWhiteBlaze: true,
    localX: -0.8,
    localZ: 9.8,
    localYaw: 0.9,
  },
];

interface ArticulatedHorseLeg {
  upperPivot: THREE.Group;
  lowerPivot: THREE.Group;
  isFront: boolean;
  isLeft: boolean;
}

interface ProceduralHorseVisual {
  group: THREE.Group;
  bodyPivot: THREE.Group;
  neckPivot: THREE.Group;
  tailPivot: THREE.Group;
  legs: ArticulatedHorseLeg[];
  saddleAnchor: THREE.Object3D;
  bitAnchorLeft: THREE.Object3D;
  bitAnchorRight: THREE.Object3D;
}

interface HorseBridleRig {
  group: THREE.Group;
  bitAnchorLeft: THREE.Object3D;
  bitAnchorRight: THREE.Object3D;
}

interface DynamicReinMesh {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  mat: THREE.MeshStandardMaterial;
}

interface DesertHorseEntity {
  spec: HorseCoatSpec;
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  roll: number;
  speedMs: number;
  stamina: number;
  exhausted: boolean;
  gait: HorseGait;
  animPhase: number;
  idlePhase: number;
  homeX: number;
  homeZ: number;
  wanderTargetX: number;
  wanderTargetZ: number;
  wanderTimer: number;
  /** 0..1 tornado/dust-storm panic & agitation level */
  panicLevel: number;
  panicJitterPhase: number;
  panicSidestepTimer: number;
  panicSidestepDir: number;
  rearPulse: number;
  spookToastSent: boolean;
  /** Normalized base uniform scale of glbWrap (for subtle non-destructive breathing pulse) */
  glbBaseScale: number;
  /** Set when a remote online player currently rides this horse */
  remoteRiderId: string | null;
  remoteTargetPos: THREE.Vector3;
  remoteTargetYaw: number;
  remoteSpeedMs: number;
  root: THREE.Group;
  tiltGroup: THREE.Group;
  contactAoMat: THREE.MeshBasicMaterial;
  procedural: ProceduralHorseVisual;
  glbWrap: THREE.Group | null;
  spineBone: THREE.Object3D | null;
  /** World-tracked left & right bridle bit ring anchors (attached to DEF-head on GLB or neckPivot on procedural) */
  bitAnchorLeft: THREE.Object3D;
  bitAnchorRight: THREE.Object3D;
  /** Pre-allocated curved 3D leather rein tubes running from bridle bit rings to rider hands / pommel */
  leftRein: DynamicReinMesh;
  rightRein: DynamicReinMesh;
  /** Back/withers saddle Y computed from normalized horse Box3 (never unscaled bone origin) */
  baseSaddleHeightY: number;
  baseSaddleOffsetZ: number;
  /** Baseline spine bone local Y recorded at mount so animation drives relative gallop bob only */
  baseSpineLocalY: number | null;
  mixer: THREE.AnimationMixer | null;
  idleAction: THREE.AnimationAction | null;
  trotAction: THREE.AnimationAction | null;
  gallopAction: THREE.AnimationAction | null;
  idleWeight: number;
  trotWeight: number;
  gallopWeight: number;
  /** Dedicated saddle mount socket attached to tiltGroup, tracked to live spine bone or procedural saddle */
  saddleAnchor: THREE.Object3D;
}

interface HoofDustPuff {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
}

const MOUNT_RANGE_M = 4.2;
const HORSE_RADIUS = 0.85;
const WALK_MAX_MS = 3.2;
const TROT_MAX_MS = 7.4;
const GALLOP_MAX_MS = 13.0; // ~46.8 km/h exhilarating desert gallop!
const HORSE_GLB_CANDIDATES = [
  '/models/horse.glb',
  '/models/akhal-teke_stallion_rigged_animated_free.glb',
];
const HORSE_TARGET_HEIGHT_M = 2.18;
/** Ratio of normalized horse Box3 height where the saddle cushion sits cleanly ON TOP of the back/withers */
const HORSE_SADDLE_HEIGHT_RATIO = 0.74;
/** Extra safety vertical clearance (meters) so hooves never clip under dune sand on slopes/troughs */
const HORSE_GROUND_CLEARANCE_M = 0.06;
/** 4-point footprint sampling offsets for smooth, accurate dune slope pitch/roll alignment */
const HORSE_FOOTPRINT_HALF_LEN = 1.05;
const HORSE_FOOTPRINT_HALF_WID = 0.42;
/** Clamped pitch/roll limits (~24 deg pitch, ~20 deg roll) so the horse never nosedives on steep dunes */
const HORSE_MAX_PITCH_RAD = 0.42;
const HORSE_MAX_ROLL_RAD = 0.35;

const REIN_SEGMENTS = 14;
const REIN_RADIAL_SEGMENTS = 6;
const REIN_RADIUS_M = 0.0085;

// Cached procedural PBR normal/roughness maps for pebbled saddle/bridle leather & silky Akhal-Teke horse coat
interface ProceduralPbrPair {
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
}
let cachedLeatherPbr: ProceduralPbrPair | null = null;
let cachedHorseCoatPbr: ProceduralPbrPair | null = null;

function createTiledPbrPair(
  size: number,
  repeatX: number,
  repeatY: number,
  strength: number,
  heightFn: (u: number, v: number, x: number, y: number) => { h: number; rough: number },
): ProceduralPbrPair {
  const heights = new Float32Array(size * size);
  const roughs = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const sample = heightFn(u, v, x, y);
      heights[y * size + x] = sample.h;
      roughs[y * size + x] = sample.rough;
    }
  }
  const nData = new Uint8Array(size * size * 4);
  const rData = new Uint8Array(size * size * 4);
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
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;
      const idx = (y * size + x) * 4;
      nData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      nData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nData[idx + 3] = 255;

      const rv = Math.round(clamp(roughs[y * size + x], 0.25, 0.98) * 255);
      rData[idx] = rv;
      rData[idx + 1] = rv;
      rData[idx + 2] = rv;
      rData[idx + 3] = 255;
    }
  }

  const configure = (tex: THREE.DataTexture): THREE.DataTexture => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    normalMap: configure(new THREE.DataTexture(nData, size, size, THREE.RGBAFormat)),
    roughnessMap: configure(new THREE.DataTexture(rData, size, size, THREE.RGBAFormat)),
  };
}

function getLeatherPbrMaps(): ProceduralPbrPair {
  if (cachedLeatherPbr) return cachedLeatherPbr;
  const hash = (x: number, y: number): number => {
    const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return h - Math.floor(h);
  };
  cachedLeatherPbr = createTiledPbrPair(128, 3, 3, 3.0, (u, v, x, y) => {
    const uR = u * Math.PI * 2;
    const vR = v * Math.PI * 2;
    // Fine pebbled Arabian saddle-leather grain + subtle crease variation
    const pebble =
      Math.sin(uR * 18 + Math.cos(vR * 14) * 1.1) * Math.cos(vR * 18 - Math.sin(uR * 12) * 0.9) * 0.35;
    const pore = (hash(x, y) - 0.5) * 0.28;
    const crease = Math.sin(uR * 4 + vR * 2) * 0.14;
    const h = pebble + pore + crease;
    return { h, rough: clamp(0.64 - h * 0.18, 0.44, 0.86) };
  });
  return cachedLeatherPbr;
}

function getHorseCoatPbrMaps(): ProceduralPbrPair {
  if (cachedHorseCoatPbr) return cachedHorseCoatPbr;
  const hash = (x: number, y: number): number => {
    const h = Math.sin(x * 91.3 + y * 241.9) * 43758.5453;
    return h - Math.floor(h);
  };
  cachedHorseCoatPbr = createTiledPbrPair(128, 5, 5, 2.2, (u, v, x, y) => {
    const uR = u * Math.PI * 2;
    const vR = v * Math.PI * 2;
    // Fine directional silky coat hair strands (gives Akhal-Teke horses their iconic golden sheen!)
    const strand = Math.sin(vR * 36 + Math.sin(uR * 6) * 0.6) * 0.28 + Math.cos(uR * 10 + vR * 24) * 0.14;
    const micro = (hash(x, y) - 0.5) * 0.18;
    const h = strand + micro;
    return { h, rough: clamp(0.56 - h * 0.16, 0.38, 0.78) };
  });
  return cachedHorseCoatPbr;
}

// Scratch vectors for zero-allocation per-frame curved rein tube updates
const reinTmpP = new THREE.Vector3();
const reinTmpT = new THREE.Vector3();
const reinTmpN = new THREE.Vector3();
const reinTmpB = new THREE.Vector3();
const reinTmpUp = new THREE.Vector3(0, 1, 0);
const reinTmpAltUp = new THREE.Vector3(1, 0, 0);

/**
 * Builds an anatomical dark-leather Arabian bridle/headstall (crownpiece, browband, cheekpieces,
 * noseband/cavesson, throatlatch, and two brass bit rings) in `DEF-head` local space so it follows
 * every head nod, chew, trot, and gallop animation on `/models/horse.glb`.
 */
function buildHorseBridle(): HorseBridleRig {
  const group = new THREE.Group();
  group.name = 'horse_leather_bridle';

  const leatherPbr = getLeatherPbrMaps();
  const leatherMat = new THREE.MeshStandardMaterial({
    color: '#341b0e',
    normalMap: leatherPbr.normalMap,
    normalScale: new THREE.Vector2(0.72, 0.72),
    roughnessMap: leatherPbr.roughnessMap,
    roughness: 0.68,
    metalness: 0.08,
    envMapIntensity: 0.9,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: '#c89b44',
    roughness: 0.28,
    metalness: 0.84,
    envMapIntensity: 1.4,
  });

  // 1. Noseband (Cavesson) wrapping cleanly around the horse's muzzle bridge (+Y runs poll -> muzzle)
  const nosebandGeo = new THREE.TorusGeometry(0.08, 0.0085, 7, 18);
  nosebandGeo.rotateX(Math.PI / 2);
  const noseband = new THREE.Mesh(nosebandGeo, leatherMat);
  noseband.position.set(0.004, 0.345, -0.052);
  noseband.scale.set(0.92, 1.0, 1.24);
  noseband.castShadow = true;
  group.add(noseband);

  // 2. Crownpiece / Headstall strap behind the ears + throatlatch under the jaw
  const crownGeo = new THREE.TorusGeometry(0.095, 0.0085, 7, 16, Math.PI * 1.12);
  const crown = new THREE.Mesh(crownGeo, leatherMat);
  crown.position.set(0, 0.035, 0.02);
  crown.rotation.x = Math.PI * 0.42;
  crown.rotation.z = -Math.PI * 0.06;
  crown.castShadow = true;
  group.add(crown);

  const throatGeo = new THREE.TorusGeometry(0.098, 0.007, 6, 16, Math.PI * 1.05);
  const throat = new THREE.Mesh(throatGeo, leatherMat);
  throat.position.set(0, 0.085, -0.02);
  throat.rotation.x = -Math.PI * 0.52;
  throat.rotation.z = Math.PI;
  group.add(throat);

  // 3. Browband curving cleanly across the forehead below the ears + subtle brass centerpiece
  const browGeo = new THREE.TorusGeometry(0.086, 0.0075, 6, 14, Math.PI * 0.92);
  const brow = new THREE.Mesh(browGeo, leatherMat);
  brow.position.set(0, 0.118, 0.048);
  brow.rotation.x = Math.PI * 0.48;
  brow.rotation.z = Math.PI * 0.04;
  group.add(brow);

  const browMedallion = new THREE.Mesh(new THREE.SphereGeometry(0.011, 8, 6), brassMat);
  browMedallion.position.set(0, 0.118, 0.132);
  browMedallion.scale.set(1.2, 0.9, 0.5);
  group.add(browMedallion);

  // 4. Left & right leather cheekpieces running along the cheeks down to the mouth bit rings
  const buildCheekStrap = (start: THREE.Vector3, end: THREE.Vector3): THREE.Mesh => {
    const dir = new THREE.Vector3().subVectors(end, start);
    const len = dir.length();
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.0075, 0.007, len, 6), leatherMat);
    mesh.position.copy(start).add(end).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    mesh.castShadow = true;
    return mesh;
  };

  const leftTop = new THREE.Vector3(-0.082, 0.055, 0.02);
  const rightTop = new THREE.Vector3(0.082, 0.055, 0.02);
  const leftBitPos = new THREE.Vector3(-0.068, 0.402, -0.116);
  const rightBitPos = new THREE.Vector3(0.076, 0.402, -0.116);

  group.add(buildCheekStrap(leftTop, leftBitPos));
  group.add(buildCheekStrap(rightTop, rightBitPos));

  // 5. Left & right brass bit rings + rein attachment anchors right at the mouth corners
  const bitRingGeo = new THREE.TorusGeometry(0.022, 0.0045, 7, 14);
  bitRingGeo.rotateY(Math.PI / 2);

  const leftRing = new THREE.Mesh(bitRingGeo, brassMat);
  leftRing.position.copy(leftBitPos);
  leftRing.castShadow = true;
  group.add(leftRing);

  const rightRing = new THREE.Mesh(bitRingGeo, brassMat);
  rightRing.position.copy(rightBitPos);
  rightRing.castShadow = true;
  group.add(rightRing);

  const bitAnchorLeft = new THREE.Object3D();
  bitAnchorLeft.name = 'bit_anchor_left';
  bitAnchorLeft.position.set(leftBitPos.x - 0.005, leftBitPos.y - 0.014, leftBitPos.z - 0.006);
  group.add(bitAnchorLeft);

  const bitAnchorRight = new THREE.Object3D();
  bitAnchorRight.name = 'bit_anchor_right';
  bitAnchorRight.position.set(rightBitPos.x + 0.005, rightBitPos.y - 0.014, rightBitPos.z - 0.006);
  group.add(bitAnchorRight);

  return { group, bitAnchorLeft, bitAnchorRight };
}

/**
 * Allocates a reusable curved 3D leather rein tube mesh (updated in-place every frame with zero GC).
 */
function createDynamicReinTube(name: string): DynamicReinMesh {
  const ringVerts = REIN_RADIAL_SEGMENTS;
  const vertCount = (REIN_SEGMENTS + 1) * ringVerts;
  const positions = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  for (let i = 0; i < REIN_SEGMENTS; i++) {
    const rowA = i * ringVerts;
    const rowB = (i + 1) * ringVerts;
    for (let j = 0; j < ringVerts; j++) {
      const nextJ = (j + 1) % ringVerts;
      const a = rowA + j;
      const b = rowA + nextJ;
      const c = rowB + nextJ;
      const d = rowB + j;
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);

  const leatherPbr = getLeatherPbrMaps();
  const mat = new THREE.MeshStandardMaterial({
    color: '#381e10',
    normalMap: leatherPbr.normalMap,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughnessMap: leatherPbr.roughnessMap,
    roughness: 0.66,
    metalness: 0.08,
    envMapIntensity: 0.85,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  return { mesh, geo, mat };
}

/**
 * Updates a pre-allocated leather rein tube along a smooth quadratic Bezier catenary `p0 -> p1 -> p2`.
 */
function updateReinTubeGeometry(
  rein: DynamicReinMesh,
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  p2: THREE.Vector3,
  radius = REIN_RADIUS_M,
): void {
  const posAttr = rein.geo.getAttribute('position') as THREE.BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const ringVerts = REIN_RADIAL_SEGMENTS;
  let ptr = 0;

  for (let i = 0; i <= REIN_SEGMENTS; i++) {
    const t = i / REIN_SEGMENTS;
    const omt = 1 - t;
    const w0 = omt * omt;
    const w1 = 2 * omt * t;
    const w2 = t * t;

    reinTmpP.set(
      w0 * p0.x + w1 * p1.x + w2 * p2.x,
      w0 * p0.y + w1 * p1.y + w2 * p2.y,
      w0 * p0.z + w1 * p1.z + w2 * p2.z,
    );

    reinTmpT.set(
      2 * omt * (p1.x - p0.x) + 2 * t * (p2.x - p1.x),
      2 * omt * (p1.y - p0.y) + 2 * t * (p2.y - p1.y),
      2 * omt * (p1.z - p0.z) + 2 * t * (p2.z - p1.z),
    );
    if (reinTmpT.lengthSq() < 1e-8) {
      reinTmpT.set(0, 0, 1);
    } else {
      reinTmpT.normalize();
    }

    const refUp = Math.abs(reinTmpT.y) > 0.94 ? reinTmpAltUp : reinTmpUp;
    reinTmpN.crossVectors(reinTmpT, refUp).normalize();
    reinTmpB.crossVectors(reinTmpT, reinTmpN).normalize();

    for (let j = 0; j < ringVerts; j++) {
      const ang = (j / ringVerts) * Math.PI * 2;
      const ca = Math.cos(ang) * radius;
      const sa = Math.sin(ang) * radius;
      arr[ptr++] = reinTmpP.x + reinTmpN.x * ca + reinTmpB.x * sa;
      arr[ptr++] = reinTmpP.y + reinTmpN.y * ca + reinTmpB.y * sa;
      arr[ptr++] = reinTmpP.z + reinTmpN.z * ca + reinTmpB.z * sa;
    }
  }

  posAttr.needsUpdate = true;
  rein.geo.computeVertexNormals();
}

/**
 * Builds a sleek, curved dark-leather Arabian desert saddle (NO green or rectangular boxes)
 * that contours cleanly over the horse's barrel with rounded flaps, pommel, cantle, and brass rings.
 */
function buildCurvedDesertSaddle(): THREE.Group {
  const saddle = new THREE.Group();
  saddle.name = 'curved_desert_leather_saddle';

  const leatherPbr = getLeatherPbrMaps();
  const darkLeatherMat = new THREE.MeshStandardMaterial({
    color: '#3c2011',
    normalMap: leatherPbr.normalMap,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: leatherPbr.roughnessMap,
    roughness: 0.66,
    metalness: 0.08,
    envMapIntensity: 0.92,
    side: THREE.DoubleSide,
  });
  const warmLeatherMat = new THREE.MeshStandardMaterial({
    color: '#5a321a',
    normalMap: leatherPbr.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: leatherPbr.roughnessMap,
    roughness: 0.72,
    metalness: 0.06,
    envMapIntensity: 0.88,
    side: THREE.DoubleSide,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: '#c29642',
    roughness: 0.28,
    metalness: 0.82,
    envMapIntensity: 1.4,
  });

  // Curved saddle tree hugging the upper cylindrical arch of the horse's back (aligned along Z)
  const archGeo = new THREE.CylinderGeometry(
    0.31,
    0.31,
    0.46,
    16,
    1,
    true,
    -Math.PI * 0.38,
    Math.PI * 0.76,
  );
  archGeo.rotateX(Math.PI / 2);
  const archMesh = new THREE.Mesh(archGeo, darkLeatherMat);
  archMesh.position.set(0, -0.3, 0.0);
  archMesh.castShadow = true;
  archMesh.receiveShadow = true;
  saddle.add(archMesh);

  // Subtle sculpted leather seat pad curving across the top ridge
  const seatGeo = new THREE.CapsuleGeometry(0.145, 0.24, 6, 12);
  seatGeo.rotateX(Math.PI / 2);
  seatGeo.scale(1.22, 0.36, 1.0);
  const seatMesh = new THREE.Mesh(seatGeo, warmLeatherMat);
  seatMesh.position.set(0, -0.015, 0.02);
  seatMesh.castShadow = true;
  saddle.add(seatMesh);

  // Curved front pommel & raised rear Arabian cantle (torus arcs)
  const cantleGeo = new THREE.TorusGeometry(0.15, 0.032, 8, 16, Math.PI);
  const cantleMesh = new THREE.Mesh(cantleGeo, darkLeatherMat);
  cantleMesh.position.set(0, 0.01, 0.21);
  cantleMesh.rotation.x = -0.35;
  cantleMesh.castShadow = true;
  saddle.add(cantleMesh);

  const pommelGeo = new THREE.TorusGeometry(0.135, 0.028, 8, 16, Math.PI);
  const pommelMesh = new THREE.Mesh(pommelGeo, darkLeatherMat);
  pommelMesh.position.set(0, 0.005, -0.17);
  pommelMesh.rotation.x = 0.28;
  pommelMesh.castShadow = true;
  saddle.add(pommelMesh);

  // Subtle dark-leather side flaps & brass stirrup rings
  const flapGeo = new THREE.CylinderGeometry(0.16, 0.12, 0.025, 12);
  flapGeo.rotateZ(Math.PI / 2);
  const ringGeo = new THREE.TorusGeometry(0.042, 0.01, 6, 12);
  for (const side of [-1, 1]) {
    const flap = new THREE.Mesh(flapGeo, warmLeatherMat);
    flap.position.set(side * 0.29, -0.22, -0.02);
    flap.rotation.z = side * 0.22;
    flap.scale.set(1, 1.45, 1.1);
    flap.castShadow = true;
    saddle.add(flap);

    const ring = new THREE.Mesh(ringGeo, brassMat);
    ring.position.set(side * 0.31, -0.36, -0.02);
    ring.rotation.y = Math.PI / 2;
    saddle.add(ring);
  }

  return saddle;
}

/**
 * Builds a high-craft articulated 3D Arabian desert horse facing -Z forward with grounded
 * hooves at y = 0, arched neck/head pivot, flowing mane & tail, embroidered Najdi saddle,
 * and 4 dual-joint legs ready for idle, walk, trot, and gallop animation.
 */
function buildArticulatedArabianHorse(spec: HorseCoatSpec): ProceduralHorseVisual {
  const group = new THREE.Group();
  const bodyPivot = new THREE.Group();
  group.add(bodyPivot);

  const coatPbr = getHorseCoatPbrMaps();
  const leatherPbr = getLeatherPbrMaps();
  const coatMat = new THREE.MeshStandardMaterial({
    color: spec.coatHex,
    normalMap: coatPbr.normalMap,
    normalScale: new THREE.Vector2(0.42, 0.42),
    roughnessMap: coatPbr.roughnessMap,
    roughness: 0.68,
    metalness: 0.06,
    envMapIntensity: 0.9,
  });
  const maneMat = new THREE.MeshStandardMaterial({
    color: spec.maneHex,
    roughness: 0.84,
    metalness: 0.02,
  });
  const muzzleMat = new THREE.MeshStandardMaterial({
    color: spec.muzzleHex,
    roughness: 0.76,
    metalness: 0.04,
  });
  const hoofMat = new THREE.MeshStandardMaterial({
    color: '#1b1816',
    roughness: 0.52,
    metalness: 0.14,
  });
  const leatherMat = new THREE.MeshStandardMaterial({
    color: '#4a2815',
    normalMap: leatherPbr.normalMap,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughnessMap: leatherPbr.roughnessMap,
    roughness: 0.68,
    metalness: 0.08,
    envMapIntensity: 0.88,
  });
  const whiteMat = new THREE.MeshStandardMaterial({
    color: '#f5f0e6',
    roughness: 0.8,
  });

  // 1. Muscular barrel torso + broad chest + rounded hindquarters (nose faces -Z)
  const barrel = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.94, 7, 14), coatMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.scale.set(0.88, 1.0, 1.06);
  barrel.position.set(0, 1.18, 0.02);
  barrel.castShadow = true;
  barrel.receiveShadow = true;
  bodyPivot.add(barrel);

  const chest = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), coatMat);
  chest.scale.set(0.88, 1.06, 1.05);
  chest.position.set(0, 1.2, -0.52);
  chest.castShadow = true;
  bodyPivot.add(chest);

  const croup = new THREE.Mesh(new THREE.SphereGeometry(0.33, 12, 10), coatMat);
  croup.scale.set(0.92, 1.02, 1.12);
  croup.position.set(0, 1.21, 0.56);
  croup.castShadow = true;
  bodyPivot.add(croup);

  // 2. Curved dark-leather desert saddle on procedural fallback horse (no green/rectangular box)
  const procSaddle = buildCurvedDesertSaddle();
  procSaddle.position.set(0, 1.54, 0.04);
  bodyPivot.add(procSaddle);

  // Exact saddle cushion anchor for seated rider placement
  const saddleAnchor = new THREE.Object3D();
  saddleAnchor.position.set(0, 1.56, 0.04);
  bodyPivot.add(saddleAnchor);

  // 3. Arched Arabian neck, head, tapered muzzle, ears, mane & bridle
  const neckPivot = new THREE.Group();
  neckPivot.position.set(0, 1.32, -0.64);
  bodyPivot.add(neckPivot);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.24, 0.78, 10), coatMat);
  neck.position.set(0, 0.28, -0.2);
  neck.rotation.x = 0.62;
  neck.castShadow = true;
  neckPivot.add(neck);

  // Flowing mane crest along top of neck
  const mane = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.72, 0.18), maneMat);
  mane.position.set(0, 0.34, -0.12);
  mane.rotation.x = 0.62;
  neckPivot.add(mane);

  // Head & sculpted Arabian dish muzzle
  const skull = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.26, 0.38), coatMat);
  skull.position.set(0, 0.62, -0.45);
  skull.rotation.x = 0.42;
  skull.castShadow = true;
  neckPivot.add(skull);

  const muzzle = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.17, 0.3), muzzleMat);
  muzzle.position.set(0, 0.51, -0.68);
  muzzle.rotation.x = 0.55;
  muzzle.castShadow = true;
  neckPivot.add(muzzle);

  if (spec.hasWhiteBlaze) {
    const blaze = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.03, 0.34), whiteMat);
    blaze.position.set(0, 0.64, -0.58);
    blaze.rotation.x = 0.48;
    neckPivot.add(blaze);
  }

  // Alert Arabian ears + bridle cheekpieces
  const earGeo = new THREE.ConeGeometry(0.04, 0.16, 6);
  for (const ex of [-0.08, 0.08]) {
    const ear = new THREE.Mesh(earGeo, coatMat);
    ear.position.set(ex, 0.78, -0.36);
    ear.rotation.x = -0.15;
    ear.rotation.z = -ex * 1.4;
    neckPivot.add(ear);
  }

  const bridle = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.015, 6, 12), leatherMat);
  bridle.position.set(0, 0.52, -0.66);
  bridle.rotation.x = 0.52;
  neckPivot.add(bridle);

  const procHeadstall = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.012, 6, 12), leatherMat);
  procHeadstall.position.set(0, 0.67, -0.43);
  procHeadstall.rotation.x = 0.32;
  neckPivot.add(procHeadstall);

  const procBitMat = new THREE.MeshStandardMaterial({
    color: '#c89b44',
    roughness: 0.34,
    metalness: 0.76,
  });
  const procBitGeo = new THREE.TorusGeometry(0.024, 0.005, 6, 12);
  procBitGeo.rotateY(Math.PI / 2);

  const procBitLeft = new THREE.Mesh(procBitGeo, procBitMat);
  procBitLeft.position.set(-0.095, 0.49, -0.66);
  neckPivot.add(procBitLeft);
  const bitAnchorLeft = new THREE.Object3D();
  bitAnchorLeft.position.set(-0.095, 0.49, -0.65);
  neckPivot.add(bitAnchorLeft);

  const procBitRight = new THREE.Mesh(procBitGeo, procBitMat);
  procBitRight.position.set(0.095, 0.49, -0.66);
  neckPivot.add(procBitRight);
  const bitAnchorRight = new THREE.Object3D();
  bitAnchorRight.position.set(0.095, 0.49, -0.65);
  neckPivot.add(bitAnchorRight);

  // 4. Flowing Animated Tail
  const tailPivot = new THREE.Group();
  tailPivot.position.set(0, 1.32, 0.86);
  bodyPivot.add(tailPivot);

  const tailUpper = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.08, 0.52, 7), maneMat);
  tailUpper.position.set(0, -0.22, 0.14);
  tailUpper.rotation.x = -0.52;
  tailUpper.castShadow = true;
  const tailLower = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.55, 7), maneMat);
  tailLower.position.set(0, -0.62, 0.25);
  tailLower.rotation.x = Math.PI;
  tailLower.castShadow = true;
  tailPivot.add(tailUpper, tailLower);

  // 5. Four Articulated Dual-Joint Legs (ground contact at y = 0)
  const legs: ArticulatedHorseLeg[] = [];
  const legPlacements: Array<{ x: number; z: number; isFront: boolean; isLeft: boolean }> = [
    { x: -0.19, z: -0.56, isFront: true, isLeft: true },
    { x: 0.19, z: -0.56, isFront: true, isLeft: false },
    { x: -0.2, z: 0.58, isFront: false, isLeft: true },
    { x: 0.2, z: 0.58, isFront: false, isLeft: false },
  ];

  const upperFrontGeo = new THREE.CylinderGeometry(0.085, 0.062, 0.52, 8);
  const upperRearGeo = new THREE.CylinderGeometry(0.11, 0.068, 0.54, 8);
  const lowerGeo = new THREE.CylinderGeometry(0.052, 0.042, 0.48, 8);
  const hoofGeo = new THREE.CylinderGeometry(0.054, 0.064, 0.09, 8);

  for (const lp of legPlacements) {
    const upperPivot = new THREE.Group();
    upperPivot.position.set(lp.x, 1.02, lp.z);
    bodyPivot.add(upperPivot);

    const upperMesh = new THREE.Mesh(lp.isFront ? upperFrontGeo : upperRearGeo, coatMat);
    upperMesh.position.y = -0.25;
    upperMesh.castShadow = true;
    upperPivot.add(upperMesh);

    const lowerPivot = new THREE.Group();
    lowerPivot.position.set(0, -0.5, 0);
    upperPivot.add(lowerPivot);

    const lowerMesh = new THREE.Mesh(lowerGeo, coatMat);
    lowerMesh.position.y = -0.24;
    lowerMesh.castShadow = true;
    lowerPivot.add(lowerMesh);

    const hoof = new THREE.Mesh(hoofGeo, hoofMat);
    hoof.position.y = -0.475;
    hoof.castShadow = true;
    lowerPivot.add(hoof);

    legs.push({
      upperPivot,
      lowerPivot,
      isFront: lp.isFront,
      isLeft: lp.isLeft,
    });
  }

  return { group, bodyPivot, neckPivot, tailPivot, legs, saddleAnchor, bitAnchorLeft, bitAnchorRight };
}

/**
 * Manages the interactive Arabian Desert Stable horses:
 * - Spawns 4 distinct horses in/around the stable corral (with optional `/models/horse.glb` support & clean procedural fallback)
 * - Full walk/trot/gallop riding physics, stamina bar, terrain-following pitch/roll, dust puffs & solid collisions
 * - Clean local mounting/dismounting & online Firestore multiplayer remote-rider sync
 */
/**
 * Lightweight procedural WebAudio horse panic cue (occasional subtle snort / whinny during
 * sandstorms & tornadoes with a strict cooldown so audio never spams).
 */
class HorsePanicAudioCue {
  private ctx: AudioContext | null = null;
  private unlocked = false;
  private disposed = false;
  private cooldown = 2.0;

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

  private ensureContext(): AudioContext | null {
    if (this.disposed || !this.unlocked || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public tick(dt: number, maxPanic: number, nearestPanicDist: number, audioEnabled: boolean): void {
    if (this.disposed) return;
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (!audioEnabled || maxPanic < 0.34 || nearestPanicDist > 92 || this.cooldown > 0) return;

    const ctx = this.ensureContext();
    if (!ctx) return;

    const distAtten = clamp(1 - nearestPanicDist / 92, 0.15, 1.0);
    const vol = clamp(maxPanic * distAtten, 0.15, 1.0);
    const now = ctx.currentTime;

    try {
      if (Math.random() < 0.55) {
        // Subtle nervous horse snort / blow (short filtered noise burst)
        const dur = 0.28;
        const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < len; i++) {
          const env = Math.sin((i / len) * Math.PI);
          ch[i] = (Math.random() * 2 - 1) * env * 0.7;
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;

        const filt = ctx.createBiquadFilter();
        filt.type = 'bandpass';
        filt.frequency.setValueAtTime(720, now);
        filt.frequency.exponentialRampToValueAtTime(310, now + dur);
        filt.Q.value = 1.6;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.085 * vol, now + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

        src.connect(filt);
        filt.connect(gain);
        gain.connect(ctx.destination);
        src.start(now);
        src.stop(now + dur + 0.02);
      } else {
        // Subtle panicked Arabian whinny (vibrato formant sweep)
        const dur = 0.62;
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(640, now);
        osc.frequency.exponentialRampToValueAtTime(980, now + 0.14);
        osc.frequency.exponentialRampToValueAtTime(480, now + dur);

        const vib = ctx.createOscillator();
        vib.frequency.value = 15.5;
        const vibGain = ctx.createGain();
        vibGain.gain.value = 42;
        vib.connect(vibGain);
        vibGain.connect(osc.frequency);

        const formant = ctx.createBiquadFilter();
        formant.type = 'bandpass';
        formant.frequency.setValueAtTime(1180, now);
        formant.frequency.exponentialRampToValueAtTime(760, now + dur);
        formant.Q.value = 3.2;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.065 * vol, now + 0.08);
        gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

        osc.connect(formant);
        formant.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        vib.start(now);
        osc.stop(now + dur + 0.03);
        vib.stop(now + dur + 0.03);
      }
    } catch {
      // Ignore WebAudio restrictions cleanly
    }

    // Strict cooldown (8..15s) so panicked whinnies/snorts never spam
    this.cooldown = 8.0 + Math.random() * 7.0;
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
    }
  }
}

export class DesertHorseSystem {
  private readonly scene: THREE.Scene;
  private readonly horses: DesertHorseEntity[] = [];
  private readonly dustPuffs: HoofDustPuff[] = [];
  private readonly dustGeo: THREE.SphereGeometry;
  private readonly contactAoGeo: THREE.PlaneGeometry;
  private contactAoScale = 1.0;
  private readonly panicAudio = new HorsePanicAudioCue();

  private mountedHorse: DesertHorseEntity | null = null;
  private nearbyHorse: DesertHorseEntity | null = null;
  private nearbyHorseDist = Infinity;

  private toastMessage: string | null = null;
  private toastTimer = 0;
  private isDisposed = false;

  private readonly tmpSaddlePos = new THREE.Vector3();
  private readonly tmpSaddleQuat = new THREE.Quaternion();
  private readonly tmpSpineWorld = new THREE.Vector3();
  private readonly tmpBitLeft = new THREE.Vector3();
  private readonly tmpBitRight = new THREE.Vector3();
  private readonly tmpReinCtrl = new THREE.Vector3();
  private readonly tmpPommelLeft = new THREE.Vector3();
  private readonly tmpPommelRight = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.dustGeo = new THREE.SphereGeometry(0.16, 6, 6);
    this.contactAoGeo = new THREE.PlaneGeometry(1.55, 2.75);
    this.contactAoGeo.rotateX(-Math.PI / 2);
    this.spawnStableHorses();
    this.tryLoadOptionalHorseGlb();
  }

  private spawnStableHorses(): void {
    const cosY = Math.cos(STABLE_ZONE.yaw);
    const sinY = Math.sin(STABLE_ZONE.yaw);

    for (const spec of ARABIAN_HORSE_SPECS) {
      // Transform STABLE_ZONE local corral offset to world XZ
      const wx = STABLE_ZONE.x + spec.localX * cosY + spec.localZ * sinY;
      const wz = STABLE_ZONE.z - spec.localX * sinY + spec.localZ * cosY;
      const heading = STABLE_ZONE.yaw + spec.localYaw;
      const initFoot = this.sampleHorseFootprintGround(wx, wz, heading);
      const wy = initFoot.groundY;

      const root = new THREE.Group();
      root.name = `arabian_horse_${spec.id}`;
      root.position.set(wx, wy, wz);
      root.rotation.order = 'YXZ';
      root.rotation.y = heading;

      const tiltGroup = new THREE.Group();
      tiltGroup.rotation.order = 'YXZ';
      tiltGroup.rotation.set(initFoot.pitch, 0, initFoot.roll);
      root.add(tiltGroup);

      // Subtle ray-traced-style ground contact AO darkening beneath hooves & belly
      const contactAoMat = new THREE.MeshBasicMaterial({
        map: getContactAoTexture(),
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      });
      const contactAoMesh = new THREE.Mesh(this.contactAoGeo, contactAoMat);
      contactAoMesh.position.set(0, 0.03, 0.02);
      contactAoMesh.renderOrder = 2;
      tiltGroup.add(contactAoMesh);

      const procedural = buildArticulatedArabianHorse(spec);
      tiltGroup.add(procedural.group);

      // Dedicated saddle mount socket directly on tiltGroup (stays active when procedural horse hides for GLB!)
      const saddleAnchor = new THREE.Object3D();
      saddleAnchor.name = `saddle_anchor_${spec.id}`;
      saddleAnchor.position.set(0, 1.6, 0.02);
      tiltGroup.add(saddleAnchor);

      const leftRein = createDynamicReinTube(`horse_rein_left_${spec.id}`);
      const rightRein = createDynamicReinTube(`horse_rein_right_${spec.id}`);
      this.scene.add(leftRein.mesh, rightRein.mesh);

      this.scene.add(root);

      this.horses.push({
        spec,
        x: wx,
        y: wy,
        z: wz,
        heading,
        pitch: initFoot.pitch,
        roll: initFoot.roll,
        speedMs: 0,
        stamina: 1,
        exhausted: false,
        gait: 'idle',
        animPhase: Math.random() * Math.PI * 2,
        idlePhase: Math.random() * Math.PI * 2,
        homeX: wx,
        homeZ: wz,
        wanderTargetX: wx,
        wanderTargetZ: wz,
        wanderTimer: 2 + Math.random() * 4,
        panicLevel: 0,
        panicJitterPhase: Math.random() * Math.PI * 2,
        panicSidestepTimer: 1.5 + Math.random() * 1.5,
        panicSidestepDir: 1,
        rearPulse: 0,
        spookToastSent: false,
        glbBaseScale: 1,
        remoteRiderId: null,
        remoteTargetPos: new THREE.Vector3(wx, wy, wz),
        remoteTargetYaw: heading,
        remoteSpeedMs: 0,
        root,
        tiltGroup,
        contactAoMat,
        procedural,
        glbWrap: null,
        spineBone: null,
        bitAnchorLeft: procedural.bitAnchorLeft,
        bitAnchorRight: procedural.bitAnchorRight,
        leftRein,
        rightRein,
        baseSaddleHeightY: 1.58,
        baseSaddleOffsetZ: 0.02,
        baseSpineLocalY: null,
        mixer: null,
        idleAction: null,
        trotAction: null,
        gallopAction: null,
        idleWeight: 1,
        trotWeight: 0,
        gallopWeight: 0,
        saddleAnchor,
      });
    }
  }

  /**
   * Loads the rigged/animated horse GLB (`/models/horse.glb` or fallback Akhal-Teke filename),
   * normalizes scale & ground contact (`min.y = 0`), binds embedded idle/trot/gallop clips
   * with smooth crossfading, and links `DEF-spine_02` to the live `saddleAnchor` socket.
   */
  private tryLoadOptionalHorseGlb(): void {
    if (typeof fetch !== 'function') return;

    const resolveAsset = async (): Promise<CachedGltfAsset | null> => {
      for (const url of HORSE_GLB_CANDIDATES) {
        try {
          const res = await fetch(url, { method: 'HEAD' });
          const ct = res.headers.get('content-type') ?? '';
          if (!res.ok || ct.includes('text/html')) continue;
          const loaded = await loadCachedGltf(url);
          if (loaded) return loaded;
        } catch {
          // Try next candidate or fall back cleanly to procedural horses
        }
      }
      return null;
    };

    void resolveAsset().then((asset) => {
      if (!asset || this.isDisposed) return;

      for (const h of this.horses) {
        try {
          const cloned = cloneSkinned(asset.scene) as THREE.Group;
          // Akhal-Teke stallion head faces +Z -> rotate PI so front faces -Z forward
          cloned.rotation.y = Math.PI;
          let spineBone: THREE.Object3D | null = null;
          let headBone: THREE.Object3D | null = null;

          cloned.traverse((n) => {
            n.visible = true;
            if (n instanceof THREE.Bone || n.type === 'Bone') {
              if (!spineBone && /spine_02|spine2|^spine$/i.test(n.name)) {
                spineBone = n;
              }
              if (!headBone && /def-head|^head(_\d+)?$/i.test(n.name)) {
                headBone = n;
              }
            }
            if (n instanceof THREE.Mesh) {
              n.castShadow = true;
              n.receiveShadow = true;
              n.frustumCulled = false; // Prevent SkinnedMesh bounding-sphere culling glitches
              // Upgrade Akhal-Teke coat PBR (fine silky hair normalMap + sheen roughnessMap + distinct coat tint)
              const tintHex = h.spec.glbCoatTintHex;
              const coatPbr = getHorseCoatPbrMaps();
              const mats = Array.isArray(n.material) ? n.material : [n.material];
              const nextMats = mats.map((m) => {
                if (
                  m instanceof THREE.MeshStandardMaterial &&
                  /akhal_teke|coat|body/i.test(m.name) &&
                  !/eye|tongue/i.test(m.name)
                ) {
                  const isHairOrMane = /hair|mane|tail/i.test(m.name);
                  // Upgrade horse coat & ears/mane to MeshPhysicalMaterial with silky sheen & warm sunset translucency
                  const phys = new THREE.MeshPhysicalMaterial({
                    name: m.name,
                    color:
                      !isHairOrMane && tintHex && tintHex.toLowerCase() !== '#ffffff'
                        ? new THREE.Color(tintHex)
                        : m.color.clone(),
                    map: m.map,
                    normalMap: m.normalMap ?? coatPbr.normalMap,
                    normalScale: m.normalMap ? m.normalScale.clone() : new THREE.Vector2(0.42, 0.42),
                    roughnessMap: m.roughnessMap ?? coatPbr.roughnessMap,
                    roughness: isHairOrMane ? 0.76 : 0.62,
                    metalness: isHairOrMane ? 0.03 : 0.08,
                    envMapIntensity: isHairOrMane ? 0.65 : 0.96,
                    sheen: isHairOrMane ? 0.52 : 0.38,
                    sheenColor: new THREE.Color('#ffd39b'),
                    sheenRoughness: isHairOrMane ? 0.64 : 0.52,
                    emissive: new THREE.Color('#5a2d12'),
                    emissiveIntensity: isHairOrMane ? 0.08 : 0.04,
                    alphaTest: m.alphaTest,
                    transparent: m.transparent,
                    opacity: m.opacity,
                    side: m.side,
                  });
                  phys.needsUpdate = true;
                  return phys;
                }
                return m;
              });
              n.material = Array.isArray(n.material) ? nextMats : nextMats[0];
            }
          });

          const wrap = new THREE.Group();
          wrap.name = `horse_glb_${h.spec.id}`;
          wrap.add(cloned);
          wrap.updateMatrixWorld(true);

          const b = new THREE.Box3().setFromObject(wrap);
          const s = b.getSize(new THREE.Vector3());
          const c = b.getCenter(new THREE.Vector3());
          if (s.y > 0.05) {
            const sc = HORSE_TARGET_HEIGHT_M / s.y;
            wrap.scale.setScalar(sc);
            wrap.position.set(-c.x * sc, -b.min.y * sc, -c.z * sc);
            h.glbBaseScale = sc;
          }
          wrap.updateMatrixWorld(true);

          // Compute saddle back height directly from the normalized horse's actual Box3
          // so the rider always sits visibly ON TOP of the withers/back regardless of GLB bone scale
          const normalizedBox = new THREE.Box3().setFromObject(wrap);
          const normalizedSize = normalizedBox.getSize(new THREE.Vector3());
          const normalizedCenter = normalizedBox.getCenter(new THREE.Vector3());
          const boxSaddleY = clamp(
            normalizedBox.min.y + normalizedSize.y * HORSE_SADDLE_HEIGHT_RATIO,
            1.52,
            1.78,
          );
          h.baseSaddleHeightY = boxSaddleY;
          h.baseSaddleOffsetZ = normalizedCenter.z + 0.02;
          h.baseSpineLocalY = null;

          // Attach a curved dark-leather Arabian desert saddle cleanly contoured to the stallion's back (no green box!)
          const existingSaddle = h.saddleAnchor.getObjectByName('curved_desert_leather_saddle');
          if (!existingSaddle) {
            const curvedSaddle = buildCurvedDesertSaddle();
            h.saddleAnchor.add(curvedSaddle);
          }

          // Bind all embedded GLB animation clips (Chewing/Idle, Trot/Walk, Run_Gallop)
          if (asset.animations.length > 0) {
            const mixer = new THREE.AnimationMixer(cloned);
            const clips = asset.animations;
            const idleClip =
              clips.find((cl) => /chew|idle|stand|breath|graze/i.test(cl.name)) ?? clips[0];
            const gallopClip =
              clips.find((cl) => /gallop|run|sprint|canter/i.test(cl.name)) ??
              clips.find((cl) => cl !== idleClip) ??
              clips[0];
            const trotClip =
              clips.find((cl) => /trot|walk|jog/i.test(cl.name)) ??
              clips.find((cl) => cl !== idleClip && cl !== gallopClip) ??
              gallopClip;

            const idleAction = idleClip ? mixer.clipAction(idleClip) : null;
            const trotAction = trotClip ? mixer.clipAction(trotClip) : null;
            const gallopAction = gallopClip ? mixer.clipAction(gallopClip) : null;

            if (idleAction) {
              idleAction.enabled = true;
              idleAction.setEffectiveWeight(1);
              idleAction.time = (h.idlePhase % 5) * 1.1;
              idleAction.play();
            }
            if (trotAction && trotAction !== idleAction) {
              trotAction.enabled = true;
              trotAction.setEffectiveWeight(0);
              trotAction.play();
            }
            if (gallopAction && gallopAction !== idleAction && gallopAction !== trotAction) {
              gallopAction.enabled = true;
              gallopAction.setEffectiveWeight(0);
              gallopAction.play();
            }

            h.mixer = mixer;
            h.idleAction = idleAction;
            h.trotAction = trotAction;
            h.gallopAction = gallopAction;
            h.idleWeight = 1;
            h.trotWeight = 0;
            h.gallopWeight = 0;
          }

          // Attach anatomical dark-leather bridle & brass bit rings directly to DEF-head so it tracks head movement!
          if (headBone) {
            const bridleRig = buildHorseBridle();
            (headBone as THREE.Object3D).add(bridleRig.group);
            h.bitAnchorLeft = bridleRig.bitAnchorLeft;
            h.bitAnchorRight = bridleRig.bitAnchorRight;
          }

          h.tiltGroup.add(wrap);
          h.glbWrap = wrap;
          h.spineBone = spineBone;
          h.procedural.group.visible = false;
        } catch (err) {
          console.warn(`[desert-offroad] Failed to mount horse GLB on ${h.spec.id}:`, err);
        }
      }
    });
  }

  private showToast(msg: string, duration = 3.0): void {
    this.toastMessage = msg;
    this.toastTimer = duration;
  }

  public isMounted(): boolean {
    return this.mountedHorse !== null;
  }

  public setContactAoScale(scale: number): void {
    this.contactAoScale = clamp(scale, 0.2, 1.25);
    for (const h of this.horses) {
      h.contactAoMat.opacity = 0.48 * this.contactAoScale;
    }
  }

  public getMountedHorseId(): string | null {
    return this.mountedHorse?.spec.id ?? null;
  }

  public getMountedHorseState(): {
    x: number;
    y: number;
    z: number;
    heading: number;
    speedMs: number;
    gait: HorseGait;
    panicLevel: number;
  } | null {
    const h = this.mountedHorse;
    if (!h) return null;
    return {
      x: h.x,
      y: h.y,
      z: h.z,
      heading: h.heading,
      speedMs: h.speedMs,
      gait: h.gait,
      panicLevel: h.panicLevel,
    };
  }

  public getMountedSyncSnapshot(): MountedHorseSyncState | null {
    const h = this.mountedHorse;
    if (!h) return null;
    return {
      horseId: h.spec.id,
      x: h.x,
      y: h.y,
      z: h.z,
      yaw: h.heading,
      speedMs: h.speedMs,
      gait: h.gait,
    };
  }

  /**
   * Syncs the dedicated saddleAnchor socket cleanly ON TOP of the horse's normalized Box3 back
   * height plus real-time relative vertical gallop bob from the animated spine bone (or procedural body).
   */
  private syncHorseSaddleSocket(h: DesertHorseEntity): void {
    h.root.updateMatrixWorld(true);
    if (h.glbWrap) {
      let bobY = 0;
      if (h.spineBone) {
        h.spineBone.getWorldPosition(this.tmpSpineWorld);
        h.tiltGroup.worldToLocal(this.tmpSpineWorld);
        if (Number.isFinite(this.tmpSpineWorld.y)) {
          if (h.baseSpineLocalY === null) {
            h.baseSpineLocalY = this.tmpSpineWorld.y;
          }
          bobY = clamp(this.tmpSpineWorld.y - h.baseSpineLocalY, -0.09, 0.14);
        }
      }
      h.saddleAnchor.position.set(0, h.baseSaddleHeightY + bobY, h.baseSaddleOffsetZ);
    } else {
      // Procedural horse fallback: mirror animated bodyPivot vertical gallop bob
      h.saddleAnchor.position.set(0, h.baseSaddleHeightY + h.procedural.bodyPivot.position.y, 0.04);
    }
    h.saddleAnchor.updateMatrixWorld(true);
  }

  /** Returns the world-space saddle transform of any horse (for seating local or remote riders cleanly) */
  public getHorseSaddleWorldTransform(
    horseId: string,
    outPos: THREE.Vector3,
    outQuat: THREE.Quaternion,
  ): boolean {
    const h = this.horses.find((e) => e.spec.id === horseId);
    if (!h) return false;
    this.syncHorseSaddleSocket(h);
    h.saddleAnchor.getWorldPosition(outPos);
    h.tiltGroup.getWorldQuaternion(outQuat);
    return true;
  }

  /** Returns world-space saddle transform + pitch/speed for the currently locally mounted horse */
  public getMountedSaddlePose(): {
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    heading: number;
    pitch: number;
    speedRatio: number;
  } | null {
    if (!this.mountedHorse) return null;
    this.getHorseSaddleWorldTransform(
      this.mountedHorse.spec.id,
      this.tmpSaddlePos,
      this.tmpSaddleQuat,
    );
    return {
      pos: this.tmpSaddlePos,
      quat: this.tmpSaddleQuat,
      heading: this.mountedHorse.heading,
      pitch: this.mountedHorse.pitch,
      speedRatio: clamp(Math.abs(this.mountedHorse.speedMs) / GALLOP_MAX_MS, 0, 1),
    };
  }

  /**
   * Updates both curved 3D leather rein tubes for a horse from its live bridle bit rings to the
   * provided left & right target world positions (rider hands when mounted, saddle pommel when idle),
   * flexing naturally with speed, gallop bounce, and steering turns while sweeping clear of the neck.
   */
  private updateHorseReinsGeometry(
    h: DesertHorseEntity,
    leftEndWorld: THREE.Vector3,
    rightEndWorld: THREE.Vector3,
    steer: number,
    isMounted: boolean,
  ): void {
    h.root.updateMatrixWorld(true);
    h.bitAnchorLeft.getWorldPosition(this.tmpBitLeft);
    h.bitAnchorRight.getWorldPosition(this.tmpBitRight);

    if (
      !Number.isFinite(this.tmpBitLeft.x) ||
      !Number.isFinite(this.tmpBitRight.x) ||
      !Number.isFinite(leftEndWorld.x) ||
      !Number.isFinite(rightEndWorld.x)
    ) {
      return;
    }

    const speedRatio = clamp(Math.abs(h.speedMs) / GALLOP_MAX_MS, 0, 1);
    const clampedSteer = clamp(steer, -1, 1);
    const cosH = Math.cos(h.heading);
    const sinH = Math.sin(h.heading);
    // Horse right (+X) in world XZ
    const rightX = cosH;
    const rightZ = -sinH;

    const panicTremor =
      isMounted && h.panicLevel > 0.15
        ? Math.sin(h.idlePhase * 19.0 + h.panicJitterPhase) * 0.022 * h.panicLevel
        : 0;
    const bounce = isMounted && speedRatio > 0.05 ? Math.sin(h.animPhase) * 0.032 * speedRatio : 0;
    const baseSag = isMounted ? 0.145 - speedRatio * 0.065 - h.panicLevel * 0.03 : 0.21;
    // Steering left (+1) pulls the left rein tauter and eases the right rein; steering right (-1) reverses
    const leftSag = clamp(baseSag - clampedSteer * 0.055 + bounce + panicTremor, 0.035, 0.24);
    const rightSag = clamp(baseSag + clampedSteer * 0.055 - bounce - panicTremor, 0.035, 0.24);

    // Sweep midpoint slightly outward along each side of the horse's neck so reins never clip through the mane
    const sideSweep = isMounted ? 0.105 : 0.125;

    // Left rein (bit left -> rider left hand)
    this.tmpReinCtrl
      .copy(this.tmpBitLeft)
      .lerp(leftEndWorld, 0.46)
      .addScaledVector(reinTmpUp, -leftSag);
    this.tmpReinCtrl.x -= rightX * (sideSweep + Math.max(0, clampedSteer) * 0.03);
    this.tmpReinCtrl.z -= rightZ * (sideSweep + Math.max(0, clampedSteer) * 0.03);
    updateReinTubeGeometry(h.leftRein, this.tmpBitLeft, this.tmpReinCtrl, leftEndWorld);

    // Right rein (bit right -> rider right hand)
    this.tmpReinCtrl
      .copy(this.tmpBitRight)
      .lerp(rightEndWorld, 0.46)
      .addScaledVector(reinTmpUp, -rightSag);
    this.tmpReinCtrl.x += rightX * (sideSweep + Math.max(0, -clampedSteer) * 0.03);
    this.tmpReinCtrl.z += rightZ * (sideSweep + Math.max(0, -clampedSteer) * 0.03);
    updateReinTubeGeometry(h.rightRein, this.tmpBitRight, this.tmpReinCtrl, rightEndWorld);
  }

  /** Connects the locally mounted horse's leather reins directly to the rider's posed hands */
  public updateMountedReins(
    leftHandWorld: THREE.Vector3,
    rightHandWorld: THREE.Vector3,
    steer = 0,
  ): void {
    if (!this.mountedHorse) return;
    this.updateHorseReinsGeometry(this.mountedHorse, leftHandWorld, rightHandWorld, steer, true);
  }

  /** Connects a remotely ridden horse's leather reins directly to the online teammate's hands */
  public updateRemoteHorseReins(
    horseId: string,
    leftHandWorld: THREE.Vector3,
    rightHandWorld: THREE.Vector3,
    steer = 0,
  ): void {
    const h = this.horses.find((e) => e.spec.id === horseId);
    if (!h || h === this.mountedHorse) return;
    this.updateHorseReinsGeometry(h, leftHandWorld, rightHandWorld, steer, true);
  }

  /** Drapes an unmounted horse's leather reins naturally from its bridle bit rings onto the saddle pommel */
  private updateIdleHorseReins(h: DesertHorseEntity): void {
    this.tmpPommelLeft.set(-0.055, 0.035, -0.155);
    this.tmpPommelRight.set(0.055, 0.035, -0.155);
    h.saddleAnchor.localToWorld(this.tmpPommelLeft);
    h.saddleAnchor.localToWorld(this.tmpPommelRight);
    this.updateHorseReinsGeometry(h, this.tmpPommelLeft, this.tmpPommelRight, 0, false);
  }

  public getNearbyHorseInfo(): { id: string; nameAr: string; distM: number; occupied: boolean } | null {
    if (!this.nearbyHorse) return null;
    return {
      id: this.nearbyHorse.spec.id,
      nameAr: this.nearbyHorse.spec.nameAr,
      distM: this.nearbyHorseDist,
      occupied: this.nearbyHorse.remoteRiderId !== null,
    };
  }

  /** Attempts to mount the nearest available horse while on foot, or dismount safely beside the horse */
  public toggleMount(
    onFoot: OnFootState,
  ): {
    action: 'mounted' | 'dismounted' | 'none';
    exitPos?: { x: number; y: number; z: number; yaw: number };
  } {
    if (this.mountedHorse) {
      const h = this.mountedHorse;
      const rightX = Math.cos(h.heading);
      const rightZ = -Math.sin(h.heading);
      // Try left dismount side first, then right side if blocked by rock or workshop wall
      const isSpotBlocked = (sx: number, sz: number): boolean => {
        if (DESERT_ROCKS.some((r) => Math.hypot(sx - r.x, sz - r.z) < r.radius + 0.85)) return true;
        return WORKSHOP_WALL_OBSTACLES.some((box) => {
          const dx = sx - box.cx;
          const dz = sz - box.cz;
          const cosY = Math.cos(box.yaw);
          const sinY = Math.sin(box.yaw);
          const lx = dx * cosY - dz * sinY;
          const lz = dx * sinY + dz * cosY;
          return Math.abs(lx) < box.halfW + 0.65 && Math.abs(lz) < box.halfD + 0.65;
        });
      };

      let exitX = h.x - rightX * 1.55;
      let exitZ = h.z - rightZ * 1.55;
      if (isSpotBlocked(exitX, exitZ)) {
        exitX = h.x + rightX * 1.55;
        exitZ = h.z + rightZ * 1.55;
      }
      const exitY = sampleDriveableHeight(exitX, exitZ);
      const exitYaw = h.heading;
      h.speedMs = 0;
      h.gait = 'idle';
      this.mountedHorse = null;
      this.showToast(`نزلت عن ${h.spec.nameAr}`, 2.2);
      return {
        action: 'dismounted',
        exitPos: { x: exitX, y: exitY, z: exitZ, yaw: exitYaw },
      };
    }

    if (!onFoot.active || !this.nearbyHorse) {
      return { action: 'none' };
    }
    if (this.nearbyHorse.remoteRiderId) {
      this.showToast(`${this.nearbyHorse.spec.nameAr} يركبه لاعب آخر حالياً`, 2.6);
      return { action: 'none' };
    }

    this.mountedHorse = this.nearbyHorse;
    this.mountedHorse.speedMs = 0;
    this.showToast(`ركبت ${this.mountedHorse.spec.nameAr} — Shift/Space للعدو السريع · V للنزول`, 3.4);
    return { action: 'mounted' };
  }

  public forceDismount(): void {
    if (this.mountedHorse) {
      this.mountedHorse.speedMs = 0;
      this.mountedHorse.gait = 'idle';
      this.mountedHorse = null;
    }
  }

  /** Syncs a shared world horse smoothly to an online remote rider's Firestore state */
  public applyRemoteHorseRider(
    horseId: string,
    riderId: string,
    pos: [number, number, number],
    yaw: number,
    speedMs: number,
    dt: number,
    remoteGait?: HorseGait,
  ): {
    saddlePos: THREE.Vector3;
    saddleQuat: THREE.Quaternion;
    horseY: number;
    pitch: number;
    speedRatio: number;
  } | null {
    const h = this.horses.find((e) => e.spec.id === horseId);
    if (!h) return null;
    // Never overwrite if local player is actively riding this same horse
    if (this.mountedHorse === h) return null;

    h.remoteRiderId = riderId;
    h.remoteTargetPos.set(pos[0], pos[1], pos[2]);
    h.remoteTargetYaw = yaw;
    h.remoteSpeedMs = Math.max(0, speedMs);

    const alpha = 1 - Math.exp(-12 * Math.max(dt, 0.001));
    h.x += (h.remoteTargetPos.x - h.x) * alpha;
    h.z += (h.remoteTargetPos.z - h.z) * alpha;
    const yawDiff = Math.atan2(Math.sin(yaw - h.heading), Math.cos(yaw - h.heading));
    h.heading += yawDiff * alpha;
    h.speedMs += (h.remoteSpeedMs - h.speedMs) * alpha;
    if (remoteGait) {
      h.gait = remoteGait;
    }

    this.updateHorseVisualTransform(h, dt);
    this.getHorseSaddleWorldTransform(horseId, this.tmpSaddlePos, this.tmpSaddleQuat);
    return {
      saddlePos: this.tmpSaddlePos,
      saddleQuat: this.tmpSaddleQuat,
      horseY: h.y,
      pitch: h.pitch,
      speedRatio: clamp(Math.abs(h.speedMs) / GALLOP_MAX_MS, 0, 1),
    };
  }

  /** Releases remote rider locks for any horse no longer ridden by an online peer */
  public syncActiveRemoteHorseIds(activeRemoteHorseIds: Set<string>): void {
    for (const h of this.horses) {
      if (h.remoteRiderId && !activeRemoteHorseIds.has(h.spec.id)) {
        h.remoteRiderId = null;
        h.remoteSpeedMs = 0;
      }
    }
  }

  /** Circle obstacles for horses so vehicles & walking players don't clip through them */
  public getHorseObstacles(excludeMounted = true): RockObstacle[] {
    const out: RockObstacle[] = [];
    for (const h of this.horses) {
      if (excludeMounted && h === this.mountedHorse) continue;
      out.push({ x: h.x, z: h.z, radius: HORSE_RADIUS });
    }
    return out;
  }

  private spawnHoofDust(x: number, y: number, z: number, intensity: number): void {
    if (this.dustPuffs.length >= 34) return;
    const mat = new THREE.MeshBasicMaterial({
      color: getHarmonizedDustColorHex(),
      transparent: true,
      opacity: 0.36 * intensity,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.dustGeo, mat);
    mesh.position.set(x + (Math.random() - 0.5) * 0.45, y + 0.12, z + (Math.random() - 0.5) * 0.45);
    this.scene.add(mesh);
    this.dustPuffs.push({
      mesh,
      mat,
      vx: (Math.random() - 0.5) * 0.9,
      vy: 0.55 + Math.random() * 0.55 * intensity,
      vz: (Math.random() - 0.5) * 0.9,
      age: 0,
      maxAge: 0.55 + Math.random() * 0.25,
    });
  }

  private resolveOrientedBox(h: DesertHorseEntity, box: OrientedBoxObstacle): void {
    const cosY = Math.cos(box.yaw);
    const sinY = Math.sin(box.yaw);
    const dx = h.x - box.cx;
    const dz = h.z - box.cz;
    const localX = dx * cosY - dz * sinY;
    const localZ = dx * sinY + dz * cosY;

    const clampedX = clamp(localX, -box.halfW, box.halfW);
    const clampedZ = clamp(localZ, -box.halfD, box.halfD);
    const diffX = localX - clampedX;
    const diffZ = localZ - clampedZ;
    const distSq = diffX * diffX + diffZ * diffZ;
    if (distSq >= HORSE_RADIUS * HORSE_RADIUS) return;

    let pushX = 0;
    let pushZ = 0;
    if (distSq > 1e-6) {
      const dist = Math.sqrt(distSq);
      const pen = HORSE_RADIUS - dist;
      pushX = (diffX / dist) * pen;
      pushZ = (diffZ / dist) * pen;
    } else {
      const penX = box.halfW - Math.abs(localX) + HORSE_RADIUS;
      const penZ = box.halfD - Math.abs(localZ) + HORSE_RADIUS;
      if (penX < penZ) pushX = localX >= 0 ? penX : -penX;
      else pushZ = localZ >= 0 ? penZ : -penZ;
    }
    h.x += pushX * cosY + pushZ * sinY;
    h.z += -pushX * sinY + pushZ * cosY;
  }

  /**
   * Computes terrain height, pitch, and roll by sampling 4 footprint points (front, back, left, right)
   * plus center around the horse's hooves, adding safety ground clearance so hooves and chest never
   * sink under concave dune troughs or crests, and smoothly damping/clamping slope angles.
   */
  private sampleHorseFootprintGround(
    x: number,
    z: number,
    heading: number,
  ): { groundY: number; pitch: number; roll: number } {
    const sinH = Math.sin(heading);
    const cosH = Math.cos(heading);
    const fwdX = -sinH;
    const fwdZ = -cosH;
    const rightX = cosH;
    const rightZ = -sinH;

    const hCenter = sampleDriveableHeight(x, z);
    const hFront = sampleDriveableHeight(
      x + fwdX * HORSE_FOOTPRINT_HALF_LEN,
      z + fwdZ * HORSE_FOOTPRINT_HALF_LEN,
    );
    const hBack = sampleDriveableHeight(
      x - fwdX * HORSE_FOOTPRINT_HALF_LEN,
      z - fwdZ * HORSE_FOOTPRINT_HALF_LEN,
    );
    const hLeft = sampleDriveableHeight(
      x - rightX * HORSE_FOOTPRINT_HALF_WID,
      z - rightZ * HORSE_FOOTPRINT_HALF_WID,
    );
    const hRight = sampleDriveableHeight(
      x + rightX * HORSE_FOOTPRINT_HALF_WID,
      z + rightZ * HORSE_FOOTPRINT_HALF_WID,
    );

    // Uphill (hFront > hBack) -> positive X rotation lifts nose (-Z) UP parallel to the dune slope!
    const rawPitch = Math.atan2(hFront - hBack, HORSE_FOOTPRINT_HALF_LEN * 2);
    // Right-higher (hRight > hLeft) -> positive Z rotation lifts right side (+X) UP parallel to side-slope!
    const rawRoll = Math.atan2(hRight - hLeft, HORSE_FOOTPRINT_HALF_WID * 2);

    const clampedPitch = clamp(rawPitch, -HORSE_MAX_PITCH_RAD, HORSE_MAX_PITCH_RAD);
    const clampedRoll = clamp(rawRoll, -HORSE_MAX_ROLL_RAD, HORSE_MAX_ROLL_RAD);

    // Chord height prevents sinking in concave dune troughs without floating on straight slopes
    const chordFB = (hFront + hBack) * 0.5;
    const chordLR = (hLeft + hRight) * 0.5;
    // If a near-vertical dune exceeds the clamped pitch limit, add extra clearance so front legs never clip
    const excessPitch = Math.max(0, Math.abs(rawPitch) - HORSE_MAX_PITCH_RAD);
    const steepLift = Math.min(0.28, HORSE_FOOTPRINT_HALF_LEN * Math.sin(excessPitch));
    const groundY = Math.max(hCenter, chordFB, chordLR) + steepLift + HORSE_GROUND_CLEARANCE_M;

    return {
      groundY,
      pitch: clampedPitch,
      roll: clampedRoll,
    };
  }

  private updateHorseVisualTransform(h: DesertHorseEntity, dt: number): void {
    // 4-point footprint terrain height & smoothly damped slope alignment (zero snapping, zero nosediving!)
    const safeDt = Math.max(dt, 0.001);
    const footSample = this.sampleHorseFootprintGround(h.x, h.z, h.heading);
    const heightAlpha = 1 - Math.exp(-11.0 * safeDt);
    const tiltAlpha = 1 - Math.exp(-5.5 * safeDt);

    if (!Number.isFinite(h.y) || Math.abs(footSample.groundY - h.y) > 2.5) {
      h.y = footSample.groundY;
    } else {
      h.y += (footSample.groundY - h.y) * heightAlpha;
    }
    h.pitch += (footSample.pitch - h.pitch) * tiltAlpha;
    h.roll += (footSample.roll - h.roll) * tiltAlpha;

    const sinH = Math.sin(h.heading);
    const cosH = Math.cos(h.heading);

    h.idlePhase += dt;
    const panic = h.panicLevel;
    // Subtle rearing & restless prancing agitation applied cleanly at root/group level (never fighting SkinnedMesh bones)
    const panicPranceY =
      panic > 0.12 && h.gait === 'idle'
        ? Math.abs(Math.sin(h.idlePhase * (4.8 + panic * 3.8) + h.panicJitterPhase)) * 0.055 * panic
        : 0;
    const panicRearPitch =
      h.rearPulse * 0.18 +
      (panic > 0.18 ? Math.sin(h.idlePhase * 6.2 + h.panicJitterPhase) * 0.045 * panic : 0);
    const panicHeadTossRoll =
      panic > 0.18 ? Math.sin(h.idlePhase * 7.4 + h.panicJitterPhase) * 0.038 * panic : 0;

    h.root.position.set(h.x, h.y + panicPranceY, h.z);
    h.root.rotation.set(0, h.heading, 0);
    h.tiltGroup.rotation.set(
      clamp(h.pitch + panicRearPitch, -HORSE_MAX_PITCH_RAD, HORSE_MAX_PITCH_RAD + 0.14),
      0,
      clamp(h.roll + panicHeadTossRoll, -HORSE_MAX_ROLL_RAD, HORSE_MAX_ROLL_RAD),
    );

    if (h.glbWrap && h.glbBaseScale > 0) {
      // Subtle non-destructive breathing heave & nervous head-shift sway on GLB wrapper
      const breathAmp = 0.004 + panic * 0.01;
      const breath = 1 + Math.sin(h.idlePhase * (2.2 + panic * 3.4) + h.panicJitterPhase) * breathAmp;
      h.glbWrap.scale.set(h.glbBaseScale * breath, h.glbBaseScale * (1 + (breath - 1) * 0.45), h.glbBaseScale);
      h.glbWrap.rotation.y =
        panic > 0.15 ? Math.sin(h.idlePhase * 4.5 + h.panicJitterPhase) * 0.065 * panic : 0;
    }

    // Determine gait from speed
    const absSpeed = Math.abs(h.speedMs);
    if (absSpeed < 0.25) h.gait = 'idle';
    else if (absSpeed < 4.2) h.gait = 'walk';
    else if (absSpeed < 8.6) h.gait = 'trot';
    else h.gait = 'gallop';

    const p = h.procedural;

    if (h.gait === 'idle') {
      // Gentle grazing/breathing when calm -> faster head-tossing, tail swish & nervous prancing when panicked!
      const idleRate = 1.0 + panic * 2.1;
      p.bodyPivot.position.y = Math.sin(h.idlePhase * 1.9 * idleRate) * (0.012 + panic * 0.032);
      p.bodyPivot.rotation.x = h.rearPulse * 0.22;
      p.neckPivot.rotation.x =
        -panic * 0.16 + Math.sin(h.idlePhase * (1.15 + panic * 3.4) + 0.4) * (0.09 + panic * 0.18);
      p.neckPivot.rotation.y =
        Math.sin(h.idlePhase * (0.65 + panic * 2.8) + h.panicJitterPhase) * (0.14 + panic * 0.28);
      p.tailPivot.rotation.z =
        Math.sin(h.idlePhase * (2.4 + panic * 5.2)) * (0.16 + panic * 0.34);
      p.tailPivot.rotation.x = 0.06 + panic * 0.34;
      for (const leg of p.legs) {
        if (panic > 0.28) {
          const prancePhase = h.idlePhase * 7.8 + (leg.isFront === leg.isLeft ? 0 : Math.PI);
          const pranceLift = Math.max(0, Math.sin(prancePhase)) * 0.26 * panic;
          leg.upperPivot.rotation.x = pranceLift;
          leg.lowerPivot.rotation.x = leg.isFront ? -pranceLift * 1.15 : pranceLift * 0.65;
        } else {
          leg.upperPivot.rotation.x *= Math.exp(-10 * dt);
          leg.lowerPivot.rotation.x *= Math.exp(-10 * dt);
        }
      }
    } else {
      const freq = (h.gait === 'gallop' ? 14.5 : h.gait === 'trot' ? 10.2 : 6.4) * (1 + panic * 0.16);
      const amp = h.gait === 'gallop' ? 0.72 : h.gait === 'trot' ? 0.48 : 0.3;
      h.animPhase += dt * freq * Math.sign(h.speedMs || 1);

      const bounceAmp = h.gait === 'gallop' ? 0.11 : h.gait === 'trot' ? 0.055 : 0.025;
      p.bodyPivot.position.y = Math.abs(Math.sin(h.animPhase)) * bounceAmp;
      p.bodyPivot.rotation.x =
        (h.gait === 'gallop' ? Math.cos(h.animPhase) * 0.085 : 0) + h.rearPulse * 0.15;

      // Dynamic head-bob, nervous toss & streaming tail
      p.neckPivot.rotation.x =
        (h.gait === 'gallop' ? 0.14 : 0.04) +
        Math.sin(h.animPhase) * (h.gait === 'gallop' ? 0.14 : 0.06 + panic * 0.12);
      p.neckPivot.rotation.y =
        panic > 0.2
          ? Math.sin(h.idlePhase * 6.0 + h.panicJitterPhase) * 0.18 * panic
          : p.neckPivot.rotation.y * Math.exp(-6 * dt);
      p.tailPivot.rotation.x = h.gait === 'gallop' ? 0.55 : 0.25 + panic * 0.25;
      p.tailPivot.rotation.z = Math.sin(h.animPhase * (0.5 + panic * 0.6)) * (0.14 + panic * 0.22);

      for (const leg of p.legs) {
        let phaseOffset = 0;
        if (h.gait === 'gallop') {
          // Asymmetric 3-beat bounding gallop (front pair slightly staggered, rear pair opposite)
          phaseOffset = leg.isFront ? (leg.isLeft ? 0 : 0.55) : leg.isLeft ? Math.PI : Math.PI + 0.55;
        } else {
          // Diagonal trot / 4-beat walk
          phaseOffset = leg.isFront === leg.isLeft ? 0 : Math.PI;
        }
        const s = Math.sin(h.animPhase + phaseOffset);
        const c = Math.cos(h.animPhase + phaseOffset);
        leg.upperPivot.rotation.x = s * amp;
        const kneeBend = Math.max(0, c) * (h.gait === 'gallop' ? 0.85 : 0.52);
        leg.lowerPivot.rotation.x = leg.isFront ? -kneeBend : kneeBend * 0.75;
      }

      // Hoof dust puffs at trot & gallop
      if ((h.gait === 'trot' || h.gait === 'gallop') && Math.random() < dt * (h.gait === 'gallop' ? 16 : 6)) {
        const backX = h.x + sinH * 0.6;
        const backZ = h.z + cosH * 0.6;
        this.spawnHoofDust(backX, h.y, backZ, h.gait === 'gallop' ? 1.0 : 0.55);
      }
    }

    if (h.mixer) {
      // Smoothly crossfade Chewing (idle), Trot (walk/trot + nervous prance), and Run_Gallop (gallop)
      const blendAlpha = 1 - Math.exp(-8.5 * Math.max(dt, 0.001));
      const nervousPranceBlend = h.gait === 'idle' && panic > 0.26 ? panic * 0.34 : 0;
      const targetIdle = h.gait === 'idle' ? 1 - nervousPranceBlend : 0;
      const targetTrot = h.gait === 'walk' || h.gait === 'trot' ? 1 : nervousPranceBlend;
      const targetGallop = h.gait === 'gallop' ? 1 : 0;

      h.idleWeight += (targetIdle - h.idleWeight) * blendAlpha;
      h.trotWeight += (targetTrot - h.trotWeight) * blendAlpha;
      h.gallopWeight += (targetGallop - h.gallopWeight) * blendAlpha;

      const sum = h.idleWeight + h.trotWeight + h.gallopWeight || 1;
      const wIdle = h.idleWeight / sum;
      const wTrot = h.trotWeight / sum;
      const wGallop = h.gallopWeight / sum;

      if (h.idleAction) {
        h.idleAction.setEffectiveWeight(wIdle);
        h.idleAction.timeScale = 1.0 + panic * 0.85;
      }
      if (h.trotAction && h.trotAction !== h.idleAction) {
        h.trotAction.setEffectiveWeight(wTrot);
        const dirSign = h.speedMs < -0.15 ? -1 : 1;
        h.trotAction.timeScale =
          dirSign * clamp(0.55 + (absSpeed / TROT_MAX_MS) * 0.72 + panic * 0.24, 0.52, 1.55);
      }
      if (h.gallopAction && h.gallopAction !== h.idleAction && h.gallopAction !== h.trotAction) {
        h.gallopAction.setEffectiveWeight(wGallop);
        h.gallopAction.timeScale = clamp(0.95 + (absSpeed / GALLOP_MAX_MS) * 0.45 + panic * 0.18, 0.95, 1.62);
      }
      h.mixer.update(dt);
    }

    // Keep the dedicated saddle mount socket locked onto the stallion's live animated spine every frame
    this.syncHorseSaddleSocket(h);
  }

  private resolveHorseObstacles(h: DesertHorseEntity, vehiclePos: { x: number; z: number }): void {
    for (const r of DESERT_ROCKS) {
      const dx = h.x - r.x;
      const dz = h.z - r.z;
      const d = Math.hypot(dx, dz);
      const minD = r.radius + HORSE_RADIUS;
      if (d < minD && d > 0.001) {
        h.x = r.x + (dx / d) * minD;
        h.z = r.z + (dz / d) * minD;
        h.speedMs *= 0.65;
      }
    }
    {
      const dx = h.x - vehiclePos.x;
      const dz = h.z - vehiclePos.z;
      const d = Math.hypot(dx, dz);
      const minD = 1.9 + HORSE_RADIUS;
      if (d < minD && d > 0.001) {
        h.x = vehiclePos.x + (dx / d) * minD;
        h.z = vehiclePos.z + (dz / d) * minD;
      }
    }
    for (const wall of WORKSHOP_WALL_OBSTACLES) {
      this.resolveOrientedBox(h, wall);
    }
    for (const other of this.horses) {
      if (other === h) continue;
      const dx = h.x - other.x;
      const dz = h.z - other.z;
      const d = Math.hypot(dx, dz);
      const minD = HORSE_RADIUS * 2.15;
      if (d < minD && d > 0.001) {
        const push = (minD - d) * 0.5;
        h.x += (dx / d) * push;
        h.z += (dz / d) * push;
      }
    }
    const rad = Math.hypot(h.x, h.z);
    if (rad > WORLD_RADIUS - 14) {
      const s = (WORLD_RADIUS - 14) / rad;
      h.x *= s;
      h.z *= s;
    }
  }

  public update(
    dt: number,
    rideInput: HorseRideInput,
    onFoot: OnFootState,
    focusX: number,
    focusZ: number,
    refHeading: number,
    vehiclePos: { x: number; z: number },
    weather?: WeatherSnapshot,
  ): HorseHudState {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    this.toastTimer = Math.max(0, this.toastTimer - safeDt);
    if (this.toastTimer <= 0) this.toastMessage = null;

    const vortexPos = weather?.vortexWorldPos ?? null;
    const tornadoInt = weather ? clamp(weather.tornadoIntensity, 0, 1.4) : 0;
    const sandstormInt = weather ? clamp(weather.sandstormIntensity, 0, 1.1) : 0;
    const isTornadoWarning = weather?.tornadoPhase === 'warning';
    const windDirX = weather?.windDirX ?? 0.89;
    const windDirZ = weather?.windDirZ ?? 0.45;

    let bestNearby: DesertHorseEntity | null = null;
    let bestDist = MOUNT_RANGE_M;
    let maxHorsePanic = 0;
    let nearestPanicDist = Infinity;

    for (const h of this.horses) {
      // Compute tornado / dust-storm agitation & panic level per horse (smooth rise & calm-down decay)
      let vortexProx = 0;
      if (vortexPos && tornadoInt > 0.04) {
        const distV = Math.hypot(h.x - vortexPos.x, h.z - vortexPos.z);
        vortexProx = clamp(1 - distV / 145, 0, 1);
      }
      const tornadoPanic = tornadoInt > 0.04 ? clamp(tornadoInt * (0.48 + 0.72 * vortexProx), 0, 1) : 0;
      const warningPanic = isTornadoWarning ? 0.34 : 0;
      const sandstormPanic = sandstormInt > 0.25 ? clamp((sandstormInt - 0.2) * 0.58, 0, 0.52) : 0;
      const targetPanic = clamp(Math.max(tornadoPanic, sandstormPanic, warningPanic), 0, 1);

      const panicRate = targetPanic > h.panicLevel ? 2.6 : 0.85;
      h.panicLevel += (targetPanic - h.panicLevel) * (1 - Math.exp(-panicRate * safeDt));
      if (h.panicLevel < 0.008 && targetPanic === 0) h.panicLevel = 0;

      // Occasional nervous rearing pulse when strongly spooked
      h.rearPulse = Math.max(0, h.rearPulse - 1.45 * safeDt);
      h.panicSidestepTimer -= safeDt;
      if (h.panicSidestepTimer <= 0) {
        h.panicSidestepTimer = 1.4 + Math.random() * 1.4;
        h.panicSidestepDir = Math.random() < 0.5 ? -1 : 1;
        if (h.panicLevel > 0.48 && Math.random() < 0.45) {
          h.rearPulse = clamp(h.panicLevel * 0.85, 0.25, 0.9);
        }
      }

      if (h.panicLevel > maxHorsePanic) maxHorsePanic = h.panicLevel;
      if (h.panicLevel > 0.3) {
        const dPlayer = Math.hypot(h.x - focusX, h.z - focusZ);
        if (dPlayer < nearestPanicDist) nearestPanicDist = dPlayer;
      }

      if (h === this.mountedHorse) {
        // Active locally ridden horse physics + tornado panic resistance/sidestep/adrenaline burst
        if (h.panicLevel > 0.46 && !h.spookToastSent && tornadoInt > 0.16) {
          h.spookToastSent = true;
          this.showToast(`انتبه! ${h.spec.nameAr} هائج وخائف من الإعصار الرملي!`, 3.6);
        } else if (h.panicLevel < 0.15) {
          h.spookToastSent = false;
        }

        const wantsSprint = rideInput.sprint && rideInput.moveZ > 0.15;
        if (h.exhausted && h.stamina >= 0.24) {
          h.exhausted = false;
        }
        const canGallop = wantsSprint && !h.exhausted && h.stamina > 0.02;

        if (canGallop) {
          // Slightly higher stamina drain under tornado adrenaline/stress
          const panicDrain = 0.08 * h.panicLevel;
          h.stamina = Math.max(0, h.stamina - (0.15 + panicDrain) * safeDt);
          if (h.stamina <= 0.01) h.exhausted = true;
        } else {
          const regen = Math.abs(h.speedMs) > 4 ? 0.11 : 0.24;
          h.stamina = Math.min(1, h.stamina + regen * (1 - h.panicLevel * 0.32) * safeDt);
        }

        // Adrenaline speed burst when galloping away from a tornado
        const adrenalineMult = 1 + h.panicLevel * 0.14;
        const targetSpeed =
          rideInput.moveZ > 0.05
            ? canGallop
              ? GALLOP_MAX_MS * adrenalineMult
              : TROT_MAX_MS * (1 + h.panicLevel * 0.08)
            : rideInput.moveZ < -0.05
              ? -WALK_MAX_MS * 0.7
              : 0;

        const accelRate = targetSpeed !== 0 ? (canGallop ? 4.8 : 6.2) : 7.5;
        h.speedMs += (targetSpeed - h.speedMs) * Math.min(1, accelRate * safeDt);
        if (Math.abs(h.speedMs) < 0.05 && targetSpeed === 0) h.speedMs = 0;

        // Smooth responsive steering + sporadic sidestepping / tug resistance when spooked by tornado
        const turnRate = h.gait === 'gallop' ? 1.65 : 2.35;
        const steerDir = h.speedMs < -0.2 ? -rideInput.steer : rideInput.steer;
        const panicYawResistance =
          h.panicLevel > 0.25
            ? h.panicSidestepDir *
              h.panicLevel *
              0.42 *
              Math.sin(h.idlePhase * 3.1 + h.panicJitterPhase)
            : 0;
        h.heading += (steerDir * turnRate + panicYawResistance) * safeDt;

        const fwdX = -Math.sin(h.heading);
        const fwdZ = -Math.cos(h.heading);
        const rightX = Math.cos(h.heading);
        const rightZ = -Math.sin(h.heading);
        const sidestepVel =
          h.panicLevel > 0.3
            ? h.panicSidestepDir * h.panicLevel * 0.85 * Math.sin(h.idlePhase * 4.4 + h.panicJitterPhase)
            : 0;

        h.x += (fwdX * h.speedMs + rightX * sidestepVel) * safeDt;
        h.z += (fwdZ * h.speedMs + rightZ * sidestepVel) * safeDt;

        this.resolveHorseObstacles(h, vehiclePos);
        this.updateHorseVisualTransform(h, safeDt);
      } else if (h.remoteRiderId) {
        // Driven by MultiplayerManager.applyRemoteHorseRider()
      } else if (h.panicLevel > 0.3) {
        // Unmounted horse panic flight: gallop/trot erratically AWAY from tornado vortex or toward stable shelter!
        h.stamina = Math.min(1, h.stamina + 0.14 * safeDt);
        h.exhausted = false;

        let escapeX = windDirX;
        let escapeZ = windDirZ;
        if (vortexPos && tornadoInt > 0.08) {
          const dxV = h.x - vortexPos.x;
          const dzV = h.z - vortexPos.z;
          const dV = Math.hypot(dxV, dzV) || 1;
          escapeX = dxV / dV;
          escapeZ = dzV / dV;

          // Blend toward "إسطبل الخيول" shelter when the stable lies safely away from the vortex
          const stableDistFromVortex = Math.hypot(
            STABLE_ZONE.x - vortexPos.x,
            STABLE_ZONE.z - vortexPos.z,
          );
          const distToStable = Math.hypot(STABLE_ZONE.x - h.x, STABLE_ZONE.z - h.z);
          if (stableDistFromVortex > 52 && distToStable > 8 && distToStable < 110) {
            const toStableX = (STABLE_ZONE.x - h.x) / distToStable;
            const toStableZ = (STABLE_ZONE.z - h.z) / distToStable;
            const shelterBlend = stableDistFromVortex > dV ? 0.62 : 0.28;
            escapeX = escapeX * (1 - shelterBlend) + toStableX * shelterBlend;
            escapeZ = escapeZ * (1 - shelterBlend) + toStableZ * shelterBlend;
          }
        }

        // Add spooked erratic weave so panicked horses dart organically across the dunes
        const weave = Math.sin(h.idlePhase * 2.1 + h.panicJitterPhase) * 0.42 * h.panicLevel;
        const baseYaw = Math.atan2(-escapeX, -escapeZ) + weave;
        const diff = Math.atan2(Math.sin(baseYaw - h.heading), Math.cos(baseYaw - h.heading));
        h.heading += diff * Math.min(1, 3.8 * safeDt);

        // If already sheltered at the stable corral far from vortex, pace nervously instead of bolting away
        const shelteredAtStable =
          Math.hypot(h.x - STABLE_ZONE.x, h.z - STABLE_ZONE.z) < 11 &&
          (!vortexPos || Math.hypot(STABLE_ZONE.x - vortexPos.x, STABLE_ZONE.z - vortexPos.z) > 64);

        const targetFlightSpeed = shelteredAtStable
          ? 1.8 + h.panicLevel * 2.0
          : h.panicLevel > 0.62
            ? 8.8 + h.panicLevel * 2.6 // panicked gallop
            : 4.5 + h.panicLevel * 3.4; // spooked trot
        h.speedMs += (targetFlightSpeed - h.speedMs) * Math.min(1, 4.2 * safeDt);
        h.x += -Math.sin(h.heading) * h.speedMs * safeDt;
        h.z += -Math.cos(h.heading) * h.speedMs * safeDt;

        this.resolveHorseObstacles(h, vehiclePos);
        this.updateHorseVisualTransform(h, safeDt);
        this.updateIdleHorseReins(h);
      } else {
        // Peaceful unmounted corral idle/stroll AI & calm return toward home grazing area
        h.stamina = Math.min(1, h.stamina + 0.25 * safeDt);
        h.exhausted = false;
        h.spookToastSent = false;
        h.wanderTimer -= safeDt;
        if (h.wanderTimer <= 0) {
          h.wanderTimer = 3.5 + Math.random() * 5.0;
          const ang = Math.random() * Math.PI * 2;
          const r = 1.2 + Math.random() * 3.4;
          h.wanderTargetX = h.homeX + Math.cos(ang) * r;
          h.wanderTargetZ = h.homeZ + Math.sin(ang) * r;
        }

        const dx = h.wanderTargetX - h.x;
        const dz = h.wanderTargetZ - h.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.45) {
          const desiredYaw = Math.atan2(-dx, -dz);
          const diff = Math.atan2(Math.sin(desiredYaw - h.heading), Math.cos(desiredYaw - h.heading));
          h.heading += diff * Math.min(1, 2.5 * safeDt);
          // Gently trot back if displaced far from stable after a tornado, otherwise calm walk
          const calmReturnSpeed = dist > 18 ? 3.8 : Math.min(1.45, dist * 0.9);
          h.speedMs += (calmReturnSpeed - h.speedMs) * Math.min(1, 4.0 * safeDt);
          h.x += -Math.sin(h.heading) * h.speedMs * safeDt;
          h.z += -Math.cos(h.heading) * h.speedMs * safeDt;
          this.resolveHorseObstacles(h, vehiclePos);
        } else {
          h.speedMs *= Math.exp(-8 * safeDt);
          if (h.speedMs < 0.05) h.speedMs = 0;
        }

        this.updateHorseVisualTransform(h, safeDt);
        this.updateIdleHorseReins(h);
      }

      // Check mount proximity when player is walking on foot
      if (onFoot.active && !this.mountedHorse) {
        const dFoot = Math.hypot(onFoot.x - h.x, onFoot.z - h.z);
        if (dFoot < bestDist) {
          bestDist = dFoot;
          bestNearby = h;
        }
      }
    }

    // Occasional subtle panicked horse whinny / snort audio cue with cooldown
    this.panicAudio.tick(
      safeDt,
      maxHorsePanic,
      nearestPanicDist,
      weather?.tornadoConfig.audioEnabled ?? true,
    );

    this.nearbyHorse = bestNearby;
    this.nearbyHorseDist = bestDist;

    // Update hoof dust puffs
    for (let i = this.dustPuffs.length - 1; i >= 0; i--) {
      const p = this.dustPuffs[i];
      p.age += safeDt;
      if (p.age >= p.maxAge) {
        this.scene.remove(p.mesh);
        p.mat.dispose();
        this.dustPuffs.splice(i, 1);
        continue;
      }
      const t = p.age / p.maxAge;
      p.mesh.position.x += p.vx * safeDt;
      p.mesh.position.y += p.vy * safeDt;
      p.mesh.position.z += p.vz * safeDt;
      p.mesh.scale.setScalar(1 + t * 2.5);
      p.mat.opacity = 0.36 * (1 - t);
    }

    const stableDist = Math.hypot(focusX - STABLE_ZONE.x, focusZ - STABLE_ZONE.z);
    const angleToStable = Math.atan2(-(STABLE_ZONE.x - focusX), -(STABLE_ZONE.z - focusZ));
    const stableRelAngle = Math.atan2(
      Math.sin(angleToStable - refHeading),
      Math.cos(angleToStable - refHeading),
    );

    const mounted = this.mountedHorse;
    return {
      mounted: mounted !== null,
      mountedHorseId: mounted?.spec.id ?? null,
      mountedHorseNameAr: mounted?.spec.nameAr ?? '',
      speedKmh: mounted ? Math.abs(mounted.speedMs) * 3.6 : 0,
      gait: mounted?.gait ?? 'idle',
      stamina: mounted?.stamina ?? 1,
      panicLevel: mounted?.panicLevel ?? 0,
      nearbyHorseId: bestNearby?.spec.id ?? null,
      nearbyHorseNameAr: bestNearby?.spec.nameAr ?? '',
      nearbyHorseDistM: bestDist,
      nearbyHorseOccupiedByRemote: Boolean(bestNearby?.remoteRiderId),
      stableDistanceM: Math.round(stableDist),
      stableRelativeAngleRad: stableRelAngle,
      toastMessage: this.toastMessage,
    };
  }

  public dispose(): void {
    this.isDisposed = true;
    this.panicAudio.dispose();
    for (const h of this.horses) {
      h.mixer?.stopAllAction();
      this.scene.remove(h.root);
      this.scene.remove(h.leftRein.mesh, h.rightRein.mesh);
      h.contactAoMat.dispose();
      h.leftRein.geo.dispose();
      h.leftRein.mat.dispose();
      h.rightRein.geo.dispose();
      h.rightRein.mat.dispose();
    }
    this.contactAoGeo.dispose();
    for (const p of this.dustPuffs) {
      this.scene.remove(p.mesh);
      p.mat.dispose();
    }
    this.dustGeo.dispose();
  }
}
