struct AsciiCompositeUniforms {
    gridSize: vec2f,
    atlasTileSize: vec2f,
    glyphCount: f32,
    contrast: f32,
    backgroundOpacity: f32,
    haloIntensity: f32,
    monoColor: vec3f,
    monoMix: f32,
    edgeThreshold: f32,
    totalGlyphs: f32,
    _pad0: f32,
    _pad1: f32,
}

@group(0) @binding(0) var uSampler: sampler;
@group(0) @binding(1) var uInputTex: texture_2d<f32>;
@group(0) @binding(2) var uAtlasTex: texture_2d<f32>;
@group(0) @binding(3) var uNearHaloTex: texture_2d<f32>;
@group(0) @binding(4) var uFarHaloTex: texture_2d<f32>;
@group(0) @binding(5) var<uniform> u: AsciiCompositeUniforms;

struct VertexOutput {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

const ASCII_PI: f32 = 3.14159265;

fn sampleUp(tex: texture_2d<f32>, uv: vec2f) -> vec4f {
    return textureSample(tex, uSampler, vec2f(uv.x, 1.0 - uv.y));
}

fn ascii_luma(c: vec3f) -> f32 {
    return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn ascii_edgeOffset(gx: f32, gy: f32) -> f32 {
    let theta = atan2(gy, gx);
    let a = select(theta, theta + ASCII_PI, theta < 0.0);
    if (a < 0.39269908 || a >= 2.74889357) { return 0.0; }
    if (a < 1.17809725) { return 3.0; }
    if (a < 1.96349541) { return 1.0; }
    return 2.0;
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
    let grid = max(u.gridSize, vec2f(1.0));
    let gridPos = in.uv * grid;
    let cellIndex = min(floor(gridPos), grid - vec2f(1.0));
    let cellLocal = fract(gridPos);
    let cellSpan = 1.0 / grid;
    let cellCenter = (cellIndex + vec2f(0.5)) * cellSpan;
    let stepUv = cellSpan * 0.45;

    let c00 = sampleUp(uInputTex, clamp(cellCenter + vec2f(-stepUv.x, -stepUv.y), vec2f(0.0), vec2f(1.0))).rgb;
    let c10 = sampleUp(uInputTex, clamp(cellCenter + vec2f(     0.0, -stepUv.y), vec2f(0.0), vec2f(1.0))).rgb;
    let c20 = sampleUp(uInputTex, clamp(cellCenter + vec2f( stepUv.x, -stepUv.y), vec2f(0.0), vec2f(1.0))).rgb;
    let c01 = sampleUp(uInputTex, clamp(cellCenter + vec2f(-stepUv.x,      0.0), vec2f(0.0), vec2f(1.0))).rgb;
    let c11 = sampleUp(uInputTex, clamp(cellCenter,                              vec2f(0.0), vec2f(1.0))).rgb;
    let c21 = sampleUp(uInputTex, clamp(cellCenter + vec2f( stepUv.x,      0.0), vec2f(0.0), vec2f(1.0))).rgb;
    let c02 = sampleUp(uInputTex, clamp(cellCenter + vec2f(-stepUv.x,  stepUv.y), vec2f(0.0), vec2f(1.0))).rgb;
    let c12 = sampleUp(uInputTex, clamp(cellCenter + vec2f(     0.0,  stepUv.y), vec2f(0.0), vec2f(1.0))).rgb;
    let c22 = sampleUp(uInputTex, clamp(cellCenter + vec2f( stepUv.x,  stepUv.y), vec2f(0.0), vec2f(1.0))).rgb;

    let cellColor = clamp((c00 + c20 + c02 + c22 + 2.0 * (c10 + c01 + c21 + c12) + 4.0 * c11) * 0.0625, vec3f(0.0), vec3f(1.0));
    let l00 = ascii_luma(c00);
    let l10 = ascii_luma(c10);
    let l20 = ascii_luma(c20);
    let l01 = ascii_luma(c01);
    let l21 = ascii_luma(c21);
    let l02 = ascii_luma(c02);
    let l12 = ascii_luma(c12);
    let l22 = ascii_luma(c22);

    let gx = ((l20 + 2.0 * l21 + l22) - (l00 + 2.0 * l01 + l02)) * 0.25;
    let gy = ((l02 + 2.0 * l12 + l22) - (l00 + 2.0 * l10 + l20)) * 0.25;
    let edgeMag = length(vec2f(gx, gy));
    let edgesActive = (u.edgeThreshold > 0.0) && (u.edgeThreshold < 1.5) && (edgeMag >= u.edgeThreshold);

    let luma = ascii_luma(cellColor);
    let safeLuma = max(luma, 1e-6);
    let level = clamp(select(0.0, pow(safeLuma, max(u.contrast, 0.05)), luma > 0.0), 0.0, 1.0);

    let rampCount = max(u.glyphCount, 1.0);
    let totalCount = max(u.totalGlyphs, 1.0);
    let densityIdx = min(floor(level * rampCount), rampCount - 1.0);
    let glyphIdx = select(densityIdx, rampCount + ascii_edgeOffset(gx, gy), edgesActive);
    let inkLevel = select(level, max(level, clamp(edgeMag, 0.0, 1.0)), edgesActive);
    let ink = mix(cellColor, u.monoColor * inkLevel, u.monoMix);

    let halfTexel = 0.5 / max(u.atlasTileSize, vec2f(1.0));
    let atlasU = (glyphIdx + clamp(cellLocal.x, halfTexel.x, 1.0 - halfTexel.x)) / totalCount;
    // Atlas rows are uploaded top-down (row 0 = top), so invert cellLocal.y.
    let atlasV = clamp(1.0 - cellLocal.y, halfTexel.y, 1.0 - halfTexel.y);
    let cov = textureSample(uAtlasTex, uSampler, vec2f(atlasU, atlasV)).r;

    let bg = cellColor * clamp(u.backgroundOpacity, 0.0, 1.0);
    let paper = mix(bg, ink, cov);

    let near = sampleUp(uNearHaloTex, in.uv).rgb;
    let far = sampleUp(uFarHaloTex, in.uv).rgb;
    let halo = clamp(max(u.haloIntensity, 0.0) * (0.42 * near + 1.07 * far), vec3f(0.0), vec3f(1.0));
    let screened = paper + halo - paper * halo;

    return vec4f(clamp(screened, vec3f(0.0), vec3f(1.0)), 1.0);
}
