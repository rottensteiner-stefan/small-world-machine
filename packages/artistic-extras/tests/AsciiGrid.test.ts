import { describe, it, expect } from "vitest";
import {
  ASCII_DEFAULT_CELL_ASPECT,
  ASCII_EDGE_GLYPHS,
  ASCII_FAR_HALO_SIGMA_Y,
  ASCII_MASTER_H,
  ASCII_MASTER_W,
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
  it("normalizes empty and oversized ramps so ramp + edge glyphs stay <= 128", () => {
    expect(normalizeAsciiRamp("")).toBe(DEFAULT_ASCII_RAMP);
    expect(normalizeAsciiRamp("abc")).toBe("abc");
    const longRamp = "x".repeat(200);
    expect(normalizeAsciiRamp(longRamp)).toHaveLength(ASCII_MAX_RAMP_LENGTH);
    expect(ASCII_MAX_RAMP_LENGTH + ASCII_EDGE_GLYPHS.length).toBe(128);
  });

  it("computes grid dimensions with rounding, min clamping, NaN guards, and consistent actualAspect", () => {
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

    const invalid = computeGridDimensions(Number.NaN, Number.NaN, Number.NaN, Number.NaN);
    expect(invalid.cols).toBeGreaterThanOrEqual(1);
    expect(invalid.rows).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(invalid.cellWidth)).toBe(true);
    expect(Number.isFinite(invalid.cellHeight)).toBe(true);
    expect(Number.isFinite(invalid.actualAspect)).toBe(true);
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

  it("keeps dual-sigma halo ratios isotropic in pixel space with aspect clamp and NaN guard", () => {
    const aspect = 1.62;
    const sigmas = computeHaloSigmas(aspect);
    expect(sigmas.nearY).toBeCloseTo(ASCII_NEAR_HALO_SIGMA_Y, 6);
    expect(sigmas.farY).toBeCloseTo(ASCII_FAR_HALO_SIGMA_Y, 6);
    expect(sigmas.nearX / sigmas.nearY).toBeCloseTo(aspect, 6);
    expect(sigmas.farX / sigmas.farY).toBeCloseTo(aspect, 6);

    const clamped = computeHaloSigmas(0.01);
    expect(clamped.nearX / clamped.nearY).toBeCloseTo(0.25, 6);
    expect(clamped.farX / clamped.farY).toBeCloseTo(0.25, 6);

    const fallback = computeHaloSigmas(Number.NaN);
    expect(fallback.nearX / fallback.nearY).toBeCloseTo(ASCII_DEFAULT_CELL_ASPECT, 6);
  });

  it("computes tight alpha bounding boxes across channels and null on empty buffers", () => {
    const empty = new Uint8Array(4 * 4 * 4);
    expect(computeAlphaBoundingBox(empty, 4, 4, 3)).toBeNull();
    expect(computeAlphaBoundingBox(new Uint8Array(0), 0, 0, 3)).toBeNull();

    const buf = new Uint8Array(5 * 4 * 4);
    buf[(1 * 5 + 2) * 4 + 3] = 12;
    buf[(3 * 5 + 4) * 4 + 3] = 255;
    expect(computeAlphaBoundingBox(buf, 5, 4, 3)).toEqual({
      minX: 2,
      minY: 1,
      maxX: 5,
      maxY: 4,
    });

    const singleR = new Uint8Array(3 * 3 * 4);
    singleR[(2 * 3 + 1) * 4 + 0] = 200;
    expect(computeAlphaBoundingBox(singleR, 3, 3, 0)).toEqual({
      minX: 1,
      minY: 2,
      maxX: 2,
      maxY: 3,
    });
  });

  it("preserves aspect ratio, clamps normal vertical placement, and pins punctuation/operators", () => {
    const wide = computeGlyphPlacement("W", { minX: 0, minY: 40, maxX: 174, maxY: 120 });
    expect(wide.width).toBe(87);
    expect(wide.height).toBe(40);
    expect(wide.left).toBe(Math.floor((ASCII_MASTER_W - 87) / 2));
    expect(wide.top).toBe(25); // normal vertical shift: box.minY - 15

    const topClamped = computeGlyphPlacement("A", { minX: 20, minY: 5, maxX: 60, maxY: 65 });
    expect(topClamped.top).toBe(4);

    const bottomClamped = computeGlyphPlacement("g", { minX: 20, minY: 140, maxX: 60, maxY: 160 });
    expect(bottomClamped.height).toBe(20);
    expect(bottomClamped.top).toBe(121);

    const tall = computeGlyphPlacement("|", { minX: 20, minY: 0, maxX: 60, maxY: 256 });
    expect(tall.height).toBe(128);
    expect(tall.width).toBe(20);
    expect(tall.top).toBe(4);

    for (const punct of [".", ",", "'"]) {
      expect(computeGlyphPlacement(punct, { minX: 50, minY: 120, maxX: 66, maxY: 136 }).top).toBe(
        66,
      );
    }

    for (const op of ["-", "~", "+", "=", "*"]) {
      const placed = computeGlyphPlacement(op, { minX: 40, minY: 20, maxX: 80, maxY: 59 });
      expect(placed.height).toBe(39);
      expect(placed.top).toBe(Math.floor((ASCII_MASTER_H - 39) / 2));
    }
  });

  it("BOX-downsamples, isolates target tiles, handles gamma/empty/odd sizes, and packs RGBA", () => {
    const master = new Uint8Array(4 * 4 * 4);
    const setAlpha = (x: number, y: number, a: number): void => {
      master[(y * 4 + x) * 4 + 3] = a;
    };
    setAlpha(0, 0, 255); // top-left 2x2 mean = 0.25
    setAlpha(2, 2, 255); // bottom-right 2x2 mean = 1.0
    setAlpha(3, 2, 255);
    setAlpha(2, 3, 255);
    setAlpha(3, 3, 255);

    const dst = new Uint8Array(2 * 2 * 2 * 4);
    const meanCov = downsampleAndPackGlyphTile(master, 4, 4, 2, 2, 0.5, dst, 1, 2, 3);

    const expectedTL = Math.round(Math.pow(0.25, 0.5) * 255); // 128
    const expectedMeanByte = Math.round(((expectedTL + 255) / (4 * 255)) * 255);
    expect(expectedTL).toBe(128);
    expect(meanCov).toBeCloseTo((expectedTL + 255) / (4 * 255), 6);

    const stripStride = 4 * 4;
    const tl = 2 * 4;
    const tr = 3 * 4;
    const br = stripStride + 3 * 4;
    // Tile 1 channels (R = coverage, G = mean, B = coverage, A = 255).
    expect(dst[tl]).toBe(expectedTL);
    expect(dst[tl + 1]).toBe(expectedMeanByte);
    expect(dst[tl + 2]).toBe(expectedTL);
    expect(dst[tl + 3]).toBe(255);
    expect(dst[tr]).toBe(0);
    expect(dst[tr + 1]).toBe(expectedMeanByte);
    expect(dst[tr + 2]).toBe(0);
    expect(dst[br]).toBe(255);
    expect(dst[br + 1]).toBe(expectedMeanByte);
    expect(dst[br + 2]).toBe(255);

    // Tile 0 must stay completely untouched.
    for (const rowOffset of [0, stripStride]) {
      for (let tx = 0; tx < 2; tx++) {
        const idx = rowOffset + tx * 4;
        expect(dst[idx]).toBe(0);
        expect(dst[idx + 1]).toBe(0);
        expect(dst[idx + 2]).toBe(0);
        expect(dst[idx + 3]).toBe(0);
      }
    }

    // Empty master yields zero mean coverage.
    const emptyDst = new Uint8Array(2 * 2 * 4);
    expect(
      downsampleAndPackGlyphTile(new Uint8Array(4 * 4 * 4), 4, 4, 2, 2, 0.7, emptyDst, 0, 1),
    ).toBe(0);

    // Non-divisible ratio (5x5 -> 2x2) produces valid, finite coverage bytes.
    const oddMaster = new Uint8Array(5 * 5 * 4).fill(128);
    const oddDst = new Uint8Array(2 * 2 * 4);
    const oddMean = downsampleAndPackGlyphTile(oddMaster, 5, 5, 2, 2, 0.7, oddDst, 0, 1, 3);
    expect(oddMean).toBeGreaterThan(0);
    expect(oddMean).toBeLessThanOrEqual(1);
    for (let i = 0; i < oddDst.length; i += 4) {
      expect(oddDst[i + 3]).toBe(255);
    }
  });

  it("satisfies screen blend identity, saturation, symmetry, clamping, and NaN guards", () => {
    expect(screenBlendChannel(0.37, 0)).toBeCloseTo(0.37, 6);
    expect(screenBlendChannel(0, 0.62)).toBeCloseTo(0.62, 6);
    expect(screenBlendChannel(0.4, 1)).toBeCloseTo(1, 6);
    expect(screenBlendChannel(0.2, 0.7)).toBeCloseTo(screenBlendChannel(0.7, 0.2), 6);
    expect(screenBlendChannel(0.5, 0.5)).toBeCloseTo(0.75, 6);
    expect(screenBlendChannel(-0.5, 2.0)).toBe(1);
    expect(screenBlendChannel(Number.NaN, 0.4)).toBeCloseTo(0.4, 6);
    expect(screenBlendChannel(0.3, Number.NaN)).toBeCloseTo(0.3, 6);
  });

  it("classifies Sobel gradient orientations, sector boundaries, and threshold gating", () => {
    expect(classifyEdgeGlyphOffset(1, 0, 0.2)).toBe(0); // vertical edge '|'
    expect(classifyEdgeGlyphOffset(-1, 0, 0.2)).toBe(0);
    expect(classifyEdgeGlyphOffset(0, 1, 0.2)).toBe(1); // horizontal edge '-'
    expect(classifyEdgeGlyphOffset(0, -1, 0.2)).toBe(1);
    expect(classifyEdgeGlyphOffset(-1, 1, 0.2)).toBe(2); // SW-to-NE edge '/'
    expect(classifyEdgeGlyphOffset(1, -1, 0.2)).toBe(2);
    expect(classifyEdgeGlyphOffset(1, 1, 0.2)).toBe(3); // NW-to-SE edge '\\'
    expect(classifyEdgeGlyphOffset(-1, -1, 0.2)).toBe(3);

    const eps = 1e-3;
    const at = (angle: number): number =>
      classifyEdgeGlyphOffset(Math.cos(angle), Math.sin(angle), 0.2);
    expect(at(Math.PI / 8 - eps)).toBe(0);
    expect(at(Math.PI / 8 + eps)).toBe(3);
    expect(at((3 * Math.PI) / 8 - eps)).toBe(3);
    expect(at((3 * Math.PI) / 8 + eps)).toBe(1);
    expect(at((5 * Math.PI) / 8 - eps)).toBe(1);
    expect(at((5 * Math.PI) / 8 + eps)).toBe(2);
    expect(at((7 * Math.PI) / 8 - eps)).toBe(2);
    expect(at((7 * Math.PI) / 8 + eps)).toBe(0);

    expect(classifyEdgeGlyphOffset(0.2, 0, 0.2)).toBe(0); // inclusive threshold
    expect(classifyEdgeGlyphOffset(0.1999, 0, 0.2)).toBe(-1);
    expect(classifyEdgeGlyphOffset(1, 0, 0)).toBe(-1);
    expect(classifyEdgeGlyphOffset(1, 0, -0.1)).toBe(-1);
    expect(classifyEdgeGlyphOffset(1, 0, 1.5)).toBe(-1);
    expect(classifyEdgeGlyphOffset(1, 0, Number.NaN)).toBe(-1);
    expect(classifyEdgeGlyphOffset(Number.NaN, 1, 0.2)).toBe(-1);
    expect(classifyEdgeGlyphOffset(1, Number.POSITIVE_INFINITY, 0.2)).toBe(-1);
  });
});
