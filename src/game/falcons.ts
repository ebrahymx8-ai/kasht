import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadCachedGltf, type CachedGltfAsset } from '../lib/glbCache.ts';
import { clamp, sampleDuneHeight, WORLD_RADIUS } from '../lib/terrain.ts';
import { getHarmonizedDustColorHex } from '../scene/desertEnvironment.ts';
import { getContactAoTexture, getSoftRadialMaskTexture } from '../scene/particlePool.ts';
import type { WeatherSnapshot } from '../scene/weatherSystem.ts';
import type { FalconPreyProvider } from './hunting.ts';

const LOCAL_FALCON_CANDIDATES: readonly string[] = ['/models/falcon.glb', '/models/falcon.gltf'];
const FALCON_COUNT = 5;
const TARGET_GLB_WINGSPAN_M = 1.95;

type FalconPredationState =
  | 'soar'
  | 'lock_target'
  | 'dive'
  | 'grab'
  | 'climb_carry'
  | 'return_soar';

interface FeatherRuffleEntry {
  mesh: THREE.Mesh;
  baseRotX: number;
  baseRotY: number;
  baseRotZ: number;
  phase: number;
  amp: number;
}

interface ProceduralFalconRig {
  root: THREE.Group;
  bodyTilt: THREE.Group;
  headPivot: THREE.Group;
  tailPivot: THREE.Group;
  talonAnchor: THREE.Group;
  leftInnerWing: THREE.Group;
  leftOuterWing: THREE.Group;
  rightInnerWing: THREE.Group;
  rightOuterWing: THREE.Group;
  featherTips: FeatherRuffleEntry[];
  meshes: THREE.Mesh[];
}

interface SkimDustPuff {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  baseScale: number;
  active: boolean;
}

interface DesertFalcon {
  id: number;
  root: THREE.Group;
  talonAnchor: THREE.Group;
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
  // Ambient predation state machine (soar -> lock_target -> dive -> grab -> climb_carry -> return_soar)
  state: FalconPredationState;
  stateTimer: number;
  huntCooldown: number;
  targetPreyId: number | null;
  carriedPreyId: number | null;
  targetPos: THREE.Vector3;
  climbDirX: number;
  climbDirZ: number;
  diveTuck: number;
  flareBlend: number;
  lowDiveAlertSent: boolean;
  // Flapping vs gliding
  wingPhase: number;
  flapBlend: number;
  flapStateTimer: number;
  isFlapping: boolean;
  shadowEnabled: boolean;
  /** Subtle ground contact AO / low-altitude shadow spot projected onto terrain during low swoops & dives */
  groundAoMesh: THREE.Mesh;
  groundAoMat: THREE.MeshBasicMaterial;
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
  secondaryFeatherGeo: THREE.BufferGeometry;
  covertFeatherGeo: THREE.BufferGeometry;
  pinionGeo: THREE.BufferGeometry;
  tailFeatherGeo: THREE.BufferGeometry;
  tailCovertGeo: THREE.BufferGeometry;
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
  const pinionGeo = new THREE.BoxGeometry(0.22, 0.011, 0.032);
  pinionGeo.translate(0.11, 0, 0);

  // Feather Groom layered secondary trailing feathers & upper wing coverts
  const secondaryFeatherGeo = new THREE.BoxGeometry(0.11, 0.011, 0.22);
  secondaryFeatherGeo.translate(0, 0, 0.11);

  const covertFeatherGeo = new THREE.BoxGeometry(0.13, 0.015, 0.14);
  covertFeatherGeo.translate(0, 0.01, 0.04);

  // Fanned tail feathers extending toward +Z + layered upper tail coverts
  const tailFeatherGeo = new THREE.BoxGeometry(0.085, 0.015, 0.45);
  tailFeatherGeo.translate(0, 0, 0.225);

  const tailCovertGeo = new THREE.BoxGeometry(0.075, 0.014, 0.22);
  tailCovertGeo.translate(0, 0.014, 0.11);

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
    secondaryFeatherGeo,
    covertFeatherGeo,
    pinionGeo,
    tailFeatherGeo,
    tailCovertGeo,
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
    secondaryFeatherGeo,
    covertFeatherGeo,
    pinionGeo,
    tailFeatherGeo,
    tailCovertGeo,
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
  const featherTips: FeatherRuffleEntry[] = [];
  const trackMesh = (geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.castShadow = false;
    m.receiveShadow = false;
    meshes.push(m);
    return m;
  };
  const registerRuffle = (mesh: THREE.Mesh, phase: number, amp: number): void => {
    featherTips.push({
      mesh,
      baseRotX: mesh.rotation.x,
      baseRotY: mesh.rotation.y,
      baseRotZ: mesh.rotation.z,
      phase,
      amp,
    });
  };

