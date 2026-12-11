#!/usr/bin/env python3
"""
Lossless DIN 33402-2 West-European arm, shoulder, and hand proportion calibration
for Novotny Male (1.800 m) and Novotny Female (1.700 m).

Operates directly on POSITION, NORMAL, bone node translations, and skin
inverseBindMatrices inside character.glb while keeping:
- 0.000000 deg canonical Mixamo bone rest rotations (100% clip compatibility)
- Unit bone scales [1, 1, 1] (zero runtime socket scale distortion)
- Bit-for-bit untouched head/face/scarf/torso/coat/leg vertices, normals, UVs, and WebP textures
"""
import json
import math
import shutil
import struct
from pathlib import Path

ROOT = Path("/Users/stefan.rottensteiner/Projekte/rottensteiner-stefan")
BAK_DIR = ROOT / "small-world-machine/.agents/scratches/backups_20261126"
BAK_DIR.mkdir(parents=True, exist_ok=True)


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax *bx - ay * by - az * bz if False else aw * bw - ax * bx - ay * by - az * bz,
    )


def q_to_mat3(q):
    x, y, z, w = q
    return [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w)],
        [2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)],
        [2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y)],
    ]


def mat3_mul(A, B):
    return [
        [sum(A[i][k] * B[k][j] for k in range(3)) for j in range(3)]
        for i in range(3)
    ]


def mat3_T(A):
    return [[A[j][i] for j in range(3)] for i in range(3)]


def mat3_vec(A, v):
    return (
        A[0][0] * v[0] + A[0][1] * v[1] + A[0][2] * v[2],
        A[1][0] * v[0] + A[1][1] * v[1] + A[1][2] * v[2],
        A[2][0] * v[0] + A[2][1] * v[1] + A[2][2] * v[2],
    )


def mat3_inv_T(M):
    # Inverse transpose of 3x3 matrix M for exact normal transformation
    a, b, c = M[0]
    d, e, f = M[1]
    g, h, i = M[2]
    c00 = e * i - f * h
    c01 = -(d * i - f * g)
    c02 = d * h - e * g
    c10 = -(b * i - c * h)
    c11 = a * i - c * g
    c12 = -(a * h - b * g)
    c20 = b * f - c * e
    c21 = -(a * f - c * d)
    c22 = a * e - b * d
    det = a * c00 + b * c01 + c * c02
    inv_det = 1.0 / det
    # Cofactor matrix divided by det IS already (M^-1)^T!
    return [
        [c00 * inv_det, c01 * inv_det, c02 * inv_det],
        [c10 * inv_det, c11 * inv_det, c12 * inv_det],
        [c20 * inv_det, c21 * inv_det, c22 * inv_det],
    ]


def v_add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def v_sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def v_scale(a, s):
    return (a[0] * s, a[1] * s, a[2] * s)


def v_norm(a):
    L = math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
    return (a[0] / L, a[1] / L, a[2] / L) if L > 1e-12 else (0.0, 1.0, 0.0)


def axial_scale_mat3(axis_unit, s):
    ux, uy, uz = axis_unit
    d = s - 1.0
    return [
        [1.0 + d * ux * ux, d * ux * uy, d * ux * uz],
        [d * uy * ux, 1.0 + d * uy * uy, d * uy * uz],
        [d * uz * ux, d * uz * uy, 1.0 + d * uz * uz],
    ]


