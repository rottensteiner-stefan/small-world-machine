#!/usr/bin/env python3
"""
Multi-clip Lineup QA Renderer for Small World Machine Production Characters.
Renders all 4 characters side-by-side across:
  - Canonical Rest Pose
  - Idle 1
  - Walking
  - Running 1
"""

import bpy
import json
import math
import struct
import os
from mathutils import Euler, Matrix, Quaternion, Vector

OUT = "/Users/stefan.rottensteiner/.gemini/antigravity-acp/brain/acdad27d-d627-4752-82d1-7b3bcaab5298"
ANIM_DIR = "/Users/stefan.rottensteiner/Projekte/rottensteiner-stefan/the-whisper/public/assets/the-whisper/mannequin/shared/anim"

CHARACTERS = [
    ("Novotny_Male", "/Users/stefan.rottensteiner/Projekte/rottensteiner-stefan/the-whisper/public/assets/the-whisper/mannequin/player-male/character.glb", -1.65),
    ("Novotny_Female", "/Users/stefan.rottensteiner/Projekte/rottensteiner-stefan/the-whisper/public/assets/the-whisper/mannequin/player-female/character.glb", -0.55),
    ("SpaceGirl", "/Users/stefan.rottensteiner/Projekte/rottensteiner-stefan/small-world-machine-assets/characters/spacegirl/character.glb", 0.55),
    ("Yoshi", "/Users/stefan.rottensteiner/Projekte/rottensteiner-stefan/small-world-machine-assets-local/characters/yoshi/character.glb", 1.65),
]

RX_M90 = Matrix.Rotation(-math.pi / 2.0, 4, "X")

def sample_clip_rotations(anim_path: str, t_sec: float) -> dict:
    if not os.path.exists(anim_path):
        print(f"Warning: Anim not found: {anim_path}")
        return {}
    with open(anim_path, "rb") as f:
        f.read(12)
        clen, _ = struct.unpack("<II", f.read(8))
        j = json.loads(f.read(clen))
        blen, _ = struct.unpack("<II", f.read(8))
        b = f.read(blen)
    if not j.get("animations"):
        return {}
    anim = j["animations"][0]
    rot_tracks = {}
    for ch in anim["channels"]:
        target = ch["target"]
        if target.get("path") != "rotation":
            continue
        nm = j["nodes"][target["node"]].get("name", "")
        samp = anim["samplers"][ch["sampler"]]
        tacc = j["accessors"][samp["input"]]
        tbv = j["bufferViews"][tacc["bufferView"]]
        toff = tbv.get("byteOffset", 0) + tacc.get("byteOffset", 0)
        ts = list(struct.unpack_from(f"<{tacc['count']}f", b, toff))
        vacc = j["accessors"][samp["output"]]
        vbv = j["bufferViews"][vacc["bufferView"]]
        voff = vbv.get("byteOffset", 0) + vacc.get("byteOffset", 0)
        qs = [
            Quaternion((v[3], v[0], v[1], v[2])).normalized()
            for v in (struct.unpack_from("<4f", b, voff + i * 16) for i in range(vacc["count"]))
        ]
        if t_sec <= ts[0]:
            q = qs[0]
        elif t_sec >= ts[-1]:
            q = qs[-1]
        else:
            q = qs[-1]
            for i in range(len(ts) - 1):
                if ts[i] <= t_sec <= ts[i + 1]:
                    u = (t_sec - ts[i]) / max(1e-7, ts[i + 1] - ts[i])
                    q1, q2 = qs[i], qs[i + 1]
                    if q1.dot(q2) < 0.0:
                        q2 = -q2
                    q = q1.slerp(q2, u).normalized()
                    break
        rot_tracks[nm] = q
    return rot_tracks


def get_gltf_rest_qs(arm) -> dict:
    out = {}
    for b in arm.data.bones:
        if b.parent is None:
            out[b.name] = (RX_M90 @ b.matrix_local.to_3x3().to_4x4()).to_quaternion().normalized()
        else:
            out[b.name] = (b.parent.matrix_local.inverted() @ b.matrix_local).to_quaternion().normalized()
    return out


