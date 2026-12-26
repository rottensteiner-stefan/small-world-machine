attribute vec3 a_position;
attribute vec3 a_normal;
attribute vec2 a_uv;
attribute vec4 a_tangent; // (tx, ty, tz, w), w = ±1 bitangent handedness (MikkTSpace/glTF)

#ifdef USE_SKINNING
attribute vec4 a_joints;
attribute vec4 a_weights;
uniform mat4 u_boneMatrices[64];
uniform float u_skinningMode;
#endif

#ifdef USE_INSTANCING
attribute mat4 a_instanceMatrix;
#ifdef USE_INSTANCE_COLOR
attribute vec4 a_instanceData;
varying vec4 v_instanceColor;
#endif
#endif

// ADR 0059 field lane (WebGL1): WebGL1 has NO integer attributes, so the frozen 16-byte record's
// packed pose word is replaced by an unpacked f32 companion fill (yaw/scale as two float
// attributes) produced by `InstanceFieldGL` from the engine's own `unpackInstancePose`; the record
// storage stays byte-identical on every tier. The pose decode matches the frozen bit layout
// (INSTANCE_POSE_BITS) and the WebGL2/WGSL lanes: yaw around world +Y (toward +Z, right-handed),
// uniform scale prototype-relative.
#ifdef USE_INSTANCE_FIELD
attribute vec3 a_instancePos;
attribute float a_instanceYaw;
attribute float a_instanceScale;

mat4 buildInstanceFieldMatrix(vec3 pos, float yaw, float scale) {
    float c = cos(yaw);
    float s = sin(yaw);
    return mat4(
        scale * c, 0.0, scale * s, 0.0,
        0.0, scale, 0.0, 0.0,
        -scale * s, 0.0, scale * c, 0.0,
        pos.x, pos.y, pos.z, 1.0
    );
}
#endif

uniform mat4 u_vp;
uniform mat4 u_model;
uniform vec2 u_texOffset;
uniform vec2 u_texRepeat;
uniform float u_texRotation;

#ifdef USE_UV1
attribute vec2 a_uv1;
varying vec2 v_uv1;
#endif

varying vec3 v_worldPos;
varying vec3 v_normal;
varying vec2 v_uv;
varying vec2 v_uv0;
varying mat3 v_tbn;
varying vec4 v_clipPos;

mat3 extractMat3(mat4 m) {
    return mat3(m[0].xyz, m[1].xyz, m[2].xyz);
}

mat3 cofactor3(mat3 m) {
    return mat3(
        cross(m[1], m[2]),
        cross(m[2], m[0]),
        cross(m[0], m[1])
    );
}

#ifdef USE_SKINNING
bool swmMat4ToDualQuat(mat4 m, out vec4 outR, out vec4 outD, out float outScale) {
    float sx = length(m[0].xyz);
    float sy = length(m[1].xyz);
    float sz = length(m[2].xyz);
    float avgScale = (sx + sy + sz) * (1.0 / 3.0);
    if (sx < 1e-6 || sy < 1e-6 || sz < 1e-6 ||
        abs(sx - sy) > avgScale * 0.02 ||
        abs(sx - sz) > avgScale * 0.02 ||
        abs(sy - sz) > avgScale * 0.02) {
        outR = vec4(0.0, 0.0, 0.0, 1.0);
        outD = vec4(0.0);
        outScale = 1.0;
        return false;
    }

    vec3 c0 = m[0].xyz * (1.0 / sx);
    vec3 c1 = m[1].xyz * (1.0 / sy);
    vec3 c2 = m[2].xyz * (1.0 / sz);
    if (dot(c0, cross(c1, c2)) < 0.0) {
        outR = vec4(0.0, 0.0, 0.0, 1.0);
        outD = vec4(0.0);
        outScale = 1.0;
        return false;
    }

    vec4 q;
    float trace = c0.x + c1.y + c2.z;
    if (trace > 0.0) {
        float s = 0.5 / sqrt(trace + 1.0);
        q = vec4((c1.z - c2.y) * s, (c2.x - c0.z) * s, (c0.y - c1.x) * s, 0.25 / s);
    } else if (c0.x > c1.y && c0.x > c2.z) {
        float s = 2.0 * sqrt(1.0 + c0.x - c1.y - c2.z);
        q = vec4(0.25 * s, (c1.x + c0.y) / s, (c2.x + c0.z) / s, (c1.z - c2.y) / s);
    } else if (c1.y > c2.z) {
        float s = 2.0 * sqrt(1.0 + c1.y - c0.x - c2.z);
        q = vec4((c1.x + c0.y) / s, 0.25 * s, (c2.y + c1.z) / s, (c2.x - c0.z) / s);
    } else {
        float s = 2.0 * sqrt(1.0 + c2.z - c0.x - c1.y);
        q = vec4((c2.x + c0.z) / s, (c2.y + c1.z) / s, 0.25 * s, (c0.y - c1.x) / s);
    }
    q = normalize(q);

    vec3 t = m[3].xyz;
    outR = q;
    outD = vec4(
        0.5 * ( t.x * q.w + t.y * q.z - t.z * q.y),
        0.5 * (-t.x * q.z + t.y * q.w + t.z * q.x),
        0.5 * ( t.x * q.y - t.y * q.x + t.z * q.w),
        0.5 * (-t.x * q.x - t.y * q.y - t.z * q.z)
    );
    outScale = avgScale;
    return true;
}

