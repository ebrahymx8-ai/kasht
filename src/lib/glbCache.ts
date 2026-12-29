import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VEHICLE_CATALOG, type RimSwatch, type VehicleId, type VehicleSpec } from './vehicles.ts';

export interface CachedGltfAsset {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
}

export interface ResolvedVehicleGlb {
  scene: THREE.Group;
  resolvedSpec: VehicleSpec;
  usedFallback: boolean;
}

const gltfCache = new Map<string, Promise<CachedGltfAsset | null>>();
const sharedLoader = new GLTFLoader();

/**
 * Safely loads and caches a GLB asset (scene + animations) by URL.
 * Logs exact HTTP status, content-type, or GLTF parse errors via console.warn without throwing.
 */
export function loadCachedGltf(modelPath: string): Promise<CachedGltfAsset | null> {
  const existing = gltfCache.get(modelPath);
  if (existing) return existing;

  const promise = fetch(modelPath, { method: 'HEAD' })
    .then((res) => {
      const ct = res.headers.get('content-type') ?? '';
      if (!res.ok && res.status !== 405) {
        console.warn(
          `[desert-offroad] GLB load failed for ${modelPath}: HTTP ${res.status} ${res.statusText || ''}`.trim(),
        );
        return null;
      }
      if (res.ok && ct.includes('text/html')) {
        console.warn(
          `[desert-offroad] GLB missing at ${modelPath}: server returned HTML (${ct}) instead of binary GLB.`,
        );
        return null;
      }

      return new Promise<CachedGltfAsset | null>((resolve) => {
        sharedLoader.load(
          modelPath,
          (gltf: GLTF) => {
            try {
              gltf.scene.traverse((node) => {
                if (node instanceof THREE.Mesh) {
                  node.castShadow = true;
                  node.receiveShadow = true;
                  const mats = Array.isArray(node.material) ? node.material : [node.material];
                  for (const mat of mats) {
                      if (mat instanceof THREE.MeshStandardMaterial) {
                        // Snapshot original authored properties before any runtime tuning
                        if (mat.userData.origMetalness === undefined) {
                          mat.userData.origMetalness = mat.metalness;
                          mat.userData.origRoughness = mat.roughness;
                          mat.userData.origColorHex = mat.color.getHex();
                          mat.userData.origHasMap = Boolean(mat.map);
                        }
                        mat.emissive.setHex(0x000000);
                        mat.emissiveIntensity = 0;

                        const matNameLower = mat.name.toLowerCase();
                        const isCabinWindowGlass =
                          /glass|gls|window|windshield|sunroof|moonroof|glazing/i.test(matNameLower) &&
                          !/light|lamp|orange|red|ind_|mr_glass|mirror|defogger/i.test(matNameLower);
                        const isGlassLike =
                          isCabinWindowGlass ||
                          /glass|gls|window|windshield|sunroof|moonroof|glazing|defogger/i.test(
                            matNameLower,
                          ) ||
                          (mat.transparent && mat.opacity < 0.95);
                        const origLum =
                          mat.color.r * 0.299 + mat.color.g * 0.587 + mat.color.b * 0.114;
                        const isDarkOrAccessoryMat =
                          /(?:^|[\s_-])(?:blk|black|dark|hole|matte|roofbar|defender_logo|crome_matte)(?:$|[\s_-])/i.test(
                            matNameLower,
                          ) ||
                          /carrier|ladder|20-?inch|style[\s_]*5095/i.test(
                            `${node.name} ${node.parent?.name ?? ''} ${node.parent?.parent?.name ?? ''}`,
                          ) ||
                          origLum < 0.22;
                        const isChromeLike =
                          !isDarkOrAccessoryMat &&
                          ((mat.userData.origMetalness >= 0.85 && mat.userData.origRoughness <= 0.25) ||
                            /chrome|crome|crom|grille|grill|radiator|mirror|side_mirror|emblem|badge|logo|toyota|vxr|gxr|trd|trim|molding|moulding|roof_rail|handle|bumper_trim|chrome_line/i.test(
                              matNameLower,
                            ));

                        if (isCabinWindowGlass) {
                          // Smoked translucent cabin glass so seated occupants are clearly visible inside
                          // without washing out to solid white or turning opaque black
                          mat.transparent = true;
                          mat.opacity = 0.34;
                          mat.color.set('#1c2933');
                          mat.metalness = 0.22;
                          mat.roughness = 0.1;
                          mat.depthWrite = false;
                          mat.side = THREE.FrontSide;
                        } else if (isGlassLike) {
                          // Keep light lenses and specialty glazing clear and neutral
                          mat.metalness = Math.min(mat.metalness, 0.25);
                          mat.roughness = Math.min(mat.roughness, 0.16);
                        } else if (isChromeLike && !/bodypaint|__paint_/i.test(matNameLower)) {
                          // Restore crisp bright chrome/silver finish on grilles, side mirrors, badges & trim
                          mat.color.set('#e6e9ed');
                          mat.metalness = 0.92;
                          mat.roughness = 0.14;
                        } else {
                          mat.metalness = Math.min(mat.metalness, 0.24);
                          mat.roughness = Math.max(mat.roughness, 0.52);
                        }
                        mat.needsUpdate = true;
                      }
                  }
                }
              });
              resolve({ scene: gltf.scene, animations: gltf.animations ?? [] });
            } catch (err) {
              console.warn(`[desert-offroad] Post-load normalization error for ${modelPath}:`, err);
              resolve({ scene: gltf.scene, animations: gltf.animations ?? [] });
            }
          },
          undefined,
          (err) => {
            console.warn(`[desert-offroad] GLTFLoader parse/load error for ${modelPath}:`, err);
            resolve(null);
          },
        );
      });
    })
    .catch((err) => {
      console.warn(`[desert-offroad] Network error checking ${modelPath}:`, err);
      return null;
    });

  gltfCache.set(modelPath, promise);
  return promise;
}

