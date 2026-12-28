import * as THREE from 'three';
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
  baseQuat: Map<THREE.Object3D, THREE.Quaternion>;
  /** Measured standing hip Y in normalized 1.8m character space (default ~0.988m) */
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
    baseQuat: new Map(),
    hipsHeightM: DEFAULT_HIPS_HEIGHT_M,
    hipsToHeadTopM: DEFAULT_HIPS_TO_HEAD_TOP_M,
  };
  let foundAny = false;

  const record = (bone: THREE.Object3D): THREE.Object3D => {
    bones.baseQuat.set(bone, bone.quaternion.clone());
    foundAny = true;
    return bone;
  };

  model.traverse((node) => {
    if (!(node instanceof THREE.Bone) && node.type !== 'Bone') return;
    // Normalize Mixamo (`mixamorig:`), Blender (`upper_arm_L_07`), and Wolf3D (`LeftArm_27`) bone names
    const raw = node.name.toLowerCase();
    const n = raw.replace(/^mixamorig:/, '');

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
 * Resets all captured humanoid bones back to their clean bind rest pose.
 */
export function resetHumanoidRigBones(bones: HumanoidRigBones): void {
  for (const [bone, quat] of bones.baseQuat.entries()) {
    bone.quaternion.copy(quat);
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
