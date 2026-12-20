import type {
  FluidSurfaceMaterial,
  GeometryDataInterface,
  StylizedLavaMaterialOptions,
  Texture,
} from "@small-world-machine/engine";
import {
  Color,
  Ground,
  LavaMaterial,
  OpenWaterMaterial,
  RampLUT,
  SlimeMaterial,
  StylizedLavaMaterial,
  StylizedWaterMaterial,
} from "@small-world-machine/engine";
import { NoirWaterMaterial, OilSlickMaterial } from "@small-world-machine/liquid-extras";
import type { SplashPhysicsConfig } from "./PoolBehaviors.js";
import type { PoolKey } from "./PoolLayout.js";
import { POOL_SIZE, WALL_THICKNESS, poolWorldPosition } from "./PoolLayout.js";
import type { BarrelType, PropSpec, Rgb } from "./PoolProps.js";
import type { TilePaletteName } from "./PoolTextures.js";

export type PoolLiquid =
  | OpenWaterMaterial
  | StylizedWaterMaterial
  | StylizedLavaMaterial
  | FluidSurfaceMaterial
  | NoirWaterMaterial;

/** Textures the liquid materials of the gallery sample; loaded once by the showcase. */
export interface PoolAssets {
  lavaTexture: Texture;
  lavaNormalMap: Texture;
  /** Stylized Lava `_MainTex` / `_DistortTex`, sampled at world XZ (repeat wrap). */
  lavaMainMap: Texture;
  lavaDistortMap: Texture;
  slimeTexture: Texture;
  slimeNormalMap: Texture;
}

/** A prop resting on the pool floor: spec, local x, local z. */
type SunkProp = readonly [PropSpec, number, number];
/** A prop bobbing at the surface: spec, local x, local z, bob amplitude, bob frequency. */
type FloatingProp = readonly [PropSpec, number, number, number, number];

export interface PoolLight {
  color: Rgb;
  intensity: number;
  distance: number;
  /** World height above the pool center. */
  y: number;
}

export interface PoolPreset {
  key: PoolKey;
  name: string;
  /** Signboard title and subtitle. */
  sign: readonly [string, string];
  /** `"noir"` is the hand-inked comic tile set, not one of the ceramic palettes. */
  tiles: TilePaletteName | "noir";
  needsTangents: boolean;
  spawnDelay: number;
  createLiquid: (assets: PoolAssets) => PoolLiquid;
  /** Replaces the default vertical `Plane` (rotated flat) with a ready-made horizontal surface. */
  createSurface?: () => GeometryDataInterface;
  sunk?: readonly SunkProp[];
  floating?: readonly FloatingProp[];
  dropper?: PropSpec;
  /** Vertical offset added to `LIQUID_Y` for freeboard (negative lowers the surface inside the curb). */
  surfaceYOffset?: number;
  /** Optional splash spring tuning for the dropper in this fluid. */
  splashPhysics?: SplashPhysicsConfig;
  /** Set for pools whose bodies come from the physics system (FluidVolume) instead of the splash dropper. */
  buoyancyDensity?: number;
  light?: PoolLight;
}

const WATER_SPLASH: SplashPhysicsConfig = {
  stiffness: 40.0,
  damping: 4.0,
  impactSink: 0.0,
  bobDuration: 4.0,
  tumbleScale: 1.0,
};
const BRINE_SPLASH: SplashPhysicsConfig = {
  stiffness: 32.0,
  damping: 4.5,
  impactSink: 0.0,
  bobDuration: 4.0,
  tumbleScale: 0.85,
};
const SLIME_SPLASH: SplashPhysicsConfig = {
  stiffness: 12.0,
  damping: 6.5,
  impactSink: 0.25,
  bobDuration: 4.5,
  tumbleScale: 0.45,
};
const OIL_SPLASH: SplashPhysicsConfig = {
  stiffness: 7.0,
  damping: 8.5,
  impactSink: 0.35,
  bobDuration: 5.0,
  tumbleScale: 0.3,
};
const LAVA_SPLASH: SplashPhysicsConfig = {
  stiffness: 5.0,
  damping: 9.5,
  impactSink: 0.4,
  bobDuration: 5.0,
  tumbleScale: 0.22,
};

interface StylizedLavaPropsOverride {
  sunk?: readonly SunkProp[];
  floating?: readonly FloatingProp[];
  dropper?: PropSpec;
  light?: PoolLight;
}

