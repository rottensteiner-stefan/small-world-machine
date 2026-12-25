import type {
  GeometryDataInterface,
  LambertMaterial,
  PlanarReflectionNode,
  Scene,
} from "@small-world-machine/engine";
import {
  Color,
  CubeTexture,
  Ground,
  ModelGeometry,
  OceanMaterial,
  Object3D,
  Sphere,
  StandardMaterial,
  Texture,
  TextureWrap,
  Vector2D,
  Vector3D,
} from "@small-world-machine/engine";
import {
  ColorOverLifeAffector,
  DragAffector,
  GravityAffector,
  ParticleMeshRenderer,
  ParticleSystem,
  SizeGrowthAffector,
  SmokeSpriteMaterial,
  SurfSpraySpawner,
} from "@small-world-machine/vfx-extras";
import { buildWashedUpRumBarrels } from "./BeachProps.js";
import { POOL_RIM_TOP_Y, TILE_UNIT_SIZE } from "./PoolLayout.js";

/** Coastal travertine basin sized to roughly a 2 x 2 block of standard gallery pools. */
export const OCEAN_POOL_TILES_OUTER = 98;
export const OCEAN_POOL_SIZE = OCEAN_POOL_TILES_OUTER * TILE_UNIT_SIZE; // 13.916 m
export const OCEAN_WALL_THICKNESS = 3 * TILE_UNIT_SIZE; // 0.426 m
export const OCEAN_INNER_SIZE = OCEAN_POOL_SIZE - 2 * OCEAN_WALL_THICKNESS; // 13.064 m
export const OCEAN_FLOOR_Y = -1.65;
/** Calm water sits 14 cm below the +0.10 m rim so lively surf stays contained inside the basin. */
export const OCEAN_WATER_Y = -0.04;
export const OCEAN_WALL_HEIGHT = POOL_RIM_TOP_Y - (OCEAN_FLOOR_Y - 0.1); // 1.85 m
export const OCEAN_WALL_CENTER_Y = POOL_RIM_TOP_Y - OCEAN_WALL_HEIGHT / 2; // -0.825 m

/** East-wing placement keeps all 16 gallery pools and their golden views completely unobstructed. */
export const OCEAN_POOL_CENTER_X = 28.0;
export const OCEAN_POOL_CENTER_Z = 7.5;

