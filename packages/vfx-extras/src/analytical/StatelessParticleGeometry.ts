import { BoundingSphere, Vector3D, type GeometryDataInterface } from "@small-world-machine/engine";

/** WebGL1 `Uint16` index cap: `16383 * 4 = 65532 <= 65535`. */
export const STATELESS_MAX_PARTICLES_U16 = 16383;

export interface StatelessParticleSpec {
  origin: readonly [number, number, number];
  velocity: readonly [number, number, number];
  emissionOffset: number;
  lifetime: number;
  size: number;
  seed: number;
}

export interface StatelessEvalParams {
  period: number;
  gravityY: number;
  drag: number;
  wind: readonly [number, number, number];
  sizeGrowth: number;
}

export interface StatelessParticleState {
  alive: boolean;
  age: number;
  stretch: number;
  fade: number;
  size: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface PerimeterBurstOptions {
  count: number;
  center?: readonly [number, number, number];
  innerRadius: number;
  outerRadius: number;
  waterY: number;
  period?: number;
  windDir?: readonly [number, number];
  windwardBias?: number;
  upSpeedRange?: readonly [number, number];
  radialSpeedRange?: readonly [number, number];
  lifeRange?: readonly [number, number];
  sizeRange?: readonly [number, number];
  seed?: number;
  minorFraction?: number;
  /** @domain Optional number of clustered impact hotspots around the perimeter (0 = uniform scatter). */
  plumeCount?: number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Closed-form CPU mirror of `StatelessParticle.vert.*`: evaluates a periodic ballistic particle
 * at any `time` with zero warmup and zero simulation history.
 */
export function evaluateStatelessParticle(
  spec: StatelessParticleSpec,
  time: number,
  params: StatelessEvalParams,
): StatelessParticleState {
  const period = Number.isFinite(params.period) && params.period > 0.001 ? params.period : 0.001;
  const rawAge = time - spec.emissionOffset;
  const age = rawAge - period * Math.floor(rawAge / period);
  const life = Math.max(spec.lifetime, 0.001);
  const stretch = age / life;
  const alive = age > 0 && age < life;
  const clampedDrag = Math.min(0.85, Math.max(0, params.drag));
  const dampedT = age * (1 - clampedDrag * stretch);
  const velFactor = 1 - 2 * clampedDrag * stretch;
  const fade = smoothstep(0, 0.14, stretch) * (1 - smoothstep(0.46, 1.0, stretch));
  const size = alive ? spec.size * (1 + params.sizeGrowth * stretch) * (0.55 + 0.45 * fade) : 0;

  return {
    alive,
    age,
    stretch,
    fade,
    size,
    x: spec.origin[0] + spec.velocity[0] * dampedT + params.wind[0] * age,
    y:
      spec.origin[1] +
      spec.velocity[1] * dampedT +
      params.wind[1] * age +
      0.5 * params.gravityY * age * age,
    z: spec.origin[2] + spec.velocity[2] * dampedT + params.wind[2] * age,
    vx: spec.velocity[0] * velFactor + params.wind[0],
    vy: spec.velocity[1] * velFactor + params.wind[1] + params.gravityY * age,
    vz: spec.velocity[2] * velFactor + params.wind[2],
  };
}

/**
 * Generates deterministic surf-spray burst specs around a perimeter ring, phase-locked to the
 * 0.21 Hz / 14 s dual-wave shoreline surge in `FortressMaterials.ts`.
 */
export function buildPerimeterBurstSpecs(options: PerimeterBurstOptions): StatelessParticleSpec[] {
  const count = Number.isFinite(options.count)
    ? Math.max(0, Math.min(Math.floor(options.count), STATELESS_MAX_PARTICLES_U16))
    : 0;
  const center = options.center ?? [0, 0, 0];
  const innerRadius = Math.max(0, options.innerRadius);
  const outerRadius = Math.max(innerRadius, options.outerRadius);
  const rawPeriod = options.period ?? 14.0;
  const period = Number.isFinite(rawPeriod) ? Math.max(rawPeriod, 0.001) : 14.0;
  const wind = options.windDir ?? [0.84, 0.54];
  const windwardBias = Math.min(1, Math.max(0, options.windwardBias ?? 0.55));
  const upRange = options.upSpeedRange ?? [8.0, 18.0];
  const radRange = options.radialSpeedRange ?? [4.0, 12.0];
  const lifeRange = options.lifeRange ?? [1.0, 2.4];
  const sizeRange = options.sizeRange ?? [1.0, 3.0];
  const minorFraction = Math.min(1, Math.max(0, options.minorFraction ?? 0.35));
  const rawPlumeCount = options.plumeCount ?? 0;
  const plumeCount = Number.isFinite(rawPlumeCount) ? Math.max(0, Math.floor(rawPlumeCount)) : 0;
  const rand = mulberry32(options.seed ?? 1337);
  const windwardAngle = Math.atan2(-wind[1], -wind[0]);

  const plumes: Array<{ angle: number; radius: number; baseOffset: number; isMinor: boolean }> = [];
  for (let p = 0; p < plumeCount; p++) {
    let angle = rand() * Math.PI * 2;
    if (rand() < windwardBias) {
      angle = windwardAngle + (rand() - 0.5) * 2.2;
    }
    const radius = innerRadius + (outerRadius - innerRadius) * rand();
    const px = center[0] + Math.cos(angle) * radius;
    const pz = center[2] + Math.sin(angle) * radius;
    const spatialWave =
      Math.sin(px * 0.18 + pz * 0.14) * 0.35 + Math.cos(px * 0.31 - pz * 0.27) * 0.2;
    const isMinor = rand() < minorFraction;
    const beatStart = isMinor ? (rand() < 0.5 ? 0.36 : 0.69) : 0.03;
    const baseOffset = spatialWave * 0.45 * period + beatStart * period;
    plumes.push({ angle, radius, baseOffset, isMinor });
  }

  const specs: StatelessParticleSpec[] = new Array(count);
  for (let i = 0; i < count; i++) {
    let angle: number;
    let radius: number;
    let rawOffset: number;
    let isMinor: boolean;
    let tangential: number;

    if (plumeCount > 0) {
      const plume = plumes[i % plumeCount]!;
      angle = plume.angle + (rand() - 0.5) * 0.11;
      radius = Math.min(outerRadius, Math.max(innerRadius, plume.radius + (rand() - 0.5) * 8.0));
      isMinor = plume.isMinor;
      rawOffset = plume.baseOffset + rand() * 0.14 * period;
      tangential = (rand() - 0.5) * 6.5;
    } else {
      angle = rand() * Math.PI * 2;
      if (rand() < windwardBias) {
        angle = windwardAngle + (rand() - 0.5) * 2.2;
      }
      radius = innerRadius + (outerRadius - innerRadius) * rand();
      const px = center[0] + Math.cos(angle) * radius;
      const pz = center[2] + Math.sin(angle) * radius;
      const spatialWave =
        Math.sin(px * 0.18 + pz * 0.14) * 0.35 + Math.cos(px * 0.31 - pz * 0.27) * 0.2;
      isMinor = rand() < minorFraction;
      const beatOffset = isMinor
        ? rand() < 0.5
          ? 0.36 + rand() * 0.16
          : 0.69 + rand() * 0.17
        : 0.03 + rand() * 0.18;
      rawOffset = spatialWave * 0.45 * period + beatOffset * period;
      tangential = (rand() - 0.5) * 4.5;
    }

    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const ox = center[0] + cosA * radius;
    const oy = options.waterY + rand() * 1.6;
    const oz = center[2] + sinA * radius;
    const emissionOffset = rawOffset - period * Math.floor(rawOffset / period);

    const speedScale = isMinor ? 0.65 : 1.0;
    const radialSpeed = (radRange[0] + (radRange[1] - radRange[0]) * rand()) * speedScale;
    const upFrac = rand();
    const upSpeed = (upRange[0] + (upRange[1] - upRange[0]) * upFrac) * speedScale;
    const vx = cosA * radialSpeed - sinA * tangential;
    const vy = upSpeed;
    const vz = sinA * radialSpeed + cosA * tangential;

    const lifeT = Math.min(1, Math.max(0, 0.35 * upFrac + 0.65 * rand()));
    const lifetime = lifeRange[0] + (lifeRange[1] - lifeRange[0]) * lifeT;
    const sizeT = rand() * rand();
    const size = sizeRange[0] + (sizeRange[1] - sizeRange[0]) * sizeT;
    specs[i] = {
      origin: [ox, oy, oz],
      velocity: [vx, vy, vz],
      emissionOffset,
      lifetime,
      size,
      seed: rand(),
    };
  }

  return specs;
}

/**
 * Packs static per-particle specs into a single WebGL1-safe `Uint16` quad mesh:
 * - `vertices`: origin `(ox, oy, oz)`
 * - `normals`: launch velocity `(vx, vy, vz)`
 * - `uvs`: quad corner `(0..1, 0..1)`
 * - `tangents`: `(emissionOffset, lifetime, size, seed)`
 */
export function buildStatelessParticleGeometry(
  specs: readonly StatelessParticleSpec[],
): GeometryDataInterface {
  const count = Math.min(specs.length, STATELESS_MAX_PARTICLES_U16);
  const vertCount = count * 4;
  const vertices = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const tangents = new Float32Array(vertCount * 4);
  const indices = new Uint16Array(count * 6);
  const wireframeIndices = new Uint16Array(count * 8);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let maxReach = 0;

  for (let i = 0; i < count; i++) {
    const spec = specs[i]!;
    const ox = spec.origin[0];
    const oy = spec.origin[1];
    const oz = spec.origin[2];
    const vx = spec.velocity[0];
    const vy = spec.velocity[1];
    const vz = spec.velocity[2];

    if (ox < minX) minX = ox;
    if (oy < minY) minY = oy;
    if (oz < minZ) minZ = oz;
    if (ox > maxX) maxX = ox;
    if (oy > maxY) maxY = oy;
    if (oz > maxZ) maxZ = oz;

    const reach = Math.hypot(vx, vy, vz) * Math.max(spec.lifetime, 0) + spec.size * 4;
    if (reach > maxReach) maxReach = reach;

    const baseV = i * 4;
    for (let c = 0; c < 4; c++) {
      const v3 = (baseV + c) * 3;
      vertices[v3] = ox;
      vertices[v3 + 1] = oy;
      vertices[v3 + 2] = oz;

      normals[v3] = vx;
      normals[v3 + 1] = vy;
      normals[v3 + 2] = vz;

      const v4 = (baseV + c) * 4;
      tangents[v4] = spec.emissionOffset;
      tangents[v4 + 1] = spec.lifetime;
      tangents[v4 + 2] = spec.size;
      tangents[v4 + 3] = spec.seed;
    }

    const uvBase = baseV * 2;
    uvs[uvBase] = 0;
    uvs[uvBase + 1] = 0;
    uvs[uvBase + 2] = 1;
    uvs[uvBase + 3] = 0;
    uvs[uvBase + 4] = 1;
    uvs[uvBase + 5] = 1;
    uvs[uvBase + 6] = 0;
    uvs[uvBase + 7] = 1;

    const iBase = i * 6;
    indices[iBase] = baseV;
    indices[iBase + 1] = baseV + 1;
    indices[iBase + 2] = baseV + 2;
    indices[iBase + 3] = baseV;
    indices[iBase + 4] = baseV + 2;
    indices[iBase + 5] = baseV + 3;

    const wBase = i * 8;
    wireframeIndices[wBase] = baseV;
    wireframeIndices[wBase + 1] = baseV + 1;
    wireframeIndices[wBase + 2] = baseV + 1;
    wireframeIndices[wBase + 3] = baseV + 2;
    wireframeIndices[wBase + 4] = baseV + 2;
    wireframeIndices[wBase + 5] = baseV + 3;
    wireframeIndices[wBase + 6] = baseV + 3;
    wireframeIndices[wBase + 7] = baseV;
  }

  const cx = count > 0 ? (minX + maxX) * 0.5 : 0;
  const cy = count > 0 ? (minY + maxY) * 0.5 : 0;
  const cz = count > 0 ? (minZ + maxZ) * 0.5 : 0;
  const radius = count > 0 ? Math.hypot(maxX - cx, maxY - cy, maxZ - cz) + maxReach : 0;

  return {
    vertices,
    normals,
    uvs,
    tangents,
    indices,
    wireframeIndices,
    getBoundingVolume: (): BoundingSphere => new BoundingSphere(new Vector3D(cx, cy, cz), radius),
  };
}
