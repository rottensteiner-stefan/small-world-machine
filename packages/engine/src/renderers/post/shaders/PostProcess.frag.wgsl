@group(0) @binding(0) var hdrSampler: sampler;
@group(0) @binding(1) var hdrTexture: texture_2d<f32>;
@group(0) @binding(3) var bloomTexture: texture_2d<f32>;
@group(0) @binding(4) var hbaoTexture: texture_2d<f32>;
@group(0) @binding(5) var lightShaftsTexture: texture_2d<f32>;
@group(0) @binding(6) var volumetricFogTexture: texture_2d<f32>;
// Adapted exposure multiplier in .r (ADR 0061); a white 1x1 stand-in while auto exposure is off.
@group(0) @binding(7) var autoExposureTexture: texture_2d<f32>;
@group(0) @binding(8) var lutTexture: texture_3d<f32>;
@group(0) @binding(9) var contactShadowsTexture: texture_2d<f32>;

// Structural constants (overwritten at compilation time) -- these gate real code paths (branch
// taken / sample count), unlike the continuous tuning values below, which live in `dyn` instead
// so tuning them doesn't recompile the shader.
const u_toneMappingMode: u32 = 0u;
const u_toneMappingWhite: f32 = 4.0;
const u_colorGradingEnabled: u32 = 0u;
const u_lutGradingEnabled: u32 = 0u;
const u_lutSize: f32 = 32.0;
const u_vignetteEnabled: u32 = 0u;
const u_grainEnabled: u32 = 0u;
const u_bloomEnabled: u32 = 0u;
const u_hbaoEnabled: u32 = 0u;
const u_contactShadowsEnabled: u32 = 0u;
const u_lightShaftsEnabled: u32 = 0u;
const u_volumetricFogEnabled: u32 = 0u;
const u_quantizeEnabled: u32 = 0u;
const u_outlineEnabled: u32 = 0u;
const u_flashEnabled: u32 = 0u;
const u_filterMode: u32 = 0u;

// Continuous post-process tuning values, written every frame via queue.writeBuffer -- unlike the
// structural consts above, changing these never triggers a shader recompile.
struct DynUniforms {
    a: vec4f, // [time, exposure, inverseGamma, vignetteOffset]
    b: vec4f, // [vignetteDarkness, vignetteRoundness, grainIntensity, bloomIntensity]
    c: vec4f, // [quantizeSteps, outlineThickness, outlineSensitivity, gainB]
    bloomColor: vec4f,
    outlineColor: vec4f,
    // Parametric color grading -- see ColorGradingElement.ts. Distinct from the filterMode
    // camera-look presets (FILTER_COLOR_GRADING below).
    grading0: vec4f, // [contrast, saturation, temperature, tint]
    grading1: vec4f, // [liftR, liftG, liftB, gammaR]
    grading2: vec4f, // [gammaG, gammaB, gainR, gainG]
    singularityPos: vec4f, // [screenPosX, screenPosY, screenPosZ, eventHorizonRadius]
    lensingParams: vec4f, // [strength, spaghettification, relativisticBeaming, ringGlowIntensity]
    flashParams: vec4f, // [color.r, color.g, color.b, intensity]
    shaftsParams: vec4f, // [intensity, density, lutIntensity, lutSize]
    shaftsColor: vec4f, // [r, g, b, 1.0] RESERVED: unread (tint is baked into the shafts texture by the raymarch); kept for layout stability
}
@group(0) @binding(2) var<uniform> dyn: DynUniforms;

// Reliable finite test (exponent bits all ones = Inf/NaN); `x == x` may be folded by the compiler.
fn isFiniteF32(x: f32) -> bool {
    return (bitcast<u32>(x) & 0x7f800000u) != 0x7f800000u;
}
fn isFiniteVec3(v: vec3f) -> bool {
    return isFiniteF32(v.x) && isFiniteF32(v.y) && isFiniteF32(v.z);
}

