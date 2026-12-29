import * as THREE from 'three';
import { sanitizeSaudiPlate, type SaudiPlateConfig } from './vehicles.ts';

const AR_TO_EN_PLATE: Record<string, string> = {
  أ: 'A',
  ا: 'A',
  ب: 'B',
  ح: 'J',
  د: 'D',
  ر: 'R',
  س: 'S',
  ش: 'S',
  ص: 'X',
  ط: 'T',
  ت: 'T',
  ع: 'E',
  ق: 'G',
  ك: 'K',
  ل: 'L',
  م: 'Z',
  ن: 'N',
  ه: 'H',
  و: 'U',
  ى: 'V',
  ي: 'V',
  ف: 'F',
  خ: 'K',
};

const EN_TO_AR_PLATE: Record<string, string> = {
  A: 'أ',
  B: 'ب',
  C: 'س',
  D: 'د',
  E: 'ع',
  F: 'ف',
  G: 'ق',
  H: 'ه',
  I: 'أ',
  J: 'ح',
  K: 'ك',
  L: 'ل',
  M: 'م',
  N: 'ن',
  O: 'و',
  P: 'ب',
  Q: 'ق',
  R: 'ر',
  S: 'س',
  T: 'ط',
  U: 'و',
  V: 'ى',
  W: 'و',
  X: 'ص',
  Y: 'ى',
  Z: 'م',
};

const WESTERN_TO_ARABIC_DIGITS: Record<string, string> = {
  '0': '٠',
  '1': '١',
  '2': '٢',
  '3': '٣',
  '4': '٤',
  '5': '٥',
  '6': '٦',
  '7': '٧',
  '8': '٨',
  '9': '٩',
};

function formatPlateScripts(letters: string, numbers: string): {
  arabicLetters: string;
  latinLetters: string;
  arabicNumbers: string;
  westernNumbers: string;
} {
  const chars = letters.replace(/\s+/g, '').split('').slice(0, 3);
  const arabicChars: string[] = [];
  const latinChars: string[] = [];

  for (const ch of chars) {
    if (/[\u0621-\u064A]/.test(ch)) {
      arabicChars.push(ch);
      latinChars.push(AR_TO_EN_PLATE[ch] ?? 'K');
    } else {
      const up = ch.toUpperCase();
      latinChars.push(up);
      arabicChars.push(EN_TO_AR_PLATE[up] ?? 'ك');
    }
  }

  const westernNumbers = numbers.slice(0, 4);
  const arabicNumbers = westernNumbers
    .split('')
    .map((d) => WESTERN_TO_ARABIC_DIGITS[d] ?? d)
    .join('');

  return {
    arabicLetters: arabicChars.join(' '),
    latinLetters: latinChars.join(' '),
    arabicNumbers,
    westernNumbers,
  };
}

/**
 * Draws a crisp, authentic Saudi private license plate onto a 2D canvas and returns a THREE.CanvasTexture.
 */