/**
 * Convenience wrapper returning only the cached scene group.
 */
export function loadCachedGlb(modelPath: string): Promise<THREE.Group | null> {
  return loadCachedGltf(modelPath).then((asset) => asset?.scene ?? null);
}

const loggedFallbackPaths = new Set<string>();

/**
 * Loads a vehicle's GLB model; if missing (e.g. /models/rig.glb not on disk), falls back
 * cleanly to the first valid owned/available vehicle GLB in VEHICLE_CATALOG before
 * resorting to the procedural chassis fallback.
 */
export async function loadVehicleGlbWithFallback(
  spec: VehicleSpec,
  ownedVehicleIds?: readonly VehicleId[],
): Promise<ResolvedVehicleGlb | null> {
  const primary = await loadCachedGlb(spec.modelPath);
  if (primary) {
    return { scene: primary, resolvedSpec: spec, usedFallback: false };
  }

  // Build ordered fallback candidate list: owned catalog vehicles first, then remaining catalog GLBs
  const ownedSet = new Set<VehicleId>(ownedVehicleIds ?? []);
  const orderedCandidates: VehicleSpec[] = [
    ...VEHICLE_CATALOG.filter((v) => v.id !== spec.id && ownedSet.has(v.id)),
    ...VEHICLE_CATALOG.filter((v) => v.id !== spec.id && !ownedSet.has(v.id)),
  ];

  for (const candidate of orderedCandidates) {
    const fallbackScene = await loadCachedGlb(candidate.modelPath);
    if (fallbackScene) {
      if (!loggedFallbackPaths.has(spec.modelPath)) {
        loggedFallbackPaths.add(spec.modelPath);
        console.warn(
          `[desert-offroad] Starter/vehicle model ${spec.modelPath} unavailable; falling back to ${candidate.modelPath}.`,
        );
      }
      return { scene: fallbackScene, resolvedSpec: candidate, usedFallback: true };
    }
  }

  return null;
}

/**
 * Computes outlier-filtered bounding box for a staged GLB (hiding distant Collada export artifacts
 * such as stray nodes in land_cruiser_j200.glb so auto-scaling & thumbnail framing are always exact).
 */
