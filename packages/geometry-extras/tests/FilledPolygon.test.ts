import { describe, it, expect } from "vitest";
import { FilledPolygon } from "../src/FilledPolygon.js";
import { Vector3D } from "@small-world-machine/engine";

function assertNoNaN(poly: FilledPolygon, name: string): void {
  const data = poly.getGeometryData();
  expect(data.vertices.length).toBeGreaterThan(0);
  for (let i = 0; i < data.vertices.length; i++) {
    expect(Number.isFinite(data.vertices[i]), `${name} vertex[${i}] is not finite`).toBe(true);
  }
  if (data.normals) {
    for (let i = 0; i < data.normals.length; i++) {
      expect(Number.isFinite(data.normals[i]), `${name} normal[${i}] is not finite`).toBe(true);
    }
  }
  for (let i = 0; i < data.indices!.length; i++) {
    expect(Number.isInteger(data.indices![i]), `${name} index[${i}] is not an integer`).toBe(true);
  }
}

/** Signed area of a triangle projected onto `normal` (positive = CCW wrt `normal`). */
function signedTriArea3D(
  data: { vertices: ArrayLike<number> },
  a: number,
  b: number,
  c: number,
  normal: Vector3D,
): number {
  const ax = data.vertices[a * 3]!;
  const ay = data.vertices[a * 3 + 1]!;
  const az = data.vertices[a * 3 + 2]!;
  const abx = data.vertices[b * 3]! - ax;
  const aby = data.vertices[b * 3 + 1]! - ay;
  const abz = data.vertices[b * 3 + 2]! - az;
  const acx = data.vertices[c * 3]! - ax;
  const acy = data.vertices[c * 3 + 1]! - ay;
  const acz = data.vertices[c * 3 + 2]! - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  return (nx * normal.x + ny * normal.y + nz * normal.z) / 2;
}

function polygonArea(outer: Vector3D[], holes: Vector3D[][]): number {
  const ring = (pts: Vector3D[]): number => {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      const q = pts[(i + 1) % pts.length]!;
      s += p.x * q.y - q.x * p.y;
    }
    return Math.abs(s) / 2;
  };
  let area = ring(outer);
  for (const h of holes) area -= ring(h);
  return area;
}

function filledArea(poly: FilledPolygon): number {
  const data = poly.getGeometryData();
  let area = 0;
  for (let i = 0; i < data.indices!.length; i += 3) {
    const tri = signedTriArea3D(
      data,
      data.indices![i]!,
      data.indices![i + 1]!,
      data.indices![i + 2]!,
      poly.planeNormal,
    );
    expect(tri).toBeGreaterThan(-1e-6);
    area += tri;
  }
  return area;
}

