import type { AbstractMaterial } from "./materials/index.js";
import type { Scene } from "./Scene.js";
import type { BoundingVolume, GeometryDataInterface, Collidable } from "../interfaces/index.js";
import type { Quaternion } from "../math/index.js";
import { MathUtils, Matrix4, Vector3D, MathPool } from "../math/index.js";
import type { Behavior } from "./behaviors/Behavior.js";
import { attachBehavior, detachBehavior } from "./behaviors/Behavior.js";
import { PickingBehavior } from "./behaviors/PickingBehavior.js";
import type { RigidBody } from "../physix/RigidBody.js";
import type { InspectorField } from "./Inspectable.js";
import { shallowCloneWithValueTypes } from "./CloneUtils.js";

/** Shared exposed default for `lookAt()`'s `up` parameter -- never mutated by the method. */
const _UNIT_UP = new Vector3D(0, 1, 0);

/** Shared scratch backing `getWorldPosition()` when the caller omits `out` -- overwritten on each call. */
const _scratchWorldPosition = new Vector3D();

let _nextObjectId = 1;

/**
 * Base class for all 3D objects in the scene.
 */
export class Object3D implements Collidable {
  /** Base schema every object exposes regardless of subclass -- see
   * `collectInspectorSchema()` in `./Inspectable.js`, which merges this with whatever a
   * subclass (e.g. `AbstractLight`, `AbstractMaterial`) declares on top. Transform fields use
   * `path` since position/rotation/scale are nested `Vector3D` instances, not own properties. */
  public static readonly inspector: Record<string, InspectorField> = {
    name: { type: "string", label: "Name" },
    position: { type: "vec3", label: "Position", step: 0.1 },
    rotation: { type: "vec3", label: "Rotation", step: 0.05 },
    scale: { type: "vec3", label: "Scale", step: 0.05 },
    isVisible: { type: "boolean", label: "Visible" },
    castShadow: { type: "boolean", label: "Cast Shadow", row: "shadows" },
    receiveShadow: { type: "boolean", label: "Recv Shadow", row: "shadows" },
  };

  /** Resets the global object ID generator (useful for deterministic tests). */
  public static resetNextId(): void {
    _nextObjectId = 1;
  }

  public static _getNextId(): number {
    return _nextObjectId++;
  }

  public id: number = _nextObjectId++;
  public readonly uuid: string = MathUtils.generateUUID();
  public name: string = "";
  public tag: string | undefined = undefined;
  /** Name of the Maker prefab this node was instantiated from, if any -- provenance only, per
   * ADR 0010's Phase 2 "stamped copies" decision: no live link back to the source, just a record
   * of where this subtree came from. Round-tripped via the `SWM_prefab_instance` glTF extension
   * (`WorldWriter`/`GltfLoader`). */
  public prefabSource: string | undefined = undefined;
  /** Custom user-defined data storage dictionary. */
  public userData: Record<string, unknown> = {};

  private _rigidBody: RigidBody | undefined = undefined;

  public geometry: GeometryDataInterface | undefined = undefined;
  public material: AbstractMaterial | undefined = undefined;
  /** Optional per-target morph blend weights (`length === geometry.morphTargets.length`). */
  public morphTargetInfluences: Float32Array | number[] | undefined = undefined;
  private _bounds: BoundingVolume | undefined = undefined;
  /** Optional custom GPU position buffer (non-standard geometry sources). */
  public positionBuffer: unknown = undefined;

  /** Owning `Scene` while attached to a scene graph; `undefined` when detached. */
  protected _scene: Scene | undefined = undefined;
  private _isPhysicsRegistered: boolean = false;

  /** 32-bit collision layer bitmask this object belongs to (default: 1). */
  public collisionLayer: number = 1;
  /** 32-bit collision mask specifying which layers this object interacts with (default: 0xFFFFFFFF). */
  public collisionMask: number = 0xffffffff;
  /** If true, this object acts as a trigger/sensor (fires trigger events without physical force). */
  public isTrigger: boolean = false;

