import { describe, it, expect } from "vitest";
import {
  Object3D,
  Cube,
  Sphere,
  ConvexHull,
  StandardMaterial,
  Vector3D,
} from "@small-world-machine/engine";
import { fractureObject } from "../src/VoronoiFracture.js";

function makeTarget(): Object3D {
  const target = new Object3D("Vase");
  target.geometry = new Cube({ size: 2 }).getGeometryData();
  target.material = new StandardMaterial();
  return target;
}

describe("fractureObject", () => {
  it("produces multiple ConvexHull-bounded, RigidBody-carrying shards", () => {
    const target = makeTarget();
    const shards = fractureObject(target, { pointCount: 8, seed: 1 });

    expect(shards.length).toBeGreaterThan(1);
    for (const shard of shards) {
      expect(shard.geometry).toBeDefined();
      expect(shard.bounds instanceof ConvexHull).toBe(true);
      expect(shard.rigidBody).toBeDefined();
      expect(shard.rigidBody!.mass).toBeGreaterThan(0);

      const data = shard.geometry!;
      expect(data.vertices.length).toBeGreaterThan(0);
      for (let i = 0; i < data.vertices.length; i++) {
        expect(Number.isFinite(data.vertices[i])).toBe(true);
      }
      expect(Number.isFinite(shard.position.x)).toBe(true);
      expect(Number.isFinite(shard.position.y)).toBe(true);
      expect(Number.isFinite(shard.position.z)).toBe(true);
    }
  });

  it("conserves total mass across all shards", () => {
    const target = makeTarget();
    const shards = fractureObject(target, { pointCount: 10, seed: 2, totalMass: 5 });

    const sum = shards.reduce((acc, s) => acc + s.rigidBody!.mass, 0);
    expect(sum).toBeCloseTo(5, 5);
  });

  it("is deterministic for a fixed seed", () => {
    const a = fractureObject(makeTarget(), { pointCount: 8, seed: 42 });
    const b = fractureObject(makeTarget(), { pointCount: 8, seed: 42 });

    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(a[i]!.position.x).toBeCloseTo(b[i]!.position.x, 5);
      expect(a[i]!.position.y).toBeCloseTo(b[i]!.position.y, 5);
      expect(a[i]!.position.z).toBeCloseTo(b[i]!.position.z, 5);
    }
  });

  it("re-parents shards in place of the original object when it has a parent", () => {
    const parent = new Object3D("Scene");
    const target = makeTarget();
    parent.add(target);

    const shards = fractureObject(target, { pointCount: 6, seed: 3 });

    expect(parent.children.includes(target)).toBe(false);
    for (const shard of shards) {
      expect(parent.children.includes(shard)).toBe(true);
    }
  });

  it("leaves an unparented target's shards for the caller to add themselves", () => {
    const target = makeTarget();
    const shards = fractureObject(target, { pointCount: 6, seed: 4 });
    for (const shard of shards) {
      expect(shard.parent).toBeUndefined();
    }
  });

  it("gives shards an outward initial velocity from an impact point", () => {
    const target = makeTarget();
    const shards = fractureObject(target, {
      pointCount: 8,
      seed: 5,
      impactPoint: { x: -5, y: 0, z: 0 },
      explosionStrength: 3,
    });

    for (const shard of shards) {
      // Every shard's centroid is at x >= -1 (the cube's own local extent), and the
      // impact point sits far to the left, so every shard should be pushed towards +X.
      expect(shard.rigidBody!.velocity.length()).toBeCloseTo(3, 5);
      expect(shard.rigidBody!.velocity.x).toBeGreaterThan(0);
    }
  });

  it("leaves shard velocity at zero without an impact point", () => {
    const target = makeTarget();
    const shards = fractureObject(target, { pointCount: 6, seed: 6 });
    for (const shard of shards) {
      expect(shard.rigidBody!.velocity.length()).toBe(0);
    }
  });

  it("preserves world-space shard placement when re-parenting under a transformed parent", () => {
    const parent = new Object3D("TransformedParent");
    parent.setPosition(10, 2, -3);
    parent.setRotation(0, Math.PI / 2, 0);

    const target = makeTarget();
    target.setPosition(2, 0, 0);
    parent.add(target);
    parent.updateMatrixWorld(true);

    const expectedWorld0 = new Vector3D(-0.5, 0, 0);
    const expectedWorld1 = new Vector3D(0.5, 0, 0);
    target.worldMatrix.transformVector(expectedWorld0);
    target.worldMatrix.transformVector(expectedWorld1);

    const shards = fractureObject(target, {
      points: [
        { x: -0.5, y: 0, z: 0 },
        { x: 0.5, y: 0, z: 0 },
      ],
      relaxationIterations: 0,
    });

    expect(shards).toHaveLength(2);
    parent.updateMatrixWorld(true);
    const w0 = shards[0]!.getWorldPosition(new Vector3D());
    const w1 = shards[1]!.getWorldPosition(new Vector3D());
    expect(shards[0]!.position.x).toBeCloseTo(1.5, 5);
    expect(shards[1]!.position.x).toBeCloseTo(2.5, 5);
    expect(w0.x).toBeCloseTo(expectedWorld0.x, 5);
    expect(w0.y).toBeCloseTo(expectedWorld0.y, 5);
    expect(w0.z).toBeCloseTo(expectedWorld0.z, 5);
    expect(w1.x).toBeCloseTo(expectedWorld1.x, 5);
    expect(w1.y).toBeCloseTo(expectedWorld1.y, 5);
    expect(w1.z).toBeCloseTo(expectedWorld1.z, 5);
  });

  it("does not produce NaN velocity when impactPoint coincides with a shard centroid", () => {
    const target = makeTarget();
    const shards = fractureObject(target, {
      points: [
        { x: -0.5, y: 0, z: 0 },
        { x: 0.5, y: 0, z: 0 },
      ],
      relaxationIterations: 0,
      impactPoint: { x: -0.5, y: 0, z: 0 },
      explosionStrength: 3,
    });

    expect(shards).toHaveLength(2);
    expect(shards[0]!.rigidBody!.velocity.length()).toBe(0);
    expect(shards[1]!.rigidBody!.velocity.x).toBeCloseTo(3, 5);
    expect(Number.isFinite(shards[0]!.rigidBody!.velocity.x)).toBe(true);
  });

  it("supports Sphere bounding volumes and rejects targets without geometry", () => {
    const sphere = new Object3D("Ball");
    sphere.geometry = new Sphere({ radius: 1.5 }).getGeometryData();
    const overrideMaterial = new StandardMaterial();
    const shards = fractureObject(sphere, {
      pointCount: 4,
      seed: 7,
      restitution: 0.7,
      friction: 0.4,
      material: overrideMaterial,
    });
    expect(shards.length).toBeGreaterThan(1);
    for (const shard of shards) {
      expect(shard.material).toBe(overrideMaterial);
      expect(shard.rigidBody!.restitution).toBe(0.7);
      expect(shard.rigidBody!.friction).toBe(0.4);
    }

    expect(() => fractureObject(new Object3D("Empty"))).toThrow();
  });
});
