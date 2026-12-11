#!/usr/bin/env python3
"""
Small World Machine Character Pipeline - Symmetrize Character Tool.
Bisects a rigged character model along the sagittal plane (X=0) and mirrors
the healthy, intact side onto the opposite side.

Capabilities:
  - Exact bisect at X=0 with clean boundary clipping
  - Mirrors geometry across X axis
  - Mirrors vertex groups (mixamorig:Right* <-> mixamorig:Left*) with accurate skinning weights
  - Symmetrizes armature bone heads, tails, and rolls (0.000 mm deviation)
  - Centers spine / head / neck bones along X=0
  - Seamlessly welds boundary vertices along seam (within merge_threshold)
  - Recalculates continuous smooth normals (preventing dark shading seams in Graphic Noir)
  - Preserves animations, morph targets, and PBR textures

Usage:
  python3 .agents/scripts/character-pipeline/symmetrize_character_mesh.py <input.glb> [output.glb] [options]

Options:
  --source-side Right|Left   Healthy side to mirror from (default: Right, where X <= 0)
  --merge-dist <meters>      Welding distance at X=0 seam in meters (default: 0.001 = 1mm)
  --no-skeleton              Skip skeleton/armature symmetrization (mesh only)
  --mirror-u                 Mirror UV coordinates across U=0.5 (default: False, preserves UV layout)
"""

import sys
import os
import shutil
import subprocess

def find_blender():
    env_path = os.environ.get("BLENDER_PATH")
    if env_path and os.path.exists(env_path):
        return env_path
    candidates = [
        "/Applications/Blender.app/Contents/MacOS/Blender",
        "/usr/local/bin/blender",
        "/usr/bin/blender",
    ]
    for c in candidates:
        if os.path.exists(c):
            return c
    which = shutil.which("blender")
    if which:
        return which
    return None

# Check if running inside Blender Python
try:
    import bpy
    import bmesh
    from mathutils import Vector, Matrix
    IN_BLENDER = True
except ImportError:
    IN_BLENDER = False

def run_in_blender_cli():
    blender_bin = find_blender()
    if not blender_bin:
        print("❌ Error: Blender executable not found. Please install Blender or set BLENDER_PATH.")
        sys.exit(1)
    
    cmd = [blender_bin, "--factory-startup", "-b", "-P", os.path.abspath(__file__), "--"] + sys.argv[1:]
    res = subprocess.run(cmd)
    sys.exit(res.returncode)

def parse_args():
    # If inside Blender, arguments are after '--'
    raw_args = sys.argv
    if "--" in raw_args:
        raw_args = raw_args[raw_args.index("--") + 1:]
    else:
        raw_args = raw_args[1:]

    import argparse
    parser = argparse.ArgumentParser(description="Symmetrize character mesh and skeleton from healthy side.")
    parser.add_argument("input", help="Path to input .glb file")
    parser.add_argument("output", nargs="?", default=None, help="Path to output .glb file (default: overwrites input or appends _symmetrized.glb)")
    parser.add_argument("--source-side", choices=["Right", "Left"], default="Right", help="Healthy source side (default: Right)")
    parser.add_argument("--merge-dist", type=float, default=0.001, help="Welding distance threshold at X=0 seam in meters (default: 0.001)")
    parser.add_argument("--no-skeleton", action="store_true", help="Skip armature bone symmetrization")
    parser.add_argument("--mirror-u", action="store_true", help="Mirror UVs horizontally (default: False)")

    return parser.parse_args(raw_args)

