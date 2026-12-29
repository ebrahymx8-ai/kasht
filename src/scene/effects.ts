import * as THREE from 'three';
import { clamp, sampleDuneHeight, sampleTerrain } from '../lib/terrain.ts';
import type { VehicleState } from '../lib/vehiclePhysics.ts';
import {
  getHarmonizedDustColorHex,
  sampleTerrainSurfaceTint,
} from './desertEnvironment.ts';
import { getSoftRadialMaskTexture, getWetDropletMaskTexture } from './particlePool.ts';

/**
 * Keeps the TireTrackSystem lifecycle interface intact while omitting floating tire-track
 * ribbon strip meshes behind the wheels. Real 3D sand digging/ruts (التحفير) are carved
 * directly into the terrain heightfield via `DesertEnvironment.stepSandSimulation`
 * (`uSandDeformMap`) alongside `SandDustSystem`'s `InstancedMesh` wheel spray.
 */
export class TireTrackSystem {
  constructor(_scene: THREE.Scene) {
    // Intentionally omit floating ribbon strings; terrain heightfield sand simulation handles ruts cleanly.
  }

  public clear(): void {
    // No-op: heightfield sand simulation is cleared via DesertEnvironment.clearSandSimulation().
  }

  public update(_state: VehicleState): void {
    // No-op: no ribbon strip meshes rendered; sand digging/ruts live directly in terrain heightfield.
  }

  public dispose(): void {
    // No ribbon meshes allocated.
  }
}

interface DustParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  active: boolean;
}

// Shared radial masks live in particlePool.ts (zero square quads)

interface SandChunkParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  vrx: number;
  vry: number;
  baseScale: number;
  /** True for denser desert gravel/pebble stones (bouncier, tighter aspect) vs soft sand clods */
  isStone: boolean;
  age: number;
  maxAge: number;
  active: boolean;
}

const PEBBLE_PALETTE = [
  new THREE.Color('#7c6753'),
  new THREE.Color('#645446'),
  new THREE.Color('#967c62'),
  new THREE.Color('#84705c'),
];

/**
 * Combined dynamic wheel sand spray (`InstancedMesh` chunk pool with gravity & terrain clamping)
 * + soft fading rear-tire dust puffs (`Points`). Scales with wheel spin, lateral drift, bogging,
 * and diff-lock engagement, and hides cleanly during `منظار` scope mode.
 */
export class SandDustSystem {
  private readonly maxParticles = 160;
  private readonly particles: DustParticle[] = [];
  private cursor = 0;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.PointsMaterial;
  private readonly dryTexture: THREE.CanvasTexture;
  private readonly wetTexture: THREE.CanvasTexture;
  private readonly points: THREE.Points;
  private readonly dustColor = new THREE.Color(getHarmonizedDustColorHex());
  private readonly wetSplashColor = new THREE.Color('#5a4838');
  private readonly activePuffColor = new THREE.Color(getHarmonizedDustColorHex());
  private spawnAccum = 0;
  private budgetScale = 1.0;

  // InstancedMesh sand chunk / stone / wet-mud splash pool (capped at 200 instances for smooth 60 FPS)
  private readonly maxChunks = 200;
  private readonly chunks: SandChunkParticle[] = [];
  private chunkCursor = 0;
  private chunkSpawnAccum = 0;
  private readonly chunkGeo: THREE.DodecahedronGeometry;
  private readonly chunkMat: THREE.MeshStandardMaterial;
  private readonly chunkMesh: THREE.InstancedMesh;
  private readonly tmpDummy = new THREE.Object3D();
  private readonly tmpChunkColor = new THREE.Color();

