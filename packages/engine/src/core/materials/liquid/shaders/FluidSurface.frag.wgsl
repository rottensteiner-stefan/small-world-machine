fn fluidHash(p: vec2<f32>) -> f32 {
    return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453123);
}

// Procedural animated swelling and bursting 3D slime bubbles.
// Returns [normalTiltX, normalTiltZ, limeRimMask, popRippleMask].
fn fluidSlimeBubbles(p: vec2<f32>, t: f32) -> vec4<f32> {
    let cell = floor(p);
    let f = fract(p);
    var nTilt = vec2<f32>(0.0);
    var rimMask: f32 = 0.0;
    var popRipple: f32 = 0.0;
    for (var y: i32 = -1; y <= 1; y = y + 1) {
        for (var x: i32 = -1; x <= 1; x = x + 1) {
            let nb = vec2<f32>(f32(x), f32(y));
            let cid = cell + nb;
            let h1 = fluidHash(cid);
            if (h1 > 0.35) {
                let h2 = fluidHash(cid + vec2<f32>(17.3, 41.7));
                let h3 = fluidHash(cid + vec2<f32>(63.1, 11.9));
                let center = nb + vec2<f32>(0.2 + 0.6 * h2, 0.2 + 0.6 * h3);
                let delta = f - center;
                let dist = length(delta);
                let period = 0.28 + 0.26 * h1;
                let cycle = fract(t * period + h2 * 3.7 + h3 * 1.9);
                let maxR = 0.16 + 0.18 * h3;
                if (cycle < 0.76) {
                    let growT = cycle / 0.76;
                    let swell = sin(growT * 1.5707963);
                    let r = mix(0.03, maxR, swell);
                    if (dist < r) {
                        let rn = dist / max(r, 0.001);
                        let domeZ = sqrt(max(1.0 - rn * rn, 0.0));
                        let dir = delta / max(r, 0.001);
                        let weight = smoothstep(0.0, 0.15, growT) * (1.0 - smoothstep(0.70, 0.76, cycle));
                        nTilt += dir * (1.85 * weight);
                        let bFres = pow(1.0 - domeZ, 3.2) * smoothstep(0.0, 0.14, 1.0 - rn);
                        rimMask = max(rimMask, bFres * 1.15 * weight);
                    }
                } else {
                    let popT = (cycle - 0.76) / 0.24;
                    let ripR = mix(maxR * 0.65, maxR * 1.65, popT);
                    let ringDist = abs(dist - ripR);
                    let ring = (1.0 - smoothstep(0.015, 0.06, ringDist)) * (1.0 - popT);
                    popRipple = max(popRipple, ring);
                    nTilt += (delta / max(dist, 0.001)) * ring * 0.55;
                }
            }
        }
    }
    return vec4<f32>(nTilt, rimMask, popRipple);
}

