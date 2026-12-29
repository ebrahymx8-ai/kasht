import { describe, expect, it } from 'vitest';
import type { TerrainSample } from './terrain.ts';
import {
  DEFAULT_VEHICLE_CONFIG,
  VehiclePhysics,
  type TerrainSampler,
  type VehicleInput,
} from './vehiclePhysics.ts';

const IDLE_INPUT: VehicleInput = { throttle: 0, reverse: 0, steer: 0, brake: false };

function flatSoftSand(softness = 0.85): TerrainSampler {
  return (): TerrainSample => ({
    height: 0,
    normal: { x: 0, y: 1, z: 0 },
    softness,
  });
}

/** Steep uphill dune slope climbing toward -Z */
function steepDuneSampler(slopeGrade = 0.34, softness = 0.92): TerrainSampler {
  // height(z) = -z * slopeGrade (so moving along -Z climbs uphill)
  const len = Math.hypot(0, 1, slopeGrade);
  const normal = { x: 0, y: 1 / len, z: slopeGrade / len };
  return (_x: number, z: number): TerrainSample => ({
    height: -z * slopeGrade,
    normal,
    softness,
  });
}

describe('VehiclePhysics', () => {
  it('decouples simulation via fixedDt accumulator regardless of frame rate', () => {
    const p60 = new VehiclePhysics({ fixedDt: 1 / 120 }, flatSoftSand(0.5));
    const p30 = new VehiclePhysics({ fixedDt: 1 / 120 }, flatSoftSand(0.5));
    const drive: VehicleInput = { throttle: 1, reverse: 0, steer: 0.25, brake: false };

    // Simulate 1.0 second at 60 FPS vs 30 FPS
    for (let i = 0; i < 60; i++) p60.update(1 / 60, drive);
    for (let i = 0; i < 30; i++) p30.update(1 / 30, drive);

    expect(p60.state.position.z).toBeCloseTo(p30.state.position.z, 3);
    expect(p60.state.heading).toBeCloseTo(p30.state.heading, 3);
    expect(p60.state.speedKmh).toBeCloseTo(p30.state.speedKmh, 2);
  });

  it('settles cleanly at static suspension equilibrium with 35 PSI default', () => {
    const physics = new VehiclePhysics({}, flatSoftSand(0.5));
    expect(physics.state.tirePressure).toBe(DEFAULT_VEHICLE_CONFIG.defaultTirePressure);
    expect(physics.state.tirePressure).toBe(35);
    expect(physics.state.diffLock).toBe(false);

    for (let i = 0; i < 120; i++) {
      physics.update(1 / 60, IDLE_INPUT);
    }

    expect(Math.abs(physics.state.velocity.y)).toBeLessThan(0.05);
    for (const load of physics.state.wheelLoads) {
      expect(load).toBeGreaterThan(0.85);
      expect(load).toBeLessThan(1.15);
    }
  });

  it('sinks less and floats/accelerates better on soft sand at lower tire pressure', () => {
    const highPsi = new VehiclePhysics({}, flatSoftSand(0.95));
    const lowPsi = new VehiclePhysics({}, flatSoftSand(0.95));

    highPsi.setTirePressure(38);
    lowPsi.setTirePressure(12);

    const drive: VehicleInput = { throttle: 1, reverse: 0, steer: 0, brake: false };
    for (let i = 0; i < 150; i++) {
      highPsi.update(1 / 60, drive);
      lowPsi.update(1 / 60, drive);
    }

    const avgSinkHigh = highPsi.state.wheelSinks.reduce((a, b) => a + b, 0) / 4;
    const avgSinkLow = lowPsi.state.wheelSinks.reduce((a, b) => a + b, 0) / 4;

    expect(avgSinkLow).toBeLessThan(avgSinkHigh * 0.5);
    expect(lowPsi.state.speedKmh).toBeGreaterThan(highPsi.state.speedKmh);
  });

  it('triggers sidewall flex & heat warning when driving fast at low PSI', () => {
    const lowPsiFast = new VehiclePhysics({}, flatSoftSand(0.45));
    lowPsiFast.setTirePressure(12);

    const drive: VehicleInput = { throttle: 1, reverse: 0, steer: 0, brake: false };
    for (let i = 0; i < 360; i++) {
      lowPsiFast.update(1 / 60, drive);
    }

    expect(lowPsiFast.state.speedKmh).toBeGreaterThan(55);
    expect(lowPsiFast.state.tireHeat).toBeGreaterThan(0.15);
    expect(lowPsiFast.state.sidewallWarning).toBe(true);
  });

  it('builds bogging drag on steep dunes with low momentum & high PSI, and recovers better with diffLock + low PSI', () => {
    const steepSampler = steepDuneSampler(0.35, 0.94);

    // High PSI, open diff, starting from standstill on a steep soft dune
    const openHighPsi = new VehiclePhysics({}, steepSampler);
    openHighPsi.setTirePressure(38);
    openHighPsi.setDiffLock(false);

    // Low PSI + DiffLock engaged on the exact same steep dune
    const lockedLowPsi = new VehiclePhysics({}, steepSampler);
    lockedLowPsi.setTirePressure(14);
    lockedLowPsi.setDiffLock(true);

    const climb: VehicleInput = { throttle: 1, reverse: 0, steer: 0, brake: false };
    for (let i = 0; i < 240; i++) {
      openHighPsi.update(1 / 60, climb);
      lockedLowPsi.update(1 / 60, climb);
    }

    // Open-diff + high PSI bogs significantly
    expect(openHighPsi.state.bogging).toBeGreaterThan(0.25);
    // Diff OFF = RWD only (front wheels free-rolling without powered wheelspin; rear wheels powered)
    expect(openHighPsi.state.wheelDriven).toEqual([false, false, true, true]);
    const openPassiveFrontOmega = openHighPsi.state.forwardSpeed / openHighPsi.config.wheelRadius;
    expect(Math.abs(openHighPsi.state.wheelAngularVel[0] - openPassiveFrontOmega)).toBeLessThan(0.35);
    expect(openHighPsi.state.wheelSlip[2]).toBeGreaterThan(openHighPsi.state.wheelSlip[0] + 0.15);

    // Locked + aired down experiences much less bogging, engages all 4 wheels, and climbs much further (-Z is uphill)
    expect(lockedLowPsi.state.wheelDriven).toEqual([true, true, true, true]);
    const lockedGroundOmega = lockedLowPsi.state.forwardSpeed / lockedLowPsi.config.wheelRadius;
    expect(lockedLowPsi.state.wheelAngularVel[0]).toBeGreaterThan(lockedGroundOmega + 1.0);
    expect(lockedLowPsi.state.wheelSlip[0]).toBeGreaterThan(0.15);
    expect(lockedLowPsi.state.bogging).toBeLessThan(openHighPsi.state.bogging);
    expect(lockedLowPsi.state.position.z).toBeLessThan(openHighPsi.state.position.z - 5);
  });

  it('produces visible body roll during cornering and pitch response on throttle/brake', () => {
    const physics = new VehiclePhysics({}, flatSoftSand(0.5));
    const accelLeft: VehicleInput = { throttle: 1, reverse: 0, steer: 0.9, brake: false };

    let maxAbsRoll = 0;
    let maxPitch = -Infinity;
    for (let i = 0; i < 120; i++) {
      physics.update(1 / 60, accelLeft);
      maxAbsRoll = Math.max(maxAbsRoll, Math.abs(physics.state.roll));
      maxPitch = Math.max(maxPitch, physics.state.pitch);
    }

    expect(maxAbsRoll).toBeGreaterThan(0.015);
    expect(maxPitch).toBeGreaterThan(0.01);

    // Hard brake should dive the nose (reduce pitch)
    const pitchBeforeBrake = physics.state.pitch;
    let minPitch = pitchBeforeBrake;
    for (let i = 0; i < 30; i++) {
      physics.update(1 / 60, { throttle: 0, reverse: 0, steer: 0, brake: true });
      minPitch = Math.min(minPitch, physics.state.pitch);
    }
    expect(minPitch).toBeLessThan(pitchBeforeBrake);
  });

  it('builds rockMomentum via alternating R/D reversals to escape heavy bogging vs single-gear spinning', () => {
    const softBowl = steepDuneSampler(0.24, 0.94);

    // Prepare two identically heavily bogged vehicles (aired down + diffLock engaged for breakout)
    const singleGear = new VehiclePhysics({}, softBowl);
    const rockingRig = new VehiclePhysics({}, softBowl);
    for (const rig of [singleGear, rockingRig]) {
      rig.setTirePressure(14);
      rig.setDiffLock(true);
      rig.state.bogging = 0.88;
    }

    const fwd: VehicleInput = { throttle: 1, reverse: 0, steer: 0, brake: false };
    const rev: VehicleInput = { throttle: 0, reverse: 1, steer: 0, brake: false };

    // Rig A: blindly holds forward throttle continuously for 3.6s
    for (let i = 0; i < 216; i++) {
      singleGear.update(1 / 60, fwd);
    }

    // Rig B: alternates R <-> D (3 clean reversals with brief pause) then surges forward
    for (let i = 0; i < 24; i++) rockingRig.update(1 / 60, rev);
    for (let i = 0; i < 6; i++) rockingRig.update(1 / 60, IDLE_INPUT);
    for (let i = 0; i < 24; i++) rockingRig.update(1 / 60, fwd);
    for (let i = 0; i < 6; i++) rockingRig.update(1 / 60, IDLE_INPUT);
    for (let i = 0; i < 24; i++) rockingRig.update(1 / 60, rev);
    for (let i = 0; i < 6; i++) rockingRig.update(1 / 60, IDLE_INPUT);
    for (let i = 0; i < 126; i++) rockingRig.update(1 / 60, fwd);

    expect(singleGear.state.bogRockState.reversals).toBe(0);
    expect(singleGear.state.bogRockState.singleGearSpinSec).toBeGreaterThan(1.0);
    expect(rockingRig.state.bogRockState.reversals).toBeGreaterThanOrEqual(2);
    expect(rockingRig.state.bogging).toBeLessThan(singleGear.state.bogging - 0.15);
  });

  it('increases mud-rut drag and bogging under rain wetness while staying zero-bog inside workshop', () => {
    const wetDune = steepDuneSampler(0.18, 0.85);
    const dryRig = new VehiclePhysics({}, wetDune);
    const wetRig = new VehiclePhysics({}, wetDune);
    dryRig.setTirePressure(26);
    wetRig.setTirePressure(26);

    const climb: VehicleInput = { throttle: 1, reverse: 0, steer: 0, brake: false };
    for (let i = 0; i < 60; i++) {
      dryRig.setWeatherEffects(0, 0, 0, 0);
      wetRig.setWeatherEffects(0, 0, 0, 1.0);
      dryRig.update(1 / 60, climb);
      wetRig.update(1 / 60, climb);
    }

    expect(wetRig.state.bogging).toBeGreaterThan(dryRig.state.bogging);
    expect(wetRig.state.speedKmh).toBeLessThan(dryRig.state.speedKmh);

    // Concrete workshop surface (softness <= 0.05) stays completely free of bogging even in heavy rain
    const workshopRig = new VehiclePhysics({}, flatSoftSand(0.0));
    workshopRig.setTirePressure(38);
    workshopRig.setWeatherEffects(0, 0, 1.0, 1.0);
    for (let i = 0; i < 90; i++) {
      workshopRig.update(1 / 60, climb);
    }
    expect(workshopRig.state.bogging).toBe(0);
    expect(workshopRig.state.bogRockState.active).toBe(false);
  });
});
