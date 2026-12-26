import { describe, expect, it } from "vitest";
import {
  blendDualQuats,
  createDualQuaternion,
  mat4ToDualQuat,
  transformPointByDualQuat,
  transformVectorByQuat,
} from "../../src/core/animation/DualQuaternion.js";
import { Skeleton } from "../../src/core/animation/Skeleton.js";
import { SkinningMode } from "../../src/enums/SkinningMode.js";
import { Matrix4 } from "../../src/math/Matrix4.js";
import { Quaternion } from "../../src/math/Quaternion.js";

function composeTRS(
  tx: number,
  ty: number,
  tz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  sx = 1,
  sy = 1,
  sz = 1,
): Matrix4 {
  const m = new Matrix4();
  const q = new Quaternion(qx, qy, qz, qw);
  q.normalize();
  const x2 = q.x + q.x;
  const y2 = q.y + q.y;
  const z2 = q.z + q.z;
  const xx = q.x * x2;
  const xy = q.x * y2;
  const xz = q.x * z2;
  const yy = q.y * y2;
  const yz = q.y * z2;
  const zz = q.z * z2;
  const wx = q.w * x2;
  const wy = q.w * y2;
  const wz = q.w * z2;
  const d = m.data;
  d[0] = (1 - (yy + zz)) * sx;
  d[1] = (xy + wz) * sx;
  d[2] = (xz - wy) * sx;
  d[3] = 0;
  d[4] = (xy - wz) * sy;
  d[5] = (1 - (xx + zz)) * sy;
  d[6] = (yz + wx) * sy;
  d[7] = 0;
  d[8] = (xz + wy) * sz;
  d[9] = (yz - wx) * sz;
  d[10] = (1 - (xx + yy)) * sz;
  d[11] = 0;
  d[12] = tx;
  d[13] = ty;
  d[14] = tz;
  d[15] = 1;
  return m;
}

function mulMat4Point(m: Matrix4, px: number, py: number, pz: number): [number, number, number] {
  const d = m.data;
  return [
    d[0]! * px + d[4]! * py + d[8]! * pz + d[12]!,
    d[1]! * px + d[5]! * py + d[9]! * pz + d[13]!,
    d[2]! * px + d[6]! * py + d[10]! * pz + d[14]!,
  ];
}

function mulMat4Vector(m: Matrix4, vx: number, vy: number, vz: number): [number, number, number] {
  const d = m.data;
  return [
    d[0]! * vx + d[4]! * vy + d[8]! * vz,
    d[1]! * vx + d[5]! * vy + d[9]! * vz,
    d[2]! * vx + d[6]! * vy + d[10]! * vz,
  ];
}

function expectVecClose(
  actual: ArrayLike<number>,
  expected: readonly [number, number, number],
  eps = 1e-4,
): void {
  expect(Math.abs(actual[0]! - expected[0])).toBeLessThanOrEqual(eps);
  expect(Math.abs(actual[1]! - expected[1])).toBeLessThanOrEqual(eps);
  expect(Math.abs(actual[2]! - expected[2])).toBeLessThanOrEqual(eps);
}

