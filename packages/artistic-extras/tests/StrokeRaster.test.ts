import { describe, it, expect } from "vitest";
import {
  buildStrokeSplats,
  hexWithAlpha,
  interpolateStrokeSteps,
  pressureToBrush,
} from "../src/math/StrokeRaster.js";

describe("StrokeRaster (pure math)", () => {
  it("maps pressure to a brush state non-linearly and monotonically across all fields", () => {
    expect(pressureToBrush(0, 4, 20)).toEqual({ radius: 4, relief: 0, lift: 0 });
    const full = pressureToBrush(1, 4, 20);
    expect(full.radius).toBeCloseTo(20, 5);
    expect(full.relief).toBe(1);
    expect(full.lift).toBe(1);

    const mid = pressureToBrush(0.5, 4, 20);
    expect(mid.radius).toBeGreaterThan(4);
    expect(mid.radius).toBeLessThan(20);
    expect(mid.relief).toBeGreaterThan(0);
    expect(mid.relief).toBeLessThan(0.5); // quadratic ramp stays below linear midpoint
    expect(mid.lift).toBeCloseTo(0.5, 6);

    let prevR = -1;
    let prevRelief = -1;
    let prevLift = -1;
    for (let i = 0; i <= 10; i++) {
      const b = pressureToBrush(i / 10, 4, 20);
      expect(b.radius).toBeGreaterThanOrEqual(prevR);
      expect(b.relief).toBeGreaterThanOrEqual(prevRelief);
      expect(b.lift).toBeGreaterThanOrEqual(prevLift);
      prevR = b.radius;
      prevRelief = b.relief;
      prevLift = b.lift;
    }
  });

  it("clamps out-of-range and non-finite pressure", () => {
    expect(pressureToBrush(-2, 4, 20)).toEqual({ radius: 4, relief: 0, lift: 0 });
    expect(pressureToBrush(5, 4, 20)).toEqual({ radius: 20, relief: 1, lift: 1 });
    expect(pressureToBrush(Number.NaN, 4, 20)).toEqual({ radius: 4, relief: 0, lift: 0 });
  });

  it("returns only the destination for sub-step, invalid-step, or non-finite segments", () => {
    expect(interpolateStrokeSteps({ x: 1, y: 1 }, { x: 2, y: 1 }, 32)).toEqual([{ x: 2, y: 1 }]);
    expect(interpolateStrokeSteps({ x: 0, y: 0 }, { x: 100, y: 50 }, 0)).toEqual([
      { x: 100, y: 50 },
    ]);
    expect(interpolateStrokeSteps({ x: 0, y: 0 }, { x: 100, y: 50 }, -5)).toEqual([
      { x: 100, y: 50 },
    ]);
    expect(interpolateStrokeSteps({ x: 0, y: 0 }, { x: 100, y: 50 }, Number.NaN)).toEqual([
      { x: 100, y: 50 },
    ]);
    expect(interpolateStrokeSteps({ x: Number.NaN, y: 0 }, { x: 10, y: 20 }, 5)).toEqual([
      { x: 10, y: 20 },
    ]);
  });

  it("distance-stamps long segments strictly past `from`, enforces the 256-step cap, and ends on `to`", () => {
    const steps = interpolateStrokeSteps({ x: 0, y: 0 }, { x: 1000, y: 0 }, 50);
    expect(steps.length).toBe(20);
    expect(steps[0]!.x).toBeGreaterThan(0);
    expect(steps[0]!.x).toBeLessThanOrEqual(50 + 1e-6);
    expect(steps[steps.length - 1]!.x).toBeCloseTo(1000, 5);
    expect(steps[steps.length - 1]!.y).toBeCloseTo(0, 5);
    for (const s of steps) {
      expect(Math.abs(s.y)).toBeLessThan(1e-9);
    }
    for (let i = 1; i < steps.length; i++) {
      const d = steps[i]!.x - steps[i - 1]!.x;
      expect(d).toBeGreaterThan(1e-9);
      expect(d).toBeLessThanOrEqual(50 + 1e-6);
    }

    const capped = interpolateStrokeSteps({ x: 0, y: 0 }, { x: 50000, y: 0 }, 10);
    expect(capped).toHaveLength(256);
    expect(capped[255]!.x).toBeCloseTo(50000, 5);
    expect(capped[255]!.y).toBeCloseTo(0, 5);
  });

  it("encodes stroke direction into plane-UV space and keeps zero-length strokes neutral", () => {
    const right = buildStrokeSplats({
      from: { x: 10, y: 10 },
      to: { x: 100, y: 10 },
      pressure: 0.8,
      baseRadius: 5,
      maxRadius: 18,
      maxStepPx: 20,
      colorHex: "#ff0000",
      canvasWidth: 200,
      canvasHeight: 100,
    });
    expect(right[0]!.dirU01).toBeGreaterThan(0.5);
    expect(right[0]!.dirV01).toBeCloseTo(0.5, 4);

    const down = buildStrokeSplats({
      from: { x: 10, y: 10 },
      to: { x: 10, y: 100 },
      pressure: 0.8,
      baseRadius: 5,
      maxRadius: 18,
      maxStepPx: 20,
      colorHex: "#ff0000",
      canvasWidth: 200,
      canvasHeight: 100,
    });
    expect(down[0]!.dirV01).toBeLessThan(0.5);
    expect(down[0]!.dirU01).toBeCloseTo(0.5, 4);

    const stationary = buildStrokeSplats({
      from: { x: 40, y: 30 },
      to: { x: 40, y: 30 },
      pressure: 0.6,
      baseRadius: 5,
      maxRadius: 18,
      maxStepPx: 20,
      colorHex: "#ff0000",
      canvasWidth: 200,
      canvasHeight: 100,
    });
    expect(stationary).toHaveLength(1);
    expect(stationary[0]!.dirU01).toBe(0.5);
    expect(stationary[0]!.dirV01).toBe(0.5);
  });

  it("normalizes the direction in pixel space (no double canvas-aspect scaling)", () => {
    const diag = buildStrokeSplats({
      from: { x: 10, y: 100 },
      to: { x: 110, y: 0 },
      pressure: 0.8,
      baseRadius: 5,
      maxRadius: 18,
      maxStepPx: 500,
      colorHex: "#ff0000",
      canvasWidth: 200,
      canvasHeight: 100,
    });
    const du = diag[0]!.dirU01 * 2 - 1;
    const dv = diag[0]!.dirV01 * 2 - 1;
    expect(du).toBeCloseTo(Math.SQRT1_2, 3);
    expect(dv).toBeCloseTo(Math.SQRT1_2, 3);
  });

  it("caps coverage and keeps encoded channels in range", () => {
    const splats = buildStrokeSplats({
      from: { x: 0, y: 0 },
      to: { x: 40, y: 0 },
      pressure: 0.95,
      baseRadius: 6,
      maxRadius: 20,
      maxStepPx: 15,
      colorHex: "#00ff00",
      canvasWidth: 200,
      canvasHeight: 100,
    });
    for (const s of splats) {
      expect(s.coverage).toBeLessThanOrEqual(0.9);
      expect(s.coverage).toBeGreaterThan(0);
      expect(s.dirU01).toBeGreaterThanOrEqual(0);
      expect(s.dirU01).toBeLessThanOrEqual(1);
      expect(s.dirV01).toBeGreaterThanOrEqual(0);
      expect(s.dirV01).toBeLessThanOrEqual(1);
    }
  });

  it("formats hex colors with clamped alpha and guards invalid inputs", () => {
    expect(hexWithAlpha("#ff0000", 1)).toBe("#ff0000ff");
    expect(hexWithAlpha("#ff0000", 0.5)).toBe("#ff000080");
    expect(hexWithAlpha("#FF00AA", 1)).toBe("#FF00AAff");
    expect(hexWithAlpha("112233", 0)).toBe("#11223300");
    expect(hexWithAlpha("  #112233  ", 1)).toBe("#112233ff");
    expect(hexWithAlpha("#ff0000", -0.5)).toBe("#ff000000");
    expect(hexWithAlpha("#ff0000", 2.0)).toBe("#ff0000ff");
    expect(hexWithAlpha("#ff0000", Number.NaN)).toBe("#ff000000");
    expect(hexWithAlpha("garbage", 0.5)).toBe("rgba(255, 255, 255, 0.5)");
    expect(hexWithAlpha("garbage", Number.NaN)).toBe("rgba(255, 255, 255, 0)");
  });
});
