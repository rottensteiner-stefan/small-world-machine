import {
  Color,
  Vector3D,
  mulberry32,
  type OceanMaterial,
  type OceanWaveSample,
} from "@small-world-machine/engine";
import type { ParticleOptions } from "../Particle.js";
import type { ParticleSystem } from "../ParticleSystem.js";

export interface SurfSpraySpawnerOptions {
  /**
   * Minimum Jacobian crest metric (including optional `shoreBoost`) required to emit spray.
   * @domain [0, 1] — defaults to `0.72`.
   */
  crestThreshold?: number;
  /**
   * Horizontal disk radius around `focusPos` in meters for wave sampling.
   * @domain (0, Infinity) — defaults to `45`.
   */
  sampleRadius?: number;
  /**
   * Wave-field samples evaluated per simulated second (frame-rate independent).
   * @domain [0, Infinity) — defaults to `1440` (~24 samples/frame at 60 FPS).
   */
  samplesPerSecond?: number;
  /**
   * Hard cap on particle emissions per `update` call to protect the particle pool during storms.
   * @domain [1, Infinity) — defaults to `64`.
   */
  maxEmitsPerFrame?: number;
  /**
   * Water depth in meters below which waves receive a shallow-water `shoreBoost`.
   * @domain (0, Infinity) — defaults to `1.2`.
   */
  shoreBreakDepth?: number;
  /**
   * Maximum crest boost added as water depth approaches zero (requires `getTerrainHeight`).
   * @domain [0, 1] — defaults to `0.35`.
   */
  shoreBoost?: number;
  /**
   * Optional terrain height query in world meters for shallow-water surf detection.
   */
  getTerrainHeight?: (x: number, z: number) => number;
  /**
   * Velocity multiplier along `ocean.windDirection` so spray trails downwind instead of backing into the wave face.
   * @domain [0, Infinity) — defaults to `1.0`.
   */
  windBias?: number;
  /**
   * Base spray particle color (RGB). Alpha scales with break strength.
   * Defaults to cool sea-foam white `(0.95, 0.98, 1.0)`.
   */
  color?: Color;
  /**
   * Deterministic integer seed for sampling and burst jitter.
   * @domain Integer — defaults to `2026`.
   */
  seed?: number;
}

const MIN_WATER_DEPTH = 0.05;
const MAX_SAMPLE_DT = 0.1;
const MAX_SAMPLES_PER_TICK = 256;
const SPRAY_SURFACE_OFFSET_Y = 0.08;
const TWO_PI = Math.PI * 2;

/**
 * Zero-allocation CPU surf-spray spawner for {@link OceanMaterial}. Samples `ocean.sampleWaveAt`
 * around a focus point using a frame-rate-independent accumulator, shifts spawn positions by the
 * lateral Gerstner displacement (`displacementX`/`displacementZ`), and emits spray particles into
 * a {@link ParticleSystem}.
 *
 * Scope boundary: handles emission only. Attach `GravityAffector`, `DragAffector`,
 * `SizeOverLifeAffector`, and `ColorOverLifeAffector`/`ColorRampAffector` to the target
 * `ParticleSystem` for ballistic falloff, growth, and fade.
 *
 * Note: `OceanMaterial.sampleWaveAt` evaluates the analytical 5-wave Gerstner dispersion, not the
 * WebGPU compute JONSWAP FFT displacement field (`fftEnabled`).
 */
export class SurfSpraySpawner {
  /** @domain [0, 1] */
  public crestThreshold: number;
  /** @domain (0, Infinity) */
  public sampleRadius: number;
  /** @domain [0, Infinity) */
  public samplesPerSecond: number;
  /** @domain [1, Infinity) */
  public maxEmitsPerFrame: number;
  /** @domain (0, Infinity) */
  public shoreBreakDepth: number;
  /** @domain [0, 1] */
  public shoreBoost: number;
  /** Optional world-space terrain height query for shallow-water surf boost. */
  public getTerrainHeight: ((x: number, z: number) => number) | undefined;
  /** @domain [0, Infinity) */
  public windBias: number;
  /** Base RGB tint copied into emitted spray particles. */
  public color: Color;

  private readonly _rng: () => number;
  private _sampleAccumulator = 0;

  private readonly _sample: OceanWaveSample = {
    height: 0,
    displacementX: 0,
    displacementZ: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    crest: 0,
  };
  private readonly _pos = new Vector3D();
  private readonly _vel = new Vector3D();
  private readonly _color = new Color(0.95, 0.98, 1.0);
  private readonly _emitOpts: ParticleOptions = {};

  constructor(options: SurfSpraySpawnerOptions = {}) {
    this.crestThreshold = options.crestThreshold ?? 0.72;
    this.sampleRadius = options.sampleRadius ?? 45.0;
    this.samplesPerSecond = options.samplesPerSecond ?? 1440.0;
    this.maxEmitsPerFrame = options.maxEmitsPerFrame ?? 64;
    this.shoreBreakDepth = options.shoreBreakDepth ?? 1.2;
    this.shoreBoost = options.shoreBoost ?? 0.35;
    this.getTerrainHeight = options.getTerrainHeight;
    this.windBias = options.windBias ?? 1.0;
    this.color = options.color ? options.color.clone() : new Color(0.95, 0.98, 1.0);
    this._rng = mulberry32(options.seed ?? 2026);

    this._emitOpts.position = this._pos;
    this._emitOpts.velocity = this._vel;
    this._emitOpts.color = this._color;
  }

