import FULLSCREEN_VERT_WGSL from "../shaders/PostProcess.vert.wgsl?raw";
import VOLUMETRIC_FOG_FRAG_WGSL from "../shaders/VolumetricFog.frag.wgsl?raw";
import FROXEL_INJECT_WGSL from "../../shaders/source/web_gpu/compute/froxel_inject.wgsl?raw";
import FROXEL_REPROJECT_WGSL from "../../shaders/source/web_gpu/compute/froxel_reproject.wgsl?raw";
import FROXEL_INTEGRATE_WGSL from "../../shaders/source/web_gpu/compute/froxel_integrate.wgsl?raw";

import type { VolumetricFogElement } from "../elements/index.js";
import { Camera } from "../../../core/cameras/Camera.js";
import { MAX_CLUSTERED_LIGHTS_PER_TYPE } from "../../../core/lights/index.js";
import type { FogVolume } from "../../../core/objects/FogVolume.js";
import { Color } from "../../../core/colors/index.js";
import { VolumetricTexture } from "../../../core/textures/index.js";
import {
  DEFAULT_CLUSTER_TILE_SIZE,
  DEFAULT_CLUSTER_Z_SLICES,
  Matrix4,
  Vector3D,
  computeClusterCounts,
} from "../../../math/index.js";
import { TextureFilter, TextureWrap } from "../../../enums/index.js";
import type { WebGPURenderer } from "../../WebGPU/WebGPURenderer.js";
import { PostEffectPipelineGate } from "../PostEffectPipelineGate.js";
import type { PostEffectPass, PostEffectPassContext } from "../PostEffectPass.js";

/** Uniform-array capacity of FogVolumes per pass (matches `FogVolumeData[16]` in the shaders). */
const MAX_FOG_VOLUMES = 16;

/** Total float slots of the per-volume density-mask bind array (always kept fully bound). */
const MAX_MASK_SLOTS = 8;

/** Float offset of `scatterTint` (vec4) in FroxelUniforms, right after the 16 FogVolumeData. */
const SCATTER_TINT_OFFSET = 32 + MAX_FOG_VOLUMES * 32;

/** Float offset of the per-light scale arrays, after `scatterTint`. */
const LIGHT_SCALE_OFFSET = SCATTER_TINT_OFFSET + 4;

/** Float offset of the element-mask box uniforms (2 vec4), appended so existing lanes never shift. */
const ELEMENT_MASK_OFFSET = LIGHT_SCALE_OFFSET + 2 * MAX_CLUSTERED_LIGHTS_PER_TYPE;

/** Total floats of FroxelUniforms: base + volumes + 64 point + 64 spot light scales + mask box. */
const INJECT_UNIFORM_FLOATS = ELEMENT_MASK_OFFSET + 8;

/** Float offset of the element-mask box uniforms in FroxelIntegrationSettings (appended to 108). */
const INTEGRATE_MASK_OFFSET = 108;

/** Total floats of FroxelIntegrationSettings after the appended mask box uniforms. */
const INTEGRATE_UNIFORM_FLOATS = INTEGRATE_MASK_OFFSET + 8;

/**
 * Smallest cluster grid (per axis) the froxel volume may inherit. Below this (e.g. the 1x1x1 grid of
 * `clusteredLighting.enabled = false`, or a huge tile size) the fog would degenerate into a
 * full-screen constant, so it builds its own grid instead -- see `_resolveVolumeDims`.
 */
const MIN_INHERITED_FROXEL_DIMS: readonly [number, number, number] = [16, 9, 8];

/** Neutral mask-box sentinels uploaded when no element mask is bound (identity sample is a no-op). */
const NEUTRAL_MASK_POSITION: Vector3D = new Vector3D(0, 0, 0);
const NEUTRAL_MASK_SIZE: Vector3D = new Vector3D(1, 1, 1);

/**
 * Interleaved-Gradient-Noise-style hash (after Jorge Jimenez 2014) for the temporal sub-voxel jitter.
 * Called with constant (x, y) per axis it is a per-frame pseudo-random sequence, not a screen pattern.
 */
function ign(x: number, y: number, frame: number): number {
  const magic = 52.9829189 * (((0.06711056 * x + 0.00583715 * y + 0.00583715 * frame) % 1.0) + 1.0);
  return magic - Math.floor(magic);
}

/**
 * WebGPU implementation of true 3D volumetric fog ("Froxel Stage 3", Phase 1).
 *
 * Option R coupling: The froxel volume reuses the clustered light grid (16x16pt tiles, log-staggered
 * depth slices) while that grid is fine enough (`MIN_INHERITED_FROXEL_DIMS`). With a degenerate
 * cluster grid (`clusteredLighting.enabled = false` -> 1x1x1) the fog owns a default-sized grid and
 * `froxel_inject.wgsl` maps each froxel cell onto the cluster cell holding its light list.
 *
 * Phase 1 Multi-Pass Pipeline:
 *  1. Injection (Compute, `froxel_inject.wgsl`): Injects per-froxel in-scattering (sigma_s * L) and
 *     extinction from the clustered light lists and FogVolumes into a transient 3D volume texture `_injectedTexture` (rgba16float).
 *  2. Reprojection & TAA (Compute, `froxel_reproject.wgsl`): Blends current frame with previous
 *     frame's history volume using 3D AABB 7-tap variance clamping and sub-voxel jitter to
 *     eliminate IGN noise and slice stepping.
 *  3. In-Register Integration (Compute, `froxel_integrate.wgsl`): Walks along depth slices in
 *     registers with `@workgroup_size(8, 8, 1)`, evaluates directional CSM self-shadowing and the
 *     Decima Powder Effect, storing accumulated optical depth and radiance into `_integratedTexture`.
 *  4. Single-Tap Composite (Fragment, `VolumetricFog.frag.wgsl`): Reconstructs depth and performs
 *     a single hardware-trilinear 3D texture sample, writing into the HDR buffer before tonemapping.
 */
