// Removed Fog import
import type { CubeTexture, DirectionalLight, Scene, SpotLight, Texture } from "../../core/index.js";
import {
  InstancedMesh,
  MAX_CLUSTERED_LIGHTS_PER_TYPE,
  Object3D,
  isSkinnedMesh,
  computeClipToBox,
} from "../../core/index.js";
import type { RenderTargetCube } from "../../core/textures/index.js";
import { RenderTarget } from "../../core/textures/index.js";
import type { RenderManifest } from "../shaders/index.js";
import {
  UniformPacker,
  VERTEX_COLOR_FLAG,
  preprocessConditionals,
  resolveManifestFlags,
} from "../shaders/index.js";
import type { EngineOptions, GeometryDataInterface } from "../../interfaces/index.js";

import type { ClusterGridDims } from "../../math/index.js";
import {
  MathPool,
  Vector3D,
  Matrix4,
  computeClusterCounts,
  resolveOffscreenClusterGrid,
  DEFAULT_CLUSTER_TILE_SIZE,
  DEFAULT_CLUSTER_Z_SLICES,
  DEFAULT_MAX_LIGHTS_PER_CLUSTER,
} from "../../math/index.js";
import clusterCullWGSL from "../shaders/source/web_gpu/compute/cluster_cull.wgsl?raw";
import hzbVisibilityTestWGSL from "../shaders/source/web_gpu/compute/hzb_visibility_test.wgsl?raw";
import gpuParticlesWGSL from "../shaders/source/web_gpu/particles/gpu_particles.wgsl?raw";
import gpuParticlesDrawWGSL from "../shaders/source/web_gpu/particles/gpu_particles_draw.wgsl?raw";
import instanceFieldStructsWGSL from "../shaders/source/web_gpu/chunks/instance_field_structs.wgsl?raw";
import instanceCullWGSL from "../shaders/source/web_gpu/compute/instance_cull.wgsl?raw";
import fieldPullWGSL from "../shaders/source/web_gpu/instance_field/field_pull.wgsl?raw";
import {
  MaterialType,
  RendererType,
  ShaderChunkId,
  ShaderFlag,
  Topology,
  NormalTargetMode,
  WireframeMode,
} from "../../enums/index.js";
import { NORMAL_TARGET_FORMAT } from "./managers/NormalOutputWrapper.js";
import { AbstractRenderer } from "../AbstractRenderer.js";
import type { RenderPass } from "../RenderPass.js";
import { GlobalUniformWriter } from "./managers/GlobalUniformWriter.js";
import { GPUFallbackResources } from "./managers/GPUFallbackResources.js";
import { GPURenderTargetCache } from "./managers/GPURenderTargetCache.js";
import { GPUTextureResourceCache } from "./managers/GPUTextureResourceCache.js";
import { HzbOcclusionSystem } from "./managers/HzbOcclusionSystem.js";
import type { HzbFieldPyramidAccess } from "./managers/HzbOcclusionSystem.js";
import { OceanFftSystem } from "./managers/OceanFftSystem.js";
import type { OceanFftUpdateParams } from "./managers/OceanFftSystem.js";
import { GPUMorphTargetSystem } from "./managers/GPUMorphTargetSystem.js";
import { PostFxChain } from "./managers/PostFxChain.js";
import { OpaqueCapture } from "./managers/OpaqueCapture.js";
import {
  GPUPipelineCache,
  getOptionalMaterialTextureBindings,
} from "./managers/GPUPipelineCache.js";
import { GPUObjectRingBuffer } from "./managers/GPUObjectRingBuffer.js";
import { GPUGeometryCache } from "./managers/GPUGeometryCache.js";
import type { WebGPUGeoCacheEntry, WebGPULineRibbon } from "./managers/GPUGeometryCache.js";
import { GPUInstanceRingBuffer } from "./managers/GPUInstanceRingBuffer.js";
import {
  AUTO_INSTANCING_MIN_RUN,
  groupByGeometryForInstancing,
  partitionInstanceRuns,
  splitByInstancing,
} from "../AutoInstancing.js";
import type { InstancingSplit } from "../AutoInstancing.js";
import {
  MainRenderPass,
  PostProcessPass,
  CascadedShadowPassGPU,
  SpotShadowPassGPU,
  ClusterCullPassGPU,
  DepthPrePassGPU,
  HzbOcclusionPassGPU,
  FieldHzbBuildPassGPU,
} from "../passes/index.js";
import { GpuParticlesPassGPU } from "../passes/GpuParticlesPassGPU.js";
import type { GpuParticleDrawable, GpuParticlePassHost } from "./managers/GpuParticleSystemHost.js";
import type {
  InstanceFieldSystem,
  FieldDrawVariant,
  InstanceFieldRenderHost,
} from "./managers/InstanceFieldSystem.js";
import { GpuTimer } from "./managers/GpuTimer.js";
import type { SkinnedMesh } from "../../core/animation/index.js";
import { MAX_SKINNED_BONES } from "../../core/animation/index.js";
import { INSTANCE_FIELD_BIND_GROUP } from "../../core/InstanceField.js";
import type { RenderBatch, RenderList } from "../../core/Scene.js";
import { CUBE_FACE_COUNT, MAX_SHADOWED_POINT_LIGHTS } from "../../core/lights/PointLightShadow.js";

/**
 * Dynamic-offset slot layout for the per-draw view-projection uniform (group 3, `view.vp` in
 * structs.wgsl) -- one slot per camera that can be active mid-frame: the main camera, each
 * cascade of the (single, at most 4-cascade) directional shadow, and each of up to 4 shadow-
 * casting spot lights, then the six cube faces of each shadowed point light (ADR 0052). Fixed
 * capacity, no growth: hard-bounded by `cascadeMatrices`/`spotShadowMatrices`/
 * `pointShadowMatrices` sizes in structs.wgsl. See `_setViewMatrix()`/`CascadedShadowPassGPU`/
 * `SpotShadowPassGPU`.
 *
 * HARD COUPLING: `VIEW_SLOT_COUNT` (= 21, slots 0..20) MUST equal the instance-field lane's
 * `MAX_INDIRECT_VIEWS` (core/InstanceField.ts): the field lane addresses every shadow view by
 * these enum slots (`VIEW_SLOT_CASCADE_BASE + i`, `VIEW_SLOT_SPOT_SHADOW_BASE + j`,
 * `VIEW_SLOT_POINT_SHADOW_BASE + m`), and its segment table / cull-param blocks are dimensioned by
 * `MAX_INDIRECT_VIEWS`. A `MAX_INDIRECT_VIEWS < VIEW_SLOT_COUNT` silently drops every shadow slot
 * above that cap; a mismatch the other way only over-reserves memory.
 */
export const VIEW_SLOT_MAIN_CAMERA = 0;
export const VIEW_SLOT_CASCADE_BASE = 1;
export const VIEW_SLOT_SPOT_SHADOW_BASE = 5;
/** First point-light face slot; face `f` of shadow slot `s` uses `base + s * 6 + f`. */
export const VIEW_SLOT_POINT_SHADOW_BASE = 9;
export const VIEW_SLOT_COUNT =
  VIEW_SLOT_POINT_SHADOW_BASE + MAX_SHADOWED_POINT_LIGHTS * CUBE_FACE_COUNT;

/**
 * Modern WebGPU implementation with dynamic vertex updates and memory management.
 */
/** Frames a material bind group may sit unused before `_sweepMaterialBindGroups()` drops it. */
const MATERIAL_BIND_GROUP_IDLE_FRAMES = 600;

