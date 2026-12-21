import { describe, expect, it } from "vitest";
import {
  Object3D,
  type GeometryDataInterface,
  type StandardMaterial,
} from "@small-world-machine/engine";
import {
  collectVegetationParts,
  mergeVegetationParts,
  type VegetationPart,
} from "../src/species/VegetationSpecies.js";

function part(name: string, offsetY: number, color: [number, number, number]): VegetationPart {
  const geometry = {
    vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
  } as unknown as GeometryDataInterface;
  const material = {
    color: { r: color[0], g: color[1], b: color[2] },
  } as unknown as StandardMaterial;
  return { name, geometry, material, offsetY };
}

describe("mergeVegetationParts", () => {
  it("bakes offsetY, offsets indices per part and keeps part-major order", () => {
    const geo = mergeVegetationParts([
      part("trunk", 0, [0.5, 0.3, 0.1]),
      part("leaves", 2, [0.2, 0.6, 0.2]),
    ]);
    expect(geo.vertices.length).toBe(18);
    expect(geo.vertices[9 + 1]).toBe(2); // second part, first vertex y = 0 + offsetY 2
    expect(Array.from(geo.indices!)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(geo.materialLayers).toBeUndefined();
  });

  it("without a manifest: linear part colour + green-dominant foliage mask", () => {
    const geo = mergeVegetationParts([
      part("trunk", 0, [0.5, 0.3, 0.1]),
      part("leaves", 0, [0.2, 0.6, 0.2]),
    ]);
    expect(geo.colors![3]).toBe(0);
    expect(geo.colors![3 * 4 + 3]).toBe(1);
    expect(geo.colors![0]).toBeLessThan(0.5); // sRGB 0.5 -> linear ~0.21
  });

  it("with a manifest: white albedo, sidecar foliage mask and part-ordinal material layers", () => {
    const manifest = {
      stem: "t",
      layers: [
        { albedo: "a.jpg", foliage: 0 },
        { albedo: "b.png", foliage: 1, cutout: true },
      ],
    };
    const geo = mergeVegetationParts(
      [part("wood", 0, [0.5, 0.3, 0.1]), part("leaf", 0, [0.5, 0.3, 0.1])],
      manifest,
    );
    expect(Array.from(geo.colors!.subarray(0, 4))).toEqual([1, 1, 1, 0]);
    expect(geo.colors![3 * 4 + 3]).toBe(1);
    expect(Array.from(geo.materialLayers!)).toEqual([0, 0, 0, 1, 1, 1]);
  });

  it("collects parts in DFS order with world-Y offset relative to root", () => {
    const root = new Object3D("Tree");
    root.setPosition(0, 5, 0);
    const trunk = new Object3D("Trunk");
    trunk.setPosition(0, 1, 0);
    trunk.geometry = part("trunk", 0, [0.5, 0.3, 0.1]).geometry;
    trunk.material = part("trunk", 0, [0.5, 0.3, 0.1]).material;
    const crown = new Object3D("Crown");
    crown.setPosition(0, 3, 0);
    crown.geometry = part("crown", 0, [0.2, 0.6, 0.2]).geometry;
    crown.material = part("crown", 0, [0.2, 0.6, 0.2]).material;
    trunk.add(crown);
    root.add(trunk);

    const collected = collectVegetationParts(root);
    expect(collected.map((p) => p.name)).toEqual(["Trunk", "Crown"]);
    expect(collected[0]!.offsetY).toBeCloseTo(1, 5);
    expect(collected[1]!.offsetY).toBeCloseTo(4, 5);
  });

  it("rejects parts without indices instead of crashing mid-merge", () => {
    const indexed = part("trunk", 0, [0.5, 0.3, 0.1]);
    const nonIndexed: VegetationPart = {
      name: "loose",
      geometry: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      } as unknown as GeometryDataInterface,
      material: indexed.material,
      offsetY: 0,
    };
    expect(() => mergeVegetationParts([indexed, nonIndexed])).toThrow();
  });
});
