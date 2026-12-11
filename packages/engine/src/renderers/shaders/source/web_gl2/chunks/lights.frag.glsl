precision highp int;

struct PointLight {
    vec3 pos;
    float distance;
    vec3 color;
    float decay;
};

struct SpotLight {
    vec3 pos;
    float _pad;
    vec3 dir;
    float _pad2;
    vec3 color;
    float _pad3;
    vec4 params; // intensity, inner, outer, range
};

struct AreaLight {
    vec3 pos;
    float _pad;
    vec3 color;
    float _pad2;
    vec3 right;
    float _pad3;
    vec3 up;
    float _pad4;
    vec3 normal;
    float _pad5;
    vec2 size;
    vec2 params; // x: distance, y: decay
};

// Note: This block must match the one in headers exactly if not using separate files
// But since these are chunks, we only define the arrays here and expect the UBO to be open.
// Actually, in WebGL2 it's better to define the WHOLE UBO in one chunk or repeat it.
// Let's redefine the WHOLE GlobalUniforms here to be safe and clear.

layout(std140) uniform GlobalUniforms {
    mat4 u_vp;
    vec3 u_viewPos;
    int _pad0;
    vec3 u_ambientColor;
    int _pad1;
    vec3 u_dirLightColor;
    int _pad2;
    vec3 u_dirLightDir;
    int _pad3;
    int u_numPointLights;
    int u_numSpotLights;
    int u_numAreaLights;
    float u_gamma;
    float u_exposure;
    float u_toneMappingMode; // forward tone curve (ToneMappingMode), 0 while post-processing owns it
    vec2 u_cameraNearFar;
    PointLight u_pointLights[16];
    SpotLight u_spotLights[16];
    // Must match MAX_AREA_LIGHTS in src/core/lights/AreaLight.ts -- GLSL can't import it, so this
    // has to be kept in sync by hand.
    AreaLight u_areaLights[4];
    // Clustered light culling (see docs/adr/0007-clustered-lighting-webgl2-webgpu-only.md) --
    // WebGLClusterCullPass (CPU) writes these every frame via WebGL2Renderer.writeClusterGridUniforms().
    vec2 u_tileSizePx;
    float u_toneMappingWhite; // forward REINHARD_EXTENDED white point (std140 gap before u_clusterDims)
    vec4 u_clusterDims; // x/y/z cell counts, w = maxLightsPerCluster, all as float
    vec3 u_ambientGround;
    int _pad4;
};

// Clustered light culling data textures: RGBA32UI (point.rg, spot.ba) per cluster cell,
// RG32UI (point.r, spot.g) flat index lists. Fixed texture units (see CLUSTER_GRID_UNIT and
// CLUSTER_INDEX_UNIT in ClusterGrid.ts), bound outside the generic per-material sampler system.
precision highp usampler2D;
uniform usampler2D u_clusterGrid;
uniform usampler2D u_clusterIndices;

// Must match CLUSTER_TEX_WIDTH in src/math/ClusterGrid.ts exactly -- WebGL2 has no 1D texture
// target, so the flat cluster/index arrays are laid out on a fixed-width 2D texture instead.
const int CLUSTER_TEX_WIDTH = 1024;

// WebGL2's raw light array is capped at 16 (see the ADR above), so a cluster can never need
// more than 16 light slots regardless of `maxLightsPerCluster` config -- this constant only
// needs to be large enough to cover that, not the configured value itself.
const int CLUSTER_MAX_LIGHTS = 16;

uvec2 fetchPointClusterGridEntry(int cellIndex) {
    ivec2 coord = ivec2(cellIndex % CLUSTER_TEX_WIDTH, cellIndex / CLUSTER_TEX_WIDTH);
    return texelFetch(u_clusterGrid, coord, 0).rg;
}

uvec2 fetchSpotClusterGridEntry(int cellIndex) {
    ivec2 coord = ivec2(cellIndex % CLUSTER_TEX_WIDTH, cellIndex / CLUSTER_TEX_WIDTH);
    return texelFetch(u_clusterGrid, coord, 0).ba;
}

uint fetchPointClusterLightIndex(int flatIndex) {
    ivec2 coord = ivec2(flatIndex % CLUSTER_TEX_WIDTH, flatIndex / CLUSTER_TEX_WIDTH);
    return texelFetch(u_clusterIndices, coord, 0).r;
}

uint fetchSpotClusterLightIndex(int flatIndex) {
    ivec2 coord = ivec2(flatIndex % CLUSTER_TEX_WIDTH, flatIndex / CLUSTER_TEX_WIDTH);
    return texelFetch(u_clusterIndices, coord, 0).g;
}

