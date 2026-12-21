import type {
  StylizedWaterMaterialOptions,
  ShaderDefinition,
  RenderManifest,
} from "@small-world-machine/engine";
import {
  Color,
  StylizedWaterMaterial,
  composeStylizedWaterSources,
} from "@small-world-machine/engine";
import { THIN_FILM_GLSL_DECL, THIN_FILM_WGSL_DECL } from "../../shading/thinFilm/thinFilm.js";

export interface OilSlickMaterialOptions extends StylizedWaterMaterialOptions {
  /** Strength of the iridescent sheen patches on the oil film, 0 = pure black oil (default 0.85, clamped to 0..1). */
  iridescenceStrength?: number;
}

/**
 * OilSlickMaterial implements a dark, viscous crude oil / petroleum surface on top of
 * StylizedWaterMaterial via compile-time extension hooks (ADR 0025). A smooth, domain-warped
 * flow noise drives the sparsely placed sheen patches through the canonical muted thin-film
 * interference model (`../../shading/thinFilm/thinFilm.ts`, KHR_materials_iridescence style, two-beam
 * approximation, desaturated via `strength` — see the style contract in that module). Only the
 * desaturated chroma of the physical tint leaks through, so the film stays dark and tar-like
 * instead of showing a bright saturated rainbow (Graphic-Noir style limit v2). The sheen is
 * strongest at grazing angles and around the sun reflection, so it behaves like a glossy film
 * instead of a decal. Hook-based sheen is suppressed inside shoreline foam.
 *
 * Uniform lane reuse (the style struct is full): `iridescenceStrength` travels in `u_styleA.w`
 * (lineWidth), ripple lines (lineDensity) and glitter are forced off. `specularStrength` is
 * clamped to 0.5 so the toon sun highlight cannot dominate a dark film.
 */
export class OilSlickMaterial extends StylizedWaterMaterial {
  public static readonly TYPE = "OilSlickMaterial";

  private _iridescenceStrength = 0.85;

  constructor(options: OilSlickMaterialOptions = {}) {
    const {
      shallowWaterColor = new Color(0.032, 0.02, 0.01),
      deepWaterColor = new Color(0.002, 0.002, 0.003),
      edgeColor = new Color(0.07, 0.042, 0.016),
      foamColor = new Color(0.04, 0.03, 0.018),
      foamCutoff = 0.9,
      causticStrength = 0.0,
      specularStrength = 0.45,
      rampSoftness = 0.2,
      washAmount = 0.4,
      foamSoftness = 0.05,
      skyTint = 0.06,
      waterAbsorption = [14.0, 18.0, 24.0],
      refractionStrength = 0.01,
      speed = 0.11,
      wave1 = [0.6, 0.3, 0.042, 3.2],
      wave2 = [0.2, 0.7, 0.03, 2.4],
      wave3 = [-0.3, 0.4, 0.02, 1.6],
      reflectionStrength = 0.16,
      reflectionDistortion = 0.09,
      reflectionRoughness = 0.14,
      styleId = 3.0,
      iridescenceStrength = 0.85,
      ...rest
    } = options;

    super(
      {
        shallowWaterColor,
        deepWaterColor,
        edgeColor,
        foamColor,
        foamCutoff,
        causticStrength,
        specularStrength: Number.isFinite(specularStrength)
          ? Math.min(Math.max(specularStrength, 0), 0.5)
          : 0.45,
        rampSoftness,
        washAmount,
        foamSoftness,
        skyTint,
        waterAbsorption,
        refractionStrength,
        speed,
        wave1,
        wave2,
        wave3,
        reflectionStrength,
        reflectionDistortion,
        reflectionRoughness,
        styleId,
        ...rest,
        style: "custom",
        lineDensity: 0.0, // lane reuse: ripple lines off
        lineWidth: 0.0,
        glitterStrength: 0.0, // lane reuse: glitter off
      },
      OilSlickMaterial.TYPE,
    );

    this.iridescenceStrength = iridescenceStrength;
  }

  public get iridescenceStrength(): number {
    return this._iridescenceStrength;
  }

  public set iridescenceStrength(value: number) {
    if (!Number.isFinite(value)) return;
    this._iridescenceStrength = Math.min(1, Math.max(0, value));
  }

  public override getRenderManifest(): RenderManifest {
    const manifest = super.getRenderManifest();
    this._styleAArray[3] = this._iridescenceStrength;
    return manifest;
  }