export function computeRobustModelBounds(model: THREE.Object3D): THREE.Box3 {
  model.updateMatrixWorld(true);
  const meshInfos: Array<{ mesh: THREE.Mesh; box: THREE.Box3; center: THREE.Vector3 }> = [];

  model.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      // Hide baked Sketchfab studio shadow cards (e.g. Defender `Shadow_64` / `Top_Shadow_83`) so they
      // never float under/behind the vehicle or inflate rear bumper bounds past the tailgate!
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      const isStudioShadowCard =
        /^(?:top_)?shadow(?:_\d+)?$/i.test(node.name) ||
        /^(?:top_)?shadow(?:_\d+)?$/i.test(node.parent?.name ?? '') ||
        mats.some((m) => /^(?:top_)?shadow$/i.test(m.name));
      if (isStudioShadowCard) {
        node.visible = false;
        return;
      }
      if (!node.visible) return;

      const box = new THREE.Box3().setFromObject(node);
      if (!box.isEmpty()) {
        const center = new THREE.Vector3();
        box.getCenter(center);
        meshInfos.push({ mesh: node, box, center });
      }
    }
  });

  if (meshInfos.length === 0) return new THREE.Box3();
  if (meshInfos.length <= 4) {
    const all = new THREE.Box3();
    for (const m of meshInfos) all.union(m.box);
    return all;
  }

  const xs = meshInfos.map((m) => m.center.x).sort((a, b) => a - b);
  const zs = meshInfos.map((m) => m.center.z).sort((a, b) => a - b);
  const medX = xs[Math.floor(xs.length * 0.5)];
  const medZ = zs[Math.floor(zs.length * 0.5)];

  const iqrX = Math.max(xs[Math.floor(xs.length * 0.85)] - xs[Math.floor(xs.length * 0.15)], 1e-4);
  const iqrZ = Math.max(zs[Math.floor(zs.length * 0.85)] - zs[Math.floor(zs.length * 0.15)], 1e-4);
  const limitX = Math.max(iqrX * 2.1, iqrZ * 1.05);
  const limitZ = Math.max(iqrZ * 2.1, iqrX * 1.05);

  const cleanBounds = new THREE.Box3();
  for (const info of meshInfos) {
    const outOfBounds =
      Math.abs(info.center.x - medX) > limitX ||
      Math.abs(info.center.z - medZ) > limitZ ||
      Math.abs(info.box.max.x - medX) > limitX * 1.35 ||
      Math.abs(info.box.min.x - medX) > limitX * 1.35 ||
      Math.abs(info.box.max.z - medZ) > limitZ * 1.35 ||
      Math.abs(info.box.min.z - medZ) > limitZ * 1.35;

    if (outOfBounds) {
      info.mesh.visible = false;
      continue;
    }
    cleanBounds.union(info.box);
  }

  return cleanBounds.isEmpty() ? new THREE.Box3().setFromObject(model) : cleanBounds;
}

/**
 * Strict glass, sunroof glazing, windshield, and light lens exclusion (NEVER tinted by exterior OR interior).
 */
const GLASS_AND_LIGHT_PATTERN =
  /glass|gls|window|windshield|sunroof|moonroof|glazing|defogger|headlight|taillight|brakelight|indicator|lamp|light|lens|reflector|phong1|lasluces|deng/i;

/**
 * Strict hardware, chrome, trim, glass, light, wheel, and license plate exclusions for EXTERIOR paint.
 */
const CHROME_AND_HARDWARE_NODE_EXCLUDE =
  /\b(?:tire|tyre|wheel|rim|hub|caliper|calliper|brake|spare|glass|gls|window|windshield|sunroof|moonroof|headlight|taillight|brakelight|indicator|lamp|chrome|crome|crom|grille|grill|radiator|mirror|side_mirror|sidemirror|emblem|badge|logo|toyota|vxr|gxr|trd|trim|molding|moulding|roof_rail|roofbar|handle|bumper_trim|chrome_line|plate|wiper|steering|steeringwheel|interior|seat|dash|carpet|pedal|engine|ladder|rack|mudflap|bag|dials|suspension|headliner|roof_liner|ceiling|pillar_trim)\d*\b|(?:\s|^)t:w[1-4](?:\s|_|$)|__saudi_license_plate__|__cabin_detail__/i;

const DETACH_MAP_PAINT_PATTERN = /bodypaint|paint_material|__paint_\d+/i;

