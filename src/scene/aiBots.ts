import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  clamp,
  DESERT_ROCKS,
  DUNE_WAYPOINTS,
  sampleDuneHeight,
  sampleDuneNormal,
  sampleSandSoftness,
  WORKSHOP_WALL_OBSTACLES,
  WORKSHOP_ZONE,
  WORLD_RADIUS,
} from '../lib/terrain.ts';
import type { RockObstacle } from '../lib/vehiclePhysics.ts';

export type AiBotBehavior = 'cruising' | 'climbing' | 'stuck' | 'rescued';
export type RescueMissionType = 'stuck_sand' | 'flat_tire' | 'empty_fuel';

export interface RescueCompletionResult {
  completed: boolean;
  missionType: RescueMissionType;
  rewardSar: number;
  deepBogBonus: boolean;
}

export interface AiBot {
  readonly id: number;
  readonly name: string;
  readonly tintHex: string;
  state: AiBotBehavior;
  missionType: RescueMissionType | null;
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  roll: number;
  speed: number;
  bogging: number;
  initialBogging: number;
  sink: number;
  pullDistance: number;
  serviceProgress: number;
  flatSide: -1 | 1;
  waypointIndex: number;
  stateTimer: number;
  rescueImmunity: number;
  readonly radius: number;

  // Visuals
  readonly root: THREE.Group;
  readonly fallbackGroup: THREE.Group;
  readonly glbHolder: THREE.Group;
  readonly hazardMeshes: THREE.Mesh[];
  readonly hazardMat: THREE.MeshStandardMaterial;
  readonly beaconGroup: THREE.Group;
  readonly beaconRing: THREE.Mesh;
  readonly beaconDiamond: THREE.Mesh;
  readonly beaconSprite: THREE.Sprite;
}

const BOT_PRESETS = [
  { name: 'بوت ١', tintHex: '#c8b38c', startWp: 0, startX: 16, startZ: -38, initialStuckTimer: 4.0 },
  { name: 'بوت ٢', tintHex: '#5b6c52', startWp: 3, startX: 78, startZ: -52, initialStuckTimer: 12.0 },
  { name: 'بوت ٣', tintHex: '#4b657d', startWp: 6, startX: -32, startZ: 68, initialStuckTimer: 28.0 },
  { name: 'بوت ٤', tintHex: '#9e5d40', startWp: 9, startX: -62, startZ: -86, initialStuckTimer: 44.0 },
] as const;

const MISSION_VISUALS: Record<
  RescueMissionType,
  { colorHex: string; ringHex: string; label: string; icon: string }
> = {
  stuck_sand: { colorHex: '#ff8c24', ringHex: '#ff7a18', label: 'تغريز', icon: '⛓' },
  flat_tire: { colorHex: '#38bdf8', ringHex: '#0ea5e9', label: 'بنشر', icon: '🛞' },
  empty_fuel: { colorHex: '#f43f5e', ringHex: '#e11d48', label: 'بنزين', icon: '⛽' },
};

