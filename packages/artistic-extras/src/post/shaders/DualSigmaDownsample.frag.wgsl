struct DualSigmaDownsampleUniforms {
    cellSpan: vec2f,
    _pad0: f32,
    _pad1: f32,
}

@group(0) @binding(0) var uSampler: sampler;
@group(0) @binding(1) var uInputTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: DualSigmaDownsampleUniforms;

struct VertexOutput {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

fn sampleUp(tex: texture_2d<f32>, uv: vec2f) -> vec4f {
    return textureSample(tex, uSampler, vec2f(uv.x, 1.0 - uv.y));
}

@vertex
fn vsMain(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var out: VertexOutput;
    let x = f32((vertexIndex << 1u) & 2u);
    let y = f32(vertexIndex & 2u);
    // `uv` is y-up (v = 1 at the top) to match GLSL; screen-space fetches flip V in sampleUp.
    out.uv = vec2f(x, 1.0 - y);
    out.position = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
    return out;
}

@fragment
fn fsMain(in: VertexOutput) -> @location(0) vec4f {
    let off = u.cellSpan * 0.25;
    let c0 = sampleUp(uInputTex, clamp(in.uv + vec2f(-off.x, -off.y), vec2f(0.0), vec2f(1.0))).rgb;
    let c1 = sampleUp(uInputTex, clamp(in.uv + vec2f( off.x, -off.y), vec2f(0.0), vec2f(1.0))).rgb;
    let c2 = sampleUp(uInputTex, clamp(in.uv + vec2f(-off.x,  off.y), vec2f(0.0), vec2f(1.0))).rgb;
    let c3 = sampleUp(uInputTex, clamp(in.uv + vec2f( off.x,  off.y), vec2f(0.0), vec2f(1.0))).rgb;
    return vec4f(clamp((c0 + c1 + c2 + c3) * 0.25, vec3f(0.0), vec3f(1.0)), 1.0);
}
