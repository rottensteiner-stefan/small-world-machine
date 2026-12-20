// Closed-form periodic ballistic billboard vertex shader (WebGPU).
// Lanes: matParam0 [time, period, gravityY, drag], matParam1 [wind.xyz, sizeGrowth],
// matParam4 [velocityStretch, breakup, -, -].
@vertex fn vs(
    @location(0) pos: vec3f,
    @location(1) normal: vec3f,
    @location(2) uv: vec2f,
    @location(3) tangent: vec4f
) -> Out {
    var o: Out;

    let time = obj.matParam0.x;
    let period = max(obj.matParam0.y, 0.001);
    let gravityY = obj.matParam0.z;
    let drag = clamp(obj.matParam0.w, 0.0, 0.85);
    let wind = obj.matParam1.xyz;
    let sizeGrowth = obj.matParam1.w;
    let velocityStretch = max(obj.matParam4.x, 0.0);

    let emissionOffset = tangent.x;
    let life = max(tangent.y, 0.001);
    let baseSize = tangent.z;
    let seed = tangent.w;

    let rawAge = time - emissionOffset;
    let age = rawAge - period * floor(rawAge / period);
    let stretch = age / life;
    let alive = (age > 0.0) && (age < life);
    let dampedT = age * (1.0 - drag * stretch);
    let fade = smoothstep(0.0, 0.14, stretch) * (1.0 - smoothstep(0.46, 1.0, stretch));
    let size = select(0.0, baseSize * (1.0 + sizeGrowth * stretch) * (0.55 + 0.45 * fade), alive);

    let originWorld = (obj.model * vec4f(pos, 1.0)).xyz;
    let m33 = mat3x3f(obj.model[0].xyz, obj.model[1].xyz, obj.model[2].xyz);
    let velWorld = m33 * normal;
    let centerWorld = originWorld + velWorld * dampedT + wind * age + vec3f(0.0, 0.5 * gravityY * age * age, 0.0);
    let instVel = velWorld * (1.0 - 2.0 * drag * stretch) + wind + vec3f(0.0, gravityY * age, 0.0);

    let toCam = global.viewPos.xyz - centerWorld;
    let forward = toCam / max(length(toCam), 1e-4);
    let upRef = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(forward.y) > 0.99);
    let right = normalize(cross(upRef, forward));
    let up = cross(forward, right);

    let vRight = dot(instVel, right);
    let vUp = dot(instVel, up);
    let screenSpeed = length(vec2f(vRight, vUp));
    let hasDir = (velocityStretch > 0.001) && (screenSpeed > 0.05);
    let dir2 = select(vec2f(0.0, 1.0), vec2f(vRight, vUp) / max(screenSpeed, 1e-4), hasDir);
    let alongAxis = right * dir2.x + up * dir2.y;
    let acrossAxis = right * dir2.y - up * dir2.x;
    let elongation = select(1.0, 1.0 + min(screenSpeed * 0.12 * velocityStretch, 3.2), hasDir);
    let widthScale = select(1.0, 1.0 / (1.0 + min(screenSpeed * 0.03 * velocityStretch, 0.65)), hasDir);

    let worldPos = centerWorld
        + acrossAxis * ((uv.x - 0.5) * size * widthScale)
        + alongAxis * ((uv.y - 0.5) * size * elongation);
    o.wp = worldPos;
    o.pos = view.vp * vec4f(worldPos, 1.0);
    o.uv = uv;
    o.original_uv = uv;
    o.uv0 = uv;
    // Pack per-particle interpolants unnormalized: (stretch, fade, seed01).
    o.n = vec3f(stretch, fade, seed);
    o.t = acrossAxis;
    o.b = alongAxis;
    return o;
}
