import * as THREE from 'three';
import type { WeaponId } from '../lib/progression.ts';
import { loadWeaponGlbModel, WEAPON_MODEL_CONFIGS } from './weapons.ts';

export interface PlayerWeaponRig {
  readonly mountGroup: THREE.Group;
  readonly weapons: Record<WeaponId, THREE.Group>;
  setActiveWeapon(id: WeaponId, logWorldPos?: boolean): void;
  triggerRecoil(id: WeaponId): void;
  update(
    dt: number,
    aimPitch: number,
    walkPhase: number,
    speedRatio: number,
    isOnFoot: boolean,
    handLocalAnchor?: THREE.Vector3 | null,
  ): void;
  dispose(): void;
}

function finalizeWeaponGroup(group: THREE.Group, name: string): THREE.Group {
  group.name = name;
  group.visible = true;
  group.scale.set(1, 1, 1);
  group.traverse((obj) => {
    obj.visible = true;
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = false;
      obj.renderOrder = 2;
    }
  });
  return group;
}

/**
 * Builds high-contrast real-world-scale 3D hunting weapons oriented along -Z forward
 * (+X right, +Y up) so they mount directly onto PlayerOnFootController's root group
 * completely immune to player.glb bone/normalization scaling issues:
 * - شدقن (shotgun): ~0.95m
 * - ساكتون (air_rifle): ~1.10m with always-visible metallic 3D optical scope + mounting rings
 * - فرد (pistol): ~0.28m
 */
