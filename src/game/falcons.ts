import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadCachedGltf, type CachedGltfAsset } from '../lib/glbCache.ts';
import { clamp, sampleDuneHeight, WORLD_RADIUS } from '../lib/terrain.ts';
import type { WeatherSnapshot } from '../scene/weatherSystem.ts';

const LOCAL_FALCON_CANDIDATES: readonly string[] = ['/models/falcon.glb', '/models/falcon.gltf'];
const FALCON_COUNT = 5;
const TARGET_GLB_WINGSPAN_M = 1.95;

type FalconFlightMode = 'soaring' | 'swooping';

interface ProceduralFalconRig {
  root: THREE.Group;
  bodyTilt: THREE.Group;
  headPivot: THREE.Group;
  tailPivot: THREE.Group;
  leftInnerWing: THREE.Group;
  leftOuterWing: THREE.Group;
  rightInnerWing: THREE.Group;
  rightOuterWing: THREE.Group;
  meshes: THREE.Mesh[];
}

interface DesertFalcon {
  id: number;
  root: THREE.Group;
  procedural: ProceduralFalconRig | null;
  glbWrap: THREE.Group | null;
  glbMeshes: THREE.Mesh[];
  mixer: THREE.AnimationMixer | null;
  // Thermal orbit & flight kinematics
  centerX: number;
  centerZ: number;
  driftDirX: number;
  driftDirZ: number;
  orbitRadius: number;
  orbitAngle: number;
  orbitSign: 1 | -1;
  baseAltitudeAboveGround: number;
  speedMs: number;
  heading: number;
  pitch: number;
  bankRoll: number;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  // Flapping vs gliding & swoop state machine
  mode: FalconFlightMode;
  modeTimer: number;
  swoopDuration: number;
  swoopDepthM: number;
  wingPhase: number;
  flapBlend: number;
  flapStateTimer: number;
  isFlapping: boolean;
  shadowEnabled: boolean;
}

let probedFalconUrl: string | null | undefined;

async function probeLocalFalconAsset(): Promise<CachedGltfAsset | null> {
  if (typeof fetch !== 'function') return null;

  if (probedFalconUrl !== undefined) {
    return probedFalconUrl ? loadCachedGltf(probedFalconUrl) : null;
  }

  for (const url of LOCAL_FALCON_CANDIDATES) {
    try {
      const res = await fetch(url, { method: 'HEAD' });
      const ct = res.headers.get('content-type') ?? '';
      if (res.ok && !ct.includes('text/html')) {
        const asset = await loadCachedGltf(url);
        if (asset) {
          probedFalconUrl = url;
          return asset;
        }
      }
    } catch {
      // Local model absent — cleanly use articulated procedural falcon rig
    }
  }
  probedFalconUrl = null;
  return null;
}

interface SharedFalconAssets {
  bodyMat: THREE.MeshStandardMaterial;
  chestMat: THREE.MeshStandardMaterial;
  wingCovertMat: THREE.MeshStandardMaterial;
  wingTipMat: THREE.MeshStandardMaterial;
  tailBandMat: THREE.MeshStandardMaterial;
  beakMat: THREE.MeshStandardMaterial;
  cereMat: THREE.MeshStandardMaterial;
  eyeMat: THREE.MeshStandardMaterial;
  torsoGeo: THREE.BufferGeometry;
  chestGeo: THREE.BufferGeometry;
  headGeo: THREE.BufferGeometry;
  malarGeo: THREE.BufferGeometry;
  beakGeo: THREE.BufferGeometry;
  cereGeo: THREE.BufferGeometry;
  eyeGeo: THREE.BufferGeometry;
  innerWingGeo: THREE.BufferGeometry;
  outerWingGeo: THREE.BufferGeometry;
  pinionGeo: THREE.BufferGeometry;
  tailFeatherGeo: THREE.BufferGeometry;
  tailBandGeo: THREE.BufferGeometry;
  talonGeo: THREE.BufferGeometry;
  dispose(): void;
}

