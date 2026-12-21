import { describe, expect, it } from "vitest";
import { detectBestBlockFormat, resetCachedBlockFormat } from "../src/basisu/compressedFormats.js";
import { BasisTranscoderFormat } from "../src/basisu/basisTypes.js";

// K01 (a): `detectBestBlockFormatUncached` must be WebGL1-aware. The decoded KTX2 bytes fan out to
// whichever renderer the APP uses, and a WebGL1 context cannot consume every WebGL2 candidate --
// ETC2/EAC is WebGL2-core-only (`WEBGL_compressed_texture_etc` is rarely exposed on WebGL1) and
// BC7 needs `EXT_texture_compression_bptc`. When the hidden WebGL1 probe cannot consume the chosen
// candidate, `null` is returned so callers decode to RGBA8 -- correct on every tier -- instead of
// handing WebGL1 a block format its upload path renders as a white placeholder (K01).

interface ProbeResult {
  format: number | null;
  lostGl2: boolean;
  lostGl1: boolean;
}

function runUncachedProbe(
  gl2Exts: readonly string[] | null,
  gl1Exts: readonly string[] | null,
): ProbeResult {
  let lostGl2 = false;
  let lostGl1 = false;
  const makeContext = (
    exts: readonly string[],
    markLost: () => void,
  ): { getExtension: (name: string) => object | null } => ({
    getExtension: (name: string): object | null => {
      if (name === "WEBGL_lose_context") {
        return { loseContext: markLost };
      }
      return exts.includes(name) ? {} : null;
    },
  });
  const fakeDoc = {
    createElement: (): { getContext: (kind: string) => object | null } => ({
      getContext: (kind: string): object | null => {
        if (kind === "webgl2") {
          return gl2Exts === null
            ? null
            : makeContext(gl2Exts, () => {
                lostGl2 = true;
              });
        }
        if (kind === "webgl") {
          return gl1Exts === null
            ? null
            : makeContext(gl1Exts, () => {
                lostGl1 = true;
              });
        }
        return null;
      },
    }),
  };

  const prev = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    value: fakeDoc,
    configurable: true,
    writable: true,
  });
  try {
    resetCachedBlockFormat();
    const format = detectBestBlockFormat();
    return { format, lostGl2, lostGl1 };
  } finally {
    resetCachedBlockFormat();
    if (prev) {
      Object.defineProperty(globalThis, "document", prev);
    } else {
      delete (globalThis as { document?: unknown }).document;
    }
  }
}

describe("WebGL1-aware block-format detection (K01 a)", () => {
  it("demotes WebGL2 candidates that WebGL1 cannot consume and releases both probe contexts", () => {
    expect(runUncachedProbe(["EXT_texture_compression_bptc"], [])).toEqual({
      format: null,
      lostGl2: true,
      lostGl1: true,
    });
    expect(
      runUncachedProbe(["EXT_texture_compression_bptc"], ["WEBGL_compressed_texture_bptc"]),
    ).toEqual({
      format: BasisTranscoderFormat.BC7,
      lostGl2: true,
      lostGl1: true,
    });
    expect(runUncachedProbe(["WEBGL_compressed_texture_astc"], [])).toEqual({
      format: null,
      lostGl2: true,
      lostGl1: true,
    });
    expect(runUncachedProbe([], [])).toEqual({
      format: null,
      lostGl2: true,
      lostGl1: true,
    });
    expect(runUncachedProbe([], ["WEBGL_compressed_texture_etc"])).toEqual({
      format: BasisTranscoderFormat.ETC2,
      lostGl2: true,
      lostGl1: true,
    });
    expect(runUncachedProbe(null, [])).toEqual({
      format: null,
      lostGl2: false,
      lostGl1: false,
    });
  });

  it("returns null (RGBA8 fallback) in a canvas-less environment", () => {
    // vitest runs in a node environment without `document`: no probe context can exist, so the
    // contract is the uncompressed RGBA8 fallback -- never a format guess the tier cannot consume.
    expect(typeof document).toBe("undefined");
    resetCachedBlockFormat();
    expect(detectBestBlockFormat()).toBeNull();
  });

  it("detects WebGPU, WebGL2, and WebGL1 formats independently when capabilities are supplied (AS01/AS02)", () => {
    expect(
      detectBestBlockFormat({
        tier: "webgpu",
        gpuFeatures: new Set(["texture-compression-bc"]),
      }),
    ).toBe(BasisTranscoderFormat.BC7);

    expect(
      detectBestBlockFormat({
        tier: "webgpu",
        gpuFeatures: new Set(["texture-compression-astc"]),
      }),
    ).toBe(BasisTranscoderFormat.ASTC_4x4);

    expect(
      detectBestBlockFormat({
        tier: "webgpu",
        gpuFeatures: new Set(["texture-compression-etc2"]),
      }),
    ).toBe(BasisTranscoderFormat.ETC2);

    expect(detectBestBlockFormat({ tier: "webgpu", gpuFeatures: new Set() })).toBeNull();

    // WebGL2 with no BPTC/ASTC still selects core ETC2 without being downgraded by WebGL1.
    const fakeGl2 = { getExtension: () => null } as unknown as WebGL2RenderingContext;
    expect(detectBestBlockFormat({ tier: "webgl2", gl: fakeGl2 })).toBe(BasisTranscoderFormat.ETC2);

    // WebGL1 with S3TC selects BC3 rather than dropping to RGBA8.
    const fakeGl1 = {
      getExtension: (name: string) => (name === "WEBGL_compressed_texture_s3tc" ? {} : null),
    } as unknown as WebGLRenderingContext;
    expect(detectBestBlockFormat({ tier: "webgl1", gl: fakeGl1 })).toBe(BasisTranscoderFormat.BC3);

    // Passing `{ gl }` without `tier` must still inspect the supplied context.
    const gl2NoTier = {
      texImage3D: (): void => {},
      getExtension: (): null => null,
    } as unknown as WebGL2RenderingContext;
    expect(detectBestBlockFormat({ gl: gl2NoTier })).toBe(BasisTranscoderFormat.ETC2);

    const gl2BptcNoTier = {
      texImage3D: (): void => {},
      getExtension: (name: string) => (name === "EXT_texture_compression_bptc" ? {} : null),
    } as unknown as WebGL2RenderingContext;
    expect(detectBestBlockFormat({ gl: gl2BptcNoTier })).toBe(BasisTranscoderFormat.BC7);

    const gl1NoExtNoTier = { getExtension: (): null => null } as unknown as WebGLRenderingContext;
    expect(detectBestBlockFormat({ gl: fakeGl1 })).toBe(BasisTranscoderFormat.BC3);
    expect(detectBestBlockFormat({ gl: gl1NoExtNoTier })).toBeNull();
  });
});
