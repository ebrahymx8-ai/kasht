import * as THREE from 'three';
import {
  applyVehicleCustomization,
  computeRobustModelBounds,
  loadVehicleGlbWithFallback,
} from '../lib/glbCache.ts';
import {
  hideStockLicensePlates,
  mountSaudiLicensePlates,
  type MountedSaudiPlates,
} from '../lib/saudiPlate.ts';
import {
  getWheelLocalPositions,
  type VehicleConfig,
  type VehicleState,
} from '../lib/vehiclePhysics.ts';
import {
  computeVehicleCabinLayout,
  type VehicleCabinLayout,
} from './cabinOccupant.ts';
import {
  buildCockpitAndRainRig,
  type CockpitAndRainRig,
} from './cockpitRain.ts';
import { getContactAoTexture } from './particlePool.ts';
import {
  buildVehicleLightsRig,
  buildVehiclePanelsRig,
  createDefaultAccessoryState,
  splitMergedGlbWheelsIntoFourCorners,
  type VehicleAccessoryState,
  type VehicleLightsRig,
  type VehiclePanelsRig,
} from './vehicleAccessories.ts';
import {
  DEFAULT_INTERIOR_COLOR_ID,
  DEFAULT_PAINT_COLOR_ID,
  DEFAULT_RIM_COLOR_ID,
  DEFAULT_SAUDI_PLATE,
  getInteriorSwatch,
  getPaintSwatch,
  getRimSwatch,
  sanitizeSaudiPlate,
  type RimSwatch,
  type SaudiPlateConfig,
  type VehicleId,
  type VehicleSpec,
} from '../lib/vehicles.ts';

interface ProceduralWheelVisual {
  hubGroup: THREE.Group;
  steerPivot: THREE.Group;
  tireGroup: THREE.Group;
  lowerArmFront: THREE.Mesh;
  lowerArmRear: THREE.Mesh;
  coilSpring: THREE.Mesh;
  shockRod: THREE.Mesh;
  frameFrontAnchor: THREE.Vector3;
  frameRearAnchor: THREE.Vector3;
  shockTowerAnchor: THREE.Vector3;
  localX: number;
  localZ: number;
  isFront: boolean;
}

interface GlbWheelVisual {
  hubGroup: THREE.Group;
  steerPivot: THREE.Group;
  spinPivot: THREE.Group;
  baseHubY: number;
  wheelRadius: number;
  isFront: boolean;
}

export interface SetVehicleOptions {
  paintHex?: string;
  interiorHex?: string;
  rim?: RimSwatch;
  plate?: SaudiPlateConfig;
  ownedVehicleIds?: readonly VehicleId[];
  onLoadingChange?: (loading: boolean) => void;
}

export interface OffroadRigVisual {
  root: THREE.Group;
  setVehicle(spec: VehicleSpec, options?: SetVehicleOptions): void;
  setPaintColor(paintHex: string): void;
  setInteriorColor(interiorHex: string): void;
  setRimColor(rim: RimSwatch): void;
  setLicensePlate(plate: SaudiPlateConfig): void;
  setAccessoryState(partial: Partial<VehicleAccessoryState>): void;
  getAccessoryState(): VehicleAccessoryState;
  setRainWetness(wetness: number): void;
  /** Feeds live rain/wetness/night state into windshield rain droplets & sweeping wiper blades */
  setRainWeatherState(wetness: number, rainActive: number, nightFactor: number): void;
  /** Marks whether first-person driver cockpit view is currently active */
  setCockpitView(active: boolean): void;
  /** Computes world-space driver eye position, look direction (with turn look-ahead), and up vector inside cabin */
  getCockpitCameraTransform(
    outEyePos: THREE.Vector3,
    outLookDir: THREE.Vector3,
    outUp: THREE.Vector3,
    state: VehicleState,
    headYawRad: number,
    headPitchRad: number,
  ): void;
  /** Scales PBR reflections (hood/glass/rims) & undercarriage ground contact AO from active graphics preset */
  setGraphicsScale(envScale: number, aoScale: number): void;
  getDriverDoorWorldStandPos(outPos: THREE.Vector3): THREE.Vector3;
  /** Returns active normalized vehicle bounding radius (meters) for consistent chase camera framing */
  getBoundingRadius(): number;
  /** Computes world-space cabin seat anchor (hip position & vehicle orientation) from vehicle bounds */
  getSeatWorldTransform(
    seatIndex: number,
    outPos: THREE.Vector3,
    outQuat: THREE.Quaternion,
  ): { scale: number; isDriver: boolean };
  /** Returns local Y of the active vehicle's outer roof top for nameplate height */
  getRoofTopLocalY(): number;
  update(state: VehicleState, dt?: number, elapsedSeconds?: number): void;
  dispose(): void;
}

interface DetailedCabinVisual {
  group: THREE.Group;
  updateInteriorColor(hex: string): void;
  dispose(): void;
}

/**
 * Builds a subtle, high-craft interior cabin assembly (seats with bolsters & contrast piping,
 * door card inserts, dark/coordinated matte headliner, steering wheel rim, dark dash, and
 * center console infotainment screen accent) visible through windows and sunroof.
 */
