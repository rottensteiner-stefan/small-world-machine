import { describe, it, expect } from "vitest";
import { Color, type RenderManifest, type Texture } from "@small-world-machine/engine";
import { MetalReliefMaterial } from "../src/materials/MetalReliefMaterial.js";

function readLane(manifest: RenderManifest, lane: `u_matParam${number}`): readonly number[] {
  const value: unknown = manifest.properties[lane];
  expect(Array.isArray(value)).toBe(true);
  if (!Array.isArray(value)) return [];
  expect(value).toHaveLength(4);
  return value.map((v) => Number(v));
}

function fakeTexture(): Texture {
  return {
    image: { width: 64, height: 64 },
    offset: { x: 0, y: 0 },
    repeat: { x: 1, y: 1 },
  } as unknown as Texture;
}

describe("MetalReliefMaterial", () => {
  it("packs defaults, overrides, and diffuseMap into render manifest lanes without generic slots", () => {
    const defaultsManifest = new MetalReliefMaterial().getRenderManifest();
    expect(readLane(defaultsManifest, "u_matParam0")).toEqual([0.6, 12.0, 0.35, 80.0]);
    expect(readLane(defaultsManifest, "u_matParam1")).toEqual([0.8, 0.0, 40.0, 0.4]);
    expect(readLane(defaultsManifest, "u_matParam2")).toEqual([0.0, 0.09, 0.95, 0.75]);
    expect(readLane(defaultsManifest, "u_matParam3").slice(0, 3)).toEqual([0.4, 0.8, 0.5]);

    const diffuse = fakeTexture();
    const inputLight: [number, number, number] = [-0.3, 0.7, 0.6];
    const mat = new MetalReliefMaterial({
      color: new Color(0.9, 0.2, 0.2),
      diffuseMap: diffuse,
      paletteKnifeStrength: 1.2,
      paletteKnifeScale: 20.0,
      scratchIntensity: 0.6,
      scratchScale: 100.0,
      edgeBevelStrength: 1.5,
      wireMeshStrength: 0.5,
      wireMeshScale: 50.0,
      wetRainStreaks: 0.8,
      colorPopTargetHue: 0.05,
      colorPopTolerance: 0.12,
      colorPopDesaturation: 0.9,
      rustStrength: 0.85,
      lightDirection: inputLight,
      metallic: 0.65,
      roughness: 0.45,
    });
    inputLight[0] = 42;
    mat.time = 4.2;

    const manifest = mat.getRenderManifest();
    expect(manifest.shaderId).toBe("MetalReliefMaterial");
    expect(manifest.textures["u_diffuseMap"]).toBe(diffuse);

    expect("u_styleA" in manifest.properties).toBe(false);
    expect("u_styleB" in manifest.properties).toBe(false);
    expect(manifest.properties["u_extraParams"]).toEqual([1.0, 0.0, 1.0, 1.0]);
    expect(manifest.properties["u_liquidParams"]).toEqual([0.0, 0.0, 0.0, 0.0]);

    expect(readLane(manifest, "u_matParam0")).toEqual([1.2, 20.0, 0.6, 100.0]);
    expect(readLane(manifest, "u_matParam1")).toEqual([1.5, 0.5, 50.0, 0.8]);
    expect(readLane(manifest, "u_matParam2")).toEqual([0.05, 0.12, 0.9, 0.85]);
    expect(readLane(manifest, "u_matParam3").slice(0, 3)).toEqual([-0.3, 0.7, 0.6]);

    expect(manifest.properties["u_metallic"]).toBe(0.65);
    expect(manifest.properties["u_roughness"]).toBe(0.45);
    expect(manifest.properties["u_time"]).toBe(4.2);

    // Zero-GC reuse and live parameter update.
    const lane0Ref = manifest.properties["u_matParam0"];
    mat.paletteKnifeStrength = 0.25;
    const updated = mat.getRenderManifest();
    expect(updated).toBe(manifest);
    expect(updated.properties["u_matParam0"]).toBe(lane0Ref);
    expect(readLane(updated, "u_matParam0")[0]).toBe(0.25);
  });

  it("provides valid shader definitions and texture layout for all three API tiers", () => {
    const def = new MetalReliefMaterial().getShaderDefinition();
    expect(def.id).toBe("MetalReliefMaterial");
    expect(def.sources.glsl300?.fs).toBeDefined();
    expect(def.sources.glsl100?.fs).toBeDefined();
    expect(def.sources.wgsl).toContain("fs(i: Out)");
    expect(def.layout.textures).toHaveProperty("u_diffuseMap");
  });

  it("clones cleanly without sharing render manifest, lane buffers, lightDirection, or color", () => {
    const original = new MetalReliefMaterial({
      paletteKnifeStrength: 1.1,
      lightDirection: [0.4, 0.8, 0.5],
    });
    const origManifest = original.getRenderManifest();

    const clone = original.clone();
    expect(clone).toBeInstanceOf(MetalReliefMaterial);
    if (!(clone instanceof MetalReliefMaterial)) return;

    expect(clone.uuid).not.toBe(original.uuid);
    expect(clone.paletteKnifeStrength).toBe(1.1);

    const cloneManifest = clone.getRenderManifest();
    expect(cloneManifest).not.toBe(origManifest);
    expect(cloneManifest.properties["u_matParam0"]).not.toBe(
      origManifest.properties["u_matParam0"],
    );

    clone.paletteKnifeStrength = 0.3;
    clone.lightDirection[0] = -0.9;
    clone.color.r = 0.2;
    clone.getRenderManifest();

    expect(original.paletteKnifeStrength).toBe(1.1);
    expect(original.lightDirection[0]).toBe(0.4);
    expect(original.color.r).toBe(1.0);
    expect(readLane(origManifest, "u_matParam0")[0]).toBe(1.1);
    expect(readLane(origManifest, "u_matParam3")[0]).toBe(0.4);
  });
});