describe("DualQuaternion (DLB shader parity)", () => {
  it("defaults Skeleton.skinningMode to LINEAR_BLEND", () => {
    const skel = new Skeleton();
    expect(skel.skinningMode).toBe(SkinningMode.LINEAR_BLEND);
  });

  it("converts the identity matrix to an identity dual quaternion", () => {
    const id = new Matrix4();
    const dq = createDualQuaternion();
    const scale = mat4ToDualQuat(id.data, 0, dq.real, dq.dual);

    expect(scale).toBeCloseTo(1, 6);
    expect(dq.real[0]).toBeCloseTo(0, 6);
    expect(dq.real[1]).toBeCloseTo(0, 6);
    expect(dq.real[2]).toBeCloseTo(0, 6);
    expect(dq.real[3]).toBeCloseTo(1, 6);
    expect(dq.dual[0]).toBeCloseTo(0, 6);
    expect(dq.dual[1]).toBeCloseTo(0, 6);
    expect(dq.dual[2]).toBeCloseTo(0, 6);
    expect(dq.dual[3]).toBeCloseTo(0, 6);
  });

  it("matches Matrix4 transforms across all four Shepperd quaternion branches", () => {
    const deg = Math.PI / 180;
    const cases: readonly { name: string; mat: Matrix4 }[] = [
      {
        name: "trace > 0 (35 deg diagonal + translation)",
        mat: composeTRS(1.2, -0.4, 2.7, Math.sin(17.5 * deg), 0.3, -0.2, Math.cos(17.5 * deg)),
      },
      {
        name: "m00 dominant (180 deg around X)",
        mat: composeTRS(-0.8, 1.5, 0.3, 1, 0, 0, 0),
      },
      {
        name: "m11 dominant (180 deg around Y)",
        mat: composeTRS(0.5, -1.1, 2.0, 0, 1, 0, 0),
      },
      {
        name: "m22 dominant (180 deg around Z)",
        mat: composeTRS(2.2, 0.4, -0.9, 0, 0, 1, 0),
      },
      {
        name: "90 deg around Y + offset",
        mat: composeTRS(-1.4, 0.2, 0.6, 0, Math.sin(45 * deg), 0, Math.cos(45 * deg)),
      },
      {
        name: "180 deg around normalized diagonal (1,1,0)",
        mat: composeTRS(0.3, 0.7, -0.5, Math.SQRT1_2, Math.SQRT1_2, 0, 0),
      },
    ];

    const point: readonly [number, number, number] = [0.13, -0.27, 0.41];
    const dir: readonly [number, number, number] = [0.3, 0.6, -0.74];
    const dq = createDualQuaternion();
    const outP = new Float32Array(3);
    const outV = new Float32Array(3);

    for (const c of cases) {
      const scale = mat4ToDualQuat(c.mat.data, 0, dq.real, dq.dual);
      expect(scale, c.name).toBeCloseTo(1, 5);

      transformPointByDualQuat(point[0], point[1], point[2], dq.real, dq.dual, scale, outP);
      expectVecClose(outP, mulMat4Point(c.mat, point[0], point[1], point[2]));

      transformVectorByQuat(dir[0], dir[1], dir[2], dq.real, outV);
      expectVecClose(outV, mulMat4Vector(c.mat, dir[0], dir[1], dir[2]));
    }
  });

  it("preserves full limb radius under 180 deg twist where LBS collapses to zero", () => {
    const id = new Matrix4();
    const twist180 = composeTRS(0, 0, 0, 0, 1, 0, 0);
    const dq0 = createDualQuaternion();
    const dq1 = createDualQuaternion();
    mat4ToDualQuat(id.data, 0, dq0.real, dq0.dual);
    mat4ToDualQuat(twist180.data, 0, dq1.real, dq1.dual);

    // Classic candy-wrapper test: ring point (0.05, 0, 0) halfway between 0 deg and 180 deg Y twist.
    const lbsX = 0.5 * (id.data[0]! * 0.05) + 0.5 * (twist180.data[0]! * 0.05);
    expect(Math.abs(lbsX)).toBeCloseTo(0, 6);

    const outR = new Float32Array(4);
    const outD = new Float32Array(4);
    const ok = blendDualQuats([dq0.real, dq1.real], [dq0.dual, dq1.dual], [0.5, 0.5], outR, outD);
    expect(ok).toBe(true);

    const outP = new Float32Array(3);
    transformPointByDualQuat(0.05, 0, 0, outR, outD, 1, outP);
    const radius = Math.hypot(outP[0]!, outP[1]!, outP[2]!);
    expect(radius).toBeCloseTo(0.05, 6);
  });

  it("is invariant to antipodal quaternion negation", () => {
    const m0 = composeTRS(0.2, 0.5, -0.3, 0, 0.3826834, 0, 0.9238795);
    const m1 = composeTRS(-0.1, 0.7, 0.4, 0.25, -0.4, 0.1, 0.876);
    const dq0 = createDualQuaternion();
    const dq1 = createDualQuaternion();
    mat4ToDualQuat(m0.data, 0, dq0.real, dq0.dual);
    mat4ToDualQuat(m1.data, 0, dq1.real, dq1.dual);

    const dq1NegR = new Float32Array([-dq1.real[0]!, -dq1.real[1]!, -dq1.real[2]!, -dq1.real[3]!]);
    const dq1NegD = new Float32Array([-dq1.dual[0]!, -dq1.dual[1]!, -dq1.dual[2]!, -dq1.dual[3]!]);

    const rA = new Float32Array(4);
    const dA = new Float32Array(4);
    const rB = new Float32Array(4);
    const dB = new Float32Array(4);
    expect(blendDualQuats([dq0.real, dq1.real], [dq0.dual, dq1.dual], [0.6, 0.4], rA, dA)).toBe(
      true,
    );
    expect(blendDualQuats([dq0.real, dq1NegR], [dq0.dual, dq1NegD], [0.6, 0.4], rB, dB)).toBe(true);

    const pA = new Float32Array(3);
    const pB = new Float32Array(3);
    transformPointByDualQuat(0.11, 0.22, -0.07, rA, dA, 1, pA);
    transformPointByDualQuat(0.11, 0.22, -0.07, rB, dB, 1, pB);
    expectVecClose(pA, [pB[0]!, pB[1]!, pB[2]!], 1e-5);
  });

  it("picks the dominant non-zero bone as antipodality pivot when weights[0] is zero", () => {
    const dqZero = createDualQuaternion();
    const dqA = createDualQuaternion();
    const dqB = createDualQuaternion();
    // dqZero lies in the opposite hemisphere of dqA and dqB, but carries weight 0.
    dqZero.real.set([0, 0, 0, -1]);
    mat4ToDualQuat(composeTRS(0, 0.3, 0, 0, 0.7071068, 0, 0.7071068).data, 0, dqA.real, dqA.dual);
    mat4ToDualQuat(composeTRS(0, 0.3, 0, 0, -0.7071068, 0, -0.7071068).data, 0, dqB.real, dqB.dual);

    const r = new Float32Array(4);
    const d = new Float32Array(4);
    expect(
      blendDualQuats(
        [dqZero.real, dqA.real, dqB.real],
        [dqZero.dual, dqA.dual, dqB.dual],
        [0, 0.7, 0.3],
        r,
        d,
      ),
    ).toBe(true);

    // Real and dual parts remain orthogonal and normalized after DLB.
    expect(Math.hypot(r[0]!, r[1]!, r[2]!, r[3]!)).toBeCloseTo(1, 6);
    const rd = r[0]! * d[0]! + r[1]! * d[1]! + r[2]! * d[2]! + r[3]! * d[3]!;
    expect(Math.abs(rd)).toBeLessThanOrEqual(1e-6);

    const outP = new Float32Array(3);
    transformPointByDualQuat(0.1, 0, 0, r, d, 1, outP);
    expectVecClose(outP, [0, 0.3, -0.1], 1e-4);
  });

  it("preserves uniform scale and rejects mirrored or strongly non-uniform matrices", () => {
    const dq = createDualQuaternion();
    const uniformMat = composeTRS(1, 2, 3, 0, 0.7071068, 0, 0.7071068, 2, 2, 2);
    const scale = mat4ToDualQuat(uniformMat.data, 0, dq.real, dq.dual);
    expect(scale).toBeCloseTo(2, 5);

    const outP = new Float32Array(3);
    transformPointByDualQuat(0.5, 0.25, -0.1, dq.real, dq.dual, scale, outP);
    expectVecClose(outP, mulMat4Point(uniformMat, 0.5, 0.25, -0.1));

    const mirrored = composeTRS(0, 0, 0, 0, 0, 0, 1, -1, 1, 1);
    expect(mat4ToDualQuat(mirrored.data, 0, dq.real, dq.dual)).toBe(-1);

    const nonUniform = composeTRS(0, 0, 0, 0, 0, 0, 1, 1, 2, 1);
    expect(mat4ToDualQuat(nonUniform.data, 0, dq.real, dq.dual)).toBe(-1);
  });
});
