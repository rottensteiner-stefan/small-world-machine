#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_inputTexture;
uniform sampler2D u_atlasTexture;
uniform sampler2D u_nearHaloTexture;
uniform sampler2D u_farHaloTexture;
uniform vec2 u_gridSize;
uniform vec2 u_atlasTileSize;
uniform float u_glyphCount;
uniform float u_contrast;
uniform float u_backgroundOpacity;
uniform float u_haloIntensity;
uniform vec3 u_monoColor;
uniform float u_monoMix;
uniform float u_edgeThreshold;
uniform float u_totalGlyphs;

const float ASCII_PI = 3.14159265;

float ascii_luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float ascii_edgeOffset(float gx, float gy) {
    float theta = atan(gy, gx);
    float a = theta < 0.0 ? theta + ASCII_PI : theta;
    if (a < 0.39269908 || a >= 2.74889357) return 0.0;
    if (a < 1.17809725) return 3.0;
    if (a < 1.96349541) return 1.0;
    return 2.0;
}

void main() {
    vec2 grid = max(u_gridSize, vec2(1.0));
    vec2 gridPos = v_uv * grid;
    vec2 cellIndex = min(floor(gridPos), grid - vec2(1.0));
    vec2 cellLocal = fract(gridPos);
    vec2 cellSpan = 1.0 / grid;
    vec2 cellCenter = (cellIndex + vec2(0.5)) * cellSpan;
    vec2 stepUv = cellSpan * 0.45;

    vec3 c00 = texture(u_inputTexture, clamp(cellCenter + vec2(-stepUv.x, -stepUv.y), vec2(0.0), vec2(1.0))).rgb;
    vec3 c10 = texture(u_inputTexture, clamp(cellCenter + vec2(     0.0, -stepUv.y), vec2(0.0), vec2(1.0))).rgb;
    vec3 c20 = texture(u_inputTexture, clamp(cellCenter + vec2( stepUv.x, -stepUv.y), vec2(0.0), vec2(1.0))).rgb;
    vec3 c01 = texture(u_inputTexture, clamp(cellCenter + vec2(-stepUv.x,      0.0), vec2(0.0), vec2(1.0))).rgb;
    vec3 c11 = texture(u_inputTexture, clamp(cellCenter,                             vec2(0.0), vec2(1.0))).rgb;
    vec3 c21 = texture(u_inputTexture, clamp(cellCenter + vec2( stepUv.x,      0.0), vec2(0.0), vec2(1.0))).rgb;
    vec3 c02 = texture(u_inputTexture, clamp(cellCenter + vec2(-stepUv.x,  stepUv.y), vec2(0.0), vec2(1.0))).rgb;
    vec3 c12 = texture(u_inputTexture, clamp(cellCenter + vec2(     0.0,  stepUv.y), vec2(0.0), vec2(1.0))).rgb;
    vec3 c22 = texture(u_inputTexture, clamp(cellCenter + vec2( stepUv.x,  stepUv.y), vec2(0.0), vec2(1.0))).rgb;

    vec3 cellColor = clamp((c00 + c20 + c02 + c22 + 2.0 * (c10 + c01 + c21 + c12) + 4.0 * c11) * 0.0625, vec3(0.0), vec3(1.0));
    float l00 = ascii_luma(c00);
    float l10 = ascii_luma(c10);
    float l20 = ascii_luma(c20);
    float l01 = ascii_luma(c01);
    float l21 = ascii_luma(c21);
    float l02 = ascii_luma(c02);
    float l12 = ascii_luma(c12);
    float l22 = ascii_luma(c22);

    float gx = ((l20 + 2.0 * l21 + l22) - (l00 + 2.0 * l01 + l02)) * 0.25;
    float gy = ((l02 + 2.0 * l12 + l22) - (l00 + 2.0 * l10 + l20)) * 0.25;
    float edgeMag = length(vec2(gx, gy));
    bool edgesActive = (u_edgeThreshold > 0.0) && (u_edgeThreshold < 1.5) && (edgeMag >= u_edgeThreshold);

    float luma = ascii_luma(cellColor);
    float safeLuma = max(luma, 1e-6);
    float level = clamp(luma > 0.0 ? pow(safeLuma, max(u_contrast, 0.05)) : 0.0, 0.0, 1.0);

    float rampCount = max(u_glyphCount, 1.0);
    float totalCount = max(u_totalGlyphs, 1.0);
    float densityIdx = min(floor(level * rampCount), rampCount - 1.0);
    float glyphIdx = edgesActive ? (rampCount + ascii_edgeOffset(gx, gy)) : densityIdx;
    float inkLevel = edgesActive ? max(level, clamp(edgeMag, 0.0, 1.0)) : level;
    vec3 ink = mix(cellColor, u_monoColor * inkLevel, u_monoMix);

    vec2 halfTexel = 0.5 / max(u_atlasTileSize, vec2(1.0));
    float atlasU = (glyphIdx + clamp(cellLocal.x, halfTexel.x, 1.0 - halfTexel.x)) / totalCount;
    // Atlas rows are uploaded top-down (row 0 = top), so invert cellLocal.y.
    float atlasV = clamp(1.0 - cellLocal.y, halfTexel.y, 1.0 - halfTexel.y);
    float cov = texture(u_atlasTexture, vec2(atlasU, atlasV)).r;

    vec3 bg = cellColor * clamp(u_backgroundOpacity, 0.0, 1.0);
    vec3 paper = mix(bg, ink, cov);

    vec3 near = texture(u_nearHaloTexture, v_uv).rgb;
    vec3 far = texture(u_farHaloTexture, v_uv).rgb;
    vec3 halo = clamp(max(u_haloIntensity, 0.0) * (0.42 * near + 1.07 * far), vec3(0.0), vec3(1.0));
    vec3 screened = paper + halo - paper * halo;

    fragColor = vec4(clamp(screened, vec3(0.0), vec3(1.0)), 1.0);
}