function buildDetailedCabinInsert(
  cabinCenterX: number,
  cabinFloorY: number,
  cabinCenterZ: number,
  cabinW: number,
  cabinH: number,
  cabinLen: number,
  initialInteriorHex: string,
): DetailedCabinVisual {
  const group = new THREE.Group();
  group.name = '__cabin_detail__';
  group.userData.isCabinDetail = true;

  const seatMat = new THREE.MeshStandardMaterial({
    color: initialInteriorHex,
    roughness: 0.58,
    metalness: 0.05,
  });
  const stitchMat = new THREE.MeshStandardMaterial({
    color: '#d8cfc0',
    roughness: 0.65,
    metalness: 0.04,
  });
  const headlinerMat = new THREE.MeshStandardMaterial({
    color: '#141518',
    roughness: 0.88,
    metalness: 0.02,
  });
  const dashMat = new THREE.MeshStandardMaterial({
    color: '#1a1c20',
    roughness: 0.54,
    metalness: 0.1,
  });
  const screenMat = new THREE.MeshStandardMaterial({
    color: '#142636',
    emissive: '#2c74a8',
    emissiveIntensity: 0.45,
    roughness: 0.22,
    metalness: 0.25,
  });

  const tagMesh = (m: THREE.Mesh): THREE.Mesh => {
    m.name = '__cabin_detail__';
    m.userData.isCabinDetail = true;
    m.castShadow = false;
    m.receiveShadow = true;
    return m;
  };

  // 1. Dark / subtly coordinated roof headliner (tucked cleanly beneath interior ceiling)
  const liner = tagMesh(
    new THREE.Mesh(new THREE.BoxGeometry(cabinW * 0.92, 0.04, cabinLen * 0.88), headlinerMat),
  );
  liner.position.set(cabinCenterX, cabinFloorY + cabinH * 0.92, cabinCenterZ);
  group.add(liner);

  // 2. Sculpted front bucket seats + bolsters + contrast headrest piping + rear bench
  const seatBackGeo = new THREE.BoxGeometry(cabinW * 0.34, cabinH * 0.48, 0.13);
  const bolsterGeo = new THREE.BoxGeometry(0.055, cabinH * 0.42, 0.17);
  const headrestGeo = new THREE.BoxGeometry(cabinW * 0.2, 0.16, 0.1);
  const stitchStripGeo = new THREE.BoxGeometry(cabinW * 0.3, 0.025, 0.145);

  for (const sx of [-cabinW * 0.24, cabinW * 0.24]) {
    const back = tagMesh(new THREE.Mesh(seatBackGeo, seatMat));
    back.position.set(cabinCenterX + sx, cabinFloorY + cabinH * 0.38, cabinCenterZ - cabinLen * 0.04);
    back.rotation.x = 0.16;

    const bL = tagMesh(new THREE.Mesh(bolsterGeo, seatMat));
    bL.position.set(cabinCenterX + sx - cabinW * 0.16, cabinFloorY + cabinH * 0.36, cabinCenterZ - cabinLen * 0.06);
    const bR = tagMesh(new THREE.Mesh(bolsterGeo, seatMat));
    bR.position.set(cabinCenterX + sx + cabinW * 0.16, cabinFloorY + cabinH * 0.36, cabinCenterZ - cabinLen * 0.06);

    const head = tagMesh(new THREE.Mesh(headrestGeo, seatMat));
    head.position.set(cabinCenterX + sx, cabinFloorY + cabinH * 0.68, cabinCenterZ - cabinLen * 0.01);

    const stitch = tagMesh(new THREE.Mesh(stitchStripGeo, stitchMat));
    stitch.position.set(cabinCenterX + sx, cabinFloorY + cabinH * 0.54, cabinCenterZ - cabinLen * 0.04);

    group.add(back, bL, bR, head, stitch);
  }

  // Rear bench seat + headrests
  const rearBench = tagMesh(
    new THREE.Mesh(new THREE.BoxGeometry(cabinW * 0.84, cabinH * 0.44, 0.16), seatMat),
  );
  rearBench.position.set(cabinCenterX, cabinFloorY + cabinH * 0.36, cabinCenterZ + cabinLen * 0.34);
  rearBench.rotation.x = 0.12;
  group.add(rearBench);

  for (const rx of [-cabinW * 0.26, cabinW * 0.26]) {
    const rHead = tagMesh(new THREE.Mesh(headrestGeo, seatMat));
    rHead.position.set(cabinCenterX + rx, cabinFloorY + cabinH * 0.64, cabinCenterZ + cabinLen * 0.36);
    group.add(rHead);
  }

  // 3. Coordinated door card inserts along left & right interior sides
  const doorInsertGeo = new THREE.BoxGeometry(0.04, cabinH * 0.26, cabinLen * 0.72);
  for (const side of [-1, 1]) {
    const ins = tagMesh(new THREE.Mesh(doorInsertGeo, seatMat));
    ins.position.set(cabinCenterX + side * (cabinW * 0.46), cabinFloorY + cabinH * 0.26, cabinCenterZ + 0.02);
    group.add(ins);
  }

  // 4. Dashboard, center console + illuminated screen accent, and driver steering wheel rim
  const dash = tagMesh(
    new THREE.Mesh(new THREE.BoxGeometry(cabinW * 0.9, cabinH * 0.24, 0.32), dashMat),
  );
  dash.position.set(cabinCenterX, cabinFloorY + cabinH * 0.34, cabinCenterZ - cabinLen * 0.42);
  group.add(dash);

  const consoleMesh = tagMesh(
    new THREE.Mesh(new THREE.BoxGeometry(0.24, cabinH * 0.22, cabinLen * 0.44), dashMat),
  );
  consoleMesh.position.set(cabinCenterX, cabinFloorY + cabinH * 0.2, cabinCenterZ - cabinLen * 0.1);
  group.add(consoleMesh);

  const screen = tagMesh(new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.11, 0.025), screenMat));
  screen.position.set(cabinCenterX, cabinFloorY + cabinH * 0.48, cabinCenterZ - cabinLen * 0.36);
  screen.rotation.x = -0.18;
  group.add(screen);

  // Driver steering wheel rim (left-hand drive: -X in vehicle space facing -Z)
  const wheelRim = tagMesh(new THREE.Mesh(new THREE.TorusGeometry(0.145, 0.02, 8, 20), dashMat));
  wheelRim.position.set(cabinCenterX - cabinW * 0.24, cabinFloorY + cabinH * 0.46, cabinCenterZ - cabinLen * 0.29);
  wheelRim.rotation.x = 0.42;
  group.add(wheelRim);

  const updateInteriorColor = (hex: string): void => {
    const base = new THREE.Color(hex);
    seatMat.color.copy(base);
    seatMat.needsUpdate = true;

    // Subtle dark charcoal headliner coordinated 10% toward selected interior color
    headlinerMat.color.set('#141518').lerp(base, 0.1);
    headlinerMat.needsUpdate = true;

    // Contrast stitching (warm light stitch on dark leather, subtle charcoal stitch on ivory white)
    const lum = base.r * 0.299 + base.g * 0.587 + base.b * 0.114;
    stitchMat.color.set(lum > 0.65 ? '#3a3530' : '#dcd3c4');
    stitchMat.needsUpdate = true;
  };
  updateInteriorColor(initialInteriorHex);

  return {
    group,
    updateInteriorColor,
    dispose() {
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      });
      seatMat.dispose();
      stitchMat.dispose();
      headlinerMat.dispose();
      dashMat.dispose();
      screenMat.dispose();
    },
  };
}

const UP_AXIS = new THREE.Vector3(0, 1, 0);
const tmpDir = new THREE.Vector3();

function alignStrut(mesh: THREE.Mesh, start: THREE.Vector3, end: THREE.Vector3): void {
  tmpDir.copy(end).sub(start);
  const length = Math.max(tmpDir.length(), 0.05);
  mesh.position.copy(start).add(end).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(UP_AXIS, tmpDir.normalize());
  mesh.scale.set(1, length, 1);
}

