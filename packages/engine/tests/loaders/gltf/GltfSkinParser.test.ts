import { describe, it, expect } from "vitest";
import { GltfSkinParser } from "../../../src/loaders/gltf/GltfSkinParser.js";
import { Bone } from "../../../src/core/animation/index.js";

describe("GltfSkinParser", () => {
  it("parses joint hierarchies into Skeletons", () => {
    const bone0 = new Bone("Root");
    const bone1 = new Bone("Arm");
    const nodeObjects = [bone0, bone1];

    const json = {
      skins: [
        {
          joints: [0, 1],
          name: "Armature",
        },
      ],
      accessors: [],
    };

    const skeletons = GltfSkinParser.parseSkeletons(json, [], nodeObjects);
    expect(skeletons).toHaveLength(1);
    expect(skeletons[0]!.bones).toHaveLength(2);
    expect(skeletons[0]!.bones[0]).toBe(bone0);
    expect(skeletons[0]!.bones[1]).toBe(bone1);
  });

  it("fails fast when inverseBindMatrices has fewer floats than bones * 16", () => {
    const bone0 = new Bone("Root");
    const bone1 = new Bone("Arm");
    const shortBuf = new Float32Array(16).buffer; // Only 1 matrix for 2 bones
    const json = {
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: shortBuf.byteLength }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: "MAT4" }],
      skins: [{ joints: [0, 1], inverseBindMatrices: 0 }],
    };

    expect(() => GltfSkinParser.parseSkeletons(json, [shortBuf], [bone0, bone1])).toThrow(
      /expected at least 32/,
    );
  });
});
