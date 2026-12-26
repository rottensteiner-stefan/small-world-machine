/**
 * Vertex skinning algorithm used by a `Skeleton` / `SkinnedMesh`.
 *
 * Defaults to `LINEAR_BLEND` so existing rigs and golden baselines stay bit-identical.
 * Set `skeleton.skinningMode = SkinningMode.DUAL_QUATERNION` to prevent candy-wrapper
 * volume collapse under strong joint twists (e.g. 33-bone Mixamo forearms/shoulders).
 */
export enum SkinningMode {
  /** Classic 4-bone Linear Blend Skinning (LBS). */
  LINEAR_BLEND = 0,
  /** Dual Quaternion Skinning (DLB, Kavan et al. 2008). */
  DUAL_QUATERNION = 1,
}
