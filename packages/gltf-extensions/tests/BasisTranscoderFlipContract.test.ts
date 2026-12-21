import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { Texture } from "@small-world-machine/engine";
import { BasisTranscoder } from "../src/basisu/BasisTranscoder.js";
import { BasisWasmTranscoder } from "../src/basisu/BasisWasmTranscoder.js";
import { BasisTranscoderFormat } from "../src/basisu/basisTypes.js";

// K02: KTX2-decoded content must share the pipeline decode orientation ("Human Convention First",
// `Texture.fromUrl` defaults to `flipY: true` -- every PNG/JPEG asset is decode-flipped).

const vendorDir = fileURLToPath(new URL("../vendor/basis/", import.meta.url));
const fixtureDir = fileURLToPath(new URL("./fixtures/ktx2/", import.meta.url));

function asArrayBuffer(source: Uint8Array<ArrayBufferLike>): ArrayBuffer {
  return source.buffer.slice(
    source.byteOffset,
    source.byteOffset + source.byteLength,
  ) as ArrayBuffer;
}

describe("KTX2 decode orientation (K02)", () => {
  it("loads non-KTX2 blobs with flipY: true and revokes the temporary object URL", async () => {
    const fromUrlSpy = vi.spyOn(Texture, "fromUrl").mockResolvedValue(Texture.empty());
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL");
    try {
      const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
      await BasisTranscoder.transcode(pngHeader, "image/png");
      expect(fromUrlSpy).toHaveBeenCalledTimes(1);
      expect(fromUrlSpy).toHaveBeenCalledWith(expect.stringMatching(/^blob:/), { flipY: true });
      expect(revokeSpy).toHaveBeenCalledTimes(1);
    } finally {
      fromUrlSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it("flips decoded RGBA rows vertically on every mip level in RawMipChain (AS03 / K02)", async () => {
    const wasmBinary = asArrayBuffer(readFileSync(vendorDir + "basis_transcoder.wasm"));
    const ktx2Bytes = readFileSync(fixtureDir + "2d_etc1s.ktx2");
    const raw = await BasisWasmTranscoder.transcode(new Uint8Array(ktx2Bytes), {
      wasmBinary,
      format: BasisTranscoderFormat.RGBA32,
    });
    const texture = await BasisTranscoder.transcode(asArrayBuffer(ktx2Bytes), "image/ktx2", {
      wasmBinary,
      format: "rgba8",
    });

    const chain = texture.rawMipChain!;
    expect(chain).toBeDefined();
    expect(chain.mipData).toHaveLength(raw.images.length);
    for (let level = 0; level < raw.images.length; level++) {
      const srcPlane = raw.images[level]!;
      const dstData = chain.mipData[level]!;
      const stride = srcPlane.width * 4;
      expect(dstData.length).toBe(srcPlane.data.length);
      for (let y = 0; y < srcPlane.height; y++) {
        const srcRow = srcPlane.height - 1 - y;
        const srcStart = srcRow * stride;
        const dstStart = y * stride;
        expect(dstData.subarray(dstStart, dstStart + stride)).toEqual(
          srcPlane.data.subarray(srcStart, srcStart + stride),
        );
      }
    }
  });
});
