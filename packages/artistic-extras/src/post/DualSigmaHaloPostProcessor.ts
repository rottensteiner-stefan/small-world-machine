import downsampleGLSL from "./shaders/DualSigmaDownsample.frag.glsl?raw";
import downsampleGLSL100 from "./shaders/DualSigmaDownsample.frag.glsl100?raw";
import downsampleWGSL from "./shaders/DualSigmaDownsample.frag.wgsl?raw";
import blurGLSL from "./shaders/DualSigmaBlur.frag.glsl?raw";
import blurGLSL100 from "./shaders/DualSigmaBlur.frag.glsl100?raw";
import blurWGSL from "./shaders/DualSigmaBlur.frag.wgsl?raw";
import compositeGLSL from "./shaders/DualSigmaComposite.frag.glsl?raw";
import compositeGLSL100 from "./shaders/DualSigmaComposite.frag.glsl100?raw";
import compositeWGSL from "./shaders/DualSigmaComposite.frag.wgsl?raw";
import { compileProgram } from "@small-world-machine/engine";
import {
  HALO_DEFAULT_ANISOTROPY,
  HALO_DEFAULT_FAR_POWER,
  HALO_DEFAULT_FAR_SIGMA,
  HALO_DEFAULT_FAR_WEIGHT,
  HALO_DEFAULT_GRID_DIVISOR,
  HALO_DEFAULT_INTENSITY,
  HALO_DEFAULT_NEAR_SIGMA,
  HALO_DEFAULT_NEAR_WEIGHT,
  HALO_DEFAULT_TINT,
  computeDualSigmaAxes,
  computeHaloGrid,
  type DualSigmaHaloPreset,
} from "../math/DualSigmaHalo.js";

export interface DualSigmaHaloPostProcessorOptions {
  /** @domain sub-resolution grid divisor in pixels per halo cell (default 8). */
  gridDivisor?: number;
  /** @domain overall multiplier on the combined halo (default 1.0; <=0.001 skips offscreen passes). */
  intensity?: number;
  /** @domain vertical Gaussian sigma of the linear near halo in grid cells (default 0.76). */
  nearSigma?: number;
  /** @domain vertical Gaussian sigma of the power-weighted far halo in grid cells (default 2.7). */
  farSigma?: number;
  /** @domain linear blend weight of the near halo (default 0.42). */
  nearWeight?: number;
  /** @domain blend weight of the far highlight halo (default 1.07). */
  farWeight?: number;
  /** @domain highlight selectivity exponent applied before the far blur (default 2.0). */
  farPower?: number;
  /** @domain horizontal-to-vertical sigma multiplier for anamorphic streaks (default 1.0). */
  anisotropy?: number;
  /** @domain normalized RGB color tint applied to the combined halo. */
  tint?: readonly [number, number, number];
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

interface GLDownsampleLocations {
  inputTexture: WebGLUniformLocation | null;
  cellSpan: WebGLUniformLocation | null;
}

interface GLBlurLocations {
  sourceTexture: WebGLUniformLocation | null;
  texelSize: WebGLUniformLocation | null;
  direction: WebGLUniformLocation | null;
  sigma: WebGLUniformLocation | null;
  power: WebGLUniformLocation | null;
}

interface GLCompositeLocations {
  inputTexture: WebGLUniformLocation | null;
  nearHaloTexture: WebGLUniformLocation | null;
  farHaloTexture: WebGLUniformLocation | null;
  tint: WebGLUniformLocation | null;
  intensity: WebGLUniformLocation | null;
  nearWeight: WebGLUniformLocation | null;
  farWeight: WebGLUniformLocation | null;
}

interface GLTarget {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
}

interface GLGridTargets {
  down: GLTarget;
  blurTemp: GLTarget;
  nearHalo: GLTarget;
  farHalo: GLTarget;
}

interface GPUGridTargets {
  downTex: GPUTexture;
  downView: GPUTextureView;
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
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) {
    throw new Error("DualSigmaHaloPostProcessor: createTexture() failed.");
  }
  const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip);
  return tex;
}

