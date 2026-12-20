#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_inputTexture;
uniform sampler2D u_nearHaloTexture;
uniform sampler2D u_farHaloTexture;
uniform vec3 u_tint;
uniform float u_intensity;
uniform float u_nearWeight;
uniform float u_farWeight;

void main() {
    vec4 base = texture(u_inputTexture, v_uv);
    vec3 near = texture(u_nearHaloTexture, v_uv).rgb;
    vec3 far = texture(u_farHaloTexture, v_uv).rgb;
    vec3 halo = clamp(
        max(u_intensity, 0.0) * u_tint * (u_nearWeight * near + u_farWeight * far),
        vec3(0.0),
        vec3(1.0)
    );
    vec3 screened = base.rgb + halo - base.rgb * halo;
    fragColor = vec4(clamp(screened, vec3(0.0), vec3(1.0)), base.a);
}
