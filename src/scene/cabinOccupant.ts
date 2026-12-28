import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { clamp } from '../lib/terrain.ts';
import type { VehicleId } from '../lib/vehicles.ts';

export interface CabinSeatLocalAnchor {
  /** Local hip/seat cushion position in vehicle stagedGroup space */
  position: THREE.Vector3;
  /** Seated humanoid scale factor tailored to cabin headroom */
  scale: number;
  /** True for seat 0 (front-left driver behind steering wheel) */
  isDriver: boolean;
}

export interface VehicleCabinLayout {
  /** 4 seat anchors: [0]=front-left driver, [1]=front-right, [2]=rear-left, [3]=rear-right */
  seats: [CabinSeatLocalAnchor, CabinSeatLocalAnchor, CabinSeatLocalAnchor, CabinSeatLocalAnchor];
  /** Local Y of outer roof top (for clean nameplate placement above the vehicle) */
  roofTopY: number;
  /** Local Y of cabin glass top (interior ceiling clearance reference) */
  cabinCeilingY: number;
  /** Front & rear seat Z positions in vehicle local space (-Z is forward) */
  frontRowZ: number;
  rearRowZ: number;
  /** Lateral half-spacing between left and right seats */
  seatHalfX: number;
}

export interface HumanoidRigBones {
  hips?: THREE.Object3D;
  spine?: THREE.Object3D;
  spine1?: THREE.Object3D;
  spine2?: THREE.Object3D;
  neck?: THREE.Object3D;
  head?: THREE.Object3D;
  headTop?: THREE.Object3D;
  leftShoulder?: THREE.Object3D;
  rightShoulder?: THREE.Object3D;
  leftArm?: THREE.Object3D;
  rightArm?: THREE.Object3D;
  leftForeArm?: THREE.Object3D;
  rightForeArm?: THREE.Object3D;
  leftHand?: THREE.Object3D;
  rightHand?: THREE.Object3D;
  leftUpLeg?: THREE.Object3D;
  rightUpLeg?: THREE.Object3D;
  leftLeg?: THREE.Object3D;
  rightLeg?: THREE.Object3D;
  allBones: THREE.Bone[];
  basePos: Map<THREE.Object3D, THREE.Vector3>;
  baseQuat: Map<THREE.Object3D, THREE.Quaternion>;
  baseScale: Map<THREE.Object3D, THREE.Vector3>;
  skeletons: THREE.Skeleton[];
  /** Measured standing hip Y in normalized 1.78m character space (default ~0.988m) */
  hipsHeightM: number;
  /** Measured standing distance from hips to top of head (default ~0.833m) */
  hipsToHeadTopM: number;
}

const DEFAULT_HIPS_HEIGHT_M = 0.988;
const DEFAULT_HIPS_TO_HEAD_TOP_M = 0.833;

const PICKUP_VEHICLE_IDS = new Set<VehicleId>(['ford_f150_raptor', 'ram_1500_trx']);

const tmpWorldQuat = new THREE.Quaternion();
const tmpParentWorldQuat = new THREE.Quaternion();
const tmpParentInvQuat = new THREE.Quaternion();
const tmpLocalAxis = new THREE.Vector3();
const tmpDeltaQuat = new THREE.Quaternion();
const tmpBonePos = new THREE.Vector3();
const tmpSkinVert = new THREE.Vector3();
const tmpDecompPos = new THREE.Vector3();
const tmpDecompQuat = new THREE.Quaternion();
const tmpDecompScale = new THREE.Vector3();
const tmpIkShoulder = new THREE.Vector3();
const tmpIkElbow = new THREE.Vector3();
const tmpIkHand = new THREE.Vector3();
const tmpIkDir = new THREE.Vector3();
const tmpIkPoleDir = new THREE.Vector3();
const tmpIkBendNormal = new THREE.Vector3();
const tmpIkDesiredElbow = new THREE.Vector3();
const tmpIkCurVec = new THREE.Vector3();
const tmpIkWantVec = new THREE.Vector3();
const tmpIkDeltaWorld = new THREE.Quaternion();
const tmpIkParentQuat = new THREE.Quaternion();
const tmpIkParentInv = new THREE.Quaternion();
const tmpIkDeltaLocal = new THREE.Quaternion();
const tmpRightPoleWorld = new THREE.Vector3();
const tmpLeftPoleWorld = new THREE.Vector3();

function isIgnoredHelperNode(node: THREE.Object3D): boolean {
  if (
    node instanceof THREE.BoxHelper ||
    node instanceof THREE.Line ||
    node instanceof THREE.LineSegments ||
    node instanceof THREE.Points
  ) {
    return true;
  }
  return /(?:^|[\s_\-.])(?:helper|wireframe|bbox|bounding|collider|mock_gun)/i.test(node.name);
}

/**
 * Computes the true rendered skinned bounding box in world space (applying bone transforms on
 * `SkinnedMesh`es and ignoring helpers/wireframes/bounding boxes) so cm-space or complex rigs
 * normalize to exact ~1.78m standing height with soles flush at y = 0.
 */
