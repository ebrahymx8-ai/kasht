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

/**
 * Builds vehicle lighting & blinker/hazard rig (headlights off/low/high with clamped SpotLights,
 * tail/brake lights, white reverse lights, and left/right/hazard amber blinkers with 1.5 Hz cadence)
 * cleanly aligned to the normalized vehicle bounding box.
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
  const frontZ = bounds.min.z - 0.015;
  const rearZ = bounds.max.z + 0.015;
  const lampX = Math.max(0.55, size.x * 0.35);
  const blinkX = Math.max(0.68, size.x * 0.43);
  const frontLampY = bounds.min.y + size.y * 0.46;
  const rearLampY = bounds.min.y + size.y * 0.48;

  const disposables: Array<{ dispose(): void }> = [];

  const headlightMat = new THREE.MeshStandardMaterial({
    color: '#e8e4da',
    emissive: '#fff2d6',
    emissiveIntensity: 0.06,
    roughness: 0.2,
    metalness: 0.1,
  });
  const tailMat = new THREE.MeshStandardMaterial({
    color: '#6b1414',
    emissive: '#ff1e1e',
    emissiveIntensity: 0.1,
    roughness: 0.25,
    metalness: 0.08,
  });
  const reverseMat = new THREE.MeshStandardMaterial({
    color: '#d8dee6',
    emissive: '#eef6ff',
    emissiveIntensity: 0.04,
    roughness: 0.22,
    metalness: 0.08,
  });
  const leftBlinkMat = new THREE.MeshStandardMaterial({
    color: '#9e5c10',
    emissive: '#ff9914',
    emissiveIntensity: 0.04,
    roughness: 0.24,
    metalness: 0.08,
  });
  const rightBlinkMat = new THREE.MeshStandardMaterial({
    color: '#9e5c10',
    emissive: '#ff9914',
    emissiveIntensity: 0.04,
    roughness: 0.24,
    metalness: 0.08,
  });
  disposables.push(headlightMat, tailMat, reverseMat, leftBlinkMat, rightBlinkMat);

  const hlGeo = new THREE.BoxGeometry(0.26, 0.09, 0.04);
  const tlGeo = new THREE.BoxGeometry(0.28, 0.09, 0.04);
  const revGeo = new THREE.BoxGeometry(0.14, 0.065, 0.04);
  const blkGeo = new THREE.BoxGeometry(0.13, 0.075, 0.045);
  disposables.push(hlGeo, tlGeo, revGeo, blkGeo);

  // Subtle front headlight glow lenses + rear tail/brake/reverse + 4 corner amber blinkers
  for (const side of [-1, 1]) {
    const hl = new THREE.Mesh(hlGeo, headlightMat);
    hl.position.set(center.x + side * lampX, frontLampY, frontZ);
    hl.userData.isCabinDetail = true;
    group.add(hl);

    const tl = new THREE.Mesh(tlGeo, tailMat);
    tl.position.set(center.x + side * lampX, rearLampY, rearZ);
    tl.userData.isCabinDetail = true;
    group.add(tl);

    const rev = new THREE.Mesh(revGeo, reverseMat);
    rev.position.set(center.x + side * (lampX - 0.16), rearLampY - 0.075, rearZ);
    rev.userData.isCabinDetail = true;
    group.add(rev);

    const bMat = side < 0 ? leftBlinkMat : rightBlinkMat;
    const fBlk = new THREE.Mesh(blkGeo, bMat);
    fBlk.position.set(center.x + side * blinkX, frontLampY - 0.02, frontZ + 0.04);
    fBlk.userData.isCabinDetail = true;
    group.add(fBlk);

    const rBlk = new THREE.Mesh(blkGeo, bMat);
    rBlk.position.set(center.x + side * blinkX, rearLampY + 0.02, rearZ - 0.02);
    rBlk.userData.isCabinDetail = true;
    group.add(rBlk);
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
      spot.position.set(center.x + side * lampX, frontLampY + 0.04, frontZ - 0.08);
      const target = new THREE.Object3D();
      target.position.set(center.x + side * (lampX * 0.7), frontLampY - 1.35, frontZ - 18);
      group.add(spot, target);
      spot.target = target;
      spots.push(spot);
      spotTargets.push(target);
    }

    brakePoint = new THREE.PointLight('#ff2020', 0, 5.5, 1.8);
    brakePoint.position.set(center.x, rearLampY, rearZ + 0.25);
    group.add(brakePoint);

    reversePoint = new THREE.PointLight('#edf4ff', 0, 7.5, 1.7);
    reversePoint.position.set(center.x, rearLampY - 0.08, rearZ + 0.3);
    group.add(reversePoint);

    leftBlinkPoint = new THREE.PointLight('#ff9a18', 0, 5.2, 1.8);
    leftBlinkPoint.position.set(center.x - blinkX - 0.15, frontLampY, center.z);
    rightBlinkPoint = new THREE.PointLight('#ff9a18', 0, 5.2, 1.8);
    rightBlinkPoint.position.set(center.x + blinkX + 0.15, frontLampY, center.z);
    group.add(leftBlinkPoint, rightBlinkPoint);
  }

  // Optionally boost native GLB emissive light meshes when present
  const nativeHeadMats: THREE.MeshStandardMaterial[] = [];
  const nativeBrakeMats: THREE.MeshStandardMaterial[] = [];
  const nativeRevMats: THREE.MeshStandardMaterial[] = [];

  if (nativeModel) {
    const seen = new Set<THREE.Material>();
    nativeModel.traverse((n) => {
      if (!(n instanceof THREE.Mesh)) return;
      const nn = n.name.toLowerCase();
      const mats = Array.isArray(n.material) ? n.material : [n.material];
      for (const m of mats) {
        if (!(m instanceof THREE.MeshStandardMaterial) || seen.has(m)) continue;
        const mn = m.name.toLowerCase();
        if (/headlight|front_light/i.test(nn) || /headlight/i.test(mn)) {
          seen.add(m);
          nativeHeadMats.push(m);
        } else if (/brakelight|break_light|taillight/i.test(nn) || /brakelight|taillight/i.test(mn)) {
          seen.add(m);
          nativeBrakeMats.push(m);
        } else if (/reversinglight|reverse_light/i.test(nn)) {
          seen.add(m);
          nativeRevMats.push(m);
        }
      }
    });
  }

  return {
    group,
    update(acc, braking, reversing, elapsedSeconds) {
      // 1. Headlights (Off / Low / High) — clamped cleanly for ACESFilmicToneMapping
      const hlIntensity = acc.headlights === 'high' ? 2.6 : acc.headlights === 'low' ? 1.65 : 0.06;
      headlightMat.emissiveIntensity = hlIntensity;
      headlightMat.emissive.set(acc.headlights === 'high' ? '#ffffff' : '#ffefd0');

      const spotPower = acc.headlights === 'high' ? 10.5 : acc.headlights === 'low' ? 5.2 : 0;
      const spotDist = acc.headlights === 'high' ? 62 : 36;
      const spotAngle = acc.headlights === 'high' ? 0.68 : 0.56;
      const aimY = acc.headlights === 'high' ? frontLampY - 0.35 : frontLampY - 1.55;
      const aimZ = acc.headlights === 'high' ? frontZ - 26 : frontZ - 16;

      for (let i = 0; i < spots.length; i++) {
        spots[i].intensity = spotPower;
        spots[i].distance = spotDist;
        spots[i].angle = spotAngle;
        spots[i].color.set(acc.headlights === 'high' ? '#ffffff' : '#ffefd0');
        spotTargets[i].position.y = aimY;
        spotTargets[i].position.z = aimZ;
      }

      for (const m of nativeHeadMats) {
        m.emissive.set(acc.headlights === 'high' ? '#ffffff' : '#ffefd0');
        m.emissiveIntensity = acc.headlights === 'off' ? 0.05 : hlIntensity * 0.75;
      }

      // 2. Tail & Brake lights
      const tailEmissive = braking ? 2.6 : acc.headlights !== 'off' ? 0.8 : 0.1;
      tailMat.emissiveIntensity = tailEmissive;
      if (brakePoint) {
        brakePoint.intensity = braking ? 1.8 : acc.headlights !== 'off' ? 0.35 : 0;
      }
      for (const m of nativeBrakeMats) {
        m.emissive.set('#ff1e1e');
        m.emissiveIntensity = tailEmissive * 0.75;
      }

      // 3. Reverse lights
      reverseMat.emissiveIntensity = reversing ? 2.4 : 0.04;
      if (reversePoint) {
        reversePoint.intensity = reversing ? 1.9 : 0;
      }
      for (const m of nativeRevMats) {
        m.emissive.set('#eef6ff');
        m.emissiveIntensity = reversing ? 2.0 : 0.04;
      }

      // 4. Blinkers & Hazards (crisp 1.5 Hz automotive flasher cadence)
      const blinkOn = Math.floor(elapsedSeconds * 3.0) % 2 === 0;
      const leftActive = (acc.blinker === 'left' || acc.blinker === 'hazard') && blinkOn;
      const rightActive = (acc.blinker === 'right' || acc.blinker === 'hazard') && blinkOn;

      leftBlinkMat.emissiveIntensity = leftActive ? 2.65 : 0.04;
      rightBlinkMat.emissiveIntensity = rightActive ? 2.65 : 0.04;
      if (leftBlinkPoint) leftBlinkPoint.intensity = leftActive ? 1.65 : 0;
      if (rightBlinkPoint) rightBlinkPoint.intensity = rightActive ? 1.65 : 0;
    },
    dispose() {
      parent.remove(group);
      for (const d of disposables) d.dispose();
    },
  };
}

interface HingedPanelSlot {
  pivot: THREE.Group;
  axis: 'x' | 'y';
  openAngleRad: number;
  currentProgress: number;
  isProceduralFallback: boolean;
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
 * damped hinge pivots: binds real GLB sub-meshes when present (e.g. Land Cruiser 300, F-150 Raptor)
 * and provides clean body-colored procedural hinge fallbacks for merged-shell GLBs so every car works.
 */
