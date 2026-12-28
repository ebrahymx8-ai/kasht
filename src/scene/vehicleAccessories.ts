import * as THREE from 'three';

export type HeadlightMode = 'off' | 'low' | 'high';
export type BlinkerMode = 'off' | 'left' | 'right' | 'hazard';

export interface VehicleAccessoryState {
  headlights: HeadlightMode;
  blinker: BlinkerMode;
  hoodOpen: boolean;
  trunkOpen: boolean;
  doorFLOpen: boolean;
  doorFROpen: boolean;
}

export function createDefaultAccessoryState(): VehicleAccessoryState {
  return {
    headlights: 'off',
    blinker: 'off',
    hoodOpen: false,
    trunkOpen: false,
    doorFLOpen: false,
    doorFROpen: false,
  };
}

export interface SplitWheelCorner {
  meshes: THREE.Mesh[];
  center: THREE.Vector3;
  box: THREE.Box3;
}

/**
 * Splits merged multi-wheel GLB meshes (such as `2021_ram_1500_trx.glb` and `defender_130.glb`
 * where all 4 tires & rims live inside shared geometries) into 4 independent corner meshes
 * `[FL, FR, RL, RR]` in `stagedGroup` space, preserving 100% of the ORIGINAL GLB rim/tire
 * geometry, normals, UVs, and materials (zero placeholder discs!).
 */