export function computeTrueSkinnedBounds(root: THREE.Object3D): THREE.Box3 {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  root.traverse((obj) => {
    if (!obj.visible || isIgnoredHelperNode(obj)) return;
    if (obj instanceof THREE.SkinnedMesh) {
      obj.skeleton?.update();
      const posAttr = obj.geometry.getAttribute('position');
      if (!posAttr || posAttr.count === 0) return;
      const step = Math.max(1, Math.floor(posAttr.count / 1200));
      for (let i = 0; i < posAttr.count; i += step) {
        tmpSkinVert.fromBufferAttribute(posAttr, i);
        obj.applyBoneTransform(i, tmpSkinVert);
        tmpSkinVert.applyMatrix4(obj.matrixWorld);
        if (
          Number.isFinite(tmpSkinVert.x) &&
          Number.isFinite(tmpSkinVert.y) &&
          Number.isFinite(tmpSkinVert.z)
        ) {
          box.expandByPoint(tmpSkinVert);
        }
      }
    } else if (obj instanceof THREE.Mesh) {
      const posAttr = obj.geometry.getAttribute('position');
      if (!posAttr || posAttr.count === 0) return;
      const step = Math.max(1, Math.floor(posAttr.count / 600));
      for (let i = 0; i < posAttr.count; i += step) {
        tmpSkinVert.fromBufferAttribute(posAttr, i);
        tmpSkinVert.applyMatrix4(obj.matrixWorld);
        if (
          Number.isFinite(tmpSkinVert.x) &&
          Number.isFinite(tmpSkinVert.y) &&
          Number.isFinite(tmpSkinVert.z)
        ) {
          box.expandByPoint(tmpSkinVert);
        }
      }
    }
  });
  return box;
}

/**
 * Detects upright humanoid facing yaw directly from left/right arm or shoulder bone world X
 * coordinates so detached face/eye meshes can never invert forward direction.
 * Returns `Math.PI` when bind pose faces `+Z` (rotates to `-Z` forward), or `0` if already `-Z`.
 */
function detectHumanoidForwardYawFromRig(
  model: THREE.Object3D,
  bones: HumanoidRigBones | null,
): number {
  model.updateMatrixWorld(true);
  const leftRef = bones?.leftArm ?? bones?.leftShoulder ?? bones?.leftUpLeg;
  const rightRef = bones?.rightArm ?? bones?.rightShoulder ?? bones?.rightUpLeg;
  if (leftRef && rightRef) {
    const lPos = new THREE.Vector3();
    const rPos = new THREE.Vector3();
    leftRef.getWorldPosition(lPos);
    rightRef.getWorldPosition(rPos);
    if (Number.isFinite(lPos.x) && Number.isFinite(rPos.x) && Math.abs(lPos.x - rPos.x) > 0.04) {
      // Facing +Z puts character's LEFT arm at +X and RIGHT arm at -X -> rotate PI to face -Z
      return lPos.x > rPos.x ? Math.PI : 0;
    }
  }
  return Math.PI;
}

/**
 * Clones, sanitizes, and normalizes any character GLB (`char_adventurer`, `char_casual`,
 * `char_tactical`, or `player` fallback) to stand upright at `~1.78m` with soles flush at `y = 0`:
 * - Strips helper/wireframe/bounding-box/mock_gun nodes
 * - Sanitizes negative/non-finite local scales on `Bone` & `SkinnedMesh` nodes
 * - Detects and repairs corrupted non-uniform `inverseBindMatrices` (e.g. Sketchfab FBX skins
 *   whose shared skin baked an incompatible non-uniform sub-mesh scale) by recomputing clean
 *   unit-scale bind inverses and re-binding in `AttachedBindMode`
 * - Computes exact skinned `Box3` height normalization and captures full bind pose (`pos/quat/scale`)
 */
export function prepareNormalizedCharacterModel(
  rawScene: THREE.Object3D,
  targetHeightM = 1.78,
): {
  wrap: THREE.Group;
  model: THREE.Group;
  rigBones: HumanoidRigBones | null;
} {
  const model = cloneSkinned(rawScene) as THREE.Group;
  model.visible = true;
  model.position.set(0, 0, 0);
  model.rotation.set(0, 0, 0);
  model.scale.set(1, 1, 1);

  const skinnedMeshes: THREE.SkinnedMesh[] = [];

  model.traverse((node) => {
    if (isIgnoredHelperNode(node)) {
      node.visible = false;
      return;
    }
    node.visible = true;
    node.frustumCulled = false;

    // Sanitize negative or NaN scale on Bone / SkinnedMesh nodes (never break valid uniform unit scales)
    if (node instanceof THREE.Bone || node instanceof THREE.SkinnedMesh) {
      const s = node.scale;
      if (
        !Number.isFinite(s.x) ||
        !Number.isFinite(s.y) ||
        !Number.isFinite(s.z) ||
        s.x <= 0 ||
        s.y <= 0 ||
        s.z <= 0
      ) {
        const avg = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3;
        const safeScale = Number.isFinite(avg) && avg > 1e-4 ? avg : 1;
        s.set(safeScale, safeScale, safeScale);
      }
    }

    if (node instanceof THREE.SkinnedMesh) {
      skinnedMeshes.push(node);
    }

    if (node instanceof THREE.Mesh) {
      node.castShadow = true;
      node.receiveShadow = true;
      node.frustumCulled = false;
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (const mat of mats) {
        if (mat instanceof THREE.MeshStandardMaterial) {
          mat.side = THREE.FrontSide;
          mat.needsUpdate = true;
        }
      }
    }
  });

  model.updateMatrixWorld(true);

  // Repair corrupted non-uniform or negative-scale inverseBindMatrices (e.g. char_adventurer.glb)
  const repairedSkeletons = new Set<THREE.Skeleton>();
  for (const mesh of skinnedMeshes) {
    const skel = mesh.skeleton;
    if (!skel || skel.boneInverses.length === 0) continue;

    const sampleInv = skel.boneInverses[Math.min(2, skel.boneInverses.length - 1)];
    sampleInv.decompose(tmpDecompPos, tmpDecompQuat, tmpDecompScale);
    const sx = tmpDecompScale.x;
    const sy = tmpDecompScale.y;
    const sz = tmpDecompScale.z;
    const maxAbs = Math.max(Math.abs(sx), Math.abs(sy), Math.abs(sz));
    const minAbs = Math.min(Math.abs(sx), Math.abs(sy), Math.abs(sz));
    const anisotropy = maxAbs / Math.max(1e-12, minAbs);
    const hasCorruptedBind =
      !Number.isFinite(anisotropy) ||
      anisotropy > 1.25 ||
      sx <= 0 ||
      sy <= 0 ||
      sz <= 0;

    if (hasCorruptedBind) {
      mesh.geometry.computeBoundingBox();
      const gb = mesh.geometry.boundingBox;
      if (!gb || gb.isEmpty()) {
        mesh.visible = false;
        continue;
      }
      const gSize = gb.getSize(new THREE.Vector3());
      const isCmMainBody = gSize.y > 100 && gb.min.y >= -5 && gb.min.y <= 15;
      const isMeterMainBody = gSize.y > 0.8 && gSize.y < 4 && gb.min.y >= -0.25 && gb.min.y <= 0.4;

      if (!isCmMainBody && !isMeterMainBody) {
        // Hide exploded/detached sub-meshes exported in an incompatible local space (e.g. eyes at y=-281)
        mesh.visible = false;
        continue;
      }

      if (!repairedSkeletons.has(skel)) {
        repairedSkeletons.add(skel);
        skel.boneInverses = skel.bones.map((bone) => bone.matrixWorld.clone().invert());
      }

      if (isCmMainBody) {
        mesh.geometry = mesh.geometry.clone();
        mesh.geometry.scale(0.01, 0.01, 0.01);
        mesh.geometry.computeBoundingBox();
        mesh.geometry.computeBoundingSphere();
      }
      mesh.bindMode = THREE.AttachedBindMode;
      mesh.bind(skel, new THREE.Matrix4());
      skel.update();
    } else {
      skel.update();
    }
  }

  const wrap = new THREE.Group();
  wrap.visible = true;
  wrap.add(model);
  wrap.updateMatrixWorld(true);

  const preBones = captureHumanoidRigBones(model, wrap);
  model.rotation.y = detectHumanoidForwardYawFromRig(model, preBones);
  wrap.updateMatrixWorld(true);

  const bounds = computeTrueSkinnedBounds(wrap);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());

  if (!bounds.isEmpty() && Number.isFinite(size.y) && size.y > 0.2) {
    const scale = clamp(targetHeightM / size.y, 0.005, 50);
    wrap.scale.setScalar(scale);
    wrap.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
  }

  wrap.updateMatrixWorld(true);
  const rigBones = captureHumanoidRigBones(model, wrap);
  return { wrap, model, rigBones };
}

