import * as THREE from 'three';
import { clamp, sampleDuneHeight, sampleDuneNormal } from '../lib/terrain.ts';
import type { VehicleState } from '../lib/vehiclePhysics.ts';
import { getActiveSandTheme, getHarmonizedDustColorHex } from './desertEnvironment.ts';

interface TrackSample {
  left: THREE.Vector3;
  center: THREE.Vector3;
  right: THREE.Vector3;
  /** V texture coordinate for continuous tread tiling */
  vCoord: number;
  /** 0..1 track imprint strength based on sinkage, bogging, and slip */
  intensity: number;
  /** True if disconnected from previous sample (e.g. airborne or reset) */
  breakHere: boolean;
}

/**
 * Generates a soft-feathered sand tire tread alpha mask texture:
 * - Feathered horizontal edges (u near 0 and 1 fade smoothly to 0 so decals never look like hard strips)
 * - Subtle off-road lug indentations tiled along V
 */
function createTireTrackAlphaMap(): THREE.CanvasTexture {
  const width = 64;
  const height = 128;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(width, height);

  for (let y = 0; y < height; y++) {
    const v = y / height;
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      // Distance from track center (0 at center, 1 at outer edge)
      const edgeDist = Math.abs(u * 2 - 1);

      // Soft feathered edge envelope: solid in middle, smooth dropoff on shoulders
      const edgeFade = clamp(1 - Math.pow(edgeDist, 2.6), 0, 1);

      // Two slightly deeper shoulder ruts + chevron lug pattern along V
      const shoulderGroove = 0.78 + 0.22 * Math.sin(edgeDist * Math.PI);
      const chevronPhase = (v * 6 + Math.abs(u - 0.5) * 1.4) * Math.PI * 2;
      const treadPattern = 0.76 + 0.24 * (0.5 + 0.5 * Math.sin(chevronPhase));

      // Subtle deterministic sand grain break-up
      const hash = Math.sin(x * 19.19 + y * 47.73) * 43758.5453;
      const grain = 0.9 + 0.1 * (hash - Math.floor(hash));

      const alphaVal = clamp(
        Math.round(edgeFade * shoulderGroove * treadPattern * grain * 255),
        0,
        255,
      );

      const idx = (y * width + x) * 4;
      img.data[idx] = alphaVal;
      img.data[idx + 1] = alphaVal;
      img.data[idx + 2] = alphaVal;
      img.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Renders 4 persistent ground-hugging sand tire track decals behind all 4 wheels.
 * Uses polygonOffset, depthWrite: false, warm dark sand color (#5a4632), soft alpha fade,
 * 3-vertex cross-sections conforming closely to dune curvature, and width tied to tirePressure & bogging.
 */
export class TireTrackSystem {
  private readonly maxPoints = 240;
  private readonly samples: TrackSample[][] = [[], [], [], []];
  private readonly meshes: THREE.Mesh[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly lastPos: (THREE.Vector3 | null)[] = [null, null, null, null];
  private readonly distanceAccum: number[] = [0, 0, 0, 0];
  private readonly material: THREE.MeshLambertMaterial;
  private readonly alphaMap: THREE.CanvasTexture;
  private readonly baseColor = new THREE.Color('#5a4632');
  private readonly deepColor = new THREE.Color('#3f3021');
  private readonly tmpColor = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.alphaMap = createTireTrackAlphaMap();

    // Lit lambert decal material so tracks shade naturally with sun/shadows (no glowing/white artifact)
    this.material = new THREE.MeshLambertMaterial({
      color: '#ffffff',
      alphaMap: this.alphaMap,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    for (let w = 0; w < 4; w++) {
      const geo = new THREE.BufferGeometry();
      const maxVerts = this.maxPoints * 3;
      const positions = new Float32Array(maxVerts * 3);
      const normals = new Float32Array(maxVerts * 3);
      const uvs = new Float32Array(maxVerts * 2);
      // 4-component RGBA vertex colors for smooth per-vertex alpha fade along tail & breaks
      const colors = new Float32Array(maxVerts * 4);

      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 4));
      geo.setDrawRange(0, 0);

      const mesh = new THREE.Mesh(geo, this.material);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      mesh.renderOrder = 2;
      scene.add(mesh);

      this.geometries.push(geo);
      this.meshes.push(mesh);
    }
  }

  public clear(): void {
    for (let w = 0; w < 4; w++) {
      this.samples[w].length = 0;
      this.lastPos[w] = null;
      this.distanceAccum[w] = 0;
      this.geometries[w].setDrawRange(0, 0);
    }
  }

  public update(state: VehicleState): void {
    const sinH = Math.sin(state.heading);
    const cosH = Math.cos(state.heading);
    const fwdX = -sinH;
    const fwdZ = -cosH;
    const rightX = cosH;
    const rightZ = -sinH;

    // Track width widens when tires are aired down (larger sand contact patch)
    // and widens further as bogging / manual digging churns out a broader rut trench
    const psiNorm = clamp((state.tirePressure - 10) / 30, 0, 1);
    const baseHalfWidth =
      0.175 + (1 - psiNorm) * 0.085 + state.bogging * 0.095 + (state.digging ? 0.045 : 0);

    for (let w = 0; w < 4; w++) {
      const contact = state.wheelContacts[w];
      if (!contact.grounded) {
        this.lastPos[w] = null;
        continue;
      }

      const groundY = sampleDuneHeight(contact.x, contact.z);
      const cur = new THREE.Vector3(contact.x, groundY, contact.z);
      const prev = this.lastPos[w];

      // When manually digging in place (W+S), stamp/deepen a dark sand rut directly under the spinning wheel
      if (state.digging) {
        const list = this.samples[w];
        const digHalfW = baseHalfWidth + state.wheelSinks[w] * 0.22;
        const digIntensity = clamp(0.74 + state.bogging * 0.26, 0.74, 1.0);
        const lift = 0.01;

        const makeSampleAt = (cx: number, cz: number, vCoord: number, breakHere: boolean): TrackSample => {
          const lx = cx - rightX * digHalfW;
          const lz = cz - rightZ * digHalfW;
          const rx = cx + rightX * digHalfW;
          const rz = cz + rightZ * digHalfW;
          return {
            left: new THREE.Vector3(lx, sampleDuneHeight(lx, lz) + lift, lz),
            center: new THREE.Vector3(cx, sampleDuneHeight(cx, cz) + lift, cz),
            right: new THREE.Vector3(rx, sampleDuneHeight(rx, rz) + lift, rz),
            vCoord,
            intensity: digIntensity,
            breakHere,
          };
        };

        // Ensure a visible churned rut strip sits directly under the stationary spinning tire
        const needsNewPatch =
          list.length < 2 || list[list.length - 1].center.distanceToSquared(cur) > 0.25;
        if (needsNewPatch) {
          const backX = cur.x - fwdX * 0.42;
          const backZ = cur.z - fwdZ * 0.42;
          const frontX = cur.x + fwdX * 0.34;
          const frontZ = cur.z + fwdZ * 0.34;
          list.push(makeSampleAt(backX, backZ, this.distanceAccum[w] * 0.85, prev === null));
          list.push(makeSampleAt(frontX, frontZ, (this.distanceAccum[w] + 0.76) * 0.85, false));
          while (list.length > this.maxPoints) list.shift();
          this.lastPos[w] = cur;
        } else {
          // Deepen & widen the active trench under the wheel as bogging climbs
          const n = list.length;
          const sA = list[n - 2];
          const sB = list[n - 1];
          sA.intensity = Math.max(sA.intensity, digIntensity);
          sB.intensity = Math.max(sB.intensity, digIntensity);
          const midA = sA.center;
          const midB = sB.center;
          list[n - 2] = makeSampleAt(midA.x, midA.z, sA.vCoord, sA.breakHere);
          list[n - 1] = makeSampleAt(midB.x, midB.z, sB.vCoord, sB.breakHere);
        }
        this.rebuildDecalGeometry(w);
        continue;
      }

      const minStep = 0.24; // Tight ground-hugging spacing across dune crests
      if (prev && prev.distanceToSquared(cur) < minStep * minStep) {
        continue;
      }

      const dist = prev ? prev.distanceTo(cur) : 0;
      const breakHere = prev === null || dist > 2.5;
      if (breakHere) {
        this.distanceAccum[w] = 0;
      } else {
        this.distanceAccum[w] += dist;
      }

      // Right-hand perpendicular axis across tire width: forward x up = (-dz, dx)
      let px = rightX;
      let pz = rightZ;
      if (prev && !breakHere && dist > 0.04) {
        const dx = cur.x - prev.x;
        const dz = cur.z - prev.z;
        px = -dz / dist;
        pz = dx / dist;
      }

      // Per-wheel width also responds slightly to individual wheel slip/sink
      const halfWidth = baseHalfWidth + state.wheelSinks[w] * 0.18;

      const lx = cur.x - px * halfWidth;
      const lz = cur.z - pz * halfWidth;
      const rx = cur.x + px * halfWidth;
      const rz = cur.z + pz * halfWidth;

      // Tiny normal offset so decals hug the sand surface while polygonOffset resolves z-fighting
      const lift = 0.01;
      const left = new THREE.Vector3(lx, sampleDuneHeight(lx, lz) + lift, lz);
      const center = new THREE.Vector3(cur.x, groundY + lift, cur.z);
      const right = new THREE.Vector3(rx, sampleDuneHeight(rx, rz) + lift, rz);

      const intensity = clamp(
        0.52 + state.wheelSinks[w] * 1.45 + state.bogging * 0.35 + state.wheelSlip[w] * 0.18,
        0.42,
        1.0,
      );

      const list = this.samples[w];
      list.push({
        left,
        center,
        right,
        vCoord: this.distanceAccum[w] * 0.85,
        intensity,
        breakHere,
      });

      if (list.length > this.maxPoints) {
        list.shift();
      }
      this.lastPos[w] = cur;

      this.rebuildDecalGeometry(w);
    }
  }

  private rebuildDecalGeometry(wheelIdx: number): void {
    const list = this.samples[wheelIdx];
    const geo = this.geometries[wheelIdx];
    if (list.length < 2) {
      geo.setDrawRange(0, 0);
      return;
    }

    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    const normAttr = geo.attributes.normal as THREE.BufferAttribute;
    const uvAttr = geo.attributes.uv as THREE.BufferAttribute;
    const colAttr = geo.attributes.color as THREE.BufferAttribute;

    const posArr = posAttr.array as Float32Array;
    const normArr = normAttr.array as Float32Array;
    const uvArr = uvAttr.array as Float32Array;
    const colArr = colAttr.array as Float32Array;

    const indices: number[] = [];
    const lastIdx = list.length - 1;

    for (let i = 0; i < list.length; i++) {
      const smp = list[i];
      const n = sampleDuneNormal(smp.center.x, smp.center.z);

      // Smooth fade at oldest tail, plus soft fade at start/end of disconnected airborne breaks
      const ageT = i / lastIdx; // 0 = oldest, 1 = newest
      const tailFade = Math.min(1, ageT * 3.8);
      const isSegStart = i === 0 || smp.breakHere;
      const isSegEnd = i === lastIdx || list[i + 1].breakHere;
      const endFade = isSegStart || isSegEnd ? 0.12 : 1.0;

      // Soft warm dark sand imprint alpha (0..0.78 max)
      const alpha = clamp(tailFade * endFade * (0.42 + 0.36 * smp.intensity), 0, 0.78);

      // Warm dark sand (#5a4632) deepening slightly in bogged/deep ruts
      this.tmpColor.copy(this.baseColor).lerp(this.deepColor, clamp((smp.intensity - 0.5) * 1.4, 0, 0.75));

      const baseV = i * 3;
      const pts = [smp.left, smp.center, smp.right];
      const uVals = [0.0, 0.5, 1.0];

      for (let k = 0; k < 3; k++) {
        const vi = baseV + k;
        const p = pts[k];

        posArr[vi * 3] = p.x;
        posArr[vi * 3 + 1] = p.y;
        posArr[vi * 3 + 2] = p.z;

        normArr[vi * 3] = n.x;
        normArr[vi * 3 + 1] = n.y;
        normArr[vi * 3 + 2] = n.z;

        uvArr[vi * 2] = uVals[k];
        uvArr[vi * 2 + 1] = smp.vCoord;

        colArr[vi * 4] = this.tmpColor.r;
        colArr[vi * 4 + 1] = this.tmpColor.g;
        colArr[vi * 4 + 2] = this.tmpColor.b;
        colArr[vi * 4 + 3] = alpha;
      }

      if (i > 0 && !smp.breakHere) {
        const pL = (i - 1) * 3;
        const pC = pL + 1;
        const pR = pL + 2;
        const cL = baseV;
        const cC = baseV + 1;
        const cR = baseV + 2;

        // Upward-facing winding (CCW from +Y) across left-to-center and center-to-right strips
        indices.push(pL, pC, cL, pC, cC, cL);
        indices.push(pC, pR, cC, pR, cR, cC);
      }
    }

    geo.setIndex(indices);
    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    geo.setDrawRange(0, indices.length);
  }

  public dispose(): void {
    this.material.dispose();
    this.alphaMap.dispose();
    for (const g of this.geometries) g.dispose();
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

function createDustSpriteTexture(): THREE.CanvasTexture {
  const theme = getActiveSandTheme();
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, theme.dustSpriteInnerRgba);
  grad.addColorStop(0.5, theme.dustSpriteMidRgba);
  grad.addColorStop(1, theme.dustSpriteOuterRgba);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Pooled GPU Points particle emitter for subtle low-lying desert dust plumes (never obscures car or dunes).
 */
export class SandDustSystem {
  private readonly maxParticles = 160;
  private readonly particles: DustParticle[] = [];
  private cursor = 0;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.PointsMaterial;
  private readonly texture: THREE.CanvasTexture;
  private readonly points: THREE.Points;
  private readonly dustColor = new THREE.Color(getHarmonizedDustColorHex());
  private spawnAccum = 0;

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

    this.texture = createDustSpriteTexture();
    this.material = new THREE.PointsMaterial({
      size: 1.05,
      map: this.texture,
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
  }

  public clear(): void {
    const posAttr = this.geometry.attributes.position as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    for (let i = 0; i < this.maxParticles; i++) {
      this.particles[i].active = false;
      posArr[i * 3 + 1] = -999;
    }
    posAttr.needsUpdate = true;
  }

  public update(dt: number, state: VehicleState): void {
    const sinH = Math.sin(state.heading);
    const cosH = Math.cos(state.heading);
    const backX = sinH;
    const backZ = cosH;

    const emitRate = state.digging ? 42 : 24;
    this.spawnAccum += dt * emitRate;
    const emitBudget = Math.floor(this.spawnAccum);
    this.spawnAccum -= emitBudget;

    if (emitBudget > 0) {
      for (let w = 0; w < 4; w++) {
        const contact = state.wheelContacts[w];
        if (!contact.grounded) continue;

        const slip = state.wheelSlip[w];
        const speedDrive = clamp(state.speedKmh / 75, 0, 1) * 0.25;
        const intensity = state.digging
          ? clamp(0.68 + state.bogging * 0.32, 0.65, 1.0)
          : clamp(slip * 0.72 + state.bogging * 0.55 + speedDrive, 0, 0.9);

        if (intensity < 0.16) continue;

        if (Math.random() > intensity * (state.digging ? 0.85 : 0.65)) continue;
        const p = this.particles[this.cursor];
        this.cursor = (this.cursor + 1) % this.maxParticles;

        const spread = 0.22;
        p.active = true;
        p.age = 0;
        p.maxAge = state.digging
          ? 0.42 + Math.random() * 0.28
          : 0.38 + Math.random() * 0.35 + intensity * 0.2;
        p.x = contact.x + (Math.random() - 0.5) * spread;
        p.y = contact.y + 0.08 + Math.random() * 0.1;
        p.z = contact.z + (Math.random() - 0.5) * spread;

        const kickBack = state.digging
          ? 3.2 + state.bogging * 2.2
          : (1.2 + slip * 3.4 + state.bogging * 2.5) * Math.sign(state.wheelAngularVel[w] || 1);
        p.vx = state.velocity.x * 0.28 + backX * kickBack + (Math.random() - 0.5) * 1.1;
        p.vy = state.digging
          ? 0.85 + Math.random() * 0.7
          : 0.55 + intensity * 1.25 + Math.random() * 0.55;
        p.vz = state.velocity.z * 0.28 + backZ * kickBack + (Math.random() - 0.5) * 1.1;
      }
    }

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

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        posArr[i * 3 + 1] = -999;
        continue;
      }

      p.vx *= Math.exp(-2.1 * dt);
      p.vz *= Math.exp(-2.1 * dt);
      p.vy += (-3.3 + 0.75 * (p.age / p.maxAge)) * dt;
      p.vx += 0.55 * dt;

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const lifeT = p.age / p.maxAge;
      const fade = (1 - lifeT) * (1 - lifeT);

      posArr[i * 3] = p.x;
      posArr[i * 3 + 1] = p.y;
      posArr[i * 3 + 2] = p.z;

      colArr[i * 3] = this.dustColor.r * fade;
      colArr[i * 3 + 1] = this.dustColor.g * fade;
      colArr[i * 3 + 2] = this.dustColor.b * fade;
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
