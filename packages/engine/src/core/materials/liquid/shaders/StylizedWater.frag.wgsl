[WGSL_LIQUID_WORLEY_NOISE]
[WGSL_LIQUID_CAUSTICS]
[WGSL_LIQUID_GLINT]
[WGSL_WATER_EXT_DECL]

// Anti-aliased threshold: replaces a binary step() with a smoothstep ramp whose width tracks the
// local screen-space gradient (fwidth), so hard mask edges de-quantize instead of aliasing. The
// ramp only widens where the underlying value actually varies fast per pixel -- slow gradations
// stay pixel-sharp, which preserves the stylized toon identity (sharp edges, no jaggies/banding).
fn aaStepMask(edge: f32, value: f32, softness: f32) -> f32 {
    let width = max(fwidth(value) * 1.5, softness);
    return smoothstep(edge - width, edge + width, value);
}

@fragment fn fs(i: Out) -> @location(0) vec4<f32> {
    let shallowColor = sRGBToLinear(obj.color.rgb);
    let deepColor = sRGBToLinear(obj.specColor.rgb);
    let edgeColor = sRGBToLinear(obj.matParam6.xyz);
    let edgeSoftness = max(obj.matParam6.w, 0.001);
    let foamDistance = max(obj.matParam1.w, 0.001);

    // styleId map: 0 toon, 1 soft, 2 sparkle, 3 extension (Noir/Oil), 4 dredge, 5 bold
    let styleId = obj.styleB.w;
    let painterly = (styleId > 0.5 && styleId < 2.5) || styleId > 3.5;
    let isToon = styleId < 0.5;
    let isSoft = abs(styleId - 1.0) < 0.5;
    let isSparkle = abs(styleId - 2.0) < 0.5;
    let isExtension = abs(styleId - 3.0) < 0.5;
    let isDredge = abs(styleId - 4.0) < 0.5;
    let isBold = abs(styleId - 5.0) < 0.5;

    let fragPosCoords = vec2<i32>(i.pos.xy);
    let bgDepth = textureLoad(u_opaqueDepthMap, fragPosCoords, 0);

    let near = global.cameraNearFar.x;
    let far = global.cameraNearFar.y;

    let ndcBg = bgDepth * 2.0 - 1.0;
    let linBgDepth = (2.0 * near * far) / (far + near - ndcBg * (far - near));

    let ndcFrag = i.pos.z * 2.0 - 1.0;
    let linFragDepth = (2.0 * near * far) / (far + near - ndcFrag * (far - near));

    let depthDiff = max(linBgDepth - linFragDepth, 0.0);

    // Screen-space Refraction (Masked strictly to depthDiff > 0.0)
    let screenRes = vec2<f32>(textureDimensions(u_opaqueDepthMap));
    let screenUv = i.pos.xy / screenRes;
    let refrDamping = clamp(depthDiff / obj.matParam8.x, 0.0, 1.0); // R5: 0.3m → owned lane
    let distortedUv = screenUv + (worldDirToScreen(vec3f(i.n.x, 0.0, i.n.z)) * obj.matParam0.w * refrDamping);
    let distortedCoords = vec2<i32>(distortedUv * screenRes);
    let distortedBgDepth = textureLoad(u_opaqueDepthMap, distortedCoords, 0);
    let ndcDistortedBg = distortedBgDepth * 2.0 - 1.0;
    let linDistortedBgDepth = (2.0 * near * far) / (far + near - ndcDistortedBg * (far - near));
    let refractionUv = select(screenUv, distortedUv, linDistortedBgDepth > linFragDepth && abs(linDistortedBgDepth - linBgDepth) < obj.matParam8.y); // R5: 0.25m depth-discontinuity guard → owned lane

    // A01: cancel the forward-capture exposure (mirror pattern); identity when post owns the tail.
    let opaqueUnderwaterColor = targetToLinear(textureSample(u_opaqueMap, s, refractionUv).rgb) / max(global.exposure, 0.001);

    // Ground Position Reconstruction for Directional Caustics Projection
    let viewDir = normalize(i.wp - global.viewPos.xyz);
    let groundWorldPos = i.wp + viewDir * depthDiff;
    let groundShadow = sampleDirShadow(groundWorldPos, vec3f(0.0, 1.0, 0.0));

    let causticsDistortionStrength = 0.45;
    let uvCaustics = groundWorldPos.xz + (i.n.xz * causticsDistortionStrength);
    let causticsSpeed = obj.matParam2.z * 0.75;

    let maxCausticsDepth = obj.matParam8.z; // R5: 6.0m caustics cutoff → owned lane
    let causticsFade = 1.0 - smoothstep(0.0, maxCausticsDepth, depthDiff);
    let causticsColor = vec3<f32>(1.0, 0.98, 0.88);
    var finalCaustics = vec3<f32>(0.0);
    var illuminatedUnderwater = opaqueUnderwaterColor;

    if (obj.styleB.w > 0.5) {
        let warpedCaustics = waterDomainWarp(uvCaustics * (obj.matParam2.y * 0.9), obj.time * causticsSpeed);
        let lineSignal = waterCausticLine(warpedCaustics, select(0.18, 0.24, isSoft));
        let causticHalo = select(smoothstep(0.30, 0.55, lineSignal), smoothstep(0.18, 0.65, lineSignal), isSoft);
        let causticCore = select(aaStepMask(0.62, lineSignal, 0.06), smoothstep(0.48, 0.78, lineSignal), isSoft);

        var cyanHalo = select(vec3<f32>(0.0, 0.88, 0.95), vec3<f32>(0.7), isExtension);
        cyanHalo = select(cyanHalo, vec3<f32>(0.08, 0.55, 0.38), isDredge);
        let pureWhite = select(vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(0.92, 1.0, 0.98), isSoft);
        let causticRgb = cyanHalo * (causticHalo * 0.55) + pureWhite * (causticCore * 1.0);

        // Compressed gain: a strong causticStrength brightens the net without clipping to flat cyan
        var causticGain = obj.specColor.a / (1.0 + 0.5 * obj.specColor.a);
        if (isSoft) {
            causticGain *= 3.1;
        } else if (isSparkle) {
            causticGain *= 1.45;
        } else if (isDredge) {
            causticGain *= 0.45;
        }
        let underwaterLuma = dot(opaqueUnderwaterColor, vec3<f32>(0.299, 0.587, 0.114));
        let shadowMask = smoothstep(0.06, 0.24, underwaterLuma) * groundShadow;
        finalCaustics = causticRgb * causticsFade * causticGain * shadowMask;
        illuminatedUnderwater = opaqueUnderwaterColor * mix(vec3<f32>(0.82, 0.92, 0.98), vec3<f32>(1.0), 1.0 - causticCore * 0.45 * shadowMask) + finalCaustics;
    } else {
        let causticsUv1 = uvCaustics * (obj.matParam2.y * 0.85) + vec2<f32>(obj.time * causticsSpeed, obj.time * causticsSpeed * 0.5);
        let causticsUv2 = uvCaustics * (obj.matParam2.y * 1.1) - vec2<f32>(obj.time * causticsSpeed * 0.6, obj.time * causticsSpeed * 0.8);
        let causticsNoise1 = 1.0 - waterCellNoise(causticsUv1);
        let causticsNoise2 = 1.0 - waterCellNoise(causticsUv2);
        let causticsThreshold = 0.42;
        let underwaterLuma = dot(opaqueUnderwaterColor, vec3<f32>(0.299, 0.587, 0.114));
        let shadowMask = smoothstep(0.06, 0.24, underwaterLuma) * groundShadow;
        finalCaustics = vec3<f32>(aaStepMask(causticsThreshold, causticsNoise1 * causticsNoise2, 0.08)) * causticsFade * causticsColor * obj.specColor.a * shadowMask;
        illuminatedUnderwater = opaqueUnderwaterColor + finalCaustics;
    }

    // Parameters from 512-byte ObjectUniforms (obj.matParam0..2)
    let waterAbsorption = obj.matParam0.xyz;
    let washNoise = (waterCellNoise(i.wp.xz * 0.5 + vec2<f32>(obj.time * 0.08, obj.time * 0.04)) - 0.5) * obj.styleA.y;
    let effDepth = max(depthDiff + washNoise * 1.5, 0.0);
    let transmittance = exp(-effDepth * waterAbsorption);
    let tintedSeabed = illuminatedUnderwater * shallowColor;
    // Single Beer-Lambert pass: the seabed is attenuated once by T and the water body's own (deep)
    // colour fills the absorbed share. An outer mix(deep, ..., T) on top squared the attenuation.
    var baseWaterColor = tintedSeabed * transmittance + deepColor * (1.0 - transmittance);

    if (USE_RAMP_LUT) {
        // Ramp LUT (ADR 0026 route a): artist gradient replaces the hard-coded ramp at full weight (end colours reached exactly), no rampSoftness gate.
        const RAMP_LUT_WEIGHT: f32 = 1.0;
        let rampT = clamp(effDepth / obj.matParam8.w, 0.0, 1.0); // R5: 4.0m ramp End → owned lane
        let lutColor = sRGBToLinear(textureSampleLevel(u_rampMap, s, vec2<f32>((rampT * 255.0 + 0.5) / 256.0, 0.5), 0.0).rgb);
        baseWaterColor = mix(baseWaterColor, lutColor, RAMP_LUT_WEIGHT);
    } else if (isToon && obj.styleA.x < 0.1) {
        // Sharp 3-band Wind-Waker cel depth quantization when rampSoftness < 0.1.
        let rampT = clamp(effDepth / obj.matParam8.w, 0.0, 1.0);
        let celMid = mix(shallowColor, deepColor, 0.52) * vec3<f32>(0.92, 1.06, 1.08);
        let b1 = aaStepMask(0.28, rampT, 0.02);
        let b2 = aaStepMask(0.62, rampT, 0.02);
        let celRamp = mix(mix(shallowColor, celMid, b1), deepColor, b2);
        baseWaterColor = mix(baseWaterColor, celRamp, 0.72);
    } else if (obj.styleA.x > 0.05) {
        let rampT = clamp(effDepth / obj.matParam8.w, 0.0, 1.0); // R5: 4.0m ramp End → owned lane
        let midColor = mix(shallowColor, deepColor, 0.5) * vec3<f32>(0.9, 1.1, 1.05);
        var softRamp = mix(shallowColor, midColor, smoothstep(0.0, 0.5, rampT));
        softRamp = mix(softRamp, deepColor, smoothstep(0.4, 1.0, rampT));
        baseWaterColor = mix(baseWaterColor, softRamp, obj.styleA.x * 0.6);
        if (isSoft) {
            baseWaterColor += finalCaustics * 0.45;
        } else if (isSparkle) {
            baseWaterColor += finalCaustics * 0.30;
        }
    }

    let edgeBlend = 1.0 - saturate(depthDiff / edgeSoftness);
    var edgeAmount = 0.6;
    if (painterly) {
        // Painterly styles: weaker, noise-broken edge tint instead of a solid bright border
        edgeAmount = 0.2 * (0.5 + 0.8 * waterCellNoise(i.wp.xz * 1.7 + vec2<f32>(obj.time * 0.05, 0.0)));
    }
    var surfaceColor = mix(baseWaterColor, edgeColor, smoothstep(0.0, 1.0, edgeBlend) * edgeAmount);

    // Dredge murk: heavy abyssal extinction + pulsing jade-emerald subsurface wisps (styleId 4 only)
    let surfaceShadow = sampleDirShadow(i.wp, i.n);
    if (isDredge) {
        let fogColor = mix(shallowColor, deepColor, 0.72) * 0.65;
        let fogAmount = (1.0 - exp(-depthDiff * 2.4)) * 0.92;
        surfaceColor = mix(surfaceColor, fogColor, fogAmount) * mix(0.65, 1.0, surfaceShadow);
        let dredgeWisp1 = 1.0 - waterCellNoise(i.wp.xz * 0.72 + vec2<f32>(sin(obj.time * 0.18), cos(obj.time * 0.14)) * 0.8);
        let dredgeWisp2 = 1.0 - waterCellNoise(i.wp.xz * 1.35 - vec2<f32>(obj.time * 0.08, -obj.time * 0.06));
        let dredgePulse = 0.55 + 0.45 * sin(obj.time * 0.75 + i.wp.x * 0.65 - i.wp.z * 0.55 + dredgeWisp1 * 3.0);
        let dredgeWisp = smoothstep(0.42, 0.82, dredgeWisp1 * dredgeWisp2 * 1.65) * dredgePulse;
        surfaceColor += vec3<f32>(0.06, 0.46, 0.28) * dredgeWisp * (0.25 + 0.75 * fogAmount) * 0.65;
    }

    let camDir = normalize(global.viewPos.xyz - i.wp);
    let fresnel = pow(1.0 - saturate(dot(i.n, camDir)), 4.0);
    if (obj.matParam9.x > 0.0) {
        // Planar reflection (PlanarReflectionNode): the wave slope bends the lookup, Schlick with the
        // water F0 of 0.02 weights it. It replaces the sky tint. The mirror pass is already exposed
        // and the exposure is applied once more below, so it is divided out here.
        let mirrorClip = global.vp * vec4<f32>(i.wp, 1.0);
        let mirrorNdc = mirrorClip.xy / mirrorClip.w;
        let mirrorUv = clamp(
            vec2<f32>(mirrorNdc.x * 0.5 + 0.5, mirrorNdc.y * -0.5 + 0.5) + worldDirToScreen(vec3f(i.n.x, 0.0, i.n.z)) * obj.matParam9.y,
            vec2<f32>(0.001), vec2<f32>(0.999));
        let mirrorLod = clamp(obj.matParam9.z * 7.0, 0.0, 7.0);
        let mirror = targetToLinear(textureSampleLevel(u_reflectionMap, s, mirrorUv, mirrorLod).rgb) / max(global.exposure, 0.001);
        surfaceColor = mix(surfaceColor, mirror, (0.02 + 0.98 * fresnel) * obj.matParam9.x);
    } else {
        let skyColor = vec3<f32>(0.65, 0.85, 1.0);
        let skyFactor = select(0.45, obj.styleB.y, obj.styleB.w > 0.5);
        surfaceColor = mix(surfaceColor, skyColor, fresnel * skyFactor);
    }

    let lightDir = normalize(global.dirLightDir.xyz);
    let halfVector = normalize(lightDir + camDir);
    let nDotH = saturate(dot(i.n, halfVector));
    // Narrow cone: wave slopes are smooth over metres, a wide cone covers ~20 percent of the pool
    let specular = aaStepMask(0.9993, nDotH, 0.0005) * obj.matParam7.x * surfaceShadow;
    surfaceColor += global.dirLightColor.rgb * specular;

    if (obj.styleB.z > 0.0 && !isSparkle) {
        let stepFps = select(8.0, 12.0, isSparkle);
        let glint = waterGlintStar(i.wp.xz * 2.6, obj.time * stepFps, nDotH) * obj.styleB.z * surfaceShadow;
        surfaceColor += vec3<f32>(1.0, 0.92, 0.7) * glint * obj.matParam7.x;
    }

    if (obj.styleA.z > 0.0) {
        var rippleLine: f32;
        if (painterly) {
            // Painterly strokes: lineWidth = stroke thickness 0..1, phase warped by noise, broken up by a patch mask
            let rp = i.wp.xz;
            let rippleWarp = sin(rp.x * 0.7 + obj.time * 0.25) * 1.6 + cos(rp.y * 0.9 - obj.time * 0.2) * 1.3 + (waterCellNoise(rp * 0.6) - 0.5) * 3.0;
            let rippleAngle = 0.6;
            let ripplePhase = sin(dot(rp, vec2<f32>(cos(rippleAngle), sin(rippleAngle))) * 7.0 + rippleWarp * 1.3 + obj.time * 0.8);
            let strokeThreshold = cos(clamp(obj.styleA.w, 0.02, 1.0) * 1.5708);
            let strokePatch = smoothstep(0.2, 0.55, 1.0 - waterCellNoise(rp * 0.5 + vec2<f32>(obj.time * 0.05, 0.0)));
            rippleLine = aaStepMask(strokeThreshold, ripplePhase, 0.06) * strokePatch * obj.styleA.z * (1.0 - smoothstep(0.0, 5.0, depthDiff));
        } else {
            let ripplePattern = sin((i.wp.x + i.wp.z) * obj.styleA.w + obj.time * 1.5);
            rippleLine = aaStepMask(0.75, ripplePattern, 0.05) * obj.styleA.z * (1.0 - smoothstep(0.0, 5.0, depthDiff));
        }
        surfaceColor += edgeColor * rippleLine * 0.5;
    }

    if (isSparkle) {
        // Soft shoulder so saturated cyan keeps a gradient instead of clipping flat
        let sparkleLuma = dot(surfaceColor, vec3<f32>(0.299, 0.587, 0.114));
        surfaceColor = mix(vec3<f32>(sparkleLuma), surfaceColor, 0.92);
        surfaceColor = surfaceColor * 1.1 / (1.0 + 0.3 * surfaceColor);
        // 12 FPS 4-point astroid star glints applied after the tone shoulder for subtle HDR bloom pop.
        // Wide angular envelope lets oblique and top views twinkle clearly past waterGlintStar's 0.76 gate.
        if (obj.styleB.z > 0.0) {
            let stepFps = select(8.0, 12.0, isSparkle);
            let glintEnv = 0.48 + 0.52 * pow(nDotH, 2.5);
            let heroGlint = waterGlintStar(i.wp.xz * 1.25, obj.time * stepFps, 0.96);
            let microGlint = waterGlintStar(i.wp.xz * 2.4 + vec2<f32>(4.1, 7.3), obj.time * stepFps + 3.0, 0.94) * 0.65;
            let glint = (heroGlint + microGlint) * glintEnv * obj.styleB.z * surfaceShadow;
            surfaceColor += vec3<f32>(1.35, 1.28, 0.92) * glint * max(obj.matParam7.x, 0.5) * 2.4;
        }
    }

    let foamColor = sRGBToLinear(obj.matParam1.xyz);
    let foamCutoff = obj.matParam2.x;
    let foamScale = obj.matParam2.y;
    let foamSpeed = obj.matParam2.z;
    let foamSoftness = select(0.06, max(obj.styleB.x, 0.01), obj.styleB.w > 0.5);

    // Shoreline foam (differentiated per styleId; extension styleId 3 remains unchanged)
    let uvFoam1 = i.wp.xz * foamScale + vec2<f32>(obj.time * foamSpeed, obj.time * foamSpeed * 0.4);
    let uvFoam2 = i.wp.xz * (foamScale * 1.4) - vec2<f32>(obj.time * foamSpeed * 0.5, obj.time * foamSpeed * 0.8);
    let noise1 = 1.0 - waterCellNoise(uvFoam1);
    let noise2 = 1.0 - waterCellNoise(uvFoam2);
    let shoreFoamDepthMod = 1.0 - smoothstep(0.0, foamDistance, depthDiff);
    var shoreFoamMask = (noise1 * noise2) * shoreFoamDepthMod;
    if (painterly) {
        // Foam band hugging the shore instead of isolated bubbles; noise only roughens its inner edge
        let bandExp = select(5.0, 2.6, isBold);
        shoreFoamMask = pow(shoreFoamDepthMod, bandExp) * mix(0.35, 1.7, clamp(noise1 * noise2 * 3.0, 0.0, 1.0));
    }

    if (isBold) {
        // Crisp cel wave-crest highlight bands on steep sun-facing slopes.
        let boldSlope = clamp(1.0 - i.n.y, 0.0, 1.0);
        let boldWaveBand = boldSlope * 18.0 + dot(i.n.xz, lightDir.xz) * 1.6 + (noise1 - 0.5) * 0.55;
        let boldCrest = aaStepMask(0.58, boldWaveBand, 0.06);
        surfaceColor = mix(surfaceColor, mix(edgeColor, foamColor, 0.45), boldCrest * 0.55);
    }

    var finalShoreFoam = aaStepMask(foamCutoff, shoreFoamMask, foamSoftness);
    if (isToon) {
        // Crisp double-stepped Wind-Waker graphic shoreline foam.
        let outerRing = aaStepMask(0.55, shoreFoamDepthMod + (noise1 - 0.5) * 0.25, 0.025);
        let innerRing = aaStepMask(0.32, shoreFoamDepthMod, 0.025)
            * (1.0 - aaStepMask(0.50, shoreFoamDepthMod, 0.025))
            * aaStepMask(0.52, noise1 * 0.7 + noise2 * 0.5, 0.03);
        finalShoreFoam = clamp(max(outerRing * 0.92, innerRing * 0.75), 0.0, 1.0);
    } else if (isBold) {
        // Vivid crisp anime shoreline foam with broken graphic inner edge.
        let boldEdge = aaStepMask(foamCutoff * 0.7, shoreFoamMask, 0.03);
        finalShoreFoam = boldEdge * 0.85 * smoothstep(0.22, 0.45, noise1 + 0.3 * noise2);
    } else if (isSoft) {
        // Gentle watercolor shoreline rim.
        finalShoreFoam = finalShoreFoam * 0.48 * smoothstep(0.20, 0.62, noise1 + 0.35 * noise2);
    } else if (isSparkle) {
        // Crisp lacy turquoise-white rim.
        finalShoreFoam = finalShoreFoam * 0.58 * smoothstep(0.24, 0.60, noise1 + 0.35 * noise2);
    } else if (isDredge) {
        // Dark algal scum contact meniscus.
        finalShoreFoam = aaStepMask(foamCutoff * 0.75, shoreFoamMask, 0.04) * 0.78 * smoothstep(0.18, 0.55, noise1 + 0.35 * noise2);
    }

    // Style-specific shoreline foam tinting
    var shoreFoamColor = foamColor;
    if (isDredge) {
        shoreFoamColor = vec3<f32>(0.055, 0.095, 0.04) * mix(0.65, 1.15, noise1);
    } else if (isSparkle) {
        shoreFoamColor = mix(foamColor, vec3<f32>(0.75, 0.98, 1.0), 0.28);
    }
    var finalColor = mix(surfaceColor, shoreFoamColor, finalShoreFoam);

    [WGSL_WATER_EXT_SURFACE]

    finalColor *= global.exposure;
    finalColor = linearToSRGB(finalColor);

    return vec4<f32>(finalColor, 1.0);
}