def render_clip_lineup(anim_path: str or None, t_sec: float, out_path: str, title: str) -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rot_tracks = sample_clip_rotations(anim_path, t_sec) if anim_path else {}

    for label, path, x_pos in CHARACTERS:
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=path)
        added = [o for o in bpy.data.objects if o not in before]

        arm = None
        mesh_obj = None
        for o in added:
            if o.type == "EMPTY" or o.name.startswith("Icosphere"):
                bpy.data.objects.remove(o, do_unlink=True)
            elif o.type == "ARMATURE":
                o.name = f"{label}_Armature"
                o.data.name = f"{label}_Armature"
                o.location = (x_pos, 0.0, 0.0)
                arm = o
            elif o.type == "MESH":
                o.name = f"{label}_Mesh"
                o.data.name = f"{label}_Mesh"
                mesh_obj = o

        if rot_tracks and arm:
            rest_qs = get_gltf_rest_qs(arm)
            for pb in arm.pose.bones:
                q_clip = rot_tracks.get(pb.name)
                q_rest = rest_qs.get(pb.name)
                if q_clip is None or q_rest is None:
                    continue
                pb.rotation_mode = "QUATERNION"
                pb.rotation_quaternion = (q_rest.inverted() @ q_clip).normalized()

    # Studio Floor
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, -0.02))
    floor = bpy.context.active_object
    floor.name = "StudioFloor"
    floor.scale = (5.5, 2.0, 0.04)
    floor_mat = bpy.data.materials.new("FloorMat")
    floor_mat.use_nodes = True
    bsdf = floor_mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.12, 0.13, 0.15, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.85
    floor.data.materials.append(floor_mat)

    # Lighting
    key_data = bpy.data.lights.new("KeyLight", "SUN")
    key_data.energy = 2.8
    key_obj = bpy.data.objects.new("KeyLight", key_data)
    bpy.context.scene.collection.objects.link(key_obj)
    key_obj.rotation_euler = Euler((math.radians(52.0), math.radians(15.0), math.radians(-22.0)))

    fill_data = bpy.data.lights.new("FillLight", "SUN")
    fill_data.energy = 1.2
    fill_obj = bpy.data.objects.new("FillLight", fill_data)
    bpy.context.scene.collection.objects.link(fill_obj)
    fill_obj.rotation_euler = Euler((math.radians(65.0), math.radians(-20.0), math.radians(135.0)))

    # Orthographic Front Camera
    cam_data = bpy.data.cameras.new("FrontCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 4.6
    cam = bpy.data.objects.new("FrontCam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = Vector((0.0, -5.0, 0.88))
    cam.rotation_euler = Euler((math.pi / 2.0, 0.0, 0.0), "XYZ")
    bpy.context.scene.camera = cam

    world = bpy.data.worlds.new("StudioWorld")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.18, 0.20, 0.24, 1.0)
    bpy.context.scene.world = world

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 900
    scene.render.filepath = out_path
    bpy.ops.render.render(write_still=True)
    print(f"[{title}] Rendered: {out_path}")

def main():
    print("Rendering 4-Character Production Lineups...")
    
    # 1. Canonical Rest Pose (T-Pose / A-Pose check)
    render_clip_lineup(None, 0.0, f"{OUT}/production_lineup_rest.png", "Rest Pose")

    # 2. Idle 1
    render_clip_lineup(f"{ANIM_DIR}/idle_1.glb", 1.0, f"{OUT}/production_lineup_idle1.png", "Idle 1")

    # 3. Walking
    render_clip_lineup(f"{ANIM_DIR}/walking.glb", 0.5, f"{OUT}/production_lineup_walking.png", "Walking")

    # 4. Running 1
    render_clip_lineup(f"{ANIM_DIR}/running_1.glb", 0.4, f"{OUT}/production_lineup_running.png", "Running 1")

    print("\n✅ All 4 lineup QA renders completed successfully!")

if __name__ == "__main__":
    main()
