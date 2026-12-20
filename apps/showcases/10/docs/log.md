# Showcase 10 – Waterworld & Liquid Gallery – Dev Log

Living log. Newest entries at the bottom, nothing is deleted.

## Pool inventory (state 2026-10-10)

16 pools on a 4 x 4 grid (`PoolLayout.ts`, pitch 9 x 15 m, centered on the origin). Each pool is one entry in `PoolPresets.ts`.

| Row | Pools |
|---|---|
| 0 | clear-water, wave-rider (buoyancy, density 1.0), dead-sea (buoyancy, density 1.24), toon-water |
| 1 | bold-anime, soft-watercolor, painterly-sparkle, dredge |
| 2 | noir-graphic, molten-lava, toxic-slime, petroleum-oil |
| 3 | lava-volcanic, lava-infernal, lava-plasma, lava-toxic (Stylized Lava) |

`POOL_GRID_ROWS` stays 3 on purpose: row 3 hangs southward off the original grid, so rows 0-2 keep their world positions and goldens.

## Tools

- **LiveTunePad** (`LiveTunePad.ts`): keyboard tuning of the toon pool's `StylizedWaterMaterial` (keys 0, G, arrows). Only active with `?tune=1`; detached in `destroy()`.
- **Golden mode** (`GoldenCapture.ts`): `?rendererType=<R>&__golden=<poolKey>&__goldenView=top|oblique&__goldenFrames=<N>`. Pins a 1024x576 surface, resets the clock and the buoyancy bodies, steps N frames at 1/60 s, then replays `step(0)` so the buffer stays presentable. Driven by `scripts/goldens/capture.js`. The tile textures use a seeded RNG injected into the texture factories (no global `Math.random` override any more).
- **`?__rampVerify=1`**: installs `window.__rampVerify` for scratch checks of `StylizedWaterMaterial.rampMap`.

## 2026-10-10 – Stylized Lava port (v0.100.x)

Decision: the four south-terrace pools use the engine's `StylizedLavaMaterial` (port of MinionsArt "Astro Kat"), one pool per `RampLUT` preset; `lava-volcanic` is the faithful two-color reference without ramp, the other three differ only in ramp, flow speeds and fissure/shore colors.

- The shader needs the PolyBrush vertex-color mask. We paint it in code: `createLavaSurface()` builds a horizontal `Ground` and writes red = 1 in the pool, falling to 0.15 at the walls (smoothstep over 0.45 m) so crust and waves calm down at the rim. This is why `Mesh` got vertex-color plumbing (separate vertex-color buffer, GL1/GL2/WebGPU), and why `PoolPreset.createSurface` replaces the default vertical `Plane`.
- `waveHeight` 0.07 instead of Astro Kat's 0.28 (that value is scaled for a lake).
- With a ramp the HDR-hot ramp colors get `brightnessUnderLava 0.9 / brightnessTopLava 2.2 / tintOffset 0.85`.
- Inputs `lava_main.webp` / `lava_distort.webp` come from `scripts/gen-lava-textures.mjs`, sampled at world XZ, so they repeat.

## 2026-10-10 – Decomposition of showcase.ts

`showcase.ts` had grown to 2766 lines (`setupScene` ~700 lines with 12 near-identical pool blocks). Split without behavior change:

| File | Content |
|---|---|
| `PoolLayout.ts` | constants, `PoolKey`, grid cells, `poolWorldPosition` |
| `PoolPresets.ts` | the 16 pools as data (`POOL_PRESETS`), lava surface painting |
| `PoolProps.ts` | `PropSpec` + `PoolProps` (crate, ball, debris, barrel, buoy, gear, pipe) |
| `PoolTextures.ts` | procedural tile / crate / buoy canvas textures, tile palettes |
| `PoolBehaviors.ts` | `PoolHomeBehavior`, `SplashDropBehavior` (magic numbers now named) |
| `GoldenCapture.ts` | golden mode, ramp verify hook |
| `showcase.ts` | scene assembly (~800 lines), pool building, signboards, per-frame update |

Review fixes done in the same pass: global `Math.random` override removed (RNG injected), golden resize listener / repaint rAF released in `destroy()`, LiveTunePad behind `?tune=1` and detached, noir ripple tuples reused per frame, noir pool position computed once, orphaned `_buildPool` JSDoc restored.

