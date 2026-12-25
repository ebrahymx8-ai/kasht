import * as THREE from 'three';
import { clamp, sampleDuneHeight } from '../lib/terrain.ts';
import {
  loadPlayerProgress,
  savePlayerProgress,
  type PlayerProgress,
} from '../lib/progression.ts';
import { getEffectiveWinchCapacity, getVehicleSpec, hasVehicleWinch } from '../lib/vehicles.ts';
import type { VehicleState } from '../lib/vehiclePhysics.ts';
import type { AiBot, AiBotManager, RescueCompletionResult, RescueMissionType } from './aiBots.ts';
import type { OnFootState } from './playerOnFoot.ts';

export interface TowHudState {
  cashSar: number;
  rescueCount: number;
  hasStrandedBot: boolean;
  nearestMissionType: RescueMissionType | null;
  strandedDistanceM: number;
  /** Signed angle (radians) from reference heading to nearest stranded bot: 0 = ahead, + = left, - = right */
  strandedRelativeAngleRad: number;

  // Tow strap (`stuck_sand`) state
  hasWinch: boolean;
  canAttachTow: boolean;
  isTowAttached: boolean;
  tensionRatio: number;

  // On-foot roadside repair (`flat_tire` / `empty_fuel`) state
  onFootActive: boolean;
  canToggleOnFoot: boolean;
  canServiceOnFoot: boolean;
  serviceMissionType: 'flat_tire' | 'empty_fuel' | null;
  isServicing: boolean;

  /** Unified 0..1 progress bar for active tow extraction or tire/fuel service */
  actionProgress: number;
  toastMessage: string | null;
}

const ATTACH_RANGE_M = 12.5;
const SERVICE_RANGE_M = 5.6;
const MAX_SNAP_RANGE_M = 17.5;
const ROPE_SEGMENTS = 14;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

/**
 * Coordinates all roadside rescue missions (`stuck_sand` tow strap, `flat_tire` inflation,
 * `empty_fuel` refueling), economy rewards (SAR) persisted in localStorage, and dynamic tow rope rendering.
 */
export class TowSystem {
  private readonly bots: AiBotManager;
  public readonly progress: PlayerProgress;
  private attachedBotId: number | null = null;
  private restLength = 6.5;
  private toastMessage: string | null = null;
  private toastTimer = 0;
  /** Allows mouse click on HUD repair button to toggle active service while standing next to the bot */
  private buttonServiceHold = false;

  private readonly ropeGroup: THREE.Group;
  private readonly ropeSegments: THREE.Mesh[] = [];
  private readonly ropeMat: THREE.MeshStandardMaterial;
  private readonly hookGeo: THREE.SphereGeometry;
  private readonly hookStart: THREE.Mesh;
  private readonly hookEnd: THREE.Mesh;

  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpP0 = new THREE.Vector3();
  private readonly tmpP1 = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();

  constructor(scene: THREE.Scene, bots: AiBotManager, sharedProgress?: PlayerProgress) {
    this.bots = bots;
    this.progress = sharedProgress ?? loadPlayerProgress();

    this.ropeGroup = new THREE.Group();
    this.ropeGroup.visible = false;

    this.ropeMat = new THREE.MeshStandardMaterial({
      color: '#e59a24',
      emissive: '#a85200',
      emissiveIntensity: 0.0,
      roughness: 0.65,
      metalness: 0.1,
    });

    const segGeo = new THREE.CylinderGeometry(0.036, 0.036, 1.0, 6);
    for (let i = 0; i < ROPE_SEGMENTS; i++) {
      const seg = new THREE.Mesh(segGeo, this.ropeMat);
      seg.castShadow = true;
      this.ropeGroup.add(seg);
      this.ropeSegments.push(seg);
    }

    this.hookGeo = new THREE.SphereGeometry(0.09, 8, 8);
    const hookMat = new THREE.MeshStandardMaterial({
      color: '#c43b24',
      roughness: 0.45,
      metalness: 0.6,
    });
    this.hookStart = new THREE.Mesh(this.hookGeo, hookMat);
    this.hookEnd = new THREE.Mesh(this.hookGeo, hookMat);
    this.ropeGroup.add(this.hookStart, this.hookEnd);

    scene.add(this.ropeGroup);
  }

