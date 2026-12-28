import * as THREE from 'three';
import { clamp, sampleDuneHeight, sampleDuneNormal, sampleTerrain } from '../lib/terrain.ts';
import type { VehicleState } from '../lib/vehiclePhysics.ts';
import {
  getActiveSandTheme,
  getHarmonizedDustColorHex,
  sampleTerrainSurfaceTint,
} from './desertEnvironment.ts';

interface TrackSample {
  outerLeft: THREE.Vector3;
  bermLeft: THREE.Vector3;
  center: THREE.Vector3;
  bermRight: THREE.Vector3;
  outerRight: THREE.Vector3;
  perpX: number;
  perpZ: number;
  /** V texture coordinate for continuous tread tiling */
  vCoord: number;
  /** 0..1 track imprint strength based on sinkage, PSI air-down, diffLock, bogging, and slip */
  intensity: number;
  /** True if disconnected from previous sample (e.g. airborne, concrete pad, or reset) */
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
 * Renders 4 persistent volumetric 3D sand rut & raised-berm meshes behind all 4 wheels.
 * Uses a 5-vertex cross-section (outer feathered edge -> sunlit raised sand berm -> compressed
 * tire groove -> raised right berm -> outer edge) tinted directly from local sand/grass terrain
 * with zero ruts on the solid concrete workshop pad.
 */
export class TireTrackSystem {
  private readonly maxPoints = 240;
  private readonly samples: TrackSample[][] = [[], [], [], []];
  private readonly meshes: THREE.Mesh[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly lastPos: (THREE.Vector3 | null)[] = [null, null, null, null];
  private readonly distanceAccum: number[] = [0, 0, 0, 0];
  private readonly material: THREE.MeshStandardMaterial;
  private readonly alphaMap: THREE.CanvasTexture;
  private readonly tmpColor = new THREE.Color();
  private readonly tmpBermColor = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.alphaMap = createTireTrackAlphaMap();

    // Matte PBR sand/earth rut material matching terrain roughness (zero dark asphalt/tar look)
    this.material = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      alphaMap: this.alphaMap,
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.34,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    for (let w = 0; w < 4; w++) {
      const geo = new THREE.BufferGeometry();
      const maxVerts = this.maxPoints * 5;
      const positions = new Float32Array(maxVerts * 3);
      const normals = new Float32Array(maxVerts * 3);
      const uvs = new Float32Array(maxVerts * 2);
      // 4-component RGBA vertex colors for smooth per-vertex alpha fade along tail, berms & breaks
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

      // Skip stamping sand ruts on the solid concrete workshop pad (zero sand deformation on concrete)
      const terrainSample = sampleTerrain(contact.x, contact.z);
      if (terrainSample.softness <= 0.05) {
        this.lastPos[w] = null;
        continue;
      }

      const groundY = sampleDuneHeight(contact.x, contact.z);
      const cur = new THREE.Vector3(contact.x, groundY, contact.z);
      const prev = this.lastPos[w];

      const buildCrossSection = (
        cx: number,
        cz: number,
        px: number,
        pz: number,
        halfW: number,
        vCoord: number,
        intensity: number,
        breakHere: boolean,
      ): TrackSample => {
        // Raised sand berms pushed outward along both shoulders of the tire groove
        const bermLift = clamp(0.018 + intensity * 0.044 + state.wheelSinks[w] * 0.12, 0.016, 0.068);
        const olx = cx - px * (halfW * 1.38);
        const olz = cz - pz * (halfW * 1.38);
        const blx = cx - px * (halfW * 0.92);
        const blz = cz - pz * (halfW * 0.92);
        const brx = cx + px * (halfW * 0.92);
        const brz = cz + pz * (halfW * 0.92);
        const orx = cx + px * (halfW * 1.38);
        const orz = cz + pz * (halfW * 1.38);
        return {
          outerLeft: new THREE.Vector3(olx, sampleDuneHeight(olx, olz) + 0.008, olz),
          bermLeft: new THREE.Vector3(blx, sampleDuneHeight(blx, blz) + bermLift, blz),
          center: new THREE.Vector3(cx, sampleDuneHeight(cx, cz) + 0.008, cz),
          bermRight: new THREE.Vector3(brx, sampleDuneHeight(brx, brz) + bermLift, brz),
          outerRight: new THREE.Vector3(orx, sampleDuneHeight(orx, orz) + 0.008, orz),
          perpX: px,
          perpZ: pz,
          vCoord,
          intensity,
          breakHere,
        };
      };

      // When manually digging in place (W+S), carve & build up raised sand berms directly under spinning tire
      if (state.digging) {
        const list = this.samples[w];
        const digHalfW = baseHalfWidth + state.wheelSinks[w] * 0.24;
        const digIntensity = clamp(0.74 + state.bogging * 0.26, 0.74, 1.0);

        const needsNewPatch =
          list.length < 2 || list[list.length - 1].center.distanceToSquared(cur) > 0.25;
        if (needsNewPatch) {
          const backX = cur.x - fwdX * 0.44;
          const backZ = cur.z - fwdZ * 0.44;
          const frontX = cur.x + fwdX * 0.36;
          const frontZ = cur.z + fwdZ * 0.36;
          list.push(
            buildCrossSection(backX, backZ, rightX, rightZ, digHalfW, this.distanceAccum[w] * 0.85, digIntensity, prev === null),
          );
          list.push(
            buildCrossSection(frontX, frontZ, rightX, rightZ, digHalfW, (this.distanceAccum[w] + 0.8) * 0.85, digIntensity, false),
          );
          while (list.length > this.maxPoints) list.shift();
          this.lastPos[w] = cur;
        } else {
          const n = list.length;
          const sA = list[n - 2];
          const sB = list[n - 1];
          const nextIntA = Math.max(sA.intensity, digIntensity);
          const nextIntB = Math.max(sB.intensity, digIntensity);
          list[n - 2] = buildCrossSection(sA.center.x, sA.center.z, rightX, rightZ, digHalfW, sA.vCoord, nextIntA, sA.breakHere);
          list[n - 1] = buildCrossSection(sB.center.x, sB.center.z, rightX, rightZ, digHalfW, sB.vCoord, nextIntB, sB.breakHere);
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

      // Per-wheel width & rut depth scale with soft sand, tire air-down (تنسيم), diffLock & wheel sinkage
      const halfWidth = baseHalfWidth + state.wheelSinks[w] * 0.2;
      const airDownDepth = (1 - psiNorm) * 0.22;
      const diffLockDepth = state.diffLock ? 0.14 : 0;
      const intensity = clamp(
        (0.24 +
          airDownDepth +
          diffLockDepth +
          state.wheelSinks[w] * 1.18 +
          state.bogging * 0.36 +
          state.wheelSlip[w] * 0.14) *
          clamp(terrainSample.softness * 1.15, 0.45, 1.1),
        0.22,
        1.0,
      );

      const list = this.samples[w];
      list.push(
        buildCrossSection(
          cur.x,
          cur.z,
          px,
          pz,
          halfWidth,
          this.distanceAccum[w] * 0.85,
          intensity,
          breakHere,
        ),
      );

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

      // Subtle natural sand/earth rut alpha (soft on firm sand, mildly deeper when aired down / bogged / diff-locked)
      const alpha = clamp(tailFade * endFade * (0.24 + 0.32 * smp.intensity), 0, 0.56);

      // Sample exact local terrain sand/grass tint:
      // - Compressed center groove darkens subtly (0.86..0.66)
      // - Raised pushed-aside sand berms stay sunlit (1.03x local sand tint!)
      sampleTerrainSurfaceTint(smp.center.x, smp.center.z, smp.center.y, n.y, this.tmpColor);
      this.tmpBermColor.copy(this.tmpColor).multiplyScalar(1.03);
      const rutShade = clamp(0.86 - smp.intensity * 0.18, 0.66, 0.86);
      this.tmpColor.multiplyScalar(rutShade);

      // Sculpted rut-wall normals catch directional golden-hour light on the raised sand berms
      const tilt = 0.38;
      const nBLx = n.x - smp.perpX * tilt;
      const nBLy = n.y;
      const nBLz = n.z - smp.perpZ * tilt;
      const invBL = 1 / (Math.hypot(nBLx, nBLy, nBLz) || 1);

      const nBRx = n.x + smp.perpX * tilt;
      const nBRy = n.y;
      const nBRz = n.z + smp.perpZ * tilt;
      const invBR = 1 / (Math.hypot(nBRx, nBRy, nBRz) || 1);

      const baseV = i * 5;
      const pts = [smp.outerLeft, smp.bermLeft, smp.center, smp.bermRight, smp.outerRight];
      const uVals = [0.02, 0.22, 0.5, 0.78, 0.98];
      const alphaScales = [0.0, 0.72, 1.0, 0.72, 0.0];
      const normTriplets: Array<[number, number, number]> = [
        [n.x, n.y, n.z],
        [nBLx * invBL, nBLy * invBL, nBLz * invBL],
        [n.x, n.y, n.z],
        [nBRx * invBR, nBRy * invBR, nBRz * invBR],
        [n.x, n.y, n.z],
      ];

      for (let k = 0; k < 5; k++) {
        const vi = baseV + k;
        const p = pts[k];
        const col = k === 2 ? this.tmpColor : this.tmpBermColor;

        posArr[vi * 3] = p.x;
        posArr[vi * 3 + 1] = p.y;
        posArr[vi * 3 + 2] = p.z;

        normArr[vi * 3] = normTriplets[k][0];
        normArr[vi * 3 + 1] = normTriplets[k][1];
        normArr[vi * 3 + 2] = normTriplets[k][2];

        uvArr[vi * 2] = uVals[k];
        uvArr[vi * 2 + 1] = smp.vCoord;

        colArr[vi * 4] = col.r;
        colArr[vi * 4 + 1] = col.g;
        colArr[vi * 4 + 2] = col.b;
        colArr[vi * 4 + 3] = alpha * alphaScales[k];
      }

      if (i > 0 && !smp.breakHere) {
        const prevBase = (i - 1) * 5;
        for (let s = 0; s < 4; s++) {
          const p0 = prevBase + s;
          const p1 = prevBase + s + 1;
          const c0 = baseV + s;
          const c1 = baseV + s + 1;
          indices.push(p0, p1, c0, p1, c1, c0);
        }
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
  age: number;
  maxAge: number;
  active: boolean;
}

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
  private readonly texture: THREE.CanvasTexture;
  private readonly points: THREE.Points;
  private readonly dustColor = new THREE.Color(getHarmonizedDustColorHex());
  private spawnAccum = 0;

  // InstancedMesh sand chunk spray pool (capped at 200 instances for smooth 60 FPS)
  private readonly maxChunks = 200;
  private readonly chunks: SandChunkParticle[] = [];
  private chunkCursor = 0;
  private chunkSpawnAccum = 0;
  private readonly chunkGeo: THREE.DodecahedronGeometry;
  private readonly chunkMat: THREE.MeshLambertMaterial;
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

    // Initialize InstancedMesh desert sand chunk pool with per-instance terrain-matched grain colors
    this.chunkGeo = new THREE.DodecahedronGeometry(0.052, 0);
    this.chunkMat = new THREE.MeshLambertMaterial({
      color: '#ffffff',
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

  public update(dt: number, state: VehicleState): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.08) : 1 / 60;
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
    // Stronger roost spray when diffLock is engaged in soft/deep sand
    const diffLockSandBoost = state.diffLock ? 1.0 + clamp(state.bogging * 0.85, 0.2, 0.75) : 1.0;

    // 1. Spawn soft fading dust puffs (heavier behind rear tires & during digging/drifting)
    const emitRate = (state.digging ? 42 : 24 + driftFactor * 16) * (state.diffLock ? 1.15 : 1.0);
    this.spawnAccum += safeDt * emitRate;
    const emitBudget = Math.floor(this.spawnAccum);
    this.spawnAccum -= emitBudget;

    if (emitBudget > 0) {
      for (let w = 0; w < 4; w++) {
        const contact = state.wheelContacts[w];
        if (!contact.grounded) continue;
        const isRear = w >= 2;

        const slip = state.wheelSlip[w];
        const speedDrive = clamp(state.speedKmh / 70, 0, 1) * (isRear ? 0.34 : 0.2);
        const intensity = state.digging
          ? clamp(0.68 + state.bogging * 0.32, 0.65, 1.0)
          : clamp(
              (slip * 0.72 + state.bogging * 0.55 + driftFactor * 0.45 + speedDrive) *
                diffLockSandBoost,
              0,
              0.96,
            );

        if (intensity < 0.16) continue;
        if (Math.random() > intensity * (state.digging ? 0.85 : isRear ? 0.72 : 0.5)) continue;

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
          : (1.2 + slip * 3.4 + state.bogging * 2.5) *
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

    // 2. Spawn dynamic InstancedMesh sand chunks at each grounded wheel
    const chunkBaseRate = (state.digging ? 95 : 44 + driftFactor * 38 + state.bogging * 42) * diffLockSandBoost;
    this.chunkSpawnAccum += safeDt * chunkBaseRate;
    const chunkBudget = Math.min(12, Math.floor(this.chunkSpawnAccum));
    this.chunkSpawnAccum -= Math.floor(this.chunkSpawnAccum);

    let chunkColorsDirty = false;
    if (chunkBudget > 0) {
      for (let b = 0; b < chunkBudget; b++) {
        const w = (this.chunkCursor + b) & 3;
        const contact = state.wheelContacts[w];
        if (!contact.grounded) continue;
        // Zero sand chunk spray on the concrete workshop pad
        const tSample = sampleTerrain(contact.x, contact.z);
        if (tSample.softness <= 0.05) continue;

        const spinAbs = Math.abs(state.wheelAngularVel[w]);
        const spinNorm = clamp(spinAbs / 24, 0, 1);
        const slip = state.wheelSlip[w];
        const sprayEnergy = state.digging
          ? clamp(0.75 + state.bogging * 0.25, 0.7, 1.0)
          : clamp(
              (spinNorm * 0.45 + slip * 0.75 + driftFactor * 0.65 + state.bogging * 0.6) *
                diffLockSandBoost,
              0,
              1.15,
            );

        if (sprayEnergy < 0.14) continue;
        if (Math.random() > Math.min(0.95, sprayEnergy * 0.85)) continue;

        const ci = this.chunkCursor;
        const c = this.chunks[ci];
        this.chunkCursor = (this.chunkCursor + 1) % this.maxChunks;

        const sideSpread = 0.24 + driftFactor * 0.22;
        const spinDir = state.digging ? 1 : Math.sign(state.wheelAngularVel[w] || 1);
        const kickSpeed =
          (2.2 + spinNorm * 3.8 + slip * 3.6 + state.bogging * 2.8) *
          diffLockSandBoost *
          (0.75 + Math.random() * 0.55);

        c.active = true;
        c.age = 0;
        c.maxAge = 0.48 + Math.random() * 0.42 + sprayEnergy * 0.15;
        c.x = contact.x + (Math.random() - 0.5) * sideSpread;
        c.y = contact.y + 0.06 + Math.random() * 0.08;
        c.z = contact.z + (Math.random() - 0.5) * sideSpread;

        // Live tire bow-wave plowing: when sinking/bogged/digging, occasionally roll sand clods outward off the tire shoulder
        const isBowWave =
          (state.wheelSinks[w] > 0.055 || state.bogging > 0.28 || state.digging) && Math.random() < 0.34;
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
          : 1.35 + sprayEnergy * 2.35 + Math.random() * 1.15;

        c.rx = Math.random() * Math.PI * 2;
        c.ry = Math.random() * Math.PI * 2;
        c.vrx = (Math.random() - 0.5) * 14;
        c.vry = (Math.random() - 0.5) * 14;
        c.baseScale = (0.55 + Math.random() * 0.85) * (0.85 + state.bogging * 0.45);

        // Match flying sand clods to exact local sand/grass terrain tone with natural grain variation
        sampleTerrainSurfaceTint(c.x, c.z, c.y, tSample.normal.y, this.tmpChunkColor);
        this.tmpChunkColor.multiplyScalar(0.8 + Math.random() * 0.26);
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

      colArr[i * 3] = this.dustColor.r * fade;
      colArr[i * 3 + 1] = this.dustColor.g * fade;
      colArr[i * 3 + 2] = this.dustColor.b * fade;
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

      // Gravity + subtle aerodynamic drag
      c.vx *= Math.exp(-0.9 * safeDt);
      c.vz *= Math.exp(-0.9 * safeDt);
      c.vy -= 12.6 * safeDt;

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
          c.vy = -c.vy * 0.22;
          c.vx *= 0.45;
          c.vz *= 0.45;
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
      this.tmpDummy.scale.set(sc * 1.15, sc * 0.85, sc);
      this.tmpDummy.updateMatrix();
      this.chunkMesh.setMatrixAt(i, this.tmpDummy.matrix);
    }
    this.chunkMesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
    this.chunkGeo.dispose();
    this.chunkMat.dispose();
  }
}
