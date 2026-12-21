import { describe, expect, it, beforeAll } from "vitest";
import { StandardMaterial } from "../../../src/core/materials/surface/StandardMaterial.js";
import {
  ShaderBootstrap,
  ShaderRegistry,
  preprocessConditionals,
} from "../../../src/renderers/shaders/index.js";

let reg: ShaderRegistry;

beforeAll(async () => {
  reg = new ShaderRegistry();
  await ShaderBootstrap.init(reg);
});

/**
 * The `USE_UNLIT` branch (KHR_materials_unlit, `StandardMaterial.unlit`) is guarded in all three
 * dialect fragments. WGSL has no native preprocessor, so the JS `preprocessConditionals` pass IS
 * its compile gate: both flag states must resolve with zero leftover directives, and the unlit
 * variant must not reference lighting-chunk locals (e.g. the transmission block's `F0`) that
 * would not exist in the flat-color branch. The glsl300/glsl100 variants are verified structurally
 * here and compile-tested by the production showcase gate (real GLSL preprocessor).
 */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

describe("USE_UNLIT shader variant", () => {
  const wgslDef = (): string => new StandardMaterial().getShaderDefinition().sources.wgsl!;

  it("resolves every WGSL directive for both USE_UNLIT states (the WGSL compile gate)", () => {
    for (const useUnlit of [false, true]) {
      const out = preprocessConditionals(
        reg.assemble(wgslDef(), "wgsl"),
        useUnlit ? ["USE_UNLIT"] : [],
      );
      expect(out).not.toMatch(/^\s*#(if|elif|ifdef|ifndef|else|endif)\b/gm);
    }
  });

  it("keeps the WGSL unlit variant disjoint from the lighting/transmission code", () => {
    const lit = stripComments(preprocessConditionals(reg.assemble(wgslDef(), "wgsl"), []));
    const unlit = stripComments(
      preprocessConditionals(reg.assemble(wgslDef(), "wgsl"), ["USE_UNLIT"]),
    );
    expect(lit).toContain("var color = ambient + Lo;");
    expect(unlit).toContain("var color = albedo;");
    // The transmission block is moved into the lit `#else`; excluding it under USE_UNLIT removes
    // its dependency on the chunk-local `F0` that would otherwise break the flat-color branch.
    expect(unlit).not.toContain("refrDir");
    expect(unlit).not.toContain("var color = ambient + Lo;");
  });

  it("guards the glsl300 fragment with a well-formed USE_UNLIT flat-color branch", () => {
    const src = stripComments(new StandardMaterial().getShaderDefinition().sources.glsl300!.fs);
    const ifIdx = src.indexOf("#ifdef USE_UNLIT");
    const elseIdx = src.indexOf("#else\n    [LIGHT_CALC_PBR]", ifIdx);
    const endIdx = src.indexOf("#endif", elseIdx);
    expect(ifIdx).toBeGreaterThan(-1);
    expect(elseIdx).toBeGreaterThan(ifIdx);
    expect(endIdx).toBeGreaterThan(elseIdx);
    const unlitBranch = src.slice(ifIdx, elseIdx);
    expect(unlitBranch).toContain("vec3 color = albedo * u_exposure;");
    expect(unlitBranch).toContain("color = forwardToneMap(color);");
    expect(unlitBranch).toContain("linearToSRGB(color)");
    // A02: the planar-reflection blend moved OUT of this material into the LIGHT_CALC_PBR chunk
    // (whose USE_REFLECTION_MAP block references chunk-local V/F0). The chunk sits inside the lit
    // `#else` branch, so the flat-color variant can no longer reach the blend -- assert both sides:
    // no inline blend in the material source, and the chunk still carries its own behind a
    // USE_REFLECTION_MAP gate that only reflection-enabled variants define. The u_useReflectionMap
    // uniform declaration stays in the material (the chunk's blend reads it on this tier).
    expect(src).not.toContain("if (u_useReflectionMap > 0.5)");
    expect(src).toContain("uniform float u_useReflectionMap;");
    const chunk = reg.getChunk("LIGHT_CALC_PBR", "glsl300");
    expect(chunk).toBeDefined();
    const chunkCode = stripComments(chunk!);
    expect(chunkCode).toContain("#ifdef USE_REFLECTION_MAP");
    expect(chunkCode).toContain("if (u_useReflectionMap > 0.5)");
  });

  it("guards the glsl100 fragment with a well-formed USE_UNLIT flat-color branch", () => {
    const src = stripComments(new StandardMaterial().getShaderDefinition().sources.glsl100!.fs);
    const ifIdx = src.indexOf("#ifdef USE_UNLIT");
    const elseIdx = src.indexOf("#else\n    [LIGHT_CALC_PBR]", ifIdx);
    const endIdx = src.indexOf("#endif", elseIdx);
    expect(ifIdx).toBeGreaterThan(-1);
    expect(elseIdx).toBeGreaterThan(ifIdx);
    expect(endIdx).toBeGreaterThan(elseIdx);
    // WebGL1 has no post-processing pass: the unlit branch applies the forward-path contract
    // (exposure + forwardToneMap + sRGB encode) exactly like the lit chunk.
    const unlitBranch = src.slice(ifIdx, elseIdx);
    expect(unlitBranch).toContain("color *= u_exposure;");
    expect(unlitBranch).toContain("color = forwardToneMap(color);");
    expect(unlitBranch).toContain("color = linearToSRGB(color);");
    expect(unlitBranch).toContain("gl_FragColor = vec4(color, u_color.a * texColor.a);");
  });
});