  public detach(): void {
    this.attachedBotId = null;
    this.ropeGroup.visible = false;
  }

  public setButtonServiceActive(active: boolean): void {
    this.buttonServiceHold = active;
  }

  public toggleButtonService(): void {
    this.buttonServiceHold = !this.buttonServiceHold;
  }

  public hasActiveWinch(): boolean {
    const spec = getVehicleSpec(this.progress.activeVehicleId);
    return (
      hasVehicleWinch(spec, this.progress.upgrades) &&
      getEffectiveWinchCapacity(spec, this.progress.upgrades) > 0
    );
  }

  /**
   * Toggles tow strap attachment (T key or HUD button) for nearby `stuck_sand` bots.
   * Requires an equipped winch (`hasWinch` && `winchCapacity > 0`) via factory vehicle or Garage Winch upgrade.
   */
  public toggleAttach(playerState: VehicleState, onFootActive: boolean): boolean {
    if (onFootActive) return false;

    if (this.attachedBotId !== null) {
      this.detach();
      return false;
    }

    const nearestSand = this.findNearestStrandedBot(
      playerState.position.x,
      playerState.position.z,
      'stuck_sand',
    );
    if (!nearestSand || nearestSand.distance > ATTACH_RANGE_M) {
      return false;
    }

    if (!this.hasActiveWinch()) {
      this.toastMessage =
        'مركبتك بدون ونش سحب — ركّب ونش من الكراج (G) أو استخدم مركبة مجهزة مثل فورد رابتر';
      this.toastTimer = 4.2;
      return false;
    }

    this.attachedBotId = nearestSand.bot.id;
    this.restLength = clamp(nearestSand.distance * 0.88, 4.8, 9.2);
    this.ropeGroup.visible = true;
    return true;
  }

  private recordRescueReward(result: RescueCompletionResult): void {
    this.progress.rescueCount += 1;
    this.progress.cashSar += result.rewardSar;
    savePlayerProgress(this.progress);

    if (result.missionType === 'flat_tire') {
      this.toastMessage = `تم نفخ الكفر! +${result.rewardSar} ريال`;
    } else if (result.missionType === 'empty_fuel') {
      this.toastMessage = `تم تعبئة البنزين! +${result.rewardSar} ريال`;
    } else if (result.deepBogBonus) {
      this.toastMessage = `تم سحب المركبة من تغريز شديد! +${result.rewardSar} ريال`;
    } else {
      this.toastMessage = `تم سحب المركبة بنجاح! +${result.rewardSar} ريال`;
    }
    this.toastTimer = 4.0;
  }

  private findNearestStrandedBot(
    px: number,
    pz: number,
    filterType?: RescueMissionType,
  ): { bot: AiBot; distance: number } | null {
    const stranded = this.bots.getStrandedBots();
    let best: { bot: AiBot; distance: number } | null = null;
    for (const bot of stranded) {
      if (filterType && bot.missionType !== filterType) continue;
      const d = Math.hypot(bot.x - px, bot.z - pz);
      if (!best || d < best.distance) {
        best = { bot, distance: d };
      }
    }
    return best;
  }

  private getPlayerHitchPoint(playerState: VehicleState, targetX: number, targetZ: number): THREE.Vector3 {
    const fwdX = -Math.sin(playerState.heading);
    const fwdZ = -Math.cos(playerState.heading);
    const rearX = playerState.position.x - fwdX * 2.15;
    const rearZ = playerState.position.z - fwdZ * 2.15;
    const frontX = playerState.position.x + fwdX * 2.15;
    const frontZ = playerState.position.z + fwdZ * 2.15;

    const dRear = Math.hypot(rearX - targetX, rearZ - targetZ);
    const dFront = Math.hypot(frontX - targetX, frontZ - targetZ);

    const hx = dRear <= dFront ? rearX : frontX;
    const hz = dRear <= dFront ? rearZ : frontZ;
    const hy = playerState.position.y - 0.34;
    return this.tmpA.set(hx, hy, hz);
  }

