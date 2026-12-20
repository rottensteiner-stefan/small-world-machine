# @small-world-machine/artistic-extras

> Stylized and mixed-media materials and post-processors for **Small World Machine**. Depends on `@small-world-machine/engine`.

## Contents

- **Materials:** `MetalReliefMaterial`, `MetalReliefScreenMaterial`, `ImpastoStrokeMaterial` (palette-knife impasto).
- **Post:** `MetalReliefPostProcessor`, `AsciiPostProcessor` (with Sobel directional edge glyphs `|-/\`, 3×3 Gaussian-weighted cell filtering, dual-sigma cell-grid halo, and `buildAsciiGlyphAtlas` in `AsciiGlyphAtlas`), `DualSigmaHaloPostProcessor` (standalone sub-resolution dual-sigma halo with `WAVES`, `FILM_HALATION`, and `ANAMORPHIC_CRT` presets).
- **Math:** `ArtisticColorUtils`, `AsciiGrid`, `DualSigmaHalo`, `StrokeRaster`.

## Tier support

GLSL (WebGL2) and WGSL (WebGPU) material paths. `MetalReliefPostProcessor`, `AsciiPostProcessor`, and `DualSigmaHaloPostProcessor` ship WebGL1 (`.glsl100`), WebGL2 (`.glsl`), and WebGPU (`.wgsl`) shaders; both `AsciiPostProcessor` and `DualSigmaHaloPostProcessor` include the separable sub-resolution dual-sigma halo passes on all three tiers. Their `applyToCanvas` helpers run on a target canvas context (`webgl2`, falling back to `webgl`) and throw only if neither is available (fail fast on active use). Materials have no dedicated WebGL1 variant and are not covered by tests there.

## Usage

```typescript
import { ImpastoStrokeMaterial } from "@small-world-machine/artistic-extras";
```
