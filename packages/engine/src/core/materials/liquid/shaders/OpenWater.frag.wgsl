[WGSL_LIQUID_WORLEY_NOISE]

@fragment fn fs(i: Out) -> @location(0) vec4<f32> {
    let waterColor = sRGBToLinear(obj.color.rgb);
    let deepWaterColor = sRGBToLinear(obj.specColor.rgb);

    let edgeColor = obj.matParam6.xyz;
    let edgeSoftness = max(obj.matParam6.w, 0.001);
    // Parameters unpacked from 512-byte ObjectUniforms (obj.matParam0..2)
    let waterAbsorption = obj.matParam0.xyz;
    let refractionStrength = obj.matParam0.w;
    let foamColor = sRGBToLinear(obj.matParam1.xyz);
    let foamDistance = max(obj.matParam1.w, 0.001);
    let foamCutoff = obj.matParam2.x;
    let foamNoiseScale = obj.matParam2.y;
    let foamNoiseSpeed = obj.matParam2.z;

    let fragPosCoords = vec2<i32>(i.pos.xy);
    let bgDepth = textureLoad(u_opaqueDepthMap, fragPosCoords, 0);

    let near = global.cameraNearFar.x;
    let far = global.cameraNearFar.y;

    let ndcBg = bgDepth * 2.0 - 1.0;
    let linBgDepth = (2.0 * near * far) / (far + near - ndcBg * (far - near));

    let ndcFrag = i.pos.z * 2.0 - 1.0;
    let linFragDepth = (2.0 * near * far) / (far + near - ndcFrag * (far - near));

    let depthDiff = max(linBgDepth - linFragDepth, 0.0);

    // Subtle 2-layer procedural capillary micro-normal perturbation (~0.045) for crisp dappled
    // sunlight specular and planar reflection breakup with zero extra texture fetches.
    let capT = obj.time * (0.9 + foamNoiseSpeed * 0.6);
    let cp1 = i.wp.xz;
    let cw1 = cos(dot(cp1, vec2<f32>(6.8, 4.7)) + capT * 1.4 + sin(cp1.y * 2.1 - capT * 0.7) * 0.8);
    let cw2 = cos(dot(cp1, vec2<f32>(-4.2, 7.6)) - capT * 1.2 + sin(cp1.x * 2.5 + capT * 0.6) * 0.8);
    let cw3 = cos(dot(cp1, vec2<f32>(11.3, -10.8)) + capT * 2.1 + sin(cp1.x * 3.7 + cp1.y * 2.9) * 0.6);
    let cw4 = cos(dot(cp1, vec2<f32>(-9.6, -12.4)) - capT * 1.85);
    let capGrad = vec2<f32>(
        cw1 * 0.55 - cw2 * 0.35 + cw3 * 0.42 - cw4 * 0.34,
        cw1 * 0.38 + cw2 * 0.60 - cw3 * 0.40 - cw4 * 0.44
    );
    let surfN = normalize(i.n + vec3<f32>(capGrad.x, 0.0, capGrad.y) * 0.045);

    // Screen-space refraction: distort the sample point by the wave normal's horizontal components.
    // If the distorted sample lands in front of the water surface, fall back to the undistorted texel.
    let screenRes = vec2<f32>(textureDimensions(u_opaqueDepthMap));
    let screenUv = i.pos.xy / screenRes;
    let refrDamping = clamp(depthDiff / obj.matParam7.x, 0.0, 1.0); // R5: 0.3m refraction depth → lane
    let distortedUv = screenUv + (worldDirToScreen(vec3f(surfN.x, 0.0, surfN.z)) * refractionStrength * refrDamping);
    let distortedCoords = vec2<i32>(distortedUv * screenRes);
    let distortedBgDepth = textureLoad(u_opaqueDepthMap, distortedCoords, 0);
    let ndcDistortedBg = distortedBgDepth * 2.0 - 1.0;
    let linDistortedBgDepth = (2.0 * near * far) / (far + near - ndcDistortedBg * (far - near));
    let refractionUv = select(screenUv, distortedUv, linDistortedBgDepth > linFragDepth);

    // A01: cancel the forward-capture exposure (mirror pattern below); identity when post owns the
    // tail (renderer forces global.exposure = 1.0), exact inverse when the forward pass is final.
    let refractedColor = targetToLinear(textureSample(u_opaqueMap, s, refractionUv).rgb) / max(global.exposure, 0.001);

    // Beer-Lambert absorption: light traveling through `depthDiff` units of water loses each
    // color channel at its own exponential rate (waterAbsorption). The deep colour stands in for
    // in-scattering, so deep or shaded regions converge to it instead of black.
    let transmittance = exp(-depthDiff * waterAbsorption);
    let tintedSeabed = refractedColor * mix(vec3<f32>(1.0), waterColor, 0.6);
    // Single Beer-Lambert pass: the seabed is attenuated once by T and the water body's own (deep)
    // colour fills the absorbed share. An outer mix(deep, ..., T) on top squared the attenuation.
    var baseColor = tintedSeabed * transmittance + deepWaterColor * (1.0 - transmittance);

    // Squared falloff, capped at 0.55: the edge colour tints the shoreline instead of blowing it out to white.
    let edgeBlend = pow(1.0 - saturate(depthDiff / edgeSoftness), 2.0) * 0.4;

    let viewDir = normalize(global.viewPos.xyz - i.wp);
    let fresnel = pow(1.0 - saturate(dot(surfN, viewDir)), 5.0);
    if (obj.matParam9.x > 0.0) {
        // Planar reflection (PlanarReflectionNode): the wave slope bends the lookup, Schlick with the
        // water F0 of 0.02 weights it. It replaces the sky tint. The mirror pass is already exposed
        // and the exposure is applied once more below, so it is divided out here.
        let mirrorClip = global.vp * vec4<f32>(i.wp, 1.0);
        let mirrorNdc = mirrorClip.xy / mirrorClip.w;
        let mirrorUv = clamp(
            vec2<f32>(mirrorNdc.x * 0.5 + 0.5, mirrorNdc.y * -0.5 + 0.5) + worldDirToScreen(vec3f(surfN.x, 0.0, surfN.z)) * obj.matParam9.y,
            vec2<f32>(0.001), vec2<f32>(0.999));
        let mirrorLod = clamp(obj.matParam9.z * 7.0, 0.0, 7.0);
        let mirror = targetToLinear(textureSampleLevel(u_reflectionMap, s, mirrorUv, mirrorLod).rgb) / max(global.exposure, 0.001);
        baseColor = mix(baseColor, mirror, (0.02 + 0.98 * fresnel) * obj.matParam9.x);
    } else {
        let skyColor = vec3<f32>(0.6, 0.8, 1.0);
        baseColor = mix(baseColor, skyColor, fresnel * 0.5);
    }

    let lightDir = normalize(global.dirLightDir.xyz);
    let halfVector = normalize(lightDir + viewDir);
    let nDotH = saturate(dot(surfN, halfVector));
    let surfaceShadow = sampleDirShadow(i.wp, i.n);
    let specular = pow(nDotH, 1200.0) * 0.8 * surfaceShadow;
    baseColor += global.dirLightColor.rgb * specular;

    let edgeColLinear = sRGBToLinear(edgeColor);
    var finalColor = mix(baseColor, edgeColLinear, edgeBlend);

    // Multi-scale lacy cellular shoreline foam with soft inner wisp transition.
    let foamBlend = pow(1.0 - saturate(depthDiff / foamDistance), 2.0);
    let foamUv = i.wp.xz * foamNoiseScale + obj.time * foamNoiseSpeed;
    let foamCell = waterCellNoise(foamUv);
    let foamUvFine = i.wp.xz * (foamNoiseScale * 2.4) - vec2<f32>(obj.time * foamNoiseSpeed * 0.55, obj.time * foamNoiseSpeed * 0.35);
    let fineCell = waterCellNoise(foamUvFine);
    let laceProduct = foamCell * fineCell;
    let laceMask = 1.0 - smoothstep(foamCutoff * 0.55, foamCutoff * 0.55 + 0.16, laceProduct);
    let laceHoles = smoothstep(0.12, 0.48, foamCell * 0.7 + fineCell * 0.5);
    let innerWisp = smoothstep(0.35, 0.98, foamBlend) * (0.35 + 0.65 * laceHoles);
    let foamPattern = clamp(mix(laceMask * laceHoles, 1.0, innerWisp * 0.6), 0.0, 1.0);

    // Splash pulse: modulates intersection foam intensity over time instead of a static band
    let splashPhase = dot(normalize(vec2<f32>(1.0, 0.4)), i.wp.xz) * 0.8 - obj.time * 1.6;
    let splashPulse = 0.6 + 0.4 * sin(splashPhase);
    let foamMask = foamPattern * smoothstep(0.04, 0.92, foamBlend) * splashPulse * 0.78;

    // Wave-crest foam from vertex Jacobian metric
    const CREST_FOAM_THRESHOLD_LOW: f32 = 0.65;
    const CREST_FOAM_THRESHOLD_HIGH: f32 = 0.95;
    const CREST_FOAM_INTENSITY: f32 = 0.9;
    let crestCell2 = waterCellNoise(foamUv * 2.7 + 11.0);
    let crestMask = smoothstep(CREST_FOAM_THRESHOLD_LOW, CREST_FOAM_THRESHOLD_HIGH, i.original_uv.x);
    let crestLace = max(smoothstep(0.35, 0.85, foamCell), smoothstep(0.35, 0.85, crestCell2));
    let crestFoam = clamp(crestMask * crestLace + crestMask * crestMask * 0.6, 0.0, 1.0) * CREST_FOAM_INTENSITY;
    let foamMaskFinal = max(foamMask, crestFoam);

    finalColor = mix(finalColor, foamColor, foamMaskFinal);

    // Ground-projected caustics: cells are anchored to the pool floor by following the sun ray
    // (not the view ray, which smeared them radially along the walls). Own scale, independent of foam.
    // R5/E4-B: the 3.0m max depth is an owned lane value (obj.matParam7.y), ÷ domainScale on the CPU.
    let causticsMaxDepth = obj.matParam7.y;
    const CAUSTICS_SCALE: f32 = 1.4;
    const CAUSTICS_GAIN: f32 = 0.52;
    const CAUSTICS_FADE_EXPONENT: f32 = 0.7;
    const CAUSTICS_LIGHT_TINT: vec3<f32> = vec3<f32>(1.0, 0.98, 0.88);

    let toLight = normalize(global.dirLightDir.xyz);
    let causticsDepth = min(depthDiff, causticsMaxDepth);
    let lightVertical = max(abs(toLight.y), 0.3);
    let groundXZ = i.wp.xz - toLight.xz * (causticsDepth / lightVertical);
    let groundPos = vec3<f32>(groundXZ.x, i.wp.y - causticsDepth, groundXZ.y);
    let groundShadow = sampleDirShadow(groundPos, vec3<f32>(0.0, 1.0, 0.0));

    let causticsUv1 = (groundXZ + surfN.xz * 0.25) * CAUSTICS_SCALE + vec2<f32>(obj.time * foamNoiseSpeed * 0.35, obj.time * foamNoiseSpeed * 0.2);
    let causticsUv2 = (groundXZ - surfN.xz * 0.2) * (CAUSTICS_SCALE * 1.4) - vec2<f32>(obj.time * foamNoiseSpeed * 0.25, obj.time * foamNoiseSpeed * 0.4);
    let caustics1 = 1.0 - waterCellNoise(causticsUv1);
    let caustics2 = 1.0 - waterCellNoise(causticsUv2);
    let causticsValue = pow(caustics1 * caustics2, 1.6) * 3.2;
    let causticsFade = exp(-depthDiff * CAUSTICS_FADE_EXPONENT) * smoothstep(0.05, 0.4, depthDiff);
    let underwaterLuma = dot(refractedColor, vec3<f32>(0.299, 0.587, 0.114));
    let shadowMask = smoothstep(0.05, 0.22, underwaterLuma) * groundShadow;
    let causticsLight = CAUSTICS_LIGHT_TINT * causticsValue * causticsFade * shadowMask * CAUSTICS_GAIN;
    finalColor += causticsLight;

    finalColor *= global.exposure;
    finalColor = linearToSRGB(finalColor);

    return vec4<f32>(finalColor, 1.0);
}
