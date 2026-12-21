import { describe, it, expect } from "vitest";
import type { RenderManifest, Texture } from "@small-world-machine/engine";
import { MetalReliefScreenMaterial } from "../src/materials/MetalReliefScreenMaterial.js";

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

describe("MetalReliefScreenMaterial", () => {
  it("packs defaults, overrides, and diffuseMap into render manifest lanes without generic slots", () => {
    const defaultsManifest = new MetalReliefScreenMaterial().getRenderManifest();
    expect(readLane(defaultsManifest, "u_matParam0")).toEqual([1.5, 0.5, 24.0, 0.35]);
    expect(readLane(defaultsManifest, "u_matParam1")).toEqual([120.0, 1.2, 0.5, 0.0]);
    expect(readLane(defaultsManifest, "u_matParam2")).toEqual([0.0, 0.09, 0.95, 0.8]);
    expect(readLane(defaultsManifest, "u_matParam3")[0]).toBe(-1.0);

    const diffuse = fakeTexture();
    const mat = new MetalReliefScreenMaterial({
      diffuseMap: diffuse,
      reliefStrength: 2.2,
      paletteKnifeStrength: 0.9,
      paletteKnifeScale: 30.0,
      scratchIntensity: 0.7,
      scratchScale: 150.0,
      edgeGlintStrength: 1.8,
      wetRainStreaks: 0.85,
      wireMeshStrength: 0.4,
      targetHue: 0.1,
      hueTolerance: 0.15,
      desaturation: 0.85,
      rustStrength: 0.9,
      splitPosition: 0.45,
    });
    mat.time = 5.5;

    const manifest = mat.getRenderManifest();
    expect(manifest.shaderId).toBe("MetalReliefScreenMaterial");
    expect(manifest.textures["u_diffuseMap"]).toBe(diffuse);

    expect("u_styleA" in manifest.properties).toBe(false);
    expect("u_styleB" in manifest.properties).toBe(false);
    expect(manifest.properties["u_extraParams"]).toEqual([1.0, 0.0, 1.0, 1.0]);
    expect(manifest.properties["u_liquidParams"]).toEqual([0.0, 0.0, 0.0, 0.0]);

    expect(readLane(manifest, "u_matParam0")).toEqual([2.2, 0.9, 30.0, 0.7]);
    expect(readLane(manifest, "u_matParam1")).toEqual([150.0, 1.8, 0.85, 0.4]);
    expect(readLane(manifest, "u_matParam2")).toEqual([0.1, 0.15, 0.85, 0.9]);
    expect(readLane(manifest, "u_matParam3")[0]).toBe(0.45);
    expect(manifest.properties["u_time"]).toBe(5.5);

    // Zero-GC reuse and live parameter update.
    const lane3Ref = manifest.properties["u_matParam3"];
    mat.splitPosition = 0.7;
    const updated = mat.getRenderManifest();
    expect(updated).toBe(manifest);
    expect(updated.properties["u_matParam3"]).toBe(lane3Ref);
    expect(readLane(updated, "u_matParam3")[0]).toBe(0.7);
  });

  it("clones cleanly without sharing render manifest, lane buffers, or color", () => {
    const original = new MetalReliefScreenMaterial({ splitPosition: 0.35 });
    const origManifest = original.getRenderManifest();

    const clone = original.clone();
    expect(clone).toBeInstanceOf(MetalReliefScreenMaterial);
    if (!(clone instanceof MetalReliefScreenMaterial)) return;

    expect(clone.uuid).not.toBe(original.uuid);
    expect(clone.splitPosition).toBe(0.35);

    const cloneManifest = clone.getRenderManifest();
    expect(cloneManifest).not.toBe(origManifest);
    expect(cloneManifest.properties["u_matParam3"]).not.toBe(
      origManifest.properties["u_matParam3"],
    );

    clone.splitPosition = 0.8;
    clone.color.g = 0.1;
    clone.getRenderManifest();

    expect(original.splitPosition).toBe(0.35);
    expect(original.color.g).toBe(1.0);
    expect(readLane(origManifest, "u_matParam3")[0]).toBe(0.35);
  });

  it("provides valid shader definitions and texture layout for all three API tiers", () => {
    const def = new MetalReliefScreenMaterial().getShaderDefinition();
    expect(def.id).toBe("MetalReliefScreenMaterial");
    expect(def.sources.glsl300?.fs).toBeDefined();
    expect(def.sources.glsl100?.fs).toBeDefined();
    expect(def.sources.wgsl).toContain("fs(i: Out)");
    expect(def.layout.textures).toHaveProperty("u_diffuseMap");
  });
});