  public update(
    dt: number,
    playerState: VehicleState,
    onFoot: OnFootState,
    interactKeyHeld: boolean,
  ): { forceX: number; forceZ: number; hud: TowHudState } {
    this.toastTimer = Math.max(0, this.toastTimer - dt);
    if (this.toastTimer <= 0) {
      this.toastMessage = null;
    }

    let forceX = 0;
    let forceZ = 0;
    let tensionRatio = 0;
    let actionProgress = 0;

    // 1. Active Tow Strap Physics (`stuck_sand`) — strictly gated by active winch capacity
    if (this.attachedBotId !== null) {
      const bot = this.bots.getBotById(this.attachedBotId);
      if (
        !this.hasActiveWinch() ||
        !bot ||
        bot.state !== 'stuck' ||
        bot.missionType !== 'stuck_sand' ||
        playerState.flipped
      ) {
        this.detach();
      } else {
        const hitchPlayer = this.getPlayerHitchPoint(playerState, bot.x, bot.z);
        const hitchBot = this.bots.getClosestHitchPoint(
          bot,
          playerState.position.x,
          playerState.position.z,
        );
        this.tmpB.copy(hitchBot);

        const dx = hitchPlayer.x - hitchBot.x;
        const dz = hitchPlayer.z - hitchBot.z;
        const horizDist = Math.hypot(dx, dz) || 0.001;

        if (horizDist > MAX_SNAP_RANGE_M) {
          this.detach();
        } else {
          const stretch = Math.max(0, horizDist - this.restLength);
          const dirBotToPlayerX = dx / horizDist;
          const dirBotToPlayerZ = dz / horizDist;

          if (stretch > 0.05) {
            const winchMult = 1 + this.progress.upgrades.winchLevel * 0.14;
            const tensionN = clamp(stretch * 5600 * winchMult, 0, 15200 * winchMult);
            tensionRatio = clamp(tensionN / 12000, 0, 1);

            forceX = -dirBotToPlayerX * tensionN * 0.72;
            forceZ = -dirBotToPlayerZ * tensionN * 0.72;

            const result = this.bots.applyTowPull(
              bot,
              dirBotToPlayerX,
              dirBotToPlayerZ,
              tensionN,
              dt,
            );
            if (result?.completed) {
              this.recordRescueReward(result);
              this.detach();
            }
          }

          if (this.attachedBotId !== null) {
            actionProgress = clamp(
              Math.max(1 - bot.bogging, bot.pullDistance / 8.5),
              0,
              1,
            );
            this.updateRopeVisual(hitchPlayer, hitchBot, tensionRatio);
          }
        }
      }
    }

    // 2. On-Foot Roadside Service (`flat_tire` / `empty_fuel`)
    let canServiceOnFoot = false;
    let serviceMissionType: 'flat_tire' | 'empty_fuel' | null = null;
    let isServicing = false;

    if (onFoot.active) {
      const nearestFootBot = this.bots
        .getStrandedBots()
        .filter((b) => b.missionType === 'flat_tire' || b.missionType === 'empty_fuel')
        .map((b) => ({ bot: b, distance: Math.hypot(b.x - onFoot.x, b.z - onFoot.z) }))
        .sort((a, b) => a.distance - b.distance)[0];

      if (nearestFootBot && nearestFootBot.distance <= SERVICE_RANGE_M) {
        canServiceOnFoot = true;
        serviceMissionType = nearestFootBot.bot.missionType as 'flat_tire' | 'empty_fuel';
        actionProgress = nearestFootBot.bot.serviceProgress;

        if (interactKeyHeld || this.buttonServiceHold) {
          isServicing = true;
          const result = this.bots.applyOnFootService(nearestFootBot.bot, dt);
          actionProgress = nearestFootBot.bot.serviceProgress;
          if (result?.completed) {
            this.buttonServiceHold = false;
            this.recordRescueReward(result);
            canServiceOnFoot = false;
            isServicing = false;
            actionProgress = 0;
          }
        }
      } else {
        this.buttonServiceHold = false;
      }
    } else {
      this.buttonServiceHold = false;
    }

    // 3. Directional Distress Indicator relative to player (on foot or in car)
    const refX = onFoot.active ? onFoot.x : playerState.position.x;
    const refZ = onFoot.active ? onFoot.z : playerState.position.z;
    const refHeading = onFoot.active ? onFoot.heading : playerState.heading;

    const nearestAny = this.findNearestStrandedBot(refX, refZ);
    const nearestSand = this.findNearestStrandedBot(
      playerState.position.x,
      playerState.position.z,
      'stuck_sand',
    );

    let strandedRelativeAngleRad = 0;
    if (nearestAny) {
      const worldAngleToBot = Math.atan2(
        -(nearestAny.bot.x - refX),
        -(nearestAny.bot.z - refZ),
      );
      strandedRelativeAngleRad = Math.atan2(
        Math.sin(worldAngleToBot - refHeading),
        Math.cos(worldAngleToBot - refHeading),
      );
    }

    const canToggleOnFoot = onFoot.active
      ? onFoot.canReenterVehicle
      : playerState.speedKmh <= 7.5 && !playerState.flipped;

    const hasWinch = this.hasActiveWinch();
    const nearSandBot =
      !onFoot.active &&
      this.attachedBotId === null &&
      nearestSand !== null &&
      nearestSand.distance <= ATTACH_RANGE_M;

    return {
      forceX,
      forceZ,
      hud: {
        cashSar: this.progress.cashSar,
        rescueCount: this.progress.rescueCount,
        hasStrandedBot: nearestAny !== null,
        nearestMissionType: nearestAny?.bot.missionType ?? null,
        strandedDistanceM: nearestAny ? Math.round(nearestAny.distance) : 0,
        strandedRelativeAngleRad,
        hasWinch,
        canAttachTow: nearSandBot && hasWinch,
        isTowAttached: this.attachedBotId !== null,
        tensionRatio,
        onFootActive: onFoot.active,
        canToggleOnFoot,
        canServiceOnFoot,
        serviceMissionType,
        isServicing,
        actionProgress,
        toastMessage: this.toastMessage,
      },
    };
  }