/**
 * Computes per-vehicle interior cabin seat anchors (driver + 3 passengers) directly from
 * the normalized vehicle's actual bounding box (`min/max/center/size`) and detected cabin glass
 * bounds so every seated occupant's head and shoulders sit cleanly inside the window glass line
 * and safely below the roof headliner on every SUV and crew-cab pickup.
 */
export function computeVehicleCabinLayout(
  finalBounds: THREE.Box3,
  glassBox: THREE.Box3 | null,
  vehicleId?: VehicleId,
): VehicleCabinLayout {
  const size = finalBounds.getSize(new THREE.Vector3());
  const center = finalBounds.getCenter(new THREE.Vector3());
  const isPickup = vehicleId ? PICKUP_VEHICLE_IDS.has(vehicleId) : false;

  const hasValidGlass =
    glassBox !== null &&
    !glassBox.isEmpty() &&
    glassBox.max.y > finalBounds.min.y + size.y * 0.62 &&
    glassBox.max.y <= finalBounds.max.y + 0.05;

  // Use cabin glass top when available (excludes roof racks like suv_4x4), clamped safely under roof top
  const cabinCeilingY = hasValidGlass
    ? Math.min(glassBox.max.y, finalBounds.max.y - 0.04)
    : finalBounds.min.y + size.y * 0.9;

  // Place seated occupant's head top ~9cm below cabin glass ceiling so head & shoulders are clearly visible
  // through the windshield and side windows without ever poking through the roof.
  const targetHeadTopY = cabinCeilingY - 0.09;
  const seatScale = clamp(size.y / 2.22, 0.78, 0.87);
  const seatedUpperHeight = DEFAULT_HIPS_TO_HEAD_TOP_M * seatScale;
  const seatCushionY = targetHeadTopY - seatedUpperHeight;

  // Lateral seat spacing inside the cabin doors (LHD: -X driver, +X front passenger)
  const seatHalfX = clamp(size.x * 0.185, 0.34, 0.425);

  // Longitudinal seat row placement (-Z is forward toward the nose/windshield)
  const frontRowZ = isPickup ? center.z - size.z * 0.075 : center.z - size.z * 0.02;
  const rearRowZ = isPickup ? center.z + size.z * 0.085 : center.z + size.z * 0.155;

  const seats: [CabinSeatLocalAnchor, CabinSeatLocalAnchor, CabinSeatLocalAnchor, CabinSeatLocalAnchor] = [
    {
      position: new THREE.Vector3(center.x - seatHalfX, seatCushionY, frontRowZ),
      scale: seatScale,
      isDriver: true,
    },
    {
      position: new THREE.Vector3(center.x + seatHalfX, seatCushionY, frontRowZ),
      scale: seatScale,
      isDriver: false,
    },
    {
      position: new THREE.Vector3(center.x - seatHalfX, seatCushionY, rearRowZ),
      scale: seatScale,
      isDriver: false,
    },
    {
      position: new THREE.Vector3(center.x + seatHalfX, seatCushionY, rearRowZ),
      scale: seatScale,
      isDriver: false,
    },
  ];

  return {
    seats,
    roofTopY: finalBounds.max.y,
    cabinCeilingY,
    frontRowZ,
    rearRowZ,
    seatHalfX,
  };
}