fn random(st: vec2f) -> f32 {
    var p3  = fract(vec3f(st.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Tone operators shared with the forward pass (shared/tone_operators.wgsl).
[WGSL_TONE_OPERATORS]

// Linear -> sRGB gamma correction (exact piecewise IEC 61966-2-1 with custom gamma scaling fallback)
fn linearToSRGB(linear: vec3f, invGamma: f32) -> vec3f {
    let c = clamp(linear, vec3f(0.0), vec3f(1.0));
    let lo = c * 12.92;
    let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - vec3f(0.055);
    let srgb = select(hi, lo, c <= vec3f(0.0031308));
    if (abs(invGamma - (1.0 / 2.2)) < 0.001) {
        return srgb;
    }
    return pow(srgb, vec3f(2.2 * invGamma));
}

@fragment
fn fs_main(@location(0) uv: vec2f, @builtin(position) coord: vec4f) -> @location(0) vec4f {
    let u_time = dyn.a.x;
    let u_exposure = dyn.a.y;
    let u_inverseGamma = dyn.a.z;
    let u_vignetteOffset = dyn.a.w;
    let u_vignetteDarkness = dyn.b.x;
    let u_vignetteRoundness = dyn.b.y;
    let u_grainIntensity = dyn.b.z;
    let u_bloomIntensity = dyn.b.w;
    let u_quantizeSteps = dyn.c.x;
    let u_outlineThickness = dyn.c.y;
    let u_outlineSensitivity = dyn.c.z;
    let u_bloomColor = dyn.bloomColor.rgb;
    let u_outlineColor = dyn.outlineColor.rgb;
    let u_contrast = dyn.grading0.x;
    let u_saturation = dyn.grading0.y;
    let u_temperature = dyn.grading0.z;
    let u_tint = dyn.grading0.w;
    let u_liftColor = dyn.grading1.xyz;
    let u_gammaColor = vec3f(dyn.grading1.w, dyn.grading2.x, dyn.grading2.y);
    let u_gainColor = vec3f(dyn.grading2.z, dyn.grading2.w, dyn.c.w);
    let u_flashColor = dyn.flashParams.rgb;
    let u_flashIntensity = dyn.flashParams.w;

    let dims = vec2f(textureDimensions(hdrTexture, 0));

    var distortUv = uv;

    // Cyber Glitch (mode 3)
    if (3u == u_filterMode) {
[FILTER_GLITCH_DISTORT]
    }
    // VHS Tape (mode 4)
    else if (4u == u_filterMode) {
[FILTER_VHS_DISTORT]
    }
    // Night Vision (mode 1)
    else if (1u == u_filterMode) {
        let jitter = (random(vec2f(u_time * 10.0, uv.y)) - 0.5) * 0.001;
        distortUv.x += jitter;
    }
    // Old Projector (mode 6)
    else if (6u == u_filterMode) {
        let shakeX = (random(vec2f(u_time * 6.0, 1.0)) - 0.5) * 0.002;
        let shakeY = (random(vec2f(u_time * 10.0, 2.0)) - 0.5) * 0.004;
        var jump = 0.0;
        if (random(vec2f(floor(u_time * 4.0), 3.0)) > 0.88) {
            jump = (random(vec2f(u_time, 4.0)) - 0.5) * 0.012;
        }
        distortUv.x += shakeX;
        distortUv.y += shakeY + jump;
    }

    // Gravitational Lensing (mode 8)
    var ringGlow: f32 = 0.0;
    var beaming: f32 = 1.0;
    var colorShift: vec3f = vec3f(1.0);
    let eh = select(0.03, dyn.singularityPos.w, dyn.singularityPos.w > 0.0);
    if (8u == u_filterMode) {
        if (dyn.singularityPos.z >= -1.0) {
            let aspect = dims.x / dims.y;
            let center = dyn.singularityPos.xy * 0.5 + vec2f(0.5);
            var dir = uv - center;
            dir.x *= aspect; // Make circle instead of ellipse
            let dist = length(dir);
            let strength = select(0.25, dyn.lensingParams.x, dyn.lensingParams.x > 0.0);
            let spaghettiFactor = select(0.15, dyn.lensingParams.y, dyn.lensingParams.y >= 0.0);
            let beamingFactor = select(1.2, dyn.lensingParams.z, dyn.lensingParams.z > 0.0);
            let ringGlowMult = select(2.5, dyn.lensingParams.w, dyn.lensingParams.w >= 0.0);

            if (dist > eh) {
                let bending = (eh * eh) / (dist * dist);
                var disp = dir / dist; // normalized
                disp.x /= aspect; // back to uv space

                // Spaghettisation: geometric radial stretching along the gravitational gradient near horizon
                let spaghetti = pow(eh / dist, 3.0) * spaghettiFactor;
                distortUv = uv - (disp * (bending * strength + spaghetti));

                // Relativistic Beaming / Doppler effect (approaching left side boosted, receding right side dimmed)
                let dopplerFactor = -disp.x * aspect * beamingFactor;
                beaming = clamp(1.0 + dopplerFactor, 0.2, 3.0);

                // Relativistic Doppler Color Shift (Blueshift on approaching side, redshift on receding side)
                if (dopplerFactor > 0.0) {
                    colorShift = mix(vec3f(1.0), vec3f(0.8, 1.0, 1.4), clamp(dopplerFactor * 0.5, 0.0, 1.0));
                } else {
                    colorShift = mix(vec3f(1.0), vec3f(1.2, 0.6, 0.4), clamp(-dopplerFactor * 0.5, 0.0, 1.0));
                }

                // Einstein-Ring Glow directly along the photon sphere boundary
                if (dist < eh + 0.015) {
                    let glowFactor = smoothstep(eh + 0.015, eh, dist);
                    ringGlow = pow(glowFactor, 3.0) * ringGlowMult * beaming;
                }
            } else {
                distortUv = vec2f(-1.0);
            }
        }
    }

    var hdr: vec3f;
    if (3u == u_filterMode) { // Cyber Glitch (High CA)
        let dir = distortUv - 0.5;
        let shift = 0.025 + 0.015 * sin(u_time * 4.0);
        hdr = vec3f(
            textureSample(hdrTexture, hdrSampler, distortUv - dir * shift).r,
            textureSample(hdrTexture, hdrSampler, distortUv).g,
            textureSample(hdrTexture, hdrSampler, distortUv + dir * shift).b
        );
    } else if (4u == u_filterMode) { // VHS Tape (Linear CA)
        hdr = vec3f(
            textureSample(hdrTexture, hdrSampler, distortUv - vec2f(0.008, 0.0)).r,
            textureSample(hdrTexture, hdrSampler, distortUv).g,
            textureSample(hdrTexture, hdrSampler, distortUv + vec2f(0.008, 0.0)).b
        );
    } else if (2u == u_filterMode) { // Noir Detective (Edge CA)
        let dir = distortUv - 0.5;
        let shift = 0.006 * length(dir);
        hdr = vec3f(
            textureSample(hdrTexture, hdrSampler, distortUv - dir * shift).r,
            textureSample(hdrTexture, hdrSampler, distortUv).g,
            textureSample(hdrTexture, hdrSampler, distortUv + dir * shift).b
        );
    } else {
        hdr = textureSample(hdrTexture, hdrSampler, distortUv).rgb;
    }

    if (8u == u_filterMode) {
        if (dyn.singularityPos.z >= -1.0) {
            let aspect = dims.x / dims.y;
            let center = dyn.singularityPos.xy * 0.5 + vec2f(0.5);
            var dir = uv - center;
            dir.x *= aspect;
            let dist = length(dir);
            if (dist < eh) {
                hdr = vec3f(0.0);
            } else {
                if (dist < 0.35) {
                    let diskMask = smoothstep(0.35, eh, dist);
                    hdr = hdr * mix(vec3f(1.0), beaming * colorShift, diskMask);
                }
                if (ringGlow > 0.0) {
                    hdr += vec3f(1.0, 0.4, 0.08) * ringGlow;
                }
            }
        }
    }

    // Volumetric Fog (true 3D froxel, ADR 0031) -- composited BEFORE bloom so fog transmittance
    // attenuates the raw scene radiance rather than camera-lens bloom scatter.
    if (1u == u_volumetricFogEnabled) {
        let fog = textureSample(volumetricFogTexture, hdrSampler, distortUv);
        if (isFiniteVec3(fog.rgb) && isFiniteF32(fog.a)) {
            hdr = hdr * clamp(fog.a, 0.0, 1.0) + fog.rgb;
        }
    }

    // Volumetric Light Shafts (In-Scattering) -- additive linear HDR lighting before bloom
    if (1u == u_lightShaftsEnabled) {
        let shafts = textureSample(lightShaftsTexture, hdrSampler, distortUv).rgb;
        if (isFiniteVec3(shafts)) {
            hdr += shafts * dyn.shaftsParams.x;
        }
    }

    // Bloom
    if (1u == u_bloomEnabled) {
        var bloom: vec3f;
        if (3u == u_filterMode) {
            let dir = distortUv - 0.5;
            let shift = 0.025 + 0.015 * sin(u_time * 4.0);
            bloom = vec3f(
                textureSample(bloomTexture, hdrSampler, distortUv - dir * shift).r,
                textureSample(bloomTexture, hdrSampler, distortUv).g,
                textureSample(bloomTexture, hdrSampler, distortUv + dir * shift).b
            );
        } else if (4u == u_filterMode) {
            bloom = vec3f(
                textureSample(bloomTexture, hdrSampler, distortUv - vec2f(0.008, 0.0)).r,
                textureSample(bloomTexture, hdrSampler, distortUv).g,
                textureSample(bloomTexture, hdrSampler, distortUv + vec2f(0.008, 0.0)).b
            );
        } else {
            bloom = textureSample(bloomTexture, hdrSampler, distortUv).rgb;
        }

        if (8u == u_filterMode) {
            if (dyn.singularityPos.z >= -1.0) {
                let aspect = dims.x / dims.y;
                let center = dyn.singularityPos.xy * 0.5 + vec2f(0.5);
                var dir = uv - center;
                dir.x *= aspect;
                if (length(dir) < eh) {
                    bloom = vec3f(0.0);
                }
            }
        }

        hdr += bloom * u_bloomIntensity * u_bloomColor;
    }

    // Ambient Occlusion (HBAO) -- darkens the linear scene color before tonemapping, since it
    // approximates occluded incoming light rather than a display-referred image adjustment.
    // Four hardware-bilinear taps average the 4x4 Bayer-dithered HBAO tile to zero pattern noise.
    if (1u == u_hbaoEnabled) {
        let aoTexel = 1.0 / dims;
        let ao0 = textureSample(hbaoTexture, hdrSampler, distortUv + vec2f(-0.5, -0.5) * aoTexel).r;
        let ao1 = textureSample(hbaoTexture, hdrSampler, distortUv + vec2f( 1.5, -0.5) * aoTexel).r;
        let ao2 = textureSample(hbaoTexture, hdrSampler, distortUv + vec2f(-0.5,  1.5) * aoTexel).r;
        let ao3 = textureSample(hbaoTexture, hdrSampler, distortUv + vec2f( 1.5,  1.5) * aoTexel).r;
        let hbaoVal = (ao0 + ao1 + ao2 + ao3) * 0.25;
        // clamp() is unspecified for NaN input, so skip the multiply on non-finite values.
        if (isFiniteF32(hbaoVal)) {
            hdr *= clamp(hbaoVal, 0.0, 1.0);
        }
    }

    // Screen-space contact shadows (Bend Studio method / Days Gone): 4-tap filter averages noise
    if (1u == u_contactShadowsEnabled) {
        let csTexel = 1.0 / dims;
        let cs0 = textureSample(contactShadowsTexture, hdrSampler, distortUv + vec2f(-0.5, -0.5) * csTexel).r;
        let cs1 = textureSample(contactShadowsTexture, hdrSampler, distortUv + vec2f( 1.5, -0.5) * csTexel).r;
        let cs2 = textureSample(contactShadowsTexture, hdrSampler, distortUv + vec2f(-0.5,  1.5) * csTexel).r;
        let cs3 = textureSample(contactShadowsTexture, hdrSampler, distortUv + vec2f( 1.5,  1.5) * csTexel).r;
        let csVal = (cs0 + cs1 + cs2 + cs3) * 0.25;
        if (isFiniteF32(csVal)) {
            hdr *= clamp(csVal, 0.0, 1.0);
        }
    }

    // Mode and white point are compile-time constants: the dispatch folds to one operator.
    // Auto exposure (ADR 0061) scales the scene radiance ahead of the artistic exposure bias.
    hdr *= textureLoad(autoExposureTexture, vec2i(0, 0), 0).r;
    let tonemapped = toneMapOperator(hdr * u_exposure, i32(u_toneMappingMode), u_toneMappingWhite);

    var srgb = linearToSRGB(tonemapped, u_inverseGamma);

    // Color Grading (Kontrast/Sättigung/Temperatur-Tint/Lift-Gamma-Gain) in linear space BEFORE sRGB encode
    if (1u == u_colorGradingEnabled) {
        var graded = (tonemapped - 0.5) * u_contrast + 0.5;

        let luma = dot(graded, vec3f(0.2126, 0.7152, 0.0722));
        graded = mix(vec3f(luma), graded, u_saturation);

        // Leichte multiplikative Näherung des Weißabgleichs, kein physikalisches CCT/LMS-Modell.
        graded *= vec3f(1.0 + u_temperature * 0.4 - u_tint * 0.4,
                        1.0 + u_tint * 0.2,
                        1.0 - u_temperature * 0.4 - u_tint * 0.4);

        // Lift/Gamma/Gain (ASC-CDL-Stil)
        graded = graded * u_gainColor + u_liftColor * (1.0 - graded);
        graded = pow(clamp(graded, vec3f(0.0), vec3f(1.0)), 1.0 / max(u_gammaColor, vec3f(0.01)));
        srgb = linearToSRGB(graded, u_inverseGamma);
    }

    // 3D LUT Color Grading
    if (1u == u_lutGradingEnabled) {
        let lutCoord = clamp(srgb, vec3f(0.0), vec3f(1.0)) * ((u_lutSize - 1.0) / u_lutSize) + (0.5 / u_lutSize);
        let lutColor = textureSample(lutTexture, hdrSampler, lutCoord).rgb;
        srgb = mix(srgb, lutColor, dyn.shaftsParams.z);
    }

    // Apply Vignette if enabled
    if (1u == u_vignetteEnabled) {
        let d_uv = abs(distortUv - vec2f(0.5)) * 2.0;
        var d = 0.0;
        if (u_vignetteRoundness == 2.0) {
            d = length(d_uv);
        } else {
            d = pow(pow(d_uv.x, u_vignetteRoundness) + pow(d_uv.y, u_vignetteRoundness), 1.0 / u_vignetteRoundness);
        }
        let d_old_scale = d * 0.5;
        let innerRadius = u_vignetteOffset * 0.5;
        let vignette = 1.0 - smoothstep(innerRadius, u_vignetteOffset, d_old_scale);
        srgb *= mix(1.0, vignette, clamp(u_vignetteDarkness, 0.0, 1.0));
    }

    // Apply Film Grain
    if (1u == u_grainEnabled) {
        let noise = random(uv * dims + vec2f(u_time, -u_time));
        let grain = (noise - 0.5) * u_grainIntensity;
        srgb += vec3f(grain);
    }

    // Filter modes
[FILTER_COLOR_GRADING]

    // Quantize Colors (Posterization / Color Banding)
    if (1u == u_quantizeEnabled) {
        srgb = floor(srgb * u_quantizeSteps) / u_quantizeSteps;
    }

    // Apply Toon / Graphic Novel Outline (Sobel Edge Detection on Reinhard-compressed scene luminance)
    if (1u == u_outlineEnabled) {
        let texel = vec2f(u_outlineThickness) / dims;
        let rTL = max(textureSample(hdrTexture, hdrSampler, distortUv + vec2f(-texel.x,  texel.y)).rgb, vec3f(0.0));
        let rTC = max(textureSample(hdrTexture, hdrSampler, distortUv + vec2f( 0.0,      texel.y)).rgb, vec3f(0.0));
        let rTR = max(textureSample(hdrTexture, hdrSampler, distortUv + vec2f( texel.x,  texel.y)).rgb, vec3f(0.0));
        let rML = max(textureSample(hdrTexture, hdrSampler, distortUv + vec2f(-texel.x,  0.0)).rgb, vec3f(0.0));
        let rMR = max(textureSample(hdrTexture, hdrSampler, distortUv + vec2f( texel.x,  0.0)).rgb, vec3f(0.0));
        let rBL = max(textureSample(hdrTexture, hdrSampler, distortUv + vec2f(-texel.x, -texel.y)).rgb, vec3f(0.0));
        let rBC = max(textureSample(hdrTexture, hdrSampler, distortUv + vec2f( 0.0,     -texel.y)).rgb, vec3f(0.0));
        let rBR = max(textureSample(hdrTexture, hdrSampler, distortUv + vec2f( texel.x, -texel.y)).rgb, vec3f(0.0));

        let cTL = rTL / (vec3f(1.0) + rTL);
        let cTC = rTC / (vec3f(1.0) + rTC);
        let cTR = rTR / (vec3f(1.0) + rTR);
        let cML = rML / (vec3f(1.0) + rML);
        let cMR = rMR / (vec3f(1.0) + rMR);
        let cBL = rBL / (vec3f(1.0) + rBL);
        let cBC = rBC / (vec3f(1.0) + rBC);
        let cBR = rBR / (vec3f(1.0) + rBR);

        let rec709 = vec3f(0.2126, 0.7152, 0.0722);
        let lTL = dot(cTL, rec709);
        let lTC = dot(cTC, rec709);
        let lTR = dot(cTR, rec709);
        let lML = dot(cML, rec709);
        let lMR = dot(cMR, rec709);
        let lBL = dot(cBL, rec709);
        let lBC = dot(cBC, rec709);
        let lBR = dot(cBR, rec709);

        let gx = (lTR + 2.0 * lMR + lBR) - (lTL + 2.0 * lML + lBL);
        let gy = (lBL + 2.0 * lBC + lBR) - (lTL + 2.0 * lTC + lTR);
        let edge = clamp(sqrt(gx * gx + gy * gy) * u_outlineSensitivity * 3.0, 0.0, 1.0);

        srgb = mix(srgb, u_outlineColor, edge);
    }

    // Full-screen flash overlay (e.g. hit/explosion feedback), driven per-frame by the active
    // camera's flash effects -- applied last so it reads as a true screen flash over everything.
    if (1u == u_flashEnabled) {
        srgb = mix(srgb, u_flashColor, clamp(u_flashIntensity, 0.0, 1.0));
    }

    return vec4f(srgb, 1.0);
}


