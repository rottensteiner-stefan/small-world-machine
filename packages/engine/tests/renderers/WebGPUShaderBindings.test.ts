import { describe, expect, it, vi } from "vitest";
import { StandardMaterial } from "../../src/core/materials/surface/StandardMaterial.js";
import {
  GPUPipelineCache,
  getOptionalMaterialTextureBindings,
} from "../../src/renderers/WebGPU/managers/GPUPipelineCache.js";
import { ShaderRegistry } from "../../src/renderers/shaders/ShaderRegistry.js";
import * as fs from "fs";
import * as path from "path";

(globalThis as unknown as { GPUShaderStage: Record<string, number> }).GPUShaderStage ??= {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
  COMPUTE: 0x4,
};

describe("WebGPU Shader Bindings & Layouts", () => {
  it("should ensure StandardMaterial and StandardWebGPULayout declare u_emissiveMap and u_opaqueMap in their WebGPU layout", () => {
    const mat = new StandardMaterial();
    const layout = mat.getShaderDefinition().layout;

    expect(layout).toBeDefined();
    expect(layout!.textures).toBeDefined();

    // WebGPURenderer requires explicit declaration of textures in the layout
    expect(layout!.textures).toHaveProperty("u_emissiveMap");
    expect(layout!.textures!["u_emissiveMap"]!.type).toBe("texture");
    expect(layout!.textures).toHaveProperty("u_opaqueMap");
    expect(layout!.textures!["u_opaqueMap"]!.type).toBe("texture");
  });

  it("should have matching @binding(12) for u_emissiveMap in structs.wgsl", () => {
    // Read the WebGPU structs definition
    const wgslPath = path.resolve(
      __dirname,
      "../../src/renderers/shaders/source/web_gpu/chunks/structs.wgsl",
    );
    const wgslContent = fs.readFileSync(wgslPath, "utf-8");

    // The strict typing of WebGPU requires an exact @binding mapping
    // for textures in the material.
    // 1: sampler
    // 2-10: 2D maps
    // 11: Skybox (Cube)
    // 12: Emissive Map
    expect(wgslContent).toContain("@group(1) @binding(12) var u_emissiveMap: texture_2d<f32>;");
    expect(wgslContent).toContain("@group(1) @binding(14) var u_opaqueMap: texture_2d<f32>;");
  });

  it("should have matching @binding(18) for u_rampMap in structs.wgsl and the optional texture table", () => {
    const wgslPath = path.resolve(
      __dirname,
      "../../src/renderers/shaders/source/web_gpu/chunks/structs.wgsl",
    );
    const wgslContent = fs.readFileSync(wgslPath, "utf-8");
    expect(wgslContent).toContain("@group(1) @binding(18) var u_rampMap: texture_2d<f32>;");

    const table = getOptionalMaterialTextureBindings();
    expect(table["u_rampMap"]).toBeDefined();
    expect(table["u_rampMap"]!.binding).toBe(18);
  });

  it("should have matching @binding(19) for u_distortMap in structs.wgsl and the optional texture table", () => {
    const wgslPath = path.resolve(
      __dirname,
      "../../src/renderers/shaders/source/web_gpu/chunks/structs.wgsl",
    );
    const wgslContent = fs.readFileSync(wgslPath, "utf-8");
    expect(wgslContent).toContain("@group(1) @binding(19) var u_distortMap: texture_2d<f32>;");

    const table = getOptionalMaterialTextureBindings();
    expect(table["u_distortMap"]).toBeDefined();
    expect(table["u_distortMap"]!.binding).toBe(19);
  });

  it("rewrites base.vert.wgsl for instanced rendering in GPUPipelineCache without corrupting parameters", () => {
    const wgslPath = path.resolve(
      __dirname,
      "../../src/renderers/shaders/source/web_gpu/base.vert.wgsl",
    );
    const baseVert = fs.readFileSync(wgslPath, "utf-8");
    const registry = new ShaderRegistry();
    const shaderId = "test/base-vert-instancing";
    registry.register({
      id: shaderId,
      sources: { wgsl: baseVert },
      layout: { uniforms: {}, uniformLayout: [], textures: {} },
    });

    const capturedCodes: string[] = [];
    const device = {
      createBindGroupLayout: vi.fn(() => ({})),
      createShaderModule: vi.fn(({ code }: { code: string }) => {
        capturedCodes.push(code);
        return {
          getCompilationInfo: (): Promise<{ messages: unknown[] }> =>
            Promise.resolve({ messages: [] }),
        };
      }),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({})),
      limits: { maxSampledTexturesPerShaderStage: 16 },
    } as unknown as GPUDevice;

    const cache = new GPUPipelineCache(
      device,
      { getLimit: () => 16 } as never,
      {} as GPUBindGroupLayout,
      {} as GPUBindGroupLayout,
      {} as GPUBindGroupLayout,
      registry,
    );

    cache.getPipeline(
      { shaderId, properties: {}, textures: {} },
      "triangle-list",
      true,
      "rgba16float",
    );

    expect(capturedCodes).toHaveLength(1);
    const code = capturedCodes[0]!;

    // Instance attributes occupy locations 6..10 (leaving 0..5 for vertex + skinning attributes).
    expect(code).toContain("@location(6) inst_col0: vec4f");
    expect(code).toContain("@location(7) inst_col1: vec4f");
    expect(code).toContain("@location(8) inst_col2: vec4f");
    expect(code).toContain("@location(9) inst_col3: vec4f");
    expect(code).toContain("@location(10) inst_data: vec4f");

    // Original vertex attributes remain intact.
    expect(code).toContain("@location(0) pos: vec3f");
    expect(code).toContain("@location(1) normal: vec3f");
    expect(code).toContain("@location(2) uv: vec2f");
    expect(code).toContain("@location(3) tangent: vec4f");
    expect(code).toContain("@location(4) joints: vec4f");
    expect(code).toContain("@location(5) weights: vec4f");

    // Model matrix and per-instance outputs are wired via the real cache rewrite.
    expect(code).toContain("let instMatrix = mat4x4f(inst_col0, inst_col1, inst_col2, inst_col3);");
    expect(code).toContain("let modelMat = (obj.model * instMatrix);");
    expect(code).toContain("let worldPos = modelMat * localPos;");
    expect(code).not.toContain("obj.model * localPos");
    expect(code).toContain("o.texIndex = inst_data.x;");
    expect(code).toContain("o.instColor = inst_data;");
  });
});
