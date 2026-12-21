import { ConvexHull } from "../../../src/physix/ConvexHull.js";
import { describe, it, expect } from "vitest";
import { Object3D } from "../../../src/core/Object3D.js";
import { SweptVolumeCCD } from "../../../src/physix/ccd/SweptSphereCCD.js";
import { PhysicsBroadphase } from "../../../src/physix/broadphase/PhysicsBroadphase.js";
import { BoundingSphere } from "../../../src/physix/BoundingSphere.js";
import { BoundingBox } from "../../../src/physix/BoundingBox.js";
import { OBB } from "../../../src/physix/OBB.js";
import { Collision } from "../../../src/physix/Collision.js";
import { Vector3D } from "../../../src/math/index.js";
import { PhysicsSystem } from "../../../src/physix/PhysicsSystem.js";
import { EventDispatcherImpl } from "../../../src/core/events/EventDispatcherImpl.js";
import { Scene } from "../../../src/core/Scene.js";
import { RigidBody } from "../../../src/physix/RigidBody.js";
import { StaticCollider } from "../../../src/physix/StaticCollider.js";
import { Cube } from "../../../src/geometry/Cube.js";

describe("SweptVolumeCCD & Continuous Collision Detection Expansion", () => {
  describe("Collision.sweep* analytical geometric tests", () => {
    it("sweeps moving Box vs static Box (AABB vs AABB)", () => {
      const origin = new Vector3D(0, 0, 0);
      const delta = new Vector3D(10, 0, 0);
      const halfExtents = new Vector3D(0.5, 0.5, 0.5);

      // Static wall box at x=5 (from 4.9 to 5.1)
      const targetBox = new BoundingBox(new Vector3D(4.9, -5, -5), new Vector3D(5.1, 5, 5));

      const toi = Collision.sweepBoxBox(origin, delta, halfExtents, targetBox);
      expect(toi).toBeGreaterThanOrEqual(0);
      expect(toi).toBeLessThanOrEqual(1);

      // Contact occurs when box front (origin.x + delta.x * t + 0.5) hits wall min.x (4.9)
      // 10 * t + 0.5 = 4.9 => 10 * t = 4.4 => t = 0.44
      expect(toi).toBeCloseTo(0.44, 2);
    });

    it("sweeps moving Box vs static Sphere", () => {
      const origin = new Vector3D(0, 0, 0);
      const delta = new Vector3D(10, 0, 0);
      const halfExtents = new Vector3D(0.5, 0.5, 0.5);

      // Static sphere at (5, 0, 0) with radius 1.0
      const targetSphere = new BoundingSphere(new Vector3D(5, 0, 0), 1.0);

      const toi = Collision.sweepBoxSphere(origin, delta, halfExtents, targetSphere);
      expect(toi).toBeGreaterThanOrEqual(0);
      expect(toi).toBeLessThanOrEqual(1);

      // Sphere-box contact along X hits around 5 - (1.0 + 0.5) = 3.5 => t = 0.35
      expect(toi).toBeCloseTo(0.35, 2);
    });

    it("sweeps moving Box vs static OBB", () => {
      const origin = new Vector3D(0, 0, 0);
      const delta = new Vector3D(10, 0, 0);
      const halfExtents = new Vector3D(0.5, 0.5, 0.5);

      const targetObb = new OBB(new Vector3D(5, 0, 0), new Vector3D(0.5, 2, 2));

      const toi = Collision.sweepBoxObb(origin, delta, halfExtents, targetObb);
      expect(toi).toBeGreaterThanOrEqual(0);
      expect(toi).toBeLessThanOrEqual(1);
      // Contact when 10 * t + 0.5 = 4.5 => t = 0.40
      expect(toi).toBeCloseTo(0.4, 2);
    });

    it("sweeps moving OBB vs static Box", () => {
      const movingObb = new OBB(new Vector3D(0, 0, 0), new Vector3D(0.5, 0.5, 0.5));
      const delta = new Vector3D(10, 0, 0);
      const targetBox = new BoundingBox(new Vector3D(4.5, -5, -5), new Vector3D(5.5, 5, 5));

      const toi = Collision.sweepObbBox(movingObb.center, delta, movingObb, targetBox);
      expect(toi).toBeGreaterThanOrEqual(0);
      expect(toi).toBeLessThanOrEqual(1);
      expect(toi).toBeCloseTo(0.4, 2);
    });

    it("sweeps moving OBB vs static OBB", () => {
      const movingObb = new OBB(new Vector3D(0, 0, 0), new Vector3D(0.5, 0.5, 0.5));
      const delta = new Vector3D(10, 0, 0);
      const targetObb = new OBB(new Vector3D(5, 0, 0), new Vector3D(0.5, 2, 2));

      const toi = Collision.sweepObbObb(movingObb.center, delta, movingObb, targetObb);
      expect(toi).toBeGreaterThanOrEqual(0);
      expect(toi).toBeLessThanOrEqual(1);
      expect(toi).toBeCloseTo(0.4, 2);
    });

    it("sweeps fast ray against static volumes", () => {
      const origin = new Vector3D(0, 0, 0);
      const delta = new Vector3D(10, 0, 0);

      const targetBox = new BoundingBox(new Vector3D(4, -1, -1), new Vector3D(6, 1, 1));
      const toiBox = Collision.sweepRayVolume(origin, delta, targetBox);
      expect(toiBox).toBeCloseTo(0.4, 2);

      const targetSphere = new BoundingSphere(new Vector3D(5, 0, 0), 1.0);
      const toiSphere = Collision.sweepRayVolume(origin, delta, targetSphere);
      expect(toiSphere).toBeCloseTo(0.4, 2);
    });

    it("returns -1 for non-intersecting / missing sweeps", () => {
      const origin = new Vector3D(0, 0, 0);
      const delta = new Vector3D(10, 0, 0);
      const halfExtents = new Vector3D(0.5, 0.5, 0.5);

      // Wall far away on Y axis (miss)
      const targetBox = new BoundingBox(new Vector3D(4.9, 10, -5), new Vector3D(5.1, 20, 5));
      const toi = Collision.sweepBoxBox(origin, delta, halfExtents, targetBox);
      expect(toi).toBe(-1);
    });

    // Replaces the old "starts inside -> always -1" pin, which let a body with residual
    // penetration tunnel through a thin target. A mover that starts overlapping is now only left
    // to the discrete resolver (-1) when it moves away; if its displacement drives it deeper than
    // the current penetration it gets TOI 0. Point projectiles (rays) that start inside have no
    // entry time and stay -1.
    const halfExtents = new Vector3D(0.5, 0.5, 0.5);
    const targetBox = new BoundingBox(new Vector3D(-2, -2, -2), new Vector3D(2, 2, 2));
    const targetSphere = new BoundingSphere(new Vector3D(0, 0, 0), 2.0);
    const targetObb = new OBB(new Vector3D(0, 0, 0), new Vector3D(2, 2, 2));
    const movingObb = new OBB(new Vector3D(0, 0, 0), new Vector3D(0.5, 0.5, 0.5));
    // Off-centre start inside every target, nearest exit face is +X.
    const origin = new Vector3D(0.5, 0, 0);

    const allKernels = (delta: Vector3D): number[] => [
      Collision.sweepSphereSphere(origin, delta, 1.0, targetSphere),
      Collision.sweepSphereBox(origin, delta, 1.0, targetBox),
      Collision.sweepSphereObb(origin, delta, 1.0, targetObb),
      Collision.sweepBoxBox(origin, delta, halfExtents, targetBox),
      Collision.sweepBoxSphere(origin, delta, halfExtents, targetSphere),
      Collision.sweepBoxObb(origin, delta, halfExtents, targetObb),
      Collision.sweepObbBox(origin, delta, movingObb, targetBox),
      Collision.sweepObbSphere(origin, delta, movingObb, targetSphere),
      Collision.sweepObbObb(origin, delta, movingObb, targetObb),
    ];

    it("returns -1 when a mover that starts overlapping the target moves away (nothing new to catch)", () => {
      for (const toi of allKernels(new Vector3D(10, 0, 0))) expect(toi).toBe(-1);
    });

    it("returns TOI 0 when a mover that starts overlapping is driven deeper through the target", () => {
      for (const toi of allKernels(new Vector3D(-10, 0, 0))) expect(toi).toBe(0);
    });

    it("does not freeze a resting/sliding mover whose inward drift stays within the tolerance", () => {
      // 0.002 of inward travel towards the centre while 5 m slide along Z.
      const slide = new Vector3D(-0.002, 0, 5);
      for (const toi of allKernels(slide)) expect(toi).toBe(-1);
    });

    it("catches a mover with partial penetration driven into a thin wall (no tunnelling)", () => {
      const wall = new BoundingBox(new Vector3D(-0.05, -5, -5), new Vector3D(0.05, 5, 5));
      // Sphere r=0.5 overlaps the wall by 0.1 (centre at x=-0.45) and flies 4 m through it.
      const toi = Collision.sweepSphereBox(
        new Vector3D(-0.45, 0, 0),
        new Vector3D(4, 0, 0),
        0.5,
        wall,
      );
      expect(toi).toBe(0);
      // Partial penetration of a box mover as well.
      const toiBox = Collision.sweepBoxBox(
        new Vector3D(-0.45, 0, 0),
        new Vector3D(4, 0, 0),
        new Vector3D(0.5, 0.5, 0.5),
        wall,
      );
      expect(toiBox).toBe(0);
    });

    it("sweeps nothing for rays that start inside a volume", () => {
      const delta = new Vector3D(10, 0, 0);
      expect(Collision.sweepRayVolume(origin, delta, targetBox)).toBe(-1);
      expect(Collision.sweepRayVolume(origin, delta, targetSphere)).toBe(-1);
      expect(Collision.sweepRayVolume(origin, delta, targetObb)).toBe(-1);
    });

    it("does not report a corner-region start of the inflated box as an overlap", () => {
      // Sphere r=1 at (1.8,1.8,0) sits inside the box [-1,1]^3 inflated by 1, but its distance to
      // the box edge is sqrt(2*0.8^2) = 1.13 > 1: it does not touch, so nothing to catch.
      const box = new BoundingBox(new Vector3D(-1, -1, -1), new Vector3D(1, 1, 1));
      const toi = Collision.sweepSphereBox(
        new Vector3D(1.8, 1.8, 0),
        new Vector3D(-0.01, -0.01, 0),
        1.0,
        box,
      );
      expect(toi).toBe(-1);
    });

    it("sweeps convex hulls conservatively instead of silently returning -1", () => {
      const verts = [
        new Vector3D(-1, -1, -1),
        new Vector3D(1, -1, -1),
        new Vector3D(1, 1, -1),
        new Vector3D(-1, 1, -1),
        new Vector3D(-1, -1, 1),
        new Vector3D(1, -1, 1),
        new Vector3D(1, 1, 1),
        new Vector3D(-1, 1, 1),
      ];
      const faces = [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [3, 7, 6, 2],
        [0, 4, 7, 3],
        [1, 2, 6, 5],
      ];
      const hull = new ConvexHull(verts, faces);
      const wall = new BoundingBox(new Vector3D(10, -5, -5), new Vector3D(11, 5, 5));
      // Hull flying +X by 20 m must hit the wall at some TOI in (0, 1).
      const toi = Collision.sweep(hull, new Vector3D(20, 0, 0), wall);
      expect(toi).toBeGreaterThan(0);
      expect(toi).toBeLessThan(1);
      // The conservative TOI is never later than the exact contact (hull front face at x=1).
      expect(toi).toBeLessThanOrEqual((10 - 1) / 20 + 1e-9);
      // A box flying into a hull target is caught as well.
      const box = new BoundingBox(new Vector3D(-20.5, -0.5, -0.5), new Vector3D(-19.5, 0.5, 0.5));
      const toiBox = Collision.sweep(box, new Vector3D(40, 0, 0), hull);
      expect(toiBox).toBeGreaterThan(0);
      expect(toiBox).toBeLessThan(1);
    });

    it("sweepBoxSphere does not corrupt shared scratch between consecutive calls", () => {
      const sph = new BoundingSphere(new Vector3D(5, 0, 0), 1);
      const half = new Vector3D(0.5, 0.5, 0.5);
      const a = Collision.sweepBoxSphere(new Vector3D(0, 0, 0), new Vector3D(10, 0, 0), half, sph);
      // Interleave other sweeps that use the shared scratch box, then repeat.
      Collision.sweepSphereBox(
        new Vector3D(0, 0, 0),
        new Vector3D(9, 9, 9),
        3,
        new BoundingBox(new Vector3D(1, 1, 1), new Vector3D(2, 2, 2)),
      );
      const b = Collision.sweepBoxSphere(new Vector3D(0, 0, 0), new Vector3D(10, 0, 0), half, sph);
      expect(a).toBeCloseTo((5 - 1 - 0.5) / 10, 6);
      expect(b).toBe(a);
    });

    it("sweepRayVolume with an unnormalised delta returns the fraction of delta", () => {
      const sph = new BoundingSphere(new Vector3D(10, 0, 0), 1);
      const t = Collision.sweepRayVolume(new Vector3D(0, 0, 0), new Vector3D(20, 0, 0), sph);
      expect(t).toBeCloseTo(9 / 20, 9);
    });

    it("15-axis Dynamic-SAT does not report phantom TOI=0 hit in the empty corner of a rotated OBB's AABB (S4)", () => {
      // Static OBB at origin with half-extents (4, 0.5, 1) rotated 45 deg in XY.
      // Its world AABB spans [-3.18, 3.18] in X and Y, but point (-2, 2, 0) is well outside the rotated slab
      // along its local Y normal (localYproj = |-2 * -cos45 + 2 * cos45| = 2.828 > 0.5 + 0.25).
      const targetObb = new OBB(new Vector3D(0, 0, 0), new Vector3D(4, 0.5, 1));
      const c = Math.SQRT1_2;
      targetObb.axes[0].set(c, c, 0);
      targetObb.axes[1].set(-c, c, 0);
      targetObb.axes[2].set(0, 0, 1);

      const moverObb = new OBB(new Vector3D(-2, 2, 0), new Vector3D(0.25, 0.25, 0.25));
      // Move parallel to the rotated slab (+X/+Y diagonal) without touching it
      const delta = new Vector3D(1, 1, 0);
      expect(Collision.sweepObbObb(moverObb.center, delta, moverObb, targetObb)).toBe(-1);
      expect(Collision.sweepBoxObb(moverObb.center, delta, moverObb.halfExtents, targetObb)).toBe(
        -1,
      );
    });
  });

  describe("SweptVolumeCCD resolver in physics step", () => {
    it("registers and clamps fast-moving Box tunneling through thin wall", () => {
      const ccd = new SweptVolumeCCD();
      const boxObj = new Object3D("FastBox");
      boxObj.position.set(0, 0, 0);
      boxObj.bounds = new BoundingBox(new Vector3D(-0.5, -0.5, -0.5), new Vector3D(0.5, 0.5, 0.5));

      const wall = new Object3D("ThinWall");
      wall.bounds = new BoundingBox(new Vector3D(4.9, -5, -5), new Vector3D(5.1, 5, 5));

      const broadphase = new PhysicsBroadphase();
      broadphase.update([wall]);

      // Fast bullet velocity = 20m/s -> displacement = 10m through thin wall at x=5
      const largeDelta = new Vector3D(10, 0, 0);
      ccd.checkCandidate(boxObj, largeDelta, 1.0);
      expect(ccd.hasCandidates).toBe(true);

      ccd.resolve(broadphase);

      // Box must not have tunneled past x=5
      expect(boxObj.position.x).toBeLessThan(5.0);
      expect(boxObj.position.x).toBeGreaterThan(4.0);
    });

    it("prevents box tunneling in full PhysicsSystem simulation step", () => {
      const events = new EventDispatcherImpl();
      const physics = new PhysicsSystem(events);
      physics.gravity.set(0, 0, 0);
      physics.ccdMotionThreshold = 1.0;
      const scene = new Scene();

      // Thin static wall at x = 5 (width 0.2)
      const wall = new StaticCollider(
        new BoundingBox(new Vector3D(4.9, -5, -5), new Vector3D(5.1, 5, 5)),
      );
      scene.staticColliders.push(wall);

      // Fast-moving box projectile at x = 0 with high velocity vx = 300 m/s (5m per 1/60 substep)
      const bullet = new Object3D("BulletBox");
      bullet.position.set(0, 0, 0);
      bullet.bounds = new BoundingBox(new Vector3D(-0.2, -0.2, -0.2), new Vector3D(0.2, 0.2, 0.2));
      bullet.rigidBody = new RigidBody(1.0);
      bullet.rigidBody.velocity.set(300, 0, 0);
      bullet.updateMatrixWorld();
      scene.add(bullet);

      physics.step(scene, 1 / 60);

      // Bullet should be clamped at wall surface instead of tunneling to x=5+
      expect(bullet.position.x).toBeLessThan(5.0);
      expect(bullet.position.x).toBeGreaterThan(4.0);
    });

    it("catches stationary-COM fast-spinning box hitting thin wall (angular CCD gating & clamp)", () => {
      const events = new EventDispatcherImpl();
      const physics = new PhysicsSystem(events);
      physics.gravity.set(0, 0, 0);
      physics.ccdMotionThreshold = 0.1;
      const scene = new Scene();

      // Thin static wall at x = 1.2 (width 0.1, from 1.15 to 1.25)
      const wall = new StaticCollider(
        new BoundingBox(new Vector3D(1.15, -5, -5), new Vector3D(1.25, 5, 5)),
      );
      scene.staticColliders.push(wall);

      // Fast-spinning box at origin (half-extent 1.0)
      // At t=0, max x is 1.0 (does not overlap wall at 1.15).
      // Rotating around Y with omega = 40 rad/s over 1/60s (rotates ~0.67 rad = ~38 deg),
      // the corner swings to x = sqrt(2) * cos(45° - 38°) = ~1.40 m, penetrating/tunneling through wall.
      const box = new Object3D("SpinningBox");
      box.geometry = new Cube({ size: 2 }).getGeometryData();
      box.position.set(0, 0, 0);
      box.bounds = new OBB(new Vector3D(0, 0, 0), new Vector3D(1.0, 1.0, 1.0));
      box.rigidBody = new RigidBody(1.0);
      box.rigidBody.angularDamping = 1.0;
      box.rigidBody.angularVelocity.set(0, 40, 0);
      box.updateMatrixWorld();
      scene.add(box);

      physics.step(scene, 1 / 60);

      // Box must be clamped before its corner penetrates past the wall
      // With orientation clamped, the rotation around Y must be clamped to the TOI < 1
      const totalRotation = 40 * (1 / 60);
      expect(box.rotation.y).toBeLessThan(totalRotation * 0.5);
      expect(box.rotation.y).toBeGreaterThan(0);
    });

    it("two opposing dynamic bullets (v=+-200 m/s, r=0.1m) collide at TOI=0.5 via relative sweep", () => {
      const events = new EventDispatcherImpl();
      const physics = new PhysicsSystem(events);
      physics.gravity.set(0, 0, 0);
      physics.maxDeltaTime = 1.0;
      physics.fixedTimeStep = 1.0;
      physics.ccdMotionThreshold = 0.1;
      const scene = new Scene();

      // Bullet A starting at x = -100, moving +X at 200 m/s (delta = +200, end = +100)
      const bulletA = new Object3D("BulletA");
      bulletA.position.set(-100, 0, 0);
      bulletA.bounds = new BoundingSphere(bulletA.position, 0.1);
      bulletA.rigidBody = new RigidBody(1.0);
      bulletA.rigidBody.velocity.set(200, 0, 0);
      bulletA.updateMatrixWorld();
      scene.add(bulletA);

      // Bullet B starting at x = +100, moving -X at 200 m/s (delta = -200, end = -100)
      const bulletB = new Object3D("BulletB");
      bulletB.position.set(100, 0, 0);
      bulletB.bounds = new BoundingSphere(bulletB.position, 0.1);
      bulletB.rigidBody = new RigidBody(1.0);
      bulletB.rigidBody.velocity.set(-200, 0, 0);
      bulletB.updateMatrixWorld();
      scene.add(bulletB);

      physics.step(scene, 1.0);

      // Both bullets should meet at x=0 (TOI ~ 0.5) instead of passing through to x=+-100
      expect(bulletA.position.x).toBeCloseTo(0, 0);
      expect(bulletB.position.x).toBeCloseTo(0, 0);
      expect(bulletA.position.x).toBeLessThanOrEqual(bulletB.position.x + 0.3);
    });

    it("translates and restores ConvexHull bounds cleanly during bilateral dynamic CCD", () => {
      const verts = [
        new Vector3D(-0.5, -0.5, -0.5),
        new Vector3D(0.5, -0.5, -0.5),
        new Vector3D(0.5, 0.5, -0.5),
        new Vector3D(-0.5, 0.5, -0.5),
        new Vector3D(-0.5, -0.5, 0.5),
        new Vector3D(0.5, -0.5, 0.5),
        new Vector3D(0.5, 0.5, 0.5),
        new Vector3D(-0.5, 0.5, 0.5),
      ];
      const faces = [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [3, 7, 6, 2],
        [0, 4, 7, 3],
        [1, 2, 6, 5],
      ];
      const hull = new ConvexHull(verts, faces);
      hull.translate(new Vector3D(5, 0, 0));

      const shard = new Object3D("DynamicShard");
      shard.position.set(5, 0, 0);
      shard.bounds = hull;
      shard.rigidBody = new RigidBody(1.0);
      shard.rigidBody.prevPosition.set(10, 0, 0);
      shard.updateMatrixWorld();

      const bullet = new Object3D("FastSphere");
      bullet.position.set(0, 0, 0);
      bullet.bounds = new BoundingSphere(bullet.position, 0.25);
      bullet.rigidBody = new RigidBody(1.0);
      bullet.updateMatrixWorld();

      const broadphase = new PhysicsBroadphase();
      broadphase.update([bullet, shard]);

      const ccd = new SweptVolumeCCD();
      ccd.checkCandidate(bullet, new Vector3D(12, 0, 0), 0.1, 1 / 60);
      const clamped = ccd.resolve(broadphase);

      expect(clamped).toContain(bullet);
      // Shard's world bounds must be restored back to x=5 after bilateral shift to prevPosition=10.
      expect(hull.center.x).toBeCloseTo(5, 5);
      expect(hull.vertices[0]!.x).toBeCloseTo(4.5, 5);
      expect(bullet.position.x).toBeLessThan(10);
    });

    it("restores target pose between broadphase candidates after angular CCD bisection", () => {
      const ccd = new SweptVolumeCCD();
      const spinner = new Object3D("Spinner");
      spinner.geometry = new Cube({ size: 2 }).getGeometryData();
      spinner.position.set(0, 0, 0);
      spinner.rotation.set(0, 40 / 60, 0);
      spinner.bounds = new OBB(new Vector3D(0, 0, 0), new Vector3D(1.0, 1.0, 1.0));
      spinner.rigidBody = new RigidBody(1.0);
      spinner.rigidBody.prevPosition.set(0, 0, 0);
      spinner.rigidBody.prevRotation.set(0, 0, 0);
      spinner.rigidBody.angularVelocity.set(0, 40, 0);
      spinner.updateMatrixWorld();
      spinner.computeBounds();

      const wallA = new StaticCollider(
        new BoundingBox(new Vector3D(1.15, -5, -5), new Vector3D(1.25, 5, 5)),
      );
      const wallB = new StaticCollider(
        new BoundingBox(new Vector3D(-5, -5, 1.15), new Vector3D(5, 5, 1.25)),
      );
      const broadphase = new PhysicsBroadphase();
      broadphase.update([wallA, wallB]);

      const targetRotY = spinner.rotation.y;
      const recordedTargetAxesX: number[] = [];
      const sweepHost = Collision as unknown as {
        sweep: (
          moving: OBB | BoundingBox | BoundingSphere | ConvexHull,
          originOrDelta: Vector3D,
          deltaOrTarget: Vector3D | OBB | BoundingBox | BoundingSphere | ConvexHull,
          targetParam?: OBB | BoundingBox | BoundingSphere | ConvexHull,
        ) => number;
      };
      const origSweep = sweepHost.sweep;
      sweepHost.sweep = (moving, originOrDelta, deltaOrTarget, targetParam): number => {
        if (moving === spinner.bounds && moving instanceof OBB) {
          recordedTargetAxesX.push(moving.axes[0].x);
        }
        return origSweep.call(Collision, moving, originOrDelta, deltaOrTarget, targetParam);
      };

      try {
        ccd.checkCandidate(spinner, new Vector3D(0, 0, 0), 0.1, 1 / 60);
        ccd.resolve(broadphase);
      } finally {
        sweepHost.sweep = origSweep;
      }

      expect(recordedTargetAxesX.length).toBeGreaterThanOrEqual(2);
      // Every candidate must observe the true t=1 orientation, not an intermediate bisection slice.
      expect(recordedTargetAxesX[1]!).toBeCloseTo(Math.cos(targetRotY), 5);
      expect(recordedTargetAxesX[0]!).toBeCloseTo(Math.cos(targetRotY), 5);
      expect(spinner.rotation.y).toBeLessThan(targetRotY);
    });
  });
});
