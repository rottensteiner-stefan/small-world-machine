import { describe, it, expect } from "vitest";
import { Lathe } from "../src/Lathe.js";
import { Vector3D } from "@small-world-machine/engine";

function assertNoNaN(geom: Lathe, name: string): void {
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

describe("Lathe", () => {
  it("revolves a profile into an indexed cylinder-like grid", () => {
    const profile = [new Vector3D(1, 0, 0), new Vector3D(1, 1, 0)];
    const lathe = new Lathe({ profile, segments: 24 });
    const data = lathe.getGeometryData();
    expect(data.vertices.length).toBe((24 + 1) * 2 * 3);
    expect(data.indices?.length).toBe(24 * 1 * 6);
    assertNoNaN(lathe, "Lathe(cylinder)");
  });

  it("falls back to the default hourglass profile for an empty options object", () => {
    const lathe = new Lathe();
    assertNoNaN(lathe, "Lathe(defaults)");
  });

  it("does not create wrap-around edges for a partial arc", () => {
    const profile = [new Vector3D(1, 0, 0), new Vector3D(1, 1, 0)];
    const lathe = new Lathe({ profile, segments: 8, arcAngle: Math.PI });
    const data = lathe.getGeometryData();
    expect(data.vertices.length).toBe((8 + 1) * 2 * 3);
    expect(data.indices?.length).toBe(8 * 1 * 6);
    assertNoNaN(lathe, "Lathe(partial arc)");
  });

  it("handles degenerate profiles without NaN", () => {
    const lathe = new Lathe({ profile: [], segments: 0 });
    const data = lathe.getGeometryData();
    expect(data.vertices.length).toBe(0);
    assertNoNaN(lathe, "Lathe(empty profile)");
  });

  it("clamps segment counts to valid ranges and guards NaN options", () => {
    const profile = [new Vector3D(0.5, 0, 0), new Vector3D(0.4, 1, 0)];
    const lathe = new Lathe({ profile, segments: 0 });
    expect(lathe.segments).toBe(3);
    assertNoNaN(lathe, "Lathe(clamped segments)");

    const withNaN = new Lathe({
      profile,
      segments: Number.NaN,
      startAngle: Number.NaN,
      arcAngle: Number.NaN,
    });
    expect(withNaN.segments).toBe(32);
    expect(withNaN.startAngle).toBe(0);
    assertNoNaN(withNaN, "Lathe(NaN options)");
  });

  it("emits outward-facing winding and radial normals", () => {
    const profile = [new Vector3D(1, 0, 0), new Vector3D(1, 1, 0)];
    const lathe = new Lathe({ profile, segments: 16 });
    const data = lathe.getGeometryData();
    const normals = data.normals!;
    for (let i = 0; i < data.vertices.length; i += 3) {
      const vx = data.vertices[i]!;
      const vz = data.vertices[i + 2]!;
      const radialDot = vx * normals[i]! + vz * normals[i + 2]!;
      expect(radialDot).toBeGreaterThan(0.95);
    }
  });

  it("uses seamless column count and uniform U steps when closed", () => {
    const profile = [new Vector3D(1, 0, 0), new Vector3D(1, 1, 0)];
    const lathe = new Lathe({ profile, segments: 8, closed: true });
    const data = lathe.getGeometryData();
    expect(data.vertices.length).toBe(8 * 2 * 3);
    expect(data.uvs).toBeDefined();
    if (!data.uvs) return;
    expect(data.uvs[2 * 2]).toBeCloseTo(1 / 8, 6);
    expect(data.uvs[7 * 2 * 2]).toBeCloseTo(7 / 8, 6);
    assertNoNaN(lathe, "Lathe(closed)");
  });

  it("clears stale buffers when rebuilt with a degenerate profile", () => {
    const lathe = new Lathe({
      profile: [new Vector3D(1, 0, 0), new Vector3D(1, 1, 0)],
      segments: 8,
    });
    expect(lathe.getGeometryData().vertices.length).toBeGreaterThan(0);
    lathe.profile = [new Vector3D(1, 0, 0)];
    lathe.rebuild();
    const data = lathe.getGeometryData();
    expect(data.vertices.length).toBe(0);
    expect(data.uvs?.length ?? 0).toBe(0);
    expect(data.normals?.length ?? 0).toBe(0);
    expect(data.indices).toBeUndefined();
    expect(data.wireframeIndices).toBeUndefined();
  });
});