function createTubeBar(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  mat: THREE.Material,
): THREE.Mesh {
  const dir = b.clone().sub(a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(radius, radius, len, 10);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(UP_AXIS, dir.normalize());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function buildOffroadWheel(
  radius: number,
  width: number,
  mats: {
    tire: THREE.Material;
    tread: THREE.Material;
    rim: THREE.Material;
    hub: THREE.Material;
  },
): THREE.Group {
  const group = new THREE.Group();
  const halfW = width * 0.5;
  const rimR = radius * 0.55;

  const profile: THREE.Vector2[] = [
    new THREE.Vector2(rimR, -halfW * 0.84),
    new THREE.Vector2(radius * 0.78, -halfW * 0.98),
    new THREE.Vector2(radius * 0.94, -halfW * 0.94),
    new THREE.Vector2(radius, -halfW * 0.76),
    new THREE.Vector2(radius, halfW * 0.76),
    new THREE.Vector2(radius * 0.94, halfW * 0.94),
    new THREE.Vector2(radius * 0.78, halfW * 0.98),
    new THREE.Vector2(rimR, halfW * 0.84),
  ];
  const tireGeo = new THREE.LatheGeometry(profile, 28);
  tireGeo.rotateZ(Math.PI / 2);
  const tire = new THREE.Mesh(tireGeo, mats.tire);
  tire.castShadow = true;
  tire.receiveShadow = true;
  group.add(tire);

  const lugCount = 16;
  const lugGeo = new THREE.BoxGeometry(width * 0.78, 0.04, 0.075);
  for (let i = 0; i < lugCount; i++) {
    const angle = (i / lugCount) * Math.PI * 2;
    const lug = new THREE.Mesh(lugGeo, mats.tread);
    lug.position.set(0, Math.cos(angle) * (radius - 0.008), Math.sin(angle) * (radius - 0.008));
    lug.rotation.x = angle;
    lug.castShadow = true;
    group.add(lug);
  }

  const rimGeo = new THREE.CylinderGeometry(rimR * 1.02, rimR * 1.02, width * 0.78, 18);
  rimGeo.rotateZ(Math.PI / 2);
  const rim = new THREE.Mesh(rimGeo, mats.rim);
  rim.receiveShadow = true;
  group.add(rim);

  const lipGeo = new THREE.TorusGeometry(rimR * 0.96, 0.024, 8, 22);
  lipGeo.rotateY(Math.PI / 2);
  const outerLip = new THREE.Mesh(lipGeo, mats.rim);
  outerLip.position.x = halfW * 0.74;
  const innerLip = outerLip.clone();
  innerLip.position.x = -halfW * 0.74;
  group.add(outerLip, innerLip);

  const spokeGeo = new THREE.BoxGeometry(width * 0.84, rimR * 0.9, 0.055);
  for (let s = 0; s < 5; s++) {
    const spoke = new THREE.Mesh(spokeGeo, mats.rim);
    spoke.rotation.x = (s / 5) * Math.PI;
    group.add(spoke);
  }

  const hubCapGeo = new THREE.CylinderGeometry(rimR * 0.34, rimR * 0.38, width * 0.9, 12);
  hubCapGeo.rotateZ(Math.PI / 2);
  const hubCap = new THREE.Mesh(hubCapGeo, mats.hub);
  group.add(hubCap);

  return group;
}

/**
 * Clean sculpted desert SUV fallback displayed while a GLB loads or when /models/rig.glb is absent.
 */
function buildFallbackDesertBody(
  config: VehicleConfig,
  mats: {
    body: THREE.Material;
    accent: THREE.Material;
    armor: THREE.Material;
    cage: THREE.Material;
    glass: THREE.Material;
    skid: THREE.Material;
    headlight: THREE.Material;
    brakeLight: THREE.Material;
  },
): THREE.Group {
  const chassis = new THREE.Group();

  const bodyWidth = 1.56;
  const bodyShape = new THREE.Shape();
  bodyShape.moveTo(-2.06, 0.04);
  bodyShape.lineTo(-2.12, 0.28);
  bodyShape.lineTo(-1.92, 0.5);
  bodyShape.lineTo(-0.76, 0.58);
  bodyShape.lineTo(-0.36, 1.04);
  bodyShape.lineTo(1.52, 1.04);
  bodyShape.lineTo(1.94, 0.56);
  bodyShape.lineTo(2.04, 0.24);
  bodyShape.lineTo(1.74, 0.04);
  bodyShape.lineTo(1.18, 0.06);
  bodyShape.lineTo(0.86, -0.12);
  bodyShape.lineTo(-0.88, -0.12);
  bodyShape.lineTo(-1.18, 0.06);
  bodyShape.closePath();

  const bodyGeo = new THREE.ExtrudeGeometry(bodyShape, {
    depth: bodyWidth,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.065,
    bevelSegments: 3,
    curveSegments: 8,
  });
  bodyGeo.translate(0, 0, -bodyWidth * 0.5);
  bodyGeo.rotateY(-Math.PI / 2);
  bodyGeo.computeVertexNormals();

  const mainBody = new THREE.Mesh(bodyGeo, mats.body);
  mainBody.castShadow = true;
  mainBody.receiveShadow = true;
  chassis.add(mainBody);

  const fenderShape = new THREE.Shape();
  fenderShape.moveTo(-0.56, -0.02);
  fenderShape.quadraticCurveTo(-0.36, 0.22, 0.0, 0.24);
  fenderShape.quadraticCurveTo(0.36, 0.22, 0.56, -0.02);
  fenderShape.lineTo(0.45, -0.08);
  fenderShape.quadraticCurveTo(0.0, 0.12, -0.45, -0.08);
  fenderShape.closePath();

  const fenderGeo = new THREE.ExtrudeGeometry(fenderShape, {
    depth: 0.24,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.025,
    bevelSegments: 2,
  });
  fenderGeo.translate(0, 0, -0.12);
  fenderGeo.rotateY(-Math.PI / 2);

  for (const wl of getWheelLocalPositions(config)) {
    const fender = new THREE.Mesh(fenderGeo, mats.armor);
    fender.position.set(Math.sign(wl.x) * 0.88, 0.27, wl.z);
    fender.castShadow = true;
    fender.receiveShadow = true;
    chassis.add(fender);
  }

  const skidPlate = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.06, 0.78), mats.skid);
  skidPlate.position.set(0, -0.09, -1.94);
  skidPlate.rotation.x = 0.44;
  skidPlate.castShadow = true;
  chassis.add(skidPlate);

  const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.54, 0.06), mats.glass);
  windshield.position.set(0, 0.81, -0.59);
  windshield.rotation.x = -0.68;
  chassis.add(windshield);

  const sideWin = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.38, 1.98), mats.glass);
  sideWin.position.set(0, 0.81, 0.48);
  chassis.add(sideWin);

  const roofRack = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.06, 1.65), mats.cage);
  roofRack.position.set(0, 1.14, 0.52);
  roofRack.castShadow = true;
  chassis.add(roofRack);

  const tubeR = 0.032;
  for (const sx of [-0.66, 0.66]) {
    chassis.add(
      createTubeBar(new THREE.Vector3(sx, 1.12, -0.32), new THREE.Vector3(sx, 1.12, 1.44), tubeR, mats.cage),
    );
  }

  const grille = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.22, 0.08), mats.accent);
  grille.position.set(0, 0.34, -2.14);
  chassis.add(grille);

  const hlGeo = new THREE.BoxGeometry(0.28, 0.1, 0.05);
  for (const sx of [-0.64, 0.64]) {
    const hl = new THREE.Mesh(hlGeo, mats.headlight);
    hl.position.set(sx, 0.36, -2.13);
    chassis.add(hl);
  }

  const tlGeo = new THREE.BoxGeometry(0.32, 0.1, 0.05);
  for (const sx of [-0.62, 0.62]) {
    const tl = new THREE.Mesh(tlGeo, mats.brakeLight);
    tl.position.set(sx, 0.38, 2.04);
    chassis.add(tl);
  }

  return chassis;
}

function isDescendant(node: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  let p = node.parent;
  while (p) {
    if (p === ancestor) return true;
    p = p.parent;
  }
  return false;
}

interface WheelCornerCluster {
  nodes: THREE.Object3D[];
  center: THREE.Vector3;
  box: THREE.Box3;
}

/**
 * Finds all 4 wheel corners (FL, FR, RL, RR) and clusters EVERY tire, rim, hub, and rotor node
 * at each corner together so rubber tires and rim spokes always attach under ONE shared rotating
 * wheel pivot at their combined bounding-box center (zero rim-only spinning or static tires).
 */
function findFourUnifiedWheelClusters(
  model: THREE.Object3D,
  carBounds: THREE.Box3,
): WheelCornerCluster[] {
  const parts: Array<{ node: THREE.Object3D; center: THREE.Vector3; box: THREE.Box3 }> = [];
  const carCenter = carBounds.getCenter(new THREE.Vector3());
  const carSize = carBounds.getSize(new THREE.Vector3());
  model.updateMatrixWorld(true);

  const tryAcceptPart = (node: THREE.Object3D): boolean => {
    const box = new THREE.Box3().setFromObject(node);
    if (box.isEmpty()) return false;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // Reject merged multi-wheel meshes spanning across the whole car width or length
    if (size.x > carSize.x * 0.48 || size.z > carSize.z * 0.4) return false;
    // Must sit on the lower half of the vehicle
    if (center.y > carCenter.y + carSize.y * 0.12) return false;
    // Reject tiny bolts/nuts/caps
    if (Math.max(size.y, size.z) < carSize.y * 0.14) return false;

    parts.push({ node, center, box });
    return true;
  };

  model.traverse((node) => {
    if (!node.visible) return;
    const name = node.name.toLowerCase();
    if (
      name.includes('spare') ||
      name.includes('steering') ||
      name.includes('arch') ||
      name.includes('mudflap') ||
      name.includes('window') ||
      name.includes('indicator') ||
      name.includes('door') ||
      name.includes('body') ||
      name.includes('bumper')
    ) {
      return;
    }

    const isWheelContainerName =
      /^(?:tire|tyre|wheel|rim)[_\-\s]?\d*$/i.test(node.name) ||
      /^(?:t:)?w[1-4]$/i.test(node.name) ||
      /^\[?wheel[_\-\s]?[a-z0-9\]_]*$/i.test(node.name) ||
      /^hub_(?:lf|rf|lr|rr)/i.test(node.name) ||
      /(?:fl|fr|rl|rr|lf|rf|lr).*(?:wheel|tire|tyre|rim)|(?:wheel|tire|tyre|rim).*(?:fl|fr|rl|rr|lf|rf|lr)/i.test(
        name,
      );

    if (isWheelContainerName) {
      if (!tryAcceptPart(node) && node.children.length >= 2) {
        for (const child of node.children) {
          if (child.visible) tryAcceptPart(child);
        }
      }
      return;
    }

    // Also catch material-identified rubber tires / rotors whose node names are generic (e.g. Raptor Object_39/42/47)
    if (node instanceof THREE.Mesh) {
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      const isWheelPartMat = mats.some((m) =>
        /tyrewallblack\.00[12]|discbrake|rimmi_changea/i.test(m.name),
      );
      if (isWheelPartMat) {
        tryAcceptPart(node);
      }
    }
  });

  // Deduplicate parent/child overlaps (keep outermost accepted container per wheel part)
  const deduped = parts.filter(
    (p) => !parts.some((other) => other !== p && isDescendant(p.node, other.node)),
  );

  if (deduped.length < 4) return [];

  // Bucket parts into the 4 vehicle quadrants: [FL, FR, RL, RR] (nose faces -Z, right is +X)
  const buckets: Array<typeof deduped> = [[], [], [], []];
  for (const p of deduped) {
    const isRear = p.center.z >= carCenter.z;
    const isRight = p.center.x >= carCenter.x;
    const qi = (isRear ? 2 : 0) + (isRight ? 1 : 0);
    buckets[qi].push(p);
  }

  // Every corner must contain at least one valid tire/wheel mesh
  if (buckets.some((b) => b.length === 0)) return [];

  const clusters: WheelCornerCluster[] = [];
  for (const bucket of buckets) {
    const combinedBox = new THREE.Box3();
    for (const item of bucket) {
      combinedBox.union(item.box);
    }
    const cSize = combinedBox.getSize(new THREE.Vector3());
    if (cSize.x > carSize.x * 0.5 || cSize.z > carSize.z * 0.42) {
      return [];
    }
    clusters.push({
      nodes: bucket.map((item) => item.node),
      center: combinedBox.getCenter(new THREE.Vector3()),
      box: combinedBox,
    });
  }

  // Verify front/rear axle separation and left/right track width
  const frontZ = (clusters[0].center.z + clusters[1].center.z) * 0.5;
  const rearZ = (clusters[2].center.z + clusters[3].center.z) * 0.5;
  if (Math.abs(rearZ - frontZ) < carSize.z * 0.3) return [];

  const trackFront = Math.abs(clusters[1].center.x - clusters[0].center.x);
  if (trackFront < carSize.x * 0.35) return [];

  return clusters;
}