/** Model matrix of an auto-instancing run's object slot (ADR 0046). */
const IDENTITY_MATRIX = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export class WebGPURenderer
  extends AbstractRenderer
  implements GpuParticlePassHost, InstanceFieldRenderHost
{
  public override readonly type: RendererType = RendererType.WEB_GPU;
  protected _adapter: GPUAdapter | undefined = undefined;
  private _device: GPUDevice | undefined = undefined;
  private _isDeviceLost: boolean = false;
  private _isDestroyed: boolean = false;

  /** Satisfies Renderer interface */
  public override get isContextLost(): boolean {
    return this._isDeviceLost;
  }

  /** True when the device was created with the optional `timestamp-query` feature (K5). */
  public get supportsTimestampQuery(): boolean {
    return this._device?.features.has("timestamp-query") === true;
  }

  /**
   * Opt-in per-pass GPU timing via `timestamp-query` (ADR 0059 step 0, DECISION K5): read by
   * HUD/runners for the last completed frame's per-pass GPU ms. Owns the query ring + async
   * resolve/readback itself; `enable()` creates it, `disable()` restores the zero-cost path.
   * Always present (device-less before `initialize()`), so consumers may bind it unconditionally.
   */
  public get gpuTimings(): GpuTimer {
    return this._gpuTimer;
  }

  /** Satisfies Renderer interface */
  public get gpuDevice(): GPUDevice | undefined {
    return this._device;
  }

  private _context!: GPUCanvasContext;
  /** Satisfies `RenderPass`-consuming passes, which have no other way to reach this. */
  public get gpuCanvasContext(): GPUCanvasContext {
    return this._context;
  }

  private _format!: GPUTextureFormat;
  /** Satisfies `RenderPass`-consuming passes, which have no other way to reach this. */
  public get gpuFormat(): GPUTextureFormat {
    return this._format;
  }

  /**
   * The color-target format any RenderPipeline drawing into the CURRENTLY bound target must be
   * built for -- i.e. whatever `render()`'s own view resolution (see the `isOffscreen` block
   * around `_activeRenderTarget`) will actually bind this frame. A custom offscreen RenderTarget
   * (e.g. `PlanarReflectionNode.renderTarget`) is always backed by a `this._format` texture,
   * regardless of `postProcessing.enabled` -- only the *main* scene pass (no active render
   * target) targets the "rgba16float" HDR intermediate buffer when post-processing is on.
   * Single source of truth for this decision: anything that needs to match the pipeline format
   * `_renderSubgroup()` will request in the current context (e.g. a shadow pass's own throwaway
   * dummy color attachment) must read this getter too, rather than re-deriving the same decision
   * from `postProcessing.enabled` alone and silently drifting out of sync with it whenever
   * something renders into a custom RenderTarget (see `CascadedShadowPassGPU`/`SpotShadowPassGPU`,
   * which used to do exactly that).
   */
  public get currentColorTargetFormat(): GPUTextureFormat {
    return this._activeRenderTarget
      ? this._format
      : this.postProcessing.enabled
        ? "rgba16float"
        : this._format;
  }

  /** Per-object dynamic-offset uniform ring buffer -- see `GPUObjectRingBuffer`'s own doc
   * comment. */
  private _objectRing!: GPUObjectRingBuffer;
  /** Per-frame instance matrices of auto-instancing runs (ADR 0046). */
  private _instanceRing!: GPUInstanceRingBuffer;
  // Reused outputs of `partitionInstanceRuns()` in `_renderSubgroup` (no per-frame allocation).
  private readonly _scratchRunObjects: Object3D[] = [];
  private readonly _scratchRuns: number[] = [];
  private readonly _scratchRunRest: Object3D[] = [];

  /** ADR 0046 A2: geometry-ordinal scratch so `groupByGeometryForInstancing` stays allocation-free. */
  private readonly _geometryOrdinals: WeakMap<GeometryDataInterface, number> = new WeakMap();
  private _geometryOrdinalSeed = 0;

  /** Per-draw view-projection dynamic-offset buffer -- see `VIEW_SLOT_*`/`_setViewMatrix()`. */
  private _viewBGL!: GPUBindGroupLayout;
  private _viewUniformBuffer!: GPUBuffer;
  private _viewBindGroup!: GPUBindGroup;
  private _viewUniformStride = 256;

  protected _materialBindGroups = new Map<
    string,
    Map<
      GPUBindGroupLayout,
      {
        bg: GPUBindGroup;
        resources: unknown[];
        /** `_frameCount` of the last draw that used this entry; see `_sweepMaterialBindGroups()`. */
        lastUsedFrame: number;
      }
    >
  >();
  private _uvTransformBuffers = new Map<
    string,
    {
      buf: GPUBuffer;
      bindingRes: GPUBufferBinding;
      lastUsedFrame: number;
      lastUploadedFrame?: number;
      cachedData?: Float32Array;
    }
  >();
  private readonly _staticUniforms = new WeakMap<Object3D, Map<string, Float32Array>>();
  /** Reused by `_getMaterialBindGroup()` so the per-batch lookup allocates nothing on a hit. */
  private readonly _scratchBgBindings: number[] = [];
  private readonly _scratchBgResources: GPUBindingResource[] = [];
  /** Reused manifest view for the USE_INSTANCE_COLOR variant (see `_renderSubgroup`). */
  private readonly _scratchInstanceColorFlags: string[] = [];
  private readonly _scratchEffManifest: RenderManifest = {
    shaderId: "",
    properties: {},
    textures: {},
  };
  /** Fallback/placeholder GPU resources (default & dummy textures/buffers) -- see
   * `GPUFallbackResources`'s own doc comment. */
  private _fallback!: GPUFallbackResources;
  /** Uploaded-texture GPU state (view caches, sampler cache, mip generation) -- see
   * `GPUTextureResourceCache`'s own doc comment. */
  private _textures!: GPUTextureResourceCache;
  /** Render pipeline / shader module / material bind-group-layout caches -- see
   * `GPUPipelineCache`'s own doc comment. */
  private _pipelineCache!: GPUPipelineCache;
  public get whiteTextureView(): GPUTextureView {
    return this._fallback.whiteTextureView;
  }
  /** Read by the fragment shader's global bind group; reassigned once by
   * `CascadedShadowPassGPU` when a real cascaded shadow map first exists. */
  public get defaultDirShadowTextureView(): GPUTextureView {
    return this._fallback.defaultDirShadowTextureView;
  }
  public set defaultDirShadowTextureView(view: GPUTextureView) {
    this._fallback.defaultDirShadowTextureView = view;
  }
  /** Destroys `tex` after this frame's submit (commands recorded earlier this frame, e.g. an
   * offscreen sub-render, may still reference it). For passes that replace their own textures. */
  public deferDestroyTexture(tex: GPUTexture): void {
    this._fallback.deferDestroyTexture(tex);
  }
  public get dummyDirShadowTextureView(): GPUTextureView {
    return this._fallback.dummyDirShadowTextureView;
  }
  /** Read by the fragment shader's global bind group; reassigned once by
   * `SpotShadowPassGPU` when a real spot shadow map first exists. */
  public get defaultSpotShadowTextureView(): GPUTextureView {
    return this._fallback.defaultSpotShadowTextureView;
  }
  public set defaultSpotShadowTextureView(view: GPUTextureView) {
    this._fallback.defaultSpotShadowTextureView = view;
  }
  public get dummySpotShadowTextureView(): GPUTextureView {
    return this._fallback.dummySpotShadowTextureView;
  }
  /** Read by the EVSM sampler binding of the global bind group; reassigned once by
   * `CascadedShadowPassGPU` when a real EVSM moment map first exists (ADR 0043). */
  public get defaultEVSMTextureView(): GPUTextureView {
    return this._fallback.defaultEVSMTextureView;
  }
  public set defaultEVSMTextureView(view: GPUTextureView) {
    this._fallback.defaultEVSMTextureView = view;
  }
  public get dummyEVSMTextureView(): GPUTextureView {
    return this._fallback.dummyEVSMTextureView;
  }
  /** Linear clamp-to-edge sampler for the EVSM moment map (ADR 0043). */
  public get evsmSampler(): GPUSampler {
    return this._fallback.evsmSampler;
  }
  /** Per-geometry GPU vertex/index buffer cache -- see `GPUGeometryCache`'s own doc comment. */
  private _geometryCache!: GPUGeometryCache;
  /** Frame-global uniform/light upload buffers + IBL-change detection -- see `GlobalUniformWriter`. */
  private _globalUniformWriter!: GlobalUniformWriter;
  /** Cached screen/offscreen opaque color/depth/normal snapshots -- see `OpaqueCapture`. */
  private _opaqueCapture!: OpaqueCapture;
  /** Read by the post-FX chain (see `PostFxChain.runPostEffects`) as the opaque-depth snapshot
   * this frame; `undefined` until the main render pass captured one. Additive read-only accessor,
   * does not replace the internal `_opaqueCapture.opaqueDepthView` usages elsewhere. */
  public get opaqueDepthView(): GPUTextureView | undefined {
    return this._opaqueCapture.opaqueDepthView;
  }
  /** Fallback depth view passed to post effects when no opaque depth was captured -- see
   * `GPUFallbackResources`. Additive read-only accessor for `PostFxChain`. */
  public get dummyDepthTextureView(): GPUTextureView {
    return this._fallback.dummyDepthTextureView;
  }
  /** Cached offscreen RenderTarget backing textures -- see `GPURenderTargetCache`. */
  private _targetCache!: GPURenderTargetCache;
  /** Lazily instantiated JONSWAP 2D IFFT wavefield compute subsystem (created on first visible ocean). */
  private _oceanFftSystem: OceanFftSystem | undefined;
  private _oceanRepeatSampler: GPUSampler | undefined;
  private readonly _oceanFftParams: OceanFftUpdateParams = {
    windDirX: 0.84,
    windDirZ: 0.54,
    windSpeed: 1.0,
    waveScale: 1.0,
    patchSize: 180.0,
    choppiness: 1.15,
    time: 0.0,
  };
  protected _gpuInstanceBuffers: WeakMap<InstancedMesh, GPUBuffer> = new WeakMap();
  /** Per-mesh high-water mark of instances whose matrices are on the GPU (see `_renderSubgroup`). */
  private _instanceMatricesUploaded = new WeakMap<InstancedMesh, number>();
  protected _gpuInstanceDataBuffers: WeakMap<InstancedMesh, GPUBuffer> = new WeakMap();
  /** Per-mesh high-water mark of instances whose `instanceData` is on the GPU (see `_renderSubgroup`). */
  private _instanceDataUploaded = new WeakMap<InstancedMesh, number>();
  protected _frameCount = 0;
  protected _scratchModelMatrix = new Float32Array(16);
  protected _scratchColorArray = new Float32Array(4);
  protected _scratchUniformValues: Record<string, unknown> = {};

  // Reused across every _renderBatch() call (refilled by index, see there) instead of allocating two
  // fresh arrays per batch -- same pattern as CascadedShadowPassGPU's _scratchInstanced/_scratchStandard.
  private _scratchInstancedObjects: Object3D[] = [];
  private _scratchStandardObjects: Object3D[] = [];
  private readonly _batchSplit: InstancingSplit = { standard: [], instanced: [] };
  private readonly _dynamicOffset1 = new Uint32Array(1);

  /** Reused every frame (never reallocated) -- see `GlobalUniformWriter`. */
  public get scratchGlobalBufferData(): Float32Array {
    return this._globalUniformWriter.scratchGlobalBufferData;
  }
  protected _scratchObjBufferData = new Float32Array(512 / 4); // 512 bytes (32 vec4), see docs/adr/0027-object-uniforms-512-byte-expansion.md

  /** Clustered light grid dimensions for the current canvas size, see `setSize()`. */
  private _clusterDims: ClusterGridDims = { x: 1, y: 1, z: 1 };
  private readonly _activeClusterDims: ClusterGridDims = { x: 1, y: 1, z: 1 };
  private readonly _activeClusterTileSizePx: [number, number] = [
    DEFAULT_CLUSTER_TILE_SIZE[0],
    DEFAULT_CLUSTER_TILE_SIZE[1],
  ];
  public get clusterDims(): ClusterGridDims {
    return this._clusterDims;
  }
  /**
   * Effective cluster grid dimensions for the active render target (canvas dims when rendering to
   * the default framebuffer; offscreen target dims clamped to the allocated buffer cell budget when
   * rendering to a custom RenderTarget/RenderTargetCube). Reuses an internal struct so callers must
   * not retain or mutate the returned object across passes.
   */
  public get activeClusterDims(): ClusterGridDims {
    const rt = this._activeRenderTarget;
    if (!rt) {
      return this._clusterDims;
    }
    const clusterConfig = this._quality?.clusteredLighting;
    resolveOffscreenClusterGrid(
      rt.width,
      rt.height,
      clusterConfig?.tileSize ?? DEFAULT_CLUSTER_TILE_SIZE,
      clusterConfig?.zSlices ?? DEFAULT_CLUSTER_Z_SLICES,
      clusterConfig?.enabled !== false,
      this._clusterDims,
      this._activeClusterDims,
      this._activeClusterTileSizePx,
    );
    return this._activeClusterDims;
  }
  /**
   * Effective screen-space cluster tile size in pixels for the active render target. Matches
   * `quality.clusteredLighting.tileSize` on the main canvas and `targetDims / activeClusterDims` on
   * offscreen render targets.
   */
  public get activeClusterTileSizePx(): [number, number] {
    if (!this._activeRenderTarget) {
      return this._quality?.clusteredLighting?.tileSize ?? DEFAULT_CLUSTER_TILE_SIZE;
    }
    void this.activeClusterDims;
    return this._activeClusterTileSizePx;
  }
  private _clusterMaxLightsPerCluster = 1;
  /** Read by `GlobalUniformWriter.update()` for the clustered-culling metadata block. */
  public get clusterMaxLightsPerCluster(): number {
    return this._clusterMaxLightsPerCluster;
  }
  private _pointClusterGridBuffer!: GPUBuffer;
  private _pointClusterIndexBuffer!: GPUBuffer;
  private _spotClusterGridBuffer!: GPUBuffer;
  private _spotClusterIndexBuffer!: GPUBuffer;
  private _clusterCullPipeline!: GPUComputePipeline;
  public get clusterCullPipeline(): GPUComputePipeline {
    return this._clusterCullPipeline;
  }
  private _clusterCullInputBGL!: GPUBindGroupLayout;
  private _clusterCullInputBindGroup!: GPUBindGroup;
  /** @derived WebGPU bind group for cluster culling input buffers (global uniform + point/spot light buffers). */
  public get clusterCullInputBindGroup(): GPUBindGroup {
    return this._clusterCullInputBindGroup;
  }
  private _clusterCullOutputBGL!: GPUBindGroupLayout;
  private _clusterCullOutputBindGroup!: GPUBindGroup;
  public get clusterCullOutputBindGroup(): GPUBindGroup {
    return this._clusterCullOutputBindGroup;
  }

  private _depthTexture!: GPUTexture;
  /** Created once with `_depthTexture` (not per `activeDepthView` access, which is read 5-6x per
   * frame) so consumers caching bind groups by view identity see a stable object. */
  private _depthTextureView!: GPUTextureView;

  // Hierarchical-Z occlusion culling -- see docs/adr/0008-hzb-occlusion-culling-webgpu-only.md.
  // All of this stays unallocated (the system left undefined) unless `enableOcclusionCulling` was
  // set at init, so an app that never opts in pays nothing.
  private _occlusionCullingEnabled = false;
  private _hzbSystem?: HzbOcclusionSystem;
  /** Persistent inert `HzbFieldPyramidAccess` for the no-HZB fallback of
   * {@link getPreviousFrameHzb} (mutated + returned, zero per-frame allocations; white-view
   * handle the field lane must never sample once `hzbEnabled` is false). */
  private readonly _prevHzbResult: HzbFieldPyramidAccess = {
    available: false,
    frameIndex: 0,
    readHandle: { slot: 0, view: undefined as unknown as GPUTextureView, mipLevelCount: 1 },
  };
  private readonly _currHzbResult: HzbFieldPyramidAccess = {
    available: false,
    frameIndex: 0,
    readHandle: { slot: 0, view: undefined as unknown as GPUTextureView, mipLevelCount: 1 },
  };
  private readonly _phase2DepthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: "load",
    depthStoreOp: "store",
  };
  private readonly _phase2PassDescriptor: GPURenderPassDescriptor = {
    colorAttachments: [],
    depthStencilAttachment: this._phase2DepthAttachment,
  };

  private _shadowMaps = new Map<DirectionalLight | SpotLight, GPUTexture>();
  /** Same Map instance every frame -- shadow passes `.get()`/`.set()` on it directly. */
  public get shadowMaps(): Map<DirectionalLight | SpotLight, GPUTexture> {
    return this._shadowMaps;
  }

  private _hdrTexture: GPUTexture | undefined = undefined;
  public get hdrTexture(): GPUTexture | undefined {
    return this._hdrTexture;
  }
  private _normalTexture: GPUTexture | undefined = undefined;
  private _normalTextureView: GPUTextureView | undefined = undefined;
  private _hdrTextureView: GPUTextureView | undefined = undefined;
  public get hdrTextureView(): GPUTextureView | undefined {
    return this._hdrTextureView;
  }
  // Single orchestration point for the whole GPU post-FX chain (TAA -> motion trail -> bloom ->
  // HBAO -> light shafts -> volumetric fog) -- see `PostFxChain` and the `PostEffectPass` contract
  // (ADR 0037). Replaces the former per-effect `_xxxPassGPU` fields, their `?.destroy()` lists and
  // the inline dispatch chain that used to live in `render()`; passes are created lazily on first
  // enable and destroyed in one registry sweep from `destroy()`. The result-view accessors below
  // are plain chain delegates kept public because the final uber pass (`PostProcessPass`) reads
  // them as inputs.
  private readonly _postFxChain = new PostFxChain(this);

  /** Opt-in per-pass GPU timing (ADR 0059 step 0, DECISION K5): owns the query ring + async
   * resolve/readback; zero GPU cost while disabled. See `gpuTimings`. */
  private readonly _gpuTimer = new GpuTimer();

  public get bloomTextureView(): GPUTextureView | undefined {
    return this._postFxChain.bloomTextureView;
  }
  public get autoExposureView(): GPUTextureView | undefined {
    return this._postFxChain.autoExposureView;
  }
  public get hbaoTextureView(): GPUTextureView | undefined {
    return this._postFxChain.hbaoTextureView;
  }
  public get contactShadowsTextureView(): GPUTextureView | undefined {
    return this._postFxChain.contactShadowsTextureView;
  }
  public get lightShaftsTextureView(): GPUTextureView | undefined {
    return this._postFxChain.lightShaftsTextureView;
  }
  /** Full-screen in-scattering target of the volumetric-fog raymarch pass, consumed additively
   * (before tonemapping) by PostProcessPass. Recomputed fresh every frame; undefined when the
   * `VolumetricFogElement` is disabled or inputs are missing. */
  public get volumetricFogTextureView(): GPUTextureView | undefined {
    return this._postFxChain.volumetricFogTextureView;
  }
  /** This frame's TAA-resolved color view, if TAA is enabled -- read by PostProcessPass instead
   * of `_hdrTextureView` for its color input. Recomputed fresh every frame; `_hdrTextureView`
   * itself is never overwritten so TAA keeps reading the raw per-frame render as "current".
   * (TAA's `HistoryBlendPassGPU` instance lives in the chain's registry, its own separate history
   * buffer from Motion Trail's. */
  public get taaResolvedView(): GPUTextureView | undefined {
    return this._postFxChain.taaResolvedView;
  }
  public get motionTrailResolvedView(): GPUTextureView | undefined {
    return this._postFxChain.motionTrailResolvedView;
  }
  public get depthOfFieldResolvedView(): GPUTextureView | undefined {
    return this._postFxChain.depthOfFieldResolvedView;
  }

  private _activeRenderTarget: RenderTarget | RenderTargetCube | null = null;
  protected _activeCubeFace: number = 0;

  // Render Pass System
  protected _passes: RenderPass[] = [];

  /**
   * The frame's frozen visible-object list, computed exactly ONCE per `render()` at frame head
   * (same `vp`/`camPos` every pass receives) and consumed by every pass instead of each pass
   * re-walking the scene on its own (was 5 redundant `getVisibleObjectsSorted()` calls/frame).
   * @invariant FRAME-RENDER-LIST-FROZEN: assigned once per `render()` from the frame's `vp`/`camPos`,
   * read-only by passes during their `execute()`, cleared at the end of `render()`. Passes MUST
   * read it through {@link frameRenderList}, never re-collect from the scene -- a mid-frame
   * mutation (`markRenderListDirty()`, camera move, visibility toggle) must not let one pass see
   * a different list than the passes before it (same list, same ordering as the old 6-call path).
   */
  private _frameRenderList: RenderList | undefined = undefined;

  /** @returns the frame's frozen render list while `render()` is between collection and submit,
   * or `undefined` outside it (direct/test `pass.execute()` calls then fall back to the scene). */
  public get frameRenderList(): RenderList | undefined {
    return this._frameRenderList;
  }

  /** Frame-global uniform/light upload buffers live in `GlobalUniformWriter`; this getter keeps
   * their single public consumer (`SpotShadowPassGPU`/`CascadedShadowPassGPU`) working unchanged. */
  public get globalUniformBuffer(): GPUBuffer {
    return this._globalUniformWriter.globalUniformBuffer;
  }
  private _globalBindGroup!: GPUBindGroup;
  private _globalResourcesVersion = 0;
  /** The scene IBL textures currently held through `retainTexture()` for the global bind group. */
  private _pinnedIblTextures: (Texture | CubeTexture)[] = [];

  /** Bumped whenever a buffer bound by the global bind group is replaced; passes that cache their
   * own copy of that bind group must rebuild it when this changes. */
  public get globalResourcesVersion(): number {
    return this._globalResourcesVersion;
  }
  /** Rebuilt once (not per-frame) by a shadow pass, the first time a real shadow map for that
   * light type exists -- see `CascadedShadowPassGPU`/`SpotShadowPassGPU`. */
  public get globalBindGroup(): GPUBindGroup {
    return this._globalBindGroup;
  }
  public set globalBindGroup(bindGroup: GPUBindGroup) {
    this._globalBindGroup = bindGroup;
  }
  /**
   * Shared bind-group layout behind `globalBindGroup` -- exposed so additional compute passes
   * (e.g. the volumetric-fog froxel injection) can declare the engine's bind group 0 alongside
   * their own bindings without duplicating the layout. Read-only; see `globalBindGroup`.
   */
  public get globalBGL(): GPUBindGroupLayout {
    return this._globalBGL;
  }

  // ── GPU-resident particle systems (Bob T5/G2) ───────────────────────────────────────────────
  // Registered systems are NOT scene objects; they consume this renderer through the
  // `GpuParticlePassHost` contract (device, global bindings, composed WGSL, frame-live ADR 0028
  // depth/normal views). The renderer owns the registration list; `GpuParticlesPassGPU` drives
  // simulation + indirect draw between `MainRenderPass` and `PostProcessPass`. All host wiring is
  // a no-op while no system is registered.

  /** Systems registered through `registerGpuParticleSystem()` (never mutated during a frame --
   * registration happens at setup time, recording iterates read-only). */
  private readonly _gpuParticleSystems: GpuParticleDrawable[] = [];

  public get gpuParticleSystemCount(): number {
    return this._gpuParticleSystems.length;
  }

  /** Composed compute module source: group(0)-only structs chunk + `gpu_particles.wgsl`. */
  public get particleComputeSource(): string {
    return this._computeStructsChunk() + "\n" + gpuParticlesWGSL;
  }

  /** Composed draw module source: group(0)-only structs chunk + `gpu_particles_draw.wgsl`. */
  public get particleDrawSource(): string {
    return this._computeStructsChunk() + "\n" + gpuParticlesDrawWGSL;
  }

  /** Color format of the target `GpuParticlesPassGPU` composites into; the draw pipeline keys on
   * it (rgba16float under post-processing, the canvas format otherwise, offscreen target format
   * when one is active -- mirrors `currentColorTargetFormat`). */
  public get particleTargetFormat(): GPUTextureFormat {
    return this.currentColorTargetFormat;
  }

  /** Attaches the renderer host to `system` (idempotent, creates the system's GPU resources on
   * first call) and adds it to the per-frame dispatch list. WebGPU-only by construction. */
  public registerGpuParticleSystem(system: GpuParticleDrawable): void {
    if (this._gpuParticleSystems.includes(system)) return;
    system.attachHost(this);
    this._gpuParticleSystems.push(system);
  }

  /** Detaches and disposes `system` (frees every buffer/pipeline it created) and removes it from
   * the dispatch list. No-op when the system was never registered. */
  public unregisterGpuParticleSystem(system: GpuParticleDrawable): void {
    const i = this._gpuParticleSystems.indexOf(system);
    if (i < 0) return;
    this._gpuParticleSystems.splice(i, 1);
    system.dispose();
  }

  /** Used by `GpuParticlesPassGPU`: records the 3-stage compute pipeline for every registered
   * system. Runs once per frame on the frame command encoder, after the opaque depth/normals are
   * complete and before the composite draw. */
  public _recordGpuParticleSimulations(ce: GPUCommandEncoder): void {
    const systems = this._gpuParticleSystems;
    for (let i = 0; i < systems.length; i++) systems[i]!.recordSimulation(ce);
  }

  /** Used by `GpuParticlesPassGPU`: records `drawIndexedIndirect` for every registered system
   * into the already-open composite render pass (color + depth bound). */
  public _recordGpuParticleDraws(rp: GPURenderPassEncoder): void {
    const systems = this._gpuParticleSystems;
    for (let i = 0; i < systems.length; i++) systems[i]!.recordIndirectDraw(rp);
  }

  // ---------------------------------------------------------------------------
  // Instance fields (ADR 0059 step 1, P1-2) -- registration list + host accessors
  // ---------------------------------------------------------------------------

  /** Fields registered through `registerInstanceField()` (never mutated during a frame --
   * registration happens at setup time, the coordinator iterates read-only). */
  private readonly _instanceFields: InstanceFieldSystem[] = [];

  /** Scratch-object pin per field geometry (see `acquireFieldGeometry`): keeps the geometry
   * alive in `_geometryCache` for exactly one pin; released on `releaseFieldGeometry`. */
  private readonly _fieldGeometryPins = new WeakMap<GeometryDataInterface, Object3D>();

  public get instanceFieldCount(): number {
    return this._instanceFields.length;
  }

  /** Composed cull module source: compute-structs chunk + screen footprint + shared field
   * chunk + `instance_cull.wgsl` (single source of the `@group(2)` bindings). */
  public get fieldCullModuleSource(): string {
    return (
      this._computeStructsChunk() +
      "\n" +
      (this.context.shaderRegistry.getChunk(ShaderChunkId.WGSL_SCREEN_FOOTPRINT, "wgsl") ?? "") +
      "\n" +
      instanceFieldStructsWGSL +
      "\n" +
      instanceCullWGSL
    );
  }

  /** Composed pulled-draw module source: compute-structs chunk + PBR math (shadow sampling,
   * `#ifdef` feature blocks stripped -- the field shades without anisotropy/iridescence) + shared
   * field chunk + `field_pull.wgsl`. */
  public get fieldPullModuleSource(): string {
    const pbrMath = preprocessConditionals(
      this.context.shaderRegistry.assemble(`[${ShaderChunkId.WGSL_PBR_MATH}]`, "wgsl"),
      [],
    );
    return (
      this._computeStructsChunk() +
      "\n" +
      pbrMath +
      "\n" +
      instanceFieldStructsWGSL +
      "\n" +
      // Resolves the `[WGSL_FOG_CALC]` token of the colour output stage.
      this.context.shaderRegistry.assemble(fieldPullWGSL, "wgsl")
    );
  }

  /** Per-draw view-projection bind-group layout (group 3 of the field pull pipelines). */
  public get viewBGL(): GPUBindGroupLayout {
    return this._viewBGL;
  }

  /** Per-draw view-projection bind group (group 3; bound with the pass-provided dynamic offset). */
  public get viewBindGroup(): GPUBindGroup {
    return this._viewBindGroup;
  }

  /** Texture view with the renderer's quality fallbacks (white when unloaded / disableTextures). */
  public getTextureView(tex: Texture | undefined): GPUTextureView {
    return this._textures.getTextureView(tex, this._quality);
  }

  /** Destroys `buffer` after this frame's submit (draws recorded earlier may still use it). */
  public deferDestroyBuffer(buffer: GPUBuffer): void {
    this._fallback.deferDestroyBuffer(buffer);
  }

  /** Previous-frame pyramid handle for the field cull lane (delegates to the HZB system). A
   * not-yet-initialized / lost device hands back the inert `available: false` fallback with the
   * white-texture view -- the field lane gates on `hzbEnabled` and never samples it then. The
   * returned object is a REUSED scratch (mutable): consumers must read it synchronously within the
   * call that received it (the field lane only does, in `prepareMainView`). */
  public getPreviousFrameHzb(): HzbFieldPyramidAccess {
    const hzb = this._hzbSystem;
    if (!hzb) {
      const out = this._prevHzbResult;
      out.available = false;
      out.frameIndex = 0;
      out.readHandle.slot = 0;
      out.readHandle.view = this._fallback.whiteTextureView;
      out.readHandle.mipLevelCount = 1;
      return out;
    }
    return hzb.getPreviousFrameHzb();
  }

  /** Current-frame pyramid handle for the field phase-2 rescue cull (mode B, Wihlidal / Haar &
   *  Aaltonen). Returns the same reused-scratch fallback shape when `_hzbSystem` is absent. */
  public getCurrentFrameHzb(): HzbFieldPyramidAccess {
    const hzb = this._hzbSystem;
    if (!hzb) {
      const out = this._currHzbResult;
      out.available = false;
      out.frameIndex = 0;
      out.readHandle.slot = 0;
      out.readHandle.view = this._fallback.whiteTextureView;
      out.readHandle.mipLevelCount = 1;
      return out;
    }
    return hzb.getCurrentFrameHzb();
  }

  /** `InstanceFieldRenderHost` hook: retains `tex` in the texture cache for the whole life of a
   * field's alpha-map binding -- a field-scoped texture no object's material refcount covers
   * would otherwise be destroyed underneath the draw bind group. Delegates to the cache. */
  public retainTexture(tex: Texture): void {
    this._textures.retainTexture(tex);
  }

  /** `InstanceFieldRenderHost` hook: releases the reference {@link retainTexture} took (called
   * by the field's `dispose()`; the cache destroys the texture at count 0). */
  public releaseRetainedTexture(tex: Texture): void {
    this._textures.releaseRetainedTexture(tex);
  }

  /**
   * Pins `geometry` in the geometry cache via one per-geometry scratch object (ADR 0059 P1-2
   * field lane; the cache refcounts per `Object3D`, so a dedicated object gives exactly one
   * pin). Returns the GPU cache entry (vertex/index buffers) the field draw path binds.
   */
  public acquireFieldGeometry(geometry: GeometryDataInterface): WebGPUGeoCacheEntry {
    let scratch = this._fieldGeometryPins.get(geometry);
    if (!scratch) {
      scratch = new Object3D();
      scratch.geometry = geometry;
      this._fieldGeometryPins.set(geometry, scratch);
    }
    return this._geometryCache.getGeoCache(scratch, geometry);
  }

  /** Releases the pin acquired by {@link acquireFieldGeometry} (frees the cache entry when its
   * refcount reaches zero). */
  public releaseFieldGeometry(geometry: GeometryDataInterface): void {
    const scratch = this._fieldGeometryPins.get(geometry);
    if (!scratch) return;
    this._geometryCache.releaseGeometryFor(scratch);
    this._fieldGeometryPins.delete(geometry);
  }

  /**
   * Registers a field node: attaches the renderer host (creating its GPU resources on first
   * call) and adds it to the per-frame cull/draw list. Fails closed with a loud error only when
   * the device caps `maxBindGroups` below the spec minimum of 4 — the field's draw pipeline
   * uses slots {0, 2, 3} (S2 fold, `INSTANCE_FIELD_BIND_GROUP` = 2), so the highest slot is 3.
   * A 4-cap adapter (the WebGPU default; verified on real `apple/metal-3`) hosts the lane
   * natively with no limit raise. Also inserts the hidden pyramid-build pass when occlusion
   * culling is off and no pyramid would otherwise exist.
   */
  public registerInstanceField(system: InstanceFieldSystem): void {
    if (this._instanceFields.includes(system)) return;
    if ((this._device?.limits.maxBindGroups ?? 0) < INSTANCE_FIELD_BIND_GROUP + 2) {
      throw new Error(
        "[WebGPURenderer] This device caps maxBindGroups below 4 (the WebGPU spec minimum); " +
          "the instance-field lane needs slots {0,2,3} (`INSTANCE_FIELD_BIND_GROUP` = 2 plus the " +
          "shared view group 3).",
      );
    }
    system.attachHost(this);
    this._instanceFields.push(system);
    this._syncFieldHzbPass();
  }

  /** Detaches and disposes `system` (frees every buffer/pipeline it created) and removes it
   * from the cull/draw list. No-op when the system was never registered. */
  public unregisterInstanceField(system: InstanceFieldSystem): void {
    const i = this._instanceFields.indexOf(system);
    if (i < 0) return;
    this._instanceFields.splice(i, 1);
    system.dispose();
    this._syncFieldHzbPass();
  }

  /**
   * Keeps the hidden pyramid-build pass in sync with the field list: present (after
   * `DepthPrePassGPU`) while fields exist AND occlusion culling is off, absent otherwise. With
   * occlusion enabled `HzbOcclusionPassGPU` already builds the pyramid every frame.
   */
  private _syncFieldHzbPass(): void {
    const want = this._instanceFields.length > 0 && !this._occlusionCullingEnabled;
    const found = this._passes.findIndex((p) => p.name === "FieldHzbBuildPassGPU");
    if (want && found < 0) {
      // Insert AFTER DepthPrePassGPU by lookup, never a magic index: the pass list is assembled
      // in `initialize()`, and a hard-coded position (was `splice(4, 0, ...)`) would silently
      // misplace the pyramid build the day that assembly order changes. When DepthPrePassGPU is
      // absent (unexpected), fall back to appending at the end -- the build only needs to run
      // before MainRenderPass consumes the pyramid, and it does not.
      const depthIdx = this._passes.findIndex((p) => p.name === "DepthPrePassGPU");
      const insertAt = depthIdx >= 0 ? depthIdx + 1 : this._passes.length;
      this._passes.splice(insertAt, 0, new FieldHzbBuildPassGPU());
    } else if (!want && found >= 0) {
      this._passes.splice(found, 1);
    }
  }

  // ---------------------------------------------------------------------------
  // ADR 0059 P1-2 frame coordinator + single-point pass hooks
  // ---------------------------------------------------------------------------

  /** Frame-head coordinator: per-field main-view prepare + cull (mode A), recorded right after
   * the frame encoder is created -- before EVERY pass, so the main-view segments are ready when
   * `DepthPrePassGPU`/`MainRenderPass` draw them. `vp` is the RAW (non-ZO-corrected) main
   * camera view-projection (the engine frustum extraction expects the raw matrix); the frozen
   * projected-size inputs are derived from the canvas height + `projMatrix[5]`. No-op for
   * offscreen sub-renders (no reflection vegetation in P1). */
  public _recordInstanceFieldFrame(
    ce: GPUCommandEncoder,
    vp: Float32Array,
    camPos: Vector3D,
    projMatrix?: Float32Array,
  ): void {
    if (this._activeRenderTarget) return;
    const fields = this._instanceFields;
    if (fields.length === 0) return;
    const viewportHeightPx = this._context.canvas.height;
    const proj05 = projMatrix && projMatrix.length >= 16 ? (projMatrix[5] ?? 1) : 1;
    const fovRadiansY = proj05 > 0 ? 2 * Math.atan(1 / proj05) : 0;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      f.prepareMainView(vp, camPos, viewportHeightPx, fovRadiansY);
      f.cullMainView(ce);
    }
  }

  /** Prepares + culls one SHADOW view (mode C) across every registered field. Called by the
   * shadow passes right before the field's depth/EVSM draws. `rawVp` is the shadow camera's RAW
   * view-projection. No-op offscreen (no field culls -> stale segments). */
  public _cullFieldShadowView(ce: GPUCommandEncoder, viewIndex: number, rawVp: Float32Array): void {
    if (this._activeRenderTarget) return;
    const fields = this._instanceFields;
    if (fields.length === 0) return;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      f.prepareShadowView(viewIndex, rawVp);
      f.cullShadowView(ce, viewIndex);
    }
  }

  /** Single-point field draw hook consumed by the passes: records every registered field's
   * pulled indirect draws for `viewIndex` into the open render pass. See
   * `InstanceFieldSystem.recordDraw` for the `viewOffset`/`bindGlobal`/`variant` semantics.
   * No-op offscreen. */
  public _recordFieldDraws(
    rp: GPURenderPassEncoder,
    viewOffset: number,
    viewIndex: number,
    bindGlobal: boolean,
    variant: FieldDrawVariant,
  ): void {
    if (this._activeRenderTarget) return;
    const fields = this._instanceFields;
    if (fields.length === 0) return;
    for (let i = 0; i < fields.length; i++) {
      fields[i]!.recordDraw(rp, viewOffset, viewIndex, bindGlobal, variant);
    }
  }

  /** Records phase-2 rescued field color draws right after `_recordFieldDraws` in MainRenderPass. */
  public _recordFieldPhase2Draws(
    rp: GPURenderPassEncoder,
    viewOffset: number,
    viewIndex: number,
    bindGlobal: boolean,
    variant: FieldDrawVariant,
  ): void {
    if (this._activeRenderTarget) return;
    const fields = this._instanceFields;
    if (fields.length === 0) return;
    for (let i = 0; i < fields.length; i++) {
      fields[i]!.recordPhase2Draw(rp, viewOffset, viewIndex, bindGlobal, variant);
    }
  }

  /**
   * Runs phase-2 rescue culling + depth patching right after the current-frame HZB pyramid is built
   * (mode B, Wihlidal / Haar & Aaltonen). Zero-GC: uses preallocated attachment/pass descriptors.
   */
  public _recordInstanceFieldPhase2(ce: GPUCommandEncoder, _targetView?: GPUTextureView): void {
    if (this._activeRenderTarget) return;
    const fields = this._instanceFields;
    let hasPhase2 = false;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      if (f.twoPhaseOcclusion && f.instanceCount > 0) {
        hasPhase2 = true;
        break;
      }
    }
    if (!hasPhase2) return;

    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      if (f.twoPhaseOcclusion) f.cullPhase2(ce);
    }

    this._phase2DepthAttachment.view = this.activeDepthView;
    const rp = ce.beginRenderPass(this._phase2PassDescriptor);
    rp.setBindGroup(0, this._globalBindGroup);
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      if (f.twoPhaseOcclusion) {
        f.recordPhase2Draw(rp, 0, VIEW_SLOT_MAIN_CAMERA, false, "depth");
      }
    }
    rp.end();
    this._buildHzbPyramid(ce);
  }

  /** Records the opt-in cull-probe staging copies for every probed field, right before
   * `ce.finish()` (render path never depends on them). */
  public _recordFieldProbeCopies(ce: GPUCommandEncoder): void {
    const fields = this._instanceFields;
    if (fields.length === 0) return;
    for (let i = 0; i < fields.length; i++) fields[i]!.recordProbeStaging(ce, this._frameCount);
  }

  /** Kicks the probed fields' staging `mapAsync()` right after `queue.submit()`. */
  public _kickoffFieldProbeReadbacks(): void {
    const fields = this._instanceFields;
    if (fields.length === 0) return;
    for (let i = 0; i < fields.length; i++) fields[i]!.kickoffProbeReadback();
  }

  /** Polls the probed fields' staging maps at the NEXT frame head (previous frame's readback;
   * `onCullFrame` fires when both buffers are mapped). */
  public _pollFieldProbeReadbacks(): void {
    const fields = this._instanceFields;
    if (fields.length === 0) return;
    for (let i = 0; i < fields.length; i++) fields[i]!.pollProbeReadback();
  }

  private _globalBGL!: GPUBindGroupLayout;
  private _objectBGL!: GPUBindGroupLayout;
  private _boneMatricesBuffer!: GPUBuffer;
  private _boneMatricesCapacity: number = 2048;
  private _boneMatricesStaging: Float32Array = new Float32Array(2048 * 16);
  private _gpuBoneMatricesOffset: number = 0;
  private _boneSlotMap: Map<SkinnedMesh, number> = new Map();
  private _warnedBoneOverflow: boolean = false;
  private _morphSystem?: GPUMorphTargetSystem | undefined;

  /** @inheritdoc */
  public override setRenderTarget(
    target: RenderTarget | RenderTargetCube | null,
    activeCubeFace?: number,
  ): void {
    this._activeRenderTarget = target;
    this._activeCubeFace = activeCubeFace ?? 0;
  }

  /** The currently active off-screen render target, or null if rendering to the default framebuffer. */
  public get activeRenderTarget(): RenderTarget | RenderTargetCube | null {
    return this._activeRenderTarget;
  }

  /** The currently active cube face index (0-5) if rendering to a RenderTargetCube. */
  public get activeCubeFace(): number {
    return this._activeCubeFace;
  }

  /**
   * The normal buffer (ADR 0028) the main pass writes alongside its color target, or undefined
   * while `quality.normalBuffer` is off or a custom RenderTarget is active (offscreen passes
   * keep their single color target).
   */
  public get activeNormalView(): GPUTextureView | undefined {
    return this._activeRenderTarget ? undefined : this._normalTextureView;
  }

  public get activeDepthView(): GPUTextureView {
    if (this._activeRenderTarget) {
      const view = this._targetCache.depthView(this._activeRenderTarget);
      if (view) return view;
    }
    return this._depthTextureView;
  }

  public get activeDepthTexture(): GPUTexture {
    if (this._activeRenderTarget) {
      const tex = this._targetCache.depthTexture(this._activeRenderTarget);
      if (tex) return tex;
    }
    return this._depthTexture;
  }

  public get activeColorTexture(): GPUTexture {
    if (this._activeRenderTarget) {
      const tex = this._targetCache.colorTexture(this._activeRenderTarget);
      if (tex) return tex;
    }
    return this.postProcessing.enabled && this._hdrTexture
      ? this._hdrTexture
      : this._context.getCurrentTexture();
  }

  /** @inheritdoc */
  public async initialize(
    canvas: HTMLCanvasElement,
    attributes?: Record<string, unknown>,
    config?: EngineOptions,
  ): Promise<void> {
    this._adapter = (await navigator.gpu.requestAdapter(attributes)) ?? undefined;
    if (this._isDestroyed) return;
    if (!this._adapter) throw new Error("[WebGPURenderer] No adapter found.");

    const requiredLimits: Record<string, number> = {};

    if (this._adapter.limits.maxSampledTexturesPerShaderStage) {
      requiredLimits["maxSampledTexturesPerShaderStage"] =
        this._adapter.limits.maxSampledTexturesPerShaderStage;
    }
    if (this._adapter.limits.maxUniformBuffersPerShaderStage) {
      requiredLimits["maxUniformBuffersPerShaderStage"] =
        this._adapter.limits.maxUniformBuffersPerShaderStage;
    }
    if (this._adapter.limits.maxStorageBuffersPerShaderStage) {
      requiredLimits["maxStorageBuffersPerShaderStage"] =
        this._adapter.limits.maxStorageBuffersPerShaderStage;
    }
    if (this._adapter.limits.maxStorageBufferBindingSize) {
      requiredLimits["maxStorageBufferBindingSize"] =
        this._adapter.limits.maxStorageBufferBindingSize;
    }
    if (this._adapter.limits.maxComputeWorkgroupStorageSize) {
      requiredLimits["maxComputeWorkgroupStorageSize"] =
        this._adapter.limits.maxComputeWorkgroupStorageSize;
    }
    // `maxBindGroups` is deliberately NOT raised (P1-2 had raised it to
    // `min(adapter.maxBindGroups, 8)` for the pre-fold `@group(4)`): the S2 fold moved the
    // instance-field lane into slots {0,2,3}, and no engine subsystem uses a slot above the
    // spec minimum of 4 — so the default 4-cap serves everything (verified on real
    // `apple/metal-3`), and requesting the adapter's own max again would be a no-op.
    if (this._adapter.limits.maxBindingsPerBindGroup) {
      requiredLimits["maxBindingsPerBindGroup"] = this._adapter.limits.maxBindingsPerBindGroup;
    }
    if (this._adapter.limits.maxTextureDimension2D) {
      requiredLimits["maxTextureDimension2D"] = this._adapter.limits.maxTextureDimension2D;
    }
    if (this._adapter.limits.maxUniformBufferBindingSize) {
      requiredLimits["maxUniformBufferBindingSize"] =
        this._adapter.limits.maxUniformBufferBindingSize;
    }
    // Without this, `maxBufferSize` silently defaults to the spec minimum of 256MB even when
    // `maxStorageBufferBindingSize` was requested (and granted) much higher above -- so a large
    // enough clustered-lighting index buffer (see `_allocateClusterBuffers()`, sized from canvas
    // width/height) can pass that guard yet still exceed this separate, unrequested ceiling.
    if (this._adapter.limits.maxBufferSize) {
      requiredLimits["maxBufferSize"] = this._adapter.limits.maxBufferSize;
    }

    this._device = await this._adapter.requestDevice({
      requiredLimits,
      // Block-compressed texture upload (`Texture.compressedImage`) needs the device's
      // texture-compression feature. Each is optional at renderer level: the loader may
      // still produce compressed textures in formats the current renderer cannot upload,
      // so the upload path (`GPUTextureResourceCache`) validates availability at use time.
      requiredFeatures: (
        [
          "texture-compression-bc",
          "texture-compression-etc2",
          "texture-compression-astc",
          // GPU pass timing is opt-in per adapter. DECISION (K5): only the feature is requested
          // and surfaced via `supportsTimestampQuery`/`gpuTimings.supported`; `GpuTimer` creates
          // its query ring only while `renderer.gpuTimings.enable()`d, so the stock render path
          // stays byte-identical (no query sets, no per-frame cost). Async resolve/readback and
          // the two guarded pass hook points live in `GpuTimer` / the passes, ADR 0059 step 0.
          "timestamp-query",
        ] as const
      ).filter((feature) => this._adapter!.features.has(feature)),
    });
    if (this._isDestroyed) {
      this._device.destroy();
      this._device = undefined!;
      return;
    }
    this._isDeviceLost = false;

    // Listen for device lost (GPU hangs, driver resets, device destruction). Fail-closed: stop
    // rendering (`_isDeviceLost`), notify `onContextLost`, and release all GPU managers/caches.
    this._device.lost.then((info: GPUDeviceLostInfo) => {
      this._isDeviceLost = true;
      if (!this._isDestroyed) {
        console.error(`[WebGPU Device Lost] Reason: ${info.reason}, Message: ${info.message}`);
        this.onContextLost?.({ reason: info.reason, message: info.message });
        this.destroy();
      }
    });

    // Update DeviceCaps with actual WebGPU limits. `maxSampledTexturesPerShaderStage` deliberately
    // goes into its own `webgpuMaxSampledTexturesPerStage` field, NOT the shared
    // `maxTextureImageUnits` -- that field is `Math.max()`'d against WebGL1/WebGL2 probes taken
    // unconditionally at `DeviceCaps.init()`, so a higher WebGL number could mask a lower real
    // WebGPU one (exactly how a 20-texture WebGPU bind group went undetected on a device whose
    // WebGL2 context happened to report more texture units than this API actually allows).
    this.context.deviceCaps.updateLimits({
      maxTextureSize: this._device.limits.maxTextureDimension2D,
      maxUniformBufferSize: this._device.limits.maxUniformBufferBindingSize,
      webgpuMaxSampledTexturesPerStage: this._device.limits.maxSampledTexturesPerShaderStage,
      webgpuMaxSamplersPerStage: this._device.limits.maxSamplersPerShaderStage,
      webgpuMaxBindGroups: this._device.limits.maxBindGroups,
      webgpuMaxBindingsPerBindGroup: this._device.limits.maxBindingsPerBindGroup,
      webgpuMaxUniformBufferBindingSize: this._device.limits.maxUniformBufferBindingSize,
      webgpuMaxStorageBufferBindingSize: this._device.limits.maxStorageBufferBindingSize,
      webgpuMaxComputeWorkgroupStorageSize: this._device.limits.maxComputeWorkgroupStorageSize,
      webgpuMaxTextureDimension2D: this._device.limits.maxTextureDimension2D,
    });

    // Add uncapturederror listener
    this._device.onuncapturederror = (event: GPUUncapturedErrorEvent): void => {
      console.error("[WebGPU Error]:", event.error.message);
    };

    // Bind the opt-in GPU timer to the live device (creates nothing while disabled, K5).
    this._gpuTimer.attachDevice(this._device);

    if (config?.quality) {
      this._quality = { ...this._quality, ...config.quality };
    }
    this._resolveNormalBufferOption();
    if (config?.postProcessing) {
      this.postProcessing.loadConfig(config.postProcessing);
    }
    this._occlusionCullingEnabled = config?.enableOcclusionCulling === true;

    this._context = canvas.getContext("webgpu") as GPUCanvasContext;
    this._format = navigator.gpu.getPreferredCanvasFormat();
    this._context.configure({
      device: this._device,
      format: this._format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      alphaMode: "premultiplied",
    });

    this._initDefaultResources();
    this._initGlobalBuffers();
    this.setSize(canvas.clientWidth, canvas.clientHeight);

    this._passes = [
      new ClusterCullPassGPU(),
      new CascadedShadowPassGPU(),
      new SpotShadowPassGPU(),
      new DepthPrePassGPU(),
      ...(this._occlusionCullingEnabled ? [new HzbOcclusionPassGPU()] : []),
      new MainRenderPass(),
      // GPU-resident particle systems (Bob T5/G2): compute sim + additive composite, after the
      // opaque/transparent scene has written color+depth, before post FX consume the frame.
      new GpuParticlesPassGPU(),
      new PostProcessPass(),
    ];
  }

  /**
   * Adds a render pass to the pipeline.
   * @param pass The pass to add.
   */
  public addPass(pass: RenderPass): void {
    this._passes.push(pass);
  }

  private _initDefaultResources(): void {
    this._fallback = new GPUFallbackResources(this._device!);
    this._textures = new GPUTextureResourceCache(this._device!, this._fallback);
    this._targetCache = new GPURenderTargetCache(this._device!, this._textures);
    this._geometryCache = new GPUGeometryCache(this._device!);
    this._opaqueCapture = new OpaqueCapture(this._device!, this._fallback);
    this._morphSystem = new GPUMorphTargetSystem(this._device!);

    this._boneMatricesCapacity = 2048;
    this._boneMatricesBuffer = this._device!.createBuffer({
      size: this._boneMatricesCapacity * 64, // 2048 mat4x4f = 131072 bytes
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  private _initGlobalBuffers(): void {
    this._globalUniformWriter = new GlobalUniformWriter(this);
    this._globalUniformWriter.init(this._device!);

    this._globalBGL = this._device!.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: { type: "uniform" },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage" },
        },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
        {
          binding: 4,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          texture: { viewDimension: "cube" },
        },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "cube" } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d" } },
        {
          binding: 7,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          sampler: { type: "filtering" },
        },
        {
          binding: 8,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { viewDimension: "2d-array", sampleType: "depth" },
        },
        // Spot shadow map + comparison sampler: also read by the volumetric fog injection (compute).
        {
          binding: 9,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          texture: { viewDimension: "2d-array", sampleType: "depth" },
        },
        {
          binding: 10,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          sampler: { type: "comparison" },
        },
        // Clustered light culling (see docs/adr/0007-clustered-lighting-webgl2-webgpu-only.md):
        // ClusterCullPassGPU (compute) writes these via @group(1), shaders read them via @group(0).
        {
          binding: 11,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 12,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 13,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 14,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 15,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "read-only-storage" },
        },
        // EVSM moment map (ADR 0043): rgba32float 2d-array. "unfilterable-float" (not "float"):
        // RGBA32Float only offers the unfilterable sample type unless the float32-filterable
        // device feature is enabled, and getEVSM() fetches taps with textureLoad anyway (texel
        // loads are legal in the cascade's non-uniform control flow and ignore filtering), so no
        // filterable sampler or device feature is required. Binding 17 below remains reserved.
        {
          binding: 16,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { viewDimension: "2d-array", sampleType: "unfilterable-float" },
        },
        {
          binding: 17,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: "filtering" },
        },
      ],
    });

    this._clusterCullInputBGL = this._device!.createBindGroupLayout({
      label: "ClusterCullInputBGL",
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
      ],
    });

    this._clusterCullInputBindGroup = this._device!.createBindGroup({
      label: "ClusterCullInputBindGroup",
      layout: this._clusterCullInputBGL,
      entries: [
        { binding: 0, resource: { buffer: this._globalUniformWriter.globalUniformBuffer } },
        { binding: 1, resource: { buffer: this._globalUniformWriter.pointLightBuffer } },
        { binding: 2, resource: { buffer: this._globalUniformWriter.spotLightBuffer } },
      ],
    });

    this._clusterCullOutputBGL = this._device!.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
      ],
    });

    // _allocateClusterBuffers() below already creates the initial _globalBindGroup.
    this._allocateClusterBuffers({ x: 1, y: 1, z: 1 }, 1);

    const clusterCullModule = this._device!.createShaderModule({
      code:
        this._computeStructsChunk() +
        "\n" +
        (this.context.shaderRegistry.getChunk(ShaderChunkId.WGSL_SCREEN_FOOTPRINT, "wgsl") ?? "") +
        "\n" +
        clusterCullWGSL,
    });
    this._clusterCullPipeline = this._device!.createComputePipeline({
      layout: this._device!.createPipelineLayout({
        bindGroupLayouts: [this._clusterCullInputBGL, this._clusterCullOutputBGL],
      }),
      compute: { module: clusterCullModule, entryPoint: "cullLights" },
    });

    this._objectBGL = this._device!.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform", hasDynamicOffset: true },
        },
      ],
    });
    this._objectRing = new GPUObjectRingBuffer(this._device!, this._objectBGL);
    this._instanceRing = new GPUInstanceRingBuffer(this._device!);

    // Per-draw view-projection dynamic-offset buffer -- vertex-stage only (position transform),
    // unlike `_objectBGL` which the fragment shader also reads.
    this._viewBGL = this._device!.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "uniform", hasDynamicOffset: true },
        },
      ],
    });
    const viewAlignment = this._device!.limits.minUniformBufferOffsetAlignment;
    this._viewUniformStride = Math.ceil(64 / viewAlignment) * viewAlignment; // 64B = one mat4x4f
    this._viewUniformBuffer = this._device!.createBuffer({
      size: VIEW_SLOT_COUNT * this._viewUniformStride,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._viewBindGroup = this._device!.createBindGroup({
      layout: this._viewBGL,
      entries: [
        {
          binding: 0,
          resource: { buffer: this._viewUniformBuffer, offset: 0, size: this._viewUniformStride },
        },
      ],
    });

    this._pipelineCache = new GPUPipelineCache(
      this._device!,
      this.context.deviceCaps,
      this._globalBGL,
      this._objectBGL,
      this._viewBGL,
      this.context.shaderRegistry,
    );

    // Hierarchical-Z occlusion culling -- see docs/adr/0008-hzb-occlusion-culling-webgpu-only.md.
    // Constructed UNCONDITIONALLY since ADR 0059 step 1 (P1-2): the instance-field cull lane
    // depends on the previous-frame pyramid regardless of `enableOcclusionCulling`, so the
    // per-object visibility test must simply never dispatch while occlusion stays off. The
    // pyramid texture itself is allocated in `HzbOcclusionSystem.resize()` (called from
    // `setSize()`), once the canvas's real dimensions are known. The visibility-test module is
    // composed here from the renderer's shader chunks because those live on its shader
    // registry; the system owns all the GPU resources it makes.
    this._hzbSystem = new HzbOcclusionSystem(
      this._device!,
      this._fallback,
      this._computeStructsChunk() +
        "\n" +
        (this.context.shaderRegistry.getChunk(ShaderChunkId.WGSL_SCREEN_FOOTPRINT, "wgsl") ?? "") +
        "\n" +
        hzbVisibilityTestWGSL,
      this._globalBGL,
      (width: number, height: number) => this._textures.computeMipLevelCount(width, height),
    );
  }

  /** Writes an already ZO-corrected view-projection matrix into `slot`'s bytes. Called by
   * `GlobalUniformWriter` for the once-per-frame main-camera slot 0 write, and by `_setViewMatrix`. */
  public _writeViewSlot(slot: number, correctedVpData: Float32Array): number {
    const offset = slot * this._viewUniformStride;
    this._device!.queue.writeBuffer(this._viewUniformBuffer, offset, correctedVpData);
    return offset;
  }

  /** Writes `rawVp` (a raw, not-yet-ZO-corrected view-projection matrix) into the per-draw view
   * buffer at `slot` and returns the byte offset to pass as `setBindGroup(3, viewBindGroup,
   * [offset])`. Used by `CascadedShadowPassGPU`/`SpotShadowPassGPU` for their shadow cameras --
   * the main camera's slot 0 is kept up to date by `GlobalUniformWriter.update()` instead, once
   * per frame, since every draw needs it regardless of pass. */
  public _setViewMatrix(slot: number, rawVp: Float32Array): number {
    const raw = MathPool.acquireMatrix();
    const corrected = MathPool.acquireMatrix();
    raw.data.set(rawVp);
    Matrix4.multiply(Matrix4.ZO_CORRECTION, raw, corrected);
    const offset = this._writeViewSlot(slot, corrected.data);
    MathPool.releaseMatrix(raw);
    MathPool.releaseMatrix(corrected);
    return offset;
  }

  // Hierarchical-Z occlusion culling -- the whole GPU subsystem (pyramid pipelines, depth texture,
  // packed buffers, ping-pong staging pair, per-frame build/dispatch/readback) lives in
  // `HzbOcclusionSystem`. These delegates keep the exact public surface intact: `HzbOcclusionPassGPU`
  // calls `_buildHzbPyramid()`/`_dispatchHzbTest()`, `FieldHzbBuildPassGPU` calls
  // `_buildHzbPyramid()`, and `SmallWorldMachine` calls the optional
  // `Renderer.applyPendingOcclusionResults()`. The system is constructed unconditionally since
  // ADR 0059 P1-2 (the instance-field lane needs the pyramid even with occlusion off); the
  // per-object visibility test simply never dispatches then. All delegates are safe no-ops when
  // the system is absent (device init never completed).

  public _buildHzbPyramid(ce: GPUCommandEncoder): void {
    this._hzbSystem?.buildPyramid(ce, this._activeRenderTarget !== null);
  }

  public _dispatchHzbTest(ce: GPUCommandEncoder, scene: Scene): void {
    this._hzbSystem?.dispatchTest(
      ce,
      scene,
      this._globalBindGroup,
      this._activeRenderTarget !== null,
    );
  }

  /** Fires off the HZB staging `mapAsync()` for this frame's dispatch -- see
   * `HzbOcclusionSystem.kickoffMapAsync()`. Called once, right after `queue.submit()`. */
  private _kickoffHzbMapAsync(): void {
    this._hzbSystem?.kickoffMapAsync();
  }

  public override applyPendingOcclusionResults(_scene: Scene): void {
    this._hzbSystem?.applyOcclusionResults();
  }

  /**
   * S3 DP-4A teleport fan-out on WebGPU: resets the chained post-FX temporal history (TAA,
   * motion trail, volumetric fog) and clears the HZB occlusion streak. Called synchronously by
   * `SmallWorldMachine.notifyCameraTeleport()` on camera cuts. Any subsystem may be absent
   * (uncreated pass / occlusion never enabled) and is skipped -- the API is idempotent and
   * fine-grained. The scene-wide `occlusionCulled = false` walk happens engine-side.
   */
  public override notifyCameraTeleport(_scene: Scene): void {
    this._postFxChain.resetHistory();
    this._hzbSystem?.resetOcclusionStreak();
    // ADR 0059 P1-2 (IF-CAMERA-CUT-HZB-SKIP): the previous-frame pyramid is stale after a cut;
    // invalidate it AND arm each field's one-frame skip so no cull consumes stale data.
    this._hzbSystem?.invalidatePyramid();
    const fields = this._instanceFields;
    for (let i = 0; i < fields.length; i++) fields[i]!.notifyCameraTeleport();
  }

  public _createGlobalBindGroup(scene?: Scene): GPUBindGroup {
    const irrView = scene?.irradianceMap
      ? this._textures.getCubeTextureView(scene.irradianceMap, this._quality)
      : this._fallback.blackCubeTextureView!;
    const prefView = scene?.prefilterMap
      ? this._textures.getCubeTextureView(scene.prefilterMap, this._quality)
      : this._fallback.blackCubeTextureView!;
    const brdfView = scene?.brdfLUT
      ? this._textures.getTextureView(scene.brdfLUT, this._quality)
      : this._fallback.defaultBrdfTextureView!;
    const sampler = this._textures.getSampler(scene?.brdfLUT, undefined); // Use default sampler for global maps

    return this._device!.createBindGroup({
      layout: this._globalBGL,
      entries: [
        { binding: 0, resource: { buffer: this._globalUniformWriter.globalUniformBuffer } },
        { binding: 1, resource: { buffer: this._globalUniformWriter.pointLightBuffer } },
        { binding: 2, resource: { buffer: this._globalUniformWriter.spotLightBuffer } },
        { binding: 3, resource: { buffer: this._globalUniformWriter.areaLightBuffer } },
        { binding: 4, resource: irrView },
        { binding: 5, resource: prefView },
        { binding: 6, resource: brdfView },
        { binding: 7, resource: sampler },
        { binding: 8, resource: this._fallback.defaultDirShadowTextureView },
        { binding: 9, resource: this._fallback.defaultSpotShadowTextureView },
        { binding: 10, resource: this._fallback.shadowSampler },
        { binding: 11, resource: { buffer: this._pointClusterGridBuffer } },
        { binding: 12, resource: { buffer: this._pointClusterIndexBuffer } },
        { binding: 13, resource: { buffer: this._spotClusterGridBuffer } },
        { binding: 14, resource: { buffer: this._spotClusterIndexBuffer } },
        { binding: 15, resource: { buffer: this._boneMatricesBuffer } },
        // EVSM moment map + sampler (ADR 0043); falls back to the dummy map until a real one exists.
        { binding: 16, resource: this._fallback.defaultEVSMTextureView },
        { binding: 17, resource: this._fallback.evsmSampler },
      ],
    });
  }

  private _createClusterCullOutputBindGroup(): GPUBindGroup {
    return this._device!.createBindGroup({
      layout: this._clusterCullOutputBGL,
      entries: [
        { binding: 0, resource: { buffer: this._pointClusterGridBuffer } },
        { binding: 1, resource: { buffer: this._pointClusterIndexBuffer } },
        { binding: 2, resource: { buffer: this._spotClusterGridBuffer } },
        { binding: 3, resource: { buffer: this._spotClusterIndexBuffer } },
      ],
    });
  }

  /**
   * (Re)allocates the clustered-light-culling storage buffers for the given grid size and
   * rebuilds the global bind group to reference them -- see
   * docs/adr/0007-clustered-lighting-webgl2-webgpu-only.md. Resetting `_currentIrradianceMap`
   * etc. (via `GlobalUniformWriter.resetSceneTextures()`) forces `GlobalUniformWriter.update()`
   * to rebuild the bind group again on the next frame with
   * the scene's real IBL textures (this method has no `Scene` to pull them from itself).
   * @param dims Cluster grid dimensions.
   * @param maxLightsPerCluster Maximum number of lights a single cluster cell can reference.
   */
  private _allocateClusterBuffers(dims: ClusterGridDims, maxLightsPerCluster: number): void {
    const numClusters = Math.max(1, dims.x * dims.y * dims.z);
    let safeMaxLights = Math.max(1, maxLightsPerCluster);

    // Guard against driver limits (e.g. on mobile/integrated GPUs): a buffer this size must fit
    // under BOTH `maxStorageBufferBindingSize` (the storage-binding-specific cap) AND the
    // separate, general-purpose `maxBufferSize` -- `initialize()` requests both as high as the
    // adapter allows, but a large enough canvas can still exceed even a generous `maxBufferSize`.
    const maxStorageSize = this._device?.limits.maxStorageBufferBindingSize ?? 134217728;
    const maxBufferSize = this._device?.limits.maxBufferSize ?? 268435456;
    const maxAllowedSize = Math.min(maxStorageSize, maxBufferSize);
    let gridByteLength = numClusters * 8; // vec2u
    let indexByteLength = numClusters * safeMaxLights * 4; // u32

    if (indexByteLength > maxAllowedSize && numClusters > 0) {
      safeMaxLights = Math.max(1, Math.floor(maxAllowedSize / (numClusters * 4)));
      indexByteLength = numClusters * safeMaxLights * 4;
      console.warn(
        `[WebGPURenderer] Clustered lights buffer exceeded this device's buffer size limits. Clamped maxLightsPerCluster to ${safeMaxLights}.`,
      );
    }

    if (gridByteLength > maxAllowedSize) {
      gridByteLength = maxAllowedSize;
      console.warn(
        `[WebGPURenderer] Clustered grid buffer exceeded this device's buffer size limits. Clamping buffer size.`,
      );
    }

    // Commands recorded earlier this frame may still reference the replaced buffers, so they are
    // destroyed after the frame's `queue.submit()` (see `drainPendingDestroy()`). Bind groups that
    // copied the old buffers (the shadow passes' caster groups) rebuild on `globalResourcesVersion`.
    for (const old of [
      this._pointClusterGridBuffer,
      this._pointClusterIndexBuffer,
      this._spotClusterGridBuffer,
      this._spotClusterIndexBuffer,
    ]) {
      if (old) this._fallback.deferDestroyBuffer(old);
    }

    this._pointClusterGridBuffer = this._device!.createBuffer({
      size: gridByteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this._pointClusterIndexBuffer = this._device!.createBuffer({
      size: indexByteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this._spotClusterGridBuffer = this._device!.createBuffer({
      size: gridByteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this._spotClusterIndexBuffer = this._device!.createBuffer({
      size: indexByteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    this._clusterDims = dims;
    this._clusterMaxLightsPerCluster = safeMaxLights;
    this._globalResourcesVersion++;

    if (this._globalBGL) {
      this._globalBindGroup = this._createGlobalBindGroup();
      if (this._clusterCullOutputBGL) {
        this._clusterCullOutputBindGroup = this._createClusterCullOutputBindGroup();
      }
      // Resetting the IBL-change detection forces `GlobalUniformWriter.update()` to rebuild the
      // bind group again on the next frame with the scene's real IBL textures (this method has no
      // `Scene` to pull them from itself).
      this._globalUniformWriter.resetSceneTextures();
    }
  }

  private _releaseObjectResources(obj: Object3D): void {
    this._geometryCache.releaseGeometryFor(obj);
    this._pipelineCache.releasePipelineFor(obj);
    this._textures.releaseObjectTextures(obj);
    this._morphSystem?.releaseObject(obj);
    if (obj instanceof InstancedMesh) {
      const instBuf = this._gpuInstanceBuffers.get(obj);
      if (instBuf) {
        this._fallback.deferDestroyBuffer(instBuf);
        this._gpuInstanceBuffers.delete(obj);
      }
      const dataBuf = this._gpuInstanceDataBuffers.get(obj);
      if (dataBuf) {
        this._fallback.deferDestroyBuffer(dataBuf);
        this._gpuInstanceDataBuffers.delete(obj);
      }
      this._instanceMatricesUploaded.delete(obj);
      this._instanceDataUploaded.delete(obj);
    }
  }

  private _ensureBoneBufferCapacity(scene: Scene): void {
    const skinned = scene.skinnedMeshes;
    let needed = 0;
    for (let i = 0; i < skinned.length; i++) {
      const skel = skinned[i]!.skeleton;
      if (skel) needed += Math.min(skel.bones.length, MAX_SKINNED_BONES);
    }
    if (needed <= this._boneMatricesCapacity) return;

    let nextCap = this._boneMatricesCapacity;
    while (nextCap < needed) nextCap *= 2;
    this._fallback.deferDestroyBuffer(this._boneMatricesBuffer);
    this._boneMatricesBuffer = this._device!.createBuffer({
      size: nextCap * 64,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this._boneMatricesCapacity = nextCap;
    if (this._boneMatricesStaging.length < nextCap * 16) {
      this._boneMatricesStaging = new Float32Array(nextCap * 16);
    }
    this._globalBindGroup = this._createGlobalBindGroup(scene);
    this._globalResourcesVersion++;
  }

  /**
   * Tracks that `obj` currently depends on the textures in `textures` (typically
   * `material.getRenderManifest().textures`). Called once per object per frame from
   * the render loop. `textures` is diffed key-by-key against `obj`'s last-known
   * snapshot rather than by container reference, since a material's manifest object
   * is created once and mutated in place on every `getRenderManifest()` call.
   */
  public render(
    scene: Scene,
    vp: Float32Array,
    camPos: Vector3D = Vector3D.ZERO,
    vMat?: Float32Array,
    near: number = 0.1,
    far: number = 1000,
    projMatrix?: Float32Array,
    unjitteredVp?: Float32Array,
  ): void {
    if (!this._device || this._isDeviceLost) return;

    for (const obj of scene.consumeRemovedObjects()) {
      this._releaseObjectResources(obj);
    }

    this._frameCount++;
    if (this._frameCount % MATERIAL_BIND_GROUP_IDLE_FRAMES === 0) this._sweepMaterialBindGroups();

    // Opt-in GPU pass timing (K5): no-op while disabled.
    this._gpuTimer.beginFrame();

    this._objectRing.beginFrame();
    this._instanceRing.beginFrame();
    this._gpuBoneMatricesOffset = 0;
    this._boneSlotMap.clear();

    // Single computation of the frame's visible-object list (was 5 redundant scene re-trees via
    // the passes): frozen for this frame, consumed by every pass through `frameRenderList`.
    const isOffscreen = this._activeRenderTarget !== null;
    const renderList = scene.getVisibleObjectsSorted(vp, camPos, isOffscreen, isOffscreen);
    this._frameRenderList = renderList;
    this._registerRenderListProviders(renderList);
    this.memoizeLightsFor(undefined);
    const lights = this.extractLights(scene);
    // The cascaded/spot shadow passes below re-request the same lights: serve them from the memo.
    this.memoizeLightsFor(scene);
    this._globalUniformWriter.update(vp, camPos, lights, scene, near, far, projMatrix);
    this._ensureBoneBufferCapacity(scene);
    const ce = this._device.createCommandEncoder();

    let hasShadows = false;
    if (!this._activeRenderTarget) {
      hasShadows = lights.dLight?.castShadow === true;
      if (!hasShadows) {
        for (let i = 0; i < lights.sLights.length; i++) {
          if (lights.sLights[i]!.castShadow) {
            hasShadows = true;
            break;
          }
        }
      }
      if (!hasShadows) {
        for (let i = 0; i < lights.pLights.length; i++) {
          if (lights.pLights[i]!.castShadow) {
            hasShadows = true;
            break;
          }
        }
      }
    }
    this._morphSystem?.prepareFrame(ce, renderList, scene, hasShadows);

    // ADR 0059 P1-2: resolve the probe readback of the PREVIOUS frame, then record the per-field
    // main-view culls (mode A) before any pass records a draw that consumes their segments.
    // No-op while no field is registered / offscreen.
    this._pollFieldProbeReadbacks();
    this._recordInstanceFieldFrame(ce, vp, camPos, projMatrix);
    this._updateOceanFftIfVisible(ce, renderList);

    if (
      this.postProcessing.enabled &&
      !this._hdrTexture &&
      this._context.canvas.width > 0 &&
      this._context.canvas.height > 0
    ) {
      // Guarded the same way as setSize() -- if this fires before the canvas has its real size
      // (e.g. the first frame, before the ResizeObserver's initial callback lands), creating a
      // degenerate 0/1px _hdrTexture here would make BloomPassGPU build an invalid mip chain on
      // it. Skipping keeps postProcessing off for that one frame; the next frame retries once
      // the canvas has a real size.
      this._hdrTexture = this._device.createTexture({
        size: [this._context.canvas.width, this._context.canvas.height],
        format: "rgba16float",
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      });
      this._hdrTextureView = this._hdrTexture.createView();
    } else if (!this.postProcessing.enabled && this._hdrTexture) {
      this._fallback.deferDestroyTexture(this._hdrTexture);
      this._hdrTexture = undefined;
      this._hdrTextureView = undefined;
    }

    if (!this._activeRenderTarget && renderList.decals.length > 0) {
      this.requestNormalBuffer();
    }
    this._syncNormalTexture();

    let renderTargetView: GPUTextureView;

    if (this._activeRenderTarget) {
      renderTargetView = this._targetCache.getActiveTargetView(
        this._activeRenderTarget,
        this._format,
        this._activeCubeFace,
      );
    } else {
      renderTargetView =
        this.postProcessing.enabled && this._hdrTextureView
          ? this._hdrTextureView
          : this._context.getCurrentTexture().createView();
    }

    for (const pass of this._passes) {
      const isPostProcessPass = pass instanceof PostProcessPass;

      if (isPostProcessPass && isOffscreen) {
        continue;
      }

      // The entire chained pre-uber effect orchestration lives in the `PostFxChain` manager
      // (TAA -> motion trail -> bloom -> HBAO -> light shafts -> volumetric fog; one create/
      // execute/destroy path per `PostEffectPass`, see ADR 0037) -- it owns the reused
      // `PostEffectPassContext`, the per-effect registry and this frame's result views, so the
      // renderer keeps no per-effect `_xxxPassGPU` fields or inline dispatch list.
      if (isPostProcessPass) {
        this._postFxChain.runPostEffects(
          ce,
          scene,
          vp,
          vMat,
          camPos,
          near,
          far,
          projMatrix,
          lights,
          unjitteredVp ?? vp,
        );
      }

      // Re-widen to the RenderPass interface: TS's control-flow analysis narrows `pass` towards
      // `PostProcessPass` from the `isPostProcessPass` checks above, which would otherwise
      // resolve this call against PostProcessPass's own (shorter, vMat-less) execute() overload
      // instead of the interface's.
      const nextPass: RenderPass = pass;
      nextPass.execute(this, scene, ce, renderTargetView, vp, camPos, vMat);
      if (nextPass.name === "HzbOcclusionPassGPU" || nextPass.name === "FieldHzbBuildPassGPU") {
        this._recordInstanceFieldPhase2(ce, renderTargetView);
      }
    }

    // Record this frame's timestamp resolve (if timing is enabled and segments were recorded)
    // as the last command of the encoder, so `resolveQuerySet` ordering is guaranteed.
    this._gpuTimer.endFrame(ce);

    // ADR 0059 P1-2: opt-in cull-probe staging (renders nothing; the render path never depends
    // on the readback completing).
    this._recordFieldProbeCopies(ce);

    // Single-flush staging: upload all per-draw object uniforms & instance matrices in 2 calls
    this._objectRing.flush();
    this._instanceRing.flush();
    this._flushBoneMatrices();

    this._device.queue.submit([ce.finish()]);
    if (
      this._activeRenderTarget instanceof RenderTarget &&
      this._activeRenderTarget.generateMipmaps
    ) {
      this._targetCache.generateMipmaps(this._activeRenderTarget);
    }
    this.memoizeLightsFor(undefined);

    this._objectRing.endFrame();
    this._instanceRing.endFrame();
    this._fallback.drainPendingDestroy();
    if (this._occlusionCullingEnabled) this._kickoffHzbMapAsync();
    this._kickoffFieldProbeReadbacks();
    // Frame-frozen list no longer valid outside `render()` (see `_frameRenderList`).
    this._frameRenderList = undefined;
  }

  /**
   * Frees the GPU textures (color, depth, opaque snapshots) of an offscreen target the app no
   * longer renders to (e.g. a removed planar reflection). Without this call the textures live
   * until `destroy()`. Safe to call for targets never rendered; deferred past this frame's submit.
   */
  public releaseRenderTarget(target: RenderTarget | RenderTargetCube): void {
    this._targetCache.release(target, (tex) => this._fallback.deferDestroyTexture(tex));
    this._opaqueCapture.releaseTarget(target);
  }

  public captureOpaqueTexture(ce: GPUCommandEncoder, targetTex: GPUTexture): void {
    this._opaqueCapture.captureOpaqueTexture(ce, targetTex, this._activeRenderTarget);
  }

  private readonly _scratchClipToBox: Matrix4 = new Matrix4();
  private readonly _decalColumns: Float32Array[] = [
    new Float32Array(4),
    new Float32Array(4),
    new Float32Array(4),
    new Float32Array(4),
  ];
  private readonly _decalFlags: Float32Array = new Float32Array(4);

  /** Decals read the opaque depth beneath them, which only exists for the main camera target. */
  public get canDrawDecals(): boolean {
    return !this._activeRenderTarget;
  }

  /**
   * Copies the normal buffer into a sampleable texture (delegated to `OpaqueCapture`): it cannot
   * be read while it is still a render attachment of the pass that wrote it. No-op while the
   * buffer is off.
   */
  public captureOpaqueNormal(ce: GPUCommandEncoder): void {
    const src = this._normalTexture;
    if (!src) return; // normal buffer off
    this._opaqueCapture.captureOpaqueNormal(ce, src);
  }

  public captureOpaqueDepth(ce: GPUCommandEncoder): void {
    this._opaqueCapture.captureOpaqueDepth(ce, this.activeDepthTexture, this._activeRenderTarget);
  }

  /**
   * The shared structs chunk for the compute shaders that include it directly (cluster culling, HZB
   * visibility test). Render pipelines get their per-pipeline constants from `GPUPipelineCache`;
   * the chunk's sampling helpers reference `USE_DECAL_GRADIENTS`, so compute modules declare it too.
   */
  private _computeStructsChunk(): string {
    // assemble(): the chunk nests [WGSL_TONE_OPERATORS]; raw getChunk would leave the token in.
    // Strip any #ifdef blocks (e.g. Out.uv1 under USE_UV1) so compute shaders compiling outside
    // GPUPipelineCache never receive raw preprocessor directives.
    const raw = this.context.shaderRegistry.assemble(`[${ShaderChunkId.WGSL_STRUCTS}]`, "wgsl");
    const group0Only = raw.split("@group(1)")[0] ?? raw;
    return "const USE_DECAL_GRADIENTS: bool = false;\n" + preprocessConditionals(group0Only, []);
  }

  /** Public access to the shared compute-structs chunk (global bindings + structs), for
   * renderer-owned extra compute passes such as the volumetric-fog injection. */
  public get computeStructsChunk(): string {
    return this._computeStructsChunk();
  }

  private _syncNormalTexture(): void {
    const width = this._context.canvas.width;
    const height = this._context.canvas.height;
    const wanted = this._quality.normalBuffer === true && width > 0 && height > 0;

    if (!wanted) {
      if (this._normalTexture) this._fallback.deferDestroyTexture(this._normalTexture);
      this._normalTexture = undefined;
      this._normalTextureView = undefined;
      return;
    }
    if (
      this._normalTexture &&
      this._normalTexture.width === width &&
      this._normalTexture.height === height
    ) {
      return;
    }

    if (this._normalTexture) this._fallback.deferDestroyTexture(this._normalTexture);
    this._normalTexture = this._device!.createTexture({
      size: [width, height],
      format: NORMAL_TARGET_FORMAT,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    this._normalTextureView = this._normalTexture.createView();
  }

  public _renderBatch(
    rp: GPURenderPassEncoder,
    batch: RenderBatch,
    vMat?: Float32Array,
    normalMode: NormalTargetMode = NormalTargetMode.DEFAULT,
  ): void {
    const objects = batch.objects;
    if (objects.length === 0) return;

    rp.setBindGroup(0, this._globalBindGroup);

    const split = this._batchSplit;
    splitByInstancing(objects, this._scratchStandardObjects, this._scratchInstancedObjects, split);
    const instancedObjects = split.instanced;
    const standardObjects = split.standard;

    const mat = objects[0]?.material;
    if (!mat) return;
    const manifest = mat.getRenderManifest();
    const resolvedFlags = resolveManifestFlags(
      manifest.flags,
      this._quality.disableTextures,
      this._quality.cheapIridescence,
    );
    if (resolvedFlags) manifest.flags = resolvedFlags;

    let topologyStr: GPUPrimitiveTopology = Topology.DEFAULT;
    if (batch.topology === Topology.POINT_LIST) topologyStr = Topology.POINT_LIST;
    else if (batch.topology === Topology.LINE_LIST) topologyStr = Topology.LINE_LIST;
    else if (batch.topology === Topology.LINE_STRIP) topologyStr = Topology.LINE_STRIP;

    // Slot 0 = main camera, always offset 0 -- see VIEW_SLOT_MAIN_CAMERA.
    const viewOffset = VIEW_SLOT_MAIN_CAMERA * this._viewUniformStride;

    if (standardObjects.length > 0) {
      this._renderSubgroup(
        rp,
        standardObjects,
        false,
        batch.matUuid,
        manifest,
        viewOffset,
        vMat,
        topologyStr,
        batch.wireframeMode,
        normalMode,
      );
    }

    if (instancedObjects.length > 0) {
      this._renderSubgroup(
        rp,
        instancedObjects,
        true,
        batch.matUuid,
        manifest,
        viewOffset,
        vMat,
        topologyStr,
        batch.wireframeMode,
        normalMode,
      );
    }
  }

  public _renderSubgroup(
    rp: GPURenderPassEncoder,
    objects: Object3D[],
    isInstanced: boolean,
    matUuid: string,
    manifest: RenderManifest,
    viewOffset: number,
    vMat?: Float32Array,
    topology: GPUPrimitiveTopology = Topology.DEFAULT,
    wireframeMode?: WireframeMode,
    normalMode: NormalTargetMode = NormalTargetMode.DEFAULT,
    /**
     * Optional override for the render-pass color target the pipeline is built for. Defaults to
     * `currentColorTargetFormat` (the main frame or active RenderTarget). The EVSM moment pass
     * (ADR 0043) renders into an `rgba32float` 2d-array and passes `"rgba32float"` here --
     * pipeline caching already keys on this format, so overriding a non-main target simply
     * builds the variant the moment pass actually needs instead of mismatching attachment state.
     */
    targetOverride?: GPUTextureFormat | "depth-only",
  ): void {
    // Per-instance RGBA color (e.g. particle tint) is a mesh opt-in; the generic `instanceData`
    // semantics (texture-array index) stay untouched for other meshes. WebGPU-only compute FFT
    // wavefield (`ShaderFlag.OCEAN_FFT`) is injected similarly on a scratch manifest copy so the
    // shared material manifest stays portable across GL2/GL1 backends.
    const injectInstanceColor =
      isInstanced &&
      objects[0] instanceof InstancedMesh &&
      objects[0].useInstanceDataAsColor &&
      !manifest.flags?.includes(ShaderFlag.INSTANCE_COLOR);
    const injectOceanFft =
      manifest.shaderId === MaterialType.OCEAN &&
      this._oceanFftSystem?.isReady === true &&
      ((manifest.properties["u_matParam5"] as number[] | undefined)?.[1] ?? 0) > 0.5 &&
      !manifest.flags?.includes(ShaderFlag.OCEAN_FFT);
    let effManifest = manifest;
    if (injectInstanceColor || injectOceanFft) {
      const flags = this._scratchInstanceColorFlags;
      let flagLen = 0;
      if (manifest.flags) {
        for (let i = 0; i < manifest.flags.length; i++) flags[flagLen++] = manifest.flags[i]!;
      }
      if (injectInstanceColor) flags[flagLen++] = ShaderFlag.INSTANCE_COLOR;
      if (injectOceanFft) flags[flagLen++] = ShaderFlag.OCEAN_FFT;
      flags.length = flagLen;
      effManifest = this._scratchEffManifest;
      effManifest.shaderId = manifest.shaderId;
      effManifest.properties = manifest.properties;
      effManifest.textures = manifest.textures;
      effManifest.flags = flags;
      if (manifest.state) effManifest.state = manifest.state;
      else effManifest.state = undefined;
    }

    const targetFormat = targetOverride ?? this.currentColorTargetFormat;
    const cache = this._pipelineCache.getPipeline(
      effManifest,
      topology,
      isInstanced,
      targetFormat,
      normalMode,
    );
    const pipelineKey = cache.key;
    rp.setPipeline(cache.pipeline);

    const matBindGroup = this._getMaterialBindGroup(
      matUuid,
      manifest,
      cache.bgLayouts[1]!,
      cache.materialTextureNames,
      cache.hasUvTransforms,
    );
    rp.setBindGroup(1, matBindGroup);
    this._dynamicOffset1[0] = viewOffset;
    rp.setBindGroup(3, this._viewBindGroup, this._dynamicOffset1);

    const usesVertexColor = effManifest.flags?.includes(VERTEX_COLOR_FLAG) === true;
    const usesUv1 = effManifest.flags?.includes(ShaderFlag.UV1) === true;
    // Line-quad shadow draw (ADR 0045): the caster's edge ribbon replaces its own buffers.
    const lineQuads = effManifest.state?.lineQuads === true;

    // Automatic instancing (ADR 0046): runs of same-geometry objects of this material become one
    // instanced draw each (after the per-object loop below); only the rest is drawn per object.
    // Vertex colors are excluded because the instanced pipeline has no slot left for them.
    let drawList: readonly Object3D[] = objects;
    let hasRuns = false;
    if (
      this._quality.autoInstancing !== false &&
      !isInstanced &&
      !lineQuads &&
      !usesVertexColor &&
      objects.length >= AUTO_INSTANCING_MIN_RUN &&
      effManifest.state?.isSprite !== true &&
      effManifest.state?.isDecal !== true
    ) {
      // ADR 0046 A2: consecutive same-geometry objects form the longest runs on which
      // `partitionInstanceRuns` merges (and feed the K6 vertex-buffer state dedup below) --
      // reorder the subgroup stably by geometry first.
      this._geometryOrdinalSeed = groupByGeometryForInstancing(
        objects,
        this._geometryOrdinals,
        this._geometryOrdinalSeed,
      );
      partitionInstanceRuns(
        objects,
        this._scratchRunObjects,
        this._scratchRuns,
        this._scratchRunRest,
      );
      hasRuns = this._scratchRuns.length > 0;
      if (hasRuns) drawList = this._scratchRunRest;
    }

    // K6 state dedup: consecutive objects sharing one geometry (the common instanced-by-hand /
    // repeated-prop case) keep the vertex/index buffers already bound. Skipped for instanced
    // subgroups, whose `ensureDummyBufferSize(instanceCount)` may swap a dummy buffer that an
    // earlier object's slot still holds. Render bundles are deliberately not used: every draw's
    // dynamic offset into the per-frame object ring and the per-frame material/global bind
    // groups change each frame, so a recorded bundle would be invalid by the next one.
    let lastGeo: object | undefined;
    const texVersion = this._textures.textureSetVersion(manifest.textures);
    for (const obj of drawList) {
      if (!obj.geometry) continue;
      if (isInstanced) {
        const instMesh = obj as InstancedMesh;
        if (instMesh.instanceCount < 0) {
          throw new Error(`[WebGPURenderer] Invalid instanceCount: ${instMesh.instanceCount}`);
        }
        if (instMesh.instanceCount === 0) continue;
      }

      this._pipelineCache.acquirePipeline(obj, pipelineKey);
      this._textures.acquireTextures(obj, manifest.textures, texVersion);

      const objOffset = this._getObjectSlotOffset(obj, manifest, matUuid, vMat);
      this._dynamicOffset1[0] = objOffset;
      rp.setBindGroup(2, this._objectRing.bindGroup, this._dynamicOffset1);

      const gCache = this._geometryCache.getGeoCache(obj, obj.geometry!);
      let ribbon: WebGPULineRibbon | undefined;
      if (lineQuads) {
        ribbon = this._geometryCache.getLineRibbon(
          obj.geometry,
          gCache,
          wireframeMode ?? WireframeMode.DEFAULT,
        );
        if (!ribbon) continue;
        this._fallback.ensureDummyBufferSize(ribbon.vertexCount);
        rp.setVertexBuffer(0, ribbon.positions);
        rp.setVertexBuffer(1, ribbon.others);
        rp.setVertexBuffer(2, ribbon.sides);
        rp.setVertexBuffer(3, this._fallback.dummyTangentBuffer);
        rp.setVertexBuffer(4, this._fallback.dummyJointsBuffer);
        rp.setVertexBuffer(5, this._fallback.dummyWeightsBuffer);
        lastGeo = undefined;
      } else {
        const morphed = !isInstanced ? this._morphSystem?.getMorphedBuffers(obj) : undefined;
        if (morphed) {
          this._fallback.ensureDummyBufferSize(gCache.vertexCount);
          rp.setVertexBuffer(0, morphed.vb);
          rp.setVertexBuffer(1, morphed.nb || gCache.nb || this._fallback.dummyNormalBuffer);
          rp.setVertexBuffer(
            2,
            usesUv1
              ? this._geometryCache.getInterleavedUv01Buffer(obj.geometry, gCache)
              : gCache.uvb || this._fallback.dummyUvBuffer,
          );
          rp.setVertexBuffer(3, morphed.tb || gCache.tb || this._fallback.dummyTangentBuffer);
          rp.setVertexBuffer(4, gCache.jb || this._fallback.dummyJointsBuffer);
          rp.setVertexBuffer(5, gCache.wb || this._fallback.dummyWeightsBuffer);
          if (usesVertexColor) rp.setVertexBuffer(6, gCache.cb || this._fallback.dummyColorBuffer);
          lastGeo = undefined;
        } else if (isInstanced || gCache !== lastGeo) {
          this._fallback.ensureDummyBufferSize(gCache.vertexCount);
          rp.setVertexBuffer(0, gCache.vb);
          rp.setVertexBuffer(1, gCache.nb || this._fallback.dummyNormalBuffer);
          rp.setVertexBuffer(
            2,
            usesUv1
              ? this._geometryCache.getInterleavedUv01Buffer(obj.geometry, gCache)
              : gCache.uvb || this._fallback.dummyUvBuffer,
          );
          rp.setVertexBuffer(3, gCache.tb || this._fallback.dummyTangentBuffer);
          rp.setVertexBuffer(4, gCache.jb || this._fallback.dummyJointsBuffer);
          rp.setVertexBuffer(5, gCache.wb || this._fallback.dummyWeightsBuffer);
          if (usesVertexColor) rp.setVertexBuffer(6, gCache.cb || this._fallback.dummyColorBuffer);
          lastGeo = isInstanced ? undefined : gCache;
        }
      }

      if (isInstanced) {
        const instMesh = obj as InstancedMesh;
        if (instMesh.instanceMatrices.byteLength < instMesh.instanceCount * 64) {
          throw new Error(
            `[WebGPURenderer] InstancedMesh matrix buffer too small: required at least ${instMesh.instanceCount * 64} bytes for ${instMesh.instanceCount} instances, but buffer is ${instMesh.instanceMatrices.byteLength} bytes.`,
          );
        }

        let instanceBuf = this._gpuInstanceBuffers.get(instMesh);
        const matrixByteLength = instMesh.instanceMatrices.byteLength;

        if (!instanceBuf || instanceBuf.size < matrixByteLength) {
          // Shadow and depth passes recorded earlier this frame may still use the old buffer.
          if (instanceBuf) this._fallback.deferDestroyBuffer(instanceBuf);
          instanceBuf = this._device!.createBuffer({
            size: matrixByteLength,
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
          });
          this._gpuInstanceBuffers.set(instMesh, instanceBuf);
          instMesh.instanceMatrixNeedsUpdate = true;
          this._instanceMatricesUploaded.delete(instMesh);
        }

        // Upload only the live instances (instanceCount * 16 floats), not the whole capacity.
        // `instanceCount` is a plain field, so growing it within capacity without touching a
        // matrix must still upload the newly exposed tail: tracked as an uploaded high-water mark.
        const uploaded = this._instanceMatricesUploaded.get(instMesh) ?? 0;
        if (instMesh.instanceMatrixNeedsUpdate || instMesh.instanceCount > uploaded) {
          this._device!.queue.writeBuffer(
            instanceBuf,
            0,
            instMesh.instanceMatrices,
            0,
            instMesh.instanceCount * 16,
          );
          this._instanceMatricesUploaded.set(
            instMesh,
            instMesh.instanceMatrixNeedsUpdate
              ? instMesh.instanceCount
              : Math.max(uploaded, instMesh.instanceCount),
          );
          instMesh.instanceMatrixNeedsUpdate = false;
        }

        rp.setVertexBuffer(6, instanceBuf);

        // Instance Data
        if (instMesh.instanceData) {
          if (instMesh.instanceData.byteLength < instMesh.instanceCount * 16) {
            throw new Error(
              `[WebGPURenderer] InstancedMesh instanceData buffer too small: required at least ${instMesh.instanceCount * 16} bytes for ${instMesh.instanceCount} instances, but buffer is ${instMesh.instanceData.byteLength} bytes.`,
            );
          }
          let instanceDataBuf = this._gpuInstanceDataBuffers.get(instMesh);
          const dataByteLength = instMesh.instanceData.byteLength;

          if (!instanceDataBuf || instanceDataBuf.size < dataByteLength) {
            if (instanceDataBuf) this._fallback.deferDestroyBuffer(instanceDataBuf);
            instanceDataBuf = this._device!.createBuffer({
              size: dataByteLength,
              usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
            });
            this._gpuInstanceDataBuffers.set(instMesh, instanceDataBuf);
            instMesh.instanceDataNeedsUpdate = true;
            this._instanceDataUploaded.delete(instMesh);
          }

          const dataUploaded = this._instanceDataUploaded.get(instMesh) ?? 0;
          if (instMesh.instanceDataNeedsUpdate || instMesh.instanceCount > dataUploaded) {
            const stride = instMesh.instanceDataSize || 4;
            this._device!.queue.writeBuffer(
              instanceDataBuf,
              0,
              instMesh.instanceData,
              0,
              instMesh.instanceCount * stride,
            );
            this._instanceDataUploaded.set(
              instMesh,
              instMesh.instanceDataNeedsUpdate
                ? instMesh.instanceCount
                : Math.max(dataUploaded, instMesh.instanceCount),
            );
            instMesh.instanceDataNeedsUpdate = false;
          }
          rp.setVertexBuffer(7, instanceDataBuf);
        } else {
          this._fallback.ensureDummyBufferSize(instMesh.instanceCount);
          rp.setVertexBuffer(7, this._fallback.dummyUvBuffer);
        }

        if (ribbon) {
          rp.draw(ribbon.vertexCount, instMesh.instanceCount);
        } else {
          this._drawGeometry(rp, gCache, topology, wireframeMode, instMesh.instanceCount);
        }
      } else if (ribbon) {
        rp.draw(ribbon.vertexCount);
      } else {
        this._drawGeometry(rp, gCache, topology, wireframeMode, 1);
      }
    }

    if (hasRuns) {
      this._renderInstanceRuns(
        rp,
        matUuid,
        manifest,
        effManifest,
        viewOffset,
        topology,
        wireframeMode,
        normalMode,
        targetFormat,
      );
    }
  }

  /**
   * Indexed or plain draw of `gCache`, `instanceCount` times. Line lists draw the structural edge
   * buffer in `STRUCTURAL` mode, otherwise the triangle indices as line pairs.
   */
  private _drawGeometry(
    rp: GPURenderPassEncoder,
    gCache: WebGPUGeoCacheEntry,
    topology: GPUPrimitiveTopology,
    wireframeMode: WireframeMode | undefined,
    instanceCount: number,
  ): void {
    if (
      topology === Topology.LINE_LIST &&
      wireframeMode === WireframeMode.STRUCTURAL &&
      gCache.wib
    ) {
      rp.setIndexBuffer(gCache.wib, gCache.format!);
      rp.drawIndexed(gCache.wireframeIndexCount, instanceCount);
    } else if (gCache.ib) {
      rp.setIndexBuffer(gCache.ib, gCache.format!);
      rp.drawIndexed(gCache.indexCount, instanceCount);
    } else {
      rp.draw(gCache.vertexCount, instanceCount);
    }
  }

  /**
   * Automatic instancing (ADR 0046): draws every run found by `partitionInstanceRuns()` (left in
   * `_scratchRuns` / `_scratchRunObjects`) as one instanced draw, through the same instanced
   * pipeline `InstancedMesh` uses. The object slot carries an identity model matrix (shared by
   * all runs of this material this frame); each object's world matrix is its instance matrix.
   */
  private _renderInstanceRuns(
    rp: GPURenderPassEncoder,
    matUuid: string,
    manifest: RenderManifest,
    effManifest: RenderManifest,
    viewOffset: number,
    topology: GPUPrimitiveTopology,
    wireframeMode: WireframeMode | undefined,
    normalMode: NormalTargetMode,
    targetFormat: GPUTextureFormat | "depth-only",
  ): void {
    const cache = this._pipelineCache.getPipeline(
      effManifest,
      topology,
      true,
      targetFormat,
      normalMode,
    );
    rp.setPipeline(cache.pipeline);
    rp.setBindGroup(
      1,
      this._getMaterialBindGroup(
        matUuid,
        manifest,
        cache.bgLayouts[1]!,
        cache.materialTextureNames,
        cache.hasUvTransforms,
      ),
    );
    this._dynamicOffset1[0] = viewOffset;
    rp.setBindGroup(3, this._viewBindGroup, this._dynamicOffset1);

    const runObjects = this._scratchRunObjects;
    const runs = this._scratchRuns;
    const usesUv1 = effManifest.flags?.includes(ShaderFlag.UV1) === true;

    // Keyed by the manifest, not an object: the slot never collides with a per-object slot.
    const slot = this._objectRing.acquireObjectSlot(manifest, matUuid);
    if (
      !this._objectRing.lastAcquireCached &&
      this._packObjectUniforms(runObjects[runs[0]!]!, manifest, undefined, true)
    ) {
      this._objectRing.write(slot, this._scratchObjBufferData);
    }
    this._dynamicOffset1[0] = slot;
    rp.setBindGroup(2, this._objectRing.bindGroup, this._dynamicOffset1);

    const texVersion = this._textures.textureSetVersion(manifest.textures);
    for (let r = 0; r < runs.length; r += 2) {
      const start = runs[r]!;
      const end = runs[r + 1]!;
      const count = end - start;

      // One buffer lookup per run (all members share the geometry); every member still holds its
      // own geometry/pipeline/texture reference, each an O(1) check once it is resident.
      const geo = runObjects[start]!.geometry!;
      const gCache = this._geometryCache.getGeoCache(runObjects[start]!, geo);
      for (let j = start; j < end; j++) {
        const obj = runObjects[j]!;
        this._pipelineCache.acquirePipeline(obj, cache.key);
        this._textures.acquireTextures(obj, manifest.textures, texVersion);
        this._geometryCache.holdGeometry(obj, geo, gCache);
      }

      this._fallback.ensureDummyBufferSize(Math.max(gCache.vertexCount, count));
      rp.setVertexBuffer(0, gCache.vb);
      rp.setVertexBuffer(1, gCache.nb || this._fallback.dummyNormalBuffer);
      rp.setVertexBuffer(
        2,
        usesUv1
          ? this._geometryCache.getInterleavedUv01Buffer(geo, gCache)
          : gCache.uvb || this._fallback.dummyUvBuffer,
      );
      rp.setVertexBuffer(3, gCache.tb || this._fallback.dummyTangentBuffer);
      rp.setVertexBuffer(4, gCache.jb || this._fallback.dummyJointsBuffer);
      rp.setVertexBuffer(5, gCache.wb || this._fallback.dummyWeightsBuffer);

      const offset = this._instanceRing.writeRun(runObjects, start, end);
      rp.setVertexBuffer(6, this._instanceRing.buffer, offset, count * 64);
      rp.setVertexBuffer(7, this._fallback.dummyUvBuffer);

      this._drawGeometry(rp, gCache, topology, wireframeMode, count);
    }
  }

  /** Returns the byte offset into the object ring buffer holding `obj`'s `ObjectUniforms` for
   * this draw. Packs + uploads at most once per (object, material) per frame -- e.g. the same
   * shadow caster drawn across 4 CSM cascades (all sharing one `DepthMaterial` `matUuid`) reuses
   * the same slot instead of repacking. Sprites are excluded: their model matrix is billboarded
   * towards `vMat` (camera vs. light view differ per pass), so they always get a fresh slot. */
  protected _getObjectSlotOffset(
    obj: Object3D,
    m: RenderManifest,
    matUuid: string,
    vMat?: Float32Array,
  ): number {
    const isSprite = m.state?.isSprite === true;
    const offset = this._objectRing.acquireObjectSlot(isSprite ? undefined : obj, matUuid);
    if (
      !this._objectRing.lastAcquireCached &&
      this._packObjectUniforms(obj, m, vMat, false, matUuid)
    ) {
      this._objectRing.write(offset, this._scratchObjBufferData);
    }
    return offset;
  }

  /** Packs `obj`'s `ObjectUniforms` into `_scratchObjBufferData`. Returns false (leaving the
   * scratch buffer untouched) if `m.shaderId` isn't registered -- caller then skips the upload,
   * matching the previous per-object-buffer behavior of leaving the slot's prior contents alone.
   * `identityModel` packs an identity model matrix (an auto-instancing run: the instance matrices
   * carry the world transforms). */
  protected _packObjectUniforms(
    o: Object3D,
    m: RenderManifest,
    vMat?: Float32Array,
    identityModel: boolean = false,
    matKey: string = m.shaderId,
  ): boolean {
    const shaderDef = this.context.shaderRegistry.get(m.shaderId);
    if (!shaderDef) return false;

    this._scratchModelMatrix.set(identityModel ? IDENTITY_MATRIX : o.worldMatrix.data);
    const state = m.state;
    const canUseStaticCache =
      o.isStatic &&
      !o.matrixWorldNeedsUpdate &&
      !identityModel &&
      !state?.isSprite &&
      !state?.isDecal &&
      !isSkinnedMesh(o);

    if (canUseStaticCache) {
      const objMap = this._staticUniforms.get(o);
      const cached = objMap?.get(matKey);
      if (cached) {
        this._scratchObjBufferData.set(cached);
        return true;
      }
    } else if (o.matrixWorldNeedsUpdate) {
      this._staticUniforms.delete(o);
    }

    if (state?.isSprite && vMat) {
      const sx = Math.sqrt(
        this._scratchModelMatrix[0]! ** 2 +
          this._scratchModelMatrix[1]! ** 2 +
          this._scratchModelMatrix[2]! ** 2,
      );
      const sy = Math.sqrt(
        this._scratchModelMatrix[4]! ** 2 +
          this._scratchModelMatrix[5]! ** 2 +
          this._scratchModelMatrix[6]! ** 2,
      );
      const sz = Math.sqrt(
        this._scratchModelMatrix[8]! ** 2 +
          this._scratchModelMatrix[9]! ** 2 +
          this._scratchModelMatrix[10]! ** 2,
      );
      this._scratchModelMatrix[0] = vMat[0]! * sx;
      this._scratchModelMatrix[1] = vMat[4]! * sx;
      this._scratchModelMatrix[2] = vMat[8]! * sx;
      this._scratchModelMatrix[4] = vMat[1]! * sy;
      this._scratchModelMatrix[5] = vMat[5]! * sy;
      this._scratchModelMatrix[6] = vMat[9]! * sy;
      this._scratchModelMatrix[8] = vMat[2]! * sz;
      this._scratchModelMatrix[9] = vMat[6]! * sz;
      this._scratchModelMatrix[10] = vMat[10]! * sz;
    }

    const values = this._scratchUniformValues;
    // Clear old values to avoid leaking without modifying the hidden class shape
    for (const k in values) {
      values[k] = undefined;
    }

    // Copy properties
    for (const k in m.properties) {
      values[k] = m.properties[k];
    }

    values["u_model"] = this._scratchModelMatrix;
    if (values["u_color"] === undefined && o.material) {
      this._scratchColorArray[0] = o.material.color?.r ?? 1.0;
      this._scratchColorArray[1] = o.material.color?.g ?? 1.0;
      this._scratchColorArray[2] = o.material.color?.b ?? 1.0;
      this._scratchColorArray[3] = o.material.color?.a ?? 1.0;
      values["u_color"] = this._scratchColorArray;
    }

    if (state?.isDecal) this._packDecalUniforms(o, values);

    if (isSkinnedMesh(o) && o.skeleton) {
      values["u_isSkinned"] = 1.0;
      values["u_boneOffset"] = this._getBoneMatrixOffset(o);
      values["u_skinningMode"] = o.skeleton.skinningMode;
    } else {
      values["u_isSkinned"] = 0.0;
      values["u_boneOffset"] = 0.0;
      values["u_skinningMode"] = 0.0;
    }

    UniformPacker.packInto(shaderDef.layout, values, this._scratchObjBufferData);
    if (canUseStaticCache) {
      let objMap = this._staticUniforms.get(o);
      if (!objMap) {
        objMap = new Map();
        this._staticUniforms.set(o, objMap);
      }
      objMap.set(matKey, new Float32Array(this._scratchObjBufferData));
    }
    return true;
  }

  /** Decal-only per-object values: the clip-space -> box-space matrix (as four vec4 columns) in
   * matParam0..3 and the "normal buffer copy is bound" flag in matParam5.y. */
  private _packDecalUniforms(o: Object3D, values: Record<string, unknown>): void {
    const clipToBox = this._scratchClipToBox;
    if (computeClipToBox(o.worldMatrix, this._globalUniformWriter.frameInvViewProj, clipToBox)) {
      for (let c = 0; c < 4; c++) {
        const column = this._decalColumns[c]!;
        for (let r = 0; r < 4; r++) column[r] = clipToBox.data[c * 4 + r]!;
        values[`u_matParam${c}`] = column;
      }
    }
    this._decalFlags[1] = this._opaqueCapture.opaqueNormalView && this.activeNormalView ? 1 : 0;
    values["u_matParam5"] = this._decalFlags;
  }

  protected _getBoneMatrixOffset(skinnedMesh: SkinnedMesh): number {
    const skel = skinnedMesh.skeleton;
    const boneMatrices = skinnedMesh.boneMatrices;
    if (!skel || !boneMatrices || boneMatrices.length === 0) return 0;

    const cached = this._boneSlotMap.get(skinnedMesh);
    if (cached !== undefined) return cached;

    const numMatrices = Math.min(skel.bones.length, MAX_SKINNED_BONES);
    if (this._gpuBoneMatricesOffset + numMatrices > this._boneMatricesCapacity) {
      if (!this._warnedBoneOverflow) {
        console.warn(
          `[WebGPURenderer] Bone matrices buffer capacity exceeded (${this._gpuBoneMatricesOffset} + ${numMatrices} > ${this._boneMatricesCapacity}); clamping remaining bones to slot 0.`,
        );
        this._warnedBoneOverflow = true;
      }
      return 0;
    }
    const offset = this._gpuBoneMatricesOffset;

    const floatsToCopy = Math.min(boneMatrices.length, numMatrices * 16);
    this._boneMatricesStaging.set(boneMatrices.subarray(0, floatsToCopy), offset * 16);

    this._gpuBoneMatricesOffset += numMatrices;
    this._boneSlotMap.set(skinnedMesh, offset);
    return offset;
  }

  private _flushBoneMatrices(): void {
    if (this._gpuBoneMatricesOffset === 0) return;
    this._device!.queue.writeBuffer(
      this._boneMatricesBuffer,
      0,
      this._boneMatricesStaging.buffer,
      0,
      this._gpuBoneMatricesOffset * 64,
    );
  }

  private _updateOceanFftIfVisible(
    encoder: GPUCommandEncoder,
    renderList: ReturnType<Scene["getVisibleObjectsSorted"]>,
  ): void {
    const batches = renderList.opaqueBatches;
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i]!;
      if (batch.shaderId !== MaterialType.OCEAN || batch.objects.length === 0) continue;
      const mat = batch.objects[0]!.material;
      if (!mat) continue;
      const manifest = mat.getRenderManifest();
      const p5 = manifest.properties["u_matParam5"] as number[] | undefined;
      if (!p5 || (p5[1] ?? 0) <= 0.5) return;

      this._oceanFftSystem ??= new OceanFftSystem(this._device!);
      const p2 = manifest.properties["u_matParam2"] as number[] | undefined;
      const fftParams = this._oceanFftParams;
      fftParams.windDirX = p2?.[0] ?? 0.84;
      fftParams.windDirZ = p2?.[1] ?? 0.54;
      fftParams.waveScale = p2?.[2] ?? 1.0;
      fftParams.windSpeed = (manifest.properties["u_reflectivity"] as number | undefined) ?? 1.0;
      fftParams.patchSize = p5[2] ?? 180.0;
      fftParams.choppiness = p5[3] ?? 1.15;
      fftParams.time = (manifest.properties["u_time"] as number | undefined) ?? 0.0;
      this._oceanFftSystem.update(encoder, this._frameCount, fftParams);
      return;
    }
  }

  private _getOceanRepeatSampler(): GPUSampler {
    if (!this._oceanRepeatSampler) {
      this._oceanRepeatSampler = this._device!.createSampler({
        magFilter: "linear",
        minFilter: "linear",
        mipmapFilter: "linear",
        addressModeU: "repeat",
        addressModeV: "repeat",
      });
    }
    return this._oceanRepeatSampler;
  }

  /** Resolves the GPU resource for one of `getOptionalMaterialTextureBindings()`'s texture names. */
  private _resolveOptionalMaterialTexture(name: string, m: RenderManifest): GPUBindingResource {
    if ("u_opaqueMap" === name) {
      return m.textures["u_opaqueMap"]
        ? this._textures.getTextureView(m.textures["u_opaqueMap"] as Texture, this._quality)
        : this._opaqueCapture.opaqueTextureView || this._fallback.whiteTextureView;
    }
    if ("u_opaqueDepthMap" === name) {
      return m.textures["u_opaqueDepthMap"]
        ? this._textures.getTextureView(m.textures["u_opaqueDepthMap"] as Texture, this._quality)
        : this._opaqueCapture.opaqueDepthView || this._fallback.dummyDepthTextureView;
    }
    if ("u_normalBufferMap" === name) {
      return this._opaqueCapture.opaqueNormalView || this._fallback.whiteTextureView;
    }
    if ("u_oceanDispMap" === name) {
      return this._oceanFftSystem?.dispView || this._fallback.whiteTextureView;
    }
    if ("u_oceanNormFoamMap" === name) {
      return this._oceanFftSystem?.normFoamView || this._fallback.whiteTextureView;
    }
    return this._textures.getTextureView(m.textures[name] as Texture, this._quality);
  }

  private _getUvTransformBindingResource(matUuid: string, m: RenderManifest): GPUBufferBinding {
    let entry = this._uvTransformBuffers.get(matUuid);
    if (!entry) {
      const buf = this._device!.createBuffer({
        size: 38 * 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      entry = { buf, bindingRes: { buffer: buf }, lastUsedFrame: this._frameCount };
      this._uvTransformBuffers.set(matUuid, entry);
    } else {
      entry.lastUsedFrame = this._frameCount;
    }
    const data = m.properties["u_uvTransforms"] as Float32Array | undefined;
    if (data) {
      if (entry.lastUploadedFrame !== this._frameCount) {
        let changed = false;
        if (!entry.cachedData) {
          entry.cachedData = new Float32Array(data.length);
          changed = true;
        } else {
          for (let i = 0; i < data.length; i++) {
            if (entry.cachedData[i] !== data[i]) {
              changed = true;
              break;
            }
          }
        }
        if (changed) {
          entry.cachedData.set(data);
          this._device!.queue.writeBuffer(
            entry.buf,
            0,
            data.buffer,
            data.byteOffset,
            data.byteLength,
          );
        }
        entry.lastUploadedFrame = this._frameCount;
      }
    }
    return entry.bindingRes;
  }

  protected _getMaterialBindGroup(
    matUuid: string,
    m: RenderManifest,
    layout: GPUBindGroupLayout,
    materialTextureNames: readonly string[],
    hasUvTransforms: boolean = false,
  ): GPUBindGroup {
    const envOrSkybox = m.textures["u_skybox"] || m.textures["u_envMap"];
    const samplerTex = (m.textures["u_diffuseMap"] ?? m.textures["u_normalMap"]) as
      Texture | undefined;
    const sampler =
      !samplerTex && m.shaderId === MaterialType.OCEAN
        ? this._getOceanRepeatSampler()
        : this._textures.getSampler(samplerTex, this._quality);
    // Scratch arrays: a cache hit (the per-frame norm) allocates nothing; only a miss copies them.
    const bindings = this._scratchBgBindings;
    const resources = this._scratchBgResources;
    bindings.length = 0;
    resources.length = 0;
    bindings.push(1, 3, 11, 12);
    resources.push(
      sampler,
      this._textures.getNormalTextureView(m.textures["u_normalMap"] as Texture, this._quality),
      this._textures.getCubeTextureView(envOrSkybox as CubeTexture, this._quality),
      this._textures.getTextureView(m.textures["u_emissiveMap"] as Texture, this._quality),
    );
    const bindingInfo = getOptionalMaterialTextureBindings();
    // `materialTextureNames` comes from the pipeline's cache entry (`cache.materialTextureNames`)
    // and therefore matches the bind group layout entry-for-entry -- including when the budget fit
    // dropped extension-map groups (ADR 0054 revisit). Binding them from the shader's raw declared
    // names instead would reference bindings the layout no longer contains.
    for (let i = 0; i < materialTextureNames.length; i++) {
      const name = materialTextureNames[i]!;
      bindings.push(bindingInfo[name]!.binding);
      resources.push(this._resolveOptionalMaterialTexture(name, m));
    }
    if (hasUvTransforms) {
      bindings.push(35);
      resources.push(this._getUvTransformBindingResource(matUuid, m));
    }

    let layoutMap = this._materialBindGroups.get(matUuid);
    if (!layoutMap) {
      layoutMap = new Map();
      this._materialBindGroups.set(matUuid, layoutMap);
    }

    const cache = layoutMap.get(layout);
    if (cache && cache.resources.length === resources.length) {
      let same = true;
      for (let i = 0; i < resources.length; i++) {
        if (cache.resources[i] !== resources[i]) {
          same = false;
          break;
        }
      }
      if (same) {
        cache.lastUsedFrame = this._frameCount;
        return cache.bg;
      }
    }

    const entries: GPUBindGroupEntry[] = [];
    for (let i = 0; i < bindings.length; i++) {
      entries.push({ binding: bindings[i]!, resource: resources[i]! });
    }
    const bg = this._device!.createBindGroup({ layout, entries });

    layoutMap.set(layout, {
      bg,
      resources: resources.slice(),
      lastUsedFrame: this._frameCount,
    });
    return bg;
  }

  /** Material bind groups hold views of every texture they bind, so entries of materials that
   * left the scene would pin those GPU textures forever. Swept lazily: anything not drawn for
   * `MATERIAL_BIND_GROUP_IDLE_FRAMES` frames is dropped (a still-live material just rebuilds). */
  private _sweepMaterialBindGroups(): void {
    for (const [uuid, layoutMap] of this._materialBindGroups) {
      for (const [layout, entry] of layoutMap) {
        if (this._frameCount - entry.lastUsedFrame > MATERIAL_BIND_GROUP_IDLE_FRAMES) {
          layoutMap.delete(layout);
        }
      }
      if (layoutMap.size === 0) {
        this._materialBindGroups.delete(uuid);
      }
    }
    for (const [uuid, entry] of this._uvTransformBuffers) {
      if (this._frameCount - entry.lastUsedFrame > MATERIAL_BIND_GROUP_IDLE_FRAMES) {
        this._fallback.deferDestroyBuffer(entry.buf);
        this._uvTransformBuffers.delete(uuid);
      }
    }
  }

  /**
   * Rebuilds the global bind group for the scene's current IBL maps. The GPU textures behind those
   * maps are reference-counted per object, so this takes its own reference first (the new set,
   * then drops the old one) -- otherwise removing an object that shares a map destroys it under
   * the bind group. Passes that copied the old bind group rebuild on the version bump. Called by
   * `GlobalUniformWriter.update()` when it detects a scene IBL change. */
  public _rebuildGlobalBindGroupForScene(scene: Scene): void {
    const next: (Texture | CubeTexture)[] = [];
    for (const tex of [scene.irradianceMap, scene.prefilterMap, scene.brdfLUT]) {
      if (tex) next.push(tex);
    }
    for (const tex of next) this._textures.retainTexture(tex);
    for (const tex of this._pinnedIblTextures) this._textures.releaseRetainedTexture(tex);
    this._pinnedIblTextures = next;

    this._globalBindGroup = this._createGlobalBindGroup(scene);
    this._globalResourcesVersion++;
  }

  public override setSize(width: number, height: number): void {
    if (!this._device || width <= 0 || height <= 0) return;
    this._logicalWidth = width;
    this._logicalHeight = height;
    const maxRatio = this._quality.maxPixelRatio ?? 2;
    const d = Math.min(devicePixelRatio, maxRatio);
    const scaledW = Math.max(1, Math.round(width * d * this._renderScale));
    const scaledH = Math.max(1, Math.round(height * d * this._renderScale));
    // Identical backing size (ResizeObserver double fire, DPR rounding): everything below would
    // be a full re-allocation plus bind-group invalidation for nothing. Only when the size
    // buffers exist already -- the first call must run the full path.
    if (
      this._depthTexture &&
      this._context.canvas.width === scaledW &&
      this._context.canvas.height === scaledH &&
      (this.postProcessing.enabled
        ? this._hdrTexture !== undefined
        : this._hdrTexture === undefined)
    ) {
      // The cluster grid also depends on `quality.clusteredLighting`, which apps re-apply via
      // setSize(): keep that part live.
      this._syncClusterGrid();
      return;
    }
    this._context.canvas.width = scaledW;
    this._context.canvas.height = scaledH;
    // Pin the CSS size like AbstractWebGLRenderer.setSize(): without it a canvas that no
    // stylesheet sizes is displayed at its (DPR-scaled) attribute size.
    if ("style" in this._context.canvas) {
      this._context.canvas.style.width = `${width}px`;
      this._context.canvas.style.height = `${height}px`;
    }
    // setSize() runs between frames, so textures replaced by earlier resizes are safe to free now;
    // without this, repeated resizes without a render (hidden tab) pile up full-screen textures.
    this._fallback.drainPendingDestroy();
    if (this._depthTexture) this._fallback.deferDestroyTexture(this._depthTexture);
    this._depthTexture = this._device.createTexture({
      size: [this._context.canvas.width, this._context.canvas.height],
      format: "depth32float",
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    this._depthTextureView = this._depthTexture.createView();

    // HZB occlusion pyramid update as the canvas resized -- the system reallocates its depth
    // texture pair at the new dimensions and rebuilds its bind groups. The mip-0 copy group needs
    // the SCREEN depth view, so it is passed explicitly: `activeDepthView` would resolve to an
    // offscreen target's depth if one happens to be bound when the app calls `setSize()`.
    // Always constructed since ADR 0059 P1-2 (the instance-field lane needs the pyramid); the
    // per-object visibility test just never dispatches while `enableOcclusionCulling` is off.
    this._hzbSystem?.resize(
      this._context.canvas.width,
      this._context.canvas.height,
      this._depthTextureView,
    );

    if (this.postProcessing.enabled) {
      if (this._hdrTexture) this._fallback.deferDestroyTexture(this._hdrTexture);
      this._hdrTexture = this._device.createTexture({
        size: [this._context.canvas.width, this._context.canvas.height],
        format: "rgba16float",
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      });
      this._hdrTextureView = this._hdrTexture.createView();
    } else if (this._hdrTexture) {
      this._fallback.deferDestroyTexture(this._hdrTexture);
      this._hdrTexture = undefined;
      this._hdrTextureView = undefined;
    }

    this._syncClusterGrid();
  }

  /** (Re)allocates the cluster buffers when the grid dims / per-cluster capacity changed. */
  private _syncClusterGrid(): void {
    // Clustered light culling grid depends on canvas resolution -- see
    // docs/adr/0007-clustered-lighting-webgl2-webgpu-only.md. `enabled: false` collapses the
    // grid to a single cluster covering the whole frustum, which is equivalent to the old
    // unclustered "iterate every light" behavior without needing a separate shader code path.
    const clusterConfig = this._quality.clusteredLighting;
    const dims =
      clusterConfig?.enabled === false
        ? { x: 1, y: 1, z: 1 }
        : computeClusterCounts(
            this._context.canvas.width,
            this._context.canvas.height,
            clusterConfig?.tileSize ?? DEFAULT_CLUSTER_TILE_SIZE,
            clusterConfig?.zSlices ?? DEFAULT_CLUSTER_Z_SLICES,
          );
    const maxLightsPerCluster =
      clusterConfig?.enabled === false
        ? MAX_CLUSTERED_LIGHTS_PER_TYPE
        : (clusterConfig?.maxLightsPerCluster ?? DEFAULT_MAX_LIGHTS_PER_CLUSTER);
    if (
      dims.x !== this._clusterDims.x ||
      dims.y !== this._clusterDims.y ||
      dims.z !== this._clusterDims.z ||
      maxLightsPerCluster !== this._clusterMaxLightsPerCluster
    ) {
      this._allocateClusterBuffers(dims, maxLightsPerCluster);
    }
  }

  /** @inheritdoc */
  public override destroy(): void {
    if (this._isDestroyed) return;

    // Destroy passes first so their resources/pipelines tear down before renderer caches
    for (const pass of this._passes) {
      pass.destroy?.();
    }

    // Detach every GPU-resident particle system and instance field BEFORE caches are disposed
    const particles = this._gpuParticleSystems;
    for (let i = 0; i < particles.length; i++) particles[i]!.dispose();
    particles.length = 0;

    const fields = this._instanceFields;
    for (let i = 0; i < fields.length; i++) fields[i]!.dispose();
    fields.length = 0;

    this._objectRing?.dispose();
    this._instanceRing?.destroy();
    this._geometryCache?.dispose();
    for (const tex of this._shadowMaps.values()) tex.destroy();
    this._targetCache?.dispose();

    if (this._textures) {
      for (const tex of this._pinnedIblTextures) this._textures.releaseRetainedTexture(tex);
    }
    this._pinnedIblTextures = [];

    this._fallback?.dispose();
    this._textures?.dispose();
    this._pipelineCache?.dispose();
    this._globalUniformWriter?.dispose();
    this._depthTexture?.destroy();
    this._hdrTexture?.destroy();
    this._normalTexture?.destroy();
    this._normalTexture = undefined;
    this._normalTextureView = undefined;

    this._viewUniformBuffer?.destroy();
    this._pointClusterGridBuffer?.destroy();
    this._pointClusterIndexBuffer?.destroy();
    this._spotClusterGridBuffer?.destroy();
    this._spotClusterIndexBuffer?.destroy();

    // Tears down the whole HZB occlusion subsystem (pyramid texture, packed buffers, staging
    // pair). destroy() implicitly unmaps a still-mapped buffer per spec -- safe even if a
    // mapAsync() from a not-yet-applied readback is still pending on one of the staging pair.
    this._hzbSystem?.dispose();
    this._oceanFftSystem?.dispose();
    this._oceanFftSystem = undefined;
    this._oceanRepeatSampler = undefined;
    this._morphSystem?.dispose();
    this._morphSystem = undefined;
    this._boneMatricesBuffer?.destroy();
    // Tears down every GPU post-effect pass in the chain's registry, in one sweep (see
    // `PostFxChain` / the `PostEffectPass` contract, ADR 0037).
    this._postFxChain.destroy();

    // Release the GPU-timing query ring (buffers with a pending map are unmapped on destroy).
    this._gpuTimer.dispose();

    this._opaqueCapture?.dispose();

    for (const entry of this._uvTransformBuffers.values()) entry.buf.destroy();
    this._uvTransformBuffers.clear();
    this._materialBindGroups.clear();
    this._shadowMaps.clear();

    this._hdrTexture = undefined;
    this._hdrTextureView = undefined;

    // Tears down the whole GPU context; all buffers/textures/pipelines created
    // from this device become invalid, freeing their underlying GPU memory.
    this._isDestroyed = true;
    this._isDeviceLost = true;
    this._device?.destroy();
    this._device = undefined;
  }
}
