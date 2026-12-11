import FULLSCREEN_VERT_WGSL from "../post/shaders/PostProcess.vert.wgsl?raw";
import POST_PROCESS_FRAG_WGSL from "../post/shaders/PostProcess.frag.wgsl?raw";
import type { Scene } from "../../core/index.js";
import { GpuTimingSlot } from "../WebGPU/managers/GpuTimer.js";
import type { WebGPURenderer } from "../WebGPU/index.js";
import type { RenderPass } from "../index.js";
import type { Vector3D } from "../../math/index.js";
import { TextureFilter, TextureWrap, Topology, ToneMappingMode } from "../../enums/index.js";
import {
  POST_PROCESS_DYNUNIFORM_FLOATS,
  packPostProcessNeutralUniforms,
} from "../post/PostProcessDynUniforms.js";
import type { PostEffectBundle } from "../post/PostEffectBundle.js";
import { createEmptyBundle, decodeBundleInto } from "../post/PostEffectBundle.js";
import { PostEffectPipelineGate } from "../post/PostEffectPipelineGate.js";
import type { Lut3D } from "../../core/textures/Lut3D.js";
import type { LutGradingElement } from "../post/elements/LutGradingElement.js";

/**
 * Full-screen post-processing pass (Uber-Shader).
 * Reads the HDR render texture and writes tone-mapped, gamma-corrected output
 * directly to the swap-chain (canvas). No intermediate ping-pong copies.
 *
 * ── Forward-Pass / Post-Pass tonemapping contract ────────────────────────────────────────────
 * The WebGPU forward pass deliberately sets global.gamma = 1.0 and global.exposure = 1.0 when
 * PostProcessing is enabled. This disables the Reinhard guard inside lighting_pbr.wgsl so that
 * the forward pass writes raw linear-HDR values into the render target — tonemapping and exposure
 * are owned exclusively by this PostProcess pass.
 *
 * Consequence: if no ToneMappingElement is configured, this pass MUST still apply a tonemapper.
 * Without one the output is raw HDR × exposure = no tone curve = visibly dark / flat scene.
 * The u_toneMappingMode injection in _buildPipeline() defaults to ToneMappingMode.DEFAULT (with
 * exposure 1.0 / gamma 2.2 packed in execute()) -- the exact same fallback as the WebGL2 post pass
 * (WP-C2 parity), so a disabled/absent tone-mapping element cannot diverge between tiers.
 *
 * ⚠️  Never add Reinhard or ACES to a WebGPU forward-pass shader without checking whether
 *     PostProcessing is active. If it is, the forward pass must NOT tonemap (double-tonemapping
 *     produces a systematically darker scene). See WebGPURenderer.ts for where gamma/exposure
 *     are set to 1.0 and the full explanation of the two-pass pipeline.
 */
export class PostProcessPass implements RenderPass {
  public name = "PostProcessPass";

  private _pipeline: GPURenderPipeline | undefined = undefined;
  private _bindGroup?: GPUBindGroup;
  private _uniformBuffer?: GPUBuffer;
  private _sampler?: GPUSampler;
  /** 52 floats (208 bytes): DynUniforms in PostProcess.frag.wgsl -- time + the continuous tuning
   * parameters (incl. color grading, gravitational lensing, flash & light shafts), packed as 13x vec4f.
   * Elements write their own slices via `packUniforms`; the identity baseline is seeded once. */
  private _uniformData: Float32Array = new Float32Array(POST_PROCESS_DYNUNIFORM_FLOATS);
  private _builtTextureView?: GPUTextureView;
  private _builtBloomTextureView?: GPUTextureView;
  private _builtHbaoTextureView?: GPUTextureView;
  private _builtShaftsTextureView?: GPUTextureView;
  private _builtVolumetricFogTextureView?: GPUTextureView;
  private _builtAutoExposureView?: GPUTextureView;
  private _builtLutView?: GPUTextureView;
  private _builtContactShadowsTextureView?: GPUTextureView;
  /** Signature of the most recently REQUESTED pipeline build (may still be validating). */
  private _requestedSignature?: string;
  /** Monotonic build id: a validation verdict for a superseded build is dropped. */
  private _buildSerial: number = 0;
  private _safeFallbackRequested: boolean = false;
  /** Reused per frame (zero allocation): the decoded effect bundle. */
  private readonly _bundle: PostEffectBundle = createEmptyBundle();
  /** Neutral 1x1 (0,0,0,1) stand-in for fog/shafts/bloom: additive 0 radiance, fog transmittance 1. */
  private _blackTexture: GPUTexture | undefined = undefined;
  private _blackTextureView: GPUTextureView | undefined = undefined;
  /** Neutral 1x1x1 identity 3D LUT stand-in for the post pass. */
  private _identityLutTexture: GPUTexture | undefined = undefined;
  private _identityLutView: GPUTextureView | undefined = undefined;
  private readonly _lutTextures: Map<
    Lut3D,
    { texture: GPUTexture; view: GPUTextureView; size: number }
  > = new Map();

