[BASE_FRAGMENT_HEADER]
[LIGHT_DEFS]

uniform vec4 u_matParam2; // [colorStart.rgb, opacity]
uniform vec4 u_matParam3; // [colorEnd.rgb, intensity]
uniform vec4 u_matParam4; // [velocityStretch, breakup, -, -]

float spHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float spNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = spHash(i);
    float b = spHash(i + vec2(1.0, 0.0));
    float c = spHash(i + vec2(0.0, 1.0));
    float d = spHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void main() {
    float stretch = clamp(v_normal.x, 0.0, 1.0);
    float fade = v_normal.y;
    float seed = v_normal.z;
    float breakup = clamp(u_matParam4.y, 0.0, 1.0);

    vec2 p = v_uv - vec2(0.5);
    float ang = seed * 6.2831853;
    float ca = cos(ang);
    float sa = sin(ang);
    vec2 rp = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
    float n0 = spNoise(rp * 3.2 + vec2(seed * 17.1, seed * 29.3));
    float warpDist = length(p * vec2(1.25, 1.0)) + (n0 - 0.5) * (0.28 * breakup);
    float envelope = (1.0 - smoothstep(0.12, 0.46, warpDist)) * (1.0 - smoothstep(0.36, 0.49, length(p)));

    vec2 uvN = vec2(p.x * 5.2, p.y * 3.8 - stretch * 1.1) + vec2(seed * 23.7, seed * 41.3);
    float n1 = spNoise(uvN);
    float n2 = spNoise(uvN * 2.15 + vec2(11.3, -7.9));
    float n3 = spNoise(uvN * 4.4 + vec2(-5.7, 13.1));
    float fbm = n1 * 0.52 + n2 * 0.31 + n3 * 0.17;
    float erode = mix(0.24, 0.52, stretch);
    float spume = envelope * smoothstep(erode, erode + 0.36, fbm);
    float mistLayer = mix(1.0 - smoothstep(0.15, 0.48, length(p)), spume, breakup);

    vec2 cellUv = v_uv * vec2(8.0, 6.0) + vec2(seed * 17.3, seed * 31.1 - stretch * 0.8);
    vec2 cellId = floor(cellUv);
    vec2 cellF = fract(cellUv);
    float h1 = spHash(cellId + vec2(seed * 5.1, 1.7));
    float h2 = spHash(cellId + vec2(3.3, seed * 7.9));
    float h3 = spHash(cellId + vec2(9.1, 4.7));
    vec2 dotCenter = vec2(0.22 + 0.56 * h1, 0.22 + 0.56 * h2);
    float dotDist = length((cellF - dotCenter) * vec2(1.25, 0.85));
    float dotRadius = mix(0.07, 0.17, h1 * h2);
    float pinprick = (1.0 - smoothstep(dotRadius * 0.35, dotRadius, dotDist)) * step(0.52, h3) * envelope;

    float shape = clamp(mistLayer * 0.62 + pinprick * (0.78 * breakup), 0.0, 1.0);
    float alpha = clamp(shape * fade * u_matParam2.w, 0.0, 1.0);
    if (alpha < 0.006) {
        discard;
    }

    vec3 tint = mix(u_matParam2.rgb, u_matParam3.rgb, stretch);
    vec3 lit = tint * (0.72 + 0.22 * fbm + 0.16 * pinprick * breakup + 0.08 * seed) * u_matParam3.w;
    fragColor = vec4(displayToTarget(lit), alpha);
}
