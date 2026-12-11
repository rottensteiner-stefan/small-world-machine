#!/usr/bin/env python3
"""
Character gate audit (runs inside Blender: `blender -b --factory-startup -P audit_characters.py -- <args>`).

Profile-driven: every character ships a `character.profile.json` next to its GLB (in its own asset repo).
The engine holds no character names or paths. Driver: `.agents/scripts/check-characters.mjs`.

Args after `--`:
  <profile.json> [<profile.json> ...]   audit the model referenced by each profile (`model`, default `character.glb`)
  --model <glb>                         override model path (single profile only; for WIP outputs)
  --json <out.json>                     write machine-readable results

Gates (profile keys in brackets; a gate is skipped when its profile key is absent):
  G1  stature & grounding           [stature]
  G2  skeleton, sockets, skinning   [rig]
  G3  canonical bind pose           (always for humanoids; canonical-rest.mixamo.json)
  G4  bilateral symmetry            (always)
  G5  mesh integrity & normals      (always)
  G6  anthropometry                 [measures]
  G7  sole contact                  [soles]
  G8  relaxed hands                 [hands]
  G9  limb/torso separation         [limbSeparation]
  G10 belly silhouette              [belly]
  G11 UV layout                     [uv]
  G12 texture vibrancy              [texture]
  G13 budget                        [budget]
"""

import bpy
import bmesh
import json
import math
import os
import struct
import sys

import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
CANON_PATH = os.path.join(HERE, "canonical-rest.mixamo.json")
MX = "mixamorig:"

CORE_JOINTS = [
    "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
    "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand",
    "RightShoulder", "RightArm", "RightForeArm", "RightHand",
    "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase",
    "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase",
]
FINGERS = ["Thumb", "Index", "Middle", "Ring", "Pinky"]
FULL_FINGER_JOINTS = [f"{s}Hand{f}{i}" for s in ("Left", "Right") for f in FINGERS for i in (1, 2, 3)]
ARM_CHAIN = ("Arm", "ForeArm", "Hand")
TORSO = ("Hips", "Spine", "Spine1", "Spine2")


# ---------------------------------------------------------------------------
# GLB reading (bind pose straight from the file; independent of Blender bone-axis heuristics)
# ---------------------------------------------------------------------------

def read_glb(path):
    data = open(path, "rb").read()
    off, js, binc = 12, None, None
    while off < len(data):
        length, ctype = struct.unpack("<II", data[off:off + 8])
        chunk = data[off + 8:off + 8 + length]
        if ctype == 0x4E4F534A:
            js = json.loads(chunk)
        elif ctype == 0x004E4942:
            binc = chunk
        off += 8 + length
    return js, binc


def accessor(js, binc, idx):
    a = js["accessors"][idx]
    bv = js["bufferViews"][a["bufferView"]]
    n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
    dt = {5126: np.float32, 5123: np.uint16, 5121: np.uint8, 5125: np.uint32}[a["componentType"]]
    o = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    return np.frombuffer(binc, dtype=dt, count=a["count"] * n, offset=o).reshape(a["count"], n)


def bind_world(js, binc):
    """joint name -> 4x4 world bind matrix (glTF space)."""
    skin = js["skins"][0]
    ibm = accessor(js, binc, skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    return {js["nodes"][ji]["name"]: np.linalg.inv(ibm[k]) for k, ji in enumerate(skin["joints"])}


def rot3(m):
    r = np.array(m[:3, :3], dtype=np.float64)
    return r / np.linalg.norm(r, axis=0)


def quat_to_m3(q):
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


def angle_deg(r_a, r_b):
    c = (np.trace(r_a.T @ r_b) - 1.0) / 2.0
    return math.degrees(math.acos(max(-1.0, min(1.0, c))))


def vec_angle_deg(a, b):
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    c = float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-12))
    return math.degrees(math.acos(max(-1.0, min(1.0, c))))


# ---------------------------------------------------------------------------
# Report helpers
# ---------------------------------------------------------------------------

class Report:
    def __init__(self, name):
        self.name = name
        self.gates = {}
        self.current = None

    def gate(self, gid, title):
        self.current = gid
        self.gates[gid] = {"title": title, "ok": True, "lines": []}
        print(f"\n[{gid}: {title}]")

    def info(self, msg):
        self.gates[self.current]["lines"].append(msg)
        print(f"  {msg}")

    def check(self, ok, msg):
        mark = "PASS" if ok else "FAIL"
        self.gates[self.current]["lines"].append(f"{mark} {msg}")
        if not ok:
            self.gates[self.current]["ok"] = False
        print(f"  {'✅' if ok else '❌'} {msg}")
        return ok

    def in_range(self, value, rng, label, unit="cm", scale=100.0):
        lo, hi = rng
        v = value * scale
        return self.check(lo <= v <= hi, f"{label}: {v:.1f} {unit} (allowed [{lo}, {hi}])")

    @property
    def ok(self):
        return all(g["ok"] for g in self.gates.values())


# ---------------------------------------------------------------------------
# Scene helpers (Blender space: Z up, character faces -Y)
# ---------------------------------------------------------------------------

