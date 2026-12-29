import * as THREE from 'three';
import { clamp } from '../lib/terrain.ts';
import type { VehicleCabinLayout } from './cabinOccupant.ts';

export interface DetectedGlassMesh {
  mesh: THREE.Mesh;
  toStagedMatrix: THREE.Matrix4;
  isInnerPane: boolean;
}

export interface VehicleGlassScanResult {
  glassMeshes: DetectedGlassMesh[];
  glassMaterials: THREE.MeshStandardMaterial[];
  /** Upper-greenhouse cabin glass bounding box in stagedGroup local space (excludes bumper/headlamp covers) */
  cabinGlassBox: THREE.Box3;
  /** Front windshield bounding box in stagedGroup local space (front-facing upper cabin glass vertices) */
  windshieldBox: THREE.Box3;
  nativeSteeringNode: THREE.Object3D | null;
}

const GLASS_NAME_PATTERN =
  /glass|gls|window|windshield|windscreen|sunroof|moonroof|glazing|canopy|tinted_window/i;
const GLASS_EXCLUDE_MAT_PATTERN =
  /light|lamp|orange|red|ind_|mr_glass|mirror|defogger|brake|tail|drl|rev|badge|logo|shadow|grille|grill|siren|tire|tyre|wheel|rim|chrome|crome|exhaust|paint|body|leather|seat|dash|carpet|console|plate|caliper|calliper|mudflap|engine|carbon/i;
const GLASS_EXCLUDE_NODE_PATTERN =
  /light|lamp|headlight|taillight|brakelight|indicator|blinker|mirror|siren|badge|logo|plate|wheel|tire|tyre|rim|caliper|steering|wiper|__saudi_license_plate__|__cabin_detail__|__glass_rain_shell__/i;
const INNER_GLASS_PATTERN = /windowinside|inside_glass|inner_glass|glass_in/i;

let cachedRainNormalMap: THREE.CanvasTexture | null = null;

/**
 * Shared seamless 128x128 tangent-space raindrop & micro-ripple normal map applied to vehicle
 * glass materials so specular reflections distort organically when wet during `مطر`.
 */
function getGlassRainNormalMap(): THREE.CanvasTexture {
  if (cachedRainNormalMap) return cachedRainNormalMap;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const height = new Float32Array(size * size);

    // Deterministic seeded water beads + vertical micro-rivulets (tileable on [0..size))
    let seed = 4217;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const addBead = (cx: number, cy: number, rx: number, ry: number, amp: number): void => {
      const spanX = Math.ceil(rx) + 1;
      const spanY = Math.ceil(ry) + 1;
      for (let dy = -spanY; dy <= spanY; dy++) {
        for (let dx = -spanX; dx <= spanX; dx++) {
          const nx = dx / rx;
          const ny = dy / ry;
          const d2 = nx * nx + ny * ny;
          if (d2 >= 1) continue;
          const h = Math.sqrt(1 - d2) * amp;
          const px = ((Math.round(cx) + dx) % size + size) % size;
          const py = ((Math.round(cy) + dy) % size + size) % size;
          const idx = py * size + px;
          if (h > height[idx]) height[idx] = h;
        }
      }
    };

    // Medium and small spherical water beads
    for (let i = 0; i < 64; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const r = 2.2 + rand() * 4.4;
      addBead(cx, cy, r, r * (1.08 + rand() * 0.35), 0.72 + rand() * 0.35);
    }
    // Fine mist micro-beads
    for (let i = 0; i < 110; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const r = 1.0 + rand() * 1.9;
      addBead(cx, cy, r, r * 1.12, 0.45 + rand() * 0.25);
    }
    // Vertical drainage micro-rivulets
    for (let i = 0; i < 14; i++) {
      const cx = rand() * size;
      const y0 = rand() * size;
      const len = 18 + rand() * 34;
      const w = 1.15 + rand() * 1.1;
      for (let s = 0; s < len; s += 2) {
        const wobble = Math.sin(s * 0.28 + i) * 1.3;
        addBead(cx + wobble, y0 + s, w, 2.2, 0.36 * (1 - (s / len) * 0.45));
      }
    }

    // Convert heightfield into tangent-space RGB normals
    const strength = 2.35;
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) % size;
        const xp = (x + 1) % size;
        const dhdx = (height[y * size + xp] - height[y * size + xm]) * strength;
        const dhdy = (height[yp * size + x] - height[ym * size + x]) * strength;
        const nx = -dhdx;
        const ny = -dhdy;
        const nz = 1.0;
        const invLen = 1 / Math.hypot(nx, ny, nz);
        const o = (y * size + x) * 4;
        data[o] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
        data[o + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
        data[o + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4.5, 4.5);
  tex.needsUpdate = true;
  cachedRainNormalMap = tex;
  return tex;
}

/**
 * Scans any normalized vehicle hierarchy (`alignGroup` or `fallbackGroup`) inside `stagedGroup`
 * and detects ALL cabin glass meshes/materials (windshield, side windows, rear glass, sunroof)
 * via material name, `MeshPhysicalMaterial` transmission/ior, transparency/opacity heuristics,
 * and node naming. Clones glass materials per vehicle instance, attaches the shared micro-ripple
 * normal map, and computes accurate upper-greenhouse & front-windshield `Box3` bounds (excluding
 * bumper-height headlamp covers such as on `2021_ram_1500_trx.glb`).
 */