function createSharedFalconAssets(): SharedFalconAssets {
  // Authentic Arabian Saker / Peregrine falcon desert palette
  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#6b4b30',
    roughness: 0.78,
    metalness: 0.04,
  });
  const chestMat = new THREE.MeshStandardMaterial({
    color: '#d8c5a8',
    roughness: 0.84,
    metalness: 0.02,
  });
  const wingCovertMat = new THREE.MeshStandardMaterial({
    color: '#5b3f28',
    roughness: 0.76,
    metalness: 0.05,
  });
  const wingTipMat = new THREE.MeshStandardMaterial({
    color: '#2b2420',
    roughness: 0.72,
    metalness: 0.06,
  });
  const tailBandMat = new THREE.MeshStandardMaterial({
    color: '#322923',
    roughness: 0.76,
    metalness: 0.04,
  });
  const beakMat = new THREE.MeshStandardMaterial({
    color: '#262220',
    roughness: 0.42,
    metalness: 0.16,
  });
  const cereMat = new THREE.MeshStandardMaterial({
    color: '#dfb243',
    roughness: 0.55,
    metalness: 0.08,
  });
  const eyeMat = new THREE.MeshStandardMaterial({
    color: '#14110f',
    roughness: 0.18,
    metalness: 0.12,
  });

  // Sculpted streamlined fuselage oriented along -Z forward (+Y up, +X right)
  const torsoGeo = new THREE.ConeGeometry(0.14, 0.74, 8);
  torsoGeo.rotateX(-Math.PI / 2);
  torsoGeo.scale(1.0, 0.82, 1.0);

  const chestGeo = new THREE.SphereGeometry(0.135, 10, 8);
  chestGeo.scale(0.95, 0.82, 1.65);

  const headGeo = new THREE.SphereGeometry(0.088, 9, 8);
  headGeo.scale(0.9, 0.88, 1.15);

  const malarGeo = new THREE.BoxGeometry(0.022, 0.042, 0.046);

  const beakGeo = new THREE.ConeGeometry(0.028, 0.09, 6);
  beakGeo.rotateX(-Math.PI / 2 - 0.28);

  const cereGeo = new THREE.SphereGeometry(0.026, 6, 6);
  const eyeGeo = new THREE.SphereGeometry(0.014, 6, 6);

  // Swept inner wing (origin at shoulder joint, extending along +X; mirrored for left wing)
  const innerWingGeo = new THREE.BoxGeometry(0.46, 0.032, 0.3);
  innerWingGeo.translate(0.23, 0, 0.03);

  // Tapered swept outer wing (origin at wrist joint, extending along +X and swept back +Z)
  const outerWingGeo = new THREE.ConeGeometry(0.13, 0.54, 4);
  outerWingGeo.rotateZ(-Math.PI / 2);
  outerWingGeo.scale(1.0, 0.17, 1.0);
  outerWingGeo.translate(0.26, 0, 0.07);

  // Splayed primary pinion tip feathers
  const pinionGeo = new THREE.BoxGeometry(0.2, 0.012, 0.032);
  pinionGeo.translate(0.1, 0, 0);

  // Fanned tail feathers extending toward +Z
  const tailFeatherGeo = new THREE.BoxGeometry(0.085, 0.016, 0.44);
  tailFeatherGeo.translate(0, 0, 0.22);

  const tailBandGeo = new THREE.BoxGeometry(0.32, 0.019, 0.065);
  tailBandGeo.translate(0, 0, 0.36);

  const talonGeo = new THREE.ConeGeometry(0.022, 0.085, 5);
  talonGeo.rotateX(Math.PI * 0.65);

  const disposables: Array<{ dispose(): void }> = [
    bodyMat,
    chestMat,
    wingCovertMat,
    wingTipMat,
    tailBandMat,
    beakMat,
    cereMat,
    eyeMat,
    torsoGeo,
    chestGeo,
    headGeo,
    malarGeo,
    beakGeo,
    cereGeo,
    eyeGeo,
    innerWingGeo,
    outerWingGeo,
    pinionGeo,
    tailFeatherGeo,
    tailBandGeo,
    talonGeo,
  ];

  return {
    bodyMat,
    chestMat,
    wingCovertMat,
    wingTipMat,
    tailBandMat,
    beakMat,
    cereMat,
    eyeMat,
    torsoGeo,
    chestGeo,
    headGeo,
    malarGeo,
    beakGeo,
    cereGeo,
    eyeGeo,
    innerWingGeo,
    outerWingGeo,
    pinionGeo,
    tailFeatherGeo,
    tailBandGeo,
    talonGeo,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

function buildProceduralFalconRig(assets: SharedFalconAssets): ProceduralFalconRig {
  const root = new THREE.Group();
  const bodyTilt = new THREE.Group();
  root.add(bodyTilt);

  const meshes: THREE.Mesh[] = [];
  const trackMesh = (geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.castShadow = false;
    m.receiveShadow = false;
    meshes.push(m);
    return m;
  };

  // Back mantle & streamlined chest
  const backBody = trackMesh(assets.torsoGeo, assets.bodyMat);
  backBody.position.set(0, 0.02, 0.08);
  bodyTilt.add(backBody);

  const chest = trackMesh(assets.chestGeo, assets.chestMat);
  chest.position.set(0, -0.02, -0.06);
  bodyTilt.add(chest);

  // Tucked golden talons underneath
  for (const side of [-1, 1]) {
    const talon = trackMesh(assets.talonGeo, assets.cereMat);
    talon.position.set(side * 0.045, -0.095, 0.14);
    bodyTilt.add(talon);
  }

  // Stabilized head pivot
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.045, -0.32);
  bodyTilt.add(headPivot);

  const head = trackMesh(assets.headGeo, assets.bodyMat);
  headPivot.add(head);

  const cere = trackMesh(assets.cereGeo, assets.cereMat);
  cere.position.set(0, -0.005, -0.092);
  headPivot.add(cere);

  const beak = trackMesh(assets.beakGeo, assets.beakMat);
  beak.position.set(0, -0.022, -0.132);
  headPivot.add(beak);

  for (const side of [-1, 1]) {
    const eye = trackMesh(assets.eyeGeo, assets.eyeMat);
    eye.position.set(side * 0.058, 0.016, -0.055);
    headPivot.add(eye);

    const malar = trackMesh(assets.malarGeo, assets.wingTipMat);
    malar.position.set(side * 0.068, -0.015, -0.05);
    headPivot.add(malar);
  }

  // Articulated fanned tail
  const tailPivot = new THREE.Group();
  tailPivot.position.set(0, 0.01, 0.34);
  bodyTilt.add(tailPivot);

  const fanAngles = [-0.28, -0.14, 0, 0.14, 0.28];
  for (const ang of fanAngles) {
    const feather = trackMesh(assets.tailFeatherGeo, assets.bodyMat);
    feather.rotation.y = ang;
    tailPivot.add(feather);
  }
  const tailBand = trackMesh(assets.tailBandGeo, assets.tailBandMat);
  tailPivot.add(tailBand);

  // Swept articulated 2-segment wings (right = +X, left = -X)
  const buildWingSide = (side: 1 | -1): { inner: THREE.Group; outer: THREE.Group } => {
    const inner = new THREE.Group();
    inner.position.set(side * 0.095, 0.045, -0.08);
    if (side < 0) inner.scale.x = -1;
    bodyTilt.add(inner);

    const innerMesh = trackMesh(assets.innerWingGeo, assets.wingCovertMat);
    innerMesh.rotation.y = -0.14;
    inner.add(innerMesh);

    const outer = new THREE.Group();
    outer.position.set(0.45, 0.006, 0.055);
    inner.add(outer);

    const outerMesh = trackMesh(assets.outerWingGeo, assets.wingTipMat);
    outerMesh.rotation.y = -0.24;
    outer.add(outerMesh);

    // 4 splayed primary wingtip pinions for unmistakable soaring raptor silhouette
    for (let p = 0; p < 4; p++) {
      const pinion = trackMesh(assets.pinionGeo, assets.wingTipMat);
      pinion.position.set(0.44 - p * 0.032, 0.004, 0.11 + p * 0.032);
      pinion.rotation.y = -0.1 - p * 0.19;
      outer.add(pinion);
    }

    return { inner, outer };
  };

  const rightW = buildWingSide(1);
  const leftW = buildWingSide(-1);

  // Readable sky scale (~1.95m wingspan)
  root.scale.setScalar(1.0);

  return {
    root,
    bodyTilt,
    headPivot,
    tailPivot,
    leftInnerWing: leftW.inner,
    leftOuterWing: leftW.outer,
    rightInnerWing: rightW.inner,
    rightOuterWing: rightW.outer,
    meshes,
  };
}

