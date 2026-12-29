export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface TerrainSample {
  height: number;
  normal: Vec3;
  /** 0.35 (packed valley floor) to 1.0 (deep soft slip-face sand) */
  softness: number;
}

export const WORLD_RADIUS = 260;

/**
 * Smooth asymmetric dune wave: gentle windward slope, steeper leeward slip face.
 */
function asymmetricDuneWave(phase: number): number {
  const s = Math.sin(phase);
  // Adding a 2nd harmonic shifts the crest to create windward vs. leeward asymmetry
  const skewed = s + 0.24 * Math.sin(2 * phase - 0.55);
  // Soften crests slightly so suspension rides naturally without sharp creases
  return skewed * 0.85;
}

/**
 * Softened ridged noise-like wave for golden barchan dune crests.
 */
function ridgeWave(phase: number): number {
  const c = Math.cos(phase);
  // Smooth ridge using sqrt(c^2 + eps)
  return 1.0 - Math.sqrt(c * c + 0.08);
}

/**
 * Deterministic procedural golden desert dune heightfield.
 * Spawn at (0, 0) sits in a gentle compacted basin facing sweeping dunes along -Z.
 */
export function sampleDuneHeight(x: number, z: number): number {
  // Domain warp to make dune lines curve organically like wind-blown ergs
  const warpX =
    x +
    18.0 * Math.sin(z * 0.017 + 0.4) +
    7.5 * Math.cos(x * 0.023 - z * 0.015);
  const warpZ =
    z +
    15.0 * Math.cos(x * 0.016 - 0.6) +
    6.5 * Math.sin(z * 0.021 + x * 0.013);

  // Primary sweeping transverse dune ranges (aligned mostly east-west so driving -Z climbs faces)
  const primaryDunes = 7.4 * asymmetricDuneWave(warpZ * 0.042 + warpX * 0.012 + 0.7);

  // Secondary cross-dunes creating interconnected bowls and saddles
  const secondaryDunes =
    4.2 * asymmetricDuneWave(warpX * 0.036 - warpZ * 0.022 + 1.9);

  // Sculpted dune crests (higher golden ridges)
  const ridgeCrests =
    3.6 *
    ridgeWave(warpZ * 0.031 + warpX * 0.018 + 0.2) *
    (0.55 + 0.45 * Math.sin(x * 0.014 + z * 0.011));

  // Medium rolling sand swells (great for visible suspension travel at speed)
  const mediumSwells =
    1.15 * Math.sin(x * 0.085 + z * 0.055) +
    0.85 * Math.cos(x * 0.062 - z * 0.095);

  // Fine wind-blown whoops/undulations (subtle chassis articulation)
  const fineUndulation =
    0.22 * Math.sin(x * 0.24 + z * 0.19) +
    0.16 * Math.cos(x * 0.31 - z * 0.27);

  // Signature tall showcase dune ahead of spawn (~z = -92) for testing momentum, PSI & diff-lock
  const dxBig = x - 8;
  const dzBig = z + 92;
  const bigDuneDistSq = (dxBig * dxBig) / (62 * 62) + (dzBig * dzBig) / (44 * 44);
  const bigDune = 12.5 * Math.exp(-bigDuneDistSq);

  let rawHeight =
    primaryDunes +
    secondaryDunes +
    ridgeCrests +
    mediumSwells +
    fineUndulation +
    bigDune;

  // Flatten a natural starting basin around (0, 0) AND the nearby workshop pad at (-16, -6)
  const distFromOrigin = Math.hypot(x, z);
  const spawnBlend = smoothstep(8, 34, distFromOrigin);
  rawHeight *= 0.12 + 0.88 * spawnBlend;

  const distFromWorkshop = Math.hypot(x - WORKSHOP_ZONE.x, z - WORKSHOP_ZONE.z);
  const workshopFlatBlend = smoothstep(9.5, 18.0, distFromWorkshop);
  rawHeight *= workshopFlatBlend;

  const distFromKiosk = Math.hypot(x - HUNTING_SHOP_ZONE.x, z - HUNTING_SHOP_ZONE.z);
  const kioskFlatBlend = smoothstep(7.5, 15.0, distFromKiosk);
  rawHeight *= kioskFlatBlend;

  const distFromStable = Math.hypot(x - STABLE_ZONE.x, z - STABLE_ZONE.z);
  const stableFlatBlend = smoothstep(13.5, 22.0, distFromStable);
  rawHeight *= stableFlatBlend;

  // Gentle bowl rise near the outer world boundary to naturally turn players back in
  const edgeStart = WORLD_RADIUS - 38;
  if (distFromOrigin > edgeStart) {
    const t = (distFromOrigin - edgeStart) / 38;
    rawHeight += t * t * 18.0;
  }

  return rawHeight;
}

