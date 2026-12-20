#version 300 es
precision highp float;

in vec2 v_uv;
in vec3 v_worldPos;
in vec3 v_normal;

[LIGHT_DEFS]
[WORLD_DIR_TO_SCREEN]
[FOG_DEFS]
[DIR_SHADOW]

uniform vec4 u_color;
uniform vec4 u_specColor;
// Typed semantic lane bank (ADR 0027 / 0039) -- see FluidSurfaceMaterial.getRenderManifest.
uniform vec4 u_matParam0; // [shade, rimStrength, specularStrength, normalStrength]
uniform vec4 u_matParam1; // [specularPower, absorption, emissiveMask, transitionSoftness]
uniform vec4 u_matParam2; // [flowSpeed, distortion, emissivePulse, emissivePulseSpeed]
uniform vec4 u_matParam3; // [emissive.r*strength, emissive.g*strength, emissive.b*strength, time]
uniform vec4 u_matParam5; // [worldUVFreq, edgeSoftness, alphaFloor, rimExponent] (R4/E4-B)
uniform vec4 u_matParam9; // [reflectionStrength (0 = no mirror), reflectionDistortion, reflectionRoughness, 0]
uniform sampler2D u_diffuseMap;
uniform sampler2D u_normalMap;
uniform sampler2D u_opaqueDepthMap;
uniform sampler2D u_reflectionMap;

out vec4 fragColor;

float fluidHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

// Procedural animated swelling and bursting 3D slime bubbles.
// Returns [normalTiltX, normalTiltZ, limeRimMask, popRippleMask].
vec4 fluidSlimeBubbles(vec2 p, float t) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    vec2 nTilt = vec2(0.0);
    float rimMask = 0.0;
    float popRipple = 0.0;
    for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
            vec2 nb = vec2(float(x), float(y));
            vec2 cid = cell + nb;
            float h1 = fluidHash(cid);
            if (h1 > 0.35) {
                float h2 = fluidHash(cid + vec2(17.3, 41.7));
                float h3 = fluidHash(cid + vec2(63.1, 11.9));
                vec2 center = nb + vec2(0.2 + 0.6 * h2, 0.2 + 0.6 * h3);
                vec2 delta = f - center;
                float dist = length(delta);
                float period = 0.28 + 0.26 * h1;
                float cycle = fract(t * period + h2 * 3.7 + h3 * 1.9);
                float maxR = 0.16 + 0.18 * h3;
                if (cycle < 0.76) {
                    float growT = cycle / 0.76;
                    float swell = sin(growT * 1.5707963);
                    float r = mix(0.03, maxR, swell);
                    if (dist < r) {
                        float rn = dist / max(r, 0.001);
                        float domeZ = sqrt(max(1.0 - rn * rn, 0.0));
                        vec2 dir = delta / max(r, 0.001);
                        float weight = smoothstep(0.0, 0.15, growT) * (1.0 - smoothstep(0.70, 0.76, cycle));
                        nTilt += dir * (1.85 * weight);
                        float bFres = pow(1.0 - domeZ, 3.2) * smoothstep(0.0, 0.14, 1.0 - rn);
                        rimMask = max(rimMask, bFres * 1.15 * weight);
                    }
                } else {
                    float popT = (cycle - 0.76) / 0.24;
                    float ripR = mix(maxR * 0.65, maxR * 1.65, popT);
                    float ringDist = abs(dist - ripR);
                    float ring = (1.0 - smoothstep(0.015, 0.06, ringDist)) * (1.0 - popT);
                    popRipple = max(popRipple, ring);
                    nTilt += (delta / max(dist, 0.001)) * ring * 0.55;
                }
            }
        }
    }
    return vec4(nTilt, rimMask, popRipple);
}

