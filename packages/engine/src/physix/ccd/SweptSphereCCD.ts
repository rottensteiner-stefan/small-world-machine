import { Object3D } from "../../core/Object3D.js";
import { Vector3D, Quaternion, MathPool } from "../../math/index.js";
import type { Collidable, BoundingVolume } from "../../interfaces/index.js";
import { BoundingType } from "../../enums/index.js";
import { BoundingBox } from "../BoundingBox.js";
import type { BoundingSphere } from "../BoundingSphere.js";
import type { OBB } from "../OBB.js";
import { Collision } from "../Collision.js";
import { PhysicsBroadphase } from "../broadphase/PhysicsBroadphase.js";

/**
 * How far past the exact contact point a CCD-corrected body is allowed to advance, as a
 * fraction of its per-substep displacement.
 */
const CCD_CONTACT_OVERSHOOT: number = 0.01;

export interface CCDCandidate {
  obj: Object3D;
  prevPos: Vector3D;
  delta: Vector3D;
  broadRadius: number;
  angDist: number;
}

/**
 * Handles Continuous Collision Detection (CCD) for fast-moving bodies (Sphere, Box, OBB) to prevent tunneling.
 */
export class SweptVolumeCCD {
  private _candidates: CCDCandidate[] = [];
  private _candidateCount: number = 0;
  private _clamped: Object3D[] = [];
  private _queryHits: Collidable[] = [];
  private _scratchBox: BoundingBox = new BoundingBox(new Vector3D(), new Vector3D());
  private _scratchTargetQuat: Quaternion = new Quaternion();
  private _scratchTargetRot: Vector3D = new Vector3D();

  /** Returns true if any fast-moving bodies were registered in the current substep. */
  public get hasCandidates(): boolean {
    return this._candidateCount > 0;
  }

  /**
   * Translates a bounding volume in place without allocations.
   */
  private static _shiftBounds(bounds: BoundingVolume, offset: Vector3D): void {
    if (bounds.type === BoundingType.SPHERE) {
      (bounds as BoundingSphere).center.add(offset);
    } else if (bounds.type === BoundingType.BOX) {
      const box = bounds as BoundingBox;
      box.min.add(offset);
      box.max.add(offset);
      box.center.add(offset);
    } else if (bounds.type === BoundingType.OBB) {
      (bounds as OBB).center.add(offset);
    }
  }

  /**
   * Tests whether a moving body exceeds the motion threshold (linear + angular) and should be registered for swept CCD.
   * @param obj The dynamic Object3D.
   * @param deltaP Positional displacement vector for this substep.
   * @param ccdMotionThreshold Multiplier of broad radius triggering CCD.
   * @param dt Substep delta time in seconds.
   */
  public checkCandidate(
    obj: Object3D,
    deltaP: Vector3D,
    ccdMotionThreshold: number,
    dt?: number,
  ): void {
    if (obj.bounds && Number.isFinite(ccdMotionThreshold) && ccdMotionThreshold > 0) {
      const broadRadius = obj.bounds.getBroadRadius();
      const threshold = broadRadius * ccdMotionThreshold;
      const linDist = deltaP.length();
      const rb = obj.rigidBody;
      const angDist =
        rb && dt !== undefined && dt > 0 ? broadRadius * rb.angularVelocity.length() * dt : 0;
      if (linDist + angDist > threshold) {
        let candidate = this._candidates[this._candidateCount];
        if (!candidate) {
          candidate = {
            obj,
            prevPos: new Vector3D(),
            delta: new Vector3D(),
            broadRadius,
            angDist,
          };
          this._candidates[this._candidateCount] = candidate;
        } else {
          candidate.obj = obj;
          candidate.broadRadius = broadRadius;
          candidate.angDist = angDist;
        }
        this._candidateCount++;
        candidate.prevPos.copyFrom(obj.position);
        candidate.delta.copyFrom(deltaP);
      }
    }
  }

