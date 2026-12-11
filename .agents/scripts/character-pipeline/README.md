# Small World Machine - Character Pipeline & Verification Suite

This directory contains the automated verification, diagnostic gates, and calibration routines for production humanoid and stylized characters in Small World Machine.

---

## 1. Architectural Gates (Mandatory Invariants)

Every character committed to the engine (`public/assets/kits/characters/**`) must pass the 6 automated gates enforced by:

```bash
npm run check:characters
```

| Gate | Name | Technical Invariant & Tolerances |
| :--- | :--- | :--- |
| **Gate 1** | **Metric Height & Grounding** | `min_z == 0.000 m` (soles flat on floor, tolerance $\pm 0.005\,\text{m}$), total height matches target within $\pm 0.02\,\text{m}$ (Male: 1.80m, Female: 1.70m, SpaceGirl: 1.60m, Yoshi: 1.00m). |
| **Gate 2** | **Skeleton Hierarchy & Budget** | Joint hierarchy follows canonical Mixamo (`mixamorig:*`), total bone count $\le 64$ (WebGPU uniform array limit), required grip sockets present (`mixamorig:LeftHandMiddle1`, `mixamorig:RightHandMiddle1`) and end joints (`mixamorig:HeadTop_End`). |
| **Gate 3** | **Canonical Rest-Pose Alignment** | Zero-tilt rest pose aligned with `CANON_WORLD_M3` ($0.000^\circ$ angular error). |
| **Gate 4** | **Bilateral Skeletal Symmetry** | Left and right limb bones mirrored across sagittal plane ($X=0$) must match within $\le 0.020\,\text{m}$ (2.0 cm), guarding against AI turnaround depth asymmetry (e.g. Meshy 28.5 cm forward-arm twist). |
| **Gate 5** | **Mesh Integrity & Normals** | Single continuous skinned mesh, continuous welded vertex normals (zero faceted polygons on faces/chests), zero NaN/Inf coordinates. |
| **Gate 6** | **DIN Anthropometric Scaling** | Humanoid hands and limbs calibrated to DIN 33402-2 (Male P50 hand: $19.0\,\text{cm}$, Female P50 hand: $17.5\,\text{cm}$), natural broad shoulder span ($\ge 0.38\,\text{m}$ for adult male). |

---

## 2. Multi-Clip Visual Lineup QA

To visually verify animation retargeting, arm swing posture, and zero wrist buckling across engine animations:

```bash
python3 .agents/scripts/character-pipeline/render_lineup_qa.py
```

Renders all 4 production characters side-by-side in high-resolution orthographic view across:
- **Rest Pose** (T/A-pose canonical alignment)
- **Idle 1** (`idle_1.glb`)
- **Walking** (`walking.glb`)
- **Running 1** (`running_1.glb`)

---

## 3. Calibration & Repair Routines

- `symmetrize_character_mesh.py`: Bisects character along sagittal plane ($X=0$), mirrors the healthy side to the opposite side, mirrors vertex groups (`mixamorig:Right*` <-> `mixamorig:Left*`), centers spine/neck/head joints at $X=0$, symmetrizes bone heads/tails/rolls, welds seam vertices, and recalculates continuous smooth normals.
- `calibrate_novotny_proportions.py`: Lossless DIN 33402-2 hand and arm proportion calibration operating directly on glTF binary buffers (`POSITION`, `NORMAL`, `inverseBindMatrices`), keeping facial and garment geometry 100% bit-for-bit untouched.

