import {
  AbstractWebGLRenderer,
  type InstanceFieldDrawContext,
  type InstanceFieldDrawPass,
} from "../AbstractWebGLRenderer.js";
import { WebGLMainPass } from "../passes/WebGLMainPass.js";
import { WebGLPostProcessPass } from "../passes/WebGLPostProcessPass.js";
import { GLPostEffects, createGLPostEffectContext } from "../post/passes/index.js";
import type { GLPostEffectPassContext } from "../post/passes/index.js";
import {
  RenderTargetCube,
  type Texture,
  type CubeTexture,
  type RenderTarget,
} from "../../core/textures/index.js";
import { resolveManifestFlags, type RenderManifest } from "../shaders/index.js";
import { splitByInstancing, type InstancingSplit } from "../AutoInstancing.js";
import type { InstancedMesh, Object3D, RenderBatch, RenderList, Scene } from "../../core/index.js";
import { DeviceLimit, isInstancedMesh } from "../../core/index.js";
import {
  isSkinnedMesh,
  MAX_SKINNED_BONES,
  MorphTargetBlender,
  type MorphBlendTarget,
} from "../../core/animation/index.js";
import type {
  EngineOptions,
  GeometryDataInterface,
  LightDataInterface,
} from "../../interfaces/index.js";
import {
  WebGLProgramCache,
  type WebGLProgramCacheEntry,
} from "../gl/managers/WebGLProgramCache.js";
import { WebGLTextureManager } from "../gl/managers/WebGLTextureManager.js";
import { WebGLBufferManager } from "../gl/managers/WebGLBufferManager.js";
import { GLInstanceBufferCache } from "../gl/managers/GLInstanceBufferCache.js";
import type { InstanceFieldGL } from "../gl/managers/InstanceFieldGL.js";
import { INSTANCE_RECORD_BYTES, type CpuIndirectDrawSource } from "../../core/InstanceField.js";
import {
  MaterialType,
  PostProcessingEffectType,
  RendererType,
  ShaderFlag,
  Topology,
  ToneMappingMode,
} from "../../enums/index.js";
import type { ToneMappingElement } from "../post/elements/ToneMappingElement.js";
import type { Vector3D } from "../../math/index.js";

interface WebGL1MorphEntry {
  geo: GeometryDataInterface;
  vbo: WebGLBuffer;
  nbo: WebGLBuffer | undefined;
  tanbo: WebGLBuffer | undefined;
  cpuOut: MorphBlendTarget;
  cachedWeights: Float32Array;
  hasComputedOnce: boolean;
}

/**
 * WebGL 1.0 implementation of the renderer.
 */
export class WebGL1Renderer extends AbstractWebGLRenderer {
  /** Shared empty shadow-texture list so the per-frame post context allocates nothing. */
  private static readonly _NO_SHADOW_TEXTURES: readonly (WebGLTexture | null)[] = [];

  /** @inheritdoc */
  public override readonly type: RendererType = RendererType.WEB_GL1;
  declare protected gl: WebGLRenderingContext;

  /** Satisfies Renderer interface */
  public override get webglContext(): WebGLRenderingContext {
    return this.gl;
  }

  /** WebGL1 shaders encode with a fixed 2.2 and its post pass never re-encodes (ADR 0049). */
  public override get outputGamma(): number {
    return 2.2;
  }

  /**
   * The WebGL1 forward pass always writes the final tone curve (its post pass is display-referred),
   * so with post-processing on it runs the `ToneMappingElement` curve the other tiers run in post.
   */
  public override get forwardToneMapping(): ToneMappingMode {
    const tm = this._postToneMapping();
    if (tm) return tm.mode;
    return this._quality.toneMapping ?? ToneMappingMode.DEFAULT;
  }

  /** White point of the curve {@link forwardToneMapping} picked. */
  public override get forwardToneMappingWhitePoint(): number {
    const tm = this._postToneMapping();
    return tm ? tm.whitePoint : (this._quality.toneMappingWhitePoint ?? 4.0);
  }

  private _postToneMapping(): ToneMappingElement | undefined {
    if (!this.postProcessing.enabled) return undefined;
    const tm = this.postProcessing.get<ToneMappingElement>(PostProcessingEffectType.TONE_MAPPING);
    return tm && tm.enabled ? tm : undefined;
  }

  /** Shared GL manager layer: compiled-program cache, uploaded-texture state and per-geometry
   * mesh cache (see the `gl/managers` modules). WebGL1 mounts the exact same classes as
   * WebGL2Renderer, with the `glsl100` compile/upload strategy selected at construction. */
  private _programCache!: WebGLProgramCache;
  private _textures!: WebGLTextureManager;
  private _geometry!: WebGLBufferManager;
  private readonly _morphEntries: Map<Object3D, WebGL1MorphEntry> = new Map();

  private _opaqueTexture?: WebGLTexture | undefined;

  protected _hdrFbo: WebGLFramebuffer | undefined = undefined;
  protected _hdrTexture: WebGLTexture | undefined = undefined;
  protected _hdrRenderBuffer: WebGLRenderbuffer | undefined = undefined;
  private _hdrW: number = 0;
  private _hdrH: number = 0;
  /** Owns every GL post pass (registry + terminal uber pass) behind the ADR 0037 contract. */
  private _postEffects: GLPostEffects | undefined = undefined;
  /** Reusable per-frame post context (zero allocation -- see GLPostEffectPassContext). */
  private _postCtx: GLPostEffectPassContext | undefined = undefined;

  protected _activeRenderTarget: RenderTarget | RenderTargetCube | null = null;
  private _activeCubeFace: number = 0;
  private _renderTargetFbos: Map<RenderTarget, WebGLFramebuffer> = new Map();
  private _renderTargetDepthBuffers: Map<RenderTarget, WebGLRenderbuffer> = new Map();
  /** Cube counterpart of `_renderTargetFbos`/`_renderTargetDepthBuffers` -- `DynamicReflectionProbe`
   * and other `RenderTargetCube` consumers render into these via `bindMainRenderTarget()`, one
   * face at a time (see `setRenderTarget`'s `activeCubeFace` param). */
  private _renderTargetCubeFbos: Map<RenderTargetCube, WebGLFramebuffer> = new Map();
  private _renderTargetCubeDepthBuffers: Map<RenderTargetCube, WebGLRenderbuffer> = new Map();

  /** Cached once at init instead of re-querying `DeviceCaps` on every texture bind. */
  private _maxTextureUnits: number = 0;
  /** `${uniformName}:${unit}` keys already warned about in `_isTextureUnitAvailable`. */
  private _warnedTextureUnits: Set<string> = new Set();

  /** `ANGLE_instanced_arrays` -- WebGL1's equivalent of WebGL2's native instancing entry points
   * (`drawArraysInstanced`/`vertexAttribDivisor`). Universally supported by any device that
   * exposes WebGL1 at all, but still queried defensively rather than assumed. */
  private _instancedArraysExt: ANGLE_instanced_arrays | null = null;
  private _warnedNoInstancedArrays = false;
  /** `OES_element_index_uint` -- lets WebGL1 `drawElements`/`drawElementsInstancedANGLE` consume
   * 32-bit mesh indices (meshes with more than 65535 vertices, e.g. Draco-decoded models). As
   * universal on real devices as `ANGLE_instanced_arrays`, queried defensively: when absent, the
   * affected meshes are skipped with a one-time warning instead of spamming `INVALID_ENUM`. */
  private _elementIndexUintExt: OES_element_index_uint | null = null;
  private _warnedNoElementIndexUint = false;
  private readonly _instanceBuffers: GLInstanceBufferCache = new GLInstanceBufferCache(false);
  /** Persistent scratch buffers for batch instancing split and subgroup shader flags (zero-GC). */
  private readonly _scratchStandardObjects: Object3D[] = [];
  private readonly _scratchInstancedObjects: Object3D[] = [];
  private readonly _batchSplit: InstancingSplit = { standard: [], instanced: [] };
  private readonly _scratchShaderFlags: string[] = [];
  private static readonly _NO_LIGHTS: never[] = [];
  /** Derived field-lane shader flags per committed `manifest.flags` array reference (ADR 0059;
   * engine contract `_commitFlags` publishes immutably, a fresh array on content change → the
   * WeakMap key rotates). Tag-checked against the quality/BRDF bits so environment changes rebuild.
   * Holds only plain strings — no GL objects, survives context restore. */
  private readonly _fieldFlagsCache = new WeakMap<string[], { flags: string[]; tag: number }>();

