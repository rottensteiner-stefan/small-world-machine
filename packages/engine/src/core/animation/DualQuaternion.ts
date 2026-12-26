/**
 * Pure zero-allocation Dual Quaternion Skinning (DLB, Kavan et al. 2008) math helpers.
 *
 * Mirrors the vertex shader implementation in `base.vert.wgsl`,
 * `base_vertex_main.vert.glsl`, and `web_gl1/base.vert.glsl` line-for-line so unit tests
 * guard shader parity without requiring a GPU device.
 *
 * Quaternion layout: `[x, y, z, w]`. Matrix layout: column-major `Float32Array` (16 floats).
 */
export interface DualQuaternion {
  readonly real: Float32Array;
  readonly dual: Float32Array;
}

/**
 * Allocates a zeroed identity dual quaternion pair (`real = [0,0,0,1]`, `dual = [0,0,0,0]`).
 */
export function createDualQuaternion(): DualQuaternion {
  return {
    real: new Float32Array([0, 0, 0, 1]),
    dual: new Float32Array([0, 0, 0, 0]),
  };
}

/**
 * Converts a column-major affine 4×4 skinning matrix into a unit dual quaternion `(real, dual)`
 * and returns the average uniform scale factor. Returns `-1` when the matrix is mirrored
 * (`det < 0`) or carries strong non-uniform scale so callers fall back cleanly to LBS.
 */
export function mat4ToDualQuat(
  m: ArrayLike<number>,
  offset: number,
  outReal: Float32Array,
  outDual: Float32Array,
): number {
  const c0x = m[offset]!;
  const c0y = m[offset + 1]!;
  const c0z = m[offset + 2]!;
  const c1x = m[offset + 4]!;
  const c1y = m[offset + 5]!;
  const c1z = m[offset + 6]!;
  const c2x = m[offset + 8]!;
  const c2y = m[offset + 9]!;
  const c2z = m[offset + 10]!;

  const sx = Math.hypot(c0x, c0y, c0z);
  const sy = Math.hypot(c1x, c1y, c1z);
  const sz = Math.hypot(c2x, c2y, c2z);
  if (sx < 1e-6 || sy < 1e-6 || sz < 1e-6) return -1;

  const avgScale = (sx + sy + sz) / 3;
  if (
    Math.abs(sx - sy) > avgScale * 0.02 ||
    Math.abs(sx - sz) > avgScale * 0.02 ||
    Math.abs(sy - sz) > avgScale * 0.02
  ) {
    return -1;
  }

  const invSx = 1 / sx;
  const invSy = 1 / sy;
  const invSz = 1 / sz;

  const m00 = c0x * invSx;
  const m10 = c0y * invSx;
  const m20 = c0z * invSx;
  const m01 = c1x * invSy;
  const m11 = c1y * invSy;
  const m21 = c1z * invSy;
  const m02 = c2x * invSz;
  const m12 = c2y * invSz;
  const m22 = c2z * invSz;

  const det =
    m00 * (m11 * m22 - m12 * m21) - m01 * (m10 * m22 - m12 * m20) + m02 * (m10 * m21 - m11 * m20);
  if (det < 0) return -1;

  let qx: number;
  let qy: number;
  let qz: number;
  let qw: number;
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    qx = (m21 - m12) * s;
    qy = (m02 - m20) * s;
    qz = (m10 - m01) * s;
    qw = 0.25 / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
    qw = (m21 - m12) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
    qw = (m02 - m20) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
    qw = (m10 - m01) / s;
  }

  const qLen = Math.hypot(qx, qy, qz, qw);
  if (qLen < 1e-8) return -1;
  const invQLen = 1 / qLen;
  qx *= invQLen;
  qy *= invQLen;
  qz *= invQLen;
  qw *= invQLen;

  outReal[0] = qx;
  outReal[1] = qy;
  outReal[2] = qz;
  outReal[3] = qw;

  const tx = m[offset + 12]!;
  const ty = m[offset + 13]!;
  const tz = m[offset + 14]!;
  outDual[0] = 0.5 * (tx * qw + ty * qz - tz * qy);
  outDual[1] = 0.5 * (-tx * qz + ty * qw + tz * qx);
  outDual[2] = 0.5 * (tx * qy - ty * qx + tz * qw);
  outDual[3] = 0.5 * (-tx * qx - ty * qy - tz * qz);

  return avgScale;
}

