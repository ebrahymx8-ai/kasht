import {
  clamp,
  DESERT_ROCKS,
  isInsideWorkshopBay,
  sampleTerrain,
  WORKSHOP_WALL_OBSTACLES,
  WORLD_RADIUS,
  type DesertRock,
  type OrientedBoxObstacle,
  type TerrainSample,
  type Vec3,
} from './terrain.ts';

export interface RockObstacle {
  x: number;
  z: number;
  radius: number;
}

export type WheelTuple<T> = [T, T, T, T];

export const WHEEL_NAMES = ['FL', 'FR', 'RL', 'RR'] as const;

export interface VehicleInput {
  /** 0..1 forward throttle */
  throttle: number;
  /** 0..1 reverse / foot brake */
  reverse: number;
  /** -1 (right) to +1 (left) */
  steer: number;
  /** true when Space handbrake/brake is held */
  brake: boolean;
  /** true when both forward and reverse are held simultaneously (W+S / Up+Down) for manual sand-digging */
  digging?: boolean;
}

export interface WheelContact {
  x: number;
  y: number;
  z: number;
  normal: Vec3;
  grounded: boolean;
  softness: number;
}

export interface BogRockState {
  /** True when deeply bogged (bogging >= 0.62) and alternating R <-> D helps compact an escape ramp */
  active: boolean;
  /** Accumulated 0..1 rocking momentum / compacted sand-ramp breakout energy */
  rockMomentum: number;
  /** Number of clean reverse <-> forward gear reversals achieved inside the rocking window */
  reversals: number;
  /** Last engaged gear direction while deeply bogged (-1 = R, +1 = D, 0 = neutral) */
  lastDir: -1 | 0 | 1;
  /** Seconds spent continuously spinning in one gear without reversing (digs ruts & heats tires) */
  singleGearSpinSec: number;
  /** True while a freshly compacted breakout surge is actively propelling the rig out of the bog */
  surgeActive: boolean;
}

export interface VehicleState {
  position: Vec3;
  velocity: Vec3;
  /** Yaw in radians; 0 faces -Z, positive turns left (CCW top-down) */
  heading: number;
  /** Normalized vertical load per wheel [FL, FR, RL, RR] (0 = airborne, ~1 = nominal static load) */
  wheelLoads: WheelTuple<number>;
  /** Vertical suspension wheel offset relative to neutral ride height in meters [FL, FR, RL, RR] */
  suspensionOffsets: WheelTuple<number>;
  /** Tire air pressure in PSI (10 to 40, default 35) */
  tirePressure: number;
  /** Mechanical center/axle differential lock engaged */
  diffLock: boolean;
  /** Sand bogging severity (0 = free rolling, 1 = deeply bogged down) */
  bogging: number;
  /** Engine speed in revolutions per minute */
  rpm: number;
  /** Vehicle ground speed in km/h */
  speedKmh: number;

  // Extended kinematic & sand-simulation state for rendering and feedback
  pitch: number;
  roll: number;
  pitchVel: number;
  rollVel: number;
  yawRate: number;
  steerAngle: number;
  wheelSpins: WheelTuple<number>;
  wheelAngularVel: WheelTuple<number>;
  wheelSlip: WheelTuple<number>;
  /** True for each wheel receiving powered engine torque ([FL, FR, RL, RR]: RWD when diffLock=false, 4x4 when diffLock=true) */
  wheelDriven: WheelTuple<boolean>;
  /** Current absolute drive/throttle command effort (0..1) */
  throttleInput: number;
  wheelSinks: WheelTuple<number>;
  wheelContacts: WheelTuple<WheelContact>;
  /** 0..1 tire heat & sidewall flex buildup when driving fast at low PSI */
  tireHeat: number;
  /** True when low PSI + high speed triggers sidewall flex/overheat warning */
  sidewallWarning: boolean;
  /** Display gear label: 'R' | 'N' | '1' | '2' | '3' | '4' | '5' */
  gear: string;
  /** Signed forward speed along heading in m/s */
  forwardSpeed: number;
  /** True when braking or reversing (drives brake lights) */
  braking: boolean;
  /** True when manually spinning wheels in place (W+S / Up+Down) to dig into sand */
  digging: boolean;
  /** True when bogging >= 85% with open diff (diffLock off) — requires engaging diffLock (L) to break free */
  diffLockTrapped: boolean;
  /** True when bogging >= 85% with diffLock ON — requires sawing steering left/right ("لف يمين ويسار") or rocking R/D to break free */
  needsSteerSaw: boolean;
  /** Alternating reverse-forward ("رجوع وتقدم") rock-out momentum state when deeply bogged */
  bogRockState: BogRockState;
  /** True when vehicle has tipped/flipped past the high roll threshold (press R to recover) */
  flipped: boolean;
  /** Decaying 0..1 collision bump intensity for feedback */
  collisionImpact: number;
}

export interface VehicleConfig {
  mass: number;
  gravity: number;
  /** Half track width (m) */
  halfTrack: number;
  /** Front axle distance from CoG (m) */
  frontAxleZ: number;
  /** Rear axle distance from CoG (m) */
  rearAxleZ: number;
  wheelRadius: number;
  /** Rest length from chassis hub mount to wheel center (m) */
  restSuspensionLength: number;
  /** Max upward/downward travel from rest (m) */
  maxSuspensionTravel: number;
  /** Spring rate per wheel (N/m) */
  springStiffness: number;
  /** Damper rate per wheel (N*s/m) */
  damperStrength: number;
  /** Anti-roll bar stiffness per axle (N/m) */
  antiRollStiffness: number;
  /** Low CoG height above axle line for planted desert-runner feel (m) */
  cogHeight: number;
  maxSteerAngle: number;
  minTirePressure: number;
  maxTirePressure: number;
  defaultTirePressure: number;
  /** Peak forward drive force (N) */
  maxDriveForce: number;
  /** Peak reverse drive force (N) */
  maxReverseForce: number;
  /** Peak brake force (N) */
  maxBrakeForce: number;
  /** Fixed simulation timestep (seconds) */
  fixedDt: number;
  /** Whether mechanical diff-lock is unlocked/equipped on this vehicle (default true) */
  diffLockAllowed: boolean;
  /** Sand tire upgrade grip/flotation bonus (0..0.25) */
  sandTireBonus: number;
}

export const DEFAULT_VEHICLE_CONFIG: VehicleConfig = {
  mass: 2150,
  gravity: 9.81,
  halfTrack: 0.98,
  frontAxleZ: -1.48, // Local -Z is front
  rearAxleZ: 1.48,   // Local +Z is rear
  wheelRadius: 0.48,
  restSuspensionLength: 0.78,
  maxSuspensionTravel: 0.22,
  springStiffness: 29500,
  damperStrength: 5600,
  antiRollStiffness: 15500,
  cogHeight: 0.26, // Very low CoG tuned for heavy planted desert 4x4 stability
  maxSteerAngle: 0.54, // ~31 deg
  minTirePressure: 10,
  maxTirePressure: 40,
  defaultTirePressure: 35,
  maxDriveForce: 19800,
  maxReverseForce: 11800,
  maxBrakeForce: 24000,
  fixedDt: 1 / 120,
  diffLockAllowed: true,
  sandTireBonus: 0,
};

/** Local (x, z) hub attachment coordinates for [FL, FR, RL, RR] */
export function getWheelLocalPositions(cfg: VehicleConfig): WheelTuple<{ x: number; z: number }> {
  return [
    { x: -cfg.halfTrack, z: cfg.frontAxleZ }, // FL
    { x: cfg.halfTrack, z: cfg.frontAxleZ },  // FR
    { x: -cfg.halfTrack, z: cfg.rearAxleZ },  // RL
    { x: cfg.halfTrack, z: cfg.rearAxleZ },   // RR
  ];
}

export type TerrainSampler = (x: number, z: number) => TerrainSample;

export function createInitialVehicleState(
  spawnX = 0,
  spawnZ = 0,
  heading = 0,
  cfg: VehicleConfig = DEFAULT_VEHICLE_CONFIG,
  sampler: TerrainSampler = sampleTerrain,
): VehicleState {
  const ground = sampler(spawnX, spawnZ);
  // Compute static equilibrium compression: mg / (4 * k)
  const staticCompression = (cfg.mass * cfg.gravity) / (4 * cfg.springStiffness);
  const rideHeight = cfg.wheelRadius + cfg.restSuspensionLength - staticCompression;

  const makeContact = (): WheelContact => ({
    x: spawnX,
    y: ground.height,
    z: spawnZ,
    normal: { ...ground.normal },
    grounded: true,
    softness: ground.softness,
  });

  return {
    position: { x: spawnX, y: ground.height + rideHeight, z: spawnZ },
    velocity: { x: 0, y: 0, z: 0 },
    heading,
    wheelLoads: [1, 1, 1, 1],
    suspensionOffsets: [0, 0, 0, 0],
    tirePressure: cfg.defaultTirePressure,
    diffLock: false,
    bogging: 0,
    rpm: 850,
    speedKmh: 0,

    pitch: 0,
    roll: 0,
    pitchVel: 0,
    rollVel: 0,
    yawRate: 0,
    steerAngle: 0,
    wheelSpins: [0, 0, 0, 0],
    wheelAngularVel: [0, 0, 0, 0],
    wheelSlip: [0, 0, 0, 0],
    wheelDriven: [false, false, true, true],
    throttleInput: 0,
    wheelSinks: [0.02, 0.02, 0.02, 0.02],
    wheelContacts: [makeContact(), makeContact(), makeContact(), makeContact()],
    tireHeat: 0,
    sidewallWarning: false,
    gear: 'N',
    forwardSpeed: 0,
    braking: false,
    digging: false,
    diffLockTrapped: false,
    needsSteerSaw: false,
    bogRockState: {
      active: false,
      rockMomentum: 0,
      reversals: 0,
      lastDir: 0,
      singleGearSpinSec: 0,
      surgeActive: false,
    },
    flipped: false,
    collisionImpact: 0,
  };
}