  public position: Vector3D = new Vector3D();
  public rotation: Vector3D = new Vector3D();
  public quaternion: Quaternion | undefined = undefined;
  public scale: Vector3D = new Vector3D(1, 1, 1);

  public localMatrix: Matrix4 = new Matrix4();
  public worldMatrix: Matrix4 = new Matrix4();

  private _parent: Object3D | undefined = undefined;
  private _children: Object3D[] = [];
  private _behaviors: Behavior[] = [];
  public animations: import("./animation/AnimationClip.js").AnimationClip[] = [];

  public get parent(): Object3D | undefined {
    return this._parent;
  }

  public get children(): readonly Object3D[] {
    return this._children;
  }

  public get behaviors(): readonly Behavior[] {
    return this._behaviors;
  }

  /**
   * Set by `Scene` on its hidden root object. Lets `remove()` notify the owning scene to queue
   * GPU-resource release for a discarded subtree even when called on a nested object directly
   * (`someParent.remove(child)`) instead of through `Scene.remove()` -- see `remove()`/`add()`.
   */
  public pendingRemovalSink: ((obj: Object3D) => void) | undefined = undefined;

  public isVisible: boolean = true;
  /**
   * Whether this object generates bounds and participates in physics/raycasting. Defaults to true.
   * Contract (decided 2026-10, review 7d): `isCollidable = false` => `computeBounds()` leaves
   * `bounds` undefined, so the object is never frustum-culled, never octree-inserted and never
   * HZB occlusion-tested (it always draws). Subclasses that are non-collidable but still want
   * culling (Decal, FogVolume) override `computeBounds()` to supply cull-only bounds; such
   * objects are excluded from collision queries via `Octree.queryVolume`/`resolveSphereCollisions`.
   */
  private _isCollidable: boolean = true;

  public get rigidBody(): RigidBody | undefined {
    return this._rigidBody;
  }

  public set rigidBody(value: RigidBody | undefined) {
    this._rigidBody = value;
    this._syncPhysicsRegistration();
  }

  public get bounds(): BoundingVolume | undefined {
    return this._bounds;
  }

  public set bounds(value: BoundingVolume | undefined) {
    this._bounds = value;
    this._syncPhysicsRegistration();
  }

  public get isCollidable(): boolean {
    return this._isCollidable;
  }

  public set isCollidable(value: boolean) {
    this._isCollidable = value;
    this._syncPhysicsRegistration();
  }
  public frustumCulled: boolean = true;
  private _isStatic: boolean = false;
  private _matrixWorldNeedsUpdate: boolean = true;

  /**
   * @derived True if this node or any descendant requires a world matrix update.
   */
  public subtreeWorldDirty: boolean = true;

  /**
   * @domain Declares intent that this object does not move after setup.
   *
   * When static, `updateMatrixWorld()` prunes recursion in steady state if
   * neither this node nor its descendants have dirty world matrices.
   */
  public get isStatic(): boolean {
    return this._isStatic;
  }

  public set isStatic(value: boolean) {
    if (this._isStatic === value) return;
    this._isStatic = value;
    if (this._scene) {
      if (value) {
        this._scene._unregisterDynamicNode(this);
      } else {
        this._scene._registerDynamicNode(this);
      }
    }
    this.markWorldMatrixDirty();
  }

  /**
   * @derived Whether this object's local or world matrix needs recomputation.
   */
  public get matrixWorldNeedsUpdate(): boolean {
    return this._matrixWorldNeedsUpdate;
  }

  public set matrixWorldNeedsUpdate(val: boolean) {
    this._matrixWorldNeedsUpdate = val;
    if (val) {
      this._propagateSubtreeDirty();
    }
  }

  /**
   * Marks this node and its ancestor chain as needing world matrix updates.
   */
  public markWorldMatrixDirty(): void {
    this._matrixWorldNeedsUpdate = true;
    this._propagateSubtreeDirty();
  }

  /** @internal */
  public _propagateSubtreeDirty(): void {
    this.subtreeWorldDirty = true;
    let curr: Object3D | undefined = this._parent;
    while (curr) {
      if (curr.subtreeWorldDirty) break;
      curr.subtreeWorldDirty = true;
      curr = curr._parent;
    }
  }

