#version 300 es
precision highp float;

in vec3 v_worldPos;
in vec3 v_normal;
in vec2 v_uv;

[LIGHT_DEFS]
[WORLD_DIR_TO_SCREEN]
[DIR_SHADOW]

uniform vec4 u_color;          // Shallow water color (RGBA)
uniform vec4 u_specColor;      // Deep water color (RGBA)
// Typed semantic lanes (ADR 0027 / 0039) -- see StylizedWaterMaterial.getRenderManifest.
// Edge shading previously rode u_texOffset/u_texRepeat, specularStrength rode u_color.a.
uniform vec4 u_matParam6;      // [edgeColor.rgb, edgeSoftness]
uniform vec4 u_matParam7;      // [specularStrength, 0, 0, 0]
uniform vec4 u_matParam8;      // R5 owned depth lane [refrDepth, depthCut, causticsMaxDepth, rampEnd] ÷ ds
uniform vec4 u_matParam9;      // [reflectionStrength (0 = no mirror), reflectionDistortion, reflectionRoughness, 0] (LiquidWaveMaterial lane)
// Dedicated material parameter bank (512-byte layout slots)
uniform vec4 u_matParam0;         // [waterAbsorption.rgb, refractionStrength]
uniform vec4 u_matParam1;         // [foamColor.rgb, foamDistance]
uniform vec4 u_matParam2;         // [foamCutoff, foamNoiseScale, foamNoiseSpeed, unused]
uniform vec4 u_styleA;             // [rampSoftness, washAmount, lineDensity, lineWidth]
uniform vec4 u_styleB;             // [foamSoftness, skyTint, glitterStrength, styleId]
uniform float u_time;
uniform sampler2D u_opaqueDepthMap;
uniform sampler2D u_opaqueMap;
uniform sampler2D u_reflectionMap;
#ifdef USE_RAMP_LUT
uniform sampler2D u_rampMap;
#endif

out vec4 fragColor;

[LIQUID_WORLEY_NOISE]
[LIQUID_CAUSTICS]
[LIQUID_GLINT]
[WATER_EXT_DECL]

// Anti-aliased threshold: replaces a binary step() with a smoothstep ramp whose width tracks the
// local screen-space gradient (fwidth), so hard mask edges de-quantize instead of aliasing. The
// ramp only widens where the underlying value actually varies fast per pixel -- slow gradations
// stay pixel-sharp, which preserves the stylized toon identity (sharp edges, no jaggies/banding).
float aaStepMask(float edge, float value, float softness) {
    float width = max(fwidth(value) * 1.5, softness);
    return smoothstep(edge - width, edge + width, value);
}