export class VehiclePhysics {
  public readonly config: VehicleConfig;
  public state: VehicleState;
  private readonly sampler: TerrainSampler;
  private readonly obstacles: readonly RockObstacle[];
  private readonly boxObstacles: readonly OrientedBoxObstacle[];
  private dynamicObstacles: readonly RockObstacle[] = [];
  private externalForceX = 0;
  private externalForceZ = 0;
  private weatherWindX = 0;
  private weatherWindZ = 0;
  private weatherBoggingDragBoost = 0;
  private weatherWetness = 0;
  private accumulator = 0;
  private prevCompressions: WheelTuple<number> = [0, 0, 0, 0];
  private prevForwardSpeed = 0;
  private prevLateralSpeed = 0;
  private extremeRollExposure = 0;
  /** Extra sinkage accumulated from manual W+S digging or stubborn single-gear wheelspin (0..0.11m) */
  private manualDigDepth = 0;
  /** Tracks left/right steering alternation ("sawing") for deep-sand breakout */
  private lastSteerSign = 0;
  private steerSawEnergy = 0;
  /** Timers for alternating reverse <-> forward ("رجوع وتقدم") rock-out window */
  private rockWindowTimer = 0;
  private rockDirHoldSec = 0;
  private rockSurgeTimer = 0;

  constructor(
    config: Partial<VehicleConfig> = {},
    sampler: TerrainSampler = sampleTerrain,
    spawn: { x?: number; z?: number; heading?: number } = {},
    obstacles: readonly RockObstacle[] = DESERT_ROCKS as readonly DesertRock[],
    boxObstacles: readonly OrientedBoxObstacle[] = WORKSHOP_WALL_OBSTACLES,
  ) {
    this.config = { ...DEFAULT_VEHICLE_CONFIG, ...config };
    this.sampler = sampler;
    this.obstacles = obstacles;
    this.boxObstacles = boxObstacles;
    this.state = createInitialVehicleState(
      spawn.x ?? 0,
      spawn.z ?? 0,
      spawn.heading ?? 0,
      this.config,
      this.sampler,
    );
    const staticComp =
      (this.config.mass * this.config.gravity) / (4 * this.config.springStiffness);
    this.prevCompressions = [staticComp, staticComp, staticComp, staticComp];
  }

  public reset(x = 0, z = 0, heading = 0): void {
    const preservedPsi = this.state.tirePressure;
    const preservedDiffLock = this.state.diffLock;
    this.state = createInitialVehicleState(x, z, heading, this.config, this.sampler);
    this.state.tirePressure = preservedPsi;
    this.state.diffLock = preservedDiffLock;
    this.accumulator = 0;
    const staticComp =
      (this.config.mass * this.config.gravity) / (4 * this.config.springStiffness);
    this.prevCompressions = [staticComp, staticComp, staticComp, staticComp];
    this.prevForwardSpeed = 0;
    this.prevLateralSpeed = 0;
    this.extremeRollExposure = 0;
    this.manualDigDepth = 0;
    this.lastSteerSign = 0;
    this.steerSawEnergy = 0;
    this.rockWindowTimer = 0;
    this.rockDirHoldSec = 0;
    this.rockSurgeTimer = 0;
    this.externalForceX = 0;
    this.externalForceZ = 0;
    this.weatherWindX = 0;
    this.weatherWindZ = 0;
    this.weatherBoggingDragBoost = 0;
    this.weatherWetness = 0;
  }

  /**
   * Injects world-space horizontal towing tension force (in Newtons) for the current frame.
   */
  public setExternalForce(fx: number, fz: number): void {
    this.externalForceX = fx;
    this.externalForceZ = fz;
  }

  /**
   * Injects directional dust-tornado crosswind force (world-space Newtons baseline),
   * peak-gust sand bogging drag boost (0..1.4), and rain ground wetness (0..1 for slick mud-rut drag).
   */
  public setWeatherEffects(
    windForceX: number,
    windForceZ: number,
    boggingDragBoost: number,
    groundWetness = 0,
  ): void {
    this.weatherWindX = Number.isFinite(windForceX) ? windForceX : 0;
    this.weatherWindZ = Number.isFinite(windForceZ) ? windForceZ : 0;
    this.weatherBoggingDragBoost = Number.isFinite(boggingDragBoost)
      ? clamp(boggingDragBoost, 0, 1.5)
      : 0;
    this.weatherWetness = Number.isFinite(groundWetness) ? clamp(groundWetness, 0, 1) : 0;
  }

  /**
   * Supplies dynamic circle collision bounds (e.g. autonomous AI bots) alongside static desert rocks.
   */
  public setDynamicObstacles(obstacles: readonly RockObstacle[]): void {
    this.dynamicObstacles = obstacles;
  }

  /**
   * Rights a flipped vehicle cleanly in place on the sand while preserving heading, PSI, and diffLock.
   */
  public recoverUpright(): void {
    this.reset(this.state.position.x, this.state.position.z, this.state.heading);
  }

  public adjustTirePressure(deltaPsi: number): number {
    this.state.tirePressure = clamp(
      Math.round((this.state.tirePressure + deltaPsi) * 10) / 10,
      this.config.minTirePressure,
      this.config.maxTirePressure,
    );
    return this.state.tirePressure;
  }

  public setTirePressure(psi: number): number {
    this.state.tirePressure = clamp(
      psi,
      this.config.minTirePressure,
      this.config.maxTirePressure,
    );
    return this.state.tirePressure;
  }

  public toggleDiffLock(): boolean {
    if (!this.config.diffLockAllowed) {
      this.state.diffLock = false;
      return false;
    }
    this.state.diffLock = !this.state.diffLock;
    return this.state.diffLock;
  }

  public setDiffLock(enabled: boolean): boolean {
    if (!this.config.diffLockAllowed) {
      this.state.diffLock = false;
      return false;
    }
    this.state.diffLock = enabled;
    return this.state.diffLock;
  }

  /**
   * Dynamically updates vehicle config when switching vehicles or installing upgrades in the Garage.
   */
  public applyConfigOverrides(overrides: Partial<VehicleConfig>): void {
    Object.assign(this.config, DEFAULT_VEHICLE_CONFIG, overrides);
    if (!this.config.diffLockAllowed) {
      this.state.diffLock = false;
    }
  }

  /**
   * Decoupled fixed-timestep physics accumulator.
   * Safe against variable frame rates and tab-switch spikes (clamps frameDt <= 0.1s).
   */
  public update(frameDt: number, input: VehicleInput): number {
    const clampedFrameDt = clamp(frameDt, 0, 0.1);
    this.accumulator += clampedFrameDt;
    const fixedDt = this.config.fixedDt;
    let substeps = 0;
    const maxSubsteps = 12;

    while (this.accumulator >= fixedDt && substeps < maxSubsteps) {
      this.step(fixedDt, input);
      this.accumulator -= fixedDt;
      substeps++;
    }

    return substeps;
  }

