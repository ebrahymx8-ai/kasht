import * as THREE from 'three';
import {
  clamp,
  DESERT_ROCKS,
  DUNE_WAYPOINTS,
  HUNTING_SHOP_ZONE,
  sampleDuneHeight,
  sampleDuneNormal,
  sampleSandSoftness,
  WORKSHOP_RAMP_HALF_W,
  WORKSHOP_RAMP_LENGTH,
  WORKSHOP_SLAB_HALF_D,
  WORKSHOP_SLAB_HALF_W,
  WORKSHOP_SLAB_TOP_Y,
  WORKSHOP_ZONE,
  WORLD_RADIUS,
} from '../lib/terrain.ts';

export interface DesertEnvironment {
  sunLight: THREE.DirectionalLight;
  sunDirection: THREE.Vector3;
  update(time: number, focusX: number, focusZ: number): void;
  dispose(): void;
}

// 2048x2048 sand texture tiled across 560m (~8.75m per repeat) for natural grain without plastic blur
const SAND_TEXTURE_REPEAT = 64;

// Shared atmospheric desert haze color linking sky horizon equator and FogExp2 seamlessly
const HORIZON_HAZE_HEX = '#e3d5ba';

function configureTiledTexture(
  tex: THREE.Texture,
  repeat: number,
  isColor: boolean,
): THREE.Texture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 16;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a layered, wind-sculpted desert sandstone boulder geometry with:
 * - Horizontal sedimentary stratification bands
 * - Natural asymmetrical desert rock crags
 * - Broad grounded base that sinks cleanly into the dune without floating
 * - Warm sun-baked sandstone vertex colors (dark crevice base -> ochre strata -> pale sunlit cap)
 */
function createSculptedSandstoneGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1.0, 3);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const colors = new Float32Array(count * 3);

  const colBase = new THREE.Color('#6f563f');
  const colMid = new THREE.Color('#9e7c58');
  const colStrata = new THREE.Color('#b6926a');
  const colCap = new THREE.Color('#cbb08b');
  const tmp = new THREE.Color();

  for (let i = 0; i < count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const ang = Math.atan2(z, x);

    // Broaden lower skirt and gently flatten top like wind-eroded desert sandstone outcrops
    if (y < 0) {
      y *= 0.62;
      const skirtFlare = 1.0 + Math.abs(y) * 0.24;
      x *= skirtFlare;
      z *= skirtFlare;
    } else {
      y = Math.pow(y, 0.88) * 0.92;
    }

    // Horizontal sedimentary strata shelves + organic angular crag displacement
    const strata =
      0.08 * Math.sin(y * 11.5 + seed * 1.7) +
      0.045 * Math.cos(y * 23.0 + ang * 2.0 + seed);
    const crag =
      0.16 * Math.sin(x * 2.7 + seed * 2.1) * Math.cos(z * 2.4 - seed) +
      0.09 * Math.cos(x * 5.2 - z * 4.8 + y * 3.1 + seed * 1.3);

    const radialDisp = 1.0 + strata + crag;
    x *= radialDisp;
    z *= radialDisp;
    y += crag * 0.22;

    pos.setXYZ(i, x, y, z);

    // Stratified desert sandstone shading
    const heightT = clamp((y + 0.55) / 1.45, 0, 1);
    const band = 0.5 + 0.5 * Math.sin(y * 13.0 + seed * 1.7 + x * 1.2);
    tmp.copy(colBase).lerp(colMid, smoothstep01(heightT * 1.15));
    tmp.lerp(colStrata, band * 0.42 * heightT);
    tmp.lerp(colCap, clamp((heightT - 0.58) * 1.4, 0, 0.65));

    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Soft radial dark-sand contact shadow decal texture placed beneath sandstone boulders.
 */
function createRockContactShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(66, 48, 32, 0.62)');
    grad.addColorStop(0.58, 'rgba(78, 58, 39, 0.34)');
    grad.addColorStop(1, 'rgba(90, 70, 50, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function createArabicSignTexture(
  titleText: string,
  accentHex = '#e6a642',
  bgHex = '#1f1c18',
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);
    ctx.strokeStyle = 'rgba(230, 166, 66, 0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(22, 22, canvas.width - 44, canvas.height - 44);

    ctx.fillStyle = '#fbe8c4';
    ctx.font = 'bold 74px "Segoe UI", Tahoma, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(titleText, canvas.width / 2, canvas.height / 2 + 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a crisp Arabic desert workshop signboard texture ("ورشة الكراج").
 */
function createWorkshopSignTexture(): THREE.CanvasTexture {
  return createArabicSignTexture('ورشة الكراج', '#e6a642', '#1f1c18');
}

/**
 * Builds the 3D desert market stall / kiosk named "بيع الصيد" near the starting basin,
 * where players unload game from the vehicle trunk for cash and buy weapons, ammo & vehicle perks.
 */
function createHuntingKiosk(
  scene: THREE.Scene,
  disposables: Array<{ dispose(): void }>,
): { update(time: number): void } {
  const kx = HUNTING_SHOP_ZONE.x;
  const kz = HUNTING_SHOP_ZONE.z;
  const ky = sampleDuneHeight(kx, kz);

  const group = new THREE.Group();
  group.position.set(kx, ky, kz);
  group.rotation.y = HUNTING_SHOP_ZONE.yaw;
  scene.add(group);

  const woodMat = new THREE.MeshStandardMaterial({ color: '#7a5230', roughness: 0.88, metalness: 0.04 });
  const counterMat = new THREE.MeshStandardMaterial({ color: '#5c3c22', roughness: 0.84, metalness: 0.06 });
  const canopyMat = new THREE.MeshStandardMaterial({ color: '#8f3524', roughness: 0.82, metalness: 0.05 });
  const crateMat = new THREE.MeshStandardMaterial({ color: '#6b5335', roughness: 0.9 });
  const coolerMat = new THREE.MeshStandardMaterial({ color: '#d8e3eb', roughness: 0.45, metalness: 0.1 });
  const steelMat = new THREE.MeshStandardMaterial({ color: '#2b2f33', roughness: 0.65, metalness: 0.4 });
  const lanternMat = new THREE.MeshStandardMaterial({
    color: '#fff2c2',
    emissive: '#f5b041',
    emissiveIntensity: 1.1,
    roughness: 0.2,
  });
  const signTex = createArabicSignTexture('بيع الصيد', '#4ade80', '#18241b');
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.48, metalness: 0.12 });

  const deckGeo = new THREE.BoxGeometry(6.8, 0.34, 4.8);
  const deck = new THREE.Mesh(deckGeo, counterMat);
  deck.position.y = -0.11;
  deck.receiveShadow = true;
  group.add(deck);

  const postGeo = new THREE.BoxGeometry(0.22, 3.2, 0.22);
  for (const [px, pz] of [
    [-2.9, -1.9],
    [2.9, -1.9],
    [-2.9, 1.9],
    [2.9, 1.9],
  ]) {
    const post = new THREE.Mesh(postGeo, woodMat);
    post.position.set(px, 1.6, pz);
    post.castShadow = true;
    post.receiveShadow = true;
    group.add(post);
  }

  const backGeo = new THREE.BoxGeometry(6.0, 2.8, 0.18);
  const backWall = new THREE.Mesh(backGeo, woodMat);
  backWall.position.set(0, 1.45, -1.95);
  backWall.castShadow = true;
  backWall.receiveShadow = true;
  group.add(backWall);

  const counterGeo = new THREE.BoxGeometry(5.6, 1.05, 0.85);
  const counter = new THREE.Mesh(counterGeo, counterMat);
  counter.position.set(0, 0.58, 1.1);
  counter.castShadow = true;
  counter.receiveShadow = true;
  group.add(counter);

  const roofGeo = new THREE.BoxGeometry(7.2, 0.18, 5.2);
  const roof = new THREE.Mesh(roofGeo, canopyMat);
  roof.position.set(0, 3.28, 0.1);
  roof.rotation.x = 0.08;
  roof.castShadow = true;
  roof.receiveShadow = true;
  group.add(roof);

  const signGeo = new THREE.PlaneGeometry(3.8, 1.15);
  const signFront = new THREE.Mesh(signGeo, signMat);
  signFront.position.set(0, 3.55, 2.75);
  const signBack = new THREE.Mesh(signGeo, signMat);
  signBack.position.set(0, 3.55, -2.55);
  signBack.rotation.y = Math.PI;
  group.add(signFront, signBack);

  const coolerGeo = new THREE.BoxGeometry(0.95, 0.56, 0.58);
  const cooler = new THREE.Mesh(coolerGeo, coolerMat);
  cooler.position.set(-1.9, 0.34, 0.15);
  cooler.castShadow = true;
  group.add(cooler);

  const crateGeo = new THREE.BoxGeometry(0.7, 0.52, 0.7);
  const crate1 = new THREE.Mesh(crateGeo, crateMat);
  crate1.position.set(2.1, 0.32, -0.4);
  crate1.rotation.y = 0.25;
  crate1.castShadow = true;
  const crate2 = new THREE.Mesh(crateGeo, crateMat);
  crate2.position.set(2.2, 0.84, -0.45);
  crate2.rotation.y = -0.15;
  crate2.castShadow = true;
  group.add(crate1, crate2);

  const lanternGeo = new THREE.SphereGeometry(0.16, 10, 10);
  const lantern = new THREE.Mesh(lanternGeo, lanternMat);
  lantern.position.set(0, 2.75, 1.35);
  group.add(lantern);

  const mastGeo = new THREE.CylinderGeometry(0.055, 0.09, 10.5, 8);
  const mast = new THREE.Mesh(mastGeo, steelMat);
  mast.position.set(-3.3, 5.25, -2.1);
  mast.castShadow = true;
  group.add(mast);

  const bannerGeo = new THREE.PlaneGeometry(2.1, 0.9, 6, 1);
  bannerGeo.translate(1.05, 0, 0);
  const bannerMat = new THREE.MeshStandardMaterial({
    color: '#22c55e',
    roughness: 0.6,
    side: THREE.DoubleSide,
  });
  const banner = new THREE.Mesh(bannerGeo, bannerMat);
  banner.position.set(-3.3, 9.75, -2.1);
  group.add(banner);

  const ringGeo = new THREE.RingGeometry(HUNTING_SHOP_ZONE.radius - 0.28, HUNTING_SHOP_ZONE.radius, 48);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#4ade80',
    transparent: true,
    opacity: 0.4,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.y = 0.06;
  group.add(ring);

  disposables.push(
    woodMat,
    counterMat,
    canopyMat,
    crateMat,
    coolerMat,
    steelMat,
    lanternMat,
    signTex,
    signMat,
    deckGeo,
    postGeo,
    backGeo,
    counterGeo,
    roofGeo,
    signGeo,
    coolerGeo,
    crateGeo,
    lanternGeo,
    mastGeo,
    bannerGeo,
    bannerMat,
    ringGeo,
    ringMat,
  );

  return {
    update(time: number) {
      ringMat.opacity = 0.28 + 0.16 * (0.5 + 0.5 * Math.sin(time * 2.5 + 1.1));
      banner.rotation.y = Math.sin(time * 3.0 + 0.8) * 0.24;
    },
  };
}