/**
 * Ambient desert falcons ("صقور") soaring, circling in thermals, occasionally swooping,
 * and responding smoothly to sandstorms/tornadoes and day/night phases.
 * Strictly peaceful sky wildlife: zero hunting damage, zero loot, zero sell-booth ties.
 */
export class DesertFalconSystem {
  private readonly scene: THREE.Scene;
  private readonly sharedAssets: SharedFalconAssets;
  private readonly falcons: DesertFalcon[] = [];
  private isDisposed = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.sharedAssets = createSharedFalconAssets();

    // Spawn 5 ambient desert falcons at varied thermal altitudes (25..85m above dunes)
    const presetSeeds: Array<{
      cx: number;
      cz: number;
      rad: number;
      alt: number;
      sign: 1 | -1;
      spd: number;
    }> = [
      { cx: 12, cz: -46, rad: 34, alt: 32, sign: 1, spd: 12.8 },
      { cx: -52, cz: -28, rad: 44, alt: 48, sign: -1, spd: 13.6 },
      { cx: 58, cz: 18, rad: 52, alt: 62, sign: 1, spd: 14.4 },
      { cx: -24, cz: -95, rad: 38, alt: 74, sign: -1, spd: 15.0 },
      { cx: 28, cz: 54, rad: 48, alt: 41, sign: 1, spd: 13.2 },
    ];

