# Character Pipeline & Verification Guide

This guide establishes the production standards, verification gates, calibration toolchain, and post-mortem failure ledger for humanoid and stylized character assets in **Small World Machine**.

---

## 1. Executive Summary & Design Constraints

Characters in Small World Machine operate under strict real-time constraints designed for cross-platform WebGL1, WebGL2, and WebGPU parity:

* **Skeletal Uniform Limit ($\le 64$ Bones):** GPU skinning passes pack bone transformation matrices into uniform arrays. Models must strictly respect a maximum budget of 64 joints to prevent uniform buffer overflow on low-tier mobile devices and WebGL1 fallback paths.
* **Zero-GC Frame Loop:** Skeleton updates, inverse-bind matrix multiplications, and bone socket attachments must run without per-frame garbage collection allocations.
* **Canonical Skeleton Hierarchy:** All humanoid animations (`idle_1`, `walking`, `running_1`, etc.) are retargeted against a unified Mixamo skeleton hierarchy (`mixamorig:*`).
* **Deterministic Anthropometry:** Human mannequins adhere to **DIN 33402-2** (West-European P50 anthropometric percentiles), ensuring realistic, consistent proportions between male and female models.
* **Graphic Noir NPR Rendering:** The engine's signature graphic cell-shading and Sobel edge-detection pipelines require continuous vertex normals and clean UV unwraps; broken normals or non-manifold seams produce immediate high-contrast black shards.

---

## 2. The 6 Architectural Verification Gates

Every character committed to `public/assets/kits/characters/**` (or upstream asset repos) must pass the automated verification suite:

```bash
npm run check:characters
```

The runner evaluates all production models against six mandatory technical gates:

```
[Character File: character.glb]
       │
       ├── Gate 1: Metric Height & Floor Grounding (min Y == 0.000m, target height ±0.015m)
       ├── Gate 2: Skeleton Hierarchy & <=64 Bone Budget & Required Sockets
       ├── Gate 3: Canonical Rest-Pose Alignment (CANON_WORLD_M3)
       ├── Gate 4: Bilateral Skeletal Symmetry (Left/Right delta <= 0.020m)
       ├── Gate 5: Mesh Integrity & Normal Continuity (Smooth shading, zero NaN/Inf)
       └── Gate 6: Anthropometric DIN Proportions (DIN 33402-2 hand length, broad shoulders)
```

| Gate | Name | Technical Invariant & Verification Criteria |
| :--- | :--- | :--- |
| **Gate 1** | **Metric Height & Grounding** | `min_z == 0.000 m` (soles flat on the floor, tolerance $\pm 0.005\,\text{m}$ / 5 mm). Total height matches target within $\pm 0.015\,\text{m}$ (Male: $1.800\,\text{m}$, Female: $1.700\,\text{m}$, SpaceGirl: $1.600\,\text{m}$, Yoshi: $1.000\,\text{m}$). |
| **Gate 2** | **Skeleton Hierarchy & Budget** | Joint hierarchy follows canonical Mixamo (`mixamorig:*`), total bone count $\le 64$, required item sockets present (`mixamorig:LeftHandMiddle1`, `mixamorig:RightHandMiddle1`) and end joints (`mixamorig:HeadTop_End`). |
| **Gate 3** | **Canonical Rest-Pose Alignment** | Zero-tilt rest pose aligned with `CANON_WORLD_M3` ($0.000^\circ$ angular error). |
| **Gate 4** | **Bilateral Skeletal Symmetry** | Left and right limb bones mirrored across sagittal plane ($X=0$) must match within $\le 0.020\,\text{m}$ (2.0 cm), guarding against AI turnaround depth asymmetry. |
| **Gate 5** | **Mesh Integrity & Normals** | Single continuous skinned mesh, continuous welded vertex normals (zero faceted polygons on faces/chests), zero NaN/Inf coordinates. |
| **Gate 6** | **DIN Anthropometric Scaling** | Humanoid hands and limbs calibrated to DIN 33402-2 (Male P50 hand: $19.0\,\text{cm}$, Female P50 hand: $17.5\,\text{cm}$), natural broad shoulder span ($\ge 0.38\,\text{m}$ for adult male). |

---

## 3. Post-Mortem Ledger: The 8 Historical Failure Modes

During the development and rebuild of the production characters, multiple failure modes emerged from the intersection of generative 2D/3D AI, auto-riggers, and real-time engine shaders. Below is the comprehensive post-mortem ledger detailing the exact root cause and the engineering solution for each problem.

### Problem 1: Sagittal Turnaround Asymmetry (The 28.5 cm Forward-Arm Twist)

