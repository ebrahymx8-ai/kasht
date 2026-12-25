import * as THREE from 'three';
import {
  applyVehicleCustomization,
  computeRobustModelBounds,
  loadVehicleGlbWithFallback,
} from './glbCache.ts';
import { hideStockLicensePlates, mountSaudiLicensePlates } from './saudiPlate.ts';
import {
  DEFAULT_INTERIOR_COLOR_ID,
  DEFAULT_PAINT_COLOR_ID,
  DEFAULT_RIM_COLOR_ID,
  DEFAULT_SAUDI_PLATE,
  getInteriorSwatch,
  getPaintSwatch,
  getRimSwatch,
  sanitizeSaudiPlate,
  serializeSaudiPlateKey,
  type RimSwatch,
  type SaudiPlateConfig,
  type VehicleId,
  type VehicleSpec,
} from './vehicles.ts';

const THUMB_WIDTH = 360;
const THUMB_HEIGHT = 200;

export interface VehicleThumbnailOptions {
  paintHex?: string;
  interiorHex?: string;
  rim?: RimSwatch;
  plate?: SaudiPlateConfig;
  ownedVehicleIds?: readonly VehicleId[];
}

const thumbnailCache = new Map<string, string>();
const inflightMap = new Map<string, Promise<string | null>>();

let sharedRenderer: THREE.WebGLRenderer | null = null;
let renderQueue: Promise<void> = Promise.resolve();

function getOffscreenRenderer(): THREE.WebGLRenderer | null {
  if (sharedRenderer) return sharedRenderer;
  try {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = THUMB_WIDTH;
    canvas.height = THUMB_HEIGHT;
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'default',
    });
    renderer.setPixelRatio(1);
    renderer.setSize(THUMB_WIDTH, THUMB_HEIGHT, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    sharedRenderer = renderer;
    return renderer;
  } catch (err) {
    console.warn('[desert-offroad] Could not initialize offscreen thumbnail WebGLRenderer:', err);
    return null;
  }
}

/**
 * Clean sculpted SUV mesh used for thumbnail rendering only if no catalog GLB is available.
 */
function createFallbackThumbnailMesh(
  paintHex: string,
  interiorHex: string,
  rim: RimSwatch,
): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: paintHex,
    roughness: 0.52,
    metalness: 0.16,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: '#232629',
    roughness: 0.85,
  });
  const interiorMat = new THREE.MeshStandardMaterial({
    color: interiorHex,
    roughness: 0.58,
    metalness: 0.05,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: '#17232c',
    roughness: 0.16,
    metalness: 0.28,
    transparent: true,
    opacity: 0.52,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: rim.hex,
    roughness: rim.roughness,
    metalness: rim.metalness,
  });

  const lower = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.72, 4.4), bodyMat);
  lower.position.y = 0.88;
  g.add(lower);

  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.68, 2.5), bodyMat);
  cab.position.set(0, 1.54, 0.32);
  g.add(cab);

  const seats = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.38, 1.75), interiorMat);
  seats.position.set(0, 1.48, 0.26);
  g.add(seats);

  const glass = new THREE.Mesh(new THREE.BoxGeometry(1.79, 0.42, 2.2), glassMat);
  glass.position.set(0, 1.56, 0.26);
  g.add(glass);

  const grille = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.28, 0.08), trimMat);
  grille.position.set(0, 0.94, -2.2);
  g.add(grille);

  const wheelGeo = new THREE.CylinderGeometry(0.47, 0.47, 0.35, 18);
  wheelGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.37, 14);
  rimGeo.rotateZ(Math.PI / 2);
  for (const [wx, wz] of [
    [-0.95, -1.45],
    [0.95, -1.45],
    [-0.95, 1.45],
    [0.95, 1.45],
  ]) {
    const tire = new THREE.Mesh(wheelGeo, trimMat);
    tire.position.set(wx, 0.47, wz);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.position.set(wx, 0.47, wz);
    g.add(tire, rim);
  }

  return g;
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 16);
    }
  });
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry?.dispose();
    }
  });
}

function resolveOptions(opts?: VehicleThumbnailOptions): {
  paintHex: string;
  interiorHex: string;
  rim: RimSwatch;
  plate: SaudiPlateConfig;
  ownedVehicleIds?: readonly VehicleId[];
} {
  return {
    paintHex: opts?.paintHex ?? getPaintSwatch(DEFAULT_PAINT_COLOR_ID).hex,
    interiorHex: opts?.interiorHex ?? getInteriorSwatch(DEFAULT_INTERIOR_COLOR_ID).hex,
    rim: opts?.rim ?? getRimSwatch(DEFAULT_RIM_COLOR_ID),
    plate: sanitizeSaudiPlate(opts?.plate ?? DEFAULT_SAUDI_PLATE),
    ownedVehicleIds: opts?.ownedVehicleIds,
  };
}

function getThumbKey(id: VehicleId, opts?: VehicleThumbnailOptions): string {
  const r = resolveOptions(opts);
  return `${id}:${r.paintHex.toLowerCase()}:${r.interiorHex.toLowerCase()}:${r.rim.id}:${serializeSaudiPlateKey(r.plate)}`;
}

/**
 * Returns a cached data URL thumbnail immediately if already generated for this vehicle + customization.
 */
export function getCachedVehicleThumbnail(
  id: VehicleId,
  options?: VehicleThumbnailOptions,
): string | null {
  return thumbnailCache.get(getThumbKey(id, options)) ?? null;
}

/**
 * Generates (and caches in memory) a crisp 3/4-angle PNG data URL preview thumbnail
 * directly from the vehicle's loaded GLB model with exterior paint, chrome preservation,
 * interior upholstery color, and custom Saudi license plate.
 */
