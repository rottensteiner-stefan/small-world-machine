#version 300 es
precision highp float;

in vec3 v_worldPos;
in vec3 v_normal;
in vec2 v_uv;
in float v_crest;

[LIGHT_DEFS]
[WORLD_DIR_TO_SCREEN]
[DIR_SHADOW]

uniform vec4 u_color;
uniform vec4 u_specColor;
// Dedicated material parameter bank (512-byte layout slots)
uniform vec4 u_matParam0; // [waterAbsorption.rgb, refractionStrength]
uniform vec4 u_matParam1; // [foamColor.rgb, foamDistance]
uniform vec4 u_matParam2; // [foamCutoff, foamNoiseScale, foamNoiseSpeed, poolHalfExtent (vertex stage)]
uniform vec4 u_matParam6; // [edgeColor.rgb, edgeSoftness] (ADR 0027 / 0039 semantic lane)
uniform vec4 u_matParam7; // [refrDepth 0.3m ÷ ds, causticsMaxDepth 3.0m ÷ ds, 0, 0] (R5/E4-B owned lane)
uniform vec4 u_matParam9; // [reflectionStrength (0 = no mirror), reflectionDistortion, reflectionRoughness, 0] (LiquidWaveMaterial lane)
uniform float u_time;
uniform sampler2D u_opaqueDepthMap;
uniform sampler2D u_opaqueMap;
uniform sampler2D u_reflectionMap;

out vec4 fragColor;

[LIQUID_WORLEY_NOISE]

