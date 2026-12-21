import { describe, expect, it } from "vitest";
import { Object3D } from "../../src/core/Object3D.js";
import { Cube } from "../../src/geometry/index.js";
import { BoundingSphere } from "../../src/physix/index.js";
import { Vector3D } from "../../src/math/index.js";
import { BoundingType } from "../../src/enums/index.js";

describe("Object3D.occlusionCulled", () => {
  it("does not copy a stale GPU occlusion result into clones", () => {
    const obj = new Object3D("a");
    obj.occlusionCulled = true;
    expect(obj.clone().occlusionCulled).toBe(false);
  });
});

describe("Object3D.computeBounds contract for isCollidable = false", () => {
  it("leaves bounds undefined, so the object is never culled (always draws)", () => {
    const obj = new Object3D("visual");
    obj.geometry = new Cube({ size: 1 }).getGeometryData();
    obj.updateMatrixWorld();
    obj.computeBounds();
    expect(obj.bounds).toBeDefined();
    obj.isCollidable = false;
    obj.computeBounds();
    expect(obj.bounds).toBeUndefined();
  });
});

describe("Object3D.computeBounds preserves a manually assigned BoundingSphere", () => {
  it("does not replace a user-assigned sphere with the geometry box", () => {
    const obj = new Object3D("sphere-bound");
    // Cube geometry yields a BOX bounding volume (type 1) — the mismatch that used to
    // destroy a manually assigned BoundingSphere (type 0) via the cloneEmpty guard.
    obj.geometry = new Cube({ size: 1 }).getGeometryData();
    obj.position.set(1, 2, 3);
    obj.updateMatrixWorld();
    obj.bounds = new BoundingSphere(new Vector3D(0, 0, 0), 5);

    obj.computeBounds();

    expect(obj.bounds).toBeDefined();
    expect(obj.bounds!.type).toBe(BoundingType.SPHERE);
  });

  it("keeps the sphere across repeated computeBounds calls (no reallocation or transform drift)", () => {
    const obj = new Object3D("sphere-bound");
    obj.geometry = new Cube({ size: 1 }).getGeometryData();
    obj.position.set(1, 2, 3);
    obj.scale.set(2, 2, 2);
    obj.updateMatrixWorld();
    const sphere = new BoundingSphere(new Vector3D(1, 2, 3), 5);
    obj.bounds = sphere;

    const expectedRadius = Math.hypot(0.5, 0.5, 0.5) * 2;
    obj.computeBounds();
    expect(obj.bounds).toBe(sphere);
    expect(sphere.center.x).toBeCloseTo(1, 5);
    expect(sphere.center.y).toBeCloseTo(2, 5);
    expect(sphere.center.z).toBeCloseTo(3, 5);
    expect(sphere.radius).toBeCloseTo(expectedRadius, 5);

    obj.computeBounds();
    expect(obj.bounds).toBe(sphere);
    expect(obj.bounds!.type).toBe(BoundingType.SPHERE);
    expect(sphere.center.x).toBeCloseTo(1, 5);
    expect(sphere.center.y).toBeCloseTo(2, 5);
    expect(sphere.center.z).toBeCloseTo(3, 5);
    expect(sphere.radius).toBeCloseTo(expectedRadius, 5);
  });
});
