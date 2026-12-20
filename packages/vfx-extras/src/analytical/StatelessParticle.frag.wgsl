// Closed-form periodic ballistic particle fragment shader (WebGPU).
// Lanes: matParam2 [colorStart.rgb, opacity], matParam3 [colorEnd.rgb, intensity],
// matParam4 [velocityStretch, breakup, -, -].
fn spHash(p: vec2f) -> f32 {
    var p3 = fract(vec3f(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

fn spNoise(p: vec2f) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let a = spHash(i);
    let b = spHash(i + vec2f(1.0, 0.0));
    let c = spHash(i + vec2f(0.0, 1.0));
    let d = spHash(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

@fragment fn fs(i: Out) -> @location(0) vec4f {
    let stretch = clamp(i.n.x, 0.0, 1.0);
    let fade = i.n.y;
    let seed = i.n.z;
    let breakup = clamp(obj.matParam4.y, 0.0, 1.0);

    let p = i.uv - vec2f(0.5);
    let ang = seed * 6.2831853;
    let ca = cos(ang);
    let sa = sin(ang);
    let rp = vec2f(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
    let n0 = spNoise(rp * 3.2 + vec2f(seed * 17.1, seed * 29.3));
    let warpDist = length(p * vec2f(1.25, 1.0)) + (n0 - 0.5) * (0.28 * breakup);
    let envelope = (1.0 - smoothstep(0.12, 0.46, warpDist)) * (1.0 - smoothstep(0.36, 0.49, length(p)));

    let uvN = vec2f(p.x * 5.2, p.y * 3.8 - stretch * 1.1) + vec2f(seed * 23.7, seed * 41.3);
    let n1 = spNoise(uvN);
    let n2 = spNoise(uvN * 2.15 + vec2f(11.3, -7.9));
    let n3 = spNoise(uvN * 4.4 + vec2f(-5.7, 13.1));
    let fbm = n1 * 0.52 + n2 * 0.31 + n3 * 0.17;
    let erode = mix(0.24, 0.52, stretch);
    let spume = envelope * smoothstep(erode, erode + 0.36, fbm);
    let mistLayer = mix(1.0 - smoothstep(0.15, 0.48, length(p)), spume, breakup);

    let cellUv = i.uv * vec2f(8.0, 6.0) + vec2f(seed * 17.3, seed * 31.1 - stretch * 0.8);
    let cellId = floor(cellUv);
    let cellF = fract(cellUv);
    let h1 = spHash(cellId + vec2f(seed * 5.1, 1.7));
    let h2 = spHash(cellId + vec2f(3.3, seed * 7.9));
    let h3 = spHash(cellId + vec2f(9.1, 4.7));
    let dotCenter = vec2f(0.22 + 0.56 * h1, 0.22 + 0.56 * h2);
    let dotDist = length((cellF - dotCenter) * vec2f(1.25, 0.85));
    let dotRadius = mix(0.07, 0.17, h1 * h2);
    let pinprick = (1.0 - smoothstep(dotRadius * 0.35, dotRadius, dotDist)) * step(0.52, h3) * envelope;

    let shape = clamp(mistLayer * 0.62 + pinprick * (0.78 * breakup), 0.0, 1.0);
    let alpha = clamp(shape * fade * obj.matParam2.w, 0.0, 1.0);
    if (alpha < 0.006) {
        discard;
    }

    let tint = mix(obj.matParam2.rgb, obj.matParam3.rgb, stretch);
    let lit = tint * (0.72 + 0.22 * fbm + 0.16 * pinprick * breakup + 0.08 * seed) * obj.matParam3.w;
    return vec4f(displayToTarget(lit), alpha);
}
