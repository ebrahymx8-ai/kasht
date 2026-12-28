import * as THREE from 'three';
import {
  getCharacterSpec,
  resolveAndLoadCharacterGltf,
  resolveInitialCharacterId,
  type CharacterId,
} from '../lib/characters.ts';
import {
  clamp,
  DESERT_ROCKS,
  sampleDriveableHeight,
  sampleDuneNormal,
  WORKSHOP_WALL_OBSTACLES,
  WORLD_RADIUS,
  type OrientedBoxObstacle,
} from '../lib/terrain.ts';
import type { WeaponId } from '../lib/progression.ts';
import type { RockObstacle, VehicleState } from '../lib/vehiclePhysics.ts';
import { createPlayerWeaponRig, type PlayerWeaponRig } from '../game/weaponMeshes.ts';
import {
  applyCharacterSpaceBoneRotation,
  applyHorseRiderPose,
  applySeatedHumanoidPose,
  applyTwoHandedWeaponIK,
  configureHumanoidBodyForSeat,
  getHumanoidHandWorldPositions,
  prepareNormalizedCharacterModel,
  resetHumanoidRigBones,
  type HumanoidRigBones,
} from './cabinOccupant.ts';
import type { OffroadRigVisual } from './offroadRig.ts';

export interface OnFootInput {
  /** -1 (back) to +1 (forward) relative to active camera */
  moveZ: number;
  /** -1 (left) to +1 (right) relative to active camera */
  moveX: number;
  /** Shift sprint modifier */
  sprint?: boolean;
}

export interface OnFootState {
  active: boolean;
  x: number;
  y: number;
  z: number;
  heading: number;
  canReenterVehicle: boolean;
  canAdjustOwnTires: boolean;
  distanceToVehicle: number;
}

const REENTER_DISTANCE_M = 5.4;
const OWN_TIRE_INTERACT_DISTANCE_M = 4.4;
const WALK_SPEED_MS = 4.8;
const SPRINT_SPEED_MS = 7.4;
const PLAYER_RADIUS = 0.48;
const PLAYER_TARGET_HEIGHT_M = 1.78;

/**
 * Grounded on-foot desert driver controller supporting the 3-character local pool
 * (`char_adventurer`, `char_casual`, `char_tactical`) plus `/models/player.glb` fallback:
 * - Strict separation between embedded `AnimationMixer` clips and manual bone poses
 * - Clean bind-matrix sanitization & skinned `Box3` 1.78m height normalization grounded to `y = 0`
 * - Smooth upright ground snapping on terrain heightmap & workshop slab
 */
export class PlayerOnFootController {
  public readonly state: OnFootState = {
    active: false,
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    canReenterVehicle: false,
    canAdjustOwnTires: false,
    distanceToVehicle: 0,
  };

  private readonly root: THREE.Group;
  private readonly bodyGroup: THREE.Group;
  private readonly fallbackMeshGroup: THREE.Group;
  private readonly shadowRing: THREE.Mesh;
  private readonly weaponRig: PlayerWeaponRig;
  private readonly tmpHandPos = new THREE.Vector3();
  private readonly tmpRightGripWorld = new THREE.Vector3();
  private readonly tmpLeftGripWorld = new THREE.Vector3();
  private readonly tmpSeatPos = new THREE.Vector3();
  private readonly tmpSeatQuat = new THREE.Quaternion();
  private activeWeaponId: WeaponId = 'air_rifle';
  private lastAimPitch = 0;
  private isScoped = false;
  private measuredShoulderHeightM = 1.42;
  private glbAvatarWrap: THREE.Group | null = null;
  private glbModelRoot: THREE.Group | null = null;
  private rigBones: HumanoidRigBones | null = null;
  private activeCharacterId: CharacterId;
  private characterLoadToken = 0;
  private isSeatedInCabin = true;
  private isMountedOnHorse = false;
  private seatedIsDriver = true;
  private seatedScale = 0.84;
  private seatedSteerAngle = 0;
  private mountedHorsePitch = 0;
  private mountedSpeedRatio = 0;
  private walkPhase = 0;
  private idlePhase = 0;
  private smoothSlopePitch = 0;

  // AnimationMixer state (active when loaded character GLB ships embedded AnimationClips)
  private mixer: THREE.AnimationMixer | null = null;
  private idleAction: THREE.AnimationAction | null = null;
  private walkAction: THREE.AnimationAction | null = null;
  private runAction: THREE.AnimationAction | null = null;
  private hasLocomotionClips = false;
  private mixerSuspended = false;
  private animIdleWeight = 1;
  private animWalkWeight = 0;
  private animRunWeight = 0;
  private isDisposed = false;

