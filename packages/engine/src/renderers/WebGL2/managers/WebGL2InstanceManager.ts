import type { InstancedMesh, Object3D } from "../../../core/index.js";
import type { Topology, WireframeMode } from "../../../enums/index.js";
import { Topology as TopologyEnum } from "../../../enums/index.js";
import type { GeometryDataInterface } from "../../../interfaces/index.js";
import { groupByGeometryForInstancing } from "../../AutoInstancing.js";
import type { GLLineRibbon, Mesh } from "../../Mesh.js";
import type { WebGLBufferManager } from "../../gl/managers/WebGLBufferManager.js";
import type { WebGLProgramCacheEntry } from "../../gl/managers/WebGLProgramCache.js";
import {
  GLInstanceBufferCache,
  type GLInstanceBufferState,
} from "../../gl/managers/GLInstanceBufferCache.js";

/** `u_model` of an auto-instancing run (ADR 0046): the instance matrices carry the transforms. */
const IDENTITY_MATRIX: Float32Array = new Float32Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
]);

interface CachedInstancedVAO {
  vao: WebGLVertexArrayObject;
  matrixBuf: WebGLBuffer;
  dataBuf: WebGLBuffer | undefined;
}

export type WebGL2InstanceState = GLInstanceBufferState;

/**
 * Owns WebGL2 per-`InstancedMesh` GPU buffer state and ADR 0046 auto-instancing run staging/
 * scratch buffers, keeping per-frame instanced draws allocation-free.
 */
export class WebGL2InstanceManager {
  private readonly _instanceBuffers: GLInstanceBufferCache = new GLInstanceBufferCache(true);
  /** Auto-instancing (ADR 0046): one streamed matrix buffer for every run, plus its CPU staging. */
  private _runMatrixBuffer: WebGLBuffer | undefined = undefined;
  private _runMatrixCapacityBytes = 0;
  private _runStaging: Float32Array = new Float32Array(1024 * 16);

  /** Cached VAOs per InstancedMesh and per auto-instanced Mesh. */
  private readonly _instancedVaos: WeakMap<InstancedMesh, CachedInstancedVAO> = new WeakMap();
  private readonly _runVaos: WeakMap<Mesh, WebGLVertexArrayObject> = new WeakMap();
  private readonly _vaos: Set<WebGLVertexArrayObject> = new Set();

  // Reused scratch outputs for batch partitioning & run building (no per-frame allocation).
  private readonly _scratchRunObjects: Object3D[] = [];
  private readonly _scratchRuns: number[] = [];
  private readonly _scratchRunRest: Object3D[] = [];
  private readonly _scratchInstancedObjects: Object3D[] = [];
  private readonly _scratchStandardObjects: Object3D[] = [];

  /** ADR 0046 A2: geometry-ordinal scratch so `groupByGeometryForInstancing` stays allocation-free. */
  private readonly _geometryOrdinals: WeakMap<GeometryDataInterface, number> = new WeakMap();
  private _geometryOrdinalSeed = 0;

  public get scratchRunObjects(): Object3D[] {
    return this._scratchRunObjects;
  }

  public get scratchRuns(): number[] {
    return this._scratchRuns;
  }

  public get scratchRunRest(): Object3D[] {
    return this._scratchRunRest;
  }

  public get scratchInstancedObjects(): Object3D[] {
    return this._scratchInstancedObjects;
  }

  public get scratchStandardObjects(): Object3D[] {
    return this._scratchStandardObjects;
  }

  /** Exposed for unit tests inspecting consolidated state. */
  public get instanceStateMap(): WeakMap<InstancedMesh, WebGL2InstanceState> {
    return this._instanceBuffers.stateMap;
  }

  /** Reorders eligible standard objects stably by geometry ordinal for longest instancing runs. */
  public groupByGeometry(objects: Object3D[]): void {
    this._geometryOrdinalSeed = groupByGeometryForInstancing(
      objects,
      this._geometryOrdinals,
      this._geometryOrdinalSeed,
    );
  }