  constructor(scene: THREE.Scene) {
    const positions = new Float32Array(this.maxParticles * 3);
    const colors = new Float32Array(this.maxParticles * 3);

    for (let i = 0; i < this.maxParticles; i++) {
      this.particles.push({
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxAge: 1,
        active: false,
      });
      positions[i * 3 + 1] = -999;
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    this.dryTexture = getSoftRadialMaskTexture();
    this.wetTexture = getWetDropletMaskTexture();
    this.material = new THREE.PointsMaterial({
      size: 1.05,
      map: this.dryTexture,
      vertexColors: true,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      sizeAttenuation: true,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    scene.add(this.points);

    // Initialize InstancedMesh desert sand chunk / gravel / wet-splash pool
    this.chunkGeo = new THREE.DodecahedronGeometry(0.052, 0);
    this.chunkMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.88,
      metalness: 0.04,
    });
    this.chunkMesh = new THREE.InstancedMesh(this.chunkGeo, this.chunkMat, this.maxChunks);
    this.chunkMesh.frustumCulled = false;
    this.chunkMesh.castShadow = false;
    this.chunkMesh.receiveShadow = true;
    this.chunkMesh.renderOrder = 3;

    this.tmpDummy.position.set(0, -999, 0);
    this.tmpDummy.scale.setScalar(0.0001);
    this.tmpDummy.updateMatrix();
    this.tmpChunkColor.set(getHarmonizedDustColorHex());
    for (let i = 0; i < this.maxChunks; i++) {
      this.chunks.push({
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        vrx: 0,
        vry: 0,
        baseScale: 1,
        isStone: false,
        age: 0,
        maxAge: 1,
        active: false,
      });
      this.chunkMesh.setMatrixAt(i, this.tmpDummy.matrix);
      this.chunkMesh.setColorAt(i, this.tmpChunkColor);
    }
    this.chunkMesh.instanceMatrix.needsUpdate = true;
    if (this.chunkMesh.instanceColor) this.chunkMesh.instanceColor.needsUpdate = true;
    scene.add(this.chunkMesh);
  }

  /** Hides all sand spray chunks & dust puffs during `منظار` scope mode so optics stay crystal clear */
  public setScopedMode(isScoped: boolean): void {
    this.points.visible = !isScoped;
    this.chunkMesh.visible = !isScoped;
  }

  public setBudgetScale(scale: number): void {
    this.budgetScale = clamp(scale, 0.4, 1.0);
  }

  public clear(): void {
    const posAttr = this.geometry.attributes.position as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    for (let i = 0; i < this.maxParticles; i++) {
      this.particles[i].active = false;
      posArr[i * 3 + 1] = -999;
    }
    posAttr.needsUpdate = true;

    this.tmpDummy.position.set(0, -999, 0);
    this.tmpDummy.scale.setScalar(0.0001);
    this.tmpDummy.updateMatrix();
    for (let i = 0; i < this.maxChunks; i++) {
      this.chunks[i].active = false;
      this.chunkMesh.setMatrixAt(i, this.tmpDummy.matrix);
    }
    this.chunkMesh.instanceMatrix.needsUpdate = true;
  }

  public update(dt: number, state: VehicleState, groundWetness = 0): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.08) : 1 / 60;
    const wet = clamp(groundWetness, 0, 1);

    // Shift wheel spray dynamically between dry desert dust and dark glossy wet-sand splashes during مطر
    const wantMap = wet > 0.35 ? this.wetTexture : this.dryTexture;
    if (this.material.map !== wantMap) {
      this.material.map = wantMap;
      this.material.needsUpdate = true;
    }
    this.material.opacity = 0.24 + wet * 0.14;
    this.material.size = 1.05 - wet * 0.22;
    this.activePuffColor.copy(this.dustColor).lerp(this.wetSplashColor, wet * 0.78);
    this.chunkMat.roughness = 0.88 - wet * 0.62;
    this.chunkMat.metalness = 0.04 + wet * 0.14;
    const sinH = Math.sin(state.heading);
    const cosH = Math.cos(state.heading);
    const backX = sinH;
    const backZ = cosH;
    const rightX = cosH;
    const rightZ = -sinH;

    // Lateral drift intensity (perpendicular sliding speed across dunes)
    const latVel = state.velocity.x * rightX + state.velocity.z * rightZ;
    const driftFactor = clamp(Math.abs(latVel) / 6.5, 0, 1);
    const driftSign = Math.sign(latVel);
    const throttleEffort = clamp(state.throttleInput, 0, 1);
    const is4wd = state.diffLock;
    // Stronger roost spray when diffLock (4x4) is engaged in soft/deep sand
    const diffLockSandBoost = is4wd ? 1.0 + clamp(state.bogging * 0.85, 0.2, 0.75) : 1.0;

    // 1. Spawn soft fading dust puffs (or dark wet-sand mist/splashes during مطر):
    //    - Diff OFF (RWD): strictly from rear wheels [2, 3], scaled by rear slip & throttle
    //    - Diff ON  (4x4): from all 4 wheels [0, 1, 2, 3] proportional to per-wheel slip & throttle
    const emitRate =
      (state.digging ? 42 : 22 + throttleEffort * 8 + driftFactor * 16) *
      (is4wd ? 1.25 : 1.0) *
      this.budgetScale;
    this.spawnAccum += safeDt * emitRate;
    const emitBudget = Math.floor(this.spawnAccum);
    this.spawnAccum -= emitBudget;

