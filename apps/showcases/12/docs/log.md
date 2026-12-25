# Showcase 12 — Underwater Hideout · Dev Log

Living log (see `docs/guides/app-docs-convention.md`). Started 2026-11-02; earlier history lives in the
git commits of `apps/showcases/12/`.

## 2026-11-02 — Lab glassware after the engine glass fixes

- **Context (engine, no showcase code change):** GlassMaterial now replaces diffuse by transmission,
  projects the refraction exit point (world-space `thickness`) and reflects the IBL via Fresnel
  (`c3cd0fc4`). The 12 coloured vessels on the workbench (`glassColorPalette`, `CullMode.NONE`) turned
  into a uniform lavender sheet.
- **Cause + fix (engine, `d06f2f3d`):** double-sided glass back faces had `dot(N, V) < 0`, so Fresnel
  saturated to 1 and the whole far wall mirrored the environment. Glass/Frostglass now turn the shading
  normal toward the viewer (all tiers, contract test in `TransmissionEnergyContract.test.ts`). Vessels
  are clear and individually tinted again; verified on WebGPU + WebGL2 (temporary camera at the table,
  reverted), no console errors.
- **Open:** `thickness: 0.25` is larger than most vessels (radius 0.045–0.24), so small cylinders show a
  slightly lens-like refraction of the table grain. Lowering it also fades the tint (GlassMaterial tints
  only through absorption). Look decision deferred.

## 2026-12-23 — Round Basin with Waterworld Liquid

- **Replaced flat `OilPuddleMaterial` floor puddle (`(0, 0.05, 10.5)`) with a raised circular
  steampunk/industrial basin (`OilBasin`)**: `HollowCylinder` scratched-steel wall (`r=3.4..3.9m`,
  `h=0.90m`), rusty-brass top collar and base ring, 16 rim rivets, and Art Deco tiled basin floor.
- **Liquid:** Switched from WGSL-only `OilPuddleMaterial` (removed unused `assets/OilPuddleMaterial.ts`)
  to `StylizedWaterMaterial` (`style: "soft"`, `Disk` mesh with `computeTangents()`) +
  `PlanarReflectionNode` (`BasinReflection`), rendering across `WEB_GPU`, `WEB_GL2`, and `WEB_GL1`.
- **Falling crates preserved:** `CrateSpawnerBehavior` spawns inside `BASIN_SPAWN_RADIUS = 2.0m`;
  `SinkingBehavior` lands on `BASIN_LIQUID_Y = 0.72m`, spawns 3D ballistic splash droplets, bobs for
  3s, then sinks and cleans up below `y = -0.5`.
- **Setup speedup & test gate:** Parallelized texture loading (`Promise.all`) in `setupScene()` and
  added `12: true` to `SHOWCASE_WAIT_READY` in `.agents/scripts/check-showcases.js`.
- **Overflow puddles:** Added 7 smaller `RainPuddleMaterial` overflow puddles around `OilBasin`
  (`OverflowPuddles_Front` with 4 basins, `OverflowPuddles_Back` with 3 basins, non-overlapping floor
  zones at `y=0.005`) tinted to match the basin liquid (`absorptionPerMm`, `scatterAlbedo`,
  `scatteringPerMm`), driven by ceiling drip ripples (`DropPreset.BRANCH_DRIPS`, `rainIntensity=0`) and
  sharing `BasinReflection` (`reflection.renderTarget`).
- **Elevated camera, larger wall tiles, HUD & info text:** Updated initial camera to `(0, 4.7, 18.6)`
  (`phi=-0.43`) framing basin, overflow puddles, center crate, and upper walls; halved side wall
  texture repeats (`20x4` -> `10x2`) for larger, less noisy panels; updated `index.html` subtitle;
  added collapsible `Depth Hideout Lab` (`Hud.ts`) with fluid presets (`brine`, `oil`, `biolum`,
  `blood`, `acid` synced across basin + puddles), wave/caustic/drip sliders, light colors & powers,
  and crate/gear/ceiling-drop toggles. Removed distance fog completely from scene, HUD, and subtitle.
- **Engine readiness gate (`AbstractShowcase._waitForStableFrame`):** Now awaits
  `renderer.gpuDevice.queue.onSubmittedWorkDone()` between frame 1 and frame 2 so `scene-ready` waits
  for cold WebGPU/SwiftShader pipeline compilation (`check-showcases.js 12` timeout raised to 90s).

## 2026-12-25 — 3-Tier SpotLight & HUD Sync Polish

- **`portLight` self-occlusion fix (`WEB_GL2`):** Moved `portLight` from `X = 9.4` (inside the solid
  `Baulicht_Sockel` spanning `X = [8.99, 9.49]`, which front-face shadow culling rendered across
  100% of the spot shadow map on `WEB_GL2`) to `X = 8.85` right in front of `Baulicht_Surface`.
- **`WEB_GL1` PBR spotlight parity (engine):** Added the missing `-- Spot Lights --` PBR loop to
  `web_gl1/chunks/light_calc_pbr.frag.glsl` (pinned via `pbr_spot_lights` in
  `docs/reference/tier-parity.json`) so `StandardMaterial` walls, floor, and gears receive
  `portLight` identically to `PhongMaterial` crates; hardened WebGL1/2 active-texture-unit cache
  invalidation around raw `gl.bindTexture` paths.
- **HUD / behavior sync & allocation hygiene:** Composed `ProximitySensorBehavior` via
  `_portProximityBoost` with `_hudState.portLightIntensity`, kept Numpad `+/-` synced to `Hud`,
  synced `_portMaterial.emissiveIntensity` directly in `FlickerBehavior.onUpdate`, cached
  teleporter/splash geometry and splash material, and switched `update()` loops to indexed `for`.