void main() {
    float time = u_matParam3.w;
    float flowSpeed = u_matParam2.x;
    float noiseScale = u_matParam2.y;
    bool isLava = u_matParam1.z > 0.5;
    bool isSlime = u_matParam1.y > 0.001 && u_matParam1.z < 0.5;

    // Use world position XZ for seamless tiling across objects. R4/E4-B: 0.5 is a per-meter
    // lane value (u_matParam5.x), pre-scaled by domainScale on the CPU.
    vec2 worldUV = v_worldPos.xz * u_matParam5.x;
    vec2 uv = worldUV * noiseScale;

    // 2-octave domain-warped viscous convection flow (eliminates conveyor-belt linear scrolling).
    vec2 flowPhase = vec2(time * 0.042, -time * 0.031) * flowSpeed;
    vec2 warpUv1 = uv * 0.48 + vec2(sin(time * 0.17 * flowSpeed) * 0.18, cos(time * 0.14 * flowSpeed) * 0.18);
    float wx1 = texture(u_diffuseMap, warpUv1).r - 0.5;
    float wy1 = texture(u_diffuseMap, warpUv1 + vec2(0.37, 0.71)).r - 0.5;
    vec2 warp1 = vec2(wx1, wy1);
    vec2 warpUv2 = uv * 1.12 + warp1 * 0.45 + vec2(-flowPhase.x * 0.6, flowPhase.y * 0.65);
    float wx2 = texture(u_diffuseMap, warpUv2).r - 0.5;
    float wy2 = texture(u_diffuseMap, warpUv2 + vec2(0.53, 0.19)).r - 0.5;
    vec2 warpOffset = warp1 * 0.42 + vec2(wx2, wy2) * 0.18;

    vec2 uv1 = uv + warpOffset + vec2(sin(time * 0.11 * flowSpeed) * 0.12, cos(time * 0.09 * flowSpeed) * 0.12);
    vec2 uv2 = uv * 1.65 - warpOffset * 0.85 + vec2(cos(time * 0.08 * flowSpeed) * 0.10, sin(time * 0.12 * flowSpeed) * 0.10);

    float n1 = dot(texture(u_diffuseMap, uv1).rgb, vec3(0.299, 0.587, 0.114));
    float n2 = dot(texture(u_diffuseMap, uv2).rgb, vec3(0.299, 0.587, 0.114));
    float noise = n1 * 0.62 + n2 * 0.38;

    // Surface normal: the mesh normal (displaced analytically in the vertex stage) tilted by the
    // flowing normal map. normalStrength 0 (default) leaves it untouched.
    // Lava uses smooth trigonometric convection warp + 4-tap morphological crack dilation so
    // razor-thin fissures in lava_crust.webp widen into continuous molten rivers without tearing.
    vec2 lavaUvBase = uv * 0.85 + vec2(time * 0.018, -time * 0.014) * flowSpeed;
    vec2 lavaWarp = vec2(
        sin(lavaUvBase.y * 4.2 + time * 0.35 * flowSpeed) * 0.075 + cos(lavaUvBase.x * 2.9 - time * 0.24 * flowSpeed) * 0.045,
        cos(lavaUvBase.x * 4.1 - time * 0.31 * flowSpeed) * 0.075 + sin(lavaUvBase.y * 3.1 + time * 0.27 * flowSpeed) * 0.045
    );
    vec2 lavaUv = lavaUvBase + lavaWarp;
    float lC = dot(texture(u_diffuseMap, lavaUv).rgb, vec3(0.299, 0.587, 0.114));
    float lD = 0.0045;
    float l1 = texture(u_diffuseMap, lavaUv + vec2(lD, lD)).r;
    float l2 = texture(u_diffuseMap, lavaUv + vec2(-lD, lD)).r;
    float l3 = texture(u_diffuseMap, lavaUv + vec2(lD, -lD)).r;
    float l4 = texture(u_diffuseMap, lavaUv + vec2(-lD, -lD)).r;
    float lMin = min(min(l1, l2), min(l3, l4));
    float lDilated = min(lC, mix(lC, lMin, 0.45));

    vec2 nmUv = isLava ? lavaUv : uv1;
    vec3 nm = texture(u_normalMap, nmUv).rgb * 2.0 - 1.0;
    vec3 N = normalize(v_normal + vec3(nm.x, 0.0, nm.y) * u_matParam0.w);
    vec3 V = normalize(u_viewPos - v_worldPos);
    float softness = max(u_matParam1.w, 0.01);

    vec3 baseColor = sRGBToLinear(u_color.rgb) * (1.0 - smoothstep(0.0, 0.6, noise)) * 1.5;
    vec3 edgeColor = sRGBToLinear(u_specColor.rgb);

    // Depth Fade -- texture() (not texelFetch) so the 1x1 fallback texture's CLAMP_TO_EDGE wrap
    // mode kicks in correctly when no real depth capture exists (same reasoning as OpenWater.frag.glsl).
    vec2 depthUv = gl_FragCoord.xy / vec2(textureSize(u_opaqueDepthMap, 0));
    float bgDepth = texture(u_opaqueDepthMap, depthUv).r;

    float near = u_cameraNearFar.x;
    float far = u_cameraNearFar.y;

    float ndcBg = bgDepth * 2.0 - 1.0;
    float linBgDepth = (2.0 * near * far) / (far + near - ndcBg * (far - near));

    float ndcFrag = gl_FragCoord.z * 2.0 - 1.0;
    float linFragDepth = (2.0 * near * far) / (far + near - ndcFrag * (far - near));

    float depthDiff = linBgDepth - linFragDepth;

    // R4/E4-B: the 1.0 m edge softness travels in u_matParam5.y (÷ domainScale on the CPU).
    float edgeBlend = 1.0 - clamp(depthDiff / u_matParam5.y, 0.0, 1.0);
    float noiseBlend = smoothstep(0.7 - softness * 0.5, 0.7 + softness * 0.5, noise);
    float finalBlend = clamp(noiseBlend + edgeBlend, 0.0, 1.0);

    // Beer-Lambert thickness from the opaque depth capture.
    float thickness = 1.0 - exp(-u_matParam1.y * max(depthDiff, 0.0));

    vec3 emissive = u_matParam3.rgb;
    float pulse = 1.0 + u_matParam2.z * 0.5 * sin(time * u_matParam2.w + noise * 6.2831853);
    vec3 L = normalize(u_dirLightDir);
    float dirShadow = sampleDirShadow(v_worldPos, N);
    float ndl = dot(N, L) * 0.5 + 0.5;
    float shadeMul = mix(1.0, ndl * ndl * 1.6 * mix(0.35, 1.0, dirShadow), u_matParam0.x);

    vec3 finalColor = mix(baseColor, edgeColor, finalBlend);
    float bubbleRim = 0.0;
    float bubblePop = 0.0;

    if (isLava) {
        // 4-stop physical blackbody thermal gradient: matte basalt crust -> crimson cooling rim
        // -> molten orange -> incandescent yellow-white core (>2.5 HDR feeding selective bloom).
        // Hot fissures remain self-luminous and are never darkened by directional shadows.
        float hotRiver = 1.0 - smoothstep(0.02, 0.58, lDilated);
        float hotCore = 1.0 - smoothstep(0.01, 0.28, lC);
        float hot = max(hotRiver, hotCore);
        float crustRelief = mix(0.55, 1.25, smoothstep(0.35, 0.96, lC));
        vec3 lavaCrust = edgeColor * crustRelief * shadeMul;
        vec3 crimsonCol = vec3(0.48, 0.022, 0.003);
        vec3 moltenCol = max(sRGBToLinear(emissive), vec3(1.05, 0.22, 0.01));
        vec3 coreCol = vec3(1.95, 1.15, 0.30);
        vec3 blackbody = mix(crimsonCol, moltenCol, smoothstep(0.15, 0.65, hotRiver));
        blackbody = mix(blackbody, coreCol, smoothstep(0.28, 0.85, hotCore));
        vec3 lavaEmissive = blackbody * smoothstep(0.10, 0.42, hot) * pulse;
        float crustKeep = 1.0 - smoothstep(0.18, 0.60, hotRiver);
        finalColor = lavaCrust * crustKeep + lavaEmissive;
        finalColor = mix(finalColor, edgeColor * 0.85, edgeBlend * 0.28 * crustKeep);
    } else if (isSlime) {
        // Animated swelling and bursting 3D glossy slime bubbles + gelatinous subsurface depth.
        vec4 bubbles = fluidSlimeBubbles(worldUV * 1.9 + warpOffset * 0.55, time * max(flowSpeed, 0.25));
        N = normalize(N + vec3(bubbles.x, 0.0, bubbles.y) * 0.95);
        bubbleRim = bubbles.z;
        bubblePop = bubbles.w;
        float ndvSlime = clamp(dot(N, V), 0.0, 1.0);
        vec3 slimeDeepCore = vec3(0.015, 0.065, 0.025);
        vec3 slimeMidBody = mix(baseColor, sRGBToLinear(u_color.rgb) * vec3(0.85, 1.15, 0.25), 0.55);
        vec3 slimeBody = mix(slimeMidBody, slimeDeepCore, clamp(thickness * 0.72 + (1.0 - ndvSlime) * 0.25, 0.0, 0.85));
        finalColor = mix(slimeBody, edgeColor, clamp(edgeBlend * 0.55, 0.0, 1.0)) * shadeMul;
        finalColor += sRGBToLinear(emissive) * (0.45 + 0.55 * (1.0 - thickness)) * pulse;
        float bubbleBaseDark = clamp(length(bubbles.xy) * 0.32, 0.0, 0.42);
        finalColor *= (1.0 - bubbleBaseDark * (1.0 - bubbleRim));
        finalColor += vec3(0.55, 1.35, 0.12) * (bubbleRim * 0.72 + bubblePop * 0.85);
    } else {
        float hot = 1.0 - smoothstep(0.5 - softness, 0.5 + softness, noise);
        finalColor += sRGBToLinear(emissive) * mix(1.0, hot, u_matParam1.z) * pulse;
        finalColor *= shadeMul;
    }

    float ndv = clamp(dot(N, V), 0.0, 1.0);
    // R4: rim exponent is a raw dimensionless look scalar in u_matParam5.w (default 3.0).
    float rim = pow(1.0 - ndv, u_matParam5.w) * u_matParam0.y;
    float ndh = clamp(dot(N, normalize(L + V)), 0.0, 1.0);
    if (isSlime) {
        finalColor += vec3(0.55, 1.25, 0.12) * rim;
        float slimeSpec = pow(ndh, max(u_matParam1.x, 160.0)) * max(u_matParam0.z, 0.45) * dirShadow;
        finalColor += u_dirLightColor * slimeSpec;
    } else {
        finalColor += edgeColor * rim;
        finalColor += u_dirLightColor * pow(ndh, max(u_matParam1.x, 1.0)) * u_matParam0.z * dirShadow;
    }

    // R4: alpha floor is a raw dimensionless look scalar in u_matParam5.z (default 0.25).
    float alpha = mix(1.0, clamp(thickness + rim + bubbleRim * 0.35 + bubblePop * 0.25, u_matParam5.z, 1.0), step(0.0001, u_matParam1.y));

    if (u_matParam9.x > 0.0) {
        vec4 mirrorClip = u_vp * vec4(v_worldPos, 1.0);
        vec2 mirrorUv = clamp(mirrorClip.xy / mirrorClip.w * 0.5 + 0.5 + worldDirToScreen(vec3(N.x, 0.0, N.z)) * u_matParam9.y, vec2(0.001), vec2(0.999));
        float mirrorLod = clamp(u_matParam9.z * 7.0, 0.0, 7.0);
        vec3 mirror = targetToLinear(textureLod(u_reflectionMap, mirrorUv, mirrorLod).rgb) / max(u_exposure, 0.001);
        float fresnel = pow(1.0 - ndv, 5.0);
        finalColor = mix(finalColor, mirror, (0.02 + 0.98 * fresnel) * u_matParam9.x);
    }

    finalColor *= u_exposure;
    // Same guard as FluidSurface.frag.wgsl: without post-processing (u_gamma != 1.0) this pass is the
    // final one, so the HDR emissive/specular terms are clamped here; a no-op with post-processing.
    finalColor = forwardToneMap(finalColor);
    finalColor = linearToSRGB(finalColor);

    fragColor = vec4(finalColor, alpha);
    [FOG_CALC]
}
