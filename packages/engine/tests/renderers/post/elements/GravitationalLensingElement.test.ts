import { describe, it, expect } from "vitest";
import { GravitationalLensingElement } from "../../../../src/renderers/post/elements/GravitationalLensingElement.js";
import { PostProcessingGroup } from "../../../../src/renderers/post/PostProcessingGroup.js";
import { PostProcessingEffectType } from "../../../../src/enums/index.js";

describe("GravitationalLensingElement", () => {
  it("loads configuration from PostProcessingGroup.loadConfig() with object and array formats", () => {
    const group = new PostProcessingGroup();

    // 1. Array coordinate format
    group.loadConfig({
      effects: {
        gravitationalLensing: {
          enabled: true,
          singularityScreenPos: [0.3, -0.1, 0.7],
          eventHorizonRadius: 0.06,
          strength: 0.35,
          spaghettification: 0.18,
          relativisticBeaming: 1.4,
          ringGlowIntensity: 3.2,
        },
      },
    });

    const elem = group.get<GravitationalLensingElement>(
      PostProcessingEffectType.GRAVITATIONAL_LENSING,
    )!;
    expect(elem).toBeDefined();
    expect(elem.enabled).toBe(true);
    expect(elem.singularityScreenPos.x).toBeCloseTo(0.3);
    expect(elem.singularityScreenPos.y).toBeCloseTo(-0.1);
    expect(elem.singularityScreenPos.z).toBeCloseTo(0.7);
    expect(elem.eventHorizonRadius).toBeCloseTo(0.06);
    expect(elem.strength).toBeCloseTo(0.35);
    expect(elem.spaghettification).toBeCloseTo(0.18);
    expect(elem.relativisticBeaming).toBeCloseTo(1.4);
    expect(elem.ringGlowIntensity).toBeCloseTo(3.2);

    // 2. Object coordinate format (omitted fields must keep their previous values)
    group.loadConfig({
      effects: {
        gravitationalLensing: {
          singularityScreenPos: { x: -0.5, y: 0.2, z: 0.4 },
          strength: 0.8,
        },
      },
    });

    expect(elem.singularityScreenPos.x).toBeCloseTo(-0.5);
    expect(elem.singularityScreenPos.y).toBeCloseTo(0.2);
    expect(elem.singularityScreenPos.z).toBeCloseTo(0.4);
    expect(elem.strength).toBeCloseTo(0.8);
    expect(elem.eventHorizonRadius).toBeCloseTo(0.06);
    expect(elem.spaghettification).toBeCloseTo(0.18);
    expect(elem.relativisticBeaming).toBeCloseTo(1.4);
    expect(elem.ringGlowIntensity).toBeCloseTo(3.2);
  });

  it("packs singularityPos and lensingParams at offset + 32..39 without touching neighbors", () => {
    const elem = new GravitationalLensingElement();
    elem.singularityScreenPos.set(0.25, -0.5, -2);
    elem.eventHorizonRadius = 0.08;
    elem.strength = 0.45;
    elem.spaghettification = 0.22;
    elem.relativisticBeaming = 1.6;
    elem.ringGlowIntensity = 3.5;

    for (const offset of [0, 8]) {
      const sentinel = -99;
      const out = new Float32Array(offset + 52).fill(sentinel);
      elem.packUniforms(out, offset);

      expect(Array.from(out.subarray(offset + 32, offset + 40))).toEqual([
        expect.closeTo(0.25, 6),
        expect.closeTo(-0.5, 6),
        expect.closeTo(-2, 6),
        expect.closeTo(0.08, 6),
        expect.closeTo(0.45, 6),
        expect.closeTo(0.22, 6),
        expect.closeTo(1.6, 6),
        expect.closeTo(3.5, 6),
      ]);
      for (let i = 0; i < offset + 32; i++) expect(out[i]).toBe(sentinel);
      for (let i = offset + 40; i < out.length; i++) expect(out[i]).toBe(sentinel);
    }
  });
});
