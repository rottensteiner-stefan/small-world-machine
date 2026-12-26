fn cofactor3(m: mat3x3f) -> mat3x3f {
    return mat3x3f(
        cross(m[1], m[2]),
        cross(m[2], m[0]),
        cross(m[0], m[1])
    );
}

struct SwmDualQuat {
    r: vec4f,
    d: vec4f,
    scale: f32,
    valid: bool,
}

fn mat4ToDualQuat(m: mat4x4f) -> SwmDualQuat {
    let sx = length(m[0].xyz);
    let sy = length(m[1].xyz);
    let sz = length(m[2].xyz);
    let avgScale = (sx + sy + sz) * (1.0 / 3.0);
    if (sx < 1e-6 || sy < 1e-6 || sz < 1e-6 ||
        abs(sx - sy) > avgScale * 0.02 ||
        abs(sx - sz) > avgScale * 0.02 ||
        abs(sy - sz) > avgScale * 0.02) {
        return SwmDualQuat(vec4f(0.0, 0.0, 0.0, 1.0), vec4f(0.0), 1.0, false);
    }

    let c0 = m[0].xyz * (1.0 / sx);
    let c1 = m[1].xyz * (1.0 / sy);
    let c2 = m[2].xyz * (1.0 / sz);
    let det = dot(c0, cross(c1, c2));
    if (det < 0.0) {
        return SwmDualQuat(vec4f(0.0, 0.0, 0.0, 1.0), vec4f(0.0), 1.0, false);
    }

    var q: vec4f;
    let trace = c0.x + c1.y + c2.z;
    if (trace > 0.0) {
        let s = 0.5 / sqrt(trace + 1.0);
        q = vec4f((c1.z - c2.y) * s, (c2.x - c0.z) * s, (c0.y - c1.x) * s, 0.25 / s);
    } else if (c0.x > c1.y && c0.x > c2.z) {
        let s = 2.0 * sqrt(1.0 + c0.x - c1.y - c2.z);
        q = vec4f(0.25 * s, (c1.x + c0.y) / s, (c2.x + c0.z) / s, (c1.z - c2.y) / s);
    } else if (c1.y > c2.z) {
        let s = 2.0 * sqrt(1.0 + c1.y - c0.x - c2.z);
        q = vec4f((c1.x + c0.y) / s, 0.25 * s, (c2.y + c1.z) / s, (c2.x - c0.z) / s);
    } else {
        let s = 2.0 * sqrt(1.0 + c2.z - c0.x - c1.y);
        q = vec4f((c2.x + c0.z) / s, (c2.y + c1.z) / s, 0.25 * s, (c0.y - c1.x) / s);
    }
    q = normalize(q);

    let t = m[3].xyz;
    let d = vec4f(
        0.5 * ( t.x * q.w + t.y * q.z - t.z * q.y),
        0.5 * (-t.x * q.z + t.y * q.w + t.z * q.x),
        0.5 * ( t.x * q.y - t.y * q.x + t.z * q.w),
        0.5 * (-t.x * q.x - t.y * q.y - t.z * q.z)
    );
    return SwmDualQuat(q, d, avgScale, true);
}

fn dqRotateVec(q: vec4f, v: vec3f) -> vec3f {
    let uv = cross(q.xyz, v) + q.w * v;
    return v + 2.0 * cross(q.xyz, uv);
}

