# Changelog - @small-world-machine/artistic-extras

All notable changes to this package will be documented in this file.
This package adheres to [Semantic Versioning](https://semver.org/).

## [0.2.1] - 2026-12-22

- **Fixed:** Normalized negative and non-finite hues in `ArtisticColorUtils` and guarded degenerate `smoothstep` and tolerance edge cases.
- **Fixed:** Guarded non-finite viewport dimensions, aspect ratios, sigmas, and blend inputs in `AsciiGrid`, `DualSigmaHalo`, and `StrokeRaster`.

## [0.2.0] - 2026-12-20

- **Added:** 3-tier `AsciiPostProcessor` (`WEB_GL1`/`WEB_GL2`/`WEB_GPU`) with Sobel directional edge glyphs, 3x3 Gaussian-weighted anti-flicker filter, dedicated cell-grid dual-sigma halo pass, and `AsciiGlyphAtlas`.
- **Added:** Standalone 3-tier `DualSigmaHaloPostProcessor` with `DualSigmaHalo` math helpers and `DualSigmaHaloPresets` (`WAVES`, `FILM_HALATION`, `ANAMORPHIC_CRT`).

## [0.1.0] - 2026-11-07

- **Added:** Initial modular release of artistic, stylized, and mixed-media shaders.
- **Added:** Metal relief shading and screen-space relief post-processor (`MetalReliefMaterial`, `MetalReliefScreenMaterial`, `MetalReliefPostProcessor`).
- **Added:** Palette knife impasto stroke rendering and stroke rasterization (`ImpastoStrokeMaterial`, `StrokeRaster`).
- **Added:** Artistic color grading utilities (`ArtisticColorUtils`).
