import type { Texture, CubeTexture } from "../../core/textures/index.js";
import type { BlendingMode, CullMode, Topology, WireframeMode } from "../../enums/index.js";
import { ShaderFlag } from "../../enums/index.js";
/**
 * Manifest flag for materials that read per-vertex colors (`a_color`, RGBA, white when the mesh
 * has none). The renderers bind the color stream only for programs/pipelines compiled with it.
 */
export const VERTEX_COLOR_FLAG = ShaderFlag.VERTEX_COLOR;

/**
 * Manifest flag for materials whose colour comes from a bound ramp texture (`StylizedWaterMaterial.rampMap`).
 * With `quality.disableTextures` every texture reads white, so renderers drop this flag and the shader
 * falls back to its built-in colour path instead of painting the surface white.
 */
export const RAMP_LUT_FLAG = ShaderFlag.RAMP_LUT;

/** Bitmask bits for `RenderManifest.flagMask` (O(1) hot-path checks without `flags.includes()`). */
export const MANIFEST_FLAG_TRANSMISSION = 1 << 0;
export const MANIFEST_FLAG_VERTEX_COLOR = 1 << 1;

const _flagsWithoutTextures: WeakMap<string[], string[]> = new WeakMap();
const _flagsWithCheapIridescence: WeakMap<string[], string[]> = new WeakMap();

/**
 * Returns the flags a renderer should compile with: texture-only flags are dropped when textures are disabled,
 * and iridescent programs get `USE_IRIDESCENCE_CHEAP` when `cheapIridescence` is on (the WebGPU / WebGL2 model
 * switch of ADR 0055; WebGL1 always runs the cheap model and does not pass it). Allocation-free after the first
 * call per input array.
 */
export function resolveManifestFlags(
  flags: string[] | undefined,
  disableTextures: boolean | undefined,
  cheapIridescence?: boolean,
): string[] | undefined {
  let resolved = flags;
  if (disableTextures && undefined !== resolved && resolved.includes(RAMP_LUT_FLAG)) {
    let withoutTextures = _flagsWithoutTextures.get(resolved);
    if (undefined === withoutTextures) {
      withoutTextures = resolved.filter((f: string): boolean => f !== RAMP_LUT_FLAG);
      _flagsWithoutTextures.set(resolved, withoutTextures);
    }
    resolved = withoutTextures;
  }
  if (
    cheapIridescence &&
    undefined !== resolved &&
    resolved.includes(ShaderFlag.IRIDESCENCE) &&
    !resolved.includes(ShaderFlag.IRIDESCENCE_CHEAP)
  ) {
    let cheap = _flagsWithCheapIridescence.get(resolved);
    if (undefined === cheap) {
      cheap = [...resolved, ShaderFlag.IRIDESCENCE_CHEAP];
      _flagsWithCheapIridescence.set(resolved, cheap);
    }
    resolved = cheap;
  }
  return resolved;
}

/**
 * Optional GPU state overrides for a draw call.
 */
export interface RenderState {
  culling?: CullMode | undefined;
  blending?: BlendingMode | undefined;
  depthWrite?: boolean | undefined;
  depthTest?: boolean | undefined;
  transparent?: boolean | undefined;
  /** Whether this object should be treated as a camera-facing sprite (billboarding). */
  isSprite?: boolean | undefined;
  /**
   * Whether this object is a box-projected decal: the scene routes it to `RenderList.decals`
   * (drawn after the opaque pass, before transparents) instead of the opaque or transparent list.
   */
  isDecal?: boolean | undefined;
  /** The primitive topology (e.g., TRIANGLE_LIST or LINE_LIST). Defaults to TRIANGLE_LIST. */
  topology?: Topology | undefined;
  /** The wireframe mode. Defaults to "structural". */
  wireframeMode?: WireframeMode | undefined;
  /**
   * Opt-out of the GPU depth pre-pass (see DepthPrePassGPU). Materials whose custom shading the
   * shared depth pipeline cannot faithfully reproduce (custom shaders with world-space vertex
   * deformation) or geometries that must never occlude (wireframes, sprites) set this to `true`
   * so the pre-pass skips them WITHOUT having to maintain a growing list of shaderIds/prefixes
   * in the pass itself. Note this is independent of `depthWrite`/`transparent` -- a material may
   * still legitimately want to write depth in its OWN pass while staying out of the pre-pass.
   */
  skipDepthPrePass?: boolean | undefined;
  /**
   * World width (meters) of the shadow a LINE_LIST caster casts. `0`/unset keeps the 1-texel
   * line; `> 0` makes the shadow passes draw the edges as quads of this width (ADR 0045).
   */
  shadowWidth?: number | undefined;
  /**
   * Set by the shadow passes' line-quad depth/EVSM materials: draw the caster's edge ribbon
   * (`LineShadowRibbon`) instead of its own vertex/index buffers.
   */
  lineQuads?: boolean | undefined;
}

/**
 * The RenderManifest is the "order sheet" that a material
 * passes to the renderer to describe its requirements.
 */
export interface RenderManifest {
  /** The ID of the shader to use. */
  shaderId: string;

  /**
   * The properties (uniforms) for the material.
   * Key: Property name as defined in ShaderDefinition layout.
   */
  properties: Record<string, unknown>;

  /**
   * The textures for the material.
   * Key: Texture name as defined in ShaderDefinition layout.
   */
  textures: Record<string, Texture | CubeTexture | undefined>;

  /** Optional shader flags to compile variants (e.g. USE_TEXTURE_ARRAY) */
  flags?: string[] | undefined;

  /** Optional bitmask of hot-path flags (`MANIFEST_FLAG_*`) for O(1) per-object checks. */
  flagMask?: number | undefined;

  /**
   * Optional GPU state overrides for this specific draw call.
   */
  state?: RenderState | undefined;
}