Verification: pixel comparison of all 16 pools (GL2, top view) before/after = 0 differing pixels. Note: other agents edit the engine concurrently, so the comparison is only meaningful when old and new showcase are built back to back against the same engine state.

Assets: removed unused `crate_*.webp` (16) and `grass.png` from this app's assets (about 9.5 MB; Showcase 12 has its own copies). Known leftovers, not touched: other unreferenced maps in `assets/` (`lava*`, `rock*`, `sand`, `slime*` non-bubble variants), and the scratched-steel texture set is duplicated in Showcases 12, 28 and 30.

Not done: procedural canvas textures have no dispose path (`Texture` has no `dispose()`), so they are only released with the engine instance.

## 2026-10-21 – 3D Depth & Foliage for Grass Surface

Upgraded the flat ground plane to full PBR lighting and 3D silhouette foliage:
- **Ground Material (PBR):** Replaced `WorldMaterial` (flat Lambert diffuse) with `StandardMaterial`.
- **Texture Maps:** Generated multi-scale Sobel `grass_normal.webp`, micro-roughness `grass_roughness.webp`, and cavity `grass_ao.webp` from `grass.webp`. Directional sun, point lights (lava/slime), and cascaded shadow maps now react plastically with blade micro-relief.
- **3D Foliage & Silhouette (`BillboardInstancer`):** Generated `grass_tuft.webp` (512x512 alpha-tested blade clump). Instantiated 750 camera-facing billboard tufts hugging the concrete pool curb edges and scattered along walkways, breaking up the harsh 90-degree pool rim intersections.


### 2026-10-25 (WebGL2: PCSS-Schatten auf Flüssigkeiten)
- Die Liquid-Shader (`dir_shadow.glsl`, eigener Header) nutzen unter WebGL2 jetzt dieselbe PCSS-Funktion wie die Standard-Materialien (Chunk `DIR_PCSS`, ADR 0006) statt festem 3×3-PCF. `quality.shadowSoftness`/`shadowMaxPcfRadius` wirken damit auch auf Schatten auf Wasseroberflächen. Live geprüft: alle 12 Flüssigkeiten rendern unter WebGL2, Konsole fehlerfrei.

### 2026-10-26 (Planar-Reflexion auf Wasser)
- Alle OpenWater- und StylizedWater-Becken (Noir ausgenommen) spiegeln die Szene über **einen** gemeinsamen `PlanarReflectionNode` auf `LIQUID_Y` (alle Becken teilen die Ebene); die Flächen aller Becken stehen in `excludedObjects`. Der Node schneidet per schräger Near-Plane alles unter Wasserlinie − 0,15 m ab (`REFLECTION_CLIP_DEPTH`): Beckenböden (−1,35 m) fallen raus, Gras und Randsteine bleiben.
- `?reflection=0|1` erzwingt aus/an; ohne Parameter an, im Golden-Modus aus (die Baselines kennen die Spiegelung nicht, Golden-Aufnahmen bleiben pixelgleich). `?__golden=<pool>&__goldenView=oblique&reflection=1` liefert eine deterministische Nahaufnahme zur Sichtprüfung.
- Live geprüft auf WebGPU, WebGL2, WebGL1 (Kiste, Ball, Fass und Himmel spiegeln sich unter der Wasserlinie, Orientierung stimmt). Kosten: eine zweite Szenen-Pass pro Frame.

### 2026-11-02 — GoldenCapture on shared base
- `GoldenCapture.ts` now delegates query parsing, surface pinning, resize handler, ready signal, frame stepping and repaint to `apps/showcases/shared/GoldenCapture.ts` (`GoldenSession`, `parseGoldenSpec`, `lookupOwn`); only the showcase-specific mapping/hooks stay here. Public API (`GoldenCapture`, `parseGoldenSpec`, options) unchanged, `showcase.ts` untouched.
- Pool-key lookups are prototype-safe (`__golden=constructor` -> `Unknown __golden pool` in `meta.error`, no TypeError).
- Byte-stability verified: pre/post gl2 captures pixel-identical (see `apps/showcases/tests/GoldenCapture.test.ts` for parser/session tests).