  /**
   * Executes a single deterministic fixed-dt physics step.
   */
  public step(dt: number, input: VehicleInput): void {
    const cfg = this.config;
    const s = this.state;

    // 1. Basis vectors from heading (yaw=0 -> forward is -Z, right is +X)
    const sinH = Math.sin(s.heading);
    const cosH = Math.cos(s.heading);
    const fwdX = -sinH;
    const fwdZ = -cosH;
    const rightX = cosH;
    const rightZ = -sinH;

    // Decompose horizontal velocity into vehicle forward & right components
    const vFwd = s.velocity.x * fwdX + s.velocity.z * fwdZ;
    const vLat = s.velocity.x * rightX + s.velocity.z * rightZ;
    const horizSpeed = Math.hypot(vFwd, vLat);

    // 2. Tighter steering-under-load response (heavier in deep sand, bogging, and locked 4x4)
    const prevSteerAngle = s.steerAngle;
    const speedSteerScale = 1 / (1 + horizSpeed * 0.036);
    const loadSteerDamp = 1 - clamp(s.bogging * 0.24, 0, 0.24);
    const targetSteer = input.steer * cfg.maxSteerAngle * speedSteerScale * loadSteerDamp;
    // Diff-lock and soft sand load add realistic steering weight/resistance
    const steerRate = (s.diffLock ? 4.2 : 6.1) * (1 - s.bogging * 0.22);
    s.steerAngle += (targetSteer - s.steerAngle) * Math.min(1, steerRate * dt);
    if (Math.abs(input.steer) < 0.01 && Math.abs(s.steerAngle) < 0.002) {
      s.steerAngle = 0;
    }

    // Track left/right steering alternation ("sawing" the wheel across deadzone) while applying throttle/reverse
    const activeDrivePedal = !s.flipped && (input.throttle > 0.1 || input.reverse > 0.1);
    if (Math.abs(input.steer) > 0.35) {
      const steerSign = Math.sign(input.steer);
      if (this.lastSteerSign !== 0 && steerSign !== this.lastSteerSign && activeDrivePedal) {
        // Meaningful bite bonus each time the driver alternates left <-> right
        this.steerSawEnergy = clamp(this.steerSawEnergy + 0.44, 0, 1);
      }
      this.lastSteerSign = steerSign;
    }
    const steerSweepRate = Math.abs(s.steerAngle - prevSteerAngle) / dt;
    if (activeDrivePedal && steerSweepRate > 0.35 && this.steerSawEnergy > 0.05) {
      this.steerSawEnergy = clamp(this.steerSawEnergy + steerSweepRate * 0.06 * dt, 0, 1);
    }
    this.steerSawEnergy = Math.max(0, this.steerSawEnergy - 0.36 * dt);

    // 3. Tire pressure aerodynamics/sand mechanics (10..40 PSI)
    // psiNorm = 0 at 10 PSI (aired down for sand), 1 at 40 PSI (firm street pressure)
    const psiNorm = clamp(
      (s.tirePressure - cfg.minTirePressure) / (cfg.maxTirePressure - cfg.minTirePressure),
      0,
      1,
    );
    // Explicit high-PSI sand penalty above 24 PSI (high pressure slices into soft dunes)
    const overPsi = clamp((s.tirePressure - 24) / 16, 0, 1);
    // Contact patch flotation factor: strong when aired down, poor above 24 PSI (boosted by sand tire upgrades)
    const flotation = clamp(
      1.0 - 0.68 * psiNorm - 0.14 * overPsi + cfg.sandTireBonus * 0.65,
      0.16,
      1.12,
    );

    // Decay collision impact feedback smoothly
    s.collisionImpact = Math.max(0, s.collisionImpact - 2.6 * dt);

    // Low-PSI high-speed sidewall flex & tire overheating risk + 4x4 heavy-load heat trade-off
    const speedKmhCurrent = horizSpeed * 3.6;
    const lowPsiFactor = clamp((22 - s.tirePressure) / 12, 0, 1); // Active below 22 PSI
    const highSpeedFactor = clamp((speedKmhCurrent - 40) / 36, 0, 1);
    const lockedLoadHeat =
      s.diffLock && s.bogging > 0.35 && activeDrivePedal ? 0.055 * s.bogging : 0;
    const heatRate = lowPsiFactor * highSpeedFactor * 0.48 + lockedLoadHeat;
    const coolRate = 0.13 + (1 - highSpeedFactor) * 0.11;
    s.tireHeat = clamp(s.tireHeat + (heatRate - coolRate) * dt, 0, 1);
    s.sidewallWarning = lowPsiFactor > 0.25 && (speedKmhCurrent > 48 || s.tireHeat > 0.32);

    // Inside enclosed workshop bay: zero sand bogging, zero sinkage, solid concrete traction regardless of PSI
    const inWorkshopBay = isInsideWorkshopBay(s.position.x, s.position.z);

    // Detect manual sand-digging (both forward & reverse held simultaneously: W+S / Up+Down; disabled in workshop)
    const isDiggingInput = Boolean(
      input.digging || (input.throttle > 0.5 && input.reverse > 0.5),
    );
    const diggingActive = !inWorkshopBay && isDiggingInput && !s.flipped && Math.abs(vFwd) < 4.5;
    s.digging = diggingActive;

    // Separate manual/wheelspin digging depth from passive driving bogging, with a strict hard chassis floor cap
    const MAX_PASSIVE_SINK = 0.2; // Deeper soft-dune sinkage while keeping chassis rockers above sand
    const MAX_MANUAL_DIG_EXTRA = 0.11; // W+S digging / stubborn single-gear spin adds up to +0.11m
    const MAX_TOTAL_SINK = 0.28;

    if (inWorkshopBay) {
      this.manualDigDepth = 0;
    } else if (diggingActive) {
      this.manualDigDepth = clamp(
        this.manualDigDepth + (0.055 + 0.035 * psiNorm) * dt,
        0,
        MAX_MANUAL_DIG_EXTRA,
      );
    } else {
      // Clear recovery path: reversing, steering out, rolling, airing down, or diffLock climbs out of dug ruts
      const recoverRate =
        0.04 +
        (input.reverse > 0.1 ? 0.09 : 0) +
        (Math.abs(input.steer) > 0.25 && (input.throttle > 0.1 || input.reverse > 0.1) ? 0.055 : 0) +
        (horizSpeed > 1.5 ? 0.14 : 0) +
        flotation * 0.045 +
        (s.diffLock ? 0.04 : 0);
      this.manualDigDepth = Math.max(0, this.manualDigDepth - recoverRate * dt);
    }

    // 4. Four-wheel suspension raycast & spring-damper forces
    const wheelLocal = getWheelLocalPositions(cfg);
    const nominalWheelLoad = (cfg.mass * cfg.gravity) / 4;
    const staticCompression = nominalWheelLoad / cfg.springStiffness;
    const maxCompression = staticCompression + cfg.maxSuspensionTravel;

    const wheelForces: WheelTuple<number> = [0, 0, 0, 0];
    const compressions: WheelTuple<number> = [0, 0, 0, 0];
    let groundedCount = 0;
    let avgSoftness = 0;
    let avgSink = 0;
    let avgWheelGroundY = 0;
    let avgNormalX = 0;
    let avgNormalY = 0;
    let avgNormalZ = 0;

    // Slight body pitch & roll offsets for wheel mount heights
    const sinPitch = Math.sin(s.pitch);
    const sinRoll = Math.sin(s.roll);

    for (let i = 0; i < 4; i++) {
      const local = wheelLocal[i];
      // World XZ of this wheel hub mount
      const wx = s.position.x + rightX * local.x - fwdX * local.z;
      const wz = s.position.z + rightZ * local.x - fwdZ * local.z;

      // Chassis mount height accounting for pitch (nose is -Z, positive pitch raises -Z) and roll (positive roll raises +X)
      const mountY = s.position.y - local.z * sinPitch + local.x * sinRoll;

      const sample = this.sampler(wx, wz);
      avgWheelGroundY += sample.height * 0.25;

      // Estimate wheel load before sink to compute realistic sand sink depth
      const rawCompEstimate = clamp(
        cfg.restSuspensionLength - (mountY - sample.height - cfg.wheelRadius),
        0,
        maxCompression,
      );
      const loadFactor = clamp(rawCompEstimate / Math.max(staticCompression, 0.05), 0.2, 2.2);

      // Solid surfaces (workshop concrete bay/slab/ramp where softness <= 0.05) produce ZERO sinkage
      const isSolidSurface = inWorkshopBay || sample.softness <= 0.05;
      let targetSink = 0;
      if (!isSolidSurface) {
        // Harsher sand sinkage on soft dunes & wet mud bowls (aired-down low PSI maintains strong flotation advantage)
        const wetSinkMult = 1 + this.weatherWetness * 0.22;
        const psiSinkScale = (0.015 + 0.095 * Math.pow(psiNorm, 1.38) + 0.062 * overPsi) * wetSinkMult;
        const passiveBogSink = s.bogging * (0.056 + 0.042 * psiNorm);
        const passiveSink = clamp(
          psiSinkScale * sample.softness * (0.68 + 0.32 * loadFactor) + passiveBogSink,
          0,
          MAX_PASSIVE_SINK,
        );
        targetSink = clamp(
          (passiveSink + this.manualDigDepth * (0.55 + 0.45 * sample.softness)) *
            (rawCompEstimate > 0.001 ? 1 : 0),
          0,
          MAX_TOTAL_SINK,
        );
      }

      // Smooth sink transition (snaps rapidly to 0 on solid concrete so tires rest flush on the workshop slab)
      const sinkRate = isSolidSurface ? 22.0 : 8.5;
      s.wheelSinks[i] = clamp(
        s.wheelSinks[i] + (targetSink - s.wheelSinks[i]) * Math.min(1, sinkRate * dt),
        0,
        MAX_TOTAL_SINK,
      );
      if (isSolidSurface && s.wheelSinks[i] < 0.002) {
        s.wheelSinks[i] = 0;
      }
      const effectiveGroundY = sample.height - s.wheelSinks[i];

      const hubToGround = mountY - effectiveGroundY;
      const wheelCenterDist = hubToGround - cfg.wheelRadius;

      if (wheelCenterDist < cfg.restSuspensionLength) {
        groundedCount++;
        const compression = clamp(
          cfg.restSuspensionLength - wheelCenterDist,
          0,
          maxCompression * 1.15,
        );
        // Offset relative to static resting ride (positive = compressed up into fender, negative = droop)
        const travelFromRest = clamp(
          compression - staticCompression,
          -staticCompression,
          cfg.maxSuspensionTravel,
        );
        compressions[i] = compression;

        const compVel = (compression - this.prevCompressions[i]) / dt;
        const springF = Math.max(0, compression * cfg.springStiffness);
        // Asymmetric heavy 4x4 shock valving: strong rebound damping (compVel < 0) prevents spring-launch & floating
        const effectiveDamper = compVel < 0 ? cfg.damperStrength * 2.15 : cfg.damperStrength * 1.25;
        const damperF = compVel * effectiveDamper;
        // Progressive bump-stop stiffness near full compression
        let bumpStopF = 0;
        if (travelFromRest > cfg.maxSuspensionTravel * 0.72) {
          const over = travelFromRest - cfg.maxSuspensionTravel * 0.72;
          bumpStopF = over * cfg.springStiffness * 3.2;
        }

        const totalWheelF = Math.max(0, springF + damperF + bumpStopF);
        wheelForces[i] = totalWheelF;
        s.wheelLoads[i] = clamp(totalWheelF / nominalWheelLoad, 0, 2.5);
        s.suspensionOffsets[i] = travelFromRest;

        s.wheelContacts[i] = {
          x: wx,
          y: effectiveGroundY,
          z: wz,
          normal: sample.normal,
          grounded: true,
          softness: sample.softness,
        };

        avgSoftness += sample.softness;
        avgSink += s.wheelSinks[i];
        avgNormalX += sample.normal.x;
        avgNormalY += sample.normal.y;
        avgNormalZ += sample.normal.z;
      } else {
        // Airborne wheel droops to full extension
        compressions[i] = 0;
        wheelForces[i] = 0;
        s.wheelLoads[i] = 0;
        s.suspensionOffsets[i] = -staticCompression;
        s.wheelContacts[i] = {
          x: wx,
          y: sample.height,
          z: wz,
          normal: sample.normal,
          grounded: false,
          softness: sample.softness,
        };
      }
      this.prevCompressions[i] = compressions[i];
    }

    // Apply anti-roll bars on front (0-1) and rear (2-3) axles
    const frontRollDiff = compressions[0] - compressions[1];
    const rearRollDiff = compressions[2] - compressions[3];
    const frontArb = frontRollDiff * cfg.antiRollStiffness;
    const rearArb = rearRollDiff * cfg.antiRollStiffness;
    if (s.wheelContacts[0].grounded && s.wheelContacts[1].grounded) {
      wheelForces[0] = Math.max(0, wheelForces[0] + frontArb);
      wheelForces[1] = Math.max(0, wheelForces[1] - frontArb);
    }
    if (s.wheelContacts[2].grounded && s.wheelContacts[3].grounded) {
      wheelForces[2] = Math.max(0, wheelForces[2] + rearArb);
      wheelForces[3] = Math.max(0, wheelForces[3] - rearArb);
    }

    if (groundedCount > 0) {
      avgSoftness /= groundedCount;
      avgSink /= groundedCount;
      const nLen = Math.hypot(avgNormalX, avgNormalY, avgNormalZ) || 1;
      avgNormalX /= nLen;
      avgNormalY /= nLen;
      avgNormalZ /= nLen;
    } else {
      avgSoftness = 0.5;
      avgSink = 0;
      avgNormalX = 0;
      avgNormalY = 1;
      avgNormalZ = 0;
    }

    // Slope along vehicle forward & lateral axes (needed for controlled slope-settling & sand drag)
    const uphillSlope = -(avgNormalX * fwdX + avgNormalZ * fwdZ);
    const lateralSlope = -(avgNormalX * rightX + avgNormalZ * rightZ);

    // 5. Heavy Grounded Vertical Dynamics (prevents floating/flying over dune crests)
    const totalUpForce = wheelForces[0] + wheelForces[1] + wheelForces[2] + wheelForces[3];
    // Extra downward gravity & crest-hugging downforce when wheels unload or start lifting off dunes,
    // while keeping static 4-wheel rest equilibrium at exact 1.0g
    const airborneGravityMult =
      groundedCount === 0 ? 2.1 : groundedCount < 4 ? 1.65 : 1.0;
    const speedDownforceAccel =
      horizSpeed > 3.0 ? clamp((horizSpeed - 3.0) * 0.24, 0, 4.8) : 0;
    const ay =
      totalUpForce / cfg.mass -
      cfg.gravity * airborneGravityMult -
      (groundedCount < 4 || s.velocity.y > 0.15 ? speedDownforceAccel : 0);

    s.velocity.y += ay * dt;
    // Heavy vertical damping on upward velocity so crests and compressions never launch the SUV airborne
    if (s.velocity.y > 0) {
      s.velocity.y *= Math.exp((groundedCount >= 2 ? -5.8 : -3.2) * dt);
      const maxUpVel = groundedCount >= 3 ? 0.85 : 1.55;
      if (s.velocity.y > maxUpVel) s.velocity.y = maxUpVel;
    } else {
      s.velocity.y *= Math.exp(-1.1 * dt);
    }
    s.position.y += s.velocity.y * dt;

    // Hard Ground Contact Floor & Ceiling:
    // Sample terrain at center, nose, tail, and wheels so chassis body NEVER dives/submerges under dunes even at 100% bogging!
    const centerGround = this.sampler(s.position.x, s.position.z);
    const noseGround = this.sampler(s.position.x + fwdX * 1.55, s.position.z + fwdZ * 1.55);
    const tailGround = this.sampler(s.position.x - fwdX * 1.55, s.position.z - fwdZ * 1.55);
    const neutralRideOffset = cfg.wheelRadius + cfg.restSuspensionLength - staticCompression;

    const supportGroundY = Math.max(
      centerGround.height,
      avgWheelGroundY,
      (noseGround.height + tailGround.height) * 0.5,
    );
    const nominalRideY = supportGroundY + neutralRideOffset;

    // Hard chassis floor: even at 100% bogging + full W+S digging, body sits cleanly above the sand
    // (allows max ~0.27m drop below neutral ride height — tire sidewalls sit in sand, rocker/bumpers stay above!)
    const maxAllowedDrop = Math.min(0.28, MAX_TOTAL_SINK + 0.04);
    const minChassisY = supportGroundY + (s.flipped ? 0.72 : neutralRideOffset - maxAllowedDrop);
    const maxGroundedHeight = nominalRideY + 0.58;

    if (s.position.y < minChassisY) {
      s.position.y = minChassisY;
      if (s.velocity.y < 0) s.velocity.y = 0;
    } else if (s.position.y > maxGroundedHeight) {
      // Gently pull heavy rig back down so it hugs dune crests instead of flying
      const excess = s.position.y - maxGroundedHeight;
      s.velocity.y -= excess * 18.0 * dt;
      if (s.position.y > nominalRideY + 1.05) {
        s.position.y = nominalRideY + 1.05;
        if (s.velocity.y > 0) s.velocity.y = 0;
      }
    }

    // Pitch & Roll torques from suspension forces + longitudinal/lateral acceleration weight transfer
    const frontForce = wheelForces[0] + wheelForces[1];
    const rearForce = wheelForces[2] + wheelForces[3];
    const leftForce = wheelForces[0] + wheelForces[2];
    const rightForce = wheelForces[1] + wheelForces[3];

    const accelFwd = clamp((vFwd - this.prevForwardSpeed) / dt, -22, 22);
    const accelLat = clamp((vLat - this.prevLateralSpeed) / dt, -22, 22);
    this.prevForwardSpeed = vFwd;
    this.prevLateralSpeed = vLat;

    const iPitch = 4900;
    const iRoll = 2900;

    // Terrain-aligned target pitch & roll for smooth damped slope-settling on gentle/moderate dunes
    const slopeTargetPitch = Math.asin(clamp(uphillSlope, -0.58, 0.58));
    const slopeTargetRoll = Math.asin(clamp(lateralSlope, -0.52, 0.52));

    // Heavy pitch damping & clamped angular acceleration so dunes and rock hits feel planted
    const pitchTorqueFromSusp =
      (frontForce * Math.abs(cfg.frontAxleZ) - rearForce * Math.abs(cfg.rearAxleZ)) * 0.45;
    const pitchTorqueFromAccel = cfg.mass * accelFwd * cfg.cogHeight * 1.05;
    // Subtle rear squat & rhythmic chassis rock while manually digging wheels into sand
    const digSquatTorque =
      diggingActive && groundedCount >= 2
        ? 950 + Math.sin(s.wheelSpins[2] * 1.4) * 420
        : 0;
    const pitchSlopeSettle = groundedCount >= 2 ? (slopeTargetPitch - s.pitch) * 9800 : -s.pitch * 3600;
    const pitchDamping = -s.pitchVel * 11200;

    const pitchAccel = clamp(
      (pitchTorqueFromSusp + pitchTorqueFromAccel + digSquatTorque + pitchSlopeSettle + pitchDamping) /
        iPitch,
      -12,
      12,
    );
    s.pitchVel = clamp((s.pitchVel + pitchAccel * dt) * Math.exp(-3.2 * dt), -2.4, 2.4);
    s.pitch = clamp(s.pitch + s.pitchVel * dt, -0.48, 0.48);

    // Heavy Planted Roll Dynamics & High Sustained-Abuse Flip Threshold:
    // - Normal steering, drifting, dune crests, and rock impacts NEVER flip the vehicle.
    // - Rollover only occurs under sustained extreme side-slope + high-speed abuse.
    const centrifugalLat = vFwd * s.yawRate; // positive when turning left (leans body right -> -roll)

    if (!s.flipped) {
      const rollTorqueFromSusp = (rightForce - leftForce) * cfg.halfTrack * 0.36;
      const lateralLoad = clamp(centrifugalLat + accelLat * 0.35, -14, 14);
      const rollTorqueFromLat = -cfg.mass * lateralLoad * cfg.cogHeight * 1.15;

      // Sustained extreme abuse check: severe side-slope (> ~34 deg) + high speed (> ~43 km/h)
      const extremeSideSlope = Math.abs(lateralSlope) > 0.56;
      const highSpeedAbuse = horizSpeed > 12.0;
      const severeCentrifugalPush = Math.abs(centrifugalLat) > 7.2 && Math.abs(input.steer) > 0.65;
      const isExtremeAbuse =
        groundedCount >= 2 &&
        extremeSideSlope &&
        highSpeedAbuse &&
        (severeCentrifugalPush || Math.abs(lateralSlope) > 0.62);

      if (isExtremeAbuse) {
        this.extremeRollExposure = Math.min(2.0, this.extremeRollExposure + dt);
      } else {
        this.extremeRollExposure = Math.max(0, this.extremeRollExposure - dt * 2.4);
      }

      const flipPrimed = this.extremeRollExposure >= 0.85;
      const rollError = slopeTargetRoll - s.roll;

      // Wide effective roll stiffness & heavy critical damping keep chassis planted like a heavy 4x4
      const stabilizerGain = flipPrimed ? 900 : 12800;
      const rollSlopeSettle =
        groundedCount >= 2 ? rollError * stabilizerGain : -s.roll * 4200;
      const rollDamping = -s.rollVel * (flipPrimed ? 2600 : 10800);

      const tipDir =
        Math.abs(lateralSlope) > 0.1
          ? Math.sign(lateralSlope)
          : -Math.sign(centrifugalLat || s.roll || 1);
      const tipBoostTorque = flipPrimed
        ? tipDir * (5800 + (this.extremeRollExposure - 0.85) * 6500)
        : 0;
      const digRollRockTorque =
        diggingActive && groundedCount >= 2 && !flipPrimed
          ? Math.cos(s.wheelSpins[3] * 1.7) * 380
          : 0;

      const rollAccel = clamp(
        (rollTorqueFromSusp +
          rollTorqueFromLat +
          rollSlopeSettle +
          rollDamping +
          tipBoostTorque +
          digRollRockTorque) /
          iRoll,
        -11,
        11,
      );
      s.rollVel = clamp(
        (s.rollVel + rollAccel * dt) * Math.exp((flipPrimed ? -1.2 : -4.2) * dt),
        -2.2,
        2.2,
      );
      s.roll += s.rollVel * dt;

      const FLIP_THRESHOLD_RAD = 0.88; // ~50 deg threshold only reachable after sustained extreme abuse
      if (flipPrimed && Math.abs(s.roll) >= FLIP_THRESHOLD_RAD) {
        s.flipped = true;
        s.rollVel = Math.sign(s.roll) * Math.max(Math.abs(s.rollVel), 1.4);
      } else if (!flipPrimed) {
        // Firm clamp during all normal driving, dune climbs, drifts, and rock hits
        const maxSafeRoll = 0.36; // ~20.6 deg max body roll under normal conditions
        if (Math.abs(s.roll) > maxSafeRoll) {
          s.roll = clamp(s.roll, -maxSafeRoll, maxSafeRoll);
          s.rollVel *= 0.35;
        }
      }
    } else {
      // Controlled damped settle onto side (~93 deg) — never endlessly barrel-rolls
      const sideSign = s.roll >= 0 ? 1 : -1;
      const settledRoll = sideSign * 1.62;
      const settleTorque = (settledRoll - s.roll) * 4200 - s.rollVel * 4800;
      s.rollVel = clamp(s.rollVel + (settleTorque / iRoll) * dt, -2.5, 2.5);
      s.roll = clamp(s.roll + s.rollVel * dt, -1.95, 1.95);
    }

    // 6. Harsher Sand Bogging, RWD vs 4x4 Climbing, Wet-Mud Drag & Alternating Rock-Out Escape (R <-> D)
    const gravityFwd = -cfg.gravity * uphillSlope * cfg.mass;
    const gravityLat = -cfg.gravity * lateralSlope * cfg.mass;
    const wetSand = this.weatherWetness;

    // Traction grip factor from grounded wheel distribution & diffLock (4x4 vs RWD)
    const loadSum = s.wheelLoads[0] + s.wheelLoads[1] + s.wheelLoads[2] + s.wheelLoads[3];
    const minWheelLoad = Math.min(...s.wheelLoads);
    const maxWheelLoad = Math.max(...s.wheelLoads);

    // Solid concrete workshop floor check: disable sand bogging & maintain crisp concrete traction regardless of PSI
    const onSolidConcrete = inWorkshopBay || (groundedCount > 0 && avgSoftness <= 0.05);
    const steepUphill = clamp((uphillSlope - 0.06) / 0.21, 0, 1);

    let tractionEfficiency: number;
    let recoveryBoost = 1.0;
    if (s.diffLock) {
      tractionEfficiency = clamp(loadSum / 3.25, 0, 1.22);
      // Strong low-range 4x4 climbing pull & recovery torque when locked
      recoveryBoost = 1.38 + 0.46 * s.bogging;
    } else {
      const openDiffPenalty = clamp((maxWheelLoad - minWheelLoad) * 0.58, 0, 0.68);
      // RWD (diffLock OFF) is noticeably harder on steep soft-sand inclines
      const rwdSlopePenalty = onSolidConcrete ? 1.0 : 1 - steepUphill * avgSoftness * 0.24;
      tractionEfficiency = clamp((loadSum / 4.0) * (1 - openDiffPenalty) * rwdSlopePenalty, 0, 1.0);
    }

    // Tire pressure sand grip: stronger air-down (تنسيم) floatation benefit on soft sand vs high-PSI slice-in
    const sandGripFromPsi = onSolidConcrete
      ? 1.12
      : (0.48 + 0.76 * flotation - 0.16 * overPsi) * (1 - wetSand * 0.11);

    // Determine drive command (cut drive power if flipped; hold in place when manually digging)
    const effectiveThrottle = s.flipped || diggingActive ? 0 : input.throttle;
    const effectiveReverse = s.flipped || diggingActive ? 0 : input.reverse;
    const driveCmd = effectiveThrottle - effectiveReverse;
    const isForwardDrive = driveCmd > 0.02;
    const isBraking =
      input.brake ||
      isDiggingInput ||
      (effectiveReverse > 0.05 && vFwd > 0.8) ||
      (effectiveThrottle > 0.05 && vFwd < -0.8);
    s.braking = isBraking;

    // Stronger Bogging & Sand Trapping Model:
    // High tire pressure (> 24 PSI) or slow/steep soft-dune climbing with diffLock off rapidly digs in
    // and saps traction until the player airs down (Q) and/or engages diffLock (L).
    // Holding W+S (diggingActive) manually churns the sand in place to rapidly build bogging & sinkage!
    // 6b. Alternating Reverse-Forward Rock-Out ("رجوع وتقدم") Momentum Tracker when deeply bogged
    const rock = s.bogRockState;
    const rockThreshold = 0.62;
    const isDeepForRock = !onSolidConcrete && !s.flipped && !diggingActive && s.bogging >= rockThreshold;
    const commandedDir: -1 | 0 | 1 =
      effectiveThrottle > 0.15 && effectiveReverse <= 0.05
        ? 1
        : effectiveReverse > 0.15 && effectiveThrottle <= 0.05
          ? -1
          : 0;

    let singleGearDigExtra = 0;
    let rockImpulseFwd = 0;

    if (
      onSolidConcrete ||
      s.flipped ||
      (!isDeepForRock && this.rockSurgeTimer <= 0 && rock.rockMomentum <= 0.02)
    ) {
      rock.active = false;
      rock.rockMomentum = 0;
      rock.reversals = 0;
      rock.lastDir = 0;
      rock.singleGearSpinSec = 0;
      rock.surgeActive = false;
      this.rockWindowTimer = 0;
      this.rockDirHoldSec = 0;
      this.rockSurgeTimer = 0;
    } else {
      rock.active = isDeepForRock || this.rockSurgeTimer > 0;
      this.rockWindowTimer += dt;
      if (this.rockSurgeTimer > 0) {
        this.rockSurgeTimer = Math.max(0, this.rockSurgeTimer - dt);
      }

      if (commandedDir !== 0) {
        if (rock.lastDir === 0) {
          rock.lastDir = commandedDir;
          this.rockDirHoldSec = dt;
          this.rockWindowTimer = 0;
        } else if (commandedDir !== rock.lastDir) {
          const validRockSwitch = this.rockWindowTimer <= 4.5 && this.rockDirHoldSec >= 0.08;
          rock.lastDir = commandedDir;
          rock.singleGearSpinSec = 0;
          this.rockDirHoldSec = dt;

          if (validRockSwitch) {
            rock.reversals = Math.min(6, rock.reversals + 1);
            const setupBonus =
              (flotation > 0.62 ? 1.24 : 1.0) * (s.diffLock ? 1.18 : 0.92);
            rock.rockMomentum = clamp(rock.rockMomentum + 0.35 * setupBonus, 0, 1);
            this.manualDigDepth = Math.max(0, this.manualDigDepth - 0.026);
            rockImpulseFwd = commandedDir * (0.45 + 0.7 * rock.rockMomentum);
            s.pitchVel = clamp(s.pitchVel + commandedDir * 0.24, -1.6, 1.6);

            if (rock.reversals >= 2 && rock.rockMomentum >= 0.62) {
              this.rockSurgeTimer = Math.max(this.rockSurgeTimer, 1.65);
            }
          }
          this.rockWindowTimer = 0;
        } else {
          this.rockDirHoldSec += dt;
          if (isDeepForRock && Math.abs(vFwd) < 2.1 && this.rockSurgeTimer <= 0) {
            rock.singleGearSpinSec += dt;
            if (rock.singleGearSpinSec > 0.85) {
              const overSpin = clamp((rock.singleGearSpinSec - 0.85) / 2.2, 0.15, 1.0);
              singleGearDigExtra =
                (0.16 + 0.22 * avgSoftness) * (0.55 + 0.6 * psiNorm) * overSpin;
              this.manualDigDepth = clamp(
                this.manualDigDepth + 0.022 * avgSoftness * overSpin * dt,
                0,
                MAX_MANUAL_DIG_EXTRA,
              );
              s.tireHeat = clamp(s.tireHeat + 0.14 * overSpin * dt, 0, 1);
              rock.rockMomentum = Math.max(0, rock.rockMomentum - 0.22 * dt);
            }
          } else if (Math.abs(vFwd) >= 2.1) {
            rock.singleGearSpinSec = Math.max(0, rock.singleGearSpinSec - 1.5 * dt);
          }
        }
      } else {
        rock.singleGearSpinSec = Math.max(0, rock.singleGearSpinSec - 0.8 * dt);
      }

      if (this.rockWindowTimer > 5.0 && this.rockSurgeTimer <= 0) {
        rock.reversals = 0;
        rock.rockMomentum = Math.max(0, rock.rockMomentum - 0.35 * dt);
      } else if (this.rockSurgeTimer <= 0) {
        rock.rockMomentum = Math.max(0, rock.rockMomentum - 0.055 * dt);
      }
      rock.surgeActive = this.rockSurgeTimer > 0 && rock.rockMomentum >= 0.45;
    }

    const lowMomentum = 1 - clamp(Math.abs(vFwd) / 14.2, 0, 1);
    const highPsiSinkRisk = 0.28 + 1.32 * Math.pow(psiNorm, 1.15) + 1.05 * overPsi;
    const wheelSpinEffort = Math.abs(driveCmd);

    let boggingBuild = 0;
    if (groundedCount > 0 && diggingActive) {
      boggingBuild = (0.38 + 0.28 * avgSoftness) * (0.72 + 0.58 * psiNorm);
    } else if (groundedCount > 0 && wheelSpinEffort > 0.12) {
      if (isForwardDrive) {
        boggingBuild =
          steepUphill * lowMomentum * avgSoftness * highPsiSinkRisk * wheelSpinEffort * 1.55;

        if ((overPsi > 0.05 || !s.diffLock) && avgSoftness > 0.5 && Math.abs(vFwd) < 8.5) {
          const slowFactor = 1 - clamp(Math.abs(vFwd) / 8.5, 0, 1);
          const openRwdRisk = s.diffLock ? 0 : 0.18;
          boggingBuild +=
            (overPsi * 0.65 + openRwdRisk) * avgSoftness * slowFactor * wheelSpinEffort;
        }
      }

      boggingBuild += singleGearDigExtra;

      if (s.diffLock) {
        boggingBuild *= 0.36;
      }
      const weatherBogMult = 1 + this.weatherBoggingDragBoost * 0.18 + wetSand * 0.24;
      boggingBuild *= weatherBogMult;
    }

    // Bogging recovery:
    // - Below 85%: airing down, diffLock, momentum, or backing out steadily recovers.
    // - At >= 85% with diffLock OFF: trapped (cannot drop below 85% by airing down alone).
    // - At >= 85% with diffLock ON: straight-line throttle alone labors heavily; sawing the wheel left/right
    //   ("لف يمين ويسار") gives strong fresh-sand bite and works bogging down below 85% to break free!
    const wasDeepBogged = s.bogging >= 0.85;
    const deepLockedPhase = wasDeepBogged && s.diffLock && !diggingActive;
    const stubbornSingleGear =
      rock.active && !rock.surgeActive && rock.singleGearSpinSec > 0.85 && this.steerSawEnergy < 0.2;

    const momentumRecovery = clamp((Math.abs(vFwd) - 6.5) / 8.0, 0, 1) * 0.58;
    const downhillRecovery = uphillSlope < -0.05 ? 0.54 : 0;
    const activeBreakoutSignal = Math.max(this.steerSawEnergy, rock.rockMomentum);
    const airedDownRecovery =
      deepLockedPhase
        ? Math.max(0, flotation - 0.35) * (0.04 + 0.36 * activeBreakoutSignal)
        : stubbornSingleGear
          ? Math.max(0, flotation - 0.35) * 0.08
          : Math.max(0, flotation - 0.35) * 0.58;
    const diffLockRecovery =
      s.diffLock && wheelSpinEffort > 0.1
        ? deepLockedPhase
          ? 0.035 + 0.72 * activeBreakoutSignal
          : stubbornSingleGear
            ? 0.09
            : 0.52
        : 0;
    const idleRecovery = wheelSpinEffort < 0.08 && !diggingActive ? (wasDeepBogged ? 0.008 : 0.065) : 0;
    const reverseEscapeRecovery =
      effectiveReverse > 0.1
        ? deepLockedPhase
          ? 0.03 + 0.42 * activeBreakoutSignal
          : stubbornSingleGear
            ? 0.05
            : uphillSlope > 0.04
              ? 0.52
              : 0.28
        : 0;
    const steerSawRecovery =
      s.diffLock && !diggingActive && wheelSpinEffort > 0.1 ? this.steerSawEnergy * 0.44 : 0;
    const rockOutRecovery =
      rock.active && wheelSpinEffort > 0.1 && rock.rockMomentum > 0.25
        ? rock.rockMomentum *
          (rock.surgeActive ? 0.88 : 0.48) *
          (s.diffLock ? 1.25 : 0.82) *
          (0.72 + 0.52 * flotation)
        : 0;

    const boggingDecay =
      (momentumRecovery +
        downhillRecovery +
        airedDownRecovery +
        diffLockRecovery +
        idleRecovery +
        reverseEscapeRecovery +
        steerSawRecovery +
        rockOutRecovery) *
      (diggingActive ? 0.08 : 1.0);

    if (onSolidConcrete) {
      // Inside workshop bay / concrete slab: zero bogging, suppress "تغريز شديد" trap & steer-saw prompts
      s.bogging = 0;
      s.diffLockTrapped = false;
      s.needsSteerSaw = false;
      rock.active = false;
      rock.rockMomentum = 0;
      rock.reversals = 0;
      rock.surgeActive = false;
    } else {
      let nextBogging = clamp(s.bogging + (boggingBuild - boggingDecay * 0.5) * dt, 0, 1);

      // 85% Bogging Diff-Lock Trap Rule:
      // Once bogging >= 0.85 with open diff (diffLock OFF), airing down alone cannot drop bogging below 85%
      // or self-extract — the player MUST engage diffLock (L) to break free!
      if (wasDeepBogged && !s.diffLock) {
        nextBogging = Math.max(0.85, nextBogging);
      }
      s.bogging = nextBogging;
      s.diffLockTrapped = s.bogging >= 0.85 && !s.diffLock && !s.flipped;
      s.needsSteerSaw = s.bogging >= 0.85 && s.diffLock && !s.flipped && !diggingActive;
    }
    const diffLockTrapped = s.diffLockTrapped;
    const needsSteerSaw = s.needsSteerSaw;

    // Engine / Drive force curve (stronger air-down high-speed penalty on hardpack vs floatation on deep dunes)
    const hardpackFactor = clamp(1 - avgSoftness * 1.15, 0, 1);
    const lowPsiTopSpeedPenalty = lowPsiFactor * hardpackFactor * 3.8;
    const topSpeedMs = (s.diffLock ? 21.0 : 30.5) - lowPsiTopSpeedPenalty;
    const speedRatio = clamp(Math.abs(vFwd) / Math.max(14, topSpeedMs), 0, 1.15);
    const torqueCurve = clamp(1.12 - 0.78 * speedRatio * speedRatio, 0.12, 1.12);

    let driveForce = 0;
    if (groundedCount > 0 && !s.flipped) {
      const breakoutEnergy = Math.max(this.steerSawEnergy, rock.rockMomentum);
      const breakoutBiteBoost =
        needsSteerSaw || rock.active
          ? 1.0 + 0.42 * breakoutEnergy + (rock.surgeActive ? 0.55 * rock.rockMomentum : 0)
          : 1.0;
      if (effectiveThrottle > 0.02 && vFwd >= -0.8) {
        driveForce =
          effectiveThrottle *
          cfg.maxDriveForce *
          torqueCurve *
          tractionEfficiency *
          sandGripFromPsi *
          recoveryBoost *
          breakoutBiteBoost;
      } else if (effectiveReverse > 0.02 && vFwd <= 0.8) {
        driveForce =
          -effectiveReverse *
          cfg.maxReverseForce *
          tractionEfficiency *
          sandGripFromPsi *
          (s.diffLock ? 1.32 : 1.0) *
          breakoutBiteBoost;
      }
    }

    const rockBreakoutSignal = Math.max(this.steerSawEnergy, rock.rockMomentum);
    const boggingThrustScale = diffLockTrapped
      ? 0.04
      : needsSteerSaw
        ? 0.16 + 0.58 * rockBreakoutSignal + (rock.surgeActive ? 0.24 : 0)
        : clamp(
            1 -
              s.bogging * (s.diffLock ? 0.36 : 0.9) +
              (rock.surgeActive ? 0.38 * rock.rockMomentum : 0),
            0.12,
            1.25,
          );
    driveForce *= boggingThrustScale;

    // Braking force (Spacebar, opposing pedal, holding in place while digging, or flipped friction)
    let brakeForce = 0;
    if (groundedCount > 0) {
      let brakeInput = input.brake || s.flipped || isDiggingInput ? 1.0 : 0;
      if (effectiveReverse > 0.05 && vFwd > 0.8) brakeInput = Math.max(brakeInput, effectiveReverse);
      if (effectiveThrottle > 0.05 && vFwd < -0.8) brakeInput = Math.max(brakeInput, effectiveThrottle);

      if (brakeInput > 0) {
        if (Math.abs(vFwd) > 0.12) {
          brakeForce =
            -Math.sign(vFwd) * brakeInput * cfg.maxBrakeForce * clamp(loadSum / 3.5, 0.35, 1.0);
        } else {
          brakeForce = clamp(-(gravityFwd + driveForce), -cfg.maxBrakeForce, cfg.maxBrakeForce);
        }
      }
    }

    // Sand rolling resistance + deep sinkage plowing drag + heavy bogging trapping drag
    // Inside concrete workshop bay: low paved-concrete rolling resistance and zero bogging/sink drag
    const stormSandDragMult = onSolidConcrete
      ? 1.0
      : 1.0 + this.weatherBoggingDragBoost * 0.22 + wetSand * 0.26;
    const sandRollingCoeff = onSolidConcrete
      ? 0.022
      : (0.048 +
          avgSoftness * (0.068 + 0.23 * Math.pow(psiNorm, 1.25) + 0.18 * overPsi) +
          avgSink * 0.88) *
        stormSandDragMult;
    const boggingDragCoeff = onSolidConcrete
      ? 0
      : s.bogging * (0.62 + 0.52 * psiNorm + 0.38 * overPsi) * stormSandDragMult;
    const rollingDrag =
      groundedCount > 0
        ? -Math.sign(vFwd) *
          Math.min(Math.abs(vFwd) * 4.5, 1) *
          cfg.mass *
          cfg.gravity *
          (sandRollingCoeff + boggingDragCoeff)
        : 0;

    // Extra quadratic plowing & aerodynamic drag (low-PSI hardpack flex drag)
    const flexDrag = lowPsiFactor * (0.52 + hardpackFactor * 0.32);
    const aeroAndPlowDrag = -(0.68 + avgSink * 8.4 + flexDrag) * vFwd * Math.abs(vFwd);

    // Directional dust_tornado crosswind force:
    // Stronger on lighter/taller builds, dampened by diffLock and aired-down low tire pressure,
    // and shielded inside the enclosed concrete workshop bay so garage tuning stays completely still.
    let windFwdForce = 0;
    let windLatForce = 0;
    if (!inWorkshopBay && (this.weatherWindX !== 0 || this.weatherWindZ !== 0)) {
      const massExposure = clamp(2150 / Math.max(900, cfg.mass), 0.72, 1.45);
      const heightExposure = clamp(
        (cfg.restSuspensionLength + cfg.wheelRadius + cfg.cogHeight) / 1.52,
        0.85,
        1.35,
      );
      const diffDamp = s.diffLock ? 0.62 : 1.0;
      const psiDamp = 0.58 + 0.42 * psiNorm;
      const windScale = massExposure * heightExposure * diffDamp * psiDamp;
      windFwdForce = (this.weatherWindX * fwdX + this.weatherWindZ * fwdZ) * windScale * 0.55;
      windLatForce = (this.weatherWindX * rightX + this.weatherWindZ * rightZ) * windScale;
    }

    // Project optional external towing force into vehicle local forward & lateral axes
    const extFwdForce = this.externalForceX * fwdX + this.externalForceZ * fwdZ;
    const extLatForce = this.externalForceX * rightX + this.externalForceZ * rightZ;
    const totalFwdForce =
      driveForce +
      brakeForce +
      gravityFwd +
      rollingDrag +
      aeroAndPlowDrag +
      extFwdForce +
      windFwdForce;

    // Lateral tire grip on sand (slicker when wet during مطر) with real Coulomb stiction so parked rig NEVER drifts right!
    const sidewallSquirm = lowPsiFactor * highSpeedFactor * 0.36;
    const wetSlickScale = onSolidConcrete ? 1.0 : 1 - wetSand * 0.18;
    const lateralGrip =
      groundedCount > 0
        ? cfg.mass *
          (5.2 - 1.85 * avgSoftness) *
          (1 - sidewallSquirm) *
          wetSlickScale *
          clamp(loadSum / 3.8, 0.22, 1.1)
        : 0;
    const handbrakeDriftScale = input.brake ? 0.38 : 1.0;
    const maxLatFriction =
      cfg.mass *
      cfg.gravity *
      (0.66 + 0.18 * flotation - 0.12 * avgSoftness) *
      wetSlickScale *
      handbrakeDriftScale;

    const flexWobbleForce =
      s.sidewallWarning && groundedCount > 0 && !s.flipped
        ? Math.sin(s.wheelSpins[0] * 1.9) * lowPsiFactor * highSpeedFactor * 1450
        : 0;

    // Static lateral friction deadzone: on flat or mild slopes at near-zero lateral speed, tires hold still cleanly
    // while active tornado crosswinds act directly on moving vehicles (or strong peak gusts) without causing zero-wind drift.
    const baseExternalLatForce = gravityLat + flexWobbleForce + extLatForce;
    const effectiveWindLat =
      Math.abs(vFwd) > 0.45 || Math.abs(windLatForce) > 1600 ? windLatForce : 0;
    const staticLatHold = maxLatFriction * (Math.abs(vFwd) < 0.8 ? 0.52 : 0.24);
    let totalLatForce: number;
    if (
      groundedCount >= 2 &&
      Math.abs(vLat) < 0.22 &&
      Math.abs(baseExternalLatForce) <= staticLatHold &&
      effectiveWindLat === 0
    ) {
      totalLatForce = 0;
    } else {
      const latFrictionForce = clamp(
        -vLat * lateralGrip * handbrakeDriftScale,
        -maxLatFriction,
        maxLatFriction,
      );
      totalLatForce =
        latFrictionForce +
        (Math.abs(baseExternalLatForce) <= staticLatHold && Math.abs(vLat) < 0.22
          ? 0
          : baseExternalLatForce) +
        effectiveWindLat;
    }

    // Integrate horizontal velocity in local frame (plus crisp rock-out ramp kick on clean R <-> D switch)
    let newVFwd = vFwd + (totalFwdForce / cfg.mass) * dt + (diffLockTrapped ? 0 : rockImpulseFwd);
    let newVLat =
      groundedCount >= 2 && Math.abs(vLat) < 0.22 && totalLatForce === 0
        ? 0
        : vLat + (totalLatForce / cfg.mass) * dt;

    // While manually sand-digging (W+S), trapped with open diff, or laboring at >= 85% with diffLock ON
    if (diggingActive && groundedCount > 0) {
      newVFwd *= Math.exp(-10.0 * dt);
      newVLat *= Math.exp(-10.0 * dt);
    } else if (diffLockTrapped && groundedCount > 0) {
      // Trapped in deep sand with open diff: allow only tiny futile wiggle until diffLock (L) is engaged
      newVFwd = clamp(newVFwd * Math.exp(-11.0 * dt), -0.32, 0.32);
      newVLat *= Math.exp(-10.0 * dt);
    } else if (needsSteerSaw && groundedCount > 0) {
      // Labored heavy sand crawl: single-gear throttle barely inches forward; rocking R <-> D or sawing A/D frees the rig!
      const breakoutEnergy = Math.max(this.steerSawEnergy, rock.rockMomentum);
      const maxCrawlMs = 0.65 + 3.2 * breakoutEnergy + (rock.surgeActive ? 1.8 : 0);
      const dragDecay = Math.max(0.8, 4.4 - 3.1 * breakoutEnergy);
      newVFwd = clamp(newVFwd * Math.exp(-dragDecay * dt), -maxCrawlMs, maxCrawlMs);
    } else if (stubbornSingleGear && groundedCount > 0) {
      // Stubborn continuous single-gear throttle in deep bog (>= 62%) allows only tiny micro-shifts until rocking R <-> D
      newVFwd = clamp(newVFwd * Math.exp(-6.5 * dt), -0.85, 0.85);
    }

    // Subtle crosswind & tornado gust body-roll + torque-steer yaw feedback (clamped safely below flip threshold)
    if (!s.flipped && !inWorkshopBay && Math.abs(windLatForce) > 200) {
      const windRollNudge = clamp(
        (-windLatForce / Math.max(900, cfg.mass)) * cfg.cogHeight * 0.055,
        -0.085,
        0.085,
      );
      s.roll = clamp(s.roll + windRollNudge * dt * 3.4, -0.36, 0.36);
    }

    // Clean stationary parking hold when idle/parked on flat or mild slopes (zero phantom creep or rightward drift)
    const strongGustActive = Math.abs(windLatForce) > maxLatFriction * 0.28;
    const isIdleParked =
      groundedCount >= 2 &&
      Math.abs(driveCmd) < 0.02 &&
      !diggingActive &&
      !strongGustActive &&
      Math.abs(newVFwd) < 0.22 &&
      Math.abs(newVLat) < 0.25 &&
      (input.brake || (Math.abs(uphillSlope) < 0.18 && Math.abs(lateralSlope) < 0.24));

    if (isIdleParked) {
      newVFwd = 0;
      newVLat = 0;
    } else if (
      groundedCount > 0 &&
      Math.abs(newVFwd) < 0.08 &&
      Math.abs(driveCmd) < 0.02 &&
      (input.brake || diggingActive || Math.abs(uphillSlope) < 0.12)
    ) {
      newVFwd = 0;
    }

    // 7. Yaw / Steering kinematics (bicycle model blended with sand drift, load torque-steer & crosswind push)
    const wheelbase = Math.abs(cfg.frontAxleZ) + Math.abs(cfg.rearAxleZ);
    const diffLockTurnPenalty = s.diffLock ? 0.74 : 1.0;
    const bogTurnPenalty = 1 - s.bogging * 0.48;
    const groundedFactor = groundedCount / 4;

    const loadImbalance = (s.wheelLoads[0] - s.wheelLoads[1]) * (s.diffLock ? 0.14 : 0.05);
    const torqueSteerYaw =
      groundedCount >= 2 && Math.abs(newVFwd) > 0.6 && wheelSpinEffort > 0.25 && !onSolidConcrete
        ? clamp(loadImbalance * wheelSpinEffort * avgSoftness, -0.18, 0.18)
        : 0;
    const windYawNudge =
      !inWorkshopBay && Math.abs(newVFwd) > 0.8 && Math.abs(windLatForce) > 450
        ? clamp((-windLatForce / Math.max(900, cfg.mass)) * 0.06, -0.14, 0.14)
        : 0;

    const targetYawRate =
      groundedCount > 0
        ? (newVFwd / wheelbase) *
            Math.tan(s.steerAngle) *
            diffLockTurnPenalty *
            bogTurnPenalty *
            (input.brake ? 1.35 : 1.0) +
          torqueSteerYaw +
          windYawNudge
        : 0;

    // Smooth yaw response so sand sliding feels weighty and controllable (zero phantom yaw when parked)
    if (isIdleParked) {
      s.yawRate = 0;
    } else {
      const yawResponsiveness = groundedCount > 0 ? 7.5 * (1 - sidewallSquirm * 0.4) : 1.2;
      s.yawRate += (targetYawRate - s.yawRate) * Math.min(1, yawResponsiveness * dt);
      if (groundedFactor === 0) {
        s.yawRate *= Math.exp(-1.5 * dt);
      }
      s.heading += s.yawRate * dt;
    }

    // Recompute basis after heading update and convert velocity to world XZ
    const sinH2 = Math.sin(s.heading);
    const cosH2 = Math.cos(s.heading);
    const fwdX2 = -sinH2;
    const fwdZ2 = -cosH2;
    const rightX2 = cosH2;
    const rightZ2 = -sinH2;

    s.velocity.x = fwdX2 * newVFwd + rightX2 * newVLat;
    s.velocity.z = fwdZ2 * newVFwd + rightZ2 * newVLat;

    s.position.x += s.velocity.x * dt;
    s.position.z += s.velocity.z * dt;

    // 7b. Solid Obstacle Collisions (2-circle oriented capsule vs static desert rocks + dynamic AI bots)
    const staticCount = this.obstacles.length;
    const dynCount = this.dynamicObstacles.length;
    const totalObs = staticCount + dynCount;
    if (totalObs > 0) {
      const hullRadius = 1.02;
      const capsuleHalfLen = 1.15;
      const sphereOffsets = [capsuleHalfLen, -capsuleHalfLen]; // Front (+fwd) and rear (-fwd) hull spheres

      for (let oi = 0; oi < totalObs; oi++) {
        const rock = oi < staticCount ? this.obstacles[oi] : this.dynamicObstacles[oi - staticCount];
        const minDist = hullRadius + rock.radius;
        const minDistSq = minDist * minDist;

        for (let si = 0; si < 2; si++) {
          const offsetFwd = sphereOffsets[si];
          const cx = s.position.x + fwdX2 * offsetFwd;
          const cz = s.position.z + fwdZ2 * offsetFwd;
          const dx = cx - rock.x;
          const dz = cz - rock.z;
          const dSq = dx * dx + dz * dz;

          if (dSq < minDistSq) {
            const d = Math.sqrt(dSq) || 0.001;
            const nx = dx / d;
            const nz = dz / d;
            const overlap = minDist - d;

            // Resolve penetration cleanly so the rig never clips inside a rock
            s.position.x += nx * overlap;
            s.position.z += nz * overlap;

            // Deflect/stop velocity along contact normal with realistic rock energy loss
            const vn = s.velocity.x * nx + s.velocity.z * nz;
            if (vn < 0) {
              const impactSpeed = -vn;
              const restitution = 0.22;
              const jn = -(1 + restitution) * vn;
              s.velocity.x += nx * jn;
              s.velocity.z += nz * jn;

              // Tangential rock scrape friction slows glancing hits cleanly
              const tx = -nz;
              const tz = nx;
              const vt = s.velocity.x * tx + s.velocity.z * tz;
              const scrapeDamp = clamp(1 - impactSpeed * 0.045, 0.45, 0.88);
              s.velocity.x -= tx * vt * (1 - scrapeDamp);
              s.velocity.z -= tz * vt * (1 - scrapeDamp);

              // Controlled heavy bump feedback on rock hits (zero flying/hopping into the air)
              if (impactSpeed > 1.0) {
                const bumpNorm = clamp(impactSpeed / 14, 0, 1);
                s.collisionImpact = Math.max(s.collisionImpact, bumpNorm);
                s.velocity.y = Math.min(s.velocity.y + bumpNorm * 0.14, 0.3);

                // Subtle heavy chassis thud without destabilizing roll/pitch
                const hitFwdDot = -(nx * fwdX2 + nz * fwdZ2);
                const hitRightDot = -(nx * rightX2 + nz * rightZ2);
                s.pitchVel = clamp(
                  s.pitchVel + (offsetFwd > 0 ? 1 : -1) * Math.abs(hitFwdDot) * bumpNorm * 0.75,
                  -1.6,
                  1.6,
                );
                s.rollVel = clamp(
                  s.rollVel + hitRightDot * bumpNorm * 0.55,
                  -1.2,
                  1.2,
                );

                // Glancing yaw deflection on off-center hit
                const leverCross = (fwdX2 * offsetFwd) * nz - (fwdZ2 * offsetFwd) * nx;
                s.yawRate += clamp(leverCross * bumpNorm * 0.95, -1.2, 1.2);
              }
            }
          }
        }
      }

      // Recompute signed forward speed after circle collision resolution
      newVFwd = s.velocity.x * fwdX2 + s.velocity.z * fwdZ2;
      newVLat = s.velocity.x * rightX2 + s.velocity.z * rightZ2;
    }

    // 7c. Solid Oriented Box Collisions (Workshop walls & pillars — prevents clipping through building)
    if (this.boxObstacles.length > 0) {
      const hullRadius = 1.02;
      const capsuleHalfLen = 1.15;
      const sphereOffsets = [capsuleHalfLen, -capsuleHalfLen];

      for (let bi = 0; bi < this.boxObstacles.length; bi++) {
        const box = this.boxObstacles[bi];
        const cosB = Math.cos(box.yaw);
        const sinB = Math.sin(box.yaw);

        for (let si = 0; si < 2; si++) {
          const offsetFwd = sphereOffsets[si];
          const sx = s.position.x + fwdX2 * offsetFwd;
          const sz = s.position.z + fwdZ2 * offsetFwd;

          // Transform hull circle center into box local space (inverse Three.js Y-rotation)
          const rx = sx - box.cx;
          const rz = sz - box.cz;
          const lx = rx * cosB - rz * sinB;
          const lz = rx * sinB + rz * cosB;

          const clampedX = clamp(lx, -box.halfW, box.halfW);
          const clampedZ = clamp(lz, -box.halfD, box.halfD);
          let dlx = lx - clampedX;
          let dlz = lz - clampedZ;
          const dSq = dlx * dlx + dlz * dlz;

          if (dSq < hullRadius * hullRadius) {
            let lnx = 0;
            let lnz = 0;
            let overlap = 0;

            if (dSq > 1e-6) {
              const d = Math.sqrt(dSq);
              lnx = dlx / d;
              lnz = dlz / d;
              overlap = hullRadius - d;
            } else {
              // Circle center inside box: push out along nearest face
              const penX = box.halfW - Math.abs(lx);
              const penZ = box.halfD - Math.abs(lz);
              if (penX < penZ) {
                lnx = lx >= 0 ? 1 : -1;
                overlap = penX + hullRadius;
              } else {
                lnz = lz >= 0 ? 1 : -1;
                overlap = penZ + hullRadius;
              }
            }

            // Rotate normal back into world space (Three.js Y-rotation: x' = x*cos + z*sin, z' = -x*sin + z*cos)
            const nx = lnx * cosB + lnz * sinB;
            const nz = -lnx * sinB + lnz * cosB;

            s.position.x += nx * overlap;
            s.position.z += nz * overlap;

            const vn = s.velocity.x * nx + s.velocity.z * nz;
            if (vn < 0) {
              const impactSpeed = -vn;
              const restitution = 0.16;
              const jn = -(1 + restitution) * vn;
              s.velocity.x += nx * jn;
              s.velocity.z += nz * jn;

              // Tangential slide damping along workshop walls
              const tx = -nz;
              const tz = nx;
              const vt = s.velocity.x * tx + s.velocity.z * tz;
              s.velocity.x -= tx * vt * 0.18;
              s.velocity.z -= tz * vt * 0.18;

              if (impactSpeed > 1.0) {
                const bumpNorm = clamp(impactSpeed / 14, 0, 1);
                s.collisionImpact = Math.max(s.collisionImpact, bumpNorm * 0.85);
                s.pitchVel = clamp(s.pitchVel + (offsetFwd > 0 ? 1 : -1) * bumpNorm * 0.45, -1.2, 1.2);
              }
            }
          }
        }
      }

      newVFwd = s.velocity.x * fwdX2 + s.velocity.z * fwdZ2;
      newVLat = s.velocity.x * rightX2 + s.velocity.z * rightZ2;
    }

    // Soft world radius clamp so the player never leaves the terrain mesh
    const dist = Math.hypot(s.position.x, s.position.z);
    const maxPosRadius = WORLD_RADIUS - 8;
    if (dist > maxPosRadius) {
      const scale = maxPosRadius / dist;
      s.position.x *= scale;
      s.position.z *= scale;
      // Damp outward velocity component
      const nx = s.position.x / maxPosRadius;
      const nz = s.position.z / maxPosRadius;
      const outDot = s.velocity.x * nx + s.velocity.z * nz;
      if (outDot > 0) {
        s.velocity.x -= nx * outDot * 1.1;
        s.velocity.z -= nz * outDot * 1.1;
      }
    }

    // 8. Wheel spin, wheel slip (tied directly to differential RWD vs 4x4 state), RPM, gear, and speedKmh
    s.forwardSpeed = newVFwd;
    const finalHorizSpeed = Math.hypot(s.velocity.x, s.velocity.z);
    s.speedKmh = finalHorizSpeed * 3.6;
    s.throttleInput = clamp(Math.max(Math.abs(driveCmd), diggingActive ? 1 : 0), 0, 1);

    const baseOmega = newVFwd / cfg.wheelRadius;
    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      // Diff OFF = RWD (rear wheels powered, front wheels steer & free-roll passively only)
      // Diff ON  = 4x4 (all 4 wheels powered across front & rear axles)
      const isDriven = s.diffLock || !isFront;
      s.wheelDriven[i] = isDriven;

      const grounded = s.wheelContacts[i].grounded;
      let targetOmega: number;

      if (!isDriven) {
        // Free-rolling unpowered front wheel (RWD): steers cleanly, coasts passively with ground speed, zero powered wheelspin
        if (diggingActive) {
          targetOmega = 0;
        } else if (!grounded) {
          targetOmega = s.wheelAngularVel[i] * Math.exp(-3.5 * dt);
        } else {
          targetOmega = input.brake ? baseOmega * 0.15 : baseOmega;
        }
      } else if (diggingActive && grounded) {
        // Rapid in-place drive-wheel spin churning the sand (rear only in RWD, all 4 in 4x4)
        targetOmega = 24.0 + s.bogging * 14.0 + (i >= 2 ? 4.0 : 0);
      } else {
        let extraSpin = 0;
        if (Math.abs(driveCmd) > 0.05 && !input.brake) {
          const loadSlipBoost = s.diffLock ? 0.55 : clamp(1.35 - s.wheelLoads[i], 0.25, 1.45);
          extraSpin =
            driveCmd *
            (3.4 + s.bogging * 14.5 + avgSoftness * 2.6) *
            loadSlipBoost *
            (grounded ? 1.0 : 1.8);
        }
        targetOmega = input.brake && grounded ? baseOmega * 0.15 : baseOmega + extraSpin;
      }

      const omegaResp = isDriven ? 16 : grounded ? 22 : 5;
      s.wheelAngularVel[i] += (targetOmega - s.wheelAngularVel[i]) * Math.min(1, omegaResp * dt);
      s.wheelSpins[i] += s.wheelAngularVel[i] * dt;

      // Wheel slip intensity (0..1): unpowered front wheels in RWD have zero powered drive slip
      const longitudinalSlip = Math.abs(s.wheelAngularVel[i] * cfg.wheelRadius - newVFwd);
      const lateralSlip = Math.abs(newVLat);
      let combinedSlip = 0;
      if (grounded) {
        if (isDriven) {
          combinedSlip = clamp(
            longitudinalSlip * 0.18 +
              lateralSlip * 0.14 +
              s.bogging * Math.abs(driveCmd) * 0.65 +
              (diggingActive ? 0.85 : 0),
            0,
            1,
          );
        } else {
          // Passive coasting front wheel: no powered torque slip (only mild brake/lateral slide)
          combinedSlip = clamp(
            (input.brake ? longitudinalSlip * 0.14 : 0) + lateralSlip * 0.06,
            0,
            0.35,
          );
        }
      }
      s.wheelSlip[i] = combinedSlip;
    }

