import { describe, it, expect } from "vitest";
import { PlatonicSolid } from "../src/PlatonicSolid.js";

function assertNoNaN(geom: PlatonicSolid, name: string): void {
  const data = geom.getGeometryData();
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

/** Checks that a solid is closed, consistently CCW outward-wound, and has no unpaired edges. */
function assertClosedOutwardManifold(solid: PlatonicSolid, name: string): void {
  const data = solid.getGeometryData();
  const v = data.vertices;
  const idx = data.indices!;
  const directedEdges = new Map<string, number>();

  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i]!;
    const b = idx[i + 1]!;
    const c = idx[i + 2]!;
    const ax = v[a * 3]!,
      ay = v[a * 3 + 1]!,
      az = v[a * 3 + 2]!;
    const abx = v[b * 3]! - ax,
      aby = v[b * 3 + 1]! - ay,
      abz = v[b * 3 + 2]! - az;
    const acx = v[c * 3]! - ax,
      acy = v[c * 3 + 1]! - ay,
      acz = v[c * 3 + 2]! - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const cx = (ax + v[b * 3]! + v[c * 3]!) / 3;
    const cy = (ay + v[b * 3 + 1]! + v[c * 3 + 1]!) / 3;
    const cz = (az + v[b * 3 + 2]! + v[c * 3 + 2]!) / 3;
    expect(nx * cx + ny * cy + nz * cz, `${name} tri ${i / 3} faces inward`).toBeGreaterThan(0);

    for (const [u, w] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = `${u}->${w}`;
      directedEdges.set(key, (directedEdges.get(key) ?? 0) + 1);
    }
  }

  for (const [key, count] of directedEdges.entries()) {
    const [u, w] = key.split("->");
    expect(count, `${name} duplicate directed edge ${key}`).toBe(1);
    expect(directedEdges.get(`${w}->${u}`), `${name} unpaired edge ${key}`).toBe(1);
  }
}

describe("PlatonicSolid", () => {
  it("generates an icosahedron with the expected triangle count", () => {
    const solid = new PlatonicSolid({ solid: "icosahedron" });
    const data = solid.getGeometryData();
    expect(data.indices!.length).toBe(20 * 3);
    assertNoNaN(solid, "PlatonicSolid(icosahedron)");
  });

  it("generates a dodecahedron from the dual construction (12 pentagonal faces)", () => {
    const solid = new PlatonicSolid({ solid: "dodecahedron" });
    const data = solid.getGeometryData();
    // 12 pentagons, each triangulated as a fan of 3 triangles.
    expect(data.indices!.length).toBe(12 * 3 * 3);
    assertNoNaN(solid, "PlatonicSolid(dodecahedron)");
  });

  it("normalizes dodecahedron vertices onto the circumscribed sphere", () => {
    const radius = 2.5;
    const solid = new PlatonicSolid({ solid: "dodecahedron", radius });
    const data = solid.getGeometryData();
    for (let i = 0; i < data.vertices.length; i += 3) {
      const len = Math.hypot(data.vertices[i]!, data.vertices[i + 1]!, data.vertices[i + 2]!);
      expect(len).toBeCloseTo(radius, 4);
    }
  });

  it("refines a tetrahedron into a geodetic sphere via subdivision", () => {
    const solid = new PlatonicSolid({ solid: "tetrahedron", detail: 2 });
    const data = solid.getGeometryData();
    // 4 faces * 4^2 after two subdivision rounds.
    expect(data.indices!.length).toBe(4 * 4 * 4 * 3);
    expect(data.vertices.length).toBeGreaterThan(0);
    assertNoNaN(solid, "PlatonicSolid(tetrahedron, detail 2)");
  });

  it("falls back to sensible defaults for an empty options object", () => {
    const solid = new PlatonicSolid();
    expect(solid.solid).toBe("icosahedron");
    assertNoNaN(solid, "PlatonicSolid(defaults)");
  });

  it("guards against degenerate radii", () => {
    const solid = new PlatonicSolid({ solid: "octahedron", radius: 0, detail: 0 });
    assertNoNaN(solid, "PlatonicSolid(octahedron, radius 0)");
  });

  it.each(["tetrahedron", "octahedron", "icosahedron", "dodecahedron"] as const)(
    "builds %s as a closed outward-wound manifold",
    (kind) => {
      const solid = new PlatonicSolid({ solid: kind, radius: 1.5, detail: 0 });
      assertNoNaN(solid, `PlatonicSolid(${kind})`);
      assertClosedOutwardManifold(solid, kind);
    },
  );

  it("subdivides a dodecahedron without dropping pentagon vertices", () => {
    const radius = 2;
    const solid = new PlatonicSolid({ solid: "dodecahedron", radius, detail: 1 });
    const data = solid.getGeometryData();
    // 12 pentagons -> 36 fan triangles -> 36 * 4 subdivided triangles.
    expect(data.indices!.length).toBe(12 * 3 * 4 * 3);
    assertNoNaN(solid, "PlatonicSolid(dodecahedron, detail 1)");
    assertClosedOutwardManifold(solid, "dodecahedron(detail 1)");
    for (let i = 0; i < data.vertices.length; i += 3) {
      expect(
        Math.hypot(data.vertices[i]!, data.vertices[i + 1]!, data.vertices[i + 2]!),
      ).toBeCloseTo(radius, 4);
    }
  });
});