### 2026-11-02 — Water look change from the shader-math audit (engine, no showcase code change)
- **Single Beer-Lambert pass** in `OpenWater` / `StylizedWater` (all tiers, commit `c3cd0fc4`): the old
  `mix(deep, seabed*T + scatter*(1-T), T)` attenuated the seabed by T². Now `seabed*T + deep*(1-T)`;
  endpoints (T=0 / T=1) unchanged, mid depths clearer and brighter.
- **Refraction + mirror distortion via `worldDirToScreen`** (OpenWater, StylizedWater, FluidSurface; all
  tiers): the wave normal's world `.xz` was used as a screen-UV offset, so the distortion rotated with the
  camera yaw; WGSL also disagreed in sign with GLSL `(n.x, -n.z)` vs `n.xz`. Now projected through `vp`.
- **Golden A/B** (c61da5fb → c3cd0fc4, same Chrome 156, real `build:showcases`): only the water presets
  drift (0.5–11.8 %, `wave-rider__top` largest, inspected: clearer water, no artefacts); lava / slime /
  crude oil / dredge byte-identical or noise. **Liquid baseline re-captured** (`25c7ef16`, 32/32, no
  console errors; old baseline was Chrome 152).
- Noted, not traced: in a live frame the crude-oil pool looked grey-blue on WebGPU vs reddish on WebGL2
  (may be animation timing) — audit ledger item S9.

## 2026-11-07 · Tone Curve Pinned to Reinhard

* Engine default tone curve became `PBR_NEUTRAL`; this showcase pins `quality.toneMapping = ToneMappingMode.REINHARD` (its former implicit forward curve). Per-channel Reinhard keeps the emissive lava/slime pools on the red -> yellow -> white path; Neutral turned the lava cracks salmon-pink (goldens 2-10 % drift).
* Verification: liquid goldens 32/32 within tolerance again (gl2).

## 2026-11-21 · OilSlick GL2 ↔ WebGPU Parity Fix (Audit S9 / Backlog 2026-10-26)

* **Root cause:** `OilSlickMaterial` called `waterHash()` inside `oilValueNoise()`, while `liquid_worley_noise.glsl` (`fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453123)`) and `liquid_worley_noise.wgsl` (Dave Hoskins polynomial hash) used different hash functions. On `petroleum-oil`, the resulting `oilFlow` noise mismatch shifted both patch placement and thin-film interference phase (`grey-blue` on WebGPU vs `reddish` on GL2). `toxic-slime` was already parity-clean on HEAD (0.0000–0.0002% vs baseline).
* **Fix:** `OilSlickMaterial.ts` now defines an identical self-contained `oilHash(p)` across GLSL and WGSL matching `liquid_worley_noise.glsl`, leaving GL2 golden baselines 0.0000% byte-identical while aligning WebGPU sheen patches and hues with GL2.
* **Verification:** `gl2` vs `.agents/goldens/liquid/baseline` (`petroleum-oil` top/oblique = `0.0000%` byte-identical); `gpu` vs `gl2` (`petroleum-oil__top` `0.1149%`, `petroleum-oil__oblique` `0.3560%`), visually confirmed matching sheen patches and colors.
## 2026-11-22 · WaterQuadtree CDLOD Integration (Backlog 2026-10-10)

* **Integration:** Mounted continuous `WaterQuadtree` (`CDLOD` quadtree ocean plane at `LIQUID_Y + 0.02`, size 1024m, 16 edge-stitching LOD boundary variants) as an interactive opt-in mode (`?quadtree=1`).
* **HUD & Controls:** Added interactive `ShowcaseDrawer` HUD (`Hud.ts`) with live quadtree controls:
  - Toggle quadtree ocean (`Q` key or switch in HUD)
  - Wireframe mode (`W` key or switch in HUD)
  - Slider controls: Max Level (1–8), Leaf Segments (4–32), LOD Distance Factor (0.5–4.0)
  - Live quadtree telemetry display (visible leaves, nodes rendered, camera distance, memory overhead)
* **Preservation:** Default showcase runs remain strictly on individual 4x4 pool grid; golden baselines remain 100% byte-identical (`__golden` runs keep quadtree disabled).
* **Verification:** `SHOWCASE_TEST_CONCURRENCY=1 node .agents/scripts/check-showcases.js 10` passes all 3 tiers (`WEB_GL1`, `WEB_GL2`, `WEB_GPU`, 0 failures).

## 2026-11-22 · WaterQuadtree Removal (Relocated to Showcase 53)

