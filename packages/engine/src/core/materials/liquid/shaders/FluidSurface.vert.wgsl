[WGSL_STRUCTS]

@vertex
fn vs(
    @location(0) pos: vec3f,
    @location(1) normal: vec3f,
    @location(2) uv: vec2f,
    @location(3) tangent: vec3f
) -> Out {
    var o: Out;
    
    let time = obj.matParam3.w;
    let flowSpeed = obj.matParam2.x;
    let waveFrequency = obj.matParam4.x;
    let waveAmplitude = obj.matParam4.y;

    var p = pos;
    let worldPosInit = obj.model * vec4f(p, 1.0);
    let displacementSpeed = time * flowSpeed * 0.5;
    
    // Multi-directional viscous convection pressure swells (replaces checkerboard sin*cos grid).
    let wx = worldPosInit.x;
    let wz = worldPosInit.z;
    let p1 = (wx * 0.84 + wz * 0.54) * waveFrequency + displacementSpeed;
    let p2 = (wx * -0.46 + wz * 0.89) * (waveFrequency * 1.43) - displacementSpeed * 0.72 + 1.7;
    let p3 = (wx * 0.28 - wz * 0.96) * (waveFrequency * 0.73) + displacementSpeed * 0.48 + 3.4;
    let wave = (sin(p1) * 0.52 + sin(p2) * 0.30 + sin(p3) * 0.18) * waveAmplitude;
    p.y += wave;
    // Analytic slope of the combined convection swells -- tilts the normal for fragment lighting.
    let c1 = cos(p1) * 0.52 * waveFrequency;
    let c2 = cos(p2) * 0.30 * (waveFrequency * 1.43);
    let c3 = cos(p3) * 0.18 * (waveFrequency * 0.73);
    let slope = vec2f(
        c1 * 0.84 + c2 * -0.46 + c3 * 0.28,
        c1 * 0.54 + c2 * 0.89 + c3 * -0.96
    ) * waveAmplitude;

    let worldPos = obj.model * vec4f(p, 1.0);
    o.wp = worldPos.xyz;
    o.pos = global.vp * worldPos;
    
    // WebGPU depth correction (0 to 1 range, though usually handled by projection)
    // o.pos.z = (o.pos.z + o.pos.w) * 0.5;
    
    o.uv = uv;
    o.n = normalize((obj.model * vec4f(normal, 0.0)).xyz - vec3f(slope.x, 0.0, slope.y));
    o.t = normalize((obj.model * vec4f(tangent, 0.0)).xyz);
    o.b = normalize(cross(o.n, o.t));
    
    return o;
}