    for (let i = 0; i < FALCON_COUNT; i++) {
      const s = presetSeeds[i % presetSeeds.length];
      const angle = (i / FALCON_COUNT) * Math.PI * 2 + 0.4;
      const x = s.cx + Math.cos(angle) * s.rad;
      const z = s.cz + Math.sin(angle) * s.rad;
      const y = sampleDuneHeight(x, z) + s.alt;

      const procedural = buildProceduralFalconRig(this.sharedAssets);
      procedural.root.position.set(x, y, z);
      scene.add(procedural.root);

      const driftAng = i * 1.37 + 0.5;
      const falcon: DesertFalcon = {
        id: i,
        root: procedural.root,
        procedural,
        glbWrap: null,
        glbMeshes: [],
        mixer: null,
        centerX: s.cx,
        centerZ: s.cz,
        driftDirX: Math.cos(driftAng),
        driftDirZ: Math.sin(driftAng),
        orbitRadius: s.rad,
        orbitAngle: angle,
        orbitSign: s.sign,
        baseAltitudeAboveGround: s.alt,
        speedMs: s.spd,
        heading: 0,
        pitch: 0,
        bankRoll: 0,
        pos: new THREE.Vector3(x, y, z),
        prevPos: new THREE.Vector3(x, y, z),
        mode: 'soaring',
        modeTimer: 10 + i * 5.5,
        swoopDuration: 5.5,
        swoopDepthM: 18,
        wingPhase: i * 1.4,
        flapBlend: i % 2 === 0 ? 0.15 : 0.85,
        flapStateTimer: 2.5 + i * 1.1,
        isFlapping: i % 2 === 1,
        shadowEnabled: false,
      };
      this.falcons.push(falcon);
    }