  protected override _getLiquidWaveShaderSources(): ShaderDefinition["sources"] {
    const glslDecl = `
    ${THIN_FILM_GLSL_DECL}
    // Explicit hash matching liquid_worley_noise.glsl so GL2 and WebGPU sample the identical sheen phase
    // (liquid_worley_noise.wgsl uses a polynomial waterHash that shifts thin-film colors/patches).
    float oilHash(vec2 p) {
        return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453123);
    }
    float oilValueNoise(vec2 p) {
        vec2 c = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(oilHash(c), oilHash(c + vec2(1.0, 0.0)), f.x),
                   mix(oilHash(c + vec2(0.0, 1.0)), oilHash(c + vec2(1.0, 1.0)), f.x), f.y);
    }
    // Smooth domain-warped flow noise, slow like viscous liquid
    float oilFlowNoise(vec2 p, float t) {
        vec2 warp = vec2(oilValueNoise(p * 0.8 + vec2(t * 0.05, 3.1)), oilValueNoise(p * 0.8 + vec2(7.7, -t * 0.04)));
        vec2 q = p + (warp - 0.5) * 1.6;
        return oilValueNoise(q * 1.1 + t * 0.03) * 0.65 + oilValueNoise(q * 2.3 - t * 0.04) * 0.35;
    }
    `;

    const glslSurface = `
    // Dark crude oil film: viscous gradient-perturbed normal, greasy variable-roughness specular,
    // and swirling muted physical thin-film sheen ribbons over pitch-black obsidian tar.
    vec3 oilView = normalize(u_viewPos - v_worldPos);
    vec3 oilLight = normalize(u_dirLightDir);
    vec2 oilUv = v_worldPos.xz * 0.65;
    float oilEps = 0.045;
    float oilFlow = oilFlowNoise(oilUv, u_time);
    float oilFlowX = oilFlowNoise(oilUv + vec2(oilEps, 0.0), u_time);
    float oilFlowZ = oilFlowNoise(oilUv + vec2(0.0, oilEps), u_time);
    vec2 oilGrad = vec2(oilFlowX - oilFlow, oilFlowZ - oilFlow) / oilEps;
    vec3 oilN = normalize(v_normal - vec3(oilGrad.x, 0.0, oilGrad.y) * 0.13);

    float oilCos = clamp(dot(oilN, oilView), 0.0, 1.0);
    float oilShadow = sampleDirShadow(v_worldPos, oilN);
    float oilSlickPatch = smoothstep(0.36, 0.72, oilFlow);

    // Greasy specular highlight: tighter glossy slick patches vs broader sticky tar patches.
    vec3 oilHalf = normalize(oilLight + oilView);
    float oilNdH = clamp(dot(oilN, oilHalf), 0.0, 1.0);
    float oilSpecPow = mix(48.0, 180.0, oilSlickPatch);
    float oilGreasySpec = (oilNdH > 0.0 ? pow(oilNdH, oilSpecPow) : 0.0) * mix(0.08, 0.30, oilSlickPatch) * oilShadow;
    float oilSunDot = clamp(dot(reflect(-oilView, oilN), oilLight), 0.0, 1.0);
    float oilSunDot3 = oilSunDot * oilSunDot * oilSunDot;
    float oilSun = oilSunDot3 * oilSunDot3 * oilShadow;

    // Luminance-capped chroma reconstruction keeps obsidian tar black at grazing angles while preserving petrol/violet/bronze sheen.
    float oilThickness = clamp(oilFlow * 0.95 + 0.08, 0.0, 1.0);
    vec3 oilSheen = oilFilmThinFilm(oilCos, oilThickness, u_styleA.w * 0.85);
    float oilSheenLum = dot(oilSheen, vec3(0.299, 0.587, 0.114));
    vec3 oilChroma = oilSheen - vec3(oilSheenLum);
    vec3 oilTint = max(vec3(min(oilSheenLum, 0.048)) + oilChroma * 2.4, vec3(0.0));
    float oilOneMinusCos = 1.0 - oilCos;
    float oilFresnel = oilOneMinusCos > 0.0 ? pow(oilOneMinusCos, 1.5) : 0.0;
    float oilMask = smoothstep(0.30, 0.72, oilFlow) * (0.30 + 0.70 * oilFresnel + 0.40 * oilSun);

    // Dampen inherited planar sky reflection so base reads as pitch-black obsidian crude oil.
    finalColor *= mix(0.10, 0.22, oilSlickPatch);
    finalColor = mix(finalColor, finalColor + oilTint, clamp(oilMask, 0.0, 1.0) * u_styleA.w * (1.0 - finalShoreFoam));
    finalColor += u_dirLightColor * oilGreasySpec * (0.35 + 0.65 * u_styleA.w) * (1.0 - finalShoreFoam);
    finalColor *= mix(0.5, 1.0, oilShadow);
    `;

    const wgslDecl = `
    ${THIN_FILM_WGSL_DECL}
    fn oilHash(p: vec2<f32>) -> f32 {
        return fract(sin(dot(p, vec2<f32>(12.9898, 78.233))) * 43758.5453123);
    }
    fn oilValueNoise(p: vec2<f32>) -> f32 {
        let c = floor(p);
        var f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(oilHash(c), oilHash(c + vec2<f32>(1.0, 0.0)), f.x),
                   mix(oilHash(c + vec2<f32>(0.0, 1.0)), oilHash(c + vec2<f32>(1.0, 1.0)), f.x), f.y);
    }
    fn oilFlowNoise(p: vec2<f32>, t: f32) -> f32 {
        let warp = vec2<f32>(oilValueNoise(p * 0.8 + vec2<f32>(t * 0.05, 3.1)), oilValueNoise(p * 0.8 + vec2<f32>(7.7, -t * 0.04)));
        let q = p + (warp - 0.5) * 1.6;
        return oilValueNoise(q * 1.1 + vec2<f32>(t * 0.03)) * 0.65 + oilValueNoise(q * 2.3 - vec2<f32>(t * 0.04)) * 0.35;
    }
    `;

    const wgslSurface = `
    // Dark crude oil film: viscous gradient-perturbed normal, greasy variable-roughness specular,
    // and swirling muted physical thin-film sheen ribbons over pitch-black obsidian tar.
    let oilView = normalize(global.viewPos.xyz - i.wp);
    let oilLight = normalize(global.dirLightDir.xyz);
    let oilUv = i.wp.xz * 0.65;
    let oilEps = 0.045;
    let oilFlow = oilFlowNoise(oilUv, obj.time);
    let oilFlowX = oilFlowNoise(oilUv + vec2<f32>(oilEps, 0.0), obj.time);
    let oilFlowZ = oilFlowNoise(oilUv + vec2<f32>(0.0, oilEps), obj.time);
    let oilGrad = vec2<f32>(oilFlowX - oilFlow, oilFlowZ - oilFlow) / oilEps;
    let oilN = normalize(i.n - vec3<f32>(oilGrad.x, 0.0, oilGrad.y) * 0.13);

    let oilCos = clamp(dot(oilN, oilView), 0.0, 1.0);
    let oilShadow = sampleDirShadow(i.wp, oilN);
    let oilSlickPatch = smoothstep(0.36, 0.72, oilFlow);

    // Greasy specular highlight: tighter glossy slick patches vs broader sticky tar patches.
    let oilHalf = normalize(oilLight + oilView);
    let oilNdH = clamp(dot(oilN, oilHalf), 0.0, 1.0);
    let oilSpecPow = mix(48.0, 180.0, oilSlickPatch);
    let oilGreasySpec = select(0.0, pow(max(oilNdH, 1e-6), oilSpecPow), oilNdH > 0.0) * mix(0.08, 0.30, oilSlickPatch) * oilShadow;
    let oilSunDot = clamp(dot(reflect(-oilView, oilN), oilLight), 0.0, 1.0);
    let oilSunDot3 = oilSunDot * oilSunDot * oilSunDot;
    let oilSun = oilSunDot3 * oilSunDot3 * oilShadow;

    // Luminance-capped chroma reconstruction keeps obsidian tar black at grazing angles while preserving petrol/violet/bronze sheen.
    let oilThickness = clamp(oilFlow * 0.95 + 0.08, 0.0, 1.0);
    let oilSheen = oilFilmThinFilm(oilCos, oilThickness, obj.styleA.w * 0.85);
    let oilSheenLum = dot(oilSheen, vec3<f32>(0.299, 0.587, 0.114));
    let oilChroma = oilSheen - vec3<f32>(oilSheenLum);
    let oilTint = max(vec3<f32>(min(oilSheenLum, 0.048)) + oilChroma * 2.4, vec3<f32>(0.0));
    let oilOneMinusCos = 1.0 - oilCos;
    let oilFresnel = select(0.0, pow(max(oilOneMinusCos, 1e-6), 1.5), oilOneMinusCos > 0.0);
    let oilMask = smoothstep(0.30, 0.72, oilFlow) * (0.30 + 0.70 * oilFresnel + 0.40 * oilSun);

    // Dampen inherited planar sky reflection so base reads as pitch-black obsidian crude oil.
    finalColor = finalColor * mix(0.10, 0.22, oilSlickPatch);
    finalColor = mix(finalColor, finalColor + oilTint, clamp(oilMask, 0.0, 1.0) * obj.styleA.w * (1.0 - finalShoreFoam));
    finalColor = finalColor + global.dirLightColor.rgb * oilGreasySpec * (0.35 + 0.65 * obj.styleA.w) * (1.0 - finalShoreFoam);
    finalColor = finalColor * mix(0.5, 1.0, oilShadow);
    `;
    const baseSources = composeStylizedWaterSources({
      decl: glslDecl,
      surface: glslSurface,
    });
    const wgslSources = composeStylizedWaterSources({
      decl: wgslDecl,
      surface: wgslSurface,
    });

    const sources: ShaderDefinition["sources"] = {};
    if (baseSources.glsl300) sources.glsl300 = baseSources.glsl300;
    if (baseSources.glsl100) sources.glsl100 = baseSources.glsl100;
    if (wgslSources.wgsl) sources.wgsl = wgslSources.wgsl;
    return sources;
  }
}
