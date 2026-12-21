# Changelog - @small-world-machine/gltf-extensions

All notable changes to this package will be documented in this file.
This package adheres to [Semantic Versioning](https://semver.org/).

## [0.1.2] - 2026-12-22

- **Fixed:** Rejected invalid ETC1-to-ETC2_RGBA8 block coercion and incomplete/multi-base KTX2 RGBA8 mip chains in `BasisTranscoder`, and added buffer-view bounds validation in `KhrTextureBasisu` and `KhrDracoMeshCompression`.
- **Fixed:** Restored `detectBestBlockFormat({ gl })` detection when `tier` is omitted, fixed majority-block selection and weight bit-width validation in `compressedAstcMirror`/`compressedBc7Mirror`, and hardened `DracoDecoder`/`DracoWasmDecoder` input validation.

## [0.1.1] - 2026-11-22

- **Added:** Tier-aware and device-aware block-compression format selection (`BlockFormatCapabilities`, `detectBestBlockFormatForCapabilities`) covering WebGPU, WebGL2, and WebGL1 without cross-tier downgrade.
- **Added:** `resetCachedBlockFormat()` for multi-context hosts and isolated unit testing.
- **Changed:** Aligned package versioning to independent semantic versioning starting at `0.1.1`.

## [0.1.0] - 2026-11-07

- **Added:** Initial modular release of Small World Machine glTF extensions.
- **Added:** `KHR_draco_mesh_compression` loader with WebAssembly decoder integration.
- **Added:** `KHR_texture_basisu` loader with KTX2 / Basis Universal transcoder (BC7, ASTC, ETC2, BC3, RGBA8 fallback).
- **Added:** Extension registration entry point via `@small-world-machine/gltf-extensions/register`.