function createGLTarget(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  width: number,
  height: number,
): GLTarget {
  const tex = createGLTexture(gl, width, height, null);
  const fbo = gl.createFramebuffer();
  if (!fbo) {
    gl.deleteTexture(tex);
    throw new Error("DualSigmaHaloPostProcessor: createFramebuffer() failed.");
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    throw new Error(`DualSigmaHaloPostProcessor: incomplete framebuffer (status ${status}).`);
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
 * Standalone sub-resolution dual-sigma halo post-processor generalized from `waves_fxd.py`.
 * Combines a tight linear near glow with a wider power-weighted (`light^farPower`) highlight halo
 * on a downsampled grid and composites the result via non-clipping screen blend across all 3 tiers.
 */
export class DualSigmaHaloPostProcessor {
  /** @domain sub-resolution grid divisor in pixels per halo cell. */
  public gridDivisor: number;
  /** @domain overall multiplier on the combined halo (<=0.001 skips offscreen passes). */
  public intensity: number;
  /** @domain vertical Gaussian sigma of the linear near halo in grid cells. */
  public nearSigma: number;
  /** @domain vertical Gaussian sigma of the power-weighted far halo in grid cells. */
  public farSigma: number;
  /** @domain linear blend weight of the near halo. */
  public nearWeight: number;
  /** @domain blend weight of the far highlight halo. */
  public farWeight: number;
  /** @domain highlight selectivity exponent applied before the far blur. */
  public farPower: number;
  /** @domain horizontal-to-vertical sigma multiplier for anamorphic streaks. */
  public anisotropy: number;
  /** @domain normalized RGB color tint applied to the combined halo. */
  public tint: readonly [number, number, number];
  /** WebGPU color target format; see {@link DualSigmaHaloPostProcessorOptions.targetFormat}. */
  public targetFormat: GPUTextureFormat | undefined;

  // Cached WebGL state
  private _glContext: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private _glDownProgram: WebGLProgram | null = null;
  private _glBlurProgram: WebGLProgram | null = null;
  private _glCompositeProgram: WebGLProgram | null = null;
  private _glDownLoc: GLDownsampleLocations | null = null;
  private _glBlurLoc: GLBlurLocations | null = null;
  private _glCompositeLoc: GLCompositeLocations | null = null;
  private _glQuadBuffer: WebGLBuffer | null = null;
  private _glVao: WebGLVertexArrayObject | null = null;
  private _glDummyTex: WebGLTexture | null = null;
  private _glSourceTex: WebGLTexture | null = null;
  private _glSourceWidth: number = 0;
  private _glSourceHeight: number = 0;
  private _glGridTargets: GLGridTargets | null = null;
  private _glGridWidth: number = 0;
  private _glGridHeight: number = 0;

  // Cached WebGPU state
  private _gpuDevice: GPUDevice | null = null;
  private _gpuTargetFormat: GPUTextureFormat | null = null;
  private _gpuDownPipeline: GPURenderPipeline | null = null;
  private _gpuBlurPipeline: GPURenderPipeline | null = null;
  private _gpuCompositePipeline: GPURenderPipeline | null = null;
  private _gpuSampler: GPUSampler | null = null;
  private _gpuDownUniformBuffer: GPUBuffer | null = null;
  private _gpuBlurUniformBuffers: GPUBuffer[] = [];
  private _gpuCompositeUniformBuffer: GPUBuffer | null = null;
  private _gpuDummyTex: GPUTexture | null = null;
  private _gpuDummyView: GPUTextureView | null = null;
  private _gpuGridTargets: GPUGridTargets | null = null;
  private _gpuGridWidth: number = 0;
  private _gpuGridHeight: number = 0;
  private _gpuDownBindGroup: GPUBindGroup | null = null;
  private _gpuDownInputView: GPUTextureView | null = null;
  private _gpuBlurBindGroups: (GPUBindGroup | null)[] = [null, null, null, null];
  private _gpuCompositeBindGroup: GPUBindGroup | null = null;
  private _gpuCompInputView: GPUTextureView | null = null;
  private _gpuCompNearView: GPUTextureView | null = null;
  private _gpuCompFarView: GPUTextureView | null = null;
  private _gpuHaloReady: boolean = false;

  // Pre-allocated uniform scratch buffers (zero per-frame allocation)
  private readonly _downUniformData: Float32Array<ArrayBuffer> = new Float32Array(4);
  private readonly _blurUniformData: Float32Array<ArrayBuffer>[] = [
    new Float32Array(8),
    new Float32Array(8),
    new Float32Array(8),
    new Float32Array(8),
  ];
  private readonly _compositeUniformData: Float32Array<ArrayBuffer> = new Float32Array(8);

  constructor(options: DualSigmaHaloPostProcessorOptions = {}) {
    this.gridDivisor = options.gridDivisor ?? HALO_DEFAULT_GRID_DIVISOR;
    this.intensity = options.intensity ?? HALO_DEFAULT_INTENSITY;
    this.nearSigma = options.nearSigma ?? HALO_DEFAULT_NEAR_SIGMA;
    this.farSigma = options.farSigma ?? HALO_DEFAULT_FAR_SIGMA;
    this.nearWeight = options.nearWeight ?? HALO_DEFAULT_NEAR_WEIGHT;
    this.farWeight = options.farWeight ?? HALO_DEFAULT_FAR_WEIGHT;
    this.farPower = options.farPower ?? HALO_DEFAULT_FAR_POWER;
    this.anisotropy = options.anisotropy ?? HALO_DEFAULT_ANISOTROPY;
    this.tint = options.tint ?? HALO_DEFAULT_TINT;
    this.targetFormat = options.targetFormat;
  }

  public applyPreset(preset: DualSigmaHaloPreset): void {
    this.gridDivisor = preset.gridDivisor;
    this.intensity = preset.intensity;
    this.nearSigma = preset.nearSigma;
    this.farSigma = preset.farSigma;
    this.nearWeight = preset.nearWeight;
    this.farWeight = preset.farWeight;
    this.farPower = preset.farPower;
    this.anisotropy = preset.anisotropy;
    this.tint = preset.tint;
  }

  /**
   * Renders the dual-sigma halo and screen-blends it over the active WebGL framebuffer.
   * State-neutral: program, framebuffer, texture units 0..2, array buffer, viewport, render
   * toggles, and vertex-attribute state are restored on exit.
   */
  public renderGL(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    inputTexture: WebGLTexture,
    width: number,
    height: number,
  ): void {
    if (this._glContext !== gl || !this._glDownProgram) {
      this._releaseGL();
      this._initGL(gl);
    }

    const downProgram = this._glDownProgram;
    const blurProgram = this._glBlurProgram;
    const compositeProgram = this._glCompositeProgram;
    const downLoc = this._glDownLoc;
    const blurLoc = this._glBlurLoc;
    const compLoc = this._glCompositeLoc;
    const quad = this._glQuadBuffer;
    const dummyTex = this._glDummyTex;
    if (
      !downProgram ||
      !blurProgram ||
      !compositeProgram ||
      !downLoc ||
      !blurLoc ||
      !compLoc ||
      !quad ||
      !dummyTex
    ) {
      throw new Error("DualSigmaHaloPostProcessor: WebGL resources are not initialized.");
    }

    const grid = computeHaloGrid(width, height, this.gridDivisor);
    const sigmas = computeDualSigmaAxes(
      this.nearSigma,
      this.farSigma,
      grid.actualAspect,
      this.anisotropy,
    );
    const useHalo = this.intensity > HALO_EPSILON;

    const prevProgram = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const prevActiveTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    const prevTextures: (WebGLTexture | null)[] = [null, null, null];
    for (let i = 0; i < 3; i++) {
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
      const targets = this._ensureGLGridTargets(gl, grid.width, grid.height);
      const texelX = 1.0 / grid.width;
      const texelY = 1.0 / grid.height;

      gl.viewport(0, 0, grid.width, grid.height);

      // Pass 1: 4-tap bilinear box downsample to sub-resolution halo grid
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.down.fbo);
      gl.useProgram(downProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inputTexture);
      gl.uniform1i(downLoc.inputTexture, 0);
      gl.uniform2f(downLoc.cellSpan, texelX, texelY);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // Passes 2-5: separable near (linear) and far (power-weighted) Gaussian blurs
      gl.useProgram(blurProgram);
      gl.uniform1i(blurLoc.sourceTexture, 0);
      gl.uniform2f(blurLoc.texelSize, texelX, texelY);

      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.blurTemp.fbo);
      gl.bindTexture(gl.TEXTURE_2D, targets.down.tex);
      gl.uniform2f(blurLoc.direction, 1.0, 0.0);
      gl.uniform1f(blurLoc.sigma, sigmas.nearX);
      gl.uniform1f(blurLoc.power, 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.nearHalo.fbo);
      gl.bindTexture(gl.TEXTURE_2D, targets.blurTemp.tex);
      gl.uniform2f(blurLoc.direction, 0.0, 1.0);
      gl.uniform1f(blurLoc.sigma, sigmas.nearY);
      gl.uniform1f(blurLoc.power, 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.blurTemp.fbo);
      gl.bindTexture(gl.TEXTURE_2D, targets.down.tex);
      gl.uniform2f(blurLoc.direction, 1.0, 0.0);
      gl.uniform1f(blurLoc.sigma, sigmas.farX);
      gl.uniform1f(blurLoc.power, this.farPower);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.farHalo.fbo);
      gl.bindTexture(gl.TEXTURE_2D, targets.blurTemp.tex);
      gl.uniform2f(blurLoc.direction, 0.0, 1.0);
      gl.uniform1f(blurLoc.sigma, sigmas.farY);
      gl.uniform1f(blurLoc.power, 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      nearHaloTex = targets.nearHalo.tex;
      farHaloTex = targets.farHalo.tex;
    }

    // Pass 6: screen-blend upsampled near + far halos over the full-resolution input
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.viewport(0, 0, width, height);
    gl.useProgram(compositeProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inputTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, nearHaloTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, farHaloTex);
    gl.uniform1i(compLoc.inputTexture, 0);
    gl.uniform1i(compLoc.nearHaloTexture, 1);
    gl.uniform1i(compLoc.farHaloTexture, 2);
    gl.uniform3f(compLoc.tint, this.tint[0], this.tint[1], this.tint[2]);
    gl.uniform1f(compLoc.intensity, useHalo ? this.intensity : 0.0);
    gl.uniform1f(compLoc.nearWeight, this.nearWeight);
    gl.uniform1f(compLoc.farWeight, this.farWeight);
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
    for (let i = 0; i < 3; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, prevTextures[i]!);
    }
    gl.activeTexture(prevActiveTexture);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.viewport(prevViewport[0]!, prevViewport[1]!, prevViewport[2]!, prevViewport[3]!);
    gl.useProgram(prevProgram);
  }

  /**
   * Filters `sourceCanvas` through WebGL into a different canvas and returns it. Reuses a cached
   * source texture with `texSubImage2D` while dimensions remain unchanged.
   */
  public applyToCanvas(
    sourceCanvas: HTMLCanvasElement,
    targetCanvas?: HTMLCanvasElement,
  ): HTMLCanvasElement {
    if (targetCanvas === sourceCanvas) {
      throw new Error(
        "DualSigmaHaloPostProcessor.applyToCanvas: target canvas must differ from source canvas.",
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
      throw new Error(
        "DualSigmaHaloPostProcessor: Failed to obtain WebGL context on target canvas.",
      );
    }

    if (this._glContext !== gl || !this._glDownProgram) {
      this._releaseGL();
      this._initGL(gl);
    }

    const prevActiveTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    gl.activeTexture(gl.TEXTURE0);
    const prevTexture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean;

    let srcTex = this._glSourceTex;
    if (!srcTex) {
      srcTex = createGLTexture(gl, 1, 1, null);
      this._glSourceTex = srcTex;
      this._glSourceWidth = 0;
      this._glSourceHeight = 0;
    } else {
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
    }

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
   * Records the sub-resolution downsample and dual-sigma Gaussian blur passes into
   * `commandEncoder`. Call before {@link renderGPU} when `intensity > 0`.
   */
  public prepareGPU(
    device: GPUDevice,
    commandEncoder: GPUCommandEncoder,
    inputTextureView: GPUTextureView,
    width: number,
    height: number,
  ): void {
    this._ensureGPU(device);
    if (this.intensity <= HALO_EPSILON) {
      this._gpuHaloReady = false;
      return;
    }

    const downPipeline = this._gpuDownPipeline;
    const blurPipeline = this._gpuBlurPipeline;
    const sampler = this._gpuSampler;
    const downUniformBuffer = this._gpuDownUniformBuffer;
    if (
      !downPipeline ||
      !blurPipeline ||
      !sampler ||
      !downUniformBuffer ||
      this._gpuBlurUniformBuffers.length !== 4
    ) {
      throw new Error("DualSigmaHaloPostProcessor: WebGPU resources are not initialized.");
    }

    const grid = computeHaloGrid(width, height, this.gridDivisor);
    const sigmas = computeDualSigmaAxes(
      this.nearSigma,
      this.farSigma,
      grid.actualAspect,
      this.anisotropy,
    );
    const targets = this._ensureGPUGridTargets(device, grid.width, grid.height);
    const texelX = 1.0 / grid.width;
    const texelY = 1.0 / grid.height;

    const dd = this._downUniformData;
    dd[0] = texelX;
    dd[1] = texelY;
    dd[2] = 0.0;
    dd[3] = 0.0;
    device.queue.writeBuffer(downUniformBuffer, 0, dd);

    if (!this._gpuDownBindGroup || this._gpuDownInputView !== inputTextureView) {
      this._gpuDownBindGroup = device.createBindGroup({
        layout: downPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: inputTextureView },
          { binding: 2, resource: { buffer: downUniformBuffer } },
        ],
      });
      this._gpuDownInputView = inputTextureView;
    }

    this._writeBlurUniforms(device, 0, texelX, texelY, 1.0, 0.0, sigmas.nearX, 1.0);
    this._writeBlurUniforms(device, 1, texelX, texelY, 0.0, 1.0, sigmas.nearY, 1.0);
    this._writeBlurUniforms(device, 2, texelX, texelY, 1.0, 0.0, sigmas.farX, this.farPower);
    this._writeBlurUniforms(device, 3, texelX, texelY, 0.0, 1.0, sigmas.farY, 1.0);

    const downPass = commandEncoder.beginRenderPass({
      colorAttachments: [
        {
          view: targets.downView,
          loadOp: "clear",
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          storeOp: "store",
        },
      ],
    });
    downPass.setPipeline(downPipeline);
    downPass.setBindGroup(0, this._gpuDownBindGroup);
    downPass.draw(3, 1, 0, 0);
    downPass.end();

    this._recordGPUBlurPass(commandEncoder, blurPipeline, targets.blurTempView, 0);
    this._recordGPUBlurPass(commandEncoder, blurPipeline, targets.nearHaloView, 1);
    this._recordGPUBlurPass(commandEncoder, blurPipeline, targets.blurTempView, 2);
    this._recordGPUBlurPass(commandEncoder, blurPipeline, targets.farHaloView, 3);
    this._gpuHaloReady = true;
  }

  /**
   * Composites the prepared near + far halos over `inputTextureView` into an active WebGPU render
   * pass encoder using non-clipping screen blend.
   */
  public renderGPU(
    device: GPUDevice,
    passEncoder: GPURenderPassEncoder,
    inputTextureView: GPUTextureView,
    _width: number,
    _height: number,
  ): void {
    this._ensureGPU(device);
    const pipeline = this._gpuCompositePipeline;
    const uniformBuffer = this._gpuCompositeUniformBuffer;
    const sampler = this._gpuSampler;
    const dummyView = this._gpuDummyView;
    if (!pipeline || !uniformBuffer || !sampler || !dummyView) {
      throw new Error("DualSigmaHaloPostProcessor: WebGPU resources are not initialized.");
    }

    const useHalo =
      this._gpuHaloReady && this.intensity > HALO_EPSILON && this._gpuGridTargets !== null;
    const nearView = useHalo ? this._gpuGridTargets!.nearHaloView : dummyView;
    const farView = useHalo ? this._gpuGridTargets!.farHaloView : dummyView;

    const d = this._compositeUniformData;
    d[0] = this.tint[0];
    d[1] = this.tint[1];
    d[2] = this.tint[2];
    d[3] = useHalo ? this.intensity : 0.0;
    d[4] = this.nearWeight;
    d[5] = this.farWeight;
    d[6] = 0.0;
    d[7] = 0.0;
    device.queue.writeBuffer(uniformBuffer, 0, d);

    if (
      !this._gpuCompositeBindGroup ||
      this._gpuCompInputView !== inputTextureView ||
      this._gpuCompNearView !== nearView ||
      this._gpuCompFarView !== farView
    ) {
      this._gpuCompositeBindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: inputTextureView },
          { binding: 2, resource: nearView },
          { binding: 3, resource: farView },
          { binding: 4, resource: { buffer: uniformBuffer } },
        ],
      });
      this._gpuCompInputView = inputTextureView;
      this._gpuCompNearView = nearView;
      this._gpuCompFarView = farView;
    }

    passEncoder.setPipeline(pipeline);
    passEncoder.setBindGroup(0, this._gpuCompositeBindGroup);
    passEncoder.draw(3, 1, 0, 0);
  }

  /**
   * Convenience wrapper that encodes halo preparation and the final screen-blend composite into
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

  private _ensureGLGridTargets(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    width: number,
    height: number,
  ): GLGridTargets {
    if (this._glGridTargets && this._glGridWidth === width && this._glGridHeight === height) {
      return this._glGridTargets;
    }
    this._releaseGLGridTargets(gl);
    const targets: GLGridTargets = {
      down: createGLTarget(gl, width, height),
      blurTemp: createGLTarget(gl, width, height),
      nearHalo: createGLTarget(gl, width, height),
      farHalo: createGLTarget(gl, width, height),
    };
    this._glGridTargets = targets;
    this._glGridWidth = width;
    this._glGridHeight = height;
    return targets;
  }

  private _releaseGLGridTargets(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    const t = this._glGridTargets;
    if (t) {
      deleteGLTarget(gl, t.down);
      deleteGLTarget(gl, t.blurTemp);
      deleteGLTarget(gl, t.nearHalo);
      deleteGLTarget(gl, t.farHalo);
    }
    this._glGridTargets = null;
    this._glGridWidth = 0;
    this._glGridHeight = 0;
  }

  private _releaseGL(): void {
    const gl = this._glContext;
    if (gl) {
      this._releaseGLGridTargets(gl);
      if (this._glDownProgram) gl.deleteProgram(this._glDownProgram);
      if (this._glBlurProgram) gl.deleteProgram(this._glBlurProgram);
      if (this._glCompositeProgram) gl.deleteProgram(this._glCompositeProgram);
      if (this._glQuadBuffer) gl.deleteBuffer(this._glQuadBuffer);
      if (this._glDummyTex) gl.deleteTexture(this._glDummyTex);
      if (this._glSourceTex) gl.deleteTexture(this._glSourceTex);
      if (this._glVao) (gl as WebGL2RenderingContext).deleteVertexArray(this._glVao);
    }
    this._glContext = null;
    this._glDownProgram = null;
    this._glBlurProgram = null;
    this._glCompositeProgram = null;
    this._glDownLoc = null;
    this._glBlurLoc = null;
    this._glCompositeLoc = null;
    this._glQuadBuffer = null;
    this._glVao = null;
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

    const downProgram = compileProgram(
      gl,
      vs,
      isWebGL2 ? downsampleGLSL : downsampleGLSL100,
      "DualSigmaHaloPostProcessor.Downsample",
      attribs,
    );
    const blurProgram = compileProgram(
      gl,
      vs,
      isWebGL2 ? blurGLSL : blurGLSL100,
      "DualSigmaHaloPostProcessor.Blur",
      attribs,
    );
    const compositeProgram = compileProgram(
      gl,
      vs,
      isWebGL2 ? compositeGLSL : compositeGLSL100,
      "DualSigmaHaloPostProcessor.Composite",
      attribs,
    );

    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    const buffer = gl.createBuffer();
    if (!buffer) {
      gl.deleteProgram(downProgram);
      gl.deleteProgram(blurProgram);
      gl.deleteProgram(compositeProgram);
      throw new Error("DualSigmaHaloPostProcessor: createBuffer() failed (context lost?).");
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
    const dummyTex = createGLTexture(gl, 1, 1, DUMMY_BLACK_PIXEL);
    gl.bindTexture(gl.TEXTURE_2D, prevTexture);

    this._glDownLoc = {
      inputTexture: gl.getUniformLocation(downProgram, "u_inputTexture"),
      cellSpan: gl.getUniformLocation(downProgram, "u_cellSpan"),
    };
    this._glBlurLoc = {
      sourceTexture: gl.getUniformLocation(blurProgram, "u_sourceTexture"),
      texelSize: gl.getUniformLocation(blurProgram, "u_texelSize"),
      direction: gl.getUniformLocation(blurProgram, "u_direction"),
      sigma: gl.getUniformLocation(blurProgram, "u_sigma"),
      power: gl.getUniformLocation(blurProgram, "u_power"),
    };
    this._glCompositeLoc = {
      inputTexture: gl.getUniformLocation(compositeProgram, "u_inputTexture"),
      nearHaloTexture: gl.getUniformLocation(compositeProgram, "u_nearHaloTexture"),
      farHaloTexture: gl.getUniformLocation(compositeProgram, "u_farHaloTexture"),
      tint: gl.getUniformLocation(compositeProgram, "u_tint"),
      intensity: gl.getUniformLocation(compositeProgram, "u_intensity"),
      nearWeight: gl.getUniformLocation(compositeProgram, "u_nearWeight"),
      farWeight: gl.getUniformLocation(compositeProgram, "u_farWeight"),
    };

    this._glContext = gl;
    this._glDownProgram = downProgram;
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

    const downModule = device.createShaderModule({ code: downsampleWGSL });
    const blurModule = device.createShaderModule({ code: blurWGSL });
    const compositeModule = device.createShaderModule({ code: compositeWGSL });

    this._gpuDownUniformBuffer = device.createBuffer({
      size: 16,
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
      size: 32,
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

    this._gpuDownPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: downModule, entryPoint: "vsMain" },
      fragment: { module: downModule, entryPoint: "fsMain", targets: [{ format: "rgba8unorm" }] },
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

  private _ensureGPUGridTargets(device: GPUDevice, width: number, height: number): GPUGridTargets {
    if (this._gpuGridTargets && this._gpuGridWidth === width && this._gpuGridHeight === height) {
      return this._gpuGridTargets;
    }
    this._releaseGPUGridTargets();

    const makeTex = (): GPUTexture =>
      device.createTexture({
        size: { width, height },
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });

    const downTex = makeTex();
    const blurTempTex = makeTex();
    const nearHaloTex = makeTex();
    const farHaloTex = makeTex();
    const targets: GPUGridTargets = {
      downTex,
      downView: downTex.createView(),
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
      throw new Error("DualSigmaHaloPostProcessor: WebGPU blur pipeline is not initialized.");
    }
    const layout = blurPipeline.getBindGroupLayout(0);
    const sources: GPUTextureView[] = [
      targets.downView,
      targets.blurTempView,
      targets.downView,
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
    this._gpuGridWidth = width;
    this._gpuGridHeight = height;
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
    power: number,
  ): void {
    const d = this._blurUniformData[passIndex]!;
    d[0] = texelX;
    d[1] = texelY;
    d[2] = dirX;
    d[3] = dirY;
    d[4] = sigma;
    d[5] = power;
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
      throw new Error("DualSigmaHaloPostProcessor: WebGPU blur bind group is not initialized.");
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
      t.downTex.destroy();
      t.blurTempTex.destroy();
      t.nearHaloTex.destroy();
      t.farHaloTex.destroy();
    }
    this._gpuGridTargets = null;
    this._gpuGridWidth = 0;
    this._gpuGridHeight = 0;
    this._gpuBlurBindGroups = [null, null, null, null];
    this._gpuHaloReady = false;
  }

  private _releaseGPU(): void {
    this._releaseGPUGridTargets();
    this._gpuDownUniformBuffer?.destroy();
    for (const buf of this._gpuBlurUniformBuffers) {
      buf.destroy();
    }
    this._gpuBlurUniformBuffers = [];
    this._gpuCompositeUniformBuffer?.destroy();
    this._gpuDummyTex?.destroy();

    this._gpuDownUniformBuffer = null;
    this._gpuCompositeUniformBuffer = null;
    this._gpuDummyTex = null;
    this._gpuDummyView = null;
    this._gpuSampler = null;
    this._gpuDownPipeline = null;
    this._gpuBlurPipeline = null;
    this._gpuCompositePipeline = null;
    this._gpuDownBindGroup = null;
    this._gpuDownInputView = null;
    this._gpuCompositeBindGroup = null;
    this._gpuCompInputView = null;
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
