struct DualSigmaBlurUniforms {
    texelSize: vec2f,
    direction: vec2f,
    sigma: f32,
    power: f32,
    _pad0: f32,
    _pad1: f32,
}

@group(0) @binding(0) var uSampler: sampler;
@group(0) @binding(1) var uSourceTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: DualSigmaBlurUniforms;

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
    let s = max(u.sigma, 0.001);
    let stepScale = max(1.0, s / 4.3333333);
    let invTwoSigmaSq = 0.5 / (s * s);

    var acc = vec3f(0.0);
    var wSum: f32 = 0.0;
    for (var i: i32 = -13; i <= 13; i = i + 1) {
        let x = f32(i) * stepScale;
        let w = exp(-x * x * invTwoSigmaSq);
        let sampleUv = clamp(in.uv + u.direction * (x * u.texelSize), vec2f(0.0), vec2f(1.0));
        var c = sampleUp(uSourceTex, sampleUv).rgb;
        if (u.power > 1.001) {
            if (abs(u.power - 2.0) < 0.01) {
                c = c * c;
            } else {
                c = pow(max(c, vec3f(1e-5)), vec3f(u.power)) * step(vec3f(1e-5), c);
            }
        }
        acc = acc + c * w;
        wSum = wSum + w;
    }

    return vec4f(acc / max(wSum, 1e-5), 1.0);
}