export function scanAndPrepareVehicleGlass(
  stagedGroup: THREE.Object3D,
  modelRoot: THREE.Object3D,
  finalBounds: THREE.Box3,
): VehicleGlassScanResult {
  stagedGroup.updateMatrixWorld(true);
  const invStaged = new THREE.Matrix4().copy(stagedGroup.matrixWorld).invert();
  const finalSize = finalBounds.getSize(new THREE.Vector3());
  const hoodBeltlineY = finalBounds.min.y + finalSize.y * 0.5;
  const frontHoodCutZ = finalBounds.min.z + finalSize.z * 0.14;

  const cabinGlassBox = new THREE.Box3();
  const windshieldBox = new THREE.Box3();
  const glassMeshes: DetectedGlassMesh[] = [];
  const glassMaterials: THREE.MeshStandardMaterial[] = [];
  const clonedByUuid = new Map<string, THREE.MeshStandardMaterial>();
  const rainNormalMap = getGlassRainNormalMap();

  const tmpMat = new THREE.Matrix4();
  const tmpNormalMat = new THREE.Matrix3();
  const tmpV = new THREE.Vector3();
  const tmpN = new THREE.Vector3();
  let nativeSteeringNode: THREE.Object3D | null = null;

  const isGlassMaterialCandidate = (m: THREE.Material, nodeName: string): boolean => {
    if (!(m instanceof THREE.MeshStandardMaterial)) return false;
    if (m.userData?.isVehicleLampMat) return false;
    const mn = m.name || '';
    if (GLASS_EXCLUDE_MAT_PATTERN.test(mn)) return false;

    if (GLASS_NAME_PATTERN.test(mn)) return true;

    if (m instanceof THREE.MeshPhysicalMaterial) {
      if (m.transmission > 0.02 || (m.ior > 1.3 && m.transparent && m.opacity < 0.96)) {
        return true;
      }
    }

    if (m.transparent && m.opacity > 0.06 && m.opacity < 0.92 && !GLASS_EXCLUDE_NODE_PATTERN.test(nodeName)) {
      return true;
    }

    if (GLASS_NAME_PATTERN.test(nodeName) && !GLASS_EXCLUDE_NODE_PATTERN.test(nodeName)) {
      return true;
    }

    return false;
  };

  modelRoot.traverse((node) => {
    if (
      !nativeSteeringNode &&
      /steer|steering_wheel|volant/i.test(node.name) &&
      !/wheel_?[0-9]|tire|knuckle|rack/i.test(node.name)
    ) {
      nativeSteeringNode = node;
    }

    if (!(node instanceof THREE.Mesh) || !node.visible) return;
    if (GLASS_EXCLUDE_NODE_PATTERN.test(node.name)) return;

    const srcMats = Array.isArray(node.material) ? node.material : [node.material];
    let hasCandidateMat = false;
    for (const m of srcMats) {
      if (isGlassMaterialCandidate(m, node.name)) {
        hasCandidateMat = true;
        break;
      }
    }
    if (!hasCandidateMat) return;

    // Verify geometry actually contains vertices in the upper greenhouse (rejects low-mounted
    // translucent debris/shadow cards or bumper-only lamp covers)
    const posAttr = node.geometry?.getAttribute('position');
    if (!posAttr || posAttr.count < 3) return;

    tmpMat.multiplyMatrices(invStaged, node.matrixWorld);
    tmpNormalMat.getNormalMatrix(tmpMat);
    const normAttr = node.geometry.getAttribute('normal');
    const step = Math.max(1, Math.floor(posAttr.count / 1600));
    let greenhouseVertCount = 0;

    for (let i = 0; i < posAttr.count; i += step) {
      tmpV.fromBufferAttribute(posAttr, i).applyMatrix4(tmpMat);
      if (tmpV.y >= hoodBeltlineY && tmpV.z >= frontHoodCutZ) {
        greenhouseVertCount++;
        cabinGlassBox.expandByPoint(tmpV);

        if (normAttr) {
          tmpN.fromBufferAttribute(normAttr, i).applyMatrix3(tmpNormalMat).normalize();
          // Front windshield faces point forward (-Z) and sit on the front half of the cabin
          if (tmpN.z < -0.25 && tmpV.z < finalBounds.min.z + finalSize.z * 0.64) {
            windshieldBox.expandByPoint(tmpV);
          }
        }
      }
    }

    if (greenhouseVertCount === 0) return;

    // Clone glass materials per vehicle instance & prepare neutral dark clearcoat + micro-ripple normalMap
    let replaced = false;
    const nextMats = srcMats.map((m) => {
      if (!isGlassMaterialCandidate(m, node.name) || !(m instanceof THREE.MeshStandardMaterial)) {
        return m;
      }
      let copy = clonedByUuid.get(m.uuid);
      if (!copy) {
        copy = m.clone();
        copy.userData = { ...copy.userData, isVehicleCabinGlass: true };
        copy.side = THREE.DoubleSide;
        copy.transparent = true;
        if (copy.color.r > 0.42 && copy.color.g > 0.42 && copy.color.b > 0.42) {
          copy.color.set('#1c2430');
        }
        copy.opacity = Math.min(copy.opacity > 0.04 ? copy.opacity : 0.22, 0.22);
        copy.metalness = Math.min(copy.metalness, 0.14);
        copy.roughness = Math.max(0.14, Math.min(copy.roughness, 0.22));
        copy.envMapIntensity = 0.36;
        copy.depthWrite = false;
        if (copy instanceof THREE.MeshPhysicalMaterial) {
          // Disable transmission pass so alpha-blended raindrops & neutral dark glass stay crystal clear
          copy.transmission = 0;
          copy.clearcoat = 0.35;
          copy.clearcoatRoughness = 0.14;
        }
        if (!copy.normalMap) {
          copy.normalMap = rainNormalMap;
          copy.normalScale = new THREE.Vector2(0, 0);
        }
        copy.needsUpdate = true;
        clonedByUuid.set(m.uuid, copy);
        glassMaterials.push(copy);
      }
      replaced = true;
      return copy;
    });

    if (replaced) {
      node.material = Array.isArray(node.material) ? nextMats : nextMats[0];
    }

    glassMeshes.push({
      mesh: node,
      toStagedMatrix: tmpMat.clone(),
      isInnerPane: INNER_GLASS_PATTERN.test(node.name),
    });
  });

  return {
    glassMeshes,
    glassMaterials,
    cabinGlassBox,
    windshieldBox,
    nativeSteeringNode,
  };
}