* **Relocation:** Removed `WaterQuadtree` and `Hud.ts` from Showcase 10. The continuous CDLOD quadtree ocean was relocated to Showcase 53 (Dark Fortress / Wassermond) where it serves as a full-featured ocean geometry backend alongside `OceanGridGeometry`.
* **State:** Restored Showcase 10 to its clean, lightweight 16-pool gallery baseline.

## 2026-12-20 · Camera Floor Clamp Above Pool Rim

* **Root cause:** `Showcase.update()` clamped `camera.position.y` *before* `camera.update()` ran `FPSController.update()`, allowing `KeyQ` descent to push the camera under the `y = 0` meadow within the same frame; `_minEyeHeight = 0.1` also sat flush on the `+0.10 m` pool curb with zero near-plane clearance (`defaultNear = 0.1 m`).
* **Fix (`PoolLayout.ts`, `showcase.ts`):** Exported `POOL_RIM_TOP_Y` (`WALL_CENTER_Y + WALL_HEIGHT / 2 = 0.10`), raised `_minEyeHeight` to `POOL_RIM_TOP_Y + 0.25` (`0.35 m`), and registered `camera.setConstraints({ min: new Vector3D(-Infinity, this._minEyeHeight, -Infinity) })` so `FPSStrategy.update()` clamps `camera.position.y` *after* `FPSController.update()` and *before* `updateViewMatrix()` and rendering.

## 2026-12-20 · 2x2 Ocean Surf Basin (Beach, Rocks & Stylized Palm)

* **Goal:** Embed the engine's `OceanMaterial` into Showcase 10 as a ~2x2 coastal basin with an irregular gently sloping sandy beach, breaking surf, NW coastal rocks, and a stylized 3D palm tree without altering any of the 16 existing pools or their 32 Liquid Golden baselines.
* **Implementation (`OceanSurfPool.ts`, `showcase.ts`, `index.html`):**
  * Added `OceanSurfPool.ts`: `13.916 m x 13.916 m` (`98` tiles outer, `3`-tile `tiles.salt` curb rim, `OCEAN_WATER_Y = -0.04 m`, `OCEAN_FLOOR_Y = -1.65 m`) placed in the East wing at `(28.0, 0, 7.5)`.
  * Sculpted `64x64` irregular sandy seabed + matching procedural diffuse/normal/roughness maps (dry golden berm in NE corner, moist swash zone along the curved shoreline, broad shallow surf ramp for breaking bores and caustics, raised NW reef shelf).
  * Added 7 displaced coastal granite/basalt boulders in the NW corner, a swaying stylized 3D palm tree (11-segment curved trunk, 3 coconuts, 9 double-sided serrated fronds), and a procedural daylight sky `CubeTexture` so `OceanMaterial` reflects bright sky/sun on WebGPU without scene IBL.
  * Configured `OceanMaterial` (`80x80` tucked water sheet, `fftEnabled: true`, `fftPatchSize: 28`, `windDirection: (0.78, -0.62)`, `waveScale: 0.46`, `waveWavelength: 4.8`, `foamDistance: 2.15`, `causticsStrength: 0.78`, planar reflection reuse).
  * Generalized `_buildGroundWithPoolHoles` to accept arbitrary rectangular footprints and guarded both the extra meadow hole, grass-tuft exclusion/perimeter append, and basin build behind `undefined === this._golden`.
  * Added `BeachProps.ts`: two coopered vintage wooden rum barrels (`Barrel`, recessed `HollowCylinder` chimes, `Disk` lids, 4 proud rusted-iron hoops, procedural weathered oak/rust PBR maps with distressed chalky `XXX` stencils on opposing bellies and lids) half-buried in the NE beach sand.

## 2026-12-20 · Full 17-Pool Liquid Overhaul & 32-Cell Golden Baseline Refresh