void main() {
    vec3 waterColor = sRGBToLinear(u_color.rgb);
    vec3 deepWaterColor = sRGBToLinear(u_specColor.rgb);

    vec3 edgeColor = u_matParam6.rgb;
    float edgeSoftness = max(u_matParam6.a, 0.001);

    // Unpack from dedicated material parameter slots (512-byte layout)
    vec3 waterAbsorption = u_matParam0.rgb;
    float refractionStrength = u_matParam0.a;
    vec3 foamColor = sRGBToLinear(u_matParam1.rgb);
    float foamDistance = max(u_matParam1.a, 0.001);
    float foamCutoff = u_matParam2.r;
    float foamNoiseScale = u_matParam2.g;
    float foamNoiseSpeed = u_matParam2.b;

    // texture() (not texelFetch) so the 1x1 fallback texture's CLAMP_TO_EDGE wrap mode kicks
    // in correctly when no real depth capture exists -- texelFetch has no such fallback and
    // returns 0 for any out-of-range texel, which a 1x1 texture always is at full-res coords.
    vec2 screenUv = gl_FragCoord.xy / vec2(textureSize(u_opaqueDepthMap, 0));
    float bgDepth = texture(u_opaqueDepthMap, screenUv).r;

    float near = u_cameraNearFar.x;
    float far = u_cameraNearFar.y;

    float ndcBg = bgDepth * 2.0 - 1.0;
    float linBgDepth = (2.0 * near * far) / (far + near - ndcBg * (far - near));

    float ndcFrag = gl_FragCoord.z * 2.0 - 1.0;
    float linFragDepth = (2.0 * near * far) / (far + near - ndcFrag * (far - near));

    float depthDiff = max(linBgDepth - linFragDepth, 0.0);

    // Subtle 2-layer procedural capillary micro-normal perturbation (~0.045) for crisp dappled
    // sunlight specular and planar reflection breakup with zero extra texture fetches.
    float capT = u_time * (0.9 + foamNoiseSpeed * 0.6);
    vec2 cp1 = v_worldPos.xz;
    float cw1 = cos(dot(cp1, vec2(6.8, 4.7)) + capT * 1.4 + sin(cp1.y * 2.1 - capT * 0.7) * 0.8);
    float cw2 = cos(dot(cp1, vec2(-4.2, 7.6)) - capT * 1.2 + sin(cp1.x * 2.5 + capT * 0.6) * 0.8);
    float cw3 = cos(dot(cp1, vec2(11.3, -10.8)) + capT * 2.1 + sin(cp1.x * 3.7 + cp1.y * 2.9) * 0.6);
    float cw4 = cos(dot(cp1, vec2(-9.6, -12.4)) - capT * 1.85);
    vec2 capGrad = vec2(
        cw1 * 0.55 - cw2 * 0.35 + cw3 * 0.42 - cw4 * 0.34,
        cw1 * 0.38 + cw2 * 0.60 - cw3 * 0.40 - cw4 * 0.44
    );
    vec3 surfN = normalize(v_normal + vec3(capGrad.x, 0.0, capGrad.y) * 0.045);

    // Screen-space refraction: distort the sample point by the wave normal's horizontal
    // components, damped in shallow depth to prevent edge tear.
    float refrDamping = clamp(depthDiff / u_matParam7.x, 0.0, 1.0); // R5: 0.3m refraction depth → lane
    vec2 distortedUv = screenUv + (worldDirToScreen(vec3(surfN.x, 0.0, surfN.z)) * refractionStrength * refrDamping);
    float distortedBgDepth = texture(u_opaqueDepthMap, distortedUv).r;
    float ndcDistortedBg = distortedBgDepth * 2.0 - 1.0;
    float linDistortedBgDepth = (2.0 * near * far) / (far + near - ndcDistortedBg * (far - near));
    vec2 refractionUv = (linDistortedBgDepth > linFragDepth) ? distortedUv : screenUv;

    // A01: cancel the forward-capture exposure (mirror pattern); identity when post owns the tail.
    vec3 refractedColor = targetToLinear(texture(u_opaqueMap, refractionUv).rgb) / max(u_exposure, 0.001);

    // Beer-Lambert absorption: light traveling through `depthDiff` units of water loses each
    // color channel at its own exponential rate (waterAbsorption). The deep colour stands in for
    // in-scattering, so deep or shaded regions converge to it instead of black.
    vec3 transmittance = exp(-depthDiff * waterAbsorption);
    vec3 tintedSeabed = refractedColor * mix(vec3(1.0), waterColor, 0.6);
    // Single Beer-Lambert pass: the seabed is attenuated once by T and the water body's own (deep)
    // colour fills the absorbed share. An outer mix(deep, ..., T) on top squared the attenuation.
    vec3 baseColor = tintedSeabed * transmittance + deepWaterColor * (1.0 - transmittance);

    // Squared falloff, capped at 0.55: the edge colour tints the shoreline instead of blowing it out to white.
    float edgeBlend = pow(1.0 - clamp(depthDiff / edgeSoftness, 0.0, 1.0), 2.0) * 0.4;

    vec3 viewDir = normalize(u_viewPos - v_worldPos);
    float fresnel = pow(1.0 - clamp(dot(surfN, viewDir), 0.0, 1.0), 5.0);
    if (u_matParam9.x > 0.0) {
        // Planar reflection (PlanarReflectionNode): the wave slope bends the lookup, Schlick with the
        // water F0 of 0.02 weights it. It replaces the sky tint. The mirror pass is already exposed
        // and u_exposure is applied once more below, so it is divided out here.
        vec4 mirrorClip = u_vp * vec4(v_worldPos, 1.0);
        vec2 mirrorUv = clamp(mirrorClip.xy / mirrorClip.w * 0.5 + 0.5 + worldDirToScreen(vec3(surfN.x, 0.0, surfN.z)) * u_matParam9.y, vec2(0.001), vec2(0.999));
        float mirrorLod = clamp(u_matParam9.z * 7.0, 0.0, 7.0);
        vec3 mirror = targetToLinear(textureLod(u_reflectionMap, mirrorUv, mirrorLod).rgb) / max(u_exposure, 0.001);
        baseColor = mix(baseColor, mirror, (0.02 + 0.98 * fresnel) * u_matParam9.x);
    } else {
        vec3 skyColor = vec3(0.6, 0.8, 1.0);
        baseColor = mix(baseColor, skyColor, fresnel * 0.5);
    }

    const float SPECULAR_EXPONENT = 1200.0;
    const float SPECULAR_INTENSITY = 0.8;
    vec3 lightDir = normalize(u_dirLightDir);
    vec3 halfVector = normalize(lightDir + viewDir);
    float nDotH = clamp(dot(surfN, halfVector), 0.0, 1.0);
    float surfaceShadow = sampleDirShadow(v_worldPos, v_normal);
    float specular = pow(nDotH, SPECULAR_EXPONENT) * SPECULAR_INTENSITY * surfaceShadow;
    baseColor += u_dirLightColor * specular;

    vec3 edgeColLinear = sRGBToLinear(edgeColor);
    vec3 finalColor = mix(baseColor, edgeColLinear, edgeBlend);

    // Multi-scale cellular noise & breaking surf bores (foamCutoff keeps density tunable across presets)
    const float SHOALING_START_MULT = 2.8;
    const float SHOALING_END_MULT = 0.35;
    const float SHOALING_CREST_BOOST = 0.45;
    const float CREST_FOAM_THRESHOLD_LOW = 0.38;
    const float CREST_FOAM_THRESHOLD_HIGH = 0.78;
    const float CREST_FOAM_INTENSITY = 0.95;
    const float BORE_FREQ = 1.4;
    const float BORE_SPEED_MULT = 0.55;
    const float BORE_NOISE_WARP = 0.18;
    const float BORE_INTENSITY = 1.35;
    const float CONTACT_DEPTH_MULT = 0.22;
    const vec3 SSS_SHALLOW_COLOR = vec3(0.05, 0.32, 0.35);
    const vec3 FOAM_MIN_DIR_LIGHT = vec3(0.45, 0.55, 0.72);
    const float FOAM_AMBIENT_WEIGHT = 0.7;

    vec2 foamUv = v_worldPos.xz * foamNoiseScale + u_time * foamNoiseSpeed;
    float foamCell = waterCellNoise(foamUv);
    vec2 foamUvFine = v_worldPos.xz * (foamNoiseScale * 2.4) - vec2(u_time * foamNoiseSpeed * 0.55, u_time * foamNoiseSpeed * 0.35);
    float fineCell = waterCellNoise(foamUvFine);
    float fNoise = foamCell * 0.65 + fineCell * 0.35;
    // Maps default foamCutoff (0.6) to [0.32, 0.68]; higher cutoff yields denser foam.
    float laceLow = clamp(0.62 - foamCutoff * 0.5, 0.05, 0.65);
    float laceHigh = laceLow + 0.36;

    // 1. Shallow-water shoaling: waves steepen & break earlier as depth decreases
    float shallowZone = smoothstep(foamDistance * SHOALING_START_MULT, foamDistance * SHOALING_END_MULT, depthDiff);
    float breakingCrest = smoothstep(CREST_FOAM_THRESHOLD_LOW, CREST_FOAM_THRESHOLD_HIGH, v_crest + shallowZone * SHOALING_CREST_BOOST);
    float crestCell2 = waterCellNoise(foamUv * 2.7 + 11.0);
    float crestLace = max(smoothstep(0.35, 0.85, foamCell), smoothstep(0.35, 0.85, crestCell2));
    float crestFoam = clamp(breakingCrest * crestLace + breakingCrest * breakingCrest * 0.6, 0.0, 1.0) * CREST_FOAM_INTENSITY;

    // 2. Asymmetric breaking surf bores running toward the shore (constant borePhase moves to smaller shoreT as time grows)
    float shoreT = clamp(depthDiff / foamDistance, 0.0, 1.0);
    float borePhase = fract(shoreT * BORE_FREQ + u_time * foamNoiseSpeed * BORE_SPEED_MULT + (fNoise - 0.5) * BORE_NOISE_WARP);
    float boreFront = smoothstep(0.0, 0.12, borePhase) * smoothstep(0.65, 0.15, borePhase);
    float shoreFade = 1.0 - smoothstep(0.25, 1.0, shoreT);
    float laceHoles = smoothstep(laceLow, laceHigh, fNoise + (1.0 - shoreT) * 0.25);
    float boreFoam = boreFront * shoreFade * laceHoles * BORE_INTENSITY;

    // 3. Direct contact splash where water meets terrain/rocks
    float contactZone = 1.0 - smoothstep(0.0, foamDistance * CONTACT_DEPTH_MULT, depthDiff);
    float contactFoam = contactZone * smoothstep(max(laceLow - 0.07, 0.0), laceHigh - 0.03, fNoise + 0.2);

    float foamMask = clamp(max(max(crestFoam, boreFoam), contactFoam), 0.0, 1.0);

    // Subsurface turquoise glow inside breaking shallow waves + Ocean-aligned lit foam
    float nDotL = max(dot(surfN, lightDir), 0.0);
    vec3 sssGlow = SSS_SHALLOW_COLOR * shallowZone * (1.0 - foamMask * 0.6) * max(nDotL, 0.2);
    vec3 foamLight = foamColor * (0.35 + 0.65 * nDotL * surfaceShadow) * max(u_dirLightColor, FOAM_MIN_DIR_LIGHT);
    vec3 litFoam = foamLight + foamColor * sRGBToLinear(u_ambientColor) * FOAM_AMBIENT_WEIGHT;
    finalColor = mix(finalColor + sssGlow, litFoam, foamMask);

    // Ground-projected caustics: cells are anchored to the pool floor by following the sun ray
    // (not the view ray, which smeared them radially along the walls). Own scale, independent of foam.
    const float CAUSTICS_SCALE = 1.4;
    const float CAUSTICS_GAIN = 0.52;
    const float CAUSTICS_FADE_EXPONENT = 0.7;
    const vec3 CAUSTICS_LIGHT_TINT = vec3(1.0, 0.98, 0.88);
    float causticsMaxDepth = u_matParam7.y; // R5/E4-B: 3.0m max depth → owned lane (÷ domainScale)

    vec3 toLight = normalize(u_dirLightDir);
    float causticsDepth = min(depthDiff, causticsMaxDepth);
    float lightVertical = max(abs(toLight.y), 0.3);
    vec2 groundXZ = v_worldPos.xz - toLight.xz * (causticsDepth / lightVertical);
    vec3 groundPos = vec3(groundXZ.x, v_worldPos.y - causticsDepth, groundXZ.y);
    float groundShadow = sampleDirShadow(groundPos, vec3(0.0, 1.0, 0.0));

    vec2 causticsUv1 = (groundXZ + surfN.xz * 0.25) * CAUSTICS_SCALE + vec2(u_time * foamNoiseSpeed * 0.35, u_time * foamNoiseSpeed * 0.2);
    vec2 causticsUv2 = (groundXZ - surfN.xz * 0.2) * (CAUSTICS_SCALE * 1.4) - vec2(u_time * foamNoiseSpeed * 0.25, u_time * foamNoiseSpeed * 0.4);
    float caustics1 = 1.0 - waterCellNoise(causticsUv1);
    float caustics2 = 1.0 - waterCellNoise(causticsUv2);
    float causticsValue = pow(caustics1 * caustics2, 1.6) * 3.2;
    float causticsFade = exp(-depthDiff * CAUSTICS_FADE_EXPONENT) * smoothstep(0.05, 0.4, depthDiff);
    float underwaterLuma = dot(refractedColor, vec3(0.299, 0.587, 0.114));
    float shadowMask = smoothstep(0.05, 0.22, underwaterLuma) * groundShadow;
    vec3 causticsLight = CAUSTICS_LIGHT_TINT * causticsValue * causticsFade * shadowMask * CAUSTICS_GAIN;
    finalColor += causticsLight * (1.0 - foamMask);

    finalColor *= u_exposure;
    finalColor = linearToSRGB(finalColor);

    fragColor = vec4(finalColor, 1.0);
}
