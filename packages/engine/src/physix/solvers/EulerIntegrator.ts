import type { Object3D } from "../../core/Object3D.js";
import type { Vector3D } from "../../math/index.js";
import { MathPool } from "../../math/index.js";
import { sharedRigidBodyMath } from "../RigidBodyMath.js";

/**
 * Reference physics tick (60 Hz) used to scale legacy per-step damping factors `< 1` when
 * `referenceDt` is explicitly supplied, while keeping raw direct calls backwards-compatible.
 */
const DEFAULT_DAMPING_REF_DT = 1 / 60;

function computeStepDamping(dampingFactor: number, dt: number, referenceDt?: number): number {
  if (dampingFactor >= 1 || dampingFactor <= 0) {
    return dampingFactor;
  }
  if (referenceDt === undefined || Math.abs(dt - referenceDt) <= 1e-9 || referenceDt <= 0) {
    return dampingFactor;
  }
  return Math.pow(dampingFactor, dt / referenceDt);
}

/**
 * Numerical integration solver implementing Semi-Implicit Euler equations for linear and angular dynamics.
 */
export class EulerIntegrator {
  /**
   * Integrates linear forces, acceleration, and velocity, returning the computed positional displacement.
   * @param obj Target Object3D.
   * @param gravity Global gravity vector.
   * @param fluidLinearDrag Damping multiplier from fluid submersion (1.0 = no fluid).
   * @param dt Substep delta time in seconds.
   * @param outDeltaP Output vector receiving the computed position displacement (v * dt).
   * @param referenceDt Optional reference timestep (defaults to `1 / 60` when scaling across substeps) for timestep-independent damping.
   */
  public static integrateVelocity(
    obj: Object3D,
    gravity: Vector3D,
    fluidLinearDrag: number,
    dt: number,
    outDeltaP: Vector3D,
    referenceDt?: number,
  ): void {
    const rb = obj.rigidBody!;

    // acceleration = (forces / mass) + gravity
    rb.acceleration.x = rb.forces.x * rb.inverseMass + gravity.x;
    rb.acceleration.y = rb.forces.y * rb.inverseMass + gravity.y;
    rb.acceleration.z = rb.forces.z * rb.inverseMass + gravity.z;

    // v = v + a * dt
    rb.velocity.x += rb.acceleration.x * dt;
    rb.velocity.y += rb.acceleration.y * dt;
    rb.velocity.z += rb.acceleration.z * dt;

    // Apply linear and fluid damping
    const rawDamping = rb.linearDamping * fluidLinearDrag;
    const damping = computeStepDamping(rawDamping, dt, referenceDt);
    rb.velocity.x *= damping;
    rb.velocity.y *= damping;
    rb.velocity.z *= damping;

    // deltaP = v * dt
    outDeltaP.x = rb.velocity.x * dt;
    outDeltaP.y = rb.velocity.y * dt;
    outDeltaP.z = rb.velocity.z * dt;
  }

  /**
   * Applies positional displacement to the target Object3D.
   * @param obj Target Object3D.
   * @param deltaP Displacement vector.
   */
  public static applyDisplacement(obj: Object3D, deltaP: Vector3D): void {
    obj.position.x += deltaP.x;
    obj.position.y += deltaP.y;
    obj.position.z += deltaP.z;
  }