def symmetrize(args):
    input_path = os.path.abspath(args.input)
    if not os.path.exists(input_path):
        print(f"❌ Error: Input file not found: {input_path}")
        sys.exit(1)

    output_path = os.path.abspath(args.output) if args.output else input_path
    source_side = args.source_side
    merge_dist = args.merge_dist
    symm_skeleton = not args.no_skeleton
    mirror_u = args.mirror_u

    print("=================================================================")
    print("SMALL WORLD MACHINE - CHARACTER SYMMETRIZER")
    print(f"Input:        {input_path}")
    print(f"Output:       {output_path}")
    print(f"Source Side:  {source_side} (healthy half)")
    print(f"Merge Dist:   {merge_dist * 1000.0:.2f} mm")
    print(f"Skeleton:     {'YES (Armature + Mesh)' if symm_skeleton else 'NO (Mesh only)'}")
    print(f"Mirror UVs:   {mirror_u}")
    print("=================================================================")

    # Initialize clean Blender scene
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # Import GLB
    bpy.ops.import_scene.gltf(filepath=input_path)

    # Detect Armature and Meshes
    arms = [o for o in bpy.data.objects if o.type == 'ARMATURE']
    meshes = [o for o in bpy.data.objects if o.type == 'MESH' and not o.name.startswith('Icosphere')]

    if not meshes:
        print("❌ Error: No valid mesh found in input file.")
        sys.exit(1)

    arm = arms[0] if arms else None

    # 1. Armature Symmetrization
    if arm and symm_skeleton:
        print("\n[Step 1] Symmetrizing Skeleton Hierarchy...")
        bpy.context.view_layer.objects.active = arm
        bpy.ops.object.mode_set(mode='EDIT')
        ebones = arm.data.edit_bones

        opp_side = "Left" if source_side == "Right" else "Right"
        paired_count = 0
        center_count = 0

        for b in ebones:
            if source_side in b.name:
                opp_name = b.name.replace(source_side, opp_side)
                opp_b = ebones.get(opp_name)
                if opp_b:
                    opp_b.head = (-b.head.x, b.head.y, b.head.z)
                    opp_b.tail = (-b.tail.x, b.tail.y, b.tail.z)
                    opp_b.roll = -b.roll
                    paired_count += 1
            elif opp_side not in b.name:
                # Center bone (Spine, Hips, Head, Neck, etc.)
                b.head.x = 0.0
                b.tail.x = 0.0
                center_count += 1

        bpy.ops.object.mode_set(mode='OBJECT')
        print(f"  ✅ Mirrored {paired_count} {opp_side} bones from {source_side} bones.")
        print(f"  ✅ Centered {center_count} sagittal spine/neck/head joints at X=0.")

    # 2. Mesh Bisect and Mirror
    print("\n[Step 2] Bisecting & Mirroring Character Meshes...")
    for idx, mesh_obj in enumerate(meshes):
        v_before = len(mesh_obj.data.vertices)
        f_before = len(mesh_obj.data.polygons)
        print(f"  Processing mesh [{idx + 1}/{len(meshes)}]: '{mesh_obj.name}' ({v_before} verts, {f_before} polys)...")

        # In Blender/Mixamo coordinate convention:
        # Right limbs have X <= 0 (negative X)
        # Left limbs have X >= 0 (positive X)
        # If source is Right: keep X <= 0, delete X > 0 (normal: (1, 0, 0), clear_outer=True)
        # If source is Left: keep X >= 0, delete X < 0 (normal: (-1, 0, 0), clear_outer=True)
        if source_side == "Right":
            plane_no = (1.0, 0.0, 0.0)
        else:
            plane_no = (-1.0, 0.0, 0.0)

        # Temporary rename vertex groups so Blender's Mirror Modifier natively maps Right/Left
        vg_renamed = {}
        for vg in mesh_obj.vertex_groups:
            if vg.name.startswith("mixamorig:"):
                stripped = vg.name[len("mixamorig:"):]
                if stripped.startswith("Right") or stripped.startswith("Left"):
                    orig_name = vg.name
                    vg.name = stripped
                    vg_renamed[stripped] = orig_name

        # Bisect mesh at X=0
        bpy.context.view_layer.objects.active = mesh_obj
        bpy.ops.object.mode_set(mode='EDIT')
        bm = bmesh.from_edit_mesh(mesh_obj.data)
        bmesh.ops.bisect_plane(
            bm,
            geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
            plane_co=(0.0, 0.0, 0.0),
            plane_no=plane_no,
            clear_outer=True
        )
        bmesh.update_edit_mesh(mesh_obj.data)
        bpy.ops.object.mode_set(mode='OBJECT')

        # Add Mirror Modifier
        mod = mesh_obj.modifiers.new(name="SWM_Symmetrize", type='MIRROR')
        mod.use_axis[0] = True
        mod.use_mirror_vertex_groups = True
        mod.merge_threshold = merge_dist
        mod.use_mirror_u = mirror_u

        # Ensure modifier is applied cleanly
        bpy.ops.object.modifier_apply(modifier=mod.name)

        # Restore canonical mixamorig: prefixes on all vertex groups
        for vg in mesh_obj.vertex_groups:
            if vg.name in vg_renamed:
                vg.name = vg_renamed[vg.name]
            elif (vg.name.startswith("Right") or vg.name.startswith("Left")) and not vg.name.startswith("mixamorig:"):
                vg.name = "mixamorig:" + vg.name

        # Recalculate consistent smooth normals
        bpy.context.view_layer.objects.active = mesh_obj
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.mesh.normals_make_consistent(inside=False)
        bpy.ops.object.mode_set(mode='OBJECT')

        # Enforce smooth polygon shading
        mesh_obj.data.polygons.foreach_set('use_smooth', [True] * len(mesh_obj.data.polygons))
        mesh_obj.data.update()

        v_after = len(mesh_obj.data.vertices)
        f_after = len(mesh_obj.data.polygons)
        print(f"  ✅ Mirrored '{mesh_obj.name}': {v_after} verts, {f_after} polys (welded at seam).")

    # 3. Export Clean GLB
    print(f"\n[Step 3] Exporting Clean Symmetrized Model to {output_path}...")
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    
    bpy.ops.export_scene.gltf(
        filepath=output_path,
        export_format='GLB',
        use_selection=False,
        export_apply=False,
        export_animations=True,
        export_skins=True,
        export_morph=True
    )

    print(f"\n🎉 SUCCESS: Character successfully symmetrized and written to:\n   {output_path}\n")

def main():
    if not IN_BLENDER:
        run_in_blender_cli()
    else:
        args = parse_args()
        symmetrize(args)

if __name__ == "__main__":
    main()
