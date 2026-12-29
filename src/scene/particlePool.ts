import * as THREE from 'three';
import { clamp, sampleDriveableHeight, sampleTerrain } from '../lib/terrain.ts';

let cachedRadialMask: THREE.CanvasTexture | null = null;
let cachedWindStreakMask: THREE.CanvasTexture | null = null;
let cachedSplashRingMask: THREE.CanvasTexture | null = null;
let cachedWetDropletMask: THREE.CanvasTexture | null = null;
let cachedContactAoMask: THREE.CanvasTexture | null = null;

/**
 * Shared soft radial alpha mask (64x64, strict 0.0 alpha at perimeter -> zero square quads).
 */
export function getSoftRadialMaskTexture(): THREE.CanvasTexture {
  if (cachedRadialMask) return cachedRadialMask;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 1, half, half, half - 1);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.42, 'rgba(255, 255, 255, 0.58)');
    grad.addColorStop(0.78, 'rgba(255, 255, 255, 0.14)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedRadialMask = tex;
  return tex;
}

/**
 * Shared soft elliptical wind-streak mask (128x32, strict 0.0 alpha at all borders).
 */
export function getWindStreakMaskTexture(): THREE.CanvasTexture {
  if (cachedWindStreakMask) return cachedWindStreakMask;
  const w = 128;
  const h = 32;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(1, h / w);
    const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, w * 0.48);
    grad.addColorStop(0, 'rgba(255, 248, 236, 0.72)');
    grad.addColorStop(0.48, 'rgba(240, 218, 186, 0.3)');
    grad.addColorStop(1, 'rgba(220, 190, 152, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(-w / 2, -w / 2, w, w);
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedWindStreakMask = tex;
  return tex;
}

/**
 * Shared soft concentric rain-splash ripple ring mask (64x64) for wet ground during `مطر`.
 */
export function getSplashRingMaskTexture(): THREE.CanvasTexture {
  if (cachedSplashRingMask) return cachedSplashRingMask;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half - 1);
    grad.addColorStop(0, 'rgba(220, 235, 250, 0.0)');
    grad.addColorStop(0.44, 'rgba(220, 235, 250, 0.05)');
    grad.addColorStop(0.66, 'rgba(236, 246, 255, 0.82)');
    grad.addColorStop(0.82, 'rgba(220, 236, 252, 0.38)');
    grad.addColorStop(0.95, 'rgba(205, 224, 245, 0.0)');
    grad.addColorStop(1, 'rgba(205, 224, 245, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedSplashRingMask = tex;
  return tex;
}

/**
 * Shared soft water/mud droplet splash mask (64x64) for rain impacts & wet-sand wheel spray.
 */
export function getWetDropletMaskTexture(): THREE.CanvasTexture {
  if (cachedWetDropletMask) return cachedWetDropletMask;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half - 3, half - 3, 1, half, half, half - 2);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
    grad.addColorStop(0.38, 'rgba(235, 244, 255, 0.62)');
    grad.addColorStop(0.74, 'rgba(205, 220, 236, 0.16)');
    grad.addColorStop(1, 'rgba(190, 210, 230, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedWetDropletMask = tex;
  return tex;
}

/**
 * Shared Gaussian ground contact ambient-occlusion darkening mask (128x128) placed cleanly under
 * vehicles, horses, and low-flying falcons to mimic ray-traced contact grounding.
 */
export function getContactAoTexture(): THREE.CanvasTexture {
  if (cachedContactAoMask) return cachedContactAoMask;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 4, half, half, half - 2);
    grad.addColorStop(0, 'rgba(14, 10, 7, 0.72)');
    grad.addColorStop(0.36, 'rgba(18, 13, 9, 0.48)');
    grad.addColorStop(0.68, 'rgba(24, 17, 12, 0.18)');
    grad.addColorStop(0.92, 'rgba(28, 20, 14, 0.02)');
    grad.addColorStop(1, 'rgba(28, 20, 14, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedContactAoMask = tex;
  return tex;
}

interface SplashRingSlot {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  age: number;
  maxAge: number;
  maxScale: number;
  active: boolean;
}