  /**
   * Integrates torque, angular acceleration, angular velocity, and updates object rotation.
   * @param obj Target Object3D.
   * @param fluidAngularDrag Damping multiplier from fluid submersion (1.0 = no fluid).
   * @param dt Substep delta time in seconds.
   * @param referenceDt Optional reference timestep for timestep-independent damping.
   */
  public static integrateAngular(
    obj: Object3D,
    fluidAngularDrag: number,
    dt: number,
    referenceDt?: number,
  ): void {
    const rb = obj.rigidBody!;

    // angularAcceleration = R * I^-1 * R^T * torque (world-space inverse inertia tensor)
    sharedRigidBodyMath.applyInvInertiaWorld(
      rb,
      obj.quaternion ?? obj.rotation,
      rb.torque,
      rb.angularAcceleration,
    );

    // w = w + alpha * dt
    rb.angularVelocity.x += rb.angularAcceleration.x * dt;
    rb.angularVelocity.y += rb.angularAcceleration.y * dt;
    rb.angularVelocity.z += rb.angularAcceleration.z * dt;

    // Erin Catto implicit gyroscopic damping for asymmetric bodies, row-scaled by I^-1
    // so diag(J_norm) == 1 and det(J_norm) ~ 1 regardless of body mass/scale.
    const Ix = rb.inertiaTensor.x;
    const Iy = rb.inertiaTensor.y;
    const Iz = rb.inertiaTensor.z;
    const invIx = rb.inverseInertiaTensor.x;
    const invIy = rb.inverseInertiaTensor.y;
    const invIz = rb.inverseInertiaTensor.z;
    const maxI = Math.max(Ix, Iy, Iz);
    const isAnisotropic =
      maxI > 0 &&
      invIx > 0 &&
      invIy > 0 &&
      invIz > 0 &&
      (Math.abs(Ix - Iy) > 1e-5 * maxI || Math.abs(Iy - Iz) > 1e-5 * maxI);

    if (isAnisotropic) {
      let qx: number;
      let qy: number;
      let qz: number;
      let qw: number;
      if (obj.quaternion) {
        qx = obj.quaternion.x;
        qy = obj.quaternion.y;
        qz = obj.quaternion.z;
        qw = obj.quaternion.w;
      } else {
        const scratchQ = MathPool.acquireQuaternion();
        scratchQ.setFromEuler(obj.rotation);
        qx = scratchQ.x;
        qy = scratchQ.y;
        qz = scratchQ.z;
        qw = scratchQ.w;
        MathPool.releaseQuaternion(scratchQ);
      }

      // Rotate w from world to body frame: w_body = q^* * w_world * q
      const tx = 2 * (qz * rb.angularVelocity.y - qy * rb.angularVelocity.z);
      const ty = 2 * (qx * rb.angularVelocity.z - qz * rb.angularVelocity.x);
      const tz = 2 * (qy * rb.angularVelocity.x - qx * rb.angularVelocity.y);
      const bx = rb.angularVelocity.x + qw * tx + (qz * ty - qy * tz);
      const by = rb.angularVelocity.y + qw * ty + (qx * tz - qz * tx);
      const bz = rb.angularVelocity.z + qw * tz + (qy * tx - qx * ty);

      // Row-scaled residual: I^-1 * (-dt * (w x (I w)))
      const kx = (Iz - Iy) * invIx;
      const ky = (Ix - Iz) * invIy;
      const kz = (Iy - Ix) * invIz;
      const rhsX = -dt * kx * by * bz;
      const rhsY = -dt * ky * bz * bx;
      const rhsZ = -dt * kz * bx * by;

      if (Math.abs(rhsX) + Math.abs(rhsY) + Math.abs(rhsZ) > 1e-12) {
        // Row-scaled Jacobian J_norm = I^-1 * (I + dt * d/dw(w x Iw)), diagonal entries are 1
        const m01 = dt * kx * bz;
        const m02 = dt * kx * by;
        const m10 = dt * ky * bz;
        const m12 = dt * ky * bx;
        const m20 = dt * kz * by;
        const m21 = dt * kz * bx;

        const c00 = 1 - m12 * m21;
        const c01 = m12 * m20 - m10;
        const c02 = m10 * m21 - m20;
        const det = c00 + m01 * c01 + m02 * c02;

        if (Math.abs(det) > 1e-6) {
          const invDet = 1 / det;
          const deltaBx =
            (c00 * rhsX + (m02 * m21 - m01) * rhsY + (m01 * m12 - m02) * rhsZ) * invDet;
          const deltaBy = (c01 * rhsX + (1 - m02 * m20) * rhsY + (m02 * m10 - m12) * rhsZ) * invDet;
          const deltaBz = (c02 * rhsX + (m01 * m20 - m21) * rhsY + (1 - m01 * m10) * rhsZ) * invDet;

          let newBx = bx + deltaBx;
          let newBy = by + deltaBy;
          let newBz = bz + deltaBz;

          // Enforce rotational kinetic energy monotonicity (E_new <= E_old) if Newton overshoots
          const twoEOld = Ix * bx * bx + Iy * by * by + Iz * bz * bz;
          const twoENew = Ix * newBx * newBx + Iy * newBy * newBy + Iz * newBz * newBz;
          if (twoENew > twoEOld && twoENew > 0) {
            const energyScale = Math.sqrt(twoEOld / twoENew);
            newBx *= energyScale;
            newBy *= energyScale;
            newBz *= energyScale;
          }

          // Rotate new w_body back to world frame: w_world = q * w_body * q^*
          const rx = 2 * (qy * newBz - qz * newBy);
          const ry = 2 * (qz * newBx - qx * newBz);
          const rz = 2 * (qx * newBy - qy * newBx);
          rb.angularVelocity.x = newBx + qw * rx + (qy * rz - qz * ry);
          rb.angularVelocity.y = newBy + qw * ry + (qz * rx - qx * rz);
          rb.angularVelocity.z = newBz + qw * rz + (qx * ry - qy * rx);
        }
      }
    }

    // Apply angular damping
    const rawDamping = rb.angularDamping * fluidAngularDrag;
    const damping = computeStepDamping(rawDamping, dt, referenceDt);
    rb.angularVelocity.x *= damping;
    rb.angularVelocity.y *= damping;
    rb.angularVelocity.z *= damping;

    const wx = rb.angularVelocity.x;
    const wy = rb.angularVelocity.y;
    const wz = rb.angularVelocity.z;
    const wLengthSq = wx * wx + wy * wy + wz * wz;

    if (wLengthSq > 1e-12) {
      const wLength = Math.sqrt(wLengthSq);
      const halfAngle = wLength * dt * 0.5;
      const s = Math.sin(halfAngle) / wLength;

      const deltaQ = MathPool.acquireQuaternion();
      deltaQ.set(wx * s, wy * s, wz * s, Math.cos(halfAngle));

      if (obj.quaternion) {
        obj.quaternion.premultiply(deltaQ).normalize();
      } else {
        const currentQ = MathPool.acquireQuaternion();
        currentQ.setFromEuler(obj.rotation).premultiply(deltaQ).normalize();
        currentQ.toEuler(obj.rotation);
        MathPool.releaseQuaternion(currentQ);
      }

      MathPool.releaseQuaternion(deltaQ);
    }
  }

