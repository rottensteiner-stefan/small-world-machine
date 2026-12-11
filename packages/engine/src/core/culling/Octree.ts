import type { Collidable, BoundingVolume } from "../../interfaces/index.js";
import { BoundingBox, Collision } from "../../physix/index.js";
import type { Frustum } from "../../math/index.js";
import { MathPool, Vector3D } from "../../math/index.js";

/**
 * Configuration options for an octree node.
 */
export interface OctreeOptions {
  /** The maximum depth of the octree. Defaults to 8. */
  maxDepth?: number;
  /** The maximum number of objects in a node before it subdivides. Defaults to 10. */
  maxObjects?: number;
  /** Expansion factor for child node bounds to prevent straddling. Defaults to 1.5. */
  looseFactor?: number;
  /** Optional instance pool owning this node. */
  pool?: OctreeNodePool;
}

/**
 * Pool for OctreeNode instances with bounded capacity to eliminate allocation churn.
 */
export class OctreeNodePool {
  private readonly _pool: OctreeNode[] = [];
  private readonly _maxCapacity: number;

  constructor(maxCapacity: number = 2048) {
    this._maxCapacity = maxCapacity;
  }

  public acquire(
    boundsMin: Vector3D,
    boundsMax: Vector3D,
    depth: number,
    maxDepth: number,
    maxObjects: number,
    looseFactor: number,
  ): OctreeNode {
    const node = this._pool.pop();
    if (node) {
      node.bounds.min.copyFrom(boundsMin);
      node.bounds.max.copyFrom(boundsMax);
      node.bounds.center.copyFrom(boundsMin).add(boundsMax).scale(0.5);
      node.reset(depth, maxDepth, maxObjects, looseFactor, this);
      return node;
    }
    return new OctreeNode(
      new BoundingBox(
        new Vector3D(boundsMin.x, boundsMin.y, boundsMin.z),
        new Vector3D(boundsMax.x, boundsMax.y, boundsMax.z),
      ),
      depth,
      { maxDepth, maxObjects, looseFactor, pool: this },
    );
  }

  public release(node: OctreeNode): void {
    node.objects.length = 0;
    const children = node.children;
    for (let i = 0; i < children.length; i++) {
      this.release(children[i]!);
    }
    children.length = 0;
    if (this._pool.length < this._maxCapacity) {
      this._pool.push(node);
    }
  }

  public clear(): void {
    this._pool.length = 0;
  }
}

/**
 * A node in the octree.
 */
export class OctreeNode {
  /** The children of this node. */
  public children: OctreeNode[] = [];
  /** The objects stored in this node. */
  public objects: Collidable[] = [];

  private _depth: number;
  private _maxDepth: number;
  private _maxObjects: number;
  private _looseFactor: number;
  /** @internal */
  public _pool: OctreeNodePool | undefined = undefined;

  private static readonly _fallbackPool: OctreeNodePool = new OctreeNodePool(512);

  public static acquire(
    boundsMin: Vector3D,
    boundsMax: Vector3D,
    depth: number,
    optionsOrMaxDepth: OctreeOptions | number = 8,
    maxObjects: number = 10,
    looseFactor: number = 1.5,
  ): OctreeNode {
    const isObj = typeof optionsOrMaxDepth === "object";
    const maxD = isObj ? (optionsOrMaxDepth.maxDepth ?? 8) : optionsOrMaxDepth;
    const maxO = isObj ? (optionsOrMaxDepth.maxObjects ?? 10) : maxObjects;
    const loose = isObj ? (optionsOrMaxDepth.looseFactor ?? 1.5) : looseFactor;
    return this._fallbackPool.acquire(boundsMin, boundsMax, depth, maxD, maxO, loose);
  }

  public static release(node: OctreeNode): void {
    if (node._pool) {
      node._pool.release(node);
    } else {
      this._fallbackPool.release(node);
    }
  }

  /**
   * Creates a new OctreeNode.
   * @param bounds The bounds of this node.
   * @param depth The current depth of this node.
   * @param options The configuration options including optional owning pool.
   */
  constructor(
    public bounds: BoundingBox,
    depth: number = 0,
    options: OctreeOptions = {},
  ) {
    const { maxDepth = 8, maxObjects = 10, looseFactor = 1.5, pool } = options;
    this._depth = depth;
    this._maxDepth = maxDepth;
    this._maxObjects = maxObjects;
    this._looseFactor = looseFactor;
    this._pool = pool;
  }