vec3 swmDqRotateVec(vec4 q, vec3 v) {
    vec3 uv = cross(q.xyz, v) + q.w * v;
    return v + 2.0 * cross(q.xyz, uv);
}
#endif

void main() {
    float skinSign = 1.0;
#ifdef USE_INSTANCE_FIELD
    mat4 modelMat = buildInstanceFieldMatrix(a_instancePos, a_instanceYaw, a_instanceScale);
#else
#ifdef USE_INSTANCING
    mat4 modelMat = u_model * a_instanceMatrix;
#ifdef USE_INSTANCE_COLOR
    v_instanceColor = a_instanceData;
#endif
#else
    mat4 modelMat = u_model;
#endif
#endif
#ifdef USE_SKINNING
    // GPU skinning, mirroring the web_gl2 / web_gpu vertex stages: optional DQS (DLB) or LBS
    // of the four bound joint matrices, with zero-sum fallback (AN05) and cofactor3 normal transform (AN06).
    vec4 localPos = vec4(a_position, 1.0);
    vec3 localNormal = a_normal;
    vec3 localTangent = a_tangent.xyz;
    float weightSum = a_weights.x + a_weights.y + a_weights.z + a_weights.w;
    if (weightSum > 1e-4) {
        mat4 b0 = u_boneMatrices[int(a_joints.x)];
        mat4 b1 = u_boneMatrices[int(a_joints.y)];
        mat4 b2 = u_boneMatrices[int(a_joints.z)];
        mat4 b3 = u_boneMatrices[int(a_joints.w)];
        float invWSum = 1.0 / weightSum;
        bool useLbs = true;

        if (u_skinningMode > 0.5) {
            vec4 r0; vec4 d0; float sc0;
            vec4 r1; vec4 d1; float sc1;
            vec4 r2; vec4 d2; float sc2;
            vec4 r3; vec4 d3; float sc3;
            bool v0 = swmMat4ToDualQuat(b0, r0, d0, sc0);
            bool v1 = swmMat4ToDualQuat(b1, r1, d1, sc1);
            bool v2 = swmMat4ToDualQuat(b2, r2, d2, sc2);
            bool v3 = swmMat4ToDualQuat(b3, r3, d3, sc3);
            bool allValid =
                (a_weights.x <= 1e-4 || v0) &&
                (a_weights.y <= 1e-4 || v1) &&
                (a_weights.z <= 1e-4 || v2) &&
                (a_weights.w <= 1e-4 || v3);
            if (allValid) {
                vec4 pivot = r0;
                float maxW = a_weights.x;
                if (a_weights.y > maxW) { pivot = r1; maxW = a_weights.y; }
                if (a_weights.z > maxW) { pivot = r2; maxW = a_weights.z; }
                if (a_weights.w > maxW) { pivot = r3; }

                float s0 = (dot(pivot, r0) < 0.0 ? -a_weights.x : a_weights.x) * invWSum;
                float s1 = (dot(pivot, r1) < 0.0 ? -a_weights.y : a_weights.y) * invWSum;
                float s2 = (dot(pivot, r2) < 0.0 ? -a_weights.z : a_weights.z) * invWSum;
                float s3 = (dot(pivot, r3) < 0.0 ? -a_weights.w : a_weights.w) * invWSum;

                vec4 blendR = r0 * s0 + r1 * s1 + r2 * s2 + r3 * s3;
                vec4 blendD = d0 * s0 + d1 * s1 + d2 * s2 + d3 * s3;
                float rLen = length(blendR);
                if (rLen > 1e-6) {
                    vec4 qr = blendR * (1.0 / rLen);
                    vec4 qdRaw = blendD * (1.0 / rLen);
                    vec4 qd = qdRaw - qr * dot(qr, qdRaw);
                    float sBlend = (sc0 * a_weights.x + sc1 * a_weights.y + sc2 * a_weights.z + sc3 * a_weights.w) * invWSum;
                    vec3 dqTrans = 2.0 * (qr.w * qd.xyz - qd.w * qr.xyz + cross(qr.xyz, qd.xyz));
                    localPos = vec4(swmDqRotateVec(qr, a_position * sBlend) + dqTrans, 1.0);
                    localNormal = swmDqRotateVec(qr, a_normal);
                    localTangent = swmDqRotateVec(qr, a_tangent.xyz);
                    skinSign = 1.0;
                    useLbs = false;
                }
            }
        }

        if (useLbs) {
            mat4 skinMat =
                (a_weights.x * b0 +
                a_weights.y * b1 +
                a_weights.z * b2 +
                a_weights.w * b3) * invWSum;
            localPos = skinMat * vec4(a_position, 1.0);
            mat3 skinMat3 = extractMat3(skinMat);
            mat3 skinCof = cofactor3(skinMat3);
            float skinDet = dot(skinMat3[0], skinCof[0]);
            skinSign = skinDet < 0.0 ? -1.0 : 1.0;
            localNormal = (skinCof * a_normal) * skinSign;
            localTangent = skinMat3 * a_tangent.xyz;
        }
    }
#else
    vec4 localPos = vec4(a_position, 1.0);
    vec3 localNormal = a_normal;
    vec3 localTangent = a_tangent.xyz;
#endif
    vec4 wp = modelMat * localPos;
    v_worldPos = wp.xyz;
    mat3 m3 = extractMat3(modelMat);
    mat3 mCof = cofactor3(m3);
    float modelDet = dot(m3[0], mCof[0]);
    float modelSign = modelDet < 0.0 ? -1.0 : 1.0;
    vec3 worldN = (mCof * localNormal) * modelSign;
    v_normal = (dot(localNormal, localNormal) < 0.0001 || dot(worldN, worldN) < 1e-20)
        ? vec3(0.0, 1.0, 0.0)
        : normalize(worldN);
    vec2 uvScaled = a_uv * u_texRepeat;
    float uvCos = 1.0;
    float uvSin = 0.0;
    if (u_texRotation != 0.0) {
        uvCos = cos(u_texRotation);
        uvSin = sin(u_texRotation);
    }
    v_uv = vec2(uvCos * uvScaled.x - uvSin * uvScaled.y, uvSin * uvScaled.x + uvCos * uvScaled.y) + u_texOffset;
    v_uv0 = a_uv;
#ifdef USE_UV1
    v_uv1 = a_uv1;
#endif

    vec3 tangent = localTangent;
    // Bitangent handedness w = ±1, folded into B in the vertex stage. Defaults to +1
    // when the tangent is zero/absent (degenerate or disabled attribute).
    float bitangentSign = length(tangent) < 0.0001 ? 1.0 : (a_tangent.w * skinSign * modelSign);
    if (length(tangent) < 0.0001) {
        if (abs(v_normal.y) < 0.999) {
            tangent = cross(v_normal, vec3(0.0, 1.0, 0.0));
        } else {
            tangent = cross(v_normal, vec3(1.0, 0.0, 0.0));
        }
    }

    vec3 T = normalize(m3 * tangent);
    vec3 N = v_normal;
    T = normalize(T - dot(T, N) * N);
    // UV rotation (KHR_texture_transform: uv' = R(theta) * (uv * repeat) + offset) also turns the tangent frame.
    // The map's +u' axis lies along R^T * e_u = (cos, -sin) in mesh-UV space, so T' = cos*T - sin*B and
    // B' = sin*T + cos*B (B carries the handedness sign; the rotation is proper, so T', B', N stay orthonormal).
    // Without it a rotated normal map would shade with the unrotated tangent direction. cos/sin run only when
    // rotated (uniform branch): the identity case needs no trigonometry.
    vec3 B = cross(N, T) * bitangentSign;
    v_tbn = mat3(uvCos * T - uvSin * B, uvSin * T + uvCos * B, N);

    gl_Position = u_vp * wp;
    v_clipPos = gl_Position;
}