export function createSaudiPlateCanvas(plateInput: SaudiPlateConfig): HTMLCanvasElement {
  const plate = sanitizeSaudiPlate(plateInput);
  const { arabicLetters, latinLetters, arabicNumbers, westernNumbers } = formatPlateScripts(
    plate.letters,
    plate.numbers,
  );

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 136;
  const ctx = canvas.getContext('2d')!;

  // White reflective aluminum plate base
  ctx.fillStyle = '#f6f5f0';
  ctx.beginPath();
  ctx.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 12);
  ctx.fill();

  // Crisp outer metallic black border
  ctx.strokeStyle = '#18181a';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.roundRect(5, 5, canvas.width - 10, canvas.height - 10, 11);
  ctx.stroke();

  const stripW = plate.showKsaStrip ? 64 : 0;
  const contentRight = canvas.width - 10 - stripW;
  const contentLeft = 10;
  const contentW = contentRight - contentLeft;
  const midX = contentLeft + contentW * 0.5;
  const midY = canvas.height * 0.5;

  // Optional Saudi vertical KSA emblem & green flag strip on the right edge
  if (plate.showKsaStrip) {
    const sx = contentRight;
    ctx.fillStyle = '#e7f1ea';
    ctx.fillRect(sx, 8, stripW - 2, canvas.height - 16);

    // Top Saudi green flag accent bar
    ctx.fillStyle = '#0f6d3a';
    ctx.fillRect(sx + 4, 12, stripW - 10, 26);

    // Minimalist crossed swords & palm emblem in white/gold inside green strip
    const cx = sx + stripW * 0.5;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx - 11, 31);
    ctx.lineTo(cx + 11, 21);
    ctx.moveTo(cx + 11, 31);
    ctx.lineTo(cx - 11, 21);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, 25);
    ctx.lineTo(cx, 15);
    ctx.stroke();

    // Vertical "السعودية" & "KSA"
    ctx.fillStyle = '#111814';
    ctx.font = 'bold 13px "Cairo", "Segoe UI", Tahoma, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('السعودية', cx, 52);

    ctx.font = '800 18px ui-monospace, Consolas, Arial, sans-serif';
    ctx.fillText('K', cx, 74);
    ctx.fillText('S', cx, 93);
    ctx.fillText('A', cx, 112);

    // Divider separating KSA strip
    ctx.strokeStyle = '#18181a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(sx, 8);
    ctx.lineTo(sx, canvas.height - 8);
    ctx.stroke();
  }

  // Internal 2x2 Saudi plate dividers
  ctx.strokeStyle = '#222225';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(contentLeft, midY);
  ctx.lineTo(contentRight, midY);
  ctx.moveTo(midX, 8);
  ctx.lineTo(midX, canvas.height - 8);
  ctx.stroke();

  // Subtle mounting screws
  ctx.fillStyle = '#55585c';
  for (const bx of [contentLeft + 18, contentRight - 18]) {
    ctx.beginPath();
    ctx.arc(bx, 18, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#141517';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Top-Left: Arabic-Indic numerals
  ctx.font = '800 42px "Cairo", "Segoe UI", Tahoma, Arial, sans-serif';
  ctx.fillText(arabicNumbers, contentLeft + contentW * 0.25, midY * 0.54);

  // Top-Right: Arabic letters
  ctx.font = '800 38px "Cairo", "Segoe UI", Tahoma, Arial, sans-serif';
  ctx.fillText(arabicLetters, contentLeft + contentW * 0.75, midY * 0.54);

  // Bottom-Left: Western digits
  ctx.font = '800 40px ui-monospace, "Segoe UI", Consolas, Arial, sans-serif';
  ctx.fillText(westernNumbers, contentLeft + contentW * 0.25, midY + (canvas.height - midY) * 0.48);

  // Bottom-Right: Latin letters
  ctx.font = '800 38px ui-monospace, "Segoe UI", Consolas, Arial, sans-serif';
  ctx.fillText(latinLetters, contentLeft + contentW * 0.75, midY + (canvas.height - midY) * 0.48);

  return canvas;
}

export function createSaudiPlateTexture(plate: SaudiPlateConfig): THREE.CanvasTexture {
  const canvas = createSaudiPlateCanvas(plate);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export interface MountedSaudiPlates {
  group: THREE.Group;
  updatePlate(plate: SaudiPlateConfig): void;
  updatePatchColor(exteriorHex: string): void;
  dispose(): void;
}

export const LICENSE_PLATE_GROUP_NAME = '__saudi_license_plate__';

const STOCK_PLATE_NODE_PATTERN =
  /licence|license|number_?plate|rear_?plate|front_?plate|plate_?frame|plaka|reg_?plate|\b(?:plate|reg|tag)\b|vplfy0065/i;
const STOCK_PLATE_MAT_PATTERN =
  /licence|license|number_?plate|rear_?plate|front_?plate|plaka|crm_frame|car_make_tex|\bplate\b/i;

/**
 * Inspects every child mesh & material across the entire vehicle (front bumper, rear hatch/trunk,
 * rear bumper, sub-meshes, and UV decals) and hides built-in/original license plate meshes —
 * both by name/material AND by geometric plate-shape detection centered on the front/rear faces.
 */
export function hideStockLicensePlates(model: THREE.Object3D, normalizedBounds?: THREE.Box3): void {
  model.updateMatrixWorld(true);
  const carBox = normalizedBounds ?? new THREE.Box3().setFromObject(model);
  const carSize = carBox.getSize(new THREE.Vector3());
  const carCenter = carBox.getCenter(new THREE.Vector3());

  model.traverse((node) => {
    if (node.name === LICENSE_PLATE_GROUP_NAME || node.userData.isLicensePlate) return;
    const name = node.name;
    // Never hide bumper treadplates, skidplates, or license plate lights
    if (/treadplate|skidplate|skid_plate|clutch|light|lamp/i.test(name)) return;

    if (STOCK_PLATE_NODE_PATTERN.test(name)) {
      node.visible = false;
      return;
    }

    if (node instanceof THREE.Mesh) {
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      if (
        mats.some(
          (m) =>
            STOCK_PLATE_MAT_PATTERN.test(m.name) &&
            !/treadplate|skidplate|light|lamp/i.test(m.name),
        )
      ) {
        node.visible = false;
        return;
      }

      // Geometric detector for unnamed stock rectangular plate meshes sitting on the front/rear bumper or hatch
      if (normalizedBounds && node.visible && carSize.x > 0.5 && carSize.z > 1.5) {
        const mb = new THREE.Box3().setFromObject(node);
        if (mb.isEmpty()) return;
        const ms = mb.getSize(new THREE.Vector3());
        const mc = mb.getCenter(new THREE.Vector3());

        const nearCenterX = Math.abs(mc.x - carCenter.x) < carSize.x * 0.14;
        const nearFrontFace = mc.z <= carBox.min.z + carSize.z * 0.08;
        const nearRearFace = mc.z >= carBox.max.z - carSize.z * 0.12;
        const inPlateHeightBand =
          mc.y >= carBox.min.y + carSize.y * 0.14 && mc.y <= carBox.min.y + carSize.y * 0.58;

        const isPlateAspect =
          ms.x >= 0.2 &&
          ms.x <= 0.72 &&
          ms.y >= 0.06 &&
          ms.y <= 0.24 &&
          ms.z <= 0.08 &&
          ms.x / Math.max(ms.y, 0.001) >= 1.65 &&
          ms.x / Math.max(ms.y, 0.001) <= 6.2;

        if (nearCenterX && (nearFrontFace || nearRearFace) && inPlateHeightBand && isPlateAspect) {
          // Do not hide transparent glass/chrome logo badges
          const isLogoOrGlass = mats.some(
            (m) =>
              /glass|logo|emblem|badge|vxr|toyota|light/i.test(m.name) ||
              (m instanceof THREE.MeshStandardMaterial && m.transparent && m.opacity < 0.85),
          );
          if (!isLogoOrGlass) {
            node.visible = false;
          }
        }
      }
    }
  });
}

/**
 * Mounts front & rear Saudi license plate meshes cleanly flush on the normalized vehicle bumpers
 * with a subtle body-color patch (`exteriorColor` + `polygonOffset`) underneath to seamlessly cover
 * any baked/atlas stock plate recess so no stacked or double plates ever appear.
 */
export function mountSaudiLicensePlates(
  parent: THREE.Object3D,
  vehicleBounds: THREE.Box3,
  initialPlate: SaudiPlateConfig,
  initialExteriorHex = '#c2a878',
  modelRoot?: THREE.Object3D | null,
): MountedSaudiPlates {
  const size = vehicleBounds.getSize(new THREE.Vector3());
  const center = vehicleBounds.getCenter(new THREE.Vector3());

  // Measure the actual lower rear bumper Z (below any tailgate-mounted spare tire such as on Defender 130)
  // so the rear Saudi plate sits flush on the real bumper recess instead of floating behind the spare tire!
  let resolvedRearZ = vehicleBounds.max.z;
  let resolvedRearY = vehicleBounds.min.y + size.y * 0.36;
  if (modelRoot) {
    parent.updateMatrixWorld(true);
    const invParent = new THREE.Matrix4().copy(parent.matrixWorld).invert();
    const tmpM = new THREE.Matrix4();
    const tmpV = new THREE.Vector3();
    const bumperMinY = vehicleBounds.min.y + size.y * 0.14;
    const bumperMaxY = vehicleBounds.min.y + size.y * 0.38;
    const bumperHalfW = size.x * 0.24;
    let measuredLowerRearZ = -Infinity;

    modelRoot.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !node.visible) return;
      if (node.userData?.isLicensePlate || node.userData?.isTailgateSpare) return;
      const posAttr = node.geometry?.getAttribute('position');
      if (!posAttr || posAttr.count === 0) return;
      tmpM.multiplyMatrices(invParent, node.matrixWorld);
      const step = Math.max(1, Math.floor(posAttr.count / 1200));
      for (let i = 0; i < posAttr.count; i += step) {
        tmpV.fromBufferAttribute(posAttr, i).applyMatrix4(tmpM);
        if (
          Math.abs(tmpV.x - center.x) <= bumperHalfW &&
          tmpV.y >= bumperMinY &&
          tmpV.y <= bumperMaxY &&
          tmpV.z > measuredLowerRearZ
        ) {
          measuredLowerRearZ = tmpV.z;
        }
      }
    });

    if (
      Number.isFinite(measuredLowerRearZ) &&
      measuredLowerRearZ > center.z + size.z * 0.2 &&
      vehicleBounds.max.z - measuredLowerRearZ > 0.1
    ) {
      // Tailgate spare tire overhangs past the rear bumper -> seat plate cleanly on the lower bumper below spare!
      resolvedRearZ = measuredLowerRearZ;
      resolvedRearY = vehicleBounds.min.y + size.y * 0.29;
    }
  }

  // Authentic Saudi long-plate ratio (~520x138mm) scaled cleanly to vehicle width
  const plateW = Math.max(0.46, Math.min(0.56, size.x * 0.24));
  const plateH = plateW * (136 / 512);
  const frameDepth = 0.014;

  const group = new THREE.Group();
  group.name = LICENSE_PLATE_GROUP_NAME;
  group.userData.isLicensePlate = true;

  let currentTexture = createSaudiPlateTexture(initialPlate);

  const patchMat = new THREE.MeshStandardMaterial({
    color: initialExteriorHex,
    roughness: 0.48,
    metalness: 0.16,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const faceMat = new THREE.MeshStandardMaterial({
    map: currentTexture,
    roughness: 0.34,
    metalness: 0.12,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const backingMat = new THREE.MeshStandardMaterial({
    color: '#1b1d20',
    roughness: 0.75,
    metalness: 0.25,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  // Subtle backing patch strictly matching the plate frame footprint (never an oversized flat beige slab
  // protruding onto dark bumpers or tailgates like Defender 130!)
  const patchGeo = new THREE.BoxGeometry(plateW + 0.026, plateH + 0.02, 0.008);
  const backingGeo = new THREE.BoxGeometry(plateW + 0.022, plateH + 0.018, frameDepth);
  const faceGeo = new THREE.PlaneGeometry(plateW, plateH);

  const buildPlateUnit = (): THREE.Group => {
    const unit = new THREE.Group();
    unit.name = LICENSE_PLATE_GROUP_NAME;
    unit.userData.isLicensePlate = true;

    const patch = new THREE.Mesh(patchGeo, patchMat);
    patch.name = LICENSE_PLATE_GROUP_NAME;
    patch.userData.isLicensePlate = true;
    patch.position.z = -frameDepth * 0.5 + 0.002;
    patch.receiveShadow = true;

    const back = new THREE.Mesh(backingGeo, backingMat);
    back.name = LICENSE_PLATE_GROUP_NAME;
    back.userData.isLicensePlate = true;
    back.castShadow = false;
    back.receiveShadow = true;

    const face = new THREE.Mesh(faceGeo, faceMat);
    face.name = LICENSE_PLATE_GROUP_NAME;
    face.userData.isLicensePlate = true;
    face.position.z = frameDepth * 0.5 + 0.002;
    unit.add(patch, back, face);
    return unit;
  };

  // Front bumper plate (nose faces -Z -> plate faces -Z with rotation.y = Math.PI)
  const frontPlate = buildPlateUnit();
  const frontY = vehicleBounds.min.y + size.y * 0.31;
  frontPlate.position.set(center.x, frontY, vehicleBounds.min.z - frameDepth * 0.5 - 0.008);
  frontPlate.rotation.y = Math.PI;

  // Rear bumper plate (tail faces +Z -> plate faces +Z with rotation.y = 0)
  const rearPlate = buildPlateUnit();
  rearPlate.position.set(center.x, resolvedRearY, resolvedRearZ + frameDepth * 0.5 + 0.008);
  rearPlate.rotation.y = 0;

  group.add(frontPlate, rearPlate);
  parent.add(group);

  return {
    group,
    updatePlate(nextPlate: SaudiPlateConfig) {
      const nextTex = createSaudiPlateTexture(nextPlate);
      faceMat.map = nextTex;
      faceMat.needsUpdate = true;
      currentTexture.dispose();
      currentTexture = nextTex;
    },
    updatePatchColor(exteriorHex: string) {
      patchMat.color.set(exteriorHex);
      patchMat.roughness = exteriorHex.toLowerCase() === '#1a1a1a' ? 0.56 : 0.46;
      patchMat.needsUpdate = true;
    },
    dispose() {
      currentTexture.dispose();
      patchGeo.dispose();
      backingGeo.dispose();
      faceGeo.dispose();
      patchMat.dispose();
      faceMat.dispose();
      backingMat.dispose();
    },
  };
}
