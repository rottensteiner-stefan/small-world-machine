import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { WgslReflect } from "wgsl_reflect/wgsl_reflect.module.js";
import { preprocessConditionals } from "../../engine/src/renderers/shaders/preprocessConditionals.js";
import { ShaderFlag } from "../../engine/src/enums/ShaderFlag.js";
import { ImpastoStrokeMaterial } from "../src/materials/ImpastoStrokeMaterial.js";
import { MetalReliefMaterial } from "../src/materials/MetalReliefMaterial.js";
import { MetalReliefScreenMaterial } from "../src/materials/MetalReliefScreenMaterial.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const ENGINE_WGSL = resolve(HERE, "../../engine/src/renderers/shaders/source/web_gpu");

const MATERIALS = [
  { name: "MetalRelief", dir: "materials/shaders" },
  { name: "MetalReliefScreen", dir: "materials/shaders" },
  { name: "ImpastoStroke", dir: "materials/shaders" },
] as const;

type Dialect = "glsl" | "glsl100" | "wgsl";
const DIALECTS: readonly Dialect[] = ["glsl", "glsl100", "wgsl"];

function read(dir: string, name: string, dialect: Dialect): string {
  return readFileSync(resolve(SRC, dir, `${name}.frag.${dialect}`), "utf8");
}

/** `matParam2.x` style accesses, with the dialect prefix (`obj.` / `u_`) stripped. */
function laneAccesses(source: string): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(/(?:obj\.|u_)(matParam\d+\.[xyzw])/g)) found.add(m[1]!);
  return [...found].sort();
}