  /**
   * Instanced draw for one `InstancedMesh`: upper-bound validation, cached VAO binding,
   * instanced draw, avoiding per-batch GL state churn.
   */
  public renderInstancedObject(
    gl: WebGL2RenderingContext,
    geometry: WebGLBufferManager,
    instMesh: InstancedMesh,
    cache: WebGLProgramCacheEntry,
    topology: Topology,
    wireframeMode?: WireframeMode,
    ribbon?: GLLineRibbon,
  ): void {
    if (instMesh.instanceCount < 0) {
      throw new Error(`[WebGL2Renderer] Invalid instanceCount: ${instMesh.instanceCount}`);
    }
    if (instMesh.instanceCount === 0) {
      return;
    }
    if (instMesh.instanceMatrices.byteLength < instMesh.instanceCount * 64) {
      throw new Error(
        `[WebGL2Renderer] InstancedMesh matrix buffer too small: required at least ${instMesh.instanceCount * 64} bytes for ${instMesh.instanceCount} instances, but buffer is ${instMesh.instanceMatrices.byteLength} bytes.`,
      );
    }
    if (instMesh.instanceData && instMesh.instanceData.byteLength < instMesh.instanceCount * 16) {
      throw new Error(
        `[WebGL2Renderer] InstancedMesh instanceData buffer too small: required at least ${instMesh.instanceCount * 16} bytes for ${instMesh.instanceCount} instances, but buffer is ${instMesh.instanceData.byteLength} bytes.`,
      );
    }

    const uModel = cache.uniforms.get("u_model");
    if (uModel) gl.uniformMatrix4fv(uModel, false, instMesh.worldMatrix.data);

    const matrixBuf = this._instanceBuffers.syncMatrixBuffer(gl, instMesh);
    let dataBuf: WebGLBuffer | undefined;
    if (instMesh.instanceData && cache.attributes.has("a_instanceData")) {
      dataBuf = this._instanceBuffers.syncDataBuffer(gl, instMesh);
    }

    const mesh = geometry.getOrCreateMesh(instMesh, instMesh.geometry!);

    if (ribbon) {
      // Dynamic line ribbons draw on default VAO
      gl.bindVertexArray(null);
      this._drawInstanced(
        gl,
        mesh,
        cache,
        matrixBuf,
        instMesh.instanceCount,
        topology,
        wireframeMode,
        ribbon,
        dataBuf,
        instMesh.instanceDataSize,
      );
      return;
    }

    let cached = this._instancedVaos.get(instMesh);
    if (!cached || cached.matrixBuf !== matrixBuf || cached.dataBuf !== dataBuf) {
      if (cached) {
        gl.deleteVertexArray(cached.vao);
        this._vaos.delete(cached.vao);
      }
      const vao = gl.createVertexArray();
      if (vao) {
        this._vaos.add(vao);
        gl.bindVertexArray(vao);
        mesh.bind(
          cache.attributes.get("a_position") ?? 0,
          cache.attributes.get("a_normal") ?? 1,
          cache.attributes.get("a_uv") ?? 2,
          cache.attributes.get("a_tangent") ?? 3,
          cache.attributes.get("a_joints") ?? -1,
          cache.attributes.get("a_weights") ?? -1,
          cache.attributes.get("a_color") ?? -1,
          undefined,
          undefined,
          undefined,
          cache.attributes.get("a_uv1") ?? -1,
        );

        const loc = cache.attributes.get("a_instanceMatrix") ?? 6;
        gl.bindBuffer(gl.ARRAY_BUFFER, matrixBuf);
        for (let i = 0; i < 4; i++) {
          const attribLoc = loc + i;
          gl.enableVertexAttribArray(attribLoc);
          gl.vertexAttribPointer(attribLoc, 4, gl.FLOAT, false, 64, i * 16);
          gl.vertexAttribDivisor(attribLoc, 1);
        }

        if (dataBuf) {
          const dataLoc = cache.attributes.get("a_instanceData") ?? 10;
          gl.bindBuffer(gl.ARRAY_BUFFER, dataBuf);
          gl.enableVertexAttribArray(dataLoc);
          gl.vertexAttribPointer(dataLoc, instMesh.instanceDataSize || 4, gl.FLOAT, false, 0, 0);
          gl.vertexAttribDivisor(dataLoc, 1);
        }

        gl.bindVertexArray(null);
        cached = { vao, matrixBuf, dataBuf };
        this._instancedVaos.set(instMesh, cached);
      }
    }

    if (cached) {
      gl.bindVertexArray(cached.vao);
      const drawMode = topology === TopologyEnum.LINE_LIST ? gl.LINES : gl.TRIANGLES;
      mesh.drawInstanced(drawMode, instMesh.instanceCount, wireframeMode);
      gl.bindVertexArray(null);
    } else {
      gl.bindVertexArray(null);
      this._drawInstanced(
        gl,
        mesh,
        cache,
        matrixBuf,
        instMesh.instanceCount,
        topology,
        wireframeMode,
        ribbon,
        dataBuf,
        instMesh.instanceDataSize,
      );
    }
  }