export interface CockpitAndRainRig {
  group: THREE.Group;
  /** Local driver eye position inside stagedGroup space (clear of roof, pillars, headrest & dash) */
  eyeLocalPos: THREE.Vector3;
  /** Updates wiper sweep, glass raindrop shader, micro-ripple normals, steering wheel rotation, and interior visibility */
  update(
    dt: number,
    elapsedSeconds: number,
    steerAngle: number,
    vehicleWetness: number,
    rainActive: number,
    isCockpitView: boolean,
    headlightsOn: boolean,
    nightFactor: number,
    forwardSpeed?: number,
  ): void;
  dispose(): void;
}

/**
 * Computes safe driver eye-point and windshield plane geometry inside any vehicle's normalized
 * bounds (`2021_ram_1500_trx.glb`, Land Cruiser, Defender, Range Rover, SUV 4x4, or fallback).
 */
function computeWindshieldAndEye(
  finalBounds: THREE.Box3,
  cabinGlassBox: THREE.Box3 | null,
  windshieldBox: THREE.Box3 | null,
  cabinLayout: VehicleCabinLayout,
): {
  eyeLocalPos: THREE.Vector3;
  wsPos: THREE.Vector3;
  wsWidth: number;
  wsHeight: number;
  wsRakeRad: number;
  wsMinY: number;
  wsMinZ: number;
  wsMaxZ: number;
  beltlineY: number;
} {
  const size = finalBounds.getSize(new THREE.Vector3());
  const center = finalBounds.getCenter(new THREE.Vector3());
  const seat0 = cabinLayout.seats[0];

  const hasValidGlass =
    cabinGlassBox !== null &&
    !cabinGlassBox.isEmpty() &&
    cabinGlassBox.max.y > finalBounds.min.y + size.y * 0.55;
  const glassSize = hasValidGlass ? cabinGlassBox.getSize(new THREE.Vector3()) : null;

  const hasValidWs =
    windshieldBox !== null &&
    !windshieldBox.isEmpty() &&
    windshieldBox.getSize(new THREE.Vector3()).x > size.x * 0.4 &&
    windshieldBox.getSize(new THREE.Vector3()).y > 0.22;
  const wsBoxSize = hasValidWs ? windshieldBox.getSize(new THREE.Vector3()) : null;
  const wsBoxCenter = hasValidWs ? windshieldBox.getCenter(new THREE.Vector3()) : null;

  // Driver eye anchor: aligned laterally with seat 0 (LHD -X), safely below roof ceiling & forward of headrest
  const eyeX = seat0.position.x;
  const eyeY = clamp(
    Math.min(cabinLayout.cabinCeilingY - 0.145, seat0.position.y + 0.62 * seat0.scale),
    finalBounds.min.y + size.y * 0.62,
    cabinLayout.cabinCeilingY - 0.13,
  );
  const eyeZ = seat0.position.z - 0.14;

  // Windshield plane & real-glass bounds
  const wsBottomY = hasValidWs && windshieldBox
    ? clamp(windshieldBox.min.y, finalBounds.min.y + size.y * 0.48, cabinLayout.cabinCeilingY - 0.28)
    : clamp(
        Math.min(eyeY - 0.26, finalBounds.min.y + size.y * 0.62),
        finalBounds.min.y + size.y * 0.5,
        cabinLayout.cabinCeilingY - 0.34,
      );
  const wsTopY = hasValidWs && windshieldBox
    ? clamp(windshieldBox.max.y, wsBottomY + 0.3, finalBounds.max.y - 0.02)
    : clamp(cabinLayout.cabinCeilingY - 0.025, wsBottomY + 0.34, finalBounds.max.y - 0.03);
  const wsHeight = Math.max(0.46, (wsTopY - wsBottomY) * 1.16);
  const wsWidth = clamp(
    hasValidWs && wsBoxSize
      ? wsBoxSize.x * 0.96
      : (hasValidGlass && glassSize ? glassSize.x : size.x * 0.8) * 0.84,
    1.18,
    1.62,
  );

  const rawFrontGlassZ =
    hasValidWs && wsBoxCenter
      ? wsBoxCenter.z
      : hasValidGlass && cabinGlassBox
        ? cabinGlassBox.min.z + Math.min(0.28, (glassSize?.z ?? 1.2) * 0.13)
        : eyeZ - 0.72;
  const wsCenterZ = Math.min(eyeZ - 0.46, Math.max(finalBounds.min.z + size.z * 0.16, rawFrontGlassZ));
  const wsCenterY = (wsBottomY + wsTopY) * 0.5;
  const wsRakeRad =
    hasValidWs && wsBoxSize && wsBoxSize.y > 0.15
      ? clamp(Math.atan2(wsBoxSize.z, wsBoxSize.y) * 0.85, 0.34, 0.72)
      : 0.52;

  const wsMinZ = hasValidWs && windshieldBox ? windshieldBox.min.z : wsCenterZ - 0.28;
  const wsMaxZ = hasValidWs && windshieldBox ? windshieldBox.max.z : wsCenterZ + 0.32;
  const beltlineY = Math.min(wsBottomY - 0.02, finalBounds.min.y + size.y * 0.52);

  return {
    eyeLocalPos: new THREE.Vector3(eyeX, eyeY, eyeZ),
    wsPos: new THREE.Vector3(hasValidWs && wsBoxCenter ? wsBoxCenter.x : center.x, wsCenterY, wsCenterZ),
    wsWidth,
    wsHeight,
    wsRakeRad,
    wsMinY: wsBottomY,
    wsMinZ,
    wsMaxZ,
    beltlineY,
  };
}

