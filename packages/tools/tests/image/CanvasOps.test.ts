import { describe, it, expect } from "vitest";
import {
  cropImage,
  autocropImage,
  flipImage,
  rotateImage,
  scaleImage,
  padToPowerOfTwo,
  recolorImage,
  adjustImage,
  grayscaleImage,
  invertImage,
  sepiaImage,
  posterizeImage,
  autoLevelsImage,
  outlineImage,
  chromaKeyImage,
  generateEmissiveMap,
  generateSpecularMap,
  generateAoMap,
  parseActionChips,
  makeImageData,
} from "../../src/common/image/index.js";

function createTestImage(
  width: number,
  height: number,
  fillRgba: [number, number, number, number] = [0, 0, 0, 0],
): ImageData {
  const img = makeImageData(width, height);
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fillRgba[0];
    data[i + 1] = fillRgba[1];
    data[i + 2] = fillRgba[2];
    data[i + 3] = fillRgba[3];
  }
  return img;
}

describe("CanvasOps Deterministic Image Transformations", () => {
  it("crops image to specified sub-rectangle", () => {
    const src = createTestImage(10, 10, [100, 100, 100, 255]);
    // Set pixel (2, 3) to red
    const idx = (3 * 10 + 2) * 4;
    src.data[idx] = 255;
    src.data[idx + 1] = 0;
    src.data[idx + 2] = 0;

    const cropped = cropImage(src, 2, 3, 4, 4);
    expect(cropped.width).toBe(4);
    expect(cropped.height).toBe(4);
    expect(cropped.data[0]).toBe(255); // (0,0) in crop is (2,3) in src
    expect(cropped.data[1]).toBe(0);
  });

  it("autocrops transparent border padding", () => {
    const src = createTestImage(20, 20, [0, 0, 0, 0]);
    // Paint a 6x6 solid box from (5,5) to (10,10)
    for (let y = 5; y <= 10; y++) {
      for (let x = 5; x <= 10; x++) {
        const i = (y * 20 + x) * 4;
        src.data[i] = 200;
        src.data[i + 3] = 255;
      }
    }

    const trimmed = autocropImage(src);
    expect(trimmed.width).toBe(6);
    expect(trimmed.height).toBe(6);
    expect(trimmed.data[0]).toBe(200);
    expect(trimmed.data[3]).toBe(255);
  });

  it("flips image horizontally, vertically, and on both axes", () => {
    const src = createTestImage(4, 4, [0, 0, 0, 255]);
    // Top-left pixel is red
    src.data[0] = 255;
    src.data[1] = 0;

    const flipH = flipImage(src, true, false);
    // Top-right pixel (x=3, y=0) should be red, original (0,0) cleared
    expect(flipH.data[3 * 4]).toBe(255);
    expect(flipH.data[0]).toBe(0);

    const flipV = flipImage(src, false, true);
    // Bottom-left pixel (x=0, y=3) should be red, original (0,0) cleared
    expect(flipV.data[(3 * 4 + 0) * 4]).toBe(255);
    expect(flipV.data[0]).toBe(0);

    const flipHV = flipImage(src, true, true);
    expect(flipHV.data[(3 * 4 + 3) * 4]).toBe(255);
    expect(flipHV.data[0]).toBe(0);
  });

  it("rotates image by 90, 180, 270, and -90 degrees with exact pixel placement", () => {
    const src = createTestImage(4, 2, [0, 0, 0, 255]);
    // Set pixel (0, 0) to red and (3, 0) to green
    src.data[0] = 255;
    src.data[3 * 4 + 1] = 255;

    const rot90 = rotateImage(src, 90);
    expect(rot90.width).toBe(2);
    expect(rot90.height).toBe(4);
    // CW 90: (x, y) -> (h - 1 - y, x) so (0,0)->(1,0) and (3,0)->(1,3)
    expect(rot90.data[(0 * 2 + 1) * 4]).toBe(255);
    expect(rot90.data[(3 * 2 + 1) * 4 + 1]).toBe(255);
    expect(rot90.data[0]).toBe(0);

    const rot180 = rotateImage(src, 180);
    expect(rot180.width).toBe(4);
    expect(rot180.height).toBe(2);
    // 180: (0,0)->(3,1) and (3,0)->(0,1)
    expect(rot180.data[(1 * 4 + 3) * 4]).toBe(255);
    expect(rot180.data[(1 * 4 + 0) * 4 + 1]).toBe(255);
    expect(rot180.data[0]).toBe(0);

    const rotNeg90 = rotateImage(src, -90);
    const rot270 = rotateImage(src, 270);
    expect(Array.from(rotNeg90.data)).toEqual(Array.from(rot270.data));
    // CCW 90: (x, y) -> (y, w - 1 - x) so (0,0)->(0,3) and (3,0)->(0,0)
    expect(rot270.data[(3 * 2 + 0) * 4]).toBe(255);
    expect(rot270.data[(0 * 2 + 0) * 4 + 1]).toBe(255);
  });

  it("scales image using nearest neighbor pixel scaling", () => {
    const src = createTestImage(4, 4, [100, 100, 100, 255]);
    src.data[0] = 255; // Red pixel at (0,0)

    const scaled = scaleImage(src, 2);
    expect(scaled.width).toBe(8);
    expect(scaled.height).toBe(8);
    // 2x2 block at top-left should be red
    expect(scaled.data[0]).toBe(255);
    expect(scaled.data[4]).toBe(255);
    expect(scaled.data[(1 * 8 + 0) * 4]).toBe(255);
    expect(scaled.data[(1 * 8 + 1) * 4]).toBe(255);
  });

  it("pads canvas to next Power-of-Two dimensions", () => {
    const src = createTestImage(50, 70, [255, 0, 0, 255]);
    const pot = padToPowerOfTwo(src);
    expect(pot.width).toBe(64);
    expect(pot.height).toBe(128);
  });

  it("recolors matching pixel hues with tolerance and preserves non-matching or transparent pixels", () => {
    const src = createTestImage(4, 1, [255, 0, 0, 255]); // Pure red
    src.data[4] = 0;
    src.data[5] = 255;
    src.data[6] = 0;
    src.data[11] = 0; // transparent red must stay untouched

    const recolored = recolorImage(src, "#ff0000", "#0000ff", 30);
    expect(Array.from(recolored.data.subarray(0, 4))).toEqual([0, 0, 255, 255]);
    expect(Array.from(recolored.data.subarray(4, 8))).toEqual([0, 255, 0, 255]);
    expect(Array.from(recolored.data.subarray(8, 12))).toEqual([255, 0, 0, 0]);

    // Negative or NaN tolerance must match zero pixels rather than squaring to a positive radius.
    const negTol = recolorImage(src, "#ff0000", "#0000ff", -50);
    expect(Array.from(negTol.data.subarray(0, 4))).toEqual([255, 0, 0, 255]);
  });

  it("adjusts brightness, contrast, hue, gamma, grayscale, and invert while skipping transparent pixels", () => {
    const src = makeImageData(2, 1, new Uint8ClampedArray([100, 150, 200, 255, 100, 150, 200, 0]));

    const gray = grayscaleImage(src);
    expect(gray.data[0]).toBe(gray.data[1]);
    expect(gray.data[1]).toBe(gray.data[2]);
    expect(gray.data[0]).toBe(Math.round(0.2126 * 100 + 0.7152 * 150 + 0.0722 * 200));

    const inverted = invertImage(src);
    expect(inverted.data[0]).toBe(155);
    expect(inverted.data[1]).toBe(105);
    expect(inverted.data[2]).toBe(55);
    expect(inverted.data[3]).toBe(255);

    const brightened = adjustImage(src, { brightness: 1.2 });
    expect(Array.from(brightened.data.subarray(0, 4))).toEqual([120, 180, 240, 255]);
    expect(Array.from(brightened.data.subarray(4, 8))).toEqual([100, 150, 200, 0]);

    const contrasted = adjustImage(src, { contrast: 2.0 });
    expect(contrasted.data[0]).toBe(73); // ((100/255 - 0.5) * 2 + 0.5) * 255
    expect(contrasted.data[2]).toBe(255);

    const gammaAdjusted = adjustImage(src, { gamma: 2.0 });
    expect(gammaAdjusted.data[0]).toBe(Math.round(Math.pow(100 / 255, 0.5) * 255));

    // Large negative hue shift wraps cleanly (equivalent to 0 deg).
    const hueWrapped = adjustImage(src, { hue: -720 });
    expect(Array.from(hueWrapped.data.subarray(0, 3))).toEqual([100, 150, 200]);
  });

  it("applies posterization, sepia, auto levels, and chroma key", () => {
    const src = createTestImage(4, 4, [120, 130, 140, 255]);
    const post = posterizeImage(src, 4);
    expect([post.data[0], post.data[1], post.data[2], post.data[3]]).toEqual([85, 170, 170, 255]);
    const postNan = posterizeImage(src, Number.NaN);
    expect([postNan.data[0], postNan.data[1], postNan.data[2], postNan.data[3]]).toEqual([
      85, 170, 170, 255,
    ]);

    const sepia = sepiaImage(src);
    expect(Array.from(sepia.data.subarray(0, 4))).toEqual([
      Math.min(255, Math.round(0.393 * 120 + 0.769 * 130 + 0.189 * 140)),
      Math.min(255, Math.round(0.349 * 120 + 0.686 * 130 + 0.168 * 140)),
      Math.min(255, Math.round(0.272 * 120 + 0.534 * 130 + 0.131 * 140)),
      255,
    ]);

    const levels = autoLevelsImage(src);
    expect([levels.data[0], levels.data[1], levels.data[2]]).toEqual([120, 130, 140]);

    const ramp = makeImageData(
      2,
      1,
      new Uint8ClampedArray([100, 100, 100, 255, 150, 150, 150, 255]),
    );
    const stretched = autoLevelsImage(ramp);
    expect(stretched.data[0]).toBe(0);
    expect(stretched.data[4]).toBe(255);

    const chroma = chromaKeyImage(src, "#78828c", 30);
    expect(chroma.data[3]).toBe(0); // keyed out to transparent
    const chromaNeg = chromaKeyImage(src, "#78828c", -30);
    expect(chromaNeg.data[3]).toBe(255); // negative tolerance must match nothing
  });

  it("adds pixel-art outline around sprite boundaries", () => {
    const src = createTestImage(6, 6, [0, 0, 0, 0]);
    // 2x2 solid center from (2,2) to (3,3)
    for (let y = 2; y <= 3; y++) {
      for (let x = 2; x <= 3; x++) {
        const i = (y * 6 + x) * 4;
        src.data[i] = 255;
        src.data[i + 3] = 255;
      }
    }

    const outlined = outlineImage(src, "#00ff00", 1);
    // Center remains red
    expect(outlined.data[(2 * 6 + 2) * 4]).toBe(255);
    // Border neighbor (1, 2) becomes green outline
    const borderIdx = (2 * 6 + 1) * 4;
    expect(outlined.data[borderIdx + 1]).toBe(255);
    expect(outlined.data[borderIdx + 3]).toBe(255);
    // Distant corner stays transparent
    expect(outlined.data[3]).toBe(0);
  });

  it("generates emissive, specular, and ambient occlusion maps", () => {
    const src = createTestImage(8, 8, [0, 0, 0, 0]);
    for (let y = 1; y < 7; y++) {
      for (let x = 1; x < 7; x++) {
        const i = (y * 8 + x) * 4;
        const val = x >= 4 ? 220 : 100;
        src.data[i] = val;
        src.data[i + 1] = val;
        src.data[i + 2] = val;
        src.data[i + 3] = 255;
      }
    }
    const emissive = generateEmissiveMap(src, 200);
    expect(emissive.data[(3 * 8 + 5) * 4]).toBe(220);
    expect(emissive.data[(3 * 8 + 2) * 4]).toBe(0); // below threshold

    const spec = generateSpecularMap(src, false);
    const specInv = generateSpecularMap(src, true);
    expect(spec.data[(3 * 8 + 5) * 4]).toBe(220);
    expect(specInv.data[(3 * 8 + 5) * 4]).toBe(35);

    const ao = generateAoMap(src, 2);
    // Edge pixel has fewer solid neighbors than interior pixel -> darker AO
    expect(ao.data[(1 * 8 + 1) * 4]).toBeLessThan(ao.data[(3 * 8 + 3) * 4]!);
    expect(ao.data[0]).toBe(255); // transparent background stays unoccluded

    const aoNan = generateAoMap(src, Number.NaN);
    expect(Array.from(aoNan.data)).toEqual(Array.from(generateAoMap(src, 4).data));
  });

  it("parses diverse AI command chips from natural text", () => {
    const aiResponse = `
Here is my analysis of your character sprite:
- We can remove the white background using [REMBG].
- Let's crop the transparent margins with [AUTOCROP].
- Flip it horizontally: [FLIP_H].
- Add a 1px black outline: [OUTLINE: #000000, 1].
- Recolor the belt: [RECOLOR: #ff0000 -> #00ff00].
- Generate tangent-space normal vectors: [NORMAL_MAP] and [DEPTH_MAP].
- Slice into 6 frames: [SLICE: 6].
    `;

    const chips = parseActionChips(aiResponse);
    expect(chips.length).toBe(8);

    const ids = chips.map((c) => c.id);
    expect(ids).toContain("rembg");
    expect(ids).toContain("autocrop");
    expect(ids).toContain("flip_h");
    expect(ids).toContain("outline_#000000_1");
    expect(ids).toContain("recolor_#ff0000_#00ff00");
    expect(ids).toContain("normal_map");
    expect(ids).toContain("depth_map");
    expect(ids).toContain("slice_6");
  });

  it("rejects conversational natural text without bracketed tokens in parseActionChips", () => {
    const conversationalText = `
      Was ist eine Normal Map?
      Can you please trim the border, remove background and calculate ambient occlusion?
      Also rotate and flip horizontally.
    `;
    const chips = parseActionChips(conversationalText);
    expect(chips).toHaveLength(0);
  });

  it("offers no rotate chip for unsupported angles, but does for right angles", () => {
    expect(parseActionChips("[ROTATE: 45]")).toHaveLength(0);
    expect(parseActionChips("[ROTATE: 90]").map((c) => c.id)).toEqual(["rotate_90"]);
    expect(parseActionChips("[ROTATE: -90]").map((c) => c.id)).toEqual(["rotate_-90"]);
  });

  it("throws error for non-orthogonal rotation angles in rotateImage", () => {
    const src = createTestImage(4, 4, [100, 100, 100, 255]);
    expect(() => rotateImage(src, 45)).toThrow(/only supports right-angle rotations/);
    expect(() => rotateImage(src, 120)).toThrow(/only supports right-angle rotations/);
  });

  it("throws fail-fast error when scaled image exceeds MAX_CANVAS_EDGE or MAX_PIXELS", () => {
    const src = createTestImage(2048, 2048, [50, 50, 50, 255]);
    // 2048 * 4 = 8192 > 4096
    expect(() => scaleImage(src, 4)).toThrow(/exceed maximum allowed canvas size/);
  });

  it("rejects non-finite scale factors", () => {
    const src = createTestImage(4, 4, [50, 50, 50, 255]);
    expect(() => scaleImage(src, Number.NaN)).toThrow(/finite/);
    expect(() => scaleImage(src, Number.POSITIVE_INFINITY)).toThrow(/finite/);
  });
});
