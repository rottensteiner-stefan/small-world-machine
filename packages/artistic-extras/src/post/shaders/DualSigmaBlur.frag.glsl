#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_sourceTexture;
uniform vec2 u_texelSize;
uniform vec2 u_direction;
uniform float u_sigma;
uniform float u_power;

void main() {
    float s = max(u_sigma, 0.001);
    float stepScale = max(1.0, s / 4.3333333);
    float invTwoSigmaSq = 0.5 / (s * s);

    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    for (int i = -13; i <= 13; i++) {
        float x = float(i) * stepScale;
        float w = exp(-x * x * invTwoSigmaSq);
        vec2 sampleUv = clamp(v_uv + u_direction * (x * u_texelSize), vec2(0.0), vec2(1.0));
        vec3 c = texture(u_sourceTexture, sampleUv).rgb;
        if (u_power > 1.001) {
            c = abs(u_power - 2.0) < 0.01
                ? (c * c)
                : (pow(max(c, vec3(1e-5)), vec3(u_power)) * step(vec3(1e-5), c));
        }
        acc += c * w;
        wSum += w;
    }

    fragColor = vec4(acc / max(wSum, 1e-5), 1.0);
}
