import { describe, expect, it } from "vitest";
import {
  DualSigmaHaloPresets,
  HALO_DEFAULT_ANISOTROPY,
  HALO_DEFAULT_FAR_POWER,
  HALO_DEFAULT_FAR_SIGMA,
  HALO_DEFAULT_FAR_WEIGHT,
  HALO_DEFAULT_GRID_DIVISOR,
  HALO_DEFAULT_INTENSITY,
  HALO_DEFAULT_NEAR_SIGMA,
  HALO_DEFAULT_NEAR_WEIGHT,
  HALO_DEFAULT_TINT,
  applyHighlightPower,
  combineDualSigmaHalo,
  computeDualSigmaAxes,
  computeHaloGrid,
} from "../src/math/DualSigmaHalo.js";
import { DualSigmaHaloPostProcessor } from "../src/post/DualSigmaHaloPostProcessor.js";

describe("DualSigmaHalo pure math contracts", () => {
  it("computes sub-resolution grid dimensions with min clamping, NaN guards, and consistent actualAspect", () => {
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

    const invalid = computeHaloGrid(Number.NaN, Number.NaN, Number.NaN);
    expect(invalid).toEqual({ width: 1, height: 1, actualAspect: 1 });
  });

  it("scales horizontal sigmas by actualAspect and anisotropy with lower clamps and NaN guards", () => {
    const iso = computeDualSigmaAxes(0.76, 2.7, 1.5, 1.0);
    expect(iso.nearY).toBeCloseTo(0.76, 6);
    expect(iso.farY).toBeCloseTo(2.7, 6);
    expect(iso.nearX / iso.nearY).toBeCloseTo(1.5, 6);
    expect(iso.farX / iso.farY).toBeCloseTo(1.5, 6);

    const aniso = computeDualSigmaAxes(0.75, 2.6, 1.0, 2.4);
    expect(aniso.nearX / aniso.nearY).toBeCloseTo(2.4, 6);
    expect(aniso.farX / aniso.farY).toBeCloseTo(2.4, 6);

    const clamped = computeDualSigmaAxes(0, -1, 0.01, 0.01);
    expect(clamped.nearY).toBe(0.001);
    expect(clamped.farY).toBe(0.001);
    expect(clamped.nearX).toBe(0.001);
    expect(clamped.farX).toBe(0.001);

    const clampedAspect = computeDualSigmaAxes(1.0, 2.0, 0.01, 0.01);
    expect(clampedAspect.nearX).toBeCloseTo(0.25 * 0.1, 6);
    expect(clampedAspect.farX).toBeCloseTo(2.0 * 0.25 * 0.1, 6);

    const fallback = computeDualSigmaAxes(Number.NaN, Number.NaN, Number.NaN, Number.NaN);
    expect(fallback.nearY).toBe(HALO_DEFAULT_NEAR_SIGMA);
    expect(fallback.farY).toBe(HALO_DEFAULT_FAR_SIGMA);
    expect(fallback.nearX).toBeCloseTo(HALO_DEFAULT_NEAR_SIGMA * HALO_DEFAULT_ANISOTROPY, 6);
  });

  it("applies threshold-free highlight selectivity with cutoff, power clamping, and NaN guards", () => {
    expect(applyHighlightPower(0, 2.0)).toBe(0);
    expect(applyHighlightPower(1e-5, 2.0)).toBe(0);
    expect(applyHighlightPower(1e-4, 2.0)).toBeCloseTo(1e-8, 12);
    expect(applyHighlightPower(1, 3.0)).toBe(1);
    expect(applyHighlightPower(-0.2, 2.0)).toBe(0);
    expect(applyHighlightPower(1.5, 2.0)).toBe(1);
    expect(applyHighlightPower(Number.NaN, 2.0)).toBe(0);
    expect(applyHighlightPower(0.5, 2.0)).toBeCloseTo(0.25, 6);
    expect(applyHighlightPower(0.5, 3.0)).toBeLessThan(applyHighlightPower(0.5, 2.0));
    expect(applyHighlightPower(0.5, 0)).toBeCloseTo(Math.pow(0.5, 0.25), 6);
    expect(applyHighlightPower(0.5, -2)).toBeCloseTo(Math.pow(0.5, 0.25), 6);
    expect(applyHighlightPower(0.5, Number.NaN)).toBeCloseTo(0.5, 6);
    expect(applyHighlightPower(0.5, 1.0)).toBeCloseTo(0.5, 6);
  });

  it("combines weighted near/far lobes with tint, clamping, defaults, and NaN guards", () => {
    expect(combineDualSigmaHalo(0.5, 0.5, 0, 0.42, 1.07, 1)).toBe(0);
    expect(combineDualSigmaHalo(0.5, 0.5, -1, 0.42, 1.07, 1)).toBe(0);
    expect(combineDualSigmaHalo(0.5, 0.5, 1.0, 0.42, 1.07, -0.5)).toBe(0);
    expect(combineDualSigmaHalo(0.5, 0.5, 1.0, -1.0, -1.0, 1)).toBe(0);
    expect(combineDualSigmaHalo(0.5, 0.5, 1.0, 0.42, 1.07)).toBeCloseTo(0.745, 6);
    expect(combineDualSigmaHalo(1.0, 1.0, 2.0, 0.42, 1.07, 1)).toBe(1.0);
    expect(combineDualSigmaHalo(0.5, 0.5, 1.0, 0.42, 1.07, 0.4)).toBeCloseTo(0.745 * 0.4, 6);
    expect(
      combineDualSigmaHalo(Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN),
    ).toBe(0);
  });

  it("defines valid presets aligned with defaults and applies them cleanly on the CPU", () => {
    expect(DualSigmaHaloPresets.WAVES).toEqual({
      gridDivisor: HALO_DEFAULT_GRID_DIVISOR,
      intensity: HALO_DEFAULT_INTENSITY,
      nearSigma: HALO_DEFAULT_NEAR_SIGMA,
      farSigma: HALO_DEFAULT_FAR_SIGMA,
      nearWeight: HALO_DEFAULT_NEAR_WEIGHT,
      farWeight: HALO_DEFAULT_FAR_WEIGHT,
      farPower: HALO_DEFAULT_FAR_POWER,
      anisotropy: HALO_DEFAULT_ANISOTROPY,
      tint: HALO_DEFAULT_TINT,
    });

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

    const post = new DualSigmaHaloPostProcessor();
    for (const preset of [
      DualSigmaHaloPresets.FILM_HALATION,
      DualSigmaHaloPresets.ANAMORPHIC_CRT,
    ]) {
      post.applyPreset(preset);
      expect(post.gridDivisor).toBe(preset.gridDivisor);
      expect(post.intensity).toBe(preset.intensity);
      expect(post.nearSigma).toBe(preset.nearSigma);
      expect(post.farSigma).toBe(preset.farSigma);
      expect(post.nearWeight).toBe(preset.nearWeight);
      expect(post.farWeight).toBe(preset.farWeight);
      expect(post.farPower).toBe(preset.farPower);
      expect(post.anisotropy).toBe(preset.anisotropy);
      expect(post.tint).toEqual(preset.tint);
    }

    // destroy() must remain safe and idempotent before any WebGL/WebGPU initialization.
    expect(() => {
      post.destroy();
      post.destroy();
    }).not.toThrow();
  });
});
