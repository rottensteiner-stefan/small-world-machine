import cellLightGLSL from "./shaders/AsciiCellLight.frag.glsl?raw";
import cellLightGLSL100 from "./shaders/AsciiCellLight.frag.glsl100?raw";
import cellLightWGSL from "./shaders/AsciiCellLight.frag.wgsl?raw";
import blurGLSL from "./shaders/AsciiBlur.frag.glsl?raw";
import blurGLSL100 from "./shaders/AsciiBlur.frag.glsl100?raw";
import blurWGSL from "./shaders/AsciiBlur.frag.wgsl?raw";
import compositeGLSL from "./shaders/AsciiComposite.frag.glsl?raw";
import compositeGLSL100 from "./shaders/AsciiComposite.frag.glsl100?raw";
import compositeWGSL from "./shaders/AsciiComposite.frag.wgsl?raw";
import { compileProgram } from "@small-world-machine/engine";
import {
  ASCII_DEFAULT_CELL_ASPECT,
  ASCII_DEFAULT_CELL_HEIGHT,
  ASCII_DEFAULT_EDGE_THRESHOLD,
  DEFAULT_ASCII_FONT_FAMILY,
  DEFAULT_ASCII_RAMP,
  computeGridDimensions,
  computeHaloSigmas,
} from "../math/AsciiGrid.js";
import { buildAsciiGlyphAtlas, type AsciiAtlasData } from "./AsciiGlyphAtlas.js";

export interface AsciiPostProcessorOptions {
  /** @domain character cell height in target pixels (default 12). */
  cellHeight?: number;
  /** @domain cell height-to-width ratio (default 1.5, matching 8x12 cells). */
  cellAspect?: number;
  /** @domain dark-to-light ASCII glyph ramp (default " .:~+oxO08@"). */
  ramp?: string;
  /** @domain monospace CSS font stack for glyph rasterization. */
  fontFamily?: string;
  /** @domain luma gamma applied before glyph selection (default 1.0). */
  contrast?: number;
  /** @domain multiplier on the dual-sigma cell-grid halo (default 1.0; 0 skips halo passes). */
  haloIntensity?: number;
  /** @domain scene-color bleed behind glyphs in 0..1 (default 0.0). */
  backgroundOpacity?: number;
  /** @domain optional normalized RGB tint; null preserves scene colors. */
  monoColor?: readonly [number, number, number] | null;
  /** @domain normalized Sobel gradient threshold for directional edge glyphs (0 or >=1.5 disables; default 0.22). */
  edgeThreshold?: number;
  /**
   * WebGPU color target format of the composite pass. Defaults to the preferred canvas format
   * (`navigator.gpu.getPreferredCanvasFormat()`), falling back to `bgra8unorm`.
   */
  targetFormat?: GPUTextureFormat;
}

const POSITION_LOCATION = 0;
const HALO_EPSILON = 0.001;
const DUMMY_BLACK_PIXEL = new Uint8Array([0, 0, 0, 255]);

const VS_GLSL300 = `#version 300 es
in vec2 a_position;
out vec2 v_uv;
void main() {
    v_uv = a_position * 0.5 + 0.5;
    gl_Position = vec4(a_position, 0.0, 1.0);
}`;

const VS_GLSL100 = `attribute vec2 a_position;
varying vec2 v_uv;
void main() {
    v_uv = a_position * 0.5 + 0.5;
    gl_Position = vec4(a_position, 0.0, 1.0);
}`;

interface GLCellLocations {
  inputTexture: WebGLUniformLocation | null;
  atlasTexture: WebGLUniformLocation | null;
  gridSize: WebGLUniformLocation | null;
  glyphCount: WebGLUniformLocation | null;
  contrast: WebGLUniformLocation | null;
  monoColor: WebGLUniformLocation | null;
  monoMix: WebGLUniformLocation | null;
  edgeThreshold: WebGLUniformLocation | null;
  totalGlyphs: WebGLUniformLocation | null;
}

interface GLBlurLocations {
  sourceTexture: WebGLUniformLocation | null;
  texelSize: WebGLUniformLocation | null;
  direction: WebGLUniformLocation | null;
  sigma: WebGLUniformLocation | null;
  squareInput: WebGLUniformLocation | null;
}

interface GLCompositeLocations {
  inputTexture: WebGLUniformLocation | null;
  atlasTexture: WebGLUniformLocation | null;
  nearHaloTexture: WebGLUniformLocation | null;
  farHaloTexture: WebGLUniformLocation | null;
  gridSize: WebGLUniformLocation | null;
  atlasTileSize: WebGLUniformLocation | null;
  glyphCount: WebGLUniformLocation | null;
  contrast: WebGLUniformLocation | null;
  backgroundOpacity: WebGLUniformLocation | null;
  haloIntensity: WebGLUniformLocation | null;
  monoColor: WebGLUniformLocation | null;
  monoMix: WebGLUniformLocation | null;
  edgeThreshold: WebGLUniformLocation | null;
  totalGlyphs: WebGLUniformLocation | null;
}

interface GLTarget {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
}

interface GLGridTargets {
  cellLight: GLTarget;
  blurTemp: GLTarget;
  nearHalo: GLTarget;
  farHalo: GLTarget;
}

interface GPUGridTargets {
  cellLightTex: GPUTexture;
  cellLightView: GPUTextureView;
  blurTempTex: GPUTexture;
  blurTempView: GPUTextureView;
  nearHaloTex: GPUTexture;
  nearHaloView: GPUTextureView;
  farHaloTex: GPUTexture;
  farHaloView: GPUTextureView;
}

function createGLTexture(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  width: number,
  height: number,
  pixels: Uint8Array | null,
  flipY: boolean,
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) {
    throw new Error("AsciiPostProcessor: createTexture() failed.");
  }
  const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip);
  return tex;
}

