import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WgslReflect } from "wgsl_reflect/wgsl_reflect.module.js";
import type { BoundingSphere } from "@small-world-machine/engine";
import { preprocessConditionals } from "../../engine/src/renderers/shaders/preprocessConditionals.js";
import { ShaderRegistry } from "../../engine/src/renderers/shaders/ShaderRegistry.js";
import {
  STATELESS_MAX_PARTICLES_U16,
  buildPerimeterBurstSpecs,
  buildStatelessParticleGeometry,
  evaluateStatelessParticle,
  type StatelessEvalParams,
  type StatelessParticleSpec,
} from "../src/analytical/StatelessParticleGeometry.js";
import { StatelessParticleMaterial } from "../src/analytical/StatelessParticleMaterial.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ANALYTICAL_DIR = resolve(HERE, "../src/analytical");

describe("Stateless analytical particles", () => {
  const sampleSpec: StatelessParticleSpec = {
    origin: [10, 1, -5],
    velocity: [8, 16, 4],
    emissionOffset: 2.0,
    lifetime: 2.0,
    size: 1.5,
    seed: 0.42,
  };
  const params: StatelessEvalParams = {
    period: 14.0,
    gravityY: -10.0,
    drag: 0.36,
    wind: [3.0, 0.0, -1.0],
    sizeGrowth: 1.0,
  };

  it("evaluates exact closed-form ballistic arcs with zero warmup and periodic wrapping", () => {
    const mid = evaluateStatelessParticle(sampleSpec, 3.0, params);
    expect(mid.alive).toBe(true);
    expect(mid.age).toBeCloseTo(1.0, 6);
    expect(mid.stretch).toBeCloseTo(0.5, 6);
    const dampedT = 1.0 * (1 - 0.36 * 0.5);
    expect(mid.x).toBeCloseTo(10 + 8 * dampedT + 3.0, 6);
    expect(mid.y).toBeCloseTo(1 + 16 * dampedT - 5.0, 6);
    expect(mid.z).toBeCloseTo(-5 + 4 * dampedT - 1.0, 6);

    // Periodic equivalence across negative and multi-cycle timestamps.
    const wrappedFwd = evaluateStatelessParticle(sampleSpec, 3.0 + 14.0 * 5, params);
    const wrappedNeg = evaluateStatelessParticle(sampleSpec, 3.0 - 14.0 * 3, params);
    expect(wrappedFwd.x).toBeCloseTo(mid.x, 5);
    expect(wrappedFwd.y).toBeCloseTo(mid.y, 5);
    expect(wrappedNeg.x).toBeCloseTo(mid.x, 5);
    expect(wrappedNeg.y).toBeCloseTo(mid.y, 5);

    // Finite-difference check on closed-form instantaneous velocity.
    const eps = 1e-4;
    const prev = evaluateStatelessParticle(sampleSpec, 3.0 - eps, params);
    const next = evaluateStatelessParticle(sampleSpec, 3.0 + eps, params);
    expect(mid.vx).toBeCloseTo((next.x - prev.x) / (2 * eps), 3);
    expect(mid.vy).toBeCloseTo((next.y - prev.y) / (2 * eps), 3);
    expect(mid.vz).toBeCloseTo((next.z - prev.z) / (2 * eps), 3);
  });

  it("collapses dead particles to size 0 and fades smoothly to 0 at birth and death", () => {
    const birth = evaluateStatelessParticle(sampleSpec, 2.0, params);
    expect(birth.alive).toBe(false);
    expect(birth.fade).toBe(0);
    expect(birth.size).toBe(0);

    const after = evaluateStatelessParticle(sampleSpec, 5.5, params);
    expect(after.alive).toBe(false);
    expect(after.size).toBe(0);
  });

  it("generates deterministic, windward-biased perimeter burst specs within bounds", () => {
    const opts = {
      count: 600,
      innerRadius: 118,
      outerRadius: 154,
      waterY: 0.4,
      period: 14.0,
      windDir: [1, 0] as const,
      windwardBias: 0.7,
      seed: 5309,
    };
    const a = buildPerimeterBurstSpecs(opts);
    const b = buildPerimeterBurstSpecs(opts);
    expect(a).toEqual(b);
    expect(a).toHaveLength(600);

    let windwardCount = 0;
    for (const s of a) {
      const r = Math.hypot(s.origin[0], s.origin[2]);
      expect(r).toBeGreaterThanOrEqual(117.999);
      expect(r).toBeLessThanOrEqual(154.001);
      expect(s.emissionOffset).toBeGreaterThanOrEqual(0);
      expect(s.emissionOffset).toBeLessThan(14.0);
      if (s.origin[0] < 0) windwardCount++;
    }
    expect(windwardCount / a.length).toBeGreaterThan(0.6);
  });

  it("packs quad attributes cleanly and respects the WebGL1 Uint16 vertex ceiling", () => {
    const specs = buildPerimeterBurstSpecs({
      count: 12,
      innerRadius: 10,
      outerRadius: 20,
      waterY: 0,
    });
    const geo = buildStatelessParticleGeometry(specs);
    expect(geo.vertices.length).toBe(12 * 4 * 3);
    expect(geo.normals!.length).toBe(12 * 4 * 3);
    expect(geo.uvs!.length).toBe(12 * 4 * 2);
    expect(geo.tangents!.length).toBe(12 * 4 * 4);
    expect(geo.indices).toBeInstanceOf(Uint16Array);
    expect(geo.indices!.length).toBe(12 * 6);
    expect(geo.tangents![0]).toBeCloseTo(specs[0]!.emissionOffset, 5);
    expect(geo.tangents![1]).toBeCloseTo(specs[0]!.lifetime, 5);
    expect(geo.tangents![2]).toBeCloseTo(specs[0]!.size, 5);
    expect(geo.tangents![3]).toBeCloseTo(specs[0]!.seed, 5);

    const sphere = geo.getBoundingVolume() as BoundingSphere;
    expect(sphere.radius).toBeGreaterThan(20);

    const capped = buildPerimeterBurstSpecs({
      count: STATELESS_MAX_PARTICLES_U16 + 50,
      innerRadius: 1,
      outerRadius: 2,
      waterY: 0,
    });
    expect(capped).toHaveLength(STATELESS_MAX_PARTICLES_U16);
  });

  it("clusters specs deterministically into perimeter plumes within radius and period bounds", () => {
    const opts = {
      count: 440,
      plumeCount: 11,
      innerRadius: 126,
      outerRadius: 160,
      waterY: 0.35,
      period: 14.0,
      windDir: [0.84, 0.54] as const,
      windwardBias: 0.25,
      sizeRange: [0.42, 1.45] as const,
      minorFraction: 0.45,
      seed: 5309,
    };
    const a = buildPerimeterBurstSpecs(opts);
    const b = buildPerimeterBurstSpecs(opts);
    expect(a).toEqual(b);
    expect(a).toHaveLength(440);

    let sumSize = 0;
    for (const s of a) {
      const r = Math.hypot(s.origin[0], s.origin[2]);
      expect(r).toBeGreaterThanOrEqual(125.999);
      expect(r).toBeLessThanOrEqual(160.001);
      expect(s.emissionOffset).toBeGreaterThanOrEqual(0);
      expect(s.emissionOffset).toBeLessThan(14.0);
      expect(s.size).toBeGreaterThanOrEqual(0.42);
      expect(s.size).toBeLessThanOrEqual(1.45);
      sumSize += s.size;
    }
    // Quadratic skew concentrates particles toward the lower end of sizeRange (~0.76 m mean).
    expect(sumSize / a.length).toBeLessThan(0.9);
  });

  it("assembles and parses StatelessParticle WGSL vertex and fragment shaders", () => {
    const registry = new ShaderRegistry();
    for (const file of ["StatelessParticle.vert.wgsl", "StatelessParticle.frag.wgsl"]) {
      const raw = readFileSync(resolve(ANALYTICAL_DIR, file), "utf8");
      const assembled = registry.assemble(`[WGSL_STRUCTS]\n${raw}`, "wgsl");
      expect(() => new WgslReflect(preprocessConditionals(assembled, []))).not.toThrow();
    }

    const mat = new StatelessParticleMaterial({ velocityStretch: 1.15, breakup: 0.88 });
    const manifest = mat.getRenderManifest();
    expect(manifest.properties["u_matParam4"]).toEqual([1.15, 0.88, 0, 0]);

    const def = mat.getShaderDefinition();
    expect(def.sources.wgsl).toContain("matParam0");
    expect(def.sources.wgsl).toContain("matParam4");
    expect(def.sources.glsl300?.vs).toContain("u_matParam0");
    expect(def.sources.glsl300?.vs).toContain("u_matParam4");
    expect(def.sources.glsl300?.fs).toContain("u_matParam4");
    expect(def.sources.glsl100?.vs).toContain("u_matParam0");
    expect(def.sources.glsl100?.vs).toContain("u_matParam4");
    expect(def.sources.glsl100?.fs).toContain("u_matParam4");
  });

  it("guards NaN count and period without throwing RangeError or returning NaN", () => {
    expect(
      buildPerimeterBurstSpecs({
        count: Number.NaN,
        innerRadius: 1,
        outerRadius: 2,
        waterY: 0,
      }),
    ).toEqual([]);

    const state = evaluateStatelessParticle(sampleSpec, 2.5, { ...params, period: Number.NaN });
    expect(Number.isFinite(state.age)).toBe(true);
    expect(Number.isFinite(state.x)).toBe(true);
  });
});