const NON_PAINT_MAT_EXCLUDE =
  /glass|gls|window|windshield|sunroof|moonroof|tire|tyre|rubber|wheel|rim|alloy|brake|caliper|calliper|disc|light|lamp|indicator|reflector|lens|chrome|crome|crom|crm_frame|exhaust|grille|grill|radiator|mirror|side_mirror|trim|molding|moulding|roof_rail|roofbar|handle|bumper_trim|chrome_line|interior|cabin|leather|seat|dash|carpet|console|pedal|badge|logo|emblem|toyota|vxr|gxr|trd|symbol|wiper|engine|mudflap|shadow|suspension|screw|rivet|bolt|stitch|keyhole|black|blk|dark|goma|teker|undercarriage|carbon|phong|edge_color|defogger|camera|petro|housing|filmate|car_make|deng|lasluces|coban|genesis|mic|whelen|gliding|key_0|vpl|headliner|roof_liner|ceiling|pillar_trim/i;

const CHROME_TRIM_PATTERN =
  /chrome|crome|crom|crm_frame|grille|grill|radiator|mirror|side_mirror|sidemirror|emblem|badge|logo|toyota|vxr|gxr|trd|trim|molding|moulding|roof_rail|roofbar|handle|bumper_trim|chrome_line/i;

/**
 * Wheel rim / alloy patterns (strictly excluding tire rubber, brakes, and calipers).
 */
const RIM_MAT_PATTERN = /rim|alloy|blk_rim|wheel_rim|rimmi_changea/i;
const RIM_EXCLUDE_PATTERN = /tire|tyre|rubber|goma|teker|caliper|calliper|disc|brake|glass|gls|window|light/i;

/**
 * Cabin upholstery vs. dark/coordinated headliner & dashboard/steering contrast.
 */
const HEADLINER_PATTERN =
  /headliner|roof_liner|roofliner|ceiling|pillar_trim|roof_trim|a_pillar|b_pillar|c_pillar|d_pillar|cabin_grid/i;
const DASH_STEERING_PATTERN = /dash|dashboard|topdash|console|steering/i;
const INTERIOR_MAT_PATTERN =
  /interior|cabin|leather|leathers|leathersw|seat|bolster|door_insert|door_card|upholstery|carpet|stitch|mi_cabin|dash|dashboard|topdash|console|steering|headliner|roof_liner|ceiling|pillar_trim/i;

const INTERIOR_EXCLUDE_PATTERN =
  /glass|gls|window|windshield|sunroof|moonroof|light|lamp|indicator|headlight|taillight|dials|chrome|crome|crom|grille|grill|mirror|emblem|badge|logo|tire|tyre|wheel|rim|brake|caliper|calliper|exhaust|engine|__saudi_license_plate__|__cabin_detail__/i;

function getAncestorNameChain(node: THREE.Object3D, stopAt: THREE.Object3D): string {
  const parts: string[] = [];
  let cur: THREE.Object3D | null = node;
  while (cur && cur !== stopAt) {
    if (cur.name) parts.push(cur.name);
    cur = cur.parent;
  }
  return parts.join(' ');
}

function isNeutralLightBodyColor(color: THREE.Color): boolean {
  const maxC = Math.max(color.r, color.g, color.b);
  const minC = Math.min(color.r, color.g, color.b);
  const lum = color.r * 0.299 + color.g * 0.587 + color.b * 0.114;
  const sat = maxC > 0.001 ? (maxC - minC) / maxC : 0;
  return lum >= 0.32 && sat <= 0.25;
}

export interface VehicleCustomizationOptions {
  exteriorHex?: string;
  interiorHex?: string;
  rim?: RimSwatch;
}

export interface VehicleCustomizationResult {
  interiorMatsTinted: number;
}

/**
 * Applies exterior body paint, interior upholstery + dark/coordinated headliner, and rim finish
 * uniformly to a cloned vehicle instance while strictly excluding glass/sunroofs/lights, chrome
 * grilles/mirrors/badges (VXR/emblems), tire rubber, and custom Saudi license plates.
 * Clones every mutated material per instance so shared assets and Garage thumbnails never bleed.
 */
let cachedPaintRoughnessMap: THREE.DataTexture | null = null;