  constructor() {
    // Identity baseline. The group registers every effect by default, so element slices are
    // overwritten every frame; this only prevents stale data if an element type is absent.
    packPostProcessNeutralUniforms(this._uniformData, 0);
  }

  private _computeSignature(filterMode: number, e: PostEffectBundle): string {
    // Only structural flags/modes -- these gate real WGSL code paths (branch taken, sample
    // count) and require a shader rebuild. Continuous tuning values (exposure, vignette
    // offset/darkness/roundness, grain intensity, bloom intensity/color, grading
    // contrast/saturation/temperature/tint/lift/gamma/gain, quantize steps, outline
    // thickness/sensitivity/color, flash color/intensity) live in the per-frame DynUniforms
    // buffer instead (see execute()) and deliberately do NOT appear here -- tuning them must
    // never rebuild. The element's structuralKey() owns what forces a rebuild.
    return [
      filterMode,
      e.tm ? e.tm.structuralKey() : "0|0",
      e.vig ? e.vig.structuralKey() : "0",
      e.grain ? e.grain.structuralKey() : "0",
      e.bloom ? e.bloom.structuralKey() : "0",
      e.grade ? e.grade.structuralKey() : "0",
      e.quant ? e.quant.structuralKey() : "0",
      e.hbao ? e.hbao.structuralKey() : "0",
      e.shafts ? e.shafts.structuralKey() : "0",
      e.volFog ? e.volFog.structuralKey() : "0",
      e.outline ? e.outline.structuralKey() : "0",
      e.flash ? e.flash.structuralKey() : "0",
      e.lutGrading ? e.lutGrading.structuralKey() : "0|0",
      e.contactShadows ? e.contactShadows.structuralKey() : "0|16",
    ].join("|");
  }

  /** Replaces a WGSL compile-time constant, failing loudly instead of silently becoming a no-op
   * when the PostProcess.frag.wgsl source drifts from what the pass expects. */
  private _replaceConst(code: string, pattern: string, replacement: string): string {
    if (!code.includes(pattern)) {
      throw new Error(
        `PostProcessPass: WGSL constant '${pattern}' not found in PostProcess.frag.wgsl -- the shader drifted from the pass; update one or the other.`,
      );
    }
    return code.replace(pattern, replacement);
  }

  private _bgl?: GPUBindGroupLayout;
  private _pipelineLayout?: GPUPipelineLayout;

