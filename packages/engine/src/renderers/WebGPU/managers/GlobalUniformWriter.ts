import type { WebGPURenderer } from "../WebGPURenderer.js";
import { VIEW_SLOT_MAIN_CAMERA } from "../WebGPURenderer.js";
import { WebGPUGGlobalUniformLayout } from "../../GlobalUniformLayout.js";
import type { CubeTexture, Scene, Texture } from "../../../core/index.js";
import { MAX_CLUSTERED_LIGHTS_PER_TYPE } from "../../../core/index.js";
import type { LightDataInterface } from "../../../interfaces/index.js";
import type { Vector3D } from "../../../math/index.js";
import { DEFAULT_CLUSTER_TILE_SIZE, MathPool, Matrix4 } from "../../../math/index.js";
import { ShadowMode } from "../../../enums/index.js";

/** Floats per light slot in the three storage buffers (must match the WGSL `PointLight`/`SpotLight`/`AreaLight` structs). */
const POINT_LIGHT_FLOATS = 8;
const SPOT_LIGHT_FLOATS = 16;
const AREA_LIGHT_FLOATS = 24;
const BYTES_PER_FLOAT = 4;

/**
 * EVSM tuning defaults (only reached when `quality.shadowMode === ShadowMode.EVSM`; ADR 0043).
 * These are the GL2-compatible central defaults; the shadow shaders read the same lanes.
 * `varianceFloor` is the DYNAMIC min-variance MULTIPLIER epsilon from the exponential-depth
 * chain rule: `minVariance = epsilon * (pw * pw)` where `pw` is the receiver's warped depth
 * (Filament `evaluateEVSM`, `EPSILON_MULTIPLIER = 0.002`). It replaces the depth bias for acne
 * control in EVSM -- a flat floor would be wrong because the warp expands variance enormously.
 * `lightBleed` is the light-bleeding-reduction REMAP amount (GPU Gems 3 §8.4.3 `ReduceLightBleeding`
 * aggressiveness: `clamp((pMax - amount)/(1 - amount), 0, 1)`. Set "just high enough" -- too high
 * darkens/limits the penumbra; the historical 0.004 was effectively no reduction, which is why the
 * near-contact leak and the washed look persisted).
 * `receiveBias` is a tiny RECEIVER depth bias applied BEFORE the exponential warp, in the same
 * [0,1] light-space depth domain as the engine's shadow bias lanes. Precedent: three.js VSM adds
 * the shadow bias to the receiver depth before evaluation (`shadowCoord.z += shadowBias`). At the
 * caster silhouette the receiver and occluder share (nearly) the same depth, so the raw Chebyshev
 * bound returns ~1 (lit) -- readings as peter-panning; the bias pushes the receiver warp past the
 * caster mean there. It must stay small: on a fully-lit receiver the stored moments encode the
 * receiver's OWN depth as the caster mean, so any bias reads the surface as marginally "behind"
 * itself and would tint the whole lit scene (GPU Gems 3 §8.4.2 bias caution).
 */
const EVSM_VARIANCE_FLOOR = 0.002;
const EVSM_LIGHT_BLEED = 0.12;
/** In [0,1] light-space depth units; ~2e-4 keeps the pMax->1 lit-receiver fast path intact. */
const EVSM_RECEIVE_BIAS = 0.0002;
/** Point/spot buffers hold exactly `MAX_CLUSTERED_LIGHTS_PER_TYPE` slots (64 * 32 B = 2048 B, 64 * 64 B = 4096 B).
 * Functions, not module constants: `core/index.js` is a circular import here and its exports are
 * still undefined while this module evaluates. */
const pointLightBufferBytes = (): number =>
  MAX_CLUSTERED_LIGHTS_PER_TYPE * POINT_LIGHT_FLOATS * BYTES_PER_FLOAT;
const spotLightBufferBytes = (): number =>
  MAX_CLUSTERED_LIGHTS_PER_TYPE * SPOT_LIGHT_FLOATS * BYTES_PER_FLOAT;
/** Area lights are a WebGPU storage array (not the 4-slot std140 block of WebGL2); capacity is whatever fits in one 4 KiB buffer (42). */
const AREA_LIGHT_BUFFER_BYTES = 4096;
const MAX_WEBGPU_AREA_LIGHTS = Math.floor(
  AREA_LIGHT_BUFFER_BYTES / (AREA_LIGHT_FLOATS * BYTES_PER_FLOAT),
);

