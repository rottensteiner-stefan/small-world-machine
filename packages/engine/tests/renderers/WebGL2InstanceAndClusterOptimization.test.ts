import { describe, expect, it, vi } from "vitest";
import { WebGL2InstanceManager } from "../../src/renderers/WebGL2/managers/WebGL2InstanceManager.js";
import { WebGLClusterCullPass } from "../../src/renderers/passes/WebGLClusterCullPass.js";
import { SpotLight } from "../../src/core/lights/SpotLight.js";
import { PointLight } from "../../src/core/lights/PointLight.js";
import { Vector3D } from "../../src/math/index.js";
import { Topology } from "../../src/enums/index.js";

import { WebGL2Renderer } from "../../src/renderers/WebGL2/WebGL2Renderer.js";

describe("B6 & B7: WebGL2 Instance VAO Caching and Spot Light Bounding Sphere Culling", () => {
  it("WebGLClusterCullPass warns once when point or spot lights exceed 16", () => {
    const pass = new WebGLClusterCullPass();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const mockRenderer = Object.create(WebGL2Renderer.prototype, {
      activeClusterDims: { value: { x: 16, y: 8, z: 24, w: 16 }, writable: true },
      clusterDims: { value: { x: 16, y: 8, z: 24, w: 16 }, writable: true },
      clusterMaxLightsPerCluster: { value: 16, writable: true },
      clusterIndexCapacity: { value: 1024, writable: true },
      clusterGridTex: { value: {}, writable: true },
      clusterIndexTex: { value: {}, writable: true },
      clusterGridTexture: { value: {}, writable: true },
      clusterIndicesTexture: { value: {}, writable: true },
      context: {
        value: {
          deviceCaps: {
            getLimit: vi.fn(() => 16),
          },
        },
        writable: true,
      },
      quality: { value: { clusteredLighting: { tileSize: 32 } }, writable: true },
      writeClusterGridUniforms: { value: vi.fn(), writable: true },
      webglContext: {
        value: {
          canvas: { width: 800, height: 600 },
          createTexture: vi.fn(),
          bindTexture: vi.fn(),
          texStorage2D: vi.fn(),
          texSubImage2D: vi.fn(),
          activeTexture: vi.fn(),
        },
        writable: true,
      },
    });

    const pLights = Array.from({ length: 20 }, () => new PointLight());
    const sLights = Array.from({ length: 20 }, () => new SpotLight());

    const extractedLights = {
      pLights,
      sLights,
      dLights: [],
      aLights: [],
      aCol: { r: 0, g: 0, b: 0 },
      aIntensity: 0,
    };

    const vp = new Float32Array(16);
    vp[0] = 1;
    vp[5] = 1;
    vp[10] = 1;
    vp[15] = 1;
    const proj = new Float32Array(16);
    proj[0] = 1;
    proj[5] = 1;

    pass.execute(
      mockRenderer as unknown as Parameters<typeof pass.execute>[0],
      {} as unknown as Parameters<typeof pass.execute>[1],
      vp,
      new Vector3D(0, 0, 0),
      undefined,
      {} as unknown as Parameters<typeof pass.execute>[5],
      extractedLights as unknown as Parameters<typeof pass.execute>[6],
      0.1,
      1000,
      proj,
    );

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "Scene has 20 point lights, but WebGL2 clustered UBO supports up to 16",
      ),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "Scene has 20 spot lights, but WebGL2 clustered UBO supports up to 16",
      ),
    );

    // Second execution should NOT warn again (one-shot warning)
    warnSpy.mockClear();
    pass.execute(
      mockRenderer as unknown as Parameters<typeof pass.execute>[0],
      {} as unknown as Parameters<typeof pass.execute>[1],
      vp,
      new Vector3D(0, 0, 0),
      undefined,
      {} as unknown as Parameters<typeof pass.execute>[5],
      extractedLights as unknown as Parameters<typeof pass.execute>[6],
      0.1,
      1000,
      proj,
    );
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("WebGL2InstanceManager reuses cached VAO across consecutive renderInstancedObject calls", () => {
    const manager = new WebGL2InstanceManager();
    let createdVaoCount = 0;
    const mockVaos: unknown[] = [];
    const mockGl = {
      ARRAY_BUFFER: 0x8892,
      FLOAT: 0x1406,
      DYNAMIC_DRAW: 0x88e8,
      STREAM_DRAW: 0x88e0,
      TRIANGLES: 0x0004,
      createBuffer: vi.fn(() => ({})),
      bufferData: vi.fn(),
      bufferSubData: vi.fn(),
      bindBuffer: vi.fn(),
      createVertexArray: vi.fn(() => {
        const v = { id: ++createdVaoCount };
        mockVaos.push(v);
        return v;
      }),
      bindVertexArray: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      vertexAttribDivisor: vi.fn(),
      uniformMatrix4fv: vi.fn(),
      deleteVertexArray: vi.fn(),
      deleteBuffer: vi.fn(),
    };

    const mockMesh = {
      bind: vi.fn(),
      drawInstanced: vi.fn(),
    };

    const mockGeometryManager = {
      getOrCreateMesh: vi.fn(() => mockMesh),
    };

    const instMesh = {
      instanceCount: 10,
      instanceMatrices: new Float32Array(10 * 16),
      instanceData: undefined,
      instanceDataSize: 4,
      worldMatrix: { data: new Float32Array(16) },
      geometry: {},
      instanceMatrixNeedsUpdate: true,
      instanceDataNeedsUpdate: false,
    };

    const cache = {
      prog: {},
      uniforms: new Map([["u_model", {}]]),
      attributes: new Map([
        ["a_position", 0],
        ["a_normal", 1],
        ["a_uv", 2],
        ["a_tangent", 3],
        ["a_instanceMatrix", 6],
      ]),
    };

    // First draw: creates VAO
    manager.renderInstancedObject(
      mockGl as unknown as Parameters<typeof manager.renderInstancedObject>[0],
      mockGeometryManager as unknown as Parameters<typeof manager.renderInstancedObject>[1],
      instMesh as unknown as Parameters<typeof manager.renderInstancedObject>[2],
      cache as unknown as Parameters<typeof manager.renderInstancedObject>[3],
      Topology.TRIANGLE_LIST,
    );

    expect(createdVaoCount).toBe(1);
    expect(mockGl.createVertexArray).toHaveBeenCalledTimes(1);
    expect(mockMesh.drawInstanced).toHaveBeenCalledTimes(1);

    // Second draw with same instMesh: reuses existing VAO without re-binding attributes
    mockGl.createVertexArray.mockClear();
    mockMesh.bind.mockClear();
    mockGl.vertexAttribPointer.mockClear();

    manager.renderInstancedObject(
      mockGl as unknown as Parameters<typeof manager.renderInstancedObject>[0],
      mockGeometryManager as unknown as Parameters<typeof manager.renderInstancedObject>[1],
      instMesh as unknown as Parameters<typeof manager.renderInstancedObject>[2],
      cache as unknown as Parameters<typeof manager.renderInstancedObject>[3],
      Topology.TRIANGLE_LIST,
    );

    expect(mockGl.createVertexArray).not.toHaveBeenCalled();
    expect(mockMesh.bind).not.toHaveBeenCalled();
    expect(mockGl.vertexAttribPointer).not.toHaveBeenCalled();
    expect(mockGl.bindVertexArray).toHaveBeenCalledWith(mockVaos[0]);
    expect(mockMesh.drawInstanced).toHaveBeenCalledTimes(2);
  });

  it("WebGL2InstanceManager.renderInstanceRun uses bufferSubData and cached runVao on subsequent runs", () => {
    const manager = new WebGL2InstanceManager();
    const mockGl = {
      ARRAY_BUFFER: 0x8892,
      FLOAT: 0x1406,
      STREAM_DRAW: 0x88e0,
      TRIANGLES: 0x0004,
      createBuffer: vi.fn(() => ({})),
      bufferData: vi.fn(),
      bufferSubData: vi.fn(),
      bindBuffer: vi.fn(),
      createVertexArray: vi.fn(() => ({})),
      bindVertexArray: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      vertexAttribDivisor: vi.fn(),
      uniformMatrix4fv: vi.fn(),
      deleteVertexArray: vi.fn(),
      deleteBuffer: vi.fn(),
    };

    const mockMesh = {
      bind: vi.fn(),
      drawInstanced: vi.fn(),
    };

    const mockGeometryManager = {
      getOrCreateMesh: vi.fn(() => mockMesh),
    };

    const objects = [
      { worldMatrix: { data: new Float32Array(16) }, geometry: {} },
      { worldMatrix: { data: new Float32Array(16) }, geometry: {} },
    ];

    const cache = {
      prog: {},
      uniforms: new Map([["u_model", {}]]),
      attributes: new Map([
        ["a_position", 0],
        ["a_normal", 1],
        ["a_uv", 2],
        ["a_tangent", 3],
        ["a_instanceMatrix", 6],
      ]),
    };

    // Run 1: initial allocation of matrix buffer and creation of runVao
    manager.renderInstanceRun(
      mockGl as unknown as Parameters<typeof manager.renderInstanceRun>[0],
      mockGeometryManager as unknown as Parameters<typeof manager.renderInstanceRun>[1],
      objects as unknown as Parameters<typeof manager.renderInstanceRun>[2],
      0,
      2,
      cache as unknown as Parameters<typeof manager.renderInstanceRun>[5],
      Topology.TRIANGLE_LIST,
    );

    expect(mockGl.bufferData).toHaveBeenCalledTimes(1);
    expect(mockGl.bufferSubData).toHaveBeenCalledTimes(1);
    expect(mockGl.createVertexArray).toHaveBeenCalledTimes(1);
    expect(mockMesh.drawInstanced).toHaveBeenCalledTimes(1);

    // Run 2: uses bufferSubData without reallocating bufferData, and reuses runVao
    mockGl.bufferData.mockClear();
    mockGl.bufferSubData.mockClear();
    mockGl.createVertexArray.mockClear();
    mockMesh.bind.mockClear();

    manager.renderInstanceRun(
      mockGl as unknown as Parameters<typeof manager.renderInstanceRun>[0],
      mockGeometryManager as unknown as Parameters<typeof manager.renderInstanceRun>[1],
      objects as unknown as Parameters<typeof manager.renderInstanceRun>[2],
      0,
      2,
      cache as unknown as Parameters<typeof manager.renderInstanceRun>[5],
      Topology.TRIANGLE_LIST,
    );

    expect(mockGl.bufferData).not.toHaveBeenCalled();
    expect(mockGl.bufferSubData).toHaveBeenCalledTimes(1);
    expect(mockGl.createVertexArray).not.toHaveBeenCalled();
    expect(mockMesh.bind).not.toHaveBeenCalled();
    expect(mockMesh.drawInstanced).toHaveBeenCalledTimes(2);
  });
});