  public inFrustum: boolean = true;
  /** Set only by WebGPU Hierarchical-Z occlusion culling (see docs/adr/0008-...), one frame
   * stale by design (`mapAsync` GPU->CPU readback is never synchronous). Unlike `inFrustum`,
   * NOT reset every frame -- only `WebGPURenderer.applyPendingOcclusionResults()` writes it, for
   * whichever objects it has a fresh readback for; everything else keeps its last known value.
   * Always false on WebGL1/WebGL2 (never written there), making `Scene._collectVisible()`'s
   * check a permanent no-op on those backends. */
  public occlusionCulled: boolean = false;

  public castShadow: boolean = false;
  public receiveShadow: boolean = false;

  public isPickable: boolean = false;
  public onPointerEnter: (() => void) | undefined;
  public onPointerLeave: (() => void) | undefined = undefined;
  public onPointerClick: (() => void) | undefined = undefined;

  private _pickingBehavior: PickingBehavior | undefined = undefined;

  private _ensurePickingBehavior(): PickingBehavior {
    if (!this._pickingBehavior) {
      this._pickingBehavior = new PickingBehavior();
      this.addBehavior(this._pickingBehavior);
    }
    return this._pickingBehavior;
  }

  public get onPointerDown():
    ((ray: import("../physix/index.js").Ray, intersectionPoint: Vector3D) => void) | undefined {
    return this._pickingBehavior?.onPointerDown;
  }
  public set onPointerDown(
    handler:
      ((ray: import("../physix/index.js").Ray, intersectionPoint: Vector3D) => void) | undefined,
  ) {
    if (undefined === handler && undefined === this._pickingBehavior) return;
    this._ensurePickingBehavior().onPointerDown = handler;
  }

  public get onPointerUp(): (() => void) | undefined {
    return this._pickingBehavior?.onPointerUp;
  }
  public set onPointerUp(handler: (() => void) | undefined) {
    if (undefined === handler && undefined === this._pickingBehavior) return;
    this._ensurePickingBehavior().onPointerUp = handler;
  }

  public get onPointerMove(): ((ray: import("../physix/index.js").Ray) => void) | undefined {
    return this._pickingBehavior?.onPointerMove;
  }
  public set onPointerMove(handler: ((ray: import("../physix/index.js").Ray) => void) | undefined) {
    if (undefined === handler && undefined === this._pickingBehavior) return;
    this._ensurePickingBehavior().onPointerMove = handler;
  }

  constructor(name?: string) {
    this.name = name || MathUtils.generateUUID();
  }

  /** @internal Called by `Scene` on its root node. */
  public _setScene(scene: Scene): void {
    this._scene = scene;
  }

  /**
   * Lifecycle hook called when this node enters a `Scene` graph (on `add` or when an ancestor is
   * added to a scene). Subclasses (lights, fog volumes, skinned meshes) override this to register
   * themselves with `scene` so the frame loop avoids whole-tree type scans.
   */
  protected _onEnterScene(scene: Scene): void {
    if (this._behaviors.length > 0) {
      scene._registerBehaviorNode(this);
    }
    if (this._isCollidable && (this._bounds !== undefined || this._rigidBody !== undefined)) {
      this._isPhysicsRegistered = true;
      scene._registerPhysicsNode(this);
    }
    if (!this.isStatic) {
      scene._registerDynamicNode(this);
    }
    if (
      (this.geometry?.morphTargets && this.geometry.morphTargets.length > 0) ||
      this.morphTargetInfluences !== undefined
    ) {
      scene._registerMorphedMesh(this);
    }
  }

  /** Lifecycle hook called when this node leaves a `Scene` graph. */
  protected _onExitScene(scene: Scene): void {
    if (this._behaviors.length > 0) {
      scene._unregisterBehaviorNode(this);
    }
    if (this._isPhysicsRegistered) {
      this._isPhysicsRegistered = false;
      scene._unregisterPhysicsNode(this);
    }
    scene._unregisterDynamicNode(this);
    scene._unregisterMorphedMesh(this);
  }