    if (emitBudget > 0) {
      const startWheel = is4wd ? 0 : 2;
      for (let w = startWheel; w < 4; w++) {
        if (!state.wheelDriven[w]) continue;
        const contact = state.wheelContacts[w];
        if (!contact.grounded) continue;
        // Zero dust on solid concrete workshop slab
        if (contact.softness <= 0.05) continue;
        const isRear = w >= 2;

        const slip = state.wheelSlip[w];
        const speedDrive =
          clamp(state.speedKmh / 70, 0, 1) * (0.14 + throttleEffort * 0.24) * (isRear ? 1.0 : 0.85);
        const intensity = state.digging
          ? clamp(0.68 + state.bogging * 0.32, 0.65, 1.0)
          : clamp(
              (slip * 0.78 +
                throttleEffort * 0.2 +
                state.bogging * 0.52 +
                driftFactor * 0.42 +
                speedDrive) *
                diffLockSandBoost *
                clamp(contact.softness * 1.15, 0.35, 1.1),
              0,
              0.96,
            );

        if (intensity < 0.16) continue;
        if (Math.random() > intensity * (state.digging ? 0.85 : isRear ? 0.74 : 0.62)) continue;

        const p = this.particles[this.cursor];
        this.cursor = (this.cursor + 1) % this.maxParticles;

        const spread = 0.24 + driftFactor * 0.16;
        p.active = true;
        p.age = 0;
        p.maxAge = state.digging
          ? 0.44 + Math.random() * 0.28
          : 0.4 + Math.random() * 0.36 + intensity * 0.2;
        p.x = contact.x + (Math.random() - 0.5) * spread;
        p.y = contact.y + 0.08 + Math.random() * 0.1;
        p.z = contact.z + (Math.random() - 0.5) * spread;

        const kickBack = state.digging
          ? 3.2 + state.bogging * 2.2
          : (1.2 + slip * 3.4 + throttleEffort * 1.1 + state.bogging * 2.4) *
            Math.sign(state.wheelAngularVel[w] || 1) *
            diffLockSandBoost;
        p.vx =
          state.velocity.x * 0.28 +
          backX * kickBack -
          rightX * driftSign * driftFactor * 1.4 +
          (Math.random() - 0.5) * 1.1;
        p.vy = state.digging
          ? 0.85 + Math.random() * 0.7
          : 0.55 + intensity * 1.25 + Math.random() * 0.55;
        p.vz =
          state.velocity.z * 0.28 +
          backZ * kickBack -
          rightZ * driftSign * driftFactor * 1.4 +
          (Math.random() - 0.5) * 1.1;
      }
    }

    // 2. Spawn dynamic InstancedMesh stones/gravel, sand clods & dark wet-sand splashes strictly from powered wheels:
    //    - Diff OFF (RWD): front wheels suppressed (zero stones/sand spray); rear wheels [2, 3] only
    //    - Diff ON  (4x4): all 4 wheels [0, 1, 2, 3] scaled by per-wheel slip, throttle & surface type
    const chunkBaseRate =
      (state.digging ? 95 : 38 + throttleEffort * 24 + driftFactor * 36 + state.bogging * 42) *
      (is4wd ? diffLockSandBoost * 1.28 : 1.0) *
      this.budgetScale;
    this.chunkSpawnAccum += safeDt * chunkBaseRate;
    const chunkBudget = Math.min(12, Math.floor(this.chunkSpawnAccum));
    this.chunkSpawnAccum -= Math.floor(this.chunkSpawnAccum);

