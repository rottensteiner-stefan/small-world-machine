#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_inputTexture;
uniform vec2 u_cellSpan;

void main() {
    vec2 off = u_cellSpan * 0.25;
    vec3 c0 = texture(u_inputTexture, clamp(v_uv + vec2(-off.x, -off.y), vec2(0.0), vec2(1.0))).rgb;
    vec3 c1 = texture(u_inputTexture, clamp(v_uv + vec2( off.x, -off.y), vec2(0.0), vec2(1.0))).rgb;
    vec3 c2 = texture(u_inputTexture, clamp(v_uv + vec2(-off.x,  off.y), vec2(0.0), vec2(1.0))).rgb;
    vec3 c3 = texture(u_inputTexture, clamp(v_uv + vec2( off.x,  off.y), vec2(0.0), vec2(1.0))).rgb;
    fragColor = vec4(clamp((c0 + c1 + c2 + c3) * 0.25, vec3(0.0), vec3(1.0)), 1.0);
}