describe("artistic shader dialect parity (real source files)", () => {
  for (const { name, dir } of MATERIALS) {
    describe(name, () => {
      it("reads the same lane components in WGSL, GLSL300 and GLSL100", () => {
        const [a, b, c] = DIALECTS.map((d) => laneAccesses(read(dir, name, d)));
        expect(a!.length).toBeGreaterThan(0);
        expect(b).toEqual(a);
        expect(c).toEqual(a);
      });

      it("never reads generic slots (ADR 0039)", () => {
        for (const d of DIALECTS) {
          expect(read(dir, name, d)).not.toMatch(/styleA|styleB|extraParams|liquidParams/);
        }
      });

      it("applies fog in every dialect (WebGL tiers must not lose fog)", () => {
        expect(read(dir, name, "glsl")).toContain("[FOG_DEFS]");
        expect(read(dir, name, "glsl")).toContain("[FOG_CALC]");
        expect(read(dir, name, "glsl100")).toContain("[FOG_DEFS]");
        expect(read(dir, name, "glsl100")).toContain("[FOG_CALC]");
        expect(read(dir, name, "wgsl")).toContain("[WGSL_FOG_CALC]");
      });

      it("uses a sine-free hash identical across dialects", () => {
        for (const d of DIALECTS) {
          const src = read(dir, name, d);
          if (!/_hash\(/.test(src)) continue;
          expect(src).toContain("0.1031");
          expect(src).toContain("0.0973");
          expect(src).not.toContain("43758");
        }
      });
    });
  }

  for (const name of ["MetalRelief", "ImpastoStroke"] as const) {
    it(`${name} derives the view vector from the camera position, not the origin`, () => {
      for (const d of DIALECTS) {
        const src = read("materials/shaders", name, d);
        expect(src).not.toMatch(/normalize\(-\s*(?:v_worldPos|i\.wp)\)/);
      }
      expect(read("materials/shaders", name, "wgsl")).toContain("global.viewPos");
      expect(read("materials/shaders", name, "glsl")).toContain("u_viewPos - v_worldPos");
      expect(read("materials/shaders", name, "glsl100")).toContain("u_viewPos - v_worldPos");
    });
  }

  it("MetalRelief curvature uses the same metric on WebGL1 and WebGL2 (WebGL1 extension-less fallback is 0)", () => {
    const g300 = read("materials/shaders", "MetalRelief", "glsl");
    const g100 = read("materials/shaders", "MetalRelief", "glsl100");
    const metric = "length(abs(dFdx(perturbedN)) + abs(dFdy(perturbedN))) * 6.0";
    expect(g300).toContain(metric);
    expect(g100).toContain(metric);
    expect(g100).toMatch(/#else\s+float curvature = 0\.0;/);
  });

  it("post WGSL fetches through the V-flipping helper only", () => {
    const wgsl = readFileSync(resolve(SRC, "post/shaders/MetalReliefPost.frag.wgsl"), "utf8");
    // The only raw textureSample is the one inside sampleUp: WebGPU row 0 is the top row while the
    // shader math (like the GLSL variants) is y-up.
    expect(wgsl.match(/textureSample\(uTexture/g)).toHaveLength(1);
    expect(wgsl).toMatch(/fn sampleUp[\s\S]*?1\.0 - uv\.y/);
  });
});

describe("WGSL assembly parses (same approach as .agents/scripts/lint-wgsl.ts)", () => {
  const chunk = (file: string): string => readFileSync(resolve(ENGINE_WGSL, file), "utf8");
  const chunks = new Map<string, string>([
    ["WGSL_STRUCTS", chunk("chunks/structs.wgsl")],
    ["WGSL_VS", chunk("base.vert.wgsl")],
    ["WGSL_FOG_CALC", chunk("chunks/fog_calc.wgsl")],
    ["WGSL_TONE_OPERATORS", chunk("../shared/tone_operators.wgsl")],
  ]);
  // Recursive like ShaderRegistry.assemble (structs.wgsl pulls in WGSL_TONE_OPERATORS).
  const assemble = (code: string): string =>
    code.replace(/\[([A-Z_]+)\]/g, (match, key: string) => {
      const sub = chunks.get(key);
      return sub === undefined ? match : assemble(sub);
    });

  const materials = [
    ["MetalReliefMaterial", new MetalReliefMaterial()],
    ["MetalReliefScreenMaterial", new MetalReliefScreenMaterial()],
    ["ImpastoStrokeMaterial", new ImpastoStrokeMaterial()],
  ] as const;

  for (const [label, material] of materials) {
    it(`${label} WGSL has no unresolved chunk and parses`, () => {
      const code = assemble(material.getShaderDefinition().sources.wgsl as string);
      expect(code).not.toMatch(/\[[A-Z_]{4,}\]/);
      // `structs.wgsl` gates the extension-map bindings behind `#ifdef` (ADR 0054 revisit), so the
      // assembled source is only parseable AFTER preprocessing -- the same order .agents/scripts/lint-wgsl.ts
      // follows. Parse the two extremes (all extension maps off / on), both must stay syntactically
      // valid.
      for (const flags of [[], Object.values(ShaderFlag)] as const) {
        expect(() => new WgslReflect(preprocessConditionals(code, flags))).not.toThrow();
      }
    });
  }

  it("MetalReliefPost WGSL parses", () => {
    const code = readFileSync(resolve(SRC, "post/shaders/MetalReliefPost.frag.wgsl"), "utf8");
    expect(() => new WgslReflect(code)).not.toThrow();
  });
});

describe("ASCII post-process dialect parity and WGSL layout", () => {
  const ASCII_PASSES = [
    { name: "AsciiCellLight", uniformStruct: "AsciiCellUniforms", expectedBytes: 48 },
    { name: "AsciiBlur", uniformStruct: "AsciiBlurUniforms", expectedBytes: 32 },
    { name: "AsciiComposite", uniformStruct: "AsciiCompositeUniforms", expectedBytes: 64 },
  ] as const;

  for (const { name, uniformStruct, expectedBytes } of ASCII_PASSES) {
    it(`${name} WGSL parses and matches uniform buffer size (${expectedBytes} bytes)`, () => {
      const wgsl = read("post/shaders", name, "wgsl");
      const reflect = new WgslReflect(wgsl);
      const struct = reflect.structs.find((s) => s.name === uniformStruct);
      expect(struct).toBeDefined();
      expect(struct!.size).toBe(expectedBytes);
    });
  }

  it("samples screen textures through sampleUp and keeps atlas sampling top-down in WGSL", () => {
    const cellWgsl = read("post/shaders", "AsciiCellLight", "wgsl");
    const blurWgsl = read("post/shaders", "AsciiBlur", "wgsl");
    const compWgsl = read("post/shaders", "AsciiComposite", "wgsl");

    expect(cellWgsl).not.toMatch(/textureSample\(uInputTex/);
    expect(blurWgsl).not.toMatch(/textureSample\(uSourceTex/);
    expect(compWgsl).not.toMatch(/textureSample\(u(?:Input|NearHalo|FarHalo)Tex/);
    expect(compWgsl).toContain("1.0 - cellLocal.y");
    expect(compWgsl).toMatch(/textureSample\(uAtlasTex/);
  });

  it("matches Rec.709 luminance and halo weights across GLSL300, GLSL100 and WGSL", () => {
    for (const d of DIALECTS) {
      const cell = read("post/shaders", "AsciiCellLight", d);
      const comp = read("post/shaders", "AsciiComposite", d);
      for (const src of [cell, comp]) {
        expect(src).toContain("0.2126");
        expect(src).toContain("0.7152");
        expect(src).toContain("0.0722");
      }
      expect(comp).toContain("0.42");
      expect(comp).toContain("1.07");
      const atanToken = d === "wgsl" ? "atan2(" : "atan(";
      const edgeToken = d === "wgsl" ? "edgeThreshold" : "u_edgeThreshold";
      const totalToken = d === "wgsl" ? "totalGlyphs" : "u_totalGlyphs";
      for (const src of [cell, comp]) {
        expect(src).toContain(atanToken);
        expect(src).toContain(edgeToken);
        expect(src).toContain(totalToken);
      }
    }
  });
});

describe("Dual-Sigma Halo dialect parity and WGSL layout", () => {
  const HALO_PASSES = [
    {
      name: "DualSigmaDownsample",
      uniformStruct: "DualSigmaDownsampleUniforms",
      expectedBytes: 16,
    },
    { name: "DualSigmaBlur", uniformStruct: "DualSigmaBlurUniforms", expectedBytes: 32 },
    { name: "DualSigmaComposite", uniformStruct: "DualSigmaCompositeUniforms", expectedBytes: 32 },
  ] as const;

  for (const { name, uniformStruct, expectedBytes } of HALO_PASSES) {
    it(`${name} WGSL parses and matches uniform buffer size (${expectedBytes} bytes)`, () => {
      const wgsl = read("post/shaders", name, "wgsl");
      const reflect = new WgslReflect(wgsl);
      const struct = reflect.structs.find((s) => s.name === uniformStruct);
      expect(struct).toBeDefined();
      expect(struct!.size).toBe(expectedBytes);
    });
  }

  it("fetches every texture through sampleUp in WGSL and keeps screen blend identical across dialects", () => {
    expect(read("post/shaders", "DualSigmaDownsample", "wgsl")).not.toMatch(
      /textureSample\(uInputTex/,
    );
    expect(read("post/shaders", "DualSigmaBlur", "wgsl")).not.toMatch(/textureSample\(uSourceTex/);
    expect(read("post/shaders", "DualSigmaComposite", "wgsl")).not.toMatch(
      /textureSample\(u(?:Input|NearHalo|FarHalo)Tex/,
    );

    for (const d of DIALECTS) {
      const comp = read("post/shaders", "DualSigmaComposite", d);
      expect(comp).toMatch(/base\.rgb\s*\+\s*halo\s*-\s*base\.rgb\s*\*\s*halo/);
    }
  });
});