    let chunkColorsDirty = false;
    if (chunkBudget > 0) {
      for (let b = 0; b < chunkBudget; b++) {
        // In RWD (diff OFF), cycle strictly across rear wheels [2, 3]; in 4x4 (diff ON), cycle all 4 [0..3]
        const w = is4wd ? (this.chunkCursor + b) & 3 : 2 + ((this.chunkCursor + b) & 1);
        if (!state.wheelDriven[w]) continue;

        const contact = state.wheelContacts[w];
        if (!contact.grounded) continue;
        // Zero stone/sand spray on the concrete workshop pad
        const tSample = sampleTerrain(contact.x, contact.z);
        if (tSample.softness <= 0.05) continue;

        const spinAbs = Math.abs(state.wheelAngularVel[w]);
        const spinNorm = clamp(spinAbs / 24, 0, 1);
        const slip = state.wheelSlip[w];
        // Firmer gravel/flat earth yields a higher fraction of crisp pebbles/stones; deep soft dunes yield more sand clods
        const gravelProb = clamp(0.18 + (1 - tSample.softness) * 0.72 + throttleEffort * 0.12, 0.18, 0.75);
        const sprayEnergy = state.digging
          ? clamp(0.75 + state.bogging * 0.25, 0.7, 1.0)
          : clamp(
              (spinNorm * 0.36 +
                slip * 0.78 +
                throttleEffort * 0.26 +
                driftFactor * 0.55 +
                state.bogging * 0.58) *
                diffLockSandBoost,
              0,
              1.18,
            );

        if (sprayEnergy < 0.15) continue;
        if (Math.random() > Math.min(0.95, sprayEnergy * 0.85)) continue;

        const ci = this.chunkCursor;
        const c = this.chunks[ci];
        this.chunkCursor = (this.chunkCursor + 1) % this.maxChunks;

        const isStone = Math.random() < gravelProb;
        const sideSpread = 0.24 + driftFactor * 0.22;
        const spinDir = state.digging ? 1 : Math.sign(state.wheelAngularVel[w] || 1);
        const kickSpeed =
          (2.2 + spinNorm * 3.8 + slip * 3.6 + throttleEffort * 1.4 + state.bogging * 2.6) *
          diffLockSandBoost *
          (isStone ? 1.12 : 1.0) *
          (0.75 + Math.random() * 0.55);

        c.active = true;
        c.isStone = isStone;
        c.age = 0;
        c.maxAge = (isStone ? 0.56 : 0.48) + Math.random() * 0.42 + sprayEnergy * 0.15;
        c.x = contact.x + (Math.random() - 0.5) * sideSpread;
        c.y = contact.y + 0.06 + Math.random() * 0.08;
        c.z = contact.z + (Math.random() - 0.5) * sideSpread;

        // Live tire bow-wave plowing: when sinking/bogged/digging, occasionally roll sand clods outward off the tire shoulder
        const isBowWave =
          !isStone &&
          (state.wheelSinks[w] > 0.055 || state.bogging > 0.28 || state.digging) &&
          Math.random() < 0.34;
        const sideOutSign = (w === 0 || w === 2 ? -1 : 1) * (0.85 + Math.random() * 0.55);

        const latKick = isBowWave
          ? sideOutSign * (1.4 + state.bogging * 1.6 + state.wheelSinks[w] * 4.5)
          : -driftSign * driftFactor * (1.8 + Math.random() * 1.4) +
            (Math.random() - 0.5) * (1.4 + sprayEnergy);
        c.vx =
          state.velocity.x * (isBowWave ? 0.45 : 0.25) +
          backX * kickSpeed * (isBowWave ? -0.35 : spinDir) +
          rightX * latKick;
        c.vz =
          state.velocity.z * (isBowWave ? 0.45 : 0.25) +
          backZ * kickSpeed * (isBowWave ? -0.35 : spinDir) +
          rightZ * latKick;
        c.vy = isBowWave
          ? 0.9 + state.bogging * 1.35 + Math.random() * 0.65
          : (isStone ? 1.65 : 1.35) + sprayEnergy * 2.35 + Math.random() * 1.15;

        c.rx = Math.random() * Math.PI * 2;
        c.ry = Math.random() * Math.PI * 2;
        c.vrx = (Math.random() - 0.5) * (isStone ? 18 : 14);
        c.vry = (Math.random() - 0.5) * (isStone ? 18 : 14);
        c.baseScale = isStone
          ? 0.46 + Math.random() * 0.58
          : (0.55 + Math.random() * 0.85) * (0.85 + state.bogging * 0.45);

        if (isStone) {
          // Sandstone/desert gravel pebbles with subtle rock-tone variation (darker when rain-soaked)
          const pebbleBase = PEBBLE_PALETTE[ci % PEBBLE_PALETTE.length];
          this.tmpChunkColor
            .copy(pebbleBase)
            .multiplyScalar((0.84 + Math.random() * 0.32) * (1 - wet * 0.36));
        } else {
          // Match flying sand clods to exact local terrain tone, shifting to dark wet-sand splashes in مطر
          sampleTerrainSurfaceTint(c.x, c.z, c.y, tSample.normal.y, this.tmpChunkColor);
          this.tmpChunkColor.multiplyScalar((0.8 + Math.random() * 0.26) * (1 - wet * 0.46));
        }
        this.chunkMesh.setColorAt(ci, this.tmpChunkColor);
        chunkColorsDirty = true;
      }
    }
    if (chunkColorsDirty && this.chunkMesh.instanceColor) {
      this.chunkMesh.instanceColor.needsUpdate = true;
    }