  /** @internal */
  public reset(
    depth: number,
    maxDepth: number,
    maxObjects: number,
    looseFactor: number,
    pool?: OctreeNodePool,
  ): void {
    this._depth = depth;
    this._maxDepth = maxDepth;
    this._maxObjects = maxObjects;
    this._looseFactor = looseFactor;
    this._pool = pool;
    this.objects.length = 0;
    this.children.length = 0;
  }

  /**
   * Inserts an object into the octree.
   */
  public insert(obj: Collidable): boolean {
    if (undefined === obj.bounds) {
      return false;
    }

    if (false === this.bounds.containsVolume(obj.bounds)) {
      return false;
    }

    if (0 < this.children.length) {
      const c = obj.bounds.center;
      const bMin = this.bounds.min;
      const bMax = this.bounds.max;
      const midX = (bMin.x + bMax.x) * 0.5;
      const midY = (bMin.y + bMax.y) * 0.5;
      const midZ = (bMin.z + bMax.z) * 0.5;
      const octant = (c.x >= midX ? 1 : 0) | (c.y >= midY ? 2 : 0) | (c.z >= midZ ? 4 : 0);
      if (this.children[octant]!.insert(obj)) {
        return true;
      }
      for (let i: number = 0; i < this.children.length; i++) {
        if (i !== octant && this.children[i]!.insert(obj)) {
          return true;
        }
      }
    }

    this.objects.push(obj);
    if (this.objects.length > this._maxObjects && this._depth < this._maxDepth) {
      this._subdivide();
    }

    return true;
  }

  private _subdivide(): void {
    // Guard against re-subdividing an already-subdivided node. Without this, a node whose own
    // fallback `objects` list (objects that don't fit any existing child -- e.g. ones spanning
    // multiple octants, or, since Octree.insert() grows `root.bounds` for out-of-range objects,
    // repeated growth on an already-subdivided root) crosses `_maxObjects` again would push a
    // SECOND set of 8 children computed from the current (possibly since-grown) bounds on top of
    // the existing 8, leaving two overlapping generations of children under one parent.
    if (0 < this.children.length) return;

    const minX = this.bounds.min.x,
      minY = this.bounds.min.y,
      minZ = this.bounds.min.z;
    const maxX = this.bounds.max.x,
      maxY = this.bounds.max.y,
      maxZ = this.bounds.max.z;

    const vMin = MathPool.acquireVector();
    const vMax = MathPool.acquireVector();
    const nextDepth = this._depth + 1;
    const nextMaxDepth = this._maxDepth;
    const nextMaxObjects = this._maxObjects;
    const looseFactor = this._looseFactor;
    const pool = this._pool;

    const halfW = (maxX - minX) * 0.25;
    const halfH = (maxY - minY) * 0.25;
    const halfD = (maxZ - minZ) * 0.25;
    const looseHalfW = halfW * looseFactor;
    const looseHalfH = halfH * looseFactor;
    const looseHalfD = halfD * looseFactor;

    for (let i = 0; i < 8; i++) {
      const cx = (i & 1) === 0 ? minX + halfW : maxX - halfW;
      const cy = (i & 2) === 0 ? minY + halfH : maxY - halfH;
      const cz = (i & 4) === 0 ? minZ + halfD : maxZ - halfD;

      const cMinX = Math.max(minX, cx - looseHalfW);
      const cMaxX = Math.min(maxX, cx + looseHalfW);
      const cMinY = Math.max(minY, cy - looseHalfH);
      const cMaxY = Math.min(maxY, cy + looseHalfH);
      const cMinZ = Math.max(minZ, cz - looseHalfD);
      const cMaxZ = Math.min(maxZ, cz + looseHalfD);

      vMin.set(cMinX, cMinY, cMinZ);
      vMax.set(cMaxX, cMaxY, cMaxZ);

      const child = pool
        ? pool.acquire(vMin, vMax, nextDepth, nextMaxDepth, nextMaxObjects, looseFactor)
        : OctreeNode.acquire(vMin, vMax, nextDepth, nextMaxDepth, nextMaxObjects, looseFactor);
      child._pool = pool;
      this.children.push(child);
    }

    MathPool.releaseVector(vMin);
    MathPool.releaseVector(vMax);

    // Process objects from the back to avoid shifting or creating new arrays
    for (let i = this.objects.length - 1; i >= 0; i--) {
      const obj: Collidable = this.objects[i]!;
      let insertedInChild: boolean = false;
      for (let j = 0; j < this.children.length; j++) {
        if (this.children[j]!.insert(obj)) {
          insertedInChild = true;
          break;
        }
      }

      // If it went into a child, remove it from this node
      if (insertedInChild) {
        // Fast remove (swap with last element and pop)
        const lastIdx = this.objects.length - 1;
        if (i !== lastIdx) {
          this.objects[i] = this.objects[lastIdx]!;
        }
        this.objects.pop();
      }
    }
  }