interface SplashDropSlot {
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

/**
 * GPU-friendly InstancedMesh pool for wet-ground rain splash ripple rings and bouncing micro-droplets
 * during `مطر`. Zero square quads, zero per-frame allocations, terrain-normal aligned.
 */
export class RainSplashParticlePool {
  private readonly scene: THREE.Scene;
  private readonly maxRings = 96;
  private readonly maxDrops = 112;
  private readonly rings: SplashRingSlot[] = [];
  private readonly drops: SplashDropSlot[] = [];
  private ringCursor = 0;
  private dropCursor = 0;
  private spawnAccum = 0;
  private budgetScale = 1.0;

  private readonly ringGeo: THREE.PlaneGeometry;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly ringMesh: THREE.InstancedMesh;

  private readonly dropGeo: THREE.PlaneGeometry;
  private readonly dropMat: THREE.MeshBasicMaterial;
  private readonly dropMesh: THREE.InstancedMesh;

  private readonly tmpDummy = new THREE.Object3D();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpNorm = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // Ground-hugging soft ripple rings
    this.ringGeo = new THREE.PlaneGeometry(0.46, 0.46);
    this.ringGeo.rotateX(-Math.PI / 2);
    this.ringMat = new THREE.MeshBasicMaterial({
      map: getSplashRingMaskTexture(),
      color: '#dce9f7',
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.ringMesh = new THREE.InstancedMesh(this.ringGeo, this.ringMat, this.maxRings);
    this.ringMesh.frustumCulled = false;
    this.ringMesh.renderOrder = 3;
    this.ringMesh.visible = false;

    // Tiny bouncing rain impact droplets
    this.dropGeo = new THREE.PlaneGeometry(0.11, 0.14);
    this.dropMat = new THREE.MeshBasicMaterial({
      map: getWetDropletMaskTexture(),
      color: '#e2eefb',
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.dropMesh = new THREE.InstancedMesh(this.dropGeo, this.dropMat, this.maxDrops);
    this.dropMesh.frustumCulled = false;
    this.dropMesh.renderOrder = 3;
    this.dropMesh.visible = false;

    this.tmpDummy.position.set(0, -999, 0);
    this.tmpDummy.scale.setScalar(0.0001);
    this.tmpDummy.updateMatrix();
    for (let i = 0; i < this.maxRings; i++) {
      this.rings.push({
        x: 0,
        y: -999,
        z: 0,
        nx: 0,
        ny: 1,
        nz: 0,
        age: 0,
        maxAge: 0.45,
        maxScale: 1,
        active: false,
      });
      this.ringMesh.setMatrixAt(i, this.tmpDummy.matrix);
    }
    for (let i = 0; i < this.maxDrops; i++) {
      this.drops.push({
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxAge: 0.3,
        active: false,
      });
      this.dropMesh.setMatrixAt(i, this.tmpDummy.matrix);
    }
    this.ringMesh.instanceMatrix.needsUpdate = true;
    this.dropMesh.instanceMatrix.needsUpdate = true;
    scene.add(this.ringMesh, this.dropMesh);
  }

  public setBudgetScale(scale: number): void {
    this.budgetScale = clamp(scale, 0.35, 1.0);
  }

  public update(
    dt: number,
    rainIntensity: number,
    focusX: number,
    focusZ: number,
    isScoped: boolean,
    cameraYaw = 0,
  ): void {
    const show = rainIntensity > 0.04 && !isScoped;
    this.ringMesh.visible = show;
    this.dropMesh.visible = show;
    if (!show) return;

    this.ringMat.opacity = clamp(rainIntensity * 0.46, 0.08, 0.5);
    this.dropMat.opacity = clamp(rainIntensity * 0.5, 0.1, 0.54);

    // Spawn new ground splash rings + tiny bouncing droplets around focus
    const rate = 68 * rainIntensity * this.budgetScale;
    this.spawnAccum += dt * rate;
    const budget = Math.min(10, Math.floor(this.spawnAccum));
    this.spawnAccum -= Math.floor(this.spawnAccum);

    for (let b = 0; b < budget; b++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = 2.2 + Math.random() * 23.0;
      const sx = focusX + Math.cos(ang) * rad;
      const sz = focusZ + Math.sin(ang) * rad;
      const sy = sampleDriveableHeight(sx, sz);
      const tSample = sampleTerrain(sx, sz);

      const r = this.rings[this.ringCursor];
      this.ringCursor = (this.ringCursor + 1) % this.maxRings;
      r.active = true;
      r.age = 0;
      r.maxAge = 0.32 + Math.random() * 0.24;
      r.maxScale = 0.72 + Math.random() * 0.95;
      r.x = sx;
      r.y = sy + 0.032;
      r.z = sz;
      r.nx = tSample.normal.x;
      r.ny = tSample.normal.y;
      r.nz = tSample.normal.z;

      // Pair ~55% of rings with a tiny upward splash droplet
      if (Math.random() < 0.55) {
        const d = this.drops[this.dropCursor];
        this.dropCursor = (this.dropCursor + 1) % this.maxDrops;
        const dAng = Math.random() * Math.PI * 2;
        d.active = true;
        d.age = 0;
        d.maxAge = 0.2 + Math.random() * 0.16;
        d.x = sx;
        d.y = sy + 0.05;
        d.z = sz;
        d.vx = Math.cos(dAng) * (0.45 + Math.random() * 0.55);
        d.vy = 1.25 + Math.random() * 0.9;
        d.vz = Math.sin(dAng) * (0.45 + Math.random() * 0.55);
      }
    }

    // Update splash rings
    for (let i = 0; i < this.maxRings; i++) {
      const r = this.rings[i];
      if (!r.active) {
        this.tmpDummy.position.set(0, -999, 0);
        this.tmpDummy.scale.setScalar(0.0001);
        this.tmpDummy.updateMatrix();
        this.ringMesh.setMatrixAt(i, this.tmpDummy.matrix);
        continue;
      }
      r.age += dt;
      if (r.age >= r.maxAge) {
        r.active = false;
        this.tmpDummy.position.set(0, -999, 0);
        this.tmpDummy.scale.setScalar(0.0001);
        this.tmpDummy.updateMatrix();
        this.ringMesh.setMatrixAt(i, this.tmpDummy.matrix);
        continue;
      }
      const t = r.age / r.maxAge;
      const expand = (0.28 + t * 0.95) * r.maxScale;
      const fadeShrink = t > 0.72 ? clamp((1 - t) / 0.28, 0.05, 1) : 1;
      this.tmpNorm.set(r.nx, r.ny, r.nz).normalize();
      this.tmpQuat.setFromUnitVectors(this.tmpUp, this.tmpNorm);
      this.tmpDummy.position.set(r.x, r.y, r.z);
      this.tmpDummy.quaternion.copy(this.tmpQuat);
      this.tmpDummy.scale.set(expand, 1, expand * fadeShrink);
      this.tmpDummy.updateMatrix();
      this.ringMesh.setMatrixAt(i, this.tmpDummy.matrix);
    }
    this.ringMesh.instanceMatrix.needsUpdate = true;

    // Update bouncing impact droplets
    for (let i = 0; i < this.maxDrops; i++) {
      const d = this.drops[i];
      if (!d.active) {
        this.tmpDummy.position.set(0, -999, 0);
        this.tmpDummy.scale.setScalar(0.0001);
        this.tmpDummy.updateMatrix();
        this.dropMesh.setMatrixAt(i, this.tmpDummy.matrix);
        continue;
      }
      d.age += dt;
      if (d.age >= d.maxAge) {
        d.active = false;
        this.tmpDummy.position.set(0, -999, 0);
        this.tmpDummy.scale.setScalar(0.0001);
        this.tmpDummy.updateMatrix();
        this.dropMesh.setMatrixAt(i, this.tmpDummy.matrix);
        continue;
      }
      d.vy -= 9.8 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      const t = d.age / d.maxAge;
      const sc = Math.max(0.001, (1 - t * 0.65) * 0.95);
      this.tmpDummy.position.set(d.x, d.y, d.z);
      this.tmpDummy.rotation.set(0, cameraYaw, 0);
      this.tmpDummy.scale.setScalar(sc);
      this.tmpDummy.updateMatrix();
      this.dropMesh.setMatrixAt(i, this.tmpDummy.matrix);
    }
    this.dropMesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.scene.remove(this.ringMesh, this.dropMesh);
    this.ringGeo.dispose();
    this.ringMat.dispose();
    this.dropGeo.dispose();
    this.dropMat.dispose();
  }
}
