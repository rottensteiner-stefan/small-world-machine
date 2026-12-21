export const DEFAULT_ASCII_RAMP = " .:~+oxO08@";
export const DEFAULT_ASCII_FONT_FAMILY =
  "'IBM Plex Mono', 'DejaVu Sans Mono', 'Consolas', 'Menlo', monospace";
export const ASCII_DEFAULT_CELL_HEIGHT = 12;
export const ASCII_DEFAULT_CELL_ASPECT = 1.5;
export const ASCII_MASTER_W = 96;
export const ASCII_MASTER_H = 144;
export const ASCII_ATLAS_TILE_W = 16;
export const ASCII_ATLAS_TILE_H = 24;
export const ASCII_GLYPH_GAMMA = 0.7;
export const ASCII_EDGE_GLYPHS = "|-/\\";
export const ASCII_DEFAULT_EDGE_THRESHOLD = 0.22;
export const ASCII_MAX_RAMP_LENGTH = 124;
export const ASCII_NEAR_HALO_SIGMA_Y = 0.76;
export const ASCII_FAR_HALO_SIGMA_Y = 2.7;
export const ASCII_NEAR_HALO_WEIGHT = 0.42;
export const ASCII_FAR_HALO_WEIGHT = 1.07;

export interface AsciiGridDimensions {
  cols: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  actualAspect: number;
}

export interface AsciiHaloSigmas {
  nearX: number;
  nearY: number;
  farX: number;
  farY: number;
}

export interface GlyphBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface GlyphPlacement {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function normalizeAsciiRamp(ramp: string): string {
  if (ramp.length === 0) {
    return DEFAULT_ASCII_RAMP;
  }
  return ramp.length > ASCII_MAX_RAMP_LENGTH ? ramp.slice(0, ASCII_MAX_RAMP_LENGTH) : ramp;
}

export function computeGridDimensions(
  width: number,
  height: number,
  cellHeight: number,
  cellAspect: number,
): AsciiGridDimensions {
  const safeW = Number.isFinite(width) ? Math.max(1, Math.round(width)) : 1;
  const safeH = Number.isFinite(height) ? Math.max(1, Math.round(height)) : 1;
  const safeCellH = Number.isFinite(cellHeight)
    ? Math.max(2, cellHeight)
    : ASCII_DEFAULT_CELL_HEIGHT;
  const safeAspect = Number.isFinite(cellAspect)
    ? Math.max(0.25, cellAspect)
    : ASCII_DEFAULT_CELL_ASPECT;
  const safeCellW = safeCellH / safeAspect;
  const cols = Math.max(1, Math.round(safeW / safeCellW));
  const rows = Math.max(1, Math.round(safeH / safeCellH));
  const actualCellW = safeW / cols;
  const actualCellH = safeH / rows;
  const actualAspect = actualCellH / actualCellW;
  return {
    cols,
    rows,
    cellWidth: actualCellW,
    cellHeight: actualCellH,
    actualAspect,
  };
}

export function pickGlyphIndex(level: number, rampLength: number): number {
  if (rampLength <= 1) {
    return 0;
  }
  const safeLevel = Number.isFinite(level) ? level : 0;
  const clamped = Math.min(1, Math.max(0, safeLevel));
  return Math.min(rampLength - 1, Math.floor(clamped * rampLength));
}

export function computeHaloSigmas(actualAspect: number): AsciiHaloSigmas {
  const aspect = Number.isFinite(actualAspect)
    ? Math.max(0.25, actualAspect)
    : ASCII_DEFAULT_CELL_ASPECT;
  return {
    nearX: ASCII_NEAR_HALO_SIGMA_Y * aspect,
    nearY: ASCII_NEAR_HALO_SIGMA_Y,
    farX: ASCII_FAR_HALO_SIGMA_Y * aspect,
    farY: ASCII_FAR_HALO_SIGMA_Y,
  };
}

export function computeAlphaBoundingBox(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  channelOffset: number = 3,
): GlyphBoundingBox | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const value = rgba[rowOffset + x * 4 + channelOffset] ?? 0;
      if (value > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }

  return { minX, minY, maxX: maxX + 1, maxY: maxY + 1 };
}