/** Allocation-free `array.set([x, y, z, w], index)`. */
function setVec4(a: Float32Array, index: number, x: number, y: number, z: number, w: number): void {
  a[index] = x;
  a[index + 1] = y;
  a[index + 2] = z;
  a[index + 3] = w;
}

/**
 * Owns the per-frame global-uniform write path that used to live inside `WebGPURenderer`:
 * the global/light/view data scratch arrays, the four GPU buffers they are uploaded into, the
 * frame's inverse view-projection scratch, and the IBL-change detection that forces a bind-group
 * rebuild whenever a scene swaps its irradiance/prefilter/BRDF maps.
 *
 * The renderer stays the host for everything outside this subsystem -- the `_globalBGL` layout,
 * the cluster-culling buffers, the bone-matrix buffer and `_globalBindGroup` assembly all remain
 * renderer-owned; the writer only reads them back through `WebGPURenderer`'s accessors (device,
 * canvas resolution, post-processing/quality state, cluster dims, view-slot writer). Hot path:
 * `update()` reuses pre-allocated buffers/scratch and never allocates in the steady state (the
 * light scratch arrays only regrow when a frame's light count exceeds the current capacity).
 */
export class GlobalUniformWriter {
  private _globalUniformBuffer!: GPUBuffer;
  private _pointLightBuffer!: GPUBuffer;
  private _spotLightBuffer!: GPUBuffer;
  private _areaLightBuffer!: GPUBuffer;

  // Size comes from the single layout table (GlobalUniformLayout.ts), pinned against structs.wgsl
  // by tests/renderers/GlobalUniformLayout.test.ts.
  private _scratchGlobalBufferData = new Float32Array(WebGPUGGlobalUniformLayout.totalFloats);
  private _scratchPointLightData = new Float32Array(4 * POINT_LIGHT_FLOATS); // grows dynamically
  private _scratchSpotLightData = new Float32Array(4 * SPOT_LIGHT_FLOATS); // grows dynamically
  private _scratchAreaLightData = new Float32Array(4 * AREA_LIGHT_FLOATS); // grows dynamically

  /** Inverse of this frame's GL (non zero-to-one) view-projection; decals unproject depth with it. */
  private readonly _frameInvViewProj: Matrix4 = new Matrix4();

  private _currentIrradianceMap?: CubeTexture | undefined;
  private _currentPrefilterMap?: CubeTexture | undefined;
  private _currentBrdfLUT?: Texture | undefined;

  constructor(private readonly _host: WebGPURenderer) {}

  public get globalUniformBuffer(): GPUBuffer {
    return this._globalUniformBuffer;
  }

  public get pointLightBuffer(): GPUBuffer {
    return this._pointLightBuffer;
  }

  public get spotLightBuffer(): GPUBuffer {
    return this._spotLightBuffer;
  }

  public get areaLightBuffer(): GPUBuffer {
    return this._areaLightBuffer;
  }

  /** Reused every frame (never reallocated) -- see `update()`. */
  public get scratchGlobalBufferData(): Float32Array {
    return this._scratchGlobalBufferData;
  }

  /** Inverse of this frame's GL (non zero-to-one) view-projection, for decal unprojection. */
  public get frameInvViewProj(): Matrix4 {
    return this._frameInvViewProj;
  }

