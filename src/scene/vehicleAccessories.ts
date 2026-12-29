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
  /** Tire, alloy rim, spokes, lug bolts & center-cap meshes that spin & steer together */
  meshes: THREE.Mesh[];
  /** Brake caliper/rotor meshes that steer & travel with hub suspension without spinning */
  caliperMeshes: THREE.Mesh[];
  center: THREE.Vector3;
  box: THREE.Box3;
}

export interface SplitMergedWheelsResult {
  corners: SplitWheelCorner[];
  /** Non-driving wheel parts preserved untouched (e.g. rear tailgate spare tire rim/chrome/bolts/badge on Defender 130) */
  staticMeshes: THREE.Mesh[];
}

/**
 * Splits merged multi-wheel GLB meshes (such as `2021_ram_1500_trx.glb` and `defender_130.glb`
 * where all 4 tires & rims live inside shared geometries) into 4 independent centered corner pivots
 * `[FL, FR, RL, RR]` in `stagedGroup` space, preserving 100% of the ORIGINAL GLB rim/tire/spoke/
 * lug-bolt/center-cap geometry, normals, UVs, and materials (zero placeholder discs!).
 *
 * Explicitly excludes any rear-mounted tailgate spare tire (e.g. Defender `Tyre_71` + spare rim
 * triangles inside merged `Blk_rim`/`wheel_rim`/`crome`/`bolt`/`badge`) and emits spare-wheel
 * remainder geometry into `staticMeshes` so the tailgate spare stays 100% intact and stationary.
 */