@fragment fn fs(i: Out) -> @location(0) vec4<f32> {
    let time = obj.matParam3.w;
    let flowSpeed = obj.matParam2.x;
    let noiseScale = obj.matParam2.y;
    let isLava = obj.matParam1.z > 0.5;
    let isSlime = obj.matParam1.y > 0.001 && obj.matParam1.z < 0.5;

    // Use world position XZ for seamless tiling. R4/E4-B: the 0.5 world-XZ noise frequency is a
    // per-meter lane value (u_matParam5.x), pre-scaled by domainScale on the CPU.
    let worldUV = i.wp.xz * obj.matParam5.x;
    let uv = worldUV * noiseScale;

    // 2-octave domain-warped viscous convection flow (eliminates conveyor-belt linear scrolling).
    let flowPhase = vec2<f32>(time * 0.042, -time * 0.031) * flowSpeed;
    let warpUv1 = uv * 0.48 + vec2<f32>(sin(time * 0.17 * flowSpeed) * 0.18, cos(time * 0.14 * flowSpeed) * 0.18);
    let wx1 = textureSample(u_diffuseMap, s, warpUv1).r - 0.5;
    let wy1 = textureSample(u_diffuseMap, s, warpUv1 + vec2<f32>(0.37, 0.71)).r - 0.5;
    let warp1 = vec2<f32>(wx1, wy1);
    let warpUv2 = uv * 1.12 + warp1 * 0.45 + vec2<f32>(-flowPhase.x * 0.6, flowPhase.y * 0.65);
    let wx2 = textureSample(u_diffuseMap, s, warpUv2).r - 0.5;
    let wy2 = textureSample(u_diffuseMap, s, warpUv2 + vec2<f32>(0.53, 0.19)).r - 0.5;
    let warpOffset = warp1 * 0.42 + vec2<f32>(wx2, wy2) * 0.18;

    let uv1 = uv + warpOffset + vec2<f32>(sin(time * 0.11 * flowSpeed) * 0.12, cos(time * 0.09 * flowSpeed) * 0.12);
    let uv2 = uv * 1.65 - warpOffset * 0.85 + vec2<f32>(cos(time * 0.08 * flowSpeed) * 0.10, sin(time * 0.12 * flowSpeed) * 0.10);

    let tex1 = textureSample(u_diffuseMap, s, uv1).rgb;
    let tex2 = textureSample(u_diffuseMap, s, uv2).rgb;
    let n1 = dot(tex1, vec3<f32>(0.299, 0.587, 0.114));
    let n2 = dot(tex2, vec3<f32>(0.299, 0.587, 0.114));
    let noise = n1 * 0.62 + n2 * 0.38;

    // Surface normal: mesh normal (displaced analytically in the vertex stage) tilted by the
    // flowing normal map. normalStrength 0 (default) leaves it untouched.
    // Lava uses smooth trigonometric convection warp + 4-tap morphological crack dilation so
    // razor-thin fissures in lava_crust.webp widen into continuous molten rivers without tearing.
    let lavaUvBase = uv * 0.85 + vec2<f32>(time * 0.018, -time * 0.014) * flowSpeed;
    let lavaWarp = vec2<f32>(
        sin(lavaUvBase.y * 4.2 + time * 0.35 * flowSpeed) * 0.075 + cos(lavaUvBase.x * 2.9 - time * 0.24 * flowSpeed) * 0.045,
        cos(lavaUvBase.x * 4.1 - time * 0.31 * flowSpeed) * 0.075 + sin(lavaUvBase.y * 3.1 + time * 0.27 * flowSpeed) * 0.045
    );
    let lavaUv = lavaUvBase + lavaWarp;
    let lC = dot(textureSample(u_diffuseMap, s, lavaUv).rgb, vec3<f32>(0.299, 0.587, 0.114));
    let lD = 0.0045;
    let l1 = textureSample(u_diffuseMap, s, lavaUv + vec2<f32>(lD, lD)).r;
    let l2 = textureSample(u_diffuseMap, s, lavaUv + vec2<f32>(-lD, lD)).r;
    let l3 = textureSample(u_diffuseMap, s, lavaUv + vec2<f32>(lD, -lD)).r;
    let l4 = textureSample(u_diffuseMap, s, lavaUv + vec2<f32>(-lD, -lD)).r;
    let lMin = min(min(l1, l2), min(l3, l4));
    let lDilated = min(lC, mix(lC, lMin, 0.45));

    let nmUv = mix(uv1, lavaUv, select(0.0, 1.0, isLava));
    let nm = textureSample(u_normalMap, s, nmUv).rgb * 2.0 - 1.0;
    var N = normalize(i.n + vec3<f32>(nm.x, 0.0, nm.y) * obj.matParam0.w);
    let V = normalize(global.viewPos.xyz - i.wp);
    let softness = max(obj.matParam1.w, 0.01);

    let baseColor = sRGBToLinear(obj.color.rgb) * (1.0 - smoothstep(0.0, 0.6, noise)) * 1.5;
    let edgeCol = sRGBToLinear(obj.specColor.rgb);

    // Depth Fade
    let fragPosCoords = vec2<i32>(i.pos.xy);
    let bgDepth = textureLoad(u_opaqueDepthMap, fragPosCoords, 0);

    let near = global.cameraNearFar.x;
    let far = global.cameraNearFar.y;

    let ndcBg = bgDepth * 2.0 - 1.0;
    let linBgDepth = (2.0 * near * far) / (far + near - ndcBg * (far - near));

    let ndcFrag = i.pos.z * 2.0 - 1.0;
    let linFragDepth = (2.0 * near * far) / (far + near - ndcFrag * (far - near));

    let depthDiff = linBgDepth - linFragDepth;

    // R4/E4-B: the 1.0 m edge softness travels in u_matParam5.y (÷ domainScale on the CPU).
    let edgeBlend = 1.0 - saturate(depthDiff / obj.matParam5.y);
    let noiseBlend = smoothstep(0.7 - softness * 0.5, 0.7 + softness * 0.5, noise);
    let finalBlend = saturate(noiseBlend + edgeBlend);

    // Beer-Lambert thickness from the opaque depth capture.
    let thickness = 1.0 - exp(-obj.matParam1.y * max(depthDiff, 0.0));

    let emissive = obj.matParam3.xyz;
    let pulse = 1.0 + obj.matParam2.z * 0.5 * sin(time * obj.matParam2.w + noise * 6.2831853);
    let L = normalize(global.dirLightDir.xyz);
    let dirShadow = sampleDirShadow(i.wp, N);
    let ndl = dot(N, L) * 0.5 + 0.5;
    let shadeMul = mix(1.0, ndl * ndl * 1.6 * mix(0.35, 1.0, dirShadow), obj.matParam0.x);

    var color = mix(baseColor, edgeCol, finalBlend);
    var bubbleRim: f32 = 0.0;
    var bubblePop: f32 = 0.0;

    if (isLava) {
        // 4-stop physical blackbody thermal gradient: matte basalt crust -> crimson cooling rim
        // -> molten orange -> incandescent yellow-white core (>2.5 HDR feeding selective bloom).
        // Hot fissures remain self-luminous and are never darkened by directional shadows.
        let hotRiver = 1.0 - smoothstep(0.02, 0.58, lDilated);
        let hotCore = 1.0 - smoothstep(0.01, 0.28, lC);
        let hot = max(hotRiver, hotCore);
        let crustRelief = mix(0.55, 1.25, smoothstep(0.35, 0.96, lC));
        let lavaCrust = edgeCol * crustRelief * shadeMul;
        let crimsonCol = vec3<f32>(0.48, 0.022, 0.003);
        let moltenCol = max(sRGBToLinear(emissive), vec3<f32>(1.05, 0.22, 0.01));
        let coreCol = vec3<f32>(1.95, 1.15, 0.30);
        var blackbody = mix(crimsonCol, moltenCol, smoothstep(0.15, 0.65, hotRiver));
        blackbody = mix(blackbody, coreCol, smoothstep(0.28, 0.85, hotCore));
        let lavaEmissive = blackbody * smoothstep(0.10, 0.42, hot) * pulse;
        let crustKeep = 1.0 - smoothstep(0.18, 0.60, hotRiver);
        color = lavaCrust * crustKeep + lavaEmissive;
        // Cool slightly into dark crust along pool contact wall.
        color = mix(color, edgeCol * 0.85, edgeBlend * 0.28 * crustKeep);
    } else if (isSlime) {
        // Animated swelling and bursting 3D glossy slime bubbles + gelatinous subsurface depth.
        let bubbles = fluidSlimeBubbles(worldUV * 1.9 + warpOffset * 0.55, time * max(flowSpeed, 0.25));
        N = normalize(N + vec3<f32>(bubbles.x, 0.0, bubbles.y) * 0.95);
        bubbleRim = bubbles.z;
        bubblePop = bubbles.w;
        let ndvSlime = clamp(dot(N, V), 0.0, 1.0);
        let slimeDeepCore = vec3<f32>(0.015, 0.065, 0.025);
        let slimeMidBody = mix(baseColor, sRGBToLinear(obj.color.rgb) * vec3<f32>(0.85, 1.15, 0.25), 0.55);
        let slimeBody = mix(slimeMidBody, slimeDeepCore, clamp(thickness * 0.72 + (1.0 - ndvSlime) * 0.25, 0.0, 0.85));
        color = mix(slimeBody, edgeCol, saturate(edgeBlend * 0.55)) * shadeMul;
        color += sRGBToLinear(emissive) * (0.45 + 0.55 * (1.0 - thickness)) * pulse;
        let bubbleBaseDark = clamp(length(bubbles.xy) * 0.32, 0.0, 0.42);
        color *= (1.0 - bubbleBaseDark * (1.0 - bubbleRim));
        // Luminous bioluminescent lime bubble crests and pop ripples (subtle HDR bloom lift).
        color += vec3<f32>(0.55, 1.35, 0.12) * (bubbleRim * 0.72 + bubblePop * 0.85);
    } else {
        let hot = 1.0 - smoothstep(0.5 - softness, 0.5 + softness, noise);
        color += sRGBToLinear(emissive) * mix(1.0, hot, obj.matParam1.z) * pulse;
        color *= shadeMul;
    }

    let ndv = clamp(dot(N, V), 0.0, 1.0);
    // R4: rim exponent is a raw dimensionless look scalar in u_matParam5.w (default 3.0).
    let rim = pow(1.0 - ndv, obj.matParam5.w) * obj.matParam0.y;
    let ndh = clamp(dot(N, normalize(L + V)), 0.0, 1.0);
    if (isSlime) {
        color += vec3<f32>(0.55, 1.25, 0.12) * rim;
        let slimeSpec = pow(ndh, max(obj.matParam1.x, 160.0)) * max(obj.matParam0.z, 0.45) * dirShadow;
        color += global.dirLightColor.rgb * slimeSpec;
    } else {
        color += edgeCol * rim;
        color += global.dirLightColor.rgb * pow(ndh, max(obj.matParam1.x, 1.0)) * obj.matParam0.z * dirShadow;
    }

    // R4: alpha floor is a raw dimensionless look scalar in u_matParam5.z (default 0.25).
    let alpha = mix(1.0, clamp(thickness + rim + bubbleRim * 0.35 + bubblePop * 0.25, obj.matParam5.z, 1.0), step(0.0001, obj.matParam1.y));

    if (obj.matParam9.x > 0.0) {
        let mirrorClip = global.vp * vec4<f32>(i.wp, 1.0);
        let mirrorNdc = mirrorClip.xy / mirrorClip.w;
        let mirrorUv = clamp(
            vec2<f32>(mirrorNdc.x * 0.5 + 0.5, mirrorNdc.y * -0.5 + 0.5) + worldDirToScreen(vec3f(N.x, 0.0, N.z)) * obj.matParam9.y,
            vec2<f32>(0.001), vec2<f32>(0.999));
        let mirrorLod = clamp(obj.matParam9.z * 7.0, 0.0, 7.0);
        let mirror = targetToLinear(textureSampleLevel(u_reflectionMap, s, mirrorUv, mirrorLod).rgb) / max(global.exposure, 0.001);
        let fresnel = pow(1.0 - ndv, 5.0);
        color = mix(color, mirror, (0.02 + 0.98 * fresnel) * obj.matParam9.x);
    }

    // Exposure
    color *= global.exposure;

    // Tonemapping guard
    color = forwardToneMap(color);

    // Gamma correction
    color = linearToSRGB(color);

    [WGSL_FOG_CALC]

    return vec4<f32>(color, alpha);
}