/**
 * Computes the unit surface normal at (x, z) via central finite differences over the driveable
 * surface (terrain dunes + solid workshop concrete slab/ramp).
 */
export function sampleDuneNormal(x: number, z: number): Vec3 {
  const eps = 0.25;
  const hL = sampleDriveableHeight(x - eps, z);
  const hR = sampleDriveableHeight(x + eps, z);
  const hD = sampleDriveableHeight(x, z - eps);
  const hU = sampleDriveableHeight(x, z + eps);

  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

/**
 * Estimates sand softness at (x, z):
 * - Wind-packed valley floors & spawn basin are firmer (~0.42)
 * - Higher ridges, crests, and steeper slip faces are deep soft powder sand (~0.85 - 1.0)
 */
export function sampleSandSoftness(x: number, z: number, height?: number, normalY?: number): number {
  const h = height ?? sampleDuneHeight(x, z);
  const ny = normalY ?? sampleDuneNormal(x, z).y;
  const slopeFactor = clamp(1 - ny, 0, 0.35) / 0.35; // 0 flat -> 1 steep
  const elevationFactor = clamp((h + 4) / 18, 0, 1);
  const patchVar = 0.08 * Math.sin(x * 0.045 - z * 0.038);

  const distFromOrigin = Math.hypot(x, z);
  const spawnFirmness = 1 - smoothstep(6, 26, distFromOrigin);

  const softness =
    0.48 +
    0.34 * elevationFactor +
    0.26 * slopeFactor +
    patchVar -
    0.18 * spawnFirmness;

  return clamp(softness, 0.35, 1.0);
}

export function sampleTerrain(x: number, z: number): TerrainSample {
  const duneH = sampleDuneHeight(x, z);
  const workshop = sampleWorkshopFloor(x, z);
  const height = Math.max(duneH, workshop.floorY);
  const normal = sampleDuneNormal(x, z);
  // Solid concrete slab & entry ramp have zero sand softness so tires sit 100% flush with zero sinkage
  const softness = workshop.onConcrete ? 0.0 : sampleSandSoftness(x, z, height, normal.y);
  return { height, normal, softness };
}

export interface DuneWaypoint {
  x: number;
  z: number;
  label: string;
}

export interface DesertRock {
  x: number;
  z: number;
  y: number;
  /** Solid horizontal collision radius matching the rendered sandstone boulder footprint */
  radius: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  rotY: number;
  seed: number;
}

export interface WorkshopZone {
  x: number;
  z: number;
  /** Yaw orientation of the workshop bay in radians (open front entrance faces +Z local) */
  yaw: number;
  /** Radius in meters within which the player can open the Garage (G) */
  radius: number;
}

export interface OrientedBoxObstacle {
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
  yaw: number;
}

/** Physical 3D desert workshop/garage bay near the starting basin */
export const WORKSHOP_ZONE: WorkshopZone = {
  x: -16,
  z: -6,
  yaw: 0.28,
  radius: 12.5,
};

/** Physical 3D "بيع الصيد" desert hunting kiosk & supply stall near the starting basin */
export const HUNTING_SHOP_ZONE: WorkshopZone = {
  x: 20,
  z: -10,
  yaw: -0.34,
  radius: 10.5,
};

/** Canonical Arabic name for the Arabian Desert Stable landmark & tornado horse shelter */
export const STABLE_NAME_AR = 'مهبط الوحي';

/** Physical 3D Arabian Desert Stable ("مهبط الوحي") & shaded horse corral near the starting basin */
export const STABLE_ZONE: WorkshopZone = {
  x: 32,
  z: 18,
  yaw: -2.42,
  radius: 15.5,
};

/** Exact concrete workshop slab & drive-in ramp dimensions shared between 3D mesh and physics */
export const WORKSHOP_SLAB_TOP_Y = 0.1;
export const WORKSHOP_SLAB_HALF_W = 5.7;
export const WORKSHOP_SLAB_HALF_D = 5.7;
export const WORKSHOP_RAMP_HALF_W = 5.05;
export const WORKSHOP_RAMP_LENGTH = 2.1;

/**
 * Samples the solid concrete workshop floor & front drive-in ramp (+Z local) at world (x, z).
 * Ensures vehicles and on-foot character rest cleanly on top of the concrete pad instead of sinking.
 */
export function sampleWorkshopFloor(x: number, z: number): { onConcrete: boolean; floorY: number } {
  const dx = x - WORKSHOP_ZONE.x;
  const dz = z - WORKSHOP_ZONE.z;
  // Quick bounding-circle reject (~10.5m covers slab + ramp corners)
  if (dx * dx + dz * dz > 112) {
    return { onConcrete: false, floorY: -Infinity };
  }

  const cosY = Math.cos(WORKSHOP_ZONE.yaw);
  const sinY = Math.sin(WORKSHOP_ZONE.yaw);
  // Inverse Three.js Y-rotation (world -> workshop local)
  const localX = dx * cosY - dz * sinY;
  const localZ = dx * sinY + dz * cosY;

  // Main concrete bay slab
  if (Math.abs(localX) <= WORKSHOP_SLAB_HALF_W && Math.abs(localZ) <= WORKSHOP_SLAB_HALF_D) {
    return { onConcrete: true, floorY: WORKSHOP_SLAB_TOP_Y };
  }

  // Smooth front drive-in concrete ramp (+Z entrance from z = 5.7 out to z = 7.8)
  if (
    Math.abs(localX) <= WORKSHOP_RAMP_HALF_W &&
    localZ > WORKSHOP_SLAB_HALF_D &&
    localZ <= WORKSHOP_SLAB_HALF_D + WORKSHOP_RAMP_LENGTH
  ) {
    const t = 1 - (localZ - WORKSHOP_SLAB_HALF_D) / WORKSHOP_RAMP_LENGTH;
    return { onConcrete: true, floorY: WORKSHOP_SLAB_TOP_Y * clamp(t, 0, 1) };
  }

  return { onConcrete: false, floorY: -Infinity };
}

/**
 * Returns true when world position (x, z) lies inside the enclosed concrete workshop bay or on
 * its drive-in apron/ramp (used to disable sand bogging & preserve solid concrete traction).
 */
export function isInsideWorkshopBay(x: number, z: number): boolean {
  const dx = x - WORKSHOP_ZONE.x;
  const dz = z - WORKSHOP_ZONE.z;
  if (dx * dx + dz * dz > 144) return false;

  const cosY = Math.cos(WORKSHOP_ZONE.yaw);
  const sinY = Math.sin(WORKSHOP_ZONE.yaw);
  const localX = dx * cosY - dz * sinY;
  const localZ = dx * sinY + dz * cosY;

  return (
    Math.abs(localX) <= WORKSHOP_SLAB_HALF_W + 0.4 &&
    localZ >= -(WORKSHOP_SLAB_HALF_D + 0.4) &&
    localZ <= WORKSHOP_SLAB_HALF_D + WORKSHOP_RAMP_LENGTH + 0.8
  );
}

/**
 * Returns the exact driveable ground surface height: Math.max(duneTerrainHeight, workshopSlabTopY).
 */
export function sampleDriveableHeight(x: number, z: number): number {
  const duneH = sampleDuneHeight(x, z);
  const workshop = sampleWorkshopFloor(x, z);
  return Math.max(duneH, workshop.floorY);
}

/**
 * Helper converting a workshop-local box center into a world-space OrientedBoxObstacle.
 */
function makeWorkshopWall(
  localX: number,
  localZ: number,
  halfW: number,
  halfD: number,
): OrientedBoxObstacle {
  const c = Math.cos(WORKSHOP_ZONE.yaw);
  const s = Math.sin(WORKSHOP_ZONE.yaw);
  // Three.js Y-rotation: x' = x*cos + z*sin, z' = -x*sin + z*cos
  return {
    cx: WORKSHOP_ZONE.x + localX * c + localZ * s,
    cz: WORKSHOP_ZONE.z - localX * s + localZ * c,
    halfW,
    halfD,
    yaw: WORKSHOP_ZONE.yaw,
  };
}

/**
 * Solid OBB collision boxes for the enclosed workshop bay walls and front corner pillars,
 * leaving a wide ~9.8m front opening (+Z local) so vehicles drive in cleanly without clipping.
 */
export const WORKSHOP_WALL_OBSTACLES: readonly OrientedBoxObstacle[] = [
  // Back enclosed wall (z = -5.45)
  makeWorkshopWall(0, -5.45, 5.7, 0.34),
  // Left enclosed side wall (x = -5.45)
  makeWorkshopWall(-5.45, 0, 0.34, 5.45),
  // Right enclosed side wall (x = +5.45)
  makeWorkshopWall(5.45, 0, 0.34, 5.45),
  // Front-left & front-right corner pillars leaving ~9.8m wide drive-in opening
  makeWorkshopWall(-5.3, 5.2, 0.42, 0.42),
  makeWorkshopWall(5.3, 5.2, 0.42, 0.42),
];

/** Scenic crest & trail markers placed across the desert for player landmarks and AI bot routes */
export const DUNE_WAYPOINTS: DuneWaypoint[] = [
  { x: -4, z: -42, label: 'First Ridge' },
  { x: 8, z: -92, label: 'Big Red Crest' },
  { x: 58, z: -112, label: 'East Erg Saddle' },
  { x: 92, z: -48, label: 'Sun Spine' },
  { x: 76, z: 32, label: 'South Dune' },
  { x: 34, z: 78, label: 'Golden Bowl' },
  { x: -38, z: 72, label: 'Southern Trail' },
  { x: -84, z: 24, label: 'Leeward Pass' },
  { x: -96, z: -44, label: 'West Ridge' },
  { x: -64, z: -96, label: 'West Bowl' },
  { x: -16, z: -146, label: 'High Erg' },
];

/**
 * Deterministic collidable desert sandstone boulders shared between physics and 3D rendering.
 * Keeps the spawn basin and direct showcase climb corridor clear while scattering solid hazards across dunes.
 */
function buildDesertRocks(): DesertRock[] {
  const rocks: DesertRock[] = [];
  const targetCount = 46;

  for (let i = 0; i < 180 && rocks.length < targetCount; i++) {
    const angle = i * 2.3999632; // Golden angle distribution
    const radius = 32 + ((i * 37) % 192);
    const rx = Math.cos(angle) * radius;
    const rz = Math.sin(angle) * radius;

    // Keep spawn area, stable corral, & main showcase climb corridor clear
    if (Math.hypot(rx, rz) < 30) continue;
    if (Math.hypot(rx - STABLE_ZONE.x, rz - STABLE_ZONE.z) < STABLE_ZONE.radius + 7) continue;
    if (Math.abs(rx - 4) < 16 && rz < 14 && rz > -115) continue;

    // Avoid overlapping waypoint flags
    if (DUNE_WAYPOINTS.some((wp) => Math.hypot(rx - wp.x, rz - wp.z) < 9)) continue;

    const scaleX = 1.45 + ((i * 19) % 10) * 0.24;
    const scaleY = 0.85 + ((i * 13) % 8) * 0.19;
    const scaleZ = 1.35 + ((i * 23) % 10) * 0.23;
    const collRadius = Math.max(scaleX, scaleZ) * 0.86;

    // Ensure rocks don't stack on top of each other
    if (rocks.some((r) => Math.hypot(rx - r.x, rz - r.z) < r.radius + collRadius + 4.5)) {
      continue;
    }

    rocks.push({
      x: rx,
      z: rz,
      y: sampleDuneHeight(rx, rz),
      radius: collRadius,
      scaleX,
      scaleY,
      scaleZ,
      rotY: angle,
      seed: i + 1,
    });
  }

  return rocks;
}

export const DESERT_ROCKS: readonly DesertRock[] = buildDesertRocks();

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Exact 3D slab test for a segment P(t) = O + t*(D - O), t in [0, 1], against an axis-aligned box
 * [-hx, hx] x [minY, maxY] x [-hz, hz]. Returns earliest hit fraction t or null if no hit.
 */
function intersectSegmentAabb(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  hx: number,
  minY: number,
  maxY: number,
  hz: number,
): number | null {
  let tMin = 0;
  let tMax = 1;

  const axes: Array<[number, number, number, number]> = [
    [ox, dx, -hx, hx],
    [oy, dy, minY, maxY],
    [oz, dz, -hz, hz],
  ];

  for (const [o, d, bMin, bMax] of axes) {
    if (Math.abs(d) < 1e-6) {
      if (o < bMin || o > bMax) return null;
    } else {
      let t1 = (bMin - o) / d;
      let t2 = (bMax - o) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return null;
    }
  }

  return tMin >= 0 && tMin <= 1 ? tMin : null;
}

/**
 * Pulls a chase/on-foot camera position cleanly inside the enclosed workshop bay when the ray
 * from the vehicle/player focus point to the desired camera intersects any workshop wall, pillar,
 * or roof slab, preventing wall clipping while keeping the vehicle framed.
 */
export function clampCameraAgainstWorkshop(
  originX: number,
  originY: number,
  originZ: number,
  desiredX: number,
  desiredY: number,
  desiredZ: number,
  margin = 0.52,
): { x: number; y: number; z: number; obstructed: boolean } {
  // Fast spatial reject when both origin and camera are far from the workshop bay
  const midX = (originX + desiredX) * 0.5 - WORKSHOP_ZONE.x;
  const midZ = (originZ + desiredZ) * 0.5 - WORKSHOP_ZONE.z;
  if (midX * midX + midZ * midZ > 625) {
    return { x: desiredX, y: desiredY, z: desiredZ, obstructed: false };
  }

  let bestT = 1.0;
  let obstructed = false;

  // 1. Test against each enclosed workshop wall & front entrance pillar OBB
  for (const box of WORKSHOP_WALL_OBSTACLES) {
    const cosY = Math.cos(box.yaw);
    const sinY = Math.sin(box.yaw);

    const rOx = originX - box.cx;
    const rOz = originZ - box.cz;
    const lOx = rOx * cosY - rOz * sinY;
    const lOz = rOx * sinY + rOz * cosY;

    const rDx = desiredX - box.cx;
    const rDz = desiredZ - box.cz;
    const lDx = rDx * cosY - rDz * sinY;
    const lDz = rDx * sinY + rDz * cosY;

    const hitT = intersectSegmentAabb(
      lOx,
      originY,
      lOz,
      lDx - lOx,
      desiredY - originY,
      lDz - lOz,
      box.halfW + margin,
      -0.6,
      4.95,
      box.halfD + margin,
    );

    if (hitT !== null && hitT < bestT) {
      bestT = hitT;
      obstructed = true;
    }
  }

  // 2. Test against the workshop roof slab (keeps camera cleanly underneath roof inside the bay)
  {
    const cosY = Math.cos(WORKSHOP_ZONE.yaw);
    const sinY = Math.sin(WORKSHOP_ZONE.yaw);

    const rOx = originX - WORKSHOP_ZONE.x;
    const rOz = originZ - WORKSHOP_ZONE.z;
    const lOx = rOx * cosY - rOz * sinY;
    const lOz = rOx * sinY + rOz * cosY;

    const rDx = desiredX - WORKSHOP_ZONE.x;
    const rDz = desiredZ - WORKSHOP_ZONE.z;
    const lDx = rDx * cosY - rDz * sinY;
    const lDz = rDx * sinY + rDz * cosY;

    const roofHitT = intersectSegmentAabb(
      lOx,
      originY,
      lOz,
      lDx - lOx,
      desiredY - originY,
      lDz - lOz,
      WORKSHOP_SLAB_HALF_W + 0.4,
      4.35,
      5.35,
      WORKSHOP_SLAB_HALF_D + 0.4,
    );

    if (roofHitT !== null && roofHitT < bestT) {
      bestT = roofHitT;
      obstructed = true;
    }
  }

  if (!obstructed) {
    return { x: desiredX, y: desiredY, z: desiredZ, obstructed: false };
  }

  // Keep a safe minimum framing distance (~2.4m) so camera never enters the vehicle cabin
  const segLen = Math.hypot(desiredX - originX, desiredY - originY, desiredZ - originZ) || 1;
  const minT = clamp(2.4 / segLen, 0.25, 0.92);
  const safeT = clamp(bestT - margin / segLen * 0.35, minT, 1.0);
  const clampedX = originX + (desiredX - originX) * safeT;
  const clampedZ = originZ + (desiredZ - originZ) * safeT;
  const floorY = sampleDriveableHeight(clampedX, clampedZ);
  const clampedY = Math.max(originY + (desiredY - originY) * safeT, floorY + 0.95);

  return { x: clampedX, y: clampedY, z: clampedZ, obstructed: true };
}