export function createPlayerWeaponRig(): PlayerWeaponRig {
  const disposables: Array<{ dispose(): void }> = [];

  const gunmetalMat = new THREE.MeshStandardMaterial({
    color: '#1f2328',
    metalness: 0.72,
    roughness: 0.34,
  });
  const barrelMat = new THREE.MeshStandardMaterial({
    color: '#46505b',
    metalness: 0.86,
    roughness: 0.22,
  });
  const scopeTubeMat = new THREE.MeshStandardMaterial({
    color: '#23282f',
    metalness: 0.84,
    roughness: 0.24,
  });
  const scopeRingMat = new THREE.MeshStandardMaterial({
    color: '#5a6470',
    metalness: 0.88,
    roughness: 0.2,
  });
  const lensMat = new THREE.MeshStandardMaterial({
    color: '#38bdf8',
    emissive: '#0c4a6e',
    emissiveIntensity: 0.45,
    metalness: 0.9,
    roughness: 0.08,
  });
  const woodMat = new THREE.MeshStandardMaterial({
    color: '#6b4423',
    metalness: 0.06,
    roughness: 0.66,
  });
  const gripMat = new THREE.MeshStandardMaterial({
    color: '#4e3119',
    metalness: 0.04,
    roughness: 0.76,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: '#e6b84c',
    metalness: 0.88,
    roughness: 0.22,
  });
  disposables.push(
    gunmetalMat,
    barrelMat,
    scopeTubeMat,
    scopeRingMat,
    lensMat,
    woodMat,
    gripMat,
    brassMat,
  );

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };

  /** Reusable metallic 3D optical scope (منظار) mounted on top of ساكتون receiver rail */
  const buildAirRifleScopeAttachment = (): THREE.Group => {
    const scopeGroup = new THREE.Group();
    scopeGroup.name = 'air_rifle_3d_scope';

    const rail = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.032, 0.018, 0.22)), scopeRingMat);
    rail.position.set(0, 0.0, 0);
    scopeGroup.add(rail);

    const ringGeo = trackGeo(new THREE.BoxGeometry(0.044, 0.056, 0.028));
    for (const rz of [0.07, -0.07]) {
      const ring = new THREE.Mesh(ringGeo, scopeRingMat);
      ring.position.set(0, 0.029, rz);
      scopeGroup.add(ring);
    }

    const mainTubeGeo = trackGeo(new THREE.CylinderGeometry(0.023, 0.023, 0.3, 14));
    mainTubeGeo.rotateX(Math.PI / 2);
    const mainTube = new THREE.Mesh(mainTubeGeo, scopeTubeMat);
    mainTube.position.set(0, 0.056, 0);
    scopeGroup.add(mainTube);

    const objBellGeo = trackGeo(new THREE.CylinderGeometry(0.035, 0.023, 0.095, 14));
    objBellGeo.rotateX(Math.PI / 2);
    const objBell = new THREE.Mesh(objBellGeo, scopeTubeMat);
    objBell.position.set(0, 0.056, -0.19);
    scopeGroup.add(objBell);

    const ocularBellGeo = trackGeo(new THREE.CylinderGeometry(0.023, 0.03, 0.075, 14));
    ocularBellGeo.rotateX(Math.PI / 2);
    const ocularBell = new THREE.Mesh(ocularBellGeo, scopeTubeMat);
    ocularBell.position.set(0, 0.056, 0.185);
    scopeGroup.add(ocularBell);

    const topTurret = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.012, 0.012, 0.028, 10)),
      scopeRingMat,
    );
    topTurret.position.set(0, 0.088, 0);
    scopeGroup.add(topTurret);

    const sideTurretGeo = trackGeo(new THREE.CylinderGeometry(0.011, 0.011, 0.026, 10));
    sideTurretGeo.rotateZ(Math.PI / 2);
    const sideTurret = new THREE.Mesh(sideTurretGeo, scopeRingMat);
    sideTurret.position.set(0.032, 0.056, 0);
    scopeGroup.add(sideTurret);

    const frontLens = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.03, 14)), lensMat);
    frontLens.rotation.y = Math.PI;
    frontLens.position.set(0, 0.056, -0.238);
    scopeGroup.add(frontLens);

    const rearLens = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.024, 14)), lensMat);
    rearLens.position.set(0, 0.056, 0.223);
    scopeGroup.add(rearLens);

    return finalizeWeaponGroup(scopeGroup, 'air_rifle_3d_scope');
  };

  // =========================================================================
  // 1. شدقن (Shotgun) — ~0.95m total length (z: +0.36 buttstock -> -0.59 muzzle)
  // =========================================================================
  const shotgun = new THREE.Group();
  {
    const stock = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.056, 0.128, 0.31)), woodMat);
    stock.position.set(0, -0.025, 0.205);
    stock.rotation.x = 0.08;
    shotgun.add(stock);

    const buttPad = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.058, 0.132, 0.024)), gunmetalMat);
    buttPad.position.set(0, -0.036, 0.355);
    shotgun.add(buttPad);

    const receiver = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.064, 0.092, 0.24)), gunmetalMat);
    receiver.position.set(0, 0.015, -0.02);
    shotgun.add(receiver);

    const triggerGuard = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.026, 0.038, 0.075)), gunmetalMat);
    triggerGuard.position.set(0, -0.042, 0.03);
    shotgun.add(triggerGuard);

    const barrelGeo = trackGeo(new THREE.CylinderGeometry(0.018, 0.019, 0.56, 12));
    barrelGeo.rotateX(Math.PI / 2);
    const barrel = new THREE.Mesh(barrelGeo, barrelMat);
    barrel.position.set(0, 0.038, -0.31);
    shotgun.add(barrel);

    const magTubeGeo = trackGeo(new THREE.CylinderGeometry(0.015, 0.015, 0.46, 10));
    magTubeGeo.rotateX(Math.PI / 2);
    const magTube = new THREE.Mesh(magTubeGeo, gunmetalMat);
    magTube.position.set(0, 0.004, -0.26);
    shotgun.add(magTube);

    const pump = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.058, 0.056, 0.21)), woodMat);
    pump.position.set(0, 0.0, -0.27);
    shotgun.add(pump);

    const bead = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.01, 8, 8)), brassMat);
    bead.position.set(0, 0.06, -0.575);
    shotgun.add(bead);
  }
  finalizeWeaponGroup(shotgun, 'weapon_shotgun');

  // =========================================================================
  // 2. ساكتون (Air Rifle) — ~1.10m total length + ALWAYS-VISIBLE 3D Scope (منظار)
  // =========================================================================
  const airRifle = new THREE.Group();
  {
    const stock = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.052, 0.122, 0.34)), woodMat);
    stock.position.set(0, -0.022, 0.23);
    stock.rotation.x = 0.06;
    airRifle.add(stock);

    const cheekRest = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.056, 0.045, 0.16)), gripMat);
    cheekRest.position.set(0, 0.028, 0.22);
    airRifle.add(cheekRest);

    const forestock = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.054, 0.068, 0.36)), woodMat);
    forestock.position.set(0, -0.01, -0.18);
    airRifle.add(forestock);

    const receiver = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.056, 0.072, 0.28)), gunmetalMat);
    receiver.position.set(0, 0.024, -0.02);
    airRifle.add(receiver);

    const barrelGeo = trackGeo(new THREE.CylinderGeometry(0.013, 0.015, 0.68, 12));
    barrelGeo.rotateX(Math.PI / 2);
    const barrel = new THREE.Mesh(barrelGeo, barrelMat);
    barrel.position.set(0, 0.038, -0.36);
    airRifle.add(barrel);

    const muzzleCollarGeo = trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.05, 10));
    muzzleCollarGeo.rotateX(Math.PI / 2);
    const muzzleCollar = new THREE.Mesh(muzzleCollarGeo, gunmetalMat);
    muzzleCollar.position.set(0, 0.038, -0.68);
    airRifle.add(muzzleCollar);

    const triggerGuard = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.024, 0.034, 0.07)), gunmetalMat);
    triggerGuard.position.set(0, -0.034, 0.035);
    airRifle.add(triggerGuard);

    // --- Prominent Metallic 3D Optical Scope (منظار) + Mounting Rings on top of receiver ---
    const scopeGroup = buildAirRifleScopeAttachment();
    scopeGroup.position.set(0, 0.066, -0.03);
    airRifle.add(scopeGroup);
  }
  finalizeWeaponGroup(airRifle, 'weapon_air_rifle');

  // =========================================================================
  // 3. فرد (Sidearm / Pistol) — ~0.28m total length (z: +0.08 -> -0.20)
  // =========================================================================
  const pistol = new THREE.Group();
  {
    const grip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.038, 0.125, 0.058)), gripMat);
    grip.position.set(0, -0.058, 0.024);
    grip.rotation.x = 0.24;
    pistol.add(grip);

    const frame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.036, 0.03, 0.23)), gunmetalMat);
    frame.position.set(0, -0.002, -0.05);
    pistol.add(frame);

    const slide = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.04, 0.044, 0.265)), barrelMat);
    slide.position.set(0, 0.028, -0.052);
    pistol.add(slide);

    const barrelTipGeo = trackGeo(new THREE.CylinderGeometry(0.011, 0.011, 0.045, 10));
    barrelTipGeo.rotateX(Math.PI / 2);
    const barrelTip = new THREE.Mesh(barrelTipGeo, gunmetalMat);
    barrelTip.position.set(0, 0.028, -0.185);
    pistol.add(barrelTip);

    const triggerGuard = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.022, 0.032, 0.055)), gunmetalMat);
    triggerGuard.position.set(0, -0.028, -0.035);
    pistol.add(triggerGuard);

    const frontSight = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.008, 0.014, 0.014)), brassMat);
    frontSight.position.set(0, 0.055, -0.172);
    pistol.add(frontSight);
  }
  finalizeWeaponGroup(pistol, 'weapon_pistol');

  // Dedicated weaponMount attached directly to PlayerOnFootController.root (world scale 1.0, forward -Z)
  // Tracks RightHand bone local position each frame (with fallback matching right-hand aim pose)
  const mountGroup = new THREE.Group();
  mountGroup.name = 'player_weapon_mount';
  mountGroup.position.set(0.24, 1.18, -0.36);
  mountGroup.scale.set(1, 1, 1);

  const applySlotHandTransform = (slot: THREE.Group, id: WeaponId): void => {
    const cfg = WEAPON_MODEL_CONFIGS[id];
    slot.position.set(cfg.handPosition[0], cfg.handPosition[1], cfg.handPosition[2]);
    slot.rotation.set(cfg.handRotation[0], cfg.handRotation[1], cfg.handRotation[2]);
    slot.scale.setScalar(cfg.handScale);
  };

  const slotShotgun = new THREE.Group();
  slotShotgun.name = 'weapon_slot_shotgun';
  applySlotHandTransform(slotShotgun, 'shotgun');
  slotShotgun.add(shotgun);

  const slotAirRifle = new THREE.Group();
  slotAirRifle.name = 'weapon_slot_air_rifle';
  applySlotHandTransform(slotAirRifle, 'air_rifle');
  slotAirRifle.add(airRifle);

  const slotPistol = new THREE.Group();
  slotPistol.name = 'weapon_slot_pistol';
  applySlotHandTransform(slotPistol, 'pistol');
  slotPistol.add(pistol);

  mountGroup.add(slotShotgun, slotAirRifle, slotPistol);

  const weapons: Record<WeaponId, THREE.Group> = {
    shotgun: slotShotgun,
    air_rifle: slotAirRifle,
    pistol: slotPistol,
  };
  const fallbackMeshes: Record<WeaponId, THREE.Group> = {
    shotgun,
    air_rifle: airRifle,
    pistol,
  };
  const loadedSource: Record<WeaponId, 'procedural' | 'glb'> = {
    shotgun: 'procedural',
    air_rifle: 'procedural',
    pistol: 'procedural',
  };

  let activeWeapon: WeaponId = 'air_rifle';
  let recoilKick = 0;
  let idleTime = 0;
  let isDisposed = false;
  const tmpWorldPos = new THREE.Vector3();
  const tmpWorldScale = new THREE.Vector3();

  const countVisibleMeshes = (group: THREE.Object3D): number => {
    let count = 0;
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.visible) {
        // Count only meshes under active branch (not hidden procedural fallback)
        let cur: THREE.Object3D | null = obj;
        while (cur && cur !== group) {
          if (!cur.visible) return;
          cur = cur.parent;
        }
        count += 1;
      }
    });
    return count;
  };

  const logRifleDiagnostic = (): void => {
    mountGroup.updateMatrixWorld(true);
    const rifleSlot = weapons.air_rifle;
    rifleSlot.getWorldScale(tmpWorldScale);
    const meshCount = countVisibleMeshes(rifleSlot);
    const isVisible = mountGroup.visible && rifleSlot.visible && meshCount > 0;
    console.info(
      `[rifle] loaded=${loadedSource.air_rifle === 'glb'} meshCount=${meshCount} scale=${tmpWorldScale.x.toFixed(3)},${tmpWorldScale.y.toFixed(3)},${tmpWorldScale.z.toFixed(3)} visible=${isVisible}`,
    );
  };

  const applyVisibility = (id: WeaponId, logWorldPos: boolean): void => {
    activeWeapon = id;
    mountGroup.visible = true;
    weapons.shotgun.visible = id === 'shotgun';
    weapons.air_rifle.visible = id === 'air_rifle';
    weapons.pistol.visible = id === 'pistol';

    if (logWorldPos) {
      mountGroup.updateMatrixWorld(true);
      weapons[id].getWorldPosition(tmpWorldPos);
      console.info(
        `[weapon] active=${id} source=${loadedSource[id]} visible=true worldPos=(${tmpWorldPos.x.toFixed(2)}, ${tmpWorldPos.y.toFixed(2)}, ${tmpWorldPos.z.toFixed(2)})`,
      );
      if (id === 'air_rifle') {
        logRifleDiagnostic();
      }
    }
  };

  applyVisibility(activeWeapon, false);

  // Load real 3D GLB weapon models (/models/shotgun.glb, /models/rifle.glb, /models/pistol.glb)
  // and hot-swap each slot seamlessly while preserving procedural fallback if any model fails
  for (const id of ['shotgun', 'air_rifle', 'pistol'] as const) {
    void loadWeaponGlbModel(id).then((glbGroup) => {
      if (isDisposed || !glbGroup) return;

      // Guard against an empty/zero-mesh GLB ever hiding the fallback
      const glbMeshCount = countVisibleMeshes(glbGroup);
      if (glbMeshCount <= 0) {
        console.warn(`[desert-offroad] Weapon GLB ${id} had 0 visible meshes; keeping fallback.`);
        return;
      }

      // Mount metallic 3D optical scope (منظار) cleanly on top of ساكتون (rifle.glb) receiver rail
      if (id === 'air_rifle') {
        const box = new THREE.Box3().setFromObject(glbGroup);
        const scope = buildAirRifleScopeAttachment();
        scope.position.set(0, Math.max(0.035, box.max.y * 0.86), -0.02);
        glbGroup.add(scope);
      }

      fallbackMeshes[id].visible = false;
      weapons[id].add(glbGroup);
      loadedSource[id] = 'glb';

      if (activeWeapon === id && mountGroup.visible) {
        applyVisibility(id, true);
      }
    });
  }

  return {
    mountGroup,
    weapons,
    setActiveWeapon(id: WeaponId, logWorldPos = true) {
      applyVisibility(id, logWorldPos);
    },
    triggerRecoil(id: WeaponId) {
      recoilKick = id === 'shotgun' ? 1.0 : id === 'air_rifle' ? 0.65 : 0.45;
    },
    update(
      dt: number,
      aimPitch: number,
      walkPhase: number,
      speedRatio: number,
      isOnFoot: boolean,
      handLocalAnchor?: THREE.Vector3 | null,
    ) {
      mountGroup.visible = isOnFoot;
      if (!isOnFoot) return;

      idleTime += dt;
      recoilKick = Math.max(0, recoilKick - dt * 6.5);

      if (
        handLocalAnchor &&
        Number.isFinite(handLocalAnchor.x) &&
        Number.isFinite(handLocalAnchor.y) &&
        Number.isFinite(handLocalAnchor.z)
      ) {
        // Lock grip squarely onto the player's actual RightHand bone palm position (zero gap!)
        mountGroup.position.set(
          handLocalAnchor.x,
          handLocalAnchor.y - 0.015,
          handLocalAnchor.z - 0.03 + recoilKick * 0.075,
        );
      } else {
        // Fallback matching right-hand aim pose while GLB loads or on capsule fallback
        const bobX = Math.cos(walkPhase * 0.5) * 0.014 * speedRatio;
        const bobY =
          Math.abs(Math.sin(walkPhase)) * 0.02 * speedRatio + Math.sin(idleTime * 2.1) * 0.007;
        mountGroup.position.set(0.24 + bobX, 1.18 + bobY, -0.36 + recoilKick * 0.075);
      }

      // Level pitch/yaw/roll cleanly with player aim direction (horizontal barrel along -Z)
      const levelPitch = THREE.MathUtils.clamp(aimPitch * 0.55 + recoilKick * 0.12, -0.45, 0.48);
      mountGroup.rotation.set(levelPitch, 0, 0);
    },
    dispose() {
      isDisposed = true;
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}