  private _syncPhysicsRegistration(): void {
    if (this._scene === undefined) return;
    const shouldRegister =
      this._isCollidable && (this._bounds !== undefined || this._rigidBody !== undefined);
    if (shouldRegister === this._isPhysicsRegistered) return;
    this._isPhysicsRegistered = shouldRegister;
    if (shouldRegister) {
      this._scene._registerPhysicsNode(this);
    } else {
      this._scene._unregisterPhysicsNode(this);
    }
  }

  private _propagateScene(scene: Scene | undefined): void {
    if (this._scene === scene) return;
    if (this._scene !== undefined) {
      this._onExitScene(this._scene);
    }
    this._scene = scene;
    if (scene !== undefined) {
      this._onEnterScene(scene);
    }
    const children = this._children;
    for (let i = 0; i < children.length; i++) {
      children[i]!._propagateScene(scene);
    }
  }

  public add(...children: Object3D[]): void {
    for (const child of children) {
      if (child === this) {
        throw new Error(`[Object3D] Cannot add object '${child.name}' as a child of itself.`);
      }
      let ancestor: Object3D | undefined = this._parent;
      while (ancestor) {
        if (ancestor === child) {
          throw new Error(
            `[Object3D] Cannot add ancestor '${child.name}' as a child of '${this.name}' (would create a cycle).`,
          );
        }
        ancestor = ancestor._parent;
      }
      // Re-parenting, not a discard: detach without notifying any scene, so the child's GPU
      // resources aren't released while it's still alive elsewhere in the graph.
      if (child._parent) child._parent._detach(child);
      child._parent = this;
      this._children.push(child);
      child.markWorldMatrixDirty();
      if (child._scene !== this._scene) {
        child._propagateScene(this._scene);
      }
    }
    this.markWorldMatrixDirty();
  }

  public remove(...children: Object3D[]): void {
    for (const child of children) {
      if (this._detach(child)) {
        if (child._scene !== undefined) {
          child._propagateScene(undefined);
        }
        this._notifyRemoved(child);
        this.markWorldMatrixDirty();
      }
    }
  }

  /** Detaches `child` from this node without notifying any scene. @returns Whether it was found. */
  private _detach(child: Object3D): boolean {
    const index: number = this._children.indexOf(child);
    if (-1 === index) return false;
    child._parent = undefined;
    child.markWorldMatrixDirty();
    this._children.splice(index, 1);
    this.markWorldMatrixDirty();
    return true;
  }

  private _notifyRemoved(child: Object3D): void {
    let current = this._parent;
    while (current?._parent) {
      current = current._parent;
    }
    const root = current ?? this;
    root.pendingRemovalSink?.(child);
  }

