import type { Collidable, BoundingVolume } from "../interfaces/index.js";

/**
 * A simple 2D spatial hash for fast broad-phase collision detection on the XZ plane.
 * Useful for grid-based games like YAD where vertical checks are mostly irrelevant for walls.
 */
export class SpatialHash {
  public cellSize: number;
  private _cells: Collidable[][] = [];
  private _tableSize: number;
  private readonly _rangeScratch = new Int32Array(4);
  private readonly _dirtyBuckets: Int32Array;
  private readonly _bucketDirty: Uint8Array;
  private _dirtyCount = 0;
  private _queryEpoch = 1;
  private readonly _queryStamps = new WeakMap<Collidable, number>();

  /**
   * @param cellSize The size of a single grid cell. E.g. if walls are 2 units, use 2.
   * @param tableSize The number of hash buckets. Use a prime number for fewer collisions.
   */
  constructor(cellSize: number = 2, tableSize: number = 4093) {
    this.cellSize = cellSize;
    this._tableSize = tableSize;
    this._dirtyBuckets = new Int32Array(tableSize);
    this._bucketDirty = new Uint8Array(tableSize);
    for (let i = 0; i < this._tableSize; i++) {
      this._cells.push([]);
    }
  }

  /**
   * Inserts an object into the spatial hash based on its bounding volume.
   */
  public insert(obj: Collidable): void {
    if (!obj.bounds) return;

    this._computeCellRange(obj.bounds);
    const startCellX = this._rangeScratch[0]!;
    const endCellX = this._rangeScratch[1]!;
    const startCellZ = this._rangeScratch[2]!;
    const endCellZ = this._rangeScratch[3]!;

    for (let x = startCellX; x <= endCellX; x++) {
      for (let z = startCellZ; z <= endCellZ; z++) {
        const hash = this._getHash(x, z);
        const list = this._cells[hash]!;
        if (!list.includes(obj)) {
          if (0 === list.length && 0 === this._bucketDirty[hash]!) {
            this._bucketDirty[hash] = 1;
            this._dirtyBuckets[this._dirtyCount++] = hash;
          }
          list.push(obj);
        }
      }
    }
  }

  /**
   * Clears the spatial hash.
   */
  public clear(): void {
    for (let i = 0; i < this._dirtyCount; i++) {
      const bucketIdx = this._dirtyBuckets[i]!;
      this._cells[bucketIdx]!.length = 0;
      this._bucketDirty[bucketIdx] = 0;
    }
    this._dirtyCount = 0;
  }

  /**
   * Queries for potential collisions in the given volume's area.
   */
  public query(volume: BoundingVolume, outResult: Collidable[]): void {
    this._computeCellRange(volume);
    const startCellX = this._rangeScratch[0]!;
    const endCellX = this._rangeScratch[1]!;
    const startCellZ = this._rangeScratch[2]!;
    const endCellZ = this._rangeScratch[3]!;
    const epoch = ++this._queryEpoch;

    for (let x = startCellX; x <= endCellX; x++) {
      for (let z = startCellZ; z <= endCellZ; z++) {
        const hash = this._getHash(x, z);
        const list = this._cells[hash]!;
        for (let i = 0; i < list.length; i++) {
          const obj = list[i]!;
          if (this._queryStamps.get(obj) === epoch) continue;
          if (obj.bounds && obj.bounds.intersectsVolume(volume)) {
            this._queryStamps.set(obj, epoch);
            outResult.push(obj);
          }
        }
      }
    }
  }

  /**
   * Queries for potential collisions along a ray on the XZ plane.
   * This is a simple broad-phase approach stepping along the ray direction.
   */
  public queryRay(
    ray: import("./Ray.js").Ray,
    outResult: Collidable[],
    maxDistance: number = 100,
  ): void {
    // Step size roughly half a cell to not miss any cells
    const stepSize = this.cellSize * 0.5;
    if (
      !(stepSize > 0) ||
      !Number.isFinite(stepSize) ||
      !(maxDistance >= 0) ||
      !Number.isFinite(maxDistance)
    ) {
      return;
    }
    const epoch = ++this._queryEpoch;
    for (let d = 0; d <= maxDistance; d += stepSize) {
      const px = ray.origin.x + ray.direction.x * d;
      const pz = ray.origin.z + ray.direction.z * d;

      const cx = Math.floor(px / this.cellSize);
      const cz = Math.floor(pz / this.cellSize);
      const hash = this._getHash(cx, cz);

      const list = this._cells[hash]!;
      for (let i = 0; i < list.length; i++) {
        const obj = list[i]!;
        if (this._queryStamps.get(obj) === epoch) continue;
        this._queryStamps.set(obj, epoch);
        outResult.push(obj);
      }
    }
  }

  /** Converts a bounding volume's XZ footprint (center ± broad radius) into cell-index bounds. */
  private _computeCellRange(volume: BoundingVolume): void {
    const r = volume.getBroadRadius();
    this._rangeScratch[0] = Math.floor((volume.center.x - r) / this.cellSize);
    this._rangeScratch[1] = Math.floor((volume.center.x + r) / this.cellSize);
    this._rangeScratch[2] = Math.floor((volume.center.z - r) / this.cellSize);
    this._rangeScratch[3] = Math.floor((volume.center.z + r) / this.cellSize);
  }

  private _getHash(x: number, z: number): number {
    let hash = (x * 73856093) ^ (z * 19349663);
    hash = hash % this._tableSize;
    if (hash < 0) hash += this._tableSize;
    return hash;
  }
}
