@group(0) @binding(0) var depthMap: texture_depth_2d;

struct ContactShadowUniforms {
    near: f32,
    far: f32,
    projScaleX: f32,
    projScaleY: f32,
    lightDirView: vec4f, // xyz = normalized direction TOWARDS light in view space, w = intensity
    params: vec4f,       // x = maxDistance, y = thickness, z = fadeDistance, w = bias
    settings: vec4f,     // x = raySteps (f32), y = isOrtho (0/1), z = projOffsetX, w = projOffsetY
}
@group(0) @binding(1) var<uniform> u: ContactShadowUniforms;
@group(0) @binding(2) var outShadow: texture_storage_2d<rgba8unorm, write>;

fn linearizeDepth(d: f32, isOrtho: bool) -> f32 {
    let orthoZ = mix(u.near, u.far, d);
    let z = d * 2.0 - 1.0;
    let perspZ = (2.0 * u.near * u.far) / max(u.far + u.near - z * (u.far - u.near), 1e-6);
    return select(perspZ, orthoZ, isOrtho);
}

fn reconstructViewPos(uv: vec2f, linearZ: f32, isOrtho: bool) -> vec3f {
    let ndcX = uv.x * 2.0 - 1.0;
    let ndcY = 1.0 - uv.y * 2.0;
    let perspPos = vec3f(ndcX * linearZ / u.projScaleX, ndcY * linearZ / u.projScaleY, -linearZ);
    let orthoPos = vec3f(
        (ndcX - u.settings.z) / u.projScaleX,
        (ndcY - u.settings.w) / u.projScaleY,
        -linearZ,
    );
    return select(perspPos, orthoPos, isOrtho);
}

fn projectViewToScreen(viewPos: vec3f, isOrtho: bool) -> vec3f {
    let linearZ = -viewPos.z;
    let safeZ = max(linearZ, 1e-5);
    let perspNdc = vec2f((viewPos.x * u.projScaleX) / safeZ, (viewPos.y * u.projScaleY) / safeZ);
    let orthoNdc = vec2f(viewPos.x * u.projScaleX + u.settings.z, viewPos.y * u.projScaleY + u.settings.w);
    let ndc = select(perspNdc, orthoNdc, isOrtho);
    let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    return vec3f(uv, linearZ);
}

// Interleaved Gradient Noise (Jorge Jimenez, 2014) for high-frequency ray jittering without banding
fn interleavedGradientNoise(pixelCoord: vec2f) -> f32 {
    let magic = vec3f(0.06711056, 0.00583715, 52.9829189);
    return fract(magic.z * fract(dot(pixelCoord, magic.xy)));
}