/**
 * Shared GLSL droplet + downward gravity streak + twin wiper arc shader applied directly onto
 * EVERY detected vehicle glass mesh (front windshield, side windows, rear glass, sunroof) in
 * vehicle-local triplanar space — 100% independent of broken/stretched GLB UVs, crystal clear
 * between beads (ZERO milky white wall), and visibly driven by `vehicleWetness` during `مطر`.
 */
const GLASS_RAIN_VERTEX_SHADER = /* glsl */ `
  uniform mat4 uToStaged;
  uniform mat3 uToStagedNormal;
  varying vec3 vVehPos;
  varying vec3 vVehNormal;
  varying vec3 vWorldPos;

  void main() {
    vec4 vehPos = uToStaged * vec4(position, 1.0);
    vVehPos = vehPos.xyz;
    vVehNormal = normalize(uToStagedNormal * normal);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const GLASS_RAIN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uWetness;
  uniform float uRainActive;
  uniform float uWiperAngle;
  uniform float uWiperSweepDir;
  uniform float uIsInterior;
  uniform float uNightFactor;
  uniform float uHeadlightsOn;
  uniform float uSpeedFactor;
  uniform vec3 uWsCenter;
  uniform vec2 uWsSize;
  uniform float uWsMinY;
  uniform float uWsMinZ;
  uniform float uWsMaxZ;
  uniform float uBeltlineY;

  varying vec3 vVehPos;
  varying vec3 vVehNormal;
  varying vec3 vWorldPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  // Returns vec3(beadMask, streakMask, specularHighlight) for crisp refractive water beads & gravity rivulets
  vec3 evalRainLayer(vec2 uv, float t, float scaleX, float scaleY, float slideSpeed) {
    vec2 st = vec2(uv.x * scaleX, uv.y * scaleY);
    float colId = floor(st.x);
    float colShift = hash21(vec2(colId, 1.7)) * 6.28318;
    float colSpeed = (0.55 + 0.65 * fract(colShift * 0.73)) * slideSpeed;
    st.y += t * colSpeed;

    vec2 id = floor(st);
    vec2 gv = fract(st) - 0.5;
    float rnd = hash21(id);

    // Slight sinusoidal meander as droplets slide downward under gravity
    float xOff = (rnd - 0.5) * 0.56 + sin(st.y * 2.1 + colShift) * 0.09;
    float dropWobble = sin(t * (1.1 + rnd * 1.4) + colShift) * 0.28;
    float yOff = -dropWobble;

    // Primary sliding water bead dome
    vec2 dVec = (gv - vec2(xOff, yOff)) / vec2(0.86, 0.62);
    float dLen = length(dVec);
    float bead = smoothstep(0.32, 0.12, dLen);
    // Crisp refractive dark ring around drop perimeter + sharp specular highlight dot on upper dome
    float rim = smoothstep(0.34, 0.22, dLen) * (1.0 - smoothstep(0.22, 0.1, dLen));
    float spec = smoothstep(0.14, 0.02, length(dVec - vec2(-0.07, 0.09))) * bead;

    // Downward trailing water streak / rivulet behind the sliding bead
    float streakDist = abs(gv.x - xOff);
    float trailCoord = clamp((gv.y - yOff) * 1.35, 0.0, 1.0);
    float streakWidth = mix(0.085, 0.025, trailCoord);
    float streak = smoothstep(streakWidth, streakWidth * 0.2, streakDist)
      * smoothstep(0.0, 0.12, trailCoord)
      * (1.0 - smoothstep(0.35, 0.98, trailCoord))
      * 0.72;

    // Secondary static clinging droplets sitting on damp glass
    vec2 staticPos = (gv - vec2(fract(rnd * 19.7) - 0.5, fract(rnd * 37.3) - 0.5) * 0.72) / vec2(0.9, 0.9);
    float sLen = length(staticPos);
    float sBead = smoothstep(0.17, 0.05, sLen) * 0.85;
    float sSpec = smoothstep(0.08, 0.015, length(staticPos - vec2(-0.04, 0.05))) * sBead;

    float totalBead = clamp(max(bead, sBead) + rim * 0.35, 0.0, 1.0);
    float totalSpec = clamp(spec + sSpec * 0.85 + streak * 0.35, 0.0, 1.0);
    return vec3(totalBead, streak, totalSpec);
  }

  // Evaluates a single pivoting windshield wiper clearing fan (0 = freshly swept clear, 1 = untouched wet glass)
  float wiperWetMask(vec2 uv, vec2 pivot, float bladeLen, float sweepNorm) {
    vec2 d = uv - pivot;
    float r = length(d);
    if (r > bladeLen || r < 0.05 || d.y < -0.02) return 1.0;

    float ang = atan(max(0.0001, d.y), d.x);
    float minA = 0.14;
    float maxA = 2.66;
    float bladeA = mix(minA, maxA, sweepNorm);

    float arcEdge = smoothstep(bladeLen, bladeLen - 0.04, r) * smoothstep(0.05, 0.1, r);

    float behindDist = uWiperSweepDir > 0.0
      ? clamp((bladeA - ang) / (maxA - minA), 0.0, 1.0)
      : clamp((ang - bladeA) / (maxA - minA), 0.0, 1.0);
    float isBehind = uWiperSweepDir > 0.0
      ? smoothstep(bladeA + 0.035, bladeA - 0.02, ang)
      : smoothstep(bladeA - 0.035, bladeA + 0.02, ang);

    // Cleared right behind blade (0.08), gradually re-beading as blade travels away; outside arc stays 1.0!
    float cleared = mix(0.08 + 0.44 * behindDist, 0.88, 1.0 - isBehind);
    return mix(1.0, cleared, arcEdge);
  }

  void main() {
    float wet = clamp(uWetness, 0.0, 1.0);
    if (wet < 0.015) discard;

    // Mask out lower bumper / headlamp glass covers on merged GLB window meshes (e.g. RAM TRX Window_Geo_lodA)
    float beltFade = smoothstep(uBeltlineY - 0.05, uBeltlineY + 0.06, vVehPos.y);
    float frontCut = smoothstep(uWsMinZ - 0.22, uWsMinZ - 0.06, vVehPos.z);
    float cabinMask = beltFade * frontCut;
    if (cabinMask < 0.02) discard;

    vec3 n = length(vVehNormal) > 0.05 ? normalize(vVehNormal) : vec3(0.0, 0.0, -1.0);
    float absX = abs(n.x);
    float absY = abs(n.y);
    float absZ = abs(n.z);

    bool isWindshield = (n.z < -0.22) && (vVehPos.z <= uWsMaxZ + 0.18) && (absZ >= absX * 0.65);
    bool isSideWindow = !isWindshield && (absX >= absZ * 0.72) && (absX >= absY * 0.75);
    bool isSunroof = !isWindshield && !isSideWindow && (absY > 0.55);

    float t = uTime * (0.48 + 0.95 * clamp(uRainActive, 0.0, 1.0));
    float speedShear = clamp(uSpeedFactor, 0.0, 1.0);
    float wipeFactor = 1.0;
    vec2 dropUv;

    if (isWindshield) {
      vec2 wsUv = vec2(
        (vVehPos.x - uWsCenter.x) / max(0.75, uWsSize.x) + 0.5,
        (vVehPos.y - uWsMinY) / max(0.3, uWsSize.y)
      );
      dropUv = wsUv;
      // Twin wiper arcs anchored at the windshield cowl (clears swept zone, leaves corners & outer glass beaded!)
      float wLeft = wiperWetMask(wsUv, vec2(0.24, -0.02), 0.78, uWiperAngle);
      float wRight = wiperWetMask(wsUv, vec2(0.72, -0.02), 0.76, uWiperAngle);
      wipeFactor = min(wLeft, wRight);
    } else if (isSideWindow) {
      // Side windows: wind-sheared downward streaks sliding rearward (+Z) when driving, never wiped by front wipers
      float sideZ = vVehPos.z * 0.52;
      float sideY = (vVehPos.y - uBeltlineY) * 0.92;
      dropUv = vec2(sideZ - sideY * speedShear * 0.42, sideY);
    } else if (isSunroof) {
      dropUv = vec2(vVehPos.x * 0.68, vVehPos.z * 0.68);
    } else {
      // Rear window
      dropUv = vec2(vVehPos.x * 0.68, (vVehPos.y - uBeltlineY) * 0.92);
    }

    // Two multi-scale droplet + streak layers for crisp close-up & chase-cam legibility
    vec3 layerA = evalRainLayer(dropUv, t, 11.5, 4.6, 1.05);
    vec3 layerB = evalRainLayer(dropUv + vec2(0.41, 0.27), t * 0.78, 19.5, 8.2, 0.82);

    float beads = clamp(layerA.x * 0.82 + layerB.x * 0.68, 0.0, 1.0);
    float streaks = clamp(layerA.y * 0.85 + layerB.y * 0.58, 0.0, 1.0);
    float spec = clamp(layerA.z * 0.92 + layerB.z * 0.72, 0.0, 1.0);

    // Subtle thin water bead edge right along the outer wiper arc boundary when wet
    float wiperArcEdge = isWindshield ? smoothstep(0.35, 0.92, wipeFactor) : 1.0;
    float dropletDensity = clamp(beads + streaks * 0.88, 0.0, 1.0) * mix(0.08, 1.0, wipeFactor);

    // ZERO milky background film — strictly clear glass between individual droplets & streaks!
    float alpha = dropletDensity * (0.64 + 0.14 * wiperArcEdge) * wet * cabinMask;
    if (uIsInterior > 0.5) {
      // Keep interior cockpit view ultra-crisp while making beads & wiper arcs unmistakably visible
      alpha *= 0.88;
    }
    if (alpha < 0.02) discard;

    // Realistic refractive dark-edge + bright specular droplet shading (daylight vs night/headlight glint)
    vec3 dayRim = vec3(0.22, 0.28, 0.34);
    vec3 dayHighlight = vec3(0.92, 0.96, 1.0);
    vec3 dayCol = mix(dayRim, dayHighlight, clamp(spec * 1.15 + streaks * 0.25, 0.0, 1.0));

    vec3 nightRim = vec3(0.1, 0.15, 0.22);
    vec3 nightHighlight = mix(vec3(0.58, 0.68, 0.82), vec3(0.95, 0.92, 0.82), uHeadlightsOn * 0.55);
    vec3 nightCol = mix(nightRim, nightHighlight, clamp(spec * (0.95 + uHeadlightsOn * 0.35) + streaks * 0.22, 0.0, 1.0));

    vec3 col = mix(dayCol, nightCol, clamp(uNightFactor * 0.85, 0.0, 0.85));
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.78));
  }
`;