// Same cell/index formula as cluster_cull.wgsl's fragment-side lookup on WebGPU.
int computeClusterCellIndex(vec3 viewPos, vec3 worldPos, vec4 clusterDims, vec2 cameraNearFar, vec2 tileSizePx) {
    ivec3 dims = ivec3(clusterDims.xyz);
    int cellX = min(int(gl_FragCoord.x / tileSizePx.x), dims.x - 1);
    int cellY = min(int(gl_FragCoord.y / tileSizePx.y), dims.y - 1);
    vec3 vpR3 = vec3(u_vp[0][3], u_vp[1][3], u_vp[2][3]);
    vec3 vpR2 = -vec3(u_vp[0][2], u_vp[1][2], u_vp[2][2]);
    bool isOrtho = dot(vpR3, vpR3) <= 1e-8;
    vec3 camFwd = isOrtho ? (vpR2 / max(length(vpR2), 1e-6)) : vpR3;
    float rawViewDist = dot(worldPos - viewPos, camFwd);
    float sliceF;
    if (isOrtho) {
        float t = clamp((rawViewDist - cameraNearFar.x) / max(cameraNearFar.y - cameraNearFar.x, 1e-6), 0.0, 1.0);
        sliceF = floor(t * clusterDims.z);
    } else {
        float safeNear = max(cameraNearFar.x, 1e-4);
        float safeFar = max(cameraNearFar.y, safeNear + 1e-3);
        float viewDist = clamp(rawViewDist, safeNear, safeFar);
        float logRatio = max(log(safeFar / safeNear), 1e-6);
        sliceF = floor(log(viewDist / safeNear) * clusterDims.z / logRatio);
    }
    int cellZ = min(int(max(sliceF, 0.0)), dims.z - 1);
    return cellX + dims.x * (cellY + dims.y * cellZ);
}

// Linear to sRGB
vec3 linearToSRGB(vec3 color) {
    vec3 c = max(color, vec3(0.0));
    if (abs(u_gamma - 2.2) < 0.001) {
        vec3 lo = c * 12.92;
        vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - vec3(0.055);
        return mix(hi, lo, lessThanEqual(c, vec3(0.0031308)));
    }
    return pow(c, vec3(1.0 / u_gamma));
}

// Decode encoded asset colors with the IEC 61966-2-1 sRGB transfer curve, independent of the output
// gamma lane (which is 1.0 while post-processing encodes; ADR 0049).
vec3 sRGBToLinear(vec3 color) {
    vec3 c = max(color, vec3(0.0));
    vec3 lo = c / 12.92;
    vec3 hi = pow((c + vec3(0.055)) / 1.055, vec3(2.4));
    return mix(hi, lo, lessThanEqual(c, vec3(0.04045)));
}

// Engine render targets the forward pass wrote through linearToSRGB (opaque capture, planar
// reflection, reflection probes) decode with that same lane: sRGB without, linear with post-processing.
vec3 targetToLinear(vec3 color) {
    vec3 c = max(color, vec3(0.0));
    if (abs(u_gamma - 2.2) < 0.001) {
        vec3 lo = c / 12.92;
        vec3 hi = pow((c + vec3(0.055)) / 1.055, vec3(2.4));
        return mix(hi, lo, lessThanEqual(c, vec3(0.04045)));
    }
    return pow(c, vec3(u_gamma));
}

// A display-referred sRGB colour (raw skybox/sprite/unlit output, fog colour) in the space the
// forward pass writes -- unchanged without post-processing, linear with it.
vec3 displayToTarget(vec3 color) {
    return pow(max(color, vec3(0.0)), vec3(2.2 / u_gamma));
}


// Accessors the shared GLASS_PBR_LOOPS chunk reads lights through (GLSL300: UBO structs).
#define GLASS_POINT_POS(i) u_pointLights[i].pos
#define GLASS_POINT_COLOR(i) u_pointLights[i].color
#define GLASS_POINT_RANGE(i) u_pointLights[i].distance
#define GLASS_POINT_DECAY(i) u_pointLights[i].decay
#define GLASS_SPOT_POS(i) u_spotLights[i].pos
#define GLASS_SPOT_DIR(i) u_spotLights[i].dir
#define GLASS_SPOT_COLOR(i) u_spotLights[i].color
#define GLASS_SPOT_PARAMS(i) u_spotLights[i].params
// Point-light shadow (ADR 0052); pointShadowFactor lives in BASE_FRAGMENT_HEADER, which every
// glass program includes.
#define GLASS_POINT_SHADOW(i) pointShadowFactor(i, u_pointLights[i].pos, v_worldPos, v_normal)
// Directional/spot shadows for the shared GLASS_PBR_LOOPS chunk (G02): the helpers live in
// BASE_FRAGMENT_HEADER, which every glass program includes -- glass must be shadowed exactly
// like the opaque PBR path (it previously stayed fully lit in CSM/spot shadow while WebGPU
// shaded it). glsl100 defines neither macro; the shared default expands to 1.0.
#define GLASS_DIR_SHADOW(wp, nDotL, n, viewDist) glassDirShadowFactor(wp, nDotL, n, viewDist)
#define GLASS_SPOT_SHADOW(i) glassSpotShadowFactor(i)

[TONE_OPERATORS]

// Forward tone curve: quality.toneMapping (ToneMappingMode) through the shared tone operators
// (TONE_OPERATORS = shared/tone_operators.glsl), after exposure, before linearToSRGB. Gamma lane
// 1.0 = post-processing tone-maps and encodes -> pass-through.
vec3 forwardToneMap(vec3 c) {
    if (u_gamma == 1.0) return c;
    return toneMapOperator(c, int(u_toneMappingMode + 0.5), u_toneMappingWhite);
}
