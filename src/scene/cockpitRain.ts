import * as THREE from 'three';
import { clamp } from '../lib/terrain.ts';
import type { VehicleCabinLayout } from './cabinOccupant.ts';

export interface CockpitAndRainRig {
  group: THREE.Group;
  /** Local driver eye position inside stagedGroup space (clear of roof, pillars, headrest & dash) */
  eyeLocalPos: THREE.Vector3;
  /** Updates wiper sweep, windshield raindrop shader, steering wheel rotation, and interior visibility */
  update(
    dt: number,
    elapsedSeconds: number,
    steerAngle: number,
    wetness: number,
    rainActive: number,
    isCockpitView: boolean,
    headlightsOn: boolean,
    nightFactor: number,
  ): void;
  dispose(): void;
}

/**
 * Computes safe driver eye-point and windshield plane geometry inside any vehicle's normalized
 * bounds (`2021_ram_1500_trx.glb`, Land Cruiser, Defender, Range Rover, SUV 4x4, or fallback).
 */
function computeWindshieldAndEye(
  finalBounds: THREE.Box3,
  cabinGlassBox: THREE.Box3 | null,
  cabinLayout: VehicleCabinLayout,
): {
  eyeLocalPos: THREE.Vector3;
  wsPos: THREE.Vector3;
  wsWidth: number;
  wsHeight: number;
  wsRakeRad: number;
} {
  const size = finalBounds.getSize(new THREE.Vector3());
  const center = finalBounds.getCenter(new THREE.Vector3());
  const seat0 = cabinLayout.seats[0];

  const hasValidGlass =
    cabinGlassBox !== null &&
    !cabinGlassBox.isEmpty() &&
    cabinGlassBox.max.y > finalBounds.min.y + size.y * 0.55;
  const glassSize = hasValidGlass ? cabinGlassBox.getSize(new THREE.Vector3()) : null;

  // Driver eye anchor: aligned laterally with seat 0 (LHD -X), safely below roof ceiling & forward of headrest
  const eyeX = seat0.position.x;
  const eyeY = clamp(
    Math.min(cabinLayout.cabinCeilingY - 0.145, seat0.position.y + 0.62 * seat0.scale),
    finalBounds.min.y + size.y * 0.62,
    cabinLayout.cabinCeilingY - 0.13,
  );
  const eyeZ = seat0.position.z - 0.14;

  // Windshield plane: positioned cleanly ahead of the driver & dashboard, sloping up to the roof header
  const wsBottomY = clamp(
    Math.min(eyeY - 0.26, finalBounds.min.y + size.y * 0.62),
    finalBounds.min.y + size.y * 0.5,
    cabinLayout.cabinCeilingY - 0.34,
  );
  const wsTopY = clamp(cabinLayout.cabinCeilingY - 0.025, wsBottomY + 0.34, finalBounds.max.y - 0.03);
  const wsHeight = Math.max(0.46, (wsTopY - wsBottomY) * 1.18);
  const wsWidth = clamp(
    (hasValidGlass && glassSize ? glassSize.x : size.x * 0.8) * 0.84,
    1.18,
    1.56,
  );

  // Windshield center Z sits cleanly between front edge of cabin glass and driver eye
  const rawFrontGlassZ =
    hasValidGlass && cabinGlassBox
      ? cabinGlassBox.min.z + Math.min(0.28, (glassSize?.z ?? 1.2) * 0.13)
      : eyeZ - 0.72;
  const wsCenterZ = Math.min(eyeZ - 0.58, Math.max(finalBounds.min.z + size.z * 0.18, rawFrontGlassZ));
  const wsCenterY = (wsBottomY + wsTopY) * 0.5;
  const wsRakeRad = 0.52; // ~30 deg rearward windshield rake from cowl up to roof header

  return {
    eyeLocalPos: new THREE.Vector3(eyeX, eyeY, eyeZ),
    wsPos: new THREE.Vector3(center.x, wsCenterY, wsCenterZ),
    wsWidth,
    wsHeight,
    wsRakeRad,
  };
}

/**
 * Builds the vehicle's synchronized windshield rain-film shader, twin 3D sweeping wiper arms,
 * and cockpit steering wheel (rotating with steering input) for crisp exterior & interior views.
 */