@compute @workgroup_size(8, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
    let dims = textureDimensions(depthMap);
    if (id.x >= dims.x || id.y >= dims.y) {
        return;
    }
    let coord = vec2i(id.xy);
    let maxCoord = vec2i(dims) - vec2i(1);
    let depth = textureLoad(depthMap, coord, 0);

    // Sky or clear background
    if (depth >= 1.0) {
        textureStore(outShadow, coord, vec4f(1.0, 1.0, 1.0, 1.0));
        return;
    }

    let isOrtho = u.settings.y > 0.5;
    let linearZ = linearizeDepth(depth, isOrtho);
    let uv = (vec2f(coord) + vec2f(0.5)) / vec2f(dims);
    let viewPos = reconstructViewPos(uv, linearZ, isOrtho);

    let maxDist = u.params.x;
    let thickness = u.params.y;
    let fadeDist = u.params.z;
    let bias = u.params.w;
    let intensity = u.lightDirView.w;
    let steps = u32(max(u.settings.x, 1.0));

    // Distance fade out beyond fadeDist
    if (linearZ >= fadeDist) {
        textureStore(outShadow, coord, vec4f(1.0, 1.0, 1.0, 1.0));
        return;
    }
    let distanceFade = clamp(1.0 - (linearZ / fadeDist), 0.0, 1.0);

    let L_view = u.lightDirView.xyz;

    // Ray start and end in view space, clipped against the near plane before projection so
    // camera-facing rays never cross z = 0 and never emit bogus off-screen sentinels.
    let clipNearZ = select(max(u.near, 1e-4), u.near, isOrtho);
    let rayStart = viewPos + L_view * (bias * 2.0);
    if (-rayStart.z < clipNearZ) {
        textureStore(outShadow, coord, vec4f(1.0, 1.0, 1.0, 1.0));
        return;
    }

    var rayEnd = viewPos + L_view * maxDist;
    var clipScale = 1.0;
    if (-rayEnd.z < clipNearZ) {
        let dz = rayEnd.z - rayStart.z;
        let tClip = clamp((-clipNearZ - rayStart.z) / max(dz, 1e-6), 0.0, 1.0);
        if (tClip <= 1e-5) {
            textureStore(outShadow, coord, vec4f(1.0, 1.0, 1.0, 1.0));
            return;
        }
        rayEnd = mix(rayStart, rayEnd, tClip);
        clipScale = tClip;
    }

    // Projected start and end in screen UV [0, 1] and linear Z
    let startScreen = projectViewToScreen(rayStart, isOrtho);
    let endScreen = projectViewToScreen(rayEnd, isOrtho);

    let rayDelta = endScreen.xy - startScreen.xy;
    let rayZDelta = endScreen.z - startScreen.z;
    // Under perspective projection, 1/z varies linearly with screen-space t (hyperbolic depth);
    // under orthographic projection, z itself varies linearly with t.
    let startInvZ = 1.0 / max(startScreen.z, 1e-5);
    let endInvZ = 1.0 / max(endScreen.z, 1e-5);
    let invZDelta = endInvZ - startInvZ;

    let noise = interleavedGradientNoise(vec2f(coord));
    let stepSize = 1.0 / f32(steps);

    var occlusion: f32 = 0.0;

    for (var i: u32 = 0u; i < steps; i = i + 1u) {
        let t = (f32(i) + noise) * stepSize;
        let sampleUV = startScreen.xy + rayDelta * t;

        // Clip against screen boundaries (strict < 1.0 so texel index stays in [0, dims - 1])
        if (sampleUV.x < 0.0 || sampleUV.x >= 1.0 || sampleUV.y < 0.0 || sampleUV.y >= 1.0) {
            break;
        }

        let sampleInvZ = startInvZ + invZDelta * t;
        let sampleRayZ = select(
            1.0 / max(sampleInvZ, 1e-6),
            startScreen.z + rayZDelta * t,
            isOrtho,
        );

        let sampleCoord = clamp(vec2i(sampleUV * vec2f(dims)), vec2i(0), maxCoord);
        let sampleDepth = textureLoad(depthMap, sampleCoord, 0);
        if (sampleDepth >= 1.0) {
            continue;
        }

        let sampleSceneZ = linearizeDepth(sampleDepth, isOrtho);
        let depthDiff = sampleRayZ - sampleSceneZ;

        // If the ray is behind the scene geometry but within the thickness threshold:
        if (depthDiff > bias && depthDiff < thickness) {
            // Screen edge fade so shadows don't abruptly pop at edges
            let edgeDist = min(sampleUV.x, min(1.0 - sampleUV.x, min(sampleUV.y, 1.0 - sampleUV.y)));
            let edgeFade = smoothstep(0.0, 0.05, edgeDist);

            // Proximity weighting: closer occluder = darker shadow
            let proximity = 1.0 - (f32(i) / f32(steps)) * clipScale;
            occlusion = max(occlusion, edgeFade * proximity);
            if (occlusion >= 0.95) {
                break;
            }
        }
    }

    let shadow = 1.0 - (occlusion * distanceFade * intensity);
    let clampedShadow = clamp(shadow, 0.0, 1.0);
    textureStore(outShadow, coord, vec4f(clampedShadow, clampedShadow, clampedShadow, 1.0));
}