/**
 * Hides any baked-in merged/static wheel, tire, or rim meshes on GLBs without 4 separate wheel
 * nodes (e.g. Defender 130, 2021 RAM 1500 TRX `polySurface*_Wheel1A_*`) and returns their exact
 * measured bounds so 4 clean unified runtime wheel assemblies align 1:1 with zero duplicate layers.
 */
function hideMergedWheelMeshes(model: THREE.Object3D): THREE.Box3 | null {
  const mergedBounds = new THREE.Box3();
  let foundAny = false;
  model.updateMatrixWorld(true);

  model.traverse((node) => {
    if (!node.visible) return;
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
      name.includes('calliper')
    ) {
      return;
    }

    const nameMatchesWheel =
      /^(?:tyre|tire|blk_rim|wheel_rim)[_\-\s]?\d*$/i.test(node.name) ||
      /^\[?wheel[_\-\s]?[a-z0-9\]_]*$/i.test(node.name) ||
      /^hub_(?:lf|rf|lr|rr)/i.test(node.name) ||
      /(?:_|^)(?:wheel\d*[a-z]?|3dwheel\d*[a-z]?|tire\d*|tyre\d*)(?:_|$)/i.test(name);

    let matMatchesWheel = false;
    if (node instanceof THREE.Mesh) {
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      matMatchesWheel = mats.some((m) => {
        const mn = m.name.toLowerCase();
        if (mn.includes('caliper') || mn.includes('calliper') || mn.includes('steering') || mn.includes('spare')) {
          return false;
        }
        return /(?:3dwheel|wheel\d*[a-z]?|tyrewall|tire|tyre)/i.test(mn);
      });
    }

    if (!nameMatchesWheel && !matMatchesWheel) return;

    const box = new THREE.Box3().setFromObject(node);
    if (!box.isEmpty()) {
      mergedBounds.union(box);
      foundAny = true;
    }
    node.visible = false;
  });

  return foundAny ? mergedBounds : null;
}

