import { describe, it, expect } from "vitest";
import { Supershape } from "../src/Supershape.js";

function assertNoNaN(geom: Supershape, name: string): void {
  const data = geom.getGeometryData();
  for (let i = 0; i < data.vertices.length; i++) {
    expect(Number.isFinite(data.vertices[i]), `${name} vertex[${i}] is not finite`).toBe(true);
  }
  if (data.normals) {
    for (let i = 0; i < data.normals.length; i++) {
      expect(Number.isFinite(data.normals[i]), `${name} normal[${i}] is not finite`).toBe(true);
    }
  }
  if (data.indices) {
    for (let i = 0; i < data.indices.length; i++) {
      expect(Number.isInteger(data.indices[i]), `${name} index[${i}] is not an integer`).toBe(true);
    }
  }
}

describe("Supershape", () => {
  it("generates a watertight grid with the expected vertex/index counts", () => {
    const shape = new Supershape({ longitudeSegments: 8, latitudeSegments: 4 });
    const data = shape.getGeometryData();
    expect(data.vertices.length).toBe((8 + 1) * (4 + 1) * 3);
    expect(data.indices?.length).toBe(8 * 4 * 6);
  });

  it("falls back to defaults for an empty options object", () => {
    const shape = new Supershape();
    assertNoNaN(shape, "Supershape(defaults)");
  });

  it("guards against NaN on degenerate exponents and zero segments", () => {
    const shape = new Supershape({
      radius: 0,
      longitudeSegments: 0,
      latitudeSegments: 0,
      longitude: { m: 0, n1: 0, n2: 0, n3: 0, a: 0, b: 0 },
      latitude: { m: 0, n1: 0, n2: 0, n3: 0, a: 0, b: 0 },
    });
    assertNoNaN(shape, "Supershape(degenerate)");
  });

  it("produces a finite bounding volume matching the shape radius", () => {
    const shape = new Supershape({ radius: 2 });
    const aabb = shape.getBoundingVolume().getAabb();
    expect(Number.isFinite(aabb.min.x)).toBe(true);
    expect(Number.isFinite(aabb.min.y)).toBe(true);
    expect(Number.isFinite(aabb.min.z)).toBe(true);
    expect(Number.isFinite(aabb.max.x)).toBe(true);
    expect(Number.isFinite(aabb.max.y)).toBe(true);
    expect(Number.isFinite(aabb.max.z)).toBe(true);
    expect(aabb.max.x).toBeGreaterThan(aabb.min.x);
    expect(aabb.max.y).toBeGreaterThan(aabb.min.y);
    expect(aabb.max.z).toBeGreaterThan(aabb.min.z);
    expect(aabb.max.y).toBeLessThanOrEqual(2.001);
    expect(aabb.min.y).toBeGreaterThanOrEqual(-2.001);
  });

  it("guards against Infinity radius overflow producing 0*Infinity NaN at poles", () => {
    const shape = new Supershape({
      longitude: { m: 4, n1: 0.0001, n2: 2, n3: 2, a: 2, b: 2 },
      latitude: { m: 4, n1: 0.0001, n2: 2, n3: 2, a: 2, b: 2 },
      longitudeSegments: 16,
      latitudeSegments: 8,
    });
    assertNoNaN(shape, "Supershape(tiny n1 overflow)");
  });

  it("emits valid grid wireframe indices", () => {
    const shape = new Supershape({ longitudeSegments: 6, latitudeSegments: 4 });
    const data = shape.getGeometryData();
    const wf = data.wireframeIndices!;
    expect(wf.length).toBe(((4 + 1) * 6 + (6 + 1) * 4) * 2);
    const maxVertex = (6 + 1) * (4 + 1) - 1;
    for (let i = 0; i < wf.length; i++) {
      expect(wf[i]!).toBeGreaterThanOrEqual(0);
      expect(wf[i]!).toBeLessThanOrEqual(maxVertex);
    }
  });
});
