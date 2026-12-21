import { describe, it, expect } from "vitest";
import { TorusKnot } from "../src/TorusKnot.js";

function assertNoNaN(geom: TorusKnot, name: string): void {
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

describe("TorusKnot", () => {
  it("generates a tube grid with the expected vertex/index counts", () => {
    const knot = new TorusKnot({ tubularSegments: 16, radialSegments: 6 });
    const data = knot.getGeometryData();
    expect(data.vertices.length).toBe((16 + 1) * (6 + 1) * 3);
    expect(data.indices?.length).toBe(16 * 6 * 6);
  });

  it("falls back to defaults for an empty options object", () => {
    const knot = new TorusKnot();
    assertNoNaN(knot, "TorusKnot(defaults)");
  });

  it("guards against NaN on degenerate radii and zero segments", () => {
    const knot = new TorusKnot({
      radius: 0,
      tube: 0,
      p: 0,
      q: 0,
      tubularSegments: 0,
      radialSegments: 0,
    });
    assertNoNaN(knot, "TorusKnot(degenerate)");
  });

  it("closes an unknotted loop when p=1, q=1 with outward-facing winding", () => {
    const tubularSegments = 32;
    const radialSegments = 8;
    const cols = radialSegments + 1;
    const knot = new TorusKnot({
      p: 1,
      q: 1,
      radius: 1,
      tube: 0.25,
      tubularSegments,
      radialSegments,
    });
    const data = knot.getGeometryData();
    assertNoNaN(knot, "TorusKnot(1,1)");

    // Seam closure: final ring coincides with initial ring.
    const lastOffset = tubularSegments * cols;
    for (let j = 0; j < cols; j++) {
      expect(data.vertices[(lastOffset + j) * 3]).toBeCloseTo(data.vertices[j * 3]!, 4);
      expect(data.vertices[(lastOffset + j) * 3 + 1]).toBeCloseTo(data.vertices[j * 3 + 1]!, 4);
      expect(data.vertices[(lastOffset + j) * 3 + 2]).toBeCloseTo(data.vertices[j * 3 + 2]!, 4);
    }

    // Outward winding: every vertex normal points away from the ring centerline.
    expect(data.normals).toBeDefined();
    if (!data.normals) return;
    const normals = data.normals;
    for (let i = 0; i <= tubularSegments; i++) {
      const u = (i / tubularSegments) * Math.PI * 2;
      const cx = (2 + Math.cos(u)) * 0.5 * Math.cos(u);
      const cy = Math.sin(u) * 0.5;
      const cz = (2 + Math.cos(u)) * 0.5 * Math.sin(u);
      for (let j = 0; j <= radialSegments; j++) {
        const idx = (i * cols + j) * 3;
        const dx = data.vertices[idx]! - cx;
        const dy = data.vertices[idx + 1]! - cy;
        const dz = data.vertices[idx + 2]! - cz;
        const dot = dx * normals[idx]! + dy * normals[idx + 1]! + dz * normals[idx + 2]!;
        expect(dot).toBeGreaterThan(0);
      }
    }
  });
});