  public getObjectByName(name: string): Object3D | undefined {
    if (this.name === name) return this;
    for (let i = 0; i < this._children.length; i++) {
      const found = this._children[i]!.getObjectByName(name);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * Traverses the object and all its descendants in depth-first order, executing the callback for each.
   */
  public traverse(callback: (object: Object3D) => void): void {
    callback(this);
    for (let i = 0; i < this._children.length; i++) {
      this._children[i]!.traverse(callback);
    }
  }

  public addBehavior(behavior: Behavior): this {
    const wasEmpty = this._behaviors.length === 0;
    attachBehavior(this._behaviors, behavior, this);
    if (wasEmpty && this._behaviors.length > 0 && this._scene !== undefined) {
      this._scene._registerBehaviorNode(this);
    }
    return this;
  }

  public removeBehavior(behavior: Behavior): this {
    const hadBehaviors = this._behaviors.length > 0;
    detachBehavior(this._behaviors, behavior);
    if (hadBehaviors && this._behaviors.length === 0 && this._scene !== undefined) {
      this._scene._unregisterBehaviorNode(this);
    }
    return this;
  }

  public translate(v: Vector3D): this {
    this.position.add(v);
    this.markWorldMatrixDirty();
    return this;
  }

  public setPosition(x: number, y: number, z: number): this {
    this.position.set(x, y, z);
    this.markWorldMatrixDirty();
    return this;
  }

  public setRotation(x: number, y: number, z: number): this {
    this.rotation.set(x, y, z);
    if (this.quaternion) {
      this.quaternion.setFromEuler(this.rotation);
    }
    this.markWorldMatrixDirty();
    return this;
  }

  public setScale(x: number, y: number = x, z: number = x): this {
    this.scale.set(x, y, z);
    this.markWorldMatrixDirty();
    return this;
  }

  public computeBounds(): this {
    if (!this.isCollidable) {
      this.bounds = undefined;
      return this;
    }

    if (this.geometry) {
      // 1. Get local bounds from geometry
      const localBounds = this.geometry.getBoundingVolume();
      // 2. Transform bounds to world space without re-allocating (if types match, or if a
      //    custom OBB was assigned). When a fresh volume is required, `cloneEmpty` produces
      //    an empty instance of the exact concrete class of `localBounds`, which keeps the
      //    `.type` discriminant valid without a type-conditional constructor ladder.
      if (
        !this.bounds ||
        (this.bounds.type !== 0 /* BoundingType.SPHERE */ &&
          this.bounds.type !== 2 /* BoundingType.OBB */ &&
          this.bounds.type !== 3 /* BoundingType.HULL */ &&
          this.bounds.type !== localBounds.type)
      ) {
        this.bounds = localBounds.cloneEmpty();
      }

      const bounds = this.bounds;
      if (bounds) {
        if (bounds.type === 1 /* BoundingType.BOX */) {
          const b = bounds;
          if (localBounds.type === 1 /* BoundingType.BOX */) {
            b.min.copyFrom(localBounds.min);
            b.max.copyFrom(localBounds.max);
          }
          b.transform(this.worldMatrix);
        } else if (bounds.type === 0 /* BoundingType.SPHERE */) {
          const b = bounds;
          if (localBounds.type === 0 /* BoundingType.SPHERE */) {
            b.center.copyFrom(localBounds.center);
            b.radius = localBounds.radius;
          } else if (localBounds.type === 1 /* BoundingType.BOX */) {
            const cx = (localBounds.min.x + localBounds.max.x) * 0.5;
            const cy = (localBounds.min.y + localBounds.max.y) * 0.5;
            const cz = (localBounds.min.z + localBounds.max.z) * 0.5;
            const hx = (localBounds.max.x - localBounds.min.x) * 0.5;
            const hy = (localBounds.max.y - localBounds.min.y) * 0.5;
            const hz = (localBounds.max.z - localBounds.min.z) * 0.5;
            if (localBounds.isEmpty() || !Number.isFinite(cx + cy + cz + hx + hy + hz)) {
              b.center.set(0, 0, 0);
              b.radius = 0;
            } else {
              b.center.set(cx, cy, cz);
              b.radius = Math.hypot(hx, hy, hz);
            }
          }
          b.transform(this.worldMatrix);
        } else if (bounds.type === 2 /* BoundingType.OBB */) {
          const b = bounds;
          if (localBounds.type === 1 /* BoundingType.BOX */) {
            b.setLocalCenter(
              (localBounds.min.x + localBounds.max.x) * 0.5,
              (localBounds.min.y + localBounds.max.y) * 0.5,
              (localBounds.min.z + localBounds.max.z) * 0.5,
            );
            b.setLocalHalfExtents(
              (localBounds.max.x - localBounds.min.x) * 0.5,
              (localBounds.max.y - localBounds.min.y) * 0.5,
              (localBounds.max.z - localBounds.min.z) * 0.5,
            );
          } else if (localBounds.type === 2 /* BoundingType.OBB */) {
            b.copyLocalCenterFrom(localBounds.center);
            b.copyLocalHalfExtentsFrom(localBounds.halfExtents);
          }
          b.transform(this.worldMatrix);
        } else if (bounds.type === 3 /* BoundingType.HULL */) {
          // A ConvexHull's shape is never derived from `geometry.getBoundingVolume()`
          // (which only ever produces a Box/Sphere) -- it must be assigned manually
          // (e.g. `obj.bounds = new ConvexHull(...)`), and is then only re-transformed
          // here every frame, exactly like the manually-assigned-OBB branch above.
          bounds.transform(this.worldMatrix);
        }
      }
    }
    return this;
  }

  public lookAt(target: Vector3D, up: Vector3D = _UNIT_UP): this {
    const m = MathPool.acquireMatrix();
    if (this.parent) {
      const invParent = MathPool.acquireMatrix();
      if (Matrix4.invert(this.parent.worldMatrix, invParent)) {
        const localTarget = MathPool.acquireVector().copyFrom(target);
        invParent.transformVector(localTarget);
        const localUp = MathPool.acquireVector().copyFrom(up).transformDirection(invParent);
        if (localUp.lengthSq() < 1e-12) {
          localUp.set(0, 1, 0);
        }
        Matrix4.lookAt(this.position, localTarget, localUp, m);
        MathPool.releaseVector(localUp);
        MathPool.releaseVector(localTarget);
      } else {
        Matrix4.lookAt(this.position, target, up, m);
      }
      MathPool.releaseMatrix(invParent);
    } else {
      Matrix4.lookAt(this.position, target, up, m);
    }

    const te = m.data;
    const m00 = te[0]!,
      m01 = te[4]!,
      m02 = te[8]!;
    const m10 = te[1]!,
      m11 = te[5]!,
      m12 = te[9]!;
    const m20 = te[2]!,
      m21 = te[6]!,
      m22 = te[10]!;

    te[0] = m00;
    te[1] = m01;
    te[2] = m02;
    te[3] = 0;
    te[4] = m10;
    te[5] = m11;
    te[6] = m12;
    te[7] = 0;
    te[8] = m20;
    te[9] = m21;
    te[10] = m22;
    te[11] = 0;
    te[12] = 0;
    te[13] = 0;
    te[14] = 0;
    te[15] = 1;

    const q = MathPool.acquireQuaternion().setFromRotationMatrix(m);
    q.toEuler(this.rotation);
    if (this.quaternion) {
      this.quaternion.copyFrom(q);
    }
    MathPool.releaseQuaternion(q);
    MathPool.releaseMatrix(m);
    this.markWorldMatrixDirty();
    return this;
  }

  public updateMatrixWorld(force: boolean = false): void {
    if (!force && !this._matrixWorldNeedsUpdate && !this.subtreeWorldDirty && this._isStatic) {
      return;
    }

    if (force || this._matrixWorldNeedsUpdate || !this._isStatic) {
      if (this.quaternion) {
        this.localMatrix.composeFromQuaternion(this.position, this.quaternion, this.scale);
      } else {
        this.localMatrix.compose(this.position, this.rotation, this.scale);
      }
      if (undefined === this._parent) {
        this.worldMatrix.data.set(this.localMatrix.data);
      } else {
        Matrix4.multiplyAffine(this._parent.worldMatrix, this.localMatrix, this.worldMatrix);
      }
      this._matrixWorldNeedsUpdate = false;
      force = true;
    }
    const children = this._children;
    const len = children.length;
    let hasDirtyChild = false;
    for (let i = 0; i < len; i++) {
      const child = children[i]!;
      child.updateMatrixWorld(force);
      if (!child._isStatic || child.subtreeWorldDirty) {
        hasDirtyChild = true;
      }
    }
    this.subtreeWorldDirty = hasDirtyChild;
  }

  /**
   * Reads this object's position in world space, i.e. after resolving the full parent
   * chain -- unlike `position`, which is always local to its immediate parent. Requires
   * `worldMatrix` to be current (see `updateMatrixWorld()`).
   * @param out Optional vector to write into, to avoid allocating one per call. If omitted, a
   * shared module-level scratch is used and overwritten by the next call.
   */
  public getWorldPosition(out: Vector3D = _scratchWorldPosition): Vector3D {
    return out.set(
      this.worldMatrix.data[12]!,
      this.worldMatrix.data[13]!,
      this.worldMatrix.data[14]!,
    );
  }

  /**
   * Returns an independent copy of this object's subtree -- own `uuid`, own transform, own
   * material (via `AbstractMaterial.clone()`), own behaviors (via `Behavior.clone()`, re-attached
   * so `onAttach()` runs against the new instance), independent `morphTargetInfluences` (preserving
   * intra-subtree sharing across multi-primitive glTF meshes), rebound `SkinnedMesh` skeletons
   * targeting the cloned `Bone` nodes, and a recursive clone of every child.
   *
   * `geometry` and any texture references stay shared by reference. `parent`/`bounds` reset;
   * `rigidBody` is deliberately dropped rather than shared.
   */
  public clone(): Object3D {
    const cloneMap = new Map<Object3D, Object3D>();
    const influencesMap = new Map<Float32Array | number[], Float32Array | number[]>();
    const skeletonMap = new Map<object, object>();
    const copy = this._cloneWithMaps(cloneMap, influencesMap);
    copy._rebindSubtreeAfterClone(cloneMap, skeletonMap);
    copy.updateMatrixWorld(true);
    return copy;
  }

  private _cloneWithMaps(
    cloneMap: Map<Object3D, Object3D>,
    influencesMap: Map<Float32Array | number[], Float32Array | number[]>,
  ): Object3D {
    const copy = shallowCloneWithValueTypes(this);
    copy.id = Object3D._getNextId();
    copy._parent = undefined;
    copy._scene = undefined;
    copy._isPhysicsRegistered = false;
    copy._bounds = undefined;
    // GPU occlusion result belongs to the source instance; a fresh clone starts visible.
    copy.occlusionCulled = false;
    copy._rigidBody = undefined;
    copy.localMatrix = new Matrix4();
    copy.worldMatrix = new Matrix4();
    copy._isStatic = this._isStatic;
    copy._matrixWorldNeedsUpdate = true;
    copy.subtreeWorldDirty = true;
    copy.material = this.material?.clone();
    copy.userData = { ...this.userData };

    if (this.morphTargetInfluences !== undefined) {
      let clonedInfluences = influencesMap.get(this.morphTargetInfluences);
      if (!clonedInfluences) {
        clonedInfluences =
          this.morphTargetInfluences instanceof Float32Array
            ? new Float32Array(this.morphTargetInfluences)
            : [...this.morphTargetInfluences];
        influencesMap.set(this.morphTargetInfluences, clonedInfluences);
      }
      copy.morphTargetInfluences = clonedInfluences;
    }

    cloneMap.set(this, copy);

    copy._children = this._children.map((child) => {
      const childCopy = child._cloneWithMaps(cloneMap, influencesMap);
      childCopy._parent = copy;
      return childCopy;
    });

    copy._behaviors = [];
    for (const behavior of this._behaviors) {
      attachBehavior(copy._behaviors, behavior.clone(), copy);
    }
    const pickingCopy = copy._behaviors.find(
      (b): b is PickingBehavior => b instanceof PickingBehavior,
    );
    if (pickingCopy) copy._pickingBehavior = pickingCopy;
    else copy._pickingBehavior = undefined;

    return copy;
  }

  private _rebindSubtreeAfterClone(
    cloneMap: Map<Object3D, Object3D>,
    skeletonMap: Map<object, object>,
  ): void {
    this._rebindAfterClone(cloneMap, skeletonMap);
    const children = this._children;
    for (let i = 0; i < children.length; i++) {
      children[i]!._rebindSubtreeAfterClone(cloneMap, skeletonMap);
    }
  }

  /**
   * Overridden by subclasses (e.g. `SkinnedMesh`) to remap internal node/skeleton references
   * to the freshly cloned counterparts after `clone()`.
   */
  protected _rebindAfterClone(
    _cloneMap: Map<Object3D, Object3D>,
    _skeletonMap: Map<object, object>,
  ): void {
    // Default: plain Object3D has no external node references to remap.
  }
}