* **Scope:** Upgraded all 16 gallery pools (plus regression-verified Pool 17 `Ocean Surf Basin` and external `OpenWaterMaterial` consumer Showcase 31) across `WEB_GL1`, `WEB_GL2`, and `WEB_GPU` with zero new uniform lanes (`LiquidLaneContracts` 7/7).
* **Core Shaders (`FluidSurface`, `StylizedWater`, `OpenWater`, `StylizedLava` — `wgsl`/`glsl`/`glsl100` lockstep):**
  * `FluidSurface`: 2-octave domain-warped viscous convection; smooth trig convection warp + 4-tap morphological crack dilation (`lD = 0.0045`, `mix 0.45`) widening razor-thin 2 px `lava_crust.webp` fissures into continuous molten rivers across dark basalt plates with 4-stop blackbody thermal gradient (`coreCol = (1.95, 1.15, 0.30)`); animated swelling/bursting glossy 3D slime dome bubbles (`nTilt = 1.85`, tight Fresnel rim, darkened base skirt, pop ripples).
  * `StylizedWater`: fixed inverted 12 FPS sparkle selection across all 3 tiers; bold dual-grid post-shoulder HDR 4-point astroid star glints (`1.25` hero + `2.4` micro) clearly visible from oblique and top views; per-`styleId` shoreline foam differentiation (`toon`, `bold`, `soft`, `sparkle`, `dredge`).
  * `OpenWater`: pool-local S3 Clapotis XZ coordinates, `CAUSTICS_GAIN` `0.1 -> 0.52`, capillary micro-normals, multi-scale lacy cellular foam.
  * `StylizedLava`: removed perimeter UV-shear moiré and replaced corner-pinching `x*z` saddle wave with multi-directional convection swells driven by `waveFreq = matParam4.y`.
* **Extensions (`@small-world-machine/liquid-extras`):**
  * `OilSlickMaterial`: lowered `reflectionStrength` (`0.72 -> 0.16`, `reflectionDistortion: 0.09`, `reflectionRoughness: 0.14`), darkened crude tar base (`mix(0.10, 0.22)`), tightened greasy specular, and replaced primary-RGB-clipping tint with luminance-capped multi-channel thin-film chroma reconstruction (`min(lum, 0.048) + chroma * 2.4`) for pitch-black obsidian crude oil with refined petrol/bronze/indigo sheen.
  * `NoirWaterMaterial`: added world-space Ben-Day halftone dots in the mid-shadow posterization band and fixed `WEB_GL1` pure-white sheet regression by moving the fallback inside `main()` under `#if __VERSION__ < 300` using a `v_uv` pool-edge distance proxy (`GL_ES_VERSION_3_0` does not exist in GLSL ES 3.00 and caused a WebGL2 `depthDiff` redefinition).
* **Showcase 10 Scene, Physics, Props & Selective Bloom (`PoolBehaviors.ts`, `PoolProps.ts`, `PoolPresets.ts`, `showcase.ts`):**
  * Viscosity-driven `SplashDropBehavior` physics (`SplashPhysicsConfig` / `SplashDropOptions`), fixed S2 splat world-space placement, PBR `StandardMaterial` buoys/pipes/gears, charred matte basalt `volcanic-rock` (`(0.042, 0.038, 0.042)`, `emissiveIntensity: 0.05`), `salt-crystal`, `crystal`, pure monochrome `noir-crate`.
  * Freeboard caps kept strictly `< +0.10 m` curb; `RampLUT.presets.volcanic()` on `lava-volcanic`; tightened `foamDistance` collars (`clear-water 0.55`, `toon-water 0.70`, `bold-anime 0.72`); selective HDR `BloomElement` enabled (`threshold: 1.55`, `intensity: 0.30`) with `SLIME_LIGHT_INTENSITY_BASE/PULSE = 2.2/1.8` eliminating cyan halo on `soft-watercolor` and white-orb blowout on `toxic-slime`.
* **Verification & Goldens:**
  * Visually verified all 16 oblique `WEB_GL2` close-ups, `Ocean Surf Basin` `WEB_GPU` close-up, `Showcase 10` `WEB_GL1`/`WEB_GL2`/`WEB_GPU` overviews (`probe_s10_gpu.mjs` `rAF` x 8: `stddev: 32.99`, 0 errors), and `Showcase 31` across all 3 tiers.
  * Re-captured all 32/32 Liquid Golden baselines into `.agents/goldens/liquid/baseline/` (`Chrome/159.0.8154.108`, 8 sequential 2-pool shards, canonical `manifest.json` + `summary.json`); `compare.js` shard `1/8` reproducibility check exited `0` (`0.00%` drift).
  * Updated 2 stale `StylizedLava` shader-source regex assertions (`StylizedLavaMaterial.test.ts`, `StylizedLavaTonemapGuard.test.ts`) to match the moiré-free rim fade and convection wave lane.