function createGLTarget(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  width: number,
  height: number,
): GLTarget {
  const tex = createGLTexture(gl, width, height, null, false);
  const fbo = gl.createFramebuffer();
  if (!fbo) {
    gl.deleteTexture(tex);
    throw new Error("AsciiPostProcessor: createFramebuffer() failed.");
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    throw new Error(`AsciiPostProcessor: incomplete framebuffer (status ${status}).`);
  }
  return { tex, fbo };
}

function deleteGLTarget(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  target: GLTarget,
): void {
  gl.deleteFramebuffer(target.fbo);
  gl.deleteTexture(target.tex);
}

/**
 * Screen-space ASCII post-processor ported from the rasterization stage of `waves_fxd.py`.
 * Renders glyph coverage from an aspect-preserving BOX-downsampled atlas and optionally runs a
 * dual-sigma Gaussian halo pass on the character cell grid before screen-blending it back.
 */
export class AsciiPostProcessor {
  /** @domain character cell height in target pixels. */
  public cellHeight: number;
  /** @domain cell height-to-width ratio. */
  public cellAspect: number;
  /** @domain dark-to-light ASCII glyph ramp. */
  public ramp: string;
  /** @domain monospace CSS font stack for glyph rasterization. */
  public fontFamily: string;
  /** @domain luma gamma applied before glyph selection. */
  public contrast: number;
  /** @domain multiplier on the dual-sigma cell-grid halo (0 skips halo passes). */
  public haloIntensity: number;
  /** @domain scene-color bleed behind glyphs in 0..1. */
  public backgroundOpacity: number;
  /** @domain optional normalized RGB tint; null preserves scene colors. */
  public monoColor: readonly [number, number, number] | null;
  /** @domain normalized Sobel gradient threshold for directional edge glyphs (0 or >=1.5 disables). */
  public edgeThreshold: number;
  /** WebGPU color target format; see {@link AsciiPostProcessorOptions.targetFormat}. */
  public targetFormat: GPUTextureFormat | undefined;

  // Cached CPU glyph atlas
  private _atlas: AsciiAtlasData | null = null;
  private _atlasKey: string = "";
  private _atlasVersion: number = 0;

  // Cached WebGL state
  private _glContext: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private _glCellProgram: WebGLProgram | null = null;
  private _glBlurProgram: WebGLProgram | null = null;
  private _glCompositeProgram: WebGLProgram | null = null;
  private _glCellLoc: GLCellLocations | null = null;
  private _glBlurLoc: GLBlurLocations | null = null;
  private _glCompositeLoc: GLCompositeLocations | null = null;
  private _glQuadBuffer: WebGLBuffer | null = null;
  private _glVao: WebGLVertexArrayObject | null = null;
  private _glAtlasTex: WebGLTexture | null = null;
  private _glAtlasVersion: number = -1;
  private _glDummyTex: WebGLTexture | null = null;
  private _glSourceTex: WebGLTexture | null = null;
  private _glSourceWidth: number = 0;
  private _glSourceHeight: number = 0;
  private _glGridTargets: GLGridTargets | null = null;
  private _glGridCols: number = 0;
  private _glGridRows: number = 0;

  // Cached WebGPU state
  private _gpuDevice: GPUDevice | null = null;
  private _gpuTargetFormat: GPUTextureFormat | null = null;
  private _gpuCellPipeline: GPURenderPipeline | null = null;
  private _gpuBlurPipeline: GPURenderPipeline | null = null;
  private _gpuCompositePipeline: GPURenderPipeline | null = null;
  private _gpuSampler: GPUSampler | null = null;
  private _gpuCellUniformBuffer: GPUBuffer | null = null;
  private _gpuBlurUniformBuffers: GPUBuffer[] = [];
  private _gpuCompositeUniformBuffer: GPUBuffer | null = null;
  private _gpuAtlasTex: GPUTexture | null = null;
  private _gpuAtlasView: GPUTextureView | null = null;
  private _gpuAtlasVersion: number = -1;
  private _gpuDummyTex: GPUTexture | null = null;
  private _gpuDummyView: GPUTextureView | null = null;
  private _gpuGridTargets: GPUGridTargets | null = null;
  private _gpuGridCols: number = 0;
  private _gpuGridRows: number = 0;
  private _gpuBlurBindGroups: (GPUBindGroup | null)[] = [null, null, null, null];
  private _gpuCellBindGroup: GPUBindGroup | null = null;
  private _gpuCellInputView: GPUTextureView | null = null;
  private _gpuCellAtlasView: GPUTextureView | null = null;
  private _gpuCompositeBindGroup: GPUBindGroup | null = null;
  private _gpuCompInputView: GPUTextureView | null = null;
  private _gpuCompAtlasView: GPUTextureView | null = null;
  private _gpuCompNearView: GPUTextureView | null = null;
  private _gpuCompFarView: GPUTextureView | null = null;
  private _gpuHaloReady: boolean = false;

  // Pre-allocated uniform scratch buffers (zero per-frame allocation)
  private readonly _cellUniformData: Float32Array<ArrayBuffer> = new Float32Array(12);
  private readonly _blurUniformData: Float32Array<ArrayBuffer>[] = [
    new Float32Array(8),
    new Float32Array(8),
    new Float32Array(8),
    new Float32Array(8),
  ];
  private readonly _compositeUniformData: Float32Array<ArrayBuffer> = new Float32Array(16);

  constructor(options: AsciiPostProcessorOptions = {}) {
    this.cellHeight = options.cellHeight ?? ASCII_DEFAULT_CELL_HEIGHT;
    this.cellAspect = options.cellAspect ?? ASCII_DEFAULT_CELL_ASPECT;
    this.ramp = options.ramp ?? DEFAULT_ASCII_RAMP;
    this.fontFamily = options.fontFamily ?? DEFAULT_ASCII_FONT_FAMILY;
    this.contrast = options.contrast ?? 1.0;
    this.haloIntensity = options.haloIntensity ?? 1.0;
    this.backgroundOpacity = options.backgroundOpacity ?? 0.0;
    this.monoColor = options.monoColor ?? null;
    this.edgeThreshold = options.edgeThreshold ?? ASCII_DEFAULT_EDGE_THRESHOLD;
    this.targetFormat = options.targetFormat;
  }

