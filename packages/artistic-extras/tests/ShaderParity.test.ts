import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { WgslReflect } from "wgsl_reflect/wgsl_reflect.module.js";
import { ShaderFlag, ShaderRegistry, preprocessConditionals } from "@small-world-machine/engine";
import { ImpastoStrokeMaterial } from "../src/materials/ImpastoStrokeMaterial.js";
import { MetalReliefMaterial } from "../src/materials/MetalReliefMaterial.js";
import { MetalReliefScreenMaterial } from "../src/materials/MetalReliefScreenMaterial.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");

const MATERIALS = [
  { name: "MetalRelief", dir: "materials/shaders" },
  { name: "MetalReliefScreen", dir: "materials/shaders" },
  { name: "ImpastoStroke", dir: "materials/shaders" },
] as const;

const HASHED_SHADERS = [
  { name: "MetalRelief", dir: "materials/shaders" },
  { name: "MetalReliefScreen", dir: "materials/shaders" },
  { name: "MetalReliefPost", dir: "post/shaders" },
] as const;

type Dialect = "glsl" | "glsl100" | "wgsl";
const DIALECTS: readonly Dialect[] = ["glsl", "glsl100", "wgsl"];

type UniformMemberLayout = readonly [name: string, offset: number, size: number];

const SWIZZLE_TO_XYZW: Readonly<Record<string, string>> = {
  r: "x",
  g: "y",
  b: "z",
  a: "w",
  x: "x",
  y: "y",
  z: "z",
  w: "w",
};

const FLAG_VARIANTS: ReadonlyArray<readonly [label: string, flags: readonly string[]]> = [
  ["flags off", []],
  ["flags on", Object.values(ShaderFlag)],
  [
    "flags on, spectral iridescence",
    Object.values(ShaderFlag).filter((flag) => flag !== ShaderFlag.IRIDESCENCE_CHEAP),
  ],
];