  private _ensureResources(device: GPUDevice): void {
    this._sampler ??= device.createSampler({
      minFilter: TextureFilter.LINEAR,
      magFilter: TextureFilter.LINEAR,
      addressModeU: TextureWrap.CLAMP_TO_EDGE,
      addressModeV: TextureWrap.CLAMP_TO_EDGE,
    });

    this._uniformBuffer ??= device.createBuffer({
      size: 208, // DynUniforms: 13 x vec4f
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this._bgl ??= device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        {
          binding: 8,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "float", viewDimension: "3d" },
        },
        {
          binding: 9,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "float" },
        },
      ],
    });

    this._pipelineLayout ??= device.createPipelineLayout({ bindGroupLayouts: [this._bgl] });
  }

  /**
   * Lazily compiles or rebuilds the render pipeline when structural shader settings change.
   */
  private _buildPipeline(renderer: WebGPURenderer, filterMode: number, e: PostEffectBundle): void {
    const device = renderer.gpuDevice!;
    this._ensureResources(device);

    const vertModule = device.createShaderModule({ code: FULLSCREEN_VERT_WGSL });
    let assembledFrag = renderer.context.shaderRegistry.assemble(POST_PROCESS_FRAG_WGSL, "wgsl");

    const tmEnabled = e.tm && e.tm.enabled;
    const vigEnabled = e.vig && e.vig.enabled;
    const grainEnabled = e.grain && e.grain.enabled;
    const bloomEnabled = e.bloom && e.bloom.enabled;
    const gradeEnabled = e.grade && e.grade.enabled;
    const quantEnabled = e.quant && e.quant.enabled;
    const hbaoEnabled = e.hbao && e.hbao.enabled;
    const shaftsEnabled = e.shafts && e.shafts.enabled;
    const outlineEnabled = e.outline && e.outline.enabled;
    const flashEnabled = e.flash && e.flash.enabled;
    const volFogEnabled = e.volFog && e.volFog.enabled;
    const lutEnabled = e.lutGrading && e.lutGrading.enabled && e.lutGrading.lut !== null;
    const lutSize = e.lutGrading && e.lutGrading.lut ? e.lutGrading.lut.size : 32;
    const contactShadowsEnabled = e.contactShadows && e.contactShadows.enabled;

    // Inject only STRUCTURAL parameters as WGSL constants -- these gate real code paths (branch
    // taken, sample count), so changing them legitimately needs a rebuild. Continuous tuning
    // values (exposure, vignette/grain/bloom/quantize/outline numeric params) no longer appear
    // here at all -- they're written every frame into DynUniforms instead (see execute()).
    // _replaceConst() throws when the WGSL no longer contains the constant, so a shader edit
    // can never silently disable an effect. The table keeps the injected strings byte-identical
    // to the former sequential calls.
    const constInjections: [string, string][] = [
      // Default to ToneMappingMode.DEFAULT when no ToneMappingElement is enabled -- matches GL2
      // (identical WP-C2 fallback), so the disabled/absent-tone-mapping tier outputs stay byte-
      // identical in curve and encoding. Without a tonemapper the post pass would output raw
      // HDR * exposure with no tone curve, producing a visibly darker/flat result.
      [
        "const u_toneMappingMode: u32 = 0u;",
        `const u_toneMappingMode: u32 = ${tmEnabled ? e.tm!.mode : ToneMappingMode.DEFAULT}u;`,
      ],
      [
        "const u_toneMappingWhite: f32 = 4.0;",
        `const u_toneMappingWhite: f32 = ${(tmEnabled ? e.tm!.whitePoint : 4.0).toFixed(6)};`,
      ],
      [
        "const u_vignetteEnabled: u32 = 0u;",
        `const u_vignetteEnabled: u32 = ${vigEnabled ? 1 : 0}u;`,
      ],
      ["const u_grainEnabled: u32 = 0u;", `const u_grainEnabled: u32 = ${grainEnabled ? 1 : 0}u;`],
      [
        "const u_colorGradingEnabled: u32 = 0u;",
        `const u_colorGradingEnabled: u32 = ${gradeEnabled ? 1 : 0}u;`,
      ],
      [
        "const u_lutGradingEnabled: u32 = 0u;",
        `const u_lutGradingEnabled: u32 = ${lutEnabled ? 1 : 0}u;`,
      ],
      ["const u_lutSize: f32 = 32.0;", `const u_lutSize: f32 = ${lutSize.toFixed(1)};`],
      ["const u_bloomEnabled: u32 = 0u;", `const u_bloomEnabled: u32 = ${bloomEnabled ? 1 : 0}u;`],
      [
        "const u_quantizeEnabled: u32 = 0u;",
        `const u_quantizeEnabled: u32 = ${quantEnabled ? 1 : 0}u;`,
      ],
      ["const u_hbaoEnabled: u32 = 0u;", `const u_hbaoEnabled: u32 = ${hbaoEnabled ? 1 : 0}u;`],
      [
        "const u_contactShadowsEnabled: u32 = 0u;",
        `const u_contactShadowsEnabled: u32 = ${contactShadowsEnabled ? 1 : 0}u;`,
      ],
      [
        "const u_lightShaftsEnabled: u32 = 0u;",
        `const u_lightShaftsEnabled: u32 = ${shaftsEnabled ? 1 : 0}u;`,
      ],
      [
        "const u_volumetricFogEnabled: u32 = 0u;",
        `const u_volumetricFogEnabled: u32 = ${volFogEnabled ? 1 : 0}u;`,
      ],
      [
        "const u_outlineEnabled: u32 = 0u;",
        `const u_outlineEnabled: u32 = ${outlineEnabled ? 1 : 0}u;`,
      ],
      ["const u_flashEnabled: u32 = 0u;", `const u_flashEnabled: u32 = ${flashEnabled ? 1 : 0}u;`],
      ["const u_filterMode: u32 = 0u;", `const u_filterMode: u32 = ${filterMode}u;`],
    ];
    for (const [pattern, replacement] of constInjections) {
      assembledFrag = this._replaceConst(assembledFrag, pattern, replacement);
    }

    // Validation-scoped creation: an invalid uber variant must not invalidate the frame. The
    // previous (good) pipeline keeps rendering until the new one is verified; a failed variant
    // keeps the old pipeline, or -- when none exists yet -- falls back to a neutral variant
    // with every optional effect off.
    const serial = ++this._buildSerial;
    const gate = new PostEffectPipelineGate(device, "PostProcess", (ok) => {
      if (serial !== this._buildSerial) return;
      if (ok) {
        this._pipeline = candidate;
      } else if (!this._pipeline && !this._safeFallbackRequested) {
        this._safeFallbackRequested = true;
        this._buildPipeline(renderer, 0, createEmptyBundle());
      }
    });
    gate.begin();
    const fragModule = device.createShaderModule({ code: assembledFrag });
    const candidate = device.createRenderPipeline({
      layout: this._pipelineLayout!,
      vertex: { module: vertModule, entryPoint: "vs_main" },
      fragment: {
        module: fragModule,
        entryPoint: "fs_main",
        targets: [{ format: renderer.gpuFormat }],
      },
      primitive: { topology: Topology.TRIANGLE_LIST },
    });
    gate.end();
  }

  /**
   * Lazily re-creates the bind group when any of the bound texture views change.
   */
  private _buildBindGroup(
    renderer: WebGPURenderer,
    colorView: GPUTextureView,
    bloomActiveView: GPUTextureView,
    hbaoActiveView: GPUTextureView,
    shaftsActiveView: GPUTextureView,
    volumetricFogActiveView: GPUTextureView,
    autoExposureView: GPUTextureView,
    lutActiveView: GPUTextureView,
    contactShadowsActiveView: GPUTextureView,
  ): void {
    const device = renderer.gpuDevice!;
    this._ensureResources(device);

    this._bindGroup = device.createBindGroup({
      layout: this._bgl!,
      entries: [
        { binding: 0, resource: this._sampler! },
        { binding: 1, resource: colorView },
        { binding: 2, resource: { buffer: this._uniformBuffer! } },
        { binding: 3, resource: bloomActiveView },
        { binding: 4, resource: hbaoActiveView },
        { binding: 5, resource: shaftsActiveView },
        { binding: 6, resource: volumetricFogActiveView },
        { binding: 7, resource: autoExposureView },
        { binding: 8, resource: lutActiveView },
        { binding: 9, resource: contactShadowsActiveView },
      ],
    });
  }

  /** Lazily creates the 1x1x1 identity fallback 3D texture owned by this pass. */
  private _identityLut(device: GPUDevice): GPUTextureView {
    if (!this._identityLutView) {
      this._identityLutTexture = device.createTexture({
        size: [1, 1, 1],
        dimension: "3d",
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: this._identityLutTexture },
        new Uint8Array([128, 128, 128, 255]),
        { bytesPerRow: 4, rowsPerImage: 1 },
        [1, 1, 1],
      );
      this._identityLutView = this._identityLutTexture.createView({ dimension: "3d" });
    }
    return this._identityLutView;
  }

  /** Resolves the 3D LUT GPU texture view, uploading/updating if needed. */
  private _lutView(device: GPUDevice, elem: LutGradingElement | undefined): GPUTextureView {
    if (!elem || !elem.enabled || !elem.lut) {
      return this._identityLut(device);
    }
    const lut = elem.lut;
    let entry = this._lutTextures.get(lut);
    if (entry && entry.size !== lut.size) {
      entry.texture.destroy();
      this._lutTextures.delete(lut);
      entry = undefined;
    }
    if (!entry) {
      if (this._lutTextures.size >= 8) {
        const firstKey = this._lutTextures.keys().next().value;
        if (firstKey) {
          const old = this._lutTextures.get(firstKey);
          if (old) old.texture.destroy();
          this._lutTextures.delete(firstKey);
        }
      }
      const texture = device.createTexture({
        size: [lut.size, lut.size, lut.size],
        dimension: "3d",
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      const view = texture.createView({ dimension: "3d" });
      entry = { texture, view, size: lut.size };
      this._lutTextures.set(lut, entry);
      lut.needsUpdate = true;
    }
    if (lut.needsUpdate) {
      const bytes = new Uint8Array(lut.data.length);
      for (let i = 0; i < lut.data.length; i++) {
        bytes[i] = Math.round(Math.min(Math.max(lut.data[i]!, 0), 1) * 255);
      }
      device.queue.writeTexture(
        { texture: entry.texture },
        bytes,
        { bytesPerRow: lut.size * 4, rowsPerImage: lut.size },
        [lut.size, lut.size, lut.size],
      );
      lut.needsUpdate = false;
    }
    return entry.view;
  }

  /** Lazily creates the 1x1 (0,0,0,1) fallback texture owned by this pass. */
  private _blackView(device: GPUDevice): GPUTextureView {
    if (!this._blackTextureView) {
      this._blackTexture = device.createTexture({
        size: [1, 1, 1],
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: this._blackTexture },
        new Uint8Array([0, 0, 0, 255]),
        { bytesPerRow: 4 },
        [1, 1, 1],
      );
      this._blackTextureView = this._blackTexture.createView();
    }
    return this._blackTextureView;
  }

  /**
   * Selects the texture view the uber pass samples for an ADDITIVE/ATTENUATING effect (bloom,
   * light shafts, volumetric fog): the effect's resolved view when it is enabled AND produced one
   * this frame, else neutral black (0,0,0,1): +0 radiance, fog transmittance 1. White here would
   * add +1.0 radiance over the whole image whenever a pass returns null (e.g. a fog early-out).
   */
  private _activeViewOrBlack(
    device: GPUDevice,
    elem: { readonly enabled: boolean } | undefined,
    view: GPUTextureView | undefined,
  ): GPUTextureView {
    return elem?.enabled && view ? view : this._blackView(device);
  }

  /** Same for ambient occlusion, which is MULTIPLICATIVE: the neutral element is white (1 = no occlusion). */
  private _activeViewOrWhite(
    renderer: WebGPURenderer,
    elem: { readonly enabled: boolean } | undefined,
    view: GPUTextureView | undefined,
  ): GPUTextureView {
    return elem?.enabled && view ? view : renderer.whiteTextureView;
  }

  public execute(
    renderer: WebGPURenderer,
    _scene: Scene,
    ce: GPUCommandEncoder,
    _targetView: GPUTextureView,
    _vp: Float32Array,
    _camPos: Vector3D,
  ): void {
    const group = renderer.postProcessing;
    if (!group.enabled || !renderer.hdrTextureView) return;

    // Resolve the effect bundle exactly once per frame -- texture selection, the structural
    // rebuild signature and the DynUniforms packing all read from the same decoded references
    // (the group used to be asked separately ~34x per frame).
    const e = decodeBundleInto(group, this._bundle);

    // If TAA, Motion Trail and/or depth of field resolved this frame, the uber pass reacts to that instead of
    // the raw per-frame color -- `_hdrTextureView` itself must stay untouched so both keep
    // reading fresh input next frame (see WebGPURenderer.render()).
    const colorView =
      renderer.depthOfFieldResolvedView ??
      renderer.motionTrailResolvedView ??
      renderer.taaResolvedView ??
      renderer.hdrTextureView;

    const sig = this._computeSignature(group.filterMode, e);

    // Rebuild pipeline ONLY if the structural shader signature changed
    if (sig !== this._requestedSignature) {
      this._requestedSignature = sig;
      this._buildPipeline(renderer, group.filterMode, e);
    }

    const device = renderer.gpuDevice!;
    const bloomActiveView = this._activeViewOrBlack(device, e.bloom, renderer.bloomTextureView);
    const hbaoActiveView = this._activeViewOrWhite(renderer, e.hbao, renderer.hbaoTextureView);
    const shaftsActiveView = this._activeViewOrBlack(
      device,
      e.shafts,
      renderer.lightShaftsTextureView,
    );
    const volFogActiveView = this._activeViewOrBlack(
      device,
      e.volFog,
      renderer.volumetricFogTextureView,
    );
    // Multiplicative like AO: white (1.0) is the neutral exposure while auto exposure is off.
    const autoExposureView = renderer.autoExposureView ?? renderer.whiteTextureView;
    const lutActiveView = this._lutView(device, e.lutGrading);
    const contactShadowsActiveView = this._activeViewOrWhite(
      renderer,
      e.contactShadows,
      renderer.contactShadowsTextureView,
    );

    // Rebuild bind group ONLY if the bound texture views changed
    if (
      !this._bindGroup ||
      this._builtTextureView !== colorView ||
      this._builtBloomTextureView !== bloomActiveView ||
      this._builtHbaoTextureView !== hbaoActiveView ||
      this._builtShaftsTextureView !== shaftsActiveView ||
      this._builtVolumetricFogTextureView !== volFogActiveView ||
      this._builtAutoExposureView !== autoExposureView ||
      this._builtLutView !== lutActiveView ||
      this._builtContactShadowsTextureView !== contactShadowsActiveView
    ) {
      this._buildBindGroup(
        renderer,
        colorView,
        bloomActiveView,
        hbaoActiveView,
        shaftsActiveView,
        volFogActiveView,
        autoExposureView,
        lutActiveView,
        contactShadowsActiveView,
      );
      this._builtTextureView = colorView;
      this._builtBloomTextureView = bloomActiveView;
      this._builtHbaoTextureView = hbaoActiveView;
      this._builtShaftsTextureView = shaftsActiveView;
      this._builtVolumetricFogTextureView = volFogActiveView;
      this._builtAutoExposureView = autoExposureView;
      this._builtLutView = lutActiveView;
      this._builtContactShadowsTextureView = contactShadowsActiveView;
    }

    // Write the continuous tuning values every frame, independent of the rebuild guard above --
    // this is the whole point: moving a slider never touches the pipeline. Every effect that
    // feeds the DynUniforms block owns its slice and packs it itself via packUniforms(), so no
    // per-slot `group.get` remains here (the bundle above is the single decode).
    const d = this._uniformData;
    d[0] = renderer.frameInfo.realTime % 100.0; // a.x: time (real time: effects like grain must not freeze in hit-stop)
    if (e.tm?.enabled) {
      e.tm.packUniforms(d, 0);
    } else {
      // WP-C2: disabled/absent ToneMappingElement -> the DEFAULT-curve fallback with exposure 1.0
      // and gamma 2.2, identical to the WebGL2 post pass. Do NOT reuse the element's (mutated)
      // continuous values while it is disabled, and never leave a stale curve parameter behind.
      d[1] = 1.0; // a.y: exposure
      d[2] = 1.0 / 2.2; // a.z: inverseGamma
    }
    e.vig?.packUniforms?.(d, 0);
    e.grain?.packUniforms?.(d, 0);
    e.bloom?.packUniforms?.(d, 0);
    e.quant?.packUniforms?.(d, 0);
    e.outline?.packUniforms?.(d, 0);
    e.grade?.packUniforms?.(d, 0);
    e.lensing?.packUniforms?.(d, 0);
    e.flash?.packUniforms?.(d, 0);
    e.shafts?.packUniforms?.(d, 0);
    e.lutGrading?.packUniforms?.(d, 0);
    e.contactShadows?.packUniforms?.(d, 0);

    renderer.gpuDevice!.queue.writeBuffer(this._uniformBuffer!, 0, d);

    // No verified pipeline yet (first build still validating, or failed): skip the blit this frame.
    if (!this._pipeline) return;

    // Final blit directly to the swap-chain (canvas). This descriptor is built fresh per frame
    // (existing behaviour); wire the opt-in GPU timer pair (K5) only when recording is active --
    // no stale-key handling needed since the descriptor never outlives this call.
    const screenView = renderer.gpuCanvasContext.getCurrentTexture().createView();
    const descriptor: GPURenderPassDescriptor = {
      colorAttachments: [
        {
          view: screenView,
          loadOp: "clear",
          storeOp: "store",
          clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 1.0 },
        },
      ],
    };
    const tw = renderer.gpuTimings?.recordPass(GpuTimingSlot.POST_UBER);
    if (tw !== undefined) descriptor.timestampWrites = tw;
    const rp = ce.beginRenderPass(descriptor);

    rp.setPipeline(this._pipeline!);
    rp.setBindGroup(0, this._bindGroup!);
    // No vertex buffer needed: vertex position is generated from vertex_index
    rp.draw(3);
    rp.end();
  }

  public destroy(): void {
    this._uniformBuffer?.destroy();
    this._blackTexture?.destroy();
    this._blackTexture = undefined;
    this._blackTextureView = undefined;
    this._identityLutTexture?.destroy();
    this._identityLutTexture = undefined;
    this._identityLutView = undefined;
    for (const entry of this._lutTextures.values()) {
      entry.texture.destroy();
    }
    this._lutTextures.clear();
  }
}