export interface RectangularFootprint {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export const OCEAN_POOL_FOOTPRINT: RectangularFootprint = {
  minX: OCEAN_POOL_CENTER_X - OCEAN_POOL_SIZE / 2,
  maxX: OCEAN_POOL_CENTER_X + OCEAN_POOL_SIZE / 2,
  minZ: OCEAN_POOL_CENTER_Z - OCEAN_POOL_SIZE / 2,
  maxZ: OCEAN_POOL_CENTER_Z + OCEAN_POOL_SIZE / 2,
};

export interface OceanSurfPoolBuildOptions {
  scene: Scene;
  tileMaterial: LambertMaterial;
  reflection: PlanarReflectionNode | undefined;
  createTiledBoxGeometry: (
    width: number,
    height: number,
    depth: number,
    tileUnitSize?: number,
  ) => GeometryDataInterface;
}

export interface OceanSurfPoolHandle {
  update: (time: number, deltaTime?: number, cameraPos?: Vector3D) => void;
  dispose: () => void;
}

interface RockSpec {
  x: number;
  y: number;
  z: number;
  radius: number;
  sx: number;
  sy: number;
  sz: number;
  rotY: number;
  seed: number;
}

const NW_ROCK_SPECS: readonly RockSpec[] = [
  // Hero coastal boulder cluster anchored on the NW rocky reef shelf.
  {
    x: -4.45,
    y: 0.05,
    z: -4.35,
    radius: 1.15,
    sx: 1.28,
    sy: 0.72,
    sz: 1.08,
    rotY: 0.42,
    seed: 1.7,
  },
  // Shoulder rock nestled beside the hero boulder.
  {
    x: -3.25,
    y: -0.05,
    z: -4.75,
    radius: 0.85,
    sx: 1.15,
    sy: 0.8,
    sz: 0.92,
    rotY: -0.58,
    seed: 3.1,
  },
  // Corner anchor rock framing the NW basin wall.
  {
    x: -5.3,
    y: -0.18,
    z: -2.95,
    radius: 0.92,
    sx: 1.05,
    sy: 0.65,
    sz: 1.24,
    rotY: 1.15,
    seed: 4.9,
  },
  // Low wave-washed granite slab stepping toward the surf channel.
  {
    x: -3.85,
    y: -0.26,
    z: -3.05,
    radius: 0.78,
    sx: 1.32,
    sy: 0.56,
    sz: 0.95,
    rotY: -0.92,
    seed: 6.4,
  },
  // Mid-water skerry catching incoming SW swells for white surf collars.
  { x: -2.1, y: -0.22, z: -3.25, radius: 0.68, sx: 1.1, sy: 0.68, sz: 0.92, rotY: 0.78, seed: 8.2 },
  // Secondary skerry slightly closer to the pool rim.
  { x: -4.75, y: -0.34, z: -1.9, radius: 0.62, sx: 1.18, sy: 0.62, sz: 0.88, rotY: 2.1, seed: 9.7 },
  // Barely-awash reef rock breaking surf just ahead of the main cluster.
  {
    x: -1.55,
    y: -0.36,
    z: -2.1,
    radius: 0.54,
    sx: 1.25,
    sy: 0.52,
    sz: 1.02,
    rotY: -1.45,
    seed: 11.3,
  },
];

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hash2D(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2D(ix, iy);
  const b = hash2D(ix + 1, iy);
  const c = hash2D(ix, iy + 1);
  const d = hash2D(ix + 1, iy + 1);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

function fbm2D(x: number, y: number): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1.0;
  for (let i = 0; i < 4; i++) {
    value += amp * valueNoise2D(x * freq, y * freq);
    freq *= 2.04;
    amp *= 0.5;
  }
  return value;
}

/**
 * Deterministic basin bathymetry: an irregular curving sandy beach in the NE corner with a wide
 * shallow surf ramp, a deep SW swimming basin, and a raised rocky reef shelf under the NW boulders.
 */
export function sampleOceanBasinFloorY(lx: number, lz: number, halfInner: number): number {
  const inner = halfInner * 2;
  const u = clamp01((lx + halfInner) / inner);
  const v = clamp01((lz + halfInner) / inner);

  const du = u - 1.08;
  const dv = v + 0.08;
  const r = Math.hypot(du, dv);
  const ang = Math.atan2(dv, -du);

  // Multi-harmonic shoreline warp yields an organic curved cove and sand spit instead of a straight diagonal.
  const shoreWarp =
    0.085 * Math.sin(ang * 3.0 + 0.45) +
    0.052 * Math.cos(ang * 5.0 - 0.9) +
    0.03 * Math.sin(lx * 0.72 + lz * 0.54) +
    0.018 * Math.cos(lx * 1.45 - lz * 1.15);
  const rEff = r + shoreWarp;

  const dryMask = 1.0 - smoothstep(0.22, 0.64, rEff);
  const shoalMask = 1.0 - smoothstep(0.46, 1.02, rEff);
  const deepSlope = 1.0 - smoothstep(0.8, 1.32, rEff);

  let y = OCEAN_FLOOR_Y + deepSlope * 0.95 + shoalMask * 0.66 + dryMask * 0.48;
  y += 0.014 * Math.sin(lx * 2.1 + lz * 1.7) * Math.cos(lx * 0.9 - lz * 2.3);

  // Raised NW reef shelf keeps surf shallow around the coastal boulder cluster.
  const reefDist = Math.hypot(lx + 4.15, lz + 4.15);
  const reefMask = 1.0 - smoothstep(1.3, 4.4, reefDist);
  y = lerp(y, Math.max(y, -0.52 + 0.08 * Math.sin(lx * 1.5 - lz * 1.2)), reefMask * 0.85);

  // Taper high beach sand slightly below the +0.10 m rim within 0.65 m of the inner walls.
  const wallDist = Math.min(halfInner - Math.abs(lx), halfInner - Math.abs(lz));
  if (y > POOL_RIM_TOP_Y - 0.03 && wallDist < 0.65) {
    const rimBlend = smoothstep(0.0, 0.65, wallDist);
    y = lerp(POOL_RIM_TOP_Y - 0.035, y, rimBlend);
  }

  return y;
}

/** Builds a tangent-space normal canvas from a scalar height buffer (wrap optional). */
function buildNormalCanvas(
  heights: Float32Array,
  size: number,
  strength: number,
  wrap: boolean,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const img = ctx.createImageData(size, size);
  const data = img.data;
  const sample = (x: number, y: number): number => {
    const sx = wrap ? (x + size) % size : Math.max(0, Math.min(size - 1, x));
    const sy = wrap ? (y + size) % size : Math.max(0, Math.min(size - 1, y));
    return heights[sy * size + sx]!;
  };

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const dx = (sample(px + 1, py) - sample(px - 1, py)) * strength;
      const dy = (sample(px, py + 1) - sample(px, py - 1)) * strength;
      const nx = -dx;
      const ny = dy;
      const nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      const idx = (py * size + px) * 4;
      data[idx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function createCanvasTexture(
  canvas: HTMLCanvasElement,
  wrap: TextureWrap,
  anisotropy: number,
): Texture {
  return Texture.fromCanvas(canvas, {
    generateMipmaps: true,
    anisotropy,
    addressModeU: wrap,
    addressModeV: wrap,
  });
}

function createSeabedMaterial(): StandardMaterial {
  const size = 512;
  const halfInner = OCEAN_INNER_SIZE / 2;

  const diffuseCanvas = document.createElement("canvas");
  diffuseCanvas.width = size;
  diffuseCanvas.height = size;
  const diffCtx = diffuseCanvas.getContext("2d");

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext("2d");

  const heights = new Float32Array(size * size);
  if (diffCtx && roughCtx) {
    const diffImg = diffCtx.createImageData(size, size);
    const roughImg = roughCtx.createImageData(size, size);
    const dd = diffImg.data;
    const rd = roughImg.data;

    for (let py = 0; py < size; py++) {
      // Unflipped canvas upload maps row 0 to v = 0 (North / -Z), matching vertex UV assignment.
      const v = (py + 0.5) / size;
      const lz = (v - 0.5) * OCEAN_INNER_SIZE;
      for (let px = 0; px < size; px++) {
        const u = (px + 0.5) / size;
        const lx = (u - 0.5) * OCEAN_INNER_SIZE;
        const y = sampleOceanBasinFloorY(lx, lz, halfInner);

        const grain = hash2D(px * 0.73, py * 0.73);
        const ripple =
          0.5 +
          0.5 *
            Math.sin((lx * 0.78 - lz * 0.62) * 5.2 + fbm2D(lx * 0.65 + 4.1, lz * 0.65 - 2.3) * 3.1);
        const patch = fbm2D(lx * 0.55 - 1.7, lz * 0.55 + 3.4);

        const wetBand = 1.0 - smoothstep(-0.08, 0.14, y);
        const shallowMask = smoothstep(-0.78, -0.1, y);
        const deepMask = 1.0 - smoothstep(-1.45, -0.58, y);

        // Sunlit warm golden-cream sand -> moist amber swash zone -> sandy ochre shoal -> dark slate seabed.
        let r = 246 + (grain - 0.5) * 14 + (patch - 0.5) * 12;
        let g = 228 + (grain - 0.5) * 12 + (patch - 0.5) * 10;
        let b = 178 + (grain - 0.5) * 10 + (patch - 0.5) * 8;

        // Subtle wind-swept dry sand modulation.
        const dryMod = 0.95 + 0.07 * ripple;
        r *= dryMod;
        g *= dryMod;
        b *= dryMod;

        // Darken and warm the wet swash zone following the exact irregular shoreline.
        r = lerp(r, 178 + (grain - 0.5) * 12, wetBand * 0.68);
        g = lerp(g, 146 + (grain - 0.5) * 10, wetBand * 0.72);
        b = lerp(b, 98 + (grain - 0.5) * 8, wetBand * 0.76);

        // Bright underwater sandbar ripples on the shallow shelf keep caustics crisp and luminous.
        const barTone = 0.9 + 0.16 * ripple;
        const shoalFactor = (1.0 - shallowMask) * (1.0 - deepMask);
        r = lerp(r, 176 * barTone, shoalFactor * 0.62);
        g = lerp(g, 160 * barTone, shoalFactor * 0.62);
        b = lerp(b, 118 * barTone, shoalFactor * 0.62);

        // Deep coastal slate-sand.
        r = lerp(r, 66 + patch * 16, deepMask);
        g = lerp(g, 84 + patch * 16, deepMask);
        b = lerp(b, 84 + patch * 14, deepMask);

        const idx = (py * size + px) * 4;
        dd[idx] = Math.round(Math.max(0, Math.min(255, r)));
        dd[idx + 1] = Math.round(Math.max(0, Math.min(255, g)));
        dd[idx + 2] = Math.round(Math.max(0, Math.min(255, b)));
        dd[idx + 3] = 255;

        const roughness = lerp(0.91, 0.28, wetBand * (1.0 - (1.0 - shallowMask) * 0.35));
        const roughByte = Math.round(clamp01(roughness + (grain - 0.5) * 0.06) * 255);
        rd[idx] = roughByte;
        rd[idx + 1] = roughByte;
        rd[idx + 2] = roughByte;
        rd[idx + 3] = 255;

        heights[py * size + px] = grain * 0.32 + ripple * 0.68;
      }
    }

    diffCtx.putImageData(diffImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
  }

  const normalCanvas = buildNormalCanvas(heights, size, 2.2, false);
  return new StandardMaterial({
    diffuseMap: createCanvasTexture(diffuseCanvas, TextureWrap.CLAMP_TO_EDGE, 8),
    normalMap: createCanvasTexture(normalCanvas, TextureWrap.CLAMP_TO_EDGE, 8),
    roughnessMap: createCanvasTexture(roughCanvas, TextureWrap.CLAMP_TO_EDGE, 4),
    roughness: 1.0,
    metallic: 0.0,
    color: Color.WHITE,
  });
}

function createSeabedGeometry(): GeometryDataInterface {
  const halfInner = OCEAN_INNER_SIZE / 2;
  const span = OCEAN_INNER_SIZE + 0.08;
  const ground = new Ground({
    width: span,
    depth: span,
    widthSegments: 64,
    depthSegments: 64,
  });
  const base = ground.getGeometryData();
  const vertices = new Float32Array(base.vertices);
  const uvs = new Float32Array((vertices.length / 3) * 2);
  const indices = base.indices ?? new Uint16Array();

  for (let i = 0; i < vertices.length / 3; i++) {
    const vx = vertices[i * 3]!;
    const vz = vertices[i * 3 + 2]!;
    vertices[i * 3 + 1] = sampleOceanBasinFloorY(vx, vz, halfInner);
    uvs[i * 2] = clamp01((vx + halfInner) / OCEAN_INNER_SIZE);
    uvs[i * 2 + 1] = clamp01((vz + halfInner) / OCEAN_INNER_SIZE);
  }

  return new ModelGeometry(vertices, uvs, [], indices).getGeometryData();
}

function createRockMaterial(): StandardMaterial {
  const size = 256;
  const diffuseCanvas = document.createElement("canvas");
  diffuseCanvas.width = size;
  diffuseCanvas.height = size;
  const diffCtx = diffuseCanvas.getContext("2d");

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext("2d");

  const heights = new Float32Array(size * size);
  if (diffCtx && roughCtx) {
    const diffImg = diffCtx.createImageData(size, size);
    const roughImg = roughCtx.createImageData(size, size);
    const dd = diffImg.data;
    const rd = roughImg.data;

    for (let py = 0; py < size; py++) {
      const v = (py + 0.5) / size; // 0 = top dry stone, 1 = submerged tidal base
      for (let px = 0; px < size; px++) {
        const u = (px + 0.5) / size;
        const n = fbm2D(u * 10.0 + 2.3, v * 8.0 - 1.4);
        const crack = Math.abs(fbm2D(u * 16.0 - 3.1, v * 14.0 + 1.9) - 0.5) * 2.0;
        const fissure = 1.0 - smoothstep(0.02, 0.16, crack);
        const strata = 0.5 + 0.5 * Math.sin(v * 28.0 + n * 5.2);
        const grit = hash2D(px * 0.91, py * 0.91);

        const wetMask = smoothstep(0.52, 0.72, v);
        const algaeMask = smoothstep(0.64, 0.92, v) * smoothstep(0.32, 0.72, n);

        // Sun-bleached coastal granite/limestone tops transitioning into wet dark olive tidal bases.
        let r = 166 + (n - 0.5) * 52 + (strata - 0.5) * 24 + (grit - 0.5) * 16;
        let g = 160 + (n - 0.5) * 48 + (strata - 0.5) * 22 + (grit - 0.5) * 16;
        let b = 146 + (n - 0.5) * 42 + (strata - 0.5) * 20 + (grit - 0.5) * 14;

        r *= 1.0 - fissure * 0.36;
        g *= 1.0 - fissure * 0.36;
        b *= 1.0 - fissure * 0.36;

        r = lerp(r, 56 + (grit - 0.5) * 12, wetMask * 0.85);
        g = lerp(g, 60 + (grit - 0.5) * 12, wetMask * 0.82);
        b = lerp(b, 58 + (grit - 0.5) * 12, wetMask * 0.8);

        r = lerp(r, 44, algaeMask * 0.55);
        g = lerp(g, 68, algaeMask * 0.55);
        b = lerp(b, 42, algaeMask * 0.55);

        const idx = (py * size + px) * 4;
        dd[idx] = Math.round(Math.max(0, Math.min(255, r)));
        dd[idx + 1] = Math.round(Math.max(0, Math.min(255, g)));
        dd[idx + 2] = Math.round(Math.max(0, Math.min(255, b)));
        dd[idx + 3] = 255;

        const roughByte = Math.round(
          clamp01(lerp(0.88, 0.22, wetMask) + (grit - 0.5) * 0.08) * 255,
        );
        rd[idx] = roughByte;
        rd[idx + 1] = roughByte;
        rd[idx + 2] = roughByte;
        rd[idx + 3] = 255;

        heights[py * size + px] = n * 0.55 + strata * 0.2 + grit * 0.12 - fissure * 0.45;
      }
    }

    diffCtx.putImageData(diffImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
  }

  const normalCanvas = buildNormalCanvas(heights, size, 5.5, true);
  return new StandardMaterial({
    diffuseMap: createCanvasTexture(diffuseCanvas, TextureWrap.REPEAT, 4),
    normalMap: createCanvasTexture(normalCanvas, TextureWrap.REPEAT, 4),
    roughnessMap: createCanvasTexture(roughCanvas, TextureWrap.REPEAT, 4),
    roughness: 1.0,
    metallic: 0.0,
    color: Color.WHITE,
  });
}

function createCoastalRockGeometry(spec: RockSpec): GeometryDataInterface {
  const base = new Sphere({ radius: 1, widthSegments: 22, heightSegments: 16 }).getGeometryData();
  const vertices = new Float32Array(base.vertices);
  const uvs = new Float32Array(base.uvs ?? []);
  const indices = base.indices ?? new Uint16Array();
  const s = spec.seed;

  for (let i = 0; i < vertices.length / 3; i++) {
    const nx = vertices[i * 3]!;
    const ny = vertices[i * 3 + 1]!;
    const nz = vertices[i * 3 + 2]!;

    // Pure direction-space displacement + planar cleavage facets for crisp weathered rock geometry.
    const broad =
      0.18 * Math.sin(nx * 2.9 + s * 1.3) * Math.cos(nz * 2.7 - s * 0.7) +
      0.14 * Math.sin(ny * 3.6 - nx * 2.2 + s * 2.1);
    const strata = 0.08 * Math.sin(ny * 7.2 + nz * 2.1 + s);
    const ridge = -0.14 * Math.abs(Math.sin(nx * 4.1 - nz * 4.3 + ny * 2.3 + s * 0.5));
    const bevelA = Math.max(0, nx * 0.72 + ny * 0.45 + nz * 0.53 - 0.52) * 0.42;
    const bevelB = Math.max(0, -nx * 0.64 + ny * 0.52 - nz * 0.56 - 0.5) * 0.38;
    const disp = Math.max(0.54, 1.0 + broad + strata + ridge - bevelA - bevelB);

    // Flatten the underside slightly so boulders seat cleanly into the seabed.
    const flatY = ny < -0.25 ? lerp(ny, -0.25, 0.35) : ny;
    vertices[i * 3] = nx * disp * spec.radius * spec.sx;
    vertices[i * 3 + 1] = flatY * disp * spec.radius * spec.sy;
    vertices[i * 3 + 2] = nz * disp * spec.radius * spec.sz;
  }

  return new ModelGeometry(vertices, uvs, [], indices).getGeometryData();
}

function createPalmBarkMaterial(): StandardMaterial {
  const size = 256;
  const diffuseCanvas = document.createElement("canvas");
  diffuseCanvas.width = size;
  diffuseCanvas.height = size;
  const ctx = diffuseCanvas.getContext("2d");
  const heights = new Float32Array(size * size);

  if (ctx) {
    const img = ctx.createImageData(size, size);
    const d = img.data;
    for (let py = 0; py < size; py++) {
      const v = py / size;
      const ring = 0.5 + 0.5 * Math.sin(v * Math.PI * 14.0);
      const collar = smoothstep(0.75, 0.98, ring);
      for (let px = 0; px < size; px++) {
        const u = px / size;
        const fiber = fbm2D(u * 18.0, v * 5.0);
        const r = lerp(156, 194, ring) - collar * 22 + (fiber - 0.5) * 18;
        const g = lerp(114, 146, ring) - collar * 18 + (fiber - 0.5) * 14;
        const b = lerp(74, 98, ring) - collar * 14 + (fiber - 0.5) * 10;
        const idx = (py * size + px) * 4;
        d[idx] = Math.round(Math.max(0, Math.min(255, r)));
        d[idx + 1] = Math.round(Math.max(0, Math.min(255, g)));
        d[idx + 2] = Math.round(Math.max(0, Math.min(255, b)));
        d[idx + 3] = 255;
        heights[py * size + px] = ring * 0.65 + fiber * 0.35;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  return new StandardMaterial({
    diffuseMap: createCanvasTexture(diffuseCanvas, TextureWrap.REPEAT, 4),
    normalMap: createCanvasTexture(
      buildNormalCanvas(heights, size, 2.2, true),
      TextureWrap.REPEAT,
      4,
    ),
    roughness: 0.88,
    metallic: 0.0,
    color: Color.WHITE,
  });
}

function createPalmFrondMaterial(): StandardMaterial {
  const width = 256;
  const height = 512;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const img = ctx.createImageData(width, height);
    const d = img.data;
    for (let py = 0; py < height; py++) {
      // v = 0 at stem base -> v = 1 at sunlit frond tip.
      const v = py / (height - 1);
      for (let px = 0; px < width; px++) {
        const u = px / (width - 1);
        const side = Math.abs(u - 0.5) * 2.0; // 0 = midrib, 1 = edge
        const vein = 0.5 + 0.5 * Math.sin((v * 26.0 - side * 4.5) * Math.PI);
        const midrib = 1.0 - smoothstep(0.02, 0.11, side);

        // Deeper emerald at the stem base warming into sunlit tropical lime toward the arched tips.
        let r = lerp(52, 108, v) + (vein - 0.5) * 20;
        let g = lerp(116, 178, v) + (vein - 0.5) * 24;
        let b = lerp(34, 54, v) + (vein - 0.5) * 10;

        r = lerp(r, 152, midrib * 0.72);
        g = lerp(g, 196, midrib * 0.72);
        b = lerp(b, 80, midrib * 0.65);

        const idx = (py * width + px) * 4;
        d[idx] = Math.round(Math.max(0, Math.min(255, r)));
        d[idx + 1] = Math.round(Math.max(0, Math.min(255, g)));
        d[idx + 2] = Math.round(Math.max(0, Math.min(255, b)));
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  return new StandardMaterial({
    diffuseMap: createCanvasTexture(canvas, TextureWrap.CLAMP_TO_EDGE, 4),
    roughness: 0.62,
    metallic: 0.0,
    color: Color.WHITE,
  });
}

/**
 * Curved, segmented 3D palm trunk along a quadratic Bezier spine with flared stylized collar rings.
 */
function createPalmTrunkGeometry(): {
  geometry: GeometryDataInterface;
  tip: [number, number, number];
} {
  const segments = 11;
  const radial = 12;
  const p0: [number, number, number] = [0, 0, 0];
  const p1: [number, number, number] = [-0.28, 2.25, 0.26];
  const p2: [number, number, number] = [-1.18, 4.35, 1.12];

  const evalSpine = (t: number): [number, number, number] => {
    const it = 1 - t;
    return [
      it * it * p0[0] + 2 * it * t * p1[0] + t * t * p2[0],
      it * it * p0[1] + 2 * it * t * p1[1] + t * t * p2[1],
      it * it * p0[2] + 2 * it * t * p1[2] + t * t * p2[2],
    ];
  };

  const evalTangent = (t: number): [number, number, number] => {
    const tx = 2 * (1 - t) * (p1[0] - p0[0]) + 2 * t * (p2[0] - p1[0]);
    const ty = 2 * (1 - t) * (p1[1] - p0[1]) + 2 * t * (p2[1] - p1[1]);
    const tz = 2 * (1 - t) * (p1[2] - p0[2]) + 2 * t * (p2[2] - p1[2]);
    const inv = 1 / Math.hypot(tx, ty, tz);
    return [tx * inv, ty * inv, tz * inv];
  };

  const vertices: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let s = 0; s < segments; s++) {
    const t0 = s / segments;
    const t1 = (s + 1) / segments;
    const rBase = lerp(0.25, 0.115, t0);
    const rTop = lerp(0.25, 0.115, t1) * 1.14; // Stylized flared collar lip per bark segment.

    for (let ringIdx = 0; ringIdx < 2; ringIdx++) {
      const t = ringIdx === 0 ? t0 : t1;
      const r = ringIdx === 0 ? rBase * 0.94 : rTop;
      const center = evalSpine(t);
      const tang = evalTangent(t);

      // Orthonormal frame perpendicular to spine tangent.
      let rx = -tang[2];
      const ry = 0;
      let rz = tang[0];
      const rLen = Math.hypot(rx, ry, rz);
      if (rLen < 1e-4) {
        rx = 1;
        rz = 0;
      } else {
        rx /= rLen;
        rz /= rLen;
      }
      const bx = tang[1] * rz - tang[2] * ry;
      const by = tang[2] * rx - tang[0] * rz;
      const bz = tang[0] * ry - tang[1] * rx;

      for (let j = 0; j <= radial; j++) {
        const theta = (j / radial) * Math.PI * 2;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        vertices.push(
          center[0] + (rx * ct + bx * st) * r,
          center[1] + (ry * ct + by * st) * r,
          center[2] + (rz * ct + bz * st) * r,
        );
        uvs.push(j / radial, t * 2.0);
      }
    }

    const stride = radial + 1;
    const baseA = s * 2 * stride;
    const baseB = baseA + stride;
    for (let j = 0; j < radial; j++) {
      const a0 = baseA + j;
      const a1 = baseA + j + 1;
      const b0 = baseB + j;
      const b1 = baseB + j + 1;
      indices.push(a0, a1, b0);
      indices.push(a1, b1, b0);
    }
  }

  return {
    geometry: new ModelGeometry(vertices, uvs, [], indices).getGeometryData(),
    tip: p2,
  };
}

/**
 * Double-sided, V-folded, arching 3D palm frond blade with serrated leaflet profile so shading
 * and shadows remain identical across WebGL1, WebGL2, and WebGPU without `gl_FrontFacing`.
 */
function createPalmFrondGeometry(
  length: number,
  maxWidth: number,
  droop: number,
): GeometryDataInterface {
  const stations = 14;
  const vertices: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const z = t * length;
    const y = Math.sin(t * Math.PI * 0.68) * (length * 0.24) - Math.pow(t, 2.05) * droop;
    const envelope = Math.sin(Math.pow(t, 0.72) * Math.PI);
    const serration = i === 0 || i === stations ? 0.0 : i % 2 === 1 ? 1.0 : 0.62;
    const halfW = maxWidth * 0.5 * envelope * serration;
    const foldDrop = halfW * 0.28;

    vertices.push(-halfW, y - foldDrop, z); // left
    vertices.push(0, y, z); // midrib
    vertices.push(halfW, y - foldDrop, z); // right

    uvs.push(0.0, t);
    uvs.push(0.5, t);
    uvs.push(1.0, t);
  }

  for (let i = 0; i < stations; i++) {
    const l0 = i * 3;
    const m0 = l0 + 1;
    const r0 = l0 + 2;
    const l1 = (i + 1) * 3;
    const m1 = l1 + 1;
    const r1 = l1 + 2;

    // Top face (+Y normal in RH coordinates: forward (+Z) x right (+X) = +Y).
    indices.push(l0, l1, m0);
    indices.push(m0, l1, m1);
    indices.push(m0, m1, r0);
    indices.push(r0, m1, r1);
  }

  const frontGeom = new ModelGeometry(vertices, uvs, [], indices).getGeometryData();
  const srcNorms = frontGeom.normals ?? new Float32Array();
  const srcUvs = frontGeom.uvs ?? new Float32Array();
  const srcIdx = frontGeom.indices ?? new Uint16Array();
  const vCount = frontGeom.vertices.length / 3;
  const bothVerts = new Float32Array(frontGeom.vertices.length * 2);
  const bothNorms = new Float32Array(srcNorms.length * 2);
  const bothUvs = new Float32Array(srcUvs.length * 2);
  const bothIdx = new Uint16Array(srcIdx.length * 2);

  bothVerts.set(frontGeom.vertices, 0);
  bothVerts.set(frontGeom.vertices, frontGeom.vertices.length);
  bothNorms.set(srcNorms, 0);
  for (let i = 0; i < srcNorms.length; i++) {
    bothNorms[srcNorms.length + i] = -srcNorms[i]!;
  }
  bothUvs.set(srcUvs, 0);
  bothUvs.set(srcUvs, srcUvs.length);

  bothIdx.set(srcIdx, 0);
  for (let i = 0; i < srcIdx.length; i += 3) {
    bothIdx[srcIdx.length + i] = vCount + srcIdx[i]!;
    bothIdx[srcIdx.length + i + 1] = vCount + srcIdx[i + 2]!;
    bothIdx[srcIdx.length + i + 2] = vCount + srcIdx[i + 1]!;
  }

  return new ModelGeometry(bothVerts, bothUvs, bothNorms, bothIdx).getGeometryData();
}

function buildStylizedPalmTree(parent: Object3D, halfInner: number): Object3D {
  const palmX = 4.45;
  const palmZ = -4.45;
  const groundY = sampleOceanBasinFloorY(palmX, palmZ, halfInner) - 0.08;

  const tree = new Object3D("OceanPalmTree");
  tree.position.set(palmX, groundY, palmZ);
  parent.add(tree);

  const trunkData = createPalmTrunkGeometry();
  const trunk = new Object3D("PalmTrunk");
  trunk.geometry = trunkData.geometry;
  trunk.material = createPalmBarkMaterial();
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  tree.add(trunk);

  const crown = new Object3D("PalmCrown");
  crown.position.set(trunkData.tip[0], trunkData.tip[1], trunkData.tip[2]);
  tree.add(crown);

  const heartMat = new StandardMaterial({
    color: new Color(0.28, 0.42, 0.16),
    roughness: 0.78,
    metallic: 0.0,
  });
  const heart = new Object3D("PalmCrownHeart");
  heart.geometry = new Sphere({
    radius: 0.19,
    widthSegments: 10,
    heightSegments: 8,
  }).getGeometryData();
  heart.scale.set(1.0, 0.85, 1.0);
  heart.material = heartMat;
  heart.castShadow = true;
  crown.add(heart);

  const coconutMat = new StandardMaterial({
    color: new Color(0.31, 0.19, 0.11),
    roughness: 0.72,
    metallic: 0.0,
  });
  const coconutGeom = new Sphere({
    radius: 1,
    widthSegments: 10,
    heightSegments: 8,
  }).getGeometryData();
  for (let i = 0; i < 3; i++) {
    const angle = i * ((Math.PI * 2) / 3) + 0.4;
    const nut = new Object3D(`PalmCoconut_${i}`);
    nut.geometry = coconutGeom;
    nut.scale.set(0.13, 0.16, 0.13);
    nut.position.set(Math.cos(angle) * 0.18, -0.14, Math.sin(angle) * 0.18);
    nut.material = coconutMat;
    nut.castShadow = true;
    crown.add(nut);
  }

  const frondMat = createPalmFrondMaterial();
  const outerFrondGeom = createPalmFrondGeometry(2.55, 0.92, 1.28);
  const innerFrondGeom = createPalmFrondGeometry(2.05, 0.78, 0.72);

  // 5 wide lower arching fronds + 4 taller inner crown fronds staggered by golden angle.
  for (let i = 0; i < 5; i++) {
    const frond = new Object3D(`PalmFrondOuter_${i}`);
    frond.geometry = outerFrondGeom;
    frond.material = frondMat;
    frond.rotation.set(0.16, i * ((Math.PI * 2) / 5) + 0.25, 0);
    frond.castShadow = true;
    frond.receiveShadow = true;
    crown.add(frond);
  }
  for (let i = 0; i < 4; i++) {
    const frond = new Object3D(`PalmFrondInner_${i}`);
    frond.geometry = innerFrondGeom;
    frond.material = frondMat;
    frond.rotation.set(-0.24, i * ((Math.PI * 2) / 4) + 0.85, 0);
    frond.position.set(0, 0.08, 0);
    frond.castShadow = true;
    frond.receiveShadow = true;
    crown.add(frond);
  }

  return crown;
}

/**
 * Generates a procedural daylight sky cubemap matching Showcase 10's clear color and fog horizon so
 * `OceanMaterial` reflects bright sky + sun sheen on WebGPU without needing a scene IBL prefilter.
 */
async function createDaylightSkyCubeTexture(): Promise<CubeTexture> {
  const size = 64;
  // Direction opposite `sun.direction = (-0.65, -0.95, 0.55).normalize()`.
  const sunInvLen = 1 / Math.hypot(0.65, 0.95, -0.55);
  const sunX = 0.65 * sunInvLen;
  const sunY = 0.95 * sunInvLen;
  const sunZ = -0.55 * sunInvLen;

  const canvases: HTMLCanvasElement[] = [];
  for (let face = 0; face < 6; face++) {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const img = ctx.createImageData(size, size);
      const data = img.data;

      for (let py = 0; py < size; py++) {
        const ny = ((py + 0.5) / size) * 2 - 1;
        for (let px = 0; px < size; px++) {
          const nx = ((px + 0.5) / size) * 2 - 1;
          let dx: number;
          let dy: number;
          let dz: number;
          switch (face) {
            case 0: // +X
              dx = 1;
              dy = -ny;
              dz = -nx;
              break;
            case 1: // -X
              dx = -1;
              dy = -ny;
              dz = nx;
              break;
            case 2: // +Y
              dx = nx;
              dy = 1;
              dz = ny;
              break;
            case 3: // -Y
              dx = nx;
              dy = -1;
              dz = -ny;
              break;
            case 4: // +Z
              dx = nx;
              dy = -ny;
              dz = 1;
              break;
            default: // -Z
              dx = -nx;
              dy = -ny;
              dz = -1;
              break;
          }

          const invLen = 1 / Math.hypot(dx, dy, dz);
          dx *= invLen;
          dy *= invLen;
          dz *= invLen;

          let r: number;
          let g: number;
          let b: number;
          if (dy >= 0) {
            const skyGrad = Math.pow(clamp01(dy), 0.55);
            r = lerp(0.68, 0.24, skyGrad);
            g = lerp(0.83, 0.48, skyGrad);
            b = lerp(0.95, 0.82, skyGrad);
            const sunDot = Math.max(0, dx * sunX + dy * sunY + dz * sunZ);
            const glow = Math.pow(sunDot, 12) * 0.28 + Math.pow(sunDot, 96) * 0.55;
            r += glow * 1.0;
            g += glow * 0.94;
            b += glow * 0.8;
          } else {
            const bounce = clamp01(-dy * 2.0);
            r = lerp(0.62, 0.14, bounce);
            g = lerp(0.76, 0.34, bounce);
            b = lerp(0.88, 0.36, bounce);
          }

          const idx = (py * size + px) * 4;
          data[idx] = Math.round(clamp01(r) * 255);
          data[idx + 1] = Math.round(clamp01(g) * 255);
          data[idx + 2] = Math.round(clamp01(b) * 255);
          data[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }
    canvases.push(canvas);
  }

  const cube = new CubeTexture();
  cube.images = await Promise.all(canvases.map((canvas) => createImageBitmap(canvas)));
  cube.isLoaded = true;
  return cube;
}

/**
 * Builds the 2 x 2 coastal Ocean Surf Basin with travertine curbs, an irregular sandy beach rising
 * smoothly out of the water, a NW cluster of wet coastal rocks, a swaying stylized 3D palm tree,
 * and a tuned `OceanMaterial` surface driving rolling surf onto the beach.
 */
export async function buildOceanSurfPool(
  options: OceanSurfPoolBuildOptions,
): Promise<OceanSurfPoolHandle> {
  const { scene, tileMaterial, reflection, createTiledBoxGeometry } = options;
  const halfInner = OCEAN_INNER_SIZE / 2;
  const wallOffset = (OCEAN_POOL_SIZE - OCEAN_WALL_THICKNESS) / 2;

  const pool = new Object3D("OceanSurfBasin");
  pool.position.set(OCEAN_POOL_CENTER_X, 0, OCEAN_POOL_CENTER_Z);
  scene.add(pool);

  // 4 non-overlapping coastal travertine curb walls.
  const wallDefs: ReadonlyArray<readonly [string, number, number, number, number]> = [
    ["WallN", OCEAN_POOL_SIZE, OCEAN_WALL_THICKNESS, 0, wallOffset],
    ["WallS", OCEAN_POOL_SIZE, OCEAN_WALL_THICKNESS, 0, -wallOffset],
    ["WallE", OCEAN_WALL_THICKNESS, OCEAN_INNER_SIZE, wallOffset, 0],
    ["WallW", OCEAN_WALL_THICKNESS, OCEAN_INNER_SIZE, -wallOffset, 0],
  ];
  for (const [suffix, w, d, ox, oz] of wallDefs) {
    const wall = new Object3D(`OceanSurfBasin_${suffix}`);
    wall.geometry = createTiledBoxGeometry(w, OCEAN_WALL_HEIGHT, d);
    wall.position.set(ox, OCEAN_WALL_CENTER_Y, oz);
    wall.material = tileMaterial;
    wall.castShadow = true;
    wall.receiveShadow = true;
    pool.add(wall);
  }

  // Sculpted seabed & irregular gently sloping sandy beach in the NE corner.
  const seabed = new Object3D("OceanSurfBasin_Seabed");
  seabed.geometry = createSeabedGeometry();
  seabed.material = createSeabedMaterial();
  seabed.receiveShadow = true;
  seabed.castShadow = false;
  pool.add(seabed);

  // NW coastal boulders & wave-washed skerries.
  const rockMaterial = createRockMaterial();
  for (let i = 0; i < NW_ROCK_SPECS.length; i++) {
    const spec = NW_ROCK_SPECS[i]!;
    const rock = new Object3D(`OceanSurfBasin_Rock_${i}`);
    rock.geometry = createCoastalRockGeometry(spec);
    rock.position.set(spec.x, spec.y, spec.z);
    rock.rotation.y = spec.rotY;
    rock.material = rockMaterial;
    rock.castShadow = true;
    rock.receiveShadow = true;
    pool.add(rock);
  }

  // Stylized 3D palm tree planted on the dry sand berm in the NE beach corner.
  const palmCrown = buildStylizedPalmTree(pool, halfInner);

  // Two weathered oak rum barrels with distressed XXX stencils half-buried in the sand.
  buildWashedUpRumBarrels(pool, halfInner, sampleOceanBasinFloorY);

  // Daylight sky reflection cubemap (Showcase 10 omits scene IBL prefilter maps).
  const skyEnvMap = await createDaylightSkyCubeTexture();

  // Slightly oversized dense water sheet tucks 16 cm inside the 42.6 cm curb walls so lateral
  // Gerstner displacement never opens gaps at the inner edge or pokes through the outer rim.
  const waterSpan = OCEAN_INNER_SIZE + 0.32;
  const oceanMaterial = new OceanMaterial({
    waterColor: new Color(0.04, 0.46, 0.62),
    deepWaterColor: new Color(0.02, 0.14, 0.3),
    scatterColor: new Color(0.06, 0.68, 0.66),
    scatterStrength: 0.62,
    waterAbsorption: [1.1, 0.38, 0.24],
    refractionStrength: 0.026,
    roughness: 0.06,
    windSpeed: 1.05,
    windDirection: new Vector2D(0.78, -0.62),
    waveScale: 0.46,
    waveWavelength: 4.8,
    swellFadeStart: 90.0,
    swellFadeEnd: 260.0,
    detailScale: 2.2,
    detailStrength: 1.05,
    foamColor: new Color(0.95, 0.98, 1.0),
    foamDistance: 1.55,
    foamCoverage: 0.42,
    causticsStrength: 1.05,
    envMap: skyEnvMap,
    ...(reflection ? { reflectionMap: reflection.renderTarget } : {}),
    reflectionStrength: 0.48,
    reflectionDistortion: 0.12,
    reflectionRoughness: 0.05,
    fftEnabled: true,
    fftPatchSize: 28.0,
    choppiness: 1.05,
  });

  const oceanWater = new Object3D("OceanSurfBasin_Water");
  oceanWater.geometry = new Ground({
    width: waterSpan,
    depth: waterSpan,
    widthSegments: 80,
    depthSegments: 80,
  }).getGeometryData();
  oceanWater.position.set(0, OCEAN_WATER_Y, 0);
  oceanWater.material = oceanMaterial;
  pool.add(oceanWater);
  reflection?.excludedObjects.push(oceanWater);

  // Crest- and shallow-water-triggered surf spray (kept inside the inner basin perimeter).
  const sprayStart = new Color(0.95, 0.98, 1.0, 0.52);
  const sprayEnd = new Color(0.88, 0.95, 1.0, 0.0);
  const sprayMaterial = new SmokeSpriteMaterial({
    tintStart: sprayStart,
    tintEnd: sprayEnd,
    churn: 0.9,
    softFadeDistance: 0.65,
    lightIntensity: 0,
  });
  const spraySystem = new ParticleSystem({ capacity: 160 });
  spraySystem.addAffector(new GravityAffector({ acceleration: new Vector3D(0.9, -4.8, -0.7) }));
  spraySystem.addAffector(new DragAffector({ drag: 1.6 }));
  spraySystem.addAffector(new SizeGrowthAffector({ rate: 0.65, maxScale: 1.45 }));
  spraySystem.addAffector(
    new ColorOverLifeAffector({
      startColor: sprayStart,
      endColor: sprayEnd,
      interpolateColor: false,
    }),
  );
  const sprayRenderer = new ParticleMeshRenderer({
    name: "OceanSurfBasin_Spray",
    system: spraySystem,
    geometryMode: "octagon",
    material: sprayMaterial,
    billboard: "spherical",
    foldAlphaIntoScale: false,
  });
  sprayRenderer.mesh.frustumCulled = false;
  sprayRenderer.mesh.castShadow = false;
  sprayRenderer.mesh.receiveShadow = false;
  scene.add(sprayRenderer.mesh);
  reflection?.excludedObjects.push(sprayRenderer.mesh);

  const sprayFocus = new Vector3D(OCEAN_POOL_CENTER_X, OCEAN_WATER_Y, OCEAN_POOL_CENTER_Z);
  const sprayInnerLimit = halfInner - 0.18;
  const spraySpawner = new SurfSpraySpawner({
    crestThreshold: 0.48,
    sampleRadius: halfInner * 0.92,
    samplesPerSecond: 1200,
    maxEmitsPerFrame: 24,
    shoreBreakDepth: 0.75,
    shoreBoost: 0.35,
    windBias: 0.65,
    color: new Color(0.96, 0.99, 1.0),
    seed: 1017,
    getTerrainHeight: (wx: number, wz: number): number => {
      const lx = wx - OCEAN_POOL_CENTER_X;
      const lz = wz - OCEAN_POOL_CENTER_Z;
      if (Math.abs(lx) >= sprayInnerLimit || Math.abs(lz) >= sprayInnerLimit) {
        return 999;
      }
      return sampleOceanBasinFloorY(lx, lz, halfInner);
    },
  });

  return {
    update(time: number, deltaTime: number = 0, cameraPos: Vector3D = sprayFocus): void {
      oceanMaterial.time = time;
      palmCrown.rotation.x = Math.sin(time * 0.95) * 0.028;
      palmCrown.rotation.z = Math.cos(time * 0.78 + 0.6) * 0.032;
      if (deltaTime > 0) {
        const dt = Math.min(deltaTime, 0.05);
        spraySpawner.update(dt, sprayFocus, oceanMaterial, spraySystem, OCEAN_WATER_Y, cameraPos);
        sprayMaterial.time = time;
        spraySystem.update(dt);
        sprayRenderer.sync(cameraPos);
      }
    },
    dispose(): void {
      scene.remove(sprayRenderer.mesh);
      skyEnvMap.dispose();
    },
  };
}