function createMissionBadgeTexture(type: RescueMissionType): THREE.CanvasTexture {
  const cfg = MISSION_VISUALS[type];
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Rounded pill background
  const r = 24;
  ctx.beginPath();
  ctx.roundRect(14, 18, 228, 92, r);
  ctx.fillStyle = 'rgba(20, 17, 14, 0.86)';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = cfg.colorHex;
  ctx.stroke();

  // Arabic mission text + icon
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 42px "Segoe UI", Tahoma, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${cfg.label}`, 128, 66);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createBotFallbackMesh(tintHex: string): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: tintHex,
    roughness: 0.65,
    metalness: 0.12,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: '#232629',
    roughness: 0.85,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: '#1b262e',
    roughness: 0.22,
    metalness: 0.45,
  });

  const lower = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.72, 4.2), bodyMat);
  lower.position.y = 0.86;
  lower.castShadow = true;
  lower.receiveShadow = true;
  g.add(lower);

  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.72, 2.25), bodyMat);
  cab.position.set(0, 1.54, 0.22);
  cab.castShadow = true;
  cab.receiveShadow = true;
  g.add(cab);

  const glass = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.46, 1.95), glassMat);
  glass.position.set(0, 1.56, 0.16);
  g.add(glass);

  const wheelGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.34, 14);
  wheelGeo.rotateZ(Math.PI / 2);
  for (const [wx, wz] of [
    [-0.92, -1.42],
    [0.92, -1.42],
    [-0.92, 1.42],
    [0.92, 1.42],
  ]) {
    const w = new THREE.Mesh(wheelGeo, trimMat);
    w.position.set(wx, 0.46, wz);
    w.castShadow = true;
    g.add(w);
  }

  return g;
}

function prepareTintedGlbClone(sourceScene: THREE.Group, tintHex: string): THREE.Group {
  const clone = sourceScene.clone(true);
  const tintColor = new THREE.Color(tintHex);

  clone.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      node.castShadow = true;
      node.receiveShadow = true;
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      const clonedMats = mats.map((m) => {
        const cm = m.clone();
        if (cm instanceof THREE.MeshStandardMaterial) {
          cm.emissive.setHex(0x000000);
          cm.emissiveIntensity = 0;
          if (cm.name.toLowerCase() !== 'glass') {
            cm.color.lerp(tintColor, 0.58);
            cm.metalness = Math.min(cm.metalness, 0.22);
            cm.roughness = Math.max(cm.roughness, 0.58);
          }
          cm.needsUpdate = true;
        }
        return cm;
      });
      node.material = Array.isArray(node.material) ? clonedMats : clonedMats[0];
    }
  });

  const align = new THREE.Group();
  align.add(clone);

  align.updateMatrixWorld(true);
  let spareNode: THREE.Object3D | null = null;
  clone.traverse((n) => {
    if (n.name.toLowerCase().includes('spare')) spareNode = n;
  });
  if (spareNode) {
    const sc = new THREE.Box3().setFromObject(spareNode).getCenter(new THREE.Vector3());
    if (sc.z < 0) clone.rotation.y = Math.PI;
  } else {
    clone.rotation.y = Math.PI;
  }

  align.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(align);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  bounds.getSize(size);
  bounds.getCenter(center);

  const scale = size.z > 0.1 ? 5.35 / size.z : 0.84;
  align.scale.setScalar(scale);
  align.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);

  return align;
}

export class AiBotManager {
  public readonly bots: AiBot[] = [];
  private readonly obstaclesCache: RockObstacle[] = [];
  private readonly badgeTextures: Record<RescueMissionType, THREE.CanvasTexture>;
  private isDisposed = false;
  private globalStuckCooldown = 3.0;
  private lastAssignedMission: RescueMissionType | null = null;

  constructor(scene: THREE.Scene) {
    this.badgeTextures = {
      stuck_sand: createMissionBadgeTexture('stuck_sand'),
      flat_tire: createMissionBadgeTexture('flat_tire'),
      empty_fuel: createMissionBadgeTexture('empty_fuel'),
    };

    const hazardGeo = new THREE.SphereGeometry(0.11, 8, 8);
    const beaconRingGeo = new THREE.RingGeometry(0.78, 1.08, 24);
    beaconRingGeo.rotateX(-Math.PI / 2);
    const beaconDiamondGeo = new THREE.OctahedronGeometry(0.5, 0);

    for (let i = 0; i < BOT_PRESETS.length; i++) {
      const preset = BOT_PRESETS[i];
      const y = sampleDuneHeight(preset.startX, preset.startZ);

      const root = new THREE.Group();
      root.rotation.order = 'YXZ';
      root.position.set(preset.startX, y, preset.startZ);

      const fallbackGroup = createBotFallbackMesh(preset.tintHex);
      root.add(fallbackGroup);

      const glbHolder = new THREE.Group();
      root.add(glbHolder);

      const hazardMat = new THREE.MeshStandardMaterial({
        color: '#ffb020',
        emissive: '#ff8c00',
        emissiveIntensity: 0,
        roughness: 0.3,
      });
      const hazardMeshes: THREE.Mesh[] = [];
      for (const [hx, hy, hz] of [
        [-0.86, 0.92, -2.18],
        [0.86, 0.92, -2.18],
        [-0.86, 0.96, 2.18],
        [0.86, 0.96, 2.18],
      ]) {
        const hm = new THREE.Mesh(hazardGeo, hazardMat);
        hm.position.set(hx, hy, hz);
        hm.visible = false;
        root.add(hm);
        hazardMeshes.push(hm);
      }

      // Color-coded floating distress beacon + mission badge sprite above stranded bot
      const beaconGroup = new THREE.Group();
      beaconGroup.visible = false;
      const beaconMat = new THREE.MeshBasicMaterial({
        color: '#ff8c24',
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
      });
      const beaconRingMat = new THREE.MeshBasicMaterial({
        color: '#ff7a18',
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const beaconDiamond = new THREE.Mesh(beaconDiamondGeo, beaconMat);
      beaconDiamond.position.y = 2.6;
      beaconDiamond.visible = false; // Avoid stray floating amber diamond squares in the night sky
      const beaconRing = new THREE.Mesh(beaconRingGeo, beaconRingMat);
      beaconRing.position.y = 0.24;

      const spriteMat = new THREE.SpriteMaterial({
        map: this.badgeTextures.stuck_sand,
        transparent: true,
        depthTest: true,
      });
      const beaconSprite = new THREE.Sprite(spriteMat);
      beaconSprite.position.y = 2.95;
      beaconSprite.scale.set(2.3, 1.15, 1);

      beaconGroup.add(beaconDiamond, beaconRing, beaconSprite);
      root.add(beaconGroup);

      scene.add(root);

      const nextWp = DUNE_WAYPOINTS[(preset.startWp + 1) % DUNE_WAYPOINTS.length];
      const heading = Math.atan2(-(nextWp.x - preset.startX), -(nextWp.z - preset.startZ));

      const bot: AiBot = {
        id: i,
        name: preset.name,
        tintHex: preset.tintHex,
        state: 'cruising',
        missionType: null,
        x: preset.startX,
        y,
        z: preset.startZ,
        heading,
        pitch: 0,
        roll: 0,
        speed: 6.0,
        bogging: 0,
        initialBogging: 0,
        sink: 0.03,
        pullDistance: 0,
        serviceProgress: 0,
        flatSide: i % 2 === 0 ? 1 : -1,
        waypointIndex: (preset.startWp + 1) % DUNE_WAYPOINTS.length,
        stateTimer: preset.initialStuckTimer,
        rescueImmunity: 0,
        radius: 1.65,
        root,
        fallbackGroup,
        glbHolder,
        hazardMeshes,
        hazardMat,
        beaconGroup,
        beaconRing,
        beaconDiamond,
        beaconSprite,
      };

      this.bots.push(bot);
      this.obstaclesCache.push({ x: bot.x, z: bot.z, radius: bot.radius });
    }

    const loader = new GLTFLoader();
    loader.load(
      '/models/suv_4x4.glb',
      (gltf) => {
        if (this.isDisposed) return;
        for (const bot of this.bots) {
          const cloned = prepareTintedGlbClone(gltf.scene, bot.tintHex);
          bot.glbHolder.add(cloned);
          bot.fallbackGroup.visible = false;
        }
      },
      undefined,
      () => {
        // Fallback sculpted meshes stay visible cleanly
      },
    );
  }

  public getObstacles(): readonly RockObstacle[] {
    for (let i = 0; i < this.bots.length; i++) {
      this.obstaclesCache[i].x = this.bots[i].x;
      this.obstaclesCache[i].z = this.bots[i].z;
    }
    return this.obstaclesCache;
  }

  public getBotById(id: number): AiBot | undefined {
    return this.bots.find((b) => b.id === id);
  }

  public getStrandedBots(): AiBot[] {
    return this.bots.filter((b) => b.state === 'stuck' && b.missionType !== null);
  }

  public getClosestHitchPoint(bot: AiBot, refX: number, refZ: number): THREE.Vector3 {
    const fwdX = -Math.sin(bot.heading);
    const fwdZ = -Math.cos(bot.heading);
    const frontX = bot.x + fwdX * 2.1;
    const frontZ = bot.z + fwdZ * 2.1;
    const rearX = bot.x - fwdX * 2.1;
    const rearZ = bot.z - fwdZ * 2.1;

    const dFront = Math.hypot(frontX - refX, frontZ - refZ);
    const dRear = Math.hypot(rearX - refX, rearZ - refZ);

    const hx = dFront < dRear ? frontX : rearX;
    const hz = dFront < dRear ? frontZ : rearZ;
    const hy = sampleDuneHeight(hx, hz) - bot.sink + 0.62;
    return new THREE.Vector3(hx, hy, hz);
  }

  /**
   * Assigns a varied roadside breakdown mission and updates the bot's beacon color & badge.
   */
  private triggerBreakdown(bot: AiBot, softness: number): void {
    const activeTypes = new Set(
      this.bots
        .filter((b) => b.state === 'stuck' && b.missionType)
        .map((b) => b.missionType!),
    );

    const allTypes: RescueMissionType[] = ['stuck_sand', 'flat_tire', 'empty_fuel'];
    // Prefer a mission type not currently active and different from the last assigned mission
    let pool = allTypes.filter((t) => !activeTypes.has(t) && t !== this.lastAssignedMission);
    if (pool.length === 0) {
      pool = allTypes.filter((t) => !activeTypes.has(t));
    }
    if (pool.length === 0) {
      pool = allTypes;
    }

    const picked = pool[Math.floor(Math.random() * pool.length)];
    this.lastAssignedMission = picked;

    bot.state = 'stuck';
    bot.missionType = picked;
    bot.speed = 0;
    bot.pullDistance = 0;
    bot.serviceProgress = 0;

    if (picked === 'stuck_sand') {
      // Deep bogging (>= 0.85) on soft dunes awards the +100 SAR deep-bog bonus!
      bot.bogging = softness > 0.62 ? 0.94 : 0.82;
      bot.initialBogging = bot.bogging;
      bot.sink = 0.21;
    } else if (picked === 'flat_tire') {
      bot.bogging = 0;
      bot.initialBogging = 0;
      bot.sink = 0.08;
      bot.flatSide = Math.random() < 0.5 ? -1 : 1;
    } else {
      bot.bogging = 0;
      bot.initialBogging = 0;
      bot.sink = 0.03;
    }

    // Apply mission-specific beacon color & floating Arabic badge
    const vis = MISSION_VISUALS[picked];
    (bot.beaconDiamond.material as THREE.MeshBasicMaterial).color.set(vis.colorHex);
    (bot.beaconRing.material as THREE.MeshBasicMaterial).color.set(vis.ringHex);
    const spriteMat = bot.beaconSprite.material as THREE.SpriteMaterial;
    spriteMat.map = this.badgeTextures[picked];
    spriteMat.needsUpdate = true;
  }

  private completeRescue(bot: AiBot): void {
    bot.state = 'rescued';
    bot.missionType = null;
    bot.bogging = 0;
    bot.initialBogging = 0;
    bot.sink = 0.03;
    bot.pullDistance = 0;
    bot.serviceProgress = 0;
    bot.stateTimer = 5.0;
    bot.rescueImmunity = 26.0;
    bot.speed = 5.8;
  }

  /**
   * Tow-strap pull for `stuck_sand` missions.
   */
  public applyTowPull(
    bot: AiBot,
    pullDirX: number,
    pullDirZ: number,
    tensionNewtons: number,
    dt: number,
  ): RescueCompletionResult | null {
    if (bot.state !== 'stuck' || bot.missionType !== 'stuck_sand') return null;

    const breakawayN = 2400;
    if (tensionNewtons <= breakawayN) return null;

    const netPull = tensionNewtons - breakawayN;
    const botMass = 2100;
    const pullSpeed = clamp((netPull / botMass) * 0.95, 0, 5.2);
    const stepDist = pullSpeed * dt;

    const nextX = bot.x + pullDirX * stepDist;
    const nextZ = bot.z + pullDirZ * stepDist;

    let blocked = false;
    for (const r of DESERT_ROCKS) {
      if (Math.hypot(nextX - r.x, nextZ - r.z) < r.radius + bot.radius) {
        blocked = true;
        break;
      }
    }

    if (!blocked) {
      bot.x = nextX;
      bot.z = nextZ;
      bot.pullDistance += stepDist;

      const pullHeading = Math.atan2(-pullDirX, -pullDirZ);
      const diffFwd = Math.atan2(
        Math.sin(pullHeading - bot.heading),
        Math.cos(pullHeading - bot.heading),
      );
      const diffRev = Math.atan2(
        Math.sin(pullHeading + Math.PI - bot.heading),
        Math.cos(pullHeading + Math.PI - bot.heading),
      );
      const bestDiff = Math.abs(diffFwd) < Math.abs(diffRev) ? diffFwd : diffRev;
      bot.heading += bestDiff * Math.min(1, 1.4 * dt);

      const normal = sampleDuneNormal(bot.x, bot.z);
      const softness = sampleSandSoftness(bot.x, bot.z);
      const firmnessBonus = (1.15 - softness) * 0.45 + Math.max(0, normal.y - 0.92) * 2.0;
      const bogDrop = stepDist * 0.12 + firmnessBonus * stepDist * 0.08;
      bot.bogging = clamp(bot.bogging - bogDrop, 0, 1);
      bot.sink = clamp(0.04 + bot.bogging * 0.19, 0.04, 0.23);
    }

    if (bot.bogging <= 0.22 || bot.pullDistance >= 8.5) {
      const deepBogBonus = bot.initialBogging >= 0.85;
      const rewardSar = deepBogBonus ? 350 : 250;
      this.completeRescue(bot);
      return {
        completed: true,
        missionType: 'stuck_sand',
        rewardSar,
        deepBogBonus,
      };
    }

    return null;
  }

  /**
   * On-foot service interaction (holding E or HUD button) for `flat_tire` and `empty_fuel` missions.
   */
  public applyOnFootService(bot: AiBot, dt: number): RescueCompletionResult | null {
    if (
      bot.state !== 'stuck' ||
      (bot.missionType !== 'flat_tire' && bot.missionType !== 'empty_fuel')
    ) {
      return null;
    }

    const mission = bot.missionType;
    // Takes ~2.5 seconds of holding E to inflate tire or refuel
    bot.serviceProgress = clamp(bot.serviceProgress + dt / 2.5, 0, 1);

    if (mission === 'flat_tire') {
      // Visibly lifts the sagging wheel back up as air fills the tire
      bot.sink = 0.08 * (1 - bot.serviceProgress) + 0.03 * bot.serviceProgress;
    }

    if (bot.serviceProgress >= 1) {
      this.completeRescue(bot);
      return {
        completed: true,
        missionType: mission,
        rewardSar: 200,
        deepBogBonus: false,
      };
    }

    return null;
  }

  public update(dt: number, elapsedTime: number, playerX: number, playerZ: number): void {
    this.globalStuckCooldown = Math.max(0, this.globalStuckCooldown - dt);
    const activeStrandedCount = this.bots.filter((b) => b.state === 'stuck').length;

    for (let i = 0; i < this.bots.length; i++) {
      const bot = this.bots[i];
      bot.rescueImmunity = Math.max(0, bot.rescueImmunity - dt);

      const groundH = sampleDuneHeight(bot.x, bot.z);
      const normal = sampleDuneNormal(bot.x, bot.z);
      const softness = sampleSandSoftness(bot.x, bot.z, groundH, normal.y);

      const fwdX = -Math.sin(bot.heading);
      const fwdZ = -Math.cos(bot.heading);
      const rightX = Math.cos(bot.heading);
      const rightZ = -Math.sin(bot.heading);
      const uphillSlope = -(normal.x * fwdX + normal.z * fwdZ);
      const lateralSlope = -(normal.x * rightX + normal.z * rightZ);

      if (bot.state === 'stuck') {
        bot.speed = 0;
        if (bot.missionType === 'stuck_sand') {
          bot.sink = clamp(0.05 + bot.bogging * 0.18, 0.05, 0.23);
        }
      } else {
        const wp = DUNE_WAYPOINTS[bot.waypointIndex];
        let desiredX = wp.x - bot.x;
        let desiredZ = wp.z - bot.z;
        const distToWp = Math.hypot(desiredX, desiredZ);

        if (distToWp < 12) {
          bot.waypointIndex = (bot.waypointIndex + 1) % DUNE_WAYPOINTS.length;
        }

        if (distToWp > 0.1) {
          desiredX /= distToWp;
          desiredZ /= distToWp;
        }

        let avoidX = 0;
        let avoidZ = 0;

        for (const rock of DESERT_ROCKS) {
          const rx = bot.x - rock.x;
          const rz = bot.z - rock.z;
          const d = Math.hypot(rx, rz);
          const safe = rock.radius + bot.radius + 5.0;
          if (d < safe && d > 0.05) {
            const w = (safe - d) / safe;
            avoidX += (rx / d) * w * 2.4;
            avoidZ += (rz / d) * w * 2.4;
          }
        }

        for (const other of this.bots) {
          if (other === bot) continue;
          const ox = bot.x - other.x;
          const oz = bot.z - other.z;
          const d = Math.hypot(ox, oz);
          const safe = 9.0;
          if (d < safe && d > 0.05) {
            const w = (safe - d) / safe;
            avoidX += (ox / d) * w * 2.0;
            avoidZ += (oz / d) * w * 2.0;
          }
        }

        const px = bot.x - playerX;
        const pz = bot.z - playerZ;
        const pDist = Math.hypot(px, pz);
        if (pDist < 10.0 && pDist > 0.05) {
          const w = (10.0 - pDist) / 10.0;
          avoidX += (px / pDist) * w * 2.2;
          avoidZ += (pz / pDist) * w * 2.2;
        }

        // Steer AI bots cleanly around the enclosed workshop building
        const wx = bot.x - WORKSHOP_ZONE.x;
        const wz = bot.z - WORKSHOP_ZONE.z;
        const wDist = Math.hypot(wx, wz);
        if (wDist < WORKSHOP_ZONE.radius + 5.5 && wDist > 0.05) {
          const w = (WORKSHOP_ZONE.radius + 5.5 - wDist) / (WORKSHOP_ZONE.radius + 5.5);
          avoidX += (wx / wDist) * w * 3.0;
          avoidZ += (wz / wDist) * w * 3.0;
        }

        const dirX = desiredX + avoidX;
        const dirZ = desiredZ + avoidZ;
        const targetHeading = Math.atan2(-dirX, -dirZ);
        const hDelta = Math.atan2(
          Math.sin(targetHeading - bot.heading),
          Math.cos(targetHeading - bot.heading),
        );
        bot.heading += clamp(hDelta, -1.6 * dt, 1.6 * dt);

        if (bot.state === 'rescued') {
          bot.stateTimer -= dt;
          if (bot.stateTimer <= 0) {
            bot.state = 'cruising';
          }
        } else {
          bot.state = uphillSlope > 0.13 ? 'climbing' : 'cruising';
          bot.stateTimer -= dt;

          // Keep up to 2 varied roadside rescue missions active across the desert
          const distFromPlayer = Math.hypot(bot.x - playerX, bot.z - playerZ);
          const canBreakDown =
            activeStrandedCount < 2 &&
            this.globalStuckCooldown <= 0 &&
            bot.rescueImmunity <= 0 &&
            bot.stateTimer <= 0 &&
            distFromPlayer > 18 &&
            distFromPlayer < 175;

          if (canBreakDown) {
            this.triggerBreakdown(bot, softness);
            this.globalStuckCooldown = 9.0;
            bot.stateTimer = 26 + i * 6;
          }
        }

        const targetSpeed =
          bot.state === 'climbing'
            ? clamp(7.2 - uphillSlope * 11, 4.2, 7.5)
            : bot.state === 'rescued'
              ? 10.5
              : 9.2;
        bot.speed += (targetSpeed - bot.speed) * Math.min(1, 2.4 * dt);
        bot.sink += (0.03 - bot.sink) * Math.min(1, 4.0 * dt);

        const moveX = -Math.sin(bot.heading) * bot.speed * dt;
        const moveZ = -Math.cos(bot.heading) * bot.speed * dt;
        bot.x += moveX;
        bot.z += moveZ;

        for (const rock of DESERT_ROCKS) {
          const rx = bot.x - rock.x;
          const rz = bot.z - rock.z;
          const d = Math.hypot(rx, rz);
          const minD = rock.radius + bot.radius;
          if (d < minD && d > 0.001) {
            bot.x = rock.x + (rx / d) * minD;
            bot.z = rock.z + (rz / d) * minD;
          }
        }

        for (const wall of WORKSHOP_WALL_OBSTACLES) {
          const cosY = Math.cos(wall.yaw);
          const sinY = Math.sin(wall.yaw);
          const dx = bot.x - wall.cx;
          const dz = bot.z - wall.cz;
          const localX = dx * cosY - dz * sinY;
          const localZ = dx * sinY + dz * cosY;
          const cx = clamp(localX, -wall.halfW, wall.halfW);
          const cz = clamp(localZ, -wall.halfD, wall.halfD);
          const diffX = localX - cx;
          const diffZ = localZ - cz;
          const distSq = diffX * diffX + diffZ * diffZ;
          if (distSq < bot.radius * bot.radius && distSq > 1e-6) {
            const d = Math.sqrt(distSq);
            const pen = bot.radius - d;
            const plx = (diffX / d) * pen;
            const plz = (diffZ / d) * pen;
            bot.x += plx * cosY + plz * sinY;
            bot.z += -plx * sinY + plz * cosY;
          }
        }

        const rad = Math.hypot(bot.x, bot.z);
        if (rad > WORLD_RADIUS - 16) {
          const s = (WORLD_RADIUS - 16) / rad;
          bot.x *= s;
          bot.z *= s;
        }
      }

      // Grounded terrain hugging + flat-tire wheel sag tilt when missionType === 'flat_tire'
      const finalGroundH = sampleDuneHeight(bot.x, bot.z);
      bot.y = finalGroundH - bot.sink;

      const flatTireExtraRoll =
        bot.state === 'stuck' && bot.missionType === 'flat_tire'
          ? bot.flatSide * 0.14 * (1 - bot.serviceProgress)
          : 0;
      const flatTireExtraPitch =
        bot.state === 'stuck' && bot.missionType === 'flat_tire'
          ? -0.05 * (1 - bot.serviceProgress)
          : 0;

      const targetPitch = clamp(
        Math.asin(clamp(uphillSlope, -0.5, 0.5)) + flatTireExtraPitch,
        -0.45,
        0.45,
      );
      const targetRoll = clamp(
        Math.asin(clamp(lateralSlope, -0.42, 0.42)) + flatTireExtraRoll,
        -0.42,
        0.42,
      );
      bot.pitch += (targetPitch - bot.pitch) * Math.min(1, 7.0 * dt);
      bot.roll += (targetRoll - bot.roll) * Math.min(1, 7.0 * dt);

      bot.root.position.set(bot.x, bot.y, bot.z);
      bot.root.rotation.y = bot.heading;
      bot.root.rotation.x = bot.pitch;
      bot.root.rotation.z = bot.roll;

      const isStranded = bot.state === 'stuck';
      const blinkOn = isStranded && Math.sin(elapsedTime * 8.0 + bot.id) > 0;
      bot.hazardMat.emissiveIntensity = blinkOn ? 2.6 : 0;
      for (const hm of bot.hazardMeshes) {
        hm.visible = isStranded;
      }

      bot.beaconGroup.visible = isStranded;
      if (isStranded) {
        bot.beaconGroup.rotation.x = -bot.pitch;
        bot.beaconGroup.rotation.z = -bot.roll;
        const bob = Math.sin(elapsedTime * 3.8 + bot.id) * 0.16;
        bot.beaconDiamond.visible = false;
        bot.beaconSprite.position.y = 2.95 + bob;

        const ringPulse = (elapsedTime * 1.1 + bot.id * 0.4) % 1.0;
        const ringScale = 1.0 + ringPulse * 2.6;
        bot.beaconRing.scale.setScalar(ringScale);
        (bot.beaconRing.material as THREE.MeshBasicMaterial).opacity = (1 - ringPulse) * 0.65;
      }
    }
  }

  public dispose(): void {
    this.isDisposed = true;
    this.badgeTextures.stuck_sand.dispose();
    this.badgeTextures.flat_tire.dispose();
    this.badgeTextures.empty_fuel.dispose();
    for (const bot of this.bots) {
      bot.root.traverse((obj) => {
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
}