export class VolumetricFogPassGPU implements PostEffectPass {
  private readonly _device: GPUDevice;

  private _volumeSampler?: GPUSampler;
  private _shadowSampler?: GPUSampler;

  // --- 1. Injection Compute Pipeline ---
  private _injectPipeline?: GPUComputePipeline;
  private _injectBGL!: GPUBindGroupLayout;
  private _injectUniformBuffer!: GPUBuffer;
  /** FroxelUniforms in froxel_inject.wgsl: invView + 4x vec4f + 16x FogVolumeData + 2x per-light scale arrays. */
  private readonly _injectUniformData: Float32Array = new Float32Array(INJECT_UNIFORM_FLOATS);

  // --- 2. Reprojection Compute Pipeline (Temporal Filtering) ---
  private _reprojectPipeline!: GPUComputePipeline;
  private _reprojectBGL!: GPUBindGroupLayout;
  private _reprojectUniformBuffer!: GPUBuffer;
  /** 44 floats: FroxelReprojectSettings (invViewProj + prevViewProj + 3x vec4f). */
  private readonly _reprojectUniformData: Float32Array = new Float32Array(44);

  // --- 3. Integration Compute Pipeline (In-Register Prefix-Sum) ---
  private _integratePipeline!: GPUComputePipeline;
  private _integrateBGL!: GPUBindGroupLayout;
  private _integrateUniformBuffer!: GPUBuffer;
  /** 116 floats: FroxelIntegrationSettings (invViewProj + 7x vec4f + 4x mat4x4f + mask box). */
  private readonly _integrateUniformData: Float32Array = new Float32Array(INTEGRATE_UNIFORM_FLOATS);

  // --- 3D density masks (element-global + per FogVolume) ---
  private readonly _maskTextures = new Map<
    VolumetricTexture,
    { texture: GPUTexture; view: GPUTextureView }
  >();
  private _identityMask: VolumetricTexture | undefined = undefined;
  /** Mask texture bound to the element-global slots (identity placeholder when none is set). */
  private _elementMaskBinding: VolumetricTexture | null = null;
  /** Per-volume mask textures bound to the inject slots (identity placeholder per absent mask). */
  private readonly _volumeMaskBindings: (VolumetricTexture | null)[] = new Array(
    MAX_MASK_SLOTS,
  ).fill(null);
  /** Reference identity of the last bound mask set (slot 0 = element mask, then the volume slots); a change invalidates the cached bind groups. */
  private readonly _maskSignature: (VolumetricTexture | null)[] = new Array(
    1 + MAX_MASK_SLOTS,
  ).fill(null);
  private readonly _scratchSignature: (VolumetricTexture | null)[] = new Array(
    1 + MAX_MASK_SLOTS,
  ).fill(null);

  // --- 4. Composite Render Pipeline (Single-Tap Trilinear Fragment Lookup) ---
  private _compositePipeline!: GPURenderPipeline;
  private _compositeBGL!: GPUBindGroupLayout;
  private _compositeUniformBuffer!: GPUBuffer;
  /** 8 floats: FroxelCompositeSettings (nearFar + params). */
  private readonly _compositeUniformData: Float32Array = new Float32Array(8);

  // --- 3D & 2D Targets ---
  private _width: number = 0;
  private _height: number = 0;
  private _volumeDims: [number, number, number] = [0, 0, 0];

  private _injectedTexture?: GPUTexture | undefined;
  private _injectedView?: GPUTextureView;

  private _historyTextureA?: GPUTexture | undefined;
  private _historyViewA?: GPUTextureView;

  private _historyTextureB?: GPUTexture | undefined;
  private _historyViewB?: GPUTextureView;

  private _historyPingPong: boolean = false;
  private _hasHistory: boolean = false;
  /** near/far the history volume was accumulated with; the log slicing changes with them. */
  private _historyNear: number = 0;
  private _historyFar: number = 0;
  private readonly _prevViewProjMatrix: Float32Array = new Float32Array(16);

  private _integratedTexture?: GPUTexture | undefined;
  private _integratedView?: GPUTextureView;

  /** Full-resolution in-scattering target. */
  private _fogTexture?: GPUTexture | undefined;
  private _fogTextureView?: GPUTextureView | undefined;

  // Cached bind inputs
  private _cachedDepthView: GPUTextureView | undefined = undefined;
  private _cachedShadowView: GPUTextureView | undefined = undefined;

  private _injectBindGroup: GPUBindGroup | undefined = undefined;
  private _reprojectBindGroupA: GPUBindGroup | undefined = undefined;
  private _reprojectBindGroupB: GPUBindGroup | undefined = undefined;
  private _integrateBindGroupA: GPUBindGroup | undefined = undefined;
  private _integrateBindGroupB: GPUBindGroup | undefined = undefined;
  private _compositeBindGroup: GPUBindGroup | undefined = undefined;

  // Scratch math
  private readonly _scratchView: Matrix4 = new Matrix4();
  private readonly _scratchInvView: Matrix4 = new Matrix4();
  private readonly _scratchViewProjZO: Matrix4 = new Matrix4();
  private readonly _scratchInvViewProj: Matrix4 = new Matrix4();
  private readonly _scratchSunDir: Vector3D = new Vector3D();
  // sRGB-authored fog tint / FogVolume colours decoded to linear before upload (ADR 0049).
  private readonly _linearTint: Color = new Color();
  private readonly _linearVolume: Color = new Color();
  private readonly _scratchCascadeVp: Matrix4 = new Matrix4();
  private readonly _scratchCascadeVpZO: Matrix4 = new Matrix4();
  /** Validation guards: an invalid pipeline disables the fog instead of dropping the whole frame. */
  private readonly _gate: PostEffectPipelineGate;
  private readonly _injectGate: PostEffectPipelineGate;
  private _warnedVolumeLimit: boolean = false;
  private _warnedMaskCapacity: boolean = false;