  /**
   * Converts a 60 Hz damping factor to the effective multiplier for an arbitrary timestep `dt`
   * so decay over wall-clock time remains invariant across `fixedTimeStep` configurations.
   */
  public static getTimestepIndependentDamping(
    dampingAt60Hz: number,
    dt: number,
    referenceDt: number = DEFAULT_DAMPING_REF_DT,
  ): number {
    return computeStepDamping(dampingAt60Hz, dt, referenceDt);
  }

  /**
   * Computes the render-interpolated (blend) pose between previous and current physics state,
   * WITHOUT mutating `obj` (window: after `interpolateTransform`/`applyRenderInterpolation` runs,
   * `position`/`rotation` hold the DISCRETE simulated pose while only `worldMatrix` is blended --
   * this read-out is the honest way to obtain the blend pose for camera-follow consumers, S3
   * DP-2A). Pure scratch math into caller-provided vectors: zero allocation.
   * @param obj The tracked rigid body.
   * @param alpha Interpolation alpha in [0,1); must equal the accumulator's `interpolationAlpha`.
   * @param truePos Out: copy of `obj.position` (discrete true pose).
   * @param trueRot Out: copy of `obj.rotation` (discrete true pose).
   * @param blendPos Out: lerp(prevPosition, truePos, alpha) - the render pose.
   * @param blendRot Out: quaternion slerp of prevRotation toward trueRot converted to Euler.
   */
  public static computeInterpolatedPose(
    obj: Object3D,
    alpha: number,
    truePos: Vector3D,
    trueRot: Vector3D,
    blendPos: Vector3D,
    blendRot: Vector3D,
  ): void {
    const rb = obj.rigidBody!;

    truePos.copyFrom(obj.position);
    if (obj.quaternion) {
      obj.quaternion.toEuler(trueRot);
    } else {
      trueRot.copyFrom(obj.rotation);
    }

    blendPos.copyFrom(rb.prevPosition).lerp(truePos, alpha);

    const prevQ = MathPool.acquireQuaternion();
    if (obj.quaternion && rb.hasPrevQuaternion) {
      prevQ.copyFrom(rb.prevQuaternion);
    } else {
      prevQ.setFromEuler(rb.prevRotation);
    }
    const currQ = MathPool.acquireQuaternion();
    if (obj.quaternion) {
      currQ.copyFrom(obj.quaternion);
    } else {
      currQ.setFromEuler(trueRot);
    }
    prevQ.slerp(currQ, alpha).toEuler(blendRot);
    MathPool.releaseQuaternion(currQ);
    MathPool.releaseQuaternion(prevQ);
  }

