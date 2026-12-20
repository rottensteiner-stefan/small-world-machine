struct DualSigmaCompositeUniforms {
    tint: vec3f,
    intensity: f32,
    nearWeight: f32,
    farWeight: f32,
    _pad0: f32,
    _pad1: f32,
}

@group(0) @binding(0) var uSampler: sampler;
@group(0) @binding(1) var uInputTex: texture_2d<f32>;
@group(0) @binding(2) var uNearHaloTex: texture_2d<f32>;
@group(0) @binding(3) var uFarHaloTex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> u: DualSigmaCompositeUniforms;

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
    let base = sampleUp(uInputTex, in.uv);
    let near = sampleUp(uNearHaloTex, in.uv).rgb;
    let far = sampleUp(uFarHaloTex, in.uv).rgb;
    let halo = clamp(
        max(u.intensity, 0.0) * u.tint * (u.nearWeight * near + u.farWeight * far),
        vec3f(0.0),
        vec3f(1.0)
    );
    let screened = base.rgb + halo - base.rgb * halo;
    return vec4f(clamp(screened, vec3f(0.0), vec3f(1.0)), base.a);
}