/**
 * Captures key humanoid skeleton bones and bind-pose quaternions from a normalized /models/player.glb
 * instance, and measures its exact standing hip height and hip-to-head-top height.
 */
export function captureHumanoidRigBones(
  model: THREE.Object3D,
  normalizedWrap: THREE.Object3D,
): HumanoidRigBones | null {
  const bones: HumanoidRigBones = {
    allBones: [],
    basePos: new Map(),
    baseQuat: new Map(),
    baseScale: new Map(),
    skeletons: [],
    hipsHeightM: DEFAULT_HIPS_HEIGHT_M,
    hipsToHeadTopM: DEFAULT_HIPS_TO_HEAD_TOP_M,
  };
  const seenSkeletons = new Set<THREE.Skeleton>();
  let foundAny = false;

  const record = (bone: THREE.Object3D): THREE.Object3D => {
    foundAny = true;
    return bone;
  };

  model.traverse((node) => {
    if (node instanceof THREE.SkinnedMesh && node.skeleton && !seenSkeletons.has(node.skeleton)) {
      seenSkeletons.add(node.skeleton);
      bones.skeletons.push(node.skeleton);
    }
    if (!(node instanceof THREE.Bone) && node.type !== 'Bone') return;

    bones.allBones.push(node as THREE.Bone);
    bones.basePos.set(node, node.position.clone());
    bones.baseQuat.set(node, node.quaternion.clone());
    bones.baseScale.set(node, node.scale.clone());

    // Normalize Mixamo (`mixamorig:` / `mixamorig` after GLTFLoader colon-stripping), Blender (`upper_arm_L_07`), and Wolf3D (`LeftArm_27`) bone names
    const raw = node.name.toLowerCase();
    const n = raw.replace(/^mixamorig[:_]?/, '');

    if (!bones.hips && /^(?:hips|pelvis)(?:_\d+)?$/.test(n)) {
      bones.hips = record(node);
    } else if (!bones.spine && /^spine(?:_0?0|_\d+)?$/.test(n) && !/^spine[12]/.test(n)) {
      bones.spine = record(node);
    } else if (!bones.spine1 && /^spine1(?:_\d+)?$/.test(n)) {
      bones.spine1 = record(node);
    } else if (!bones.spine2 && /^spine2(?:_\d+)?$/.test(n)) {
      bones.spine2 = record(node);
    } else if (!bones.neck && /^neck(?:_\d+)?$/.test(n)) {
      bones.neck = record(node);
    } else if (!bones.head && /^head(?:_\d+)?$/.test(n)) {
      bones.head = record(node);
    } else if (!bones.headTop && /headtop/.test(n)) {
      bones.headTop = record(node);
    } else if (
      !bones.leftShoulder &&
      (/leftshoulder/.test(n) || /^clavicle_l(?:_\d+)?$/.test(n) || /^shoulder_l(?:_\d+)?$/.test(n))
    ) {
      bones.leftShoulder = record(node);
    } else if (
      !bones.rightShoulder &&
      (/rightshoulder/.test(n) || /^clavicle_r(?:_\d+)?$/.test(n) || /^shoulder_r(?:_\d+)?$/.test(n))
    ) {
      bones.rightShoulder = record(node);
    } else if (
      !bones.leftArm &&
      ((/leftarm/.test(n) && !/forearm/.test(n)) || /^upper_arm_l(?:_\d+)?$/.test(n))
    ) {
      bones.leftArm = record(node);
    } else if (
      !bones.rightArm &&
      ((/rightarm/.test(n) && !/forearm/.test(n)) || /^upper_arm_r(?:_\d+)?$/.test(n))
    ) {
      bones.rightArm = record(node);
    } else if (
      !bones.leftForeArm &&
      (/leftforearm/.test(n) || /^lower_arm_l(?:_\d+)?$/.test(n))
    ) {
      bones.leftForeArm = record(node);
    } else if (
      !bones.rightForeArm &&
      (/rightforearm/.test(n) || /^lower_arm_r(?:_\d+)?$/.test(n))
    ) {
      bones.rightForeArm = record(node);
    } else if (
      !bones.leftHand &&
      ((/lefthand/.test(n) && !/thumb|index|middle|ring|pinky/.test(n)) ||
        /^hand_l(?:_\d+)?$/.test(n))
    ) {
      bones.leftHand = record(node);
    } else if (
      !bones.rightHand &&
      ((/righthand/.test(n) && !/thumb|index|middle|ring|pinky/.test(n)) ||
        /^hand_r(?:_\d+)?$/.test(n))
    ) {
      bones.rightHand = record(node);
    } else if (
      !bones.leftUpLeg &&
      (/leftupleg/.test(n) || /^upper_leg_l(?:_\d+)?$/.test(n) || /^thigh_l(?:_\d+)?$/.test(n))
    ) {
      bones.leftUpLeg = record(node);
    } else if (
      !bones.rightUpLeg &&
      (/rightupleg/.test(n) || /^upper_leg_r(?:_\d+)?$/.test(n) || /^thigh_r(?:_\d+)?$/.test(n))
    ) {
      bones.rightUpLeg = record(node);
    } else if (
      !bones.leftLeg &&
      ((/leftleg/.test(n) && !/upleg/.test(n)) ||
        /^lower_leg_l(?:_\d+)?$/.test(n) ||
        /^calf_l(?:_\d+)?$/.test(n))
    ) {
      bones.leftLeg = record(node);
    } else if (
      !bones.rightLeg &&
      ((/rightleg/.test(n) && !/upleg/.test(n)) ||
        /^lower_leg_r(?:_\d+)?$/.test(n) ||
        /^calf_r(?:_\d+)?$/.test(n))
    ) {
      bones.rightLeg = record(node);
    }
  });

  if (!foundAny) return null;

  // Measure hip and head-top Y in wrap parent space (feet at y = 0)
  const parent = normalizedWrap.parent ?? normalizedWrap;
  parent.updateMatrixWorld(true);
  if (bones.hips) {
    bones.hips.getWorldPosition(tmpBonePos);
    parent.worldToLocal(tmpBonePos);
    if (Number.isFinite(tmpBonePos.y) && tmpBonePos.y > 0.4 && tmpBonePos.y < 1.35) {
      bones.hipsHeightM = tmpBonePos.y;
    }
  }
  if (bones.headTop) {
    bones.headTop.getWorldPosition(tmpBonePos);
    parent.worldToLocal(tmpBonePos);
    const delta = tmpBonePos.y - bones.hipsHeightM;
    if (Number.isFinite(delta) && delta > 0.45 && delta < 1.1) {
      bones.hipsToHeadTopM = delta;
    }
  } else if (bones.head) {
    bones.head.getWorldPosition(tmpBonePos);
    parent.worldToLocal(tmpBonePos);
    const delta = tmpBonePos.y + 0.21 - bones.hipsHeightM;
    if (Number.isFinite(delta) && delta > 0.45 && delta < 1.1) {
      bones.hipsToHeadTopM = delta;
    }
  }

  return bones;
}