void main() {
    vec3 shallowColor = sRGBToLinear(u_color.rgb);
    vec3 deepColor = sRGBToLinear(u_specColor.rgb);
    vec3 edgeColor = sRGBToLinear(u_matParam6.rgb);
    float edgeSoftness = max(u_matParam6.a, 0.001);
    float foamDistance = max(u_matParam1.a, 0.001);
    float refractionStrength = u_matParam0.a;

    // styleId map: 0 toon, 1 soft, 2 sparkle, 3 extension (Noir/Oil), 4 dredge, 5 bold
    float styleId = u_styleB.w;
    bool painterly = (styleId > 0.5 && styleId < 2.5) || styleId > 3.5;
    bool isToon = styleId < 0.5;
    bool isSoft = abs(styleId - 1.0) < 0.5;
    bool isSparkle = abs(styleId - 2.0) < 0.5;
    bool isExtension = abs(styleId - 3.0) < 0.5;
    bool isDredge = abs(styleId - 4.0) < 0.5;
    bool isBold = abs(styleId - 5.0) < 0.5;

    // 1. Depth buffer reading & exact linear depth delta
    vec2 screenUv = gl_FragCoord.xy / vec2(textureSize(u_opaqueDepthMap, 0));
    float bgDepth = texture(u_opaqueDepthMap, screenUv).r;

    float near = u_cameraNearFar.x;
    float far = u_cameraNearFar.y;

    float ndcBg = bgDepth * 2.0 - 1.0;
    float linBgDepth = (2.0 * near * far) / (far + near - ndcBg * (far - near));

    float ndcFrag = gl_FragCoord.z * 2.0 - 1.0;
    float linFragDepth = (2.0 * near * far) / (far + near - ndcFrag * (far - near));

    float depthDiff = max(linBgDepth - linFragDepth, 0.0);

    // 2. Screen-space Refraction (Masked strictly to depthDiff > 0.0)
    float refrDamping = clamp(depthDiff / u_matParam8.x, 0.0, 1.0); // R5: 0.3m → owned lane
    vec2 distortedUv = screenUv + (worldDirToScreen(vec3(v_normal.x, 0.0, v_normal.z)) * refractionStrength * refrDamping);
    float distortedBgDepth = texture(u_opaqueDepthMap, distortedUv).r;
    float ndcDistortedBg = distortedBgDepth * 2.0 - 1.0;
    float linDistortedBgDepth = (2.0 * near * far) / (far + near - ndcDistortedBg * (far - near));
    vec2 refractionUv = (linDistortedBgDepth > linFragDepth && abs(linDistortedBgDepth - linBgDepth) < u_matParam8.y) ? distortedUv : screenUv; // R5: 0.25m guard → owned lane

    // A01: cancel the forward-capture exposure (mirror pattern); identity when post owns the tail.
    vec3 opaqueUnderwaterColor = targetToLinear(texture(u_opaqueMap, refractionUv).rgb) / max(u_exposure, 0.001);

    // 3. Ground Position Reconstruction for Directional Caustics Projection
    vec3 viewDir = normalize(v_worldPos - u_viewPos);
    vec3 groundWorldPos = v_worldPos + viewDir * depthDiff;
    float groundShadow = sampleDirShadow(groundWorldPos, vec3(0.0, 1.0, 0.0));

    // Distorted Caustics UVs mapped to underwater ground
    float causticsDistortionStrength = 0.45;
    vec2 uvCaustics = groundWorldPos.xz + (v_normal.xz * causticsDistortionStrength);
    float causticsSpeed = u_matParam2.b * 0.75;

    float maxCausticsDepth = u_matParam8.z; // R5: 6.0m caustics cutoff → owned lane
    float causticsFade = 1.0 - smoothstep(0.0, maxCausticsDepth, depthDiff);
    vec3 causticsColor = vec3(1.0, 0.98, 0.88);
    vec3 finalCaustics = vec3(0.0);
    vec3 illuminatedUnderwater = opaqueUnderwaterColor;

    if (u_styleB.w > 0.5) {
        // Anime / Ghibli F1-SmoothF1 cellular caustics network with bold pure white core + soft cyan halo
        vec2 warpedCaustics = waterDomainWarp(uvCaustics * (u_matParam2.g * 0.9), u_time * causticsSpeed);
        float lineSignal = waterCausticLine(warpedCaustics, isSoft ? 0.24 : 0.18);
        float causticHalo = isSoft ? smoothstep(0.18, 0.65, lineSignal) : smoothstep(0.30, 0.55, lineSignal);
        float causticCore = isSoft ? smoothstep(0.48, 0.78, lineSignal) : aaStepMask(0.62, lineSignal, 0.06);

        vec3 cyanHalo = isExtension ? vec3(0.7) : (isDredge ? vec3(0.08, 0.55, 0.38) : vec3(0.0, 0.88, 0.95));
        vec3 pureWhite = isSoft ? vec3(0.92, 1.0, 0.98) : vec3(1.0, 1.0, 1.0);
        vec3 causticRgb = cyanHalo * (causticHalo * 0.55) + pureWhite * (causticCore * 1.0);

        // Compressed gain: a strong causticStrength brightens the net without clipping to flat cyan
        float causticGain = u_specColor.a / (1.0 + 0.5 * u_specColor.a);
        if (isSoft) {
            causticGain *= 3.1;
        } else if (isSparkle) {
            causticGain *= 1.45;
        } else if (isDredge) {
            causticGain *= 0.45;
        }
        float underwaterLuma = dot(opaqueUnderwaterColor, vec3(0.299, 0.587, 0.114));
        float shadowMask = smoothstep(0.06, 0.24, underwaterLuma) * groundShadow;
        finalCaustics = causticRgb * causticsFade * causticGain * shadowMask;
        illuminatedUnderwater = opaqueUnderwaterColor * mix(vec3(0.82, 0.92, 0.98), vec3(1.0), 1.0 - causticCore * 0.45 * shadowMask) + finalCaustics;
    } else {
        // Legacy Dual-Chromatic Panning Voronoi noise
        vec2 causticsUv1 = uvCaustics * (u_matParam2.g * 0.85) + vec2(u_time * causticsSpeed, u_time * causticsSpeed * 0.5);
        vec2 causticsUv2 = uvCaustics * (u_matParam2.g * 1.1) - vec2(u_time * causticsSpeed * 0.6, u_time * causticsSpeed * 0.8);
        float causticsNoise1 = 1.0 - waterCellNoise(causticsUv1);
        float causticsNoise2 = 1.0 - waterCellNoise(causticsUv2);
        float causticsThreshold = 0.42;
        float underwaterLuma = dot(opaqueUnderwaterColor, vec3(0.299, 0.587, 0.114));
        float shadowMask = smoothstep(0.06, 0.24, underwaterLuma) * groundShadow;
        finalCaustics = vec3(aaStepMask(causticsThreshold, causticsNoise1 * causticsNoise2, 0.08)) * causticsFade * causticsColor * u_specColor.a * shadowMask;
        illuminatedUnderwater = opaqueUnderwaterColor + finalCaustics;
    }

    // 4. Stylized Beer-Lambert absorption & painted wash depth ramp
    vec3 waterAbsorption = u_matParam0.rgb;
    float washNoise = (waterCellNoise(v_worldPos.xz * 0.5 + vec2(u_time * 0.08, u_time * 0.04)) - 0.5) * u_styleA.y;
    float effDepth = max(depthDiff + washNoise * 1.5, 0.0);
    vec3 transmittance = exp(-effDepth * waterAbsorption);
    vec3 tintedSeabed = illuminatedUnderwater * shallowColor;
    // Single Beer-Lambert pass: the seabed is attenuated once by T and the water body's own (deep)
    // colour fills the absorbed share. An outer mix(deep, ..., T) on top squared the attenuation.
    vec3 baseWaterColor = tintedSeabed * transmittance + deepColor * (1.0 - transmittance);

#ifdef USE_RAMP_LUT
    {
        // Ramp LUT (ADR 0026 route a): artist gradient replaces the hard-coded ramp at full weight (end colours reached exactly), no rampSoftness gate.
        const float RAMP_LUT_WEIGHT = 1.0;
        float rampT = clamp(effDepth / u_matParam8.w, 0.0, 1.0); // R5: 4.0m ramp End → owned lane
        vec3 lutColor = sRGBToLinear(texture(u_rampMap, vec2((rampT * 255.0 + 0.5) / 256.0, 0.5)).rgb);
        baseWaterColor = mix(baseWaterColor, lutColor, RAMP_LUT_WEIGHT);
    }
#else
    if (isToon && u_styleA.x < 0.1) {
        // Sharp 3-band Wind-Waker cel depth quantization when rampSoftness < 0.1.
        float rampT = clamp(effDepth / u_matParam8.w, 0.0, 1.0);
        vec3 celMid = mix(shallowColor, deepColor, 0.52) * vec3(0.92, 1.06, 1.08);
        float b1 = aaStepMask(0.28, rampT, 0.02);
        float b2 = aaStepMask(0.62, rampT, 0.02);
        vec3 celRamp = mix(mix(shallowColor, celMid, b1), deepColor, b2);
        baseWaterColor = mix(baseWaterColor, celRamp, 0.72);
    } else if (u_styleA.x > 0.05) {
        float rampT = clamp(effDepth / u_matParam8.w, 0.0, 1.0); // R5: 4.0m ramp End → owned lane
        vec3 midColor = mix(shallowColor, deepColor, 0.5) * vec3(0.9, 1.1, 1.05);
        vec3 softRamp = mix(shallowColor, midColor, smoothstep(0.0, 0.5, rampT));
        softRamp = mix(softRamp, deepColor, smoothstep(0.4, 1.0, rampT));
        baseWaterColor = mix(baseWaterColor, softRamp, u_styleA.x * 0.6);
        if (isSoft) {
            baseWaterColor += finalCaustics * 0.45;
        } else if (isSparkle) {
            baseWaterColor += finalCaustics * 0.30;
        }
    }
#endif

    // 5. Stylized Edge color transition
    float edgeBlend = 1.0 - clamp(depthDiff / edgeSoftness, 0.0, 1.0);
    float edgeAmount = 0.6;
    if (painterly) {
        // Painterly styles: weaker, noise-broken edge tint instead of a solid bright border
        edgeAmount = 0.2 * (0.5 + 0.8 * waterCellNoise(v_worldPos.xz * 1.7 + vec2(u_time * 0.05, 0.0)));
    }
    vec3 surfaceColor = mix(baseWaterColor, edgeColor, smoothstep(0.0, 1.0, edgeBlend) * edgeAmount);

    // 5b. Dredge murk: heavy abyssal extinction + pulsing jade-emerald subsurface wisps (styleId 4 only)
    float surfaceShadow = sampleDirShadow(v_worldPos, v_normal);
    if (isDredge) {
        vec3 fogColor = mix(shallowColor, deepColor, 0.72) * 0.65;
        float fogAmount = (1.0 - exp(-depthDiff * 2.4)) * 0.92;
        surfaceColor = mix(surfaceColor, fogColor, fogAmount) * mix(0.65, 1.0, surfaceShadow);
        float dredgeWisp1 = 1.0 - waterCellNoise(v_worldPos.xz * 0.72 + vec2(sin(u_time * 0.18), cos(u_time * 0.14)) * 0.8);
        float dredgeWisp2 = 1.0 - waterCellNoise(v_worldPos.xz * 1.35 - vec2(u_time * 0.08, -u_time * 0.06));
        float dredgePulse = 0.55 + 0.45 * sin(u_time * 0.75 + v_worldPos.x * 0.65 - v_worldPos.z * 0.55 + dredgeWisp1 * 3.0);
        float dredgeWisp = smoothstep(0.42, 0.82, dredgeWisp1 * dredgeWisp2 * 1.65) * dredgePulse;
        surfaceColor += vec3(0.06, 0.46, 0.28) * dredgeWisp * (0.25 + 0.75 * fogAmount) * 0.65;
    }

    // 6. Fresnel & Specular + Star Glints
    vec3 camDir = normalize(u_viewPos - v_worldPos);
    float fresnel = pow(1.0 - clamp(dot(v_normal, camDir), 0.0, 1.0), 4.0);
    if (u_matParam9.x > 0.0) {
        // Planar reflection (PlanarReflectionNode): the wave slope bends the lookup, Schlick with the
        // water F0 of 0.02 weights it. It replaces the sky tint. The mirror pass is already exposed
        // and u_exposure is applied once more below, so it is divided out here.
        vec4 mirrorClip = u_vp * vec4(v_worldPos, 1.0);
        vec2 mirrorUv = clamp(mirrorClip.xy / mirrorClip.w * 0.5 + 0.5 + worldDirToScreen(vec3(v_normal.x, 0.0, v_normal.z)) * u_matParam9.y, vec2(0.001), vec2(0.999));
        float mirrorLod = clamp(u_matParam9.z * 7.0, 0.0, 7.0);
        vec3 mirror = targetToLinear(textureLod(u_reflectionMap, mirrorUv, mirrorLod).rgb) / max(u_exposure, 0.001);
        surfaceColor = mix(surfaceColor, mirror, (0.02 + 0.98 * fresnel) * u_matParam9.x);
    } else {
        vec3 skyColor = vec3(0.65, 0.85, 1.0);
        float skyFactor = (u_styleB.w > 0.5) ? u_styleB.y : 0.45;
        surfaceColor = mix(surfaceColor, skyColor, fresnel * skyFactor);
    }

    vec3 lightDir = normalize(u_dirLightDir);
    vec3 halfVector = normalize(lightDir + camDir);
    float nDotH = clamp(dot(v_normal, halfVector), 0.0, 1.0);
    // Toon-specular, u_matParam7.x = specularStrength. Narrow cone: wave slopes are smooth over metres, a wide cone covers ~20 percent of the pool
    float specular = aaStepMask(0.9993, nDotH, 0.0005) * u_matParam7.x * surfaceShadow;
    surfaceColor += u_dirLightColor * specular;

    if (u_styleB.z > 0.0 && !isSparkle) {
        float stepFps = isSparkle ? 12.0 : 8.0;
        float glint = waterGlintStar(v_worldPos.xz * 2.6, u_time * stepFps, nDotH) * u_styleB.z * surfaceShadow;
        surfaceColor += vec3(1.0, 0.92, 0.7) * glint * u_matParam7.x;
    }

    // Stroke / Ripple lines
    if (u_styleA.z > 0.0) {
        float rippleLine;
        if (painterly) {
            // Painterly strokes: lineWidth = stroke thickness 0..1, phase warped by noise, broken up by a patch mask
            vec2 rp = v_worldPos.xz;
            float rippleWarp = sin(rp.x * 0.7 + u_time * 0.25) * 1.6 + cos(rp.y * 0.9 - u_time * 0.2) * 1.3 + (waterCellNoise(rp * 0.6) - 0.5) * 3.0;
            float rippleAngle = 0.6;
            float ripplePhase = sin(dot(rp, vec2(cos(rippleAngle), sin(rippleAngle))) * 7.0 + rippleWarp * 1.3 + u_time * 0.8);
            float strokeThreshold = cos(clamp(u_styleA.w, 0.02, 1.0) * 1.5708);
            float strokePatch = smoothstep(0.2, 0.55, 1.0 - waterCellNoise(rp * 0.5 + vec2(u_time * 0.05, 0.0)));
            rippleLine = aaStepMask(strokeThreshold, ripplePhase, 0.06) * strokePatch * u_styleA.z * (1.0 - smoothstep(0.0, 5.0, depthDiff));
        } else {
            float ripplePattern = sin((v_worldPos.x + v_worldPos.z) * u_styleA.w + u_time * 1.5);
            rippleLine = aaStepMask(0.75, ripplePattern, 0.05) * u_styleA.z * (1.0 - smoothstep(0.0, 5.0, depthDiff));
        }
        surfaceColor += edgeColor * rippleLine * 0.5;
    }

    if (isSparkle) {
        // Soft shoulder so saturated cyan keeps a gradient instead of clipping flat
        float sparkleLuma = dot(surfaceColor, vec3(0.299, 0.587, 0.114));
        surfaceColor = mix(vec3(sparkleLuma), surfaceColor, 0.92);
        surfaceColor = surfaceColor * 1.1 / (1.0 + 0.3 * surfaceColor);
        // 12 FPS 4-point astroid star glints applied after the tone shoulder for subtle HDR bloom pop.
        // Wide angular envelope lets oblique and top views twinkle clearly past waterGlintStar's 0.76 gate.
        if (u_styleB.z > 0.0) {
            float stepFps = isSparkle ? 12.0 : 8.0;
            float glintEnv = 0.48 + 0.52 * pow(nDotH, 2.5);
            float heroGlint = waterGlintStar(v_worldPos.xz * 1.25, u_time * stepFps, 0.96);
            float microGlint = waterGlintStar(v_worldPos.xz * 2.4 + vec2(4.1, 7.3), u_time * stepFps + 3.0, 0.94) * 0.65;
            float glint = (heroGlint + microGlint) * glintEnv * u_styleB.z * surfaceShadow;
            surfaceColor += vec3(1.35, 1.28, 0.92) * glint * max(u_matParam7.x, 0.5) * 2.4;
        }
    }

    // 7. Advanced Procedural Foam (Intersection/Shoreline Foam)
    vec3 foamColor = sRGBToLinear(u_matParam1.rgb);
    float foamCutoff = u_matParam2.r;
    float foamScale = u_matParam2.g;
    float foamSpeed = u_matParam2.b;
    float foamSoftness = (u_styleB.w > 0.5) ? max(u_styleB.x, 0.01) : 0.06;

    // 7a. Intersection / Shoreline Foam (differentiated per styleId; extension styleId 3 unchanged)
    vec2 uvFoam1 = v_worldPos.xz * foamScale + vec2(u_time * foamSpeed, u_time * foamSpeed * 0.4);
    vec2 uvFoam2 = v_worldPos.xz * (foamScale * 1.4) - vec2(u_time * foamSpeed * 0.5, u_time * foamSpeed * 0.8);
    float noise1 = 1.0 - waterCellNoise(uvFoam1);
    float noise2 = 1.0 - waterCellNoise(uvFoam2);
    float shoreFoamDepthMod = 1.0 - smoothstep(0.0, foamDistance, depthDiff);
    float shoreFoamMask = (noise1 * noise2) * shoreFoamDepthMod;
    if (painterly) {
        // Foam band hugging the shore instead of isolated bubbles; noise only roughens its inner edge
        float bandExp = isBold ? 2.6 : 5.0;
        shoreFoamMask = pow(shoreFoamDepthMod, bandExp) * mix(0.35, 1.7, clamp(noise1 * noise2 * 3.0, 0.0, 1.0));
    }

    if (isBold) {
        // Crisp cel wave-crest highlight bands on steep sun-facing slopes.
        float boldSlope = clamp(1.0 - v_normal.y, 0.0, 1.0);
        float boldWaveBand = boldSlope * 18.0 + dot(v_normal.xz, lightDir.xz) * 1.6 + (noise1 - 0.5) * 0.55;
        float boldCrest = aaStepMask(0.58, boldWaveBand, 0.06);
        surfaceColor = mix(surfaceColor, mix(edgeColor, foamColor, 0.45), boldCrest * 0.55);
    }

    float finalShoreFoam = aaStepMask(foamCutoff, shoreFoamMask, foamSoftness);
    if (isToon) {
        // Crisp double-stepped Wind-Waker graphic shoreline foam.
        float outerRing = aaStepMask(0.55, shoreFoamDepthMod + (noise1 - 0.5) * 0.25, 0.025);
        float innerRing = aaStepMask(0.32, shoreFoamDepthMod, 0.025)
            * (1.0 - aaStepMask(0.50, shoreFoamDepthMod, 0.025))
            * aaStepMask(0.52, noise1 * 0.7 + noise2 * 0.5, 0.03);
        finalShoreFoam = clamp(max(outerRing * 0.92, innerRing * 0.75), 0.0, 1.0);
    } else if (isBold) {
        // Vivid crisp anime shoreline foam with broken graphic inner edge.
        float boldEdge = aaStepMask(foamCutoff * 0.7, shoreFoamMask, 0.03);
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
    vec3 shoreFoamColor = foamColor;
    if (isDredge) {
        shoreFoamColor = vec3(0.055, 0.095, 0.04) * mix(0.65, 1.15, noise1);
    } else if (isSparkle) {
        shoreFoamColor = mix(foamColor, vec3(0.75, 0.98, 1.0), 0.28);
    }
    vec3 finalColor = mix(surfaceColor, shoreFoamColor, finalShoreFoam);

    [WATER_EXT_SURFACE]

    finalColor *= u_exposure;
    finalColor = linearToSRGB(finalColor);

    fragColor = vec4(finalColor, 1.0);
}