/**
 * Builds the vehicle's synchronized glass raindrop/streak overlay shells (windshield, side windows,
 * rear glass, sunroof), base-glass micro-ripple normal/roughness distortion, twin 3D sweeping wiper
 * arms, and cockpit steering wheel for crisp chase & first-person interior (`منظور داخل/خارج`) views.
 */
export function buildCockpitAndRainRig(
  finalBounds: THREE.Box3,
  cabinGlassBox: THREE.Box3 | null,
  cabinLayout: VehicleCabinLayout,
  nativeSteeringNode: THREE.Object3D | null,
  hasDetailedCabinInsert: boolean,
  glassScan?: VehicleGlassScanResult | null,
): CockpitAndRainRig {
  const group = new THREE.Group();
  group.name = '__cockpit_rain_rig__';

  const windshieldBox = glassScan && !glassScan.windshieldBox.isEmpty() ? glassScan.windshieldBox : null;
  const layout = computeWindshieldAndEye(finalBounds, cabinGlassBox, windshieldBox, cabinLayout);
  const disposables: Array<{ dispose(): void }> = [];
  const attachedRainShells: Array<{ parent: THREE.Object3D; shell: THREE.Mesh }> = [];
  const glassMaterials: THREE.MeshStandardMaterial[] = glassScan?.glassMaterials ?? [];
  const sharedNormalMap = getGlassRainNormalMap();

  // 1. Shared rain-shader uniforms driving EVERY glass raindrop shell (windshield + side windows + rear/sunroof)
  const sharedUniforms = {
    uTime: { value: 0 },
    uWetness: { value: 0 },
    uRainActive: { value: 0 },
    uWiperAngle: { value: 0 },
    uWiperSweepDir: { value: 1 },
    uIsInterior: { value: 0 },
    uNightFactor: { value: 0 },
    uHeadlightsOn: { value: 0 },
    uSpeedFactor: { value: 0 },
    uWsCenter: { value: layout.wsPos.clone() },
    uWsSize: { value: new THREE.Vector2(layout.wsWidth, layout.wsHeight) },
    uWsMinY: { value: layout.wsMinY },
    uWsMinZ: { value: layout.wsMinZ },
    uWsMaxZ: { value: layout.wsMaxZ },
    uBeltlineY: { value: layout.beltlineY },
  };

  // Mount exact-geometry raindrop shells directly onto ALL detected outer glass meshes!
  const allDetected = glassScan?.glassMeshes ?? [];
  const hasOuterPanes = allDetected.some((g) => !g.isInnerPane);
  const targetGlassMeshes = hasOuterPanes
    ? allDetected.filter((g) => !g.isInnerPane)
    : allDetected;

  for (const gm of targetGlassMeshes) {
    if (!gm.mesh.geometry.getAttribute('normal')) {
      gm.mesh.geometry.computeVertexNormals();
    }
    const normalMat = new THREE.Matrix3().getNormalMatrix(gm.toStagedMatrix);
    const shellMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: {
        ...sharedUniforms,
        uToStaged: { value: gm.toStagedMatrix },
        uToStagedNormal: { value: normalMat },
      },
      vertexShader: GLASS_RAIN_VERTEX_SHADER,
      fragmentShader: GLASS_RAIN_FRAGMENT_SHADER,
    });
    const shell = new THREE.Mesh(gm.mesh.geometry, shellMat);
    shell.name = '__glass_rain_shell__';
    shell.renderOrder = 5;
    shell.frustumCulled = false;
    shell.visible = false;
    // Parent directly to the actual glass mesh so hinged door windows carry their raindrops seamlessly!
    gm.mesh.add(shell);
    attachedRainShells.push({ parent: gm.mesh, shell });
    disposables.push(shellMat);
  }

  // Fallback curved windshield rain plane ONLY if a model has zero detected glass meshes
  const wsPivot = new THREE.Group();
  wsPivot.position.copy(layout.wsPos);
  wsPivot.rotation.x = layout.wsRakeRad;
  group.add(wsPivot);

  let fallbackRainMesh: THREE.Mesh | null = null;
  if (attachedRainShells.length === 0) {
    const wsGeo = new THREE.PlaneGeometry(layout.wsWidth, layout.wsHeight, 12, 4);
    const wsPosAttr = wsGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < wsPosAttr.count; i++) {
      const lx = wsPosAttr.getX(i);
      const nx = lx / Math.max(0.1, layout.wsWidth * 0.5);
      wsPosAttr.setZ(i, nx * nx * 0.07);
    }
    wsPosAttr.needsUpdate = true;
    wsGeo.computeVertexNormals();

    const fallbackToStaged = new THREE.Matrix4().compose(
      layout.wsPos,
      new THREE.Quaternion().setFromEuler(new THREE.Euler(layout.wsRakeRad, 0, 0)),
      new THREE.Vector3(1, 1, 1),
    );
    const fallbackMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      uniforms: {
        ...sharedUniforms,
        uToStaged: { value: fallbackToStaged },
        uToStagedNormal: { value: new THREE.Matrix3().getNormalMatrix(fallbackToStaged) },
      },
      vertexShader: GLASS_RAIN_VERTEX_SHADER,
      fragmentShader: GLASS_RAIN_FRAGMENT_SHADER,
    });
    fallbackRainMesh = new THREE.Mesh(wsGeo, fallbackMat);
    fallbackRainMesh.name = 'windshield_rain_film';
    fallbackRainMesh.renderOrder = 5;
    fallbackRainMesh.frustumCulled = false;
    fallbackRainMesh.visible = false;
    wsPivot.add(fallbackRainMesh);
    disposables.push(wsGeo, fallbackMat);
  }

  // 2. Twin Articulated 3D Windshield Wiper Arms + Rubber Blades mounted along the cowl base
  const wiperMat = new THREE.MeshStandardMaterial({
    color: '#17191c',
    roughness: 0.45,
    metalness: 0.38,
  });
  const armLen = layout.wsHeight * 0.68;
  const bladeLen = layout.wsHeight * 0.54;
  const wiperArmGeo = new THREE.BoxGeometry(armLen, 0.014, 0.016);
  wiperArmGeo.translate(armLen * 0.5, 0, 0);
  const wiperBladeGeo = new THREE.BoxGeometry(bladeLen, 0.018, 0.022);
  wiperBladeGeo.translate(armLen * 0.56, 0, -0.006);
  disposables.push(wiperMat, wiperArmGeo, wiperBladeGeo);

  const buildWiperPivot = (localX: number): THREE.Group => {
    const p = new THREE.Group();
    p.position.set(localX, -layout.wsHeight * 0.46, -0.03);
    const arm = new THREE.Mesh(wiperArmGeo, wiperMat);
    const blade = new THREE.Mesh(wiperBladeGeo, wiperMat);
    arm.frustumCulled = false;
    blade.frustumCulled = false;
    p.add(arm, blade);
    wsPivot.add(p);
    return p;
  };

  const leftWiperPivot = buildWiperPivot(-layout.wsWidth * 0.26);
  const rightWiperPivot = buildWiperPivot(layout.wsWidth * 0.22);

  // 3. Sculpted Cockpit 3-Spoke Steering Wheel (shown cleanly in cockpit mode when no native GLB steering node exists)
  const cockpitWheelGroup = new THREE.Group();
  cockpitWheelGroup.name = 'cockpit_steering_wheel_mount';
  cockpitWheelGroup.position.set(
    layout.eyeLocalPos.x,
    layout.eyeLocalPos.y - 0.29,
    layout.eyeLocalPos.z - 0.43,
  );
  cockpitWheelGroup.rotation.x = 0.36;
  group.add(cockpitWheelGroup);

  const steeringSpinPivot = new THREE.Group();
  cockpitWheelGroup.add(steeringSpinPivot);

  const wheelLeatherMat = new THREE.MeshStandardMaterial({
    color: '#1c1d20',
    roughness: 0.52,
    metalness: 0.12,
  });
  const spokeMetalMat = new THREE.MeshStandardMaterial({
    color: '#8e959e',
    roughness: 0.28,
    metalness: 0.78,
  });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: '#e6a83e',
    roughness: 0.4,
    metalness: 0.15,
  });
  const dashHoodMat = new THREE.MeshStandardMaterial({
    color: '#181a1e',
    roughness: 0.62,
    metalness: 0.08,
  });
  const gaugeGlowMat = new THREE.MeshStandardMaterial({
    color: '#102230',
    emissive: '#38bdf8',
    emissiveIntensity: 0.55,
    roughness: 0.22,
    metalness: 0.2,
  });

  const rimGeo = new THREE.TorusGeometry(0.165, 0.021, 10, 28);
  const rimMesh = new THREE.Mesh(rimGeo, wheelLeatherMat);
  steeringSpinPivot.add(rimMesh);

  // Top desert-gold 12-o'clock centering marker so steering rotation is unmistakably clear in cockpit view
  const topStripeGeo = new THREE.TorusGeometry(0.165, 0.0225, 8, 8, 0.22);
  const topStripe = new THREE.Mesh(topStripeGeo, stripeMat);
  topStripe.rotation.z = Math.PI * 0.5 - 0.11;
  steeringSpinPivot.add(topStripe);

  const hubGeo = new THREE.CylinderGeometry(0.058, 0.064, 0.042, 16);
  hubGeo.rotateX(Math.PI / 2);
  const hubMesh = new THREE.Mesh(hubGeo, wheelLeatherMat);
  steeringSpinPivot.add(hubMesh);

  const emblemGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.046, 12);
  emblemGeo.rotateX(Math.PI / 2);
  const emblemMesh = new THREE.Mesh(emblemGeo, spokeMetalMat);
  steeringSpinPivot.add(emblemMesh);

  const spokeGeo = new THREE.BoxGeometry(0.13, 0.024, 0.016);
  const spokeL = new THREE.Mesh(spokeGeo, spokeMetalMat);
  spokeL.position.set(-0.085, -0.01, -0.004);
  spokeL.rotation.z = 0.12;
  const spokeR = new THREE.Mesh(spokeGeo, spokeMetalMat);
  spokeR.position.set(0.085, -0.01, -0.004);
  spokeR.rotation.z = -0.12;
  const spokeB = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.12, 0.016), spokeMetalMat);
  spokeB.position.set(0, -0.095, -0.004);
  steeringSpinPivot.add(spokeL, spokeR, spokeB);

  const colGeo = new THREE.CylinderGeometry(0.044, 0.052, 0.22, 12);
  colGeo.rotateX(Math.PI / 2);
  const colMesh = new THREE.Mesh(colGeo, dashHoodMat);
  colMesh.position.set(0, -0.01, -0.12);
  cockpitWheelGroup.add(colMesh);

  const gaugeGeo = new THREE.PlaneGeometry(0.24, 0.085);
  const gaugeMesh = new THREE.Mesh(gaugeGeo, gaugeGlowMat);
  gaugeMesh.position.set(0, 0.055, -0.18);
  cockpitWheelGroup.add(gaugeMesh);

  cockpitWheelGroup.traverse((n) => {
    n.frustumCulled = false;
  });

  disposables.push(
    wheelLeatherMat,
    spokeMetalMat,
    stripeMat,
    dashHoodMat,
    gaugeGlowMat,
    rimGeo,
    topStripeGeo,
    hubGeo,
    emblemGeo,
    spokeGeo,
    spokeB.geometry,
    colGeo,
    gaugeGeo,
  );

  const nativeBaseQuat = nativeSteeringNode ? nativeSteeringNode.quaternion.clone() : null;
  const tmpSteerQuat = new THREE.Quaternion();
  const zAxis = new THREE.Vector3(0, 0, 1);

  let wiperCyclePhase = 0;
  let prevSweep = 0;

  return {
    group,
    eyeLocalPos: layout.eyeLocalPos,
    update(
      dt: number,
      elapsedSeconds: number,
      steerAngle: number,
      vehicleWetness: number,
      rainActive: number,
      isCockpitView: boolean,
      headlightsOn: boolean,
      nightFactor: number,
      forwardSpeed = 0,
    ) {
      const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
      const clampedWet = clamp(vehicleWetness, 0, 1);
      const clampedRain = clamp(rainActive, 0, 1);

      // 1. Rotate steering wheel smoothly with steering input (+steerAngle = turn left = +Z CCW looking -Z)
      const wheelRot = clamp(steerAngle * 3.85, -2.4, 2.4);
      steeringSpinPivot.rotation.z = wheelRot;

      if (nativeSteeringNode && nativeBaseQuat) {
        tmpSteerQuat.setFromAxisAngle(zAxis, wheelRot);
        nativeSteeringNode.quaternion.copy(nativeBaseQuat).multiply(tmpSteerQuat);
      }

      cockpitWheelGroup.visible =
        isCockpitView && (!nativeSteeringNode || hasDetailedCabinInsert);
      gaugeGlowMat.emissiveIntensity = headlightsOn || nightFactor > 0.35 ? 0.92 : 0.42;

      // 2. Drive synchronized 3D windshield wipers + rain-clearing arc shader during مطر / wet glass
      const wipersNeedSweep = clampedRain > 0.05 || clampedWet > 0.14;
      if (wipersNeedSweep) {
        const speed = 1.65 + clampedRain * 1.45;
        wiperCyclePhase += safeDt * speed;
      } else {
        const mod = wiperCyclePhase % (Math.PI * 2);
        if (mod > 0.04 && mod < Math.PI * 2 - 0.04) {
          wiperCyclePhase += safeDt * 2.4;
          if (wiperCyclePhase % (Math.PI * 2) < mod) {
            wiperCyclePhase = 0;
          }
        } else {
          wiperCyclePhase = 0;
        }
      }

      const sweepNorm =
        wipersNeedSweep || wiperCyclePhase > 0.01 ? 0.5 - 0.5 * Math.cos(wiperCyclePhase) : 0;
      const sweepDir = sweepNorm >= prevSweep ? 1 : -1;
      prevSweep = sweepNorm;

      // Sweep both 3D blades across ~118 deg arc (0.14 rad parked -> 2.18 rad full sweep)
      const bladeAngle = 0.14 + sweepNorm * 2.04;
      leftWiperPivot.rotation.z = bladeAngle;
      rightWiperPivot.rotation.z = bladeAngle;

      // 3. Animate micro-ripple normal distortion & wet clearcoat roughness directly on ALL detected glass materials
      const rippleScale = clampedWet * (isCockpitView ? 0.32 : 0.52);
      if (clampedWet > 0.01) {
        sharedNormalMap.offset.y = (sharedNormalMap.offset.y + safeDt * (0.08 + clampedRain * 0.28)) % 1;
      }
      for (const gm of glassMaterials) {
        if (gm.normalMap === sharedNormalMap) {
          gm.normalScale.set(rippleScale, rippleScale);
        }
        gm.roughness = Math.max(0.06, 0.2 - clampedWet * 0.13);
        if (gm instanceof THREE.MeshPhysicalMaterial) {
          gm.clearcoat = 0.32 + clampedWet * 0.62;
          gm.clearcoatRoughness = Math.max(0.05, 0.16 - clampedWet * 0.1);
        }
      }

      // 4. Update all glass raindrop/streak/wiper overlay shells (front windshield + side windows + rear/sunroof)
      const showRainFilm = clampedWet > 0.015;
      if (showRainFilm) {
        sharedUniforms.uTime.value = elapsedSeconds;
        sharedUniforms.uWetness.value = clampedWet;
        sharedUniforms.uRainActive.value = clampedRain;
        sharedUniforms.uWiperAngle.value = sweepNorm;
        sharedUniforms.uWiperSweepDir.value = sweepDir;
        sharedUniforms.uIsInterior.value = isCockpitView ? 1.0 : 0.0;
        sharedUniforms.uNightFactor.value = clamp(nightFactor, 0, 1);
        sharedUniforms.uHeadlightsOn.value = headlightsOn ? 1.0 : 0.0;
        sharedUniforms.uSpeedFactor.value = clamp(Math.abs(forwardSpeed) / 18, 0, 1);
      }
      for (const entry of attachedRainShells) {
        entry.shell.visible = showRainFilm;
      }
      if (fallbackRainMesh) {
        fallbackRainMesh.visible = showRainFilm;
      }
    },
    dispose() {
      for (const entry of attachedRainShells) {
        entry.parent.remove(entry.shell);
      }
      for (const gm of glassMaterials) {
        gm.dispose();
      }
      for (const d of disposables) d.dispose();
    },
  };
}
