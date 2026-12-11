import { Vector3D } from "./Vector3D.js";
import { Matrix4 } from "./Matrix4.js";
import { Quaternion } from "./Quaternion.js";

/**
 * A pool for mathematical objects to reduce garbage collection pressure.
 */
export class MathPool {
  /** Maximum capacity per object pool to prevent unbounded memory retention. */
  public static readonly MAX_POOL_SIZE = 256;

  private static readonly _VECTOR_POOL: Vector3D[] = [];
  private static readonly _MATRIX_POOL: Matrix4[] = [];
  private static readonly _QUATERNION_POOL: Quaternion[] = [];

  private static _devChecks = false;
  private static readonly _inPool = new Set<object>();

  /**
   * Enables or disables debug-mode double-release checks.
   * When enabled, releasing an object already in the pool throws an error.
   */
  public static setDevChecks(enabled: boolean): void {
    this._devChecks = enabled;
    if (!enabled) {
      this._inPool.clear();
    }
  }

  /** Returns whether double-release debug checks are enabled. */
  public static isDevChecksEnabled(): boolean {
    return this._devChecks;
  }

  /** Clears all pools and debug state. */
  public static clear(): void {
    this._VECTOR_POOL.length = 0;
    this._MATRIX_POOL.length = 0;
    this._QUATERNION_POOL.length = 0;
    this._inPool.clear();
  }

  /**
   * Acquires a Vector3D from the pool.
   * @returns A Vector3D instance.
   */
  public static acquireVector(): Vector3D {
    const v = this._VECTOR_POOL.pop();
    if (v) {
      if (this._devChecks) {
        this._inPool.delete(v);
      }
      return v.set(0, 0, 0);
    }
    return new Vector3D();
  }

  /**
   * Releases a Vector3D back into the pool.
   * @param v The Vector3D to release.
   */
  public static releaseVector(v: Vector3D): void {
    if (this._devChecks) {
      if (this._inPool.has(v)) {
        throw new Error("MathPool: Double release of Vector3D detected");
      }
      this._inPool.add(v);
    }
    if (this._VECTOR_POOL.length < this.MAX_POOL_SIZE) {
      this._VECTOR_POOL.push(v);
    }
  }

  /**
   * Acquires a Matrix4 from the pool.
   * @returns A Matrix4 instance.
   */
  public static acquireMatrix(): Matrix4 {
    const m = this._MATRIX_POOL.pop();
    if (m) {
      if (this._devChecks) {
        this._inPool.delete(m);
      }
      return m.identity();
    }
    return new Matrix4();
  }

  /**
   * Releases a Matrix4 back into the pool.
   * @param m The Matrix4 to release.
   */
  public static releaseMatrix(m: Matrix4): void {
    if (this._devChecks) {
      if (this._inPool.has(m)) {
        throw new Error("MathPool: Double release of Matrix4 detected");
      }
      this._inPool.add(m);
    }
    if (this._MATRIX_POOL.length < this.MAX_POOL_SIZE) {
      this._MATRIX_POOL.push(m);
    }
  }

  /**
   * Acquires a Quaternion from the pool.
   * @returns A Quaternion instance.
   */
  public static acquireQuaternion(): Quaternion {
    const q = this._QUATERNION_POOL.pop();
    if (q) {
      if (this._devChecks) {
        this._inPool.delete(q);
      }
      return q.identity();
    }
    return new Quaternion();
  }

  /**
   * Releases a Quaternion back into the pool.
   * @param q The Quaternion to release.
   */
  public static releaseQuaternion(q: Quaternion): void {
    if (this._devChecks) {
      if (this._inPool.has(q)) {
        throw new Error("MathPool: Double release of Quaternion detected");
      }
      this._inPool.add(q);
    }
    if (this._QUATERNION_POOL.length < this.MAX_POOL_SIZE) {
      this._QUATERNION_POOL.push(q);
    }
  }
}