  /**
   * Allocates the four global-upload buffers. Called once during renderer initialization, before
   * the global bind group is assembled (the bind group binds these buffers).
   */
  public init(device: GPUDevice): void {
    this._globalUniformBuffer = device.createBuffer({
      size: WebGPUGGlobalUniformLayout.totalBytes,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._pointLightBuffer = device.createBuffer({
      size: pointLightBufferBytes(),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this._spotLightBuffer = device.createBuffer({
      size: spotLightBufferBytes(),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this._areaLightBuffer = device.createBuffer({
      size: AREA_LIGHT_BUFFER_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  /**
   * Resets the IBL-change-detection state so the next `update()` rebuilds the global bind group
   * with the scene's real IBL textures. Called by the renderer's cluster-buffer reallocation
   * (that path has no `Scene` to pull the maps from itself, see `WebGPURenderer._allocateClusterBuffers`).
   */
  public resetSceneTextures(): void {
    this._currentIrradianceMap = undefined;
    this._currentPrefilterMap = undefined;
    this._currentBrdfLUT = undefined;
  }

  public update(
    vp: Float32Array,
    camPos: Vector3D,
    lights: LightDataInterface,
    scene: Scene,
    near: number = 0.1,
    far: number = 1000,
    projMatrix?: Float32Array,
  ): void {
    if (lights.pLights.length > MAX_CLUSTERED_LIGHTS_PER_TYPE) {
      throw new Error(
        `[WebGPURenderer] Point light count exceeds limit of ${MAX_CLUSTERED_LIGHTS_PER_TYPE}: ${lights.pLights.length}`,
      );
    }
    if (lights.sLights.length > MAX_CLUSTERED_LIGHTS_PER_TYPE) {
      throw new Error(
        `[WebGPURenderer] Spot light count exceeds limit of ${MAX_CLUSTERED_LIGHTS_PER_TYPE}: ${lights.sLights.length}`,
      );
    }
    if (lights.aLights.length > MAX_WEBGPU_AREA_LIGHTS) {
      throw new Error(
        `[WebGPURenderer] Area light count exceeds limit of ${MAX_WEBGPU_AREA_LIGHTS}: ${lights.aLights.length}`,
      );
    }
    // Fail fast on a corrupt camera instead of uploading NaN/inverted planes that silently break
    // clustering, fog and HZB. Orthographic cameras may legitimately have near <= 0, so only
    // finiteness and ordering are checked.
    if (!Number.isFinite(near) || !Number.isFinite(far) || far <= near) {
      throw new Error(`[WebGPURenderer] Invalid camera near/far: near=${near}, far=${far}`);
    }
    if (projMatrix !== undefined && projMatrix.length < 16) {
      throw new Error(
        `[WebGPURenderer] projMatrix must have 16 elements, got ${projMatrix.length}`,
      );
    }
    if (
      this._currentIrradianceMap !== scene.irradianceMap ||
      this._currentPrefilterMap !== scene.prefilterMap ||
      this._currentBrdfLUT !== scene.brdfLUT
    ) {
      this._currentIrradianceMap = scene.irradianceMap;
      this._currentPrefilterMap = scene.prefilterMap;
      this._currentBrdfLUT = scene.brdfLUT;
      this._host._rebuildGlobalBindGroupForScene(scene);
    }

    const correctedVp = MathPool.acquireMatrix();
    const originalVp = MathPool.acquireMatrix();
    originalVp.data.set(vp);
    Matrix4.invert(originalVp, this._frameInvViewProj);

    // WebGPU uses [0, 1] depth range, but our projection matrices use [-1, 1] (OpenGL standard).
    // Apply ZO (Zero-to-One) correction matrix to fix clipping without modifying shaders.
    Matrix4.multiply(Matrix4.ZO_CORRECTION, originalVp, correctedVp);

    const gData = this._scratchGlobalBufferData;
    const glob = WebGPUGGlobalUniformLayout.fields;
    gData.set(correctedVp.data, glob.vp.index);
    setVec4(gData, glob.viewPos.index, camPos.x, camPos.y, camPos.z, 1);
    // Slot 0 = main camera in the per-draw view buffer (group 3) -- kept correct here, once per
    // frame, independent of whatever CascadedShadowPassGPU/SpotShadowPassGPU write into their own
    // slots afterward. See VIEW_SLOT_MAIN_CAMERA.
    this._host._writeViewSlot(VIEW_SLOT_MAIN_CAMERA, correctedVp.data);

    MathPool.releaseMatrix(originalVp);
    MathPool.releaseMatrix(correctedVp);
    setVec4(
      gData,
      glob.ambientColor.index,
      lights.aCol.r * lights.aIntensity,
      lights.aCol.g * lights.aIntensity,
      lights.aCol.b * lights.aIntensity,
      1,
    );
    const groundCol = lights.aGroundCol ?? lights.aCol;
    setVec4(
      gData,
      glob.ambientGround.index,
      groundCol.r * lights.aIntensity,
      groundCol.g * lights.aIntensity,
      groundCol.b * lights.aIntensity,
      1,
    );
    setVec4(
      gData,
      glob.dirLightColor.index,
      lights.dCol.r * lights.dIntensity,
      lights.dCol.g * lights.dIntensity,
      lights.dCol.b * lights.dIntensity,
      1,
    );
    // lights.dDir is already negated to point TO the light in applyTo.
    setVec4(gData, glob.dirLightDir.index, lights.dDir.x, lights.dDir.y, lights.dDir.z, 0);
    // Tonemapping contract: with post-processing enabled the forward pass writes linear HDR
    // (gamma 1.0 disables the forward shader's Reinhard guard, exposure 1.0) and the PostProcess
    // pass applies exposure/tonemap/gamma once. Without post-processing the forward pass does it
    // itself from `quality.gamma`/`quality.exposure`. Never apply both (double tonemapping).
    const gamma = this._host.outputGamma;
    const exposure = this._host.postProcessing.enabled ? 1.0 : (this._host.quality.exposure ?? 1.0);
    setVec4(
      gData,
      glob.numPointLights.index,
      lights.pLights.length,
      lights.sLights.length,
      lights.aLights.length,
      gamma,
    );
    gData[glob.exposure.index] = exposure; // exposure
    gData[glob.toneMapping.index] = this._host.forwardToneMapping;
    gData[glob.toneMapping.index + 1] = this._host.forwardToneMappingWhitePoint;

    const fog = scene.fog;
    // A05 one-owner rule: with the volumetric fog element active the post composite applies its
    // own transmittance + in-scatter over the whole frame, so the scene's analytic fog must be
    // suppressed (fogMode = NONE) -- otherwise the same pixels get analytic attenuation AND froxel
    // transmittance (compounded) plus doubled in-scatter. Matches the WebGL2 gating; WebGL1 has no
    // volumetric term on its post tier and is deliberately not gated.
    const analyticFogActive = fog != null && !this._host.postProcessing.volumetricFogOwnsFog;
    if (analyticFogActive) {
      gData[glob.fogMode.index] = fog.mode;
      gData[glob.fogDensity.index] = fog.density;
      gData[glob.fogNear.index] = fog.near;
      gData[glob.fogFar.index] = fog.far;
      gData[glob.fogHeight.index] = fog.height;
      gData[glob.fogHeightFalloff.index] = fog.heightFalloff;
      gData[glob.envIntensity.index] = scene.environmentIntensity; // envIntensity instead of _pad
      setVec4(gData, glob.fogColor.index, fog.color.r, fog.color.g, fog.color.b, 1.0);
    } else {
      gData[glob.fogMode.index] = 0.0; // fogMode NONE
      gData[glob.envIntensity.index] = scene.environmentIntensity; // envIntensity
    }

    // Default shadow values in case there are no shadows.
    // Struct order in structs.wgsl is cascadeMatrices (128-191) -> cascadeSplits
    // (192-195) -> dirShadowInfo (196-199); CascadedShadowPassGPU overwrites these
    // with real values (at these same, correct offsets) once a shadow-casting
    // directional light is actually rendered this frame.
    const splits = glob.cascadeSplits;
    gData[splits.index] = 0.0; // cascadeSplits.x
    gData[splits.index + 1] = 0.0;
    gData[splits.index + 2] = 0.0;
    gData[splits.index + 3] = 0.0;

    // dirShadowInfo (bias, normalBias, castShadow, numCascades)
    const dirInfo = glob.dirShadowInfo;
    gData[dirInfo.index] = 0.001;
    gData[dirInfo.index + 1] = 0.002;
    gData[dirInfo.index + 2] = 0.0; // castShadow off by default
    gData[dirInfo.index + 3] = 4.0;

    // dirShadowBias (E10 / P3): per-cascade normal-offset bias lanes. With castShadow off the
    // directional branch never reads them, so any finite default is inert -- keep the legacy
    // global normal offset (0.002, formerly dirShadowInfo.y) so a hypothetical partial state
    // degrades to the exact pre-E10 look instead of a surprise. CascadedShadowPassGPU overwrites
    // these with the baked per-cascade values (k * texel size) once shadows actually render.
    const dirBias = glob.dirShadowBias;
    gData[dirBias.index] = 0.002;
    gData[dirBias.index + 1] = 0.002;
    gData[dirBias.index + 2] = 0.002;
    gData[dirBias.index + 3] = 0.002;

    gData[glob.cameraNearFar.index] = near;
    gData[glob.cameraNearFar.index + 1] = far;

    // Clustered light culling metadata (see docs/adr/0007-clustered-lighting-webgl2-webgpu-only.md).
    // resolution/tileSizePx/clusterDims must exactly match what ClusterCullPassGPU uses to build
    // pointClusterGrid/spotClusterGrid this pass -- main canvas uses canvas dims & configured
    // tileSizePx; offscreen targets resolve active dims clamped to buffer capacity without realloc.
    const activeTarget = this._host.activeRenderTarget ?? null;
    const targetW = activeTarget
      ? Math.max(1, activeTarget.width)
      : this._host.gpuCanvasContext.canvas.width;
    const targetH = activeTarget
      ? Math.max(1, activeTarget.height)
      : this._host.gpuCanvasContext.canvas.height;
    const activeDims = activeTarget
      ? (this._host.activeClusterDims ?? this._host.clusterDims)
      : this._host.clusterDims;
    const tileSizePx = activeTarget
      ? this._host.activeClusterTileSizePx
      : (this._host.quality.clusteredLighting?.tileSize ?? DEFAULT_CLUSTER_TILE_SIZE);
    const tileSizeX = tileSizePx ? tileSizePx[0] : targetW / activeDims.x;
    const tileSizeY = tileSizePx ? tileSizePx[1] : targetH / activeDims.y;

    gData[glob.resolution.index] = targetW;
    gData[glob.resolution.index + 1] = targetH;
    // No projMatrix: projScale defaults to neutral 1.0. Perspective and orthographic cameras both
    // pass projMatrix so projScale carries [2/(r-l), 2/(t-b)] or [cot(fovX/2), cot(fovY/2)].
    gData[glob.projScale.index] = projMatrix ? projMatrix[0]! : 1.0;
    gData[glob.projScale.index + 1] = projMatrix ? projMatrix[5]! : 1.0;
    gData[glob.tileSizePx.index] = tileSizeX;
    gData[glob.tileSizePx.index + 1] = tileSizeY;
    gData[glob.clusterDims.index] = activeDims.x;
    gData[glob.clusterDims.index + 1] = activeDims.y;
    gData[glob.clusterDims.index + 2] = activeDims.z;
    gData[glob.clusterDims.index + 3] = this._host.clusterMaxLightsPerCluster;

    // shadowSoftness (WebGPU PCSS tuning): [penumbraScale, pcfMaxRadius, pad, pad].
    // Neutral defaults keep the pre-knob behavior byte-identical: penumbraScale 1.0 reproduces
    // the legacy clamp(1 + delta/bias, 1, 4) exactly, maxPcfRadius 4 the legacy cap. The knobs
    // only take effect when an author overrides them via `quality` (ADR 0035 override-lock);
    // CascadedShadowPassGPU's main wedge re-upload still ends at dirShadowInfo (float 200) and
    // the per-cascade dirShadowBias tail (float 220) is uploaded separately -- neither touches
    // this range.
    const soft = glob.shadowSoftness;
    gData[soft.index] = this._host.quality.shadowSoftness ?? 1.0;
    gData[soft.index + 1] = this._host.quality.shadowMaxPcfRadius ?? 4.0;
    gData[soft.index + 2] = 0.0;
    gData[soft.index + 3] = 0.0;

    // evsmParams (WebGPU EVSM tuning, ADR 0043): x = mode flag (1 only when the author opted in,
    // so the default stays byte-identical PCSS), y = dynamic variance floor MULTIPLIER (chain-rule
    // epsilon), z = light-bleeding-reduction amount (GPU Gems 3 §8.4.3 remap aggressiveness),
    // w = RECEIVER depth bias before the exponential warp (three.js VSM `shadowCoord.z += shadowBias`;
    // see EVSM_RECEIVE_BIAS). See the EVSM_* constants above.
    const evsm = glob.evsmParams;
    gData[evsm.index] = this._host.quality.shadowMode === ShadowMode.EVSM ? 1.0 : 0.0;
    gData[evsm.index + 1] = EVSM_VARIANCE_FLOOR;
    gData[evsm.index + 2] = EVSM_LIGHT_BLEED;
    // Mode-gated like the flag: the pcss-default snapshot pins lane 219 to 0.0 and EVSM is opt-in.
    gData[evsm.index + 3] =
      this._host.quality.shadowMode === ShadowMode.EVSM ? EVSM_RECEIVE_BIAS : 0.0;

    // Default spot shadow values
    for (let i = 0; i < glob.spotShadowInfo.count; i++) {
      gData[glob.spotShadowInfo.index + i * glob.spotShadowInfo.stride] = 0.001; // bias
      gData[glob.spotShadowInfo.index + i * glob.spotShadowInfo.stride + 1] = 0.002; // normalBias
      gData[glob.spotShadowInfo.index + i * glob.spotShadowInfo.stride + 2] = 0.0; // castShadow off
      gData[glob.spotShadowInfo.index + i * glob.spotShadowInfo.stride + 3] = -1.0; // layer index (-1 = no shadow)
    }

    // Point-light shadow faces stay off unless SpotShadowPassGPU claims a slot this frame.
    const pMat = glob.pointShadowMatrices;
    gData.fill(0, pMat.index, pMat.index + pMat.floats);
    const pInfo = glob.pointShadowInfo;
    for (let i = 0; i < pInfo.count; i++) {
      setVec4(gData, pInfo.index + i * pInfo.stride, 0, 0, -1, 0);
    }

    const device = this._host.gpuDevice!;
    device.queue.writeBuffer(this._globalUniformBuffer, 0, gData);

    const plDataSize = Math.max(lights.pLights.length * POINT_LIGHT_FLOATS, POINT_LIGHT_FLOATS);
    if (this._scratchPointLightData.length < plDataSize) {
      this._scratchPointLightData = new Float32Array(plDataSize);
    }
    const plData = this._scratchPointLightData;
    for (let i = 0; i < lights.pLights.length; i++) {
      const l = lights.pLights[i]!;
      const d = l.worldMatrix.data;
      const o = i * POINT_LIGHT_FLOATS;
      setVec4(plData, o, d[12]!, d[13]!, d[14]!, l.distance);
      setVec4(
        plData,
        o + 4,
        l.linearColor.r * l.intensity,
        l.linearColor.g * l.intensity,
        l.linearColor.b * l.intensity,
        l.decay,
      );
    }
    device.queue.writeBuffer(this._pointLightBuffer, 0, plData, 0, plDataSize);

    const slDataSize = Math.max(lights.sLights.length * SPOT_LIGHT_FLOATS, SPOT_LIGHT_FLOATS);
    if (this._scratchSpotLightData.length < slDataSize) {
      this._scratchSpotLightData = new Float32Array(slDataSize);
    }
    const slData = this._scratchSpotLightData;
    for (let i = 0; i < lights.sLights.length; i++) {
      const l = lights.sLights[i]!;
      const d = l.worldMatrix.data;
      const o = i * SPOT_LIGHT_FLOATS;
      setVec4(slData, o, d[12]!, d[13]!, d[14]!, 1);
      const dir = MathPool.acquireVector().copyFrom(l.direction).normalize();
      setVec4(slData, o + 4, dir.x, dir.y, dir.z, 0);
      setVec4(
        slData,
        o + 8,
        l.linearColor.r * l.intensity,
        l.linearColor.g * l.intensity,
        l.linearColor.b * l.intensity,
        1,
      );
      setVec4(
        slData,
        o + 12,
        Math.cos(l.angle),
        Math.cos(l.angle * (1.0 - l.penumbra)),
        l.distance,
        l.decay,
      );
      MathPool.releaseVector(dir);
    }
    device.queue.writeBuffer(this._spotLightBuffer, 0, slData, 0, slDataSize);

    const alDataSize = Math.max(lights.aLights.length * AREA_LIGHT_FLOATS, AREA_LIGHT_FLOATS);
    if (this._scratchAreaLightData.length < alDataSize) {
      this._scratchAreaLightData = new Float32Array(alDataSize);
    }
    const alData = this._scratchAreaLightData;
    for (let i = 0; i < lights.aLights.length; i++) {
      const l = lights.aLights[i]!;
      const m = l.worldMatrix.data;
      const off = i * AREA_LIGHT_FLOATS;
      setVec4(alData, off, m[12]!, m[13]!, m[14]!, 1);
      setVec4(
        alData,
        off + 4,
        l.linearColor.r * l.intensity,
        l.linearColor.g * l.intensity,
        l.linearColor.b * l.intensity,
        1,
      );
      setVec4(alData, off + 8, m[0]!, m[1]!, m[2]!, 0);
      setVec4(alData, off + 12, m[4]!, m[5]!, m[6]!, 0);
      setVec4(alData, off + 16, m[8]!, m[9]!, m[10]!, 0);
      setVec4(alData, off + 20, l.width / 2, l.height / 2, l.distance, l.decay);
    }
    device.queue.writeBuffer(this._areaLightBuffer, 0, alData, 0, alDataSize);
  }

  public dispose(): void {
    this._globalUniformBuffer?.destroy();
    this._pointLightBuffer?.destroy();
    this._spotLightBuffer?.destroy();
    this._areaLightBuffer?.destroy();
  }
}