  constructor(device: GPUDevice) {
    this._device = device;
    this._gate = new PostEffectPipelineGate(device, "VolumetricFog");
    this._injectGate = new PostEffectPipelineGate(device, "VolumetricFogInject");
    this._gate.begin();
    this._buildPipelines();
    this._gate.end();
  }

  private _buildPipelines(): void {
    const device = this._device;

    this._volumeSampler ??= device.createSampler({
      minFilter: TextureFilter.LINEAR,
      magFilter: TextureFilter.LINEAR,
      addressModeU: TextureWrap.CLAMP_TO_EDGE,
      addressModeV: TextureWrap.CLAMP_TO_EDGE,
      addressModeW: TextureWrap.CLAMP_TO_EDGE,
    });

    this._shadowSampler ??= device.createSampler({
      compare: "less-equal",
    });

    // Uniform buffers
    this._injectUniformBuffer = device.createBuffer({
      size: INJECT_UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._reprojectUniformBuffer = device.createBuffer({
      size: 176, // 44 x f32
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._integrateUniformBuffer = device.createBuffer({
      size: INTEGRATE_UNIFORM_FLOATS * 4, // 464
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._compositeUniformBuffer = device.createBuffer({
      size: 32, // 8 x f32 (2 x vec4f)
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // 1. Injection BGL
    const injectEntries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
      {
        binding: 1,
        visibility: GPUShaderStage.COMPUTE,
        storageTexture: { access: "write-only", format: "rgba16float", viewDimension: "3d" },
      },
      {
        binding: 2,
        visibility: GPUShaderStage.COMPUTE,
        texture: { sampleType: "float", viewDimension: "3d" },
      },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
    ];
    for (let i = 0; i < MAX_MASK_SLOTS; i++) {
      injectEntries.push({
        binding: 4 + i,
        visibility: GPUShaderStage.COMPUTE,
        texture: { sampleType: "float", viewDimension: "3d" },
      });
    }
    this._injectBGL = device.createBindGroupLayout({ entries: injectEntries });

    // 2. Reprojection BGL & Pipeline
    this._reprojectBGL = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: "float", viewDimension: "3d" },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: "float", viewDimension: "3d" },
        },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
        {
          binding: 3,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: "write-only", format: "rgba16float", viewDimension: "3d" },
        },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
      ],
    });
    const reprojectLayout = device.createPipelineLayout({ bindGroupLayouts: [this._reprojectBGL] });
    this._reprojectPipeline = device.createComputePipeline({
      layout: reprojectLayout,
      compute: {
        module: device.createShaderModule({ code: FROXEL_REPROJECT_WGSL }),
        entryPoint: "main",
      },
    });

    // 3. Integration BGL & Pipeline
    this._integrateBGL = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: "float", viewDimension: "3d" },
        },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: "depth", viewDimension: "2d-array" },
        },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, sampler: { type: "comparison" } },
        {
          binding: 4,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: "write-only", format: "rgba16float", viewDimension: "3d" },
        },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        {
          binding: 6,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: "float", viewDimension: "3d" },
        },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
      ],
    });
    const integrateLayout = device.createPipelineLayout({ bindGroupLayouts: [this._integrateBGL] });
    this._integratePipeline = device.createComputePipeline({
      layout: integrateLayout,
      compute: {
        module: device.createShaderModule({ code: FROXEL_INTEGRATE_WGSL }),
        entryPoint: "main",
      },
    });

    // 4. Composite Render Pipeline (Single-Tap Fragment Lookup)
    this._compositeBGL = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "float", viewDimension: "3d" },
        },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
      ],
    });
    const compositeLayout = device.createPipelineLayout({ bindGroupLayouts: [this._compositeBGL] });
    const moduleVert = device.createShaderModule({ code: FULLSCREEN_VERT_WGSL });
    const moduleFrag = device.createShaderModule({ code: VOLUMETRIC_FOG_FRAG_WGSL });

    this._compositePipeline = device.createRenderPipeline({
      layout: compositeLayout,
      vertex: { module: moduleVert, entryPoint: "vs_main" },
      fragment: { module: moduleFrag, entryPoint: "fs_main", targets: [{ format: "rgba16float" }] },
      primitive: { topology: "triangle-list" },
    });
  }

  /** A mask only participates while it holds uploaded data (`isLoaded`). */
  private _usableMask(mask: VolumetricTexture | null | undefined): VolumetricTexture | null {
    return mask && mask.isLoaded ? mask : null;
  }

  private _identityMaskTexture(): VolumetricTexture {
    this._identityMask ??= VolumetricTexture.identity();
    return this._identityMask;
  }

  /**
   * Uploads a mask's texels into an owned rgba8unorm 3D texture on first use and whenever the
   * author flagged `needsUpdate` (then clears the flag). Shared identity instance included, so
   * absent masks still have a bound, no-op source.
   */
  private _ensureMaskGpu(mask: VolumetricTexture): { texture: GPUTexture; view: GPUTextureView } {
    let entry = this._maskTextures.get(mask);
    if (!entry) {
      const texture = this._device.createTexture({
        size: [mask.width, mask.height, mask.depth],
        dimension: "3d",
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      entry = { texture, view: texture.createView({ dimension: "3d" }) };
      this._maskTextures.set(mask, entry);
      this._device.queue.writeTexture(
        { texture },
        mask.data,
        { bytesPerRow: mask.width * 4, rowsPerImage: mask.height },
        [mask.width, mask.height, mask.depth],
      );
      return entry;
    }
    if (mask.needsUpdate) {
      this._device.queue.writeTexture(
        { texture: entry.texture },
        mask.data,
        { bytesPerRow: mask.width * 4, rowsPerImage: mask.height },
        [mask.width, mask.height, mask.depth],
      );
      mask.needsUpdate = false;
    }
    return entry;
  }

  /** Resolved (cached) mask view, falling back to the identity placeholder when none is bound. */
  private _maskView(mask: VolumetricTexture | null): GPUTextureView {
    return this._ensureMaskGpu(mask ?? this._identityMaskTexture()).view;
  }

  /** Destroys the GPU textures of masks that are no longer bound (removed volumes, swapped masks). */
  private _evictUnboundMasks(): void {
    for (const [mask, entry] of this._maskTextures) {
      if (this._maskSignature.includes(mask) || mask === this._identityMask) continue;
      if (this._volumeMaskBindings.includes(mask)) continue;
      entry.texture.destroy();
      this._maskTextures.delete(mask);
    }
  }

  /**
   * Uploads the frame's element-global + per-volume masks and detects a changed mask set.
   * Bind-group inputs are held in `_elementMaskBinding`/`_volumeMaskBindings` (all slots always
   * resolved, identity placeholders included); rebuilding only happens when that set changes.
   */
  private _syncMasks(element: VolumetricFogElement, fogVolumes: FogVolume[]): void {
    const identity = this._identityMaskTexture();
    const elementMask = this._usableMask(element.densityMask);
    const signature = this._scratchSignature;
    signature[0] = elementMask;
    const numVolumes = Math.min(fogVolumes.length, MAX_FOG_VOLUMES);
    for (let v = 0; v < MAX_MASK_SLOTS; v++) {
      const mask = this._usableMask(v < numVolumes ? fogVolumes[v]!.densityMask : null);
      this._volumeMaskBindings[v] = mask ?? identity;
      signature[1 + v] = mask;
    }
    if (numVolumes > MAX_MASK_SLOTS && !this._warnedMaskCapacity) {
      for (let v = MAX_MASK_SLOTS; v < numVolumes; v++) {
        if (this._usableMask(fogVolumes[v]!.densityMask) !== null) {
          this._warnedMaskCapacity = true;
          console.warn(
            `[VolumetricFogPassGPU] FogVolume at index ${v} has a density mask, but WebGPU evaluates masks on only the first ${MAX_MASK_SLOTS} volumes. Place masked volumes at the start of the scene list.`,
          );
          break;
        }
      }
    }

    this._ensureMaskGpu(identity);
    if (elementMask) this._ensureMaskGpu(elementMask);
    for (const mask of this._volumeMaskBindings) {
      if (mask !== null && mask !== identity) this._ensureMaskGpu(mask);
    }

    let changed = false;
    for (let i = 0; i < signature.length; i++) {
      if (signature[i] !== this._maskSignature[i]) {
        changed = true;
        this._maskSignature[i] = signature[i]!;
      }
    }
    this._elementMaskBinding = elementMask;

    if (changed) {
      // Never rebuilt mid-batch: invalidate the cached groups so _resizeTargets re-binds them.
      this._injectBindGroup = undefined;
      this._integrateBindGroupA = undefined;
      this._integrateBindGroupB = undefined;
      this._evictUnboundMasks();
    }
  }

  /**
   * Froxel grid size. Inherits the cluster grid while it is fine enough; with a degenerate one
   * (`clusteredLighting.enabled = false` collapses it to 1x1x1) the fog builds its own default-sized
   * grid so it neither collapses to one screen-wide sample nor becomes un-budgetable. The inject
   * shader maps froxel cells onto cluster cells, so the two grids may differ freely.
   */
  private _resolveVolumeDims(
    renderer: WebGPURenderer,
    width: number,
    height: number,
  ): [number, number, number] {
    const c = renderer.clusterDims;
    const own = computeClusterCounts(
      width,
      height,
      DEFAULT_CLUSTER_TILE_SIZE,
      DEFAULT_CLUSTER_Z_SLICES,
    );

    if (
      c.x < MIN_INHERITED_FROXEL_DIMS[0] ||
      c.y < MIN_INHERITED_FROXEL_DIMS[1] ||
      c.z < MIN_INHERITED_FROXEL_DIMS[2]
    ) {
      return [own.x, own.y, own.z];
    }

    // We decouple the froxel volume from the clustered lighting grid to prevent a 3D cell explosion
    // when the user configures tiny tiles (e.g. 8x8) or massive slice counts (e.g. 64) for light culling.
    // The froxel grid needs at least MIN_INHERITED_FROXEL_DIMS, but is capped to DEFAULT_CLUSTER_TILE_SIZE (16x16)
    // and a maximum of 32 depth slices.
    const maxZ = 32;

    return [Math.min(c.x, own.x), Math.min(c.y, own.y), Math.min(c.z, maxZ)];
  }

  private _ensureInjectionLayout(renderer: WebGPURenderer): void {
    if (this._injectPipeline) return;
    const layout = renderer.globalBGL;
    this._injectGate.begin();
    this._injectPipeline = this._device.createComputePipeline({
      layout: this._device.createPipelineLayout({
        bindGroupLayouts: [layout, this._injectBGL],
      }),
      compute: {
        module: this._device.createShaderModule({
          code: renderer.computeStructsChunk + "\n" + FROXEL_INJECT_WGSL,
        }),
        entryPoint: "injectFog",
      },
    });
    this._injectGate.end();
  }

  private _resizeTargets(
    renderer: WebGPURenderer,
    width: number,
    height: number,
    depthView: GPUTextureView,
    shadowView: GPUTextureView,
  ): void {
    const volDims = this._resolveVolumeDims(renderer, width, height);

    if (
      this._width !== width ||
      this._height !== height ||
      this._volumeDims[0] !== volDims[0] ||
      this._volumeDims[1] !== volDims[1] ||
      this._volumeDims[2] !== volDims[2]
    ) {
      this._width = width;
      this._height = height;

      this._injectedTexture?.destroy();
      this._historyTextureA?.destroy();
      this._historyTextureB?.destroy();
      this._integratedTexture?.destroy();
      this._fogTexture?.destroy();

      const usage3D = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;

      this._injectedTexture = this._device.createTexture({
        size: volDims,
        dimension: "3d",
        format: "rgba16float",
        usage: usage3D,
      });
      this._injectedView = this._injectedTexture.createView({ dimension: "3d" });

      this._historyTextureA = this._device.createTexture({
        size: volDims,
        dimension: "3d",
        format: "rgba16float",
        usage: usage3D,
      });
      this._historyViewA = this._historyTextureA.createView({ dimension: "3d" });

      this._historyTextureB = this._device.createTexture({
        size: volDims,
        dimension: "3d",
        format: "rgba16float",
        usage: usage3D,
      });
      this._historyViewB = this._historyTextureB.createView({ dimension: "3d" });

      this._integratedTexture = this._device.createTexture({
        size: volDims,
        dimension: "3d",
        format: "rgba16float",
        usage: usage3D,
      });
      this._integratedView = this._integratedTexture.createView({ dimension: "3d" });

      // DECISION (review A6): the full-res composite target is kept. Folding the 3D lookup into the uber
      // pass would couple the always-on uber shader signature to the froxel volume + opaque depth bindings
      // (extra bindings and a variant explosion for every non-fog scene). The target is rgba16float and only
      // allocated while fog is enabled; PostFxChain destroys the whole pass after a disabled grace period.
      this._fogTexture = this._device.createTexture({
        size: [width, height, 1],
        format: "rgba16float",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this._fogTextureView = this._fogTexture.createView();

      this._volumeDims = volDims;
      this._hasHistory = false;
      this._historyPingPong = false;

      this._injectBindGroup = undefined;
      this._reprojectBindGroupA = undefined;
      this._reprojectBindGroupB = undefined;
      this._integrateBindGroupA = undefined;
      this._integrateBindGroupB = undefined;
      this._compositeBindGroup = undefined;
    }

    if (
      !this._injectBindGroup ||
      this._cachedDepthView !== depthView ||
      this._cachedShadowView !== shadowView
    ) {
      // `renderer.globalBindGroup` is deliberately not a trigger: none of the groups below contain
      // it (group 0 of the inject pass is set live at dispatch time).
      this._cachedDepthView = depthView;
      this._cachedShadowView = shadowView;

      // 1. Injection bind group
      const injectGroupEntries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: this._injectUniformBuffer } },
        { binding: 1, resource: this._injectedView! },
        { binding: 2, resource: this._maskView(this._elementMaskBinding) },
        { binding: 3, resource: this._volumeSampler! },
      ];
      for (let i = 0; i < MAX_MASK_SLOTS; i++) {
        injectGroupEntries.push({
          binding: 4 + i,
          resource: this._maskView(this._volumeMaskBindings[i] ?? null),
        });
      }
      this._injectBindGroup = this._device.createBindGroup({
        layout: this._injectBGL,
        entries: injectGroupEntries,
      });

      // 2. Reproject bind groups (Ping-Pong A -> B, and B -> A)
      this._reprojectBindGroupA = this._device.createBindGroup({
        layout: this._reprojectBGL,
        entries: [
          { binding: 0, resource: this._injectedView! },
          { binding: 1, resource: this._historyViewA! },
          { binding: 2, resource: this._volumeSampler! },
          { binding: 3, resource: this._historyViewB! },
          { binding: 4, resource: { buffer: this._reprojectUniformBuffer } },
        ],
      });
      this._reprojectBindGroupB = this._device.createBindGroup({
        layout: this._reprojectBGL,
        entries: [
          { binding: 0, resource: this._injectedView! },
          { binding: 1, resource: this._historyViewB! },
          { binding: 2, resource: this._volumeSampler! },
          { binding: 3, resource: this._historyViewA! },
          { binding: 4, resource: { buffer: this._reprojectUniformBuffer } },
        ],
      });

      // 3. Integrate bind groups (reads history filtered volume, writes integrated volume)
      this._integrateBindGroupA = this._device.createBindGroup({
        layout: this._integrateBGL,
        entries: [
          { binding: 0, resource: this._historyViewB! },
          { binding: 1, resource: this._volumeSampler! },
          { binding: 2, resource: shadowView },
          { binding: 3, resource: this._shadowSampler! },
          { binding: 4, resource: this._integratedView! },
          { binding: 5, resource: { buffer: this._integrateUniformBuffer } },
          { binding: 6, resource: this._maskView(this._elementMaskBinding) },
          { binding: 7, resource: this._volumeSampler! },
        ],
      });
      this._integrateBindGroupB = this._device.createBindGroup({
        layout: this._integrateBGL,
        entries: [
          { binding: 0, resource: this._historyViewA! },
          { binding: 1, resource: this._volumeSampler! },
          { binding: 2, resource: shadowView },
          { binding: 3, resource: this._shadowSampler! },
          { binding: 4, resource: this._integratedView! },
          { binding: 5, resource: { buffer: this._integrateUniformBuffer } },
          { binding: 6, resource: this._maskView(this._elementMaskBinding) },
          { binding: 7, resource: this._volumeSampler! },
        ],
      });

      // 4. Composite bind group (Single-tap trilinear 3D sample into integrated volume)
      this._compositeBindGroup = this._device.createBindGroup({
        layout: this._compositeBGL,
        entries: [
          { binding: 0, resource: depthView },
          { binding: 1, resource: this._volumeSampler! },
          { binding: 2, resource: this._integratedView! },
          { binding: 3, resource: { buffer: this._compositeUniformBuffer } },
        ],
      });
    }
  }

  public execute(ctx: PostEffectPassContext): GPUTextureView | null {
    const {
      renderer,
      ce,
      depthView,
      width,
      height,
      vp,
      unjitteredVp,
      vMat,
      camPos,
      near,
      far,
      lights,
    } = ctx;
    const rawViewProjMatrix = unjitteredVp ?? vp;
    const dirLight = lights.dLight;
    const element = ctx.element as VolumetricFogElement;
    const fogVolumes = ctx.fogVolumes;
    const pointLights = lights.pLights;
    const spotLights = lights.sLights;
    // Every frame that does not produce a volume breaks temporal continuity: the next rendered frame
    // must not blend against a history (and previous view-projection) from before the gap.
    if (!element.enabled || width <= 0 || height <= 0) {
      this._hasHistory = false;
      return null;
    }

    const shadowView = renderer.defaultDirShadowTextureView;
    if (!shadowView) {
      this._hasHistory = false;
      return null;
    }

    // Fail fast on a degenerate camera (not initialised yet): inverting a singular matrix leaves the
    // target untouched, which would silently feed garbage to inject/reproject/integrate.
    // Apply WebGPU [0, 1] depth range (ZO_CORRECTION) to the unjittered VP so invViewProj and
    // prevViewProj match the [0, 1] clip-Z conventions in froxel_reproject/froxel_integrate.
    const view = this._scratchView;
    if (vMat) view.data.set(vMat);
    else view.identity();
    Camera.applyWebGPUDepthRange(rawViewProjMatrix, this._scratchViewProjZO);
    if (
      !Matrix4.invert(view, this._scratchInvView) ||
      !Matrix4.invert(this._scratchViewProjZO, this._scratchInvViewProj)
    ) {
      this._hasHistory = false;
      return null;
    }

    this._syncMasks(element, fogVolumes);
    this._ensureInjectionLayout(renderer);
    // Pipelines still validating (1-2 frames) or failed validation: skip the effect, never the frame.
    if (!this._gate.ready || !this._injectGate.ready) {
      this._hasHistory = false;
      return null;
    }
    this._resizeTargets(renderer, width, height, depthView, shadowView);

    // The log slicing depends on near/far: history accumulated with other planes is misaligned.
    if (this._historyNear !== near || this._historyFar !== far) {
      this._hasHistory = false;
      this._historyNear = near;
      this._historyFar = far;
    }

    const dims = { x: this._volumeDims[0], y: this._volumeDims[1], z: this._volumeDims[2] };
    const frameIndex = renderer.frameInfo.frameIndex;

    // Whether an element-global mask is uploaded this frame: absent masks keep the baked albedo
    // uploads, present masks switch the CPU to unbaked tint/sun so the shader applies mask.g.
    const elementMaskActive = this._usableMask(element.densityMask) !== null;

    // Sub-voxel temporal jitter
    const jx = (ign(0, 1, frameIndex) - 0.5) * element.jitter;
    const jy = (ign(2, 3, frameIndex) - 0.5) * element.jitter;
    const jz = (ign(4, 5, frameIndex) - 0.5) * element.jitter;

    // --- 1. Injection uniform data (FroxelUniforms) ---
    const inj = this._injectUniformData;
    inj.set(this._scratchInvView.data, 0); // 0-15: invView
    inj[16] = element.density;
    inj[17] = element.height;
    inj[18] = element.heightFalloff;
    inj[19] = Math.min(element.maxDistance, far);

    if (fogVolumes.length > MAX_FOG_VOLUMES && !this._warnedVolumeLimit) {
      this._warnedVolumeLimit = true;
      console.warn(
        `[VolumetricFog] ${fogVolumes.length} FogVolumes in the scene, only the first ${MAX_FOG_VOLUMES} are evaluated.`,
      );
    }
    const numVols = Math.min(fogVolumes.length, MAX_FOG_VOLUMES);
    inj[20] = element.asymmetry;
    inj[21] = element.ambientInject; // (`intensity` is applied once, in the composite pass)
    inj[22] = renderer.frameInfo.time; // gameplay time in seconds for rolling mist
    inj[23] = numVols;

    inj[24] = near;
    inj[25] = far;
    inj[26] = dims.z;
    inj[27] = 0.0;

    inj[28] = jx;
    inj[29] = jy;
    inj[30] = jz;
    inj[31] = 0.0;

    let offset = 32;
    for (let v = 0; v < 16; v++) {
      if (v < numVols) {
        const vol = fogVolumes[v]!;
        const invMat = vol.getInverseWorldMatrix();
        inj.set(invMat.data, offset);
        inj[offset + 16] = vol.shape;
        inj[offset + 17] = vol.density;
        inj[offset + 18] = vol.edgeFade;
        inj[offset + 19] = vol.emissionIntensity;
        const volAlbedo = vol.albedo.toLinear(this._linearVolume);
        inj[offset + 20] = volAlbedo.r;
        inj[offset + 21] = volAlbedo.g;
        inj[offset + 22] = volAlbedo.b;
        inj[offset + 23] = vol.noiseScale;
        const volEmission = vol.emission.toLinear(this._linearVolume);
        inj[offset + 24] = volEmission.r;
        inj[offset + 25] = volEmission.g;
        inj[offset + 26] = volEmission.b;
        inj[offset + 27] = vol.noiseAmount;
        inj[offset + 28] = vol.size.x;
        inj[offset + 29] = vol.size.y;
        inj[offset + 30] = vol.size.z;
        inj[offset + 31] = vol.noiseSpeed;
      } else {
        inj.fill(0, offset, offset + 32);
      }
      offset += 32;
    }

    const albedo = Math.min(Math.max(element.scatteringAlbedo, 0.0), 1.0);
    const tint = element.color.toLinear(this._linearTint);
    if (elementMaskActive) {
      // Per-cell albedo is authored in the mask: upload the unbaked tint, the shader multiplies
      // by mask.g so each cell keeps its own albedo instead of the global scatteringAlbedo.
      inj[SCATTER_TINT_OFFSET] = tint.r;
      inj[SCATTER_TINT_OFFSET + 1] = tint.g;
      inj[SCATTER_TINT_OFFSET + 2] = tint.b;
    } else {
      inj[SCATTER_TINT_OFFSET] = tint.r * albedo;
      inj[SCATTER_TINT_OFFSET + 1] = tint.g * albedo;
      inj[SCATTER_TINT_OFFSET + 2] = tint.b * albedo;
    }
    inj[SCATTER_TINT_OFFSET + 3] = element.localLightShadows ? 1.0 : 0.0;

    // Element mask box: real geometry when a mask is bound, neutral sentinels otherwise so the
    // always-bound identity sample stays the no-op it must be.
    const maskPos = elementMaskActive ? element.maskPosition : NEUTRAL_MASK_POSITION;
    const maskSize = elementMaskActive ? element.maskSize : NEUTRAL_MASK_SIZE;
    inj[ELEMENT_MASK_OFFSET] = maskPos.x;
    inj[ELEMENT_MASK_OFFSET + 1] = maskPos.y;
    inj[ELEMENT_MASK_OFFSET + 2] = maskPos.z;
    inj[ELEMENT_MASK_OFFSET + 3] = 0.0;
    inj[ELEMENT_MASK_OFFSET + 4] = maskSize.x;
    inj[ELEMENT_MASK_OFFSET + 5] = maskSize.y;
    inj[ELEMENT_MASK_OFFSET + 6] = maskSize.z;
    inj[ELEMENT_MASK_OFFSET + 7] = 0.0;

    // Per-light volumetric intensity, indexed like the renderer's light buffers.
    for (let i = 0; i < MAX_CLUSTERED_LIGHTS_PER_TYPE; i++) {
      inj[LIGHT_SCALE_OFFSET + i] = pointLights[i]?.volumetricIntensity ?? 0.0;
      inj[LIGHT_SCALE_OFFSET + MAX_CLUSTERED_LIGHTS_PER_TYPE + i] =
        spotLights[i]?.volumetricIntensity ?? 0.0;
    }

    this._device.queue.writeBuffer(this._injectUniformBuffer, 0, inj);

    // Pass 1: Injection Compute
    const cpInject = ce.beginComputePass({ label: "VolumetricFogInject" });
    cpInject.setPipeline(this._injectPipeline!);
    cpInject.setBindGroup(0, renderer.globalBindGroup);
    cpInject.setBindGroup(1, this._injectBindGroup!);
    cpInject.dispatchWorkgroups(Math.ceil(dims.x / 8), Math.ceil(dims.y / 8), dims.z);
    cpInject.end();

    // --- 2. Reprojection & Temporal Filter (Compute) ---
    const rep = this._reprojectUniformData;
    rep.set(this._scratchInvViewProj.data, 0); // 0-15: invViewProj
    if (this._hasHistory) {
      rep.set(this._prevViewProjMatrix, 16); // 16-31: prevViewProj
    } else {
      rep.set(this._scratchViewProjZO.data, 16);
    }
    rep[32] = camPos.x;
    rep[33] = camPos.y;
    rep[34] = camPos.z;
    rep[35] = 0.0;

    rep[36] = near;
    rep[37] = far;
    rep[38] = dims.z;
    rep[39] = 0.0;

    // History weight of the temporal EMA: 0.9 while jittering (the filter resolves the jitter), 0 without
    // jitter or on the first frame (nothing to resolve, and history would only smear moving lights).
    rep[40] = this._hasHistory && element.jitter > 0.0 ? 0.9 : 0.0;
    rep[41] = jx;
    rep[42] = jy;
    rep[43] = jz;

    this._device.queue.writeBuffer(this._reprojectUniformBuffer, 0, rep);

    const reprojectBindGroup = this._historyPingPong
      ? this._reprojectBindGroupB!
      : this._reprojectBindGroupA!;
    const cpReproject = ce.beginComputePass({ label: "VolumetricFogReproject" });
    cpReproject.setPipeline(this._reprojectPipeline);
    cpReproject.setBindGroup(0, reprojectBindGroup);
    cpReproject.dispatchWorkgroups(Math.ceil(dims.x / 8), Math.ceil(dims.y / 8), dims.z);
    cpReproject.end();

    // --- 3. Integration Compute (In-Register Prefix-Sum) ---
    const intg = this._integrateUniformData;
    intg.set(this._scratchInvViewProj.data, 0); // 0-15: invViewProj
    intg[16] = camPos.x;
    intg[17] = camPos.y;
    intg[18] = camPos.z;
    intg[19] = 0.0;

    intg[20] = near;
    intg[21] = far;
    intg[22] = dims.z;
    intg[23] = 0.0;

    intg[24] = element.density;
    intg[25] = Math.min(element.maxDistance, far);
    intg[26] = element.asymmetry;
    intg[27] = element.intensity;

    const sunActive = dirLight !== undefined && dirLight.intensity > 0.0;
    if (sunActive) {
      this._scratchSunDir.set(
        -dirLight!.direction.x,
        -dirLight!.direction.y,
        -dirLight!.direction.z,
      );
      this._scratchSunDir.normalize();
    } else {
      this._scratchSunDir.set(0.0, 0.0, -1.0);
    }
    intg[28] = this._scratchSunDir.x;
    intg[29] = this._scratchSunDir.y;
    intg[30] = this._scratchSunDir.z;
    intg[31] = 0.0;

    const sunScale = sunActive
      ? dirLight!.intensity *
        dirLight!.volumetricIntensity *
        (elementMaskActive ? 1.0 : Math.min(Math.max(element.scatteringAlbedo, 0.0), 1.0))
      : 0.0;
    // The directional light's own colour tints the shafts (same as the GL fog pass): a red evening
    // sun must not produce white rays.
    const sunColor = dirLight?.linearColor;
    const sunTint = element.color.toLinear(this._linearTint);
    intg[32] = sunTint.r * (sunColor?.r ?? 1.0) * sunScale;
    intg[33] = sunTint.g * (sunColor?.g ?? 1.0) * sunScale;
    intg[34] = sunTint.b * (sunColor?.b ?? 1.0) * sunScale;
    intg[35] = sunActive ? 1.0 : 0.0;

    intg[INTEGRATE_MASK_OFFSET] = maskPos.x;
    intg[INTEGRATE_MASK_OFFSET + 1] = maskPos.y;
    intg[INTEGRATE_MASK_OFFSET + 2] = maskPos.z;
    intg[INTEGRATE_MASK_OFFSET + 3] = 0.0;
    intg[INTEGRATE_MASK_OFFSET + 4] = maskSize.x;
    intg[INTEGRATE_MASK_OFFSET + 5] = maskSize.y;
    intg[INTEGRATE_MASK_OFFSET + 6] = maskSize.z;
    intg[INTEGRATE_MASK_OFFSET + 7] = 0.0;

    const numCascades = Math.min(dirLight?.numCascades ?? 0, 4);
    intg[36] = dirLight?.cascadeSplits[0] ?? 10.0;
    intg[37] = dirLight?.cascadeSplits[1] ?? 25.0;
    intg[38] = dirLight?.cascadeSplits[2] ?? 50.0;
    intg[39] = dirLight?.cascadeSplits[3] ?? 100.0;

    intg[40] = dirLight?.shadowBias ?? 0.001;
    intg[41] = 0.0;
    intg[42] = dirLight?.castShadow && element.castDirectionalShadow ? 1.0 : 0.0;
    intg[43] = numCascades;

    for (let i = 0; i < numCascades; i++) {
      const cam = dirLight!.cascadeCameras[i];
      if (cam) {
        // The shadow map was rendered with the zero-to-one corrected matrix (see
        // CascadedShadowPassGPU); sampling with the raw one compares z in [-1, 1] against [0, 1].
        this._scratchCascadeVp.data.set(cam.viewProjectionMatrix);
        Matrix4.multiply(Matrix4.ZO_CORRECTION, this._scratchCascadeVp, this._scratchCascadeVpZO);
        intg.set(this._scratchCascadeVpZO.data, 44 + i * 16);
      }
    }

    this._device.queue.writeBuffer(this._integrateUniformBuffer, 0, intg);

    const integrateBindGroup = this._historyPingPong
      ? this._integrateBindGroupB!
      : this._integrateBindGroupA!;
    const cpIntegrate = ce.beginComputePass({ label: "VolumetricFogIntegrate" });
    cpIntegrate.setPipeline(this._integratePipeline);
    cpIntegrate.setBindGroup(0, integrateBindGroup);
    cpIntegrate.dispatchWorkgroups(Math.ceil(dims.x / 8), Math.ceil(dims.y / 8), 1);
    cpIntegrate.end();

    // --- 4. Single-Tap Composite Lookup (Fragment) ---
    const cmp = this._compositeUniformData;
    cmp[0] = near;
    cmp[1] = far;
    cmp[2] = width;
    cmp[3] = height;

    const isOrtho =
      Math.abs(rawViewProjMatrix[3] ?? 0) < 1e-6 &&
      Math.abs(rawViewProjMatrix[7] ?? 0) < 1e-6 &&
      Math.abs(rawViewProjMatrix[11] ?? 0) < 1e-6;
    cmp[4] = isOrtho ? 1.0 : 0.0;
    cmp[5] = Math.min(element.maxDistance, far);
    cmp[6] = dims.z;
    cmp[7] = element.intensity;

    this._device.queue.writeBuffer(this._compositeUniformBuffer, 0, cmp);

    const rp = ce.beginRenderPass({
      colorAttachments: [
        {
          view: this._fogTextureView!,
          loadOp: "clear",
          storeOp: "store",
          clearValue: { r: 0, g: 0, b: 0, a: 1 }, // a = transmittance: clear == no fog
        },
      ],
    });
    rp.setPipeline(this._compositePipeline);
    rp.setBindGroup(0, this._compositeBindGroup!);
    rp.draw(3, 1, 0, 0);
    rp.end();

    // Cycle history buffers
    this._prevViewProjMatrix.set(this._scratchViewProjZO.data);
    this._historyPingPong = !this._historyPingPong;
    this._hasHistory = true;

    return this._fogTextureView!;
  }

  /**
   * Frees the volume/history/fog targets (e.g. while the effect stays disabled); the next `execute`
   * re-creates them and starts a fresh history.
   */
  public releaseTargets(): void {
    this._injectedTexture?.destroy();
    this._historyTextureA?.destroy();
    this._historyTextureB?.destroy();
    this._integratedTexture?.destroy();
    this._fogTexture?.destroy();
    this._injectedTexture = undefined;
    this._historyTextureA = undefined;
    this._historyTextureB = undefined;
    this._integratedTexture = undefined;
    this._fogTexture = undefined;
    this._fogTextureView = undefined;
    this._width = 0;
    this._height = 0;
    this._volumeDims = [0, 0, 0];
    this._hasHistory = false;
    this._historyPingPong = false;
    this._injectBindGroup = undefined;
    this._reprojectBindGroupA = undefined;
    this._reprojectBindGroupB = undefined;
    this._integrateBindGroupA = undefined;
    this._integrateBindGroupB = undefined;
    this._compositeBindGroup = undefined;
  }

  /**
   * Discards the temporal fog history (S3 DP-4A, M6): resets the `_hasHistory` gate so the next
   * `execute` performs a fresh in-scattering integration instead of temporal-reprojecting a stale
   * volume across a camera cut. Called by `SmallWorldMachine.notifyCameraTeleport()`. The
   * ping-pong texture contents and `_prevViewProjMatrix` are intentionally left alone: the
   * reprojection shader only reads/blends them when `_hasHistory` is true (see the `rep[40]` blend
   * factor), and `_prevViewProjMatrix` is overwritten at the end of the next `execute` anyway.
   * Idempotent; synchronous; void; scalar-free. WebGL2 fog is non-temporal and WebGL1 has no
   * volumetric fog, so this method only ever exists on the WebGPU pass.
   */
  public resetHistory(): void {
    this._hasHistory = false;
  }

  public destroy(): void {
    this.releaseTargets();

    this._injectUniformBuffer?.destroy();
    this._reprojectUniformBuffer?.destroy();
    this._integrateUniformBuffer?.destroy();
    this._compositeUniformBuffer?.destroy();

    for (const entry of this._maskTextures.values()) {
      entry.texture.destroy();
    }
    this._maskTextures.clear();
    this._identityMask = undefined;
    this._elementMaskBinding = null;
    this._maskSignature.fill(null);
    for (let v = 0; v < MAX_MASK_SLOTS; v++) this._volumeMaskBindings[v] = null;

    this._cachedDepthView = undefined;
    this._cachedShadowView = undefined;
    this._hasHistory = false;
  }
}
