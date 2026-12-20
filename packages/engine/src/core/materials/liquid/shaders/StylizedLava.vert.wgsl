[WGSL_STRUCTS]

struct LavaOut {
    @builtin(position) pos: vec4f,
    @location(0) wp: vec3f,
    @location(1) color: vec4f,
}

@vertex fn vs(
    @location(0) pos: vec3f,
    @location(11) color: vec4f
) -> LavaOut {
    // Deliberately not named like the engine's default vertex output variable: GPUPipelineCache
    // textually rewrites that variable's return statement to set `Out.texIndex`, a member this
    // vertex output (LavaOut) does not have.
    var vsOut: LavaOut;

    // Unity's _Time.z is 2 * t.
    let timeZ = obj.time * 2.0;

    // Organic multi-directional billowing convection swells, damped near walls by red vertex color.
    var localPos = vec4f(pos, 1.0);
    let wpInit = (obj.model * localPos).xz;
    let wavePhase = timeZ * obj.matParam4.x;
    let waveFreq = obj.matParam4.y;
    let swell1 = sin(wavePhase + dot(wpInit, vec2f(0.84, 0.54)) * waveFreq);
    let swell2 = sin(wavePhase * 0.73 + dot(wpInit, vec2f(-0.46, 0.89)) * (waveFreq * 1.37) + 1.9);
    let swell3 = cos(wavePhase * 0.51 + dot(wpInit, vec2f(0.28, -0.96)) * (waveFreq * 0.71) + 4.1);
    localPos.y += (swell1 * 0.5 + swell2 * 0.32 + swell3 * 0.18) * obj.matParam4.z * color.r;

    let worldPos = obj.model * localPos;
    vsOut.wp = worldPos.xyz;
    vsOut.color = color;
    vsOut.pos = view.vp * worldPos;
    return vsOut;
}
