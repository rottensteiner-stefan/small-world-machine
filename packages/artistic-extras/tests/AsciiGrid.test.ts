import { describe, it, expect } from "vitest";
import {
  ASCII_FAR_HALO_SIGMA_Y,
  ASCII_MAX_RAMP_LENGTH,
  ASCII_NEAR_HALO_SIGMA_Y,
  DEFAULT_ASCII_RAMP,
  classifyEdgeGlyphOffset,
  computeAlphaBoundingBox,
  computeGlyphPlacement,
  computeGridDimensions,
  computeHaloSigmas,
  downsampleAndPackGlyphTile,
  normalizeAsciiRamp,
  pickGlyphIndex,
  screenBlendChannel,
} from "../src/math/AsciiGrid.js";

describe("AsciiGrid pure math contracts", () => {
  it("normalizes empty and oversized ramps", () => {
    expect(normalizeAsciiRamp("")).toBe(DEFAULT_ASCII_RAMP);
    expect(normalizeAsciiRamp("abc")).toBe("abc");
    const longRamp = "x".repeat(200);
    expect(normalizeAsciiRamp(longRamp)).toHaveLength(ASCII_MAX_RAMP_LENGTH);
    expect(ASCII_MAX_RAMP_LENGTH).toBe(124);
  });

  it("computes grid dimensions with rounding, min clamping, and consistent actualAspect", () => {
    const dims = computeGridDimensions(1080, 1920, 12, 1.5);
    expect(dims.cols).toBe(135);
    expect(dims.rows).toBe(160);
    expect(dims.cellWidth).toBeCloseTo(8, 6);
    expect(dims.cellHeight).toBeCloseTo(12, 6);
    expect(dims.actualAspect).toBeCloseTo(1.5, 6);

    const tiny = computeGridDimensions(0, -10, 0, 0);
    expect(tiny.cols).toBe(1);
    expect(tiny.rows).toBe(1);
    expect(tiny.actualAspect).toBeCloseTo(tiny.cellHeight / tiny.cellWidth, 6);
  });

  it("maps luminance levels deterministically onto ramp indices", () => {
    expect(pickGlyphIndex(0, 10)).toBe(0);
    expect(pickGlyphIndex(1, 10)).toBe(9);
    expect(pickGlyphIndex(-0.5, 10)).toBe(0);
    expect(pickGlyphIndex(2.5, 10)).toBe(9);
    expect(pickGlyphIndex(Number.NaN, 10)).toBe(0);
    expect(pickGlyphIndex(0.5, 1)).toBe(0);
    expect(pickGlyphIndex(0.299, 10)).toBe(2);
    expect(pickGlyphIndex(0.3, 10)).toBe(3);
  });

  it("keeps dual-sigma halo ratios isotropic in pixel space", () => {
    const aspect = 1.62;
    const sigmas = computeHaloSigmas(aspect);
    expect(sigmas.nearY).toBeCloseTo(ASCII_NEAR_HALO_SIGMA_Y, 6);
    expect(sigmas.farY).toBeCloseTo(ASCII_FAR_HALO_SIGMA_Y, 6);
    expect(sigmas.nearX / sigmas.nearY).toBeCloseTo(aspect, 6);
    expect(sigmas.farX / sigmas.farY).toBeCloseTo(aspect, 6);
  });

  it("computes tight alpha bounding boxes and null on empty buffers", () => {
    const empty = new Uint8Array(4 * 4 * 4);
    expect(computeAlphaBoundingBox(empty, 4, 4, 3)).toBeNull();

    const buf = new Uint8Array(5 * 4 * 4);
    buf[(1 * 5 + 2) * 4 + 3] = 12;
    buf[(3 * 5 + 4) * 4 + 3] = 255;
    expect(computeAlphaBoundingBox(buf, 5, 4, 3)).toEqual({
      minX: 2,
      minY: 1,
      maxX: 5,
      maxY: 4,
    });
  });

  it("preserves aspect ratio and pins punctuation/operator placement", () => {
    const wide = computeGlyphPlacement("W", { minX: 0, minY: 40, maxX: 174, maxY: 120 });
    expect(wide.width).toBe(87);
    expect(wide.height).toBe(40);
    expect(wide.left).toBe(Math.floor((96 - 87) / 2));

    const tall = computeGlyphPlacement("|", { minX: 20, minY: 0, maxX: 60, maxY: 256 });
    expect(tall.height).toBe(128);
    expect(tall.width).toBe(20);

    const dot = computeGlyphPlacement(".", { minX: 50, minY: 120, maxX: 66, maxY: 136 });
    expect(dot.top).toBe(66);

    const plus = computeGlyphPlacement("+", { minX: 40, minY: 20, maxX: 80, maxY: 60 });
    expect(plus.top).toBe((144 - 40) / 2);
  });

  it("BOX-downsamples, applies gamma, and packs tile mean coverage into channel G", () => {
    // 4x4 master -> 2x2 tile (each cell averages a 2x2 block)
    const master = new Uint8Array(4 * 4 * 4);
    const setAlpha = (x: number, y: number, a: number): void => {
      master[(y * 4 + x) * 4 + 3] = a;
    };
    // Top-left 2x2 block: alpha mean = 0.25 -> gamma 0.7
    setAlpha(0, 0, 255);
    // Bottom-right 2x2 block: full 255 -> gamma 0.7 = 1.0
    setAlpha(2, 2, 255);
    setAlpha(3, 2, 255);
    setAlpha(2, 3, 255);
    setAlpha(3, 3, 255);

    const dst = new Uint8Array(2 * 2 * 2 * 4); // 2 glyphs wide, tileIndex = 1
    const meanCov = downsampleAndPackGlyphTile(master, 4, 4, 2, 2, 0.7, dst, 1, 2, 3);

    const expectedTL = Math.round(Math.pow(0.25, 0.7) * 255);
    const expectedMeanByte = Math.round(((expectedTL + 255) / (4 * 255)) * 255);
    expect(meanCov).toBeCloseTo((expectedTL + 255) / (4 * 255), 6);

    const stripStride = 4 * 4;
    const tl = 2 * 4;
    const tr = 3 * 4;
    const br = stripStride + 3 * 4;
    expect(dst[tl]).toBe(expectedTL);
    expect(dst[tr]).toBe(0);
    expect(dst[br]).toBe(255);
    expect(dst[tl + 1]).toBe(expectedMeanByte);
    expect(dst[tr + 1]).toBe(expectedMeanByte);
    expect(dst[br + 1]).toBe(expectedMeanByte);
    expect(dst[tl + 3]).toBe(255);
  });

  it("satisfies screen blend identity, saturation, symmetry, and midpoint", () => {
    expect(screenBlendChannel(0.37, 0)).toBeCloseTo(0.37, 6);
    expect(screenBlendChannel(0, 0.62)).toBeCloseTo(0.62, 6);
    expect(screenBlendChannel(0.4, 1)).toBeCloseTo(1, 6);
    expect(screenBlendChannel(0.2, 0.7)).toBeCloseTo(screenBlendChannel(0.7, 0.2), 6);
    expect(screenBlendChannel(0.5, 0.5)).toBeCloseTo(0.75, 6);
  });

  it("classifies Sobel gradient orientations into the 4 edge-glyph sectors with threshold gating", () => {
    expect(classifyEdgeGlyphOffset(1, 0, 0.2)).toBe(0); // vertical edge '|'
    expect(classifyEdgeGlyphOffset(-1, 0, 0.2)).toBe(0);
    expect(classifyEdgeGlyphOffset(0, 1, 0.2)).toBe(1); // horizontal edge '-'
    expect(classifyEdgeGlyphOffset(0, -1, 0.2)).toBe(1);
    expect(classifyEdgeGlyphOffset(-1, 1, 0.2)).toBe(2); // SW-to-NE edge '/'
    expect(classifyEdgeGlyphOffset(1, -1, 0.2)).toBe(2);
    expect(classifyEdgeGlyphOffset(1, 1, 0.2)).toBe(3); // NW-to-SE edge '\\'
    expect(classifyEdgeGlyphOffset(-1, -1, 0.2)).toBe(3);

    expect(classifyEdgeGlyphOffset(0.1, 0.1, 0.22)).toBe(-1); // below threshold
    expect(classifyEdgeGlyphOffset(1, 0, 0)).toBe(-1); // disabled at 0
    expect(classifyEdgeGlyphOffset(1, 0, 1.5)).toBe(-1); // disabled at >= 1.5
    expect(classifyEdgeGlyphOffset(Number.NaN, 1, 0.2)).toBe(-1);
    expect(classifyEdgeGlyphOffset(1, Number.POSITIVE_INFINITY, 0.2)).toBe(-1);
  });
});