* **Symptom:** In 3D engine animations, the character's left arm was pushed unnaturally forward while the right arm was tucked back, producing a twisted, lopsided posture.
* **Root Cause:** 2D illustration generators (Midjourney, Seedream) naturally draw turnarounds with dynamic poses, dramatic lighting, or hand gestures. Multi-view 3D generators (Meshy, Tripo) faithfully reconstruct this depth variation into 3D geometry, baking an asymmetric $28.5\,\text{cm}$ sagittal ($Z$-axis) offset between the left and right arms.
* **Solution:**
  1. Enforce orthographic, symmetrical 3-view turnaround prompts with zero dynamic arm posing.
  2. Implement **Gate 4 (Bilateral Skeletal Symmetry)** to reject any character with limb asymmetry $> 2.0\,\text{cm}$.
  3. Provide `symmetrize_character_mesh.py` to bisect the model along the sagittal plane ($X=0$) and mirror the healthy side.

### Problem 2: Auto-Rigging Rest-Pose Wrung-Towel Distortion

* **Symptom:** Wrists buckled, forearms pinched like candy wrappers, and shoulders flared upwards when playing standard walk or idle cycles.
* **Root Cause:** When an auto-rigger (Mixamo, AccuRig) processes an asymmetrical or pre-rotated mesh, it attempts to fit a canonical symmetrical skeleton by twisting bone roll angles and offset matrices. When symmetrical engine animation clips are applied, the discrepancy between the twisted bind pose and the animation rest pose deforms the skinning like a wrung towel.
* **Solution:**
  1. Ensure the mesh rest pose has zero angular tilt and clean T-pose / A-pose symmetry before rigging.
  2. Enforce bone roll mirroring in `symmetrize_character_mesh.py` (`opp_b.roll = -b.roll`).
  3. Validate multi-clip animation playback with orthographic visual QA (`render_lineup_qa.py`).

### Problem 3: Graphic Noir Face Normal Discontinuities (The Shattered Polygon Artifact)

* **Symptom:** In the Graphic Noir render mode, the character's face appeared shattered like broken porcelain, with pitch-black jagged polygons across the nose, cheeks, and forehead.
* **Root Cause:** Real-time Non-Photorealistic Rendering (NPR) relies heavily on smooth vertex normals for light ramp thresholding and edge detection. When meshes undergo baking or format conversions with unmerged vertex seams or faceted vertex normals (discontinuity $> 3^\circ$), the cell shader abruptly transitions from full light to pitch black across adjacent triangles.
* **Solution:**
  1. Weld boundary vertices along the sagittal seam within a $1\,\text{mm}$ threshold (`merge_dist = 0.001`).
  2. Enforce explicit smooth polygon shading (`use_smooth = True`) and recalculate consistent outward normals (`normals_make_consistent(inside=False)`).
  3. Audit mesh normal continuity in Gate 5.

### Problem 4: Cartoon Anthropometry Contamination

* **Symptom:** Human characters developed pear-shaped torsos, drooping shoulders, and undersized hands after automated re-topology or generation passes.
* **Root Cause:** Heuristics and rigging templates trained on stylized mascots or non-human characters (e.g. Yoshi) apply different anatomical ratios (e.g., enlarged heads, short arms, wide hips). Applying these rules to human models ruins their adult heroic silhouette.
* **Solution:**
  1. Classify models strictly as either `is_humanoid: True` (Novotny Male, Female) or `is_humanoid: False` (Yoshi).
  2. Bind humanoid models to strict **DIN 33402-2** West-European P50 anthropometric measurements in Gate 6.

### Problem 5: Floor Grounding & Helper Mesh Leaks

* **Symptom:** Automated QA reported that characters were sinking $1.000\,\text{m}$ below the floor (`min_y = -1.000m`), despite the shoes visibly resting on the floor.
* **Root Cause:** Blender's glTF importer generates internal 42-vertex helper meshes (such as `Icosphere` or `Cube`) to visualize custom bone shapes or empty pivot locators at the world origin or root bone. Naive bounding-box calculators included these helper meshes in the calculation.
* **Solution:** Filter out helper meshes during bounding box audits (`[o for o in bpy.data.objects if o.type == 'MESH' and not o.name.startswith(('Icosphere', 'Cube'))]`).

### Problem 6: Uniform vs. Per-Side Hand Calibration

* **Symptom:** Calibrating hand length using a single global scale factor resulted in one hand reaching the exact DIN target while the opposite hand remained too small or too large.
* **Root Cause:** Due to minor asymmetric baking or mesh sculpting, the left and right hand meshes possessed slightly different baseline lengths.
* **Solution:** Calibrate left and right hand bones and vertex clusters independently (`calibrate_novotny_proportions.py`), measuring and scaling each wrist-to-middle-finger span separately to the DIN P50 target ($19.0\,\text{cm}$ male, $17.5\,\text{cm}$ female).

### Problem 7: Bilateral Symmetry Tolerance Calibration ($\le 2.0\,\text{cm}$)

* **Symptom:** Extremely tight symmetry checks ($< 5\,\text{mm}$) falsely rejected valid models with natural clothing folds or minor pelvic weight shifts. Conversely, loose checks ($> 5.0\,\text{cm}$) allowed deformed limbs to pass.
* **Root Cause:** Game characters have minor stylistic asymmetries (e.g. collar lapels, belt buckles, asymmetrical jacket folds) spanning $1.0 - 1.9\,\text{cm}$.
* **Solution:** Calibrate Gate 4 to a threshold of $\le 0.020\,\text{m}$ ($2.0\,\text{cm}$). This reliably detects the $28.5\,\text{cm}$ AI twist while permitting natural styling details.