  // Back mantle & streamlined chest
  const backBody = trackMesh(assets.torsoGeo, assets.bodyMat);
  backBody.position.set(0, 0.02, 0.08);
  bodyTilt.add(backBody);

  const chest = trackMesh(assets.chestGeo, assets.chestMat);
  chest.position.set(0, -0.02, -0.06);
  bodyTilt.add(chest);

  // Tucked golden talons + dedicated prey-carrying talonAnchor underneath
  const talonAnchor = new THREE.Group();
  talonAnchor.name = 'falcon_talon_anchor';
  talonAnchor.position.set(0, -0.14, 0.1);
  bodyTilt.add(talonAnchor);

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

  // Articulated fanned tail with Feather Groom layered coverts & wind-ruffling rectrices
  const tailPivot = new THREE.Group();
  tailPivot.position.set(0, 0.01, 0.34);
  bodyTilt.add(tailPivot);

  const fanAngles = [-0.28, -0.14, 0, 0.14, 0.28];
  for (let ti = 0; ti < fanAngles.length; ti++) {
    const ang = fanAngles[ti];
    const feather = trackMesh(assets.tailFeatherGeo, ti % 2 === 0 ? assets.bodyMat : assets.wingCovertMat);
    feather.rotation.y = ang;
    feather.position.y = -Math.abs(ang) * 0.018;
    tailPivot.add(feather);
    registerRuffle(feather, ti * 1.15, 0.048);

    if (ti > 0 && ti < fanAngles.length - 1) {
      const covert = trackMesh(assets.tailCovertGeo, assets.wingCovertMat);
      covert.rotation.y = ang * 0.85;
      tailPivot.add(covert);
    }
  }
  const tailBand = trackMesh(assets.tailBandGeo, assets.tailBandMat);
  tailPivot.add(tailBand);