def import_model(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # merge_vertices: glTF stores seams as split vertices; without merging every UV island looks like a loose part
    bpy.ops.import_scene.gltf(filepath=path, merge_vertices=True)
    arms = [o for o in bpy.data.objects if o.type == "ARMATURE"]
    meshes = [o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() is not None]
    return (arms[0] if arms else None), meshes


def mesh_arrays(meshes):
    """World positions, per-vertex group weights by bone name, polygon lists; concatenated over skinned meshes."""
    pos, weights, polys, normals, uv_tris, mat_of_tri = [], [], [], [], [], []
    base = 0
    for o in meshes:
        me = o.data
        mw = o.matrix_world
        n = len(me.vertices)
        co = np.empty(n * 3, dtype=np.float64)
        me.vertices.foreach_get("co", co)
        co = co.reshape(n, 3)
        co = (np.array(mw)[:3, :3] @ co.T).T + np.array(mw.translation)
        pos.append(co)
        gnames = {vg.index: vg.name for vg in o.vertex_groups}
        for v in me.vertices:
            weights.append({gnames[g.group]: g.weight for g in v.groups if g.weight > 1e-4 and g.group in gnames})
        me.calc_loop_triangles()
        nrm = np.empty(len(me.loops) * 3, dtype=np.float64)
        me.corner_normals.foreach_get("vector", nrm)
        nrm = nrm.reshape(-1, 3)
        uvl = me.uv_layers.active.data if me.uv_layers.active else None
        for lt in me.loop_triangles:
            polys.append([base + me.loops[li].vertex_index for li in lt.loops])
            normals.append([nrm[li] for li in lt.loops])
            uv_tris.append([tuple(uvl[li].uv) for li in lt.loops] if uvl else None)
            mat = me.materials[lt.material_index] if me.materials and lt.material_index < len(me.materials) else None
            mat_of_tri.append(mat.name if mat else None)
        base += n
    return np.concatenate(pos), weights, polys, normals, uv_tris, mat_of_tri


def bone_head(arm, name):
    b = arm.data.bones.get(MX + name)
    return (arm.matrix_world @ b.head_local) if b else None


def weight_on(wdict, names):
    return sum(w for g, w in wdict.items() if g.replace(MX, "") in names)


# ---------------------------------------------------------------------------
# Gates
# ---------------------------------------------------------------------------

def g1_stature(rep, prof, pos):
    rep.gate("G1", "Stature & grounding")
    min_z, max_z = float(pos[:, 2].min()), float(pos[:, 2].max())
    rep.check(abs(min_z) <= 0.003, f"floor contact min_z = {min_z * 1000:+.1f} mm (allowed ±3 mm)")
    rep.in_range(max_z - min_z, prof["stature"], "mesh height")


def g2_skeleton(rep, prof, arm, weights):
    rep.gate("G2", "Skeleton, sockets & skinning")
    rig = prof["rig"]
    names = {b.name for b in arm.data.bones}
    rep.check(len(names) <= 64, f"joint count {len(names)} <= 64")
    required = [MX + j for j in CORE_JOINTS]
    if rig.get("skeleton") == "mixamo-full":
        required += [MX + j for j in FULL_FINGER_JOINTS]
    missing = [r.replace(MX, "") for r in required if r not in names]
    rep.check(not missing, f"required joints present ({len(required)})" + (f", missing: {missing[:8]}" if missing else ""))
    for s in rig.get("sockets", []) + rig.get("extraBones", []):
        rep.check(s in names, f"socket/extra bone {s}")
    unweighted = sum(1 for w in weights if not w)
    over4 = sum(1 for w in weights if len(w) > 4)
    rep.check(unweighted == 0, f"unweighted vertices: {unweighted}")
    rep.check(over4 == 0, f"vertices with > 4 influences: {over4}")


def g3_bind_pose(rep, bind):
    rep.gate("G3", "Canonical bind pose")
    canon = json.load(open(CANON_PATH))["joints"]
    tol = 1.0
    worst, worst_name, missing = 0.0, None, []
    for j in CORE_JOINTS:
        key = MX + j
        if key not in canon:
            continue
        if key not in bind:
            missing.append(j)
            continue
        a = angle_deg(quat_to_m3(canon[key]), rot3(bind[key]))
        if a > worst:
            worst, worst_name = a, j
    rep.check(not missing, f"core joints in skin: missing {missing}" if missing else "all core joints in skin")
    rep.check(worst <= tol, f"max bind-orientation deviation {worst:.3f} deg ({worst_name}) <= {tol} deg")


def g4_symmetry(rep, arm):
    rep.gate("G4", "Bilateral symmetry")
    worst = 0.0
    for seg in ("Shoulder", "Arm", "ForeArm", "Hand", "UpLeg", "Leg", "Foot", "ToeBase"):
        l, r = bone_head(arm, "Left" + seg), bone_head(arm, "Right" + seg)
        if l is None or r is None:
            continue
        err = max(abs(l.x + r.x), abs(l.y - r.y), abs(l.z - r.z))
        worst = max(worst, err)
    rep.check(worst <= 0.005, f"max L/R joint mismatch {worst * 100:.2f} cm <= 0.5 cm")


def g5_integrity(rep, prof, pos, weights, polys, normals):
    rep.gate("G5", "Mesh integrity & normal continuity")
    rep.check(bool(np.isfinite(pos).all()), "no NaN/Inf positions")
    # Hard normal breaks: coincident corners whose normals diverge. Face/neck must be fully smooth.
    corner_pos, corner_nrm, corner_head = [], [], []
    for tri, nt in zip(polys, normals):
        for vi, n in zip(tri, nt):
            corner_pos.append(pos[vi])
            corner_nrm.append(n)
            corner_head.append(weight_on(weights[vi], ("Head", "Neck")) >= 0.5)
    cp = np.round(np.array(corner_pos) / 1e-4).astype(np.int64)
    cn = np.array(corner_nrm)
    keys = {}
    breaks_head = breaks_all = 0
    seen = set()
    for i, k in enumerate(map(tuple, cp)):
        keys.setdefault(k, []).append(i)
    for k, idx in keys.items():
        if len(idx) < 2:
            continue
        n0 = cn[idx[0]]
        if any(vec_angle_deg(n0, cn[i]) > 20.0 for i in idx[1:]):
            if k in seen:
                continue
            seen.add(k)
            breaks_all += 1
            if any(corner_head[i] for i in idx):
                breaks_head += 1
    rep.info(f"hard normal breaks (>20 deg) whole mesh: {breaks_all}")
    allowed = prof.get("normals", {}).get("maxHeadBreaks", 0)
    rep.check(breaks_head <= allowed, f"hard normal breaks on head/neck: {breaks_head} <= {allowed}")


def hand_length(arm, pos, weights, side):
    wrist = bone_head(arm, side + "Hand")
    knuckle = bone_head(arm, side + "HandMiddle1")
    prefix = MX + side + "Hand"
    idx = [i for i, w in enumerate(weights) if sum(v for g, v in w.items() if g.startswith(prefix)) >= 0.5]
    if not idx or wrist is None or knuckle is None:
        return None
    # Hand length (DIN, fingers extended): wrist -> middle knuckle -> phalanges -> fingertip, along the joint chain,
    # so a relaxed curl does not shorten the measure. Rigs without full fingers: projection on the wrist->knuckle axis.
    m2, m3 = bone_head(arm, side + "HandMiddle2"), bone_head(arm, side + "HandMiddle3")
    if m2 is not None and m3 is not None:
        tip_idx = [i for i, w in enumerate(weights) if w.get(f"{MX}{side}HandMiddle3", 0.0) >= 0.5]
        tip = float(np.linalg.norm(pos[tip_idx] - np.array(m3), axis=1).max()) if tip_idx else 0.0
        return float((knuckle - wrist).length + (m2 - knuckle).length + (m3 - m2).length + tip)
    axis = np.array(knuckle - wrist)
    axis /= np.linalg.norm(axis)
    return float(((pos[idx] - np.array(wrist)) @ axis).max())


def g6_measures(rep, prof, arm, pos, weights):
    rep.gate("G6", "Anthropometry (profile targets)")
    m = prof["measures"]
    rep.info(f"source: {prof.get('din', {}).get('standard', 'n/a')} {prof.get('din', {}).get('sex', '')} P{prof.get('din', {}).get('percentile', '')}")
    if "handLength" in m:
        hl = {s: hand_length(arm, pos, weights, s) for s in ("Left", "Right")}
        for s, v in hl.items():
            if v is not None:
                rep.in_range(v, m["handLength"], f"{s} hand length")
        if None not in hl.values():
            rep.check(abs(hl["Left"] - hl["Right"]) <= 0.003, f"hand L/R difference {abs(hl['Left'] - hl['Right']) * 100:.2f} cm <= 0.3 cm")
    if "shoulderJointSpan" in m:
        l, r = bone_head(arm, "LeftArm"), bone_head(arm, "RightArm")
        rep.in_range((l - r).length, m["shoulderJointSpan"], "shoulder joint span (proxy for biacromial)")
    if "footLength" in m:
        for s in ("Left", "Right"):
            ankle, ball = bone_head(arm, s + "Foot"), bone_head(arm, s + "ToeBase")
            if ankle is None or ball is None:
                continue
            fwd = np.array([ball.x - ankle.x, ball.y - ankle.y, 0.0])
            fwd /= np.linalg.norm(fwd)
            rel = pos - np.array([ankle.x, ankle.y, 0.0])
            near = (pos[:, 2] < ankle.z * 0.8) & (np.linalg.norm(rel[:, :2], axis=1) < 0.25) & (np.sign(pos[:, 0]) == np.sign(ankle.x))
            proj = rel[near] @ fwd
            rep.in_range(float(proj.max() - proj.min()), m["footLength"], f"{s} foot/shoe length (along foot axis)")


def g7_soles(rep, prof, pos, weights):
    rep.gate("G7", "Sole contact")
    cfg = prof["soles"]
    tol = cfg.get("maxLiftMm", 4.0) / 1000.0
    for s in ("Left", "Right"):
        idx = [i for i, w in enumerate(weights) if weight_on(w, (s + "Foot", s + "ToeBase", s + "Toe_End")) >= 0.3]
        if not idx:
            rep.check(False, f"{s}: no foot-weighted vertices")
            continue
        p = pos[idx]
        front, back = p[:, 1].min(), p[:, 1].max()  # -Y = forward
        length = back - front
        toe = p[p[:, 1] <= front + 0.2 * length]
        heel = p[p[:, 1] >= back - 0.2 * length]
        rep.check(toe[:, 2].min() <= tol, f"{s} toe region lowest point {toe[:, 2].min() * 1000:.1f} mm <= {tol * 1000:.0f} mm (no upturned toe)")
        rep.check(heel[:, 2].min() <= tol, f"{s} heel region lowest point {heel[:, 2].min() * 1000:.1f} mm <= {tol * 1000:.0f} mm")


def g8_hands(rep, prof, bind):
    rep.gate("G8", "Relaxed hands")
    cfg = prof["hands"]
    for s in ("Left", "Right"):
        try:
            idx1 = rot3(bind[f"{MX}{s}HandIndex1"])[:, 1]
            pin1 = rot3(bind[f"{MX}{s}HandPinky1"])[:, 1]
            idx3 = rot3(bind[f"{MX}{s}HandIndex3"])[:, 1]
            mid1 = rot3(bind[f"{MX}{s}HandMiddle1"])[:, 1]
            mid3 = rot3(bind[f"{MX}{s}HandMiddle3"])[:, 1]
        except KeyError as e:
            rep.check(False, f"{s}: finger joint missing ({e})")
            continue
        spread = vec_angle_deg(idx1, pin1)
        curl_i = vec_angle_deg(idx1, idx3)
        curl_m = vec_angle_deg(mid1, mid3)
        rep.check(spread <= cfg.get("maxSpreadDeg", 22.0), f"{s} index/pinky spread {spread:.1f} deg <= {cfg.get('maxSpreadDeg', 22.0)}")
        lo, hi = cfg.get("curlDeg", [8.0, 65.0])
        rep.check(lo <= curl_i <= hi and lo <= curl_m <= hi, f"{s} relaxed curl index {curl_i:.1f} / middle {curl_m:.1f} deg in [{lo}, {hi}]")


def g9_limb_separation(rep, prof, arm, pos, weights, polys):
    rep.gate("G9", "Limb/torso separation")
    radius = prof["limbSeparation"].get("shoulderRadius", 0.14)
    fused = set()
    leaks = 0
    for s in ("Left", "Right"):
        sh = np.array(bone_head(arm, s + "Arm"))
        arm_names = tuple(s + n for n in ARM_CHAIN)
        far = np.linalg.norm(pos - sh, axis=1) > radius
        arm_dom = np.array([weight_on(w, arm_names) >= 0.6 for w in weights])
        torso_dom = np.array([weight_on(w, TORSO) >= 0.6 for w in weights])
        mixed = np.array([weight_on(w, arm_names) >= 0.2 and weight_on(w, TORSO) >= 0.2 for w in weights])
        leaks += int((mixed & far).sum())
        for tri in polys:
            a = [arm_dom[v] and far[v] for v in tri]
            t = [torso_dom[v] and far[v] for v in tri]
            if any(a) and any(t):
                fused.add(tuple(sorted(tri)))
    rep.check(leaks == 0, f"vertices sharing arm and torso weight away from the shoulder: {leaks}")
    rep.check(not fused, f"triangles bridging arm and torso surfaces (sleeve fused to coat): {len(fused)}")


def g10_belly(rep, prof, arm, pos):
    rep.gate("G10", "Belly silhouette")
    cfg = prof["belly"]
    hips, sp1, sp2, neck = (bone_head(arm, n) for n in ("Hips", "Spine1", "Spine2", "Neck"))
    torso_x = 0.12
    core = pos[np.abs(pos[:, 0]) <= torso_x]
    chest = core[(core[:, 2] >= sp2.z) & (core[:, 2] <= neck.z)]
    belly = core[(core[:, 2] >= hips.z) & (core[:, 2] <= sp1.z)]
    if len(chest) == 0 or len(belly) == 0:
        rep.check(False, "could not slice chest/abdomen bands")
        return
    # Forward = -Y; protrusion relative to the spine plane through the hips joint.
    chest_front = float(hips.y - chest[:, 1].min())
    belly_front = float(hips.y - belly[:, 1].min())
    over = belly_front - chest_front
    rep.info(f"chest front {chest_front * 100:.1f} cm, abdomen front {belly_front * 100:.1f} cm (from hip plane)")
    rep.check(over * 100 <= cfg.get("maxOverChestCm", 0.0), f"abdomen protrudes {over * 100:+.1f} cm vs chest (allowed <= {cfg.get('maxOverChestCm', 0.0)} cm)")


def rasterize_overlap(uv_tris, res=512):
    cover = np.zeros((res, res), dtype=np.uint16)
    for t in uv_tris:
        if t is None:
            continue
        p = np.array(t) * res
        x0, y0 = np.floor(p.min(axis=0)).astype(int)
        x1, y1 = np.ceil(p.max(axis=0)).astype(int)
        x0, y0 = max(x0, 0), max(y0, 0)
        x1, y1 = min(x1, res), min(y1, res)
        if x1 <= x0 or y1 <= y0:
            continue
        xs, ys = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        (ax, ay), (bx, by), (cx, cy) = p
        d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(d) < 1e-12:
            continue
        l1 = ((by - cy) * (xs - cx) + (cx - bx) * (ys - cy)) / d
        l2 = ((cy - ay) * (xs - cx) + (ax - cx) * (ys - cy)) / d
        inside = (l1 >= 0) & (l2 >= 0) & (l1 + l2 <= 1)
        cover[y0:y1, x0:x1] += inside.astype(np.uint16)
    used = (cover > 0).sum()
    return (cover > 1).sum() / max(used, 1), used / (res * res)


def uv_islands(face_ids, polys, uv_tris, min_share=0.0):
    """Count UV islands among `face_ids`; islands smaller than min_share of the faces are ignored (region-clipping
    crumbs at the face box border are not real charts)."""
    parent = {f: f for f in face_ids}

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    edge_owner = {}
    for f in face_ids:
        tri, uvs = polys[f], uv_tris[f]
        for k in range(3):
            a, b = tri[k], tri[(k + 1) % 3]
            ua, ub = tuple(np.round(uvs[k], 5)), tuple(np.round(uvs[(k + 1) % 3], 5))
            key = (min((a, ua), (b, ub)), max((a, ua), (b, ub)))
            if key in edge_owner:
                ra, rb = find(f), find(edge_owner[key])
                if ra != rb:
                    parent[ra] = rb
            else:
                edge_owner[key] = f
    sizes = {}
    for f in face_ids:
        r = find(f)
        sizes[r] = sizes.get(r, 0) + 1
    return sum(1 for n in sizes.values() if n >= min_share * len(face_ids))


def g11_uv(rep, prof, arm, pos, weights, polys, uv_tris):
    rep.gate("G11", "UV layout")
    cfg = prof["uv"]
    if any(t is None for t in uv_tris):
        rep.check(False, "triangles without UVs")
        return
    overlap, usage = rasterize_overlap(uv_tris)
    rep.info(f"UV space usage {usage * 100:.0f} %")
    rep.check(overlap <= cfg.get("maxOverlap", 0.01), f"UV overlap {overlap * 100:.2f} % <= {cfg.get('maxOverlap', 0.01) * 100:.1f} %")
    hb = bone_head(arm, "Head")
    def in_face(v):  # visible face: front of the skull between chin and brow (hood/scarf/ears excluded)
        p = pos[v]
        return (weight_on(weights[v], ("Head",)) >= 0.5 and abs(p[0]) < 0.075 and p[1] < hb.y - 0.03
                and hb.z - 0.06 < p[2] < hb.z + 0.14)
    head_faces = [f for f, tri in enumerate(polys) if all(in_face(v) for v in tri)]
    if not head_faces:
        rep.check(False, "no face triangles found")
        return
    islands = uv_islands(head_faces, polys, uv_tris, min_share=0.02)
    rep.check(islands <= cfg.get("maxHeadIslands", 4), f"face UV islands {islands} <= {cfg.get('maxHeadIslands', 4)}")
    # Local UV distortion per head triangle: anisotropy of the 3D->UV Jacobian (sigma_max / sigma_min).
    # Independent of intentional density changes (face denser than scalp is fine; sheared/stretched charts are not).
    aniso = []
    for f in head_faces:
        p0, p1, p2 = (pos[v] for v in polys[f])
        e1, e2 = p1 - p0, p2 - p0
        n = np.cross(e1, e2)
        if np.linalg.norm(n) < 1e-12:
            continue
        ax = e1 / np.linalg.norm(e1)
        ay = np.cross(n / np.linalg.norm(n), ax)
        P = np.array([[e1 @ ax, e2 @ ax], [e1 @ ay, e2 @ ay]])
        u = np.array(uv_tris[f])
        U = np.array([u[1] - u[0], u[2] - u[0]]).T
        if abs(np.linalg.det(P)) < 1e-14 or abs(np.linalg.det(U)) < 1e-14:
            aniso.append(1e3)
            continue
        sv = np.linalg.svd(U @ np.linalg.inv(P), compute_uv=False)
        aniso.append(sv[0] / max(sv[1], 1e-12))
    if not aniso:
        rep.check(False, "degenerate head UVs")
        return
    p95 = float(np.percentile(aniso, 95))
    rep.check(p95 <= cfg.get("maxHeadAnisotropy", 2.0), f"head UV distortion p95 = {p95:.2f} <= {cfg.get('maxHeadAnisotropy', 2.0)}")


def image_stats(rgb):
    mx, mn = rgb.max(axis=1), rgb.min(axis=1)
    sat = np.where(mx > 1e-4, (mx - mn) / np.maximum(mx, 1e-4), 0.0)
    return float(sat.mean()), float(mx.mean())


def g12_texture(rep, prof, profile_dir, pos, polys, uv_tris, mat_of_tri):
    rep.gate("G12", "Texture vibrancy vs. reference")
    cfg = prof["texture"]
    ref_path = os.path.normpath(os.path.join(profile_dir, cfg["reference"]))
    if not os.path.exists(ref_path):
        rep.info(f"reference not available locally ({cfg['reference']}); skipped")
        return
    img = None
    for m in bpy.data.materials:
        if m.use_nodes:
            for n in m.node_tree.nodes:
                if n.type == "BSDF_PRINCIPLED" and n.inputs["Base Color"].is_linked:
                    src = n.inputs["Base Color"].links[0].from_node
                    if src.type == "TEX_IMAGE" and src.image:
                        img = src.image
                        break
        if img:
            break
    if img is None:
        rep.check(False, "no base color texture found")
        return
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(h, w, 4)
    # Sample the texture where the mesh actually maps (area-weighted triangle centroids).
    samples, area = [], []
    for t, tri in zip(uv_tris, polys):
        c = np.array(t).mean(axis=0) % 1.0
        samples.append(px[int(c[1] * (h - 1)), int(c[0] * (w - 1)), :3])
        p = pos[tri]
        area.append(0.5 * np.linalg.norm(np.cross(p[1] - p[0], p[2] - p[0])))
    samples, area = np.array(samples), np.array(area)
    mx_, mn_ = samples.max(axis=1), samples.min(axis=1)
    sat_ = np.where(mx_ > 1e-4, (mx_ - mn_) / np.maximum(mx_, 1e-4), 0.0)
    tex_sat = float((sat_ * area).sum() / area.sum())  # area-weighted: small dense skin triangles must not dominate
    tex_val = float((mx_ * area).sum() / area.sum())
    ref = bpy.data.images.load(ref_path)
    rw, rh = ref.size
    rp = np.empty(rw * rh * 4, dtype=np.float32)
    ref.pixels.foreach_get(rp)
    rp = rp.reshape(-1, 4)[:, :3]
    mx, mn = rp.max(axis=1), rp.min(axis=1)
    fg = ~((mx > 0.90) & ((mx - mn) < 0.06))  # drop white studio background
    ref_sat, ref_val = image_stats(rp[fg])
    rep.info(f"texture sat {tex_sat:.3f} / value {tex_val:.3f}; reference sat {ref_sat:.3f} / value {ref_val:.3f}")
    rep.check(tex_sat >= cfg.get("minSaturationRatio", 0.8) * ref_sat, f"saturation ratio {tex_sat / max(ref_sat, 1e-6):.2f} >= {cfg.get('minSaturationRatio', 0.8)}")
    lo, hi = cfg.get("valueRatio", [0.75, 1.3])
    r = tex_val / max(ref_val, 1e-6)
    rep.check(lo <= r <= hi, f"brightness ratio {r:.2f} in [{lo}, {hi}] (washed out / muddy guard)")


def g13_budget(rep, prof, path, polys):
    rep.gate("G13", "Budget")
    b = prof["budget"]
    rep.check(len(polys) <= b["triangles"], f"triangles {len(polys):,} <= {b['triangles']:,}")
    size = os.path.getsize(path)
    rep.check(size <= b["bytes"], f"file size {size / 1e6:.2f} MB <= {b['bytes'] / 1e6:.2f} MB")
    limit = b.get("textureSize", 2048)
    big = [f"{i.name} {i.size[0]}x{i.size[1]}" for i in bpy.data.images if max(i.size) > limit]
    rep.check(not big, f"textures <= {limit} px" + (f": {big}" if big else ""))


def g14_hygiene(rep, prof, arm, meshes, pos, weights, polys):
    """Defects that rarely show in a static render but break shading/skinning: non-manifold or
    inconsistently wound edges, degenerate/sliver triangles, unnormalised weights, weights on far-away bones
    (bleed, e.g. hand weights on the hip), and tiny floating fragments."""
    rep.gate("G14", "Mesh & skin hygiene")
    cfg = prof.get("hygiene", {})
    nonman = flipped = frags = 0
    for o in meshes:
        bm = bmesh.new()
        bm.from_mesh(o.data)
        for e in bm.edges:
            if len(e.link_faces) > 2:
                nonman += 1
            elif len(e.link_faces) == 2:
                f0, f1 = e.link_faces
                a, b = e.verts
                i0 = [v for v in f0.verts].index(a)
                i1 = [v for v in f1.verts].index(a)
                same0 = f0.verts[(i0 + 1) % len(f0.verts)] == b
                same1 = f1.verts[(i1 + 1) % len(f1.verts)] == b
                if same0 == same1:
                    flipped += 1
        seen = set()
        for v in bm.verts:
            if v.index in seen:
                continue
            stack, comp = [v], 0
            seen.add(v.index)
            while stack:
                cur = stack.pop()
                comp += 1
                for e in cur.link_edges:
                    w = e.other_vert(cur)
                    if w.index not in seen:
                        seen.add(w.index)
                        stack.append(w)
            if comp < cfg.get("minFragmentVerts", 12):
                frags += 1
        bm.free()
    rep.check(nonman == 0, f"non-manifold edges (>2 faces): {nonman}")
    rep.check(flipped == 0, f"edges with inconsistent winding (flipped faces): {flipped}")
    rep.check(frags <= cfg.get("maxFragments", 0), f"floating fragments (< {cfg.get('minFragmentVerts', 12)} verts): {frags}")
    deg = sliver = 0
    for tri in polys:
        p = pos[tri]
        e = [np.linalg.norm(p[(k + 1) % 3] - p[k]) for k in range(3)]
        area = 0.5 * np.linalg.norm(np.cross(p[1] - p[0], p[2] - p[0]))
        if area < 1e-9:
            deg += 1
        elif 4 * math.sqrt(3) * area / max(sum(x * x for x in e), 1e-12) < 0.05:  # shape quality ~ min angle < ~3 deg
            sliver += 1
    rep.check(deg == 0, f"degenerate triangles (zero area): {deg}")
    rep.check(sliver <= cfg.get("maxSliverRatio", 0.002) * len(polys), f"sliver triangles: {sliver} ({sliver / max(len(polys), 1) * 100:.2f} %, allowed {cfg.get('maxSliverRatio', 0.002) * 100:.1f} %)")
    unnorm = sum(1 for w in weights if w and abs(sum(w.values()) - 1.0) > 0.02)
    rep.check(unnorm == 0, f"vertices with weight sum != 1: {unnorm}")
    # bleed: weight >= 0.2 on a bone whose segment is far from the vertex
    segs = {}
    for b in arm.data.bones:
        segs[b.name] = (np.array(arm.matrix_world @ b.head_local), np.array(arm.matrix_world @ b.tail_local))
    far = cfg.get("bleedDistance", 0.30)
    bleed = 0
    for i, w in enumerate(weights):
        for g, val in w.items():
            if val < 0.2 or g not in segs:
                continue
            h, t = segs[g]
            d = t - h
            s = np.clip(np.dot(pos[i] - h, d) / max(np.dot(d, d), 1e-12), 0, 1)
            if np.linalg.norm(pos[i] - (h + s * d)) > far:
                bleed += 1
                break
    rep.check(bleed <= cfg.get("maxBleed", 0), f"weight bleed (>= 0.2 on a bone > {far * 100:.0f} cm away): {bleed}")


ROM_POSES = [
    # (label, bone, mode, degrees): hinge = bend toward `dir` (Blender world), twist = about bone axis, swing = about world axis
    ("elbow 120", ("LeftForeArm", "RightForeArm"), "hinge", 120, (0, -1, 0.3)),
    ("knee 120", ("LeftLeg", "RightLeg"), "hinge", 120, (0, 1, 0)),
    ("forearm twist 80", ("LeftForeArm", "RightForeArm"), "twist", 80, None),
    ("wrist flex 60", ("LeftHand", "RightHand"), "hinge", 60, (0, 0, 1)),
    ("arm raise 70", ("LeftArm", "RightArm"), "hinge", 70, (0, 0, 1)),
    ("arm forward 80", ("LeftArm", "RightArm"), "hinge", 80, (0, -1, 0)),
    ("hip flex 80", ("LeftUpLeg", "RightUpLeg"), "hinge", 80, (0, -1, 0)),
    ("spine twist 35", ("Spine1",), "twist", 35, None),
    ("neck turn 60", ("Neck",), "twist", 60, None),
]


def g15_rom(rep, prof, arm, meshes):
    """Range-of-motion stress poses: linear-blend-skinning artefacts (candy-wrapper twist, elbow/knee volume
    collapse, shoulder/hip stretching). Per pose: lowest triangle-area ratio and highest edge stretch vs rest."""
    from mathutils import Quaternion as Q, Vector as V
    rep.gate("G15", "Range-of-motion deformation")
    cfg = prof["rom"]
    min_area, max_stretch = cfg.get("minAreaRatio", 0.25), cfg.get("maxEdgeStretch", 2.0)
    dg = bpy.context.evaluated_depsgraph_get()

    def snapshot():
        dg.update()
        tri_area, edge_len = [], []
        for o in meshes:
            e = o.evaluated_get(dg)
            me = e.to_mesh()
            co = np.array([v.co[:] for v in me.vertices])
            me.calc_loop_triangles()
            t = np.array([lt.vertices[:] for lt in me.loop_triangles])
            tri_area.append(0.5 * np.linalg.norm(np.cross(co[t[:, 1]] - co[t[:, 0]], co[t[:, 2]] - co[t[:, 0]]), axis=1))
            ed = np.array([ed.vertices[:] for ed in me.edges])
            edge_len.append(np.linalg.norm(co[ed[:, 0]] - co[ed[:, 1]], axis=1))
            e.to_mesh_clear()
        return np.concatenate(tri_area), np.concatenate(edge_len)

    for pb in arm.pose.bones:
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = Q()
    rest_a, rest_l = snapshot()
    ok_area = rest_a > 1e-10
    for label, bones, mode, deg, d in ROM_POSES:
        for name in bones:
            pb = arm.pose.bones.get(MX + name)
            if pb is None:
                continue
            ang = math.radians(deg)
            axis_y = (arm.matrix_world.to_3x3() @ pb.bone.matrix_local.to_3x3() @ V((0, 1, 0))).normalized()
            if mode == "twist":
                qw = Q(axis_y, ang)
            else:
                want = V(d)
                if name.startswith("Right") and d[0] != 0:
                    want.x = -want.x
                ax = axis_y.cross(want)
                if ax.length < 1e-6:
                    continue
                qw = Q(ax.normalized(), ang)
            # world rotation -> local pose rotation (rest-relative)
            bm3 = arm.matrix_world.to_3x3() @ pb.bone.matrix_local.to_3x3()
            pb.rotation_quaternion = (bm3.inverted() @ qw.to_matrix() @ bm3).to_quaternion()
        a, l = snapshot()
        ratio = a[ok_area] / rest_a[ok_area]
        stretch = l / np.maximum(rest_l, 1e-9)
        lo = float(np.percentile(ratio, 0.2))
        hi = float(np.percentile(stretch, 99.8))
        rep.check(lo >= min_area and hi <= max_stretch, f"{label:18s} area ratio p0.2 = {lo:.2f} (>= {min_area}), edge stretch p99.8 = {hi:.2f} (<= {max_stretch})")
        for name in bones:
            pb = arm.pose.bones.get(MX + name)
            if pb is not None:
                pb.rotation_quaternion = Q()


# ---------------------------------------------------------------------------

def audit(profile_path, model_override=None):
    prof = json.load(open(profile_path))
    pdir = os.path.dirname(os.path.abspath(profile_path))
    path = model_override or os.path.join(pdir, prof.get("model", "character.glb"))
    rep = Report(prof.get("name", prof.get("id", profile_path)))
    print("\n" + "=" * 64 + f"\nAUDIT {rep.name} ({prof.get('id')})\n{path}\n" + "=" * 64)
    if not os.path.exists(path):
        rep.gate("G0", "Model file")
        rep.check(False, f"missing: {path}")
        return rep
    js, binc = read_glb(path)
    bind = bind_world(js, binc) if js.get("skins") else {}
    arm, meshes = import_model(path)
    if arm is None or not meshes:
        rep.gate("G0", "Model file")
        rep.check(False, "no armature or skinned mesh")
        return rep
    pos, weights, polys, normals, uv_tris, mat_of_tri = mesh_arrays(meshes)
    humanoid = prof.get("class", "humanoid") == "humanoid"

    if "stature" in prof:
        g1_stature(rep, prof, pos)
    if "rig" in prof:
        g2_skeleton(rep, prof, arm, weights)
    if humanoid:
        g3_bind_pose(rep, bind)
    g4_symmetry(rep, arm)
    g5_integrity(rep, prof, pos, weights, polys, normals)
    if "measures" in prof:
        g6_measures(rep, prof, arm, pos, weights)
    if "soles" in prof:
        g7_soles(rep, prof, pos, weights)
    if "hands" in prof:
        g8_hands(rep, prof, bind)
    if "limbSeparation" in prof:
        g9_limb_separation(rep, prof, arm, pos, weights, polys)
    if "belly" in prof:
        g10_belly(rep, prof, arm, pos)
    if "uv" in prof:
        g11_uv(rep, prof, arm, pos, weights, polys, uv_tris)
    if "texture" in prof:
        g12_texture(rep, prof, pdir, pos, polys, uv_tris, mat_of_tri)
    if "budget" in prof:
        g13_budget(rep, prof, path, polys)
    g14_hygiene(rep, prof, arm, meshes, pos, weights, polys)
    if "rom" in prof:
        g15_rom(rep, prof, arm, meshes)
    return rep


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out_json, model = None, None
    profiles = []
    i = 0
    while i < len(args):
        if args[i] == "--json":
            out_json = args[i + 1]
            i += 2
        elif args[i] == "--model":
            model = args[i + 1]
            i += 2
        else:
            profiles.append(args[i])
            i += 1
    if not profiles:
        print("usage: blender -b --factory-startup -P audit_characters.py -- <character.profile.json>... [--model x.glb] [--json out.json]")
        sys.exit(2)
    if model and len(profiles) != 1:
        print("--model requires exactly one profile")
        sys.exit(2)
    reports = [audit(p, model) for p in profiles]
    print("\n" + "=" * 64 + "\nSUMMARY")
    for r in reports:
        failed = [f"{g}" for g, v in r.gates.items() if not v["ok"]]
        print(f"  {r.name:24s} {'PASS' if r.ok else 'FAIL ' + ','.join(failed)}")
    if out_json:
        json.dump([{"name": r.name, "ok": r.ok, "gates": r.gates} for r in reports], open(out_json, "w"), indent=1)
    sys.exit(0 if all(r.ok for r in reports) else 1)


if __name__ == "__main__":
    main()