  /**
   * Renders the ASCII post-process (plus optional dual-sigma cell-grid halo) over the active
   * WebGL framebuffer. State-neutral: program, framebuffer, texture units 0..3, array buffer,
   * viewport, render toggles, and vertex-attribute state are restored on exit.
   */
  public renderGL(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    inputTexture: WebGLTexture,
    width: number,
    height: number,
  ): void {
    if (this._glContext !== gl || !this._glCellProgram) {
      this._releaseGL();
      this._initGL(gl);
    }

    const cellProgram = this._glCellProgram;
    const blurProgram = this._glBlurProgram;
    const compositeProgram = this._glCompositeProgram;
    const cellLoc = this._glCellLoc;
    const blurLoc = this._glBlurLoc;
    const compLoc = this._glCompositeLoc;
    const quad = this._glQuadBuffer;
    const dummyTex = this._glDummyTex;
    if (
      !cellProgram ||
      !blurProgram ||
      !compositeProgram ||
      !cellLoc ||
      !blurLoc ||
      !compLoc ||
      !quad ||
      !dummyTex
    ) {
      throw new Error("AsciiPostProcessor: WebGL resources are not initialized.");
    }

    const atlas = this._ensureAtlas();
    const dims = computeGridDimensions(width, height, this.cellHeight, this.cellAspect);
    const sigmas = computeHaloSigmas(dims.actualAspect);
    const useHalo = this.haloIntensity > HALO_EPSILON;
    const mono = this.monoColor;
    const monoMix = mono ? 1.0 : 0.0;
    const monoR = mono ? mono[0] : 0.0;
    const monoG = mono ? mono[1] : 0.0;
    const monoB = mono ? mono[2] : 0.0;

    const prevProgram = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const prevActiveTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    const prevTextures: (WebGLTexture | null)[] = [null, null, null, null];
    for (let i = 0; i < 4; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      prevTextures[i] = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    }
    const prevBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    const prevViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const depthWas = gl.isEnabled(gl.DEPTH_TEST);
    const blendWas = gl.isEnabled(gl.BLEND);
    const cullWas = gl.isEnabled(gl.CULL_FACE);
    const scissorWas = gl.isEnabled(gl.SCISSOR_TEST);
    const gl2 = this._glVao ? (gl as WebGL2RenderingContext) : null;
    const prevVao = gl2
      ? (gl2.getParameter(gl2.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null)
      : null;
    const attribWas = gl2
      ? true
      : (gl.getVertexAttrib(POSITION_LOCATION, gl.VERTEX_ATTRIB_ARRAY_ENABLED) as boolean);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);

    gl.activeTexture(gl.TEXTURE0);
    const atlasTex = this._ensureGLAtlas(gl, atlas);

    if (gl2 && this._glVao) {
      gl2.bindVertexArray(this._glVao);
    } else {
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.enableVertexAttribArray(POSITION_LOCATION);
      gl.vertexAttribPointer(POSITION_LOCATION, 2, gl.FLOAT, false, 0, 0);
    }

    let nearHaloTex: WebGLTexture = dummyTex;
    let farHaloTex: WebGLTexture = dummyTex;

    if (useHalo) {
      const targets = this._ensureGLGridTargets(gl, dims.cols, dims.rows);
      const texelX = 1.0 / dims.cols;
      const texelY = 1.0 / dims.rows;

      gl.viewport(0, 0, dims.cols, dims.rows);

      // Pass 1: per-cell emitted light (ink * meanCoverage)
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.cellLight.fbo);
      gl.useProgram(cellProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inputTexture);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.uniform1i(cellLoc.inputTexture, 0);
      gl.uniform1i(cellLoc.atlasTexture, 1);
      gl.uniform2f(cellLoc.gridSize, dims.cols, dims.rows);
      gl.uniform1f(cellLoc.glyphCount, atlas.rampLength);
      gl.uniform1f(cellLoc.contrast, this.contrast);
      gl.uniform3f(cellLoc.monoColor, monoR, monoG, monoB);
      gl.uniform1f(cellLoc.monoMix, monoMix);
      gl.uniform1f(cellLoc.edgeThreshold, this.edgeThreshold);
      gl.uniform1f(cellLoc.totalGlyphs, atlas.glyphCount);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // Passes 2-5: separable near & far (squared-input) Gaussian blurs on the cell grid
      gl.useProgram(blurProgram);
      gl.uniform1i(blurLoc.sourceTexture, 0);
      gl.uniform2f(blurLoc.texelSize, texelX, texelY);
      gl.activeTexture(gl.TEXTURE0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.blurTemp.fbo);
      gl.bindTexture(gl.TEXTURE_2D, targets.cellLight.tex);
      gl.uniform2f(blurLoc.direction, 1.0, 0.0);
      gl.uniform1f(blurLoc.sigma, sigmas.nearX);
      gl.uniform1f(blurLoc.squareInput, 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.nearHalo.fbo);
      gl.bindTexture(gl.TEXTURE_2D, targets.blurTemp.tex);
      gl.uniform2f(blurLoc.direction, 0.0, 1.0);
      gl.uniform1f(blurLoc.sigma, sigmas.nearY);
      gl.uniform1f(blurLoc.squareInput, 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.blurTemp.fbo);
      gl.bindTexture(gl.TEXTURE_2D, targets.cellLight.tex);
      gl.uniform2f(blurLoc.direction, 1.0, 0.0);
      gl.uniform1f(blurLoc.sigma, sigmas.farX);
      gl.uniform1f(blurLoc.squareInput, 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.farHalo.fbo);
      gl.bindTexture(gl.TEXTURE_2D, targets.blurTemp.tex);
      gl.uniform2f(blurLoc.direction, 0.0, 1.0);
      gl.uniform1f(blurLoc.sigma, sigmas.farY);
      gl.uniform1f(blurLoc.squareInput, 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      nearHaloTex = targets.nearHalo.tex;
      farHaloTex = targets.farHalo.tex;
    }

    // Pass 6: glyph composite + screen-blended halo into caller's framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.viewport(0, 0, width, height);
    gl.useProgram(compositeProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inputTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, atlasTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, nearHaloTex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, farHaloTex);
    gl.uniform1i(compLoc.inputTexture, 0);
    gl.uniform1i(compLoc.atlasTexture, 1);
    gl.uniform1i(compLoc.nearHaloTexture, 2);
    gl.uniform1i(compLoc.farHaloTexture, 3);
    gl.uniform2f(compLoc.gridSize, dims.cols, dims.rows);
    gl.uniform2f(compLoc.atlasTileSize, atlas.tileWidth, atlas.tileHeight);
    gl.uniform1f(compLoc.glyphCount, atlas.rampLength);
    gl.uniform1f(compLoc.contrast, this.contrast);
    gl.uniform1f(compLoc.backgroundOpacity, this.backgroundOpacity);
    gl.uniform1f(compLoc.haloIntensity, useHalo ? this.haloIntensity : 0.0);
    gl.uniform3f(compLoc.monoColor, monoR, monoG, monoB);
    gl.uniform1f(compLoc.monoMix, monoMix);
    gl.uniform1f(compLoc.edgeThreshold, this.edgeThreshold);
    gl.uniform1f(compLoc.totalGlyphs, atlas.glyphCount);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    if (gl2) {
      gl2.bindVertexArray(prevVao);
    } else if (!attribWas) {
      gl.disableVertexAttribArray(POSITION_LOCATION);
    }
    if (depthWas) gl.enable(gl.DEPTH_TEST);
    if (blendWas) gl.enable(gl.BLEND);
    if (cullWas) gl.enable(gl.CULL_FACE);
    if (scissorWas) gl.enable(gl.SCISSOR_TEST);
    gl.bindBuffer(gl.ARRAY_BUFFER, prevBuffer);
    for (let i = 0; i < 4; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, prevTextures[i]!);
    }
    gl.activeTexture(prevActiveTexture);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.viewport(prevViewport[0]!, prevViewport[1]!, prevViewport[2]!, prevViewport[3]!);
    gl.useProgram(prevProgram);
  }

  /**
   * Filters `sourceCanvas` through WebGL into a different canvas and returns it. Without
   * `targetCanvas`, a new canvas of the source size is created. Reuses a cached source texture so
   * per-frame overlays avoid reallocating texture storage when dimensions are unchanged.
   */
  public applyToCanvas(
    sourceCanvas: HTMLCanvasElement,
    targetCanvas?: HTMLCanvasElement,
  ): HTMLCanvasElement {
    if (targetCanvas === sourceCanvas) {
      throw new Error(
        "AsciiPostProcessor.applyToCanvas: target canvas must differ from source canvas.",
      );
    }
    const target = targetCanvas ?? sourceCanvas.ownerDocument.createElement("canvas");
    if (undefined === targetCanvas) {
      target.width = sourceCanvas.width;
      target.height = sourceCanvas.height;
    }
    const gl =
      target.getContext("webgl2") || (target.getContext("webgl") as WebGLRenderingContext | null);
    if (!gl) {
      throw new Error("AsciiPostProcessor: Failed to obtain WebGL context on target canvas.");
    }

    if (this._glContext !== gl || !this._glCellProgram) {
      this._releaseGL();
      this._initGL(gl);
    }

    const prevActiveTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    gl.activeTexture(gl.TEXTURE0);
    const prevTexture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean;

    let srcTex = this._glSourceTex;
    if (!srcTex) {
      srcTex = gl.createTexture();
      if (!srcTex) {
        gl.bindTexture(gl.TEXTURE_2D, prevTexture);
        gl.activeTexture(prevActiveTexture);
        throw new Error("AsciiPostProcessor: Failed to create WebGL source texture.");
      }
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      this._glSourceTex = srcTex;
      this._glSourceWidth = 0;
      this._glSourceHeight = 0;
    } else {
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
    }

    // Canvas rows start at the top; the shader and GL expect row 0 at the bottom.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    if (
      this._glSourceWidth === sourceCanvas.width &&
      this._glSourceHeight === sourceCanvas.height
    ) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
      this._glSourceWidth = sourceCanvas.width;
      this._glSourceHeight = sourceCanvas.height;
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip);
    gl.bindTexture(gl.TEXTURE_2D, prevTexture);
    gl.activeTexture(prevActiveTexture);

    this.renderGL(gl, srcTex, target.width, target.height);
    return target;
  }

  /**
   * Records the offscreen cell-light and dual-sigma Gaussian halo passes into `commandEncoder`.
   * Call before {@link renderGPU} when `haloIntensity > 0`.
   */
  public prepareGPU(
    device: GPUDevice,
    commandEncoder: GPUCommandEncoder,
    inputTextureView: GPUTextureView,
    width: number,
    height: number,
  ): void {
    this._ensureGPU(device);
    const atlas = this._ensureAtlas();
    const atlasView = this._ensureGPUAtlas(device, atlas);

    if (this.haloIntensity <= HALO_EPSILON) {
      this._gpuHaloReady = false;
      return;
    }

    const cellPipeline = this._gpuCellPipeline;
    const blurPipeline = this._gpuBlurPipeline;
    const sampler = this._gpuSampler;
    const cellUniformBuffer = this._gpuCellUniformBuffer;
    if (
      !cellPipeline ||
      !blurPipeline ||
      !sampler ||
      !cellUniformBuffer ||
      this._gpuBlurUniformBuffers.length !== 4
    ) {
      throw new Error("AsciiPostProcessor: WebGPU resources are not initialized.");
    }

    const dims = computeGridDimensions(width, height, this.cellHeight, this.cellAspect);
    const sigmas = computeHaloSigmas(dims.actualAspect);
    const targets = this._ensureGPUGridTargets(device, dims.cols, dims.rows);
    const mono = this.monoColor;

    const cd = this._cellUniformData;
    cd[0] = dims.cols;
    cd[1] = dims.rows;
    cd[2] = atlas.rampLength;
    cd[3] = this.contrast;
    cd[4] = mono ? mono[0] : 0.0;
    cd[5] = mono ? mono[1] : 0.0;
    cd[6] = mono ? mono[2] : 0.0;
    cd[7] = mono ? 1.0 : 0.0;
    cd[8] = this.edgeThreshold;
    cd[9] = atlas.glyphCount;
    cd[10] = 0.0;
    cd[11] = 0.0;
    device.queue.writeBuffer(cellUniformBuffer, 0, cd);

    if (
      !this._gpuCellBindGroup ||
      this._gpuCellInputView !== inputTextureView ||
      this._gpuCellAtlasView !== atlasView
    ) {
      this._gpuCellBindGroup = device.createBindGroup({
        layout: cellPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: inputTextureView },
          { binding: 2, resource: atlasView },
          { binding: 3, resource: { buffer: cellUniformBuffer } },
        ],
      });
      this._gpuCellInputView = inputTextureView;
      this._gpuCellAtlasView = atlasView;
    }

    const texelX = 1.0 / dims.cols;
    const texelY = 1.0 / dims.rows;
    this._writeBlurUniforms(device, 0, texelX, texelY, 1.0, 0.0, sigmas.nearX, 0.0);
    this._writeBlurUniforms(device, 1, texelX, texelY, 0.0, 1.0, sigmas.nearY, 0.0);
    this._writeBlurUniforms(device, 2, texelX, texelY, 1.0, 0.0, sigmas.farX, 1.0);
    this._writeBlurUniforms(device, 3, texelX, texelY, 0.0, 1.0, sigmas.farY, 0.0);

    // Pass 1: cell emitted light
    const cellPass = commandEncoder.beginRenderPass({
      colorAttachments: [
        {
          view: targets.cellLightView,
          loadOp: "clear",
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          storeOp: "store",
        },
      ],
    });
    cellPass.setPipeline(cellPipeline);
    cellPass.setBindGroup(0, this._gpuCellBindGroup);
    cellPass.draw(3, 1, 0, 0);
    cellPass.end();

    // Passes 2-5: separable near & far blurs using dedicated uniform buffers to avoid write races
    this._recordGPUBlurPass(commandEncoder, blurPipeline, targets.blurTempView, 0);
    this._recordGPUBlurPass(commandEncoder, blurPipeline, targets.nearHaloView, 1);
    this._recordGPUBlurPass(commandEncoder, blurPipeline, targets.blurTempView, 2);
    this._recordGPUBlurPass(commandEncoder, blurPipeline, targets.farHaloView, 3);
    this._gpuHaloReady = true;
  }

  /**
   * Renders the final ASCII composite pass (plus screen-blended halo prepared by
   * {@link prepareGPU}) into an active WebGPU render pass encoder.
   */
  public renderGPU(
    device: GPUDevice,
    passEncoder: GPURenderPassEncoder,
    inputTextureView: GPUTextureView,
    width: number,
    height: number,
  ): void {
    this._ensureGPU(device);
    const pipeline = this._gpuCompositePipeline;
    const uniformBuffer = this._gpuCompositeUniformBuffer;
    const sampler = this._gpuSampler;
    const dummyView = this._gpuDummyView;
    if (!pipeline || !uniformBuffer || !sampler || !dummyView) {
      throw new Error("AsciiPostProcessor: WebGPU resources are not initialized.");
    }

    const atlas = this._ensureAtlas();
    const atlasView = this._ensureGPUAtlas(device, atlas);
    const dims = computeGridDimensions(width, height, this.cellHeight, this.cellAspect);
    const useHalo =
      this._gpuHaloReady && this.haloIntensity > HALO_EPSILON && this._gpuGridTargets !== null;
    const nearView = useHalo ? this._gpuGridTargets!.nearHaloView : dummyView;
    const farView = useHalo ? this._gpuGridTargets!.farHaloView : dummyView;
    const mono = this.monoColor;

    const d = this._compositeUniformData;
    d[0] = dims.cols;
    d[1] = dims.rows;
    d[2] = atlas.tileWidth;
    d[3] = atlas.tileHeight;
    d[4] = atlas.rampLength;
    d[5] = this.contrast;
    d[6] = this.backgroundOpacity;
    d[7] = useHalo ? this.haloIntensity : 0.0;
    d[8] = mono ? mono[0] : 0.0;
    d[9] = mono ? mono[1] : 0.0;
    d[10] = mono ? mono[2] : 0.0;
    d[11] = mono ? 1.0 : 0.0;
    d[12] = this.edgeThreshold;
    d[13] = atlas.glyphCount;
    d[14] = 0.0;
    d[15] = 0.0;
    device.queue.writeBuffer(uniformBuffer, 0, d);

    if (
      !this._gpuCompositeBindGroup ||
      this._gpuCompInputView !== inputTextureView ||
      this._gpuCompAtlasView !== atlasView ||
      this._gpuCompNearView !== nearView ||
      this._gpuCompFarView !== farView
    ) {
      this._gpuCompositeBindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: inputTextureView },
          { binding: 2, resource: atlasView },
          { binding: 3, resource: nearView },
          { binding: 4, resource: farView },
          { binding: 5, resource: { buffer: uniformBuffer } },
        ],
      });
      this._gpuCompInputView = inputTextureView;
      this._gpuCompAtlasView = atlasView;
      this._gpuCompNearView = nearView;
      this._gpuCompFarView = farView;
    }

    passEncoder.setPipeline(pipeline);
    passEncoder.setBindGroup(0, this._gpuCompositeBindGroup);
    passEncoder.draw(3, 1, 0, 0);
  }

  /**
   * Convenience wrapper that encodes halo preparation and the final composite pass into
   * `commandEncoder`, writing into `targetTextureView`.
   */
  public encodeGPU(
    device: GPUDevice,
    commandEncoder: GPUCommandEncoder,
    inputTextureView: GPUTextureView,
    targetTextureView: GPUTextureView,
    width: number,
    height: number,
  ): void {
    this.prepareGPU(device, commandEncoder, inputTextureView, width, height);
    const pass = commandEncoder.beginRenderPass({
      colorAttachments: [
        {
          view: targetTextureView,
          loadOp: "clear",
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          storeOp: "store",
        },
      ],
    });
    this.renderGPU(device, pass, inputTextureView, width, height);
    pass.end();
  }

  public destroy(): void {
    this._releaseGL();
    this._releaseGPU();
  }

  private _ensureAtlas(): AsciiAtlasData {
    const key = `${this.ramp}\0${this.fontFamily}`;
    if (this._atlas && this._atlasKey === key) {
      return this._atlas;
    }
    this._atlas = buildAsciiGlyphAtlas(this.ramp, this.fontFamily);
    this._atlasKey = key;
    this._atlasVersion++;
    return this._atlas;
  }

  private _ensureGLAtlas(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    atlas: AsciiAtlasData,
  ): WebGLTexture {
    if (this._glAtlasTex && this._glAtlasVersion === this._atlasVersion) {
      return this._glAtlasTex;
    }
    if (this._glAtlasTex) {
      gl.deleteTexture(this._glAtlasTex);
    }
    // Atlas rows are stored top-down (row 0 = top); shaders invert cellLocal.y to sample upright.
    const tex = createGLTexture(gl, atlas.width, atlas.height, atlas.data, false);
    this._glAtlasTex = tex;
    this._glAtlasVersion = this._atlasVersion;
    return tex;
  }

  private _ensureGLGridTargets(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    cols: number,
    rows: number,
  ): GLGridTargets {
    if (this._glGridTargets && this._glGridCols === cols && this._glGridRows === rows) {
      return this._glGridTargets;
    }
    this._releaseGLGridTargets(gl);
    const targets: GLGridTargets = {
      cellLight: createGLTarget(gl, cols, rows),
      blurTemp: createGLTarget(gl, cols, rows),
      nearHalo: createGLTarget(gl, cols, rows),
      farHalo: createGLTarget(gl, cols, rows),
    };
    this._glGridTargets = targets;
    this._glGridCols = cols;
    this._glGridRows = rows;
    return targets;
  }

  private _releaseGLGridTargets(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    const t = this._glGridTargets;
    if (t) {
      deleteGLTarget(gl, t.cellLight);
      deleteGLTarget(gl, t.blurTemp);
      deleteGLTarget(gl, t.nearHalo);
      deleteGLTarget(gl, t.farHalo);
    }
    this._glGridTargets = null;
    this._glGridCols = 0;
    this._glGridRows = 0;
  }

  private _releaseGL(): void {
    const gl = this._glContext;
    if (gl) {
      this._releaseGLGridTargets(gl);
      if (this._glCellProgram) gl.deleteProgram(this._glCellProgram);
      if (this._glBlurProgram) gl.deleteProgram(this._glBlurProgram);
      if (this._glCompositeProgram) gl.deleteProgram(this._glCompositeProgram);
      if (this._glQuadBuffer) gl.deleteBuffer(this._glQuadBuffer);
      if (this._glAtlasTex) gl.deleteTexture(this._glAtlasTex);
      if (this._glDummyTex) gl.deleteTexture(this._glDummyTex);
      if (this._glSourceTex) gl.deleteTexture(this._glSourceTex);
      if (this._glVao) (gl as WebGL2RenderingContext).deleteVertexArray(this._glVao);
    }
    this._glContext = null;
    this._glCellProgram = null;
    this._glBlurProgram = null;
    this._glCompositeProgram = null;
    this._glCellLoc = null;
    this._glBlurLoc = null;
    this._glCompositeLoc = null;
    this._glQuadBuffer = null;
    this._glVao = null;
    this._glAtlasTex = null;
    this._glAtlasVersion = -1;
    this._glDummyTex = null;
    this._glSourceTex = null;
    this._glSourceWidth = 0;
    this._glSourceHeight = 0;
  }

  private _initGL(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    const isWebGL2 =
      typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
    const vs = isWebGL2 ? VS_GLSL300 : VS_GLSL100;
    const attribs: readonly (readonly [number, string])[] = [[POSITION_LOCATION, "a_position"]];

    const cellProgram = compileProgram(
      gl,
      vs,
      isWebGL2 ? cellLightGLSL : cellLightGLSL100,
      "AsciiPostProcessor.CellLight",
      attribs,
    );
    const blurProgram = compileProgram(
      gl,
      vs,
      isWebGL2 ? blurGLSL : blurGLSL100,
      "AsciiPostProcessor.Blur",
      attribs,
    );
    const compositeProgram = compileProgram(
      gl,
      vs,
      isWebGL2 ? compositeGLSL : compositeGLSL100,
      "AsciiPostProcessor.Composite",
      attribs,
    );

    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    const buffer = gl.createBuffer();
    if (!buffer) {
      gl.deleteProgram(cellProgram);
      gl.deleteProgram(blurProgram);
      gl.deleteProgram(compositeProgram);
      throw new Error("AsciiPostProcessor: createBuffer() failed (context lost?).");
    }

    const prevBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

    if (isWebGL2) {
      const gl2 = gl as WebGL2RenderingContext;
      const prevVao = gl2.getParameter(gl2.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
      const vao = gl2.createVertexArray();
      gl2.bindVertexArray(vao);
      gl2.enableVertexAttribArray(POSITION_LOCATION);
      gl2.vertexAttribPointer(POSITION_LOCATION, 2, gl.FLOAT, false, 0, 0);
      gl2.bindVertexArray(prevVao);
      this._glVao = vao;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, prevBuffer);

    const prevTexture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    const dummyTex = createGLTexture(gl, 1, 1, DUMMY_BLACK_PIXEL, false);
    gl.bindTexture(gl.TEXTURE_2D, prevTexture);

    this._glCellLoc = {
      inputTexture: gl.getUniformLocation(cellProgram, "u_inputTexture"),
      atlasTexture: gl.getUniformLocation(cellProgram, "u_atlasTexture"),
      gridSize: gl.getUniformLocation(cellProgram, "u_gridSize"),
      glyphCount: gl.getUniformLocation(cellProgram, "u_glyphCount"),
      contrast: gl.getUniformLocation(cellProgram, "u_contrast"),
      monoColor: gl.getUniformLocation(cellProgram, "u_monoColor"),
      monoMix: gl.getUniformLocation(cellProgram, "u_monoMix"),
      edgeThreshold: gl.getUniformLocation(cellProgram, "u_edgeThreshold"),
      totalGlyphs: gl.getUniformLocation(cellProgram, "u_totalGlyphs"),
    };
    this._glBlurLoc = {
      sourceTexture: gl.getUniformLocation(blurProgram, "u_sourceTexture"),
      texelSize: gl.getUniformLocation(blurProgram, "u_texelSize"),
      direction: gl.getUniformLocation(blurProgram, "u_direction"),
      sigma: gl.getUniformLocation(blurProgram, "u_sigma"),
      squareInput: gl.getUniformLocation(blurProgram, "u_squareInput"),
    };
    this._glCompositeLoc = {
      inputTexture: gl.getUniformLocation(compositeProgram, "u_inputTexture"),
      atlasTexture: gl.getUniformLocation(compositeProgram, "u_atlasTexture"),
      nearHaloTexture: gl.getUniformLocation(compositeProgram, "u_nearHaloTexture"),
      farHaloTexture: gl.getUniformLocation(compositeProgram, "u_farHaloTexture"),
      gridSize: gl.getUniformLocation(compositeProgram, "u_gridSize"),
      atlasTileSize: gl.getUniformLocation(compositeProgram, "u_atlasTileSize"),
      glyphCount: gl.getUniformLocation(compositeProgram, "u_glyphCount"),
      contrast: gl.getUniformLocation(compositeProgram, "u_contrast"),
      backgroundOpacity: gl.getUniformLocation(compositeProgram, "u_backgroundOpacity"),
      haloIntensity: gl.getUniformLocation(compositeProgram, "u_haloIntensity"),
      monoColor: gl.getUniformLocation(compositeProgram, "u_monoColor"),
      monoMix: gl.getUniformLocation(compositeProgram, "u_monoMix"),
      edgeThreshold: gl.getUniformLocation(compositeProgram, "u_edgeThreshold"),
      totalGlyphs: gl.getUniformLocation(compositeProgram, "u_totalGlyphs"),
    };

    this._glContext = gl;
    this._glCellProgram = cellProgram;
    this._glBlurProgram = blurProgram;
    this._glCompositeProgram = compositeProgram;
    this._glQuadBuffer = buffer;
    this._glDummyTex = dummyTex;
  }

  private _ensureGPU(device: GPUDevice): void {
    const format = this._resolveTargetFormat();
    if (
      this._gpuCompositePipeline &&
      this._gpuDevice === device &&
      this._gpuTargetFormat === format
    ) {
      return;
    }
    this._releaseGPU();
    this._initGPU(device, format);
  }

  private _initGPU(device: GPUDevice, targetFormat: GPUTextureFormat): void {
    this._gpuDevice = device;
    this._gpuTargetFormat = targetFormat;

    const cellModule = device.createShaderModule({ code: cellLightWGSL });
    const blurModule = device.createShaderModule({ code: blurWGSL });
    const compositeModule = device.createShaderModule({ code: compositeWGSL });

    this._gpuCellUniformBuffer = device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._gpuBlurUniformBuffers = [];
    for (let i = 0; i < 4; i++) {
      this._gpuBlurUniformBuffers.push(
        device.createBuffer({
          size: 32,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        }),
      );
    }
    this._gpuCompositeUniformBuffer = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this._gpuSampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });

    this._gpuDummyTex = device.createTexture({
      size: { width: 1, height: 1 },
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this._gpuDummyTex },
      DUMMY_BLACK_PIXEL,
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1 },
    );
    this._gpuDummyView = this._gpuDummyTex.createView();

    this._gpuCellPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: cellModule, entryPoint: "vsMain" },
      fragment: { module: cellModule, entryPoint: "fsMain", targets: [{ format: "rgba8unorm" }] },
      primitive: { topology: "triangle-list" },
    });
    this._gpuBlurPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: blurModule, entryPoint: "vsMain" },
      fragment: { module: blurModule, entryPoint: "fsMain", targets: [{ format: "rgba8unorm" }] },
      primitive: { topology: "triangle-list" },
    });
    this._gpuCompositePipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: compositeModule, entryPoint: "vsMain" },
      fragment: {
        module: compositeModule,
        entryPoint: "fsMain",
        targets: [{ format: targetFormat }],
      },
      primitive: { topology: "triangle-list" },
    });
  }

  private _ensureGPUAtlas(device: GPUDevice, atlas: AsciiAtlasData): GPUTextureView {
    if (this._gpuAtlasView && this._gpuAtlasVersion === this._atlasVersion) {
      return this._gpuAtlasView;
    }
    if (this._gpuAtlasTex) {
      this._gpuAtlasTex.destroy();
    }
    const tex = device.createTexture({
      size: { width: atlas.width, height: atlas.height },
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: tex },
      atlas.data as Uint8Array<ArrayBuffer>,
      { bytesPerRow: atlas.width * 4, rowsPerImage: atlas.height },
      { width: atlas.width, height: atlas.height },
    );
    this._gpuAtlasTex = tex;
    this._gpuAtlasView = tex.createView();
    this._gpuAtlasVersion = this._atlasVersion;
    return this._gpuAtlasView;
  }

  private _ensureGPUGridTargets(device: GPUDevice, cols: number, rows: number): GPUGridTargets {
    if (this._gpuGridTargets && this._gpuGridCols === cols && this._gpuGridRows === rows) {
      return this._gpuGridTargets;
    }
    this._releaseGPUGridTargets();

    const makeTex = (): GPUTexture =>
      device.createTexture({
        size: { width: cols, height: rows },
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });

    const cellLightTex = makeTex();
    const blurTempTex = makeTex();
    const nearHaloTex = makeTex();
    const farHaloTex = makeTex();
    const targets: GPUGridTargets = {
      cellLightTex,
      cellLightView: cellLightTex.createView(),
      blurTempTex,
      blurTempView: blurTempTex.createView(),
      nearHaloTex,
      nearHaloView: nearHaloTex.createView(),
      farHaloTex,
      farHaloView: farHaloTex.createView(),
    };

    const blurPipeline = this._gpuBlurPipeline;
    const sampler = this._gpuSampler;
    if (!blurPipeline || !sampler || this._gpuBlurUniformBuffers.length !== 4) {
      throw new Error("AsciiPostProcessor: WebGPU blur pipeline is not initialized.");
    }
    const layout = blurPipeline.getBindGroupLayout(0);
    const sources: GPUTextureView[] = [
      targets.cellLightView,
      targets.blurTempView,
      targets.cellLightView,
      targets.blurTempView,
    ];
    for (let i = 0; i < 4; i++) {
      this._gpuBlurBindGroups[i] = device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: sources[i]! },
          { binding: 2, resource: { buffer: this._gpuBlurUniformBuffers[i]! } },
        ],
      });
    }

    this._gpuGridTargets = targets;
    this._gpuGridCols = cols;
    this._gpuGridRows = rows;
    return targets;
  }

  private _writeBlurUniforms(
    device: GPUDevice,
    passIndex: number,
    texelX: number,
    texelY: number,
    dirX: number,
    dirY: number,
    sigma: number,
    squareInput: number,
  ): void {
    const d = this._blurUniformData[passIndex]!;
    d[0] = texelX;
    d[1] = texelY;
    d[2] = dirX;
    d[3] = dirY;
    d[4] = sigma;
    d[5] = squareInput;
    d[6] = 0.0;
    d[7] = 0.0;
    device.queue.writeBuffer(this._gpuBlurUniformBuffers[passIndex]!, 0, d);
  }

  private _recordGPUBlurPass(
    commandEncoder: GPUCommandEncoder,
    pipeline: GPURenderPipeline,
    targetView: GPUTextureView,
    passIndex: number,
  ): void {
    const bindGroup = this._gpuBlurBindGroups[passIndex];
    if (!bindGroup) {
      throw new Error("AsciiPostProcessor: WebGPU blur bind group is not initialized.");
    }
    const pass = commandEncoder.beginRenderPass({
      colorAttachments: [
        {
          view: targetView,
          loadOp: "clear",
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3, 1, 0, 0);
    pass.end();
  }

  private _releaseGPUGridTargets(): void {
    const t = this._gpuGridTargets;
    if (t) {
      t.cellLightTex.destroy();
      t.blurTempTex.destroy();
      t.nearHaloTex.destroy();
      t.farHaloTex.destroy();
    }
    this._gpuGridTargets = null;
    this._gpuGridCols = 0;
    this._gpuGridRows = 0;
    this._gpuBlurBindGroups = [null, null, null, null];
    this._gpuHaloReady = false;
  }

  private _releaseGPU(): void {
    this._releaseGPUGridTargets();
    this._gpuCellUniformBuffer?.destroy();
    for (const buf of this._gpuBlurUniformBuffers) {
      buf.destroy();
    }
    this._gpuBlurUniformBuffers = [];
    this._gpuCompositeUniformBuffer?.destroy();
    this._gpuAtlasTex?.destroy();
    this._gpuDummyTex?.destroy();

    this._gpuCellUniformBuffer = null;
    this._gpuCompositeUniformBuffer = null;
    this._gpuAtlasTex = null;
    this._gpuAtlasView = null;
    this._gpuAtlasVersion = -1;
    this._gpuDummyTex = null;
    this._gpuDummyView = null;
    this._gpuSampler = null;
    this._gpuCellPipeline = null;
    this._gpuBlurPipeline = null;
    this._gpuCompositePipeline = null;
    this._gpuCellBindGroup = null;
    this._gpuCellInputView = null;
    this._gpuCellAtlasView = null;
    this._gpuCompositeBindGroup = null;
    this._gpuCompInputView = null;
    this._gpuCompAtlasView = null;
    this._gpuCompNearView = null;
    this._gpuCompFarView = null;
    this._gpuTargetFormat = null;
    this._gpuDevice = null;
  }

  private _resolveTargetFormat(): GPUTextureFormat {
    if (undefined !== this.targetFormat) return this.targetFormat;
    const gpu = (globalThis as { navigator?: { gpu?: GPU } }).navigator?.gpu;
    return gpu ? gpu.getPreferredCanvasFormat() : "bgra8unorm";
  }
}
