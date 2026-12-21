/** Default screen-space tile size (pixels) for the clustered light grid. */
export const DEFAULT_CLUSTER_TILE_SIZE: [number, number] = [16, 16];

/** Default number of logarithmically-staggered depth slices for the clustered light grid. */
export const DEFAULT_CLUSTER_Z_SLICES = 24;

/** Default maximum number of lights a single cluster cell can reference. */
export const DEFAULT_MAX_LIGHTS_PER_CLUSTER = 32;

/**
 * Fixed row width (in texels) for WebGL2's cluster grid/index data textures -- there is no 1D
 * texture target in WebGL2, so the flat cluster/index arrays are laid out as
 * `ivec2(i % CLUSTER_TEX_WIDTH, i / CLUSTER_TEX_WIDTH)` on a 2D texture instead. Must match the
 * `CLUSTER_TEX_WIDTH` constant in `light_calc.frag.glsl`/`light_calc_pbr.frag.glsl` exactly.
 */
export const CLUSTER_TEX_WIDTH = 1024;

/**
 * Fixed WebGL2 texture units for the clustered light culling grid/index textures -- plain
 * exported constants rather than renderer instance/class state, since the numbers are
 * shared by every `WebGL2Renderer` instance (see docs/adr/0007-clustered-lighting-webgl2-webgpu-only.md).
 * Texture unit 11 is reserved for the spot shadow depth array, unit 12 for directional shadows (and
 * dummy fallback), unit 13 for `WebGL2Renderer._RAW_DEPTH_UNIT` (PCSS raw depth blocker-search), and
 * units 14-15 for the cluster grid and cluster indices textures. The reserved range 11-15 leaves
 * units 0-10 for material/IBL samplers within WebGL2's guaranteed `MAX_TEXTURE_IMAGE_UNITS` of 16
 * (see WebGLProgramCache._RESERVED_GLOBAL_UNIT_START).
 */
export const CLUSTER_GRID_UNIT = 14;
export const CLUSTER_INDEX_UNIT = 15;

/** Dimensions of the clustered light grid, in cells per axis. */
export interface ClusterGridDims {
  /** Number of cells along the screen-space X axis. */
  x: number;
  /** Number of cells along the screen-space Y axis. */
  y: number;
  /** Number of depth slices along the view-space Z axis. */
  z: number;
}

/**
 * Computes the cluster grid dimensions for a given screen resolution.
 * @param screenWidth Canvas width in pixels.
 * @param screenHeight Canvas height in pixels.
 * @param tileSize Screen-space tile size in pixels, [width, height].
 * @param zSlices Number of depth slices.
 */
export function computeClusterCounts(
  screenWidth: number,
  screenHeight: number,
  tileSize: [number, number] = DEFAULT_CLUSTER_TILE_SIZE,
  zSlices: number = DEFAULT_CLUSTER_Z_SLICES,
): ClusterGridDims {
  return {
    x: Math.max(1, Math.ceil(screenWidth / tileSize[0])),
    y: Math.max(1, Math.ceil(screenHeight / tileSize[1])),
    z: Math.max(1, zSlices),
  };
}

/**
 * Clamps `desired` cluster grid dimensions so total cells (`x * y * z`) never exceed
 * `maxCells`, writing into `out` (zero allocation). Used for offscreen render targets so they
 * reuse the main-canvas cluster buffers without reallocation.
 */