  /**
   * Automatic instancing (ADR 0046): draws `objects[start..end)` (same geometry) as one instanced
   * draw with an identity `u_model`; each object's world matrix is uploaded as its instance matrix.
   */
  public renderInstanceRun(
    gl: WebGL2RenderingContext,
    geometry: WebGLBufferManager,
    objects: readonly Object3D[],
    start: number,
    end: number,
    cache: WebGLProgramCacheEntry,
    topology: Topology,
    wireframeMode?: WireframeMode,
  ): void {
    const count = end - start;
    if (count <= 0) return;
    const requiredFloats = count * 16;
    if (this._runStaging.length < requiredFloats) {
      this._runStaging = new Float32Array(Math.max(requiredFloats, this._runStaging.length * 2));
    }
    const staging = this._runStaging;
    let mesh: Mesh | undefined;
    for (let i = 0; i < count; i++) {
      const o = objects[start + i]!;
      staging.set(o.worldMatrix.data, i * 16);
      mesh = geometry.getOrCreateMesh(o, o.geometry!);
    }

    const uModel = cache.uniforms.get("u_model");
    if (uModel) gl.uniformMatrix4fv(uModel, false, IDENTITY_MATRIX);

    const neededBytes = count * 64;
    let runBufferReallocated = false;
    if (!this._runMatrixBuffer || this._runMatrixCapacityBytes < neededBytes) {
      this._runMatrixBuffer ??= gl.createBuffer()!;
      this._runMatrixCapacityBytes = Math.max(neededBytes, 1024 * 64);
      gl.bindBuffer(gl.ARRAY_BUFFER, this._runMatrixBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this._runMatrixCapacityBytes, gl.STREAM_DRAW);
      runBufferReallocated = true;
    } else {
      gl.bindBuffer(gl.ARRAY_BUFFER, this._runMatrixBuffer);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, staging.subarray(0, requiredFloats));

    let runVao = runBufferReallocated ? undefined : this._runVaos.get(mesh!);
    if (!runVao) {
      const oldVao = this._runVaos.get(mesh!);
      if (oldVao) {
        gl.deleteVertexArray(oldVao);
        this._vaos.delete(oldVao);
      }
      runVao = gl.createVertexArray() ?? undefined;
      if (runVao) {
        this._vaos.add(runVao);
        gl.bindVertexArray(runVao);
        mesh!.bind(
          cache.attributes.get("a_position") ?? 0,
          cache.attributes.get("a_normal") ?? 1,
          cache.attributes.get("a_uv") ?? 2,
          cache.attributes.get("a_tangent") ?? 3,
          cache.attributes.get("a_joints") ?? -1,
          cache.attributes.get("a_weights") ?? -1,
          cache.attributes.get("a_color") ?? -1,
          undefined,
          undefined,
          undefined,
          cache.attributes.get("a_uv1") ?? -1,
        );
        gl.bindBuffer(gl.ARRAY_BUFFER, this._runMatrixBuffer);
        const loc = cache.attributes.get("a_instanceMatrix") ?? 6;
        for (let i = 0; i < 4; i++) {
          const attribLoc = loc + i;
          gl.enableVertexAttribArray(attribLoc);
          gl.vertexAttribPointer(attribLoc, 4, gl.FLOAT, false, 64, i * 16);
          gl.vertexAttribDivisor(attribLoc, 1);
        }
        gl.bindVertexArray(null);
        this._runVaos.set(mesh!, runVao);
      }
    }

    if (runVao) {
      gl.bindVertexArray(runVao);
      const drawMode = topology === TopologyEnum.LINE_LIST ? gl.LINES : gl.TRIANGLES;
      mesh!.drawInstanced(drawMode, count, wireframeMode);
      gl.bindVertexArray(null);
    } else {
      gl.bindVertexArray(null);
      this._drawInstanced(gl, mesh!, cache, this._runMatrixBuffer, count, topology, wireframeMode);
    }
  }

