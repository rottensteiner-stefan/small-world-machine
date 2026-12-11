// Volumetric Fog -- 3D Ping-Pong Temporal Reprojection (WebGPU Compute, Option R).
// Reprojects froxel samples across camera movement, samples the previous frame's 3D history
// texture using trilinear filtering, and applies 3D AABB neighborhood clamping (7-tap) to prevent
// ghosting while eliminating IGN jitter noise and slice stepping.

struct FroxelReprojectSettings {
    invViewProj: mat4x4f,
    prevViewProj: mat4x4f,
    camPos: vec4f,           // unused
    nearFar: vec4f,          // [near, far, sliceCount, pad]
    reprojectParams: vec4f,  // [historyAlpha (0.85-0.95), jitterX, jitterY, jitterZ]
}

@group(0) @binding(0) var currentVolume: texture_3d<f32>;
@group(0) @binding(1) var historyVolume: texture_3d<f32>;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var outputVolume: texture_storage_3d<rgba16float, write>;
@group(0) @binding(4) var<uniform> uni: FroxelReprojectSettings;

// Depth calculation matching froxel.ts sliceCenterViewDepth single source of truth.
fn sliceDepth(slice: f32, near: f32, far: f32, slices: f32) -> f32 {
    let n = max(near, 1e-6);
    let f = max(far, n + 1e-6);
    return max(n * 1.001, n * pow(f / n, (slice + 0.5) / slices));
}

// Inverse mapping: view-space depth -> normalized [0, 1] slice coordinate.
fn depthToNormalizedSlice(viewZ: f32, near: f32, far: f32) -> f32 {
    let n = max(near, 1e-6);
    let f = max(far, n + 1e-6);
    let clampedZ = clamp(viewZ, n, f);
    return log(clampedZ / n) / max(log(f / n), 1e-6);
}

// Orthographic VP (and its inverse) always has row 3 = (0, 0, 0, 1); perspective has unit camFwd
// in row 3 xyz (or non-zero [2][3] = 1/n - 1/f in invViewProj). Testing clip.w == 1.0 falsely
// fires for perspective cameras whenever viewZ == 1.0m.
fn isOrthoMatrix(m: mat4x4f) -> bool {
    return abs(m[0][3]) < 1e-6 && abs(m[1][3]) < 1e-6 && abs(m[2][3]) < 1e-6;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(outputVolume);
    let x = gid.x;
    let y = gid.y;
    let z = gid.z;
    if (x >= dims.x || y >= dims.y || z >= dims.z) {
        return;
    }

    let coord = vec3u(x, y, z);
    let currentSample = textureLoad(currentVolume, coord, 0);

    // 1. Calculate 3D AABB of the 7-tap neighborhood in the current frame to prevent ghosting.
    var boxMin = currentSample;
    var boxMax = currentSample;

    let maxCoord = dims - vec3u(1u);
    let neighbors = array<vec3i, 6>(
        vec3i(-1, 0, 0), vec3i(1, 0, 0),
        vec3i(0, -1, 0), vec3i(0, 1, 0),
        vec3i(0, 0, -1), vec3i(0, 0, 1)
    );

    for (var i = 0u; i < 6u; i++) {
        let nCoord = clamp(vec3i(coord) + neighbors[i], vec3i(0), vec3i(maxCoord));
        let val = textureLoad(currentVolume, vec3u(nCoord), 0);
        boxMin = min(boxMin, val);
        boxMax = max(boxMax, val);
    }

    // Expand box slightly to allow smooth temporal convergence without clipping sub-voxel jitter.
    let boxPadding = 0.25 * (boxMax - boxMin) + max(abs(currentSample) * 0.25, vec4f(1e-3));
    boxMin = boxMin - boxPadding;
    boxMax = boxMax + boxPadding;

    // 2. Reconstruct canonical (unjittered) froxel world position so stationary-camera history
    // lookups sample the exact texel centre (x+0.5, y+0.5, z+0.5) without random self-advection.
    let near = uni.nearFar.x;
    let far = uni.nearFar.y;
    let slices = f32(dims.z);

    let ndcX = (f32(x) + 0.5) / f32(dims.x) * 2.0 - 1.0;
    let ndcY = 1.0 - (f32(y) + 0.5) / f32(dims.y) * 2.0;
    let zMid = sliceDepth(f32(z), near, far, slices);

    // WebGPU clip-Z is [0, 1] (the uniform invViewProj inverts a ZO-corrected matrix): perspective
    // depth is hyperbolic while orthographic depth is linear in [0, 1].
    let currIsOrtho = isOrthoMatrix(uni.invViewProj);
    let perspClipZ = (far * (zMid - near)) / max(zMid * (far - near), 1e-6);
    let orthoClipZ = (zMid - near) / max(far - near, 1e-6);
    let clipZ = select(perspClipZ, orthoClipZ, currIsOrtho);
    let clipPos = vec4f(ndcX, ndcY, clipZ, 1.0);
    let worldH = uni.invViewProj * clipPos;
    let worldPos = worldH.xyz / max(worldH.w, 1e-6);

    // 3. Project world position into previous frame clip space.
    let prevClip = uni.prevViewProj * vec4f(worldPos, 1.0);
    var blendedResult = currentSample;

    let prevIsOrtho = isOrthoMatrix(uni.prevViewProj);
    if (prevClip.w > 0.001) {
        let invW = select(1.0 / prevClip.w, 1.0, prevIsOrtho);
        let prevUV = prevClip.xy * invW * vec2f(0.5, -0.5) + vec2f(0.5, 0.5);
        let prevViewZ = select(prevClip.w, mix(near, far, prevClip.z), prevIsOrtho);

        // Check if previous position lies within previous view frustum.
        if (prevUV.x >= 0.0 && prevUV.x <= 1.0 &&
            prevUV.y >= 0.0 && prevUV.y <= 1.0 &&
            prevViewZ >= near * 0.999 && prevViewZ <= far * 1.001) {
            let prevSliceW = depthToNormalizedSlice(prevViewZ, near, far);

            // Hardware trilinear 3D sample from history.
            let historySample = textureSampleLevel(
                historyVolume,
                linearSampler,
                vec3f(prevUV, prevSliceW),
                0.0,
            );

            // 4. Clamp history sample to current AABB bounds (Variance Clipping) & finite bounds.
            let safeHistory = clamp(historySample, vec4f(0.0), vec4f(65000.0, 65000.0, 65000.0, 1.0));
            let clampedHistory = clamp(safeHistory, boxMin, boxMax);

            // 5. Exponential Moving Average (EMA) blend.
            let alpha = clamp(uni.reprojectParams.x, 0.0, 0.98);
            blendedResult = mix(currentSample, clampedHistory, alpha);
        }
    }

    textureStore(outputVolume, coord, clamp(blendedResult, vec4f(0.0), vec4f(65000.0, 65000.0, 65000.0, 1.0)));
}