  private updateRopeVisual(start: THREE.Vector3, end: THREE.Vector3, tensionRatio: number): void {
    this.ropeGroup.visible = true;
    this.hookStart.position.copy(start);
    this.hookEnd.position.copy(end);

    this.ropeMat.emissiveIntensity = tensionRatio * 0.45;
    const sagAmount = (1 - tensionRatio) * 0.65;

    for (let i = 0; i < ROPE_SEGMENTS; i++) {
      const t0 = i / ROPE_SEGMENTS;
      const t1 = (i + 1) / ROPE_SEGMENTS;

      this.tmpP0.lerpVectors(start, end, t0);
      this.tmpP1.lerpVectors(start, end, t1);

      const sag0 = Math.sin(t0 * Math.PI) * sagAmount;
      const sag1 = Math.sin(t1 * Math.PI) * sagAmount;
      this.tmpP0.y = Math.max(this.tmpP0.y - sag0, sampleDuneHeight(this.tmpP0.x, this.tmpP0.z) + 0.06);
      this.tmpP1.y = Math.max(this.tmpP1.y - sag1, sampleDuneHeight(this.tmpP1.x, this.tmpP1.z) + 0.06);

      const seg = this.ropeSegments[i];
      this.tmpDir.copy(this.tmpP1).sub(this.tmpP0);
      const len = Math.max(this.tmpDir.length(), 0.02);
      seg.position.copy(this.tmpP0).add(this.tmpP1).multiplyScalar(0.5);
      seg.quaternion.setFromUnitVectors(UP_AXIS, this.tmpDir.normalize());
      seg.scale.set(1, len, 1);
    }
  }

  public dispose(): void {
    this.ropeMat.dispose();
    this.hookGeo.dispose();
    for (const seg of this.ropeSegments) {
      seg.geometry.dispose();
    }
  }
}