  /**
   * Queries the octree for objects that intersect with the frustum.
   */
  public query(frustum: Frustum, result: Collidable[], intersectedNodes?: Set<OctreeNode>): void {
    if (!frustum.intersectsBox(this.bounds)) return;
    if (intersectedNodes) intersectedNodes.add(this);

    for (let i: number = 0; i < this.objects.length; i++) {
      const obj = this.objects[i]!;
      if (obj.bounds && frustum.intersectsVolume(obj.bounds)) {
        result.push(obj);
      }
    }
    for (let i: number = 0; i < this.children.length; i++) {
      this.children[i]!.query(frustum, result, intersectedNodes);
    }
  }

  /**
   * Queries the octree for objects that intersect with a ray.
   */
  public queryRay(
    ray: import("../../physix/index.js").Ray,
    result: Collidable[],
    intersectedNodes?: Set<OctreeNode>,
  ): void {
    if (ray.intersectsBox(this.bounds) < 0) return;
    if (intersectedNodes) intersectedNodes.add(this);

    for (let i: number = 0; i < this.objects.length; i++) {
      result.push(this.objects[i]!);
    }
    for (let i: number = 0; i < this.children.length; i++) {
      this.children[i]!.queryRay(ray, result, intersectedNodes);
    }
  }

  /**
   * Queries the octree for objects that intersect with a specific volume.
   */
  public queryVolume(volume: BoundingVolume, result: Collidable[]): void {
    if (!Collision.test(this.bounds, volume)) return;

    for (let i: number = 0; i < this.objects.length; i++) {
      const obj = this.objects[i]!;
      if (obj.isCollidable !== false && obj.bounds && Collision.test(obj.bounds, volume)) {
        result.push(obj);
      }
    }
    for (let i: number = 0; i < this.children.length; i++) {
      this.children[i]!.queryVolume(volume, result);
    }
  }

  /**
   * Removes an object from this node or its children.
   * Collapses child nodes back to the pool if remaining descendant objects <= maxObjects.
   * @param obj The object to remove.
   * @returns True if the object was found and removed.
   */
  public remove(obj: Collidable): boolean {
    const idx = this.objects.indexOf(obj);
    if (idx !== -1) {
      const lastIdx = this.objects.length - 1;
      if (idx !== lastIdx) {
        this.objects[idx] = this.objects[lastIdx]!;
      }
      this.objects.pop();
      if (this.children.length > 0) {
        this._tryCollapse();
      }
      return true;
    }

    if (this.children.length > 0) {
      let removed = false;
      for (let i = 0; i < this.children.length; i++) {
        const child = this.children[i]!;
        if (!obj.bounds || child.bounds.intersectsVolume(obj.bounds)) {
          if (child.remove(obj)) {
            removed = true;
            break;
          }
        }
      }

      if (!removed) {
        for (let i = 0; i < this.children.length; i++) {
          if (this.children[i]!.remove(obj)) {
            removed = true;
            break;
          }
        }
      }

      if (removed) {
        this._tryCollapse();
      }

      return removed;
    }

    return false;
  }