    // Automatic 5-speed transmission + RPM readout driven by powered wheels (rear in RWD, all 4 in 4x4)
    const avgWheelOmega = s.diffLock
      ? (Math.abs(s.wheelAngularVel[0]) +
          Math.abs(s.wheelAngularVel[1]) +
          Math.abs(s.wheelAngularVel[2]) +
          Math.abs(s.wheelAngularVel[3])) *
        0.25
      : (Math.abs(s.wheelAngularVel[2]) + Math.abs(s.wheelAngularVel[3])) * 0.5;
    const wheelSpeedKmh = avgWheelOmega * cfg.wheelRadius * 3.6;

    let gearRatio = 3.8;
    if (diggingActive) {
      s.gear = '1';
      gearRatio = 4.2;
    } else if (newVFwd < -0.5 || (effectiveReverse > 0.1 && newVFwd <= 0.3)) {
      s.gear = 'R';
      gearRatio = 3.9;
    } else if (finalHorizSpeed < 0.4 && Math.abs(driveCmd) < 0.05) {
      s.gear = 'N';
      gearRatio = 0;
    } else if (wheelSpeedKmh < 24 || (s.diffLock && wheelSpeedKmh < 32)) {
      s.gear = '1';
      gearRatio = s.diffLock ? 4.4 : 3.6;
    } else if (wheelSpeedKmh < 46) {
      s.gear = '2';
      gearRatio = 2.35;
    } else if (wheelSpeedKmh < 70) {
      s.gear = '3';
      gearRatio = 1.62;
    } else if (wheelSpeedKmh < 92) {
      s.gear = '4';
      gearRatio = 1.22;
    } else {
      s.gear = '5';
      gearRatio = 0.96;
    }

    const idleRpm = 850;
    const targetRpm = diggingActive
      ? clamp(3600 + s.bogging * 2100 + Math.sin(s.wheelSpins[2] * 0.6) * 180, 3200, 6100)
      : s.gear === 'N'
        ? idleRpm + effectiveThrottle * 2600
        : clamp(
            idleRpm + wheelSpeedKmh * gearRatio * 48 + effectiveThrottle * 950 + s.bogging * 1100,
            idleRpm,
            6400,
          );
    s.rpm += (targetRpm - s.rpm) * Math.min(1, 10 * dt);
  }
}