    // Check locally for public/models/falcon.glb or .gltf (never fetches external URLs)
    void probeLocalFalconAsset().then((asset) => {
      if (this.isDisposed || !asset) return;
      this.upgradeFlockToLocalGlb(asset);
    });
  }

  private upgradeFlockToLocalGlb(asset: CachedGltfAsset): void {
    for (const f of this.falcons) {
      try {
        const cloned = cloneSkinned(asset.scene) as THREE.Group;
        const glbMeshes: THREE.Mesh[] = [];
        cloned.traverse((node) => {
          node.visible = true;
          node.frustumCulled = false;
          if (node instanceof THREE.Mesh) {
            node.castShadow = f.shadowEnabled;
            node.receiveShadow = false;
            node.frustumCulled = false;
            glbMeshes.push(node);
          }
        });

        const wrap = new THREE.Group();
        wrap.add(cloned);
        wrap.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(wrap);
        const size = bounds.getSize(new THREE.Vector3());
        const center = bounds.getCenter(new THREE.Vector3());
        const maxSpan = Math.max(size.x, size.z);
        if (maxSpan > 0.05) {
          const sc = TARGET_GLB_WINGSPAN_M / maxSpan;
          wrap.scale.setScalar(sc);
          wrap.position.set(-center.x * sc, -center.y * sc, -center.z * sc);
        }

        if (f.procedural) {
          f.procedural.bodyTilt.visible = false;
        }
        f.root.add(wrap);
        f.glbWrap = wrap;
        f.glbMeshes = glbMeshes;

        if (asset.animations.length > 0) {
          const mixer = new THREE.AnimationMixer(cloned);
          const clip =
            asset.animations.find((c) => /fly|flap|glide|soar/i.test(c.name)) ??
            asset.animations[0];
          const action = mixer.clipAction(clip);
          action.play();
          action.time = (f.id * 0.43) % Math.max(0.2, clip.duration || 1);
          f.mixer = mixer;
        }
      } catch {
        // Keep clean procedural falcon rig if GLB cloning fails
      }
    }
  }

  private setFalconShadowCasting(f: DesertFalcon, cast: boolean): void {
    if (f.shadowEnabled === cast) return;
    f.shadowEnabled = cast;
    if (f.procedural) {
      for (const m of f.procedural.meshes) m.castShadow = cast;
    }
    for (const m of f.glbMeshes) m.castShadow = cast;
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    focusX: number,
    focusZ: number,
    weather?: WeatherSnapshot,
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;

    const stormIntensity = weather
      ? clamp(Math.max(weather.sandstormIntensity, weather.tornadoIntensity), 0, 1.35)
      : 0;
    const tornadoIntensity = weather ? clamp(weather.tornadoIntensity, 0, 1.35) : 0;
    const rainIntensity = weather ? clamp(weather.rainIntensity, 0, 1) : 0;
    const nightFactor = weather ? clamp(weather.nightFactor, 0, 1) : 0;
    const isCalmHour =
      nightFactor > 0.32 || weather?.phaseId === 'dawn' || weather?.phaseId === 'dusk';

    const windDirX = weather?.windDirX ?? 0.89;
    const windDirZ = weather?.windDirZ ?? 0.45;
    const vortexPos = weather?.vortexWorldPos ?? null;

    // Speed & behavior modifiers for calm dawn/dusk/night vs gusty sandstorms
    const calmSpeedMult = isCalmHour ? 0.74 : 1.0;
    const stormAltFactor = 1.0 - clamp(stormIntensity * 0.36 + rainIntensity * 0.14, 0, 0.44);

    for (const f of this.falcons) {
      f.prevPos.copy(f.pos);

      // 1. Gently drift thermal center across dunes, keeping falcons within scenic sky range (~185m)
      //    and steering cleanly away from any active dust_tornado vortex
      const driftSpd = (1.6 + stormIntensity * 2.4) * calmSpeedMult;
      f.centerX += (f.driftDirX * 0.65 + windDirX * stormIntensity * 0.85) * driftSpd * safeDt;
      f.centerZ += (f.driftDirZ * 0.65 + windDirZ * stormIntensity * 0.85) * driftSpd * safeDt;

      if (vortexPos && tornadoIntensity > 0.08) {
        const vx = f.centerX - vortexPos.x;
        const vz = f.centerZ - vortexPos.z;
        const vDist = Math.hypot(vx, vz);
        if (vDist < 95 && vDist > 0.1) {
          const flee = ((95 - vDist) / 95) * (14.0 * tornadoIntensity) * safeDt;
          f.centerX += (vx / vDist) * flee;
          f.centerZ += (vz / vDist) * flee;
        }
      }

      // Gently pull distant thermal centers back within visual range of player & inside desert bounds
      const dxFocus = f.centerX - focusX;
      const dzFocus = f.centerZ - focusZ;
      const distFocus = Math.hypot(dxFocus, dzFocus);
      if (distFocus > 165) {
        const pull = (distFocus - 165) * 0.35 * safeDt;
        f.centerX -= (dxFocus / distFocus) * pull;
        f.centerZ -= (dzFocus / distFocus) * pull;
      }
      const distOrigin = Math.hypot(f.centerX, f.centerZ);
      if (distOrigin > WORLD_RADIUS - 35) {
        const s = (WORLD_RADIUS - 35) / distOrigin;
        f.centerX *= s;
        f.centerZ *= s;
        f.driftDirX = -f.driftDirX;
        f.driftDirZ = -f.driftDirZ;
      }

      // 2. Occasional swoops/dives vs thermal soaring (suppressed during heavy storms or deep night)
      f.modeTimer -= safeDt;
      if (f.mode === 'soaring') {
        if (f.modeTimer <= 0) {
          const allowSwoop = stormIntensity < 0.45 && nightFactor < 0.45;
          if (allowSwoop) {
            f.mode = 'swooping';
            f.swoopDuration = 5.2 + (f.id % 3) * 1.1;
            f.swoopDepthM = clamp(f.baseAltitudeAboveGround * 0.48, 12, 30);
            f.modeTimer = f.swoopDuration;
          } else {
            f.modeTimer = 14 + (f.id % 3) * 4;
          }
        }
      } else {
        if (f.modeTimer <= 0) {
          f.mode = 'soaring';
          f.modeTimer = 18 + (f.id % 4) * 6;
          // Beat wings steadily for a couple seconds to climb smoothly out of swoop
          f.isFlapping = true;
          f.flapStateTimer = 3.2;
        }
      }

      // 3. Advance orbital angle & compute target altitude (25..85m soaring, dipping lower during swoops/storms)
      const swoopProgress =
        f.mode === 'swooping'
          ? clamp(1 - f.modeTimer / Math.max(0.5, f.swoopDuration), 0, 1)
          : 0;
      const swoopCurve = f.mode === 'swooping' ? Math.sin(swoopProgress * Math.PI) : 0;
      const speedBoost = 1 + swoopCurve * 0.55;
      const effectiveSpeed = f.speedMs * calmSpeedMult * speedBoost;
      const angularRate = effectiveSpeed / Math.max(18, f.orbitRadius);
      f.orbitAngle += f.orbitSign * angularRate * safeDt;

      // Lazy figure-elliptical organic modulation so paths never look mechanically circular
      const radMod = 1 + 0.14 * Math.sin(f.orbitAngle * 2 + f.id * 1.7);
      const tx = f.centerX + Math.cos(f.orbitAngle) * f.orbitRadius * radMod;
      const tz = f.centerZ + Math.sin(f.orbitAngle) * f.orbitRadius * (2 - radMod);

      const terrainY = sampleDuneHeight(tx, tz);
      const thermalWave = Math.sin(elapsedSeconds * 0.38 + f.id * 2.1) * 4.2;
      const targetAboveGround = clamp(
        f.baseAltitudeAboveGround * stormAltFactor + thermalWave - swoopCurve * f.swoopDepthM,
        16,
        85,
      );
      const ty = terrainY + targetAboveGround;

      const posAlpha = 1 - Math.exp(-4.5 * safeDt);
      f.pos.x += (tx - f.pos.x) * posAlpha;
      f.pos.y += (ty - f.pos.y) * posAlpha;
      f.pos.z += (tz - f.pos.z) * posAlpha;

      // 4. Derive heading, dive/climb pitch, and realistic aerodynamic turn bank angle
      const vx = (f.pos.x - f.prevPos.x) / safeDt;
      const vy = (f.pos.y - f.prevPos.y) / safeDt;
      const vz = (f.pos.z - f.prevPos.z) / safeDt;
      const horizSpd = Math.hypot(vx, vz);

      if (horizSpd > 0.25) {
        // Model faces -Z forward -> heading yaw = atan2(-vx, -vz)
        const targetHeading = Math.atan2(-vx, -vz);
        const hDiff = Math.atan2(
          Math.sin(targetHeading - f.heading),
          Math.cos(targetHeading - f.heading),
        );
        const turnRate = clamp(hDiff / Math.max(0.01, safeDt), -2.5, 2.5);
        f.heading += hDiff * (1 - Math.exp(-6.5 * safeDt));

        const targetPitch = clamp(Math.atan2(vy, horizSpd), -0.58, 0.44);
        f.pitch += (targetPitch - f.pitch) * (1 - Math.exp(-5.0 * safeDt));

        // Bank naturally into turns (left turn -> left wing dips -> +Z roll when facing -Z!)
        const targetBank = clamp(
          -f.orbitSign * (0.24 + swoopCurve * 0.24) + turnRate * 0.14,
          -0.62,
          0.62,
        );
        f.bankRoll += (targetBank - f.bankRoll) * (1 - Math.exp(-4.2 * safeDt));
      }

      f.root.position.copy(f.pos);
      f.root.rotation.order = 'YXZ';
      f.root.rotation.set(f.pitch, f.heading, f.bankRoll);

      // Cast subtle dune shadows when soaring/swooping low (< 36m above terrain)
      const actualAboveGround = f.pos.y - terrainY;
      this.setFalconShadowCasting(f, actualAboveGround < 36 && stormIntensity < 0.55);

      // 5. Alternate smoothly between slow deliberate wingbeats and thermal gliding
      f.flapStateTimer -= safeDt;
      if (f.flapStateTimer <= 0) {
        if (f.mode === 'swooping') {
          f.isFlapping = false;
          f.flapStateTimer = 1.6;
        } else if (f.isFlapping) {
          // Switch to long lazy thermal glide (even longer at dawn/dusk/night)
          f.isFlapping = false;
          f.flapStateTimer = (isCalmHour ? 8.5 : 5.5) + ((f.id * 1.9 + elapsedSeconds) % 5.5);
        } else {
          // Brief rhythmic wingbeat burst (more frequent in wind/rain)
          f.isFlapping = true;
          f.flapStateTimer = (stormIntensity > 0.25 ? 3.8 : 2.3) + (f.id % 3) * 0.65;
        }
      }

      const wantFlap =
        f.mode === 'swooping'
          ? 0.0
          : f.isFlapping || vy > 1.2 || stormIntensity > 0.45
            ? 1.0
            : 0.0;
      f.flapBlend += (wantFlap - f.flapBlend) * (1 - Math.exp(-3.6 * safeDt));

      const wingFreq = (isCalmHour ? 4.4 : 5.6) + stormIntensity * 1.4;
      f.wingPhase += safeDt * wingFreq * (0.35 + f.flapBlend * 0.65);

      // 6. Animate articulated procedural wings, head stabilization & tail fan (or GLB AnimationMixer)
      if (f.mixer) {
        f.mixer.timeScale = 0.25 + f.flapBlend * 0.95;
        f.mixer.update(safeDt);
      } else if (f.procedural) {
        const p = f.procedural;
        const innerStroke = Math.sin(f.wingPhase);
        const outerLagStroke = Math.sin(f.wingPhase - 0.72);

        // Glide dihedral (+0.08 rad slight upward V) blended smoothly with deep wingbeats
        const flapAmp = 0.54 * f.flapBlend;
        const dihedral = (1 - f.flapBlend) * (0.09 - swoopCurve * 0.16);
        const innerAngle = dihedral + innerStroke * flapAmp;
        const outerAngle =
          (1 - f.flapBlend) * (-0.05 - swoopCurve * 0.22) + outerLagStroke * (0.48 * f.flapBlend);

        // Tuck wings steeply back during a falcon swoop/dive
        // Note: leftInnerWing has scale.x = -1, so its child leftOuterWing shares rightOuterWing's local axis signs
        const swoopSweep = swoopCurve * 0.44;
        p.rightInnerWing.rotation.set(0, -swoopSweep, innerAngle);
        p.leftInnerWing.rotation.set(0, swoopSweep, -innerAngle);
        p.rightOuterWing.rotation.set(0, -swoopSweep * 0.65, outerAngle);
        p.leftOuterWing.rotation.set(0, -swoopSweep * 0.65, outerAngle);

        // Gentle falcon head stabilization against roll & pitch
        p.headPivot.rotation.set(-f.pitch * 0.55, 0, -f.bankRoll * 0.65);

        // Subtle tail fan pitch & spread stabilization during glides/turns
        p.tailPivot.rotation.set(
          clamp(-f.pitch * 0.35 + innerStroke * 0.05 * f.flapBlend, -0.25, 0.25),
          0,
          -f.bankRoll * 0.25,
        );
        const tailSpread = 1.0 + (1 - swoopCurve) * 0.18 + Math.abs(f.bankRoll) * 0.22;
        p.tailPivot.scale.set(tailSpread, 1, 1);

        // Slight body heave counter-phase to downstroke
        p.bodyTilt.position.y = -innerStroke * 0.045 * f.flapBlend;
      }
    }
  }

  public dispose(): void {
    this.isDisposed = true;
    for (const f of this.falcons) {
      f.mixer?.stopAllAction();
      this.scene.remove(f.root);
    }
    this.falcons.length = 0;
    this.sharedAssets.dispose();
  }
}