export function createOffroadRig(
  config: VehicleConfig,
  rigOptions?: { enableSpotlights?: boolean },
): OffroadRigVisual {
  const enableSpotlights = rigOptions?.enableSpotlights ?? true;
  const root = new THREE.Group();
  root.rotation.order = 'YXZ';

  // Grounded soft radial undercarriage ambient-occlusion shadow (mimics ray-traced chassis contact darkening)
  const contactAoGeo = new THREE.PlaneGeometry(3.25, 5.45);
  contactAoGeo.rotateX(-Math.PI / 2);
  const contactAoMat = new THREE.MeshBasicMaterial({
    map: getContactAoTexture(),
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const contactAoMesh = new THREE.Mesh(contactAoGeo, contactAoMat);
  contactAoMesh.name = 'vehicle_chassis_contact_ao';
  contactAoMesh.position.set(0, -0.78, 0);
  contactAoMesh.renderOrder = 2;
  root.add(contactAoMesh);

  let envIntensityScale = 1.15;
  let contactAoScale = 1.0;

  let isDisposed = false;
  let activeLoadToken = 0;
  let accessoryState: VehicleAccessoryState = createDefaultAccessoryState();
  let internalClockS = 0;
  let lastAppliedRainWetness = -1;

  const computeNeutralHubY = (): number => {
    const staticComp = (config.mass * config.gravity) / (4 * config.springStiffness);
    return -(config.restSuspensionLength - staticComp);
  };

  // --- Fallback Procedural Rig (Range Rover / Desert SUV silhouette) ---
  const fallbackGroup = new THREE.Group();
  root.add(fallbackGroup);

  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#c9c2b2', // Classic desert sand-silver Range Rover finish
    roughness: 0.55,
    metalness: 0.16,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: '#26292d',
    roughness: 0.78,
    metalness: 0.15,
  });
  const armorMat = new THREE.MeshStandardMaterial({
    color: '#1e2124',
    roughness: 0.86,
    metalness: 0.14,
  });
  const cageMat = new THREE.MeshStandardMaterial({
    color: '#2b2e33',
    roughness: 0.64,
    metalness: 0.36,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: '#1b2832',
    roughness: 0.12,
    metalness: 0.22,
    transparent: true,
    opacity: 0.3,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const skidMat = new THREE.MeshStandardMaterial({
    color: '#8d9399',
    roughness: 0.48,
    metalness: 0.62,
  });
  const springMat = new THREE.MeshStandardMaterial({
    color: '#7a4424',
    roughness: 0.52,
    metalness: 0.38,
  });
  const shockRodMat = new THREE.MeshStandardMaterial({
    color: '#9aa0a6',
    roughness: 0.32,
    metalness: 0.75,
  });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: '#e8e4d8',
    emissive: '#d8d2be',
    emissiveIntensity: 0.18,
    roughness: 0.25,
  });
  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: '#5a1616',
    emissive: '#c82020',
    emissiveIntensity: 0.15,
    roughness: 0.35,
  });

  const defaultRim = getRimSwatch(DEFAULT_RIM_COLOR_ID);
  const wheelMats = {
    tire: new THREE.MeshStandardMaterial({ color: '#1b1c1e', roughness: 0.94, metalness: 0.02 }),
    tread: new THREE.MeshStandardMaterial({ color: '#151617', roughness: 0.96, metalness: 0.02 }),
    rim: new THREE.MeshStandardMaterial({
      color: defaultRim.hex,
      roughness: defaultRim.roughness,
      metalness: defaultRim.metalness,
    }),
    hub: new THREE.MeshStandardMaterial({ color: '#222529', roughness: 0.62, metalness: 0.35 }),
  };

  fallbackGroup.add(
    buildFallbackDesertBody(config, {
      body: bodyMat,
      accent: accentMat,
      armor: armorMat,
      cage: cageMat,
      glass: glassMat,
      skid: skidMat,
      headlight: headlightMat,
      brakeLight: brakeLightMat,
    }),
  );

  // Detailed cabin interior (seats, bolsters, steering wheel, console screen & dark headliner) inside fallback SUV
  const fallbackCabin = buildDetailedCabinInsert(
    0,
    0.54,
    0.44,
    1.44,
    0.48,
    1.76,
    getInteriorSwatch(DEFAULT_INTERIOR_COLOR_ID).hex,
  );
  fallbackGroup.add(fallbackCabin.group);

  // Mount Saudi license plates on fallback SUV bumpers
  const fallbackBounds = new THREE.Box3(
    new THREE.Vector3(-0.95, computeNeutralHubY() - config.wheelRadius, -2.14),
    new THREE.Vector3(0.95, 1.15, 2.04),
  );
  const fallbackGlassBox = new THREE.Box3(
    new THREE.Vector3(-0.83, 0.54, -0.82),
    new THREE.Vector3(0.83, 1.0, 1.47),
  );
  const fallbackCabinLayout: VehicleCabinLayout = computeVehicleCabinLayout(
    fallbackBounds,
    fallbackGlassBox,
    'range_rover',
  );
  const fallbackPlates = mountSaudiLicensePlates(
    fallbackGroup,
    fallbackBounds,
    DEFAULT_SAUDI_PLATE,
    getPaintSwatch(DEFAULT_PAINT_COLOR_ID).hex,
  );
  const fallbackLights = buildVehicleLightsRig(
    fallbackGroup,
    fallbackBounds,
    null,
    enableSpotlights,
  );
  const fallbackPanels = buildVehiclePanelsRig(
    fallbackGroup,
    null,
    fallbackBounds,
    getPaintSwatch(DEFAULT_PAINT_COLOR_ID).hex,
    false,
  );
  const fallbackCockpitRain = buildCockpitAndRainRig(
    fallbackBounds,
    fallbackGlassBox,
    fallbackCabinLayout,
    null,
    true,
  );
  fallbackGroup.add(fallbackCockpitRain.group);

  const proceduralWheels: ProceduralWheelVisual[] = [];
  const wheelLocal = getWheelLocalPositions(config);
  const armGeo = new THREE.CylinderGeometry(0.036, 0.036, 1.0, 8);
  const coilGeo = new THREE.CylinderGeometry(0.064, 0.064, 1.0, 10);
  const rodGeo = new THREE.CylinderGeometry(0.028, 0.028, 1.0, 8);

  const initHubY = computeNeutralHubY();
  for (let i = 0; i < 4; i++) {
    const wl = wheelLocal[i];
    const isFront = i < 2;
    const sideSign = Math.sign(wl.x);

    const hubGroup = new THREE.Group();
    hubGroup.position.set(wl.x, initHubY, wl.z);
    fallbackGroup.add(hubGroup);

    const steerPivot = new THREE.Group();
    hubGroup.add(steerPivot);

    const tireGroup = buildOffroadWheel(config.wheelRadius, 0.37, wheelMats);
    steerPivot.add(tireGroup);

    const lowerArmFront = new THREE.Mesh(armGeo, cageMat);
    lowerArmFront.castShadow = true;
    fallbackGroup.add(lowerArmFront);

    const lowerArmRear = new THREE.Mesh(armGeo, cageMat);
    lowerArmRear.castShadow = true;
    fallbackGroup.add(lowerArmRear);

    const coilSpring = new THREE.Mesh(coilGeo, springMat);
    coilSpring.castShadow = true;
    fallbackGroup.add(coilSpring);

    const shockRod = new THREE.Mesh(rodGeo, shockRodMat);
    fallbackGroup.add(shockRod);

    proceduralWheels.push({
      hubGroup,
      steerPivot,
      tireGroup,
      lowerArmFront,
      lowerArmRear,
      coilSpring,
      shockRod,
      frameFrontAnchor: new THREE.Vector3(sideSign * 0.42, -0.2, wl.z - 0.24),
      frameRearAnchor: new THREE.Vector3(sideSign * 0.42, -0.2, wl.z + 0.24),
      shockTowerAnchor: new THREE.Vector3(sideSign * 0.62, 0.24, wl.z),
      localX: wl.x,
      localZ: wl.z,
      isFront,
    });
  }

  // --- Active GLB Container ---
  const glbContainer = new THREE.Group();
  root.add(glbContainer);
  let glbWheels: (GlbWheelVisual | null)[] | null = null;
  let glbMountedGroup: THREE.Group | null = null;
  let glbPlates: MountedSaudiPlates | null = null;
  let glbCabinInsert: DetailedCabinVisual | null = null;
  let glbLights: VehicleLightsRig | null = null;
  let glbPanels: VehiclePanelsRig | null = null;
  let glbCockpitRain: CockpitAndRainRig | null = null;
  let activeCabinLayout: VehicleCabinLayout = fallbackCabinLayout;
  let isCockpitViewActive = false;
  let latestRainWetness = 0;
  let latestRainActive = 0;
  let latestNightFactor = 0;
  const tmpCockpitLocal = new THREE.Vector3();
  const tmpCockpitQuat = new THREE.Quaternion();
  const tmpHeadEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const tmpHeadQuat = new THREE.Quaternion();
  let activeBoundingRadius = 2.65;
  let mountedNeutralHubY = computeNeutralHubY();
  let currentPaintHex = getPaintSwatch(DEFAULT_PAINT_COLOR_ID).hex;
  let currentInteriorHex = getInteriorSwatch(DEFAULT_INTERIOR_COLOR_ID).hex;
  let currentRim: RimSwatch = getRimSwatch(DEFAULT_RIM_COLOR_ID);
  let currentPlate: SaudiPlateConfig = sanitizeSaudiPlate(DEFAULT_SAUDI_PLATE);

  const applyRimToFallbackMats = (rim: RimSwatch): void => {
    wheelMats.rim.color.set(rim.hex);
    wheelMats.rim.metalness = rim.metalness;
    wheelMats.rim.roughness = rim.roughness;
    wheelMats.rim.needsUpdate = true;
  };

  const setPaintColor = (paintHex: string): void => {
    currentPaintHex = paintHex;
    bodyMat.color.set(paintHex);
    bodyMat.roughness = paintHex === '#1a1a1a' ? 0.56 : 0.48;
    bodyMat.needsUpdate = true;
    fallbackPlates.updatePatchColor(paintHex);
    fallbackPanels.setPaintColor(paintHex);
    glbPlates?.updatePatchColor(paintHex);
    glbPanels?.setPaintColor(paintHex);
    if (glbMountedGroup) {
      applyVehicleCustomization(glbMountedGroup, {
        exteriorHex: currentPaintHex,
        interiorHex: currentInteriorHex,
        rim: currentRim,
      });
    }
  };

  const setInteriorColor = (interiorHex: string): void => {
    currentInteriorHex = interiorHex;
    fallbackCabin.updateInteriorColor(interiorHex);
    glbCabinInsert?.updateInteriorColor(interiorHex);
    if (glbMountedGroup) {
      applyVehicleCustomization(glbMountedGroup, {
        exteriorHex: currentPaintHex,
        interiorHex: currentInteriorHex,
        rim: currentRim,
      });
    }
  };

  const setRimColor = (rim: RimSwatch): void => {
    currentRim = rim;
    applyRimToFallbackMats(rim);
    if (glbMountedGroup) {
      applyVehicleCustomization(glbMountedGroup, {
        exteriorHex: currentPaintHex,
        interiorHex: currentInteriorHex,
        rim: currentRim,
      });
    }
  };

  const setLicensePlate = (plate: SaudiPlateConfig): void => {
    currentPlate = sanitizeSaudiPlate(plate);
    fallbackPlates.updatePlate(currentPlate);
    glbPlates?.updatePlate(currentPlate);
  };

  const clearCurrentGlb = (): void => {
    if (glbLights) {
      glbLights.dispose();
      glbLights = null;
    }
    if (glbPanels) {
      glbPanels.dispose();
      glbPanels = null;
    }
    if (glbPlates) {
      glbPlates.dispose();
      glbPlates = null;
    }
    if (glbCabinInsert) {
      glbCabinInsert.dispose();
      glbCabinInsert = null;
    }
    if (glbCockpitRain) {
      glbCockpitRain.dispose();
      glbCockpitRain = null;
    }
    if (glbMountedGroup) {
      glbContainer.remove(glbMountedGroup);
      glbMountedGroup = null;
    }
    glbWheels = null;
    activeCabinLayout = fallbackCabinLayout;
    activeBoundingRadius = 2.65;
  };

  const setVehicle = (spec: VehicleSpec, options?: SetVehicleOptions): void => {
    const token = ++activeLoadToken;
    if (options?.paintHex) {
      currentPaintHex = options.paintHex;
      bodyMat.color.set(currentPaintHex);
      bodyMat.roughness = currentPaintHex === '#1a1a1a' ? 0.56 : 0.48;
      bodyMat.needsUpdate = true;
      fallbackPlates.updatePatchColor(currentPaintHex);
    }
    if (options?.interiorHex) {
      currentInteriorHex = options.interiorHex;
      fallbackCabin.updateInteriorColor(currentInteriorHex);
    }
    if (options?.rim) {
      currentRim = options.rim;
      applyRimToFallbackMats(currentRim);
    }
    if (options?.plate) {
      currentPlate = sanitizeSaudiPlate(options.plate);
      fallbackPlates.updatePlate(currentPlate);
    }

    clearCurrentGlb();
    fallbackGroup.visible = true;
    options?.onLoadingChange?.(true);

    void loadVehicleGlbWithFallback(spec, options?.ownedVehicleIds).then((resolved) => {
      if (isDisposed || token !== activeLoadToken) return;
      options?.onLoadingChange?.(false);

      if (!resolved) {
        // Keep clean sculpted fallback visible only when no catalog GLB is available
        fallbackGroup.visible = true;
        return;
      }

      const { scene: cachedScene, resolvedSpec } = resolved;
      const model = cachedScene.clone(true);
      hideStockLicensePlates(model);
      const customResult = applyVehicleCustomization(model, {
        exteriorHex: currentPaintHex,
        interiorHex: currentInteriorHex,
        rim: currentRim,
      });

      const stagedGroup = new THREE.Group();
      const alignGroup = new THREE.Group();
      alignGroup.add(model);
      stagedGroup.add(alignGroup);

      // Ensure clean unit scale before measuring to prevent any double-scaling
      alignGroup.scale.setScalar(1);
      alignGroup.position.set(0, 0, 0);

      // Apply deterministic per-model orientation so every vehicle drives forward along -Z
      model.rotation.y = resolvedSpec.yawOffset;
      stagedGroup.updateMatrixWorld(true);

      // Compute robust outlier-filtered bounds (handles models with distant Collada artifacts)
      const cleanBounds = computeRobustModelBounds(model);
      const rawSize = cleanBounds.getSize(new THREE.Vector3());
      const rawCenter = cleanBounds.getCenter(new THREE.Vector3());

      const wheelClusters = findFourUnifiedWheelClusters(model, cleanBounds);
      const neutralHubY = computeNeutralHubY();
      mountedNeutralHubY = neutralHubY;
      const groundContactY =
        neutralHubY - config.wheelRadius + (resolvedSpec.groundOffsetY ?? spec.groundOffsetY ?? 0);

      // Normalize strictly to targetLength (~4.75m-5.2m) along the longitudinal Z axis so no model appears tiny
      const rawLength = Math.max(rawSize.z, rawSize.x, 0.0001);
      const lengthBasedScale = spec.targetLength / rawLength;
      const physicsWheelbase = Math.abs(config.frontAxleZ) + Math.abs(config.rearAxleZ);

      let scale = lengthBasedScale;
      let centerX = rawCenter.x;
      let centerZ = rawCenter.z;
      let bottomY = cleanBounds.min.y;

      if (wheelClusters.length === 4) {
        const frontZ = (wheelClusters[0].center.z + wheelClusters[1].center.z) * 0.5;
        const rearZ = (wheelClusters[2].center.z + wheelClusters[3].center.z) * 0.5;
        const modelWheelbase = Math.abs(rearZ - frontZ);

        if (modelWheelbase > 0.0001) {
          const wbScale = physicsWheelbase / modelWheelbase;
          // Only adopt wheelbase scale when resulting bumper-to-bumper length stays within realistic 4.5m..5.35m
          const resultingLen = rawLength * wbScale;
          if (resultingLen >= 4.5 && resultingLen <= 5.35) {
            scale = wbScale;
          }
        }
        centerX = wheelClusters.reduce((acc, w) => acc + w.center.x, 0) / 4;
        centerZ = (frontZ + rearZ) * 0.5;
        bottomY = Math.min(...wheelClusters.map((w) => w.box.min.y));
      }

      alignGroup.scale.setScalar(scale);
      alignGroup.position.set(
        -centerX * scale,
        groundContactY - bottomY * scale,
        -centerZ * scale,
      );
      stagedGroup.updateMatrixWorld(true);

      // Compute final normalized bounds, hide any built-in/geometric stock plates, & mount flush Saudi plates
      const finalBounds = computeRobustModelBounds(alignGroup);
      const finalSize = finalBounds.getSize(new THREE.Vector3());
      activeBoundingRadius = Math.max(2.4, Math.min(3.15, finalSize.length() * 0.5));

      // Detect cabin window glass bounds & optional native steering wheel node in normalized stagedGroup space
      const cabinGlassBox = new THREE.Box3();
      let nativeSteeringNode: THREE.Object3D | null = null;
      alignGroup.traverse((node) => {
        if (
          !nativeSteeringNode &&
          /steer|steering_wheel|volant/i.test(node.name) &&
          !/wheel_?[0-9]|tire|knuckle|rack/i.test(node.name)
        ) {
          nativeSteeringNode = node;
        }
        if (!(node instanceof THREE.Mesh) || !node.visible) return;
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        let hasCabinGlassMat = false;
        for (const m of mats) {
          if (
            /glass|gls|window|windshield|sunroof|moonroof/i.test(m.name) &&
            !/light|lamp|orange|red|ind_|mr_glass|mirror|defogger/i.test(m.name)
          ) {
            hasCabinGlassMat = true;
            // Ensure windshield & cabin windows keep a clean neutral dark glass clearcoat with low specular glare
            if (m instanceof THREE.MeshStandardMaterial) {
              m.side = THREE.DoubleSide;
              m.transparent = true;
              if (m.color.r > 0.45 && m.color.g > 0.45 && m.color.b > 0.45) {
                m.color.set('#1c2430');
              }
              m.opacity = Math.min(m.opacity, 0.22);
              m.metalness = Math.min(m.metalness, 0.14);
              m.roughness = Math.max(0.14, Math.min(m.roughness, 0.24));
              m.envMapIntensity = 0.38;
              m.depthWrite = false;
              m.needsUpdate = true;
            }
          }
        }
        if (!hasCabinGlassMat) return;
        const b = new THREE.Box3().setFromObject(node);
        if (!b.isEmpty() && b.max.y > finalBounds.min.y + finalSize.y * 0.55) {
          cabinGlassBox.union(b);
        }
      });
      activeCabinLayout = computeVehicleCabinLayout(
        finalBounds,
        cabinGlassBox.isEmpty() ? null : cabinGlassBox,
        resolvedSpec.id,
      );

      hideStockLicensePlates(alignGroup, finalBounds);
      glbPlates = mountSaudiLicensePlates(stagedGroup, finalBounds, currentPlate, currentPaintHex);

      // For GLBs without named native cabin materials (e.g. suv_4x4.glb, land_cruiser_j200.glb),
      // mount our detailed cabin insert cleanly inside the greenhouse aligned with seat anchors
      if (customResult.interiorMatsTinted === 0) {
        const finalCenter = finalBounds.getCenter(new THREE.Vector3());
        glbCabinInsert = buildDetailedCabinInsert(
          finalCenter.x,
          finalBounds.min.y + finalSize.y * 0.45,
          activeCabinLayout.frontRowZ + 0.24,
          finalSize.x * 0.64,
          finalSize.y * 0.44,
          finalSize.z * 0.36,
          currentInteriorHex,
        );
        stagedGroup.add(glbCabinInsert.group);
      }

      glbCockpitRain = buildCockpitAndRainRig(
        finalBounds,
        cabinGlassBox.isEmpty() ? null : cabinGlassBox,
        activeCabinLayout,
        nativeSteeringNode,
        customResult.interiorMatsTinted === 0,
      );
      stagedGroup.add(glbCockpitRain.group);

      // Attach BOTH rubber tire and rim/hub meshes per corner under ONE shared rotating wheel pivot
      // at their combined bounding-box center so treads and spokes spin/steer/squish in 100% sync.
      if (wheelClusters.length === 4) {
        const boundWheels: (GlbWheelVisual | null)[] = [null, null, null, null];

        for (let i = 0; i < 4; i++) {
          const cluster = wheelClusters[i];
          const combinedBox = new THREE.Box3();
          for (const partNode of cluster.nodes) {
            combinedBox.union(new THREE.Box3().setFromObject(partNode));
          }
          const localCenter = combinedBox.getCenter(new THREE.Vector3());
          const size = combinedBox.getSize(new THREE.Vector3());
          const radius = Math.max(0.32, size.y * 0.5);

          const hubGroup = new THREE.Group();
          hubGroup.position.copy(localCenter);
          stagedGroup.add(hubGroup);

          const steerPivot = new THREE.Group();
          hubGroup.add(steerPivot);

          const spinPivot = new THREE.Group();
          steerPivot.add(spinPivot);

          stagedGroup.updateMatrixWorld(true);
          for (const partNode of cluster.nodes) {
            spinPivot.attach(partNode);
          }

          boundWheels[i] = {
            hubGroup,
            steerPivot,
            spinPivot,
            baseHubY: localCenter.y,
            wheelRadius: radius,
            isFront: i < 2,
          };
        }

        glbWheels = boundWheels;
      } else {
        // Keep ORIGINAL GLB rims & tires on merged-wheel models (e.g. 2021 RAM 1500 TRX & Defender 130)
        // by splitting the merged wheel meshes into 4 quadrant corners instead of replacing them with flat discs!
        const splitCorners = splitMergedGlbWheelsIntoFourCorners(
          stagedGroup,
          alignGroup,
          finalBounds,
        );

        if (splitCorners && splitCorners.length === 4) {
          const boundSplit: (GlbWheelVisual | null)[] = [null, null, null, null];
          for (let i = 0; i < 4; i++) {
            const sc = splitCorners[i];
            const size = sc.box.getSize(new THREE.Vector3());
            const radius = Math.max(0.34, size.y * 0.5);

            const hubGroup = new THREE.Group();
            hubGroup.position.copy(sc.center);
            stagedGroup.add(hubGroup);

            const steerPivot = new THREE.Group();
            hubGroup.add(steerPivot);

            const spinPivot = new THREE.Group();
            steerPivot.add(spinPivot);

            for (const slicedMesh of sc.meshes) {
              // Offset sliced geometry from stagedGroup space into spinPivot local center
              slicedMesh.geometry.translate(-sc.center.x, -sc.center.y, -sc.center.z);
              spinPivot.add(slicedMesh);
            }

            boundSplit[i] = {
              hubGroup,
              steerPivot,
              spinPivot,
              baseHubY: sc.center.y,
              wheelRadius: radius,
              isFront: i < 2,
            };
          }
          glbWheels = boundSplit;
        } else {
          // Last-resort fallback only if a GLB genuinely has zero wheel meshes at all
          const mergedWheelBox = hideMergedWheelMeshes(model);
          const halfTrack = mergedWheelBox
            ? Math.max(0.76, Math.min(1.12, (mergedWheelBox.max.x - mergedWheelBox.min.x) * 0.5 - 0.17))
            : config.halfTrack;
          const wheelRadius = mergedWheelBox
            ? Math.max(0.38, Math.min(0.47, (mergedWheelBox.max.y - mergedWheelBox.min.y) * 0.5))
            : config.wheelRadius;
          const frontZ = mergedWheelBox ? mergedWheelBox.min.z + wheelRadius : config.frontAxleZ;
          const rearZ = mergedWheelBox ? mergedWheelBox.max.z - wheelRadius : config.rearAxleZ;
          const hubY = groundContactY + wheelRadius;

          const cornerPositions: Array<[number, number]> = [
            [-halfTrack, frontZ],
            [halfTrack, frontZ],
            [-halfTrack, rearZ],
            [halfTrack, rearZ],
          ];
          const fallbackBound: (GlbWheelVisual | null)[] = [null, null, null, null];
          for (let i = 0; i < 4; i++) {
            const [wx, wz] = cornerPositions[i];
            const hubGroup = new THREE.Group();
            hubGroup.position.set(wx, hubY, wz);
            stagedGroup.add(hubGroup);

            const steerPivot = new THREE.Group();
            hubGroup.add(steerPivot);

            const spinPivot = new THREE.Group();
            steerPivot.add(spinPivot);

            const wheelMesh = buildOffroadWheel(wheelRadius, 0.34, wheelMats);
            spinPivot.add(wheelMesh);

            fallbackBound[i] = {
              hubGroup,
              steerPivot,
              spinPivot,
              baseHubY: hubY,
              wheelRadius,
              isFront: i < 2,
            };
          }
          glbWheels = fallbackBound;
        }
      }

      // Mount functional lights/blinkers & openable hood/trunk/doors rig onto the normalized GLB
      const isPickupModel =
        resolvedSpec.id === 'ford_f150_raptor' || resolvedSpec.id === 'ram_1500_trx';
      glbLights = buildVehicleLightsRig(stagedGroup, finalBounds, alignGroup, enableSpotlights);
      glbPanels = buildVehiclePanelsRig(
        stagedGroup,
        alignGroup,
        finalBounds,
        currentPaintHex,
        isPickupModel,
      );

      // Re-apply saved exterior paint, chrome protection, interior upholstery & rim colors after
      // normalization & wheel reparenting so two-tone artifacts never return.
      applyVehicleCustomization(stagedGroup, {
        exteriorHex: currentPaintHex,
        interiorHex: currentInteriorHex,
        rim: currentRim,
      });

      glbMountedGroup = stagedGroup;
      glbContainer.add(stagedGroup);
      fallbackGroup.visible = false;
    });
  };

  const tmpHubInner = new THREE.Vector3();
  const tmpCoilBottom = new THREE.Vector3();
  const tmpCoilEnd = new THREE.Vector3();
  const tmpSeatLocal = new THREE.Vector3();

  return {
    root,
    setVehicle,
    setPaintColor,
    setInteriorColor,
    setRimColor,
    setLicensePlate,
    setAccessoryState(partial: Partial<VehicleAccessoryState>) {
      accessoryState = { ...accessoryState, ...partial };
    },
    getAccessoryState() {
      return { ...accessoryState };
    },
    setRainWetness(wetness: number) {
      const clamped = Math.max(0, Math.min(1, wetness));
      latestRainWetness = clamped;
      if (Math.abs(clamped - lastAppliedRainWetness) < 0.03) return;
      lastAppliedRainWetness = clamped;

      const isBlack = currentPaintHex.toLowerCase() === '#1a1a1a';
      const baseBodyRough = isBlack ? 0.44 : 0.34;
      const wetRough = baseBodyRough * (1 - clamped * 0.48);
      bodyMat.roughness = wetRough;
      bodyMat.envMapIntensity = (isBlack ? 0.95 : 1.25) * envIntensityScale + clamped * 0.35;
      bodyMat.needsUpdate = true;

      glassMat.opacity = isCockpitViewActive ? 0.1 : 0.24;
      glassMat.roughness = Math.max(0.14, 0.22 - clamped * 0.06);
      glassMat.envMapIntensity = isCockpitViewActive ? 0.16 : 0.38 * envIntensityScale;
      glassMat.needsUpdate = true;

      if (glbMountedGroup) {
        glbMountedGroup.traverse((node) => {
          if (!(node instanceof THREE.Mesh)) return;
          const mats = Array.isArray(node.material) ? node.material : [node.material];
          for (const m of mats) {
            if (!(m instanceof THREE.MeshStandardMaterial)) continue;
            if (m.userData?.isVehicleLampMat) continue;
            // Gloss up painted exterior panels subtly when wet without disturbing chrome, lamp lenses, or matte tires
            if (m.metalness > 0.14 && m.metalness < 0.45 && m.roughness < 0.65 && !m.transparent) {
              m.roughness = Math.max(0.12, wetRough);
              m.envMapIntensity = ((isBlack ? 0.95 : 1.25) + clamped * 0.38) * envIntensityScale;
            } else if (
              m.transparent &&
              !/light|lamp|orange|red|ind_|brake|tail|drl|rev/i.test(m.name)
            ) {
              // Restrained neutral dark glass clearcoat on cabin windows so cockpit & night visibility stay crisp
              m.opacity = isCockpitViewActive ? Math.min(m.opacity, 0.1) : Math.min(m.opacity, 0.22);
              m.metalness = Math.min(m.metalness, 0.14);
              m.roughness = Math.max(0.14, 0.22 - clamped * 0.06);
              m.envMapIntensity = isCockpitViewActive
                ? 0.14
                : Math.min(0.48, (0.34 + clamped * 0.1) * envIntensityScale);
            } else if (m.metalness >= 0.72) {
              // Keep chrome grilles & alloy rims reflecting the live environment probe crisply
              m.envMapIntensity = (1.45 + clamped * 0.25) * envIntensityScale;
            }
          }
        });
      }
    },
    setRainWeatherState(wetness: number, rainActive: number, nightFactor: number) {
      latestRainWetness = Math.max(0, Math.min(1, wetness));
      latestRainActive = Math.max(0, Math.min(1, rainActive));
      latestNightFactor = Math.max(0, Math.min(1, nightFactor));
      this.setRainWetness(latestRainWetness);
    },
    setCockpitView(active: boolean) {
      if (isCockpitViewActive === active) return;
      isCockpitViewActive = active;
      const prevWet = lastAppliedRainWetness;
      lastAppliedRainWetness = -1;
      this.setRainWetness(Math.max(0, prevWet));
    },
    getCockpitCameraTransform(
      outEyePos: THREE.Vector3,
      outLookDir: THREE.Vector3,
      outUp: THREE.Vector3,
      state: VehicleState,
      headYawRad: number,
      headPitchRad: number,
    ) {
      root.updateMatrixWorld(true);
      const activeCockpit = glbMountedGroup && glbCockpitRain ? glbCockpitRain : fallbackCockpitRain;
      const avgSusp =
        (state.suspensionOffsets[0] +
          state.suspensionOffsets[1] +
          state.suspensionOffsets[2] +
          state.suspensionOffsets[3]) *
        0.25;
      // Subtle vertical seat suspension cushion bounce clamped tightly so head never hits roof
      const seatBounceY = Math.max(-0.045, Math.min(0.045, avgSusp * 0.32));

      tmpCockpitLocal.copy(activeCockpit.eyeLocalPos);
      tmpCockpitLocal.y += seatBounceY;
      if (glbMountedGroup) {
        tmpCockpitLocal.y += glbMountedGroup.position.y;
      }
      outEyePos.copy(tmpCockpitLocal).applyMatrix4(root.matrixWorld);

      root.getWorldQuaternion(tmpCockpitQuat);
      tmpHeadEuler.set(headPitchRad, headYawRad, 0, 'YXZ');
      tmpHeadQuat.setFromEuler(tmpHeadEuler);
      tmpCockpitQuat.multiply(tmpHeadQuat);

      // Local vehicle forward is -Z, up is +Y
      outLookDir.set(0, 0, -1).applyQuaternion(tmpCockpitQuat).normalize();
      outUp.set(0, 1, 0).applyQuaternion(tmpCockpitQuat).normalize();
    },
    setGraphicsScale(envScale: number, aoScale: number) {
      envIntensityScale = Math.max(0.5, Math.min(1.65, envScale));
      contactAoScale = Math.max(0.2, Math.min(1.25, aoScale));
      const prevWet = lastAppliedRainWetness;
      lastAppliedRainWetness = -1;
      this.setRainWetness(Math.max(0, prevWet));
    },
    getDriverDoorWorldStandPos(outPos: THREE.Vector3) {
      root.updateMatrixWorld(true);
      const panels = glbPanels ?? fallbackPanels;
      panels.getDriverDoorStandLocalPos(outPos);
      if (glbMountedGroup) {
        outPos.y += glbMountedGroup.position.y;
      }
      return outPos.applyMatrix4(root.matrixWorld);
    },
    getBoundingRadius() {
      return activeBoundingRadius;
    },
    getSeatWorldTransform(
      seatIndex: number,
      outPos: THREE.Vector3,
      outQuat: THREE.Quaternion,
    ): { scale: number; isDriver: boolean } {
      const idx = Math.max(0, Math.min(3, Math.round(seatIndex)));
      const layout = glbMountedGroup ? activeCabinLayout : fallbackCabinLayout;
      const seat = layout.seats[idx];
      root.updateMatrixWorld(true);
      tmpSeatLocal.copy(seat.position);
      if (glbMountedGroup) {
        tmpSeatLocal.y += glbMountedGroup.position.y;
      }
      outPos.copy(tmpSeatLocal).applyMatrix4(root.matrixWorld);
      root.getWorldQuaternion(outQuat);
      return { scale: seat.scale, isDriver: seat.isDriver };
    },
    getRoofTopLocalY() {
      const layout = glbMountedGroup ? activeCabinLayout : fallbackCabinLayout;
      return layout.roofTopY + (glbMountedGroup ? glbMountedGroup.position.y : 0);
    },
    update(state: VehicleState, dt = 1 / 60, elapsedSeconds?: number) {
      const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
      internalClockS = typeof elapsedSeconds === 'number' ? elapsedSeconds : internalClockS + safeDt;
      const reversing = state.gear === 'R' || state.forwardSpeed < -0.35;

      root.position.set(state.position.x, state.position.y, state.position.z);
      root.rotation.y = state.heading;
      root.rotation.x = state.pitch;
      root.rotation.z = state.roll;

      const psiNorm =
        (state.tirePressure - config.minTirePressure) /
        (config.maxTirePressure - config.minTirePressure);
      // Lower tire pressure visibly bulges sidewall width and squats vertical profile while keeping tires flush on ground
      const airDownRatio = 1 - Math.max(0, Math.min(1, psiNorm));
      const bulgeWidth = 1.0 + airDownRatio * 0.16;
      const sidewallSquat = 1.0 - airDownRatio * 0.065;

      // Keep grounded chassis contact AO hugging terrain right below undercarriage (fades when airborne/flipped)
      const groundedWheels =
        (state.wheelContacts[0].grounded ? 1 : 0) +
        (state.wheelContacts[1].grounded ? 1 : 0) +
        (state.wheelContacts[2].grounded ? 1 : 0) +
        (state.wheelContacts[3].grounded ? 1 : 0);
      const avgContactY =
        (state.wheelContacts[0].y +
          state.wheelContacts[1].y +
          state.wheelContacts[2].y +
          state.wheelContacts[3].y) *
        0.25;
      contactAoMesh.position.y = Math.max(-1.65, Math.min(-0.32, avgContactY - state.position.y + 0.045));
      contactAoMesh.visible = !state.flipped && groundedWheels > 0 && contactAoScale > 0.05;
      contactAoMat.opacity = (0.28 + (groundedWheels / 4) * 0.38) * contactAoScale;

      const activeCockpit = glbMountedGroup && glbCockpitRain ? glbCockpitRain : fallbackCockpitRain;
      activeCockpit.update(
        safeDt,
        internalClockS,
        state.steerAngle,
        latestRainWetness,
        latestRainActive,
        isCockpitViewActive,
        accessoryState.headlights !== 'off',
        latestNightFactor,
      );

      if (glbMountedGroup) {
        // Keep tires flush on concrete slab & sand even after purchasing suspension lift upgrades
        const neutralShiftY = computeNeutralHubY() - mountedNeutralHubY;
        glbMountedGroup.position.y = neutralShiftY;

        if (glbWheels) {
          for (let i = 0; i < 4; i++) {
            const gw = glbWheels[i];
            if (!gw) continue;

            const clampedOffset = Math.max(-0.18, Math.min(0.18, state.suspensionOffsets[i]));
            // Compensate hub Y downward by radius * (1 - sidewallSquat) so squatted tire bottom stays grounded
            const squatGroundDrop = gw.wheelRadius * (1 - sidewallSquat);
            gw.hubGroup.position.y = gw.baseHubY + clampedOffset - squatGroundDrop;
            if (gw.isFront) {
              gw.steerPivot.rotation.y = state.steerAngle;
            }
            gw.spinPivot.rotation.x = -state.wheelSpins[i];
            gw.spinPivot.scale.set(bulgeWidth, sidewallSquat, sidewallSquat);
          }
        } else {
          const avgOff =
            (state.suspensionOffsets[0] +
              state.suspensionOffsets[1] +
              state.suspensionOffsets[2] +
              state.suspensionOffsets[3]) *
            0.25;
          glbMountedGroup.position.y = neutralShiftY + Math.max(-0.12, Math.min(0.12, avgOff * 0.55));
        }

        glbLights?.update(accessoryState, state.braking, reversing, internalClockS);
        glbPanels?.update(accessoryState, safeDt);
        return;
      }

      // Fallback procedural rig animation
      const neutralHubY = computeNeutralHubY();
      brakeLightMat.emissiveIntensity = state.braking ? 1.5 : 0.14;
      fallbackLights.update(accessoryState, state.braking, reversing, internalClockS);
      fallbackPanels.update(accessoryState, safeDt);

      for (let i = 0; i < 4; i++) {
        const wv = proceduralWheels[i];
        const sideSign = Math.sign(wv.localX);

        const squatGroundDrop = config.wheelRadius * (1 - sidewallSquat);
        const hubY = neutralHubY + state.suspensionOffsets[i] - squatGroundDrop;
        wv.hubGroup.position.set(wv.localX, hubY, wv.localZ);

        if (wv.isFront) {
          wv.steerPivot.rotation.y = state.steerAngle;
        }

        wv.tireGroup.rotation.x = -state.wheelSpins[i];
        wv.tireGroup.scale.set(bulgeWidth, sidewallSquat, sidewallSquat);

        tmpHubInner.set(wv.localX - sideSign * 0.19, hubY - 0.04, wv.localZ);
        alignStrut(wv.lowerArmFront, wv.frameFrontAnchor, tmpHubInner);
        alignStrut(wv.lowerArmRear, wv.frameRearAnchor, tmpHubInner);

        tmpCoilBottom.set(wv.localX - sideSign * 0.24, hubY + 0.05, wv.localZ);
        alignStrut(wv.shockRod, wv.shockTowerAnchor, tmpCoilBottom);
        tmpCoilEnd.copy(wv.shockTowerAnchor).lerp(tmpCoilBottom, 0.76);
        alignStrut(wv.coilSpring, wv.shockTowerAnchor, tmpCoilEnd);
      }
    },
    dispose() {
      isDisposed = true;
      contactAoGeo.dispose();
      contactAoMat.dispose();
      clearCurrentGlb();
      fallbackLights.dispose();
      fallbackPanels.dispose();
      fallbackCockpitRain.dispose();
      fallbackPlates.dispose();
      fallbackCabin.dispose();
      fallbackGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material.dispose();
          }
        }
      });
    },
  };
}