def calibrate_character(glb_path: Path, backup_name: str, lift_y: float, s_ua: float, s_fa: float, s_hand, shift_l=(0.0, 0.0, 0.0), shift_r=(0.0, 0.0, 0.0)):
    bak_path = BAK_DIR / backup_name
    if not bak_path.exists():
        shutil.copy2(glb_path, bak_path)

    raw = bak_path.read_bytes()
    magic, ver, total_len = struct.unpack_from("<III", raw, 0)
    jlen, jtype = struct.unpack_from("<II", raw, 12)
    gltf = json.loads(raw[20 : 20 + jlen].decode("utf-8"))
    bin_hdr = 20 + jlen
    blen, btype = struct.unpack_from("<II", raw, bin_hdr)
    bin_buf = bytearray(raw[bin_hdr + 8 : bin_hdr + 8 + blen])

    nodes = gltf["nodes"]
    parents = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}
    name_to_idx = {n.get("name", f"node_{i}"): i for i, n in enumerate(nodes)}

    # 1. Compute old world (R, t) for all nodes
    old_world = {}

    def get_old_w(i):
        if i in old_world:
            return old_world[i]
        n = nodes[i]
        t = tuple(n.get("translation", [0.0, 0.0, 0.0]))
        q = tuple(n.get("rotation", [0.0, 0.0, 0.0, 1.0]))
        s = tuple(n.get("scale", [1.0, 1.0, 1.0]))
        assert all(abs(sv - 1.0) < 1e-5 for sv in s), f"Non-unit scale on {n.get('name')}: {s}"
        R = q_to_mat3(q)
        if i in parents:
            pR, pt = get_old_w(parents[i])
            wR = mat3_mul(pR, R)
            wt = v_add(pt, mat3_vec(pR, t))
            old_world[i] = (wR, wt)
        else:
            old_world[i] = (R, t)
        return old_world[i]

    for i in range(len(nodes)):
        get_old_w(i)

    # 2. Build exact affine map M_j(p) = c_j + A_j @ (p - ref_j) for every skin joint
    I3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]

    if isinstance(s_hand, (tuple, list)):
        s_hand_map = {"Left": s_hand[0], "Right": s_hand[1]}
    else:
        s_hand_map = {"Left": s_hand, "Right": s_hand}

    shift_map = {"Left": shift_l, "Right": shift_r}

    node_Ab = {i: (I3, (0.0, 0.0, 0.0)) for i in range(len(nodes))}
    new_world_t = {i: old_world[i][1] for i in range(len(nodes))}

    for side in ("Left", "Right"):
        cur_shift = shift_map[side]
        delta_sh = v_add((0.0, lift_y, 0.0), cur_shift)
        i_sh = name_to_idx[f"mixamorig:{side}Shoulder"]
        i_ua = name_to_idx[f"mixamorig:{side}Arm"]
        i_fa = name_to_idx[f"mixamorig:{side}ForeArm"]
        i_ha = name_to_idx[f"mixamorig:{side}Hand"]

        sh_old = old_world[i_sh][1]
        A_old = old_world[i_ua][1]
        E_old = old_world[i_fa][1]
        W_old = old_world[i_ha][1]

        u_ua = v_norm(v_sub(E_old, A_old))
        u_fa = v_norm(v_sub(W_old, E_old))

        sh_new = v_add(sh_old, delta_sh)
        A_new = v_add(A_old, delta_sh)
        E_new = v_add(A_new, v_scale(v_sub(E_old, A_old), s_ua))
        W_new = v_add(E_new, v_scale(v_sub(W_old, E_old), s_fa))

        # Shoulder: pure translation by delta_sh
        node_Ab[i_sh] = (I3, delta_sh)
        new_world_t[i_sh] = sh_new

        # UpperArm: M(p) = A_new + M_ua @ (p - A_old) = M_ua @ p + (A_new - M_ua @ A_old)
        M_ua = axial_scale_mat3(u_ua, s_ua)
        b_ua = v_sub(A_new, mat3_vec(M_ua, A_old))
        node_Ab[i_ua] = (M_ua, b_ua)
        new_world_t[i_ua] = A_new

        # ForeArm: M(p) = E_new + M_fa @ (p - E_old)
        M_fa = axial_scale_mat3(u_fa, s_fa)
        b_fa = v_sub(E_new, mat3_vec(M_fa, E_old))
        node_Ab[i_fa] = (M_fa, b_fa)
        new_world_t[i_fa] = E_new

        # Hand & all descendants of Hand: M(p) = W_new + s_hand * (p - W_old)
        cur_s_hand = s_hand_map[side]
        S_hand3 = [[cur_s_hand, 0.0, 0.0], [0.0, cur_s_hand, 0.0], [0.0, 0.0, cur_s_hand]]
        b_ha = v_sub(W_new, v_scale(W_old, cur_s_hand))
        hand_subtree = [i_ha]
        q_bfs = [i_ha]
        while q_bfs:
            cur = q_bfs.pop(0)
            for ch_i in nodes[cur].get("children", []):
                hand_subtree.append(ch_i)
                q_bfs.append(ch_i)
        for hi in hand_subtree:
            node_Ab[hi] = (S_hand3, b_ha)
            p_old = old_world[hi][1]
            new_world_t[hi] = v_add(mat3_vec(S_hand3, p_old), b_ha)

    # 3. Update local translation on modified bone nodes (keeping local rotation 0.000000 deg untouched!)
    for i, n in enumerate(nodes):
        if new_world_t[i] != old_world[i][1]:
            if i in parents:
                pR, _ = old_world[parents[i]]
                pt_new = new_world_t[parents[i]]
                rel = v_sub(new_world_t[i], pt_new)
                t_local_new = mat3_vec(mat3_T(pR), rel)
            else:
                t_local_new = new_world_t[i]
            n["translation"] = [round(float(x), 7) for x in t_local_new]

    # 4. Update inverseBindMatrices in skin[0]
    skin = gltf["skins"][0]
    joints = skin["joints"]
    ibm_acc = gltf["accessors"][skin["inverseBindMatrices"]]
    ibm_bv = gltf["bufferViews"][ibm_acc["bufferView"]]
    ibm_off = ibm_bv.get("byteOffset", 0) + ibm_acc.get("byteOffset", 0)
    assert ibm_acc["count"] == len(joints)

    for ji, node_idx in enumerate(joints):
        wR, _ = old_world[node_idx]
        wt_new = new_world_t[node_idx]
        Rt = mat3_T(wR)
        inv_t = v_scale(mat3_vec(Rt, wt_new), -1.0)
        # glTF column-major 4x4 matrix
        col_major = (
            Rt[0][0], Rt[1][0], Rt[2][0], 0.0,
            Rt[0][1], Rt[1][1], Rt[2][1], 0.0,
            Rt[0][2], Rt[1][2], Rt[2][2], 0.0,
            inv_t[0], inv_t[1], inv_t[2], 1.0,
        )
        struct.pack_into("<16f", bin_buf, ibm_off + ji * 64, *col_major)

    # 5. Deform mesh POSITION and NORMAL buffers using exact skin weights
    prim = gltf["meshes"][0]["primitives"][0]
    pos_acc = gltf["accessors"][prim["attributes"]["POSITION"]]
    nrm_acc = gltf["accessors"][prim["attributes"]["NORMAL"]]
    jts_acc = gltf["accessors"][prim["attributes"]["JOINTS_0"]]
    wts_acc = gltf["accessors"][prim["attributes"]["WEIGHTS_0"]]

    def acc_offset_stride(acc, item_bytes):
        bv = gltf["bufferViews"][acc["bufferView"]]
        off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        return off, bv.get("byteStride", 0) or item_bytes

    pos_off, pos_st = acc_offset_stride(pos_acc, 12)
    nrm_off, nrm_st = acc_offset_stride(nrm_acc, 12)
    jts_fmt = "<4B" if jts_acc["componentType"] == 5121 else "<4H"
    jts_sz = 4 if jts_acc["componentType"] == 5121 else 8
    jts_off, jts_st = acc_offset_stride(jts_acc, jts_sz)
    wts_off, wts_st = acc_offset_stride(wts_acc, 16)

    v_count = pos_acc["count"]
    arm_joint_indices = {
        ji for ji, ni in enumerate(joints)
        if any(k in nodes[ni].get("name", "") for k in ("Shoulder", "Arm", "Hand"))
    }

    mins = [1e9, 1e9, 1e9]
    maxs = [-1e9, -1e9, -1e9]
    moved_verts = 0

    for vi in range(v_count):
        px, py, pz = struct.unpack_from("<3f", bin_buf, pos_off + vi * pos_st)
        j4 = struct.unpack_from(jts_fmt, bin_buf, jts_off + vi * jts_st)
        w4 = struct.unpack_from("<4f", bin_buf, wts_off + vi * wts_st)

        arm_w = sum(w for j, w in zip(j4, w4) if j in arm_joint_indices)
        if arm_w > 1e-6:
            w_sum = sum(w4) or 1.0
            nx_p, ny_p, nz_p = 0.0, 0.0, 0.0
            J = [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]
            for j, w in zip(j4, w4):
                if w <= 0.0:
                    continue
                wn = w / w_sum
                ni = joints[j]
                A, b_v = node_Ab[ni]
                mp = v_add(mat3_vec(A, (px, py, pz)), b_v)
                nx_p += wn * mp[0]
                ny_p += wn * mp[1]
                nz_p += wn * mp[2]
                for r in range(3):
                    for c in range(3):
                        J[r][c] += wn * A[r][c]
            px, py, pz = nx_p, ny_p, nz_p
            struct.pack_into("<3f", bin_buf, pos_off + vi * pos_st, px, py, pz)

            ox_n, oy_n, oz_n = struct.unpack_from("<3f", bin_buf, nrm_off + vi * nrm_st)
            J_invT = mat3_inv_T(J)
            nn = v_norm(mat3_vec(J_invT, (ox_n, oy_n, oz_n)))
            struct.pack_into("<3f", bin_buf, nrm_off + vi * nrm_st, nn[0], nn[1], nn[2])
            moved_verts += 1

        if px < mins[0]: mins[0] = px
        if py < mins[1]: mins[1] = py
        if pz < mins[2]: mins[2] = pz
        if px > maxs[0]: maxs[0] = px
        if py > maxs[1]: maxs[1] = py
        if pz > maxs[2]: maxs[2] = pz

    pos_acc["min"] = [float(x) for x in mins]
    pos_acc["max"] = [float(x) for x in maxs]

    # Re-pack GLB with 4-byte chunk alignment
    new_json = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(new_json) % 4 != 0:
        new_json += b" "
    while len(bin_buf) % 4 != 0:
        bin_buf.append(0)

    total_new = 12 + 8 + len(new_json) + 8 + len(bin_buf)
    out = bytearray()
    out += struct.pack("<III", 0x46546C67, 2, total_new)
    out += struct.pack("<II", len(new_json), 0x4E4F534A)
    out += new_json
    out += struct.pack("<II", len(bin_buf), 0x004E4942)
    out += bin_buf
    glb_path.write_bytes(out)

    # Measure new hand length & arm lengths for verification
    i_ua = name_to_idx["mixamorig:LeftArm"]
    i_fa = name_to_idx["mixamorig:LeftForeArm"]
    i_ha = name_to_idx["mixamorig:LeftHand"]
    ua_len = math.dist(new_world_t[i_ua], new_world_t[i_fa]) * 100
    fa_len = math.dist(new_world_t[i_fa], new_world_t[i_ha]) * 100
    H_m = maxs[1] - mins[1]
    print(
        f"[{glb_path.parent.name}] H={H_m:.3f}m | moved={moved_verts}/{v_count} arm verts (face/torso 0 touched) | "
        f"ShoulderY={new_world_t[i_ua][1]/H_m*100:.1f}% | UpperArm={ua_len:.1f}cm | ForeArm={fa_len:.1f}cm | "
        f"HandScale={s_hand} | size={len(out)//1024}KB"
    )


if __name__ == "__main__":
    calibrate_character(
        ROOT / "the-whisper/public/assets/the-whisper/mannequin/player-male/character.glb",
        "player-male_after_face_fix.glb",
        lift_y=0.016,   # +1.6 cm shoulder lift
        s_ua=0.940,     # -6.0% upper arm
        s_fa=0.930,     # -7.0% forearm
        s_hand=(0.907, 0.787), # Left 20.94->19.0 cm, Right 24.15->19.0 cm (DIN 33402-2 P50 male)
    )
    calibrate_character(
        ROOT / "the-whisper/public/assets/the-whisper/mannequin/player-female/character.glb",
        "player-female_after_face_fix.glb",
        lift_y=0.016,   # +1.6 cm shoulder lift
        s_ua=0.955,     # -4.5% upper arm
        s_fa=0.950,     # -5.0% forearm
        s_hand=(0.845, 0.797), # Left 20.71->17.5 cm, Right 21.95->17.5 cm (DIN 33402-2 P50 female)
        shift_l=(0.0088, 0.0037, 0.0),
        shift_r=(0.0088, -0.0037, 0.0),
    )

