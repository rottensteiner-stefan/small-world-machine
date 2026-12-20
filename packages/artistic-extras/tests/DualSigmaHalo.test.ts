import { describe, expect, it } from "vitest";
import {
  DualSigmaHaloPresets,
  applyHighlightPower,
  combineDualSigmaHalo,
  computeDualSigmaAxes,
  computeHaloGrid,
} from "../src/math/DualSigmaHalo.js";

describe("DualSigmaHalo pure math contracts", () => {
  it("computes sub-resolution grid dimensions with min clamping and consistent actualAspect", () => {
    const grid = computeHaloGrid(1280, 720, 8);
    expect(grid.width).toBe(160);
    expect(grid.height).toBe(90);
    expect(grid.actualAspect).toBeCloseTo(1.0, 6);

    const odd = computeHaloGrid(1000, 500, 12);
    expect(odd.width).toBe(83);
    expect(odd.height).toBe(42);
    expect(odd.actualAspect).toBeCloseTo(500 / 42 / (1000 / 83), 6);

    const tiny = computeHaloGrid(0, -10, 0);
    expect(tiny.width).toBe(1);
    expect(tiny.height).toBe(1);
    expect(tiny.actualAspect).toBeCloseTo(1.0, 6);
  });

  it("scales horizontal sigmas by actualAspect and anamorphic anisotropy", () => {
    const iso = computeDualSigmaAxes(0.76, 2.7, 1.5, 1.0);
    expect(iso.nearY).toBeCloseTo(0.76, 6);
    expect(iso.farY).toBeCloseTo(2.7, 6);
    expect(iso.nearX / iso.nearY).toBeCloseTo(1.5, 6);
    expect(iso.farX / iso.farY).toBeCloseTo(1.5, 6);

    const aniso = computeDualSigmaAxes(0.75, 2.6, 1.0, 2.4);
    expect(aniso.nearX / aniso.nearY).toBeCloseTo(2.4, 6);
    expect(aniso.farX / aniso.farY).toBeCloseTo(2.4, 6);
  });

  it("applies threshold-free highlight selectivity with zero/endpoint guards", () => {
    expect(applyHighlightPower(0, 2.0)).toBe(0);
    expect(applyHighlightPower(1, 3.0)).toBe(1);
    expect(applyHighlightPower(-0.2, 2.0)).toBe(0);
    expect(applyHighlightPower(1.5, 2.0)).toBe(1);
    expect(applyHighlightPower(Number.NaN, 2.0)).toBe(0);
    expect(applyHighlightPower(0.5, 2.0)).toBeCloseTo(0.25, 6);
    expect(applyHighlightPower(0.5, 3.0)).toBeLessThan(applyHighlightPower(0.5, 2.0));
  });

  it("combines weighted near/far lobes with tint, clamping, and zero-intensity bypass", () => {
    expect(combineDualSigmaHalo(0.5, 0.5, 0, 0.42, 1.07, 1)).toBe(0);
    expect(combineDualSigmaHalo(0.5, 0.5, 1.0, 0.42, 1.07, 1)).toBeCloseTo(0.745, 6);
    expect(combineDualSigmaHalo(1.0, 1.0, 2.0, 0.42, 1.07, 1)).toBe(1.0);
    expect(combineDualSigmaHalo(0.5, 0.5, 1.0, 0.42, 1.07, 0.4)).toBeCloseTo(0.745 * 0.4, 6);
  });

  it("defines valid, distinct presets covering waves, halation, and anamorphic CRT", () => {
    for (const preset of Object.values(DualSigmaHaloPresets)) {
      expect(preset.gridDivisor).toBeGreaterThanOrEqual(1);
      expect(preset.intensity).toBeGreaterThan(0);
      expect(preset.farSigma).toBeGreaterThan(preset.nearSigma);
      expect(preset.farPower).toBeGreaterThanOrEqual(1);
      expect(preset.anisotropy).toBeGreaterThan(0);
      for (const ch of preset.tint) {
        expect(ch).toBeGreaterThanOrEqual(0);
        expect(ch).toBeLessThanOrEqual(1);
      }
    }
    expect(DualSigmaHaloPresets.FILM_HALATION.tint[0]).toBeGreaterThan(
      DualSigmaHaloPresets.FILM_HALATION.tint[2],
    );
    expect(DualSigmaHaloPresets.ANAMORPHIC_CRT.anisotropy).toBeGreaterThan(1.5);
  });
});