const crate = (color?: Rgb): PropSpec =>
  undefined === color ? { kind: "crate" } : { kind: "crate", color };
const noirCrate = (): PropSpec => ({ kind: "noir-crate" });
const ball = (color: Rgb, radius: number): PropSpec => ({ kind: "ball", color, radius });
const debris = (color: Rgb, radius: number): PropSpec => ({ kind: "debris", color, radius });
const volcanicRock = (radius: number, emberColor?: Rgb, seed?: number): PropSpec => ({
  kind: "volcanic-rock",
  radius,
  ...(undefined === emberColor ? {} : { emberColor }),
  ...(undefined === seed ? {} : { seed }),
});
const saltCrystal = (radius: number, seed?: number): PropSpec => ({
  kind: "salt-crystal",
  radius,
  ...(undefined === seed ? {} : { seed }),
});
const crystal = (color: Rgb, radius: number, emissive?: number): PropSpec => ({
  kind: "crystal",
  color,
  radius,
  ...(undefined === emissive ? {} : { emissive }),
});
const barrel = (type: BarrelType): PropSpec => ({ kind: "barrel", type });

/**
 * Horizontal lava surface with painted vertex colors -- the equivalent of MinionsArt's
 * PolyBrush step. Red is the mask the Stylized Lava shader fades by: 1 across the pool, falling
 * to `RIM_RED` at the walls so the crust cools and the waves settle there.
 */
function createLavaSurface(): GeometryDataInterface {
  const RIM_FADE_WIDTH = 0.45;
  const RIM_RED = 0.15;
  const inner = POOL_SIZE - 2 * WALL_THICKNESS;
  const segments = 32;
  const ground = new Ground({
    width: inner,
    depth: inner,
    widthSegments: segments,
    depthSegments: segments,
  });
  const vertices = ground.getGeometryData().vertices;
  const colors = new Float32Array((vertices.length / 3) * 4);
  for (let i = 0; i < vertices.length / 3; i++) {
    const edgeDistance =
      inner / 2 - Math.max(Math.abs(vertices[i * 3]!), Math.abs(vertices[i * 3 + 2]!));
    const fade = Math.min(1, Math.max(0, edgeDistance / RIM_FADE_WIDTH));
    colors[i * 4] = RIM_RED + (1 - RIM_RED) * fade * fade * (3 - 2 * fade);
    colors[i * 4 + 1] = 1;
    colors[i * 4 + 2] = 1;
    colors[i * 4 + 3] = 1;
  }
  ground.colors = colors;
  return ground.getGeometryData();
}

/** One Stylized Lava pool: distinct thermal RampLUT, flow parameters, bespoke props, and curb glow light. */
function stylizedLavaPool(
  key: PoolKey,
  name: string,
  sign: readonly [string, string],
  spill: Rgb,
  createRamp: (() => RampLUT) | undefined,
  tuning: () => StylizedLavaMaterialOptions,
  propsOverride?: StylizedLavaPropsOverride,
): PoolPreset {
  return {
    key,
    name,
    sign,
    tiles: "basalt",
    needsTangents: false,
    spawnDelay: 4.5,
    splashPhysics: LAVA_SPLASH,
    createLiquid: (assets: PoolAssets): StylizedLavaMaterial => {
      const ramp = createRamp?.();
      return new StylizedLavaMaterial({
        mainMap: assets.lavaMainMap,
        distortMap: assets.lavaDistortMap,
        // Astro Kat's wave height (0.28) is scaled for a lake; 0.07 keeps the surface inside the pool.
        waveHeight: 0.07,
        // Zero vertex distortion prevents UV smearing along the painted vertex-color rim fade.
        vertexDistortion: 0.0,
        // Ramp colors are already HDR-hot: dial the Astro Kat brightness down to keep detail.
        ...(undefined === ramp
          ? {}
          : {
              rampMap: ramp.texture,
              brightnessUnderLava: 0.9,
              brightnessTopLava: 2.2,
              tintOffset: 0.85,
            }),
        ...tuning(),
      });
    },
    createSurface: createLavaSurface,
    sunk: propsOverride?.sunk ?? [
      [volcanicRock(0.42, spill, 1.3), -0.8, -0.5],
      [volcanicRock(0.36, spill, 3.1), 0.8, 0.6],
    ],
    floating: propsOverride?.floating ?? [
      [volcanicRock(0.38, spill, 2.2), -1.2, 1.1, 0.05, 1.1],
      [volcanicRock(0.34, spill, 4.7), 1.0, -1.0, 0.045, 1.35],
    ],
    dropper: propsOverride?.dropper ?? volcanicRock(0.38, spill, 5.4),
    ...(undefined === propsOverride?.light ? {} : { light: propsOverride.light }),
  };
}