/**
 * Applies a rotation around an axis expressed in character-root space (+X right, +Y up, -Z forward)
 * cleanly into a bone's local quaternion space, preventing bind-axis twists or T-pose artifacts.
 */
export function applyCharacterSpaceBoneRotation(
  referenceWrap: THREE.Object3D,
  bone: THREE.Object3D | undefined,
  axisX: number,
  axisY: number,
  axisZ: number,
  angleRad: number,
): void {
  if (!bone || Math.abs(angleRad) < 1e-5) return;
  const parent = bone.parent;
  if (!parent) return;

  referenceWrap.updateMatrixWorld(true);
  referenceWrap.getWorldQuaternion(tmpWorldQuat);
  parent.getWorldQuaternion(tmpParentWorldQuat);

  tmpLocalAxis.set(axisX, axisY, axisZ).normalize().applyQuaternion(tmpWorldQuat);
  tmpParentInvQuat.copy(tmpParentWorldQuat).invert();
  tmpLocalAxis.applyQuaternion(tmpParentInvQuat).normalize();

  tmpDeltaQuat.setFromAxisAngle(tmpLocalAxis, angleRad);
  bone.quaternion.premultiply(tmpDeltaQuat);
}

/**
 * Resets ALL captured humanoid bones (position, quaternion, and scale) back to their exact
 * sanitized bind rest pose and refreshes skeletons so prior AnimationMixer clips never leak
 * mutated bone offsets/scales into manual seated or horseback poses.
 */
export function resetHumanoidRigBones(bones: HumanoidRigBones): void {
  for (const bone of bones.allBones) {
    const pos = bones.basePos.get(bone);
    if (pos) bone.position.copy(pos);
    const quat = bones.baseQuat.get(bone);
    if (quat) bone.quaternion.copy(quat);
    const scl = bones.baseScale.get(bone);
    if (scl) bone.scale.copy(scl);
  }
  for (const skel of bones.skeletons) {
    skel.update();
  }
}

/**
 * Poses a normalized /models/player.glb skeleton cleanly into a natural SEATED posture inside
 * a vehicle cabin:
 * - Thighs bent forward (~84°) and shins bent straight down (~86°) tucked under the dash/seat
 * - Subtle relaxed torso recline against the seat backrest
 * - Driver: both hands reaching naturally onto the steering wheel (with subtle steering motion)
 * - Passenger: arms relaxed down and forearms resting comfortably on the lap (NEVER T-pose!)
 */
export function applySeatedHumanoidPose(
  referenceWrap: THREE.Object3D,
  bones: HumanoidRigBones | null,
  isDriver: boolean,
  steerAngle = 0,
): void {
  if (!bones) return;
  resetHumanoidRigBones(bones);

  // 1. Slight natural torso recline against the backrest + keep head level looking ahead
  applyCharacterSpaceBoneRotation(referenceWrap, bones.spine, 1, 0, 0, -0.1);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.spine1, 1, 0, 0, -0.05);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.neck, 1, 0, 0, 0.1);

  // 2. Seated legs: thighs forward (-Z) and knees bent downward (-Y) neatly into the footwell
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftUpLeg, 1, 0, 0, 1.46);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightUpLeg, 1, 0, 0, 1.46);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftUpLeg, 0, 1, 0, 0.08);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightUpLeg, 0, 1, 0, -0.08);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftLeg, 1, 0, 0, -1.52);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightLeg, 1, 0, 0, -1.52);

  // 3. Arms: lower out of ReadyPlayerMe A/T-pose, then position on steering wheel (driver) or lap (passenger)
  if (isDriver) {
    const steerDelta = clamp(steerAngle, -0.6, 0.6) * 0.24;
    // Left arm forward & slightly inward to 10-o'clock on steering wheel
    applyCharacterSpaceBoneRotation(referenceWrap, bones.leftArm, 0, 0, 1, 0.46);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.leftArm, 1, 0, 0, 0.86 - steerDelta);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.leftArm, 0, 1, 0, 0.16);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.leftForeArm, 1, 0, 0, 0.48);

    // Right arm forward & slightly inward to 2-o'clock on steering wheel
    applyCharacterSpaceBoneRotation(referenceWrap, bones.rightArm, 0, 0, -1, 0.46);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.rightArm, 1, 0, 0, 0.86 + steerDelta);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.rightArm, 0, 1, 0, -0.16);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.rightForeArm, 1, 0, 0, 0.48);
  } else {
    // Relaxed passenger: upper arms down beside torso, forearms resting forward on lap
    applyCharacterSpaceBoneRotation(referenceWrap, bones.leftArm, 0, 0, 1, 0.52);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.leftArm, 1, 0, 0, 0.34);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.leftForeArm, 1, 0, 0, 0.84);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.leftForeArm, 0, 1, 0, 0.24);

    applyCharacterSpaceBoneRotation(referenceWrap, bones.rightArm, 0, 0, -1, 0.52);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.rightArm, 1, 0, 0, 0.34);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.rightForeArm, 1, 0, 0, 0.84);
    applyCharacterSpaceBoneRotation(referenceWrap, bones.rightForeArm, 0, 1, 0, -0.24);
  }
}