@vertex fn vs(
    @location(0) pos: vec3f,
    @location(1) normal: vec3f,
    @location(2) uv: vec2f,
    @location(3) tangent: vec4f, // (tx, ty, tz, w), w = ±1 bitangent handedness (MikkTSpace/glTF)
    @location(4) joints: vec4f,
    @location(5) weights: vec4f
#ifdef USE_UV1
    , @location(12) uv1: vec2f
#endif
) -> Out {
    var o: Out;
    
    var localPos = vec4f(pos, 1.0);
    var localNormal = normal;
    var localTangent = tangent.xyz;
    var skinSign = 1.0;
    
    if (obj.isSkinned > 0.5) {
        let weightSum = weights.x + weights.y + weights.z + weights.w;
        if (weightSum > 1e-4) {
            let bOffset = u32(obj.boneOffset);
            let b0 = boneMatrices[bOffset + u32(joints.x)];
            let b1 = boneMatrices[bOffset + u32(joints.y)];
            let b2 = boneMatrices[bOffset + u32(joints.z)];
            let b3 = boneMatrices[bOffset + u32(joints.w)];

            let invWSum = 1.0 / weightSum;
            var useLbs = true;
            if (obj.skinningMode > 0.5) {
                let dq0 = mat4ToDualQuat(b0);
                let dq1 = mat4ToDualQuat(b1);
                let dq2 = mat4ToDualQuat(b2);
                let dq3 = mat4ToDualQuat(b3);
                let allValid =
                    (weights.x <= 1e-4 || dq0.valid) &&
                    (weights.y <= 1e-4 || dq1.valid) &&
                    (weights.z <= 1e-4 || dq2.valid) &&
                    (weights.w <= 1e-4 || dq3.valid);
                if (allValid) {
                    var pivot = dq0.r;
                    var maxW = weights.x;
                    if (weights.y > maxW) { pivot = dq1.r; maxW = weights.y; }
                    if (weights.z > maxW) { pivot = dq2.r; maxW = weights.z; }
                    if (weights.w > maxW) { pivot = dq3.r; }

                    let s0 = select(weights.x, -weights.x, dot(pivot, dq0.r) < 0.0) * invWSum;
                    let s1 = select(weights.y, -weights.y, dot(pivot, dq1.r) < 0.0) * invWSum;
                    let s2 = select(weights.z, -weights.z, dot(pivot, dq2.r) < 0.0) * invWSum;
                    let s3 = select(weights.w, -weights.w, dot(pivot, dq3.r) < 0.0) * invWSum;

                    let blendR = dq0.r * s0 + dq1.r * s1 + dq2.r * s2 + dq3.r * s3;
                    let blendD = dq0.d * s0 + dq1.d * s1 + dq2.d * s2 + dq3.d * s3;
                    let rLen = length(blendR);
                    if (rLen > 1e-6) {
                        let qr = blendR * (1.0 / rLen);
                        let qdRaw = blendD * (1.0 / rLen);
                        let qd = qdRaw - qr * dot(qr, qdRaw);
                        let sBlend = (dq0.scale * weights.x + dq1.scale * weights.y + dq2.scale * weights.z + dq3.scale * weights.w) * invWSum;
                        let dqTrans = 2.0 * (qr.w * qd.xyz - qd.w * qr.xyz + cross(qr.xyz, qd.xyz));
                        localPos = vec4f(dqRotateVec(qr, pos * sBlend) + dqTrans, 1.0);
                        localNormal = dqRotateVec(qr, normal);
                        localTangent = dqRotateVec(qr, tangent.xyz);
                        skinSign = 1.0;
                        useLbs = false;
                    }
                }
            }

            if (useLbs) {
                let skinMat = (weights.x * b0 + weights.y * b1 + weights.z * b2 + weights.w * b3) * invWSum;
                localPos = skinMat * vec4f(pos, 1.0);
                let skinMat3 = mat3x3f(skinMat[0].xyz, skinMat[1].xyz, skinMat[2].xyz);
                let skinCof = cofactor3(skinMat3);
                let skinDet = dot(skinMat3[0], skinCof[0]);
                skinSign = select(1.0, -1.0, skinDet < 0.0);
                localNormal = (skinCof * normal) * skinSign;
                localTangent = skinMat3 * tangent.xyz;
            }
        }
    }
    
    let worldPos = obj.model * localPos;
    o.wp = worldPos.xyz;
    o.pos = view.vp * worldPos;
    let uvScaled = uv * obj.texRepeat;
    var uvCos = 1.0;
    var uvSin = 0.0;
    if (obj.texRotation != 0.0) {
        uvCos = cos(obj.texRotation);
        uvSin = sin(obj.texRotation);
    }
    o.uv = vec2f(uvCos * uvScaled.x - uvSin * uvScaled.y, uvSin * uvScaled.x + uvCos * uvScaled.y) + obj.texOffset;
    o.original_uv = uv;
    o.uv0 = uv;
#ifdef USE_UV1
    o.uv1 = uv1;
#endif
    
    // Improved Normal Matrix (handling non-uniform scaling and negative scale correctly)
    let m33 = mat3x3f(obj.model[0].xyz, obj.model[1].xyz, obj.model[2].xyz);
    let mCof = cofactor3(m33);
    let modelDet = dot(m33[0], mCof[0]);
    let modelSign = select(1.0, -1.0, modelDet < 0.0);
    
    // Normalize normals after transformation to world space with robust fallbacks
    let worldN = (mCof * localNormal) * modelSign;
    if (dot(localNormal, localNormal) < 0.0001 || dot(worldN, worldN) < 1e-20) {
        o.n = vec3f(0.0, 1.0, 0.0);
    } else {
        o.n = normalize(worldN);
    }
    
    // Bitangent handedness w = ±1, folded into B in the VERTEX stage (fragment/material
    // shaders reconstruct the TBN unmodified). Defaults to +1 when the tangent is zero or
    // absent, so mirrored-UV islands keep their authored/derived sign only.
    let rawTangentSign = select(tangent.w * skinSign * modelSign, 1.0, dot(localTangent, localTangent) < 0.0001);
    
    let worldT = m33 * localTangent;
    if (dot(localTangent, localTangent) < 0.0001 || dot(worldT, worldT) < 1e-20) {
        // Fallback handedness mirrors web_gl2/web_gl1 (`cross(N, up)`, NOT `cross(up, N)` --
        // the reversed order mirrored the tangent X axis for tangent-less meshes, G03).
        let up = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(o.n.y) > 0.999);
        o.t = normalize(cross(o.n, up));
    } else {
        o.t = normalize(worldT);
    }
    // Gram-Schmidt orthogonalization, unconditional like the GLSL base vertex stages
    // (base_vertex_main.vert.glsl): under non-uniform scale/shear the transformed tangent is not
    // orthogonal to N and would skew the TBN; the fallback cross(N, up) is already orthogonal, so
    // this is an identity there. Tangent frames must stay right-handed orthonormal (G03).
    o.t = normalize(o.t - dot(o.t, o.n) * o.n);
    
    let worldB = cross(o.n, o.t) * rawTangentSign;
    if (dot(worldB, worldB) < 1e-20) {
        let up = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(o.n.y) > 0.999);
        o.b = normalize(cross(o.n, up));
    } else {
        o.b = normalize(worldB);
    }

    // UV rotation (KHR_texture_transform: uv' = R(theta) * (uv * repeat) + offset) also turns the tangent frame.
    // The map's +u' axis lies along R^T * e_u = (cos, -sin) in mesh-UV space, so T' = cos*T - sin*B and
    // B' = sin*T + cos*B (B carries the handedness sign; the rotation is proper, so T', B', N stay orthonormal).
    // Without it a rotated normal map would shade with the unrotated tangent direction.
    let uvT = o.t;
    let uvB = o.b;
    o.t = uvCos * uvT - uvSin * uvB;
    o.b = uvSin * uvT + uvCos * uvB;

    return o;
}