    // 3. Integrate soft dust puffs with terrain heightmap floor clamp
    const posAttr = this.geometry.attributes.position as THREE.BufferAttribute;
    const colAttr = this.geometry.attributes.color as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const colArr = colAttr.array as Float32Array;

    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.particles[i];
      if (!p.active) {
        posArr[i * 3 + 1] = -999;
        continue;
      }

      p.age += safeDt;
      if (p.age >= p.maxAge) {
        p.active = false;
        posArr[i * 3 + 1] = -999;
        continue;
      }

      p.vx *= Math.exp(-2.1 * safeDt);
      p.vz *= Math.exp(-2.1 * safeDt);
      p.vy += (-3.3 + 0.75 * (p.age / p.maxAge)) * safeDt;
      p.vx += 0.55 * safeDt;

      p.x += p.vx * safeDt;
      p.y += p.vy * safeDt;
      p.z += p.vz * safeDt;

      const floorY = sampleDuneHeight(p.x, p.z) + 0.06;
      if (p.y < floorY) {
        p.y = floorY;
        p.vy = Math.max(0, p.vy * -0.15);
      }

      const lifeT = p.age / p.maxAge;
      const fade = (1 - lifeT) * (1 - lifeT);

      posArr[i * 3] = p.x;
      posArr[i * 3 + 1] = p.y;
      posArr[i * 3 + 2] = p.z;

      colArr[i * 3] = this.activePuffColor.r * fade;
      colArr[i * 3 + 1] = this.activePuffColor.g * fade;
      colArr[i * 3 + 2] = this.activePuffColor.b * fade;
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;

    // 4. Integrate InstancedMesh sand chunks with gravity & heightmap bounce/settling
    for (let i = 0; i < this.maxChunks; i++) {
      const c = this.chunks[i];
      if (!c.active) {
        this.tmpDummy.position.set(0, -999, 0);
        this.tmpDummy.scale.setScalar(0.0001);
        this.tmpDummy.updateMatrix();
        this.chunkMesh.setMatrixAt(i, this.tmpDummy.matrix);
        continue;
      }

      c.age += safeDt;
      if (c.age >= c.maxAge) {
        c.active = false;
        this.tmpDummy.position.set(0, -999, 0);
        this.tmpDummy.scale.setScalar(0.0001);
        this.tmpDummy.updateMatrix();
        this.chunkMesh.setMatrixAt(i, this.tmpDummy.matrix);
        continue;
      }

      // Gravity + subtle aerodynamic drag (stones fall slightly heavier and bounce crisper than soft sand clods)
      c.vx *= Math.exp(-(c.isStone ? 0.65 : 0.9) * safeDt);
      c.vz *= Math.exp(-(c.isStone ? 0.65 : 0.9) * safeDt);
      c.vy -= (c.isStone ? 14.2 : 12.6) * safeDt;

      c.x += c.vx * safeDt;
      c.y += c.vy * safeDt;
      c.z += c.vz * safeDt;
      c.rx += c.vrx * safeDt;
      c.ry += c.vry * safeDt;

      // Clamp to dune heightmap with soft bounce & sand friction settle (never clips under dunes!)
      const chunkFloor = sampleDuneHeight(c.x, c.z) + 0.03 * c.baseScale;
      if (c.y < chunkFloor) {
        c.y = chunkFloor;
        if (c.vy < -0.7) {
          c.vy = -c.vy * (c.isStone ? 0.34 : 0.22);
          c.vx *= c.isStone ? 0.58 : 0.45;
          c.vz *= c.isStone ? 0.58 : 0.45;
        } else {
          c.vy = 0;
          c.vx *= 0.2;
          c.vz *= 0.2;
          c.vrx *= 0.3;
          c.vry *= 0.3;
        }
      }

      const lifeT = c.age / c.maxAge;
      // Smooth shrink-out over final 30% of lifetime so settled grains dissolve cleanly into sand
      const shrink = lifeT > 0.7 ? clamp((1 - lifeT) / 0.3, 0, 1) : 1;
      const sc = Math.max(0.001, c.baseScale * shrink);

      this.tmpDummy.position.set(c.x, c.y, c.z);
      this.tmpDummy.rotation.set(c.rx, c.ry, 0);
      this.tmpDummy.scale.set(
        sc * (c.isStone ? 1.28 : 1.15),
        sc * (c.isStone ? 0.74 : 0.85),
        sc * (c.isStone ? 0.96 : 1.0),
      );
      this.tmpDummy.updateMatrix();
      this.chunkMesh.setMatrixAt(i, this.tmpDummy.matrix);
    }
    this.chunkMesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.chunkGeo.dispose();
    this.chunkMat.dispose();
  }
}