  /** @inheritdoc */
  public async initialize(
    canvas: HTMLCanvasElement,
    attributes?: Record<string, unknown>,
    config?: EngineOptions,
  ): Promise<void> {
    const gl =
      canvas.getContext("webgl", attributes) || canvas.getContext("experimental-webgl", attributes);
    if (!gl) throw new Error("[WebGL1Renderer] WebGL1 context could not be initialized.");
    this.gl = gl as WebGLRenderingContext;
    this.installContextLossHandling(canvas);

    if (config?.quality) {
      this._quality = { ...this._quality, ...config.quality };
    }
    if (config?.postProcessing) {
      this.postProcessing.loadConfig(config.postProcessing);
    }

    this._maxTextureUnits = this.context.deviceCaps.getLimit(
      DeviceLimit.WEBGL1_MAX_TEXTURE_IMAGE_UNITS,
    );
    this._instancedArraysExt = this.gl.getExtension("ANGLE_instanced_arrays");
    // Screen-space derivatives for geometric specular anti-aliasing (ADR 0051); the shaders fall back
    // to the unfiltered roughness when the extension is missing.
    this.gl.getExtension("OES_standard_derivatives");
    // 32-bit mesh indices (e.g. Draco-decoded meshes over 65535 vertices) need this extension on
    // WebGL1; without it every `drawElements(UNSIGNED_INT)` raises INVALID_ENUM.
    this._elementIndexUintExt = this.gl.getExtension("OES_element_index_uint");

    this._createGpuResources();

    this.addPass(new WebGLMainPass());
    this.addPass(new WebGLPostProcessPass());
  }

  /**
   * Whether `unit` is within the device's texture-unit budget. Centralizes the "not enough
   * units" check + warning so it can't drift out of sync between multiple bind sites -- see the
   * matching helper in WebGL2Renderer for the full rationale.
   */
  private _isTextureUnitAvailable(unit: number, uniformName: string): boolean {
    if (unit < this._maxTextureUnits) return true;
    // Warn once per (uniform, unit) instead of every draw call -- see WebGL2Renderer's matching
    // helper for the full rationale.
    const warnKey = `${uniformName}:${unit}`;
    if (!this._warnedTextureUnits.has(warnKey)) {
      this._warnedTextureUnits.add(warnKey);
      console.warn(
        `[WebGL1Renderer] Exceeded MAX_TEXTURE_IMAGE_UNITS (${this._maxTextureUnits}). Cannot bind material texture ${uniformName} to unit ${unit}.`,
      );
    }
    return false;
  }

  /** @inheritdoc */
  public override setRenderTarget(
    target: RenderTarget | RenderTargetCube | null,
    activeCubeFace?: number,
  ): void {
    this._activeRenderTarget = target;
    this._activeCubeFace = activeCubeFace ?? 0;
  }

  /** @inheritdoc */
  public get activeRenderTarget(): RenderTarget | RenderTargetCube | null {
    return this._activeRenderTarget;
  }

  /** @inheritdoc */
  public get activeCubeFace(): number {
    return this._activeCubeFace;
  }

  /** @inheritdoc */
  public override get isOffscreenRenderTarget(): boolean {
    return this._activeRenderTarget !== null;
  }

  public bindMainRenderTarget(): boolean {
    let isOffscreen = false;
    this.setActiveTexture(0);

    // Reconcile the HDR post pipeline on every frame: showcases enable post-processing in
    // `setupScene()`, i.e. after the renderer's initial `setSize()`, so without this the FBO +
    // post pass would never exist and WebGL1 would silently fall back to a forward-to-canvas
    // hybrid in which the tonemapping composite (and thus the presented frame) is lost.
    this._reconcilePostProcess();

    if (this._activeRenderTarget instanceof RenderTargetCube) {
      isOffscreen = true;
      const cubeTarget = this._activeRenderTarget;
      let fbo = this._renderTargetCubeFbos.get(cubeTarget);
      if (!fbo || !cubeTarget.isLoaded) {
        if (fbo) {
          this.gl.deleteFramebuffer(fbo);
          this._textures.deleteCubeTexture(cubeTarget);
          const oldDepthRb = this._renderTargetCubeDepthBuffers.get(cubeTarget);
          if (oldDepthRb) {
            this.gl.deleteRenderbuffer(oldDepthRb);
            this._renderTargetCubeDepthBuffers.delete(cubeTarget);
          }
        }
        fbo = this.gl.createFramebuffer()!;
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, fbo);

        const tex = this.gl.createTexture()!;
        this.gl.bindTexture(this.gl.TEXTURE_CUBE_MAP, tex);
        for (let i: number = 0; i < 6; i++) {
          this.gl.texImage2D(
            this.gl.TEXTURE_CUBE_MAP_POSITIVE_X + i,
            0,
            this.gl.RGBA,
            cubeTarget.width,
            cubeTarget.height,
            0,
            this.gl.RGBA,
            this.gl.UNSIGNED_BYTE,
            null,
          );
        }
        this.gl.texParameteri(this.gl.TEXTURE_CUBE_MAP, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR);
        this.gl.texParameteri(this.gl.TEXTURE_CUBE_MAP, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
        this.gl.texParameteri(
          this.gl.TEXTURE_CUBE_MAP,
          this.gl.TEXTURE_WRAP_S,
          this.gl.CLAMP_TO_EDGE,
        );
        this.gl.texParameteri(
          this.gl.TEXTURE_CUBE_MAP,
          this.gl.TEXTURE_WRAP_T,
          this.gl.CLAMP_TO_EDGE,
        );

        if (cubeTarget.depth) {
          const depthRb = this.gl.createRenderbuffer()!;
          this.gl.bindRenderbuffer(this.gl.RENDERBUFFER, depthRb);
          this.gl.renderbufferStorage(
            this.gl.RENDERBUFFER,
            this.gl.DEPTH_COMPONENT16,
            cubeTarget.width,
            cubeTarget.height,
          );
          this.gl.framebufferRenderbuffer(
            this.gl.FRAMEBUFFER,
            this.gl.DEPTH_ATTACHMENT,
            this.gl.RENDERBUFFER,
            depthRb,
          );
          this._renderTargetCubeDepthBuffers.set(cubeTarget, depthRb);
        }

        this._renderTargetCubeFbos.set(cubeTarget, fbo);
        this._textures.registerCubeTexture(cubeTarget, tex);
        cubeTarget.isLoaded = true;
      } else {
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, fbo);
      }

      // The FBO is shared by all 6 faces (one texture, one framebuffer) -- re-point its color
      // attachment to the face requested for this call every time, since a cached FBO from a
      // previous face would otherwise still be attached to that stale face.
      const cubeTex = this._textures.getCubeTexture(cubeTarget)!;
      this.gl.framebufferTexture2D(
        this.gl.FRAMEBUFFER,
        this.gl.COLOR_ATTACHMENT0,
        this.gl.TEXTURE_CUBE_MAP_POSITIVE_X + this._activeCubeFace,
        cubeTex,
        0,
      );

      this.gl.viewport(0, 0, cubeTarget.width, cubeTarget.height);
    } else if (this._activeRenderTarget) {
      isOffscreen = true;
      let fbo = this._renderTargetFbos.get(this._activeRenderTarget);
      if (!fbo || !this._activeRenderTarget.isLoaded) {
        // Release the previous FBO's attachments before replacing them (e.g. on resize) --
        // otherwise the old color texture and depth renderbuffer leak, since overwriting the
        // cache entries below would drop the only references to them.
        if (fbo) {
          this.gl.deleteFramebuffer(fbo);
          const oldTex = this._texCache.get(this._activeRenderTarget);
          if (oldTex) this.gl.deleteTexture(oldTex);
          const oldDepthRb = this._renderTargetDepthBuffers.get(this._activeRenderTarget);
          if (oldDepthRb) {
            this.gl.deleteRenderbuffer(oldDepthRb);
            this._renderTargetDepthBuffers.delete(this._activeRenderTarget);
          }
        }
        fbo = this.gl.createFramebuffer()!;
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, fbo);

        const tex = this.gl.createTexture()!;
        this.gl.bindTexture(this.gl.TEXTURE_2D, tex);
        this.gl.texImage2D(
          this.gl.TEXTURE_2D,
          0,
          this.gl.RGBA,
          this._activeRenderTarget.width,
          this._activeRenderTarget.height,
          0,
          this.gl.RGBA,
          this.gl.UNSIGNED_BYTE,
          null,
        );
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);

        this.gl.framebufferTexture2D(
          this.gl.FRAMEBUFFER,
          this.gl.COLOR_ATTACHMENT0,
          this.gl.TEXTURE_2D,
          tex,
          0,
        );

        if (this._activeRenderTarget.depth) {
          const depthRb = this.gl.createRenderbuffer()!;
          this.gl.bindRenderbuffer(this.gl.RENDERBUFFER, depthRb);
          this.gl.renderbufferStorage(
            this.gl.RENDERBUFFER,
            this.gl.DEPTH_COMPONENT16,
            this._activeRenderTarget.width,
            this._activeRenderTarget.height,
          );
          this.gl.framebufferRenderbuffer(
            this.gl.FRAMEBUFFER,
            this.gl.DEPTH_ATTACHMENT,
            this.gl.RENDERBUFFER,
            depthRb,
          );
          this._renderTargetDepthBuffers.set(this._activeRenderTarget, depthRb);
        }

