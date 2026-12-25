import { describe, expect, it } from "vitest";
import {
  Vector2D,
  Vector3D,
  type OceanMaterial,
  type OceanWaveSample,
} from "@small-world-machine/engine";
import { ParticleSystem } from "../src/ParticleSystem.js";
import { SurfSpraySpawner } from "../src/spawners/SurfSpraySpawner.js";

function createOceanStub(
  fill: (worldX: number, worldZ: number, out: OceanWaveSample) => void,
  windDirection: Vector2D = new Vector2D(1, 0),
): { ocean: OceanMaterial; calls: Array<{ wx: number; wz: number; cx: number; cz: number }> } {
  const calls: Array<{ wx: number; wz: number; cx: number; cz: number }> = [];
  const stub = {
    windDirection,
    sampleWaveAt(
      worldX: number,
      worldZ: number,
      out: OceanWaveSample,
      cameraX: number = worldX,
      cameraZ: number = worldZ,
    ): OceanWaveSample {
      calls.push({ wx: worldX, wz: worldZ, cx: cameraX, cz: cameraZ });
      fill(worldX, worldZ, out);
      return out;
    },
  };
  return { ocean: stub as unknown as OceanMaterial, calls };
}

describe("SurfSpraySpawner", () => {
  it("applies lateral Gerstner displacement and forwards cameraPos to sampleWaveAt", () => {
    const focus = new Vector3D(0, 0, 0);
    const camera = new Vector3D(120, 15, -40);
    const { ocean, calls } = createOceanStub((_wx, _wz, out) => {
      out.height = 1.5;
      out.displacementX = 10.0;
      out.displacementZ = -6.0;
      out.normalX = 0;
      out.normalY = 1;
      out.normalZ = 0;
      out.crest = 0.9;
    });

    const particles = new ParticleSystem({ capacity: 16 });
    const spawner = new SurfSpraySpawner({
      sampleRadius: 0.0,
      samplesPerSecond: 60,
      crestThreshold: 0.7,
      seed: 7,
    });

    const emitted = spawner.update(1 / 60, focus, ocean, particles, 2.0, camera);
    expect(emitted).toBeGreaterThan(0);
    expect(calls[0]).toEqual({ wx: 0, wz: 0, cx: 120, cz: -40 });

    const px = particles.arrays.positions[0]!;
    const py = particles.arrays.positions[1]!;
    const pz = particles.arrays.positions[2]!;
    expect(px).toBeGreaterThan(9.5);
    expect(px).toBeLessThan(10.5);
    expect(py).toBeCloseTo(3.58, 4);
    expect(pz).toBeGreaterThan(-6.5);
    expect(pz).toBeLessThan(-5.5);
  });

  it("skips dry terrain and applies shallow-water shoreBoost to sub-threshold crests", () => {
    const focus = new Vector3D(0, 0, 0);
    const { ocean } = createOceanStub((_wx, _wz, out) => {
      out.height = 0.0;
      out.displacementX = 0;
      out.displacementZ = 0;
      out.normalX = 0;
      out.normalY = 1;
      out.normalZ = 0;
      out.crest = 0.55;
    });

    const dryParticles = new ParticleSystem({ capacity: 16 });
    const drySpawner = new SurfSpraySpawner({
      sampleRadius: 0,
      samplesPerSecond: 60,
      crestThreshold: 0.72,
      shoreBreakDepth: 1.2,
      shoreBoost: 0.35,
      getTerrainHeight: (): number => 0.1,
    });
    expect(drySpawner.update(1 / 60, focus, ocean, dryParticles, 0)).toBe(0);

    const shallowParticles = new ParticleSystem({ capacity: 16 });
    const shallowSpawner = new SurfSpraySpawner({
      sampleRadius: 0,
      samplesPerSecond: 60,
      crestThreshold: 0.72,
      shoreBreakDepth: 1.2,
      shoreBoost: 0.35,
      // waterDepth = 0.4 -> shoreBoost = (1 - 0.4 / 1.2) * 0.35 = 0.233 -> break = 0.783 >= 0.72
      getTerrainHeight: (): number => -0.4,
    });
    expect(shallowSpawner.update(1 / 60, focus, ocean, shallowParticles, 0)).toBeGreaterThan(0);
  });

  it("accumulates samples independently of frame rate and enforces maxEmitsPerFrame and pool capacity", () => {
    const focus = new Vector3D(0, 0, 0);
    const { ocean, calls } = createOceanStub((_wx, _wz, out) => {
      out.height = 0;
      out.displacementX = 0;
      out.displacementZ = 0;
      out.normalX = 0;
      out.normalY = 1;
      out.normalZ = 0;
      out.crest = 0.95;
    });

    const particles = new ParticleSystem({ capacity: 100 });
    const spawner = new SurfSpraySpawner({
      sampleRadius: 1,
      samplesPerSecond: 120,
      maxEmitsPerFrame: 100,
    });

    for (let i = 0; i < 4; i++) {
      spawner.update(1 / 240, focus, ocean, particles);
    }
    expect(calls.length).toBe(2);

    const cappedParticles = new ParticleSystem({ capacity: 100 });
    const cappedSpawner = new SurfSpraySpawner({
      sampleRadius: 1,
      samplesPerSecond: 600,
      maxEmitsPerFrame: 3,
    });
    expect(cappedSpawner.update(1 / 60, focus, ocean, cappedParticles)).toBe(3);

    const smallPool = new ParticleSystem({ capacity: 2 });
    const fullPoolSpawner = new SurfSpraySpawner({
      sampleRadius: 1,
      samplesPerSecond: 600,
      maxEmitsPerFrame: 50,
    });
    expect(fullPoolSpawner.update(1 / 60, focus, ocean, smallPool)).toBe(2);
  });

  it("biases spray velocity downwind and produces deterministic output for identical seeds", () => {
    const focus = new Vector3D(0, 0, 0);
    const { ocean } = createOceanStub(
      (_wx, _wz, out) => {
        out.height = 0;
        out.displacementX = 0;
        out.displacementZ = 0;
        out.normalX = 0;
        out.normalY = 1;
        out.normalZ = 0;
        out.crest = 0.9;
      },
      new Vector2D(1, 0),
    );

    const p1 = new ParticleSystem({ capacity: 32 });
    const p2 = new ParticleSystem({ capacity: 32 });
    const s1 = new SurfSpraySpawner({
      sampleRadius: 10,
      samplesPerSecond: 300,
      windBias: 2.5,
      seed: 42,
    });
    const s2 = new SurfSpraySpawner({
      sampleRadius: 10,
      samplesPerSecond: 300,
      windBias: 2.5,
      seed: 42,
    });

    const n1 = s1.update(1 / 60, focus, ocean, p1);
    const n2 = s2.update(1 / 60, focus, ocean, p2);
    expect(n1).toBeGreaterThan(0);
    expect(n1).toBe(n2);

    let sumVx = 0;
    for (let i = 0; i < n1; i++) {
      const o = i * 3;
      expect(p1.arrays.positions[o]).toBe(p2.arrays.positions[o]);
      expect(p1.arrays.velocities[o]).toBe(p2.arrays.velocities[o]);
      sumVx += p1.arrays.velocities[o]!;
    }
    expect(sumVx / n1).toBeGreaterThan(1.5);
  });
});