/**
 * Builds the upgraded physical 3D enclosed Desert Workshop Bay ("ورشة الكراج") near spawn:
 * - Flattened concrete service bay slab + gentle front drive-in ramp (+Z local)
 * - Enclosed corrugated metal back wall & left/right side walls matching WORKSHOP_WALL_OBSTACLES 1:1
 * - Wide ~9.8m front opening flanked by sturdy safety-striped corner pillars
 * - Shaded corrugated roof, interior shop lights, grounded mechanic props, Arabic signboard,
 *   glowing ~12.5m bay perimeter, and tall landmark beacon visible across the dunes.
 */
function createWorkshopBuilding(
  scene: THREE.Scene,
  disposables: Array<{ dispose(): void }>,
): {
  update(time: number): void;
} {
  const wx = WORKSHOP_ZONE.x;
  const wz = WORKSHOP_ZONE.z;
  const wy = sampleDuneHeight(wx, wz);

  const group = new THREE.Group();
  group.position.set(wx, wy, wz);
  group.rotation.y = WORKSHOP_ZONE.yaw;
  scene.add(group);

  const concreteMat = new THREE.MeshStandardMaterial({
    color: '#9e9585',
    roughness: 0.94,
    metalness: 0.02,
  });
  const wallMat = new THREE.MeshStandardMaterial({
    color: '#8f7d65', // Sun-weathered desert corrugated steel/sandstone panels
    roughness: 0.86,
    metalness: 0.14,
  });
  const wallDadoMat = new THREE.MeshStandardMaterial({
    color: '#46413b', // Dark oil-resistant lower masonry wainscot
    roughness: 0.9,
    metalness: 0.1,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: '#2e3236',
    roughness: 0.65,
    metalness: 0.48,
  });
  const hazardStripeMat = new THREE.MeshStandardMaterial({
    color: '#d99a26',
    roughness: 0.6,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: '#5a534a',
    roughness: 0.74,
    metalness: 0.34,
  });
  const fasciaMat = new THREE.MeshStandardMaterial({
    color: '#342f2a',
    roughness: 0.72,
    metalness: 0.3,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: '#1d1e20',
    roughness: 0.95,
  });
  const toolboxMat = new THREE.MeshStandardMaterial({
    color: '#b5382a',
    roughness: 0.45,
    metalness: 0.35,
  });
  const tankMat = new THREE.MeshStandardMaterial({
    color: '#2d6887',
    roughness: 0.48,
    metalness: 0.42,
  });
  const lampMat = new THREE.MeshStandardMaterial({
    color: '#fff6dd',
    emissive: '#ffdf9e',
    emissiveIntensity: 0.95,
    roughness: 0.2,
  });
  const signTex = createWorkshopSignTexture();
  const signMat = new THREE.MeshStandardMaterial({
    map: signTex,
    roughness: 0.5,
    metalness: 0.15,
  });

  // 1. Grounded concrete service bay slab + gentle front drive-in ramp (+Z open entrance)
  // Top surface aligns 1:1 with WORKSHOP_SLAB_TOP_Y (+0.10m) in sampleWorkshopFloor()
  const slabThickness = 0.72;
  const slabGeo = new THREE.BoxGeometry(
    WORKSHOP_SLAB_HALF_W * 2,
    slabThickness,
    WORKSHOP_SLAB_HALF_D * 2,
  );
  const slab = new THREE.Mesh(slabGeo, concreteMat);
  slab.position.y = WORKSHOP_SLAB_TOP_Y - slabThickness * 0.5;
  slab.receiveShadow = true;
  slab.castShadow = true;
  group.add(slab);

  const rampThickness = 0.2;
  const rampSlopeAngle = Math.atan2(WORKSHOP_SLAB_TOP_Y, WORKSHOP_RAMP_LENGTH);
  const rampGeo = new THREE.BoxGeometry(
    WORKSHOP_RAMP_HALF_W * 2,
    rampThickness,
    WORKSHOP_RAMP_LENGTH + 0.08,
  );
  const ramp = new THREE.Mesh(rampGeo, concreteMat);
  ramp.position.set(
    0,
    WORKSHOP_SLAB_TOP_Y * 0.5 - rampThickness * 0.5,
    WORKSHOP_SLAB_HALF_D + WORKSHOP_RAMP_LENGTH * 0.5,
  );
  ramp.rotation.x = rampSlopeAngle;
  ramp.receiveShadow = true;
  group.add(ramp);

  // Service bay center pit/guide markings
  const laneGeo = new THREE.PlaneGeometry(0.2, 8.2);
  laneGeo.rotateX(-Math.PI / 2);
  const laneMat = new THREE.MeshBasicMaterial({
    color: '#d9a441',
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  for (const lx of [-2.4, 2.4]) {
    const lane = new THREE.Mesh(laneGeo, laneMat);
    lane.position.set(lx, 0.11, 0.3);
    group.add(lane);
  }

  // 2. Enclosed Workshop Bay Walls (aligned 1:1 with WORKSHOP_WALL_OBSTACLES)
  // Back wall (z = -5.45)
  const backWallGeo = new THREE.BoxGeometry(11.4, 4.55, 0.46);
  const backWall = new THREE.Mesh(backWallGeo, wallMat);
  backWall.position.set(0, 2.35, -5.45);
  backWall.castShadow = true;
  backWall.receiveShadow = true;
  group.add(backWall);

  const backDadoGeo = new THREE.BoxGeometry(11.46, 1.15, 0.52);
  const backDado = new THREE.Mesh(backDadoGeo, wallDadoMat);
  backDado.position.set(0, 0.65, -5.45);
  backDado.receiveShadow = true;
  group.add(backDado);

  // Left & Right enclosed side walls (x = ±5.45)
  const sideWallGeo = new THREE.BoxGeometry(0.46, 4.55, 10.9);
  const sideDadoGeo = new THREE.BoxGeometry(0.52, 1.15, 10.94);
  for (const sx of [-5.45, 5.45]) {
    const sw = new THREE.Mesh(sideWallGeo, wallMat);
    sw.position.set(sx, 2.35, 0);
    sw.castShadow = true;
    sw.receiveShadow = true;
    group.add(sw);

    const sd = new THREE.Mesh(sideDadoGeo, wallDadoMat);
    sd.position.set(sx, 0.65, 0);
    sd.receiveShadow = true;
    group.add(sd);
  }

  // Vertical steel structural ribs along walls & front entrance corner pillars (wide ~9.8m opening!)
  const colGeo = new THREE.BoxGeometry(0.5, 4.7, 0.5);
  const stripeGeo = new THREE.BoxGeometry(0.56, 0.9, 0.56);
  for (const [cx, cz, isFront] of [
    [-5.3, -5.3, false],
    [5.3, -5.3, false],
    [-5.3, 0, false],
    [5.3, 0, false],
    [-5.3, 5.2, true],
    [5.3, 5.2, true],
  ] as const) {
    const col = new THREE.Mesh(colGeo, steelMat);
    col.position.set(cx, 2.4, cz);
    col.castShadow = true;
    col.receiveShadow = true;
    group.add(col);

    if (isFront) {
      const bumper = new THREE.Mesh(stripeGeo, hazardStripeMat);
      bumper.position.set(cx, 0.72, cz);
      bumper.castShadow = true;
      group.add(bumper);
    }
  }

  // 3. Shaded Corrugated Steel Roof & Front Header Fascia
  const roofGeo = new THREE.BoxGeometry(12.2, 0.28, 12.2);
  const roof = new THREE.Mesh(roofGeo, roofMat);
  roof.position.set(0, 4.82, 0.15);
  roof.rotation.x = 0.03; // Slight rear slope
  roof.castShadow = true;
  roof.receiveShadow = true;
  group.add(roof);

  const fasciaGeo = new THREE.BoxGeometry(12.2, 0.72, 0.34);
  const frontFascia = new THREE.Mesh(fasciaGeo, fasciaMat);
  frontFascia.position.set(0, 4.68, 5.65);
  frontFascia.castShadow = true;
  group.add(frontFascia);

  // Overhead shop LED work lights inside the bay
  const lampGeo = new THREE.BoxGeometry(3.2, 0.1, 0.28);
  for (const lz of [-2.4, 1.8]) {
    const lamp = new THREE.Mesh(lampGeo, lampMat);
    lamp.position.set(0, 4.58, lz);
    group.add(lamp);
  }

  // 4. Prominent Arabic Signboard ("ورشة الكراج") on front entrance canopy
  const signGeo = new THREE.PlaneGeometry(6.2, 1.5);
  const signFront = new THREE.Mesh(signGeo, signMat);
  signFront.position.set(0, 5.35, 5.86);
  group.add(signFront);

  const signBack = new THREE.Mesh(signGeo, signMat);
  signBack.position.set(0, 5.35, -5.8);
  signBack.rotation.y = Math.PI;
  group.add(signBack);

  // 5. Grounded Interior Workshop Props tucked along side/back walls (zero drive-in obstruction)
  const tirePropGeo = new THREE.TorusGeometry(0.42, 0.16, 10, 18);
  tirePropGeo.rotateX(Math.PI / 2);
  for (let t = 0; t < 3; t++) {
    const tire = new THREE.Mesh(tirePropGeo, tireMat);
    tire.position.set(-4.35, 0.26 + t * 0.31, -3.5 + (t === 2 ? 0.05 : 0));
    tire.castShadow = true;
    tire.receiveShadow = true;
    group.add(tire);
  }
  const leanTire = new THREE.Mesh(tirePropGeo, tireMat);
  leanTire.rotation.x = 0.24;
  leanTire.rotation.y = 0.5;
  leanTire.position.set(-4.3, 0.52, -2.35);
  leanTire.castShadow = true;
  group.add(leanTire);

  // Mechanic red rolling toolbox chest + workbench along back wall
  const workbenchGeo = new THREE.BoxGeometry(3.4, 0.92, 0.85);
  const workbench = new THREE.Mesh(workbenchGeo, steelMat);
  workbench.position.set(0, 0.56, -4.65);
  workbench.castShadow = true;
  workbench.receiveShadow = true;
  group.add(workbench);

  const toolboxGeo = new THREE.BoxGeometry(0.85, 1.12, 1.4);
  const toolbox = new THREE.Mesh(toolboxGeo, toolboxMat);
  toolbox.position.set(-4.45, 0.66, 0.85);
  toolbox.castShadow = true;
  toolbox.receiveShadow = true;
  group.add(toolbox);

  // Compressed air tank & spare fuel cans along right wall
  const tankGeo = new THREE.CylinderGeometry(0.32, 0.32, 1.3, 14);
  tankGeo.rotateX(Math.PI / 2);
  const tank = new THREE.Mesh(tankGeo, tankMat);
  tank.position.set(4.45, 0.44, -2.6);
  tank.castShadow = true;
  group.add(tank);

  const canGeo = new THREE.BoxGeometry(0.26, 0.5, 0.4);
  for (let c = 0; c < 3; c++) {
    const can = new THREE.Mesh(canGeo, toolboxMat);
    can.position.set(4.5, 0.35, 1.4 + c * 0.52);
    can.rotation.y = c * 0.28;
    can.castShadow = true;
    group.add(can);
  }

  // 6. Glowing Ground Zone Perimeter marking the ~12.5m workshop trigger zone
  const zoneRingGeo = new THREE.RingGeometry(WORKSHOP_ZONE.radius - 0.45, WORKSHOP_ZONE.radius, 56);
  zoneRingGeo.rotateX(-Math.PI / 2);
  const zoneRingMat = new THREE.MeshBasicMaterial({
    color: '#f0b454',
    transparent: true,
    opacity: 0.48,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const zoneRing = new THREE.Mesh(zoneRingGeo, zoneRingMat);
  zoneRing.position.set(0, 0.14, 0);
  zoneRing.renderOrder = 2;
  group.add(zoneRing);

  // 7. Tall Workshop Landmark Mast + Pulsing Beacon visible from across the dunes
  const tallMastGeo = new THREE.CylinderGeometry(0.05, 0.11, 12.0, 8);
  const tallMast = new THREE.Mesh(tallMastGeo, steelMat);
  tallMast.position.set(-5.6, 6.0, -5.6);
  tallMast.castShadow = true;
  group.add(tallMast);

  const beaconOrbGeo = new THREE.SphereGeometry(0.38, 12, 10);
  const beaconOrbMat = new THREE.MeshStandardMaterial({
    color: '#ffd06b',
    emissive: '#ff9d1c',
    emissiveIntensity: 1.6,
    roughness: 0.25,
  });
  const beaconOrb = new THREE.Mesh(beaconOrbGeo, beaconOrbMat);
  beaconOrb.position.set(-5.6, 12.15, -5.6);
  group.add(beaconOrb);

  const workshopFlagGeo = new THREE.PlaneGeometry(2.5, 1.08, 6, 1);
  workshopFlagGeo.translate(1.25, 0, 0);
  const workshopFlagMat = new THREE.MeshStandardMaterial({
    color: '#e59a24',
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const workshopFlag = new THREE.Mesh(workshopFlagGeo, workshopFlagMat);
  workshopFlag.position.set(-5.55, 10.9, -5.6);
  workshopFlag.castShadow = true;
  group.add(workshopFlag);

  disposables.push(
    concreteMat,
    wallMat,
    wallDadoMat,
    steelMat,
    hazardStripeMat,
    roofMat,
    fasciaMat,
    tireMat,
    toolboxMat,
    tankMat,
    lampMat,
    signTex,
    signMat,
    slabGeo,
    rampGeo,
    laneGeo,
    laneMat,
    backWallGeo,
    backDadoGeo,
    sideWallGeo,
    sideDadoGeo,
    colGeo,
    stripeGeo,
    roofGeo,
    fasciaGeo,
    lampGeo,
    signGeo,
    tirePropGeo,
    workbenchGeo,
    toolboxGeo,
    tankGeo,
    canGeo,
    zoneRingGeo,
    zoneRingMat,
    tallMastGeo,
    beaconOrbGeo,
    beaconOrbMat,
    workshopFlagGeo,
    workshopFlagMat,
  );

  return {
    update(time: number) {
      zoneRingMat.opacity = 0.34 + 0.22 * (0.5 + 0.5 * Math.sin(time * 2.6));
      beaconOrbMat.emissiveIntensity = 1.1 + 1.1 * (0.5 + 0.5 * Math.sin(time * 3.4));
      workshopFlag.rotation.y = 0.2 + Math.sin(time * 3.8) * 0.2;
    },
  };
}

/**
 * Natural sunlit desert sky gradient dome:
 * Clear arid blue zenith fading smoothly through pale dusty sky into warm sand-haze horizon
 * that matches scene.fog identically (no fiery orange horizon wall).
 */
function createDesertSky(sunDirection: THREE.Vector3): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(900, 32, 24);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDirection.clone().normalize() },
      uZenithColor: { value: new THREE.Color('#4a7eb0') },
      uMidSkyColor: { value: new THREE.Color('#9ec0d8') },
      uHorizonColor: { value: new THREE.Color(HORIZON_HAZE_HEX) },
      uSunColor: { value: new THREE.Color('#fff9eb') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uZenithColor;
      uniform vec3 uMidSkyColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uSunColor;
      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        // Smooth vertical gradient; everything at/below equator matches FogExp2 seamlessly
        float h = clamp(dir.y, 0.0, 1.0);
        vec3 col = mix(uHorizonColor, uMidSkyColor, smoothstep(0.015, 0.28, h));
        col = mix(col, uZenithColor, smoothstep(0.22, 0.85, h));

        // Subtle atmospheric Mie scatter around the sun (restrained pale warmth, never fiery)
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        float aboveHorizon = smoothstep(-0.02, 0.14, dir.y);
        col = mix(col, uSunColor, pow(sunDot, 10.0) * 0.16 * aboveHorizon);
        col += uSunColor * pow(sunDot, 220.0) * 0.42 * aboveHorizon;
        col += uSunColor * smoothstep(0.9991, 0.9997, sunDot) * 0.9 * aboveHorizon;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(skyGeo, skyMat);
  mesh.frustumCulled = false;
  return mesh;
}

export function createDesertEnvironment(scene: THREE.Scene): DesertEnvironment {
  const disposables: Array<{ dispose(): void }> = [];
  let isDisposed = false;

  // Natural mid-afternoon / late-afternoon desert sun (~26 deg elevation) for crisp dune relief without harsh glare
  const sunDirection = new THREE.Vector3(-0.74, 0.46, -0.49).normalize();

  // Matching FogExp2 & background so distant dunes dissolve organically into desert horizon haze
  scene.fog = new THREE.FogExp2(HORIZON_HAZE_HEX, 0.0048);
  scene.background = new THREE.Color(HORIZON_HAZE_HEX);

  // Sky dome
  const skyMesh = createDesertSky(sunDirection);
  scene.add(skyMesh);
  disposables.push(skyMesh.geometry, skyMesh.material as THREE.Material);

  // Balanced desert daylight: cool sky fill into dune shadow troughs + warm sand ground bounce
  const hemiLight = new THREE.HemisphereLight('#c8dff2', '#b6976c', 0.92);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight('#fff5e0', 1.85);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 260;
  const shadowHalf = 52;
  sunLight.shadow.camera.left = -shadowHalf;
  sunLight.shadow.camera.right = shadowHalf;
  sunLight.shadow.camera.top = shadowHalf;
  sunLight.shadow.camera.bottom = -shadowHalf;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.032;
  sunLight.position.copy(sunDirection).multiplyScalar(115);
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Procedural Dune Terrain Mesh (height directly linked to src/lib/terrain.ts & vehiclePhysics.ts)
  const terrainSize = WORLD_RADIUS * 2 + 40;
  const segments = 200;
  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, segments, segments);
  terrainGeo.rotateX(-Math.PI / 2);

  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  const vertexCount = posAttr.count;
  const colors = new Float32Array(vertexCount * 3);

  // Subtle neutral-warm macro variation so /textures/sand/color.jpg looks organic across wide dunes
  const colFirm = new THREE.Color('#e2dbd0');
  const colGold = new THREE.Color('#f7f3ec');
  const colCrest = new THREE.Color('#ffffff');
  const colSlip = new THREE.Color('#dbd0c0');
  const tmpColor = new THREE.Color();

  for (let i = 0; i < vertexCount; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    const h = sampleDuneHeight(vx, vz);
    posAttr.setY(i, h);

    const normal = sampleDuneNormal(vx, vz);
    const softness = sampleSandSoftness(vx, vz, h, normal.y);

    const elevT = clamp((h + 5) / 17, 0, 1);
    const steepT = clamp((1 - normal.y) * 5.2, 0, 1);

    tmpColor.copy(colFirm).lerp(colGold, clamp(elevT * 0.85 + 0.18, 0, 1));
    tmpColor.lerp(colCrest, clamp((elevT - 0.55) * 1.4, 0, 0.72));
    tmpColor.lerp(colSlip, clamp(steepT * 0.55 * softness, 0, 0.48));

    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.setAttribute('uv1', terrainGeo.attributes.uv.clone());
  terrainGeo.computeVertexNormals();

  const textureLoader = new THREE.TextureLoader();

  // Matte dry desert sand PBR material: high roughness + low specularIntensity eliminates plastic sheen
  const terrainMat = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.97,
    metalness: 0.0,
    specularIntensity: 0.08,
    envMapIntensity: 0.15,
  });

  // Primary sand albedo texture (/textures/sand/color.jpg with SRGBColorSpace)
  const sandColorMap = textureLoader.load(
    '/textures/sand/color.jpg',
    (tex) => {
      if (isDisposed) {
        tex.dispose();
        return;
      }
      terrainMat.needsUpdate = true;
    },
    undefined,
    () => {
      if (!isDisposed) {
        terrainMat.map = null;
        terrainMat.color.set('#d8be92');
        terrainMat.needsUpdate = true;
      }
    },
  );
  configureTiledTexture(sandColorMap, SAND_TEXTURE_REPEAT, true);
  terrainMat.map = sandColorMap;

  // Optional /textures/sand/ao.jpg if present (normal.jpg & roughness.jpg not required)
  void fetch('/textures/sand/ao.jpg', { method: 'HEAD' })
    .then((res) => {
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.startsWith('image/') || isDisposed) {
        return;
      }
      const sandAoMap = textureLoader.load('/textures/sand/ao.jpg', (tex) => {
        if (isDisposed) {
          tex.dispose();
          return;
        }
        configureTiledTexture(tex, SAND_TEXTURE_REPEAT, false);
        terrainMat.aoMap = tex;
        terrainMat.aoMapIntensity = 0.85;
        terrainMat.needsUpdate = true;
      });
      disposables.push(sandAoMap);
    })
    .catch(() => {
      // Optional AO texture absent; continue cleanly
    });

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = true;
  scene.add(terrainMesh);
  disposables.push(terrainGeo, terrainMat, sandColorMap);

  // Physical 3D Desert Workshop / Garage building ("ورشة الكراج") & isolated "بيع الصيد" Hunting Kiosk
  const workshop = createWorkshopBuilding(scene, disposables);
  let huntingKiosk: { update(time: number): void } | null = null;
  try {
    huntingKiosk = createHuntingKiosk(scene, disposables);
  } catch (err) {
    console.error('[desert-offroad] Failed to initialize "بيع الصيد" kiosk; continuing without kiosk mesh.', err);
    huntingKiosk = null;
  }

  // Subtle distant horizon desert floor skirt below the outer dune rim so fog transition has zero seam
  const skirtGeo = new THREE.RingGeometry(WORLD_RADIUS - 2, 860, 64);
  skirtGeo.rotateX(-Math.PI / 2);
  const skirtMat = new THREE.MeshLambertMaterial({ color: '#d8c5a0' });
  const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
  skirtMesh.position.y = 12;
  scene.add(skirtMesh);
  disposables.push(skirtGeo, skirtMat);

  // Realistic Off-Road Safety Whips / Dune Flags along crests and AI trail routes
  interface AnimatedWhipFlag {
    mastGroup: THREE.Group;
    pennantGeo: THREE.BufferGeometry;
    basePositions: Float32Array;
    phase: number;
  }
  const whipFlags: AnimatedWhipFlag[] = [];

  // Slender tapered fiberglass desert whip mast (6.2m tall for high visibility over dune ridges)
  const mastHeight = 6.2;
  const mastGeo = new THREE.CylinderGeometry(0.018, 0.042, mastHeight, 7, 6);
  mastGeo.translate(0, mastHeight * 0.5, 0);
  const mastMat = new THREE.MeshStandardMaterial({
    color: '#2c2c2e',
    roughness: 0.72,
    metalness: 0.25,
  });
  const baseCollarGeo = new THREE.CylinderGeometry(0.11, 0.16, 0.26, 8);
  const baseCollarMat = new THREE.MeshStandardMaterial({
    color: '#4a4640',
    roughness: 0.85,
    metalness: 0.3,
  });
  const tipCollarGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.22, 8);
  const tipCollarMat = new THREE.MeshStandardMaterial({
    color: '#e8e4d8',
    roughness: 0.45,
  });
  const flagMatRed = new THREE.MeshStandardMaterial({
    color: '#d94228',
    roughness: 0.78,
    side: THREE.DoubleSide,
  });
  const flagMatOrange = new THREE.MeshStandardMaterial({
    color: '#e87424',
    roughness: 0.78,
    side: THREE.DoubleSide,
  });
  disposables.push(
    mastGeo,
    mastMat,
    baseCollarGeo,
    baseCollarMat,
    tipCollarGeo,
    tipCollarMat,
    flagMatRed,
    flagMatOrange,
  );

  for (let i = 0; i < DUNE_WAYPOINTS.length; i++) {
    const wp = DUNE_WAYPOINTS[i];
    const h = sampleDuneHeight(wp.x, wp.z);
    const rootFlagGroup = new THREE.Group();
    rootFlagGroup.position.set(wp.x, h - 0.08, wp.z);

    // Embedded ground mounting collar
    const baseCollar = new THREE.Mesh(baseCollarGeo, baseCollarMat);
    baseCollar.position.y = 0.12;
    rootFlagGroup.add(baseCollar);

    // Flexible whip mast pivot (gently sways in desert wind)
    const mastGroup = new THREE.Group();
    rootFlagGroup.add(mastGroup);

    const mast = new THREE.Mesh(mastGeo, mastMat);
    mast.castShadow = true;
    mastGroup.add(mast);

    const tipCollar = new THREE.Mesh(tipCollarGeo, tipCollarMat);
    tipCollar.position.y = mastHeight - 0.12;
    mastGroup.add(tipCollar);

    // Tapered triangular desert safety pennant with 8 horizontal segments for fluid wind ripple
    const flagLen = 1.65;
    const flagH = 0.72;
    const pennantGeo = new THREE.PlaneGeometry(flagLen, flagH, 8, 2);
    const pPos = pennantGeo.attributes.position as THREE.BufferAttribute;
    for (let vi = 0; vi < pPos.count; vi++) {
      const px = pPos.getX(vi) + flagLen * 0.5; // 0 at mast -> flagLen at tip
      const t = px / flagLen;
      const py = pPos.getY(vi) * (1.0 - t * 0.78); // Taper cleanly to a pennant point
      pPos.setXYZ(vi, px, py, 0);
    }
    pennantGeo.computeVertexNormals();
    disposables.push(pennantGeo);

    const basePositions = new Float32Array((pPos.array as Float32Array).length);
    basePositions.set(pPos.array as Float32Array);

    const pennant = new THREE.Mesh(pennantGeo, i % 2 === 0 ? flagMatRed : flagMatOrange);
    pennant.position.set(0.02, mastHeight - 0.52, 0);
    pennant.castShadow = true;
    mastGroup.add(pennant);

    whipFlags.push({
      mastGroup,
      pennantGeo,
      basePositions,
      phase: i * 1.37,
    });

    scene.add(rootFlagGroup);
  }

  // Solid Collidable Sculpted Sandstone Rocks (shared 1:1 with DESERT_ROCKS in terrain.ts & vehiclePhysics.ts)
  const rockVariants = [
    createSculptedSandstoneGeometry(1.3),
    createSculptedSandstoneGeometry(4.7),
    createSculptedSandstoneGeometry(9.2),
  ];
  const rockMat = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.0,
    specularIntensity: 0.05,
    envMapIntensity: 0.12,
  });
  const shadowDecalTex = createRockContactShadowTexture();
  const shadowDecalMat = new THREE.MeshBasicMaterial({
    map: shadowDecalTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const shadowDecalGeo = new THREE.PlaneGeometry(2.6, 2.6);
  shadowDecalGeo.rotateX(-Math.PI / 2);

  disposables.push(...rockVariants, rockMat, shadowDecalTex, shadowDecalMat, shadowDecalGeo);

  const upVec = new THREE.Vector3(0, 1, 0);
  const slopeNormal = new THREE.Vector3();

  for (let i = 0; i < DESERT_ROCKS.length; i++) {
    const rock = DESERT_ROCKS[i];
    const geo = rockVariants[i % rockVariants.length];
    const mesh = new THREE.Mesh(geo, rockMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    // Embed boulder base firmly into the dune sand so it never floats on sloped terrain
    const n = sampleDuneNormal(rock.x, rock.z);
    slopeNormal.set(n.x, n.y, n.z).normalize();
    const slopeEmbed = (1 - n.y) * Math.max(rock.scaleX, rock.scaleZ) * 1.15;

    mesh.position.set(rock.x, rock.y + rock.scaleY * 0.22 - slopeEmbed, rock.z);
    mesh.rotation.set(
      ((rock.seed * 7) % 10 - 5) * 0.025,
      rock.rotY,
      ((rock.seed * 11) % 10 - 5) * 0.025,
    );
    mesh.scale.set(rock.scaleX, rock.scaleY, rock.scaleZ);
    scene.add(mesh);

    // Grounded contact shadow ring aligned with the dune slope right beneath the rock
    const contactShadow = new THREE.Mesh(shadowDecalGeo, shadowDecalMat);
    contactShadow.position.set(rock.x, rock.y + 0.02, rock.z);
    contactShadow.quaternion.setFromUnitVectors(upVec, slopeNormal);
    contactShadow.scale.set(rock.scaleX * 1.05, 1, rock.scaleZ * 1.05);
    contactShadow.renderOrder = 1;
    scene.add(contactShadow);
  }

  return {
    sunLight,
    sunDirection,
    update(time: number, focusX: number, focusZ: number) {
      const safeX = Number.isFinite(focusX) ? focusX : 0;
      const safeZ = Number.isFinite(focusZ) ? focusZ : 0;
      const snappedX = Math.round(safeX * 2) / 2;
      const snappedZ = Math.round(safeZ * 2) / 2;
      const rawFocusY = sampleDuneHeight(snappedX, snappedZ);
      const focusY = Number.isFinite(rawFocusY) ? rawFocusY : 0;

      sunLight.target.position.set(snappedX, focusY, snappedZ);
      sunLight.position
        .copy(sunDirection)
        .multiplyScalar(115)
        .add(sunLight.target.position);
      sunLight.target.updateMatrixWorld();

      skyMesh.position.set(safeX, 0, safeZ);
      workshop.update(time);
      if (huntingKiosk) {
        try {
          huntingKiosk.update(time);
        } catch (err) {
          console.error('[desert-offroad] Hunting kiosk update failed; disabling kiosk animation.', err);
          huntingKiosk = null;
        }
      }

      // Gently sway flexible whip masts and ripple pennants in the desert breeze
      for (let i = 0; i < whipFlags.length; i++) {
        const wf = whipFlags[i];
        const windGust = Math.sin(time * 1.8 + wf.phase) * 0.045 + Math.sin(time * 3.1 + wf.phase * 0.7) * 0.02;
        wf.mastGroup.rotation.z = -0.05 - windGust;
        wf.mastGroup.rotation.x = Math.cos(time * 1.4 + wf.phase) * 0.025;

        const pPos = wf.pennantGeo.attributes.position as THREE.BufferAttribute;
        const arr = pPos.array as Float32Array;
        const base = wf.basePositions;
        for (let vi = 0; vi < pPos.count; vi++) {
          const bx = base[vi * 3];
          const t = clamp(bx / 1.65, 0, 1);
          arr[vi * 3 + 2] =
            Math.sin(t * 7.5 - time * 6.8 + wf.phase) * 0.14 * t +
            Math.sin(t * 3.2 - time * 3.2 + wf.phase) * 0.07 * t;
        }
        pPos.needsUpdate = true;
      }
    },
    dispose() {
      isDisposed = true;
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}
