import { Object3D } from "../../core/Object3D.js";
import type { Vector3D } from "../../math/index.js";
import { MathPool } from "../../math/index.js";
import { Collision } from "../Collision.js";
import { CollisionHullSolver } from "../CollisionHull.js";
import type { EventDispatcherImpl } from "../../core/events/EventDispatcherImpl.js";
import { BoundingType } from "../../enums/index.js";
import type { BoundingVolume } from "../../interfaces/index.js";
import { StaticCollider } from "../StaticCollider.js";
import type { Joint } from "../joints/Joint.js";
import { pairKey } from "../PairTracker.js";
import type { PairTracker, ContactPair } from "../PairTracker.js";
import { sharedRigidBodyMath } from "../RigidBodyMath.js";
import type { RigidBody } from "../RigidBody.js";

export { pairKey, type ContactPair, type ContactPairState } from "../PairTracker.js";

/** Penetration (world units) tolerated by the positional pass before it pushes bodies apart. */
export const PENETRATION_SLOP = 0.005;

/** Baumgarte / NGS position correction factor applied per positional pass iteration. */
export const POSITION_BAUMGARTE = 0.35;

/** Per-step dependencies injected by the owner system (keeps the public API surface there). */
export interface ContactSolverContext {
  events: EventDispatcherImpl;
  fixedTimeStep: number;
  gravityLength: number;
  solverIterations: number;
  /**
   * Pair identity and lifecycle bookkeeping (discovery dedup, pooled pairs and the pooled
   * enter/stay/exit state) for the current step. Must be `endStep`-ed once per solve.
   */
  tracker: PairTracker;
  /** Applies a positional correction to a dynamic body and refreshes its transform/bounds. */
  syncTransform: (obj: Object3D, posCorr: Vector3D) => void;
}

/** Scratch memory shared by one solve pass (owned by `_solvePair`, reused across iterations). */
interface PairSolveScratch {
  result: Vector3D;
  rv: Vector3D;
  zeroVel: Vector3D;
  posCorr: Vector3D;
  impulse: Vector3D;
  vt: Vector3D;
  relTangent: Vector3D;
  impulseT: Vector3D;
  contactPt: Vector3D;
  /** Centroids of each body's deepest feature (see `_computeContactPoint`). */
  supportA: Vector3D;
  supportB: Vector3D;
  velA: Vector3D;
  velB: Vector3D;
  rA: Vector3D;
  rB: Vector3D;
}

/**
 * Iterative contact solver: penetration separation, normal/friction impulse resolution with a
 * physically correct world-space angular response, trigger/collision bookkeeping and resting-
 * contact stabilization.
 *
 * Pair *identity* (pair keys, discovery dedup, the pooled pair entries and the pooled
 * enter/stay/exit state) is owned by the injected {@link PairTracker}; this class only consumes
 * it. Impulse math (contact-point velocity, rotational effective mass and off-center impulses)
 * is delegated to {@link RigidBodyMath}, which rotates the principal inertia into the world
 * frame instead of the duplicated unrotated `kRot` arithmetic the original solver inlined.
 */
export class ContactSolver {
  /** One scratch instance shared with the solve pass (stateless between calls, not re-entrant). */
  private readonly _math = sharedRigidBodyMath;

  /**
   * Solves all active contact pairs, then dispatches the resulting collision/trigger life-cycle
   * events (enter/stay/exit) for this step.
   * @param pairs Active collision pairs discovered this step (mutated in place).
   * @param joints Joints to solve during each PGS iteration and in the positional pass.
   * @param ctx Per-step configuration and dependencies.
   */
  public solve(pairs: ContactPair[], joints: Joint[], ctx: ContactSolverContext): void {
    const iterationCount = Math.max(1, ctx.solverIterations);

    const scratch: PairSolveScratch = {
      result: MathPool.acquireVector(),
      rv: MathPool.acquireVector(),
      zeroVel: MathPool.acquireVector().set(0, 0, 0),
      posCorr: MathPool.acquireVector(),
      impulse: MathPool.acquireVector(),
      vt: MathPool.acquireVector(),
      relTangent: MathPool.acquireVector(),
      impulseT: MathPool.acquireVector(),
      contactPt: MathPool.acquireVector(),
      supportA: MathPool.acquireVector(),
      supportB: MathPool.acquireVector(),
      velA: MathPool.acquireVector(),
      velB: MathPool.acquireVector(),
      rA: MathPool.acquireVector(),
      rB: MathPool.acquireVector(),
    };

    const gravStep = ctx.gravityLength * ctx.fixedTimeStep;

    try {
      this._solveIterations(pairs, joints, ctx, scratch, iterationCount, gravStep);
    } finally {
      // Event listeners may throw from dispatchEvent: never leak the pooled scratch vectors.
      MathPool.releaseVector(scratch.rB);
      MathPool.releaseVector(scratch.rA);
      MathPool.releaseVector(scratch.velB);
      MathPool.releaseVector(scratch.velA);
      MathPool.releaseVector(scratch.supportB);
      MathPool.releaseVector(scratch.supportA);
      MathPool.releaseVector(scratch.contactPt);
      MathPool.releaseVector(scratch.impulseT);
      MathPool.releaseVector(scratch.relTangent);
      MathPool.releaseVector(scratch.vt);
      MathPool.releaseVector(scratch.impulse);
      MathPool.releaseVector(scratch.posCorr);
      MathPool.releaseVector(scratch.zeroVel);
      MathPool.releaseVector(scratch.result);
      MathPool.releaseVector(scratch.rv);
    }
  }

