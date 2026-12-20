#version 300 es
precision highp float;
precision highp int;

in vec3 a_position;
in vec3 a_normal;
in vec2 a_uv;
in vec4 a_tangent;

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
    vec2 params;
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
    float u_toneMappingMode;
    vec2 u_cameraNearFar;
    PointLight u_pointLights[16];
    SpotLight u_spotLights[16];
    AreaLight u_areaLights[4];
    vec2 u_tileSizePx;
    float u_toneMappingWhite;
    vec4 u_clusterDims;
    vec3 u_ambientGround;
    int _pad4;
};

uniform mat4 u_model;
uniform vec4 u_matParam0; // [time, period, gravityY, drag]
uniform vec4 u_matParam1; // [wind.xyz, sizeGrowth]
uniform vec4 u_matParam2; // [colorStart.rgb, opacity]
uniform vec4 u_matParam3; // [colorEnd.rgb, intensity]
uniform vec4 u_matParam4; // [velocityStretch, breakup, -, -]

out vec3 v_worldPos;
out vec3 v_normal;
out vec2 v_uv;
out vec2 v_uv0;
out mat3 v_tbn;
out vec4 v_spotLightSpacePos[4];

void main() {
    float time = u_matParam0.x;
    float period = max(u_matParam0.y, 0.001);
    float gravityY = u_matParam0.z;
    float drag = clamp(u_matParam0.w, 0.0, 0.85);
    vec3 wind = u_matParam1.xyz;
    float sizeGrowth = u_matParam1.w;
    float velocityStretch = max(u_matParam4.x, 0.0);

    float emissionOffset = a_tangent.x;
    float life = max(a_tangent.y, 0.001);
    float baseSize = a_tangent.z;
    float seed = a_tangent.w;

    float rawAge = time - emissionOffset;
    float age = rawAge - period * floor(rawAge / period);
    float stretch = age / life;
    bool alive = (age > 0.0) && (age < life);
    float dampedT = age * (1.0 - drag * stretch);
    float fade = smoothstep(0.0, 0.14, stretch) * (1.0 - smoothstep(0.46, 1.0, stretch));
    float size = alive ? baseSize * (1.0 + sizeGrowth * stretch) * (0.55 + 0.45 * fade) : 0.0;

    vec3 originWorld = (u_model * vec4(a_position, 1.0)).xyz;
    vec3 velWorld = mat3(u_model) * a_normal;
    vec3 centerWorld = originWorld + velWorld * dampedT + wind * age + vec3(0.0, 0.5 * gravityY * age * age, 0.0);
    vec3 instVel = velWorld * (1.0 - 2.0 * drag * stretch) + wind + vec3(0.0, gravityY * age, 0.0);

    vec3 toCam = u_viewPos - centerWorld;
    vec3 forward = toCam / max(length(toCam), 1e-4);
    vec3 upRef = abs(forward.y) > 0.99 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 right = normalize(cross(upRef, forward));
    vec3 up = cross(forward, right);

    float vRight = dot(instVel, right);
    float vUp = dot(instVel, up);
    float screenSpeed = length(vec2(vRight, vUp));
    bool hasDir = (velocityStretch > 0.001) && (screenSpeed > 0.05);
    vec2 dir2 = hasDir ? vec2(vRight, vUp) / max(screenSpeed, 1e-4) : vec2(0.0, 1.0);
    vec3 alongAxis = right * dir2.x + up * dir2.y;
    vec3 acrossAxis = right * dir2.y - up * dir2.x;
    float elongation = hasDir ? (1.0 + min(screenSpeed * 0.12 * velocityStretch, 3.2)) : 1.0;
    float widthScale = hasDir ? (1.0 / (1.0 + min(screenSpeed * 0.03 * velocityStretch, 0.65))) : 1.0;

    vec3 worldPos = centerWorld
        + acrossAxis * ((a_uv.x - 0.5) * size * widthScale)
        + alongAxis * ((a_uv.y - 0.5) * size * elongation);
    v_worldPos = worldPos;
    // Pack per-particle interpolants unnormalized: (stretch, fade, seed01).
    v_normal = vec3(stretch, fade, seed);
    v_uv = a_uv;
    v_uv0 = a_uv;
    v_tbn = mat3(acrossAxis, alongAxis, forward);
    for (int i = 0; i < 4; i++) {
        v_spotLightSpacePos[i] = vec4(0.0);
    }

    gl_Position = u_vp * vec4(worldPos, 1.0);
}