export function splitMergedGlbWheelsIntoFourCorners(
  stagedGroup: THREE.Group,
  alignGroup: THREE.Group,
  carBounds: THREE.Box3,
): SplitWheelCorner[] | null {
  stagedGroup.updateMatrixWorld(true);
  const invStaged = new THREE.Matrix4().copy(stagedGroup.matrixWorld).invert();
  const carCenter = carBounds.getCenter(new THREE.Vector3());
  const carSize = carBounds.getSize(new THREE.Vector3());

  const candidateMeshes: THREE.Mesh[] = [];

  alignGroup.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || !node.visible) return;
    const name = node.name.toLowerCase();
    if (
      name.includes('spare') ||
      name.includes('steering') ||
      name.includes('arch') ||
      name.includes('fender') ||
      name.includes('body') ||
      name.includes('bumper') ||
      name.includes('door') ||
      name.includes('window') ||
      name.includes('caliper') ||
      name.includes('calliper') ||
      name.includes('mudflap') ||
      name.includes('bonnet')
    ) {
      return;
    }

    const nameMatches =
      /^(?:tyre|tire|blk_rim|wheel_rim)[_\-\s]?\d*$/i.test(node.name) ||
      /^\[?wheel[_\-\s]?[a-z0-9\]_]*$/i.test(node.name) ||
      /^hub_(?:lf|rf|lr|rr)/i.test(node.name) ||
      /20-?inch|diamond\s*turned|style\s*5095/i.test(name) ||
      /(?:_|^)(?:wheel\d*[a-z]?|3dwheel\d*[a-z]?|tire\d*|tyre\d*|rim\d*)(?:_|$)/i.test(name);

    const mats = Array.isArray(node.material) ? node.material : [node.material];
    const matMatches = mats.some((m) => {
      const mn = m.name.toLowerCase();
      if (
        mn.includes('caliper') ||
        mn.includes('calliper') ||
        mn.includes('steering') ||
        mn.includes('spare') ||
        mn.includes('arch')
      ) {
        return false;
      }
      return /(?:3dwheel|wheel\d*[a-z]?|tyrewall|tire|tyre|blk_rim|wheel_rim|rimmi)/i.test(mn);
    });

    if (nameMatches || matMatches) {
      candidateMeshes.push(node);
    }
  });

  if (candidateMeshes.length === 0) return null;

  const cornerMeshes: [THREE.Mesh[], THREE.Mesh[], THREE.Mesh[], THREE.Mesh[]] = [[], [], [], []];
  const cornerBoxes: [THREE.Box3, THREE.Box3, THREE.Box3, THREE.Box3] = [
    new THREE.Box3(),
    new THREE.Box3(),
    new THREE.Box3(),
    new THREE.Box3(),
  ];

  const meshToStaged = new THREE.Matrix4();
  const normalMat = new THREE.Matrix3();
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const nA = new THREE.Vector3();

  for (const srcMesh of candidateMeshes) {
    const srcGeo = srcMesh.geometry;
    const posAttr = srcGeo.getAttribute('position');
    if (!posAttr || posAttr.count < 3) continue;

    meshToStaged.multiplyMatrices(invStaged, srcMesh.matrixWorld);
    normalMat.getNormalMatrix(meshToStaged);
    const normAttr = srcGeo.getAttribute('normal');
    const uvAttr = srcGeo.getAttribute('uv');
    const idxAttr = srcGeo.index;
    const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
    if (triCount === 0) continue;

    // Preserve multi-material groups if present by mapping triangle index -> materialIndex
    const groups =
      srcGeo.groups && srcGeo.groups.length > 0
        ? srcGeo.groups
        : [{ start: 0, count: triCount * 3, materialIndex: 0 }];

    // Bucket triangles per [quadrant 0..3][materialIndex]
    const buckets: Array<Map<number, { pos: number[]; norm: number[]; uv: number[] }>> = [
      new Map(),
      new Map(),
      new Map(),
      new Map(),
    ];

    for (const grp of groups) {
      const matIdx = grp.materialIndex ?? 0;
      const startTri = Math.floor(grp.start / 3);
      const endTri = Math.min(triCount, Math.floor((grp.start + grp.count) / 3));

      for (let t = startTri; t < endTri; t++) {
        const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
        const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;

        vA.fromBufferAttribute(posAttr, i0).applyMatrix4(meshToStaged);
        vB.fromBufferAttribute(posAttr, i1).applyMatrix4(meshToStaged);
        vC.fromBufferAttribute(posAttr, i2).applyMatrix4(meshToStaged);

        const cx = (vA.x + vB.x + vC.x) / 3;
        const cy = (vA.y + vB.y + vC.y) / 3;
        const cz = (vA.z + vB.z + vC.z) / 3;

        // Skip stray upper-body or center-mounted spare triangles if any crept in
        if (cy > carCenter.y + carSize.y * 0.22) continue;

        const isRear = cz >= carCenter.z;
        const isRight = cx >= carCenter.x;
        const qi = (isRear ? 2 : 0) + (isRight ? 1 : 0);

        let entry = buckets[qi].get(matIdx);
        if (!entry) {
          entry = { pos: [], norm: [], uv: [] };
          buckets[qi].set(matIdx, entry);
        }

        entry.pos.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
        cornerBoxes[qi].expandByPoint(vA);
        cornerBoxes[qi].expandByPoint(vB);
        cornerBoxes[qi].expandByPoint(vC);

        if (normAttr) {
          for (const vi of [i0, i1, i2]) {
            nA.fromBufferAttribute(normAttr, vi).applyMatrix3(normalMat).normalize();
            entry.norm.push(nA.x, nA.y, nA.z);
          }
        }
        if (uvAttr) {
          for (const vi of [i0, i1, i2]) {
            entry.uv.push(uvAttr.getX(vi), uvAttr.getY(vi));
          }
        }
      }
    }

    const srcMats = Array.isArray(srcMesh.material) ? srcMesh.material : [srcMesh.material];
    let createdAnyForMesh = false;

    for (let qi = 0; qi < 4; qi++) {
      for (const [matIdx, data] of buckets[qi].entries()) {
        if (data.pos.length < 9) continue;
        const slicedGeo = new THREE.BufferGeometry();
        slicedGeo.setAttribute('position', new THREE.Float32BufferAttribute(data.pos, 3));
        if (data.norm.length === data.pos.length) {
          slicedGeo.setAttribute('normal', new THREE.Float32BufferAttribute(data.norm, 3));
        } else {
          slicedGeo.computeVertexNormals();
        }
        if (data.uv.length === (data.pos.length / 3) * 2) {
          slicedGeo.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
        }

        const mat = srcMats[matIdx] ?? srcMats[0];
        const slicedMesh = new THREE.Mesh(slicedGeo, mat);
        slicedMesh.name = `${srcMesh.name}_corner_${qi}`;
        slicedMesh.castShadow = true;
        slicedMesh.receiveShadow = true;
        cornerMeshes[qi].push(slicedMesh);
        createdAnyForMesh = true;
      }
    }

    if (createdAnyForMesh) {
      srcMesh.visible = false;
    }
  }

  // Validate all 4 corners have valid original wheel geometry & proper axle/track separation
  for (let qi = 0; qi < 4; qi++) {
    if (cornerMeshes[qi].length === 0 || cornerBoxes[qi].isEmpty()) {
      // Restore originals if split was incomplete
      for (const m of candidateMeshes) m.visible = true;
      for (let k = 0; k < 4; k++) {
        for (const sm of cornerMeshes[k]) sm.geometry.dispose();
      }
      return null;
    }
  }

  const corners: SplitWheelCorner[] = [];
  for (let qi = 0; qi < 4; qi++) {
    corners.push({
      meshes: cornerMeshes[qi],
      center: cornerBoxes[qi].getCenter(new THREE.Vector3()),
      box: cornerBoxes[qi],
    });
  }

  const frontZ = (corners[0].center.z + corners[1].center.z) * 0.5;
  const rearZ = (corners[2].center.z + corners[3].center.z) * 0.5;
  const trackFront = Math.abs(corners[1].center.x - corners[0].center.x);
  if (Math.abs(rearZ - frontZ) < carSize.z * 0.25 || trackFront < carSize.x * 0.35) {
    for (const m of candidateMeshes) m.visible = true;
    for (let k = 0; k < 4; k++) {
      for (const sm of cornerMeshes[k]) sm.geometry.dispose();
    }
    return null;
  }

  return corners;
}

