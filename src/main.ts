import './styles.css';
import * as THREE from 'three';
import {
  clamp,
  clampCameraAgainstWorkshop,
  sampleDriveableHeight,
  WORKSHOP_ZONE,
} from './lib/terrain.ts';
import {
  resolveInitialCharacterId,
  saveCharacterId,
  type CharacterId,
} from './lib/characters.ts';
import {
  getVehicleInteriorId,
  getVehiclePaintId,
  getVehiclePlateConfig,
  getVehicleRimId,
  loadPlayerProgress,
  resetPlayerProgressStorage,
} from './lib/progression.ts';
import {
  buildEffectivePhysicsOverrides,
  getInteriorSwatch,
  getPaintSwatch,
  getRimSwatch,
  getVehicleSpec,
  type VehicleId,
} from './lib/vehicles.ts';
import { VehiclePhysics } from './lib/vehiclePhysics.ts';
import { createDesertEnvironment } from './scene/desertEnvironment.ts';
import {
  resolveInitialGraphicsPreset,
  RtLiteReflectionPipeline,
  saveGraphicsPreset,
  type GraphicsQualityPreset,
} from './scene/graphicsPipeline.ts';
import { createOffroadRig } from './scene/offroadRig.ts';
import { SandDustSystem, TireTrackSystem } from './scene/effects.ts';
import { DesertWeatherSystem } from './scene/weatherSystem.ts';
import { AiBotManager } from './scene/aiBots.ts';
import { TowSystem } from './scene/towSystem.ts';
import { PlayerOnFootController } from './scene/playerOnFoot.ts';
import { DesertFalconSystem } from './game/falcons.ts';
import { DesertHorseSystem, type HorseHudState } from './game/horses.ts';
import { DesertHuntingSystem } from './game/hunting.ts';
import { MultiplayerManager, type MultiplayerHudState } from './game/multiplayer.ts';
import { InputController, isTouchMobileDevice } from './ui/controls.ts';
import { HudController } from './ui/hud.ts';
import { GarageController } from './ui/garage.ts';
import { MultiplayerModalController } from './ui/multiplayerUi.ts';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface CameraPreset {
  /** Multiplier applied to active vehicle bounding radius */
  distMult: number;
  heightMult: number;
  minDist: number;
  maxDist: number;
  minHeight: number;
  maxHeight: number;
  lookAhead: number;
  lookHeight: number;
  sideOffset: number;
  baseFov: number;
}

const CAMERA_PRESETS: CameraPreset[] = [
  // Balanced hero desert chase camera (~8.5m-9.6m back, ~3.5m-4.0m up, 48 deg FOV for dominant presence)
  {
    distMult: 3.15,
    heightMult: 1.34,
    minDist: 8.4,
    maxDist: 9.8,
    minHeight: 3.45,
    maxHeight: 4.15,
    lookAhead: 1.5,
    lookHeight: 1.05,
    sideOffset: 0,
    baseFov: 48,
  },
  // Low suspension & wheel-action angle (close hero framing for tires, tracks & suspension travel)
  {
    distMult: 2.3,
    heightMult: 0.82,
    minDist: 6.0,
    maxDist: 7.2,
    minHeight: 2.05,
    maxHeight: 2.6,
    lookAhead: 0.9,
    lookHeight: 0.88,
    sideOffset: 1.85,
    baseFov: 46,
  },
  // Wide dune vista (~10.5m-11.5m back, ~4.2m-4.7m up)
  {
    distMult: 3.95,
    heightMult: 1.62,
    minDist: 10.4,
    maxDist: 11.4,
    minHeight: 4.2,
    maxHeight: 4.7,
    lookAhead: 2.4,
    lookHeight: 1.15,
    sideOffset: 0,
    baseFov: 52,
  },
];