  // Swept articulated 2-segment wings (right = +X, left = -X) with Feather Groom layering
  const buildWingSide = (side: 1 | -1): { inner: THREE.Group; outer: THREE.Group } => {
    const inner = new THREE.Group();
    inner.position.set(side * 0.095, 0.045, -0.08);
    if (side < 0) inner.scale.x = -1;
    bodyTilt.add(inner);

    const innerMesh = trackMesh(assets.innerWingGeo, assets.wingCovertMat);
    innerMesh.rotation.y = -0.14;
    inner.add(innerMesh);

    // Feather Groom: layered upper wing coverts + 4 trailing secondary flight feathers
    for (let s = 0; s < 4; s++) {
      const sec = trackMesh(
        assets.secondaryFeatherGeo,
        s % 2 === 0 ? assets.bodyMat : assets.wingTipMat,
      );
      sec.position.set(0.08 + s * 0.105, -0.004 - s * 0.002, 0.12 + s * 0.015);
      sec.rotation.y = -0.14 - s * 0.04;
      inner.add(sec);
      registerRuffle(sec, (side > 0 ? 0.4 : 2.1) + s * 0.9, 0.065);

      const cov = trackMesh(assets.covertFeatherGeo, assets.wingCovertMat);
      cov.position.set(0.08 + s * 0.1, 0.012, 0.02 + s * 0.012);
      cov.rotation.y = -0.12;
      inner.add(cov);
    }

    const outer = new THREE.Group();
    outer.position.set(0.45, 0.006, 0.055);
    inner.add(outer);

    const outerMesh = trackMesh(assets.outerWingGeo, assets.wingTipMat);
    outerMesh.rotation.y = -0.24;
    outer.add(outerMesh);

    // 5 splayed primary wingtip pinions with wind-ruffle flutter for unmistakable soaring raptor silhouette
    for (let p = 0; p < 5; p++) {
      const pinion = trackMesh(assets.pinionGeo, assets.wingTipMat);
      pinion.position.set(0.46 - p * 0.032, 0.004 - p * 0.002, 0.09 + p * 0.032);
      pinion.rotation.y = -0.08 - p * 0.17;
      outer.add(pinion);
      registerRuffle(pinion, (side > 0 ? 1.2 : 3.5) + p * 0.85, 0.095);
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
    talonAnchor,
    leftInnerWing: leftW.inner,
    leftOuterWing: leftW.outer,
    rightInnerWing: rightW.inner,
    rightOuterWing: rightW.outer,
    featherTips,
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

  // InstancedMesh pool for falcon ground-skim dust puffs on prey snatch (soft radial mask, zero square quads)
  private readonly maxSkimPuffs = 48;
  private readonly skimPuffs: SkimDustPuff[] = [];
  private skimCursor = 0;
  private readonly skimGeo: THREE.PlaneGeometry;
  private readonly skimMat: THREE.MeshBasicMaterial;
  private readonly skimMesh: THREE.InstancedMesh;
  private readonly groundAoGeo: THREE.PlaneGeometry;
  private contactAoScale = 1.0;
  private readonly tmpDummy = new THREE.Object3D();
  private lastPreyProvider: FalconPreyProvider | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.sharedAssets = createSharedFalconAssets();

    // Initialize ground-skim InstancedMesh dust puff pool using shared soft radial mask
    this.skimGeo = new THREE.PlaneGeometry(0.55, 0.55);
    this.skimMat = new THREE.MeshBasicMaterial({
      map: getSoftRadialMaskTexture(),
      color: getHarmonizedDustColorHex(),
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.skimMesh = new THREE.InstancedMesh(this.skimGeo, this.skimMat, this.maxSkimPuffs);
    this.skimMesh.frustumCulled = false;
    this.skimMesh.renderOrder = 3;

    this.groundAoGeo = new THREE.PlaneGeometry(2.4, 2.4);
    this.groundAoGeo.rotateX(-Math.PI / 2);
    this.tmpDummy.position.set(0, -999, 0);
    this.tmpDummy.scale.setScalar(0.0001);
    this.tmpDummy.updateMatrix();
    for (let i = 0; i < this.maxSkimPuffs; i++) {
      this.skimPuffs.push({
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxAge: 0.7,
        baseScale: 1,
        active: false,
      });
      this.skimMesh.setMatrixAt(i, this.tmpDummy.matrix);
    }
    this.skimMesh.instanceMatrix.needsUpdate = true;
    scene.add(this.skimMesh);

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

      const groundAoMat = new THREE.MeshBasicMaterial({
        map: getContactAoTexture(),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      });
      const groundAoMesh = new THREE.Mesh(this.groundAoGeo, groundAoMat);
      groundAoMesh.renderOrder = 2;
      groundAoMesh.visible = false;
      scene.add(groundAoMesh);

      const driftAng = i * 1.37 + 0.5;
      const falcon: DesertFalcon = {
        id: i,
        root: procedural.root,
        talonAnchor: procedural.talonAnchor,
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
        state: 'soar',
        stateTimer: 0,
        huntCooldown: 12 + i * 9.5,
        targetPreyId: null,
        carriedPreyId: null,
        targetPos: new THREE.Vector3(x, y, z),
        climbDirX: Math.cos(driftAng),
        climbDirZ: Math.sin(driftAng),
        diveTuck: 0,
        flareBlend: 0,
        lowDiveAlertSent: false,
        wingPhase: i * 1.4,
        flapBlend: i % 2 === 0 ? 0.15 : 0.85,
        flapStateTimer: 2.5 + i * 1.1,
        isFlapping: i % 2 === 1,
        shadowEnabled: false,
        groundAoMesh,
        groundAoMat,
      };
      this.falcons.push(falcon);
    }

    // Check locally for public/models/falcon.glb or .gltf (never fetches external URLs)
    void probeLocalFalconAsset().then((asset) => {
      if (this.isDisposed || !asset) return;
      this.upgradeFlockToLocalGlb(asset);
    });
  }

  private spawnSkimDustBurst(x: number, groundY: number, z: number): void {
    const count = 12;
    for (let k = 0; k < count; k++) {
      const p = this.skimPuffs[this.skimCursor];
      this.skimCursor = (this.skimCursor + 1) % this.maxSkimPuffs;
      const ang = (k / count) * Math.PI * 2 + Math.random() * 0.45;
      const radSpd = 1.4 + Math.random() * 2.4;
      p.active = true;
      p.age = 0;
      p.maxAge = 0.55 + Math.random() * 0.35;
      p.baseScale = 0.65 + Math.random() * 0.75;
      p.x = x + Math.cos(ang) * 0.25;
      p.y = groundY + 0.12 + Math.random() * 0.12;
      p.z = z + Math.sin(ang) * 0.25;
      p.vx = Math.cos(ang) * radSpd;
      p.vy = 0.9 + Math.random() * 1.1;
      p.vz = Math.sin(ang) * radSpd;
    }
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
        // Reparent talonAnchor onto root for GLB falcons so carried prey remains visible
        f.root.add(f.talonAnchor);
        f.talonAnchor.position.set(0, -0.18, 0.08);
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

  public setContactAoScale(scale: number): void {
    this.contactAoScale = clamp(scale, 0.2, 1.25);
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    focusX: number,
    focusZ: number,
    weather?: WeatherSnapshot,
    preyProvider?: FalconPreyProvider,
    vehiclePos?: { x: number; z: number },
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
    if (preyProvider) {
      this.lastPreyProvider = preyProvider;
    }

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
    const vehX = vehiclePos?.x ?? focusX;
    const vehZ = vehiclePos?.z ?? focusZ;

    // Pause falcon hunting during heavy sandstorms (غبار/عجاج), tornadoes, or night
    const huntingWeatherClear = stormIntensity < 0.42 && nightFactor < 0.48;

    // Collect currently targeted/carried prey IDs so two falcons never target the same animal
    const claimedPreyIds = new Set<number>();
    let activeHunters = 0;
    for (const f of this.falcons) {
      if (f.targetPreyId !== null) claimedPreyIds.add(f.targetPreyId);
      if (f.carriedPreyId !== null) claimedPreyIds.add(f.carriedPreyId);
      if (f.state === 'lock_target' || f.state === 'dive' || f.state === 'grab' || f.state === 'climb_carry') {
        activeHunters++;
      }
    }

    // Speed & behavior modifiers for calm dawn/dusk/night vs gusty sandstorms
    const calmSpeedMult = isCalmHour ? 0.74 : 1.0;
    const stormAltFactor = 1.0 - clamp(stormIntensity * 0.36 + rainIntensity * 0.14, 0, 0.44);

    for (const f of this.falcons) {
      f.prevPos.copy(f.pos);

      // 1. Gently drift thermal center across dunes, steering cleanly away from active tornado vortex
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

      // 2. Ambient Predation State Machine: soar -> lock_target -> dive -> grab -> climb_carry -> return_soar
      f.huntCooldown = Math.max(0, f.huntCooldown - safeDt);
      let desiredPosX = f.pos.x;
      let desiredPosY = f.pos.y;
      let desiredPosZ = f.pos.z;
      let desiredTuck = 0;
      let desiredFlare = 0;
      let forceFlap = false;
      let forceGlide = false;
      let bankBias = -f.orbitSign * 0.24;

      const abortToReturnSoar = (cooldownMin = 25, cooldownRange = 30): void => {
        f.targetPreyId = null;
        f.lowDiveAlertSent = false;
        f.state = 'return_soar';
        f.stateTimer = 3.2;
        f.huntCooldown = cooldownMin + Math.random() * cooldownRange;
        f.centerX = clamp(f.pos.x, -(WORLD_RADIUS - 40), WORLD_RADIUS - 40);
        f.centerZ = clamp(f.pos.z, -(WORLD_RADIUS - 40), WORLD_RADIUS - 40);
      };

      if (f.state === 'soar') {
        if (huntingWeatherClear && preyProvider && f.huntCooldown <= 0 && activeHunters < 2) {
          const prey = preyProvider.findPreyForFalcon(
            f.pos.x,
            f.pos.z,
            focusX,
            focusZ,
            vehX,
            vehZ,
            claimedPreyIds,
          );
          if (prey) {
            f.targetPreyId = prey.id;
            claimedPreyIds.add(prey.id);
            activeHunters++;
            f.targetPos.set(prey.x, prey.y, prey.z);
            f.state = 'lock_target';
            f.stateTimer = 2.6 + Math.random() * 1.1;
            f.lowDiveAlertSent = false;
          } else {
            f.huntCooldown = 10 + Math.random() * 8;
          }
        }
      } else if (f.state === 'lock_target') {
        f.stateTimer -= safeDt;
        const livePrey =
          huntingWeatherClear && preyProvider && f.targetPreyId !== null
            ? preyProvider.getPreyWorldPosition(f.targetPreyId)
            : null;
        if (!livePrey || Math.hypot(livePrey.x - vehX, livePrey.z - vehZ) < 9.5) {
          abortToReturnSoar(25, 25);
        } else {
          f.targetPos.set(livePrey.x, livePrey.y, livePrey.z);
          if (f.stateTimer <= 1.2 && !f.lowDiveAlertSent) {
            f.lowDiveAlertSent = true;
            preyProvider?.alertPreyNearFalcon(livePrey.x, livePrey.z, 17);
          }
          if (f.stateTimer <= 0) {
            f.state = 'dive';
            f.stateTimer = 6.0; // Safety timeout if target escapes
            f.lowDiveAlertSent = false;
          }
        }
      } else if (f.state === 'dive') {
        f.stateTimer -= safeDt;
        const livePrey =
          huntingWeatherClear && preyProvider && f.targetPreyId !== null
            ? preyProvider.getPreyWorldPosition(f.targetPreyId)
            : null;
        if (!livePrey || f.stateTimer <= 0 || Math.hypot(livePrey.x - vehX, livePrey.z - vehZ) < 8.5) {
          abortToReturnSoar(25, 30);
        } else {
          f.targetPos.set(livePrey.x, livePrey.y, livePrey.z);
          const dxP = livePrey.x - f.pos.x;
          const dyP = livePrey.y + 0.55 - f.pos.y;
          const dzP = livePrey.z - f.pos.z;
          const distP = Math.hypot(dxP, dyP, dzP) || 0.001;
          const horizDistP = Math.hypot(dxP, dzP);
          const groundHere = sampleDuneHeight(f.pos.x, f.pos.z);

          // Alert nearby rabbits/jerboas to scatter as falcon swoops low
          if (!f.lowDiveAlertSent && f.pos.y - groundHere < 15.0) {
            f.lowDiveAlertSent = true;
            preyProvider?.alertPreyNearFalcon(livePrey.x, livePrey.z, 22);
          }

          // Fast predatory stoop (26..34 m/s) with steeply tucked wings
          const diveSpeed = clamp(24 + (1 - clamp(horizDistP / 65, 0, 1)) * 10, 24, 34);
          const step = Math.min(distP, diveSpeed * safeDt);
          f.pos.x += (dxP / distP) * step;
          f.pos.y += (dyP / distP) * step;
          f.pos.z += (dzP / distP) * step;

          const minSafeY = sampleDuneHeight(f.pos.x, f.pos.z) + 0.45;
          if (f.pos.y < minSafeY) f.pos.y = minSafeY;

          desiredTuck = horizDistP > 5.5 ? 1.0 : clamp((horizDistP - 1.5) / 4.0, 0, 1);
          desiredFlare = horizDistP < 4.5 ? 1 - clamp(horizDistP / 4.5, 0, 1) : 0;
          forceGlide = true;
          bankBias = 0;

          // Snatch contact window: dust puff on ground skim + attach rabbit/jerboa to talonAnchor
          if (horizDistP < 2.35 && Math.abs(f.pos.y - (livePrey.y + 0.55)) < 1.8) {
            const skimGroundY = sampleDuneHeight(livePrey.x, livePrey.z);
            this.spawnSkimDustBurst(livePrey.x, skimGroundY, livePrey.z);
            preyProvider?.alertPreyNearFalcon(livePrey.x, livePrey.z, 24);

            const snatched = preyProvider?.snatchPreyForFalcon(livePrey.id, f.talonAnchor) ?? false;
            if (snatched) {
              f.carriedPreyId = livePrey.id;
              f.targetPreyId = null;
              f.state = 'grab';
              f.stateTimer = 0.58;
              // Climb away along current dive horizontal momentum vector
              const hDirLen = Math.hypot(dxP, dzP) || 1;
              f.climbDirX = dxP / hDirLen;
              f.climbDirZ = dzP / hDirLen;
            } else {
              abortToReturnSoar(25, 30);
            }
          }
        }
      } else if (f.state === 'grab') {
        f.stateTimer -= safeDt;
        desiredFlare = 1.0;
        forceFlap = true;
        bankBias = 0;

        // Pull-up flare smoothly rising off the dune surface with carried prey
        const pullSpeed = 14.5;
        f.pos.x += f.climbDirX * pullSpeed * safeDt;
        f.pos.z += f.climbDirZ * pullSpeed * safeDt;
        f.pos.y += 6.2 * safeDt;
        const floorY = sampleDuneHeight(f.pos.x, f.pos.z) + 1.1;
        if (f.pos.y < floorY) f.pos.y = floorY;

        if (f.stateTimer <= 0) {
          f.state = 'climb_carry';
          f.stateTimer = 9.5 + Math.random() * 3.0;
        }
      } else if (f.state === 'climb_carry') {
        f.stateTimer -= safeDt;
        forceFlap = true;
        bankBias = -f.orbitSign * 0.14;

        // Powerful wingbeats climbing upward and away into the desert sky carrying the prey
        const turnAngle = f.orbitSign * 0.18 * safeDt;
        const cA = Math.cos(turnAngle);
        const sA = Math.sin(turnAngle);
        const ncx = f.climbDirX * cA - f.climbDirZ * sA;
        const ncz = f.climbDirX * sA + f.climbDirZ * cA;
        f.climbDirX = ncx;
        f.climbDirZ = ncz;

        f.pos.x += f.climbDirX * 15.2 * safeDt;
        f.pos.z += f.climbDirZ * 15.2 * safeDt;
        f.pos.y += 7.2 * safeDt;

        const floorY = sampleDuneHeight(f.pos.x, f.pos.z);
        const altAbove = f.pos.y - floorY;
        const distPlayer = Math.hypot(f.pos.x - focusX, f.pos.z - focusZ);
        if (f.stateTimer <= 0 || altAbove > 78 || distPlayer > 155) {
          if (f.carriedPreyId !== null) {
            (preyProvider ?? this.lastPreyProvider)?.recycleSnatchedPrey(f.carriedPreyId);
            f.carriedPreyId = null;
          }
          abortToReturnSoar(25, 30);
        }
      } else if (f.state === 'return_soar') {
        f.stateTimer -= safeDt;
        if (f.stateTimer <= 0) {
          f.state = 'soar';
        }
      }

      // 3. Orbital kinematics for soar / lock_target / return_soar
      if (f.state === 'soar' || f.state === 'lock_target' || f.state === 'return_soar') {
        const isLocking = f.state === 'lock_target';
        const effectiveRadius = isLocking ? 15.5 : f.orbitRadius;
        const effectiveCenterX = isLocking ? f.targetPos.x : f.centerX;
        const effectiveCenterZ = isLocking ? f.targetPos.z : f.centerZ;
        const speedBoost = isLocking ? 1.25 : 1.0;
        const effectiveSpeed = f.speedMs * calmSpeedMult * speedBoost;
        const angularRate = effectiveSpeed / Math.max(12, effectiveRadius);
        f.orbitAngle += f.orbitSign * angularRate * safeDt;

        const radMod = isLocking ? 1.0 : 1 + 0.14 * Math.sin(f.orbitAngle * 2 + f.id * 1.7);
        desiredPosX = effectiveCenterX + Math.cos(f.orbitAngle) * effectiveRadius * radMod;
        desiredPosZ = effectiveCenterZ + Math.sin(f.orbitAngle) * effectiveRadius * (2 - radMod);

        const terrainY = sampleDuneHeight(desiredPosX, desiredPosZ);
        const thermalWave = Math.sin(elapsedSeconds * 0.38 + f.id * 2.1) * 4.2;
        const targetAboveGround = isLocking
          ? 20.5
          : clamp(f.baseAltitudeAboveGround * stormAltFactor + thermalWave, 20, 85);
        desiredPosY = terrainY + targetAboveGround;

        const posAlpha = 1 - Math.exp(-(isLocking ? 5.2 : 4.2) * safeDt);
        f.pos.x += (desiredPosX - f.pos.x) * posAlpha;
        f.pos.y += (desiredPosY - f.pos.y) * posAlpha;
        f.pos.z += (desiredPosZ - f.pos.z) * posAlpha;
        if (isLocking) {
          bankBias = -f.orbitSign * 0.44;
          desiredTuck = 0.22;
        }
      }

      // Smoothly blend wing tuck (dive) and pull-up flare (grab)
      f.diveTuck += (desiredTuck - f.diveTuck) * (1 - Math.exp(-8.5 * safeDt));
      f.flareBlend += (desiredFlare - f.flareBlend) * (1 - Math.exp(-10.0 * safeDt));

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
        const turnRate = clamp(hDiff / Math.max(0.01, safeDt), -2.8, 2.8);
        f.heading += hDiff * (1 - Math.exp(-7.5 * safeDt));

        const targetPitch =
          f.state === 'grab'
            ? 0.42
            : clamp(Math.atan2(vy, horizSpd), -0.82, 0.52);
        f.pitch += (targetPitch - f.pitch) * (1 - Math.exp(-6.5 * safeDt));

        // Bank naturally into turns (left turn -> left wing dips -> +Z roll when facing -Z!)
        const targetBank = clamp(bankBias + turnRate * 0.14, -0.68, 0.68);
        f.bankRoll += (targetBank - f.bankRoll) * (1 - Math.exp(-4.8 * safeDt));
      }

      f.root.position.copy(f.pos);
      f.root.rotation.order = 'YXZ';
      f.root.rotation.set(f.pitch, f.heading, f.bankRoll);

      // Cast subtle dune shadows & grounded contact AO spot when soaring/diving low (< 38m above terrain)
      const terrainNowY = sampleDuneHeight(f.pos.x, f.pos.z);
      const actualAboveGround = f.pos.y - terrainNowY;
      this.setFalconShadowCasting(f, actualAboveGround < 38 && stormIntensity < 0.55);

      const showLowAo = actualAboveGround < 28 && stormIntensity < 0.6 && nightFactor < 0.7;
      f.groundAoMesh.visible = showLowAo;
      if (showLowAo) {
        const proximity = clamp(1 - actualAboveGround / 28, 0, 1);
        f.groundAoMesh.position.set(f.pos.x, terrainNowY + 0.055, f.pos.z);
        f.groundAoMesh.rotation.y = f.heading;
        const aoScaleXZ = 0.72 + (1 - proximity) * 1.45;
        f.groundAoMesh.scale.set(aoScaleXZ, 1, aoScaleXZ * 0.78);
        f.groundAoMat.opacity = clamp((0.12 + proximity * proximity * 0.42) * this.contactAoScale, 0, 0.58);
      }

      // 5. Alternate smoothly between slow deliberate wingbeats and thermal gliding
      f.flapStateTimer -= safeDt;
      if (f.flapStateTimer <= 0) {
        if (forceGlide) {
          f.isFlapping = false;
          f.flapStateTimer = 0.8;
        } else if (forceFlap) {
          f.isFlapping = true;
          f.flapStateTimer = 1.2;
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

      const wantFlap = forceGlide
        ? 0.0
        : forceFlap || f.isFlapping || vy > 1.2 || stormIntensity > 0.45
          ? 1.0
          : 0.0;
      f.flapBlend += (wantFlap - f.flapBlend) * (1 - Math.exp(-4.8 * safeDt));

      const carryFreqBoost = f.state === 'climb_carry' || f.state === 'grab' ? 1.22 : 1.0;
      const wingFreq = ((isCalmHour ? 4.4 : 5.6) + stormIntensity * 1.4) * carryFreqBoost;
      f.wingPhase += safeDt * wingFreq * (0.35 + f.flapBlend * 0.65);

      // 6. Animate articulated Feather Groom wings, dive tuck, pull-up flare, wind ruffle & head stabilization
      if (f.mixer) {
        f.mixer.timeScale = (0.25 + f.flapBlend * 0.95) * (1 - f.diveTuck * 0.7);
        f.mixer.update(safeDt);
      } else if (f.procedural) {
        const p = f.procedural;
        const innerStroke = Math.sin(f.wingPhase);
        const outerLagStroke = Math.sin(f.wingPhase - 0.72);

        const flapAmp = (0.54 + f.flareBlend * 0.24) * f.flapBlend * (1 - f.diveTuck * 0.85);
        const dihedral =
          (1 - f.flapBlend) * (0.09 - f.diveTuck * 0.28) + f.flareBlend * 0.24;
        const innerAngle = dihedral + innerStroke * flapAmp;
        const outerAngle =
          (1 - f.flapBlend) * (-0.05 - f.diveTuck * 0.34) +
          outerLagStroke * (0.48 * f.flapBlend * (1 - f.diveTuck * 0.8));

        // Steeply tuck wings back during dive; sweep slightly forward/wide during grab pull-up flare
        // Note: leftInnerWing has scale.x = -1, so its child leftOuterWing shares rightOuterWing's local axis signs
        const wingSweep = f.diveTuck * 0.86 - f.flareBlend * 0.24;
        p.rightInnerWing.rotation.set(f.flareBlend * 0.32, -wingSweep, innerAngle);
        p.leftInnerWing.rotation.set(f.flareBlend * 0.32, wingSweep, -innerAngle);
        p.rightOuterWing.rotation.set(0, -wingSweep * 0.62, outerAngle);
        p.leftOuterWing.rotation.set(0, -wingSweep * 0.62, outerAngle);

        // Head stabilization (locks gaze downward toward prey during lock_target & dive)
        const headTargetPitch =
          f.state === 'lock_target' ? -0.35 : -f.pitch * 0.55;
        p.headPivot.rotation.set(headTargetPitch, 0, -f.bankRoll * 0.65);

        // Tail fan pitch & wide braking flare during pull-up grab (streamlined during steep dive)
        p.tailPivot.rotation.set(
          clamp(
            -f.pitch * 0.35 - f.flareBlend * 0.42 + innerStroke * 0.05 * f.flapBlend,
            -0.55,
            0.28,
          ),
          0,
          -f.bankRoll * 0.25,
        );
        const tailSpread =
          1.0 +
          (1 - f.diveTuck) * 0.18 +
          f.flareBlend * 0.55 +
          Math.abs(f.bankRoll) * 0.22;
        p.tailPivot.scale.set(tailSpread, 1, 1);

        // Feather Groom subtle aerodynamic wind ruffle across pinions, secondaries & tail tips
        const ruffleEnergy =
          0.45 + stormIntensity * 1.15 + f.diveTuck * 0.9 + f.flareBlend * 0.7;
        const ruffleFreq = 13.5 + stormIntensity * 8.0 + f.diveTuck * 10.0;
        for (let fi = 0; fi < p.featherTips.length; fi++) {
          const ft = p.featherTips[fi];
          const w = Math.sin(elapsedSeconds * ruffleFreq + ft.phase + f.id * 1.7);
          ft.mesh.rotation.x = ft.baseRotX + w * ft.amp * ruffleEnergy;
          ft.mesh.rotation.z = ft.baseRotZ + w * ft.amp * 0.55 * ruffleEnergy;
        }

        // Slight body heave counter-phase to downstroke
        p.bodyTilt.position.y = -innerStroke * 0.045 * f.flapBlend;
      }
    }

    // 7. Update ground-skim InstancedMesh dust puffs
    let anySkimDirty = false;
    for (let i = 0; i < this.maxSkimPuffs; i++) {
      const p = this.skimPuffs[i];
      if (!p.active) continue;
      anySkimDirty = true;
      p.age += safeDt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this.tmpDummy.position.set(0, -999, 0);
        this.tmpDummy.scale.setScalar(0.0001);
        this.tmpDummy.updateMatrix();
        this.skimMesh.setMatrixAt(i, this.tmpDummy.matrix);
        continue;
      }
      p.vx *= Math.exp(-2.4 * safeDt);
      p.vz *= Math.exp(-2.4 * safeDt);
      p.vy += (-1.8 + 0.6 * (p.age / p.maxAge)) * safeDt;
      p.x += p.vx * safeDt;
      p.y = Math.max(sampleDuneHeight(p.x, p.z) + 0.06, p.y + p.vy * safeDt);
      p.z += p.vz * safeDt;

      const t = p.age / p.maxAge;
      const sc = p.baseScale * (0.7 + t * 2.1) * (t > 0.6 ? clamp((1 - t) / 0.4, 0, 1) : 1);
      this.tmpDummy.position.set(p.x, p.y, p.z);
      this.tmpDummy.rotation.set(-Math.PI * 0.28, (i * 1.1) % (Math.PI * 2), 0);
      this.tmpDummy.scale.setScalar(Math.max(0.001, sc));
      this.tmpDummy.updateMatrix();
      this.skimMesh.setMatrixAt(i, this.tmpDummy.matrix);
    }
    if (anySkimDirty) {
      this.skimMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.isDisposed = true;
    for (const f of this.falcons) {
      if (f.carriedPreyId !== null) {
        this.lastPreyProvider?.recycleSnatchedPrey(f.carriedPreyId);
        f.carriedPreyId = null;
      }
      f.mixer?.stopAllAction();
      this.scene.remove(f.root, f.groundAoMesh);
      f.groundAoMat.dispose();
    }
    this.falcons.length = 0;
    this.scene.remove(this.skimMesh);
    this.skimGeo.dispose();
    this.skimMat.dispose();
    this.groundAoGeo.dispose();
    this.sharedAssets.dispose();
  }
}