/** Build order is gallery order: row 0 water, row 1 stylized water, row 2 exotic fluids, row 3 stylized lava. */
export const POOL_PRESETS: readonly PoolPreset[] = [
  {
    key: "clear-water",
    name: "ClearWaterPool",
    sign: ["Clear Water", "PBR Ocean • Gerstner & Foam"],
    tiles: "pool",
    needsTangents: true,
    spawnDelay: 3.0,
    surfaceYOffset: -0.02,
    splashPhysics: WATER_SPLASH,
    createLiquid: (): OpenWaterMaterial =>
      new OpenWaterMaterial({
        poolHalfExtent: 0,
        waterColor: new Color(0.04, 0.56, 0.76),
        deepWaterColor: new Color(0.0, 0.14, 0.3),
        edgeColor: new Color(0.88, 0.99, 1.0),
        edgeSoftness: 0.85,
        foamDistance: 0.55,
        speed: 0.9,
        wave1: [1.0, 0.35, 0.07, 2.8],
        wave2: [0.3, 0.95, 0.05, 1.8],
        wave3: [-0.5, 0.6, 0.035, 1.1],
        refractionStrength: 0.035,
        waterAbsorption: [0.22, 0.045, 0.015],
        foamColor: new Color(1.0, 1.0, 1.0),
        foamCutoff: 0.38,
        foamNoiseScale: 5.2,
        foamNoiseSpeed: 0.75,
      }),
    sunk: [
      [crate([0.55, 0.38, 0.22]), -1.0, -0.6],
      [ball([0.85, 0.72, 0.15], 0.35), 0.9, 0.5],
    ],
    floating: [
      [ball([0.9, 0.2, 0.15], 0.35), -1.3, 1.2, 0.12, 1.8],
      [barrel("chemical"), 1.2, -1.1, 0.09, 2.2],
    ],
    dropper: crate([0.55, 0.38, 0.22]),
  },
  {
    key: "toon-water",
    name: "ToonWaterPool",
    sign: ["Classic Toon Water", "Cel Shader • Stepped Foam Bands"],
    tiles: "pool",
    needsTangents: true,
    spawnDelay: 4.5,
    splashPhysics: WATER_SPLASH,
    createLiquid: (): StylizedWaterMaterial =>
      new StylizedWaterMaterial({
        style: "toon",
        shallowWaterColor: new Color(0.08, 0.7, 0.92),
        deepWaterColor: new Color(0.01, 0.16, 0.38),
        edgeColor: new Color(0.94, 1.0, 1.0),
        edgeSoftness: 0.15,
        rampSoftness: 0.0,
        foamSoftness: 0.02,
        causticStrength: 0.75,
        foamDistance: 0.7,
        foamCutoff: 0.38,
        speed: 1.0,
        wave1: [1.0, 0.4, 0.08, 3.2],
        wave2: [0.3, 0.9, 0.06, 2.0],
        wave3: [-0.4, 0.6, 0.04, 1.3],
      }),
    sunk: [
      [crate([0.2, 0.55, 0.7]), -0.8, -0.7],
      [ball([0.95, 0.85, 0.1], 0.32), 1.0, 0.6],
    ],
    floating: [
      [ball([0.98, 0.86, 0.05], 0.38), -1.2, 1.1, 0.14, 2.0], // Yellow duck proxy buoy
      [crate([0.85, 0.42, 0.2]), 1.1, -1.0, 0.1, 2.3],
    ],
    dropper: crate([0.85, 0.35, 0.2]),
  },
  {
    key: "bold-anime",
    name: "BoldAnimePool",
    sign: ["Bold Anime Water", "High-Contrast • Saturated Waves"],
    tiles: "pool",
    needsTangents: true,
    spawnDelay: 5.0,
    splashPhysics: WATER_SPLASH,
    createLiquid: (): StylizedWaterMaterial =>
      new StylizedWaterMaterial({
        style: "bold",
        shallowWaterColor: new Color(0.06, 0.62, 0.96),
        deepWaterColor: new Color(0.01, 0.08, 0.34),
        edgeColor: new Color(0.96, 1.0, 1.0),
        edgeSoftness: 0.22,
        rampSoftness: 0.0,
        foamSoftness: 0.03,
        causticStrength: 1.35,
        foamDistance: 0.72,
        foamCutoff: 0.42,
        speed: 1.1,
        wave1: [1.0, 0.45, 0.09, 3.5],
        wave2: [0.4, 0.85, 0.065, 2.2],
        wave3: [-0.5, 0.55, 0.045, 1.4],
      }),
    sunk: [
      [crate([0.35, 0.35, 0.4]), -0.9, -0.6],
      [debris([0.85, 0.2, 0.6], 0.35), 0.9, 0.5],
    ],
    floating: [
      [ball([0.1, 0.75, 0.9], 0.35), -1.1, 1.2, 0.13, 2.1],
      [debris([0.95, 0.65, 0.1], 0.4), 1.2, -0.9, 0.11, 2.6],
    ],
    dropper: crate([0.2, 0.6, 0.8]),
  },
  {
    key: "soft-watercolor",
    name: "SoftWatercolorPool",
    sign: ["Soft Anime Watercolor", "Smooth-Min Voronoi Caustics"],
    tiles: "pool",
    needsTangents: true,
    spawnDelay: 3.5,
    splashPhysics: WATER_SPLASH,
    createLiquid: (): StylizedWaterMaterial =>
      new StylizedWaterMaterial({
        style: "soft",
        shallowWaterColor: new Color(0.28, 0.82, 0.88),
        deepWaterColor: new Color(0.05, 0.28, 0.46),
        edgeColor: new Color(0.94, 0.99, 1.0),
        edgeSoftness: 0.9,
        causticStrength: 1.35,
        rampSoftness: 0.92,
        washAmount: 0.58,
        lineDensity: 0.34,
        lineWidth: 0.22,
        foamDistance: 0.85,
        speed: 0.85,
        wave1: [0.8, 0.3, 0.06, 2.5],
        wave2: [0.2, 0.8, 0.045, 1.6],
        wave3: [-0.3, 0.5, 0.03, 1.0],
      }),
    sunk: [
      [crate([0.6, 0.5, 0.38]), -1.0, -0.5],
      [ball([0.25, 0.65, 0.45], 0.32), 0.8, 0.6],
    ],
    floating: [
      [ball([0.3, 0.75, 0.5], 0.36), -1.2, 1.0, 0.08, 1.5], // Mossy stone orb
      [debris([0.85, 0.8, 0.65], 0.35), 1.0, -1.2, 0.07, 1.9],
    ],
    dropper: crate([0.65, 0.55, 0.42]),
  },
  {
    key: "painterly-sparkle",
    name: "PainterlySparklePool",
    sign: ["Painterly Sparkle", "12 FPS Astroid Star Glints"],
    tiles: "pool",
    needsTangents: true,
    spawnDelay: 4.0,
    splashPhysics: WATER_SPLASH,
    createLiquid: (): StylizedWaterMaterial =>
      new StylizedWaterMaterial({
        style: "sparkle",
        shallowWaterColor: new Color(0.0, 0.9, 0.96), // Vibrant electric crystal-turquoise
        deepWaterColor: new Color(0.008, 0.13, 0.28), // Deep oceanic sapphire-teal
        edgeColor: new Color(0.92, 1.0, 1.0), // Luminous aqua-white shimmer
        edgeSoftness: 0.45,
        glitterStrength: 1.65,
        specularStrength: 0.65,
        causticStrength: 1.3,
        refractionStrength: 0.038,
        waterAbsorption: [0.38, 0.075, 0.018],
        rampSoftness: 0.6,
        washAmount: 0.22,
        foamColor: new Color(0.96, 1.0, 1.0),
        foamDistance: 0.75,
        foamNoiseScale: 4.2,
        foamNoiseSpeed: 0.65,
        speed: 0.85,
        wave1: [0.9, 0.35, 0.065, 3.0],
        wave2: [0.35, 0.85, 0.045, 1.9],
        wave3: [-0.4, 0.55, 0.025, 1.2],
      }),
    sunk: [
      [ball([0.28, 0.52, 0.68], 0.42), -1.1, -0.7], // Smooth river stone (teal-slate)
      [ball([0.38, 0.65, 0.8], 0.36), -0.4, -0.9], // River pebble (azure-grey)
      [ball([0.2, 0.42, 0.58], 0.46), 0.4, -0.5], // River rock (deep cyan)
      [ball([0.45, 0.72, 0.88], 0.32), 1.1, -0.8], // River pebble (light aqua)
      [crystal([0.96, 0.92, 0.52], 0.42, 0.35), -0.6, 0.6], // Sunlit crystal prism
      [ball([0.32, 0.58, 0.74], 0.38), 0.8, 0.7], // River stone
    ],
    floating: [
      [debris([1.0, 0.92, 0.3], 0.4), -1.1, 1.1, 0.1, 2.2], // Golden star
      [ball([0.95, 0.4, 0.7], 0.34), 1.2, -0.9, 0.09, 2.0],
    ],
    dropper: crate([0.9, 0.8, 0.3]),
  },
  {
    key: "dredge",
    name: "DredgePool",
    sign: ["Dredge Abyssal Fog", "Eerie Murk • Jade Subsurface"],
    tiles: "murk",
    needsTangents: true,
    spawnDelay: 5.5,
    splashPhysics: {
      stiffness: 22.0,
      damping: 5.0,
      impactSink: 0.08,
      bobDuration: 4.5,
      tumbleScale: 0.7,
    },
    createLiquid: (): StylizedWaterMaterial =>
      new StylizedWaterMaterial({
        style: "dredge",
        shallowWaterColor: new Color(0.06, 0.32, 0.26),
        deepWaterColor: new Color(0.005, 0.035, 0.04),
        edgeColor: new Color(0.36, 0.62, 0.54),
        edgeSoftness: 0.8,
        foamDistance: 0.7,
        speed: 0.6,
        wave1: [0.6, 0.2, 0.05, 2.0],
        wave2: [0.15, 0.7, 0.035, 1.3],
        wave3: [-0.2, 0.4, 0.025, 0.9],
      }),
    sunk: [
      [{ kind: "pipe", color: [0.22, 0.19, 0.16] }, -0.85, -0.5],
      [{ kind: "gear", color: [0.24, 0.21, 0.18] }, 0.85, 0.55],
    ],
    floating: [
      [barrel("oil"), -1.2, 1.0, 0.06, 1.0],
      [
        { kind: "buoy", bodyColor: [0.34, 0.22, 0.14], mastColor: [0.25, 0.14, 0.1] },
        1.1,
        -1.0,
        0.05,
        1.15,
      ],
    ],
    dropper: barrel("oil"),
  },
  {
    key: "noir-graphic",
    name: "NoirGraphicPool",
    sign: ["Noir Graphic Novel", "Monochrome Ink • Posterized Tones"],
    tiles: "noir",
    needsTangents: true,
    spawnDelay: 4.2,
    splashPhysics: WATER_SPLASH,
    createLiquid: (): NoirWaterMaterial => {
      const { x, z } = poolWorldPosition("noir-graphic");
      return new NoirWaterMaterial({
        posterizeSteps: 4,
        rippleCenter: [x - 1.1, z + 1.1],
        rippleCenter2: [x + 1.1, z - 0.9],
        rippleCenter3: [x + 0.3, z + 0.2],
      });
    },
    sunk: [
      [noirCrate(), -0.9, -0.6],
      [ball([0.92, 0.92, 0.92], 0.32), 0.9, 0.5],
    ],
    // The first two floaters and the dropper drive the three ripple centers (see Showcase.update).
    floating: [
      [ball([0.96, 0.96, 0.96], 0.36), -1.1, 1.1, 0.1, 1.8],
      [noirCrate(), 1.1, -0.9, 0.09, 2.2],
    ],
    dropper: ball([0.95, 0.95, 0.95], 0.35),
  },
  {
    key: "molten-lava",
    name: "MoltenLavaPool",
    sign: ["Molten Lava", "Viscous Magma • Emissive Crust Glow"],
    tiles: "basalt",
    needsTangents: false,
    spawnDelay: 4.0,
    splashPhysics: LAVA_SPLASH,
    createLiquid: (assets: PoolAssets): LavaMaterial =>
      new LavaMaterial({
        noiseMap: assets.lavaTexture,
        normalMap: assets.lavaNormalMap,
        color: new Color(1.0, 0.32, 0.02),
        edgeColor: new Color(0.055, 0.045, 0.045), // Matte charred basalt plates contrasting against hot fissures
        emissiveStrength: 2.8,
        emissiveColor: new Color(1.0, 0.22, 0.02), // Blackbody orange-red glow
        emissivePulse: 0.9,
        emissivePulseSpeed: 1.4,
        transitionSoftness: 0.28,
        normalStrength: 2.2,
        waveAmplitude: 0.08,
        flowSpeed: 0.22,
        distortion: 0.85,
        shade: 0.95,
        viscosity: 14.0,
      }),
    sunk: [
      [volcanicRock(0.42, [0.9, 0.28, 0.04], 1.2), -0.85, -0.5],
      [volcanicRock(0.36, [0.95, 0.34, 0.06], 2.8), 0.8, 0.6],
    ],
    floating: [
      [volcanicRock(0.42, [0.85, 0.22, 0.03], 3.7), -1.2, 1.1, 0.055, 1.05],
      [volcanicRock(0.34, [0.95, 0.3, 0.04], 5.1), 1.0, -1.0, 0.05, 1.25],
    ],
    dropper: volcanicRock(0.4, [0.8, 0.2, 0.03], 6.3),
    // Low over the surface: the orange light bleeds onto the frame and volcanic rocks
    light: { color: [1.0, 0.56, 0.22], intensity: 9.0, distance: 14, y: 0.5 },
  },
  // South terrace: stylized NPR lava, one pool per RampLUT preset.
  stylizedLavaPool(
    "lava-volcanic",
    "LavaVolcanicPool",
    ["Stylized Volcano", "NPR Lava • Thermal Ramp"],
    [1.0, 0.45, 0.05],
    () => RampLUT.presets.volcanic(),
    () => ({
      scaleMain: 0.34,
      speedMainX: 1.15,
      speedMainY: 0.88,
      scaleDistort: 0.32,
      distortionStrength: 0.28,
    }),
    {
      sunk: [
        [volcanicRock(0.4, [1.0, 0.42, 0.06], 1.1), -0.85, -0.5],
        [volcanicRock(0.35, [0.95, 0.35, 0.04], 2.4), 0.85, 0.55],
      ],
      floating: [
        [volcanicRock(0.4, [1.0, 0.48, 0.08], 3.3), -1.2, 1.1, 0.055, 1.1],
        [volcanicRock(0.34, [0.9, 0.3, 0.05], 4.8), 1.0, -1.0, 0.045, 1.3],
      ],
      dropper: volcanicRock(0.38, [0.95, 0.38, 0.05], 7.1),
      light: { color: [1.0, 0.52, 0.18], intensity: 6.0, distance: 12, y: 0.5 },
    },
  ),
  stylizedLavaPool(
    "lava-infernal",
    "LavaInfernalPool",
    ["Stylized Inferno", "Crimson Flow • Thermal Ramp"],
    [0.95, 0.2, 0.03],
    () => RampLUT.presets.infernal(),
    () => ({
      scaleMain: 0.42,
      speedMainX: -1.48,
      speedMainY: 0.62,
      speedDistortX: -0.95,
      distortionStrength: 0.34,
      fissureColor: new Color(1.0, 0.45, 0.12),
      shoreColor: new Color(0.95, 0.12, 0.02),
    }),
    {
      sunk: [
        [volcanicRock(0.42, [0.95, 0.14, 0.04], 2.1), -0.9, -0.45],
        [volcanicRock(0.38, [0.9, 0.1, 0.03], 3.6), 0.75, 0.65],
      ],
      floating: [
        [volcanicRock(0.42, [0.95, 0.14, 0.04], 4.2), -1.15, 1.05, 0.06, 1.15],
        [volcanicRock(0.32, [1.0, 0.2, 0.06], 5.9), 1.05, -0.95, 0.05, 1.4],
      ],
      dropper: volcanicRock(0.38, [0.92, 0.12, 0.03], 8.2),
      light: { color: [1.0, 0.24, 0.12], intensity: 6.2, distance: 12, y: 0.5 },
    },
  ),
  stylizedLavaPool(
    "lava-plasma",
    "LavaPlasmaPool",
    ["Stylized Plasma", "Cyan Magma • Thermal Ramp"],
    [0.1, 0.7, 0.95],
    () => RampLUT.presets.plasmaCyan(),
    () => ({
      scaleMain: 0.28,
      speedMainX: 0.96,
      speedMainY: -1.35,
      speedDistortX: -0.88,
      speedDistortY: 1.12,
      distortionStrength: 0.38,
      fissureColor: new Color(0.55, 0.96, 1.0),
      shoreColor: new Color(0.08, 0.68, 1.0),
    }),
    {
      sunk: [
        [volcanicRock(0.4, undefined, 1.8), -0.9, -0.55],
        [crystal([0.15, 0.85, 1.0], 0.42, 1.45), 0.85, 0.55],
      ],
      floating: [
        [crystal([0.3, 0.94, 1.0], 0.44, 1.45), -1.15, 1.05, 0.06, 1.25],
        [volcanicRock(0.35, [0.1, 0.68, 1.0], 4.4), 1.05, -1.0, 0.05, 1.1],
      ],
      dropper: crystal([0.2, 0.9, 1.0], 0.38, 1.4),
      light: { color: [0.22, 0.85, 1.0], intensity: 6.2, distance: 12, y: 0.5 },
    },
  ),
  stylizedLavaPool(
    "lava-toxic",
    "LavaToxicPool",
    ["Stylized Toxic Lava", "Neon Acid Flow • Thermal Ramp"],
    [0.55, 0.9, 0.15],
    () => RampLUT.presets.toxicSlime(),
    () => ({
      scaleMain: 0.38,
      speedMainX: -0.78,
      speedMainY: -1.08,
      speedDistortX: 0.58,
      speedDistortY: 0.72,
      distortionStrength: 0.31,
      fissureColor: new Color(0.82, 1.0, 0.26),
      shoreColor: new Color(0.36, 0.92, 0.1),
    }),
    {
      sunk: [
        [volcanicRock(0.38, [0.35, 0.88, 0.12], 3.2), -0.85, -0.6],
        [crystal([0.55, 1.0, 0.18], 0.4, 1.4), 0.85, 0.55],
      ],
      floating: [
        [barrel("hazard"), -1.15, 1.05, 0.055, 1.2],
        [crystal([0.62, 1.0, 0.22], 0.42, 1.4), 1.05, -1.0, 0.05, 1.35],
      ],
      dropper: volcanicRock(0.36, [0.45, 0.95, 0.15], 6.9),
      light: { color: [0.46, 1.0, 0.26], intensity: 6.0, distance: 12, y: 0.5 },
    },
  ),
  {
    key: "toxic-slime",
    name: "ToxicSlimePool",
    sign: ["Toxic Slime", "Bioluminescent Acid • Bubbles"],
    tiles: "toxic",
    needsTangents: false,
    spawnDelay: 5.0,
    splashPhysics: SLIME_SPLASH,
    createLiquid: (assets: PoolAssets): SlimeMaterial =>
      new SlimeMaterial({
        noiseMap: assets.slimeTexture,
        normalMap: assets.slimeNormalMap,
        color: new Color(0.18, 0.98, 0.24),
        edgeColor: new Color(0.08, 0.38, 0.06), // Dark contact rim prevents clipping against walls
        emissiveColor: new Color(0.35, 1.0, 0.18),
        emissiveStrength: 0.95,
        emissivePulse: 0.35,
        emissivePulseSpeed: 1.9,
        rimStrength: 0.28,
        specularStrength: 0.55, // Crisp glossy highlights on rising bubbles
        specularPower: 140.0,
        shade: 0.65,
        absorption: 2.4,
        normalStrength: 1.85,
        flowSpeed: 0.42,
        viscosity: 10.0,
      }),
    sunk: [
      [barrel("hazard"), -0.9, -0.6],
      [crystal([0.45, 1.0, 0.2], 0.36, 1.35), 0.9, 0.5],
    ],
    floating: [
      [barrel("hazard"), -1.1, 1.1, 0.075, 1.35], // Toxic yellow hazard barrel
      [ball([0.35, 1.0, 0.2], 0.34), 1.0, -1.1, 0.065, 1.65], // Glowing green acid orb
    ],
    dropper: barrel("hazard"),
    light: { color: [0.38, 1.0, 0.42], intensity: 5.0, distance: 14, y: 0.75 },
  },
  {
    key: "petroleum-oil",
    name: "PetroleumOilPool",
    sign: ["Petroleum Dark Oil", "Dark Hydrocarbon • Oil Slick Sheen"],
    tiles: "graphite",
    needsTangents: true,
    spawnDelay: 6.0,
    splashPhysics: OIL_SPLASH,
    createLiquid: (): OilSlickMaterial =>
      new OilSlickMaterial({
        iridescenceStrength: 0.85,
        reflectionStrength: 0.16,
        reflectionDistortion: 0.09,
        reflectionRoughness: 0.14,
      }),
    sunk: [
      [{ kind: "pipe", color: [0.22, 0.24, 0.27] }, -0.8, -0.6],
      [{ kind: "gear", color: [0.2, 0.21, 0.24] }, 0.9, 0.6],
    ],
    floating: [
      [barrel("oil"), -1.1, 1.0, 0.04, 1.0], // Black steel industrial oil drum
      [
        { kind: "buoy", bodyColor: [0.24, 0.17, 0.09], mastColor: [0.22, 0.09, 0.06] },
        1.1,
        -1.0,
        0.05,
        1.2,
      ], // Oil-stained, rusted steel buoy
    ],
    dropper: barrel("oil"),
  },
  // Buoyancy pools: rigid bodies ride the REAL wave surface (FluidVolume + OpenWaterSurfaceProbe).
  {
    // Vigorous swell with freeboard so all 3 bodies heave visibly without clipping the +0.10 m curb.
    key: "wave-rider",
    name: "WaveRiderPool",
    sign: ["Wave Rider", "Bodies ride the real wave surface"],
    tiles: "pool",
    needsTangents: true,
    spawnDelay: 0,
    surfaceYOffset: -0.11,
    splashPhysics: WATER_SPLASH,
    buoyancyDensity: 1.0,
    createLiquid: (): OpenWaterMaterial =>
      new OpenWaterMaterial({
        poolHalfExtent: 0,
        waterColor: new Color(0.02, 0.42, 0.68),
        deepWaterColor: new Color(0.0, 0.09, 0.24),
        edgeColor: new Color(0.86, 0.98, 1.0),
        edgeSoftness: 0.8,
        foamDistance: 0.75,
        speed: 0.8,
        // Sum of all 6 Gerstner amplitudes (incl. auto-detail w4..w6) = 0.1557 m; restY = -0.06 m => peak <= +0.0957 m (< +0.10 m curb).
        wave1: [1.0, 0.3, 0.12, 4.2],
        wave2: [0.3, 1.0, 0.08, 2.8],
        wave3: [-0.6, 0.5, 0.05, 2.0],
        refractionStrength: 0.03,
        waterAbsorption: [1.1, 0.45, 0.22],
        foamColor: new Color(1.0, 1.0, 1.0),
        foamCutoff: 0.42,
        foamNoiseScale: 4.8,
        foamNoiseSpeed: 0.7,
      }),
  },
  {
    // Denser mineral brine (density 1.24): the same bodies sit visibly higher over halite crystals.
    key: "dead-sea",
    name: "DeadSeaPool",
    sign: ["Dead Sea", "Denser brine • Floats higher"],
    tiles: "salt",
    needsTangents: true,
    spawnDelay: 0,
    surfaceYOffset: -0.05,
    splashPhysics: BRINE_SPLASH,
    buoyancyDensity: 1.24,
    createLiquid: (): OpenWaterMaterial =>
      new OpenWaterMaterial({
        poolHalfExtent: 0,
        waterColor: new Color(0.42, 0.78, 0.74),
        deepWaterColor: new Color(0.08, 0.38, 0.4),
        edgeColor: new Color(0.98, 0.99, 0.95),
        edgeSoftness: 0.9,
        foamDistance: 0.65,
        speed: 0.48,
        // Sum of all 6 amplitudes = 0.0966 m; restY = 0.00 m => peak <= +0.0966 m (< +0.10 m curb).
        wave1: [1.0, 0.25, 0.06, 5.0],
        wave2: [0.3, 1.0, 0.045, 3.2],
        wave3: [-0.5, 0.6, 0.03, 2.4],
        refractionStrength: 0.022,
        waterAbsorption: [0.3, 0.08, 0.05],
        foamColor: new Color(0.99, 0.98, 0.94),
        foamCutoff: 0.48,
        foamNoiseScale: 4.2,
        foamNoiseSpeed: 0.32,
      }),
    sunk: [
      [saltCrystal(0.44, 1.1), -1.35, -1.25],
      [saltCrystal(0.38, 2.7), 1.35, -1.15],
      [saltCrystal(0.4, 4.3), -1.1, 1.35],
      [saltCrystal(0.34, 5.8), 1.25, 1.3],
    ],
  },
];