  /** Deletes the per-instance matrix/data GL buffers of a removed `InstancedMesh`. */
  public releaseInstanceBuffers(gl: WebGL2RenderingContext, instMesh: InstancedMesh): void {
    const cached = this._instancedVaos.get(instMesh);
    if (cached) {
      gl.deleteVertexArray(cached.vao);
      this._vaos.delete(cached.vao);
      this._instancedVaos.delete(instMesh);
    }
    this._instanceBuffers.release(gl, instMesh);
  }

  public resetOnContextRestored(): void {
    this._instanceBuffers.resetOnContextRestored();
    this._runMatrixBuffer = undefined;
    this._runMatrixCapacityBytes = 0;
    this._vaos.clear();
  }

  public destroy(gl: WebGL2RenderingContext): void {
    this._instanceBuffers.destroy(gl);
    if (this._runMatrixBuffer) gl.deleteBuffer(this._runMatrixBuffer);
    this._runMatrixBuffer = undefined;
    this._runMatrixCapacityBytes = 0;
    for (const vao of this._vaos) gl.deleteVertexArray(vao);
    this._vaos.clear();
  }

  private _drawInstanced(
    gl: WebGL2RenderingContext,
    mesh: Mesh,
    cache: WebGLProgramCacheEntry,
    matrixBuf: WebGLBuffer,
    count: number,
    topology: Topology,
    wireframeMode?: WireframeMode,
    ribbon?: GLLineRibbon,
    dataBuf?: WebGLBuffer,
    dataSize: number = 4,
  ): void {
    if (ribbon) {
      mesh.bindLineRibbon(ribbon);
    } else {
      mesh.bind(
        cache.attributes.get("a_position")!,
        cache.attributes.get("a_normal")!,
        cache.attributes.get("a_uv")!,
        cache.attributes.get("a_tangent")!,
        cache.attributes.get("a_joints") ?? -1,
        cache.attributes.get("a_weights") ?? -1,
        cache.attributes.get("a_color") ?? -1,
        undefined,
        undefined,
        undefined,
        cache.attributes.get("a_uv1") ?? -1,
      );
    }

    const loc = cache.attributes.get("a_instanceMatrix");
    if (loc !== undefined && loc >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, matrixBuf);
      for (let i = 0; i < 4; i++) {
        const attribLoc = loc + i;
        gl.enableVertexAttribArray(attribLoc);
        gl.vertexAttribPointer(attribLoc, 4, gl.FLOAT, false, 64, i * 16);
        gl.vertexAttribDivisor(attribLoc, 1);
      }
    }

    const dataLoc = cache.attributes.get("a_instanceData");
    const hasData = dataBuf !== undefined && dataLoc !== undefined && dataLoc >= 0;
    if (hasData) {
      gl.bindBuffer(gl.ARRAY_BUFFER, dataBuf);
      gl.enableVertexAttribArray(dataLoc);
      gl.vertexAttribPointer(dataLoc, dataSize, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(dataLoc, 1);
    }

    const drawMode = topology === TopologyEnum.LINE_LIST ? gl.LINES : gl.TRIANGLES;
    if (ribbon) {
      gl.drawArraysInstanced(gl.TRIANGLES, 0, ribbon.vertexCount, count);
    } else {
      mesh.drawInstanced(drawMode, count, wireframeMode);
    }

    if (loc !== undefined && loc >= 0) {
      for (let i = 0; i < 4; i++) {
        gl.vertexAttribDivisor(loc + i, 0);
        gl.disableVertexAttribArray(loc + i);
      }
    }
    if (hasData) {
      gl.vertexAttribDivisor(dataLoc, 0);
      gl.disableVertexAttribArray(dataLoc);
    }
  }
}
