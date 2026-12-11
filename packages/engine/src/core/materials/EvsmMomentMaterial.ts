import fragGLSL from "./shaders/EvsmMoment.frag.glsl?raw";
import fragGLSL100 from "./shaders/EvsmMoment.frag.glsl100?raw";
import fragWGSL from "./shaders/EvsmMoment.frag.wgsl?raw";
import lineVertGLSL from "./shaders/LineShadow.vert.glsl?raw";
import lineVertWGSL from "./shaders/LineShadow.vert.wgsl?raw";
import { AbstractMaterial } from "./AbstractMaterial.js";
import {
  CullMode,
  MaterialType,
  ShaderFlag,
  ShaderPropertyType,
  Topology,
} from "../../enums/index.js";
import type { Texture } from "../textures/index.js";
import type { RenderManifest, ShaderDefinition } from "../../renderers/shaders/index.js";
import { StandardWebGPULayout } from "../../renderers/shaders/index.js";
import {
  UV_TRANSFORM_FLOAT_COUNT,
  cloneTextureTransforms,
  isIdentityTextureTransform,
  packUvTransformSlot,
  type TextureTransform,
} from "./TextureTransform.js";

/**
 * Configuration options for EvsmMomentMaterial.
 */
export type EvsmMomentMaterialOptions = {
  diffuseMap?: Texture;
  alphaTest?: number;
  /** Optional slot-0 UV transform override (`KHR_texture_transform` / `texCoord`) for alpha cutouts. */
  diffuseTransform?: TextureTransform;
  /** Draw line casters as world-width quads (`LINE_QUADS_SHADER_ID`, ADR 0045). */
  lineQuads?: boolean;
};

/**
 * A specialized material for rendering the EVSM moment texture (ADR 0043): instead of a depth
 * target it writes the 4 exponentially warped variance channels `(e^{cd}, e^{2cd}, -e^{-cd},
 * e^{-2cd})` into an `rgba32float` color attachment. It only evaluates alpha testing if a diffuse
 * texture is provided. The pass attaches an already-rendered depth array layer as its depth
 * attachment with `depthWrite=false` + `depthTest=true` (LEQUAL), so it re-emits moments only for
 * the exact front-most surface the depth pass just wrote -- no second depth buffer, no
 * self-shadowing mismatch.
 */
export class EvsmMomentMaterial extends AbstractMaterial {
  /** Shader id of the line-quad variant (`lineQuads: true`). */
  public static readonly LINE_QUADS_SHADER_ID = `${MaterialType.EVSM}_LineQuads`;

  /** @domain The diffuse texture map used exclusively for alpha testing. */
  public diffuseMap: Texture | undefined;

  /** @domain Alpha cutoff threshold. */
  public alphaTest: number;

  /** @domain Optional slot-0 UV transform (`KHR_texture_transform` / `texCoord`) for alpha cutouts. */
  public diffuseTransform: TextureTransform | undefined;

  /** @derived Line-quad mode only: half the caster's `shadowWidth`, in meters. Set per batch by the pass. */
  public lineHalfWidth: number = 0;

  /** @derived Line-quad mode only: one shadow-map texel in NDC (`2 / resolution`). Set by the pass. */
  public shadowTexelNdc: number = 0;

  private readonly _lineQuads: boolean;
  private readonly _uvTransformsData = new Float32Array(UV_TRANSFORM_FLOAT_COUNT);

  private readonly _opaqueTextures: Record<string, Texture | undefined> = {};
  private readonly _cutoutTextures: Record<string, Texture | undefined> = {
    u_diffuseMap: undefined,
  };

  constructor(options?: EvsmMomentMaterialOptions) {
    super(options?.lineQuads ? EvsmMomentMaterial.LINE_QUADS_SHADER_ID : MaterialType.EVSM);
    this.diffuseMap = options?.diffuseMap;
    this.alphaTest = options?.alphaTest ?? 0.0;
    this.diffuseTransform = options?.diffuseTransform;
    this._lineQuads = options?.lineQuads ?? false;
  }

  /** @inheritdoc */
  public override clone(): EvsmMomentMaterial {
    const copy = super.clone() as EvsmMomentMaterial;
    if (this.diffuseTransform) {
      copy.diffuseTransform = cloneTextureTransforms({ diffuse: this.diffuseTransform })?.diffuse;
    }
    return copy;
  }