/**
 * Dual Quaternion Linear Blending (DLB) of up to four dual quaternions with shortest-arc
 * antipodality alignment against the dominant bone and exact unit-dual re-normalization.
 * Returns `false` if the blended real quaternion cancels out to near zero.
 */
export function blendDualQuats(
  reals: readonly Float32Array[],
  duals: readonly Float32Array[],
  weights: readonly number[],
  outReal: Float32Array,
  outDual: Float32Array,
): boolean {
  let pivotIdx = 0;
  let maxW = -1;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i]!;
    if (w > maxW) {
      maxW = w;
      pivotIdx = i;
    }
  }
  const pivot = reals[pivotIdx];
  if (!pivot || maxW <= 0) return false;

  const px = pivot[0]!;
  const py = pivot[1]!;
  const pz = pivot[2]!;
  const pw = pivot[3]!;

  let rx = 0;
  let ry = 0;
  let rz = 0;
  let rw = 0;
  let dx = 0;
  let dy = 0;
  let dz = 0;
  let dw = 0;

  for (let i = 0; i < weights.length; i++) {
    const w = weights[i]!;
    if (w <= 1e-6) continue;
    const qr = reals[i]!;
    const qd = duals[i]!;
    const dot = px * qr[0]! + py * qr[1]! + pz * qr[2]! + pw * qr[3]!;
    const sw = dot < 0 ? -w : w;
    rx += qr[0]! * sw;
    ry += qr[1]! * sw;
    rz += qr[2]! * sw;
    rw += qr[3]! * sw;
    dx += qd[0]! * sw;
    dy += qd[1]! * sw;
    dz += qd[2]! * sw;
    dw += qd[3]! * sw;
  }

  const len = Math.hypot(rx, ry, rz, rw);
  if (len < 1e-6) return false;
  const invLen = 1 / len;
  rx *= invLen;
  ry *= invLen;
  rz *= invLen;
  rw *= invLen;
  dx *= invLen;
  dy *= invLen;
  dz *= invLen;
  dw *= invLen;

  // Enforce orthogonality (`dot(real, dual) == 0`) so blended screw motion stays pure rigid.
  const rd = rx * dx + ry * dy + rz * dz + rw * dw;
  outReal[0] = rx;
  outReal[1] = ry;
  outReal[2] = rz;
  outReal[3] = rw;
  outDual[0] = dx - rx * rd;
  outDual[1] = dy - ry * rd;
  outDual[2] = dz - rz * rd;
  outDual[3] = dw - rw * rd;
  return true;
}

/**
 * Rotates vector `v` by unit quaternion `qr` (`[x, y, z, w]`) into `out`.
 */
export function transformVectorByQuat(
  vx: number,
  vy: number,
  vz: number,
  qr: Float32Array,
  out: Float32Array,
): void {
  const qx = qr[0]!;
  const qy = qr[1]!;
  const qz = qr[2]!;
  const qw = qr[3]!;

  const uvx = qy * vz - qz * vy + qw * vx;
  const uvy = qz * vx - qx * vz + qw * vy;
  const uvz = qx * vy - qy * vx + qw * vz;

  out[0] = vx + 2 * (qy * uvz - qz * uvy);
  out[1] = vy + 2 * (qz * uvx - qx * uvz);
  out[2] = vz + 2 * (qx * uvy - qy * uvx);
}

/**
 * Transforms point `p` by a unit dual quaternion `(qr, qd)` and uniform scale `scale` into `out`.
 */
export function transformPointByDualQuat(
  px: number,
  py: number,
  pz: number,
  qr: Float32Array,
  qd: Float32Array,
  scale: number,
  out: Float32Array,
): void {
  const sx = px * scale;
  const sy = py * scale;
  const sz = pz * scale;
  transformVectorByQuat(sx, sy, sz, qr, out);

  const qx = qr[0]!;
  const qy = qr[1]!;
  const qz = qr[2]!;
  const qw = qr[3]!;
  const dx = qd[0]!;
  const dy = qd[1]!;
  const dz = qd[2]!;
  const dw = qd[3]!;

  const tx = 2 * (qw * dx - dw * qx + (qy * dz - qz * dy));
  const ty = 2 * (qw * dy - dw * qy + (qz * dx - qx * dz));
  const tz = 2 * (qw * dz - dw * qz + (qx * dy - qy * dx));

  out[0] = out[0]! + tx;
  out[1] = out[1]! + ty;
  out[2] = out[2]! + tz;
}