  private _solveIterations(
    pairs: ContactPair[],
    joints: Joint[],
    ctx: ContactSolverContext,
    scratch: PairSolveScratch,
    iterationCount: number,
    gravStep: number,
  ): void {
    const events = ctx.events;

    // 1. Pre-PGS Narrow-Phase & Manifold Caching (executed exactly once per step)
    for (let i = 0; i < pairs.length; i++) {
      this._prepareManifold(pairs[i]!, ctx, scratch, gravStep);
    }

    // 2. PGS Velocity Loop (normal + friction impulses + joint velocity constraints on frozen manifolds)
    for (let iter = 0; iter < iterationCount; iter++) {
      const isForward = iter % 2 === 0;
      const start = isForward ? 0 : pairs.length - 1;
      const end = isForward ? pairs.length : -1;
      const stepDir = isForward ? 1 : -1;

      for (let i = start; i !== end; i += stepDir) {
        const pair = pairs[i]!;
        if (pair.colliding) {
          this._solvePairVelocity(pair, ctx, scratch, iter);
        }
      }

      for (let k = 0; k < joints.length; k++) {
        const joint = joints[k]!;
        if (joint.enabled && !joint.isBroken) {
          joint.solveVelocity(ctx.fixedTimeStep);
        }
      }
    }

    // 3. Post-Solve Position Pass (NGS / Baumgarte penetration separation)
    const posIterations = Math.max(1, Math.min(4, iterationCount));
    const posFactor = posIterations === 1 ? 1.0 : POSITION_BAUMGARTE;
    for (let pIter = 0; pIter < posIterations; pIter++) {
      const factor = pIter === posIterations - 1 ? 1.0 : posFactor;
      for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i]!;
        if (pair.colliding) {
          this._solvePairPosition(pair, ctx, scratch, factor);
        }
      }
    }

    // 4. Solve post-solve position projection / drift compensation for joints
    for (let k = 0; k < joints.length; k++) {
      const joint = joints[k]!;
      if (joint.enabled && !joint.isBroken) {
        joint.solvePosition();
      }
    }

    // 5. Resting contact velocity stabilization
    this._restingVelocityStabilization(pairs, ctx);

    // 6. Trigger & Collision Exit Events
    ctx.tracker.endStep(events);
  }

  /**
   * Executes narrow-phase collision detection once per pair before the PGS velocity loop,
   * freezing the contact manifold (`normal`, `depth`, `contactPt`, `rA`, `rB`, `effInvMassN`)
   * and handling trigger pairs and sleeping body wake-ups.
   */
  private _prepareManifold(
    pair: ContactPair,
    ctx: ContactSolverContext,
    s: PairSolveScratch,
    gravStep: number,
  ): void {
    const first = pair.first;
    const second = pair.second;

    const firstObj = first instanceof Object3D ? first : undefined;
    const secondObj = second instanceof Object3D ? second : undefined;

    const rbA = firstObj?.rigidBody;
    const rbB = secondObj?.rigidBody;

    const invMassA = rbA && rbA.inverseMass > 0 ? rbA.inverseMass : 0;
    const invMassB = rbB && rbB.inverseMass > 0 ? rbB.inverseMass : 0;
    const totalInvMass = invMassA + invMassB;

    if (totalInvMass <= 0) {
      pair.colliding = false;
      return;
    }

    const collisionFound = Collision.resolve(first.bounds!, second.bounds!, s.result);
    if (!collisionFound) {
      pair.colliding = false;
      return;
    }

    pair.colliding = true;
    const depth = s.result.length();
    if (depth > 0) {
      pair.depth = depth;
      pair.normal.copyFrom(s.result).scale(1.0 / depth);
    } else {
      pair.depth = 0;
      pair.normal.set(0, 0, 0);
    }

    this._wakeCheck(rbA, rbB, firstObj, secondObj, ctx, s, gravStep);

    const isTriggerA = Boolean(
      first.isTrigger || (firstObj && (firstObj.isTrigger || rbA?.isTrigger || rbA?.isSensor)),
    );
    const isTriggerB = Boolean(
      second.isTrigger || (secondObj && (secondObj.isTrigger || rbB?.isTrigger || rbB?.isSensor)),
    );
    if (isTriggerA || isTriggerB) {
      pair.colliding = false;
      this._trackTrigger(pair, ctx, firstObj, secondObj, depth);
      return;
    }

    if (depth <= 0) {
      pair.colliding = false;
      return;
    }

    const activeInvMassA = rbA && !rbA.isSleeping && rbA.inverseMass > 0 ? rbA.inverseMass : 0;
    const activeInvMassB = rbB && !rbB.isSleeping && rbB.inverseMass > 0 ? rbB.inverseMass : 0;
    const totalActiveInvMass = activeInvMassA + activeInvMassB;
    if (totalActiveInvMass <= 0) {
      pair.colliding = false;
      return;
    }

    const normal = pair.normal;
    const centerA = firstObj ? firstObj.position : first.bounds!.center;
    const centerB = secondObj ? secondObj.position : second.bounds!.center;
    const volA = first.bounds!;
    const volB = second.bounds!;

    const contactPt = (pair.contactPt ??= s.contactPt.clone());
    const rA = (pair.rA ??= s.rA.clone());
    const rB = (pair.rB ??= s.rB.clone());

    this._computeContactPoint(
      volA,
      volB,
      pair,
      centerA,
      centerB,
      contactPt,
      s.supportA,
      s.supportB,
    );

    const correctedDepth = Math.max(0, depth - PENETRATION_SLOP);
    const corrScale = correctedDepth / totalActiveInvMass;
    const projCenterAX = centerA.x + normal.x * corrScale * activeInvMassA;
    const projCenterAY = centerA.y + normal.y * corrScale * activeInvMassA;
    const projCenterAZ = centerA.z + normal.z * corrScale * activeInvMassA;
    const projCenterBX = centerB.x - normal.x * corrScale * activeInvMassB;
    const projCenterBY = centerB.y - normal.y * corrScale * activeInvMassB;
    const projCenterBZ = centerB.z - normal.z * corrScale * activeInvMassB;

    rA.set(contactPt.x - projCenterAX, contactPt.y - projCenterAY, contactPt.z - projCenterAZ);
    rB.set(contactPt.x - projCenterBX, contactPt.y - projCenterBY, contactPt.z - projCenterBZ);

    let kRotN = 0;
    if (activeInvMassA > 0 && rbA && firstObj) {
      kRotN += this._math.effectiveInvMass(
        rbA,
        firstObj.quaternion ?? firstObj.rotation,
        rA,
        normal,
      );
    }
    if (activeInvMassB > 0 && rbB && secondObj) {
      kRotN += this._math.effectiveInvMass(
        rbB,
        secondObj.quaternion ?? secondObj.rotation,
        rB,
        normal,
      );
    }
    pair.effInvMassN = totalActiveInvMass + kRotN;

    const key = pairKey(pair.idA, pair.idB);
    const prevState = ctx.tracker.getPreviousCollisionState(key);
    if (prevState && (prevState.accNormalImpulse > 0 || prevState.accFriction.lengthSq() > 1e-8)) {
      const normalAlignment = normal.dot(prevState.normal);
      if (normalAlignment > 0.8) {
        const WARM_START_RATIO = 0.85;
        const warmNormal = prevState.accNormalImpulse * WARM_START_RATIO;
        pair.accNormalImpulse = warmNormal;
        pair.accFriction.copyFrom(prevState.accFriction).scale(WARM_START_RATIO);

        const canWarmStartA = invMassA > 0 && rbA && firstObj && !rbA.isSleeping;
        const canWarmStartB = invMassB > 0 && rbB && secondObj && !rbB.isSleeping;

        if (
          (canWarmStartA || canWarmStartB) &&
          (warmNormal > 0 || pair.accFriction.lengthSq() > 1e-12)
        ) {
          s.impulse.set(
            normal.x * warmNormal + pair.accFriction.x,
            normal.y * warmNormal + pair.accFriction.y,
            normal.z * warmNormal + pair.accFriction.z,
          );
          if (canWarmStartA) {
            this._math.applyImpulseAtPoint(
              rbA,
              firstObj.quaternion ?? firstObj.rotation,
              s.impulse,
              rA,
            );
          }
          if (canWarmStartB) {
            s.impulse.scale(-1);
            this._math.applyImpulseAtPoint(
              rbB,
              secondObj.quaternion ?? secondObj.rotation,
              s.impulse,
              rB,
            );
          }
        }
      } else {
        pair.accNormalImpulse = 0;
        pair.accFriction.set(0, 0, 0);
      }
    } else {
      pair.accNormalImpulse = 0;
      pair.accFriction.set(0, 0, 0);
    }
  }

  /**
   * Post-solve position correction pass (Baumgarte / NGS separation down to PENETRATION_SLOP).
   */
  private _solvePairPosition(
    pair: ContactPair,
    ctx: ContactSolverContext,
    s: PairSolveScratch,
    factor: number,
  ): void {
    const first = pair.first;
    const second = pair.second;
    const firstObj = first instanceof Object3D ? first : undefined;
    const secondObj = second instanceof Object3D ? second : undefined;
    const rbA = firstObj?.rigidBody;
    const rbB = secondObj?.rigidBody;
    const sleepA = rbA?.isSleeping === true;
    const sleepB = rbB?.isSleeping === true;
    if ((sleepA || !rbA) && (sleepB || !rbB)) return;

    const invMassA = rbA && !sleepA && rbA.inverseMass > 0 ? rbA.inverseMass : 0;
    const invMassB = rbB && !sleepB && rbB.inverseMass > 0 ? rbB.inverseMass : 0;
    const totalInvMass = invMassA + invMassB;
    if (totalInvMass <= 0) return;

    if (!Collision.resolve(first.bounds!, second.bounds!, s.result)) {
      return;
    }
    const currentDepth = s.result.length();
    if (currentDepth <= 1e-6) return;
    const invCurrentDepth = 1 / currentDepth;
    const normX = s.result.x * invCurrentDepth;
    const normY = s.result.y * invCurrentDepth;
    const normZ = s.result.z * invCurrentDepth;

    const rawCorrected = (currentDepth - PENETRATION_SLOP) * factor;
    const correctedDepth = Math.min(0.2, Math.max(0, rawCorrected));
    if (correctedDepth > 0) {
      const correction = correctedDepth / totalInvMass;
      if (invMassA > 0 && firstObj) {
        s.posCorr.set(
          normX * correction * invMassA,
          normY * correction * invMassA,
          normZ * correction * invMassA,
        );
        ctx.syncTransform(firstObj, s.posCorr);
      }
      if (invMassB > 0 && secondObj) {
        s.posCorr.set(
          -normX * correction * invMassB,
          -normY * correction * invMassB,
          -normZ * correction * invMassB,
        );
        ctx.syncTransform(secondObj, s.posCorr);
      }
      pair.normal.set(normX, normY, normZ);
    }
  }

  /**
   * Solves velocity and friction impulses for one cached contact manifold during a PGS iteration.
   */
  private _solvePairVelocity(
    pair: ContactPair,
    ctx: ContactSolverContext,
    s: PairSolveScratch,
    iter: number,
  ): void {
    const first = pair.first;
    const second = pair.second;
    const firstObj = first instanceof Object3D ? first : undefined;
    const secondObj = second instanceof Object3D ? second : undefined;
    const rbA = firstObj?.rigidBody;
    const rbB = secondObj?.rigidBody;

    const sleepA = rbA?.isSleeping === true;
    const sleepB = rbB?.isSleeping === true;
    if ((sleepA || !rbA) && (sleepB || !rbB)) {
      return;
    }

    const invMassA = rbA && !sleepA && rbA.inverseMass > 0 ? rbA.inverseMass : 0;
    const invMassB = rbB && !sleepB && rbB.inverseMass > 0 ? rbB.inverseMass : 0;

    this._resolveContactImpulse(
      pair,
      ctx,
      s,
      firstObj,
      secondObj,
      rbA,
      rbB,
      invMassA,
      invMassB,
      iter,
    );
  }

  /** Wake-up check for a sleeping body touched by an active moving body (first solver iteration only). */
  private _wakeCheck(
    rbA: RigidBody | undefined,
    rbB: RigidBody | undefined,
    firstObj: Object3D | undefined,
    secondObj: Object3D | undefined,
    ctx: ContactSolverContext,
    s: PairSolveScratch,
    gravStep: number,
  ): void {
    const events = ctx.events;
    const curVelA = rbA ? rbA.velocity : s.zeroVel;
    const curVelB = rbB ? rbB.velocity : s.zeroVel;
    const gravFloorSq = gravStep * gravStep * 1.44;
    const moveThreshSqA = Math.max(
      rbA ? rbA.sleepLinearThreshold * rbA.sleepLinearThreshold : 0.0025,
      gravFloorSq,
    );
    const moveThreshSqB = Math.max(
      rbB ? rbB.sleepLinearThreshold * rbB.sleepLinearThreshold : 0.0025,
      gravFloorSq,
    );
    const isMovingA =
      rbA !== undefined &&
      !rbA.isSleeping &&
      (curVelA.lengthSq() > moveThreshSqA || curVelA.x * curVelA.x + curVelA.z * curVelA.z > 1e-4);
    const isMovingB =
      rbB !== undefined &&
      !rbB.isSleeping &&
      (curVelB.lengthSq() > moveThreshSqB || curVelB.x * curVelB.x + curVelB.z * curVelB.z > 1e-4);

    if (rbA && rbA.isSleeping && isMovingB) {
      rbA.wakeUp();
      events.dispatchEvent("physics:wakeup", { object: firstObj });
    }
    if (rbB && rbB.isSleeping && isMovingA) {
      rbB.wakeUp();
      events.dispatchEvent("physics:wakeup", { object: secondObj });
    }
  }

  /**
   * Trigger bookkeeping + event dispatch for a colliding trigger pair (first iteration only).
   * Event payload `normal` is the pooled pair vector: valid only during the listener call, copy it
   * (`normal.clone()`) to keep it.
   */
  private _trackTrigger(
    pair: ContactPair,
    ctx: ContactSolverContext,
    firstObj: Object3D | undefined,
    secondObj: Object3D | undefined,
    depth: number,
  ): void {
    const events = ctx.events;
    const key = pairKey(pair.idA, pair.idB);
    const state = ctx.tracker.trackTrigger(key);
    const wasPresent = state.wasPresent;
    state.objectA = (firstObj ?? secondObj)!;
    state.objectB = firstObj ? pair.second : pair.first;
    state.normal.copyFrom(pair.normal);
    state.depth = depth;

    if (!wasPresent) {
      events.dispatchEvent("physics:trigger-enter", {
        objectA: state.objectA,
        objectB: state.objectB,
        normal: pair.normal,
        depth: depth,
      });
    } else {
      events.dispatchEvent("physics:trigger-stay", {
        objectA: state.objectA,
        objectB: state.objectB,
        normal: pair.normal,
        depth: depth,
      });
    }

    events.dispatchEvent("physics:trigger", {
      objectA: state.objectA,
      objectB: state.objectB,
      normal: pair.normal,
      depth: depth,
    });
    events.dispatchEvent("physics:collision", {
      objectA: state.objectA,
      objectB: state.objectB,
      normal: pair.normal,
      depth: depth,
      impulse: 0,
    });
  }

  /**
   * Normal and Coulomb-friction impulse resolution for a colliding pair, with a physically
   * correct angular response computed through the body's world-rotated inertia.
   */
  private _resolveContactImpulse(
    pair: ContactPair,
    ctx: ContactSolverContext,
    s: PairSolveScratch,
    firstObj: Object3D | undefined,
    secondObj: Object3D | undefined,
    rbA: RigidBody | undefined,
    rbB: RigidBody | undefined,
    invMassA: number,
    invMassB: number,
    iter: number,
  ): void {
    const events = ctx.events;
    const first = pair.first;
    const second = pair.second;
    const normal = pair.normal;

    const rA = pair.rA!;
    const rB = pair.rB!;
    s.rA.copyFrom(rA);
    s.rB.copyFrom(rB);

    // Contact-point velocities: v_contact = v + ω x r
    if (invMassA > 0 && rbA) {
      this._math.pointVelocity(rbA, s.rA, s.velA);
    } else {
      s.velA.copyFrom(s.zeroVel);
    }
    if (invMassB > 0 && rbB) {
      this._math.pointVelocity(rbB, s.rB, s.velB);
    } else {
      s.velB.copyFrom(s.zeroVel);
    }

    s.rv.copyFrom(s.velA).sub(s.velB);
    const velAlongNormal = s.rv.dot(normal);

    const effInvMassN = pair.effInvMassN!;

    // 2. Velocity resolution: accumulated normal impulse (projected Gauss-Seidel). The running
    //    sum is clamped to >= 0 (contacts push, never pull) while each iteration may *reduce*
    //    an earlier overshoot, so the SOR factor cannot inject energy.
    if (iter === 0) {
      let bounce = 0;
      const restSlop = -Math.max(0.5, ctx.gravityLength * ctx.fixedTimeStep * 2.0);
      if (velAlongNormal <= restSlop) {
        const restA = rbA
          ? rbA.restitution
          : first instanceof StaticCollider
            ? first.restitution
            : 0.2;
        const restB = rbB
          ? rbB.restitution
          : second instanceof StaticCollider
            ? second.restitution
            : 0.2;
        bounce = -Math.min(restA, restB) * velAlongNormal;
      }
      pair.bounceTarget = bounce;
    }

    if (effInvMassN > 0) {
      const relaxation = 1.0;
      const delta = ((pair.bounceTarget - velAlongNormal) / effInvMassN) * relaxation;
      const newAcc = Math.max(0, pair.accNormalImpulse + delta);
      const applied = newAcc - pair.accNormalImpulse;
      pair.accNormalImpulse = newAcc;
      if (applied !== 0) {
        s.impulse.copyFrom(normal).scale(applied);
        if (invMassA > 0 && rbA && firstObj) {
          this._math.applyImpulseAtPoint(
            rbA,
            firstObj.quaternion ?? firstObj.rotation,
            s.impulse,
            s.rA,
          );
        }
        if (invMassB > 0 && rbB && secondObj) {
          s.impulse.scale(-1);
          this._math.applyImpulseAtPoint(
            rbB,
            secondObj.quaternion ?? secondObj.rotation,
            s.impulse,
            s.rB,
          );
        }
      }
    }
    const jMag = pair.accNormalImpulse;

    // 3. Coulomb friction: the accumulated tangential impulse stays inside the cone
    //    |jT| <= mu * (accumulated normal impulse), independent of this iteration's increment.
    if (invMassA > 0 && rbA) {
      this._math.pointVelocity(rbA, s.rA, s.velA);
    } else {
      s.velA.copyFrom(s.zeroVel);
    }
    if (invMassB > 0 && rbB) {
      this._math.pointVelocity(rbB, s.rB, s.velB);
    } else {
      s.velB.copyFrom(s.zeroVel);
    }

    s.rv.copyFrom(s.velA).sub(s.velB);

    const vNormal = s.rv.dot(normal);
    s.vt.copyFrom(normal).scale(vNormal);
    s.relTangent.copyFrom(s.rv).sub(s.vt);
    const vtSpeed = s.relTangent.length();

    if (vtSpeed > 1e-4 && jMag > 0) {
      const frictA = rbA ? rbA.friction : first instanceof StaticCollider ? first.friction : 0.5;
      const frictB = rbB ? rbB.friction : second instanceof StaticCollider ? second.friction : 0.5;
      const mu = Math.sqrt(Math.max(0, frictA) * Math.max(0, frictB));

      const tDirX = s.relTangent.x / vtSpeed;
      const tDirY = s.relTangent.y / vtSpeed;
      const tDirZ = s.relTangent.z / vtSpeed;
      s.relTangent.set(tDirX, tDirY, tDirZ);

      let kRotT = 0;
      if (invMassA > 0 && rbA && firstObj) {
        kRotT += this._math.effectiveInvMass(
          rbA,
          firstObj.quaternion ?? firstObj.rotation,
          s.rA,
          s.relTangent,
        );
      }
      if (invMassB > 0 && rbB && secondObj) {
        kRotT += this._math.effectiveInvMass(
          rbB,
          secondObj.quaternion ?? secondObj.rotation,
          s.rB,
          s.relTangent,
        );
      }

      const effInvMassT = invMassA + invMassB + kRotT;
      if (effInvMassT > 0) {
        const idealFrictionImpulse = vtSpeed / effInvMassT;
        // candidate = accFriction - t * ideal  (impulse opposes the sliding direction)
        const acc = pair.accFriction;
        const cx = acc.x - tDirX * idealFrictionImpulse;
        const cy = acc.y - tDirY * idealFrictionImpulse;
        const cz = acc.z - tDirZ * idealFrictionImpulse;
        const cLen = Math.sqrt(cx * cx + cy * cy + cz * cz);
        const maxF = mu * jMag;
        const k = cLen > maxF && cLen > 0 ? maxF / cLen : 1;
        // Impulse applied now = clamped candidate - previous accumulation.
        s.impulseT.set(cx * k - acc.x, cy * k - acc.y, cz * k - acc.z);
        acc.set(cx * k, cy * k, cz * k);
        if (s.impulseT.lengthSq() > 1e-16) {
          if (invMassA > 0 && rbA && firstObj) {
            this._math.applyImpulseAtPoint(
              rbA,
              firstObj.quaternion ?? firstObj.rotation,
              s.impulseT,
              s.rA,
            );
          }
          if (invMassB > 0 && rbB && secondObj) {
            s.impulseT.scale(-1);
            this._math.applyImpulseAtPoint(
              rbB,
              secondObj.quaternion ?? secondObj.rotation,
              s.impulseT,
              s.rB,
            );
          }
        }
      }
    }

    // 4. Record accumulated impulse into tracker for next-frame warm starting & event dispatch.
    if (pair.colliding) {
      const key = pairKey(pair.idA, pair.idB);
      const state = ctx.tracker.trackCollision(key);
      state.accNormalImpulse = pair.accNormalImpulse;
      if (pair.accNormalImpulse > 0) {
        state.accFriction.copyFrom(pair.accFriction);
      } else {
        state.accFriction.set(0, 0, 0);
      }
      state.normal.copyFrom(normal);
      state.depth = pair.depth;
      state.impulse = jMag;

      if (iter === 0 && (velAlongNormal < 0 || pair.depth > 0)) {
        const wasPresent = state.wasPresent;
        state.objectA = (firstObj ?? secondObj)!;
        state.objectB = firstObj ? second : first;

        if (!wasPresent) {
          events.dispatchEvent("physics:collision-enter", {
            objectA: state.objectA,
            objectB: state.objectB,
            normal: normal,
            depth: pair.depth,
            impulse: jMag,
          });
        } else {
          events.dispatchEvent("physics:collision-stay", {
            objectA: state.objectA,
            objectB: state.objectB,
            normal: normal,
            depth: pair.depth,
            impulse: jMag,
          });
        }

        events.dispatchEvent("physics:collision", {
          objectA: state.objectA,
          objectB: state.objectB,
          normal: normal,
          depth: pair.depth,
          impulse: jMag,
        });
      }
    }
  }

  /** Contact-point heuristic for accurate lever arms (exact for sphere/box, midpoint otherwise). */
  private _computeContactPoint(
    volA: BoundingVolume,
    volB: BoundingVolume,
    pair: ContactPair,
    centerA: Vector3D,
    centerB: Vector3D,
    contactPt: Vector3D,
    supportA: Vector3D,
    supportB: Vector3D,
  ): void {
    const normal = pair.normal;

    if (volA.type === BoundingType.SPHERE && volB.type === BoundingType.SPHERE) {
      const rA = volA.radius;
      contactPt.set(
        centerA.x - normal.x * (rA - pair.depth * 0.5),
        centerA.y - normal.y * (rA - pair.depth * 0.5),
        centerA.z - normal.z * (rA - pair.depth * 0.5),
      );
    } else if (volA.type === BoundingType.SPHERE && volB.type === BoundingType.BOX) {
      const boxB = volB;
      contactPt.set(
        Math.max(boxB.min.x, Math.min(centerA.x, boxB.max.x)),
        Math.max(boxB.min.y, Math.min(centerA.y, boxB.max.y)),
        Math.max(boxB.min.z, Math.min(centerA.z, boxB.max.z)),
      );
    } else if (volA.type === BoundingType.BOX && volB.type === BoundingType.SPHERE) {
      const boxA = volA;
      contactPt.set(
        Math.max(boxA.min.x, Math.min(centerB.x, boxA.max.x)),
        Math.max(boxA.min.y, Math.min(centerB.y, boxA.max.y)),
        Math.max(boxA.min.z, Math.min(centerB.z, boxA.max.z)),
      );
    } else if (volA.type === BoundingType.BOX && volB.type === BoundingType.BOX) {
      const boxA = volA;
      const boxB = volB;
      contactPt.set(
        (Math.max(boxA.min.x, boxB.min.x) + Math.min(boxA.max.x, boxB.max.x)) * 0.5,
        (Math.max(boxA.min.y, boxB.min.y) + Math.min(boxA.max.y, boxB.max.y)) * 0.5,
        (Math.max(boxA.min.z, boxB.min.z) + Math.min(boxA.max.z, boxB.max.z)) * 0.5,
      );
    } else if (volA.type === BoundingType.SPHERE) {
      const rA = volA.radius;
      contactPt.set(
        centerA.x - normal.x * (rA - pair.depth * 0.5),
        centerA.y - normal.y * (rA - pair.depth * 0.5),
        centerA.z - normal.z * (rA - pair.depth * 0.5),
      );
    } else if (volB.type === BoundingType.SPHERE) {
      const rB = volB.radius;
      contactPt.set(
        centerB.x + normal.x * (rB - pair.depth * 0.5),
        centerB.y + normal.y * (rB - pair.depth * 0.5),
        centerB.z + normal.z * (rB - pair.depth * 0.5),
      );
    } else {
      // OBB / hull / mixed polytope pairs: each body's deepest feature (the vertices furthest
      // towards the other body) is averaged, and the more compact of the two wins. The midpoint
      // of the two centres is useless here: with a small crate on a large floor it lies metres
      // away from the contact and the resulting lever arm spins the crate for no reason.
      const spreadA = this._supportCentroid(volA, -normal.x, -normal.y, -normal.z, supportA);
      const spreadB = this._supportCentroid(volB, normal.x, normal.y, normal.z, supportB);
      if (spreadA >= 0 && (spreadB < 0 || spreadA <= spreadB)) {
        contactPt.copyFrom(supportA);
      } else if (spreadB >= 0) {
        contactPt.copyFrom(supportB);
      } else {
        contactPt.set(
          (centerA.x + centerB.x) * 0.5,
          (centerA.y + centerB.y) * 0.5,
          (centerA.z + centerB.z) * 0.5,
        );
      }
    }
  }

  /**
   * Writes the centroid of `vol`'s vertices that lie furthest along `(dx, dy, dz)` (a face
   * contributes its whole corner set, an edge two vertices, a corner one) into `out` and returns
   * how far those vertices spread around it, or -1 if `vol` has no vertex representation.
   */
  private _supportCentroid(
    vol: BoundingVolume,
    dx: number,
    dy: number,
    dz: number,
    out: Vector3D,
  ): number {
    let vertices: readonly Vector3D[];
    if (vol.type === BoundingType.BOX) {
      vertices = CollisionHullSolver.boxAsHull(vol).vertices;
    } else if (vol.type === BoundingType.OBB) {
      vertices = CollisionHullSolver.obbAsHull(vol).vertices;
    } else if (vol.type === BoundingType.HULL) {
      vertices = vol.vertices;
    } else {
      return -1;
    }

    if (vertices.length === 0) return -1;

    let best = -Infinity;
    for (const v of vertices) {
      const d = v.x * dx + v.y * dy + v.z * dz;
      if (d > best) best = d;
    }
    const tolerance = 1e-3;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let count = 0;
    for (const v of vertices) {
      if (v.x * dx + v.y * dy + v.z * dz >= best - tolerance) {
        sx += v.x;
        sy += v.y;
        sz += v.z;
        count++;
      }
    }
    if (count === 0) return -1;
    out.set(sx / count, sy / count, sz / count);

    let spreadSq = 0;
    for (const v of vertices) {
      if (v.x * dx + v.y * dy + v.z * dz >= best - tolerance) {
        spreadSq = Math.max(spreadSq, v.distanceToSq(out));
      }
    }
    return Math.sqrt(spreadSq);
  }

  /** Resting-contact velocity stabilization: clamp small discrete gravity drift on settled bodies relative to support. */
  private _restingVelocityStabilization(pairs: ContactPair[], ctx: ContactSolverContext): void {
    const gravitySpeed = ctx.gravityLength * ctx.fixedTimeStep;
    const restThresholdSq = gravitySpeed * gravitySpeed * 1.5;

    for (let i = 0; i < pairs.length; i++) {
      const pair = pairs[i]!;
      if (!pair.colliding) continue;

      const firstObj = pair.first instanceof Object3D ? pair.first : undefined;
      const secondObj = pair.second instanceof Object3D ? pair.second : undefined;
      const rbA = firstObj?.rigidBody;
      const rbB = secondObj?.rigidBody;

      const isAStaticOrSleeping = !rbA || rbA.inverseMass === 0 || rbA.isSleeping;
      const isBStaticOrSleeping = !rbB || rbB.inverseMass === 0 || rbB.isSleeping;

      // Only stabilize when supported by a static, kinematic, or sleeping body
      if (!isAStaticOrSleeping && isBStaticOrSleeping) {
        // Body A is dynamic, supported by B
        const vBx = rbB ? rbB.velocity.x : 0;
        const vBy = rbB ? rbB.velocity.y : 0;
        const vBz = rbB ? rbB.velocity.z : 0;

        const relVx = rbA.velocity.x - vBx;
        const relVy = rbA.velocity.y - vBy;
        const relVz = rbA.velocity.z - vBz;
        const relLenSq = relVx * relVx + relVy * relVy + relVz * relVz;

        if (relLenSq < restThresholdSq) {
          const relVDotN = relVx * pair.normal.x + relVy * pair.normal.y + relVz * pair.normal.z;
          if (Math.abs(relVDotN) < gravitySpeed * 1.2) {
            rbA.velocity.x -= pair.normal.x * relVDotN;
            rbA.velocity.y -= pair.normal.y * relVDotN;
            rbA.velocity.z -= pair.normal.z * relVDotN;
          }
        }
      } else if (isAStaticOrSleeping && !isBStaticOrSleeping) {
        // Body B is dynamic, supported by A
        const vAx = rbA ? rbA.velocity.x : 0;
        const vAy = rbA ? rbA.velocity.y : 0;
        const vAz = rbA ? rbA.velocity.z : 0;

        const relVx = rbB.velocity.x - vAx;
        const relVy = rbB.velocity.y - vAy;
        const relVz = rbB.velocity.z - vAz;
        const relLenSq = relVx * relVx + relVy * relVy + relVz * relVz;

        if (relLenSq < restThresholdSq) {
          const relVDotN = relVx * pair.normal.x + relVy * pair.normal.y + relVz * pair.normal.z;
          if (Math.abs(relVDotN) < gravitySpeed * 1.2) {
            rbB.velocity.x -= pair.normal.x * relVDotN;
            rbB.velocity.y -= pair.normal.y * relVDotN;
            rbB.velocity.z -= pair.normal.z * relVDotN;
          }
        }
      }
    }
  }
}
