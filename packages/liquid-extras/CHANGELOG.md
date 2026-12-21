# Changelog - @small-world-machine/liquid-extras

All notable changes to this package will be documented in this file.
This package adheres to [Semantic Versioning](https://semver.org/).

## [0.2.1] - 2026-12-22

- **Fixed:** Removed double-`2pi` phase scaling in `OilPuddle` rainbow ring shading across GLSL, GLSL100, and WGSL, replaced `pow(1 - NdotV, 4/5)` with explicit multiplication, and honored zero-valued outline/meniscus/rim uniform overrides.
- **Fixed:** Guarded zero-base `pow` calls in `NoirWaterMaterial` (GLSL/WGSL) and non-finite/out-of-range inputs across `OilPuddleMaterial`, `OilSlickMaterial`, `RainPuddleMaterial`, `thinFilm`, `DropProperties`, and `DropRegime`.

## [0.2.0] - 2026-12-21

- **Added:** World-space Ben-Day halftone dot shading inside the mid-shadow posterization band of `NoirWaterMaterial`.
- **Changed:** Re-tuned `OilSlickMaterial` defaults (`reflectionStrength: 0.16`, `reflectionDistortion: 0.09`, `reflectionRoughness: 0.14`, `iridescenceStrength: 0.85`) with luminance-capped multi-channel thin-film chroma reconstruction and darkened obsidian crude-tar base.
- **Fixed:** Replaced `#ifndef GL_ES_VERSION_3_0` with `#if __VERSION__ < 300` and a `v_uv` pool-edge distance proxy inside `NoirWaterMaterial` `main()`, eliminating the solid-white `WEB_GL1` fallback and `WEB_GL2` `depthDiff` redefinition compile error.

## [0.1.0] - 2026-11-07

- **Added:** Initial modular release of art-directed liquid materials and droplet dynamics.
- **Added:** Procedural and stylized liquid materials: `NoirWaterMaterial`, `OilPuddleMaterial`, `OilSlickMaterial`, and `RainPuddleMaterial`.
- **Added:** Physical thin-film iridescence shading utilities.
- **Added:** Dynamic droplet surface interaction: `DropImpactSystem`, `FluidProperties`, `DropSurfaceParams`, and drop regimes.