export function computeGlyphPlacement(ch: string, box: GlyphBoundingBox): GlyphPlacement {
  const bw = Math.max(1, box.maxX - box.minX);
  const bh = Math.max(1, box.maxY - box.minY);
  const scale = Math.min(1.0, 87 / bw, 128 / bh);
  const width = Math.max(1, Math.round(bw * scale));
  const height = Math.max(1, Math.round(bh * scale));

  let top = Math.max(4, Math.min(141 - height, box.minY - 15));
  if (ch === "." || ch === "," || ch === "'") {
    top = 66;
  }
  if (ch === "-" || ch === "~" || ch === "+" || ch === "=" || ch === "*") {
    top = Math.floor((ASCII_MASTER_H - height) / 2);
  }
  const left = Math.floor((ASCII_MASTER_W - width) / 2);
  return { left, top, width, height };
}

export function downsampleAndPackGlyphTile(
  masterRgba: Uint8ClampedArray | Uint8Array,
  masterW: number,
  masterH: number,
  tileW: number,
  tileH: number,
  gamma: number,
  dstRgba: Uint8Array,
  tileIndex: number,
  glyphCount: number,
  channelOffset: number = 3,
): number {
  const covBytes = new Uint8Array(tileW * tileH);
  let sumBytes = 0;

  for (let ty = 0; ty < tileH; ty++) {
    const y0 = Math.floor((ty * masterH) / tileH);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * masterH) / tileH));
    for (let tx = 0; tx < tileW; tx++) {
      const x0 = Math.floor((tx * masterW) / tileW);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * masterW) / tileW));
      let acc = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy++) {
        const rowOffset = sy * masterW * 4;
        for (let sx = x0; sx < x1; sx++) {
          acc += masterRgba[rowOffset + sx * 4 + channelOffset] ?? 0;
          count++;
        }
      }
      const avg = count > 0 ? acc / (count * 255) : 0;
      const cov = avg > 0 ? Math.pow(avg, gamma) : 0;
      const covByte = Math.min(255, Math.max(0, Math.round(cov * 255)));
      covBytes[ty * tileW + tx] = covByte;
      sumBytes += covByte;
    }
  }

  const totalTexels = tileW * tileH;
  const meanCov = totalTexels > 0 ? sumBytes / (totalTexels * 255) : 0;
  const meanByte = Math.min(255, Math.max(0, Math.round(meanCov * 255)));
  const stripWidth = glyphCount * tileW;
  const xBase = tileIndex * tileW;

  for (let ty = 0; ty < tileH; ty++) {
    const dstRow = ty * stripWidth * 4;
    const srcRow = ty * tileW;
    for (let tx = 0; tx < tileW; tx++) {
      const covByte = covBytes[srcRow + tx]!;
      const idx = dstRow + (xBase + tx) * 4;
      dstRgba[idx] = covByte;
      dstRgba[idx + 1] = meanByte;
      dstRgba[idx + 2] = covByte;
      dstRgba[idx + 3] = 255;
    }
  }

  return meanCov;
}

export function screenBlendChannel(paper: number, halo: number): number {
  const p = Number.isFinite(paper) ? Math.min(1, Math.max(0, paper)) : 0;
  const h = Number.isFinite(halo) ? Math.min(1, Math.max(0, halo)) : 0;
  return p + h - p * h;
}

/**
 * Maps a normalized Sobel luminance gradient `(gx, gy)` in y-up screen space onto an edge-glyph
 * offset inside `ASCII_EDGE_GLYPHS` (`0='|'`, `1='-'`, `2='/'`, `3='\\'`), or `-1` when below
 * threshold or disabled (`threshold <= 0` or `threshold >= 1.5`).
 */
export function classifyEdgeGlyphOffset(gx: number, gy: number, threshold: number): number {
  if (
    !Number.isFinite(gx) ||
    !Number.isFinite(gy) ||
    !Number.isFinite(threshold) ||
    threshold <= 0 ||
    threshold >= 1.5
  ) {
    return -1;
  }
  if (Math.hypot(gx, gy) < threshold) {
    return -1;
  }
  const theta = Math.atan2(gy, gx);
  const a = theta < 0 ? theta + Math.PI : theta;
  if (a < Math.PI / 8 || a >= (7 * Math.PI) / 8) {
    return 0;
  }
  if (a < (3 * Math.PI) / 8) {
    return 3;
  }
  if (a < (5 * Math.PI) / 8) {
    return 1;
  }
  return 2;
}