export function buildCockpitAndRainRig(
  finalBounds: THREE.Box3,
  cabinGlassBox: THREE.Box3 | null,
  cabinLayout: VehicleCabinLayout,
  nativeSteeringNode: THREE.Object3D | null,
  hasDetailedCabinInsert: boolean,
): CockpitAndRainRig {
  const group = new THREE.Group();
  group.name = '__cockpit_rain_rig__';

  const layout = computeWindshieldAndEye(finalBounds, cabinGlassBox, cabinLayout);
  const disposables: Array<{ dispose(): void }> = [];

  // 1. Animated Windshield Rain Droplets, Gravity Streaks & Synchronized Wiper Clearing Arc Shader
  const wsUniforms = {
    uTime: { value: 0 },
    uWetness: { value: 0 },
    uRainActive: { value: 0 },
    uWiperAngle: { value: 0 }, // 0..1 sweep phase
    uWiperSweepDir: { value: 1 },
    uIsInterior: { value: 0 },
    uNightFactor: { value: 0 },
    uHeadlightsOn: { value: 0 },
  };

  // Gently curved windshield rain-film plane matching vehicle rake (visible from BOTH exterior & interior)
  const wsGeo = new THREE.PlaneGeometry(layout.wsWidth, layout.wsHeight, 12, 4);
  const wsPosAttr = wsGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < wsPosAttr.count; i++) {
    const lx = wsPosAttr.getX(i);
    const nx = lx / Math.max(0.1, layout.wsWidth * 0.5);
    // Subtle wrap-around automotive windshield curvature (+Z bows backward at the A-pillars)
    wsPosAttr.setZ(i, nx * nx * 0.07);
  }
  wsPosAttr.needsUpdate = true;

  const wsMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
    uniforms: wsUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWetness;
      uniform float uRainActive;
      uniform float uWiperAngle;
      uniform float uWiperSweepDir;
      uniform float uIsInterior;
      uniform float uNightFactor;
      uniform float uHeadlightsOn;
      varying vec2 vUv;

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      // Procedural falling raindrop bead + trailing streak layer
      float rainDropLayer(vec2 uv, float t, float scaleX, float scaleY) {
        vec2 aspect = vec2(scaleX, scaleY);
        vec2 st = uv * aspect;
        float colShift = hash21(vec2(floor(st.x), 1.7)) * 6.2831;
        st.y += t * (0.55 + 0.45 * fract(colShift));

        vec2 id = floor(st);
        vec2 gv = fract(st) - 0.5;
        float rnd = hash21(id);

        float x = (rnd - 0.5) * 0.62 + sin(st.y * 2.2 + colShift) * 0.08;
        float y = -sin(t * (1.2 + rnd) + colShift) * 0.34;
        vec2 dropPos = (gv - vec2(x, y)) / vec2(1.0, 0.58);
        float drop = smoothstep(0.24, 0.04, length(dropPos));

        // Vertical water streak trail behind sliding droplet
        float trailDist = abs(gv.x - x);
        float trailY = clamp((gv.y - y) * 1.4, 0.0, 1.0);
        float trail = smoothstep(0.11, 0.015, trailDist) * smoothstep(0.0, 0.14, trailY) * (1.0 - smoothstep(0.25, 0.95, trailY)) * 0.62;

        // Static beaded droplets clinging to damp glass
        vec2 beadPos = (gv - vec2(fract(rnd * 17.3) - 0.5, fract(rnd * 31.7) - 0.5) * 0.72);
        float bead = smoothstep(0.11, 0.025, length(beadPos)) * 0.65;

        return clamp(drop + trail + bead, 0.0, 1.0);
      }

      // Evaluates a single pivoting wiper clearing fan (returns 0 = freshly wiped clear, 1 = wet/unwiped)
      float wiperWetMask(vec2 uv, vec2 pivot, float bladeLen, float sweepNorm) {
        vec2 d = uv - pivot;
        float r = length(d);
        if (r > bladeLen || r < 0.06 || d.y < 0.0) return 1.0;

        // Angle from right-horizontal (0 rad) to left-horizontal (PI rad), mapped to 0.14..0.88 * PI
        float ang = atan(d.y, d.x);
        float minA = 0.16;
        float maxA = 2.62;
        float bladeA = mix(minA, maxA, sweepNorm);

        // Soft outer radial edge of the wiper arc
        float arcEdge = smoothstep(bladeLen, bladeLen - 0.045, r) * smoothstep(0.06, 0.11, r);

        // Angular distance behind the moving wiper blade (freshly cleared directly behind blade, re-wets slowly)
        float behindDist = uWiperSweepDir > 0.0
          ? clamp((bladeA - ang) / (maxA - minA), 0.0, 1.0)
          : clamp((ang - bladeA) / (maxA - minA), 0.0, 1.0);
        float isBehind = uWiperSweepDir > 0.0
          ? smoothstep(bladeA + 0.03, bladeA - 0.02, ang)
          : smoothstep(bladeA - 0.03, bladeA + 0.02, ang);

        float cleared = mix(0.18 + 0.55 * behindDist, 0.86, 1.0 - isBehind);
        return mix(1.0, cleared, arcEdge);
      }

      void main() {
        float wet = clamp(uWetness, 0.0, 1.0);
        if (wet < 0.015) discard;

        // Soft border feather so windshield rain mesh never shows harsh quad edges
        float borderX = smoothstep(0.0, 0.06, vUv.x) * smoothstep(1.0, 0.94, vUv.x);
        float borderY = smoothstep(0.0, 0.07, vUv.y) * smoothstep(1.0, 0.93, vUv.y);
        float borderMask = borderX * borderY;

        float t = uTime * (0.45 + 0.85 * clamp(uRainActive, 0.0, 1.0));
        float dropsA = rainDropLayer(vUv, t, 14.0, 5.5);
        float dropsB = rainDropLayer(vUv + vec2(0.37, 0.21), t * 0.72, 23.0, 9.0);
        float beads = clamp(dropsA * 0.75 + dropsB * 0.6, 0.0, 1.0);

        // Combined twin-wiper clearing arcs (driver left & passenger right pivots at cowl base)
        float wLeft = wiperWetMask(vUv, vec2(0.24, 0.01), 0.78, uWiperAngle);
        float wRight = wiperWetMask(vUv, vec2(0.72, 0.01), 0.76, uWiperAngle);
        float wipeFactor = min(wLeft, wRight);

        // Crisp droplets & streaks with ZERO milky white sheet wash (center wiper arc stays razor-clear!)
        float rainDensity = beads * mix(0.1, 1.0, wipeFactor);
        float waterFilm = (0.006 + 0.018 * wipeFactor) * wet * (1.0 - uIsInterior * 0.55);
        float alpha = (rainDensity * (0.38 + uIsInterior * 0.06) + waterFilm) * wet * borderMask;
        if (alpha < 0.008) discard;

        // Subtle crisp droplet refraction highlight (no blown-out white wash at night or in cockpit)
        vec3 dayGlint = mix(vec3(0.48, 0.58, 0.68), vec3(0.86, 0.91, 0.96), beads);
        vec3 nightGlint = mix(vec3(0.18, 0.24, 0.34), vec3(0.68, 0.74, 0.82), beads * (0.35 + uHeadlightsOn * 0.45));
        vec3 col = mix(dayGlint, nightGlint, clamp(uNightFactor * 0.85, 0.0, 0.85));

        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.46));
      }
    `,
  });

  const wsPivot = new THREE.Group();
  wsPivot.position.copy(layout.wsPos);
  wsPivot.rotation.x = layout.wsRakeRad;
  group.add(wsPivot);

  const wsRainMesh = new THREE.Mesh(wsGeo, wsMat);
  wsRainMesh.name = 'windshield_rain_film';
  wsRainMesh.renderOrder = 4;
  wsRainMesh.frustumCulled = false;
  wsRainMesh.visible = false;
  wsPivot.add(wsRainMesh);
  disposables.push(wsGeo, wsMat);

  // 2. Twin Articulated 3D Windshield Wiper Arms + Rubber Blades mounted along the cowl base
  const wiperMat = new THREE.MeshStandardMaterial({
    color: '#17191c',
    roughness: 0.45,
    metalness: 0.38,
  });
  const armLen = layout.wsHeight * 0.68;
  const bladeLen = layout.wsHeight * 0.54;
  const wiperArmGeo = new THREE.BoxGeometry(armLen, 0.014, 0.016);
  wiperArmGeo.translate(armLen * 0.5, 0, 0);
  const wiperBladeGeo = new THREE.BoxGeometry(bladeLen, 0.018, 0.022);
  wiperBladeGeo.translate(armLen * 0.56, 0, -0.006);
  disposables.push(wiperMat, wiperArmGeo, wiperBladeGeo);

  const buildWiperPivot = (localX: number): THREE.Group => {
    const p = new THREE.Group();
    p.position.set(localX, -layout.wsHeight * 0.48, -0.02);
    const arm = new THREE.Mesh(wiperArmGeo, wiperMat);
    const blade = new THREE.Mesh(wiperBladeGeo, wiperMat);
    arm.frustumCulled = false;
    blade.frustumCulled = false;
    p.add(arm, blade);
    wsPivot.add(p);
    return p;
  };

  const leftWiperPivot = buildWiperPivot(-layout.wsWidth * 0.26);
  const rightWiperPivot = buildWiperPivot(layout.wsWidth * 0.22);

  // 3. Sculpted Cockpit 3-Spoke Steering Wheel (shown cleanly in cockpit mode when no native GLB steering node exists)
  const cockpitWheelGroup = new THREE.Group();
  cockpitWheelGroup.name = 'cockpit_steering_wheel_mount';
  cockpitWheelGroup.position.set(
    layout.eyeLocalPos.x,
    layout.eyeLocalPos.y - 0.29,
    layout.eyeLocalPos.z - 0.43,
  );
  cockpitWheelGroup.rotation.x = 0.36;
  group.add(cockpitWheelGroup);

  const steeringSpinPivot = new THREE.Group();
  cockpitWheelGroup.add(steeringSpinPivot);

  const wheelLeatherMat = new THREE.MeshStandardMaterial({
    color: '#1c1d20',
    roughness: 0.52,
    metalness: 0.12,
  });
  const spokeMetalMat = new THREE.MeshStandardMaterial({
    color: '#8e959e',
    roughness: 0.28,
    metalness: 0.78,
  });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: '#e6a83e',
    roughness: 0.4,
    metalness: 0.15,
  });
  const dashHoodMat = new THREE.MeshStandardMaterial({
    color: '#181a1e',
    roughness: 0.62,
    metalness: 0.08,
  });
  const gaugeGlowMat = new THREE.MeshStandardMaterial({
    color: '#102230',
    emissive: '#38bdf8',
    emissiveIntensity: 0.55,
    roughness: 0.22,
    metalness: 0.2,
  });

  const rimGeo = new THREE.TorusGeometry(0.165, 0.021, 10, 28);
  const rimMesh = new THREE.Mesh(rimGeo, wheelLeatherMat);
  steeringSpinPivot.add(rimMesh);

  // Top desert-gold 12-o'clock centering marker so steering rotation is unmistakably clear in cockpit view!
  const topStripeGeo = new THREE.TorusGeometry(0.165, 0.0225, 8, 8, 0.22);
  const topStripe = new THREE.Mesh(topStripeGeo, stripeMat);
  topStripe.rotation.z = Math.PI * 0.5 - 0.11;
  steeringSpinPivot.add(topStripe);

  const hubGeo = new THREE.CylinderGeometry(0.058, 0.064, 0.042, 16);
  hubGeo.rotateX(Math.PI / 2);
  const hubMesh = new THREE.Mesh(hubGeo, wheelLeatherMat);
  steeringSpinPivot.add(hubMesh);

  const emblemGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.046, 12);
  emblemGeo.rotateX(Math.PI / 2);
  const emblemMesh = new THREE.Mesh(emblemGeo, spokeMetalMat);
  steeringSpinPivot.add(emblemMesh);

  // Three sporty metallic spokes (left, right, bottom)
  const spokeGeo = new THREE.BoxGeometry(0.13, 0.024, 0.016);
  const spokeL = new THREE.Mesh(spokeGeo, spokeMetalMat);
  spokeL.position.set(-0.085, -0.01, -0.004);
  spokeL.rotation.z = 0.12;
  const spokeR = new THREE.Mesh(spokeGeo, spokeMetalMat);
  spokeR.position.set(0.085, -0.01, -0.004);
  spokeR.rotation.z = -0.12;
  const spokeB = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.12, 0.016), spokeMetalMat);
  spokeB.position.set(0, -0.095, -0.004);
  steeringSpinPivot.add(spokeL, spokeR, spokeB);

  // Steering column shroud + instrument binnacle behind the wheel (visible cleanly in cockpit mode)
  const colGeo = new THREE.CylinderGeometry(0.044, 0.052, 0.22, 12);
  colGeo.rotateX(Math.PI / 2);
  const colMesh = new THREE.Mesh(colGeo, dashHoodMat);
  colMesh.position.set(0, -0.01, -0.12);
  cockpitWheelGroup.add(colMesh);

  const gaugeGeo = new THREE.PlaneGeometry(0.24, 0.085);
  const gaugeMesh = new THREE.Mesh(gaugeGeo, gaugeGlowMat);
  gaugeMesh.position.set(0, 0.055, -0.18);
  cockpitWheelGroup.add(gaugeMesh);

  cockpitWheelGroup.traverse((n) => {
    n.frustumCulled = false;
  });

  disposables.push(
    wheelLeatherMat,
    spokeMetalMat,
    stripeMat,
    dashHoodMat,
    gaugeGlowMat,
    rimGeo,
    topStripeGeo,
    hubGeo,
    emblemGeo,
    spokeGeo,
    spokeB.geometry,
    colGeo,
    gaugeGeo,
  );

  const nativeBaseQuat = nativeSteeringNode ? nativeSteeringNode.quaternion.clone() : null;
  const tmpSteerQuat = new THREE.Quaternion();
  const zAxis = new THREE.Vector3(0, 0, 1);

  let wiperCyclePhase = 0;
  let prevSweep = 0;

  return {
    group,
    eyeLocalPos: layout.eyeLocalPos,
    update(
      dt: number,
      elapsedSeconds: number,
      steerAngle: number,
      wetness: number,
      rainActive: number,
      isCockpitView: boolean,
      headlightsOn: boolean,
      nightFactor: number,
    ) {
      const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
      const clampedWet = clamp(wetness, 0, 1);
      const clampedRain = clamp(rainActive, 0, 1);

      // 1. Rotate steering wheel smoothly with steering input (+steerAngle = turn left = +Z CCW looking -Z)
      const wheelRot = clamp(steerAngle * 3.85, -2.4, 2.4);
      steeringSpinPivot.rotation.z = wheelRot;

      if (nativeSteeringNode && nativeBaseQuat) {
        tmpSteerQuat.setFromAxisAngle(zAxis, wheelRot);
        nativeSteeringNode.quaternion.copy(nativeBaseQuat).multiply(tmpSteerQuat);
      }

      // Show our crisp cockpit steering wheel whenever in cockpit view and no native steering wheel exists
      // (or when vehicle uses the procedural cabin insert)
      cockpitWheelGroup.visible =
        isCockpitView && (!nativeSteeringNode || hasDetailedCabinInsert);
      gaugeGlowMat.emissiveIntensity = headlightsOn || nightFactor > 0.35 ? 0.92 : 0.42;

      // 2. Drive synchronized 3D windshield wipers + rain-clearing arc shader during مطر / wet glass
      const wipersNeedSweep = clampedRain > 0.05 || clampedWet > 0.14;
      if (wipersNeedSweep) {
        const speed = 1.65 + clampedRain * 1.45;
        wiperCyclePhase += safeDt * speed;
      } else {
        // Park wiper arms smoothly back to horizontal rest along the cowl
        const mod = wiperCyclePhase % (Math.PI * 2);
        if (mod > 0.04 && mod < Math.PI * 2 - 0.04) {
          wiperCyclePhase += safeDt * 2.4;
          if (wiperCyclePhase % (Math.PI * 2) < mod) {
            wiperCyclePhase = 0;
          }
        } else {
          wiperCyclePhase = 0;
        }
      }

      const sweepNorm = wipersNeedSweep || wiperCyclePhase > 0.01 ? 0.5 - 0.5 * Math.cos(wiperCyclePhase) : 0;
      const sweepDir = sweepNorm >= prevSweep ? 1 : -1;
      prevSweep = sweepNorm;

      // Sweep both 3D blades across ~118 deg arc (0.14 rad parked -> 2.18 rad full sweep)
      const bladeAngle = 0.14 + sweepNorm * 2.04;
      leftWiperPivot.rotation.z = bladeAngle;
      rightWiperPivot.rotation.z = bladeAngle;

      // Update windshield rain-film shader uniforms
      const showRainFilm = clampedWet > 0.015;
      wsRainMesh.visible = showRainFilm;
      if (showRainFilm) {
        wsUniforms.uTime.value = elapsedSeconds;
        wsUniforms.uWetness.value = clampedWet;
        wsUniforms.uRainActive.value = clampedRain;
        wsUniforms.uWiperAngle.value = sweepNorm;
        wsUniforms.uWiperSweepDir.value = sweepDir;
        wsUniforms.uIsInterior.value = isCockpitView ? 1.0 : 0.0;
        wsUniforms.uNightFactor.value = clamp(nightFactor, 0, 1);
        wsUniforms.uHeadlightsOn.value = headlightsOn ? 1.0 : 0.0;
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
