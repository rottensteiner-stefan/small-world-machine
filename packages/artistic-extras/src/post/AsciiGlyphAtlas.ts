import {
  ASCII_ATLAS_TILE_H,
  ASCII_ATLAS_TILE_W,
  ASCII_EDGE_GLYPHS,
  ASCII_GLYPH_GAMMA,
  ASCII_MASTER_H,
  ASCII_MASTER_W,
  DEFAULT_ASCII_FONT_FAMILY,
  computeAlphaBoundingBox,
  computeGlyphPlacement,
  downsampleAndPackGlyphTile,
  normalizeAsciiRamp,
} from "../math/AsciiGrid.js";

const PLATE_W = 136;
const PLATE_H = 192;

type ScratchCanvas = HTMLCanvasElement | OffscreenCanvas;
type ScratchContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface AsciiAtlasData {
  readonly width: number;
  readonly height: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly rampLength: number;
  readonly glyphCount: number;
  readonly ramp: string;
  readonly data: Uint8Array;
  readonly meanCoverages: Float32Array;
}

function createScratchCanvas(
  width: number,
  height: number,
): { canvas: ScratchCanvas; ctx: ScratchContext } {
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      throw new Error("AsciiGlyphAtlas: 2D canvas context is unavailable.");
    }
    return { canvas, ctx };
  }
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      throw new Error("AsciiGlyphAtlas: OffscreenCanvas 2D context is unavailable.");
    }
    return { canvas, ctx };
  }
  throw new Error("AsciiGlyphAtlas: no Canvas 2D surface available in this environment.");
}

/**
 * Rasterizes the normalized ASCII ramp into a horizontal RGBA8 strip (`(N * 16) x 24`, row 0 = top).
 * Channel R holds gamma-corrected BOX-downsampled glyph coverage; channel G repeats each glyph's
 * scalar mean coverage across its tile so the halo pass can emit light without a second texture.
 */
export function buildAsciiGlyphAtlas(
  ramp: string,
  fontFamily: string = DEFAULT_ASCII_FONT_FAMILY,
): AsciiAtlasData {
  const normalizedRamp = normalizeAsciiRamp(ramp);
  const rampLength = normalizedRamp.length;
  const allChars = normalizedRamp + ASCII_EDGE_GLYPHS;
  const glyphCount = allChars.length;
  const width = glyphCount * ASCII_ATLAS_TILE_W;
  const height = ASCII_ATLAS_TILE_H;

  const { canvas: plate, ctx: plateCtx } = createScratchCanvas(PLATE_W, PLATE_H);
  const { ctx: masterCtx } = createScratchCanvas(ASCII_MASTER_W, ASCII_MASTER_H);

  const data = new Uint8Array(width * height * 4);
  for (let i = 3; i < data.length; i += 4) {
    data[i] = 255;
  }
  const meanCoverages = new Float32Array(glyphCount);

  plateCtx.font = `500 140px ${fontFamily}`;
  plateCtx.textAlign = "center";
  plateCtx.textBaseline = "alphabetic";
  plateCtx.fillStyle = "#ffffff";
  plateCtx.strokeStyle = "#ffffff";
  plateCtx.lineWidth = 4;
  plateCtx.lineJoin = "round";

  masterCtx.imageSmoothingEnabled = true;
  masterCtx.imageSmoothingQuality = "high";

  for (let i = 0; i < glyphCount; i++) {
    const ch = allChars[i]!;
    plateCtx.clearRect(0, 0, PLATE_W, PLATE_H);
    plateCtx.strokeText(ch, 68, 140);
    plateCtx.fillText(ch, 68, 140);

    const plateData = plateCtx.getImageData(0, 0, PLATE_W, PLATE_H).data;
    const box = computeAlphaBoundingBox(plateData, PLATE_W, PLATE_H, 3);
    if (box === null) {
      continue;
    }

    const place = computeGlyphPlacement(ch, box);
    masterCtx.clearRect(0, 0, ASCII_MASTER_W, ASCII_MASTER_H);
    masterCtx.drawImage(
      plate,
      box.minX,
      box.minY,
      box.maxX - box.minX,
      box.maxY - box.minY,
      place.left,
      place.top,
      place.width,
      place.height,
    );

    const masterData = masterCtx.getImageData(0, 0, ASCII_MASTER_W, ASCII_MASTER_H).data;
    meanCoverages[i] = downsampleAndPackGlyphTile(
      masterData,
      ASCII_MASTER_W,
      ASCII_MASTER_H,
      ASCII_ATLAS_TILE_W,
      ASCII_ATLAS_TILE_H,
      ASCII_GLYPH_GAMMA,
      data,
      i,
      glyphCount,
      3,
    );
  }

  return {
    width,
    height,
    tileWidth: ASCII_ATLAS_TILE_W,
    tileHeight: ASCII_ATLAS_TILE_H,
    rampLength,
    glyphCount,
    ramp: normalizedRamp,
    data,
    meanCoverages,
  };
}
