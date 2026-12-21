/**
 * SmokeSpriteMaterial 6-way volume lighting verification (SMOKE-SIXWAY-CLOSED-FORM).
 *
 * @invariant SMOKE-SIXWAY-CLOSED-FORM: analytic 6-way volume light (self-shadow from the 3-octave
 *   FBM density-gradient derivative + HG forward-scatter rim) in closed form — 0 MB extra textures;
 *   composes with SMOKE-SOFT-DEPTH-MONOTONICITY in one custom frag.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Vector3D } from "@small-world-machine/engine";
import { SmokeSpriteMaterial } from "../src/fire/SmokeSpriteMaterial.js";

const shaderSources = {
  glsl300: readFileSync(new URL("../src/fire/Smoke.frag.glsl", import.meta.url), "utf8"),
  glsl100: readFileSync(new URL("../src/fire/Smoke.frag.glsl100", import.meta.url), "utf8"),
  wgsl: readFileSync(new URL("../src/fire/Smoke.frag.wgsl", import.meta.url), "utf8"),
};

function stripComments(src: string): string {
  return src.replace(/\/\/.*$/gm, "");
}

function evalSixwayFactor(params: {
  ambient: number;
  intensity: number;
  ndl: number;
  rho: number;
  selfShadow: number;
  mu: number;
  g: number;
  rimStrength: number;
}): number {
  const t = Math.min(1, Math.max(0, (params.rho - 0.25) / (0.9 - 0.25)));
  const smoothRho = t * t * (3 - 2 * t);
  const shadow = 1 - smoothRho * params.selfShadow;
  const hg =
    (1 - params.g * params.g) / Math.pow(1 + params.g * params.g - 2 * params.g * params.mu, 1.5);
  return Math.min(
    3,
    Math.max(
      0,
      params.ambient + params.intensity * (params.ndl * shadow + hg * params.rimStrength),
    ),
  );
}

describe("SmokeSpriteMaterial 6-way volume lighting (SMOKE-SIXWAY-CLOSED-FORM)", () => {
  it("declares zero extra VRAM lighting textures (only u_opaqueDepthMap for soft particles)", () => {
    const def = new SmokeSpriteMaterial({ lightIntensity: 1.5 }).getShaderDefinition();
    const textures = Object.keys(def.layout?.textures ?? {});
    expect(textures).toEqual(["u_opaqueDepthMap"]);
  });

  it("gates lightEnabled01 and clamps lighting parameters into valid domains", () => {
    const off = new SmokeSpriteMaterial({ lightIntensity: 0 });
    expect((off.getRenderManifest().properties["u_matParam3"] as number[])[2]).toBe(0);

    const on = new SmokeSpriteMaterial({
      lightDirection: new Vector3D(3, 4, 0),
      lightIntensity: 2,
      ambientLight: -0.5,
      selfShadowStrength: 2.5,
      forwardScatter: 1.0,
      lightScale: 0,
      lightSlope: -2,
    });
    const props = on.getRenderManifest().properties;
    const p1 = props["u_matParam1"] as number[];
    const p2 = props["u_matParam2"] as number[];
    const p3 = props["u_matParam3"] as number[];

    expect(Math.hypot(p1[0]!, p1[1]!, p1[2]!)).toBeCloseTo(1, 6);
    expect(p1[3]).toBe(2);
    expect(p2[0]).toBe(0);
    expect(p2[1]).toBe(1);
    expect(p2[3]).toBe(0.99);
    expect(p3[0]).toBe(0.1);
    expect(p3[1]).toBe(0);
    expect(p3[2]).toBe(1);
  });

  it("ships identical closed-form FBM gradient, self-shadow, and HG rim across all 3 dialects", () => {
    for (const [dialect, raw] of Object.entries(shaderSources)) {
      const src = stripComments(raw);
      expect(src, dialect).toContain("smokeFbmGrad");
      expect(src, dialect).toMatch(/matParam3\.z > 0\.5/);
      expect(src, dialect).toContain("1.0 + g * g - 2.0 * g * mu");
      expect(src, dialect).toMatch(/clamp\([\s\S]*?0\.0,\s*3\.0/);
      expect(src, dialect).not.toMatch(/\bnormalize\((?:u_matParam1|obj\.matParam1)\.xyz\)/);
    }
  });

  it("keeps closed-form HG factor finite across g in [-0.99, 0.99] and monotonically darkens under self-shadow", () => {
    for (const g of [-0.99, -0.5, 0, 0.6, 0.99]) {
      for (const mu of [-1, -0.5, 0, 0.5, 1]) {
        const f = evalSixwayFactor({
          ambient: 0.2,
          intensity: 1.5,
          ndl: Math.max(0, mu),
          rho: 0.6,
          selfShadow: 0.5,
          mu,
          g,
          rimStrength: 1.2,
        });
        expect(Number.isFinite(f)).toBe(true);
        expect(f).toBeGreaterThanOrEqual(0);
        expect(f).toBeLessThanOrEqual(3);
      }
    }

    let prev = Infinity;
    for (const rho of [0, 0.3, 0.5, 0.7, 0.9, 1.0]) {
      const f = evalSixwayFactor({
        ambient: 0.2,
        intensity: 1.0,
        ndl: 0.8,
        rho,
        selfShadow: 0.8,
        mu: 0.8,
        g: 0,
        rimStrength: 0,
      });
      expect(f).toBeLessThanOrEqual(prev + 1e-12);
      prev = f;
    }
    expect(prev).toBeLessThan(1.0);
  });
});