function getVehiclePaintRoughnessMap(): THREE.DataTexture {
  if (cachedPaintRoughnessMap) return cachedPaintRoughnessMap;
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
      const frac = h - Math.floor(h);
      // Subtle automotive metallic flake + desert dust micro-roughness variation (0.86..1.0)
      const rv = Math.round((0.86 + frac * 0.14) * 255);
      const idx = (y * size + x) * 4;
      data[idx] = rv;
      data[idx + 1] = rv;
      data[idx + 2] = rv;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  cachedPaintRoughnessMap = tex;
  return tex;
}

export function applyVehicleCustomization(
  root: THREE.Object3D,
  options: VehicleCustomizationOptions,
): VehicleCustomizationResult {
  const exteriorColor = options.exteriorHex ? new THREE.Color(options.exteriorHex) : null;
  const interiorColor = options.interiorHex ? new THREE.Color(options.interiorHex) : null;
  const rimSwatch = options.rim ?? null;
  const isMatteBlack = options.exteriorHex?.toLowerCase() === '#1a1a1a';
  let interiorMatsTinted = 0;

  // Dark charcoal headliner (#141518) subtly coordinated with the chosen interior theme
  const headlinerColor = new THREE.Color('#141518');
  if (interiorColor) {
    headlinerColor.lerp(interiorColor, 0.1);
  }
  // Dark tailored dashboard / steering wheel rim contrast
  const dashContrastColor = new THREE.Color('#1b1d21');
  if (interiorColor) {
    dashContrastColor.lerp(interiorColor, 0.16);
  }

  const instanceMatMap = new Map<string, THREE.Material>();

  const getInstanceClonedMat = (
    mat: THREE.Material,
    slot: 'exterior' | 'interior' | 'headliner' | 'dash' | 'rim' | 'chrome' | 'keep',
  ): THREE.Material => {
    const key = `${mat.uuid}:${slot}`;
    const existing = instanceMatMap.get(key);
    if (existing) return existing;
    const copy = mat.clone();
    if (copy instanceof THREE.MeshStandardMaterial && copy.userData.origColorHex === undefined) {
      copy.userData.origColorHex = copy.color.getHex();
      copy.userData.origHasMap = Boolean(copy.map);
      copy.userData.origMetalness = copy.metalness;
      copy.userData.origRoughness = copy.roughness;
    }
    instanceMatMap.set(key, copy);
    return copy;
  };

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    if (
      node.userData.isLicensePlate ||
      node.userData.isCabinDetail ||
      node.name === '__saudi_license_plate__' ||
      node.name === '__cabin_detail__'
    ) {
      return;
    }

    const nodeChain = getAncestorNameChain(node, root);
    if (
      nodeChain.includes('__saudi_license_plate__') ||
      nodeChain.includes('__cabin_detail__')
    ) {
      return;
    }

    // 0. Strict glass, windshield, sunroof glazing, and light-lens protection (never tinted!)
    const isGlassOrLightNode = GLASS_AND_LIGHT_PATTERN.test(nodeChain);
    const isHardwareOrChromeNode = CHROME_AND_HARDWARE_NODE_EXCLUDE.test(nodeChain);
    const isInteriorNode =
      INTERIOR_MAT_PATTERN.test(nodeChain) && !INTERIOR_EXCLUDE_PATTERN.test(nodeChain);
    const isRimNode = RIM_MAT_PATTERN.test(nodeChain) && !RIM_EXCLUDE_PATTERN.test(nodeChain);

    const srcMats = Array.isArray(node.material) ? node.material : [node.material];
    let changed = false;

    const nextMats = srcMats.map((mat) => {
      if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;

      const isExplicitBodyMat =
        /bodypaint|carpaint|car_paint|paint_material|__paint_\d+|tmi_1350010001_044|^body$/i.test(
          mat.name,
        );
      const isSharedAtlasPaint = /^texture$/i.test(mat.name);
      const isExplicitPaint = isExplicitBodyMat || isSharedAtlasPaint;

      // Never let parent node substrings like LC300's `MI_Light_016` on `SK_Trunk`
      // or `MI_Cabin_A` on `SM_Body` skip an explicit body-paint material (fixes two-tone hatch/doors!).
      const isGlassOrLightMat =
        !isExplicitBodyMat &&
        (GLASS_AND_LIGHT_PATTERN.test(mat.name) ||
          (!isSharedAtlasPaint && isGlassOrLightNode) ||
          (mat.transparent && mat.opacity < 0.96 && !INTERIOR_MAT_PATTERN.test(mat.name)));

      // Windows, sunroof glazing, headlights, and taillights are ALWAYS untouched
      if (isGlassOrLightMat || mat.userData?.isVehicleLampMat || mat.userData?.isVehicleCabinGlass) {
        return mat;
      }

      const origMetalness =
        typeof mat.userData.origMetalness === 'number' ? mat.userData.origMetalness : mat.metalness;
      const origRoughness =
        typeof mat.userData.origRoughness === 'number' ? mat.userData.origRoughness : mat.roughness;
      const origColor =
        typeof mat.userData.origColorHex === 'number'
          ? new THREE.Color(mat.userData.origColorHex)
          : mat.color;
      const origHasMap =
        typeof mat.userData.origHasMap === 'boolean' ? mat.userData.origHasMap : Boolean(mat.map);

      // 1. Rim finish customization: ALWAYS preserve original GLB rim geometry & textures!
      // Default silver/chrome leaves original GLB rim textures intact; custom finishes layer a subtle tint.
      const isRimMat =
        !isExplicitBodyMat &&
        !isSharedAtlasPaint &&
        !RIM_EXCLUDE_PATTERN.test(mat.name) &&
        (RIM_MAT_PATTERN.test(mat.name) || isRimNode);
      if (isRimMat) {
        if (!rimSwatch) return mat;
        const cloned = getInstanceClonedMat(mat, 'rim') as THREE.MeshStandardMaterial;
        cloned.emissive.setHex(0x000000);
        cloned.emissiveIntensity = 0;
        cloned.envMapIntensity = 1.3;
        if (rimSwatch.id === 'silver') {
          // Keep original embedded GLB rim color/texture/finish completely authentic
          if (typeof mat.userData.origColorHex === 'number') {
            cloned.color.setHex(mat.userData.origColorHex);
          }
          cloned.metalness = Math.max(origMetalness, 0.72);
          cloned.roughness = Math.min(origRoughness, 0.34);
        } else if (cloned.map) {
          // Layer subtle tint on top of original rim texture instead of wiping the texture
          cloned.color.set(rimSwatch.hex).lerp(new THREE.Color('#ffffff'), 0.22);
          cloned.metalness = rimSwatch.metalness;
          cloned.roughness = rimSwatch.roughness;
        } else {
          cloned.vertexColors = false;
          cloned.color.set(rimSwatch.hex);
          cloned.metalness = rimSwatch.metalness;
          cloned.roughness = rimSwatch.roughness;
        }
        cloned.needsUpdate = true;
        changed = true;
        return cloned;
      }

      // 2. Strictly protect & restore bright chrome/silver on true chrome grilles, side mirrors, emblems & trim,
      //    while preserving intentionally dark/black/matte factory accessories (e.g. Defender black grille,
      //    roof rack, side ladder, side gear carrier, matte black Defender lettering & wheel-rim chrome spokes).
      const origLum = origColor.r * 0.299 + origColor.g * 0.587 + origColor.b * 0.114;
      const isDarkOrMatteAccessory =
        /(?:blk|black|dark|hole|matte|gear|carrier|ladder|roofbar|defender_logo|20-?inch|style[\s_]*5095)/i.test(
          `${mat.name} ${nodeChain}`,
        ) || origLum < 0.22;
      const isChromeLike =
        !isExplicitPaint &&
        !isDarkOrMatteAccessory &&
        (CHROME_TRIM_PATTERN.test(mat.name) ||
          CHROME_TRIM_PATTERN.test(nodeChain) ||
          (origMetalness >= 0.85 && origRoughness <= 0.25));

      if (isChromeLike) {
        const cloned = getInstanceClonedMat(mat, 'chrome') as THREE.MeshStandardMaterial;
        cloned.color.set('#e6e9ed');
        cloned.metalness = 0.92;
        cloned.roughness = 0.14;
        cloned.envMapIntensity = 1.55;
        cloned.emissive.setHex(0x000000);
        cloned.emissiveIntensity = 0;
        cloned.needsUpdate = true;
        changed = true;
        return cloned;
      }

      // 3. Detailed interior customization: coordinated dark headliner, contrast dash/steering, colored seats & door inserts
      const isInteriorMat =
        !isExplicitPaint &&
        !INTERIOR_EXCLUDE_PATTERN.test(mat.name) &&
        (INTERIOR_MAT_PATTERN.test(mat.name) || isInteriorNode);

      if (isInteriorMat) {
        if (!interiorColor) return mat;

        const isHeadliner =
          HEADLINER_PATTERN.test(mat.name) || HEADLINER_PATTERN.test(nodeChain);
        const isDashOrSteering =
          !isHeadliner &&
          (DASH_STEERING_PATTERN.test(mat.name) || DASH_STEERING_PATTERN.test(nodeChain));

        const slot = isHeadliner ? 'headliner' : isDashOrSteering ? 'dash' : 'interior';
        const cloned = getInstanceClonedMat(mat, slot) as THREE.MeshStandardMaterial;
        cloned.map = null;
        cloned.vertexColors = false;

        if (isHeadliner) {
          cloned.color.copy(headlinerColor);
          cloned.roughness = 0.86;
          cloned.metalness = 0.02;
        } else if (isDashOrSteering) {
          cloned.color.copy(dashContrastColor);
          cloned.roughness = 0.54;
          cloned.metalness = 0.08;
        } else {
          // Seats, bolsters, door inserts & cabin leather upholstery
          cloned.color.copy(interiorColor);
          cloned.roughness = 0.58;
          cloned.metalness = 0.05;
        }

        cloned.emissive.setHex(0x000000);
        cloned.emissiveIntensity = 0;
        cloned.needsUpdate = true;
        interiorMatsTinted++;
        changed = true;
        return cloned;
      }

      // 4. Hardware/wheel nodes (e.g. Tire1..4, Spare Tire, Bag on suv_4x4 sharing `Texture`, or Raptor `hub_*` sharing `PAINT_2`)
      const isWheelOrHubNode = /\b(?:tire|tyre|wheel|rim|hub|spare|bag)\d*\b/i.test(nodeChain);
      if (isWheelOrHubNode || (!isExplicitBodyMat && isHardwareOrChromeNode)) {
        if (isExplicitPaint) {
          changed = true;
          return getInstanceClonedMat(mat, 'keep');
        }
        return mat;
      }

      if (!exteriorColor) return mat;

      // 5. Uniform exterior body panel paint (clears secondary tint & vertex-color splits across hood, doors, fenders, roof & hatch)
      const isExcludedMat = !isExplicitPaint && NON_PAINT_MAT_EXCLUDE.test(mat.name);
      if (isExcludedMat) return mat;

      const isSecondaryBodyPanel =
        !isExplicitPaint && !origHasMap && isNeutralLightBodyColor(origColor);

      if (!isExplicitPaint && !isSecondaryBodyPanel) return mat;

      const cloned = getInstanceClonedMat(mat, 'exterior') as THREE.MeshStandardMaterial;
      cloned.vertexColors = false;

      if (DETACH_MAP_PAINT_PATTERN.test(cloned.name)) {
        cloned.map = null;
        cloned.alphaMap = null;
        cloned.alphaTest = 0;
        cloned.color.copy(exteriorColor);
      } else if (cloned.map) {
        cloned.color.copy(exteriorColor).lerp(new THREE.Color('#ffffff'), 0.12);
      } else {
        cloned.color.copy(exteriorColor);
      }

      cloned.roughness = isMatteBlack ? 0.44 : 0.34;
      cloned.metalness = isMatteBlack ? 0.28 : 0.24;
      if (!cloned.roughnessMap) {
        cloned.roughnessMap = getVehiclePaintRoughnessMap();
      }
      cloned.envMapIntensity = isMatteBlack ? 0.95 : 1.25;
      cloned.emissive.setHex(0x000000);
      cloned.emissiveIntensity = 0;
      cloned.needsUpdate = true;
      changed = true;
      return cloned;
    });

    if (changed) {
      node.material = Array.isArray(node.material) ? nextMats : nextMats[0];
    }
  });

  return { interiorMatsTinted };
}

/**
 * Convenience wrapper for exterior-only tinting.
 */
export function applyExteriorPaintColor(root: THREE.Object3D, hexColor: string): void {
  applyVehicleCustomization(root, { exteriorHex: hexColor });
}