  private _tryCollapse(): void {
    if (this.children.length === 0) return;

    let total = this.objects.length;
    for (let i = 0; i < this.children.length; i++) {
      const child = this.children[i]!;
      child._tryCollapse();
      if (child.children.length > 0) return;
      total += child.objects.length;
    }

    if (total <= this._maxObjects) {
      for (let i = 0; i < this.children.length; i++) {
        const child = this.children[i]!;
        for (let j = 0; j < child.objects.length; j++) {
          this.objects.push(child.objects[j]!);
        }
        if (this._pool) {
          this._pool.release(child);
        } else {
          OctreeNode.release(child);
        }
      }
      this.children.length = 0;
    }
  }

  public clear(): void {
    this.objects.length = 0;
    for (let i = 0; i < this.children.length; i++) {
      if (this._pool) {
        this._pool.release(this.children[i]!);
      } else {
        OctreeNode.release(this.children[i]!);
      }
    }
    this.children.length = 0;
  }
}

/**
 * An octree for spatial partitioning.
 *
 * Serves as the single spatial structure for the scene graph (static/dynamic visibility
 * culling via `FrustumCuller`, player collision via `CollisionResolution`, picking via
 * `InteractionManager`) and, since the R5/D6 unification, also hosts non-Object3D static
 * colliders registered through `Scene.staticColliders` (entered by `Scene.updateStaticOctree`).
 *
 * **Known structural limitation (accepted, decision D7):** `insert()` grows the root AABB for
 * objects outside the initial extent, but an already-subdivided tree keeps the old child
 * bounds. An object inserted outside the original extent after subdivision therefore cannot
 * descend into children: it stays in `root.objects`, so for such objects the tree degrades
 * toward a linear scan. Correctness is unaffected (queries still return every stored object);
 * the accumulation is a documented, decision-gated performance trade-off, not a defect of the
 * visible result. See `.agents/scratches/schwerpunkt_4_verifikations_architektur.md` §1 (D7)
 * and the `it.todo` in `tests/core/Octree.test.ts`.
 */
export class Octree {
  public root: OctreeNode;
  public readonly pool: OctreeNodePool;

  constructor(bounds: BoundingBox, options: OctreeOptions = {}) {
    this.pool = new OctreeNodePool(2048);
    this.root = new OctreeNode(bounds, 0, { ...options, pool: this.pool });
  }

  /**
   * Removes an object from the octree.
   * @param obj The object to remove.
   * @returns True if found and removed.
   */
  public remove(obj: Collidable): boolean {
    return this.root.remove(obj);
  }

  public insert(obj: Collidable): boolean {
    if (this.root.insert(obj)) return true;
    if (!obj.bounds) return false;

    // The object's world bounds fall outside the octree's fixed root extent (e.g. a spawned or
    // teleported object beyond the initial world size). Dropping it here would leave it
    // permanently invisible: FrustumCuller._resetCulling marks every frustumCulled object as
    // culled up front, and only re-marks objects that a query() call actually returns as
    // in-frustum -- an object insert() never accepts is never returned. Grow the root AABB to
    // include it and retry instead.
    const radius = obj.bounds.getBroadRadius();
    const c = obj.bounds.center;
    const min = MathPool.acquireVector().set(c.x - radius, c.y - radius, c.z - radius);
    const max = MathPool.acquireVector().set(c.x + radius, c.y + radius, c.z + radius);
    this.root.bounds.min.min(min);
    this.root.bounds.max.max(max);
    this.root.bounds.center.copyFrom(this.root.bounds.min).add(this.root.bounds.max).scale(0.5);
    MathPool.releaseVector(min);
    MathPool.releaseVector(max);

    return this.root.insert(obj);
  }

  public query(
    frustum: Frustum,
    outResult: Collidable[],
    intersectedNodes?: Set<OctreeNode>,
  ): void {
    this.root.query(frustum, outResult, intersectedNodes);
  }

  public queryRay(
    ray: import("../../physix/index.js").Ray,
    outResult: Collidable[],
    intersectedNodes?: Set<OctreeNode>,
  ): void {
    this.root.queryRay(ray, outResult, intersectedNodes);
  }

  public queryVolume(volume: BoundingVolume, outResult: Collidable[]): void {
    this.root.queryVolume(volume, outResult);
  }

  public clear(): void {
    this.root.clear();
  }
}
