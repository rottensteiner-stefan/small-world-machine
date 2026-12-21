import { describe, it, expect } from "vitest";
import { ArtisticColorUtils } from "../src/math/ArtisticColorUtils.js";
import { Color } from "@small-world-machine/engine";

describe("ArtisticColorUtils", () => {
  it("round-trips RGB <-> HSV across all six hue sectors and achromatic colors", () => {
    const samples: ReadonlyArray<readonly [number, number, number]> = [
      [1, 0, 0], // sector 0: red
      [1, 0.5, 0], // sector 0: orange
      [1, 1, 0], // sector 1: yellow
      [0.4, 1, 0.2], // sector 1->2
      [0, 1, 0], // sector 2: green
      [0, 1, 1], // sector 3: cyan
      [0.1, 0.4, 1], // sector 3->4
      [0, 0, 1], // sector 4: blue
      [0.6, 0.1, 1], // sector 4->5
      [1, 0, 1], // sector 5: magenta
      [1, 0.2, 0.7], // sector 5
      [0, 0, 0], // black
      [0.5, 0.5, 0.5], // mid-gray
      [1, 1, 1], // white
    ];

    for (const [r, g, b] of samples) {
      const hsv = ArtisticColorUtils.rgbToHsv(r, g, b);
      const back = ArtisticColorUtils.hsvToRgb(hsv.h, hsv.s, hsv.v);
      expect(back[0]).toBeCloseTo(r, 4);
      expect(back[1]).toBeCloseTo(g, 4);
      expect(back[2]).toBeCloseTo(b, 4);
    }

    expect(ArtisticColorUtils.rgbToHsv(0, 1, 0).h).toBeCloseTo(1 / 3, 4);
    expect(ArtisticColorUtils.rgbToHsv(0, 0, 1).h).toBeCloseTo(2 / 3, 4);
  });

  it("wraps negative, out-of-range, and non-finite hues in hsvToRgb and hueDistance", () => {
    const cyan = ArtisticColorUtils.hsvToRgb(-0.5, 1, 1);
    expect(cyan[0]).toBeCloseTo(0, 5);
    expect(cyan[1]).toBeCloseTo(1, 5);
    expect(cyan[2]).toBeCloseTo(1, 5);

    const negWrapped = ArtisticColorUtils.hsvToRgb(-0.1, 1, 1);
    const posRef = ArtisticColorUtils.hsvToRgb(0.9, 1, 1);
    const overWrapped = ArtisticColorUtils.hsvToRgb(1.25, 1, 1);
    const quarterRef = ArtisticColorUtils.hsvToRgb(0.25, 1, 1);
    for (let c = 0; c < 3; c++) {
      expect(negWrapped[c]).toBeCloseTo(posRef[c]!, 6);
      expect(overWrapped[c]).toBeCloseTo(quarterRef[c]!, 6);
    }
    expect(ArtisticColorUtils.hsvToRgb(Number.NaN, 1, 1)).toEqual([1, 0, 0]);

    expect(ArtisticColorUtils.hueDistance(0.02, 0.04)).toBeCloseTo(0.02, 5);
    expect(ArtisticColorUtils.hueDistance(0.98, 0.02)).toBeCloseTo(0.04, 5);
    expect(ArtisticColorUtils.hueDistance(0.0, 0.5)).toBeCloseTo(0.5, 5);
    expect(ArtisticColorUtils.hueDistance(-0.2, 0.9)).toBeCloseTo(0.1, 5);
    expect(ArtisticColorUtils.hueDistance(-0.1, 0.9)).toBeCloseTo(0.0, 5);
    expect(ArtisticColorUtils.hueDistance(1.05, 0.05)).toBeCloseTo(0.0, 5);
    expect(ArtisticColorUtils.hueDistance(0.9, -0.2)).toBeCloseTo(
      ArtisticColorUtils.hueDistance(-0.2, 0.9),
      6,
    );
  });

  it("evaluates selective color pop mask across red seam, non-red hues, and invalid tolerances", () => {
    const pureRed = new Color(1, 0, 0);
    const crimson = new Color(0.85, 0.1, 0.2);
    const steelBlue = new Color(0.4, 0.5, 0.6);
    const asphaltGray = new Color(0.3, 0.3, 0.3);

    expect(ArtisticColorUtils.computeColorPopMask(pureRed, 0.0, 0.1)).toBeGreaterThan(0.9);
    expect(ArtisticColorUtils.computeColorPopMask(crimson, 0.0, 0.12)).toBeGreaterThan(0.7);
    expect(ArtisticColorUtils.computeColorPopMask(steelBlue, 0.0, 0.1)).toBe(0.0);
    expect(ArtisticColorUtils.computeColorPopMask(asphaltGray, 0.0, 0.1)).toBe(0.0);

    // Wrap-seam match just below 1.0 against targetHue 0.0.
    const wrappedRed = ArtisticColorUtils.hsvToRgb(0.97, 1, 1);
    expect(ArtisticColorUtils.computeColorPopMask(wrappedRed, 0.0, 0.12)).toBeCloseTo(1.0, 5);
    expect(ArtisticColorUtils.computeColorPopMask(wrappedRed, 0.0, 0.09)).toBeGreaterThan(0.95);

    // Non-positive or NaN tolerance must yield 0 (never NaN or 1.0 on non-matching hues).
    for (const tol of [0, -0.1, Number.NaN]) {
      expect(ArtisticColorUtils.computeColorPopMask([1, 0, 0], 0.0, tol)).toBe(0);
      expect(ArtisticColorUtils.computeColorPopMask([0, 1, 0], 0.0, tol)).toBe(0);
    }
  });

  it("grades achromatic luma into warm rust in shadows, cool steel midtones, and zinc highlights", () => {
    const shadowRamped = ArtisticColorUtils.gradeIndustrialMetal(0.1, 0.8);
    expect(shadowRamped[0]).toBeGreaterThan(shadowRamped[1]);
    expect(shadowRamped[1]).toBeGreaterThan(shadowRamped[2]);

    const mid = ArtisticColorUtils.gradeIndustrialMetal(0.45, 0.75);
    expect(mid[0]).toBeCloseTo(0.235185, 5);
    expect(mid[1]).toBeCloseTo(0.251805, 5);
    expect(mid[2]).toBeCloseTo(0.268875, 5);

    const highlightRamped = ArtisticColorUtils.gradeIndustrialMetal(0.9, 0.8);
    expect(highlightRamped[0]).toBeGreaterThan(0.7);
    expect(highlightRamped[1]).toBeGreaterThan(0.7);
    expect(highlightRamped[2]).toBeGreaterThan(0.7);

    // Clamping and non-finite guards.
    expect(ArtisticColorUtils.gradeIndustrialMetal(Number.NaN, Number.NaN)).toEqual([0, 0, 0]);
    expect(ArtisticColorUtils.gradeIndustrialMetal(0, -1)).toEqual([0, 0, 0]);
    expect(ArtisticColorUtils.gradeIndustrialMetal(1.5, 2.0)).toEqual(
      ArtisticColorUtils.gradeIndustrialMetal(1, 1),
    );
  });

  it("matches the shader math: smoothstep mask and the shared metal ramp", () => {
    // Shader: smoothstep(tol, tol*0.3, hueDiff) * smoothstep(0.2, 0.4, sat).
    const sat = (s: number): [number, number, number] => [1, 1 - s, 1 - s];
    expect(ArtisticColorUtils.computeColorPopMask(sat(0.4), 0.0, 0.09)).toBeCloseTo(1, 5);
    expect(ArtisticColorUtils.computeColorPopMask(sat(0.2), 0.0, 0.09)).toBeCloseTo(0, 5);
    expect(ArtisticColorUtils.computeColorPopMask(sat(0.3), 0.0, 0.09)).toBeCloseTo(0.5, 5);

    const hue = (h: number): [number, number, number] => ArtisticColorUtils.hsvToRgb(h, 1, 1);
    const tol = 0.1;
    const x = tol * 0.3 + (tol - tol * 0.3) * 0.25;
    expect(ArtisticColorUtils.computeColorPopMask(hue(x), 0.0, tol)).toBeCloseTo(1 - 0.15625, 4);

    // Ramp endpoints: luma 0 stays pure black only when rustStrength is 0; at rustStrength 0.75 it
    // carries warm rust shadow color. Luma 1 reaches zincHigh * 1 regardless of rustStrength.
    expect(ArtisticColorUtils.gradeIndustrialMetal(0, 0)).toEqual([0, 0, 0]);
    expect(ArtisticColorUtils.gradeIndustrialMetal(0, 0.75)).toEqual([
      0.38 * 0.75,
      0.22 * 0.75,
      0.12 * 0.75,
    ]);
    const white = ArtisticColorUtils.gradeIndustrialMetal(1, 0.75);
    expect(white[0]).toBeCloseTo(0.88, 5);
    expect(white[1]).toBeCloseTo(0.9, 5);
    expect(white[2]).toBeCloseTo(0.94, 5);
  });
});