  /**
   * Sweeps all registered CCD candidates against nearby colliders and clamps their positions to
   * earliest impact.
   *
   * Callers must reset the broadphase placement of every returned body afterwards
   * (e.g. {@link PhysicsBroadphase.reinsertCollider}): a clamped position *behind* the swept
   * one is no longer represented by the octree node it was originally inserted into (that node
   * covers the unclamped swept volume), so later queries around the body's actual position would
   * silently miss it.
   *
   * Note: the returned array is a reusable scratch buffer overwritten on the next `resolve()` call.
   * @param broadphase The active physics broadphase structure.
   * @returns The bodies whose positions were clamped this call.
   */
  public resolve(broadphase: PhysicsBroadphase): Object3D[] {
    const clamped = this._clamped;
    let clampedCount = 0;
    const candidateCount = this._candidateCount;

    for (let i = 0; i < candidateCount; i++) {
      const candidate = this._candidates[i]!;
      const obj = candidate.obj;
      const prevPos = candidate.prevPos;
      const delta = candidate.delta;
      const broadRadius = candidate.broadRadius;
      const angDist = candidate.angDist;
      const rb = obj.rigidBody;

      // Save post-integration target pose for interpolation / restoration
      const hasQuat = Boolean(obj.quaternion && rb?.hasPrevQuaternion);
      if (hasQuat && obj.quaternion) {
        this._scratchTargetQuat.copyFrom(obj.quaternion);
      } else {
        this._scratchTargetRot.copyFrom(obj.rotation);
      }

      const sweepRadius = broadRadius + (angDist > 0 ? broadRadius : 0);
      const minX = Math.min(prevPos.x, prevPos.x + delta.x) - sweepRadius;
      const minY = Math.min(prevPos.y, prevPos.y + delta.y) - sweepRadius;
      const minZ = Math.min(prevPos.z, prevPos.z + delta.z) - sweepRadius;
      const maxX = Math.max(prevPos.x, prevPos.x + delta.x) + sweepRadius;
      const maxY = Math.max(prevPos.y, prevPos.y + delta.y) + sweepRadius;
      const maxZ = Math.max(prevPos.z, prevPos.z + delta.z) + sweepRadius;

      this._scratchBox.min.set(minX, minY, minZ);
      this._scratchBox.max.set(maxX, maxY, maxZ);
      this._scratchBox.center.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);

      this._queryHits.length = 0;
      broadphase.queryVolume(this._scratchBox, this._queryHits);

      let earliestToi = 1;
      for (let j = 0; j < this._queryHits.length; j++) {
        const other = this._queryHits[j]!;
        if (other === obj || !other.bounds || !obj.bounds) continue;

        if (!PhysicsBroadphase.canCollide(obj, other)) continue;
        const isOtherTrigger = Boolean(
          other.isTrigger ||
          (other instanceof Object3D && (other.rigidBody?.isTrigger || other.rigidBody?.isSensor)),
        );
        if (isOtherTrigger) continue;

        // Bilateral relative displacement against moving dynamic bodies
        const otherObj = other instanceof Object3D ? other : undefined;
        const otherRb = otherObj?.rigidBody;
        const isOtherDynamic = Boolean(otherRb && otherRb.inverseMass > 0);

        const deltaRel = MathPool.acquireVector().copyFrom(delta);
        let shiftOffset: Vector3D | undefined;
        if (isOtherDynamic && otherObj && otherRb) {
          let otherCand: CCDCandidate | undefined;
          for (let c = 0; c < candidateCount; c++) {
            if (this._candidates[c]!.obj === otherObj) {
              otherCand = this._candidates[c];
              break;
            }
          }

          if (otherCand) {
            deltaRel.sub(otherCand.delta);
            shiftOffset = MathPool.acquireVector()
              .copyFrom(otherCand.prevPos)
              .sub(other.bounds.center);
            if (shiftOffset.lengthSq() > 1e-12) {
              SweptVolumeCCD._shiftBounds(other.bounds, shiftOffset);
            } else {
              MathPool.releaseVector(shiftOffset);
              shiftOffset = undefined;
            }
          } else {
            const deltaOther = MathPool.acquireVector()
              .copyFrom(otherObj.position)
              .sub(otherRb.prevPosition);
            if (deltaOther.lengthSq() > 1e-12) {
              deltaRel.sub(deltaOther);
              shiftOffset = MathPool.acquireVector()
                .copyFrom(otherRb.prevPosition)
                .sub(other.bounds.center);
              if (shiftOffset.lengthSq() > 1e-12) {
                SweptVolumeCCD._shiftBounds(other.bounds, shiftOffset);
              } else {
                MathPool.releaseVector(shiftOffset);
                shiftOffset = undefined;
              }
            }
            MathPool.releaseVector(deltaOther);
          }
        }

        let toi = Collision.sweep(obj.bounds, prevPos, deltaRel, other.bounds);

        // If linear sweep missed (e.g. stationary/slow COM) but angular velocity is high,
        // perform conservative advancement / bisection test across rotation arc.
        if (toi < 0 && angDist > broadRadius * 0.05 && rb) {
          const slices = Math.min(8, Math.max(2, Math.ceil(angDist / (broadRadius * 0.25))));
          let hitT = -1;
          for (let s = 1; s <= slices; s++) {
            const t = s / slices;
            obj.position.copyFrom(delta).scale(t).add(prevPos);
            if (hasQuat && obj.quaternion) {
              obj.quaternion.copyFrom(rb.prevQuaternion).slerp(this._scratchTargetQuat, t);
            } else {
              obj.rotation.set(
                rb.prevRotation.x + (this._scratchTargetRot.x - rb.prevRotation.x) * t,
                rb.prevRotation.y + (this._scratchTargetRot.y - rb.prevRotation.y) * t,
                rb.prevRotation.z + (this._scratchTargetRot.z - rb.prevRotation.z) * t,
              );
            }
            obj.updateMatrixWorld();
            obj.computeBounds();

            if (Collision.test(obj.bounds, other.bounds)) {
              hitT = t;
              break;
            }
          }

          if (hitT > 0) {
            let tLow = Math.max(0, hitT - 1 / slices);
            let tHigh = hitT;
            for (let iter = 0; iter < 4; iter++) {
              const tMid = (tLow + tHigh) * 0.5;
              obj.position.copyFrom(delta).scale(tMid).add(prevPos);
              if (hasQuat && obj.quaternion) {
                obj.quaternion.copyFrom(rb.prevQuaternion).slerp(this._scratchTargetQuat, tMid);
              } else {
                obj.rotation.set(
                  rb.prevRotation.x + (this._scratchTargetRot.x - rb.prevRotation.x) * tMid,
                  rb.prevRotation.y + (this._scratchTargetRot.y - rb.prevRotation.y) * tMid,
                  rb.prevRotation.z + (this._scratchTargetRot.z - rb.prevRotation.z) * tMid,
                );
              }
              obj.updateMatrixWorld();
              obj.computeBounds();
              if (Collision.test(obj.bounds, other.bounds)) {
                tHigh = tMid;
              } else {
                tLow = tMid;
              }
            }
            toi = tLow;
          }
        }

        // Restore other.bounds if it was shifted
        if (shiftOffset) {
          const restoreOffset = MathPool.acquireVector().copyFrom(shiftOffset).scale(-1);
          SweptVolumeCCD._shiftBounds(other.bounds, restoreOffset);
          MathPool.releaseVector(restoreOffset);
          MathPool.releaseVector(shiftOffset);
        }
        MathPool.releaseVector(deltaRel);

        if (toi >= 0 && toi < earliestToi) {
          earliestToi = toi;
        }
      }

      if (earliestToi < 1) {
        const deltaLen = delta.length();
        const toiOffset = deltaLen > 1e-4 ? Math.min(CCD_CONTACT_OVERSHOOT, 0.01 / deltaLen) : 0;
        const clampedToi = Math.min(1, earliestToi + toiOffset);
        obj.position.copyFrom(delta).scale(clampedToi).add(prevPos);
        if (hasQuat && obj.quaternion && rb) {
          obj.quaternion.copyFrom(rb.prevQuaternion).slerp(this._scratchTargetQuat, clampedToi);
        } else if (rb) {
          obj.rotation.set(
            rb.prevRotation.x + (this._scratchTargetRot.x - rb.prevRotation.x) * clampedToi,
            rb.prevRotation.y + (this._scratchTargetRot.y - rb.prevRotation.y) * clampedToi,
            rb.prevRotation.z + (this._scratchTargetRot.z - rb.prevRotation.z) * clampedToi,
          );
        }
        obj.updateMatrixWorld();
        obj.computeBounds();
        clamped[clampedCount++] = obj;
      } else if (angDist > 0) {
        // Restore obj to un-clamped t=1 target pose if intermediate slices modified it
        obj.position.copyFrom(delta).add(prevPos);
        if (hasQuat && obj.quaternion) {
          obj.quaternion.copyFrom(this._scratchTargetQuat);
        } else {
          obj.rotation.copyFrom(this._scratchTargetRot);
        }
        obj.updateMatrixWorld();
        obj.computeBounds();
      }
    }

    for (let i = 0; i < candidateCount; i++) {
      this._candidates[i]!.obj = undefined as unknown as Object3D;
    }

    this._candidateCount = 0;
    clamped.length = clampedCount;
    return clamped;
  }
}

/**
 * Backward compatibility alias for {@link SweptVolumeCCD}.
 */
export { SweptVolumeCCD as SweptSphereCCD };