  /** @inheritdoc */
  public override getRenderManifest(): RenderManifest {
    if (undefined === this._renderManifest) {
      this._renderManifest = {
        shaderId: this.type,
        properties: {
          u_color: new Float32Array([1, 1, 1, 1]),
          u_specColor: new Float32Array([1, 1, 1, 1]),
          u_texOffset: [0, 0],
          u_texRepeat: [1, 1],
          u_shininess: 0.0,
          u_isTerrain: 0.0,
          u_metallic: 0.0,
          u_roughness: 0.5,
          u_extraParams: [1.0, this.alphaTest, 0, 0], // extraParams.y = alphaTest
          u_liquidParams: [0, 0, 0, 0],
          u_thresholds: [0, 0, 0, 0],
        },
        textures: this.diffuseMap ? this._cutoutTextures : this._opaqueTextures,
        state: {
          culling: CullMode.DEFAULT,
          depthWrite: false,
          depthTest: true,
          transparent: false,
        },
      };
    }

    const props = this._renderManifest.properties as Record<string, unknown>;

    const extra = props["u_extraParams"] as number[];
    extra[1] = this.alphaTest;
    extra[2] = this.shadowTexelNdc;
    extra[3] = this.lineHalfWidth;

    const hasSlotTransform = Boolean(
      this.diffuseMap && this.alphaTest > 0 && !isIdentityTextureTransform(this.diffuseTransform),
    );

    if (this.diffuseMap) {
      if (hasSlotTransform) {
        (props["u_texOffset"] as number[])[0] = 0;
        (props["u_texOffset"] as number[])[1] = 0;
        (props["u_texRepeat"] as number[])[0] = 1;
        (props["u_texRepeat"] as number[])[1] = 1;
      } else {
        (props["u_texOffset"] as number[])[0] = this.diffuseMap.offset.x;
        (props["u_texOffset"] as number[])[1] = this.diffuseMap.offset.y;
        (props["u_texRepeat"] as number[])[0] = this.diffuseMap.repeat.x;
        (props["u_texRepeat"] as number[])[1] = this.diffuseMap.repeat.y;
      }
      this._cutoutTextures["u_diffuseMap"] = this.diffuseMap;
      this._renderManifest.textures = this._cutoutTextures;
    } else {
      (props["u_texOffset"] as number[])[0] = 0;
      (props["u_texOffset"] as number[])[1] = 0;
      (props["u_texRepeat"] as number[])[0] = 1;
      (props["u_texRepeat"] as number[])[1] = 1;
      this._renderManifest.textures = this._opaqueTextures;
    }

    const flags = this._manifestFlags;
    flags.length = 0;
    if (hasSlotTransform) {
      packUvTransformSlot(this._uvTransformsData, 0, this.diffuseTransform, this.diffuseMap);
      props["u_uvTransforms"] = this._uvTransformsData;
      flags.push(ShaderFlag.UV_TRANSFORMS);
      if (this._uvTransformsData[6]! > 0.5) flags.push(ShaderFlag.UV1);
    } else {
      props["u_uvTransforms"] = undefined;
    }
    this._commitFlags();

    const state = this._renderManifest.state!;
    state.culling = this._lineQuads ? CullMode.NONE : this.cullMode;
    state.depthWrite = false;
    state.depthTest = true;
    state.transparent = false;
    if (this._lineQuads) {
      state.topology = Topology.TRIANGLE_LIST;
      state.lineQuads = true;
    } else {
      state.topology = undefined;
      state.lineQuads = undefined;
    }

    return this._renderManifest;
  }

  /** @inheritdoc */
  public override getShaderDefinition(): ShaderDefinition {
    return {
      id: this.type,
      sources: {
        glsl300: {
          vs: this._lineQuads ? lineVertGLSL : "[BASE_VERTEX_HEADER][BASE_VERTEX_MAIN]",
          fs: fragGLSL,
        },
        glsl100: {
          vs: "[BASE_VS]",
          fs: fragGLSL100,
        },
        wgsl: `[WGSL_STRUCTS]\n${this._lineQuads ? lineVertWGSL : "[WGSL_VS]"}\n${fragWGSL}`,
      },
      layout: {
        ...StandardWebGPULayout,
        textures: { u_diffuseMap: { type: ShaderPropertyType.TEXTURE } },
      },
    };
  }
}
