#version 300 es
in vec3 a_position;
in vec2 a_uv;
in vec3 a_normal;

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
    vec4 params;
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
    vec2 u_tileSizePx;
    float u_toneMappingWhite; // forward REINHARD_EXTENDED white point (std140 gap before u_clusterDims)
    vec4 u_clusterDims;
    vec3 u_ambientGround;
    int _pad4;
};

uniform mat4 u_model;
// Typed semantic lane bank (ADR 0027 / 0039) -- see FluidSurfaceMaterial.getRenderManifest.
uniform vec4 u_matParam2; // [flowSpeed, distortion, emissivePulse, emissivePulseSpeed]
uniform vec4 u_matParam3; // [emissive.r*strength, emissive.g*strength, emissive.b*strength, time]
uniform vec4 u_matParam4; // [waveFrequency, waveAmplitude, 0, 0]

out vec2 v_uv;
out vec3 v_worldPos;
out vec3 v_normal;

void main() {
    v_uv = a_uv;
    vec3 pos = a_position;
    
    float time = u_matParam3.w;
    float flowSpeed = u_matParam2.x;
    float waveFrequency = u_matParam4.x;
    float waveAmplitude = u_matParam4.y;

    vec4 worldPos = u_model * vec4(pos, 1.0);
    float displacementSpeed = time * flowSpeed * 0.5;
    
    // Multi-directional viscous convection pressure swells (replaces checkerboard sin*cos grid).
    float wx = worldPos.x;
    float wz = worldPos.z;
    float p1 = (wx * 0.84 + wz * 0.54) * waveFrequency + displacementSpeed;
    float p2 = (wx * -0.46 + wz * 0.89) * (waveFrequency * 1.43) - displacementSpeed * 0.72 + 1.7;
    float p3 = (wx * 0.28 - wz * 0.96) * (waveFrequency * 0.73) + displacementSpeed * 0.48 + 3.4;
    float wave = (sin(p1) * 0.52 + sin(p2) * 0.30 + sin(p3) * 0.18) * waveAmplitude;
    pos.y += wave;
    // Analytic slope of the combined convection swells -- tilts the normal for fragment lighting.
    float c1 = cos(p1) * 0.52 * waveFrequency;
    float c2 = cos(p2) * 0.30 * (waveFrequency * 1.43);
    float c3 = cos(p3) * 0.18 * (waveFrequency * 0.73);
    vec2 slope = vec2(
        c1 * 0.84 + c2 * -0.46 + c3 * 0.28,
        c1 * 0.54 + c2 * 0.89 + c3 * -0.96
    ) * waveAmplitude;

    // Re-calculate worldPos with displacement
    worldPos = u_model * vec4(pos, 1.0);
    v_worldPos = worldPos.xyz;
    v_normal = normalize((u_model * vec4(a_normal, 0.0)).xyz - vec3(slope.x, 0.0, slope.y));
    gl_Position = u_vp * worldPos;
}