  /**
   * Advances the sampling accumulator by `deltaTime` seconds, evaluates `ocean.sampleWaveAt`
   * around `focusPos`, and emits spray particles for breaking crests or shallow surf zones.
   *
   * @returns Number of particles emitted during this call.
   */
  public update(
    deltaTime: number,
    focusPos: Vector3D,
    ocean: OceanMaterial,
    particles: ParticleSystem,
    waterBaseY: number = 0,
    cameraPos: Vector3D = focusPos,
  ): number {
    if (deltaTime <= 0 || this.samplesPerSecond <= 0 || this.maxEmitsPerFrame <= 0) {
      return 0;
    }

    const dt = deltaTime < MAX_SAMPLE_DT ? deltaTime : MAX_SAMPLE_DT;
    this._sampleAccumulator += dt * this.samplesPerSecond;
    const rawSamples = Math.floor(this._sampleAccumulator);
    if (rawSamples <= 0) {
      return 0;
    }
    this._sampleAccumulator -= rawSamples;
    const sampleCount = rawSamples < MAX_SAMPLES_PER_TICK ? rawSamples : MAX_SAMPLES_PER_TICK;

    const rawWx = ocean.windDirection.x;
    const rawWz = ocean.windDirection.y;
    const wLen = Math.hypot(rawWx, rawWz);
    const windX = wLen > 1e-4 ? rawWx / wLen : 0;
    const windZ = wLen > 1e-4 ? rawWz / wLen : 0;

    const rng = this._rng;
    const sample = this._sample;
    const pos = this._pos;
    const vel = this._vel;
    const color = this._color;
    const opts = this._emitOpts;
    color.r = this.color.r;
    color.g = this.color.g;
    color.b = this.color.b;

    const crestThreshold = this.crestThreshold;
    const sampleRadius = this.sampleRadius;
    const shoreBreakDepth = this.shoreBreakDepth;
    const shoreBoostMax = this.shoreBoost;
    const getTerrainHeight = this.getTerrainHeight;
    const windBias = this.windBias;
    const maxEmits = this.maxEmitsPerFrame;
    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    const denom = 1.0 - crestThreshold + 0.15;

    let emitted = 0;

    for (let i = 0; i < sampleCount && emitted < maxEmits; i++) {
      const angle = rng() * TWO_PI;
      const dist = Math.sqrt(rng()) * sampleRadius;
      const restX = focusPos.x + Math.cos(angle) * dist;
      const restZ = focusPos.z + Math.sin(angle) * dist;

      ocean.sampleWaveAt(restX, restZ, sample, camX, camZ);
      const surfaceX = restX + sample.displacementX;
      const surfaceY = waterBaseY + sample.height;
      const surfaceZ = restZ + sample.displacementZ;

      let shallowBoost = 0;
      if (getTerrainHeight) {
        const waterDepth = surfaceY - getTerrainHeight(surfaceX, surfaceZ);
        if (waterDepth <= MIN_WATER_DEPTH) {
          continue;
        }
        if (waterDepth < shoreBreakDepth) {
          shallowBoost = (1.0 - waterDepth / shoreBreakDepth) * shoreBoostMax;
        }
      }

      const breakIntensity = sample.crest + shallowBoost;
      if (breakIntensity < crestThreshold) {
        continue;
      }

      const rawStrength = (breakIntensity - crestThreshold) / denom;
      const strength = rawStrength < 1.0 ? rawStrength : 1.0;
      const burstCount = 1 + Math.floor(strength * 3);

      for (let b = 0; b < burstCount && emitted < maxEmits; b++) {
        const jitterX = (rng() - 0.5) * 0.8;
        const jitterZ = (rng() - 0.5) * 0.8;
        const speedUp = 1.6 + strength * 2.8 + rng() * 1.1;
        const spread = 1.2 + strength * 1.8;
        const windSpeed = windBias * (0.8 + strength * 1.6);

        pos.set(surfaceX + jitterX, surfaceY + SPRAY_SURFACE_OFFSET_Y, surfaceZ + jitterZ);
        vel.set(
          sample.normalX * spread + windX * windSpeed + (rng() - 0.5) * 1.4,
          speedUp,
          sample.normalZ * spread + windZ * windSpeed + (rng() - 0.5) * 1.4,
        );
        opts.size = 0.25 + strength * 0.45 + rng() * 0.2;
        opts.alpha = 0.55 + strength * 0.35;
        opts.maxLife = 0.45 + strength * 0.45;
        opts.life = 0;

        if (particles.emit(opts) < 0) {
          return emitted;
        }
        emitted++;
      }
    }

    return emitted;
  }
}
