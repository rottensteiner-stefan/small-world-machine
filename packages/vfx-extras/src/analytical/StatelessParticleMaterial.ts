import fragGLSL from "./StatelessParticle.frag.glsl?raw";
import fragGLSL100 from "./StatelessParticle.frag.glsl100?raw";
import fragWGSL from "./StatelessParticle.frag.wgsl?raw";
import vertGLSL from "./StatelessParticle.vert.glsl?raw";
import vertGLSL100 from "./StatelessParticle.vert.glsl100?raw";
import vertWGSL from "./StatelessParticle.vert.wgsl?raw";
import type { RenderManifest, ShaderDefinition } from "@small-world-machine/engine";
import {
  AbstractMaterial,
  BlendingMode,
  Color,
  CullMode,
  StandardWebGPULayout,
  Vector3D,
} from "@small-world-machine/engine";

export interface StatelessParticleMaterialOptions {
  /** @domain elapsed animation time in seconds. */
  time?: number;
  /** @domain loop period in seconds (> 0, default 14.0). */
  period?: number;
  /** @domain constant vertical acceleration in m/s^2 (default -9.81). */
  gravityY?: number;
  /** @domain normalized launch-velocity damping across particle lifetime in 0..0.85 (default 0.36). */
  drag?: number;
  /** @domain constant world-space drift velocity in m/s. */
  wind?: Vector3D;
  /** @domain fractional billboard size growth over particle lifetime (default 1.0). */
  sizeGrowth?: number;
  /** @domain sRGB droplet tint at birth. */
  colorStart?: Color;
  /** @domain sRGB droplet tint at end of lifetime. */
  colorEnd?: Color;
  /** @domain base alpha opacity multiplier in 0..1 (default 0.55). */
  opacity?: number;
  /** @domain linear brightness multiplier (>= 0, default 0.9). */
  intensity?: number;
  /** @domain motion-aligned billboard streak elongation factor (>= 0, default 0.75). */
  velocityStretch?: number;
  /** @domain procedural micro-droplet shatter and spume breakup in 0..1 (default 0.75). */
  breakup?: number;
  /** @domain blend mode (ALPHA default, or ADDITIVE). */
  blending?: BlendingMode;
}

/**
 * Zero-state, zero-CPU-loop analytical GPU particle material running identically across WebGPU,
 * WebGL2, and WebGL1. Every particle evaluates its periodic ballistic arc directly in the vertex
 * shader from attributes packed by `buildStatelessParticleGeometry`.
 */
export class StatelessParticleMaterial extends AbstractMaterial {
  public static readonly TYPE = "StatelessParticleMaterial";

  /** @domain elapsed animation time in seconds. */
  public time: number;
  /** @domain loop period in seconds (> 0). */
  public period: number;
  /** @domain constant vertical acceleration in m/s^2. */
  public gravityY: number;
  /** @domain normalized launch-velocity damping across lifetime in 0..0.85. */
  public drag: number;
  /** @domain constant world-space drift velocity in m/s. */
  public wind: Vector3D;
  /** @domain fractional billboard size growth over lifetime. */
  public sizeGrowth: number;
  /** @domain sRGB droplet tint at birth. */
  public colorStart: Color;
  /** @domain sRGB droplet tint at end of lifetime. */
  public colorEnd: Color;
  /** @domain base alpha opacity multiplier in 0..1. */
  public opacity: number;
  /** @domain linear brightness multiplier (>= 0). */
  public intensity: number;
  /** @domain motion-aligned billboard streak elongation factor (>= 0, default 0.75). */
  public velocityStretch: number;
  /** @domain procedural micro-droplet shatter and spume breakup in 0..1 (default 0.75). */
  public breakup: number;
  /** @domain blend mode (`BlendingMode.ALPHA` or `BlendingMode.ADDITIVE`). */
  public blending: BlendingMode;

  constructor(options: StatelessParticleMaterialOptions = {}) {
    super(StatelessParticleMaterial.TYPE);
    this.time = options.time ?? 0.0;
    this.period = options.period ?? 14.0;
    this.gravityY = options.gravityY ?? -9.81;
    this.drag = options.drag ?? 0.36;
    this.wind = options.wind ? options.wind.clone() : new Vector3D(0, 0, 0);
    this.sizeGrowth = options.sizeGrowth ?? 1.0;
    this.colorStart = options.colorStart ? options.colorStart.clone() : new Color(0.84, 0.93, 1.0);
    this.colorEnd = options.colorEnd ? options.colorEnd.clone() : new Color(0.42, 0.54, 0.66);
    this.opacity = options.opacity ?? 0.55;
    this.intensity = options.intensity ?? 0.9;
    this.velocityStretch = options.velocityStretch ?? 0.75;
    this.breakup = options.breakup ?? 0.75;
    this.blending = options.blending ?? BlendingMode.ALPHA;

    this.transparent = true;
    this.depthWrite = false;
    this.cullMode = CullMode.NONE;
  }

  /** @inheritdoc */
  public override getRenderManifest(): RenderManifest {
    if (undefined === this._renderManifest) {
      this._renderManifest = this._createBaseManifest();
      const props = this._renderManifest.properties;
      for (let lane = 0; lane < 5; lane++) {
        props[`u_matParam${lane}`] = [0, 0, 0, 0];
      }
      this._renderManifest.state!.skipDepthPrePass = true;
    }
    this._syncBaseManifestState();
    this._renderManifest.state!.blending = this.blending;
    this._renderManifest.state!.skipDepthPrePass = true;

    const props = this._renderManifest.properties;
    const p0 = props["u_matParam0"] as number[];
    p0[0] = this.time;
    p0[1] = this.period;
    p0[2] = this.gravityY;
    p0[3] = this.drag;

    const p1 = props["u_matParam1"] as number[];
    p1[0] = this.wind.x;
    p1[1] = this.wind.y;
    p1[2] = this.wind.z;
    p1[3] = this.sizeGrowth;

    const p2 = props["u_matParam2"] as number[];
    p2[0] = this.colorStart.r;
    p2[1] = this.colorStart.g;
    p2[2] = this.colorStart.b;
    p2[3] = this.opacity;

    const p3 = props["u_matParam3"] as number[];
    p3[0] = this.colorEnd.r;
    p3[1] = this.colorEnd.g;
    p3[2] = this.colorEnd.b;
    p3[3] = this.intensity;

    const p4 = props["u_matParam4"] as number[];
    p4[0] = Math.max(0, this.velocityStretch);
    p4[1] = Math.min(1, Math.max(0, this.breakup));
    p4[2] = 0;
    p4[3] = 0;

    return this._renderManifest;
  }

  /** @inheritdoc */
  public override getShaderDefinition(): ShaderDefinition {
    return {
      id: StatelessParticleMaterial.TYPE,
      sources: {
        glsl300: { vs: vertGLSL, fs: fragGLSL },
        glsl100: { vs: vertGLSL100, fs: fragGLSL100 },
        wgsl: `[WGSL_STRUCTS]\n${vertWGSL}\n${fragWGSL}`,
      },
      layout: StandardWebGPULayout,
    };
  }
}