/**
 * Poses a normalized /models/player.glb skeleton cleanly into a natural horseback riding posture:
 * - Resets all captured bones first to override any conflicting idle/walk pose
 * - Upright/slightly forward equestrian torso lean with dynamic pitch counter-compensation & gallop lean
 * - Knees bent snugly along the saddle flaps with shins tucked gently inward toward the stirrups
 * - Elbows relaxed down beside the ribs and forearms bent forward & inward so both hands sit
 *   naturally together just above the withers/mane holding the reins (never leaning back or arms wide)
 */
export function applyHorseRiderPose(
  referenceWrap: THREE.Object3D,
  bones: HumanoidRigBones | null,
  steerAngle = 0,
  horsePitch = 0,
  speedRatio = 0,
): void {
  if (!bones) return;
  resetHumanoidRigBones(bones);

  const clampedSteer = clamp(steerAngle, -1, 1);
  const clampedSpeed = clamp(speedRatio, 0, 1);
  // Counter-compensate uphill/rearing horse pitch (+pitch lifts nose -Z up & pushes +Y back)
  // Negative rotation around +X tilts the +Y torso FORWARD toward -Z!
  const pitchComp = clamp(horsePitch * 0.65, -0.28, 0.28);
  const gallopLean = clampedSpeed * 0.14;

  // 1. Upright/slightly forward torso lean + subtle turn into steering + level head gaze
  applyCharacterSpaceBoneRotation(
    referenceWrap,
    bones.spine,
    1,
    0,
    0,
    -0.1 - pitchComp * 0.55 - gallopLean * 0.55,
  );
  applyCharacterSpaceBoneRotation(
    referenceWrap,
    bones.spine1,
    1,
    0,
    0,
    -0.08 - pitchComp * 0.45 - gallopLean * 0.45,
  );
  applyCharacterSpaceBoneRotation(referenceWrap, bones.spine1, 0, 1, 0, clampedSteer * 0.08);
  applyCharacterSpaceBoneRotation(
    referenceWrap,
    bones.neck,
    1,
    0,
    0,
    0.16 + pitchComp * 0.72 + gallopLean * 0.65,
  );

  // 2. Legs hugging the saddle flaps, knees bent back & shins tucked gently inward near the stirrups
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftUpLeg, 0, 0, -1, 0.36);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightUpLeg, 0, 0, 1, 0.36);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftUpLeg, 1, 0, 0, 0.64);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightUpLeg, 1, 0, 0, 0.64);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftLeg, 1, 0, 0, -0.88);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightLeg, 1, 0, 0, -0.88);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftLeg, 0, 0, 1, 0.24);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightLeg, 0, 0, -1, 0.24);

  // 3. Arms: upper arms relaxed downward beside ribs, elbows bent forward & INWARD so both hands
  // sit naturally close together just above the withers/mane holding the leather reins.
  // Note: for a -Z forward forearm, -Y rotation brings LEFT hand inward (+X), +Y brings RIGHT hand inward (-X).
  const reinPull = clampedSteer * 0.14;
  const forwardReach = 0.24 + gallopLean * 0.35;

  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftArm, 0, 0, 1, 0.56);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftArm, 1, 0, 0, forwardReach - reinPull);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftForeArm, 1, 0, 0, 1.04 - reinPull * 0.25);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftForeArm, 0, 1, 0, -0.44);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftHand, 0, 0, 1, 0.34);

  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightArm, 0, 0, -1, 0.56);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightArm, 1, 0, 0, forwardReach + reinPull);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightForeArm, 1, 0, 0, 1.04 + reinPull * 0.25);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightForeArm, 0, 1, 0, 0.44);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightHand, 0, 0, -1, 0.34);
}

/**
 * Extracts world-space left & right hand palm positions for a posed humanoid (used to connect
 * dynamic horse reins cleanly to the rider's hands, with a saddle-relative fallback if bones aren't loaded).
 */
export function getHumanoidHandWorldPositions(
  riderRoot: THREE.Object3D,
  bones: HumanoidRigBones | null,
  outLeft: THREE.Vector3,
  outRight: THREE.Vector3,
): boolean {
  riderRoot.updateMatrixWorld(true);
  if (bones?.leftHand && bones?.rightHand) {
    bones.leftHand.getWorldPosition(outLeft);
    bones.rightHand.getWorldPosition(outRight);
    if (
      Number.isFinite(outLeft.x) &&
      Number.isFinite(outLeft.y) &&
      Number.isFinite(outRight.x) &&
      Number.isFinite(outRight.y)
    ) {
      return true;
    }
  }
  // Clean fallback hand anchor in riderRoot local space (just in front of torso above pommel/withers)
  outLeft.set(-0.08, 0.21, -0.27);
  outRight.set(0.08, 0.21, -0.27);
  riderRoot.localToWorld(outLeft);
  riderRoot.localToWorld(outRight);
  return true;
}

/**
 * Applies a relaxed standing / walking posture for remote avatars on foot (never T-pose).
 */
