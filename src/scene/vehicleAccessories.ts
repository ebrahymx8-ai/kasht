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
 * tail/brake lights, white reverse lights, and left/right/hazard amber blinkers with 1.5 Hz cadence).
 * Anchors ALL SpotLights, PointLights, and emissive lamp lenses directly inside the vehicle's own
 * local chassis/lamp `Box3` geometry (ZERO detached floating sprites/halos ahead of the bumper!).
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
  parent.updateMatrixWorld(true);

  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const invParent = new THREE.Matrix4().copy(parent.matrixWorld).invert();
  const tmpBox = new THREE.Box3();

  // Default fallback lamp housing positions flush inside the chassis Box3 (used when a GLB lacks named lamp meshes)
  const fallbackFrontZ = bounds.min.z + Math.min(0.06, size.z * 0.015);
  const fallbackRearZ = bounds.max.z - Math.min(0.06, size.z * 0.015);
  const fallbackLampX = Math.max(0.46, size.x * 0.31);
  const fallbackFrontY = bounds.min.y + size.y * 0.45;
  const fallbackRearY = bounds.min.y + size.y * 0.48;

  const disposables: Array<{ dispose(): void }> = [];

  // 1. Inspect native GLB lamp meshes in parent (stagedGroup) local space to capture exact lens coordinates
  //    AND clone lamp materials so emissiveIntensity is driven directly on the vehicle's own lenses.
  const nativeHeadMats: THREE.MeshStandardMaterial[] = [];
  const nativeBrakeMats: THREE.MeshStandardMaterial[] = [];
  const nativeRevMats: THREE.MeshStandardMaterial[] = [];
  const nativeBlinkMats: THREE.MeshStandardMaterial[] = [];

  const leftHeadBox = new THREE.Box3();
  const rightHeadBox = new THREE.Box3();
  const leftTailBox = new THREE.Box3();
  const rightTailBox = new THREE.Box3();
  const revBox = new THREE.Box3();

  if (nativeModel) {
    const clonedByUuid = new Map<string, THREE.MeshStandardMaterial>();
    nativeModel.traverse((n) => {
      if (!(n instanceof THREE.Mesh) || !n.visible) return;
      const nn = n.name.toLowerCase();
      const srcMats = Array.isArray(n.material) ? n.material : [n.material];
      let replaced = false;
      let meshLampKind: 'head' | 'brake' | 'rev' | 'blink' | null = null;

      const nextMats = srcMats.map((m) => {
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        const mn = m.name.toLowerCase();
        let targetList: THREE.MeshStandardMaterial[] | null = null;
        if (/headlight|front_light|drl|fog_?light|head_?lamp/i.test(nn) || /headlight|drl|head_?lamp/i.test(mn)) {
          targetList = nativeHeadMats;
          meshLampKind = 'head';
        } else if (
          /brakelight|break_light|taillight|tail_lamp|rear_light/i.test(nn) ||
          /brakelight|taillight|tail_lamp|rear_lamp/i.test(mn)
        ) {
          targetList = nativeBrakeMats;
          meshLampKind = 'brake';
        } else if (/reversinglight|reverse_light|rev_lamp/i.test(nn) || /reverse_light|rev_lamp/i.test(mn)) {
          targetList = nativeRevMats;
          meshLampKind = 'rev';
        } else if (/indicator|blinker|turn_signal/i.test(nn) || /indicator|blinker|turn_signal/i.test(mn)) {
          targetList = nativeBlinkMats;
          meshLampKind = 'blink';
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
        if (meshLampKind && n.geometry) {
          if (!n.geometry.boundingBox) n.geometry.computeBoundingBox();
          if (n.geometry.boundingBox) {
            tmpBox.copy(n.geometry.boundingBox).applyMatrix4(n.matrixWorld).applyMatrix4(invParent);
            const lc = tmpBox.getCenter(new THREE.Vector3());
            if (meshLampKind === 'head' && lc.z < center.z) {
              if (lc.x <= center.x) leftHeadBox.union(tmpBox);
              else rightHeadBox.union(tmpBox);
            } else if (meshLampKind === 'brake' && lc.z > center.z) {
              if (lc.x <= center.x) leftTailBox.union(tmpBox);
              else rightTailBox.union(tmpBox);
            } else if (meshLampKind === 'rev' && lc.z > center.z) {
              revBox.union(tmpBox);
            }
          }
        }
      }
    });
  }

  // Resolve exact local left/right headlamp & taillight lens positions (clamped safely inside chassis bounds)
  const clampLensPos = (box: THREE.Box3, fallback: THREE.Vector3, isFront: boolean): THREE.Vector3 => {
    if (box.isEmpty()) return fallback.clone();
    const c = box.getCenter(new THREE.Vector3());
    const zPlane = isFront ? box.min.z : box.max.z;
    return new THREE.Vector3(
      Math.max(bounds.min.x + 0.08, Math.min(bounds.max.x - 0.08, c.x)),
      Math.max(bounds.min.y + size.y * 0.28, Math.min(bounds.max.y - size.y * 0.18, c.y)),
      Math.max(bounds.min.z, Math.min(bounds.max.z, zPlane)),
    );
  };

  const leftHeadPos = clampLensPos(
    leftHeadBox,
    new THREE.Vector3(center.x - fallbackLampX, fallbackFrontY, fallbackFrontZ),
    true,
  );
  const rightHeadPos = clampLensPos(
    rightHeadBox,
    new THREE.Vector3(center.x + fallbackLampX, fallbackFrontY, fallbackFrontZ),
    true,
  );
  const leftTailPos = clampLensPos(
    leftTailBox,
    new THREE.Vector3(center.x - fallbackLampX, fallbackRearY, fallbackRearZ),
    false,
  );
  const rightTailPos = clampLensPos(
    rightTailBox,
    new THREE.Vector3(center.x + fallbackLampX, fallbackRearY, fallbackRearZ),
    false,
  );
  const rearCenterY = (leftTailPos.y + rightTailPos.y) * 0.5;
  const rearCenterZ = Math.max(leftTailPos.z, rightTailPos.z);
  const frontCenterY = (leftHeadPos.y + rightHeadPos.y) * 0.5;
  const frontCenterZ = Math.min(leftHeadPos.z, rightHeadPos.z);
  const revCenterPos = revBox.isEmpty()
    ? new THREE.Vector3(center.x, rearCenterY - 0.05, rearCenterZ)
    : revBox.getCenter(new THREE.Vector3());

  // 2. If a vehicle GLB has NO named native headlamp/taillight materials, seat slim flush emissive
  //    lens strips directly inside the chassis fascia (ZERO detached floating additive sprites!)
  let fallbackHeadLensMat: THREE.MeshStandardMaterial | null = null;
  let fallbackTailLensMat: THREE.MeshStandardMaterial | null = null;
  let fallbackLeftBlinkMat: THREE.MeshStandardMaterial | null = null;
  let fallbackRightBlinkMat: THREE.MeshStandardMaterial | null = null;

  if (nativeHeadMats.length === 0) {
    fallbackHeadLensMat = new THREE.MeshStandardMaterial({
      color: '#f2eadc',
      emissive: '#ffefd0',
      emissiveIntensity: 0,
      roughness: 0.25,
      metalness: 0.1,
    });
    const lensGeo = new THREE.PlaneGeometry(0.24, 0.11);
    lensGeo.rotateY(Math.PI); // Face forward along -Z
    disposables.push(fallbackHeadLensMat, lensGeo);
    for (const lp of [leftHeadPos, rightHeadPos]) {
      const m = new THREE.Mesh(lensGeo, fallbackHeadLensMat);
      m.position.set(lp.x, lp.y, lp.z - 0.008);
      group.add(m);
    }
  }

  if (nativeBrakeMats.length === 0) {
    fallbackTailLensMat = new THREE.MeshStandardMaterial({
      color: '#5a1414',
      emissive: '#ff1e1e',
      emissiveIntensity: 0,
      roughness: 0.28,
      metalness: 0.1,
    });
    const tailGeo = new THREE.PlaneGeometry(0.24, 0.12);
    disposables.push(fallbackTailLensMat, tailGeo);
    for (const rp of [leftTailPos, rightTailPos]) {
      const m = new THREE.Mesh(tailGeo, fallbackTailLensMat);
      m.position.set(rp.x, rp.y, rp.z + 0.008);
      group.add(m);
    }
  }

  if (nativeBlinkMats.length === 0) {
    fallbackLeftBlinkMat = new THREE.MeshStandardMaterial({
      color: '#5e390c',
      emissive: '#ff9814',
      emissiveIntensity: 0,
      roughness: 0.3,
    });
    fallbackRightBlinkMat = new THREE.MeshStandardMaterial({
      color: '#5e390c',
      emissive: '#ff9814',
      emissiveIntensity: 0,
      roughness: 0.3,
    });
    const blkFrontGeo = new THREE.PlaneGeometry(0.11, 0.085);
    blkFrontGeo.rotateY(Math.PI);
    const blkRearGeo = new THREE.PlaneGeometry(0.11, 0.085);
    disposables.push(fallbackLeftBlinkMat, fallbackRightBlinkMat, blkFrontGeo, blkRearGeo);

    const lf = new THREE.Mesh(blkFrontGeo, fallbackLeftBlinkMat);
    lf.position.set(leftHeadPos.x - 0.08, leftHeadPos.y - 0.02, leftHeadPos.z - 0.008);
    const lr = new THREE.Mesh(blkRearGeo, fallbackLeftBlinkMat);
    lr.position.set(leftTailPos.x - 0.08, leftTailPos.y + 0.02, leftTailPos.z + 0.008);
    const rf = new THREE.Mesh(blkFrontGeo, fallbackRightBlinkMat);
    rf.position.set(rightHeadPos.x + 0.08, rightHeadPos.y - 0.02, rightHeadPos.z - 0.008);
    const rr = new THREE.Mesh(blkRearGeo, fallbackRightBlinkMat);
    rr.position.set(rightTailPos.x + 0.08, rightTailPos.y + 0.02, rightTailPos.z + 0.008);
    group.add(lf, lr, rf, rr);
  }

  // 3. Clamped real SpotLights & PointLights parented directly inside chassis lamp housing coordinates
  const spots: THREE.SpotLight[] = [];
  const spotTargets: THREE.Object3D[] = [];
  let brakePoint: THREE.PointLight | null = null;
  let reversePoint: THREE.PointLight | null = null;
  let leftBlinkPoint: THREE.PointLight | null = null;
  let rightBlinkPoint: THREE.PointLight | null = null;

  if (enableSpotlights) {
    const headPositions = [leftHeadPos, rightHeadPos];
    for (let i = 0; i < 2; i++) {
      const hp = headPositions[i];
      const spot = new THREE.SpotLight('#fff1d6', 0, 44, 0.56, 0.65, 1.5);
      spot.castShadow = false;
      // Start right at the headlamp lens plane (tiny 2.5cm forward bias only to avoid chassis self-occlusion)
      spot.position.set(hp.x, hp.y, hp.z - 0.025);
      const target = new THREE.Object3D();
      target.position.set(hp.x * 0.78, hp.y - 1.35, hp.z - 18);
      group.add(spot, target);
      spot.target = target;
      spots.push(spot);
      spotTargets.push(target);
    }

    brakePoint = new THREE.PointLight('#ff2020', 0, 4.8, 1.9);
    brakePoint.position.set(center.x, rearCenterY, rearCenterZ + 0.06);
    group.add(brakePoint);

    reversePoint = new THREE.PointLight('#edf4ff', 0, 6.8, 1.8);
    reversePoint.position.set(revCenterPos.x, revCenterPos.y, rearCenterZ + 0.08);
    group.add(reversePoint);

    // Anchor blinker lights right at the front corner headlamp lenses (NEVER next to cabin side glass!)
    leftBlinkPoint = new THREE.PointLight('#ff9a18', 0, 3.6, 2.0);
    leftBlinkPoint.position.set(leftHeadPos.x - 0.04, leftHeadPos.y, leftHeadPos.z - 0.03);
    rightBlinkPoint = new THREE.PointLight('#ff9a18', 0, 3.6, 2.0);
    rightBlinkPoint.position.set(rightHeadPos.x + 0.04, rightHeadPos.y, rightHeadPos.z - 0.03);
    group.add(leftBlinkPoint, rightBlinkPoint);
  }

  return {
    group,
    update(acc, braking, reversing, elapsedSeconds) {
      // 1. Headlights (Off / Low / High) — ACESFilmicToneMapping safe
      const hlOn = acc.headlights !== 'off';
      const spotPower = acc.headlights === 'high' ? 11.2 : acc.headlights === 'low' ? 5.6 : 0;
      const spotDist = acc.headlights === 'high' ? 62 : 38;
      const spotAngle = acc.headlights === 'high' ? 0.66 : 0.54;
      const aimY = acc.headlights === 'high' ? frontCenterY - 0.38 : frontCenterY - 1.5;
      const aimZ = acc.headlights === 'high' ? frontCenterZ - 26 : frontCenterZ - 16;

      for (let i = 0; i < spots.length; i++) {
        spots[i].intensity = spotPower;
        spots[i].distance = spotDist;
        spots[i].angle = spotAngle;
        spots[i].color.set(acc.headlights === 'high' ? '#fffaf0' : '#ffefd0');
        spotTargets[i].position.y = aimY;
        spotTargets[i].position.z = aimZ;
      }

      const nativeHlEmit = acc.headlights === 'high' ? 2.4 : acc.headlights === 'low' ? 1.45 : 0.02;
      for (const m of nativeHeadMats) {
        m.emissive.set(acc.headlights === 'high' ? '#fffaf0' : '#ffefd0');
        m.emissiveIntensity = nativeHlEmit;
      }
      if (fallbackHeadLensMat) {
        fallbackHeadLensMat.emissive.set(acc.headlights === 'high' ? '#fffaf0' : '#ffefd0');
        fallbackHeadLensMat.emissiveIntensity = nativeHlEmit;
      }

      // 2. Tail & Brake lights
      if (brakePoint) {
        brakePoint.intensity = braking ? 1.6 : hlOn ? 0.3 : 0;
      }
      const nativeTailEmit = braking ? 2.25 : hlOn ? 0.82 : 0.03;
      for (const m of nativeBrakeMats) {
        m.emissive.set('#ff1e1e');
        m.emissiveIntensity = nativeTailEmit;
      }
      if (fallbackTailLensMat) {
        fallbackTailLensMat.emissiveIntensity = nativeTailEmit;
      }

      // 3. Reverse lights
      if (reversePoint) {
        reversePoint.intensity = reversing ? 1.7 : 0;
      }
      for (const m of nativeRevMats) {
        m.emissive.set('#eef6ff');
        m.emissiveIntensity = reversing ? 1.9 : 0.02;
      }

      // 4. Blinkers & Hazards (1.5 Hz automotive flasher cadence)
      const blinkOn = Math.floor(elapsedSeconds * 3.0) % 2 === 0;
      const leftActive = (acc.blinker === 'left' || acc.blinker === 'hazard') && blinkOn;
      const rightActive = (acc.blinker === 'right' || acc.blinker === 'hazard') && blinkOn;

      if (leftBlinkPoint) leftBlinkPoint.intensity = leftActive ? 1.25 : 0;
      if (rightBlinkPoint) rightBlinkPoint.intensity = rightActive ? 1.25 : 0;

      if (fallbackLeftBlinkMat) fallbackLeftBlinkMat.emissiveIntensity = leftActive ? 2.0 : 0.02;
      if (fallbackRightBlinkMat) fallbackRightBlinkMat.emissiveIntensity = rightActive ? 2.0 : 0.02;

      const anyBlinkActive = leftActive || rightActive;
      for (const m of nativeBlinkMats) {
        m.emissive.set('#ff9814');
        m.emissiveIntensity = anyBlinkActive ? 2.05 : 0.02;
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
