import { describe, it, expect } from "vitest";
import { CustomShaderMaterial, Texture, TextureArray } from "../../../src/index.js";
import { ShaderFlag } from "../../../src/enums/ShaderFlag.js";
import { resolveManifestFlags } from "../../../src/renderers/shaders/RenderManifest.js";

function makeMaterial(): CustomShaderMaterial {
  return new CustomShaderMaterial({
    sources: { wgsl: "fn test() {}" },
    layout: { uniforms: {}, textures: {} },
  });
}

describe("CustomShaderMaterial compile flags", () => {
  it("derives USE_*_MAP flags from the assigned textures", () => {
    const mat = makeMaterial();
    mat.setTexture("u_emissiveMap", Texture.empty());
    mat.setTexture("u_normalMap", Texture.empty());
    mat.setTexture("u_aoMap", undefined);
    expect(mat.getRenderManifest().flags).toEqual(["USE_EMISSIVE_MAP", "USE_NORMAL_MAP"]);
  });

  it("keeps the flags array reference while unchanged and publishes a NEW array when the flags change", () => {
    const mat = makeMaterial();
    mat.setTexture("u_emissiveMap", Texture.empty());
    const first = mat.getRenderManifest().flags;
    expect(mat.getRenderManifest().flags).toBe(first);

    mat.setTexture("u_emissiveMap", undefined);
    const second = mat.getRenderManifest();
    expect(second.flags).not.toBe(first);
    expect(second.flags).toEqual([]);
    // The previously published array is never mutated (resolveManifestFlags caches derived arrays by identity).
    expect(first).toEqual(["USE_EMISSIVE_MAP"]);
  });

  it("does not hand a stale cached resolveManifestFlags variant to a changed flag set", () => {
    const mat = new CustomShaderMaterial({
      sources: { wgsl: "fn test() {}" },
      layout: { uniforms: {}, textures: {} },
      flags: [ShaderFlag.RAMP_LUT],
    });
    mat.setTexture("u_emissiveMap", Texture.empty());
    const before = resolveManifestFlags(mat.getRenderManifest().flags, true);
    expect(before).toEqual(["USE_EMISSIVE_MAP"]);

    mat.setTexture("u_normalMap", Texture.empty());
    const after = resolveManifestFlags(mat.getRenderManifest().flags, true);
    expect(after).toContain("USE_NORMAL_MAP");
    expect(after).toContain("USE_EMISSIVE_MAP");
    expect(after).not.toContain(ShaderFlag.RAMP_LUT);
  });

  it("adds the explicitly requested flags after the texture-derived ones", () => {
    const mat = new CustomShaderMaterial({
      sources: { wgsl: "fn test() {}" },
      layout: { uniforms: {}, textures: {} },
      flags: ["USE_VERTEX_COLOR", "USE_NORMAL_MAP"],
    });
    mat.setTexture("u_normalMap", Texture.empty());
    expect(mat.getRenderManifest().flags).toEqual(["USE_NORMAL_MAP", "USE_VERTEX_COLOR"]);
  });

  it("flags a bound TextureArray as USE_TEXTURE_ARRAY (WGSL: texture_2d_array)", () => {
    const mat = makeMaterial();
    const image = { width: 16, height: 16 } as ImageBitmap;
    mat.setTexture("u_diffuseMap", TextureArray.fromImages([image, image]));
    expect(mat.getRenderManifest().flags).toContain("USE_TEXTURE_ARRAY");
    mat.setTexture("u_diffuseMap", Texture.empty());
    expect(mat.getRenderManifest().flags).not.toContain("USE_TEXTURE_ARRAY");
  });

  it("clone() deep-copies array/typed-array properties, resets manifest, and isolates texture flags", () => {
    const sharedTex = Texture.empty();
    const original = new CustomShaderMaterial({
      sources: { wgsl: "fn test() {}" },
      layout: { uniforms: {}, textures: {} },
      properties: {
        u_color: new Float32Array([1, 0.5, 0.25, 1]),
        u_matParam0: [0.1, 0.2, 0.3, 0.4],
        u_nested: { weights: [1, 2, 3] },
      },
      textures: { u_diffuseMap: sharedTex },
      flags: ["USE_VERTEX_COLOR"],
    });
    const origManifest = original.getRenderManifest();

    const cloned = original.clone();
    expect(cloned).not.toBe(original);
    expect(cloned.type).toBe(original.type);
    expect(cloned.uuid).not.toBe(original.uuid);
    expect(cloned.textures["u_diffuseMap"]).toBe(sharedTex);

    const clonedManifest = cloned.getRenderManifest();
    expect(clonedManifest).not.toBe(origManifest);
    expect(clonedManifest.properties["u_color"]).not.toBe(origManifest.properties["u_color"]);
    expect(clonedManifest.properties["u_matParam0"]).not.toBe(
      origManifest.properties["u_matParam0"],
    );

    (cloned.properties["u_color"] as Float32Array)[0] = 0;
    (cloned.properties["u_matParam0"] as number[])[1] = 9.9;
    (cloned.properties["u_nested"] as { weights: number[] }).weights[0] = 99;
    cloned.setTexture("u_normalMap", Texture.empty());

    const origColor = original.getRenderManifest().properties["u_color"] as Float32Array;
    const origParam0 = original.getRenderManifest().properties["u_matParam0"] as number[];
    const origNested = original.properties["u_nested"] as { weights: number[] };
    expect(origColor[0]).toBe(1);
    expect(origParam0[1]).toBe(0.2);
    expect(origNested.weights[0]).toBe(1);
    expect(original.getRenderManifest().flags).toEqual(["USE_DIFFUSE_MAP", "USE_VERTEX_COLOR"]);
    expect(cloned.getRenderManifest().flags).toEqual([
      "USE_DIFFUSE_MAP",
      "USE_NORMAL_MAP",
      "USE_VERTEX_COLOR",
    ]);
  });
});