describe("FilledPolygon", () => {
  it("triangulates a simple convex quad", () => {
    const poly = new FilledPolygon({
      outer: [
        new Vector3D(-1, -1, 0),
        new Vector3D(1, -1, 0),
        new Vector3D(1, 1, 0),
        new Vector3D(-1, 1, 0),
      ],
    });
    const data = poly.getGeometryData();
    expect(data.indices!.length).toBe(2 * 3);
    expect(filledArea(poly)).toBeCloseTo(polygonArea(poly.outer, []), 4);
    assertNoNaN(poly, "FilledPolygon(quad)");
  });

  it("triangulates a concave (L-shaped) polygon preserving area", () => {
    const outer = [
      new Vector3D(0, 0, 0),
      new Vector3D(2, 0, 0),
      new Vector3D(2, 1, 0),
      new Vector3D(1, 1, 0),
      new Vector3D(1, 2, 0),
      new Vector3D(0, 2, 0),
    ];
    const poly = new FilledPolygon({ outer });
    expect(filledArea(poly)).toBeCloseTo(polygonArea(outer, []), 4);
    assertNoNaN(poly, "FilledPolygon(L-shape)");
  });

  it("subtracts a hole from the outer ring preserving area", () => {
    const outer = [
      new Vector3D(0, 0, 0),
      new Vector3D(4, 0, 0),
      new Vector3D(4, 4, 0),
      new Vector3D(0, 4, 0),
    ];
    const hole = [
      new Vector3D(1, 1, 0),
      new Vector3D(3, 1, 0),
      new Vector3D(3, 3, 0),
      new Vector3D(1, 3, 0),
    ];
    const poly = new FilledPolygon({ outer, holes: [hole] });
    expect(filledArea(poly)).toBeCloseTo(polygonArea(outer, [hole]), 4);
    assertNoNaN(poly, "FilledPolygon(hole)");
  });

  it("handles multiple holes", () => {
    const outer = [
      new Vector3D(0, 0, 0),
      new Vector3D(10, 0, 0),
      new Vector3D(10, 10, 0),
      new Vector3D(0, 10, 0),
    ];
    const holeA = [
      new Vector3D(1, 1, 0),
      new Vector3D(3, 1, 0),
      new Vector3D(3, 3, 0),
      new Vector3D(1, 3, 0),
    ];
    const holeB = [
      new Vector3D(6, 6, 0),
      new Vector3D(8, 6, 0),
      new Vector3D(8, 8, 0),
      new Vector3D(6, 8, 0),
    ];
    const poly = new FilledPolygon({ outer, holes: [holeA, holeB] });
    expect(filledArea(poly)).toBeCloseTo(polygonArea(outer, [holeA, holeB]), 4);
    assertNoNaN(poly, "FilledPolygon(multi-hole)");
  });

  it("guards against degenerate outer rings and clears stale buffers on rebuild", () => {
    const poly = new FilledPolygon({
      outer: [new Vector3D(0, 0, 0), new Vector3D(2, 0, 0), new Vector3D(0, 2, 0)],
    });
    expect(poly.getGeometryData().vertices.length).toBeGreaterThan(0);

    poly.outer = [new Vector3D(0, 0, 0), new Vector3D(1, 1, 0)];
    poly.rebuild();
    const data = poly.getGeometryData();
    expect(data.vertices.length).toBe(0);
    expect(data.uvs?.length ?? 0).toBe(0);
    expect(data.normals?.length ?? 0).toBe(0);
    expect(data.indices).toBeUndefined();
    expect(data.wireframeIndices).toBeUndefined();
  });

  it("skips degenerate empty and 2-point holes without crashing", () => {
    const outer = [
      new Vector3D(0, 0, 0),
      new Vector3D(4, 0, 0),
      new Vector3D(4, 4, 0),
      new Vector3D(0, 4, 0),
    ];
    const poly = new FilledPolygon({
      outer,
      holes: [[], [new Vector3D(1, 1, 0), new Vector3D(2, 2, 0)]],
    });
    expect(filledArea(poly)).toBeCloseTo(polygonArea(outer, []), 4);
    assertNoNaN(poly, "FilledPolygon(degenerate holes)");
  });

  it("handles an occluded hole ordered left of a larger hole on a non-XY plane", () => {
    const outer = [
      new Vector3D(0, 0, 0),
      new Vector3D(10, 0, 0),
      new Vector3D(10, 0, -10),
      new Vector3D(0, 0, -10),
    ];
    const leftHole = [
      new Vector3D(4, 0, -4),
      new Vector3D(5.5, 0, -4),
      new Vector3D(5.5, 0, -6),
      new Vector3D(4, 0, -6),
    ];
    const rightBlockingHole = [
      new Vector3D(6.5, 0, -1),
      new Vector3D(8.5, 0, -1),
      new Vector3D(8.5, 0, -9),
      new Vector3D(6.5, 0, -9),
    ];
    const poly = new FilledPolygon({ outer, holes: [leftHole, rightBlockingHole] });
    const expectedArea = 100 - 1.5 * 2 - 2 * 8;
    expect(poly.planeNormal.y).toBeCloseTo(1, 5);
    expect(filledArea(poly)).toBeCloseTo(expectedArea, 4);
    assertNoNaN(poly, "FilledPolygon(occluded XZ holes)");
  });
});
