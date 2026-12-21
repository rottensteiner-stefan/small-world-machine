export const HALO_DEFAULT_GRID_DIVISOR = 8;
export const HALO_DEFAULT_INTENSITY = 1.0;
export const HALO_DEFAULT_NEAR_SIGMA = 0.76;
export const HALO_DEFAULT_FAR_SIGMA = 2.7;
export const HALO_DEFAULT_NEAR_WEIGHT = 0.42;
export const HALO_DEFAULT_FAR_WEIGHT = 1.07;
export const HALO_DEFAULT_FAR_POWER = 2.0;
export const HALO_DEFAULT_ANISOTROPY = 1.0;
export const HALO_DEFAULT_TINT: readonly [number, number, number] = [1.0, 1.0, 1.0];

export interface DualSigmaHaloGrid {
  width: number;
  height: number;
  actualAspect: number;
}

export interface DualSigmaHaloSigmas {
  nearX: number;
  nearY: number;
  farX: number;
  farY: number;
}

export interface DualSigmaHaloPreset {
  readonly gridDivisor: number;
  readonly intensity: number;
  readonly nearSigma: number;
  readonly farSigma: number;
  readonly nearWeight: number;
  readonly farWeight: number;
  readonly farPower: number;
  readonly anisotropy: number;
  readonly tint: readonly [number, number, number];
}

export const DualSigmaHaloPresets = {
  WAVES: {
    gridDivisor: 8,
    intensity: 1.0,
    nearSigma: 0.76,
    farSigma: 2.7,
    nearWeight: 0.42,
    farWeight: 1.07,
    farPower: 2.0,
    anisotropy: 1.0,
    tint: [1.0, 1.0, 1.0],
  } satisfies DualSigmaHaloPreset,
  FILM_HALATION: {
    gridDivisor: 8,
    intensity: 1.05,
    nearSigma: 0.9,
    farSigma: 3.4,
    nearWeight: 0.35,
    farWeight: 1.25,
    farPower: 2.6,
    anisotropy: 1.0,
    tint: [1.0, 0.44, 0.24],
  } satisfies DualSigmaHaloPreset,
  ANAMORPHIC_CRT: {
    gridDivisor: 8,
    intensity: 1.0,
    nearSigma: 0.75,
    farSigma: 2.6,
    nearWeight: 0.45,
    farWeight: 1.15,
    farPower: 2.2,
    anisotropy: 2.4,
    tint: [0.78, 0.94, 1.0],
  } satisfies DualSigmaHaloPreset,
} as const;

export function computeHaloGrid(
  width: number,
  height: number,
  gridDivisor: number,
): DualSigmaHaloGrid {
  const safeW = Number.isFinite(width) ? Math.max(1, Math.round(width)) : 1;
  const safeH = Number.isFinite(height) ? Math.max(1, Math.round(height)) : 1;
  const div = Number.isFinite(gridDivisor) ? Math.max(1, gridDivisor) : HALO_DEFAULT_GRID_DIVISOR;
  const gw = Math.max(1, Math.round(safeW / div));
  const gh = Math.max(1, Math.round(safeH / div));
  const actualAspect = safeH / gh / (safeW / gw);
  return {
    width: gw,
    height: gh,
    actualAspect,
  };
}

export function computeDualSigmaAxes(
  nearSigma: number,
  farSigma: number,
  actualAspect: number,
  anisotropy: number,
): DualSigmaHaloSigmas {
  const aspect = Number.isFinite(actualAspect) ? Math.max(0.25, actualAspect) : 1.0;
  const aniso = Number.isFinite(anisotropy) ? Math.max(0.1, anisotropy) : HALO_DEFAULT_ANISOTROPY;
  const ny = Number.isFinite(nearSigma) ? Math.max(0.001, nearSigma) : HALO_DEFAULT_NEAR_SIGMA;
  const fy = Number.isFinite(farSigma) ? Math.max(0.001, farSigma) : HALO_DEFAULT_FAR_SIGMA;
  return {
    nearX: Math.max(0.001, ny * aspect * aniso),
    nearY: ny,
    farX: Math.max(0.001, fy * aspect * aniso),
    farY: fy,
  };
}

export function applyHighlightPower(value: number, power: number): number {
  const safeVal = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  const safePow = Number.isFinite(power) ? Math.max(0.25, power) : 1;
  if (safeVal <= 1e-5) {
    return 0;
  }
  return Math.pow(safeVal, safePow);
}

export function combineDualSigmaHalo(
  near: number,
  far: number,
  intensity: number,
  nearWeight: number,
  farWeight: number,
  tintChannel: number = 1.0,
): number {
  const safeNear = Number.isFinite(near) ? near : 0;
  const safeFar = Number.isFinite(far) ? far : 0;
  const safeIntensity = Number.isFinite(intensity) ? Math.max(0, intensity) : 0;
  const safeNearWeight = Number.isFinite(nearWeight) ? nearWeight : 0;
  const safeFarWeight = Number.isFinite(farWeight) ? farWeight : 0;
  const safeTint = Number.isFinite(tintChannel) ? Math.max(0, tintChannel) : 0;
  const raw = safeIntensity * safeTint * (safeNearWeight * safeNear + safeFarWeight * safeFar);
  return Math.min(1, Math.max(0, raw));
}