function isFiniteVec3(v: THREE.Vector3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function formatErrorSummary(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  return typeof err === 'string' ? err : 'خطأ غير متوقع أثناء التشغيل';
}

function createRecoveryBannerController(): {
  show(detail: string): void;
  hide(): void;
} {
  const bannerEl = document.getElementById('webgl-error-banner');
  const detailEl = document.getElementById('webgl-error-detail');
  const reloadBtn = document.getElementById('btn-webgl-reload');
  const resetReloadBtn = document.getElementById('btn-webgl-reset-reload');

  reloadBtn?.addEventListener('click', () => {
    window.location.reload();
  });
  resetReloadBtn?.addEventListener('click', () => {
    resetPlayerProgressStorage();
    window.location.reload();
  });

  return {
    show(detail: string) {
      if (detailEl && detail) {
        detailEl.textContent = detail;
      }
      if (bannerEl) {
        bannerEl.hidden = false;
        bannerEl.classList.remove('hidden');
      }
    },
    hide() {
      if (bannerEl) {
        bannerEl.classList.add('hidden');
        bannerEl.hidden = true;
      }
    },
  };
}

function bootstrap(): void {
  const recoveryBanner = createRecoveryBannerController();
  const loggedErrorKeys = new Set<string>();
  const logSubsystemError = (key: string, message: string, err: unknown): void => {
    if (loggedErrorKeys.has(key)) return;
    loggedErrorKeys.add(key);
    console.error(`[desert-offroad] ${message}`, err);
  };

  window.addEventListener('error', (event) => {
    console.error(
      `[desert-offroad] Uncaught error at ${event.filename || 'unknown'}:${event.lineno}:${event.colno}:`,
      event.error ?? event.message,
    );
  });
  window.addEventListener('unhandledrejection', (event) => {
    console.error('[desert-offroad] Unhandled promise rejection:', event.reason);
  });

  const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    const msg = 'تعذّر العثور على عنصر العرض ثلاثي الأبعاد (#scene-canvas).';
    console.error(`[desert-offroad] ${msg}`);
    recoveryBanner.show(msg);
    return;
  }

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    // Never write hardcoded pixel style.width/height onto #scene-canvas (CSS inset: 0; 100% fills viewport cleanly)
    renderer.setSize(
      Math.max(1, canvas.clientWidth || window.innerWidth),
      Math.max(1, canvas.clientHeight || window.innerHeight),
      false,
    );
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;
  } catch (err) {
    console.error('[desert-offroad] WebGLRenderer initialization failed:', err);
    recoveryBanner.show(
      `تعذّر تشغيل محرك الرسوميات WebGL (${formatErrorSummary(err)}). تأكد من تفعيل تسريع الرسوميات ثم أعد التحميل.`,
    );
    return;
  }

  let webglContextLost = false;
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    webglContextLost = true;
    console.error('[desert-offroad] WebGL context lost on #scene-canvas.');
    recoveryBanner.show(
      'فُقد سياق العرض ثلاثي الأبعاد (WebGL Context Lost). اضغط "إعادة التحميل" لاستعادة المشهد.',
    );
  });
  canvas.addEventListener('webglcontextrestored', () => {
    webglContextLost = false;
    console.info('[desert-offroad] WebGL context restored on #scene-canvas.');
    recoveryBanner.hide();
    onResize();
  });

  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(
    CAMERA_PRESETS[0].baseFov,
    Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight),
    0.2,
    1200,
  );

  // 1. Load persisted player progress safely (guarded against malformed localStorage)
  const progress = loadPlayerProgress();
  const initialSpec = getVehicleSpec(progress.activeVehicleId);

  // 2. Core simulation (fixedDt = 1/120 decoupled from render FPS)
  const physics = new VehiclePhysics({
    fixedDt: 1 / 120,
    ...buildEffectivePhysicsOverrides(initialSpec, progress.upgrades),
  });

  // 3. Core desert environment (golden-hour PMREM HDRI, volumetric sun haze, lighting, sky, terrain, workshop) + player rig FIRST
  const environment = createDesertEnvironment(scene, renderer);
  const initialGraphicsPreset: GraphicsQualityPreset = resolveInitialGraphicsPreset(
    isTouchMobileDevice(),
  );
  const rtPipeline = new RtLiteReflectionPipeline(renderer, scene, initialGraphicsPreset);
  const weatherSystem = new DesertWeatherSystem(scene);
  const speedMotionEl = document.getElementById('speed-motion-overlay');
  const rig = createOffroadRig(physics.config);
  scene.add(rig.root);

  const tireTracks = new TireTrackSystem(scene);
  const sandDust = new SandDustSystem(scene);
  const aiBots = new AiBotManager(scene);
  const towSystem = new TowSystem(scene, aiBots, progress);
  const initialCharacterId: CharacterId = resolveInitialCharacterId();
  const onFoot = new PlayerOnFootController(scene, initialCharacterId);

  // Ambient wildlife (rabbits/jerboas/pigeons + soaring falcons), horses & co-op multiplayer
  let falconSystem: DesertFalconSystem | null = null;
  let horseSystem: DesertHorseSystem | null = null;
  let huntingSystem: DesertHuntingSystem | null = null;
  let multiplayer: MultiplayerManager | null = null;
  let mpModal: MultiplayerModalController | null = null;
  let lastMultiplayerHud: MultiplayerHudState | undefined;

  // Non-combat optical binoculars ("منظار") state
  let isBinocularsActive = false;
  let binocularsZoom = 3.0;
  const getBinocularsFov = (): number => clamp(58 / binocularsZoom, 11.5, 30);

  // Camera & on-foot mouse-look state
  let cameraPresetIdx = 0;
  let isCockpitCamera = false;
  let cockpitLookYaw = 0;
  let cockpitLookPitch = 0;
  let smoothCockpitTurnLook = 0;
  let cameraYaw = physics.state.heading;
  let userOrbitYaw = 0;
  const tmpCockpitEye = new THREE.Vector3();
  const tmpCockpitLookDir = new THREE.Vector3();
  const tmpCockpitUp = new THREE.Vector3(0, 1, 0);
  const tmpDefaultUp = new THREE.Vector3(0, 1, 0);
  let footYaw = physics.state.heading;
  let footAimPitch = 0;
  let isDragging = false;
  let dragPointerId: number | null = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastFreeCursorX: number | null = null;
  let lastFreeCursorY: number | null = null;
  const smoothCamPos = new THREE.Vector3(0, 4.2, 8.8);
  const smoothLookAt = new THREE.Vector3(0, 1.1, -1.5);

  const isCanvasPointerLocked = (): boolean => document.pointerLockElement === canvas;

  const exitCanvasPointerLock = (): void => {
    try {
      if (document.pointerLockElement === canvas && document.exitPointerLock) {
        document.exitPointerLock();
      }
    } catch {
      // Ignore pointer lock exit errors cleanly
    }
  };

  const requestCanvasPointerLock = (): void => {
    try {
      if (!isCanvasPointerLocked() && typeof canvas.requestPointerLock === 'function') {
        const maybePromise = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (maybePromise && typeof maybePromise.catch === 'function') {
          void maybePromise.catch(() => {});
        }
      }
    } catch {
      // Fallback cursor/drag look handles environments where PointerLock is blocked
    }
  };

  const applyOnFootMouseDelta = (dx: number, dy: number): void => {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const clampedDx = clamp(dx, -120, 120);
    const clampedDy = clamp(dy, -120, 120);
    const sens = isBinocularsActive ? 0.0022 : 0.0052;
    footYaw -= clampedDx * sens;
    footAimPitch = clamp(footAimPitch - clampedDy * sens * 0.72, -0.52, 0.48);
    onFoot.setAimYaw(footYaw);
    onFoot.setAimPitch(footAimPitch);
  };

  const isFreeOnFoot = (): boolean =>
    onFoot.state.active && !horseSystem?.isMounted() && !multiplayer?.isLocalPassenger();

  // Mouse look (PointerLock + drag + free-cursor fallback), Right-Click binoculars toggle & wheel zoom
  window.addEventListener('pointerdown', (e) => {
    if (e.button === 2 && isFreeOnFoot() && !isAnyModalOpen()) {
      e.preventDefault();
      handleToggleScope();
    }
  });
  window.addEventListener('contextmenu', (e) => {
    if (isFreeOnFoot() && !isAnyModalOpen()) {
      e.preventDefault();
    }
  });
  window.addEventListener(
    'wheel',
    (e) => {
      if (!isBinocularsActive || !isFreeOnFoot() || isAnyModalOpen()) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.35 : -0.35;
      binocularsZoom = clamp(Math.round((binocularsZoom + step) * 10) / 10, 2.0, 5.0);
      camera.fov = getBinocularsFov();
      camera.updateProjectionMatrix();
    },
    { passive: false },
  );
  canvas.addEventListener('pointerdown', (e) => {
    if (isAnyModalOpen()) return;
    if (e.button !== 0 && e.pointerType !== 'touch') return;
    if (isFreeOnFoot() && !isAnyModalOpen() && e.pointerType !== 'touch') {
      requestCanvasPointerLock();
    }
    if (dragPointerId !== null) return;
    isDragging = true;
    dragPointerId = e.pointerId;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
  });
  window.addEventListener('pointerup', (e) => {
    if (dragPointerId !== null && e.pointerId !== dragPointerId) return;
    isDragging = false;
    dragPointerId = null;
  });
  window.addEventListener('pointercancel', (e) => {
    if (dragPointerId !== null && e.pointerId === dragPointerId) {
      isDragging = false;
      dragPointerId = null;
    }
  });
  window.addEventListener('pointermove', (e) => {
    // 1. On-foot PointerLock mouse look (direct movementX/movementY -> turns /models/player.glb)
    if (isFreeOnFoot() && !isAnyModalOpen() && isCanvasPointerLocked()) {
      applyOnFootMouseDelta(e.movementX, e.movementY);
      return;
    }

    // 2. Active canvas drag (driving/horseback/passenger orbit OR on-foot drag aim, multi-touch safe by pointerId)
    if (isDragging && (dragPointerId === null || e.pointerId === dragPointerId)) {
      if (isAnyModalOpen()) {
        isDragging = false;
        dragPointerId = null;
        return;
      }
      const dx = e.clientX - lastPointerX;
      const dy = e.clientY - lastPointerY;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      if (isFreeOnFoot() && !isAnyModalOpen()) {
        applyOnFootMouseDelta(dx, dy);
      } else if (isCockpitCamera && !onFoot.state.active && !horseSystem?.isMounted() && !multiplayer?.isLocalPassenger()) {
        cockpitLookYaw = clamp(cockpitLookYaw - dx * 0.005, -1.18, 1.18);
        cockpitLookPitch = clamp(cockpitLookPitch - dy * 0.004, -0.32, 0.36);
      } else {
        userOrbitYaw -= dx * 0.006;
      }
      return;
    }

    // 3. On-foot free-cursor delta fallback (desktop mouse only; ignore touch & HUD/touch controls)
    if (e.pointerType !== 'touch' && isFreeOnFoot() && !isAnyModalOpen()) {
      const targetEl = e.target as HTMLElement | null;
      if (
        targetEl?.closest(
          '#hud, #hunting-bar, #controls-hint, #mobile-touch-controls, .garage-backdrop',
        )
      ) {
        lastFreeCursorX = e.clientX;
        lastFreeCursorY = e.clientY;
        return;
      }
      if (lastFreeCursorX !== null && lastFreeCursorY !== null) {
        const dx = e.clientX - lastFreeCursorX;
        const dy = e.clientY - lastFreeCursorY;
        if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
          applyOnFootMouseDelta(dx, dy);
        }
      }
      lastFreeCursorX = e.clientX;
      lastFreeCursorY = e.clientY;
    } else {
      lastFreeCursorX = null;
      lastFreeCursorY = null;
    }
  });
  document.addEventListener('pointerlockchange', () => {
    lastFreeCursorX = null;
    lastFreeCursorY = null;
  });

  const recoverUpright = (): void => {
    if (onFoot.state.active) return;
    // Clean in-place upright recovery (F / "إعادة الوضع الطبيعي")
    physics.recoverUpright();
    sandDust.clear();
  };

  const resetRig = (): void => {
    // Full reset back to starting desert basin (R)
    exitCanvasPointerLock();
    exitBinoculars();
    doorAnim = null;
    rig.setAccessoryState({
      hoodOpen: false,
      trunkOpen: false,
      doorFLOpen: false,
      doorFROpen: false,
    });
    horseSystem?.forceDismount();
    onFoot.forceEnterVehicle();
    towSystem.detach();
    towSystem.setButtonServiceActive(false);
    physics.setExternalForce(0, 0);
    physics.reset(0, 0, 0);
    tireTracks.clear();
    sandDust.clear();
    environment.clearSandSimulation();
    cameraYaw = 0;
    footYaw = 0;
    footAimPitch = 0;
    userOrbitYaw = 0;
  };

  const handleTogglePassengerRide = (): boolean => {
    if (!multiplayer) return false;
    const res = multiplayer.togglePassengerRide(onFoot.state);
    if (res.action === 'boarded') {
      exitCanvasPointerLock();
      exitBinoculars();
      return true;
    }
    if (res.action === 'exited' && res.exitPos) {
      onFoot.placeOnGround(res.exitPos.x, res.exitPos.y, res.exitPos.z, res.exitPos.yaw);
      footYaw = res.exitPos.yaw;
      footAimPitch = 0;
      return true;
    }
    return false;
  };

  const tmpRiderHandLeft = new THREE.Vector3();
  const tmpRiderHandRight = new THREE.Vector3();

  const handleToggleHorseMount = (): boolean => {
    if (!horseSystem) return false;
    const res = horseSystem.toggleMount(onFoot.state);
    if (res.action === 'mounted') {
      exitCanvasPointerLock();
      exitBinoculars();
      userOrbitYaw = 0;
      const ms = horseSystem.getMountedHorseState();
      if (ms) cameraYaw = ms.heading;
      // Physically attach rider to the horse's saddle socket & snap leather reins to hands on this exact frame!
      const saddlePose = horseSystem.getMountedSaddlePose();
      if (saddlePose) {
        onFoot.setMountedOnHorse(
          saddlePose.pos,
          saddlePose.quat,
          saddlePose.heading,
          0,
          saddlePose.pitch,
          saddlePose.speedRatio,
        );
        if (onFoot.getRiderHandWorldPositions(tmpRiderHandLeft, tmpRiderHandRight)) {
          horseSystem.updateMountedReins(tmpRiderHandLeft, tmpRiderHandRight, 0);
        }
      }
      return true;
    }
    if (res.action === 'dismounted' && res.exitPos) {
      onFoot.placeOnGround(res.exitPos.x, res.exitPos.y, res.exitPos.z, res.exitPos.yaw);
      footYaw = res.exitPos.yaw;
      footAimPitch = 0;
      return true;
    }
    return false;
  };

  // Vehicle lighting, blinkers & openable hood/trunk/door toggles + Enter/Exit Door Animation state
  interface VehicleDoorAnimState {
    kind: 'entering' | 'exiting';
    elapsed: number;
    startPos: THREE.Vector3;
    doorStandPos: THREE.Vector3;
    doorHeading: number;
    seatedApplied: boolean;
    exitedApplied: boolean;
  }
  let doorAnim: VehicleDoorAnimState | null = null;
  const tmpDoorStand = new THREE.Vector3();

  let manualHeadlightsOverride = false;

  const handleCycleHeadlights = (): void => {
    const cur = rig.getAccessoryState().headlights;
    const next = cur === 'off' ? 'low' : cur === 'low' ? 'high' : 'off';
    manualHeadlightsOverride = true;
    rig.setAccessoryState({ headlights: next });
  };

  const handleToggleBlinker = (mode: 'left' | 'right' | 'hazard'): void => {
    const cur = rig.getAccessoryState().blinker;
    rig.setAccessoryState({ blinker: cur === mode ? 'off' : mode });
  };

  const handleTogglePanel = (panel: 'hood' | 'trunk' | 'doorFL' | 'doorFR'): void => {
    const cur = rig.getAccessoryState();
    if (panel === 'hood') rig.setAccessoryState({ hoodOpen: !cur.hoodOpen });
    else if (panel === 'trunk') rig.setAccessoryState({ trunkOpen: !cur.trunkOpen });
    else if (panel === 'doorFL') rig.setAccessoryState({ doorFLOpen: !cur.doorFLOpen });
    else if (panel === 'doorFR') rig.setAccessoryState({ doorFROpen: !cur.doorFROpen });
  };

  const handleToggleOnFoot = (): void => {
    if (doorAnim) return;
    // 0. If currently riding a horse, V cleanly dismounts onto the ground beside the horse
    if (horseSystem?.isMounted()) {
      handleToggleHorseMount();
      return;
    }
    // 1. If riding as passenger in a teammate's vehicle, V exits safely beside their vehicle
    if (multiplayer?.isLocalPassenger()) {
      handleTogglePassengerRide();
      return;
    }
    // 2. If on foot near an available horse (and closer than own car), V mounts the horse cleanly
    const nearbyHorse = horseSystem?.getNearbyHorseInfo() ?? null;
    if (onFoot.state.active && nearbyHorse && !nearbyHorse.occupied) {
      if (!onFoot.state.canReenterVehicle || nearbyHorse.distM < onFoot.state.distanceToVehicle) {
        if (handleToggleHorseMount()) return;
      }
    }
    // 3. If on foot near a teammate's driven vehicle (and closer than own car), V boards as passenger
    if (onFoot.state.active && lastMultiplayerHud?.nearbyRideOffer) {
      const offer = lastMultiplayerHud.nearbyRideOffer;
      if (!onFoot.state.canReenterVehicle || offer.distanceM < onFoot.state.distanceToVehicle) {
        if (handleTogglePassengerRide()) return;
      }
    }

    // 4. Cinematic Enter & Exit Door Animation for local player's vehicle
    if (!onFoot.state.active) {
      // Exiting vehicle: allow only when stopped/slow and upright
      if (physics.state.speedKmh > 7.5 || physics.state.flipped) return;
      towSystem.setButtonServiceActive(false);
      rig.getDriverDoorWorldStandPos(tmpDoorStand);
      const standY = sampleDriveableHeight(tmpDoorStand.x, tmpDoorStand.z);
      doorAnim = {
        kind: 'exiting',
        elapsed: 0,
        startPos: new THREE.Vector3(
          physics.state.position.x,
          standY,
          physics.state.position.z,
        ),
        doorStandPos: new THREE.Vector3(tmpDoorStand.x, standY, tmpDoorStand.z),
        doorHeading: physics.state.heading,
        seatedApplied: false,
        exitedApplied: false,
      };
      rig.setAccessoryState({ doorFLOpen: true });
      return;
    }

    // Entering vehicle: must be within re-enter range
    if (!onFoot.state.canReenterVehicle) return;
    exitCanvasPointerLock();
    exitBinoculars();
    towSystem.setButtonServiceActive(false);
    lastFreeCursorX = null;
    lastFreeCursorY = null;
    rig.getDriverDoorWorldStandPos(tmpDoorStand);
    const standY = sampleDriveableHeight(tmpDoorStand.x, tmpDoorStand.z);
    doorAnim = {
      kind: 'entering',
      elapsed: 0,
      startPos: new THREE.Vector3(onFoot.state.x, onFoot.state.y, onFoot.state.z),
      doorStandPos: new THREE.Vector3(tmpDoorStand.x, standY, tmpDoorStand.z),
      doorHeading: physics.state.heading,
      seatedApplied: false,
      exitedApplied: false,
    };
    rig.setAccessoryState({ doorFLOpen: true });
  };

  const exitBinoculars = (): void => {
    if (!isBinocularsActive) return;
    isBinocularsActive = false;
    if (onFoot.state.active) {
      camera.fov = 58;
      camera.updateProjectionMatrix();
    }
  };

  const handleToggleScope = (): void => {
    if (!isFreeOnFoot() || isAnyModalOpen()) return;
    isBinocularsActive = !isBinocularsActive;
    camera.fov = isBinocularsActive ? getBinocularsFov() : 58;
    camera.updateProjectionMatrix();
  };

  const handlePrimaryRescueAction = (): void => {
    if (onFoot.state.active) {
      towSystem.toggleButtonService();
    } else {
      towSystem.toggleAttach(physics.state, false);
    }
  };

  const applyActiveVehicleAndUpgrades = (vehicleId: VehicleId, reloadModel: boolean): void => {
    const spec = getVehicleSpec(vehicleId);
    const paintHex = getPaintSwatch(getVehiclePaintId(progress, vehicleId)).hex;
    const interiorHex = getInteriorSwatch(getVehicleInteriorId(progress, vehicleId)).hex;
    const rim = getRimSwatch(getVehicleRimId(progress, vehicleId));
    const plate = getVehiclePlateConfig(progress, vehicleId);
    physics.applyConfigOverrides(buildEffectivePhysicsOverrides(spec, progress.upgrades));
    if (reloadModel) {
      rig.setVehicle(spec, {
        paintHex,
        interiorHex,
        rim,
        plate,
        ownedVehicleIds: progress.ownedVehicles,
        onLoadingChange: (loading) => hud.setModelLoading(loading),
      });
    }
  };

  const garage = new GarageController(progress, {
    onVehicleSelected: (vehicleId) => {
      horseSystem?.forceDismount();
      onFoot.forceEnterVehicle();
      towSystem.detach();
      applyActiveVehicleAndUpgrades(vehicleId, true);
    },
    onPaintChanged: (vehicleId, paintId) => {
      if (vehicleId === progress.activeVehicleId) {
        rig.setPaintColor(getPaintSwatch(paintId).hex);
      }
    },
    onInteriorChanged: (vehicleId, interiorId) => {
      if (vehicleId === progress.activeVehicleId) {
        rig.setInteriorColor(getInteriorSwatch(interiorId).hex);
      }
    },
    onRimChanged: (vehicleId, rimId) => {
      if (vehicleId === progress.activeVehicleId) {
        rig.setRimColor(getRimSwatch(rimId));
      }
    },
    onPlateChanged: (vehicleId, plate) => {
      if (vehicleId === progress.activeVehicleId) {
        rig.setLicensePlate(plate);
      }
    },
    onUpgradesChanged: () => {
      applyActiveVehicleAndUpgrades(progress.activeVehicleId, false);
    },
  });

  let inputControllerRef: InputController | null = null;
  let hudRef: HudController | null = null;
  const isAnyModalOpen = (): boolean => garage.isOpen() || Boolean(mpModal?.isOpen());
  const closeAllModals = (): void => {
    garage.close();
    mpModal?.close();
    hudRef?.closeMobileMenu();
    hudRef?.syncGarageOpen(false);
  };

  const handleOpenMultiplayer = (): void => {
    if (!mpModal) return;
    if (mpModal.isOpen()) {
      mpModal.close();
      return;
    }
    closeAllModals();
    inputControllerRef?.clearActiveInputs();
    isDragging = false;
    dragPointerId = null;
    exitCanvasPointerLock();
    exitBinoculars();
    mpModal.open(lastMultiplayerHud);
  };

  let workshopHintTimer = 0;

  const isPlayerInWorkshopBay = (): boolean => {
    const px = onFoot.state.active ? onFoot.state.x : physics.state.position.x;
    const pz = onFoot.state.active ? onFoot.state.z : physics.state.position.z;
    return Math.hypot(px - WORKSHOP_ZONE.x, pz - WORKSHOP_ZONE.z) <= WORKSHOP_ZONE.radius;
  };

  const handleToggleGarage = (): void => {
    if (garage.isOpen()) {
      garage.close();
      hudRef?.syncGarageOpen(false);
      return;
    }
    if (!isPlayerInWorkshopBay()) {
      // Location-gated: outside workshop bay, do NOT open Garage — show Arabic direction hint instead
      workshopHintTimer = 5.5;
      return;
    }
    workshopHintTimer = 0;
    inputControllerRef?.clearActiveInputs();
    isDragging = false;
    dragPointerId = null;
    exitCanvasPointerLock();
    exitBinoculars();
    garage.open();
    hudRef?.syncGarageOpen(true);
  };

  const handleInteractKiosk = (): boolean => false;

  let lastCanServiceBotOnFoot = false;
  let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;

  const isDocumentFullscreen = (): boolean => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    return Boolean(document.fullscreenElement || doc.webkitFullscreenElement);
  };

  const handleToggleFullscreen = (): void => {
    const doc = document as Document & {
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const rootEl = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };

    try {
      if (isDocumentFullscreen()) {
        if (document.exitFullscreen) {
          void document.exitFullscreen().catch(() => {});
        } else if (doc.webkitExitFullscreen) {
          void doc.webkitExitFullscreen();
        }
      } else if (rootEl.requestFullscreen) {
        void rootEl.requestFullscreen().catch(() => {});
      } else if (rootEl.webkitRequestFullscreen) {
        void rootEl.webkitRequestFullscreen();
      }
    } catch {
      // Ignore fullscreen permission errors cleanly
    }
  };

  const handleInstallApp = (): void => {
    if (!deferredInstallPrompt) return;
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    void promptEvent
      .prompt()
      .then(() => promptEvent.userChoice)
      .then(() => {
        hud.setInstallAvailable(false);
      })
      .catch(() => {
        hud.setInstallAvailable(false);
      });
  };

  // Controls & HUD
  const inputController = new InputController({
    onAirPressureDelta: (delta) => physics.adjustTirePressure(delta),
    onToggleDiffLock: () => physics.toggleDiffLock(),
    onToggleTow: () => towSystem.toggleAttach(physics.state, onFoot.state.active),
    onToggleOnFoot: handleToggleOnFoot,
    onToggleGarage: handleToggleGarage,
    onCloseModals: closeAllModals,
    onRecoverUpright: recoverUpright,
    onReset: resetRig,
    onCycleCamera: () => {
      if (isCockpitCamera) {
        isCockpitCamera = false;
        cameraPresetIdx = 0;
      } else if (cameraPresetIdx === CAMERA_PRESETS.length - 1) {
        isCockpitCamera = true;
        cockpitLookYaw = 0;
        cockpitLookPitch = 0;
      } else {
        cameraPresetIdx += 1;
      }
      userOrbitYaw = 0;
    },
    onToggleFullscreen: handleToggleFullscreen,
    onToggleScope: handleToggleScope,
    onHuntingInteract: () => {
      if (horseSystem?.isMounted()) {
        handleToggleHorseMount();
        return;
      }
      if (onFoot.state.active && horseSystem?.getNearbyHorseInfo()) {
        handleToggleHorseMount();
      }
    },
    onInteractKiosk: handleInteractKiosk,
    onOpenMultiplayer: handleOpenMultiplayer,
    onToggleVehicleDrawer: () => hud.toggleVehicleDrawer(),
    onCycleHeadlights: handleCycleHeadlights,
    onToggleBlinker: handleToggleBlinker,
    onTogglePanel: handleTogglePanel,
    isOnFoot: () => onFoot.state.active && !horseSystem?.isMounted(),
    canAdjustOwnTiresOnFoot: () =>
      onFoot.state.active &&
      !horseSystem?.isMounted() &&
      onFoot.state.canAdjustOwnTires &&
      !lastCanServiceBotOnFoot,
    isModalOpen: isAnyModalOpen,
  });
  inputControllerRef = inputController;

  const hud = new HudController({
    onAirDown: () => physics.adjustTirePressure(-5),
    onAirUp: () => physics.adjustTirePressure(5),
    onToggleDiffLock: () => physics.toggleDiffLock(),
    onPrimaryRescueAction: handlePrimaryRescueAction,
    onToggleOnFoot: handleToggleOnFoot,
    onToggleGarage: handleToggleGarage,
    onRecoverUpright: recoverUpright,
    onToggleFullscreen: handleToggleFullscreen,
    onInstallApp: handleInstallApp,
    onToggleScope: handleToggleScope,
    onOpenMultiplayer: handleOpenMultiplayer,
    onTogglePassengerRide: () => {
      handleTogglePassengerRide();
    },
    onToggleHorseMount: () => {
      handleToggleHorseMount();
    },
    onCycleHeadlights: handleCycleHeadlights,
    onToggleBlinker: handleToggleBlinker,
    onTogglePanel: handleTogglePanel,
    onSelectWeather: (preset) => {
      weatherSystem.setPreset(preset);
    },
    onCycleTornadoFrequency: () => {
      const cfg = weatherSystem.getTornadoConfig();
      if (!cfg.enabled) {
        weatherSystem.updateTornadoConfig({ enabled: true, intervalSeconds: 360 });
      } else if (cfg.intervalSeconds >= 300) {
        weatherSystem.updateTornadoConfig({ enabled: true, intervalSeconds: 120 });
      } else {
        weatherSystem.updateTornadoConfig({ enabled: false });
      }
    },
    onCycleTornadoIntensity: () => {
      const s = weatherSystem.getTornadoConfig().intensityScale;
      const next = s < 0.8 ? 1.0 : s < 1.2 ? 1.4 : 0.6;
      weatherSystem.updateTornadoConfig({ intensityScale: next });
    },
    onToggleTornadoAudio: () => {
      const cur = weatherSystem.getTornadoConfig().audioEnabled;
      weatherSystem.updateTornadoConfig({ audioEnabled: !cur });
    },
    onTriggerTornadoNow: () => {
      const fx = onFoot.state.active ? onFoot.state.x : physics.state.position.x;
      const fz = onFoot.state.active ? onFoot.state.z : physics.state.position.z;
      weatherSystem.triggerDustTornadoNow(fx, fz);
    },
    onSelectCharacter: (charId) => {
      saveCharacterId(charId, true);
      onFoot.setCharacterId(charId);
      multiplayer?.setLocalCharacterId(charId);
      hud.syncCharacter(charId);
    },
    onSelectGraphicsPreset: (preset) => {
      saveGraphicsPreset(preset);
      applyGraphicsQualityPreset(preset);
    },
    onToggleCockpitCamera: () => {
      isCockpitCamera = !isCockpitCamera;
      cockpitLookYaw = 0;
      cockpitLookPitch = 0;
      userOrbitYaw = 0;
    },
    onReset: resetRig,
  });
  hudRef = hud;
  hud.syncCharacter(initialCharacterId);

  // PWA install prompt support ("تثبيت كاشت")
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    hud.setInstallAvailable(true);
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    hud.setInstallAvailable(false);
  });

  // 4. Mount initial persisted vehicle GLB & sync core rig BEFORE hunting entities are spawned
  rig.setVehicle(initialSpec, {
    paintHex: getPaintSwatch(getVehiclePaintId(progress, initialSpec.id)).hex,
    interiorHex: getInteriorSwatch(getVehicleInteriorId(progress, initialSpec.id)).hex,
    rim: getRimSwatch(getVehicleRimId(progress, initialSpec.id)),
    plate: getVehiclePlateConfig(progress, initialSpec.id),
    ownedVehicleIds: progress.ownedVehicles,
    onLoadingChange: (loading) => hud.setModelLoading(loading),
  });
  rig.update(physics.state);

  // 5. Initialize ambient desert wildlife (rabbits/jerboas/pigeons + soaring falcons) & horses
  try {
    huntingSystem = new DesertHuntingSystem(scene, progress);
  } catch (err) {
    logSubsystemError('init-hunting', 'Failed to initialize ambient wildlife:', err);
    huntingSystem = null;
  }
  try {
    falconSystem = new DesertFalconSystem(scene);
  } catch (err) {
    logSubsystemError('init-falcons', 'Failed to initialize DesertFalconSystem:', err);
    falconSystem = null;
  }
  try {
    horseSystem = new DesertHorseSystem(scene);
  } catch (err) {
    logSubsystemError('init-horses', 'Failed to initialize DesertHorseSystem:', err);
    horseSystem = null;
  }
  try {
    multiplayer = new MultiplayerManager(scene, progress, rig, horseSystem, initialCharacterId);
    multiplayer.setLocalCharacterAssignedListener((assignedCharId) => {
      onFoot.setCharacterId(assignedCharId);
      hud.syncCharacter(assignedCharId);
    });
    multiplayer.setRemoteWeatherListener((remoteWeather) => {
      weatherSystem.applyRemoteSyncState(remoteWeather);
    });
    mpModal = new MultiplayerModalController(multiplayer);
  } catch (err) {
    logSubsystemError('init-multiplayer', 'Failed to initialize MultiplayerManager:', err);
    multiplayer = null;
    mpModal = null;
  }

  // Expose compact runtime debug/config helper for inspecting countdown or triggering dust_tornado
  (window as unknown as Record<string, unknown>).__kashtWeather = {
    getConfig: () => weatherSystem.getTornadoConfig(),
    updateConfig: (cfg: Parameters<typeof weatherSystem.updateTornadoConfig>[0]) =>
      weatherSystem.updateTornadoConfig(cfg),
    triggerTornadoNow: () => {
      const fx = onFoot.state.active ? onFoot.state.x : physics.state.position.x;
      const fz = onFoot.state.active ? onFoot.state.z : physics.state.position.z;
      weatherSystem.triggerDustTornadoNow(fx, fz);
    },
  };

  // Clean up weather vortex meshes, falcons, horse audio, RT-Lite probe, WebAudio & multiplayer on unmount
  const handlePageUnload = (): void => {
    falconSystem?.dispose();
    horseSystem?.dispose();
    rtPipeline.dispose();
    weatherSystem.dispose();
    multiplayer?.dispose();
  };
  window.addEventListener('beforeunload', handlePageUnload);

  // Resize & Fullscreen sync listener (tracks exact full-viewport canvas dimensions on desktop & mobile)
  const onResize = (): void => {
    canvas.style.width = '';
    canvas.style.height = '';
    const w = Math.max(
      1,
      Math.round(canvas.clientWidth || window.visualViewport?.width || window.innerWidth),
    );
    const h = Math.max(
      1,
      Math.round(canvas.clientHeight || window.visualViewport?.height || window.innerHeight),
    );
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const dprCap = rtPipeline.getProfile().pixelRatioCap;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
    renderer.setSize(w, h, false);
  };

  const applyGraphicsQualityPreset = (preset: GraphicsQualityPreset): void => {
    const profile = rtPipeline.setPreset(preset);
    environment.setQualityProfile(profile);
    rig.setGraphicsScale(profile.envIntensityScale, profile.aoOpacityScale);
    sandDust.setBudgetScale(profile.particleBudgetScale);
    weatherSystem.setQualityBudget(profile.particleBudgetScale);
    horseSystem?.setContactAoScale(profile.aoOpacityScale);
    falconSystem?.setContactAoScale(profile.aoOpacityScale);
    hud.syncGraphicsPreset(preset);
    onResize();
  };
  applyGraphicsQualityPreset(initialGraphicsPreset);
  const onFullscreenChange = (): void => {
    hud.setFullscreenState(isDocumentFullscreen());
    onResize();
    requestAnimationFrame(onResize);
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  window.visualViewport?.addEventListener('resize', onResize);
  if (typeof ResizeObserver === 'function') {
    const appEl = document.getElementById('app');
    if (appEl) {
      const ro = new ResizeObserver(() => onResize());
      ro.observe(appEl);
    }
  }
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);
  hud.setFullscreenState(isDocumentFullscreen());
  onResize();

  // Initial HUD sync before first frame
  try {
    hud.update(physics.state, physics.config);
  } catch (err) {
    logSubsystemError('init-hud', 'Initial HUD sync error:', err);
  }

  // Main render + fixed-timestep simulation loop
  let prevTime = performance.now();
  let elapsedSeconds = 0;
  let consecutiveRenderFailures = 0;
  let smoothCamBank = 0;
  let camShakeImpulse = 0;
  let smoothMotionIntensity = 0;
  let prevVehicleVelY = 0;
  let prevHorsePitch = 0;
  let lastMountedHorsePitch = 0;
  let weatherToastMessage: string | null = null;
  let weatherToastTimer = 0;
  let lastWindForceX = 0;
  let lastWindForceZ = 0;
  let lastWeatherBogBoost = 0;

  const tick = (now: number): void => {
    requestAnimationFrame(tick);

    const rawDt = (now - prevTime) / 1000;
    const frameDt = Number.isFinite(rawDt) ? clamp(rawDt, 0, 0.1) : 1 / 60;
    prevTime = now;
    elapsedSeconds += frameDt;

    if (webglContextLost) {
      return;
    }

    // 1. Update AI bots, on-foot walking, rescue/tow system & fixed-dt vehicle physics
    const focusX = onFoot.state.active ? onFoot.state.x : physics.state.position.x;
    const focusZ = onFoot.state.active ? onFoot.state.z : physics.state.position.z;

    let botObstacles: ReturnType<AiBotManager['getObstacles']> = [];
    try {
      aiBots.update(frameDt, elapsedSeconds, focusX, focusZ);
      botObstacles = aiBots.getObstacles();
      const remoteObstacles = multiplayer?.getRemoteVehicleObstacles() ?? [];
      const horseObstacles = horseSystem?.getHorseObstacles(true) ?? [];
      physics.setDynamicObstacles(
        remoteObstacles.length > 0 || horseObstacles.length > 0
          ? [...botObstacles, ...remoteObstacles, ...horseObstacles]
          : botObstacles,
      );
    } catch (err) {
      logSubsystemError('tick-aibots', 'AiBotManager.update failed:', err);
    }

    try {
      inputController.updateContinuous(frameDt);
    } catch (err) {
      logSubsystemError('tick-input', 'InputController.updateContinuous failed:', err);
    }

    const ridingPose = multiplayer?.getRidingVehiclePose() ?? null;
    const isHorseMountedNow = Boolean(horseSystem?.isMounted());
    const horseInput =
      isHorseMountedNow && !isAnyModalOpen()
        ? inputController.getHorseInput()
        : { moveZ: 0, steer: 0, sprint: false };

    if (doorAnim) {
      // Advance smooth enter/exit door animation sequence
      doorAnim.elapsed += frameDt;
      if (doorAnim.kind === 'entering') {
        if (doorAnim.elapsed < 0.36) {
          // Step smoothly toward the open driver door
          const t = clamp(doorAnim.elapsed / 0.36, 0, 1);
          const sx = doorAnim.startPos.x + (doorAnim.doorStandPos.x - doorAnim.startPos.x) * t;
          const sz = doorAnim.startPos.z + (doorAnim.doorStandPos.z - doorAnim.startPos.z) * t;
          const sy = sampleDriveableHeight(sx, sz);
          const faceYaw = Math.atan2(
            -(physics.state.position.x - sx),
            -(physics.state.position.z - sz),
          );
          onFoot.setDoorTransitionPose(sx, sy, sz, faceYaw, 0.82, frameDt);
        } else {
          if (!doorAnim.seatedApplied) {
            doorAnim.seatedApplied = true;
            onFoot.forceEnterVehicle();
            cameraYaw = physics.state.heading;
            userOrbitYaw = 0;
            rig.setAccessoryState({ doorFLOpen: false });
          }
          if (doorAnim.elapsed >= 0.72) {
            doorAnim = null;
          }
        }
      } else {
        // Exiting vehicle: open door -> step out beside door -> close door
        if (doorAnim.elapsed >= 0.3 && doorAnim.elapsed < 0.64) {
          const t = clamp((doorAnim.elapsed - 0.3) / 0.34, 0, 1);
          const sillX = doorAnim.startPos.x + (doorAnim.doorStandPos.x - doorAnim.startPos.x) * (0.45 + 0.55 * t);
          const sillZ = doorAnim.startPos.z + (doorAnim.doorStandPos.z - doorAnim.startPos.z) * (0.45 + 0.55 * t);
          const sillY = sampleDriveableHeight(sillX, sillZ);
          onFoot.setDoorTransitionPose(sillX, sillY, sillZ, doorAnim.doorHeading, 0.72, frameDt);
        } else if (doorAnim.elapsed >= 0.64 && !doorAnim.exitedApplied) {
          doorAnim.exitedApplied = true;
          const standY = sampleDriveableHeight(doorAnim.doorStandPos.x, doorAnim.doorStandPos.z);
          onFoot.placeOnGround(
            doorAnim.doorStandPos.x,
            standY,
            doorAnim.doorStandPos.z,
            doorAnim.doorHeading,
          );
          footYaw = doorAnim.doorHeading;
          footAimPitch = 0;
          lastFreeCursorX = null;
          lastFreeCursorY = null;
          onFoot.setAimYaw(footYaw);
          onFoot.setAimPitch(footAimPitch);
          rig.setAccessoryState({ doorFLOpen: false });
          doorAnim = null;
        }
      }
    } else if (ridingPose) {
      onFoot.setSeatedInRemoteVehicle(
        ridingPose.seatPos,
        ridingPose.vehicleQuat,
        ridingPose.vehicleYaw,
        ridingPose.seatScale,
      );
    } else if (!isHorseMountedNow && onFoot.state.active) {
      try {
        onFoot.setAimYaw(footYaw);
        onFoot.setAimPitch(footAimPitch);
        onFoot.update(
          frameDt,
          isAnyModalOpen() ? { moveX: 0, moveZ: 0 } : inputController.getOnFootInput(),
          camera,
          physics.state,
          botObstacles,
        );
      } catch (err) {
        logSubsystemError('tick-onfoot', 'PlayerOnFootController.update failed:', err);
      }
    }

    let towResult: ReturnType<TowSystem['update']> | null = null;
    try {
      towResult = towSystem.update(
        frameDt,
        physics.state,
        onFoot.state,
        inputController.isInteractHeld(),
      );
      lastCanServiceBotOnFoot = towResult.hud.canServiceOnFoot;
      physics.setExternalForce(towResult.forceX, towResult.forceZ);
    } catch (err) {
      logSubsystemError('tick-tow', 'TowSystem.update failed:', err);
      physics.setExternalForce(0, 0);
    }

    // Keep vehicle firmly parked with zero drift while player is outside on foot, animating door, or browsing Garage/Shop
    try {
      const vehicleInput =
        onFoot.state.active || Boolean(doorAnim) || isAnyModalOpen()
          ? { throttle: 0, reverse: 0, steer: 0, brake: true, digging: false }
          : inputController.getVehicleInput();
      physics.setWeatherEffects(
        lastWindForceX,
        lastWindForceZ,
        lastWeatherBogBoost,
        environment.getGroundWetness(),
      );
      physics.update(frameDt, vehicleInput);
    } catch (err) {
      logSubsystemError('tick-physics', 'VehiclePhysics.update failed:', err);
    }

    const state = physics.state;

    if (huntingSystem) {
      try {
        huntingSystem.update(frameDt, elapsedSeconds, state, onFoot.state);
      } catch (err) {
        logSubsystemError('tick-hunting', 'Ambient wildlife update failed:', err);
      }
    }

    if (isBinocularsActive && (!onFoot.state.active || Boolean(ridingPose) || isHorseMountedNow || isAnyModalOpen())) {
      isBinocularsActive = false;
    }

    const weatherAuthoritative = multiplayer?.isWeatherAuthoritative() ?? true;
    const weatherSnap = weatherSystem.update(
      frameDt,
      elapsedSeconds,
      focusX,
      state.position.y,
      focusZ,
      weatherAuthoritative,
      camera.position,
    );
    if (weatherAuthoritative) {
      multiplayer?.syncLocalWeatherIfHost(weatherSystem.exportSyncState());
    }
    // Feed directional dust_tornado crosswind force & peak-gust sand bogging drag boost into next physics tick
    const gustNewtons = weatherSnap.windStrength * 2650;
    lastWindForceX = weatherSnap.windDirX * gustNewtons;
    lastWindForceZ = weatherSnap.windDirZ * gustNewtons;
    lastWeatherBogBoost = weatherSnap.tornadoIntensity;

    if (weatherSnap.tornadoWarningToast) {
      weatherToastMessage = weatherSnap.tornadoWarningToast;
      weatherToastTimer = 4.6;
    } else if (weatherToastTimer > 0) {
      weatherToastTimer = Math.max(0, weatherToastTimer - frameDt);
      if (weatherToastTimer <= 0) {
        weatherToastMessage = null;
      }
    }
    hud.setWeatherToast(weatherToastMessage);

    let horseHud: HorseHudState | undefined;
    if (horseSystem) {
      try {
        const refHeadingNow = onFoot.state.active ? onFoot.state.heading : state.heading;
        horseHud = horseSystem.update(
          frameDt,
          horseInput,
          onFoot.state,
          focusX,
          focusZ,
          refHeadingNow,
          state.position,
          weatherSnap,
        );
        const saddlePose = horseSystem.getMountedSaddlePose();
        lastMountedHorsePitch = saddlePose?.pitch ?? 0;
        if (saddlePose) {
          onFoot.setMountedOnHorse(
            saddlePose.pos,
            saddlePose.quat,
            saddlePose.heading,
            horseInput.steer,
            saddlePose.pitch,
            saddlePose.speedRatio,
          );
          if (onFoot.getRiderHandWorldPositions(tmpRiderHandLeft, tmpRiderHandRight)) {
            horseSystem.updateMountedReins(tmpRiderHandLeft, tmpRiderHandRight, horseInput.steer);
          }
        }
      } catch (err) {
        logSubsystemError('tick-horses', 'DesertHorseSystem.update failed:', err);
      }
    }

    // 2. Update local vehicle rig BEFORE multiplayer so remote passengers riding in our car
    //    and our own local seated driver lock directly to this exact frame's world matrix
    try {
      rig.update(state, frameDt, elapsedSeconds);
    } catch (err) {
      logSubsystemError('tick-rig', 'OffroadRig.update failed:', err);
    }

    let multiplayerHud: MultiplayerHudState | undefined;
    let activeRidingPose = ridingPose;
    if (multiplayer) {
      try {
        multiplayerHud = multiplayer.update(
          frameDt,
          state,
          onFoot.state,
          isBinocularsActive,
        );
        lastMultiplayerHud = multiplayerHud;
        mpModal?.syncHud(multiplayerHud);
        // Re-read the freshly interpolated host driver transform on this exact frame so
        // the passenger position, seated cabin pose, and camera never lag 1 frame behind.
        activeRidingPose = multiplayer.getRidingVehiclePose();
        if (activeRidingPose) {
          onFoot.setSeatedInRemoteVehicle(
            activeRidingPose.seatPos,
            activeRidingPose.vehicleQuat,
            activeRidingPose.vehicleYaw,
            activeRidingPose.seatScale,
          );
        }
      } catch (err) {
        logSubsystemError('tick-multiplayer', 'MultiplayerManager.update failed:', err);
      }
    }

    // Keep local player visibly seated in seat 0 inside their own vehicle cabin when driving
    // (hiding the driver's own head/avatar cleanly while in first-person cockpit view so nothing blocks the windshield)
    const isSteppingOutOfDoor =
      doorAnim !== null && doorAnim.kind === 'exiting' && doorAnim.elapsed >= 0.3;
    const isDrivingCockpitNow =
      isCockpitCamera &&
      !activeRidingPose &&
      !horseSystem?.isMounted() &&
      !onFoot.state.active &&
      !isSteppingOutOfDoor;
    onFoot.setFirstPersonCockpit(isDrivingCockpitNow);
    rig.setCockpitView(isDrivingCockpitNow);

    if (!activeRidingPose && !horseSystem?.isMounted() && !onFoot.state.active && !isSteppingOutOfDoor) {
      try {
        onFoot.syncSeatedInLocalVehicle(rig, state.steerAngle);
      } catch (err) {
        logSubsystemError('tick-local-seat', 'PlayerOnFootController.syncSeatedInLocalVehicle failed:', err);
      }
    }

    try {
      tireTracks.update(state);
      sandDust.setScopedMode(isBinocularsActive);
      sandDust.update(frameDt, state, environment.getGroundWetness());
    } catch (err) {
      logSubsystemError('tick-effects', 'Effects update failed:', err);
    }
    if (falconSystem) {
      try {
        falconSystem.update(
          frameDt,
          elapsedSeconds,
          focusX,
          focusZ,
          weatherSnap,
          huntingSystem ?? undefined,
          state.position,
        );
      } catch (err) {
        logSubsystemError('tick-falcons', 'DesertFalconSystem.update failed:', err);
      }
    }
    try {
      const scopedNow = isBinocularsActive;
      weatherSystem.setScopedMode(scopedNow);
      environment.setScopedMode(scopedNow);
      environment.applyWeather(weatherSnap, scopedNow, renderer, frameDt);
      const wetNow = environment.getGroundWetness();
      rig.setRainWeatherState(wetNow, weatherSnap.rainIntensity, weatherSnap.nightFactor);
      rtPipeline.update(frameDt, state.position, rig.root, weatherSnap, wetNow, scopedNow);

      // Auto-enable headlights/tail lights during المغرب، العشا، الليل، الفجر, rain, or عجاج unless manually overridden
      if (!manualHeadlightsOverride) {
        const curHl = rig.getAccessoryState().headlights;
        if (weatherSnap.autoHeadlightsRecommended && curHl === 'off') {
          rig.setAccessoryState({ headlights: 'low' });
        } else if (!weatherSnap.autoHeadlightsRecommended && curHl === 'low') {
          rig.setAccessoryState({ headlights: 'off' });
        }
      }

      environment.stepSandSimulation(frameDt, state);
      const mountedHorseNow = horseSystem?.getMountedHorseState();
      if (mountedHorseNow && Math.abs(mountedHorseNow.speedMs) > 0.6) {
        environment.stampSandPoint(
          mountedHorseNow.x,
          mountedHorseNow.z,
          0.32,
          mountedHorseNow.gait === 'gallop' ? 0.68 : 0.42,
        );
      }
      environment.update(elapsedSeconds, focusX, focusZ);
    } catch (err) {
      logSubsystemError('tick-env', 'DesertEnvironment.update failed:', err);
    }

    // 3. Smooth damped chase/orbit camera with subtle banking, micro-shake & speed-streak feedback
    const mountedHorseState = horseSystem?.getMountedHorseState() ?? null;
    try {
      let targetBank = 0;
      let targetMotion = 0;
      let hoofStrideShake = 0;

      if (mountedHorseState) {
        if (!isDragging && Math.abs(mountedHorseState.speedMs) > 1.5) {
          userOrbitYaw *= Math.exp(-3.0 * frameDt);
        }
        const headingDelta = Math.atan2(
          Math.sin(mountedHorseState.heading - cameraYaw),
          Math.cos(mountedHorseState.heading - cameraYaw),
        );
        cameraYaw += headingDelta * (1 - Math.exp(-6.5 * frameDt));
        const effYaw = cameraYaw + userOrbitYaw;
        const fwdX = -Math.sin(effYaw);
        const fwdZ = -Math.cos(effYaw);
        const horseSpeedRatio = clamp(Math.abs(mountedHorseState.speedMs) / 13.0, 0, 1);
        const camDist = 5.15 + horseSpeedRatio * 0.82;
        const rawCamX = mountedHorseState.x - fwdX * camDist;
        const rawCamZ = mountedHorseState.z - fwdZ * camDist;
        const camTerrainY = sampleDriveableHeight(rawCamX, rawCamZ);
        const rawCamY = Math.max(mountedHorseState.y + 2.72, camTerrainY + 1.35);

        const wallClamped = clampCameraAgainstWorkshop(
          mountedHorseState.x,
          mountedHorseState.y + 1.75,
          mountedHorseState.z,
          rawCamX,
          rawCamY,
          rawCamZ,
        );
        const camLerp = 1 - Math.exp(-(wallClamped.obstructed ? 16.0 : 9.2) * frameDt);
        smoothCamPos.x += (wallClamped.x - smoothCamPos.x) * camLerp;
        smoothCamPos.y += (wallClamped.y - smoothCamPos.y) * camLerp;
        smoothCamPos.z += (wallClamped.z - smoothCamPos.z) * camLerp;

        const lookLerp = 1 - Math.exp(-11.5 * frameDt);
        smoothLookAt.x += (mountedHorseState.x + fwdX * 1.45 - smoothLookAt.x) * lookLerp;
        smoothLookAt.y += (mountedHorseState.y + 1.78 - smoothLookAt.y) * lookLerp;
        smoothLookAt.z += (mountedHorseState.z + fwdZ * 1.45 - smoothLookAt.z) * lookLerp;

        // Subtle banking into turns + hoofbeat/rearing micro-shake + speed FOV at gallop
        targetBank = clamp(-horseInput.steer * horseSpeedRatio * 0.028, -0.03, 0.03);
        const pitchRate = frameDt > 1e-4 ? Math.abs(lastMountedHorsePitch - prevHorsePitch) / frameDt : 0;
        if (pitchRate > 0.75) {
          camShakeImpulse = Math.max(camShakeImpulse, clamp((pitchRate - 0.75) * 0.25, 0, 0.45));
        }
        if (mountedHorseState.gait === 'gallop') {
          hoofStrideShake = 0.018 * horseSpeedRatio;
          targetMotion = clamp((horseSpeedRatio - 0.55) / 0.45, 0, 1) * 0.68;
        }
        if (mountedHorseState.panicLevel > 0.18) {
          hoofStrideShake += mountedHorseState.panicLevel * 0.028;
        }
        prevHorsePitch = lastMountedHorsePitch;

        const targetHorseFov = 54 + horseSpeedRatio * 8.5;
        camera.fov += (targetHorseFov - camera.fov) * (1 - Math.exp(-5.5 * frameDt));
      } else if (activeRidingPose) {
        // Smooth chase camera following the teammate's vehicle while riding as a passenger
        const headingDelta = Math.atan2(
          Math.sin(activeRidingPose.vehicleYaw - cameraYaw),
          Math.cos(activeRidingPose.vehicleYaw - cameraYaw),
        );
        cameraYaw += headingDelta * (1 - Math.exp(-6.2 * frameDt));
        const effYaw = cameraYaw + userOrbitYaw;
        const fwdX = -Math.sin(effYaw);
        const fwdZ = -Math.cos(effYaw);
        const rawCamX = activeRidingPose.vehiclePos.x - fwdX * 8.6;
        const rawCamZ = activeRidingPose.vehiclePos.z - fwdZ * 8.6;
        const camTerrainY = sampleDriveableHeight(rawCamX, rawCamZ);
        const rawCamY = Math.max(activeRidingPose.vehiclePos.y + 3.6, camTerrainY + 1.35);

        const camLerp = 1 - Math.exp(-8.8 * frameDt);
        smoothCamPos.x += (rawCamX - smoothCamPos.x) * camLerp;
        smoothCamPos.y += (rawCamY - smoothCamPos.y) * camLerp;
        smoothCamPos.z += (rawCamZ - smoothCamPos.z) * camLerp;

        const lookLerp = 1 - Math.exp(-10.5 * frameDt);
        smoothLookAt.x += (activeRidingPose.vehiclePos.x + fwdX * 1.5 - smoothLookAt.x) * lookLerp;
        smoothLookAt.y += (activeRidingPose.vehiclePos.y + 1.15 - smoothLookAt.y) * lookLerp;
        smoothLookAt.z += (activeRidingPose.vehiclePos.z + fwdZ * 1.5 - smoothLookAt.z) * lookLerp;
        camera.fov += (50 - camera.fov) * (1 - Math.exp(-6.0 * frameDt));
      } else if (onFoot.state.active) {
        const aimYaw = onFoot.state.heading;
        const sinY = Math.sin(aimYaw);
        const cosY = Math.cos(aimYaw);
        const fwdX = -sinY;
        const fwdZ = -cosY;
        const rightX = cosY;
        const rightZ = -sinY;

        if (isBinocularsActive) {
          // Clean eye-level observation camera looking forward through optical binoculars
          const eyeX = onFoot.state.x + fwdX * 0.24;
          const eyeY = onFoot.state.y + 1.56;
          const eyeZ = onFoot.state.z + fwdZ * 0.24;
          smoothCamPos.set(eyeX, eyeY, eyeZ);

          const cosP = Math.cos(footAimPitch);
          const sinP = Math.sin(footAimPitch);
          smoothLookAt.set(
            eyeX + fwdX * cosP * 28,
            eyeY + sinP * 28,
            eyeZ + fwdZ * cosP * 28,
          );
          camera.fov = getBinocularsFov();
          smoothCamBank = 0;
          camShakeImpulse = 0;
        } else {
          // Over-the-right-shoulder chase camera locked behind the player's current mouse yaw
          const rawCamX = onFoot.state.x - fwdX * 3.9 + rightX * 0.48;
          const rawCamZ = onFoot.state.z - fwdZ * 3.9 + rightZ * 0.48;
          const camTerrainY = sampleDriveableHeight(rawCamX, rawCamZ);
          const rawCamY = Math.max(onFoot.state.y + 2.05 - footAimPitch * 1.25, camTerrainY + 1.15);

          const footClamped = clampCameraAgainstWorkshop(
            onFoot.state.x,
            onFoot.state.y + 1.38,
            onFoot.state.z,
            rawCamX,
            rawCamY,
            rawCamZ,
          );

          const camLerp = 1 - Math.exp(-(footClamped.obstructed ? 18.0 : 14.0) * frameDt);
          smoothCamPos.x += (footClamped.x - smoothCamPos.x) * camLerp;
          smoothCamPos.y += (footClamped.y - smoothCamPos.y) * camLerp;
          smoothCamPos.z += (footClamped.z - smoothCamPos.z) * camLerp;

          const cosP = Math.cos(footAimPitch);
          const sinP = Math.sin(footAimPitch);
          const desiredLookX = onFoot.state.x + rightX * 0.34 + fwdX * cosP * 14;
          const desiredLookY = onFoot.state.y + 1.42 + sinP * 14;
          const desiredLookZ = onFoot.state.z + rightZ * 0.34 + fwdZ * cosP * 14;
          const lookLerp = 1 - Math.exp(-16.0 * frameDt);
          smoothLookAt.x += (desiredLookX - smoothLookAt.x) * lookLerp;
          smoothLookAt.y += (desiredLookY - smoothLookAt.y) * lookLerp;
          smoothLookAt.z += (desiredLookZ - smoothLookAt.z) * lookLerp;

          const targetFootFov = 58;
          camera.fov += (targetFootFov - camera.fov) * (1 - Math.exp(-9.0 * frameDt));
        }
      } else if (isDrivingCockpitNow) {
        // First-person driver cockpit view ("المنظور داخل السيارة") anchored dynamically inside cabin bounds
        if (!isDragging && Math.abs(state.forwardSpeed) > 1.2) {
          cockpitLookYaw *= Math.exp(-3.4 * frameDt);
          cockpitLookPitch *= Math.exp(-3.4 * frameDt);
        }
        const turnLookTarget = clamp(state.steerAngle * 0.42, -0.26, 0.26);
        smoothCockpitTurnLook += (turnLookTarget - smoothCockpitTurnLook) * (1 - Math.exp(-6.5 * frameDt));

        rig.getCockpitCameraTransform(
          tmpCockpitEye,
          tmpCockpitLookDir,
          tmpCockpitUp,
          state,
          cockpitLookYaw + smoothCockpitTurnLook,
          cockpitLookPitch - 0.05,
        );

        smoothCamPos.copy(tmpCockpitEye);
        smoothLookAt.copy(tmpCockpitEye).addScaledVector(tmpCockpitLookDir, 22);

        const speedNorm = clamp(state.speedKmh / 95, 0, 1);
        const landingDrop = state.velocity.y - prevVehicleVelY;
        if (prevVehicleVelY < -2.4 && landingDrop > 1.8) {
          camShakeImpulse = Math.max(camShakeImpulse, clamp(Math.abs(prevVehicleVelY) * 0.08, 0.1, 0.42));
        }
        prevVehicleVelY = state.velocity.y;
        if (state.collisionImpact > 0.05) {
          camShakeImpulse = Math.max(camShakeImpulse, clamp(state.collisionImpact * 0.65, 0, 0.65));
        }

        targetBank = 0;
        targetMotion = clamp((state.speedKmh - 46) / 56, 0, 1) * 0.55;
        const targetCockpitFov = 64 + speedNorm * 4.5;
        camera.fov += (targetCockpitFov - camera.fov) * (1 - Math.exp(-7.5 * frameDt));
      } else {
        const preset = CAMERA_PRESETS[cameraPresetIdx];
        const rigRadius = rig.getBoundingRadius();
        const camDistance = clamp(rigRadius * preset.distMult, preset.minDist, preset.maxDist);
        const camHeight = clamp(rigRadius * preset.heightMult, preset.minHeight, preset.maxHeight);

        if (!isDragging && state.speedKmh > 6) {
          userOrbitYaw *= Math.exp(-2.8 * frameDt);
        }

        const headingDelta = Math.atan2(
          Math.sin(state.heading - cameraYaw),
          Math.cos(state.heading - cameraYaw),
        );
        cameraYaw += headingDelta * (1 - Math.exp(-5.4 * frameDt));

        const effectiveYaw = cameraYaw + userOrbitYaw;
        const sinY = Math.sin(effectiveYaw);
        const cosY = Math.cos(effectiveYaw);
        const fwdX = -sinY;
        const fwdZ = -cosY;
        const rightX = cosY;
        const rightZ = -sinY;

        const rawCamX = state.position.x - fwdX * camDistance + rightX * preset.sideOffset;
        const rawCamZ = state.position.z - fwdZ * camDistance + rightZ * preset.sideOffset;
        const camTerrainY = sampleDriveableHeight(rawCamX, rawCamZ);
        const rawCamY = Math.max(state.position.y + camHeight, camTerrainY + 1.35);

        // Ray-vs-OBB pull-in against workshop walls, pillars & roof so orbiting inside the bay never clips
        const wallClamped = clampCameraAgainstWorkshop(
          state.position.x,
          state.position.y + 1.25,
          state.position.z,
          rawCamX,
          rawCamY,
          rawCamZ,
        );

        const camLerp = 1 - Math.exp(-(wallClamped.obstructed ? 16.5 : 7.8) * frameDt);
        smoothCamPos.x += (wallClamped.x - smoothCamPos.x) * camLerp;
        smoothCamPos.y += (wallClamped.y - smoothCamPos.y) * camLerp;
        smoothCamPos.z += (wallClamped.z - smoothCamPos.z) * camLerp;

        const desiredLookX = state.position.x + fwdX * preset.lookAhead;
        const desiredLookY = state.position.y + preset.lookHeight;
        const desiredLookZ = state.position.z + fwdZ * preset.lookAhead;
        const lookLerp = 1 - Math.exp(-10.5 * frameDt);
        smoothLookAt.x += (desiredLookX - smoothLookAt.x) * lookLerp;
        smoothLookAt.y += (desiredLookY - smoothLookAt.y) * lookLerp;
        smoothLookAt.z += (desiredLookZ - smoothLookAt.z) * lookLerp;

        // Subtle camera banking on hard desert turns + dune landing / rock-impact micro-shake
        const speedNorm = clamp(state.speedKmh / 95, 0, 1);
        targetBank = clamp(-state.steerAngle * speedNorm * 0.055, -0.036, 0.036);

        // Detect hard dune crest landing from sudden vertical deceleration (downward velY -> grounded)
        const landingDrop = state.velocity.y - prevVehicleVelY;
        if (prevVehicleVelY < -2.4 && landingDrop > 1.8) {
          camShakeImpulse = Math.max(camShakeImpulse, clamp(Math.abs(prevVehicleVelY) * 0.12, 0.14, 0.72));
        }
        prevVehicleVelY = state.velocity.y;
        if (state.collisionImpact > 0.05) {
          camShakeImpulse = Math.max(camShakeImpulse, clamp(state.collisionImpact, 0, 1));
        }

        // Subtle speed-based FOV widening + peripheral motion-streak feedback above 36 km/h
        targetMotion = clamp((state.speedKmh - 36) / 56, 0, 1);
        const targetFov = preset.baseFov + speedNorm * 7.5;
        camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-4.4 * frameDt));
      }

      // Guard against any non-finite camera coordinate or FOV so WebGL never blanks out
      if (!isFiniteVec3(smoothCamPos) || !isFiniteVec3(smoothLookAt) || !Number.isFinite(camera.fov)) {
        const safeX = Number.isFinite(state.position.x) ? state.position.x : 0;
        const safeY = Number.isFinite(state.position.y) ? state.position.y : 1.5;
        const safeZ = Number.isFinite(state.position.z) ? state.position.z : 0;
        smoothCamPos.set(safeX, safeY + 4.0, safeZ + 9.0);
        smoothLookAt.set(safeX, safeY + 1.1, safeZ - 1.5);
        camera.fov = CAMERA_PRESETS[0].baseFov;
        cameraYaw = Number.isFinite(state.heading) ? state.heading : 0;
        userOrbitYaw = 0;
        smoothCamBank = 0;
        camShakeImpulse = 0;
        logSubsystemError('camera-nan', 'Recovered from non-finite camera transform.', null);
      }

      // Smoothly damp banking roll, micro-shake impulse, and peripheral motion streaks (zero during binoculars/modals)
      const isScopedOrModal = isBinocularsActive || isAnyModalOpen();
      const bankAlpha = 1 - Math.exp(-6.5 * frameDt);
      smoothCamBank += ((isScopedOrModal ? 0 : targetBank) - smoothCamBank) * bankAlpha;
      camShakeImpulse *= Math.exp(-9.5 * frameDt);
      if (camShakeImpulse < 0.005) camShakeImpulse = 0;

      const motionAlpha = 1 - Math.exp(-5.0 * frameDt);
      smoothMotionIntensity += ((isScopedOrModal ? 0 : targetMotion) - smoothMotionIntensity) * motionAlpha;
      if (speedMotionEl) {
        speedMotionEl.style.setProperty(
          '--motion-intensity',
          smoothMotionIntensity > 0.01 ? smoothMotionIntensity.toFixed(3) : '0',
        );
      }

      camera.near = isDrivingCockpitNow ? 0.08 : 0.2;
      camera.fov = clamp(camera.fov, 12, 85);
      camera.updateProjectionMatrix();
      camera.position.copy(smoothCamPos);
      const stormWindShake = weatherSnap.windBuffet * (isDrivingCockpitNow ? 0.01 : 0.022);
      if (!isScopedOrModal && (camShakeImpulse > 0.01 || hoofStrideShake > 0.001 || stormWindShake > 0.002)) {
        const shakeAmp = Math.min(
          isDrivingCockpitNow ? 0.045 : 0.11,
          camShakeImpulse * (isDrivingCockpitNow ? 0.05 : 0.12) + hoofStrideShake + stormWindShake,
        );
        camera.position.x += Math.sin(elapsedSeconds * 54) * shakeAmp;
        camera.position.y += Math.cos(elapsedSeconds * 66) * shakeAmp * 0.72;
      }
      camera.up.copy(isDrivingCockpitNow ? tmpCockpitUp : tmpDefaultUp);
      camera.lookAt(smoothLookAt);
      if (!isScopedOrModal && !isDrivingCockpitNow && Math.abs(smoothCamBank) > 0.0004) {
        camera.rotateZ(smoothCamBank);
      }
    } catch (err) {
      logSubsystemError('tick-camera', 'Camera update failed:', err);
    }

    // 4. Compute workshop bay proximity, then render + update HUD
    workshopHintTimer = Math.max(0, workshopHintTimer - frameDt);
    const workshopDist = Math.hypot(focusX - WORKSHOP_ZONE.x, focusZ - WORKSHOP_ZONE.z);
    const inWorkshopBay = workshopDist <= WORKSHOP_ZONE.radius;

    if (!inWorkshopBay && garage.isOpen()) {
      garage.close();
    }
    const refHeading = onFoot.state.active ? onFoot.state.heading : state.heading;
    const angleToWorkshop = Math.atan2(-(WORKSHOP_ZONE.x - focusX), -(WORKSHOP_ZONE.z - focusZ));
    const workshopRelAngle = Math.atan2(
      Math.sin(angleToWorkshop - refHeading),
      Math.cos(angleToWorkshop - refHeading),
    );

    try {
      renderer.render(scene, camera);
      consecutiveRenderFailures = 0;
    } catch (err) {
      consecutiveRenderFailures += 1;
      logSubsystemError('tick-render', 'WebGL renderer.render failed:', err);
      if (consecutiveRenderFailures >= 5) {
        recoveryBanner.show(
          `توقف العرض ثلاثي الأبعاد بسبب خطأ في الرسوميات (${formatErrorSummary(err)}).`,
        );
      }
    }

    try {
      hud.syncVehicleAccessories(rig.getAccessoryState(), elapsedSeconds);
      hud.syncWeather(weatherSnap);
      const showCameraToggle =
        !onFoot.state.active && !horseSystem?.isMounted() && !activeRidingPose && !isAnyModalOpen();
      hud.syncCameraMode(isDrivingCockpitNow, showCameraToggle);
      hud.syncGarageOpen(garage.isOpen());
      hud.update(
        state,
        physics.config,
        towResult?.hud,
        {
          inWorkshopBay,
          distanceM: Math.round(workshopDist),
          relativeAngleRad: workshopRelAngle,
          showGoToWorkshopHint: workshopHintTimer > 0,
          canAdjustOwnTiresOnFoot:
            onFoot.state.active && onFoot.state.canAdjustOwnTires && !lastCanServiceBotOnFoot,
          onFootActive: onFoot.state.active,
        },
        {
          active: isBinocularsActive,
          zoom: binocularsZoom,
        },
        multiplayerHud,
        horseHud,
      );
    } catch (err) {
      logSubsystemError('tick-hud', 'HudController.update failed:', err);
    }
  };

  requestAnimationFrame(tick);
}

try {
  bootstrap();
} catch (err) {
  console.error('[desert-offroad] Fatal startup error during bootstrap():', err);
  const banner = createRecoveryBannerController();
  banner.show(`حدث خطأ أثناء تشغيل اللعبة (${formatErrorSummary(err)}). جرّب إعادة التحميل أو إعادة ضبط الحفظ.`);
}