export function fitClusterDimsToCapacity(
  desired: ClusterGridDims,
  maxCells: number,
  out: ClusterGridDims,
): ClusterGridDims {
  const safeMax = Math.max(1, Math.floor(maxCells));
  const dx = Math.max(1, desired.x);
  const dy = Math.max(1, desired.y);
  const dz = Math.max(1, desired.z);
  if (dx * dy * dz <= safeMax) {
    out.x = dx;
    out.y = dy;
    out.z = dz;
    return out;
  }
  let z = Math.min(dz, safeMax);
  const maxXY = Math.max(1, Math.floor(safeMax / z));
  let x = dx;
  let y = dy;
  if (x * y > maxXY) {
    const scale = Math.sqrt(maxXY / (x * y));
    x = Math.max(1, Math.floor(dx * scale));
    y = Math.max(1, Math.floor(dy * scale));
    while (x * y > maxXY) {
      if (x >= y && x > 1) {
        x--;
      } else if (y > 1) {
        y--;
      } else {
        break;
      }
    }
  }
  if (x * y * z > safeMax) {
    z = Math.max(1, Math.floor(safeMax / (x * y)));
  }
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

/**
 * Resolves per-pass cluster grid dimensions and pixel tile size for an offscreen render target
 * without reallocating the main-canvas cluster buffers. Writes `outDims` and `outTileSize` in
 * place (zero heap allocations).
 */
export function resolveOffscreenClusterGrid(
  targetWidth: number,
  targetHeight: number,
  tileSize: [number, number],
  zSlices: number,
  enabled: boolean,
  allocDims: ClusterGridDims,
  outDims: ClusterGridDims,
  outTileSize: [number, number],
): void {
  const safeW = Math.max(1, targetWidth);
  const safeH = Math.max(1, targetHeight);
  if (!enabled) {
    outDims.x = 1;
    outDims.y = 1;
    outDims.z = 1;
    outTileSize[0] = safeW;
    outTileSize[1] = safeH;
    return;
  }
  outDims.x = Math.max(1, Math.ceil(safeW / Math.max(1, tileSize[0])));
  outDims.y = Math.max(1, Math.ceil(safeH / Math.max(1, tileSize[1])));
  outDims.z = Math.max(1, zSlices);
  const maxCells = Math.max(1, allocDims.x * allocDims.y * allocDims.z);
  fitClusterDimsToCapacity(outDims, maxCells, outDims);
  outTileSize[0] = safeW / outDims.x;
  outTileSize[1] = safeH / outDims.y;
}

/**
 * Maps a view-space depth to a depth slice index: logarithmically-staggered for perspective
 * cameras (thin near camera, wider toward far) or linear for orthographic cameras (which also
 * permits `near <= 0`).
 * @param viewZ View-space depth (positive distance along camera forward).
 * @param near Camera near-plane distance.
 * @param far Camera far-plane distance.
 * @param numSlices Number of depth slices.
 * @param isOrtho When true, uses linear slicing over `[near, far]` instead of logarithmic.
 */
export function zSliceFromViewDepth(
  viewZ: number,
  near: number,
  far: number,
  numSlices: number,
  isOrtho: boolean = false,
): number {
  const safeSlices = Math.max(1, Math.floor(numSlices));
  if (isOrtho) {
    const t = Math.min(Math.max((viewZ - near) / Math.max(far - near, 1e-6), 0), 1);
    const slice = Math.floor(t * safeSlices);
    return Math.min(Math.max(slice, 0), safeSlices - 1);
  }
  const safeNear = Math.max(near, 1e-4);
  const safeFar = Math.max(far, safeNear + 1e-3);
  const logRatio = Math.max(Math.log(safeFar / safeNear), 1e-6);
  const clampedZ = Math.min(Math.max(viewZ, safeNear), safeFar);
  const slice = Math.floor((Math.log(clampedZ / safeNear) * safeSlices) / logRatio);
  return Math.min(Math.max(slice, 0), safeSlices - 1);
}

/** Minimal bounding sphere of a spotlight cone, written in-place to avoid per-light allocations. */
export interface SpotBoundingSphere {
  x: number;
  y: number;
  z: number;
  radius: number;
}

/**
 * Computes the minimal bounding sphere enclosing a spotlight's spherical-cap cone:
 * - For `outerAngle < PI/4` (`cosOuter > SQRT1_2`): `r = maxDist / (2 * cosOuter)` centered at
 *   `apex + dir * r` (passes through apex and rim).
 * - For `PI/4 <= outerAngle < PI/2`: `r = maxDist * sinOuter` centered at
 *   `apex + dir * maxDist * cosOuter` (rim is a great circle).
 * - For `outerAngle >= PI/2` (`cosOuter <= 0`) or degenerate direction: falls back to apex-centered
 *   sphere of radius `maxDist`.
 */
export function computeSpotBoundingSphere(
  apexX: number,
  apexY: number,
  apexZ: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  maxDist: number,
  cosOuter: number,
  out: SpotBoundingSphere,
): SpotBoundingSphere {
  const range = Math.max(maxDist, 0.001);
  const c = Math.min(Math.max(cosOuter, 0), 1);
  const dLen = Math.hypot(dirX, dirY, dirZ);
  if (dLen <= 1e-6 || c <= 0) {
    out.x = apexX;
    out.y = apexY;
    out.z = apexZ;
    out.radius = range;
    return out;
  }
  const invLen = 1 / dLen;
  const nx = dirX * invLen;
  const ny = dirY * invLen;
  const nz = dirZ * invLen;

  let offset: number;
  let radius: number;
  if (c > Math.SQRT1_2) {
    radius = range / (2 * c);
    offset = radius;
  } else {
    radius = range * Math.sqrt(Math.max(1 - c * c, 0));
    offset = range * c;
  }
  out.x = apexX + nx * offset;
  out.y = apexY + ny * offset;
  out.z = apexZ + nz * offset;
  out.radius = Math.max(radius, 0.001);
  return out;
}

/** A single light's coverage range within the cluster grid, all bounds inclusive. */
export interface LightClusterCoverage {
  /** First cell along the X axis this light can reach. */
  cellMinX: number;
  /** Last cell along the X axis this light can reach. */
  cellMaxX: number;
  /** First cell along the Y axis this light can reach. */
  cellMinY: number;
  /** Last cell along the Y axis this light can reach. */
  cellMaxY: number;
  /** First depth slice this light can reach. */
  sliceMin: number;
  /** Last depth slice this light can reach. */
  sliceMax: number;
}

/**
 * Computes which cluster cells a single light's bounding sphere can possibly reach, by
 * projecting the sphere's screen-space footprint (X/Y) and its planar view-Z range (Z) --
 * the same approach `cluster_cull.wgsl`'s `lightCoverage()` uses on WebGPU, kept here as a pure,
 * backend-neutral function so the WebGL2 CPU culling pass can reuse and unit-test it directly.
 * Falls back to covering the whole X/Y grid when a perspective light straddles the camera near
 * horizon (`viewZ <= radius`) while still overlapping `[near, far]`, and returns an empty X range
 * (`cellMinX > cellMaxX`) when the sphere is completely outside the frustum.
 * @param viewZ Planar view-space depth of the light center (`dot(lightPos - camPos, camForward)`).
 * @param radius The light's range/radius.
 * @param ndcX Light center's screen-space NDC X (only meaningful when `clipW > 0` or `isOrtho`).
 * @param ndcY Light center's screen-space NDC Y (only meaningful when `clipW > 0` or `isOrtho`).
 * @param clipW The clip-space W component from projecting the light center through `vp`.
 * @param projScaleX Projection matrix diagonal term [0][0].
 * @param projScaleY Projection matrix diagonal term [1][1].
 * @param screenWidth Target width in pixels.
 * @param screenHeight Target height in pixels.
 * @param tileSize Screen-space tile size in pixels, [width, height].
 * @param dims Grid dimensions from `computeClusterCounts()`.
 * @param near Camera near-plane distance.
 * @param far Camera far-plane distance.
 * @param out Optional reusable target object to avoid per-light heap allocation.
 * @param isOrtho When true, uses orthographic NDC radius projection and linear Z slicing.
 */
export function lightClusterCoverage(
  viewZ: number,
  radius: number,
  ndcX: number,
  ndcY: number,
  clipW: number,
  projScaleX: number,
  projScaleY: number,
  screenWidth: number,
  screenHeight: number,
  tileSize: [number, number],
  dims: ClusterGridDims,
  near: number,
  far: number,
  out?: LightClusterCoverage,
  isOrtho: boolean = false,
): LightClusterCoverage {
  const result = out ?? {
    cellMinX: 0,
    cellMaxX: 0,
    cellMinY: 0,
    cellMaxY: 0,
    sliceMin: 0,
    sliceMax: 0,
  };

  const zNear = viewZ - radius;
  const zFar = viewZ + radius;
  if (zFar < near || zNear > far) {
    result.cellMinX = 1;
    result.cellMaxX = 0;
    result.cellMinY = 1;
    result.cellMaxY = 0;
    result.sliceMin = 0;
    result.sliceMax = 0;
    return result;
  }

  let cellMinX = 0;
  let cellMaxX = dims.x - 1;
  let cellMinY = 0;
  let cellMaxY = dims.y - 1;

  if (isOrtho) {
    const radiusNdcX = radius * Math.max(projScaleX, 1e-6);
    const radiusNdcY = radius * Math.max(projScaleY, 1e-6);
    const ndcXMin = ndcX - radiusNdcX;
    const ndcXMax = ndcX + radiusNdcX;
    const ndcYMin = ndcY - radiusNdcY;
    const ndcYMax = ndcY + radiusNdcY;

    const pxX0 = (ndcXMin * 0.5 + 0.5) * screenWidth;
    const pxX1 = (ndcXMax * 0.5 + 0.5) * screenWidth;
    const pxY0 = (ndcYMin * 0.5 + 0.5) * screenHeight;
    const pxY1 = (ndcYMax * 0.5 + 0.5) * screenHeight;

    const rawMinX = Math.floor(pxX0 / tileSize[0]);
    const rawMaxX = Math.floor(pxX1 / tileSize[0]);
    const rawMinY = Math.floor(pxY0 / tileSize[1]);
    const rawMaxY = Math.floor(pxY1 / tileSize[1]);

    if (rawMaxX < 0 || rawMinX >= dims.x || rawMaxY < 0 || rawMinY >= dims.y) {
      result.cellMinX = 1;
      result.cellMaxX = 0;
      result.cellMinY = 1;
      result.cellMaxY = 0;
      result.sliceMin = 0;
      result.sliceMax = 0;
      return result;
    }

    cellMinX = clampInt(rawMinX, 0, dims.x - 1);
    cellMaxX = clampInt(rawMaxX, 0, dims.x - 1);
    cellMinY = clampInt(rawMinY, 0, dims.y - 1);
    cellMaxY = clampInt(rawMaxY, 0, dims.y - 1);
  } else if (clipW > 0.0001 && viewZ > radius && projScaleX > 0 && projScaleY > 0) {
    const tanX = ndcX / projScaleX;
    const tanY = ndcY / projScaleY;
    const vz = viewZ;
    const vx = tanX * vz;
    const vy = tanY * vz;
    const denom = vz * vz - radius * radius;

    const radX = radius * Math.sqrt(Math.max(vx * vx + vz * vz - radius * radius, 0));
    const mXMin = (vx * vz - radX) / denom;
    const mXMax = (vx * vz + radX) / denom;
    const ndcXMin = mXMin * projScaleX;
    const ndcXMax = mXMax * projScaleX;

    const radY = radius * Math.sqrt(Math.max(vy * vy + vz * vz - radius * radius, 0));
    const mYMin = (vy * vz - radY) / denom;
    const mYMax = (vy * vz + radY) / denom;
    const ndcYMin = mYMin * projScaleY;
    const ndcYMax = mYMax * projScaleY;

    const pxX0 = (ndcXMin * 0.5 + 0.5) * screenWidth;
    const pxX1 = (ndcXMax * 0.5 + 0.5) * screenWidth;
    const pxY0 = (ndcYMin * 0.5 + 0.5) * screenHeight;
    const pxY1 = (ndcYMax * 0.5 + 0.5) * screenHeight;

    const rawMinX = Math.floor(pxX0 / tileSize[0]);
    const rawMaxX = Math.floor(pxX1 / tileSize[0]);
    const rawMinY = Math.floor(pxY0 / tileSize[1]);
    const rawMaxY = Math.floor(pxY1 / tileSize[1]);

    if (rawMaxX < 0 || rawMinX >= dims.x || rawMaxY < 0 || rawMinY >= dims.y) {
      result.cellMinX = 1;
      result.cellMaxX = 0;
      result.cellMinY = 1;
      result.cellMaxY = 0;
      result.sliceMin = 0;
      result.sliceMax = 0;
      return result;
    }

    cellMinX = clampInt(rawMinX, 0, dims.x - 1);
    cellMaxX = clampInt(rawMaxX, 0, dims.x - 1);
    cellMinY = clampInt(rawMinY, 0, dims.y - 1);
    cellMaxY = clampInt(rawMaxY, 0, dims.y - 1);
  }

  const dMin = Math.max(zNear, near);
  const dMax = Math.min(zFar, far);
  result.cellMinX = cellMinX;
  result.cellMaxX = cellMaxX;
  result.cellMinY = cellMinY;
  result.cellMaxY = cellMaxY;
  result.sliceMin = zSliceFromViewDepth(dMin, near, far, dims.z, isOrtho);
  result.sliceMax = zSliceFromViewDepth(dMax, near, far, dims.z, isOrtho);
  return result;
}

function clampInt(value: number, lo: number, hi: number): number {
  return Math.min(Math.max(value, lo), hi);
}

/**
 * Flattens a 3D cluster cell coordinate into a linear index (X-major, then Y, then Z).
 * @param x Cell coordinate along the X axis.
 * @param y Cell coordinate along the Y axis.
 * @param z Cell coordinate along the Z axis (depth slice).
 * @param dims Grid dimensions from `computeClusterCounts()`.
 */
export function clusterIndex(x: number, y: number, z: number, dims: ClusterGridDims): number {
  return x + dims.x * (y + dims.y * z);
}