export function splitMergedGlbWheelsIntoFourCorners(
  stagedGroup: THREE.Group,
  alignGroup: THREE.Group,
  carBounds: THREE.Box3,
): SplitMergedWheelsResult | null {
  stagedGroup.updateMatrixWorld(true);
  const invStaged = new THREE.Matrix4().copy(stagedGroup.matrixWorld).invert();
  const carCenter = carBounds.getCenter(new THREE.Vector3());
  const carSize = carBounds.getSize(new THREE.Vector3());

  const getAncestorChain = (node: THREE.Object3D): string => {
    const parts: string[] = [];
    let cur: THREE.Object3D | null = node;
    while (cur && cur !== alignGroup) {
      if (cur.name) parts.push(cur.name);
      cur = cur.parent;
    }
    return parts.join(' ').toLowerCase();
  };

  const candidateMeshes: Array<{ mesh: THREE.Mesh; isCaliper: boolean }> = [];
  const tmpMeshBox = new THREE.Box3();
  const tmpMeshCenter = new THREE.Vector3();
  const tmpMeshSize = new THREE.Vector3();

  alignGroup.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || !node.visible) return;
    const name = node.name.toLowerCase();
    const chain = getAncestorChain(node);
    // Use word-boundary matching for `fender` so `23defender` is NEVER mistakenly excluded!
    if (
      chain.includes('spare') ||
      chain.includes('steering') ||
      chain.includes('arch') ||
      /(?:^|[^a-z])fender(?:[^a-z]|$)/i.test(chain) ||
      chain.includes('bodypaint') ||
      chain.includes('bumper') ||
      chain.includes('door') ||
      chain.includes('window') ||
      chain.includes('mudflap') ||
      chain.includes('bonnet') ||
      chain.includes('shadow') ||
      chain.includes('roof') ||
      chain.includes('ladder') ||
      chain.includes('carrier') ||
      chain.includes('plate')
    ) {
      return;
    }

    const mats = Array.isArray(node.material) ? node.material : [node.material];
    const isCaliper =
      chain.includes('caliper') ||
      chain.includes('calliper') ||
      mats.some((m) => /caliper|calliper/i.test(m.name));

    // GLTFLoader sanitizes spaces to underscores (`20-inch_Style_5095,_Gloss_Dark_Grey,_Diamond_Turned_77`)
    const insideWheelAssembly =
      /20-?inch|diamond[\s_]*turned|style[\s_]*5095|wheel1a|3dwheel/i.test(chain);
    const nameMatches =
      /^(?:tyre|tire|blk_rim|wheel_rim)[_\-\s]?\d*$/i.test(node.name) ||
      /^\[?wheel[_\-\s]?[a-z0-9\]_]*$/i.test(node.name) ||
      /^hub_(?:lf|rf|lr|rr)/i.test(node.name) ||
      /(?:_|^)(?:wheel\d*[a-z]?|3dwheel\d*[a-z]?|tire\d*|tyre\d*|rim\d*)(?:_|$)/i.test(name) ||
      insideWheelAssembly;

    const matMatches = mats.some((m) => {
      const mn = m.name.toLowerCase();
      if (mn.includes('steering') || mn.includes('spare') || mn.includes('arch') || mn.includes('shadow')) {
        return false;
      }
      if (
        insideWheelAssembly &&
        /^(?:tyre|tyre_0|tire|wheel_rim|blk_rim|crome|chrome|bolt|badge|caliper|calliper)$/i.test(mn)
      ) {
        return true;
      }
      return /(?:3dwheel|wheel\d*[a-z]?|tyrewall|tire|tyre|blk_rim|wheel_rim|rimmi|caliper|calliper)/i.test(
        mn,
      );
    });

    if (!nameMatches && !matMatches) return;

    // Strictly detect and skip standalone rear tailgate spare tire meshes (e.g. Defender `Tyre_71` / `Tyre_0`)
    // so they remain completely untouched and stationary on the rear tailgate!
    if (node.geometry && !node.geometry.boundingBox) node.geometry.computeBoundingBox();
    if (node.geometry?.boundingBox) {
      tmpMeshBox
        .copy(node.geometry.boundingBox)
        .applyMatrix4(node.matrixWorld)
        .applyMatrix4(invStaged);
      tmpMeshBox.getCenter(tmpMeshCenter);
      tmpMeshBox.getSize(tmpMeshSize);
      const isCenteredInX =
        Math.abs(tmpMeshCenter.x - carCenter.x) < carSize.x * 0.16 &&
        tmpMeshSize.x < carSize.x * 0.62;
      const isHighOrRearTailgate =
        tmpMeshCenter.y > carBounds.min.y + carSize.y * 0.36 ||
        tmpMeshCenter.z > carBounds.max.z - carSize.z * 0.14;
      if (isCenteredInX && isHighOrRearTailgate) {
        return;
      }
    }

    candidateMeshes.push({ mesh: node, isCaliper });
  });

  if (candidateMeshes.length === 0) return null;

  const cornerMeshes: [THREE.Mesh[], THREE.Mesh[], THREE.Mesh[], THREE.Mesh[]] = [[], [], [], []];
  const cornerCalipers: [THREE.Mesh[], THREE.Mesh[], THREE.Mesh[], THREE.Mesh[]] = [[], [], [], []];
  const cornerBoxes: [THREE.Box3, THREE.Box3, THREE.Box3, THREE.Box3] = [
    new THREE.Box3(),
    new THREE.Box3(),
    new THREE.Box3(),
    new THREE.Box3(),
  ];
  const staticMeshes: THREE.Mesh[] = [];

  const meshToStaged = new THREE.Matrix4();
  const normalMat = new THREE.Matrix3();
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const nA = new THREE.Vector3();

  // Driving-wheel spatial envelope (strictly excludes center-mounted rear tailgate spare wheel parts
  // while cleanly accommodating tall 35-inch off-road tires on RAM 1500 TRX and Defender 130!)
  const minTrackOffsetX = carSize.x * 0.24;
  const maxDrivingWheelY = carBounds.min.y + carSize.y * 0.56;
  const maxDrivingWheelZ = carBounds.max.z - carSize.z * 0.08;

  for (const { mesh: srcMesh, isCaliper } of candidateMeshes) {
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

    const groups =
      srcGeo.groups && srcGeo.groups.length > 0
        ? srcGeo.groups
        : [{ start: 0, count: triCount * 3, materialIndex: 0 }];

    type TriBucket = { pos: number[]; norm: number[]; uv: number[] };
    const buckets: Array<Map<number, TriBucket>> = [
      new Map(),
      new Map(),
      new Map(),
      new Map(),
    ];
    const staticBuckets = new Map<number, TriBucket>();

    const pushTriangle = (
      targetMap: Map<number, TriBucket>,
      matIdx: number,
      i0: number,
      i1: number,
      i2: number,
    ): void => {
      let entry = targetMap.get(matIdx);
      if (!entry) {
        entry = { pos: [], norm: [], uv: [] };
        targetMap.set(matIdx, entry);
      }
      entry.pos.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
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
    };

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

        // Keep center-mounted or tailgate-mounted spare wheel triangles STATIC on the tailgate!
        const isDrivingWheelTri =
          Math.abs(cx - carCenter.x) >= minTrackOffsetX &&
          cy <= maxDrivingWheelY &&
          cz <= maxDrivingWheelZ;

        if (!isDrivingWheelTri) {
          pushTriangle(staticBuckets, matIdx, i0, i1, i2);
          continue;
        }

        const isRear = cz >= carCenter.z;
        const isRight = cx >= carCenter.x;
        const qi = (isRear ? 2 : 0) + (isRight ? 1 : 0);
        pushTriangle(buckets[qi], matIdx, i0, i1, i2);
        // Compute exact rolling pivot center strictly from the spinning tire+rim (not off-center calipers!)
        if (!isCaliper) {
          cornerBoxes[qi].expandByPoint(vA);
          cornerBoxes[qi].expandByPoint(vB);
          cornerBoxes[qi].expandByPoint(vC);
        }
      }
    }

    const srcMats = Array.isArray(srcMesh.material) ? srcMesh.material : [srcMesh.material];
    let createdAnyForMesh = false;

    const buildMeshFromBucket = (
      data: TriBucket,
      matIdx: number,
      suffix: string,
    ): THREE.Mesh | null => {
      if (data.pos.length < 9) return null;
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
      slicedMesh.name = `${srcMesh.name}_${suffix}`;
      slicedMesh.castShadow = true;
      slicedMesh.receiveShadow = true;
      return slicedMesh;
    };

    for (let qi = 0; qi < 4; qi++) {
      for (const [matIdx, data] of buckets[qi].entries()) {
        const slicedMesh = buildMeshFromBucket(
          data,
          matIdx,
          isCaliper ? `caliper_${qi}` : `corner_${qi}`,
        );
        if (!slicedMesh) continue;
        if (isCaliper) {
          cornerCalipers[qi].push(slicedMesh);
        } else {
          cornerMeshes[qi].push(slicedMesh);
        }
        createdAnyForMesh = true;
      }
    }

    if (createdAnyForMesh) {
      for (const [matIdx, data] of staticBuckets.entries()) {
        const spareMesh = buildMeshFromBucket(data, matIdx, 'spare_static');
        if (spareMesh) {
          spareMesh.userData.isTailgateSpare = true;
          staticMeshes.push(spareMesh);
        }
      }
      srcMesh.visible = false;
    }
  }

  // Validate all 4 corners have valid original wheel geometry & proper axle/track separation
  const rollback = (): null => {
    for (const c of candidateMeshes) c.mesh.visible = true;
    for (let k = 0; k < 4; k++) {
      for (const sm of cornerMeshes[k]) sm.geometry.dispose();
      for (const cm of cornerCalipers[k]) cm.geometry.dispose();
    }
    for (const sm of staticMeshes) sm.geometry.dispose();
    return null;
  };

  for (let qi = 0; qi < 4; qi++) {
    if (cornerMeshes[qi].length === 0 || cornerBoxes[qi].isEmpty()) {
      return rollback();
    }
  }

  const corners: SplitWheelCorner[] = [];
  for (let qi = 0; qi < 4; qi++) {
    corners.push({
      meshes: cornerMeshes[qi],
      caliperMeshes: cornerCalipers[qi],
      center: cornerBoxes[qi].getCenter(new THREE.Vector3()),
      box: cornerBoxes[qi],
    });
  }

  const frontZ = (corners[0].center.z + corners[1].center.z) * 0.5;
  const rearZ = (corners[2].center.z + corners[3].center.z) * 0.5;
  const trackFront = Math.abs(corners[1].center.x - corners[0].center.x);
  if (Math.abs(rearZ - frontZ) < carSize.z * 0.25 || trackFront < carSize.x * 0.35) {
    return rollback();
  }

  return { corners, staticMeshes };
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
 * Builds vehicle lighting & blinker/hazard rig (headlights off/low/high with lens-origin SpotLights,
 * tail/brake lights, white reverse lights, and left/right/hazard amber blinkers at 1.5 Hz cadence).
 *
 * - ZERO flat emissive overlay planes, volumetric beam cones, additive billboards, or decal quads.
 * - Drives clamped `emissiveIntensity` strictly on the actual native GLB lamp lens meshes (splitting
 *   merged front+rear lamp meshes like `2021_ram_1500_trx.glb`'s `Light_Geo_lodA` and `defender_130.glb`'s
 *   `light___tinted` cleanly along `center.z` so front lenses glow warm white and rear lenses glow red).
 * - Parents left/right `SpotLight`s directly at the measured headlamp housing lens planes so real
 *   headlight beams project forward onto the desert terrain with soft penumbra & tuned shadow bias.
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
  const meshToParent = new THREE.Matrix4();
  const normalMat = new THREE.Matrix3();
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const nA = new THREE.Vector3();

  // Fallback headlamp/taillight anchor coordinates inside chassis bounds (used only for SpotLight/PointLight
  // placement on GLBs that have zero named lamp meshes; NEVER spawns flat emissive planes!)
  const fallbackFrontZ = bounds.min.z + Math.min(0.08, size.z * 0.018);
  const fallbackRearZ = bounds.max.z - Math.min(0.08, size.z * 0.018);
  const fallbackLampX = Math.max(0.5, size.x * 0.34);
  const fallbackFrontY = bounds.min.y + size.y * 0.48;
  const fallbackRearY = bounds.min.y + size.y * 0.5;

  const disposables: Array<{ dispose(): void }> = [];

  // 1. Inspect native GLB lamp meshes in parent (stagedGroup) local space to:
  //    a) extract exact 3D left/right headlamp & taillight housing bounds,
  //    b) split merged front+rear lamp meshes cleanly along Z, and
  //    c) clone materials per lamp role so emissiveIntensity glows strictly on actual GLB lenses.
  const nativeHeadMats: THREE.MeshStandardMaterial[] = [];
  const nativeBrakeMats: THREE.MeshStandardMaterial[] = [];
  const nativeRevMats: THREE.MeshStandardMaterial[] = [];
  const nativeBlinkMats: THREE.MeshStandardMaterial[] = [];
  const nativeLeftBlinkMats: THREE.MeshStandardMaterial[] = [];
  const nativeRightBlinkMats: THREE.MeshStandardMaterial[] = [];

  const leftHeadBox = new THREE.Box3();
  const rightHeadBox = new THREE.Box3();
  const leftTailBox = new THREE.Box3();
  const rightTailBox = new THREE.Box3();
  const revBox = new THREE.Box3();

  const cloneLampMat = (
    src: THREE.MeshStandardMaterial,
    role: 'head' | 'brake' | 'rev' | 'blink' | 'blink_l' | 'blink_r',
    cache: Map<string, THREE.MeshStandardMaterial>,
  ): THREE.MeshStandardMaterial => {
    const key = `${src.uuid}:${role}`;
    const existing = cache.get(key);
    if (existing) return existing;
    const copy = src.clone();
    copy.userData = { ...copy.userData, isVehicleLampMat: true };
    cache.set(key, copy);
    disposables.push(copy);
    if (role === 'head') nativeHeadMats.push(copy);
    else if (role === 'brake') nativeBrakeMats.push(copy);
    else if (role === 'rev') nativeRevMats.push(copy);
    else if (role === 'blink_l') nativeLeftBlinkMats.push(copy);
    else if (role === 'blink_r') nativeRightBlinkMats.push(copy);
    else nativeBlinkMats.push(copy);
    return copy;
  };

  /** Accumulates outer-corner vertices of a mesh into left/right front headlamp or rear taillight boxes */
  const expandCornerBoxesFromVertices = (
    mesh: THREE.Mesh,
    isFront: boolean,
  ): void => {
    const posAttr = mesh.geometry?.getAttribute('position');
    if (!posAttr || posAttr.count === 0) return;
    meshToParent.multiplyMatrices(invParent, mesh.matrixWorld);
    const minOuterX = size.x * 0.16;
    const zThreshold = size.z * 0.22;
    const step = Math.max(1, Math.floor(posAttr.count / 1200));
    for (let i = 0; i < posAttr.count; i += step) {
      vA.fromBufferAttribute(posAttr, i).applyMatrix4(meshToParent);
      if (Math.abs(vA.x - center.x) < minOuterX) continue;
      if (isFront) {
        if (vA.z < center.z - zThreshold) {
          if (vA.x < center.x) leftHeadBox.expandByPoint(vA);
          else rightHeadBox.expandByPoint(vA);
        }
      } else {
        if (vA.z > center.z + zThreshold) {
          if (vA.x < center.x) leftTailBox.expandByPoint(vA);
          else rightTailBox.expandByPoint(vA);
        }
      }
    }
  };

  /**
   * Splits a merged front+rear lamp mesh (such as `2021_ram_1500_trx.glb`'s `Light_Geo_lodA`
   * or `defender_130.glb`'s `light___tinted`) cleanly into front headlamp geometry (`cz < center.z`)
   * and rear taillight geometry (`cz >= center.z`), preserving original normals, UVs, and textures.
   */
  const splitMergedFrontRearLampMesh = (
    srcMesh: THREE.Mesh,
    roleCache: Map<string, THREE.MeshStandardMaterial>,
  ): boolean => {
    const srcGeo = srcMesh.geometry;
    const posAttr = srcGeo?.getAttribute('position');
    if (!posAttr || posAttr.count < 3) return false;

    meshToParent.multiplyMatrices(invParent, srcMesh.matrixWorld);
    normalMat.getNormalMatrix(meshToParent);
    const normAttr = srcGeo.getAttribute('normal');
    const uvAttr = srcGeo.getAttribute('uv');
    const idxAttr = srcGeo.index;
    const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
    if (triCount === 0) return false;

    const groups =
      srcGeo.groups && srcGeo.groups.length > 0
        ? srcGeo.groups
        : [{ start: 0, count: triCount * 3, materialIndex: 0 }];

    type Bucket = { pos: number[]; norm: number[]; uv: number[] };
    const frontBuckets = new Map<number, Bucket>();
    const rearBuckets = new Map<number, Bucket>();
    const minOuterX = size.x * 0.16;
    const zThreshold = size.z * 0.22;

    for (const grp of groups) {
      const matIdx = grp.materialIndex ?? 0;
      const startTri = Math.floor(grp.start / 3);
      const endTri = Math.min(triCount, Math.floor((grp.start + grp.count) / 3));

      for (let t = startTri; t < endTri; t++) {
        const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
        const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;

        vA.fromBufferAttribute(posAttr, i0).applyMatrix4(meshToParent);
        vB.fromBufferAttribute(posAttr, i1).applyMatrix4(meshToParent);
        vC.fromBufferAttribute(posAttr, i2).applyMatrix4(meshToParent);

        const cx = (vA.x + vB.x + vC.x) / 3;
        const cz = (vA.z + vB.z + vC.z) / 3;
        const isFront = cz < center.z;
        const targetMap = isFront ? frontBuckets : rearBuckets;

        let b = targetMap.get(matIdx);
        if (!b) {
          b = { pos: [], norm: [], uv: [] };
          targetMap.set(matIdx, b);
        }
        b.pos.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);

        if (Math.abs(cx - center.x) >= minOuterX) {
          if (isFront && cz < center.z - zThreshold) {
            const box = cx < center.x ? leftHeadBox : rightHeadBox;
            box.expandByPoint(vA);
            box.expandByPoint(vB);
            box.expandByPoint(vC);
          } else if (!isFront && cz > center.z + zThreshold) {
            const box = cx < center.x ? leftTailBox : rightTailBox;
            box.expandByPoint(vA);
            box.expandByPoint(vB);
            box.expandByPoint(vC);
          }
        }

        if (normAttr) {
          for (const vi of [i0, i1, i2]) {
            nA.fromBufferAttribute(normAttr, vi).applyMatrix3(normalMat).normalize();
            b.norm.push(nA.x, nA.y, nA.z);
          }
        }
        if (uvAttr) {
          for (const vi of [i0, i1, i2]) {
            b.uv.push(uvAttr.getX(vi), uvAttr.getY(vi));
          }
        }
      }
    }

    if (frontBuckets.size === 0 || rearBuckets.size === 0) return false;

    const srcMats = Array.isArray(srcMesh.material) ? srcMesh.material : [srcMesh.material];
    const emitBucket = (buckets: Map<number, Bucket>, role: 'head' | 'brake'): void => {
      for (const [matIdx, data] of buckets.entries()) {
        if (data.pos.length < 9) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(data.pos, 3));
        if (data.norm.length === data.pos.length) {
          geo.setAttribute('normal', new THREE.Float32BufferAttribute(data.norm, 3));
        } else {
          geo.computeVertexNormals();
        }
        if (data.uv.length === (data.pos.length / 3) * 2) {
          geo.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
        }
        const rawMat = srcMats[matIdx] ?? srcMats[0];
        const mat =
          rawMat instanceof THREE.MeshStandardMaterial
            ? cloneLampMat(rawMat, role, roleCache)
            : rawMat;
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = `${srcMesh.name}_${role}`;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        group.add(mesh);
        disposables.push(geo);
      }
    };

    emitBucket(frontBuckets, 'head');
    emitBucket(rearBuckets, 'brake');
    srcMesh.visible = false;
    return true;
  };

  if (nativeModel) {
    const roleCache = new Map<string, THREE.MeshStandardMaterial>();
    const meshesToInspect: THREE.Mesh[] = [];
    nativeModel.traverse((n) => {
      if (n instanceof THREE.Mesh && n.visible) {
        meshesToInspect.push(n);
      }
    });

    for (const n of meshesToInspect) {
      const nn = n.name.toLowerCase();
      const srcMats = Array.isArray(n.material) ? n.material : [n.material];

      // Compute mesh bounds in stagedGroup local space to disambiguate front vs rear vs merged lamps
      if (n.geometry && !n.geometry.boundingBox) n.geometry.computeBoundingBox();
      const hasBox = Boolean(n.geometry?.boundingBox);
      if (hasBox && n.geometry.boundingBox) {
        tmpBox.copy(n.geometry.boundingBox).applyMatrix4(n.matrixWorld).applyMatrix4(invParent);
      } else {
        tmpBox.makeEmpty();
      }
      const lc = hasBox ? tmpBox.getCenter(new THREE.Vector3()) : center.clone();
      const ls = hasBox ? tmpBox.getSize(new THREE.Vector3()) : new THREE.Vector3();
      const spansFrontAndRear =
        hasBox &&
        tmpBox.min.z < center.z - size.z * 0.25 &&
        tmpBox.max.z > center.z + size.z * 0.25;

      // Detect merged front+rear lamp geometry (e.g. RAM TRX `Light_Geo_lodA`, Defender `light___tinted`)
      const isMergedGenericLamp =
        spansFrontAndRear &&
        srcMats.some((m) => {
          const mn = m.name.toLowerCase();
          return (
            (/lighta_material|light___tinted|vehiclelights/i.test(mn) ||
              /^light_geo/i.test(nn)) &&
            !/window|glass|body|paint|grille|interior|wheel|tire|chrome|indicator|orange|red/i.test(mn)
          );
        });

      if (isMergedGenericLamp && splitMergedFrontRearLampMesh(n, roleCache)) {
        continue;
      }

      // Skip cabin window meshes & body panels even if parent container had `MI_Light` in LC300 trunk
      const isTinyCenterGrilleLens =
        hasBox && Math.abs(lc.x - center.x) < size.x * 0.14 && ls.x < size.x * 0.24 && lc.z < center.z;

      let replaced = false;
      let meshLampKind: 'head' | 'brake' | 'rev' | 'blink' | null = null;

      const nextMats = srcMats.map((m) => {
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        const mn = m.name.toLowerCase();

        // Never mistake cabin glass, paint, body, chrome, or tires for lamp lenses
        if (
          /window|windshield|sunroof|moonroof|tmi_glass_011|clear_glass|dark_glass|body|paint|grille|exhaust|logo|leather|cabin|interior|tire|tyre|wheel|rim/i.test(
            mn,
          ) &&
          !/orange_glass|red_glass|glass_light|ind_glass/i.test(mn)
        ) {
          return m;
        }

        let role: 'head' | 'brake' | 'rev' | 'blink' | 'blink_l' | 'blink_r' | null = null;

        if (/reversinglight|reverse_light|rev_lamp/i.test(nn) || /reverse_light|rev_lamp/i.test(mn)) {
          role = 'rev';
        } else if (
          /indicator|blinker|turn_signal|sidemirror.*light/i.test(nn) ||
          /indicator|blinker|turn_signal|orange_glass|ind_glass/i.test(mn)
        ) {
          if (/(?:_l|_lf|_lr|sidemirror_l)(?:[._\d]|$)/i.test(nn)) role = 'blink_l';
          else if (/(?:_r|_rf|_rr|sidemirror_r)(?:[._\d]|$)/i.test(nn)) role = 'blink_r';
          else role = 'blink';
        } else if (
          /brakelight|break_light|taillight|tail_lamp|rear_light|sm_light_b/i.test(nn) ||
          /brakelight|break_light|taillight|tail_lamp|rear_lamp|red_glass|red_part|inner_light/i.test(
            mn,
          ) ||
          (/sk_trunk.*mi_light/i.test(nn) && /tmi_light|phong1/i.test(mn))
        ) {
          role = 'brake';
        } else if (
          !isTinyCenterGrilleLens &&
          (/headlight|front_light|drl|fog_?light|head_?lamp|sm_light_f/i.test(nn) ||
            /headlight|drl|head_?lamp|glass_light/i.test(mn) ||
            (/tmi_light/i.test(mn) && lc.z < center.z - size.z * 0.15))
        ) {
          role = 'head';
        }

        if (!role) return m;
        replaced = true;
        meshLampKind = role === 'blink_l' || role === 'blink_r' ? 'blink' : role;
        return cloneLampMat(m, role, roleCache);
      });

      if (replaced) {
        n.material = Array.isArray(n.material) ? nextMats : nextMats[0];
        if (meshLampKind === 'head') {
          expandCornerBoxesFromVertices(n, true);
        } else if (meshLampKind === 'brake') {
          expandCornerBoxesFromVertices(n, false);
        } else if (meshLampKind === 'rev' && hasBox && lc.z > center.z) {
          revBox.union(tmpBox);
        }
      }
    }
  }

  // Resolve exact local left/right headlamp & taillight lens positions (strictly inside chassis Box3)
  const clampLensPos = (box: THREE.Box3, fallback: THREE.Vector3, isFront: boolean): THREE.Vector3 => {
    if (box.isEmpty()) return fallback.clone();
    const c = box.getCenter(new THREE.Vector3());
    // Anchor right at the outer face of the actual lens geometry
    const zPlane = isFront ? box.min.z : box.max.z;
    return new THREE.Vector3(
      Math.max(bounds.min.x + 0.1, Math.min(bounds.max.x - 0.1, c.x)),
      Math.max(bounds.min.y + size.y * 0.3, Math.min(bounds.max.y - size.y * 0.18, c.y)),
      Math.max(bounds.min.z + 0.01, Math.min(bounds.max.z - 0.01, zPlane)),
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
  const revCenterPos = revBox.isEmpty()
    ? new THREE.Vector3(center.x, rearCenterY - 0.05, rearCenterZ)
    : revBox.getCenter(new THREE.Vector3());

  // 2. True Lens-Origin SpotLights & PointLights parented directly inside headlamp/taillight housings.
  //    ZERO flat emissive planes, volumetric beam cones, additive billboards, or decal quads!
  const spots: THREE.SpotLight[] = [];
  const spotTargets: THREE.Object3D[] = [];
  const headPositions = [leftHeadPos, rightHeadPos];
  let brakePoint: THREE.PointLight | null = null;
  let reversePoint: THREE.PointLight | null = null;
  let leftBlinkPoint: THREE.PointLight | null = null;
  let rightBlinkPoint: THREE.PointLight | null = null;

  if (enableSpotlights) {
    for (let i = 0; i < 2; i++) {
      const hp = headPositions[i];
      // Physically grounded automotive beam: narrow-to-medium cone, soft penumbra, smooth distance decay
      const spot = new THREE.SpotLight('#fff0d4', 0, 54, 0.4, 0.74, 1.65);
      spot.castShadow = false;
      spot.shadow.mapSize.set(512, 512);
      spot.shadow.bias = -0.0006;
      spot.shadow.normalBias = 0.038;
      spot.shadow.camera.near = 0.35;
      spot.shadow.camera.far = 68;
      spot.shadow.focus = 1;

      // Seated right at the headlamp housing lens plane (4.5cm forward bias only to prevent lens/bezel self-shadowing)
      spot.position.set(hp.x, hp.y, hp.z - 0.045);

      const target = new THREE.Object3D();
      target.position.set(hp.x * 0.92, hp.y - 1.55, hp.z - 19);
      group.add(spot, target);
      spot.target = target;
      spots.push(spot);
      spotTargets.push(target);
    }

    brakePoint = new THREE.PointLight('#ff2020', 0, 5.2, 2.0);
    brakePoint.position.set(center.x, rearCenterY, rearCenterZ + 0.08);
    group.add(brakePoint);

    reversePoint = new THREE.PointLight('#edf4ff', 0, 7.5, 1.9);
    reversePoint.position.set(revCenterPos.x, revCenterPos.y, rearCenterZ + 0.09);
    group.add(reversePoint);

    // Corner turn-signal point lights anchored at the front headlamp housings (never beside side windows)
    leftBlinkPoint = new THREE.PointLight('#ff9a18', 0, 3.8, 2.0);
    leftBlinkPoint.position.set(leftHeadPos.x - 0.05, leftHeadPos.y, leftHeadPos.z - 0.05);
    rightBlinkPoint = new THREE.PointLight('#ff9a18', 0, 3.8, 2.0);
    rightBlinkPoint.position.set(rightHeadPos.x + 0.05, rightHeadPos.y, rightHeadPos.z - 0.05);
    group.add(leftBlinkPoint, rightBlinkPoint);
  }

  return {
    group,
    update(acc, braking, reversing, elapsedSeconds) {
      // 1. Headlights (Off / Low / High) — True lens-origin projection onto desert dunes
      const hlOn = acc.headlights !== 'off';
      const isHigh = acc.headlights === 'high';
      const spotPower = isHigh ? 86 : hlOn ? 42 : 0;
      const spotDist = isHigh ? 80 : 54;
      const spotAngle = isHigh ? 0.5 : 0.4;
      const spotPenumbra = isHigh ? 0.68 : 0.74;

      for (let i = 0; i < spots.length; i++) {
        const hp = headPositions[i];
        const spot = spots[i];
        spot.intensity = spotPower;
        spot.distance = spotDist;
        spot.angle = spotAngle;
        spot.penumbra = spotPenumbra;
        spot.castShadow = hlOn;
        spot.color.set(isHigh ? '#fff8eb' : '#ffecd0');

        spotTargets[i].position.set(
          hp.x * (isHigh ? 0.96 : 0.92),
          hp.y - (isHigh ? 0.62 : 1.55),
          hp.z - (isHigh ? 34 : 19),
        );
      }

      // Clamped emissive intensity strictly on native GLB headlamp lenses (never clips to flat white boxes)
      const nativeHlEmit = isHigh ? 1.28 : hlOn ? 0.85 : 0.0;
      for (const m of nativeHeadMats) {
        m.emissive.set(isHigh ? '#fff6e5' : '#ffe8c2');
        m.emissiveIntensity = nativeHlEmit;
      }

      // 2. Tail & Brake lights
      if (brakePoint) {
        brakePoint.intensity = braking ? 3.2 : hlOn ? 0.65 : 0;
      }
      const nativeTailEmit = braking ? 1.35 : hlOn ? 0.52 : 0.0;
      for (const m of nativeBrakeMats) {
        m.emissive.set('#ff1e1e');
        m.emissiveIntensity = nativeTailEmit;
      }

      // 3. Reverse lights
      if (reversePoint) {
        reversePoint.intensity = reversing ? 3.8 : 0;
      }
      for (const m of nativeRevMats) {
        m.emissive.set('#eef6ff');
        m.emissiveIntensity = reversing ? 1.15 : 0.0;
      }

      // 4. Blinkers & Hazards (1.5 Hz automotive flasher cadence)
      const blinkOn = Math.floor(elapsedSeconds * 3.0) % 2 === 0;
      const leftActive = (acc.blinker === 'left' || acc.blinker === 'hazard') && blinkOn;
      const rightActive = (acc.blinker === 'right' || acc.blinker === 'hazard') && blinkOn;

      if (leftBlinkPoint) leftBlinkPoint.intensity = leftActive ? 2.4 : 0;
      if (rightBlinkPoint) rightBlinkPoint.intensity = rightActive ? 2.4 : 0;

      for (const m of nativeLeftBlinkMats) {
        m.emissive.set('#ff9814');
        m.emissiveIntensity = leftActive ? 1.35 : 0.0;
      }
      for (const m of nativeRightBlinkMats) {
        m.emissive.set('#ff9814');
        m.emissiveIntensity = rightActive ? 1.35 : 0.0;
      }
      const anyBlinkActive = leftActive || rightActive;
      for (const m of nativeBlinkMats) {
        m.emissive.set('#ff9814');
        m.emissiveIntensity = anyBlinkActive ? 1.35 : 0.0;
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