  constructor(scene: THREE.Scene, initialCharacterId?: CharacterId) {
    this.activeCharacterId = initialCharacterId ?? resolveInitialCharacterId();
    this.root = new THREE.Group();
    this.root.visible = false;

    this.bodyGroup = new THREE.Group();
    this.root.add(this.bodyGroup);

    this.fallbackMeshGroup = new THREE.Group();
    this.bodyGroup.add(this.fallbackMeshGroup);

    // Dedicated weaponMount attached directly to player root (world scale 1.0, never shrunk by player.glb normalization)
    this.weaponRig = createPlayerWeaponRig();
    this.root.add(this.weaponRig.mountGroup);

    const tunicMat = new THREE.MeshStandardMaterial({
      color: '#d8cbb4',
      roughness: 0.85,
      metalness: 0.02,
    });
    const vestMat = new THREE.MeshStandardMaterial({
      color: '#2e3338',
      roughness: 0.82,
      metalness: 0.08,
    });
    const skinMat = new THREE.MeshStandardMaterial({
      color: '#b88862',
      roughness: 0.78,
    });
    const capMat = new THREE.MeshStandardMaterial({
      color: '#a83a28',
      roughness: 0.88,
    });

    // Capsule fallback (only shown while /models/player.glb loads or if loading fails)
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.8, 6, 12), tunicMat);
    torso.position.y = 0.69;
    torso.castShadow = true;
    torso.receiveShadow = true;
    torso.frustumCulled = false;
    this.fallbackMeshGroup.add(torso);

    const vest = new THREE.Mesh(new THREE.CylinderGeometry(0.255, 0.25, 0.48, 12), vestMat);
    vest.position.y = 0.98;
    vest.castShadow = true;
    vest.frustumCulled = false;
    this.fallbackMeshGroup.add(vest);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), skinMat);
    head.position.y = 1.5;
    head.castShadow = true;
    head.frustumCulled = false;
    this.fallbackMeshGroup.add(head);

    const headwear = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.21, 0.14, 12), capMat);
    headwear.position.y = 1.58;
    headwear.castShadow = true;
    headwear.frustumCulled = false;
    this.fallbackMeshGroup.add(headwear);

    // Preload assigned local character GLB (char_adventurer / char_casual / char_tactical, fallback player.glb)
    this.loadCharacterModel(this.activeCharacterId);

    // Subtle ground contact ring so character looks firmly planted on bright sand & workshop slab (hidden while seated in cabin)
    this.shadowRing = new THREE.Mesh(
      new THREE.CircleGeometry(0.42, 16),
      new THREE.MeshBasicMaterial({
        color: '#4a3826',
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
      }),
    );
    this.shadowRing.rotation.x = -Math.PI / 2;
    this.shadowRing.position.y = 0.02;
    this.shadowRing.visible = false;
    this.root.add(this.shadowRing);

    scene.add(this.root);
  }

  public getCharacterId(): CharacterId {
    return this.activeCharacterId;
  }

  /**
   * Switches the active local player character model cleanly at runtime (e.g. from room
   * duplicate-avoidance assignment or the compact character switcher in the drawer).
   */
  public setCharacterId(id: CharacterId): void {
    if (this.activeCharacterId === id && (this.glbAvatarWrap || this.characterLoadToken > 0)) {
      return;
    }
    this.activeCharacterId = id;
    this.loadCharacterModel(id);
  }

  /**
   * Resolves and mounts the assigned character GLB/GLTF cleanly (falling back to /models/player.glb),
   * forcing visible=true & frustumCulled=false on all sub-meshes, normalizing height to ~1.78m from
   * Box3, grounding feet to y=0, and preserving any active cabin seat or horse saddle pose.
   */
  private loadCharacterModel(id: CharacterId): void {
    const token = ++this.characterLoadToken;
    const spec = getCharacterSpec(id);

    void resolveAndLoadCharacterGltf(id).then((resolved) => {
      if (this.isDisposed || token !== this.characterLoadToken) return;
      if (!resolved) {
        console.warn(
          `[desert-offroad] Character "${id}" and fallback /models/player.glb could not be loaded; keeping capsule fallback.`,
        );
        return;
      }

      try {
        // Detach previous character wrapper & animation mixer cleanly without disposing shared cache geometry
        if (this.mixer) {
          this.mixer.stopAllAction();
          if (this.glbModelRoot) {
            this.mixer.uncacheRoot(this.glbModelRoot);
          }
          this.mixer = null;
          this.idleAction = null;
          this.walkAction = null;
          this.runAction = null;
          this.hasLocomotionClips = false;
        }
        if (this.glbAvatarWrap) {
          this.bodyGroup.remove(this.glbAvatarWrap);
          this.glbAvatarWrap = null;
          this.glbModelRoot = null;
        }

        const targetHeight = spec.targetHeightM || PLAYER_TARGET_HEIGHT_M;
        const { wrap, model, rigBones } = prepareNormalizedCharacterModel(
          resolved.asset.scene,
          targetHeight,
        );

        this.glbAvatarWrap = wrap;
        this.glbModelRoot = model;
        this.bodyGroup.add(wrap);

        // Hide capsule placeholder once character GLB is mounted
        this.fallbackMeshGroup.visible = false;

        this.rigBones = rigBones;
        this.mixerSuspended = false;
        this.measuredShoulderHeightM = this.computeShoulderHeightLocal(rigBones);

        if (resolved.asset.animations.length > 0) {
          this.setupAnimations(model, resolved.asset.animations);
        }

        if (this.isMountedOnHorse) {
          this.suspendMixerForManualPose();
          this.root.visible = true;
          this.bodyGroup.visible = true;
          wrap.visible = true;
          configureHumanoidBodyForSeat(this.bodyGroup, this.rigBones, true, this.seatedScale);
          this.root.updateMatrixWorld(true);
          applyHorseRiderPose(
            wrap,
            this.rigBones,
            this.seatedSteerAngle,
            this.mountedHorsePitch,
            this.mountedSpeedRatio,
          );
          this.root.updateMatrixWorld(true);
        } else if (this.isSeatedInCabin) {
          this.suspendMixerForManualPose();
          configureHumanoidBodyForSeat(this.bodyGroup, this.rigBones, true, this.seatedScale);
          this.root.updateMatrixWorld(true);
          applySeatedHumanoidPose(wrap, this.rigBones, this.seatedIsDriver, this.seatedSteerAngle);
        } else if (!this.mixer) {
          this.applyNaturalArmAndStridePose(0, 0, true, false, 0);
        }
      } catch (err) {
        console.warn(
          `[desert-offroad] Failed to mount character "${id}" (${resolved.url}); keeping fallback:`,
          err,
        );
      }
    });
  }

  private ensurePlayerGlbLoaded(): void {
    if (!this.glbAvatarWrap && this.characterLoadToken === 0) {
      this.loadCharacterModel(this.activeCharacterId);
    }
  }

  private applyRootAxisRotation(
    bone: THREE.Object3D | undefined,
    axisX: number,
    axisY: number,
    axisZ: number,
    angleRad: number,
  ): void {
    if (!this.glbAvatarWrap) return;
    applyCharacterSpaceBoneRotation(this.glbAvatarWrap, bone, axisX, axisY, axisZ, angleRad);
  }

  /**
   * Procedural limb/torso/head locomotion fallback synced to velocity, sprint state, and terrain slope.
   * Used for rigs without walk/run clips (e.g. char_casual, char_tactical while moving, or player.glb).
   */
  private applyNaturalArmAndStridePose(
    speedRatio: number,
    phase: number,
    includeLegsAndSpine: boolean,
    isSprinting = false,
    slopePitch = 0,
  ): void {
    const b = this.rigBones;
    if (!b) return;

    const reset = (bone?: THREE.Object3D): void => {
      if (!bone) return;
      const base = b.baseQuat.get(bone);
      if (base) bone.quaternion.copy(base);
    };

    if (includeLegsAndSpine) {
      resetHumanoidRigBones(b);
    } else {
      reset(b.leftShoulder);
      reset(b.rightShoulder);
      reset(b.leftArm);
      reset(b.rightArm);
      reset(b.leftForeArm);
      reset(b.rightForeArm);
      reset(b.leftHand);
      reset(b.rightHand);
    }

    const sprintBoost = isSprinting ? 1.28 : 1.0;
    const stride = Math.sin(phase) * speedRatio * sprintBoost;
    const breath = Math.sin(this.idlePhase * 2.1);

    // Left arm stays relaxed at the left side with natural walking/sprinting swing
    this.applyRootAxisRotation(b.leftArm, 0, 0, 1, 0.28);
    this.applyRootAxisRotation(b.leftArm, 1, 0, 0, -stride * 0.38);
    this.applyRootAxisRotation(
      b.leftForeArm,
      1,
      0,
      0,
      (isSprinting ? 0.34 : 0.14) + Math.max(0, -stride) * 0.22,
    );

    // Right arm holds the active hunting weapon cleanly forward in front of the right side
    const aimTilt = clamp(this.lastAimPitch * 0.45, -0.35, 0.35);
    this.applyRootAxisRotation(b.rightArm, 0, 0, -1, 0.24);
    this.applyRootAxisRotation(b.rightArm, 1, 0, 0, 0.72 + aimTilt + stride * 0.08);
    this.applyRootAxisRotation(b.rightForeArm, 1, 0, 0, 0.52 + breath * 0.018);

    if (includeLegsAndSpine) {
      // Smooth alternating leg stride strictly along character forward/back plane
      this.applyRootAxisRotation(b.leftUpLeg, 1, 0, 0, stride * 0.46);
      this.applyRootAxisRotation(b.rightUpLeg, 1, 0, 0, -stride * 0.46);
      this.applyRootAxisRotation(b.leftLeg, 1, 0, 0, -Math.max(0, -stride) * 0.42);
      this.applyRootAxisRotation(b.rightLeg, 1, 0, 0, -Math.max(0, stride) * 0.42);
      const torsoLean =
        speedRatio * (isSprinting ? 0.14 : 0.06) +
        clamp(slopePitch * 0.35, -0.14, 0.16) +
        (1 - speedRatio) * breath * 0.014;
      this.applyRootAxisRotation(b.spine, 1, 0, 0, torsoLean);
      this.applyRootAxisRotation(b.head, 1, 0, 0, -torsoLean * 0.45 + aimTilt * 0.35);
    }
  }

  /**
   * Stops active AnimationMixer clips and restores the clean bind rest pose before applying
   * manual cabin seating or horseback riding poses so clips and manual bones NEVER conflict.
   */
  private suspendMixerForManualPose(): void {
    if (!this.mixer || this.mixerSuspended) return;
    this.mixer.stopAllAction();
    this.mixerSuspended = true;
    if (this.rigBones) {
      resetHumanoidRigBones(this.rigBones);
    }
  }

  /**
   * Restores clean bind rest pose and resumes embedded AnimationMixer clips when returning on foot.
   */
  private resumeMixerForOnFoot(): void {
    if (!this.mixer || !this.mixerSuspended) return;
    if (this.rigBones) {
      resetHumanoidRigBones(this.rigBones);
    }
    this.mixerSuspended = false;
    this.animIdleWeight = 1;
    this.animWalkWeight = 0;
    this.animRunWeight = 0;
    if (this.idleAction) {
      this.idleAction.reset();
      this.idleAction.enabled = true;
      this.idleAction.setEffectiveWeight(1);
      this.idleAction.play();
    }
    if (this.walkAction && this.walkAction !== this.idleAction) {
      this.walkAction.reset();
      this.walkAction.enabled = true;
      this.walkAction.setEffectiveWeight(0);
      this.walkAction.play();
    }
    if (
      this.runAction &&
      this.runAction !== this.idleAction &&
      this.runAction !== this.walkAction
    ) {
      this.runAction.reset();
      this.runAction.enabled = true;
      this.runAction.setEffectiveWeight(0);
      this.runAction.play();
    }
  }

  private setupAnimations(model: THREE.Group, rawClips: THREE.AnimationClip[]): void {
    const mixer = new THREE.AnimationMixer(model);

    const isPoseOrDeath = (name: string): boolean => /t-?pose|a-?pose|dead|death|die/i.test(name);

    const idleClip =
      rawClips.find((c) => /(\||^|_)idle(_animation)?$/i.test(c.name)) ??
      rawClips.find((c) => /idle|stand|breath/i.test(c.name) && !isPoseOrDeath(c.name)) ??
      rawClips.find((c) => !/walk|run|jog|sprint/i.test(c.name) && !isPoseOrDeath(c.name)) ??
      null;

    const walkClip =
      rawClips.find((c) => /(\||^|_)walk$/i.test(c.name)) ??
      rawClips.find(
        (c) => /walk|jog|stride/i.test(c.name) && !/side|back|left|right/i.test(c.name),
      ) ??
      null;

    const runClip =
      rawClips.find((c) => /(\||^|_)run$/i.test(c.name)) ??
      rawClips.find((c) => /\brun\b|sprint/i.test(c.name) && !/side|back/i.test(c.name)) ??
      null;

    this.mixer = mixer;
    this.idleAction = idleClip ? mixer.clipAction(idleClip) : null;
    this.walkAction = walkClip ? mixer.clipAction(walkClip) : null;
    this.runAction = runClip ? mixer.clipAction(runClip) : null;
    this.hasLocomotionClips = Boolean(
      (this.walkAction && this.walkAction !== this.idleAction) ||
        (this.runAction && this.runAction !== this.idleAction),
    );
    this.animIdleWeight = 1;
    this.animWalkWeight = 0;
    this.animRunWeight = 0;

    if (this.idleAction) {
      this.idleAction.enabled = true;
      this.idleAction.setEffectiveWeight(1);
      this.idleAction.play();
    }
    if (this.walkAction && this.walkAction !== this.idleAction) {
      this.walkAction.enabled = true;
      this.walkAction.setEffectiveWeight(0);
      this.walkAction.play();
    }
    if (
      this.runAction &&
      this.runAction !== this.idleAction &&
      this.runAction !== this.walkAction
    ) {
      this.runAction.enabled = true;
      this.runAction.setEffectiveWeight(0);
      this.runAction.play();
    }
  }

  /**
   * Measures the character's right-shoulder height in player-root local coordinates (feet at y = 0)
   * so the two-handed weapon anchor aligns naturally with every 1.78m character's shoulders.
   */
  private computeShoulderHeightLocal(bones: HumanoidRigBones | null): number {
    const ref = bones?.rightArm ?? bones?.rightShoulder;
    if (!ref) return 1.42;
    this.root.updateMatrixWorld(true);
    ref.getWorldPosition(this.tmpHandPos);
    // Measure in bodyGroup local space so standing shoulder height is exact even if character swapped while seated
    this.bodyGroup.worldToLocal(this.tmpHandPos);
    if (Number.isFinite(this.tmpHandPos.y) && this.tmpHandPos.y > 1.2 && this.tmpHandPos.y < 1.6) {
      return this.tmpHandPos.y;
    }
    return 1.42;
  }

  private applyActiveWeaponTwoHandedPose(): void {
    if (!this.state.active || !this.glbAvatarWrap || !this.rigBones) return;
    if (!this.weaponRig.getGripWorldPositions(this.tmpRightGripWorld, this.tmpLeftGripWorld)) return;
    applyTwoHandedWeaponIK(
      this.root,
      this.glbAvatarWrap,
      this.rigBones,
      this.tmpRightGripWorld,
      this.tmpLeftGripWorld,
      this.activeWeaponId,
      this.lastAimPitch,
      this.weaponRig.getSprintBlend(),
      this.weaponRig.getRecoilKick(),
    );
  }

  public setActiveWeapon(id: WeaponId): void {
    this.activeWeaponId = id;
    this.weaponRig.setActiveWeapon(id, this.state.active);
    if (this.state.active) {
      this.weaponRig.update(0, this.lastAimPitch, this.walkPhase, 0, true, {
        isSprinting: false,
        isScoped: this.isScoped,
        shoulderHeightM: this.measuredShoulderHeightM,
      });
      this.applyActiveWeaponTwoHandedPose();
    }
  }

  public setScoped(scoped: boolean): void {
    this.isScoped = scoped;
  }

  public triggerWeaponRecoil(id: WeaponId): void {
    this.weaponRig.triggerRecoil(id);
  }

  public setAimPitch(pitchRad: number): void {
    if (Number.isFinite(pitchRad)) {
      this.lastAimPitch = pitchRad;
    }
  }

  /**
   * Directly sets the on-foot player's horizontal facing yaw (driven by mouse look / PointerLock),
   * rotating /models/player.glb and the attached weaponMount into the aim direction immediately.
   */
  public setAimYaw(yawRad: number): void {
    if (!Number.isFinite(yawRad)) return;
    this.state.heading = yawRad;
    this.root.rotation.y = yawRad;
  }

  /**
   * Attempts to exit the vehicle (when stopped/slow) or re-enter (when on foot near the vehicle).
   */
  public toggle(vehicleState: VehicleState): boolean {
    if (!this.state.active) {
      // Allow exiting only when vehicle is stopped or very slow and not flipped
      if (vehicleState.speedKmh > 7.5 || vehicleState.flipped) {
        return false;
      }

      // Ensure /models/player.glb is loaded & active (never leave capsule visible once GLB is mounted)
      this.ensurePlayerGlbLoaded();
      if (this.glbAvatarWrap) {
        this.glbAvatarWrap.visible = true;
        this.fallbackMeshGroup.visible = false;
      }

      // Spawn beside the driver's left door (fallback right side if blocked by rock or wall)
      const rightX = Math.cos(vehicleState.heading);
      const rightZ = -Math.sin(vehicleState.heading);
      let spawnX = vehicleState.position.x - rightX * 2.15;
      let spawnZ = vehicleState.position.z - rightZ * 2.15;

      const isBlocked = (sx: number, sz: number): boolean => {
        if (DESERT_ROCKS.some((r) => Math.hypot(sx - r.x, sz - r.z) < r.radius + 0.9)) {
          return true;
        }
        return WORKSHOP_WALL_OBSTACLES.some((box) => {
          const dx = sx - box.cx;
          const dz = sz - box.cz;
          const cosY = Math.cos(box.yaw);
          const sinY = Math.sin(box.yaw);
          const localX = dx * cosY - dz * sinY;
          const localZ = dx * sinY + dz * cosY;
          return (
            Math.abs(localX) < box.halfW + PLAYER_RADIUS + 0.25 &&
            Math.abs(localZ) < box.halfD + PLAYER_RADIUS + 0.25
          );
        });
      };

      if (isBlocked(spawnX, spawnZ)) {
        spawnX = vehicleState.position.x + rightX * 2.15;
        spawnZ = vehicleState.position.z + rightZ * 2.15;
      }

      this.state.active = true;
      this.state.x = spawnX;
      this.state.z = spawnZ;
      this.state.y = sampleDriveableHeight(spawnX, spawnZ);
      this.state.heading = vehicleState.heading;
      this.state.distanceToVehicle = Math.hypot(
        spawnX - vehicleState.position.x,
        spawnZ - vehicleState.position.z,
      );
      this.state.canReenterVehicle = true;
      this.state.canAdjustOwnTires = this.state.distanceToVehicle <= OWN_TIRE_INTERACT_DISTANCE_M;

      this.isSeatedInCabin = false;
      this.isMountedOnHorse = false;
      this.shadowRing.visible = true;
      this.root.quaternion.identity();
      this.root.position.set(this.state.x, this.state.y, this.state.z);
      this.root.rotation.set(0, this.state.heading, 0);
      this.root.visible = true;
      this.resumeMixerForOnFoot();
      configureHumanoidBodyForSeat(this.bodyGroup, this.rigBones, false, 1);
      if (this.rigBones && !this.mixer) {
        this.applyNaturalArmAndStridePose(0, 0, true);
      }
      this.weaponRig.setActiveWeapon(this.activeWeaponId, true);
      this.weaponRig.update(0, this.lastAimPitch, this.walkPhase, 0, true, {
        isSprinting: false,
        isScoped: this.isScoped,
        shoulderHeightM: this.measuredShoulderHeightM,
      });
      this.applyActiveWeaponTwoHandedPose();
      return true;
    }

    // Re-enter vehicle if within range
    if (this.state.distanceToVehicle <= REENTER_DISTANCE_M) {
      this.forceEnterVehicle();
      return true;
    }
    return false;
  }

  public forceEnterVehicle(): void {
    this.state.active = false;
    this.state.canReenterVehicle = false;
    this.state.canAdjustOwnTires = false;
    this.isSeatedInCabin = true;
    this.isMountedOnHorse = false;
    this.seatedIsDriver = true;
    this.shadowRing.visible = false;
    this.weaponRig.mountGroup.visible = false;
  }

  /** Places the on-foot player cleanly on the ground at a specific world position (e.g. exiting a friend's car) */
  public placeOnGround(x: number, y: number, z: number, heading: number): void {
    this.ensurePlayerGlbLoaded();
    this.state.active = true;
    this.state.x = x;
    this.state.y = y;
    this.state.z = z;
    this.state.heading = heading;
    this.isSeatedInCabin = false;
    this.isMountedOnHorse = false;
    this.shadowRing.visible = true;
    this.root.quaternion.identity();
    this.root.position.set(x, y, z);
    this.root.rotation.set(0, heading, 0);
    this.root.visible = true;
    this.bodyGroup.visible = true;
    if (this.glbAvatarWrap) {
      this.glbAvatarWrap.visible = true;
      this.fallbackMeshGroup.visible = false;
    }
    this.resumeMixerForOnFoot();
    configureHumanoidBodyForSeat(this.bodyGroup, this.rigBones, false, 1);
    if (this.rigBones && !this.mixer) {
      this.applyNaturalArmAndStridePose(0, 0, true);
    }
    this.weaponRig.setActiveWeapon(this.activeWeaponId, false);
  }

  /**
   * Drives a smooth scripted stepping pose beside the open vehicle door during enter/exit animations,
   * keeping the player mesh strictly visible (`visible = true`, `frustumCulled = false`) and grounded.
   */
  public setDoorTransitionPose(
    x: number,
    y: number,
    z: number,
    heading: number,
    strideRatio: number,
    dt: number,
  ): void {
    this.ensurePlayerGlbLoaded();
    this.state.x = x;
    this.state.y = y;
    this.state.z = z;
    this.state.heading = heading;
    this.isSeatedInCabin = false;
    this.isMountedOnHorse = false;
    this.shadowRing.visible = true;
    this.weaponRig.mountGroup.visible = false;
    this.root.visible = true;
    this.bodyGroup.visible = true;
    if (this.glbAvatarWrap) {
      this.glbAvatarWrap.visible = true;
      this.fallbackMeshGroup.visible = false;
    }
    this.root.quaternion.identity();
    this.root.position.set(x, y, z);
    this.root.rotation.set(0, heading, 0);
    this.resumeMixerForOnFoot();
    configureHumanoidBodyForSeat(this.bodyGroup, this.rigBones, false, 1);
    this.idlePhase += dt;
    if (strideRatio > 0.05) {
      this.walkPhase += dt * (7.5 + strideRatio * 3.5);
    } else {
      this.walkPhase *= Math.exp(-8 * dt);
    }
    if (this.mixer && this.hasLocomotionClips && this.walkAction) {
      this.idleAction?.setEffectiveWeight(1 - strideRatio);
      this.walkAction.setEffectiveWeight(strideRatio);
      this.runAction?.setEffectiveWeight(0);
      this.walkAction.timeScale = 1.05;
      this.mixer.update(dt);
      this.bodyGroup.position.y = 0;
    } else if (this.mixer && this.idleAction) {
      // Exclusive embedded idle clip + clean root-helper stride bob (zero manual bone edits!)
      this.idleAction.setEffectiveWeight(1);
      this.mixer.update(dt);
      this.bodyGroup.position.y =
        strideRatio > 0.05 ? Math.abs(Math.sin(this.walkPhase)) * 0.045 * strideRatio : 0;
    } else if (this.rigBones) {
      this.applyNaturalArmAndStridePose(strideRatio, this.walkPhase, true, false, 0);
      this.bodyGroup.position.y =
        strideRatio > 0.05 ? Math.abs(Math.sin(this.walkPhase)) * 0.04 * strideRatio : 0;
    } else {
      this.bodyGroup.position.y =
        strideRatio > 0.05 ? Math.abs(Math.sin(this.walkPhase)) * 0.04 * strideRatio : 0;
    }
  }

  /**
   * Keeps the local player visibly seated inside the vehicle cabin (never standing on the roof or T-posing)
   * with hips anchored to the per-vehicle interior seat cushion, legs tucked under the dash, and arms on
   * the steering wheel (driver) or resting comfortably on the lap (passenger).
   */
  public syncSeatedInCabin(
    seatPos: THREE.Vector3,
    vehicleQuat: THREE.Quaternion,
    seatScale: number,
    isDriver: boolean,
    steerAngle = 0,
  ): void {
    this.isSeatedInCabin = true;
    this.isMountedOnHorse = false;
    this.seatedIsDriver = isDriver;
    this.seatedScale = seatScale;
    this.seatedSteerAngle = steerAngle;
    this.shadowRing.visible = false;
    this.weaponRig.mountGroup.visible = false;

    this.root.visible = true;
    this.bodyGroup.visible = true;
    this.root.scale.set(1, 1, 1);
    this.root.position.copy(seatPos);
    this.root.quaternion.copy(vehicleQuat);

    this.suspendMixerForManualPose();
    configureHumanoidBodyForSeat(this.bodyGroup, this.rigBones, true, seatScale);
    this.root.updateMatrixWorld(true);
    if (this.glbAvatarWrap && this.rigBones) {
      applySeatedHumanoidPose(this.glbAvatarWrap, this.rigBones, isDriver, steerAngle);
    }
  }

  /** Keeps local driver visibly seated in seat 0 of their own vehicle rig every frame */
  public syncSeatedInLocalVehicle(rig: OffroadRigVisual, steerAngle: number): void {
    if (this.state.active) return;
    const seatInfo = rig.getSeatWorldTransform(0, this.tmpSeatPos, this.tmpSeatQuat);
    this.syncSeatedInCabin(this.tmpSeatPos, this.tmpSeatQuat, seatInfo.scale, true, steerAngle);
  }

  /** Locks local player visibly seated inside a remote driver's cabin seat while riding as passenger */
  public setSeatedInRemoteVehicle(
    seatPos: THREE.Vector3,
    vehicleQuat: THREE.Quaternion,
    vehicleYaw: number,
    seatScale: number,
  ): void {
    this.state.active = true;
    this.state.x = seatPos.x;
    this.state.y = seatPos.y;
    this.state.z = seatPos.z;
    this.state.heading = vehicleYaw;
    this.state.canReenterVehicle = false;
    this.state.canAdjustOwnTires = false;
    this.syncSeatedInCabin(seatPos, vehicleQuat, seatScale, false, 0);
  }

  /** Locks local player visibly seated ON TOP of an Arabian horse saddle with equestrian rein pose */
  public setMountedOnHorse(
    saddlePos: THREE.Vector3,
    saddleQuat: THREE.Quaternion,
    horseHeading: number,
    steer = 0,
    horsePitch = 0,
    speedRatio = 0,
  ): void {
    this.state.active = true;
    this.state.x = saddlePos.x;
    this.state.y = saddlePos.y;
    this.state.z = saddlePos.z;
    this.state.heading = horseHeading;
    this.state.canReenterVehicle = false;
    this.state.canAdjustOwnTires = false;

    this.isSeatedInCabin = false;
    this.isMountedOnHorse = true;
    this.seatedIsDriver = true;
    this.seatedScale = 1.0;
    this.seatedSteerAngle = steer;
    this.mountedHorsePitch = horsePitch;
    this.mountedSpeedRatio = speedRatio;
    this.shadowRing.visible = false;
    this.weaponRig.mountGroup.visible = false;

    // Force rider hierarchy strictly visible at full world scale (never hidden by vehicle-enter logic)
    this.root.visible = true;
    this.root.scale.set(1, 1, 1);
    this.bodyGroup.visible = true;
    if (this.glbAvatarWrap) {
      this.glbAvatarWrap.visible = true;
      this.fallbackMeshGroup.visible = false;
    } else {
      this.fallbackMeshGroup.visible = true;
    }

    this.suspendMixerForManualPose();
    this.root.position.copy(saddlePos);
    this.root.quaternion.copy(saddleQuat);
    configureHumanoidBodyForSeat(this.bodyGroup, this.rigBones, true, 1.0);
    // Update root/bodyGroup world matrices BEFORE bone pose so character-space axes align 1:1 with horse heading
    this.root.updateMatrixWorld(true);
    if (this.glbAvatarWrap && this.rigBones) {
      applyHorseRiderPose(this.glbAvatarWrap, this.rigBones, steer, horsePitch, speedRatio);
      // Refresh bone world matrices so rein anchors lock directly to posed hands on this exact frame
      this.root.updateMatrixWorld(true);
    }
  }

  /** Returns the posed world-space left & right hand positions for dynamic horse rein attachment */
  public getRiderHandWorldPositions(outLeft: THREE.Vector3, outRight: THREE.Vector3): boolean {
    return getHumanoidHandWorldPositions(this.root, this.rigBones, outLeft, outRight);
  }

  private resolveOrientedBox(box: OrientedBoxObstacle): void {
    const cosY = Math.cos(box.yaw);
    const sinY = Math.sin(box.yaw);
    const dx = this.state.x - box.cx;
    const dz = this.state.z - box.cz;
    const localX = dx * cosY - dz * sinY;
    const localZ = dx * sinY + dz * cosY;

    const clampedX = clamp(localX, -box.halfW, box.halfW);
    const clampedZ = clamp(localZ, -box.halfD, box.halfD);
    const diffX = localX - clampedX;
    const diffZ = localZ - clampedZ;
    const distSq = diffX * diffX + diffZ * diffZ;

    if (distSq >= PLAYER_RADIUS * PLAYER_RADIUS) return;

    let pushLocalX = 0;
    let pushLocalZ = 0;
    if (distSq > 1e-6) {
      const dist = Math.sqrt(distSq);
      const pen = PLAYER_RADIUS - dist;
      pushLocalX = (diffX / dist) * pen;
      pushLocalZ = (diffZ / dist) * pen;
    } else {
      const penX = box.halfW - Math.abs(localX) + PLAYER_RADIUS;
      const penZ = box.halfD - Math.abs(localZ) + PLAYER_RADIUS;
      if (penX < penZ) {
        pushLocalX = localX >= 0 ? penX : -penX;
      } else {
        pushLocalZ = localZ >= 0 ? penZ : -penZ;
      }
    }

    this.state.x += pushLocalX * cosY + pushLocalZ * sinY;
    this.state.z += -pushLocalX * sinY + pushLocalZ * cosY;
  }

  /**
   * Updates grounded on-foot walking movement strictly relative to the player's current mouse-driven
   * aim yaw (forward = aim direction along -Z, strafe = left/right along ±X), keeping /models/player.glb
   * and weaponMount aligned to aimYaw with solid rock/workshop/vehicle collisions.
   */
  public update(
    dt: number,
    input: OnFootInput,
    _camera: THREE.Camera,
    vehicleState: VehicleState,
    botObstacles: readonly RockObstacle[],
  ): void {
    if (!this.state.active) return;

    // Horizontal forward & right axes derived directly from the player's mouse-driven aim yaw
    const sinY = Math.sin(this.state.heading);
    const cosY = Math.cos(this.state.heading);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    // moveZ: +1 = forward (W/Up), -1 = backward (S/Down); moveX: +1 = right strafe (D/Right), -1 = left strafe (A/Left)
    let vx = fwdX * input.moveZ + rightX * input.moveX;
    let vz = fwdZ * input.moveZ + rightZ * input.moveX;
    const mag = Math.hypot(vx, vz);
    const prevX = this.state.x;
    const prevZ = this.state.z;

    const isSprinting = Boolean(input.sprint) && mag > 0.05;
    const targetMoveSpeed = isSprinting ? SPRINT_SPEED_MS : WALK_SPEED_MS;
    if (mag > 0.05) {
      vx = (vx / mag) * targetMoveSpeed;
      vz = (vz / mag) * targetMoveSpeed;
      this.state.x += vx * dt;
      this.state.z += vz * dt;
    }

    // Solid collisions: rocks, AI bots, player's own parked SUV, and enclosed workshop walls/pillars
    const resolveCircle = (ox: number, oz: number, orad: number): void => {
      const dx = this.state.x - ox;
      const dz = this.state.z - oz;
      const d = Math.hypot(dx, dz);
      const minD = orad + PLAYER_RADIUS;
      if (d < minD && d > 0.001) {
        this.state.x = ox + (dx / d) * minD;
        this.state.z = oz + (dz / d) * minD;
      }
    };

    for (const r of DESERT_ROCKS) resolveCircle(r.x, r.z, r.radius);
    for (const b of botObstacles) resolveCircle(b.x, b.z, b.radius);
    resolveCircle(vehicleState.position.x, vehicleState.position.z, 1.55);
    for (const wall of WORKSHOP_WALL_OBSTACLES) this.resolveOrientedBox(wall);

    // Clamp to desert bounds
    const rad = Math.hypot(this.state.x, this.state.z);
    if (rad > WORLD_RADIUS - 10) {
      const s = (WORLD_RADIUS - 10) / rad;
      this.state.x *= s;
      this.state.z *= s;
    }

    const actualSpeed = dt > 1e-4 ? Math.hypot(this.state.x - prevX, this.state.z - prevZ) / dt : 0;
    const speedRatio = clamp(actualSpeed / WALK_SPEED_MS, 0, 1);
    const runRatio = clamp((actualSpeed - WALK_SPEED_MS * 0.92) / (SPRINT_SPEED_MS - WALK_SPEED_MS * 0.92), 0, 1);
    const terrainNormal = sampleDuneNormal(this.state.x, this.state.z);
    // Forward slope pitch (+ when walking uphill, - when walking downhill)
    const rawSlopePitch = clamp(-(terrainNormal.x * fwdX + terrainNormal.z * fwdZ), -0.42, 0.42);
    this.smoothSlopePitch += (rawSlopePitch - this.smoothSlopePitch) * Math.min(1, 8.0 * dt);

    // Grounded terrain/slab height & vehicle proximity
    this.state.y = sampleDriveableHeight(this.state.x, this.state.z);
    this.state.distanceToVehicle = Math.hypot(
      this.state.x - vehicleState.position.x,
      this.state.z - vehicleState.position.z,
    );
    this.state.canReenterVehicle = this.state.distanceToVehicle <= REENTER_DISTANCE_M;
    this.state.canAdjustOwnTires = this.state.distanceToVehicle <= OWN_TIRE_INTERACT_DISTANCE_M;

    this.isSeatedInCabin = false;
    this.isMountedOnHorse = false;
    this.shadowRing.visible = true;
    this.root.visible = true;
    this.root.quaternion.identity();
    this.root.position.set(this.state.x, this.state.y, this.state.z);
    this.root.rotation.set(0, this.state.heading, 0);
    this.resumeMixerForOnFoot();
    configureHumanoidBodyForSeat(this.bodyGroup, this.rigBones, false, 1);

    // Strictly separate AnimationMixer clips from manual procedural bone rotations:
    // 1. Full locomotion clips (char_adventurer): exclusively drive AnimationMixer (idle/walk/run)
    // 2. Idle-only clip (char_tactical): exclusively drive AnimationMixer idle + clean root-helper bob/lean
    // 3. No clips (char_casual / player.glb): procedural bone stride cleanly from bind rest pose
    this.idlePhase += dt;
    const blendAlpha = 1 - Math.exp(-8.5 * dt);
    if (this.mixer && this.hasLocomotionClips) {
      const isMoving = speedRatio > 0.08;
      const targetRun = isMoving && this.runAction ? (isSprinting ? 1 : runRatio) : 0;
      const targetWalk = isMoving ? 1 - targetRun : 0;
      const targetIdle = isMoving ? 0 : 1;

      this.animIdleWeight += (targetIdle - this.animIdleWeight) * blendAlpha;
      this.animWalkWeight += (targetWalk - this.animWalkWeight) * blendAlpha;
      this.animRunWeight += (targetRun - this.animRunWeight) * blendAlpha;

      this.idleAction?.setEffectiveWeight(this.animIdleWeight);
      if (this.walkAction && this.walkAction !== this.idleAction) {
        this.walkAction.setEffectiveWeight(this.animWalkWeight);
        this.walkAction.timeScale = clamp(0.75 + speedRatio * 0.55, 0.65, 1.4);
      }
      if (
        this.runAction &&
        this.runAction !== this.idleAction &&
        this.runAction !== this.walkAction
      ) {
        this.runAction.setEffectiveWeight(this.animRunWeight);
        this.runAction.timeScale = clamp(0.85 + runRatio * 0.45, 0.8, 1.45);
      }

      if (isMoving) {
        this.walkPhase += dt * (isSprinting ? 11.5 : 7.5 + speedRatio * 3.5);
      } else {
        this.walkPhase *= Math.exp(-8 * dt);
      }

      this.mixer.update(dt);
      this.bodyGroup.position.y = 0;
      this.bodyGroup.rotation.set(clamp(this.smoothSlopePitch * 0.14, -0.08, 0.08), 0, 0);
      this.bodyGroup.scale.set(1, 1, 1);
    } else if (this.mixer && this.idleAction) {
      // Idle-only clip (e.g. char_tactical.glb): keep AnimationMixer exclusive on bones;
      // drive clean stride bob, subtle sway, and sprint/slope lean strictly on bodyGroup root helper
      this.animIdleWeight += (1 - this.animIdleWeight) * blendAlpha;
      this.idleAction.setEffectiveWeight(this.animIdleWeight);
      this.idleAction.timeScale = speedRatio > 0.08 ? (isSprinting ? 1.35 : 1.15) : 1.0;
      this.mixer.update(dt);

      if (speedRatio > 0.08) {
        this.walkPhase += dt * (isSprinting ? 11.4 : 7.6 + speedRatio * 3.8);
        this.bodyGroup.position.y =
          Math.abs(Math.sin(this.walkPhase)) * (isSprinting ? 0.078 : 0.05) * speedRatio;
        this.bodyGroup.rotation.z = Math.sin(this.walkPhase) * 0.032 * speedRatio;
        this.bodyGroup.rotation.x =
          (isSprinting ? 0.095 : 0.045) * speedRatio +
          clamp(this.smoothSlopePitch * 0.16, -0.08, 0.08);
      } else {
        this.walkPhase *= Math.exp(-8 * dt);
        this.bodyGroup.position.y = 0;
        this.bodyGroup.rotation.set(0, 0, 0);
      }
      this.bodyGroup.scale.set(1, 1, 1);
    } else if (this.rigBones && this.glbModelRoot) {
      if (speedRatio > 0.08) {
        this.walkPhase += dt * (isSprinting ? 11.2 : 7.2 + speedRatio * 4.0);
      } else {
        this.walkPhase *= Math.exp(-8 * dt);
      }
      this.applyNaturalArmAndStridePose(
        speedRatio,
        this.walkPhase,
        true,
        isSprinting,
        this.smoothSlopePitch,
      );
      this.bodyGroup.position.y =
        speedRatio > 0.08
          ? Math.abs(Math.sin(this.walkPhase)) * (isSprinting ? 0.068 : 0.045) * speedRatio
          : 0;
      this.bodyGroup.rotation.set(0, 0, 0);
      this.bodyGroup.scale.set(1, 1, 1);
    } else {
      if (speedRatio > 0.08) {
        this.walkPhase += dt * (isSprinting ? 11.5 : 7.5 + speedRatio * 4.2);
        this.bodyGroup.position.y =
          Math.abs(Math.sin(this.walkPhase)) * (isSprinting ? 0.095 : 0.072) * speedRatio;
        this.bodyGroup.rotation.z = Math.sin(this.walkPhase) * 0.036 * speedRatio;
        this.bodyGroup.rotation.x = (isSprinting ? 0.08 : 0.045) * speedRatio;
        this.bodyGroup.scale.set(1, 1, 1);
      } else {
        this.walkPhase = 0;
        const breath = Math.sin(this.idlePhase * 2.1);
        this.bodyGroup.position.y = 0;
        this.bodyGroup.rotation.z = 0;
        this.bodyGroup.rotation.x = breath * 0.012;
        this.bodyGroup.scale.set(1, 1 + breath * 0.011, 1);
      }
    }

    // Update two-handed weapon anchor (aim pitch, breathing sway, walk/sprint bob, low-ready, recoil)
    // and solve analytical two-bone arm IK so both hands & arms track the weapon cleanly as one unit.
    this.weaponRig.update(dt, this.lastAimPitch, this.walkPhase, speedRatio, this.state.active, {
      isSprinting,
      isScoped: this.isScoped,
      shoulderHeightM: this.measuredShoulderHeightM,
    });
    this.applyActiveWeaponTwoHandedPose();
  }

  public dispose(): void {
    this.isDisposed = true;
    this.weaponRig.dispose();
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
  }
}
