import { describe, it, expect } from "vitest";
import { Object3D, PointLight, Vector3D } from "@small-world-machine/engine";
import { Fire } from "../src/fire/Fire.js";

const DT = 1 / 60;
const CAMERA = new Vector3D(2, 1.6, 5);

function run(fire: Fire, frames: number, dt: number = DT, camera: Vector3D = CAMERA): void {
  for (let i = 0; i < frames; i++) {
    fire.update(dt, camera);
  }
}

function trailsSnapshot(fire: Fire): number[] {
  const out: number[] = [];
  if (fire.embers) {
    out.push(...Array.from(fire.embers.system.arrays.positions));
  }
  if (fire.smoke) {
    out.push(...Array.from(fire.smoke.system.arrays.positions));
  }
  return out;
}

describe("Fire prefab determinism", () => {
  it("reproduces identical trail snapshots from the same seed", () => {
    const a = new Fire({ preset: "torch", seed: 7 });
    const b = new Fire({ preset: "torch", seed: 7 });
    for (let i = 0; i < 20; i++) {
      a.update(0.2, CAMERA);
      b.update(0.2, CAMERA);
    }
    expect(trailsSnapshot(a)).toEqual(trailsSnapshot(b));
    a.dispose();
    b.dispose();
  });

  it("gives different seeds different trail trajectories", () => {
    const a = new Fire({ preset: "torch", seed: 1 });
    const b = new Fire({ preset: "torch", seed: 2 });
    for (let i = 0; i < 20; i++) {
      a.update(0.2, CAMERA);
      b.update(0.2, CAMERA);
    }
    expect(trailsSnapshot(a)).not.toEqual(trailsSnapshot(b));
    a.dispose();
    b.dispose();
  });

  it("freezes completely at deltaTime 0 (capture/pause support)", () => {
    const fire = new Fire({ preset: "torch", seed: 3 });
    run(fire, 20);
    const beforeTrails = trailsSnapshot(fire);
    const beforeFlameTime = fire.flame.time;
    const beforeLightTime = fire.lightBehavior.time;
    const beforeLightIntensity = fire.light.intensity;
    const beforeGlowIntensity = fire.glow.intensity;
    fire.update(0, CAMERA);
    fire.update(0, CAMERA);
    expect(trailsSnapshot(fire)).toEqual(beforeTrails);
    expect(fire.flame.time).toBe(beforeFlameTime);
    expect(fire.lightBehavior.time).toBe(beforeLightTime);
    expect(fire.light.intensity).toBe(beforeLightIntensity);
    expect(fire.glow.intensity).toBe(beforeGlowIntensity);
    fire.dispose();
  });

  it("ignores negative and non-finite deltaTime without rewinding flame time", () => {
    const fire = new Fire({ preset: "torch", seed: 3 });
    run(fire, 10);
    const t = fire.flame.time;
    const lt = fire.lightBehavior.time;
    fire.update(-1, CAMERA);
    fire.update(Number.NaN, CAMERA);
    expect(fire.flame.time).toBe(t);
    expect(fire.lightBehavior.time).toBe(lt);
    fire.dispose();
  });
});

describe("Fire prefab layer toggles", () => {
  it("hides the flame/glow/light objects while keeping the envelope live", () => {
    const fire = new Fire({ preset: "torch", seed: 5 });
    fire.setLayerEnabled("flame", false);
    fire.setLayerEnabled("glow", false);
    fire.setLayerEnabled("light", false);
    expect(fire.flameEnabled).toBe(false);
    expect(fire.glowEnabled).toBe(false);
    expect(fire.lightEnabled).toBe(false);
    expect(fire.lightBehavior.layerEnabled).toBe(false);
    expect(fire.light.isVisible).toBe(false);
    run(fire, 3);
    // Hidden layers still evolve internally — the flame envelope keeps breathing.
    expect(fire.flame.time).toBeGreaterThan(0);
    fire.dispose();
  });

  it("stops trail spawns when disabled but keeps the mesh handle", () => {
    const fire = new Fire({ preset: "torch", seed: 5 });
    fire.setLayerEnabled("embers", false);
    run(fire, 10);
    expect(fire.embers!.system.activeCount).toBe(0);
    expect(fire.embers!.mesh.isVisible).toBe(false);
    fire.dispose();
  });

  it("re-enables a previously hidden layer", () => {
    const fire = new Fire({ preset: "torch", seed: 5 });
    fire.setLayerEnabled("smoke", false);
    run(fire, 5);
    fire.setLayerEnabled("smoke", true);
    run(fire, 5);
    expect(fire.smoke!.mesh.isVisible).toBe(true);
    fire.dispose();
  });
});

describe("Fire prefab world anchoring", () => {
  it("spawns trails at the live root position (moving fire)", () => {
    const fire = new Fire({ preset: "torch", seed: 11 });
    const moving = new Vector3D(2, 1, 3);
    fire.root.position.copyFrom(moving);
    // Enough frames for the rate accumulator to actually spawn (2 frames never fire).
    for (let i = 0; i < 90; i++) {
      fire.update(DT, CAMERA);
    }
    // Positions live around the moving anchor, never at the origin.
    const { positions, aliveFlags } = fire.embers!.system.arrays;
    let liveCount = 0;
    let nearAnchor = 0;
    for (let i = 0; i < aliveFlags.length; i++) {
      if (aliveFlags[i] !== 1) continue;
      liveCount++;
      const o = i * 3;
      const dx = positions[o]! - moving.x;
      const dy = positions[o + 1]! - moving.y;
      const dz = positions[o + 2]! - moving.z;
      if (Math.hypot(dx, dy, dz) < 0.8) nearAnchor++;
    }
    expect(liveCount).toBeGreaterThan(0);
    expect(nearAnchor).toBe(liveCount);
    fire.dispose();
  });

  it("omits trail updates when no camera is supplied (carried-torch path)", () => {
    const fire = new Fire({ preset: "torch", seed: 11 });
    for (let i = 0; i < 10; i++) {
      fire.update(DT);
    }
    // Without a camera the trail simulators never run: no particles were emitted.
    expect(fire.embers!.system.activeCount).toBe(0);
    fire.dispose();
  });
});

describe("Fire prefab light path", () => {
  it("uses an injected external light and never reparents it", () => {
    const external = new PointLight({ name: "external", intensity: 3, distance: 8 });
    const holder = new Object3D("Holder");
    external.position.set(0, 1, 0);
    holder.add(external);
    const fire = new Fire({ preset: "torch", seed: 4, light: external });
    expect(fire.light).toBe(external);
    expect(external.parent).toBe(holder);
    fire.dispose();
  });
});

describe("Fire prefab disposal", () => {
  it("removes every part from its parent and is safe to call twice", () => {
    const holder = new Object3D("Holder");
    const fire = new Fire({ preset: "campfire", seed: 4 });
    holder.add(fire.root);
    fire.dispose();
    expect(fire.root.parent).toBeUndefined();
    fire.dispose();
  });
});