export function requestVehicleThumbnail(
  spec: VehicleSpec,
  options?: VehicleThumbnailOptions,
): Promise<string | null> {
  const resolvedOpts = resolveOptions(options);
  const cacheKey = getThumbKey(spec.id, resolvedOpts);
  const cached = thumbnailCache.get(cacheKey);
  if (cached) return Promise.resolve(cached);

  const inflight = inflightMap.get(cacheKey);
  if (inflight) return inflight;

  const task = new Promise<string | null>((resolve) => {
    renderQueue = renderQueue
      .then(async () => {
        try {
          await nextAnimationFrame();

          const renderer = getOffscreenRenderer();
          if (!renderer) {
            resolve(null);
            return;
          }

          const resolved = await loadVehicleGlbWithFallback(spec, resolvedOpts.ownedVehicleIds);
          const isFallback = !resolved;
          const model = resolved
            ? resolved.scene.clone(true)
            : createFallbackThumbnailMesh(
                resolvedOpts.paintHex,
                resolvedOpts.interiorHex,
                resolvedOpts.rim,
              );

          if (!isFallback) {
            hideStockLicensePlates(model);
            applyVehicleCustomization(model, {
              exteriorHex: resolvedOpts.paintHex,
              interiorHex: resolvedOpts.interiorHex,
              rim: resolvedOpts.rim,
            });
          }

          const stage = new THREE.Scene();

          // Warm neutral desert studio lighting for crisp vehicle silhouettes & chrome highlights
          const hemi = new THREE.HemisphereLight('#dceeff', '#c4a678', 1.3);
          const keyLight = new THREE.DirectionalLight('#fff5e2', 2.25);
          keyLight.position.set(6, 7, -6);
          const rimLight = new THREE.DirectionalLight('#c6dcf5', 0.95);
          rimLight.position.set(-6, 4, 5);
          stage.add(hemi, keyLight, rimLight);

          const pivot = new THREE.Group();
          stage.add(pivot);

          if (resolved) {
            model.rotation.y = resolved.resolvedSpec.yawOffset;
          }
          pivot.add(model);
          pivot.updateMatrixWorld(true);

          const bounds = computeRobustModelBounds(model);
          const size = bounds.getSize(new THREE.Vector3());
          const maxDim = Math.max(size.x, size.y, size.z, 0.001);
          const normScale = 3.8 / maxDim;

          model.scale.multiplyScalar(normScale);
          pivot.updateMatrixWorld(true);

          const scaledBounds = computeRobustModelBounds(model);
          const scaledCenter = scaledBounds.getCenter(new THREE.Vector3());
          const scaledSize = scaledBounds.getSize(new THREE.Vector3());
          pivot.position.set(-scaledCenter.x, -scaledBounds.min.y, -scaledCenter.z);
          pivot.updateMatrixWorld(true);

          // Mount front & rear Saudi license plates flush on bumpers (with body-color patch over stock recess)
          const centeredBounds = new THREE.Box3(
            new THREE.Vector3(-scaledSize.x * 0.5, 0, -scaledSize.z * 0.5),
            new THREE.Vector3(scaledSize.x * 0.5, scaledSize.y, scaledSize.z * 0.5),
          );
          if (!isFallback) {
            hideStockLicensePlates(pivot, centeredBounds);
            // Re-apply saved exterior/interior/rim customization after normalization so thumbnails stay uniform
            applyVehicleCustomization(pivot, {
              exteriorHex: resolvedOpts.paintHex,
              interiorHex: resolvedOpts.interiorHex,
              rim: resolvedOpts.rim,
            });
          }
          const mountedPlates = mountSaudiLicensePlates(
            stage,
            centeredBounds,
            resolvedOpts.plate,
            resolvedOpts.paintHex,
          );

          // Subtle soft ground shadow disc beneath the vehicle
          const shadowDisc = new THREE.Mesh(
            new THREE.CircleGeometry(Math.max(scaledSize.x, scaledSize.z) * 0.52, 24),
            new THREE.MeshBasicMaterial({
              color: '#0e0b08',
              transparent: true,
              opacity: 0.34,
              depthWrite: false,
            }),
          );
          shadowDisc.rotation.x = -Math.PI / 2;
          shadowDisc.position.y = 0.01;
          stage.add(shadowDisc);

          // Crisp front-right 3/4 hero camera framing (nose faces -Z, clearly showing front Saudi plate & interior)
          const camera = new THREE.PerspectiveCamera(34, THUMB_WIDTH / THUMB_HEIGHT, 0.1, 60);
          const radius = Math.max(scaledSize.length() * 0.68, 2.6);
          camera.position.set(radius * 0.82, scaledSize.y * 0.72 + radius * 0.26, -radius * 0.88);
          camera.lookAt(0, scaledSize.y * 0.42, 0);

          renderer.setClearColor(0x000000, 0);
          renderer.clear();
          renderer.render(stage, camera);

          const dataUrl = renderer.domElement.toDataURL('image/png');
          thumbnailCache.set(cacheKey, dataUrl);

          // Dispose temporary plate/shadow resources (preserve cached GLB shared geometries)
          mountedPlates.dispose();
          shadowDisc.geometry.dispose();
          (shadowDisc.material as THREE.Material).dispose();
          if (isFallback) {
            disposeObjectTree(model);
          }

          resolve(dataUrl);
        } catch (err) {
          console.warn(`[desert-offroad] Thumbnail generation failed for ${spec.modelPath}:`, err);
          resolve(null);
        } finally {
          inflightMap.delete(cacheKey);
        }
      })
      .catch((err) => {
        console.warn(`[desert-offroad] Thumbnail queue error for ${spec.modelPath}:`, err);
        inflightMap.delete(cacheKey);
        resolve(null);
      });
  });

  inflightMap.set(cacheKey, task);
  return task;
}
