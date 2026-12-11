#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_currentTexture;
uniform sampler2D u_historyTexture;
uniform float u_feedback;
uniform int u_hasHistory;

vec3 sanitize(vec3 c) {
    if (isnan(c.r) || isnan(c.g) || isnan(c.b) || isinf(c.r) || isinf(c.g) || isinf(c.b)) {
        return vec3(0.0);
    }
    return clamp(c, 0.0, 65000.0);
}

void main() {
    vec3 current = sanitize(texture(u_currentTexture, v_uv).rgb);

    if (u_hasHistory == 0) {
        // First frame after (re)initialization -- no history to blend against yet.
        fragColor = vec4(current, 1.0);
        return;
    }

    vec3 history = sanitize(texture(u_historyTexture, v_uv).rgb);
    vec3 resolved = mix(current, history, u_feedback);
    fragColor = vec4(sanitize(resolved), 1.0);
}