export function applyRelaxedStandingPose(
  referenceWrap: THREE.Object3D,
  bones: HumanoidRigBones | null,
  speedRatio: number,
  walkPhase: number,
): void {
  if (!bones) return;
  resetHumanoidRigBones(bones);

  const stride = Math.sin(walkPhase) * clamp(speedRatio, 0, 1);

  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftArm, 0, 0, 1, 0.34);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftArm, 1, 0, 0, -stride * 0.36);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftForeArm, 1, 0, 0, 0.14 + Math.max(0, -stride) * 0.18);

  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightArm, 0, 0, -1, 0.34);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightArm, 1, 0, 0, stride * 0.36);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightForeArm, 1, 0, 0, 0.14 + Math.max(0, stride) * 0.18);

  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftUpLeg, 1, 0, 0, stride * 0.42);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightUpLeg, 1, 0, 0, -stride * 0.42);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.leftLeg, 1, 0, 0, -Math.max(0, -stride) * 0.38);
  applyCharacterSpaceBoneRotation(referenceWrap, bones.rightLeg, 1, 0, 0, -Math.max(0, stride) * 0.38);
}

/**
 * Pure-quaternion analytical two-bone arm IK solver (shoulder -> elbow -> hand).
 * Computes exact shortest-arc bone rotations from the current world bone positions without ever
 * mutating bone translations or scales, preventing SkinnedMesh stretching across Blender, Mixamo,
 * and Wolf3D rigs alike.
 */
export function solveTwoBoneArmIK(
  upperArm: THREE.Object3D | undefined,
  foreArm: THREE.Object3D | undefined,
  hand: THREE.Object3D | undefined,
  targetWorldPos: THREE.Vector3,
  elbowPoleWorldPos: THREE.Vector3,
): boolean {
  if (!upperArm || !foreArm || !hand || !upperArm.parent || !foreArm.parent) {
    return false;
  }
  if (
    !Number.isFinite(targetWorldPos.x) ||
    !Number.isFinite(targetWorldPos.y) ||
    !Number.isFinite(targetWorldPos.z)
  ) {
    return false;
  }

  upperArm.parent.updateMatrixWorld(true);
  upperArm.getWorldPosition(tmpIkShoulder);
  foreArm.getWorldPosition(tmpIkElbow);
  hand.getWorldPosition(tmpIkHand);

  const l1 = tmpIkShoulder.distanceTo(tmpIkElbow);
  const l2 = tmpIkElbow.distanceTo(tmpIkHand);
  if (!Number.isFinite(l1) || !Number.isFinite(l2) || l1 < 0.05 || l2 < 0.05) {
    return false;
  }

  tmpIkDir.subVectors(targetWorldPos, tmpIkShoulder);
  const rawDist = tmpIkDir.length();
  if (rawDist < 1e-4) return false;
  tmpIkDir.divideScalar(rawDist);

  // Clamp reach strictly inside valid Law-of-Cosines triangle so elbows never hyper-extend or NaN
  const minReach = Math.abs(l1 - l2) + 0.025;
  const maxReach = (l1 + l2) * 0.985;
  const d = clamp(rawDist, minReach, maxReach);

  const cosAlpha = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  // Build orthogonal elbow bend direction from pole target
  tmpIkPoleDir.subVectors(elbowPoleWorldPos, tmpIkShoulder);
  const proj = tmpIkPoleDir.dot(tmpIkDir);
  tmpIkBendNormal.copy(tmpIkPoleDir).addScaledVector(tmpIkDir, -proj);
  if (tmpIkBendNormal.lengthSq() < 1e-6) {
    tmpIkBendNormal.set(0, -1, 0);
  } else {
    tmpIkBendNormal.normalize();
  }

  // Exact desired elbow world position
  tmpIkDesiredElbow
    .copy(tmpIkShoulder)
    .addScaledVector(tmpIkDir, l1 * cosAlpha)
    .addScaledVector(tmpIkBendNormal, l1 * sinAlpha);

  // Step 1: Rotate upperArm cleanly so shoulder->elbow aligns with shoulder->desiredElbow
  tmpIkCurVec.subVectors(tmpIkElbow, tmpIkShoulder);
  tmpIkWantVec.subVectors(tmpIkDesiredElbow, tmpIkShoulder);
  if (tmpIkCurVec.lengthSq() > 1e-8 && tmpIkWantVec.lengthSq() > 1e-8) {
    tmpIkCurVec.normalize();
    tmpIkWantVec.normalize();
    tmpIkDeltaWorld.setFromUnitVectors(tmpIkCurVec, tmpIkWantVec);

    upperArm.parent.getWorldQuaternion(tmpIkParentQuat);
    tmpIkParentInv.copy(tmpIkParentQuat).invert();
    tmpIkDeltaLocal.copy(tmpIkParentInv).multiply(tmpIkDeltaWorld).multiply(tmpIkParentQuat);

    if (Number.isFinite(tmpIkDeltaLocal.x) && Number.isFinite(tmpIkDeltaLocal.w)) {
      upperArm.quaternion.premultiply(tmpIkDeltaLocal).normalize();
      upperArm.updateMatrixWorld(true);
    }
  }

  // Step 2: Re-read updated elbow & hand positions and rotate foreArm so elbow->hand hits target
  foreArm.getWorldPosition(tmpIkElbow);
  hand.getWorldPosition(tmpIkHand);
  tmpIkCurVec.subVectors(tmpIkHand, tmpIkElbow);
  tmpIkWantVec.subVectors(targetWorldPos, tmpIkElbow);
  if (tmpIkCurVec.lengthSq() > 1e-8 && tmpIkWantVec.lengthSq() > 1e-8) {
    tmpIkCurVec.normalize();
    tmpIkWantVec.normalize();
    tmpIkDeltaWorld.setFromUnitVectors(tmpIkCurVec, tmpIkWantVec);

    foreArm.parent.getWorldQuaternion(tmpIkParentQuat);
    tmpIkParentInv.copy(tmpIkParentQuat).invert();
    tmpIkDeltaLocal.copy(tmpIkParentInv).multiply(tmpIkDeltaWorld).multiply(tmpIkParentQuat);

    if (Number.isFinite(tmpIkDeltaLocal.x) && Number.isFinite(tmpIkDeltaLocal.w)) {
      foreArm.quaternion.premultiply(tmpIkDeltaLocal).normalize();
      foreArm.updateMatrixWorld(true);
    }
  }

  return true;
}