export function buildVehiclePanelsRig(
  stagedGroup: THREE.Group,
  alignGroup: THREE.Group | null,
  bounds: THREE.Box3,
  initialPaintHex: string,
  isPickup: boolean,
): VehiclePanelsRig {
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const disposables: Array<{ dispose(): void }> = [];
  const fallbackGroups: THREE.Group[] = [];

  const fallbackBodyMat = new THREE.MeshStandardMaterial({
    color: initialPaintHex,
    roughness: initialPaintHex === '#1a1a1a' ? 0.44 : 0.34,
    metalness: 0.24,
    envMapIntensity: 1.15,
  });
  const innerTrimMat = new THREE.MeshStandardMaterial({
    color: '#1b1d21',
    roughness: 0.78,
    metalness: 0.1,
  });
  const engineBlockMat = new THREE.MeshStandardMaterial({
    color: '#2a2d32',
    roughness: 0.62,
    metalness: 0.48,
  });
  disposables.push(fallbackBodyMat, innerTrimMat, engineBlockMat);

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
      // Hinge at rear edge of hood near windshield (max.z, max.y); lift front (-Z) up -> +X rotation!
      pivot.position.set((box.min.x + box.max.x) * 0.5, box.max.y, box.max.z);
      axis = 'x';
      openAngleRad = 0.66;
    } else if (hingeMode === 'trunk_suv') {
      // Hinge at upper roof edge of rear hatch (min.z/max.y); lift lower rear (+Z) up -> -X rotation!
      pivot.position.set((box.min.x + box.max.x) * 0.5, box.max.y, box.min.z + bSize.z * 0.2);
      axis = 'x';
      openAngleRad = -0.82;
    } else if (hingeMode === 'trunk_pickup') {
      // Hinge at bottom bed edge; fold rear (+Z) down -> +X rotation!
      pivot.position.set((box.min.x + box.max.x) * 0.5, box.min.y, box.max.z);
      axis = 'x';
      openAngleRad = 1.25;
    } else if (hingeMode === 'door_fl') {
      // Front-left (-X) door hinged at front A-pillar (min.z, min.x); swing rear (+Z) outward (-X) -> -Y rotation!
      pivot.position.set(box.min.x + 0.03, (box.min.y + box.max.y) * 0.5, box.min.z + 0.03);
      axis = 'y';
      openAngleRad = -1.06;
    } else {
      // Front-right (+X) door hinged at front A-pillar (min.z, max.x); swing rear (+Z) outward (+X) -> +Y rotation!
      pivot.position.set(box.max.x - 0.03, (box.min.y + box.max.y) * 0.5, box.min.z + 0.03);
      axis = 'y';
      openAngleRad = 1.06;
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
      isProceduralFallback: false,
    };
  };

  // Discover native GLB panel groups (e.g. Land Cruiser 300 SK_Door_FL/FR/SK_Hood/SK_Trunk, Raptor doors)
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

  const buildFallbackPanel = (
    hingeMode: 'hood' | 'trunk_suv' | 'trunk_pickup' | 'door_fl' | 'door_fr',
  ): HingedPanelSlot => {
    const pivot = new THREE.Group();
    pivot.name = `__panel_fallback_${hingeMode}__`;
    pivot.visible = false; // Hidden while closed so closed GLB silhouette stays 100% pristine!

    let axis: 'x' | 'y' = 'x';
    let openAngleRad = 0;

    if (hingeMode === 'hood') {
      const w = size.x * 0.72;
      const len = size.z * 0.28;
      const hingeZ = bounds.min.z + size.z * 0.32;
      const hingeY = bounds.min.y + size.y * 0.62;
      pivot.position.set(center.x, hingeY, hingeZ);
      axis = 'x';
      openAngleRad = 0.66;

      const panelGeo = new THREE.BoxGeometry(w, 0.045, len);
      const linerGeo = new THREE.BoxGeometry(w * 0.9, 0.02, len * 0.88);
      disposables.push(panelGeo, linerGeo);

      const panel = new THREE.Mesh(panelGeo, fallbackBodyMat);
      panel.position.set(0, 0.015, -len * 0.5);
      panel.castShadow = true;
      panel.userData.isCabinDetail = true;
      const liner = new THREE.Mesh(linerGeo, innerTrimMat);
      liner.position.set(0, -0.012, -len * 0.5);
      liner.userData.isCabinDetail = true;
      pivot.add(panel, liner);
    } else if (hingeMode === 'trunk_pickup') {
      const w = size.x * 0.84;
      const h = size.y * 0.28;
      pivot.position.set(center.x, bounds.min.y + size.y * 0.34, bounds.max.z - 0.02);
      axis = 'x';
      openAngleRad = 1.32;

      const gateGeo = new THREE.BoxGeometry(w, h, 0.06);
      const linerGeo = new THREE.BoxGeometry(w * 0.92, h * 0.88, 0.025);
      disposables.push(gateGeo, linerGeo);
      const gate = new THREE.Mesh(gateGeo, fallbackBodyMat);
      gate.position.set(0, h * 0.5, 0);
      gate.castShadow = true;
      gate.userData.isCabinDetail = true;
      const liner = new THREE.Mesh(linerGeo, innerTrimMat);
      liner.position.set(0, h * 0.5, -0.032);
      liner.userData.isCabinDetail = true;
      pivot.add(gate, liner);
    } else if (hingeMode === 'trunk_suv') {
      const w = size.x * 0.78;
      const h = size.y * 0.44;
      pivot.position.set(center.x, bounds.min.y + size.y * 0.88, bounds.max.z - 0.06);
      axis = 'x';
      openAngleRad = -0.86;

      const hatchGeo = new THREE.BoxGeometry(w, h, 0.055);
      const linerGeo = new THREE.BoxGeometry(w * 0.9, h * 0.86, 0.025);
      disposables.push(hatchGeo, linerGeo);
      const hatch = new THREE.Mesh(hatchGeo, fallbackBodyMat);
      hatch.position.set(0, -h * 0.5, 0.02);
      hatch.castShadow = true;
      hatch.userData.isCabinDetail = true;
      const liner = new THREE.Mesh(linerGeo, innerTrimMat);
      liner.position.set(0, -h * 0.5, -0.012);
      liner.userData.isCabinDetail = true;
      pivot.add(hatch, liner);
    } else {
      const isLeft = hingeMode === 'door_fl';
      const side = isLeft ? -1 : 1;
      const doorLen = size.z * 0.24;
      const doorH = size.y * 0.42;
      const hingeX = center.x + side * (size.x * 0.47);
      const hingeY = bounds.min.y + size.y * 0.48;
      const hingeZ = center.z - size.z * 0.16;

      pivot.position.set(hingeX, hingeY, hingeZ);
      axis = 'y';
      openAngleRad = isLeft ? -1.05 : 1.05;

      const doorGeo = new THREE.BoxGeometry(0.055, doorH, doorLen);
      const trimGeo = new THREE.BoxGeometry(0.025, doorH * 0.86, doorLen * 0.88);
      disposables.push(doorGeo, trimGeo);

      const doorMesh = new THREE.Mesh(doorGeo, fallbackBodyMat);
      doorMesh.position.set(0, 0, doorLen * 0.5);
      doorMesh.castShadow = true;
      doorMesh.userData.isCabinDetail = true;
      const trimMesh = new THREE.Mesh(trimGeo, innerTrimMat);
      trimMesh.position.set(-side * 0.032, 0, doorLen * 0.5);
      trimMesh.userData.isCabinDetail = true;
      pivot.add(doorMesh, trimMesh);
    }

    stagedGroup.add(pivot);
    fallbackGroups.push(pivot);
    return {
      pivot,
      axis,
      openAngleRad,
      currentProgress: 0,
      isProceduralFallback: true,
    };
  };

  const hoodSlot = attachNativePanel(nativeHood, 'hood') ?? buildFallbackPanel('hood');
  const trunkSlot =
    attachNativePanel(nativeTrunk, isPickup ? 'trunk_pickup' : 'trunk_suv') ??
    buildFallbackPanel(isPickup ? 'trunk_pickup' : 'trunk_suv');
  const doorFLSlot = attachNativePanel(nativeDoorFL, 'door_fl') ?? buildFallbackPanel('door_fl');
  const doorFRSlot = attachNativePanel(nativeDoorFR, 'door_fr') ?? buildFallbackPanel('door_fr');

  const slots: Array<{ key: keyof Pick<VehicleAccessoryState, 'hoodOpen' | 'trunkOpen' | 'doorFLOpen' | 'doorFROpen'>; slot: HingedPanelSlot }> = [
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
        const angle = s.currentProgress * s.openAngleRad;
        if (s.axis === 'x') {
          s.pivot.rotation.x = angle;
        } else {
          s.pivot.rotation.y = angle;
        }
        if (s.isProceduralFallback) {
          s.pivot.visible = s.currentProgress > 0.015;
        }
      }
    },
    setPaintColor(hex: string) {
      fallbackBodyMat.color.set(hex);
      fallbackBodyMat.roughness = hex.toLowerCase() === '#1a1a1a' ? 0.44 : 0.34;
      fallbackBodyMat.needsUpdate = true;
    },
    getDriverDoorStandLocalPos(out: THREE.Vector3) {
      return out.copy(driverStandLocal);
    },
    getDriverDoorProgress() {
      return doorFLSlot.currentProgress;
    },
    dispose() {
      for (const fg of fallbackGroups) {
        stagedGroup.remove(fg);
      }
      for (const d of disposables) d.dispose();
    },
  };
}