  /**
   * Applies render-interpolation between previous and current physics state.
   *
   * WINDOW (S3 DP-2A): after this returns, `obj.position`/`obj.rotation` (and `obj.quaternion`)
   * are RESTORED to the discrete simulated pose, while `obj.worldMatrix` carries the blended
   * render pose. This is deliberate -- the simulated state must stay exact for the next physics
   * step. Any consumer that reads a body's pose for RENDERING purposes (camera-follow, spline
   * tools, gizmos) must read the blend pose via
   * `PhysicsSystem.getInterpolatedPosition()`/`EulerIntegrator.computeInterpolatedPose()` inside
   * the interpolate-then-render window of the frame instead of `obj.position`, or it will see the
   * discrete pose while the body is drawn at the blend pose (1-frame-style jitter on high-Hz
   * displays, baggage of M2).
   */
  public static interpolateTransform(
    obj: Object3D,
    alpha: number,
    truePos: Vector3D,
    trueRot: Vector3D,
    blendPos: Vector3D,
    blendRot: Vector3D,
  ): void {
    const rb = obj.rigidBody!;
    if (obj.quaternion) {
      truePos.copyFrom(obj.position);
      blendPos.copyFrom(rb.prevPosition).lerp(truePos, alpha);

      const trueQuat = MathPool.acquireQuaternion().copyFrom(obj.quaternion);
      const prevQ = MathPool.acquireQuaternion();
      if (rb.hasPrevQuaternion) {
        prevQ.copyFrom(rb.prevQuaternion);
      } else {
        prevQ.setFromEuler(rb.prevRotation);
      }

      obj.position.copyFrom(blendPos);
      obj.quaternion.copyFrom(prevQ).slerp(trueQuat, alpha);

      obj.updateMatrixWorld();

      obj.position.copyFrom(truePos);
      obj.quaternion.copyFrom(trueQuat);

      MathPool.releaseQuaternion(prevQ);
      MathPool.releaseQuaternion(trueQuat);
      return;
    }

    EulerIntegrator.computeInterpolatedPose(obj, alpha, truePos, trueRot, blendPos, blendRot);

    obj.position.copyFrom(blendPos);
    obj.rotation.copyFrom(blendRot);

    obj.updateMatrixWorld();

    obj.position.copyFrom(truePos);
    obj.rotation.copyFrom(trueRot);
  }
}