function read(dir: string, name: string, dialect: Dialect): string {
  return readFileSync(resolve(SRC, dir, `${name}.frag.${dialect}`), "utf8");
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

/**
 * Expands `matParam2.xyz` / `u_matParam2.rgb` accesses into individual normalized components
 * (`matParam2.x`, `matParam2.y`, `matParam2.z`) with dialect prefixes stripped.
 */
function laneAccesses(source: string): string[] {
  const code = stripComments(source);
  const found = new Set<string>();
  for (const m of code.matchAll(/(?:obj\.|u_)(matParam\d+)\.([xyzwrgba]{1,4})\b/g)) {
    const lane = m[1];
    const swizzle = m[2];
    if (!lane || !swizzle) continue;
    for (const ch of swizzle) {
      found.add(`${lane}.${SWIZZLE_TO_XYZW[ch] ?? ch}`);
    }
  }
  return [...found].sort();
}

/** Sorted non-sampler `u_*` uniform names declared in GLSL. */
function glslDataUniforms(source: string): string[] {
  const code = stripComments(source);
  const found = new Set<string>();
  for (const m of code.matchAll(/^\s*uniform\s+(?!sampler\w*\b)\w+\s+u_(\w+)\s*;/gm)) {
    if (m[1]) found.add(m[1]);
  }
  return [...found].sort();
}

/** Detects duplicate module-scope `@group`/`@binding` declarations on `var` bindings. */
function declaredSlotDuplicates(wgsl: string): string[] {
  const code = stripComments(wgsl);
  const seen = new Map<string, number>();
  const slotRe =
    /(?:@group\(\s*(\d+)\s*\)\s*@binding\(\s*(\d+)\s*\)|@binding\(\s*(\d+)\s*\)\s*@group\(\s*(\d+)\s*\))\s*var\b/g;
  for (const m of code.matchAll(slotRe)) {
    const group = m[1] ?? m[4];
    const binding = m[2] ?? m[3];
    const slot = `${group}:${binding}`;
    seen.set(slot, (seen.get(slot) ?? 0) + 1);
  }
  const duplicates: string[] = [];
  for (const [slot, count] of seen) {
    if (count > 1) duplicates.push(`@group @binding slot ${slot} declared ${count} times`);
  }
  return duplicates;
}

function expectWgslUniformLayout(
  wgsl: string,
  structName: string,
  expectedBytes: number,
  expectedMembers: readonly UniformMemberLayout[],
): WgslReflect {
  const reflect = new WgslReflect(wgsl);
  expect(declaredSlotDuplicates(wgsl)).toEqual([]);
  const struct = reflect.structs.find((s) => s.name === structName);
  expect(struct).toBeDefined();
  if (!struct) return reflect;
  expect(struct.size).toBe(expectedBytes);
  expect(struct.members.map((m) => [m.name, m.offset, m.size])).toEqual(expectedMembers);
  return reflect;
}

function expectPostUniformParity(passName: string, wgsl: string, structName: string): void {
  const reflect = new WgslReflect(wgsl);
  const struct = reflect.structs.find((s) => s.name === structName);
  expect(struct).toBeDefined();
  if (!struct) return;
  const wgslFields = struct.members
    .map((m) => m.name)
    .filter((name) => !name.startsWith("_pad"))
    .sort();
  expect(wgslFields.length).toBeGreaterThan(0);
  expect(glslDataUniforms(read("post/shaders", passName, "glsl"))).toEqual(wgslFields);
  expect(glslDataUniforms(read("post/shaders", passName, "glsl100"))).toEqual(wgslFields);
}

function expectSampleUpContract(
  wgsl: string,
  opts: {
    screenTextures: readonly string[];
    allowedDirectTextures?: readonly string[];
    parameterized?: boolean;
  },
): void {
  const code = stripComments(wgsl);
  const fnMatch = /fn\s+sampleUp\s*\([^)]*\)\s*->\s*vec4f\s*\{([\s\S]*?)\}/.exec(code);
  expect(fnMatch).not.toBeNull();
  if (!fnMatch) return;

  const body = fnMatch[1] ?? "";
  const isParameterized = opts.parameterized !== false;
  const expectedTexArg = isParameterized ? "tex" : "uTexture";
  expect(body).toMatch(
    new RegExp(
      `textureSample\\(\\s*${expectedTexArg}\\s*,\\s*uSampler\\s*,\\s*vec2f\\(\\s*uv\\.x\\s*,\\s*1\\.0\\s*-\\s*uv\\.y\\s*\\)\\s*\\)`,
    ),
  );

  const outsideHelper = code.replace(fnMatch[0], "");
  for (const tex of opts.screenTextures) {
    expect(outsideHelper).not.toMatch(
      new RegExp(`\\btexture(?:Sample\\w*|Load)\\s*\\(\\s*${tex}\\b`),
    );
    if (isParameterized) {
      expect(outsideHelper).toMatch(new RegExp(`\\bsampleUp\\s*\\(\\s*${tex}\\b`));
    } else {
      expect(outsideHelper).toMatch(/\bsampleUp\s*\(/);
    }
  }

  for (const tex of opts.allowedDirectTextures ?? []) {
    expect(outsideHelper).toMatch(new RegExp(`\\btextureSample\\s*\\(\\s*${tex}\\b`));
    expect(outsideHelper).not.toMatch(new RegExp(`\\bsampleUp\\s*\\(\\s*${tex}\\b`));
  }
}

describe("artistic material shader dialect parity (real source files)", () => {
  for (const { name, dir } of MATERIALS) {
    describe(name, () => {
      it("reads the same lane components in WGSL, GLSL300 and GLSL100", () => {
        const glslLanes = laneAccesses(read(dir, name, "glsl"));
        const glsl100Lanes = laneAccesses(read(dir, name, "glsl100"));
        const wgslLanes = laneAccesses(read(dir, name, "wgsl"));
        expect(glslLanes.length).toBeGreaterThan(0);
        expect(glsl100Lanes).toEqual(glslLanes);
        expect(wgslLanes).toEqual(glslLanes);
      });

      it("never reads generic slots (ADR 0039)", () => {
        for (const d of DIALECTS) {
          expect(stripComments(read(dir, name, d))).not.toMatch(
            /styleA|styleB|extraParams|liquidParams/,
          );
        }
      });

      it("applies fog in every dialect (WebGL tiers must not lose fog)", () => {
        expect(read(dir, name, "glsl")).toContain("[FOG_DEFS]");
        expect(read(dir, name, "glsl")).toContain("[FOG_CALC]");
        expect(read(dir, name, "glsl100")).toContain("[FOG_DEFS]");
        expect(read(dir, name, "glsl100")).toContain("[FOG_CALC]");
        expect(read(dir, name, "wgsl")).toContain("[WGSL_FOG_CALC]");
      });
    });
  }

  it("expands multi-component swizzles for vector lane accesses", () => {
    expect(laneAccesses(read("materials/shaders", "ImpastoStroke", "wgsl"))).toEqual(
      expect.arrayContaining(["matParam2.x", "matParam2.y", "matParam2.z"]),
    );
    expect(laneAccesses(read("materials/shaders", "MetalRelief", "wgsl"))).toEqual(
      expect.arrayContaining(["matParam3.x", "matParam3.y", "matParam3.z"]),
    );
  });

  for (const { name, dir } of HASHED_SHADERS) {
    it(`${name} uses a sine-free hash identical across dialects`, () => {
      for (const d of DIALECTS) {
        const code = stripComments(read(dir, name, d));
        expect(code).toMatch(/\b(?:mr|mrs)_hash2?\s*\(/);
        expect(code).toMatch(/\b0\.1031\b/);
        expect(code).toMatch(/\b0\.0973\b/);
        expect(code).not.toMatch(/\b43758\b/);
        expect(code).not.toMatch(/\bsin\s*\(\s*dot\s*\(/);
      }
    });
  }

  // MetalReliefScreen intentionally uses a fixed screen-space view vector V = (0, 0, 1).
  for (const name of ["MetalRelief", "ImpastoStroke"] as const) {
    it(`${name} derives the view vector from the camera position, not the origin`, () => {
      for (const d of DIALECTS) {
        const code = stripComments(read("materials/shaders", name, d));
        expect(code).not.toMatch(/normalize\(\s*-\s*(?:v_worldPos|i\.wp)\s*\)/);
      }
      expect(stripComments(read("materials/shaders", name, "wgsl"))).toMatch(/\bglobal\.viewPos\b/);
      expect(stripComments(read("materials/shaders", name, "glsl"))).toMatch(
        /\bu_viewPos\s*-\s*v_worldPos\b/,
      );
      expect(stripComments(read("materials/shaders", name, "glsl100"))).toMatch(
        /\bu_viewPos\s*-\s*v_worldPos\b/,
      );
    });
  }

  it("MetalRelief curvature uses the same metric across WGSL, GLSL300 and GLSL100 (WebGL1 fallback is 0)", () => {
    const g300 = stripComments(read("materials/shaders", "MetalRelief", "glsl"));
    const g100 = stripComments(read("materials/shaders", "MetalRelief", "glsl100"));
    const wgsl = stripComments(read("materials/shaders", "MetalRelief", "wgsl"));
    const glMetric =
      /length\(\s*abs\(\s*dFdx\(\s*perturbedN\s*\)\s*\)\s*\+\s*abs\(\s*dFdy\(\s*perturbedN\s*\)\s*\)\s*\)\s*\*\s*6\.0\b/;
    const wgslMetric =
      /length\(\s*abs\(\s*dpdx\(\s*perturbedN\s*\)\s*\)\s*\+\s*abs\(\s*dpdy\(\s*perturbedN\s*\)\s*\)\s*\)\s*\*\s*6\.0\b/;
    expect(g300).toMatch(glMetric);
    expect(g100).toMatch(glMetric);
    expect(g100).toMatch(/#else[\s\S]*?\bfloat\s+curvature\s*=\s*0\.0\s*;/);
    expect(wgsl).toMatch(wgslMetric);
  });
});

describe("WGSL assembly via real ShaderRegistry", () => {
  const registry = new ShaderRegistry();
  const materials = [
    ["MetalReliefMaterial", new MetalReliefMaterial()],
    ["MetalReliefScreenMaterial", new MetalReliefScreenMaterial()],
    ["ImpastoStrokeMaterial", new ImpastoStrokeMaterial()],
  ] as const;

  for (const [label, material] of materials) {
    it(`${label} WGSL has no unresolved chunk, no duplicate slots, and parses across flag variants`, () => {
      const rawWgsl = material.getShaderDefinition().sources.wgsl;
      expect(typeof rawWgsl).toBe("string");
      if (typeof rawWgsl !== "string") return;

      const assembled = registry.assemble(rawWgsl, "wgsl");
      expect(assembled).not.toMatch(/\[[A-Z][A-Z0-9_]+\]/);

      for (const [, flags] of FLAG_VARIANTS) {
        const preprocessed = preprocessConditionals(assembled, flags);
        expect(() => new WgslReflect(preprocessed)).not.toThrow();
        expect(declaredSlotDuplicates(preprocessed)).toEqual([]);
      }
    });
  }
});

describe("MetalReliefPost dialect parity and WGSL layout", () => {
  const wgsl = read("post/shaders", "MetalReliefPost", "wgsl");

  it("matches uniform struct layout (64 bytes) and cross-dialect uniform names", () => {
    expectWgslUniformLayout(wgsl, "MetalReliefUniforms", 64, [
      ["resolution", 0, 8],
      ["time", 8, 4],
      ["reliefStrength", 12, 4],
      ["paletteKnifeStrength", 16, 4],
      ["paletteKnifeScale", 20, 4],
      ["scratchIntensity", 24, 4],
      ["scratchScale", 28, 4],
      ["targetHue", 32, 4],
      ["hueTolerance", 36, 4],
      ["desaturation", 40, 4],
      ["rustStrength", 44, 4],
      ["edgeGlintStrength", 48, 4],
      ["wetRainStreaks", 52, 4],
      ["wireMeshStrength", 56, 4],
      ["wireMeshScale", 60, 4],
    ]);
    expectPostUniformParity("MetalReliefPost", wgsl, "MetalReliefUniforms");
  });

  it("fetches through the V-flipping helper only", () => {
    expectSampleUpContract(wgsl, { screenTextures: ["uTexture"], parameterized: false });
  });
});

describe("ASCII post-process dialect parity and WGSL layout", () => {
  const ASCII_PASSES = [
    {
      name: "AsciiCellLight",
      uniformStruct: "AsciiCellUniforms",
      expectedBytes: 48,
      members: [
        ["gridSize", 0, 8],
        ["glyphCount", 8, 4],
        ["contrast", 12, 4],
        ["monoColor", 16, 12],
        ["monoMix", 28, 4],
        ["edgeThreshold", 32, 4],
        ["totalGlyphs", 36, 4],
        ["_pad0", 40, 4],
        ["_pad1", 44, 4],
      ] as const,
    },
    {
      name: "AsciiBlur",
      uniformStruct: "AsciiBlurUniforms",
      expectedBytes: 32,
      members: [
        ["texelSize", 0, 8],
        ["direction", 8, 8],
        ["sigma", 16, 4],
        ["squareInput", 20, 4],
        ["_pad0", 24, 4],
        ["_pad1", 28, 4],
      ] as const,
    },
    {
      name: "AsciiComposite",
      uniformStruct: "AsciiCompositeUniforms",
      expectedBytes: 64,
      members: [
        ["gridSize", 0, 8],
        ["atlasTileSize", 8, 8],
        ["glyphCount", 16, 4],
        ["contrast", 20, 4],
        ["backgroundOpacity", 24, 4],
        ["haloIntensity", 28, 4],
        ["monoColor", 32, 12],
        ["monoMix", 44, 4],
        ["edgeThreshold", 48, 4],
        ["totalGlyphs", 52, 4],
        ["_pad0", 56, 4],
        ["_pad1", 60, 4],
      ] as const,
    },
  ] as const;

  for (const { name, uniformStruct, expectedBytes, members } of ASCII_PASSES) {
    it(`${name} matches WGSL uniform layout (${expectedBytes} bytes) and cross-dialect uniform names`, () => {
      const wgsl = read("post/shaders", name, "wgsl");
      expectWgslUniformLayout(wgsl, uniformStruct, expectedBytes, members);
      expectPostUniformParity(name, wgsl, uniformStruct);
    });
  }

  it("samples screen textures through sampleUp and keeps atlas sampling top-down in WGSL", () => {
    expectSampleUpContract(read("post/shaders", "AsciiCellLight", "wgsl"), {
      screenTextures: ["uInputTex"],
      allowedDirectTextures: ["uAtlasTex"],
    });
    expectSampleUpContract(read("post/shaders", "AsciiBlur", "wgsl"), {
      screenTextures: ["uSourceTex"],
    });
    expectSampleUpContract(read("post/shaders", "AsciiComposite", "wgsl"), {
      screenTextures: ["uInputTex", "uNearHaloTex", "uFarHaloTex"],
      allowedDirectTextures: ["uAtlasTex"],
    });

    for (const d of DIALECTS) {
      expect(stripComments(read("post/shaders", "AsciiComposite", d))).toMatch(
        /\b1\.0\s*-\s*cellLocal\.y\b/,
      );
    }
  });

  it("matches Rec.709 luminance, Sobel octants, Gaussian blur, and halo weights across dialects", () => {
    for (const d of DIALECTS) {
      const cell = stripComments(read("post/shaders", "AsciiCellLight", d));
      const comp = stripComments(read("post/shaders", "AsciiComposite", d));
      const blur = stripComments(read("post/shaders", "AsciiBlur", d));
      const atanToken = d === "wgsl" ? /\batan2\(/ : /\batan\(/;

      for (const src of [cell, comp]) {
        expect(src).toMatch(/\b0\.2126\b/);
        expect(src).toMatch(/\b0\.7152\b/);
        expect(src).toMatch(/\b0\.0722\b/);
        expect(src).toMatch(/\b0\.39269908\b/);
        expect(src).toMatch(/\b1\.17809725\b/);
        expect(src).toMatch(/\b1\.96349541\b/);
        expect(src).toMatch(/\b2\.74889357\b/);
        expect(src).toMatch(/\b0\.0625\b/);
        expect(src).toMatch(atanToken);
      }

      expect(comp).toMatch(/\b0\.42\s*\*/);
      expect(comp).toMatch(/\b1\.07\s*\*/);
      expect(comp).toMatch(/\bpaper\s*\+\s*halo\s*-\s*paper\s*\*\s*halo\b/);

      expect(blur).toMatch(/-13\b/);
      expect(blur).toMatch(/<=\s*13\b/);
      expect(blur).toMatch(/\b4\.3333333\b/);
      expect(blur).toMatch(/\bmix\(\s*c\s*,\s*c\s*\*\s*c\s*,/);
    }
  });
});

describe("Dual-Sigma Halo dialect parity and WGSL layout", () => {
  const HALO_PASSES = [
    {
      name: "DualSigmaDownsample",
      uniformStruct: "DualSigmaDownsampleUniforms",
      expectedBytes: 16,
      members: [
        ["cellSpan", 0, 8],
        ["_pad0", 8, 4],
        ["_pad1", 12, 4],
      ] as const,
    },
    {
      name: "DualSigmaBlur",
      uniformStruct: "DualSigmaBlurUniforms",
      expectedBytes: 32,
      members: [
        ["texelSize", 0, 8],
        ["direction", 8, 8],
        ["sigma", 16, 4],
        ["power", 20, 4],
        ["_pad0", 24, 4],
        ["_pad1", 28, 4],
      ] as const,
    },
    {
      name: "DualSigmaComposite",
      uniformStruct: "DualSigmaCompositeUniforms",
      expectedBytes: 32,
      members: [
        ["tint", 0, 12],
        ["intensity", 12, 4],
        ["nearWeight", 16, 4],
        ["farWeight", 20, 4],
        ["_pad0", 24, 4],
        ["_pad1", 28, 4],
      ] as const,
    },
  ] as const;

  for (const { name, uniformStruct, expectedBytes, members } of HALO_PASSES) {
    it(`${name} matches WGSL uniform layout (${expectedBytes} bytes) and cross-dialect uniform names`, () => {
      const wgsl = read("post/shaders", name, "wgsl");
      expectWgslUniformLayout(wgsl, uniformStruct, expectedBytes, members);
      expectPostUniformParity(name, wgsl, uniformStruct);
    });
  }

  it("fetches every screen texture through sampleUp in WGSL", () => {
    expectSampleUpContract(read("post/shaders", "DualSigmaDownsample", "wgsl"), {
      screenTextures: ["uInputTex"],
    });
    expectSampleUpContract(read("post/shaders", "DualSigmaBlur", "wgsl"), {
      screenTextures: ["uSourceTex"],
    });
    expectSampleUpContract(read("post/shaders", "DualSigmaComposite", "wgsl"), {
      screenTextures: ["uInputTex", "uNearHaloTex", "uFarHaloTex"],
    });
  });

  it("matches downsample filter, blur kernel, and screen blend across dialects", () => {
    for (const d of DIALECTS) {
      const down = stripComments(read("post/shaders", "DualSigmaDownsample", d));
      const blur = stripComments(read("post/shaders", "DualSigmaBlur", d));
      const comp = stripComments(read("post/shaders", "DualSigmaComposite", d));

      expect(down.match(/\*\s*0\.25\b/g)?.length).toBeGreaterThanOrEqual(2);
      for (const tap of ["c0", "c1", "c2", "c3"]) {
        expect(down).toMatch(new RegExp(`\\b${tap}\\b`));
      }

      expect(blur).toMatch(/-13\b/);
      expect(blur).toMatch(/<=\s*13\b/);
      expect(blur).toMatch(/\b4\.3333333\b/);
      expect(blur).toMatch(/\bc\s*\*\s*c\b/);
      expect(blur).toMatch(/\bpow\(/);

      expect(comp).toMatch(/\bbase\.rgb\s*\+\s*halo\s*-\s*base\.rgb\s*\*\s*halo\b/);
    }
  });
});