export interface VehicleLightsRig {
  group: THREE.Group;
  update(
    acc: VehicleAccessoryState,
    braking: boolean,
    reversing: boolean,
    elapsedSeconds: number,
  ): void;
  dispose(): void;
}

let cachedLensGlowTex: THREE.CanvasTexture | null = null;

function getSoftLensGlowTexture(): THREE.CanvasTexture {
  if (cachedLensGlowTex) return cachedLensGlowTex;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    grad.addColorStop(0.38, 'rgba(255, 255, 255, 0.52)');
    grad.addColorStop(0.74, 'rgba(255, 255, 255, 0.14)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedLensGlowTex = tex;
  return tex;
}

/**
 * Builds vehicle lighting & blinker/hazard rig (headlights off/low/high with clamped SpotLights,
 * tail/brake lights, white reverse lights, and left/right/hazard amber blinkers with 1.5 Hz cadence).
 * Zero floating/protruding bumper bars: drives native GLB light meshes when present and seats
 * soft radial optical lens glows flush INSIDE the vehicle's `Box3` housing bounds (hidden when off).
 */
export function buildVehicleLightsRig(
  parent: THREE.Object3D,
  bounds: THREE.Box3,
  nativeModel: THREE.Object3D | null,
  enableSpotlights = true,
): VehicleLightsRig {
  const group = new THREE.Group();
  group.name = '__vehicle_lights_rig__';
  parent.add(group);

  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  // Seat optical glow anchors flush INSIDE the vehicle's housing Box3 (never protruding off bumper corners!)
  const frontZ = bounds.min.z + Math.min(0.08, size.z * 0.018);
  const rearZ = bounds.max.z - Math.min(0.08, size.z * 0.018);
  const lampX = Math.max(0.48, size.x * 0.31);
  const blinkX = Math.max(0.56, size.x * 0.36);
  const frontLampY = bounds.min.y + size.y * 0.45;
  const rearLampY = bounds.min.y + size.y * 0.48;

  const disposables: Array<{ dispose(): void }> = [];
  const glowTex = getSoftLensGlowTexture();

  const makeLensSpriteMat = (hex: string): THREE.SpriteMaterial => {
    const m = new THREE.SpriteMaterial({
      map: glowTex,
      color: hex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    disposables.push(m);
    return m;
  };

  const headGlowMat = makeLensSpriteMat('#ffefd0');
  const tailGlowMat = makeLensSpriteMat('#ff2424');
  const revGlowMat = makeLensSpriteMat('#edf5ff');
  const leftBlinkGlowMat = makeLensSpriteMat('#ff9814');
  const rightBlinkGlowMat = makeLensSpriteMat('#ff9814');

  const headGlows: THREE.Sprite[] = [];
  const tailGlows: THREE.Sprite[] = [];
  const revGlows: THREE.Sprite[] = [];
  const leftBlinkGlows: THREE.Sprite[] = [];
  const rightBlinkGlows: THREE.Sprite[] = [];

  for (const side of [-1, 1]) {
    const hl = new THREE.Sprite(headGlowMat);
    hl.position.set(center.x + side * lampX, frontLampY, frontZ);
    hl.scale.set(0.36, 0.22, 1);
    hl.visible = false;
    group.add(hl);
    headGlows.push(hl);

    const tl = new THREE.Sprite(tailGlowMat);
    tl.position.set(center.x + side * lampX, rearLampY, rearZ);
    tl.scale.set(0.34, 0.2, 1);
    tl.visible = false;
    group.add(tl);
    tailGlows.push(tl);

    const rev = new THREE.Sprite(revGlowMat);
    rev.position.set(center.x + side * (lampX - 0.12), rearLampY - 0.05, rearZ);
    rev.scale.set(0.22, 0.16, 1);
    rev.visible = false;
    group.add(rev);
    revGlows.push(rev);

    const bMat = side < 0 ? leftBlinkGlowMat : rightBlinkGlowMat;
    const bList = side < 0 ? leftBlinkGlows : rightBlinkGlows;

    const fBlk = new THREE.Sprite(bMat);
    fBlk.position.set(center.x + side * blinkX, frontLampY - 0.02, frontZ + 0.03);
    fBlk.scale.set(0.26, 0.2, 1);
    fBlk.visible = false;
    group.add(fBlk);
    bList.push(fBlk);

    const rBlk = new THREE.Sprite(bMat);
    rBlk.position.set(center.x + side * blinkX, rearLampY + 0.01, rearZ - 0.03);
    rBlk.scale.set(0.26, 0.2, 1);
    rBlk.visible = false;
    group.add(rBlk);
    bList.push(rBlk);
  }

  // Clamped real spotlights for low/high beam headlights (only on active local vehicle to protect GPU budget)
  const spots: THREE.SpotLight[] = [];
  const spotTargets: THREE.Object3D[] = [];
  let brakePoint: THREE.PointLight | null = null;
  let reversePoint: THREE.PointLight | null = null;
  let leftBlinkPoint: THREE.PointLight | null = null;
  let rightBlinkPoint: THREE.PointLight | null = null;

  if (enableSpotlights) {
    for (const side of [-1, 1]) {
      const spot = new THREE.SpotLight('#fff1d6', 0, 42, 0.58, 0.65, 1.5);
      spot.castShadow = false;
      spot.position.set(center.x + side * lampX, frontLampY + 0.03, bounds.min.z + 0.02);
      const target = new THREE.Object3D();
      target.position.set(center.x + side * (lampX * 0.7), frontLampY - 1.35, bounds.min.z - 18);
      group.add(spot, target);
      spot.target = target;
      spots.push(spot);
      spotTargets.push(target);
    }

    brakePoint = new THREE.PointLight('#ff2020', 0, 5.2, 1.8);
    brakePoint.position.set(center.x, rearLampY, bounds.max.z + 0.14);
    group.add(brakePoint);

    reversePoint = new THREE.PointLight('#edf4ff', 0, 7.2, 1.7);
    reversePoint.position.set(center.x, rearLampY - 0.06, bounds.max.z + 0.18);
    group.add(reversePoint);

    leftBlinkPoint = new THREE.PointLight('#ff9a18', 0, 4.8, 1.8);
    leftBlinkPoint.position.set(center.x - blinkX - 0.05, frontLampY, center.z);
    rightBlinkPoint = new THREE.PointLight('#ff9a18', 0, 4.8, 1.8);
    rightBlinkPoint.position.set(center.x + blinkX + 0.05, frontLampY, center.z);
    group.add(leftBlinkPoint, rightBlinkPoint);
  }

  // Clone & bind native GLB emissive light meshes when present (never mutating shared cached GLB materials)
  const nativeHeadMats: THREE.MeshStandardMaterial[] = [];
  const nativeBrakeMats: THREE.MeshStandardMaterial[] = [];
  const nativeRevMats: THREE.MeshStandardMaterial[] = [];
  const nativeBlinkMats: THREE.MeshStandardMaterial[] = [];

  if (nativeModel) {
    const clonedByUuid = new Map<string, THREE.MeshStandardMaterial>();
    nativeModel.traverse((n) => {
      if (!(n instanceof THREE.Mesh)) return;
      const nn = n.name.toLowerCase();
      const srcMats = Array.isArray(n.material) ? n.material : [n.material];
      let replaced = false;
      const nextMats = srcMats.map((m) => {
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        const mn = m.name.toLowerCase();
        let targetList: THREE.MeshStandardMaterial[] | null = null;
        if (/headlight|front_light/i.test(nn) || /headlight/i.test(mn)) {
          targetList = nativeHeadMats;
        } else if (/brakelight|break_light|taillight/i.test(nn) || /brakelight|taillight/i.test(mn)) {
          targetList = nativeBrakeMats;
        } else if (/reversinglight|reverse_light/i.test(nn)) {
          targetList = nativeRevMats;
        } else if (/indicator|blinker|turn_signal/i.test(nn) || /indicator/i.test(mn)) {
          targetList = nativeBlinkMats;
        }
        if (!targetList) return m;

        let copy = clonedByUuid.get(m.uuid);
        if (!copy) {
          copy = m.clone();
          clonedByUuid.set(m.uuid, copy);
          targetList.push(copy);
          disposables.push(copy);
        }
        replaced = true;
        return copy;
      });
      if (replaced) {
        n.material = Array.isArray(n.material) ? nextMats : nextMats[0];
      }
    });
  }

  return {
    group,
    update(acc, braking, reversing, elapsedSeconds) {
      // 1. Headlights (Off / Low / High) — clamped cleanly for ACESFilmicToneMapping
      const hlOn = acc.headlights !== 'off';
      const hlOpacity = acc.headlights === 'high' ? 0.72 : acc.headlights === 'low' ? 0.46 : 0;
      headGlowMat.opacity = hlOpacity;
      headGlowMat.color.set(acc.headlights === 'high' ? '#ffffff' : '#ffefd0');
      for (const s of headGlows) s.visible = hlOn;

      const spotPower = acc.headlights === 'high' ? 10.5 : acc.headlights === 'low' ? 5.2 : 0;
      const spotDist = acc.headlights === 'high' ? 62 : 36;
      const spotAngle = acc.headlights === 'high' ? 0.68 : 0.56;
      const aimY = acc.headlights === 'high' ? frontLampY - 0.35 : frontLampY - 1.55;
      const aimZ = acc.headlights === 'high' ? bounds.min.z - 26 : bounds.min.z - 16;

      for (let i = 0; i < spots.length; i++) {
        spots[i].intensity = spotPower;
        spots[i].distance = spotDist;
        spots[i].angle = spotAngle;
        spots[i].color.set(acc.headlights === 'high' ? '#ffffff' : '#ffefd0');
        spotTargets[i].position.y = aimY;
        spotTargets[i].position.z = aimZ;
      }

      const nativeHlEmit = acc.headlights === 'high' ? 1.85 : acc.headlights === 'low' ? 1.15 : 0.04;
      for (const m of nativeHeadMats) {
        m.emissive.set(acc.headlights === 'high' ? '#ffffff' : '#ffefd0');
        m.emissiveIntensity = nativeHlEmit;
      }

      // 2. Tail & Brake lights
      const tailActive = braking || hlOn;
      tailGlowMat.opacity = braking ? 0.74 : hlOn ? 0.34 : 0;
      for (const s of tailGlows) s.visible = tailActive;
      if (brakePoint) {
        brakePoint.intensity = braking ? 1.75 : hlOn ? 0.32 : 0;
      }
      const nativeTailEmit = braking ? 1.9 : hlOn ? 0.65 : 0.05;
      for (const m of nativeBrakeMats) {
        m.emissive.set('#ff1e1e');
        m.emissiveIntensity = nativeTailEmit;
      }

      // 3. Reverse lights
      revGlowMat.opacity = reversing ? 0.68 : 0;
      for (const s of revGlows) s.visible = reversing;
      if (reversePoint) {
        reversePoint.intensity = reversing ? 1.85 : 0;
      }
      for (const m of nativeRevMats) {
        m.emissive.set('#eef6ff');
        m.emissiveIntensity = reversing ? 1.75 : 0.04;
      }

      // 4. Blinkers & Hazards (crisp 1.5 Hz automotive flasher cadence, hidden cleanly when off)
      const blinkOn = Math.floor(elapsedSeconds * 3.0) % 2 === 0;
      const leftActive = (acc.blinker === 'left' || acc.blinker === 'hazard') && blinkOn;
      const rightActive = (acc.blinker === 'right' || acc.blinker === 'hazard') && blinkOn;

      leftBlinkGlowMat.opacity = leftActive ? 0.78 : 0;
      rightBlinkGlowMat.opacity = rightActive ? 0.78 : 0;
      for (const s of leftBlinkGlows) s.visible = leftActive;
      for (const s of rightBlinkGlows) s.visible = rightActive;

      if (leftBlinkPoint) leftBlinkPoint.intensity = leftActive ? 1.55 : 0;
      if (rightBlinkPoint) rightBlinkPoint.intensity = rightActive ? 1.55 : 0;

      const anyBlinkActive = leftActive || rightActive;
      for (const m of nativeBlinkMats) {
        m.emissive.set('#ff9814');
        m.emissiveIntensity = anyBlinkActive ? 1.85 : 0.04;
      }
    },
    dispose() {
      parent.remove(group);
      for (const d of disposables) d.dispose();
    },
  };
}

interface HingedPanelSlot {
  /** Native GLB hinge pivot if real sub-meshes exist; null on merged-shell GLBs (no flat slab fallbacks!) */
  pivot: THREE.Group | null;
  axis: 'x' | 'y';
  openAngleRad: number;
  currentProgress: number;
}

export interface VehiclePanelsRig {
  update(acc: VehicleAccessoryState, dt: number): void;
  setPaintColor(hex: string): void;
  /** Returns local-space stand position just outside the driver's door (for enter/exit animation) */
  getDriverDoorStandLocalPos(out: THREE.Vector3): THREE.Vector3;
  getDriverDoorProgress(): number;
  dispose(): void;
}

/**
 * Wires openable Hood (الكبوت), Trunk/Tailgate (الشنطة), and Front Doors (الأبواب) with smooth
 * damped hinge pivots ONLY for real matched GLB sub-meshes (e.g. Land Cruiser 300, F-150 Raptor).
 * Never spawns flat procedural Box/Plane slabs on merged-shell GLBs while keeping door-ajar HUD
 * state, Firestore sync, and smooth enter/exit transitions working cleanly across every vehicle.
 */
export function buildVehiclePanelsRig(
  stagedGroup: THREE.Group,
  alignGroup: THREE.Group | null,
  bounds: THREE.Box3,
  _initialPaintHex: string,
  isPickup: boolean,
): VehiclePanelsRig {
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());

  const attachNativePanel = (
    nodes: THREE.Object3D[],
    hingeMode: 'hood' | 'trunk_suv' | 'trunk_pickup' | 'door_fl' | 'door_fr',
  ): HingedPanelSlot | null => {
    if (nodes.length === 0) return null;
    stagedGroup.updateMatrixWorld(true);
    const invStaged = new THREE.Matrix4().copy(stagedGroup.matrixWorld).invert();
    const box = new THREE.Box3();
    for (const n of nodes) {
      const nb = new THREE.Box3().setFromObject(n);
      if (!nb.isEmpty()) {
        nb.applyMatrix4(invStaged);
        box.union(nb);
      }
    }
    if (box.isEmpty()) return null;
    const bSize = box.getSize(new THREE.Vector3());
    if (bSize.length() < 0.35) return null;

    const pivot = new THREE.Group();
    pivot.name = `__panel_pivot_${hingeMode}__`;
    let axis: 'x' | 'y' = 'x';
    let openAngleRad = 0;

    if (hingeMode === 'hood') {
      pivot.position.set((box.min.x + box.max.x) * 0.5, box.max.y, box.max.z);
      axis = 'x';
      openAngleRad = 0.62;
    } else if (hingeMode === 'trunk_suv') {
      pivot.position.set((box.min.x + box.max.x) * 0.5, box.max.y, box.min.z + bSize.z * 0.2);
      axis = 'x';
      openAngleRad = -0.78;
    } else if (hingeMode === 'trunk_pickup') {
      pivot.position.set((box.min.x + box.max.x) * 0.5, box.min.y, box.max.z);
      axis = 'x';
      openAngleRad = 1.18;
    } else if (hingeMode === 'door_fl') {
      pivot.position.set(box.min.x + 0.03, (box.min.y + box.max.y) * 0.5, box.min.z + 0.03);
      axis = 'y';
      openAngleRad = -0.98;
    } else {
      pivot.position.set(box.max.x - 0.03, (box.min.y + box.max.y) * 0.5, box.min.z + 0.03);
      axis = 'y';
      openAngleRad = 0.98;
    }

    stagedGroup.add(pivot);
    stagedGroup.updateMatrixWorld(true);
    for (const n of nodes) {
      pivot.attach(n);
    }

    return {
      pivot,
      axis,
      openAngleRad,
      currentProgress: 0,
    };
  };

  const makeVirtualSlot = (): HingedPanelSlot => ({
    pivot: null,
    axis: 'y',
    openAngleRad: 0,
    currentProgress: 0,
  });

  // Discover real native GLB panel sub-meshes (e.g. Land Cruiser 300 SK_Door_FL/FR/SK_Hood/SK_Trunk, Raptor doors)
  const nativeHood: THREE.Object3D[] = [];
  const nativeTrunk: THREE.Object3D[] = [];
  const nativeDoorFL: THREE.Object3D[] = [];
  const nativeDoorFR: THREE.Object3D[] = [];

  if (alignGroup) {
    const isDescendantOfAny = (n: THREE.Object3D, list: THREE.Object3D[]): boolean => {
      let p = n.parent;
      while (p) {
        if (list.includes(p)) return true;
        p = p.parent;
      }
      return false;
    };

    alignGroup.traverse((node) => {
      if (!node.visible || !(node instanceof THREE.Mesh)) return;
      const nm = node.name.toLowerCase();
      if (nm.includes('decal') || nm.includes('plate') || nm.includes('wheel')) return;

      if (/(?:sk_hood|bonnet|^hood)/i.test(nm) && !isDescendantOfAny(node, nativeHood)) {
        nativeHood.push(node);
      } else if (
        /(?:sk_trunk|tailgate|^trunk|^boot|rear_hatch)/i.test(nm) &&
        !isDescendantOfAny(node, nativeTrunk)
      ) {
        nativeTrunk.push(node);
      } else if (
        /(?:sk_door_fl|door_dside_f|door_fl|door_lf|front_left_door)/i.test(nm) &&
        !isDescendantOfAny(node, nativeDoorFL)
      ) {
        nativeDoorFL.push(node);
      } else if (
        /(?:sk_door_fr|door_pside_f|door_fr|door_rf|front_right_door)/i.test(nm) &&
        !isDescendantOfAny(node, nativeDoorFR)
      ) {
        nativeDoorFR.push(node);
      }
    });
  }

  const hoodSlot = attachNativePanel(nativeHood, 'hood') ?? makeVirtualSlot();
  const trunkSlot =
    attachNativePanel(nativeTrunk, isPickup ? 'trunk_pickup' : 'trunk_suv') ?? makeVirtualSlot();
  const doorFLSlot = attachNativePanel(nativeDoorFL, 'door_fl') ?? makeVirtualSlot();
  const doorFRSlot = attachNativePanel(nativeDoorFR, 'door_fr') ?? makeVirtualSlot();

  const slots: Array<{
    key: keyof Pick<VehicleAccessoryState, 'hoodOpen' | 'trunkOpen' | 'doorFLOpen' | 'doorFROpen'>;
    slot: HingedPanelSlot;
  }> = [
    { key: 'hoodOpen', slot: hoodSlot },
    { key: 'trunkOpen', slot: trunkSlot },
    { key: 'doorFLOpen', slot: doorFLSlot },
    { key: 'doorFROpen', slot: doorFRSlot },
  ];

  // Driver door exterior stand offset in stagedGroup local space (just outside front-left door)
  const driverStandLocal = new THREE.Vector3(
    center.x - size.x * 0.5 - 0.85,
    bounds.min.y,
    center.z - size.z * 0.03,
  );

  return {
    update(acc, dt) {
      const alpha = 1 - Math.exp(-8.5 * Math.max(dt, 0.001));
      for (const item of slots) {
        const target = acc[item.key] ? 1 : 0;
        const s = item.slot;
        s.currentProgress += (target - s.currentProgress) * alpha;
        if (Math.abs(target - s.currentProgress) < 0.004) {
          s.currentProgress = target;
        }
        if (s.pivot) {
          const angle = s.currentProgress * s.openAngleRad;
          if (s.axis === 'x') {
            s.pivot.rotation.x = angle;
          } else {
            s.pivot.rotation.y = angle;
          }
        }
      }
    },
    setPaintColor(_hex: string) {
      // No procedural slab panels exist; native GLB panels already inherit vehicle paint customization
    },
    getDriverDoorStandLocalPos(out: THREE.Vector3) {
      return out.copy(driverStandLocal);
    },
    getDriverDoorProgress() {
      return doorFLSlot.currentProgress;
    },
    dispose() {
      // Native panel meshes stay owned by stagedGroup
    },
  };
}
