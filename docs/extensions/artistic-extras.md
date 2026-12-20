# Artistic Extras (`@small-world-machine/artistic-extras`)

`@small-world-machine/artistic-extras` is an optional ecosystem package that provides painterly materials and image processing: metal wall relief, impasto strokes and selective color isolation. It depends on `@small-world-machine/engine`.

## Import

```typescript
import {
  MetalReliefMaterial,
  MetalReliefScreenMaterial,
  ImpastoStrokeMaterial,
  MetalReliefPostProcessor,
  AsciiPostProcessor,
  AsciiGrid,
  DualSigmaHaloPostProcessor,
  DualSigmaHaloPresets,
  ArtisticColorUtils,
} from "@small-world-machine/artistic-extras";
```

`StrokeRaster` exports the DOM-free stroke math (`pressureToBrush`, `interpolateStrokeSteps`, `buildStrokeSplats`).

## Components

| Class | Description |
|---|---|
| `MetalReliefMaterial` | Metal wall relief material. Options: `diffuseMap`, `color`, `paletteKnifeStrength`, `paletteKnifeScale`, `scratchIntensity`, `scratchScale`, `edgeBevelStrength`, `wireMeshStrength`, `wireMeshScale`, `wetRainStreaks`, `rustStrength`, `colorPopTargetHue`, `colorPopTolerance`, `colorPopDesaturation`, `metallic`, `roughness` |
| `MetalReliefScreenMaterial` | Turns a 2D image (`diffuseMap`) into a metal relief with Sobel embossing (`reliefStrength`), palette knife, scratches and color isolation (`targetHue`, `hueTolerance`, `desaturation`). `splitPosition` shows a before/after split. |
| `ImpastoStrokeMaterial` | Live impasto material. `paintMap`, `dirMap` (canvas textures the app re-uploads while painting) and `baseMap` are all required. Options: `brushRelief`, `smearDistance`, `edgeLift`, `paintOpacity`, `metallic`, `roughness`. |
| `MetalReliefPostProcessor` | Screen-space version of the relief effect with the same parameters. `applyToCanvas(sourceCanvas, targetCanvas?)` filters a canvas through WebGL into a different canvas (a new one when omitted); shaders exist for WebGL1, WebGL2 and WebGPU (`targetFormat` option selects the WebGPU color format). The GL pass restores the GL state it touches. The three materials are deliberately stylized-unlit: they ignore scene lights/shadows/IBL, use their own key light (`lightDirection` on MetalRelief/ImpastoStroke), bound their energy (diffuse <= albedo, metallic darkens diffuse, specular and result clamped to 1), and take their view vector and fog from the camera. They carry their parameters in `u_matParam0..3` lanes (ADR 0039). |
| `AsciiPostProcessor` | Screen-space ASCII renderer with an aspect-preserving BOX-downsampled glyph atlas (`buildAsciiGlyphAtlas`), 3×3 Gaussian-weighted cell anti-flicker filtering, Sobel directional edge glyphs (`|-/\`), and a separable dual-sigma Gaussian cell-grid halo pass composited via screen blend on WebGL1, WebGL2, and WebGPU (`prepareGPU` / `renderGPU` / `encodeGPU`, `renderGL`, `applyToCanvas`). Options: `cellHeight`, `cellAspect`, `ramp`, `fontFamily`, `contrast`, `haloIntensity`, `backgroundOpacity`, `monoColor`, `edgeThreshold`, `targetFormat`. |
| `AsciiGrid` | Pure DOM-free grid, glyph-selection, Sobel edge-orientation classifier, halo-sigma, bounding-box, placement, BOX-downsample atlas packing, and screen-blend helpers shared by `AsciiGlyphAtlas` and `AsciiPostProcessor`. |
| `DualSigmaHaloPostProcessor` | Standalone sub-resolution dual-sigma halo post-processor (linear near glow + `light^farPower` highlight halo, optional anisotropy and tint, screen-blend composite) on WebGL1, WebGL2, and WebGPU (`prepareGPU` / `renderGPU` / `encodeGPU`, `renderGL`, `applyToCanvas`). Ships `DualSigmaHaloPresets` (`WAVES`, `FILM_HALATION`, `ANAMORPHIC_CRT`). |
| `DualSigmaHalo` | Pure DOM-free grid divisor, isotropic/anamorphic sigma, guarded highlight-power, and lobe-combine math helpers plus `DualSigmaHaloPresets`. |
| `ArtisticColorUtils` | RGB/HSV conversion, color-pop isolation, rust/steel tone mapping |

## Example

```typescript
const ascii = new AsciiPostProcessor({
  cellHeight: 12,
  haloIntensity: 1.0,
  monoColor: null,
});
ascii.applyToCanvas(sourceCanvas, overlayCanvas);
```

```typescript
plane.material = new MetalReliefMaterial({
  diffuseMap: await Texture.fromUrl("/assets/painting.webp", { flipY: true }),
  paletteKnifeStrength: 0.8,
  scratchIntensity: 0.5,
  colorPopTargetHue: 0.0, // red stays colored, the rest is desaturated
});
```

## Related

Showcase 41 (`apps/showcases/41/`)