### Problem 8: Hero Decal Projection vs. Texture Baking

* **Symptom:** High-frequency chest decals (e.g. SpaceGirl's varsity "25" crop top or jacket insignias) suffered from warped numbers and pixelated edge artifacts.
* **Root Cause:** Direct multi-view AI texture re-projection attempts to re-synthesize text and logos from perspective photos, resulting in illegible squiggles.
* **Solution:** Maintain clean base textures, and project decals orthographically onto the UV layout or composite high-resolution SVG/PNG graphics onto the base color map.

---

## 4. Production Toolchain & CLI Usage

The character pipeline tools reside in `.agents/scripts/character-pipeline/` and can be invoked either directly via Python or through engine NPM scripts.

### 4.1. Automated Verification Suite

Run the full 6-gate architectural audit:

```bash
npm run check:characters
```

To run the audit directly with Blender:

```bash
python3 .agents/scripts/character-pipeline/audit_characters.py
```

### 4.2. Symmetrization Tool (`symmetrize_character_mesh.py`)

When one half of a character model is damaged, twisted, or distorted by generative AI while the opposite half is intact, use `symmetrize_character_mesh.py` to mirror the healthy half:

```bash
# Symmetrize using the Right half (healthy side)
python3 .agents/scripts/character-pipeline/symmetrize_character_mesh.py \
  path/to/character.glb \
  path/to/symmetrized.glb \
  --source-side Right

# Symmetrize using the Left half
python3 .agents/scripts/character-pipeline/symmetrize_character_mesh.py \
  path/to/character.glb \
  path/to/symmetrized.glb \
  --source-side Left
```

#### What `symmetrize_character_mesh.py` Does:

1. **Skeleton Hierarchy Symmetrization:**
   * Reads bone head, tail, and roll from the source side (`mixamorig:Right*`).
   * Perfectly mirrors the coordinates onto the opposite side (`mixamorig:Left*`):
     $$\vec{P}_{\text{target}} = (-X_{\text{source}}, Y_{\text{source}}, Z_{\text{source}})$$
     $$\text{Roll}_{\text{target}} = -\text{Roll}_{\text{source}}$$
   * Centers all sagittal spine, neck, and head bones along $X = 0$.
2. **Mesh Bisection & Mirroring:**
   * Bisects the mesh along $X = 0$, removing the damaged side.
   * Maps vertex groups (`mixamorig:Right*` $\leftrightarrow$ `mixamorig:Left*`) to ensure skinning weights are transferred symmetrically.
   * Welds seam vertices along $X = 0$ within `--merge-dist` ($1\,\text{mm}$ default).
   * Recalculates outward-facing, continuous smooth vertex normals.
3. **Lossless GLB Export:**
   * Exports an optimized glTF binary preserving animations, morph targets, and PBR textures.

### 4.3. Lossless DIN Proportion Calibration (`calibrate_novotny_proportions.py`)

To calibrate hand size or arm length without re-baking textures or disturbing facial geometry:

```bash
python3 .agents/scripts/character-pipeline/calibrate_novotny_proportions.py
```

This operates directly on binary glTF buffers (`POSITION`, `NORMAL`, `inverseBindMatrices`), adjusting vertex clusters weighted to the hands to conform to DIN 33402-2.

### 4.4. Multi-Clip Orthographic QA (`render_lineup_qa.py`)

Renders all 4 production characters side-by-side in high-resolution orthographic view across key animation states:

```bash
python3 .agents/scripts/character-pipeline/render_lineup_qa.py
```

Outputs 4 comprehensive lineup renders:
* `production_lineup_rest.png` (Canonical Rest Pose)
* `production_lineup_idle1.png` (Idle 1 Animation)
* `production_lineup_walking.png` (Walk Cycle Animation)
* `production_lineup_running.png` (Run Cycle Animation)

---

## 5. In-Engine Asset Architecture

Production character assets live in canonical locations across the repository family and are symlinked into the engine for runtime access:

```
small-world-machine/public/assets/kits/characters/
├── player_male/character.glb    <── symlink to the-whisper/mannequin/player-male/character.glb
├── player_female/character.glb  <── symlink to the-whisper/mannequin/player-female/character.glb
├── spacegirl/character.glb      <── symlink to small-world-machine-assets/characters/spacegirl/character.glb
└── yoshi/character.glb          <── symlink to small-world-machine-assets-local/characters/yoshi/character.glb
```

### Shared Animation Library

All humanoid characters share the modular animation clips located in:
`the-whisper/public/assets/the-whisper/mannequin/shared/anim/`

* `idle_1.glb` & `idle_2.glb`
* `walking.glb`
* `running_1.glb` & `running_2.glb`
* `combat_idle.glb`
* `talking_1.glb` & `talking_2.glb`

Because all humanoid rigs pass **Gate 2**, **Gate 3**, and **Gate 4**, any shared animation clip plays identically across all characters with zero retargeting drift or joint twisting.