        this._renderTargetFbos.set(this._activeRenderTarget, fbo);
        this._texCache.set(this._activeRenderTarget, tex);
        this._activeRenderTarget.isLoaded = true;
      } else {
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, fbo);
      }
      this.gl.viewport(0, 0, this._activeRenderTarget.width, this._activeRenderTarget.height);
    } else if (this.postProcessing.enabled && this._hdrFbo) {
      this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this._hdrFbo);
      this.gl.viewport(0, 0, this.gl.canvas.width, this.gl.canvas.height);
    } else {
      this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
      this.gl.viewport(0, 0, this.gl.canvas.width, this.gl.canvas.height);
    }

    this.invalidateActiveTextureUnit();
    return isOffscreen;
  }

  public bindPostProcessRenderTarget(): void {
    // Unused in WebGL1 directly as FBO is bound in bindMainRenderTarget
  }

  public copyToOpaqueTexture(): void {
    this.setActiveTexture(0);
    if (!this._opaqueTexture) {
      const tex = this.gl.createTexture();
      this.gl.bindTexture(this.gl.TEXTURE_2D, tex);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.NEAREST);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.NEAREST);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
      this._opaqueTexture = tex!;

      const dummyTex = { isLoaded: true } as unknown as Texture;
      this._texCache.set(dummyTex, tex!);
    } else {
      this.gl.bindTexture(this.gl.TEXTURE_2D, this._opaqueTexture);
    }

    this.gl.copyTexImage2D(
      this.gl.TEXTURE_2D,
      0,
      this.gl.RGBA,
      0,
      0,
      this.gl.canvas.width,
      this.gl.canvas.height,
      0,
    );
    this.invalidateActiveTextureUnit();
  }

  /**
   * WebGL1 has no depth-texture-capable copy path (no `blitFramebuffer`, and the
   * `WEBGL_depth_texture` extension is unused in this project) -- intentional no-op.
   * Materials sampling `u_opaqueDepthMap` fall back to the default (far-depth) texture.
   */
  public copyToOpaqueDepthTexture(): void {
    // Intentional no-op, see docstring.
  }

  public flushPostProcess(): void {
    const isOffscreen = this._activeRenderTarget !== null;
    if (!isOffscreen && this.postProcessing.enabled && this._hdrTexture && this._postEffects) {
      this._postEffects.execute(this._buildPostEffectContext());
    }
  }

  /**
   * Repopulates the reusable per-frame post context from the current frame state (zero allocation
   * -- the scratch context object itself is allocated once; every dispatch only re-points
   * references, see GLPostEffectPassContext). WebGL1 has no opaque-depth capture and no shadow /
   * irradiance textures, so the depth consumers degrade to their GL1 fallbacks (null depth).
   */
  private _buildPostEffectContext(): GLPostEffectPassContext {
    let ctx = this._postCtx;
    if (!ctx) {
      ctx = createGLPostEffectContext();
      this._postCtx = ctx;
    }
    ctx.gl = this.gl;
    ctx.group = this.postProcessing;
    ctx.width = this.gl.canvas.width;
    ctx.height = this.gl.canvas.height;
    ctx.colorTexture = this._hdrTexture!;
    ctx.depthTexture = undefined;
    ctx.viewProjMatrix = this._frameViewProj.data;
    ctx.camPos = this._frameCamPos;
    ctx.near = this._frameNear;
    ctx.far = this._frameFar;
    ctx.projMatrixData = this._frameProjMatrix;
    ctx.lights = this._frameLights;
    ctx.fogVolumes = this._fogVolumes;
    ctx.time = this.frameInfo.time;
    ctx.realTime = this.frameInfo.realTime;
    ctx.dirShadowTexture = null;
    ctx.spotShadowTextures = WebGL1Renderer._NO_SHADOW_TEXTURES;
    ctx.fallbackShadowTexture = null;
    ctx.fallbackSpotShadowArray = null;
    ctx.irradianceMap = null;
    ctx.envIntensity = 0;
    ctx.pointLights = this._frameLights?.pLights ?? WebGL1Renderer._NO_LIGHTS;
    ctx.spotLights = this._frameLights?.sLights ?? WebGL1Renderer._NO_LIGHTS;
    ctx.bloomTexture = null;
    ctx.hbaoTexture = null;
    ctx.lightShaftsTexture = null;
    ctx.volumetricFogTexture = null;
    return ctx;
  }

  public renderBatch(
    batch: RenderBatch,
    vMat: Float32Array | undefined,
    vp: Float32Array,
    camPos: Vector3D,
    lights: LightDataInterface,
    scene: Scene,
  ): void {
    const objects = batch.objects;
    if (objects.length === 0) return;

    // InstancedMesh (e.g. WeatherEmitter's ash/dust particles) needs its own compiled program
    // variant (USE_INSTANCING attributes) and its own draw call per object -- split it out from
    // plain objects the same way WebGL2Renderer.renderBatch does, instead of drawing it as a
    // single non-instanced mesh at its own (usually default/identity) transform, which is what
    // silently happened before this split existed.
    const split = this._batchSplit;
    splitByInstancing(objects, this._scratchStandardObjects, this._scratchInstancedObjects, split);
    const instancedObjects = split.instanced;
    const standardObjects = split.standard;

    if (standardObjects.length > 0) {
      this._renderSubgroup(batch, standardObjects, false, vMat, vp, camPos, lights, scene);
    }

    if (instancedObjects.length > 0) {
      if (!this._instancedArraysExt) {
        if (!this._warnedNoInstancedArrays) {
          console.warn(
            "[WebGL1Renderer] ANGLE_instanced_arrays not supported by this device -- instanced " +
              "objects (e.g. WeatherEmitter particles) will not be drawn.",
          );
          this._warnedNoInstancedArrays = true;
        }
      } else {
        this._renderSubgroup(batch, instancedObjects, true, vMat, vp, camPos, lights, scene);
      }
    }
  }

  private _renderSubgroup(
    batch: RenderBatch,
    objects: Object3D[],
    isInstanced: boolean,
    vMat: Float32Array | undefined,
    vp: Float32Array,
    camPos: Vector3D,
    lights: LightDataInterface,
    scene: Scene,
  ): void {
    const shaderId = batch.shaderId;
    const topology = batch.topology as string;
    const fog = scene.fog;

    // Every object sharing this batch shares its material's shader variant too (same precondition
    // WebGL2Renderer's equivalent already relies on) -- read flags off the first object so the
    // program actually compiles in whichever optional texture features (USE_AO_MAP,
    // USE_REFLECTION_MAP, etc.) this material has assigned.
    const firstObj = objects[0]!;
    const mat = firstObj.material!;
    const manifest = mat.getRenderManifest();
    const texs = manifest.textures;
    const texVersion = this._textures.textureSetVersion(texs);
    // Refill scratch array by index: `resolveManifestFlags` may return the manifest's own array
    // and `push` below mutates.
    const resolved = resolveManifestFlags(manifest.flags, this._quality.disableTextures);
    const flags = this._scratchShaderFlags;
    let flagCount = 0;
    if (resolved) {
      for (let i = 0; i < resolved.length; i++) {
        flags[flagCount++] = resolved[i]!;
      }
    }
    flags.length = flagCount;
    // Per-instance RGBA color (e.g. particle tint) is a mesh opt-in so the generic `instanceData`
    // semantics stay untouched for other meshes; only an instanced mesh explicitly requesting it
    // gets the `USE_INSTANCE_COLOR` variant compiled in.
    if (isInstanced && isInstancedMesh(firstObj) && firstObj.useInstanceDataAsColor) {
      flags.push(ShaderFlag.INSTANCE_COLOR);
    }

    // Skinned meshes need the `USE_SKINNING` program variant (a_joints/a_weights attributes and
    // the u_boneMatrices array) -- same trigger rule as WebGL2Renderer.
    if (isSkinnedMesh(firstObj) && firstObj.skeleton) {
      if (!flags.includes(ShaderFlag.SKINNING)) {
        flags.push(ShaderFlag.SKINNING);
      }
    }

    // G01: scene BRDF LUT upgrades the probe split-sum from the analytic fit; only programs that carry a
    // probe (`u_envMap`) need it. The budget resolver drops it first when texture units run short.
    if (scene.brdfLUT && texs["u_envMap"]) flags.push(ShaderFlag.BRDF_LUT);

    const cache = this._programCache.getProgram(shaderId, isInstanced, flags);
    const programKey = cache.key;
    this.gl.useProgram(cache.prog);

    const u = cache.uniforms;

    // --- Bind Global Uniforms (Once per shader) ---
    const uVp = u.get("u_vp");
    if (uVp) this.gl.uniformMatrix4fv(uVp, false, vp);
    const uViewPos = u.get("u_viewPos");
    if (uViewPos) this.gl.uniform3f(uViewPos, camPos.x, camPos.y, camPos.z);

    const uAmbientColor = u.get("u_ambientColor");
    if (uAmbientColor)
      this.gl.uniform3f(
        uAmbientColor,
        lights.aCol.r * lights.aIntensity,
        lights.aCol.g * lights.aIntensity,
        lights.aCol.b * lights.aIntensity,
      );
    const uAmbientGround = u.get("u_ambientGround");
    if (uAmbientGround) {
      const groundCol = lights.aGroundCol ?? lights.aCol;
      this.gl.uniform3f(
        uAmbientGround,
        groundCol.r * lights.aIntensity,
        groundCol.g * lights.aIntensity,
        groundCol.b * lights.aIntensity,
      );
    }

    // G01: reflection-probe (u_envMap) radiance scales with the scene environment intensity like GL2/WGPU.
    const uEnvIntensity = u.get("u_envIntensity");
    if (uEnvIntensity) this.gl.uniform1f(uEnvIntensity, scene.environmentIntensity);

    // A03: forward exposure gain; the post pass owns exposure while enabled (display-referred gain there).
    const uExposure = u.get("u_exposure");
    if (uExposure)
      this.gl.uniform1f(
        uExposure,
        this.postProcessing.enabled ? 1.0 : (this._quality.exposure ?? 1.0),
      );
    const uToneMappingMode = u.get("u_toneMappingMode");
    if (uToneMappingMode) this.gl.uniform1f(uToneMappingMode, this.forwardToneMapping);
    const uToneMappingWhite = u.get("u_toneMappingWhite");
    if (uToneMappingWhite) this.gl.uniform1f(uToneMappingWhite, this.forwardToneMappingWhitePoint);

    const uDirLightColor = u.get("u_dirLightColor");
    if (uDirLightColor)
      this.gl.uniform3f(
        uDirLightColor,
        lights.dCol.r * lights.dIntensity,
        lights.dCol.g * lights.dIntensity,
        lights.dCol.b * lights.dIntensity,
      );

    const uDirLightDir = u.get("u_dirLightDir");
    if (uDirLightDir) this.gl.uniform3f(uDirLightDir, lights.dDir.x, lights.dDir.y, lights.dDir.z);

    this._bindLights(u, cache, lights);

    // A05 tier note: scene fog is NOT gated here. WebGL1 has no volumetric-fog term in its post
    // composite (PostProcess100.frag.glsl) -- the VolumetricFogElement never attenuates the frame
    // on this tier -- so the analytic scene fog remains the single owner. Gating here would strip
    // all fog from WebGL1 scenes.
    this._bindFogUniforms(u, fog);
    this._bindMaterialState(manifest.state);
    this._bindGenericMaterialProperties(u, manifest.properties, true);

    // --- 3. Bind Textures ---
    if (shaderId === MaterialType.SKYBOX) {
      const skyTex = texs["u_skybox"] as CubeTexture;
      this.setActiveTexture(0);
      const tex = skyTex
        ? this._textures.getWebGLCubeTexture(skyTex, this._quality)
        : this.defaultCubeTexture;
      this.bindTextureUnit(0, this.gl.TEXTURE_CUBE_MAP, tex);
    } else {
      for (const [uniformName, unit] of cache.samplerUnits) {
        const loc = u.get(uniformName);
        if (!loc || !this._isTextureUnitAvailable(unit, uniformName)) continue;

        this.setActiveTexture(unit);
        if (this.gl.SAMPLER_CUBE === cache.samplerTypes.get(uniformName)) {
          const ct = texs[uniformName] as CubeTexture;
          const tex = ct
            ? this._textures.getWebGLCubeTexture(ct, this._quality)
            : this.defaultCubeTexture;
          this.bindTextureUnit(unit, this.gl.TEXTURE_CUBE_MAP, tex);
        } else {
          const t = (uniformName === "u_brdfLUT" ? scene.brdfLUT : texs[uniformName]) as Texture;
          let fallback: WebGLTexture = this.defaultTexture;
          if (uniformName === "u_normalMap") {
            fallback = this.defaultNormalMap;
          } else if (uniformName === "u_opaqueMap") {
            fallback = this._opaqueTexture ?? this.defaultTexture;
          }
          const tex = t ? this._textures.getWebGLTexture(t, this._quality) : fallback;
          this.bindTextureUnit(unit, this.gl.TEXTURE_2D, tex);
        }
      }
    }

    // --- Render each object ---
    for (const o of objects) {
      if (!o.geometry) continue;
      if (isInstanced) {
        const instMesh = o as InstancedMesh;
        if (instMesh.instanceCount < 0) {
          throw new Error(`[WebGL1Renderer] Invalid instanceCount: ${instMesh.instanceCount}`);
        }
        if (instMesh.instanceCount === 0) {
          continue;
        }
      }

      this._programCache.acquireProgram(o, programKey);
      this._textures.acquireTextures(o, texs, texVersion);

      const mesh = this._geometry.getOrCreateMesh(o, o.geometry);
      const drawMode = topology === Topology.LINE_LIST ? this.gl.LINES : this.gl.TRIANGLES;

      // ADR 0043 honest fallback: without `OES_element_index_uint` a 32-bit-indexed mesh cannot be
      // drawn on WebGL1 (every `drawElements(UNSIGNED_INT)` would raise INVALID_ENUM). Skip it once
      // with a clear warning instead of flooding the console; the extension is de-facto universal.
      if (mesh.isIndexed && mesh.indexType === this.gl.UNSIGNED_INT && !this._elementIndexUintExt) {
        if (!this._warnedNoElementIndexUint) {
          console.warn(
            "[WebGL1Renderer] OES_element_index_uint not supported by this device -- 32-bit " +
              "indexed meshes (>65535 vertices) will not be drawn.",
          );
          this._warnedNoElementIndexUint = true;
        }
        continue;
      }

      if (isInstanced) {
        const instMesh = o as InstancedMesh;
        if (instMesh.instanceMatrices.byteLength < instMesh.instanceCount * 64) {
          throw new Error(
            `[WebGL1Renderer] InstancedMesh matrix buffer too small: required at least ${instMesh.instanceCount * 64} bytes for ${instMesh.instanceCount} instances, but buffer is ${instMesh.instanceMatrices.byteLength} bytes.`,
          );
        }
        if (
          instMesh.instanceData &&
          instMesh.instanceData.byteLength < instMesh.instanceCount * 16
        ) {
          throw new Error(
            `[WebGL1Renderer] InstancedMesh instanceData buffer too small: required at least ${instMesh.instanceCount * 16} bytes for ${instMesh.instanceCount} instances, but buffer is ${instMesh.instanceData.byteLength} bytes.`,
          );
        }
        const ext = this._instancedArraysExt!;

        const uModel = u.get("u_model");
        if (uModel) this.gl.uniformMatrix4fv(uModel, false, instMesh.worldMatrix.data);

        const matrixBuf = this._instanceBuffers.syncMatrixBuffer(this.gl, instMesh);

        mesh.bind(
          cache.attributes.get("a_position")!,
          cache.attributes.get("a_normal")!,
          cache.attributes.get("a_uv")!,
          cache.attributes.get("a_tangent")!,
          -1,
          -1,
          cache.attributes.get("a_color")!,
          undefined,
          undefined,
          undefined,
          cache.attributes.get("a_uv1") ?? -1,
        );

        // A mat4 attribute occupies 4 consecutive locations (loc..loc+3), one vec4 column each --
        // universal GL attribute-binding mechanics, not GLSL-version-specific (mirrors
        // WebGL2Renderer's identical `a_instanceMatrix` binding, ANGLE-suffixed here since WebGL1
        // needs the extension for both the divisor and the instanced draw call below).
        const instLoc = cache.attributes.get("a_instanceMatrix");
        if (instLoc !== undefined && instLoc >= 0) {
          this.gl.bindBuffer(this.gl.ARRAY_BUFFER, matrixBuf);
          for (let i = 0; i < 4; i++) {
            const attribLoc = instLoc + i;
            this.gl.enableVertexAttribArray(attribLoc);
            this.gl.vertexAttribPointer(attribLoc, 4, this.gl.FLOAT, false, 64, i * 16);
            ext.vertexAttribDivisorANGLE(attribLoc, 1);
          }
        }

        // Per-instance RGBA color (a_instanceData, material USE_INSTANCE_COLOR opt-in): upload
        // and bind the instance-data buffer with an instancing divisor -- mirrors WebGL2's
        // instanced-path binding, which was missing here so instance colors never reached a
        // WebGL1 shader.
        const dataLoc = cache.attributes.get("a_instanceData");
        if (dataLoc !== undefined && dataLoc >= 0 && instMesh.instanceData) {
          this._instanceBuffers.syncDataBuffer(this.gl, instMesh);
          this.gl.enableVertexAttribArray(dataLoc);
          this.gl.vertexAttribPointer(
            dataLoc,
            instMesh.instanceDataSize,
            this.gl.FLOAT,
            false,
            0,
            0,
          );
          ext.vertexAttribDivisorANGLE(dataLoc, 1);
        }

        if (mesh.isIndexed) {
          this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, mesh.ebo ?? null);
          ext.drawElementsInstancedANGLE(
            drawMode,
            mesh.count,
            mesh.indexType,
            0,
            instMesh.instanceCount,
          );
        } else {
          ext.drawArraysInstancedANGLE(drawMode, 0, mesh.count, instMesh.instanceCount);
        }

        if (instLoc !== undefined && instLoc >= 0) {
          for (let i = 0; i < 4; i++) {
            ext.vertexAttribDivisorANGLE(instLoc + i, 0);
            this.gl.disableVertexAttribArray(instLoc + i);
          }
        }
        if (dataLoc !== undefined && dataLoc >= 0) {
          ext.vertexAttribDivisorANGLE(dataLoc, 0);
          this.gl.disableVertexAttribArray(dataLoc);
        }
      } else {
        this._uploadModelMatrix(o.worldMatrix.data, manifest.state, vMat, u);

        if (isSkinnedMesh(o) && o.skeleton) {
          const boneMatrices = o.boneMatrices;
          let boneLoc = u.get("u_boneMatrices[0]");
          if (boneLoc === undefined) {
            if (!u.has("u_boneMatrices")) {
              boneLoc = this.gl.getUniformLocation(cache.prog, "u_boneMatrices") ?? undefined;
              u.set("u_boneMatrices", boneLoc);
            } else {
              boneLoc = u.get("u_boneMatrices");
            }
          }
          if (boneLoc) {
            // Clamp to the shader's fixed-size array (u_boneMatrices[64]); uploading past the
            // declared size would write over following uniforms. Mirror of WebGL2Renderer.
            const maxFloats = MAX_SKINNED_BONES * 16;
            const boneData =
              boneMatrices.length > maxFloats ? boneMatrices.subarray(0, maxFloats) : boneMatrices;
            this.gl.uniformMatrix4fv(boneLoc, false, boneData);
          }
          let modeLoc = u.get("u_skinningMode");
          if (modeLoc === undefined && !u.has("u_skinningMode")) {
            modeLoc = this.gl.getUniformLocation(cache.prog, "u_skinningMode") ?? undefined;
            u.set("u_skinningMode", modeLoc);
          }
          if (modeLoc) {
            this.gl.uniform1f(modeLoc, o.skeleton.skinningMode);
          }
        }

        const morphEntry = this._morphEntries.get(o);
        const hasMorph =
          morphEntry !== undefined && morphEntry.hasComputedOnce && morphEntry.geo === o.geometry;
        mesh.bind(
          cache.attributes.get("a_position")!,
          cache.attributes.get("a_normal")!,
          cache.attributes.get("a_uv")!,
          cache.attributes.get("a_tangent")!,
          cache.attributes.get("a_joints") ?? -1,
          cache.attributes.get("a_weights") ?? -1,
          cache.attributes.get("a_color")!,
          hasMorph ? morphEntry.vbo : undefined,
          hasMorph ? morphEntry.nbo : undefined,
          hasMorph ? morphEntry.tanbo : undefined,
          cache.attributes.get("a_uv1") ?? -1,
        );
        mesh.draw(drawMode, batch.wireframeMode);
      }
    }
  }

  /** @inheritdoc */
  public override setSize(width: number, height: number): void {
    super.setSize(width, height);
    this._reconcilePostProcess();
  }

  /**
   * Lazily creates or tears down the HDR post-processing framebuffer and passes to match the
   * current `postProcessing.enabled` state and canvas dimensions -- the WebGL1 counterpart of
   * `WebGL2Renderer._ensurePostProcessFbo()`. Creating these resources only inside `setSize`
   * broke any scene that enabled post-processing after the renderer had initialized.
   */
  private _reconcilePostProcess(): void {
    if (this.postProcessing.enabled) {
      if (!this._hdrFbo) {
        this._hdrFbo = this.gl.createFramebuffer()!;
        this._hdrTexture = this.gl.createTexture()!;
        this._hdrRenderBuffer = this.gl.createRenderbuffer()!;
      }

      const w = this.gl.canvas.width;
      const h = this.gl.canvas.height;

      if (w !== this._hdrW || h !== this._hdrH) {
        this._allocateHdrTarget(w, h);
      }

      this._postEffects ??= new GLPostEffects(this.gl, false, this.context.shaderRegistry);
    } else if (this._hdrFbo) {
      this._postEffects?.destroy();
      this._postEffects = undefined;
      this._postCtx = undefined;
      this.gl.deleteFramebuffer(this._hdrFbo);
      this.gl.deleteTexture(this._hdrTexture!);
      this.gl.deleteRenderbuffer(this._hdrRenderBuffer!);
      this._hdrFbo = undefined;
      this._hdrTexture = undefined;
      this._hdrRenderBuffer = undefined;
      this._hdrW = 0;
      this._hdrH = 0;
    }
  }

  /**
   * S3 DP-4A: WebGL1 keeps the honest no-op (ADR 0043). The GL1 post chain registers no temporal
   * history-blend pass (only Bloom/LightShafts/DoF) and occlusion culling is WebGPU-only, so there
   * is no state a camera teleport could invalidate. `SmallWorldMachine.notifyCameraTeleport()`
   * still runs the scene-wide `occlusionCulled` walk, which is a harmless no-op here since the flag
   * is never set on WebGL1.
   */
  public override notifyCameraTeleport(_scene: Scene): void {
    // Intentionally empty (honest tier no-op).
  }

  /** Only runs on creation or dimension change; callers must not invoke it per render. */
  private _allocateHdrTarget(w: number, h: number): void {
    const gl = this.gl;
    // Always use an 8-bit color target on WebGL1. Rendering to a HALF_FLOAT_OES texture
    // (via OES_texture_half_float + EXT_color_buffer_half_float) reports FRAMEBUFFER_COMPLETE
    // on some drivers (ANGLE/Metal, SwiftShader) yet silently drops every draw, leaving the
    // post pipeline black. The GL1 path is the legacy/low-quality fallback, so the reduced
    // HDR range of RGBA8 is an acceptable trade for a reliable result.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._hdrFbo!);
    gl.bindTexture(gl.TEXTURE_2D, this._hdrTexture ?? null);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this._hdrTexture ?? null,
      0,
    );

    gl.bindRenderbuffer(gl.RENDERBUFFER, this._hdrRenderBuffer ?? null);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_STENCIL, w, h);
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.DEPTH_STENCIL_ATTACHMENT,
      gl.RENDERBUFFER,
      this._hdrRenderBuffer ?? null,
    );

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (0 < w && 0 < h && status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(
        `WebGL1Renderer: HDR post-process framebuffer incomplete (status 0x${status.toString(16)}).`,
      );
    }
    this._hdrW = w;
    this._hdrH = h;
  }

  /**
   * Creates every GL object the renderer owns up front (default textures and the shared manager
   * layer). Shared by `initialize()` and the context-restore path, so a restored context ends up
   * in exactly the state a fresh one does.
   */
  private _createGpuResources(): void {
    this.gl.pixelStorei(this.gl.UNPACK_FLIP_Y_WEBGL, false);
    this.initDefaultTextures();
    this.gl.enable(this.gl.DEPTH_TEST);

    // Mount the shared GL manager layer (same classes as WebGL2Renderer) with the WebGL1
    // `glsl100` strategy: no global UBO, no TextureArray/compressed upload, NPOT sampling rules.
    this._geometry = new WebGLBufferManager(this.gl);
    this._textures = new WebGLTextureManager(
      this.gl,
      this._texCache,
      this.defaultTexture,
      this.defaultCubeTexture,
      { dialect: "glsl100", onMutateActiveUnit: (): void => this.invalidateActiveTextureUnit() },
    );
    this._programCache = new WebGLProgramCache(this.gl, this.context.shaderRegistry, {
      dialect: "glsl100",
    });
  }

  /** @inheritdoc */
  protected override onContextRestored(): void {
    // Re-arm registered field lanes FIRST (live-context VBO re-upload) so the first draw through
    // the pass hook after restore uses live handles, never one cycle stale.
    this._onFieldContextRestored();
    // Every handle created on the old context is dead: forget them (nothing to delete) and rebuild.
    this._texCache.clear();
    this._renderTargetFbos.clear();
    this._renderTargetDepthBuffers.clear();
    this._renderTargetCubeFbos.clear();
    this._renderTargetCubeDepthBuffers.clear();
    this._instanceBuffers.resetOnContextRestored();
    this._morphEntries.clear();
    this._hdrFbo = undefined;
    this._hdrTexture = undefined;
    this._hdrRenderBuffer = undefined;
    this._hdrW = 0;
    this._hdrH = 0;
    this._postEffects = undefined;
    this._postCtx = undefined;
    this._opaqueTexture = undefined;
    this._instancedArraysExt = this.gl.getExtension("ANGLE_instanced_arrays");
    // Screen-space derivatives for geometric specular anti-aliasing (ADR 0051); the shaders fall back
    // to the unfiltered roughness when the extension is missing.
    this.gl.getExtension("OES_standard_derivatives");
    // 32-bit mesh indices (e.g. Draco-decoded meshes over 65535 vertices) need this extension on
    // WebGL1; without it every `drawElements(UNSIGNED_INT)` raises INVALID_ENUM.
    this._elementIndexUintExt = this.gl.getExtension("OES_element_index_uint");
    this._createGpuResources();
    this._reconcilePostProcess();
  }

  /**
   * Uploads the frame's point / spot / area lights into the glsl100 light uniform arrays. WebGL1
   * has no clustering (docs/adr/0007-clustered-lighting-webgl2-webgpu-only.md) and only a handful
   * of uniform slots, so exceeding a limit fails fast.
   */
  /**
   * @inheritdoc — glsl100 field draw loop (ADR 0059 CPU-cell lane, option (i)). WebGL1 has no
   * shadow maps, so only the `opaque` pass runs (the dual hooks are WebGL2-only). Same single
   * static record VBO + BYTE-OFFSET rebinding as GL2, plus the unpacked pose companion VBO
   * (yaw/scale as two f32 per record, the frozen contract's WebGL1 mapping); instancing runs
   * through `ANGLE_instanced_arrays` and FAILS CLOSED (warn once, skip the field — never a
   * broken frame) when the extension is absent. 32-bit indexed meshes without
   * `OES_element_index_uint` are skipped with the same one-time warning as the standard path.
   */
  protected override _drawCpuIndirectSource(
    field: InstanceFieldGL,
    source: CpuIndirectDrawSource,
    pass: InstanceFieldDrawPass,
    ctx: InstanceFieldDrawContext,
  ): void {
    if (pass !== "opaque" || source.commands.length === 0) return;
    const gl = this.gl;
    const instanceVbo = field.instanceVbo;
    const companionVbo = field.gl1CompanionVbo;
    if (!instanceVbo || !companionVbo) return;
    const ext = this._instancedArraysExt;
    if (!ext) {
      if (!this._warnedNoInstancedArrays) {
        console.warn(
          "[WebGL1Renderer] ANGLE_instanced_arrays not supported by this device -- InstanceField " +
            "draws are skipped (fail-closed, ADR 0043).",
        );
        this._warnedNoInstancedArrays = true;
      }
      return;
    }

    let currentProgram: WebGLProgramCacheEntry | undefined;
    for (const cmd of source.commands) {
      const mesh = field.getGeometry(cmd.geometrySlot);
      if (!mesh) continue;
      const material = field.getMaterial(cmd.materialSlot);
      if (!material) continue;
      const manifest = material.material.getRenderManifest();

      const cache = this._programCache.getProgram(
        manifest.shaderId,
        false,
        this._buildFieldShaderFlags(manifest, ctx.scene),
      );
      if (cache !== currentProgram) {
        gl.useProgram(cache.prog);
        currentProgram = cache;
        this._bindFieldGlobalUniforms(cache, ctx);
      }

      const texToken = field.getMaterialToken(cmd.materialSlot);
      if (texToken) {
        this._textures.acquireTextures(
          texToken,
          manifest.textures,
          this._textures.textureSetVersion(manifest.textures),
        );
      }
      this._bindMaterialState(manifest.state);
      this._bindGenericMaterialProperties(cache.uniforms, manifest.properties, true);
      this._bindFieldTextures(cache, manifest, ctx.scene);

      mesh.bind(
        cache.attributes.get("a_position")!,
        cache.attributes.get("a_normal")!,
        cache.attributes.get("a_uv")!,
        cache.attributes.get("a_tangent")!,
        -1,
        -1,
        cache.attributes.get("a_color")!,
        undefined,
        undefined,
        undefined,
        cache.attributes.get("a_uv1") ?? -1,
      );

      const posLoc = cache.attributes.get("a_instancePos");
      const yawLoc = cache.attributes.get("a_instanceYaw");
      const scaleLoc = cache.attributes.get("a_instanceScale");
      if (
        posLoc === undefined ||
        posLoc < 0 ||
        yawLoc === undefined ||
        yawLoc < 0 ||
        scaleLoc === undefined ||
        scaleLoc < 0
      ) {
        continue;
      }

      // Record positions: bytes 0..11 as one vec3 (byte offset per command, like GL2).
      gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo);
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(
        posLoc,
        3,
        gl.FLOAT,
        false,
        INSTANCE_RECORD_BYTES,
        cmd.instanceAttrByteOffset,
      );
      ext.vertexAttribDivisorANGLE(posLoc, 1);
      // Unpacked pose companion (yaw, scale as two f32; stride 8, offset per record index).
      gl.bindBuffer(gl.ARRAY_BUFFER, companionVbo);
      gl.enableVertexAttribArray(yawLoc);
      gl.vertexAttribPointer(yawLoc, 1, gl.FLOAT, false, 8, cmd.instanceBase * 8);
      ext.vertexAttribDivisorANGLE(yawLoc, 1);
      gl.enableVertexAttribArray(scaleLoc);
      gl.vertexAttribPointer(scaleLoc, 1, gl.FLOAT, false, 8, cmd.instanceBase * 8 + 4);
      ext.vertexAttribDivisorANGLE(scaleLoc, 1);

      // ADR 0043 honest fallback layered onto the field lane: without OES_element_index_uint a
      // 32-bit-indexed field mesh cannot be drawn (INVALID_ENUM per draw).
      if (mesh.isIndexed && mesh.indexType === gl.UNSIGNED_INT && !this._elementIndexUintExt) {
        if (!this._warnedNoElementIndexUint) {
          console.warn(
            "[WebGL1Renderer] OES_element_index_uint not supported by this device -- 32-bit " +
              "indexed InstanceField meshes (>65535 vertices) will not be drawn.",
          );
          this._warnedNoElementIndexUint = true;
        }
      } else if (mesh.isIndexed) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ebo ?? null);
        ext.drawElementsInstancedANGLE(
          gl.TRIANGLES,
          mesh.count,
          mesh.indexType,
          0,
          cmd.instanceCount,
        );
      } else {
        ext.drawArraysInstancedANGLE(gl.TRIANGLES, 0, mesh.count, cmd.instanceCount);
      }

      // Divisor + array reset always runs (also on the OES skip exit).
      ext.vertexAttribDivisorANGLE(posLoc, 0);
      gl.disableVertexAttribArray(posLoc);
      ext.vertexAttribDivisorANGLE(yawLoc, 0);
      gl.disableVertexAttribArray(yawLoc);
      ext.vertexAttribDivisorANGLE(scaleLoc, 0);
      gl.disableVertexAttribArray(scaleLoc);
    }
  }

  /**
   * Shader-variant flags of ONE field material's WebGL1 program. glsl100 has no normal buffer, no
   * EVSM and no instance-matrix variant for the pose (see `_buildGlsl100`): manifest flags, the
   * scene BRDF LUT upgrade, and `INSTANCE_FIELD`. `TEXTURE_ARRAY` is stripped like on GL2 (no
   * `v_texIndex` output under `USE_INSTANCE_FIELD`).
   *
   * Cached per committed `manifest.flags` array reference (immutable-while-published contract)
   * with a quality/BRDF bit tag check; hit returns the SAME cached array (WebGLProgramCache only
   * reads it and copies on miss), keeping the per-command field draw allocation-free. WeakMap
   * keying drops the entry with the committed array, so dynamically toggled materials never leak.
   */
  private _buildFieldShaderFlags(manifest: RenderManifest, scene: Scene | undefined): string[] {
    const committed = manifest.flags;
    const brdf = !!scene?.brdfLUT && !!manifest.textures?.["u_envMap"];
    const tag = (this._quality.disableTextures ? 1 : 0) | (brdf ? 2 : 0);
    const cached = committed ? this._fieldFlagsCache.get(committed) : undefined;
    if (cached && cached.tag === tag) return cached.flags;
    const flags = [...(resolveManifestFlags(committed, this._quality.disableTextures) ?? [])];
    const ta = flags.indexOf(ShaderFlag.TEXTURE_ARRAY);
    if (ta >= 0) flags.splice(ta, 1);
    if (brdf) flags.push(ShaderFlag.BRDF_LUT);
    flags.push(ShaderFlag.INSTANCE_FIELD);
    if (committed) this._fieldFlagsCache.set(committed, { flags, tag });
    return flags;
  }

  /** Per-program global (non-material) uniforms glsl100 binds manually — no UBO on WebGL1. */
  private _bindFieldGlobalUniforms(
    cache: WebGLProgramCacheEntry,
    ctx: InstanceFieldDrawContext,
  ): void {
    const gl = this.gl;
    const u = cache.uniforms;
    const vp = ctx.vp;
    const camPos = ctx.camPos;
    const lights = ctx.lights;
    if (vp) {
      const uVp = u.get("u_vp");
      if (uVp) gl.uniformMatrix4fv(uVp, false, vp);
    }
    if (camPos) {
      const uViewPos = u.get("u_viewPos");
      if (uViewPos) gl.uniform3f(uViewPos, camPos.x, camPos.y, camPos.z);
    }
    if (lights) {
      const uAmbientColor = u.get("u_ambientColor");
      if (uAmbientColor)
        gl.uniform3f(
          uAmbientColor,
          lights.aCol.r * lights.aIntensity,
          lights.aCol.g * lights.aIntensity,
          lights.aCol.b * lights.aIntensity,
        );
      const uAmbientGround = u.get("u_ambientGround");
      if (uAmbientGround) {
        const groundCol = lights.aGroundCol ?? lights.aCol;
        gl.uniform3f(
          uAmbientGround,
          groundCol.r * lights.aIntensity,
          groundCol.g * lights.aIntensity,
          groundCol.b * lights.aIntensity,
        );
      }
      const uDirLightColor = u.get("u_dirLightColor");
      if (uDirLightColor)
        gl.uniform3f(
          uDirLightColor,
          lights.dCol.r * lights.dIntensity,
          lights.dCol.g * lights.dIntensity,
          lights.dCol.b * lights.dIntensity,
        );
      const uDirLightDir = u.get("u_dirLightDir");
      if (uDirLightDir) gl.uniform3f(uDirLightDir, lights.dDir.x, lights.dDir.y, lights.dDir.z);
      this._bindLights(u, cache, lights);
    }
    const uEnvIntensity = u.get("u_envIntensity");
    if (uEnvIntensity) gl.uniform1f(uEnvIntensity, ctx.scene?.environmentIntensity ?? 0);
    const uExposure = u.get("u_exposure");
    if (uExposure)
      gl.uniform1f(uExposure, this.postProcessing.enabled ? 1.0 : (this._quality.exposure ?? 1.0));
    const uToneMappingMode = u.get("u_toneMappingMode");
    if (uToneMappingMode) gl.uniform1f(uToneMappingMode, this.forwardToneMapping);
    const uToneMappingWhite = u.get("u_toneMappingWhite");
    if (uToneMappingWhite) gl.uniform1f(uToneMappingWhite, this.forwardToneMappingWhitePoint);
    this._bindFogUniforms(u, ctx.scene?.fog);
  }

  /** Binds the field material's textures onto the program's sampler units (glsl100 layout) --
   * mirror of `_renderSubgroup`'s inline texture loop, including the `u_brdfLUT` scene override
   * and the normal-map fallback. */
  private _bindFieldTextures(
    cache: WebGLProgramCacheEntry,
    manifest: RenderManifest,
    scene: Scene | undefined,
  ): void {
    const u = cache.uniforms;
    const texs = manifest.textures;
    for (const [uniformName, unit] of cache.samplerUnits) {
      const loc = u.get(uniformName);
      if (!loc || !this._isTextureUnitAvailable(unit, uniformName)) continue;
      this.setActiveTexture(unit);
      if (this.gl.SAMPLER_CUBE === cache.samplerTypes.get(uniformName)) {
        const ct = texs[uniformName] as CubeTexture;
        const tex = ct
          ? this._textures.getWebGLCubeTexture(ct, this._quality)
          : this.defaultCubeTexture;
        this.bindTextureUnit(unit, this.gl.TEXTURE_CUBE_MAP, tex);
      } else {
        const t = (uniformName === "u_brdfLUT" ? scene?.brdfLUT : texs[uniformName]) as Texture;
        let fallback: WebGLTexture = this.defaultTexture;
        if (uniformName === "u_normalMap") fallback = this.defaultNormalMap;
        else if (uniformName === "u_opaqueMap")
          fallback = this._opaqueTexture ?? this.defaultTexture;
        const tex = t ? this._textures.getWebGLTexture(t, this._quality) : fallback;
        this.bindTextureUnit(unit, this.gl.TEXTURE_2D, tex);
      }
    }
  }

  private _bindLights(
    u: Map<string, WebGLUniformLocation | undefined>,
    cache: WebGLProgramCacheEntry,
    lights: LightDataInterface,
  ): void {
    // --- Bind Lights ---
    // WebGL1 has no clustering (see docs/adr/0007-clustered-lighting-webgl2-webgpu-only.md) and only
    // has 16 uniform slots -- fail-fast if more than 16 are supplied.
    if (lights.pLights.length > 16) {
      throw new Error(
        `[WebGL1Renderer] Point light count exceeds limit of 16: ${lights.pLights.length}`,
      );
    }
    const numPointLights = lights.pLights.length;
    const uNumPointLights = u.get("u_numPointLights");
    if (uNumPointLights) this.gl.uniform1i(uNumPointLights, numPointLights);
    for (let i = 0; i < numPointLights; i++) {
      const pl = lights.pLights[i]!;
      const loc = cache.pointLightLocs[i];
      if (loc?.pos)
        this.gl.uniform3f(
          loc.pos,
          pl.worldMatrix.data[12]!,
          pl.worldMatrix.data[13]!,
          pl.worldMatrix.data[14]!,
        );
      if (loc?.col)
        this.gl.uniform3f(
          loc.col,
          pl.linearColor.r * pl.intensity,
          pl.linearColor.g * pl.intensity,
          pl.linearColor.b * pl.intensity,
        );
      if (loc?.distance) this.gl.uniform1f(loc.distance, pl.distance);
      if (loc?.decay) this.gl.uniform1f(loc.decay, pl.decay);
    }

    // Spot lights: the glsl100 shaders (Phong + glass) loop over them, but nothing used to upload
    // the uniforms, so `u_numSpotLights` stayed 0 and every spot light was silently ignored.
    if (lights.sLights.length > 16) {
      throw new Error(
        `[WebGL1Renderer] Spot light count exceeds limit of 16: ${lights.sLights.length}`,
      );
    }
    const numSpotLights = lights.sLights.length;
    const uNumSpotLights = u.get("u_numSpotLights");
    if (uNumSpotLights) this.gl.uniform1i(uNumSpotLights, numSpotLights);
    for (let i = 0; i < numSpotLights; i++) {
      const sl = lights.sLights[i]!;
      const loc = cache.spotLightLocs[i];
      const m = sl.worldMatrix.data;
      if (loc?.pos) this.gl.uniform3f(loc.pos, m[12]!, m[13]!, m[14]!);
      if (loc?.dir) {
        // Normalised here (the shader normalises again, but a zero vector must never reach it).
        const d = sl.direction;
        const len = Math.hypot(d.x, d.y, d.z) || 1;
        this.gl.uniform3f(loc.dir, d.x / len, d.y / len, d.z / len);
      }
      if (loc?.col) {
        this.gl.uniform3f(
          loc.col,
          sl.linearColor.r * sl.intensity,
          sl.linearColor.g * sl.intensity,
          sl.linearColor.b * sl.intensity,
        );
      }
      if (loc?.params) {
        this.gl.uniform4f(
          loc.params,
          Math.cos(sl.angle),
          Math.cos(sl.angle * (1.0 - sl.penumbra)),
          sl.distance,
          sl.decay,
        );
      }
    }

    // Area lights (max 4): same layout the WebGPU writer packs (right/up/normal = matrix columns).
    if (lights.aLights.length > 4) {
      throw new Error(
        `[WebGL1Renderer] Area light count exceeds limit of 4: ${lights.aLights.length}`,
      );
    }
    const numAreaLights = lights.aLights.length;
    const uNumAreaLights = u.get("u_numAreaLights");
    if (uNumAreaLights) this.gl.uniform1i(uNumAreaLights, numAreaLights);
    for (let i = 0; i < numAreaLights; i++) {
      const al = lights.aLights[i]!;
      const loc = cache.areaLightLocs[i];
      const m = al.worldMatrix.data;
      if (loc?.pos) this.gl.uniform3f(loc.pos, m[12]!, m[13]!, m[14]!);
      if (loc?.col) {
        this.gl.uniform3f(
          loc.col,
          al.linearColor.r * al.intensity,
          al.linearColor.g * al.intensity,
          al.linearColor.b * al.intensity,
        );
      }
      if (loc?.right) this.gl.uniform3f(loc.right, m[0]!, m[1]!, m[2]!);
      if (loc?.up) this.gl.uniform3f(loc.up, m[4]!, m[5]!, m[6]!);
      if (loc?.normal) this.gl.uniform3f(loc.normal, m[8]!, m[9]!, m[10]!);
      if (loc?.size) this.gl.uniform2f(loc.size, al.width / 2, al.height / 2);
      // G06: area range windowing. distance = 0 (default) means infinite -- the shader keeps the
      // legacy inverse fallback for that case, so authoring a finite distance now actually clips
      // the light instead of being silently ignored (was dead data before).
      if (loc?.params) this.gl.uniform2f(loc.params, al.distance, al.decay);
    }
  }

  /** @inheritdoc */
  public releaseRenderTarget(target: RenderTarget | RenderTargetCube): void {
    if (target instanceof RenderTargetCube) {
      const fbo = this._renderTargetCubeFbos.get(target);
      if (fbo) this.gl.deleteFramebuffer(fbo);
      const depth = this._renderTargetCubeDepthBuffers.get(target);
      if (depth) this.gl.deleteRenderbuffer(depth);
      this._renderTargetCubeFbos.delete(target);
      this._renderTargetCubeDepthBuffers.delete(target);
      this._textures.deleteCubeTexture(target);
    } else {
      const fbo = this._renderTargetFbos.get(target);
      if (fbo) this.gl.deleteFramebuffer(fbo);
      const depth = this._renderTargetDepthBuffers.get(target);
      if (depth) this.gl.deleteRenderbuffer(depth);
      const tex = this._texCache.get(target);
      if (tex) this.gl.deleteTexture(tex);
      this._renderTargetFbos.delete(target);
      this._renderTargetDepthBuffers.delete(target);
      this._textures.unregisterTexture(target);
    }
    target.isLoaded = false;
  }

  /** @inheritdoc */
  protected override _prepareFrameRenderResources(
    _scene: Scene,
    renderList: RenderList,
    _lights: LightDataInterface,
  ): void {
    const gl = this.gl;
    const batches = renderList.opaqueBatches;
    for (let i = 0; i < batches.length; i++) {
      const objs = batches[i]!.objects;
      for (let j = 0; j < objs.length; j++) {
        this._updateMorphEntry(gl, objs[j]!);
      }
    }
    const transparent = renderList.transparent;
    for (let i = 0; i < transparent.length; i++) {
      this._updateMorphEntry(gl, transparent[i]!);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private _updateMorphEntry(gl: WebGLRenderingContext, obj: Object3D): void {
    const geo = obj.geometry;
    if (!geo || !geo.morphTargets || geo.morphTargets.length === 0 || isInstancedMesh(obj)) {
      if (this._morphEntries.has(obj)) this._releaseMorphEntry(gl, obj);
      return;
    }

    const vertexCount = Math.floor(geo.vertices.length / 3);
    if (vertexCount === 0) return;

    const existing = this._morphEntries.get(obj);
    const influences = obj.morphTargetInfluences;
    const hasActive = MorphTargetBlender.hasActiveWeights(influences);

    if (!existing && !hasActive) return;

    let entry = existing;
    if (!entry || entry.geo !== geo) {
      if (entry) this._releaseMorphEntry(gl, obj);
      if (!hasActive) return;

      const hasNormals = (geo.normals?.length ?? 0) >= vertexCount * 3;
      const hasTangents = (geo.tangents?.length ?? 0) >= vertexCount * 4;

      const vbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, vertexCount * 12, gl.DYNAMIC_DRAW);

      let nbo: WebGLBuffer | undefined;
      if (hasNormals) {
        nbo = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, nbo);
        gl.bufferData(gl.ARRAY_BUFFER, vertexCount * 12, gl.DYNAMIC_DRAW);
      }

      let tanbo: WebGLBuffer | undefined;
      if (hasTangents) {
        tanbo = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, tanbo);
        gl.bufferData(gl.ARRAY_BUFFER, vertexCount * 16, gl.DYNAMIC_DRAW);
      }

      const targetCount = geo.morphTargets.length;
      const cachedWeights = new Float32Array(targetCount);
      cachedWeights.fill(NaN);

      entry = {
        geo,
        vbo,
        nbo,
        tanbo,
        cpuOut: {
          positions: new Float32Array(vertexCount * 3),
          normals: hasNormals ? new Float32Array(vertexCount * 3) : undefined,
          tangents: hasTangents ? new Float32Array(vertexCount * 4) : undefined,
        },
        cachedWeights,
        hasComputedOnce: false,
      };
      this._morphEntries.set(obj, entry);
    }

    const targetCount = geo.morphTargets.length;
    if (
      entry.hasComputedOnce &&
      !MorphTargetBlender.weightsDiffer(influences, entry.cachedWeights, targetCount)
    ) {
      return;
    }

    for (let t = 0; t < targetCount; t++) {
      entry.cachedWeights[t] = influences && t < influences.length ? influences[t]! : 0;
    }

    MorphTargetBlender.blend(geo, entry.cachedWeights, entry.cpuOut);

    gl.bindBuffer(gl.ARRAY_BUFFER, entry.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, entry.cpuOut.positions);
    if (entry.nbo && entry.cpuOut.normals) {
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.nbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, entry.cpuOut.normals);
    }
    if (entry.tanbo && entry.cpuOut.tangents) {
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.tanbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, entry.cpuOut.tangents);
    }
    entry.hasComputedOnce = true;
  }

  private _releaseMorphEntry(gl: WebGLRenderingContext, obj: Object3D): void {
    const entry = this._morphEntries.get(obj);
    if (!entry) return;
    this._morphEntries.delete(obj);
    gl.deleteBuffer(entry.vbo);
    if (entry.nbo) gl.deleteBuffer(entry.nbo);
    if (entry.tanbo) gl.deleteBuffer(entry.tanbo);
  }

  /** @inheritdoc */
  protected override releaseFieldResources(field: InstanceFieldGL): void {
    const count = field.materialCount;
    for (let i = 0; i < count; i++) {
      const token = field.getMaterialToken(i);
      if (token) this._textures.releaseObjectTextures(token);
    }
  }

  /** @inheritdoc */
  protected override releaseObjectResources(obj: Object3D): void {
    this._geometry.releaseGeometryFor(obj);
    this._programCache.releaseObjectProgram(obj);
    this._textures.releaseObjectTextures(obj);
    this._releaseMorphEntry(this.gl, obj);
    if (isInstancedMesh(obj)) this._instanceBuffers.release(this.gl, obj);
  }

  /** @inheritdoc */
  public override destroy(): void {
    this.uninstallContextLossHandling();
    const gl = this.gl;
    if (gl) {
      this._instanceBuffers.destroy(gl);
      for (const entry of this._morphEntries.values()) {
        gl.deleteBuffer(entry.vbo);
        if (entry.nbo) gl.deleteBuffer(entry.nbo);
        if (entry.tanbo) gl.deleteBuffer(entry.tanbo);
      }
      this._morphEntries.clear();
      this._programCache?.dispose();
      this._textures?.dispose();
      this._geometry?.dispose();
      for (const fbo of this._renderTargetFbos.values()) gl.deleteFramebuffer(fbo);
      for (const rb of this._renderTargetDepthBuffers.values()) gl.deleteRenderbuffer(rb);
      if (this._hdrFbo) gl.deleteFramebuffer(this._hdrFbo);
      if (this._hdrTexture) gl.deleteTexture(this._hdrTexture);
      if (this._hdrRenderBuffer) gl.deleteRenderbuffer(this._hdrRenderBuffer);
      for (const fbo of this._renderTargetCubeFbos.values()) gl.deleteFramebuffer(fbo);
      for (const rb of this._renderTargetCubeDepthBuffers.values()) gl.deleteRenderbuffer(rb);
      if (this._opaqueTexture) gl.deleteTexture(this._opaqueTexture);
      this._opaqueTexture = undefined;
      this._postEffects?.destroy();
    }

    this._morphEntries.clear();
    this._renderTargetCubeFbos.clear();
    this._renderTargetCubeDepthBuffers.clear();
    this._renderTargetFbos.clear();
    this._renderTargetDepthBuffers.clear();
    this._hdrFbo = undefined;
    this._hdrTexture = undefined;
    this._hdrRenderBuffer = undefined;
    this._postEffects = undefined;
    this._postCtx = undefined;

    super.destroy();
  }
}
