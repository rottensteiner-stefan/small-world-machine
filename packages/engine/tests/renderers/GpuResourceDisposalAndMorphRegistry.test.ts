import { describe, expect, it, vi } from "vitest";
import { Scene } from "../../src/core/Scene.js";
import { Object3D } from "../../src/core/Object3D.js";
import { ModelGeometry } from "../../src/geometry/index.js";
import { PostProcessPass } from "../../src/renderers/passes/PostProcessPass.js";
import { PostProcessPassGL } from "../../src/renderers/post/passes/PostProcessPassGL.js";
import { Lut3D } from "../../src/core/textures/Lut3D.js";
import { GPUMorphTargetSystem } from "../../src/renderers/WebGPU/managers/GPUMorphTargetSystem.js";
import { WebGL2MorphTargetManager } from "../../src/renderers/WebGL2/managers/WebGL2MorphTargetManager.js";

describe("F21 & F24: GPU Resource Disposal & Morph Target Registry", () => {
  it("maintains scene.morphedMeshes registry on node enter and exit", () => {
    const scene = new Scene();
    const normalNode = new Object3D();
    scene.add(normalNode);
    expect(scene.morphedMeshes.length).toBe(0);

    const geo = new ModelGeometry(
      new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      new Float32Array([0, 0, 1, 0, 0, 1]),
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      new Uint16Array([0, 1, 2]),
      {
        morphTargets: [{ positions: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]) }],
      },
    ).getGeometryData();

    const morphedNode = new Object3D();
    morphedNode.geometry = geo;
    scene.add(morphedNode);
    expect(scene.morphedMeshes.length).toBe(1);
    expect(scene.morphedMeshes[0]).toBe(morphedNode);

    scene.remove(morphedNode);
    expect(scene.morphedMeshes.length).toBe(0);
  });

  it("GPUMorphTargetSystem.prepareFrame exits in O(1) when scene has zero morph targets", () => {
    const scene = new Scene();
    // Add 100 regular objects
    for (let i = 0; i < 100; i++) {
      const obj = new Object3D();
      scene.add(obj);
    }
    expect(scene.morphedMeshes.length).toBe(0);

    const g = globalThis as unknown as Record<string, unknown>;
    g["GPUShaderStage"] = { COMPUTE: 4, VERTEX: 1, FRAGMENT: 2 };
    g["GPUTextureUsage"] = { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 };
    g["GPUBufferUsage"] = { STORAGE: 128, UNIFORM: 64, COPY_DST: 8 };
    const mockDevice = {
      createShaderModule: vi.fn().mockReturnValue({
        getCompilationInfo: vi.fn().mockResolvedValue({ messages: [] }),
      }),
      createBindGroupLayout: vi.fn().mockReturnValue({}),
      createPipelineLayout: vi.fn().mockReturnValue({}),
      createComputePipeline: vi.fn().mockReturnValue({}),
      createBuffer: vi.fn().mockReturnValue({ destroy: vi.fn() }),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const morphSystem = new GPUMorphTargetSystem(mockDevice);
    const mockEncoder = {
      beginComputePass: vi.fn(),
    } as unknown as GPUCommandEncoder;

    const renderList = {
      opaqueBatches: [{ objects: scene.behaviorNodes as Object3D[] }],
      transparent: [],
    } as unknown as Parameters<typeof morphSystem.prepareFrame>[1];

    morphSystem.prepareFrame(mockEncoder, renderList, scene, true);
    // Encoder should never have begun a compute pass, and visited set should be untouched
    expect(mockEncoder.beginComputePass).not.toHaveBeenCalled();
    morphSystem.dispose();
  });

  it("PostProcessPass recreates 3D LUT texture on size change and cleans up all textures on destroy()", () => {
    const createdTextures: Array<{ size: unknown; destroy: ReturnType<typeof vi.fn> }> = [];
    const mockDevice = {
      createTexture: vi.fn().mockImplementation((desc: { size: unknown }) => {
        const tex = {
          size: desc.size,
          createView: vi.fn().mockReturnValue({}),
          destroy: vi.fn(),
        };
        createdTextures.push(tex);
        return tex;
      }),
      createBuffer: vi.fn().mockReturnValue({ destroy: vi.fn() }),
      createBindGroupLayout: vi.fn().mockReturnValue({}),
      createPipelineLayout: vi.fn().mockReturnValue({}),
      createRenderPipelineAsync: vi.fn().mockResolvedValue({}),
      queue: {
        writeBuffer: vi.fn(),
        writeTexture: vi.fn(),
      },
    } as unknown as GPUDevice;

    const pass = new PostProcessPass();
    const lut = Lut3D.createIdentity(8);
    const elem = { enabled: true, lut, intensity: 1.0 };
    const passInternals = pass as unknown as {
      _lutView: (device: GPUDevice, elem: unknown) => unknown;
    };

    // First evaluation with size 8
    passInternals._lutView(mockDevice, elem);
    expect(createdTextures.length).toBe(1);
    expect(createdTextures[0]!.size).toEqual([8, 8, 8]);

    // Resize LUT to 16
    const lutInternals = lut as unknown as { size: number; data: Float32Array };
    lutInternals.size = 16;
    lutInternals.data = new Float32Array(16 * 16 * 16 * 4);
    lut.needsUpdate = true;
    passInternals._lutView(mockDevice, elem);
    expect(createdTextures.length).toBe(2);
    expect(createdTextures[0]!.destroy).toHaveBeenCalled(); // Old size 8 texture destroyed
    expect(createdTextures[1]!.size).toEqual([16, 16, 16]);

    // Pass destruction frees all textures
    pass.destroy();
    expect(createdTextures[1]!.destroy).toHaveBeenCalled();
  });

  it("PostProcessPassGL recreates 3D LUT on size change and cleans up textures on destroy()", () => {
    const deletedTextures: unknown[] = [];
    let texCounter = 0;
    const mockGl = {
      createTexture: vi.fn().mockImplementation(() => ({ id: ++texCounter })),
      deleteTexture: vi.fn().mockImplementation((tex) => deletedTextures.push(tex)),
      deleteProgram: vi.fn(),
      deleteBuffer: vi.fn(),
      deleteVertexArray: vi.fn(),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      texImage3D: vi.fn(),
      activeTexture: vi.fn(),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      TEXTURE_3D: 0x806f,
      RGBA8: 0x8058,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      LINEAR: 0x2601,
      CLAMP_TO_EDGE: 0x812f,
    } as unknown as WebGL2RenderingContext;

    const pass = new PostProcessPassGL(
      mockGl,
      true,
      {} as unknown as ConstructorParameters<typeof PostProcessPassGL>[2],
    );
    const lut = Lut3D.createIdentity(8);
    const passGlInternals = pass as unknown as {
      _ensureLutGpu: (gl: WebGL2RenderingContext, lut: Lut3D) => unknown;
    };

    const tex1 = passGlInternals._ensureLutGpu(mockGl, lut);
    expect(tex1).toBeDefined();

    const lutInternals = lut as unknown as { size: number; data: Float32Array };
    lutInternals.size = 16;
    lutInternals.data = new Float32Array(16 * 16 * 16 * 4);
    lut.needsUpdate = true;
    const tex2 = passGlInternals._ensureLutGpu(mockGl, lut);
    expect(tex2).toBeDefined();
    expect(tex2).not.toBe(tex1);
    expect(deletedTextures).toContain(tex1);

    pass.destroy();
    expect(deletedTextures).toContain(tex2);
  });

  it("WebGL2MorphTargetManager falls back to CPU MorphTargetBlender when deltaTexHeight > maxTexSize", () => {
    const mockGl = {
      getParameter: vi.fn().mockImplementation((p: number) => {
        if (p === 0x8b4a) return 16; // MAX_VERTEX_TEXTURE_IMAGE_UNITS
        if (p === 0x0d33) return 256; // MAX_TEXTURE_SIZE (artificially tiny)
        return 0;
      }),
      createBuffer: vi.fn().mockReturnValue({}),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      bufferSubData: vi.fn(),
      createTexture: vi.fn().mockReturnValue({}),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      useProgram: vi.fn(),
      DYNAMIC_COPY: 0x88ea,
      DYNAMIC_DRAW: 0x88e8,
      ARRAY_BUFFER: 0x8892,
      MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4a,
      MAX_TEXTURE_SIZE: 0x0d33,
    } as unknown as WebGL2RenderingContext;

    const mgr = new WebGL2MorphTargetManager();
    // Huge geometry exceeding 256 * 256 texels
    const numVerts = 1000;
    const vertices = new Float32Array(numVerts * 3);
    const morphTargets = [];
    for (let i = 0; i < 70; i++) {
      morphTargets.push({ positions: new Float32Array(numVerts * 3) });
    }
    // 70 * 1000 = 70,000 texels. deltaTexWidth = min(256, 70000) = 256. deltaTexHeight = ceil(70000/256) = 274 > 256!

    const geo = new ModelGeometry(
      vertices,
      new Float32Array(numVerts * 2),
      new Float32Array(numVerts * 3),
      new Uint16Array([0, 1, 2]),
      { morphTargets },
    ).getGeometryData();

    const obj = new Object3D();
    obj.geometry = geo;
    obj.morphTargetInfluences = new Float32Array(70);

    const mgrInternals = mgr as unknown as {
      _getOrCreateStaticGeo: (gl: WebGL2RenderingContext, geo: unknown) => { deltaTex?: unknown };
      _createObjectEntry: (
        gl: WebGL2RenderingContext,
        obj: unknown,
        geo: unknown,
      ) => { cpuOut?: { positions: Float32Array } };
    };

    const staticGeo = mgrInternals._getOrCreateStaticGeo(mockGl, geo);
    // Delta texture must be undefined due to maxTexSize overflow
    expect(staticGeo.deltaTex).toBeUndefined();

    const entry = mgrInternals._createObjectEntry(mockGl, obj, geo);
    // Must have configured cpuOut fallback for CPU MorphTargetBlender
    expect(entry.cpuOut).toBeDefined();
    expect(entry.cpuOut!.positions.length).toBe(numVerts * 3);
  });
});