/**
 * Drives a natural two-handed weapon grip across ALL humanoid rigs (`char_adventurer`, `char_casual`,
 * `char_tactical`, `player`):
 * - Subtle upper-torso aim-pitch & tactical shoulder turn (for rifle/shotgun comfort) + head aim pitch
 * - Analytical two-bone IK placing RIGHT hand on the trigger/pistol grip and LEFT hand on the
 *   foregrip/barrel support (or braced together on `pistol`), tracking aim pitch, breathing, bob,
 *   sprint low-ready, and recoil kickback as one rigid unit without distorting `SkinnedMesh` bones.
 */
export function applyTwoHandedWeaponIK(
  playerRoot: THREE.Object3D,
  referenceWrap: THREE.Object3D,
  bones: HumanoidRigBones | null,
  rightGripWorld: THREE.Vector3,
  leftGripWorld: THREE.Vector3,
  weaponKind: 'shotgun' | 'air_rifle' | 'pistol',
  aimPitch: number,
  sprintBlend = 0,
  recoilKick = 0,
): void {
  if (!bones) return;

  const isLongGun = weaponKind !== 'pistol';
  const clampedPitch = clamp(aimPitch, -0.52, 0.48);
  const readyFactor = clamp(1 - sprintBlend, 0, 1);

  // Subtle upper-torso aim pitch + tactical shooter stance (left shoulder angled forward toward foregrip)
  const torsoPitch = clampedPitch * 0.24 * readyFactor + recoilKick * 0.045;
  const torsoYaw = isLongGun ? -0.26 * readyFactor : -0.08 * readyFactor;
  if (Math.abs(torsoPitch) > 1e-4) {
    applyCharacterSpaceBoneRotation(referenceWrap, bones.spine1 ?? bones.spine, 1, 0, 0, torsoPitch);
  }
  if (Math.abs(torsoYaw) > 1e-4) {
    applyCharacterSpaceBoneRotation(referenceWrap, bones.spine1 ?? bones.spine, 0, 1, 0, torsoYaw);
  }
  if (bones.leftShoulder && isLongGun) {
    // Protract left clavicle subtly forward so left arm reaches rifle/shotgun foregrip effortlessly
    applyCharacterSpaceBoneRotation(referenceWrap, bones.leftShoulder, 0, 1, 0, -0.18 * readyFactor);
  }
  if (bones.head) {
    const headPitch = clampedPitch * 0.34 * readyFactor;
    if (Math.abs(headPitch) > 1e-4) {
      applyCharacterSpaceBoneRotation(referenceWrap, bones.head, 1, 0, 0, headPitch);
    }
    if (Math.abs(torsoYaw) > 1e-4) {
      applyCharacterSpaceBoneRotation(referenceWrap, bones.head, 0, 1, 0, -torsoYaw * 0.85);
    }
  }

  playerRoot.updateMatrixWorld(true);

  // Natural anatomical elbow pole positions in playerRoot local space (+X right, +Y up, -Z forward)
  tmpRightPoleWorld.set(isLongGun ? 0.56 : 0.44, 0.92 - sprintBlend * 0.08, 0.12);
  playerRoot.localToWorld(tmpRightPoleWorld);

  tmpLeftPoleWorld.set(isLongGun ? -0.34 : -0.44, 0.88 - sprintBlend * 0.08, isLongGun ? -0.04 : 0.08);
  playerRoot.localToWorld(tmpLeftPoleWorld);

  // Solve right arm (trigger/grip) and left arm (foregrip/barrel or braced pistol support)
  solveTwoBoneArmIK(
    bones.rightArm,
    bones.rightForeArm,
    bones.rightHand,
    rightGripWorld,
    tmpRightPoleWorld,
  );
  solveTwoBoneArmIK(
    bones.leftArm,
    bones.leftForeArm,
    bones.leftHand,
    leftGripWorld,
    tmpLeftPoleWorld,
  );

  for (const skel of bones.skeletons) {
    skel.update();
  }
}

/**
 * Positions a normalized 1.8m humanoid bodyGroup so that when `seated === true`, the character's
 * hips sit squarely at local `(0, 0, 0)` (the cabin seat cushion) with scale adjusted to the cabin;
 * and when `seated === false`, feet rest cleanly at local `y = 0` at full 1.8m scale.
 */
export function configureHumanoidBodyForSeat(
  bodyGroup: THREE.Group,
  bones: HumanoidRigBones | null,
  seated: boolean,
  seatScale = 0.84,
): void {
  if (seated) {
    const hipsY = bones?.hipsHeightM ?? DEFAULT_HIPS_HEIGHT_M;
    bodyGroup.scale.setScalar(seatScale);
    bodyGroup.position.set(0, -hipsY * seatScale, 0);
    bodyGroup.rotation.set(0, 0, 0);
  } else {
    bodyGroup.scale.set(1, 1, 1);
    bodyGroup.position.set(0, 0, 0);
    bodyGroup.rotation.set(0, 0, 0);
  }
}
