    // Directional Light
    {
        let L = safeNormalize(global.dirLightDir.xyz, vec3f(0.0, 1.0, 0.0));
        let H = safeNormalize(V + L, N);
        let dotNL = max(dot(N, L), 0.0);
        let dotNH = max(dot(N, H), 0.0);
        let dotVH = max(dot(V, H), 0.0);
        // Same cascade selection + normal-offset PCSS as lighting_pbr.wgsl: glass is lit by the sun
        // only where the scene is not in shadow.
        var shadow: f32 = 1.0;
        if (global.dirShadowInfo.z > 0.5) {
            let numCascades = u32(global.dirShadowInfo.w);
            var cascadeIndex = max(numCascades, 1u) - 1u;
            let csmVpR3 = vec3f(global.vp[0][3], global.vp[1][3], global.vp[2][3]);
            let csmVpR2 = -vec3f(global.vp[0][2], global.vp[1][2], global.vp[2][2]);
            let csmCamFwd = select(
                csmVpR2 / max(length(csmVpR2), 1e-6),
                csmVpR3,
                dot(csmVpR3, csmVpR3) > 1e-8,
            );
            let viewDist = clamp(
                dot(i.wp - global.viewPos.xyz, csmCamFwd),
                global.cameraNearFar.x,
                global.cameraNearFar.y,
            );
            for (var c: u32 = 0u; c < numCascades; c++) {
                if (viewDist < global.cascadeSplits[c]) {
                    cascadeIndex = c;
                    break;
                }
            }
            var blendToNext: f32 = 0.0;
            if (cascadeIndex + 1u < numCascades) {
                let splitFar = global.cascadeSplits[cascadeIndex];
                // G08: same band constant + linear law as GL2 PBR/Phong and froxel_integrate compute.
                let blendBand = max(splitFar * 0.1, 0.0001);
                blendToNext = 1.0 - clamp((splitFar - viewDist) / blendBand, 0.0, 1.0);
            }
            // E10 (P3): per-cascade normal-offset bias lane (see lighting_pbr.wgsl).
            let dirShadowSamplePos = i.wp + N * global.dirShadowBias[cascadeIndex] * (1.0 - dotNL);
            let shadowPos = global.cascadeMatrices[cascadeIndex] * vec4f(dirShadowSamplePos, 1.0);
            let shadowA = getShadowDirMain(u_dirShadowMap, shadowSampler, shadowPos, cascadeIndex, global.dirShadowInfo.x);
            var shadowB = shadowA;
            if (blendToNext > 0.0) {
                let nextCascade = cascadeIndex + 1u;
                let dirShadowSamplePosB = i.wp + N * global.dirShadowBias[nextCascade] * (1.0 - dotNL);
                let shadowPosB = global.cascadeMatrices[nextCascade] * vec4f(dirShadowSamplePosB, 1.0);
                shadowB = getShadowDirBlend(u_dirShadowMap, shadowSampler, shadowPosB, nextCascade, global.dirShadowInfo.x);
            }
            shadow = mix(shadowA, shadowB, blendToNext);
        }
        let radiance = global.dirLightColor.xyz * shadow;

        let D = D_GGX(dotNH, roughness);
        let G = G_SchlickGGX(dotNL, dotNV, roughness);
        let F = F_Schlick(dotVH, F0);

        let kS = F;
        let kD = (vec3f(1.0) - kS) * (1.0 - metallic);
        let specular = (D * G * F) / (4.0 * dotNV * dotNL + 0.0001);
        Lo += (kD * diffuseColor / 3.14159265359 + specular) * radiance * dotNL;
    }

    // Point Lights
    // Clustered light lookup (same cell math as lighting_pbr.wgsl / ADR 0007) instead of
    // iterating every light for every glass fragment.
    [CLUSTER_INDEX_LOOKUP]

    let pointCluster = pointClusterGrid[clusterCellIndex];
    for(var pk=0u; pk<pointCluster.y; pk++) {
        let j = pointClusterIndices[pointCluster.x + pk];
        let lightVec = pLights[j].pos.xyz - i.wp;
        let dist = max(length(lightVec), 0.0001);
        let L = lightVec / dist;
        let H = safeNormalize(V + L, N);
        // Same range window as lighting_pbr.wgsl so glass and surfaces agree on light reach.
        let pRange = max(pLights[j].pos.w, 0.001);
        let pRatio = dist / pRange;
        let pRatio4 = pRatio * pRatio * pRatio * pRatio;
        let pWindow = clamp(1.0 - pRatio4, 0.0, 1.0);
        var attenuation = clamp(1.0 - dist / pRange, 0.0, 1.0);
        if (pLights[j].col.w > 0.0) {
            attenuation = (1.0 / max(dist * dist, 0.01)) * pWindow * pWindow;
        }
        // Geometric (interpolated vertex) normal for the shadow bias, as WebGL2 pointShadowFactor(v_normal).
        let geomN = normalize(i.n);
        let pShadow = getPointShadow(u_spotShadowMap, shadowSampler, j, pLights[j].pos.xyz, i.wp, geomN, max(dot(geomN, L), 0.0));
        let radiance = pLights[j].col.xyz * attenuation * pShadow;

        let dotNL = max(dot(N, L), 0.0);
        let dotNH = max(dot(N, H), 0.0);
        let dotVH = max(dot(V, H), 0.0);

        let D = D_GGX(dotNH, roughness);
        let G = G_SchlickGGX(dotNL, dotNV, roughness);
        let F = F_Schlick(dotVH, F0);

        let kS = F;
        let kD = (vec3f(1.0) - kS) * (1.0 - metallic);
        let specular = (D * G * F) / (4.0 * dotNV * dotNL + 0.0001);
        Lo += (kD * diffuseColor / 3.14159265359 + specular) * radiance * dotNL;
    }

    // Spot Lights
    let spotCluster = spotClusterGrid[clusterCellIndex];
    for(var sk=0u; sk<spotCluster.y; sk++) {
        let k = spotClusterIndices[spotCluster.x + sk];
        let lightVec = sLights[k].pos.xyz - i.wp;
        let dist = max(length(lightVec), 0.0001);
        let L = lightVec / dist;
        let H = safeNormalize(V + L, N);
        
        let spotDir = normalize(sLights[k].dir.xyz);
        let cosOuter = sLights[k].params.x;
        let cosInner = sLights[k].params.y;
        let maxDist = sLights[k].params.z;
        let decay = sLights[k].params.w;
        let theta = dot(L, -spotDir);
        let epsilon = max(cosInner - cosOuter, 0.0001);
        let spotIntensity = clamp((theta - cosOuter) / epsilon, 0.0, 1.0);
        let dotNL_spot = max(dot(N, L), 0.0);
        // Same range window as the GLSL glass loop: a range-limited spot contributes nothing beyond
        // maxDist. pow(0, 0) == 1 would otherwise keep a decayless spot at full strength out of its
        // range (G02/I2) -- gate it out explicitly.
        var distanceAttenuation = 1.0 / (dist * dist + 0.0001);
        if (maxDist > 0.0) {
            distanceAttenuation = pow(clamp(1.0 - dist / maxDist, 0.0, 1.0), decay);
            if (dist >= maxDist) {
                distanceAttenuation = 0.0;
            }
        }
        var spotShadow: f32 = 1.0;
        if (k < 4u && global.spotShadowInfo[k].z > 0.5) {
            let spotShadowPos = global.spotShadowMatrices[k] * vec4f(i.wp + N * global.spotShadowInfo[k].y * (1.0 - dotNL_spot), 1.0);
            spotShadow = getShadowPCSS(u_spotShadowMap, shadowSampler, spotShadowPos, k, global.spotShadowInfo[k].x);
        }
        let radiance = sLights[k].col.xyz * distanceAttenuation * spotIntensity * spotShadow;

        let dotNL = max(dot(N, L), 0.0);
        let dotNH = max(dot(N, H), 0.0);
        let dotVH = max(dot(V, H), 0.0);

        let D = D_GGX(dotNH, roughness);
        let G = G_SchlickGGX(dotNL, dotNV, roughness);
        let F = F_Schlick(dotVH, F0);

        let kS = F;
        let kD = (vec3f(1.0) - kS) * (1.0 - metallic);
        let specular = (D * G * F) / (4.0 * dotNV * dotNL + 0.0001);
        Lo += (kD * diffuseColor / 3.14159265359 + specular) * radiance * dotNL;
    }