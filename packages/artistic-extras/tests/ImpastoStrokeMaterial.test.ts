import { describe, it, expect } from "vitest";
import type { RenderManifest, Texture } from "@small-world-machine/engine";
import { ImpastoStrokeMaterial } from "../src/materials/ImpastoStrokeMaterial.js";

function fakeTexture(width: number, height: number): Texture {
  return {
    image: { width, height },
    offset: { x: 0, y: 0 },
    repeat: { x: 1, y: 1 },
  } as unknown as Texture;
}

function readLane(manifest: RenderManifest, lane: `u_matParam${number}`): readonly number[] {
  const value: unknown = manifest.properties[lane];
  expect(Array.isArray(value)).toBe(true);
  if (!Array.isArray(value)) return [];
  expect(value).toHaveLength(4);
  return value.map((v) => Number(v));
}

describe("ImpastoStrokeMaterial", () => {
  it("reuses the fixed material texture slots for its three layers", () => {
    const paint = fakeTexture(512, 384);
    const dir = fakeTexture(512, 384);
    const base = fakeTexture(512, 384);
    const mat = new ImpastoStrokeMaterial({ paintMap: paint, dirMap: dir, baseMap: base });

    const manifest = mat.getRenderManifest();
    expect(manifest.shaderId).toBe("ImpastoStrokeMaterial");
    expect(manifest.textures["u_diffuseMap"]).toBe(paint);
    expect(manifest.textures["u_emissiveMap"]).toBe(dir);
    expect(manifest.textures["u_aoMap"]).toBe(base);
  });

  it("packs defaults, overrides, and paint resolution reciprocal into manifest lanes without generic slots", () => {
    const defaultsMat = new ImpastoStrokeMaterial({ paintMap: fakeTexture(200, 100) });
    const defaultsManifest = defaultsMat.getRenderManifest();
    expect(readLane(defaultsManifest, "u_matParam0")).toEqual([1.0, 0.28, 0.9, 0.92]);
    expect(readLane(defaultsManifest, "u_matParam1")).toEqual([1 / 200, 1 / 100, 0, 0]);
    expect(readLane(defaultsManifest, "u_matParam2").slice(0, 3)).toEqual([0.4, 0.7, 0.5]);

    const inputLight: [number, number, number] = [-0.5, 0.6, 0.8];
    const mat = new ImpastoStrokeMaterial({
      paintMap: fakeTexture(1024, 768),
      dirMap: fakeTexture(1024, 768),
      baseMap: fakeTexture(1024, 768),
      brushRelief: 1.4,
      smearDistance: 0.5,
      edgeLift: 1.2,
      paintOpacity: 0.8,
      lightDirection: inputLight,
      metallic: 0.7,
      roughness: 0.35,
    });
    inputLight[0] = 99;
    mat.time = 3.25;

    const manifest = mat.getRenderManifest();
    expect("u_styleA" in manifest.properties).toBe(false);
    expect("u_styleB" in manifest.properties).toBe(false);
    expect(manifest.properties["u_extraParams"]).toEqual([1.0, 0.0, 1.0, 1.0]);
    expect(manifest.properties["u_liquidParams"]).toEqual([0.0, 0.0, 0.0, 0.0]);
    expect(readLane(manifest, "u_matParam0")).toEqual([1.4, 0.5, 1.2, 0.8]);
    const texel = readLane(manifest, "u_matParam1");
    expect(texel[0]).toBeCloseTo(1 / 1024, 9);
    expect(texel[1]).toBeCloseTo(1 / 768, 9);
    expect(readLane(manifest, "u_matParam2").slice(0, 3)).toEqual([-0.5, 0.6, 0.8]);

    expect(manifest.properties["u_metallic"]).toBe(0.7);
    expect(manifest.properties["u_roughness"]).toBe(0.35);
    expect(manifest.properties["u_time"]).toBe(3.25);

    // Zero-GC reuse and live resize update.
    const lane0Ref = manifest.properties["u_matParam0"];
    const lane1Ref = manifest.properties["u_matParam1"];
    mat.brushRelief = 0.25;
    mat.paintMap = fakeTexture(512, 256);
    const updated = mat.getRenderManifest();
    expect(updated).toBe(manifest);
    expect(updated.properties["u_matParam0"]).toBe(lane0Ref);
    expect(updated.properties["u_matParam1"]).toBe(lane1Ref);
    expect(readLane(updated, "u_matParam0")[0]).toBe(0.25);
    expect(readLane(updated, "u_matParam1").slice(0, 2)).toEqual([1 / 512, 1 / 256]);
  });

  it("fails fast when paintMap is missing or unsized, and recovers with valid values", () => {
    const mat = new ImpastoStrokeMaterial();
    expect(() => mat.getRenderManifest()).toThrow(/paintMap/);

    for (const [w, h] of [
      [0, 128],
      [128, 0],
      [-10, 128],
      [Number.NaN, 128],
    ] as const) {
      mat.paintMap = fakeTexture(w, h);
      expect(() => mat.getRenderManifest()).toThrow(/paintMap/);
    }

    const recovered = fakeTexture(256, 128);
    mat.paintMap = recovered;
    const manifest = mat.getRenderManifest();
    expect(manifest.textures["u_diffuseMap"]).toBe(recovered);
    expect(readLane(manifest, "u_matParam1")).toEqual([1 / 256, 1 / 128, 0, 0]);
  });

  it("clones cleanly without sharing render manifest, lanes, lightDirection, or color", () => {
    const original = new ImpastoStrokeMaterial({
      paintMap: fakeTexture(256, 256),
      brushRelief: 1.5,
      lightDirection: [0.2, 0.9, 0.3],
    });
    const origManifest = original.getRenderManifest();

    const clone = original.clone();
    expect(clone).toBeInstanceOf(ImpastoStrokeMaterial);
    if (!(clone instanceof ImpastoStrokeMaterial)) return;

    expect(clone.uuid).not.toBe(original.uuid);
    expect(clone.brushRelief).toBe(1.5);

    const cloneManifest = clone.getRenderManifest();
    expect(cloneManifest).not.toBe(origManifest);
    expect(cloneManifest.properties["u_matParam0"]).not.toBe(
      origManifest.properties["u_matParam0"],
    );

    clone.brushRelief = 0.2;
    clone.lightDirection[0] = -1.0;
    clone.color.r = 0.1;
    clone.getRenderManifest();

    expect(original.brushRelief).toBe(1.5);
    expect(original.lightDirection[0]).toBe(0.2);
    expect(original.color.r).toBe(1.0);
    expect(readLane(origManifest, "u_matParam0")[0]).toBe(1.5);
    expect(readLane(origManifest, "u_matParam2")[0]).toBe(0.2);
  });

  it("provides valid shader definitions for all three API tiers", () => {
    const mat = new ImpastoStrokeMaterial();
    const def = mat.getShaderDefinition();

    expect(def.id).toBe("ImpastoStrokeMaterial");
    expect(def.sources.glsl300?.fs).toContain("u_emissiveMap");
    expect(def.sources.glsl100?.fs).toContain("u_emissiveMap");
    expect(def.sources.wgsl).toContain("u_emissiveMap");
    expect(def.layout.textures).toHaveProperty("u_diffuseMap");
    expect(def.layout.textures).toHaveProperty("u_emissiveMap");
    expect(def.layout.textures).toHaveProperty("u_aoMap");
  });
});
