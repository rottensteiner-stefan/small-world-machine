import { InstancedMesh, isInstancedMesh } from "../../src/core/InstancedMesh.js";
import { Matrix4 } from "../../src/math/Matrix4.js";
import { StandardMaterial } from "../../src/core/materials/surface/StandardMaterial.js";
import type { GeometryDataInterface, BoundingVolume } from "../../src/interfaces/index.js";
import { describe, it, expect } from "vitest";

describe("InstancedMesh", () => {
  it("should initialize with default identity matrices and correct count", () => {
    const dummyGeometry: GeometryDataInterface = {
      vertices: new Float32Array([0, 0, 0]),
      getBoundingVolume: () => null as unknown as BoundingVolume,
    } as GeometryDataInterface;

    const dummyMaterial = new StandardMaterial();
    const count = 5;
    const mesh = new InstancedMesh("testInstanced", dummyGeometry, dummyMaterial, count);

    expect(mesh.name).toBe("testInstanced");
    expect(isInstancedMesh(mesh)).toBe(true);
    expect(mesh.instanceCount).toBe(count);
    expect(mesh.instanceMatrices.length).toBe(count * 16);
    expect(mesh.instanceMatrixNeedsUpdate).toBe(true);

    // Verify first matrix is Identity
    const mat = new Matrix4();
    mesh.getMatrixAt(0, mat);
    expect(mat.data[0]).toBe(1);
    expect(mat.data[5]).toBe(1);
    expect(mat.data[10]).toBe(1);
    expect(mat.data[15]).toBe(1);
  });

  it("should allow setting and getting matrix at specific index", () => {
    const dummyGeometry: GeometryDataInterface = {
      vertices: new Float32Array([0, 0, 0]),
      getBoundingVolume: () => null as unknown as BoundingVolume,
    } as GeometryDataInterface;

    const dummyMaterial = new StandardMaterial();
    const mesh = new InstancedMesh("testInstanced", dummyGeometry, dummyMaterial, 3);

    const testMat = new Matrix4();
    testMat.data[12] = 10;
    testMat.data[13] = 20;
    testMat.data[14] = 30;

    mesh.instanceMatrixNeedsUpdate = false;
    mesh.setMatrixAt(1, testMat);
    expect(mesh.instanceMatrixNeedsUpdate).toBe(true);

    const outMat = new Matrix4();
    mesh.getMatrixAt(1, outMat);
    expect(outMat.data[12]).toBe(10);
    expect(outMat.data[13]).toBe(20);
    expect(outMat.data[14]).toBe(30);

    // Adjacent instance stays identity
    mesh.getMatrixAt(0, outMat);
    expect(outMat.data[12]).toBe(0);
    expect(outMat.data[0]).toBe(1);
  });

  it("marks instanceDataNeedsUpdate and writes zero-padded slots in setInstanceDataAt", () => {
    const dummyGeometry: GeometryDataInterface = {
      vertices: new Float32Array([0, 0, 0]),
      getBoundingVolume: () => null as unknown as BoundingVolume,
    } as GeometryDataInterface;

    const dummyMaterial = new StandardMaterial();
    const mesh = new InstancedMesh("testInstanced", dummyGeometry, dummyMaterial, 4);

    // Calling before initInstanceData is a safe no-op
    mesh.setInstanceDataAt(0, [1, 2, 3, 4]);
    expect(mesh.instanceDataNeedsUpdate).toBe(false);

    mesh.initInstanceData(4);
    expect(mesh.instanceData).toBeDefined();
    expect(mesh.instanceData!.length).toBe(16);
    expect(mesh.instanceDataNeedsUpdate).toBe(true);

    mesh.instanceDataNeedsUpdate = false;
    mesh.setInstanceDataAt(1, [1, 2]);
    expect(mesh.instanceDataNeedsUpdate).toBe(true);
    expect(Array.from(mesh.instanceData!.subarray(4, 8))).toEqual([1, 2, 0, 0]);
    expect(Array.from(mesh.instanceData!.subarray(0, 4))).toEqual([0, 0, 0, 0]);
  });
});
