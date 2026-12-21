// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RainStreaks,
  Matrix4,
  Vector3D,
  Object3D,
  type StandardMaterial,
} from "../../src/index.js";

/** jsdom has no working 2D canvas backing store (the `canvas` npm package is not installed),
 *  and `RainStreaks` builds its streak texture procedurally, so stub the canvas context. */
function stubCanvas2D(): void {
  const mockGetContext = vi.fn().mockReturnValue({
    createImageData: vi.fn((width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    })),
    putImageData: vi.fn(),
  });
  vi.stubGlobal("document", {
    createElement: vi.fn().mockImplementation((tag: string) => {
      if (tag === "canvas") {
        return { getContext: mockGetContext, width: 0, height: 0 };
      }
      return {};
    }),
  });
}

/** Decodes instance `i`'s position out of the mesh's raw instance matrix buffer. */
function readPosition(rain: RainStreaks, i: number): Vector3D {
  const matrix = new Matrix4();
  matrix.data.set(rain.mesh.instanceMatrices.subarray(i * 16, i * 16 + 16));
  const position = new Vector3D();
  const rotation = new Vector3D();
  const scale = new Vector3D();
  matrix.decompose(position, rotation, scale);
  return position;
}

describe("RainStreaks", () => {
  beforeEach(() => {
    stubCanvas2D();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never lets a drop leave the rain box vertically after many updates", () => {
    const rain = new RainStreaks({ count: 64, halfExtent: 5, height: 8 });
    const camera = new Vector3D(0, 0, 0);

    for (let frame = 0; frame < 300; frame++) {
      rain.update(0.016, frame * 0.016, camera);
    }

    for (let i = 0; i < rain.mesh.instanceCount; i++) {
      const y = readPosition(rain, i).y;
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(8);
    }
  });

  it("follows the camera horizontally so density stays uniform", () => {
    const rain = new RainStreaks({ count: 32, halfExtent: 6, height: 8 });
    const camera = new Vector3D(40, 3, -25);

    for (let frame = 0; frame < 5; frame++) {
      rain.update(0.016, frame * 0.016, camera);
    }

    for (let i = 0; i < rain.mesh.instanceCount; i++) {
      const position = readPosition(rain, i);
      expect(Math.abs(position.x - camera.x)).toBeLessThanOrEqual(6 + 1e-3);
      expect(Math.abs(position.z - camera.z)).toBeLessThanOrEqual(6 + 1e-3);
    }
  });

  it("centers the vertical rain box around elevated cameras when followCameraY is enabled", () => {
    const rain = new RainStreaks({ count: 32, halfExtent: 8, height: 20, followCameraY: true });
    const camera = new Vector3D(10, 54, -15);

    for (let frame = 0; frame < 10; frame++) {
      rain.update(0.016, frame * 0.016, camera);
    }

    for (let i = 0; i < rain.mesh.instanceCount; i++) {
      const position = readPosition(rain, i);
      expect(position.y).toBeGreaterThanOrEqual(camera.y - 10 - 1e-3);
      expect(position.y).toBeLessThanOrEqual(camera.y + 10 + 1e-3);
    }
  });

  it("lets drops fall downward when there is no wind", () => {
    const rain = new RainStreaks({ count: 8, halfExtent: 20, height: 100, windX: 0, windZ: 0 });
    const camera = new Vector3D(0, 0, 0);

    // Populate the instanced matrices with the initial random positions (no movement at dt = 0).
    rain.update(0, 0, camera);
    const before = new Array<number>(rain.mesh.instanceCount);
    for (let i = 0; i < rain.mesh.instanceCount; i++) before[i] = readPosition(rain, i).y;

    // One small step: every drop must gain fall (no wrap can occur in 100 m of height).
    rain.update(0.01, 0, camera);

    for (let i = 0; i < rain.mesh.instanceCount; i++) {
      expect(readPosition(rain, i).y).toBeLessThan(before[i]!);
    }
  });

  it("drifts drops away from the box edge in the wind's direction", () => {
    const rain = new RainStreaks({ count: 8, halfExtent: 10, height: 100, windX: 5, windZ: 0 });
    const camera = new Vector3D(0, 0, 0);

    // Populate the instanced matrices with the initial random positions (no movement at dt = 0).
    rain.update(0, 0, camera);
    const before = new Array<number>(rain.mesh.instanceCount);
    for (let i = 0; i < rain.mesh.instanceCount; i++) before[i] = readPosition(rain, i).x;

    // One gust-amplified (+x, capped at ~1.5x base) step.
    rain.update(0.01, 0, camera);
    const range = 10 - 5 * 1.5 * 0.01; // drops that cannot wrap within one step

    let checked = 0;
    for (let i = 0; i < rain.mesh.instanceCount; i++) {
      const bx = before[i]!;
      if (Math.abs(bx) < range) {
        checked++;
        expect(readPosition(rain, i).x).toBeGreaterThan(bx);
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("orients every streak along the gusting wind", () => {
    const rain = new RainStreaks({ count: 8, windX: 5, windZ: 0 });
    rain.update(0.016, 0, new Vector3D(0, 0, 0));

    const matrices = rain.mesh.instanceMatrices;
    for (let i = 0; i < rain.mesh.instanceCount; i++) {
      // Column Y of the streak matrix = -axis * streakLength; a +x wind makes the axis point
      // +x (ux > 0), so this column's X is negative for every drop -- no wrap/precision noise here.
      expect(matrices[i * 16 + 4]!).toBeLessThan(0);
    }
  });

  it("flags instanceMatrixNeedsUpdate after every update()", () => {
    const rain = new RainStreaks({ count: 5 });
    rain.mesh.instanceMatrixNeedsUpdate = false;
    rain.update(0.016, 0, new Vector3D(0, 0, 0));
    expect(rain.mesh.instanceMatrixNeedsUpdate).toBe(true);
  });

  it("fails fast on invalid options", () => {
    expect(() => new RainStreaks({ count: 0 })).toThrow(RangeError);
    expect(() => new RainStreaks({ dropSizeRange: [0.003, 0.001] })).toThrow(RangeError);
    expect(() => new RainStreaks({ halfExtent: 0 })).toThrow(RangeError);
    expect(() => new RainStreaks({ height: -1 })).toThrow(RangeError);
    expect(() => new RainStreaks({ exposure: NaN })).toThrow(RangeError);
  });

  it("keeps every matrix finite for zero-fall-speed drizzle without wind", () => {
    const rain = new RainStreaks({
      count: 16,
      windX: 0,
      windZ: 0,
      dropSizeRange: [0.0001, 0.0002],
    });
    rain.update(0.016, 0, new Vector3D(0, 1, 0));
    for (const value of rain.mesh.instanceMatrices.subarray(0, 16 * 16)) {
      expect(Number.isFinite(value)).toBe(true);
    }
  });

  it("accepts a degenerate dropSizeRange (min == max) without NaN instance colors", () => {
    const rain = new RainStreaks({ count: 4, dropSizeRange: [0.001, 0.001] });
    rain.update(0.016, 0, new Vector3D());
    for (const value of rain.mesh.instanceMatrices.subarray(0, 4 * 16)) {
      expect(Number.isFinite(value)).toBe(true);
    }
    // NaN brightness would be stored as 0 (invisible streaks); a valid one is a positive gain.
    for (let i = 0; i < 4; i++) expect(rain.mesh.instanceData![i * 4]!).toBeGreaterThan(0);
  });

  it("is deterministic per seed, differs between seeds and survives negative seeds", () => {
    const camera = new Vector3D();
    const snapshot = (seed: number): number[] => {
      const rain = new RainStreaks({ count: 8, seed });
      rain.update(0, 0, camera);
      return Array.from(rain.mesh.instanceMatrices.subarray(0, 8 * 16));
    };
    expect(snapshot(3)).toEqual(snapshot(3));
    expect(snapshot(3)).not.toEqual(snapshot(4));
    for (const v of snapshot(-1)) expect(Number.isFinite(v)).toBe(true);
  });

  it("dispose() detaches the mesh and releases the streak texture, twice-safe", () => {
    const rain = new RainStreaks({ count: 2 });
    const parent = new Object3D("root");
    parent.add(rain.mesh);
    const diffuseMap = (rain.mesh.material as StandardMaterial).diffuseMap!;
    expect(diffuseMap.isLoaded).toBe(true);
    rain.dispose();
    expect(rain.mesh.parent).toBeUndefined();
    expect(parent.children).not.toContain(rain.mesh);
    expect(diffuseMap.isLoaded).toBe(false);
    expect(diffuseMap.image).toBeUndefined();
    rain.dispose();
  });
});
