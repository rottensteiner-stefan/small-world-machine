/**
 * SmokeSpriteMaterial soft-particle verification (SMOKE-SOFT-DEPTH-MONOTONICITY).
 *
 * @invariant SMOKE-SOFT-DEPTH-MONOTONICITY: alpha_soft = alpha*clamp((z_scene-z_particle)/d_fade,0,1)
 *   in [0,1], monotone non-decreasing in (z_scene - z_particle); fully occluded => discard;
 *   WEB_GL1 degrades cleanly without sampling u_opaqueDepthMap.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SmokeSpriteMaterial } from "../src/fire/SmokeSpriteMaterial.js";

const GLSL300 = readFileSync(new URL("../src/fire/Smoke.frag.glsl", import.meta.url), "utf8");
const GLSL100 = readFileSync(new URL("../src/fire/Smoke.frag.glsl100", import.meta.url), "utf8");
const WGSL = readFileSync(new URL("../src/fire/Smoke.frag.wgsl", import.meta.url), "utf8");

function stripComments(src: string): string {
  return src.replace(/\/\/.*$/gm, "");
}

function linearizeDepth(raw: number, near: number, far: number): number {
  const bg = raw <= 0 ? 1 : raw;
  return (2 * near * far) / (far + near - (bg * 2 - 1) * (far - near));
}

function softFactor(
  rawBg: number,
  rawFrag: number,
  near: number,
  far: number,
  fadeDist: number,
): number {
  const linBg = linearizeDepth(rawBg, near, far);
  const linFrag = linearizeDepth(rawFrag, near, far);
  return Math.min(1, Math.max(0, (linBg - linFrag) / Math.max(fadeDist, 1e-4)));
}

describe("SmokeSpriteMaterial soft particles (SMOKE-SOFT-DEPTH-MONOTONICITY)", () => {
  it("gates softEnabled01 from softFadeDistance and clamps negatives to 0", () => {
    const disabled = new SmokeSpriteMaterial({ softFadeDistance: -2 }).getRenderManifest()
      .properties["u_matParam0"] as number[];
    expect(disabled[2]).toBe(0);
    expect(disabled[3]).toBe(0);

    const enabled = new SmokeSpriteMaterial({ softFadeDistance: 0.75 }).getRenderManifest()
      .properties["u_matParam0"] as number[];
    expect(enabled[2]).toBe(0.75);
    expect(enabled[3]).toBe(1);
  });

  it("samples u_opaqueDepthMap in GLSL300/WGSL and omits depth reads in GLSL100", () => {
    for (const [dialect, raw] of [
      ["glsl300", GLSL300],
      ["wgsl", WGSL],
    ] as const) {
      const src = stripComments(raw);
      expect(src, dialect).toContain("u_opaqueDepthMap");
      expect(src, dialect).toMatch(/matParam0\.w > 0\.5/);
      expect(src, dialect).toMatch(/if \(rawBg <= 0\.0\) \{?\s*rawBg = 1\.0;/);
      expect(src, dialect).toMatch(/if \(soft <= 0\.001\) \{?\s*discard;/);
    }

    expect(stripComments(GLSL100)).not.toContain("u_opaqueDepthMap");
  });

  it("matches WebGPU ZO [0,1] eye depth linearization and stays bounded and monotone", () => {
    const near = 0.1;
    const far = 100;
    for (const eyeZ of [0.15, 0.5, 1, 5, 25, 100]) {
      const zoDepth = (far * (eyeZ - near)) / (eyeZ * (far - near));
      expect(linearizeDepth(zoDepth, near, far)).toBeCloseTo(eyeZ, 5);
    }
    // Depth buffer clear value 0.0 is treated as far plane (sky / no opaque occluder).
    expect(linearizeDepth(0, near, far)).toBeCloseTo(far, 5);

    // Fully occluded or coplanar -> 0 (discarded); cleared depth (0) -> far (1, not occluded).
    expect(softFactor(0.5, 0.9, near, far, 1.0)).toBe(0);
    expect(softFactor(0.8, 0.8, near, far, 1.0)).toBe(0);
    expect(softFactor(0.0, 0.5, near, far, 1.0)).toBe(1);

    // Monotone non-increasing as particle depth approaches / passes scene depth.
    let prev = 1;
    for (let fragZ = 0.5; fragZ <= 0.99; fragZ += 0.02) {
      const f = softFactor(0.95, fragZ, near, far, 2.0);
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThanOrEqual(1);
      expect(f).toBeLessThanOrEqual(prev + 1e-12);
      prev = f;
    }
    expect(prev).toBe(0);
  });
});
