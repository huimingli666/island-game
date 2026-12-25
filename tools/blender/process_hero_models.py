#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
《光之积木岛》路线2 · 主角/载具 GLB 清洗与精雕替身生成管线（Blender 4.5.3 LTS）

功能：
  1) 自动检测 raw_models/{SK_Poppy,SK_GoldenPuppy,SM_Buggy}.glb；
     - 存在用户 AI 模型（Tripo3D / Meshy / 混元3D）→ 导入、合并、三角化+减面到预算、
       等比缩放、脚底/轮底居中到 y=0、正面统一朝 Three +Z（Blender -Y）、材质名规范为 M_*、
       注入标准挂点 Empty，再导出同名 GLB。
     - 不存在 → 用 bmesh 多部件程序化生成精雕替身（波比机器人 / 红领巾小金毛 / 复古越野车），
       同样注入挂点并导出。
  2) 导出参数：export_yup=True, export_apply=True, export_extras=True,
     export_materials='EXPORT', export_texcoords=True, export_normals=True。
  3) 保存 assets/blend/hero_models.blend（三个模型并排摆放，带预览灯光/相机时便于 Eevee 参考渲染）。

坐标约定（Three.js 导出后）：Blender (x, y, z) → Three (x, z, -y)。
  Blender +Z = Three +Y（高度），Blender -Y = Three +Z（正面/车头朝向），原点在脚底 / 轮底 y=0。

用法（从仓库根目录）：
  /Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/process_hero_models.py
  ... -- --raw-dir raw_models --out-dir apps/web-prototype/public/assets/models
         --blend assets/blend/hero_models.blend
         [--raw SK_Poppy=/abs/path/model.glb] [--yaw SK_Poppy=180] [--only SK_Poppy]
         [--preview-dir /tmp/route2_hero_previews] [--summary /tmp/hero_summary.json]

固定 seed，可复现（磨损贴图 / 划痕 / 泥点位置均由 crc32(name) 或固定 seed 决定）。
"""
import argparse
import json
import math
import os
import struct
import sys
import time
import zlib
from math import radians, sin, cos, pi

import bpy
import bmesh
from mathutils import Vector, Matrix, Euler
import numpy as np

# --------------------------------------------------------------------------------------
# 路径 & 常量
# --------------------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
DEFAULT_RAW_DIR = os.path.join(REPO_ROOT, "raw_models")
DEFAULT_OUT_DIR = os.path.join(REPO_ROOT, "apps", "web-prototype", "public", "assets", "models")
DEFAULT_BLEND = os.path.join(REPO_ROOT, "assets", "blend", "hero_models.blend")
WEAR_TEX_DIR = "/tmp/route2_hero_wear_tex"
PREVIEW_TEX_DIR = WEAR_TEX_DIR  # 复用同一临时目录

STAGE_X = {
    "SK_Poppy": 0.0,
    "SK_GoldenPuppy": 2.4,
    "SM_Buggy": 6.2,
}

MODEL_ORDER = ["SK_Poppy", "SK_GoldenPuppy", "SM_Buggy"]

MODEL_SPECS = {
    "SK_Poppy": {
        "kind": "character",
        "budget": 14000,
        "target_height": 1.35,
        "mounts": {"SK_Poppy_HandsMount": (0.0, -0.25, 0.95)},
        "root_extras": {"character": "Poppy", "front": "Three +Z", "height_target_m": 1.35},
    },
    "SK_GoldenPuppy": {
        "kind": "character",
        "budget": 8000,
        "target_height": 0.68,
        "mounts": {
            "SK_GoldenPuppy_MouthMount": (0.0, -0.34, 0.48),
            "SK_GoldenPuppy_TailPivot": (0.0, 0.265, 0.43),
        },
        "root_extras": {"character": "GoldenPuppy", "front": "Three +Z", "height_target_m": 0.68},
    },
    "SM_Buggy": {
        "kind": "vehicle",
        "budget": 14000,
        "target_length": 3.05,
        "mounts": {"SM_Buggy_HeadlightMount": (0.0, -1.455, 0.76)},
        "root_extras": {"vehicle": "DuneBuggy", "front": "Three +Z (车头朝 +Z)", "length_target_m": 3.05},
    },
}

# --------------------------------------------------------------------------------------
# 基础工具
# --------------------------------------------------------------------------------------
def R(deg):
    return math.radians(deg)


def srgb_to_linear(c):
    c = max(0.0, min(1.0, c))
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def hex_lin(h):
    r, g, b = hex_rgb(h)
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), 1.0)


def write_png(path, rgb):
    """极简 PNG 编码（8bit RGB，无依赖）——用于在 Blender 里生成 512 磨损贴图。"""
    h, w, _ = rgb.shape
    raw = b"".join(b"\x00" + rgb[y].tobytes() for y in range(h))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(raw, 9))
           + chunk(b"IEND", b""))
    with open(path, "wb") as fh:
        fh.write(png)


def _smooth_noise(rng, size, cells, octaves=4):
    n = np.zeros((size, size), dtype=np.float32)
    amp, total, grid = 1.0, 0.0, float(cells)
    for _ in range(octaves):
        g = rng.random((int(grid) + 2, int(grid) + 2)).astype(np.float32)
        ys = np.linspace(0, grid, size, endpoint=False)
        xs = np.linspace(0, grid, size, endpoint=False)
        y0 = ys.astype(int)
        x0 = xs.astype(int)
        fy = (ys - y0)[:, None]
        fx = (xs - x0)[None, :]
        fy = fy * fy * (3 - 2 * fy)
        fx = fx * fx * (3 - 2 * fx)
        g00 = g[np.ix_(y0, x0)]
        g01 = g[np.ix_(y0, x0 + 1)]
        g10 = g[np.ix_(y0 + 1, x0)]
        g11 = g[np.ix_(y0 + 1, x0 + 1)]
        layer = (g00 * (1 - fx) + g01 * fx) * (1 - fy) + (g10 * (1 - fx) + g11 * fx) * fy
        n += amp * layer
        total += amp
        amp *= 0.55
        grid *= 2
    return n / total


def make_wear_png(path, base_hex, scratch_hex, dirt_hex, seed, size=512,
                  scratch_count=70, chip_count=16, blotch=0.34, scratch_strength=0.8):
    """生成可平铺做旧烤漆底色贴图（sRGB）：漆面明暗不均 + 污渍斑块 + 掉漆/锈斑 + 细长划痕。"""
    rng = np.random.default_rng(seed)
    base = np.array(hex_rgb(base_hex), dtype=np.float32)
    scratch = np.array(hex_rgb(scratch_hex), dtype=np.float32)
    dirt = np.array(hex_rgb(dirt_hex), dtype=np.float32)

    bright = _smooth_noise(rng, size, 4, 4)
    img = base[None, None, :] * (0.80 + 0.34 * bright[..., None])

    b2 = _smooth_noise(rng, size, 3, 3)
    blot = np.clip((b2 - 0.50) / 0.28, 0, 1) ** 1.6
    img = img * (1 - blotch * blot[..., None]) + dirt[None, None, :] * (blotch * blot[..., None])

    # 掉漆小斑块
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    chip = np.zeros((size, size), dtype=np.float32)
    for _ in range(chip_count):
        cx, cy = rng.uniform(0, size, 2)
        rx, ry = rng.uniform(1.6, 6.5), rng.uniform(1.0, 4.0)
        ang = rng.uniform(0, pi)
        dx, dy = xx - cx, yy - cy
        u = (dx * cos(ang) + dy * sin(ang)) / rx
        v = (-dx * sin(ang) + dy * cos(ang)) / ry
        d = np.sqrt(u * u + v * v)
        m = np.clip((1.15 - d) * 2.0, 0, 1) * rng.uniform(0.45, 0.9)
        chip = np.maximum(chip, m)
    img = img * (1 - chip[..., None]) + scratch[None, None, :] * chip[..., None]

    # 细划痕
    line = np.zeros((size, size), dtype=np.float32)
    for _ in range(scratch_count):
        x0, y0 = rng.uniform(-10, size + 10, 2)
        ang = rng.uniform(0, pi)
        L = rng.uniform(10, 60)
        x1, y1 = x0 + L * cos(ang), y0 + L * sin(ang)
        xmin = max(int(min(x0, x1)) - 2, 0)
        xmax = min(int(max(x0, x1)) + 3, size)
        ymin = max(int(min(y0, y1)) - 2, 0)
        ymax = min(int(max(y0, y1)) + 3, size)
        if xmin >= xmax or ymin >= ymax:
            continue
        sx, sy = xx[ymin:ymax, xmin:xmax], yy[ymin:ymax, xmin:xmax]
        dx, dy = x1 - x0, y1 - y0
        t = np.clip(((sx - x0) * dx + (sy - y0) * dy) / (dx * dx + dy * dy + 1e-6), 0, 1)
        d = np.sqrt((sx - (x0 + t * dx)) ** 2 + (sy - (y0 + t * dy)) ** 2)
        w = rng.uniform(0.55, 1.5)
        m = np.clip(1.0 - d / (w + 0.6), 0, 1) * rng.uniform(0.35, 0.95)
        line[ymin:ymax, xmin:xmax] = np.maximum(line[ymin:ymax, xmin:xmax], m)
    img = img * (1 - scratch_strength * line[..., None]) + scratch[None, None, :] * (scratch_strength * line[..., None])

    # 轻微纸纹颗粒
    grain = rng.normal(0.0, 0.018, (size, size, 1)).astype(np.float32)
    img = np.clip(img + grain, 0, 1)
    write_png(path, (img * 255.0 + 0.5).astype(np.uint8))
    return path


WEAR_FILES = {
    "poppy_shell": ("#EFEBDD", "#8B7A63", "#B7AA8D", 1101, {}),
    "poppy_teal": ("#2BA79C", "#E4DEC9", "#125750", 1102, {"scratch_count": 85, "chip_count": 22}),
    "buggy_cream": ("#E7DDC1", "#8A7554", "#9A8258", 1201, {"blotch": 0.42}),
    "buggy_orange": ("#E06A2A", "#E3D5B4", "#7B4526", 1202, {"blotch": 0.38, "chip_count": 20}),
}

ENSURED_WEAR = {}


def ensure_wear_textures():
    os.makedirs(WEAR_TEX_DIR, exist_ok=True)
    for key, (base, scratch, dirt, seed, kw) in WEAR_FILES.items():
        path = os.path.join(WEAR_TEX_DIR, "wear_%s.png" % key)
        if not os.path.exists(path) or os.environ.get("ROUTE2_REGEN_TEX") == "1":
            make_wear_png(path, base, scratch, dirt, seed, **kw)
        ENSURED_WEAR[key] = path
    return ENSURED_WEAR


# --------------------------------------------------------------------------------------
# 材质
# --------------------------------------------------------------------------------------
MATS = {}


def get_mat(key, color="#CCCCCC", metallic=0.0, roughness=0.6, emission=None, emission_strength=0.0,
            coat=0.0, coat_rough=0.08, tex_key=None, alpha=1.0):
    if key in MATS:
        return MATS[key]
    mat = bpy.data.materials.new(key)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        out = nt.nodes.get("Material Output") or nt.nodes.new("ShaderNodeOutputMaterial")
        nt.links.new(bsdf.outputs[0], out.inputs[0])

    def setin(name, value):
        sock = bsdf.inputs.get(name)
        if sock is not None:
            try:
                sock.default_value = value
            except Exception:
                pass

    if tex_key:
        path = ENSURED_WEAR[tex_key]
        img = bpy.data.images.load(path, check_existing=True)
        img.colorspace_settings.name = "sRGB"
        try:
            img.pack()
        except Exception:
            pass
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = img
        node.location = (-420, 180)
        node.interpolation = "Linear"
        nt.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        setin("Base Color", hex_lin(color))
    setin("Metallic", metallic)
    setin("Roughness", roughness)
    setin("Alpha", alpha)
    setin("Coat Weight", coat)
    setin("Coat Roughness", coat_rough)
    setin("Specular IOR Level", 0.5)
    if emission:
        setin("Emission Color", hex_lin(emission))
        setin("Emission Strength", emission_strength)
    col = hex_lin(color)
    mat.diffuse_color = col
    mat.metallic = metallic
    mat.roughness = roughness
    MATS[key] = mat
    return mat


def define_materials():
    """所有角色/载具材质槽（名字全部 M_*，便于校验器识别）。"""
    # ---- Poppy
    get_mat("M_PoppyShell", color="#EFEBDD", roughness=0.52, coat=0.22, tex_key="poppy_shell")
    get_mat("M_PoppyTeal", color="#2BA79C", roughness=0.42, coat=0.35, tex_key="poppy_teal")
    get_mat("M_PoppyMetal", color="#565C63", metallic=0.88, roughness=0.36)
    get_mat("M_PoppyDark", color="#202327", metallic=0.45, roughness=0.5)
    get_mat("M_PoppyCopper", color="#C2823F", metallic=0.85, roughness=0.32)
    get_mat("M_PoppyGoggle", color="#0F2731", metallic=0.45, roughness=0.06, coat=0.85)
    get_mat("M_PoppyGlow", color="#7FF3FF", roughness=0.25, emission="#4BE9FF", emission_strength=3.2)
    get_mat("M_PoppyGlowWarm", color="#FFF2CE", roughness=0.3, emission="#FFD486", emission_strength=2.6)
    get_mat("M_PoppyAmber", color="#FFB04A", roughness=0.3, emission="#FF9A2E", emission_strength=2.2)
    get_mat("M_PoppyHi", color="#FFFFFF", roughness=0.2, emission="#FFFFFF", emission_strength=1.6)
    get_mat("M_PoppyRust", color="#8A4A28", metallic=0.25, roughness=0.86)
    get_mat("M_PoppyLeather", color="#6C4830", roughness=0.74)
    # ---- Golden Puppy
    get_mat("M_PuppyFurGold", color="#E2A548", roughness=0.72)
    get_mat("M_PuppyFurGoldDeep", color="#C4833A", roughness=0.78)
    get_mat("M_PuppyFurCream", color="#F6E5C4", roughness=0.8)
    get_mat("M_PuppyNose", color="#1C1918", roughness=0.24, coat=0.7)
    get_mat("M_PuppyEye", color="#140F0C", roughness=0.05, coat=1.0)
    get_mat("M_PuppyEyeHighlight", color="#FFFFFF", roughness=0.1, emission="#FFFFFF", emission_strength=1.4)
    get_mat("M_PuppyMouthDark", color="#2A1515", roughness=0.7)
    get_mat("M_PuppyTongue", color="#F18C8C", roughness=0.45, coat=0.2)
    get_mat("M_PuppyBandanaRed", color="#CE322C", roughness=0.62)
    get_mat("M_PuppyBandanaDeep", color="#A32422", roughness=0.68)
    get_mat("M_PuppyCollarLeather", color="#6B4526", roughness=0.62)
    get_mat("M_PuppyPawPad", color="#2C211C", roughness=0.7)
    # ---- Buggy
    get_mat("M_BuggyPaintCream", color="#E7DDC1", roughness=0.5, coat=0.28, tex_key="buggy_cream")
    get_mat("M_BuggyPaintOrange", color="#E06A2A", roughness=0.46, coat=0.32, tex_key="buggy_orange")
    get_mat("M_BuggyMetal", color="#4E5257", metallic=0.85, roughness=0.42)
    get_mat("M_BuggyChrome", color="#C8CCD0", metallic=1.0, roughness=0.16)
    get_mat("M_BuggyDark", color="#24262A", metallic=0.35, roughness=0.62)
    get_mat("M_BuggyTire", color="#1C1C1E", roughness=0.9)
    get_mat("M_BuggyGlass", color="#16343C", metallic=0.35, roughness=0.05, coat=0.9)
    get_mat("M_BuggySeat", color="#B78653", roughness=0.72)
    get_mat("M_BuggySeatTrim", color="#6E4A2C", roughness=0.68)
    get_mat("M_BuggyGlow", color="#FFEFC2", roughness=0.3, emission="#FFD88C", emission_strength=2.4)
    get_mat("M_BuggyTailLight", color="#E0362E", roughness=0.3, emission="#FF3222", emission_strength=1.6)
    get_mat("M_BuggyRust", color="#7C4326", metallic=0.2, roughness=0.9)
    get_mat("M_BuggyMud", color="#6B5637", roughness=0.95)
    get_mat("M_BuggyTarp", color="#5C6B4C", roughness=0.88)
    get_mat("M_BuggyFloor", color="#D9CDB2", roughness=0.78)


# --------------------------------------------------------------------------------------
# bmesh 几何构造器（全部返回世界坐标下的 bmesh）
# --------------------------------------------------------------------------------------
def xform(bm, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    M = Matrix.Translation(Vector(loc)) @ Euler(rot, "XYZ").to_matrix().to_4x4() @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    bmesh.ops.transform(bm, matrix=M, verts=bm.verts)


def bm_uvsphere(radii, loc=(0, 0, 0), rot=(0, 0, 0), seg=18, rings=10):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1.0)
    xform(bm, loc, rot, radii)
    return bm


def bm_ico(radius, loc=(0, 0, 0), subdiv=1, radii=None, rot=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
    sc = radii if radii is not None else (radius, radius, radius)
    xform(bm, loc, rot, sc)
    return bm


def bm_cube(size, loc=(0, 0, 0), rot=(0, 0, 0), bevel=0.0, segs=2):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    if bevel and bevel > 0:
        off = min(bevel, 0.45 * min(size))
        bmesh.ops.bevel(bm, geom=list(bm.verts) + list(bm.edges), offset=off, segments=segs,
                        profile=0.5, affect="EDGES", clamp_overlap=True)
    xform(bm, loc, rot, (1, 1, 1))
    return bm


def bm_cyl(p1, p2, r1, r2=None, seg=14, cap=True):
    p1 = Vector(p1)
    p2 = Vector(p2)
    d = p2 - p1
    L = d.length
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=cap, cap_tris=False, segments=seg,
                          radius1=max(r1, 1e-4), radius2=max(r2 if r2 is not None else r1, 1e-4), depth=L)
    q = d.to_track_quat("Z", "Y").to_matrix().to_4x4()
    M = Matrix.Translation((p1 + p2) * 0.5) @ q
    bmesh.ops.transform(bm, matrix=M, verts=bm.verts)
    return bm


def bm_torus(loc, ellipse, r, axis="Z", major_seg=20, minor_seg=8, arc=None, rot=(0, 0, 0)):
    """椭圆主环 + 圆截面。axis='Z' 环在 XY 平面（法线 Z）；'X' 环在 YZ 平面；'Y' 环在 XZ 平面。
    ellipse=(A,B) 对应旋转前基环 X/Y 半轴；axis='X' 时 A→Z 方向半径、B→Y 方向半径；axis='Y' 时 A→X、B→Z。"""
    A, B = ellipse
    bm = bmesh.new()
    rows = []
    if arc is None:
        a0, a1, wrap = 0.0, 2 * pi, True
    else:
        a0, a1, wrap = radians(arc[0]), radians(arc[1]), False
    steps = major_seg
    n_theta = steps if wrap else steps + 1
    for i in range(n_theta):
        th = a0 + (a1 - a0) * (i / steps)
        cx, cy = A * cos(th), B * sin(th)
        nx, ny = B * cos(th), A * sin(th)
        nl = math.hypot(nx, ny) or 1.0
        nx, ny = nx / nl, ny / nl
        row = []
        for j in range(minor_seg):
            ph = 2 * pi * j / minor_seg
            rr = r * cos(ph)
            row.append(bm.verts.new((cx + rr * nx, cy + rr * ny, r * sin(ph))))
        rows.append(row)
    for i in range(n_theta if wrap else n_theta - 1):
        ra, rb = rows[i], rows[(i + 1) % n_theta]
        for j in range(minor_seg):
            j2 = (j + 1) % minor_seg
            bm.faces.new((ra[j], rb[j], rb[j2], ra[j2]))
    if not wrap:
        bm.faces.new(list(reversed(rows[0])))
        bm.faces.new(rows[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if axis == "X":
        xform(bm, rot=(0, 0, 0))
        bmesh.ops.transform(bm, matrix=Matrix.Rotation(pi / 2, 4, "Y"), verts=bm.verts)
    elif axis == "Y":
        bmesh.ops.transform(bm, matrix=Matrix.Rotation(pi / 2, 4, "X"), verts=bm.verts)
    xform(bm, loc=loc, rot=rot)
    return bm


def bm_arch(center, R_, width, thickness, arc_deg=(-100, 100), seg=16, profile=None):
    """沿 X 轴方向的半圆挡泥板（YZ 平面扫掠，φ=0 在正上方，φ<0 朝前 -Y）。"""
    if profile is None:
        hw, ht = width * 0.5, thickness * 0.5
        c = min(hw, ht) * 0.45
        profile = [(-hw + c, -ht), (-hw, -ht + c), (-hw, ht - c), (-hw + c, ht),
                   (hw - c, ht), (hw, ht - c), (hw, -ht + c), (hw - c, -ht)]
    a0, a1 = radians(arc_deg[0]), radians(arc_deg[1])
    bm = bmesh.new()
    rows = []
    for i in range(seg + 1):
        ph = a0 + (a1 - a0) * i / seg
        row = []
        for (x, rho) in profile:
            row.append(bm.verts.new((center[0] + x, center[1] + (R_ + rho) * sin(ph), center[2] + (R_ + rho) * cos(ph))))
        rows.append(row)
    n = len(profile)
    for i in range(seg):
        ra, rb = rows[i], rows[i + 1]
        for j in range(n):
            j2 = (j + 1) % n
            bm.faces.new((ra[j], ra[j2], rb[j2], rb[j]))
    bm.faces.new(list(reversed(rows[0])))
    bm.faces.new(rows[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def bm_prism(pts, thickness_vec):
    """平面多边形（点序沿轮廓）沿 thickness_vec 挤出成薄片棱柱。"""
    bm = bmesh.new()
    tv = Vector(thickness_vec)
    front = [bm.verts.new(Vector(p)) for p in pts]
    back = [bm.verts.new(Vector(p) + tv) for p in pts]
    n = len(pts)
    bm.faces.new(front)
    bm.faces.new(list(reversed(back)))
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((front[i], front[j], back[j], back[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def bm_lathe_x(profile, seg=24, loc=(0, 0, 0), rot=(0, 0, 0)):
    """绕局部 X 轴回转：profile=[(x, radius), ...] 闭合轮廓。"""
    bm = bmesh.new()
    rows = []
    for i in range(seg):
        th = 2 * pi * i / seg
        row = [bm.verts.new((x, r * cos(th), r * sin(th))) for (x, r) in profile]
        rows.append(row)
    m = len(profile)
    for i in range(seg):
        ra, rb = rows[i], rows[(i + 1) % seg]
        for j in range(m):
            j2 = (j + 1) % m
            bm.faces.new((ra[j], ra[j2], rb[j2], rb[j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    xform(bm, loc, rot)
    return bm


def append_cube(bm, size, loc=(0, 0, 0), rot=(0, 0, 0), bevel=0.0, segs=1):
    """向已有 bmesh 里追加一个（可倒角）方块（用于轮胎胎块等合并到同一对象）。"""
    tmp = bm_cube(size, loc=(0, 0, 0), rot=(0, 0, 0), bevel=bevel, segs=segs)
    xform(tmp, loc, rot, (1, 1, 1))
    me = bpy.data.meshes.new("_tmp_append")
    tmp.to_mesh(me)
    tmp.free()
    bm.from_mesh(me)
    bpy.data.meshes.remove(me)


# --------------------------------------------------------------------------------------
# Builder：负责建对象、挂材质、父级、统计
# --------------------------------------------------------------------------------------
class Builder:
    def __init__(self, root_name, extras=None, stage_x=0.0):
        self.root_name = root_name
        self.extras = extras or {}
        self.stage_x = stage_x
        self.root = self._make_root(root_name)
        self.objects = []
        self.parts = []
        self.uv_default = 0.8

    def _make_root(self, name):
        root = bpy.data.objects.new(name, None)
        root.empty_display_type = "PLAIN_AXES"
        root.empty_display_size = 0.25
        bpy.context.scene.collection.objects.link(root)
        for k, v in self.extras.items():
            root[k] = v
        root["generator"] = "tools/blender/process_hero_models.py"
        return root

    def mount(self, name, loc):
        ob = bpy.data.objects.new(name, None)
        ob.empty_display_type = "PLAIN_AXES"
        ob.empty_display_size = 0.12
        bpy.context.scene.collection.objects.link(ob)
        ob.parent = self.root
        ob.location = Vector(loc)
        ob["mount"] = "true"
        ob["three_position"] = [round(loc[0], 4), round(loc[2], 4), round(-loc[1], 4)]
        return ob

    def add(self, name, bm, mat_key, smooth_angle=42.0, uv_scale=None, tris=None):
        uv_scale = uv_scale or self.uv_default
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.normal_update()
        sad = math.radians(smooth_angle)
        for f in bm.faces:
            f.smooth = True
        for e in bm.edges:
            if len(e.link_faces) == 2:
                try:
                    if e.calc_face_angle(0.0) > sad:
                        e.smooth = False
                except Exception:
                    pass
        # 盒式投影 UV：让 512 磨损贴图在没有手工 UV 的部件上自然铺开
        uvl = bm.loops.layers.uv.verify()
        ox = (zlib.crc32(name.encode("utf-8")) % 251) / 251.0 * 3.0
        oy = (zlib.crc32(name[::-1].encode("utf-8")) % 241) / 241.0 * 3.0
        for f in bm.faces:
            n = f.normal
            ax = 0 if (abs(n.x) >= abs(n.y) and abs(n.x) >= abs(n.z)) else (1 if abs(n.y) >= abs(n.z) else 2)
            for l in f.loops:
                co = l.vert.co
                if ax == 0:
                    u, v = co.y, co.z
                elif ax == 1:
                    u, v = co.x, co.z
                else:
                    u, v = co.x, co.y
                l[uvl].uv = (u / uv_scale + ox, v / uv_scale + oy)
        n_tris = sum(len(f.verts) - 2 for f in bm.faces)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        me.update()
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.parent = self.root
        mat = MATS.get(mat_key) or get_mat(mat_key)
        me.materials.append(mat)
        ob["part_tris"] = n_tris
        self.objects.append(ob)
        self.parts.append({"name": name, "material": mat_key, "tris": n_tris})
        return ob

    # ---------- 便捷原语 ----------
    def sphere(self, name, loc, radii, mat, seg=18, rings=10, rot=(0, 0, 0), smooth_angle=80.0):
        return self.add(name, bm_uvsphere(radii, loc, rot, seg, rings), mat, smooth_angle=smooth_angle)

    def ico(self, name, loc, radius, mat, subdiv=1, radii=None):
        return self.add(name, bm_ico(radius, loc, subdiv, radii), mat, smooth_angle=80.0)

    def box(self, name, loc, size, mat, bevel=0.025, segs=2, rot=(0, 0, 0), smooth_angle=42.0):
        return self.add(name, bm_cube(size, loc, rot, bevel, segs), mat, smooth_angle=smooth_angle)

    def cyl(self, name, p1, p2, r1, mat, r2=None, seg=14, smooth_angle=52.0, cap=True):
        return self.add(name, bm_cyl(p1, p2, r1, r2, seg, cap), mat, smooth_angle=smooth_angle)

    def torus(self, name, loc, ellipse, r, mat, axis="Z", major_seg=20, minor_seg=6, arc=None, rot=(0, 0, 0)):
        return self.add(name, bm_torus(loc, ellipse, r, axis, major_seg, minor_seg, arc, rot), mat, smooth_angle=70.0)

    def arch(self, name, center, R_, width, thickness, mat, arc_deg=(-100, 100), seg=16, smooth_angle=46.0):
        return self.add(name, bm_arch(center, R_, width, thickness, arc_deg, seg), mat, smooth_angle=smooth_angle)

    def prism(self, name, pts, thickness_vec, mat, smooth_angle=40.0):
        return self.add(name, bm_prism(pts, thickness_vec), mat, smooth_angle=smooth_angle)

    def patch(self, name, loc, normal, radii, mat, seg=8, rings=4, rot_roll=0.0):
        """贴在曲面上的薄椭球贴片（锈斑/掉漆/泥点），厚度方向沿 normal。"""
        n = Vector(normal).normalized()
        q = n.to_track_quat("Z", "Y").to_euler()
        return self.add(name, bm_uvsphere(radii, loc, (q.x, q.y, q.z), seg, rings), mat, smooth_angle=80.0)

    def tris(self):
        return sum(p["tris"] for p in self.parts)

    def bbox(self):
        lo = Vector((1e9, 1e9, 1e9))
        hi = Vector((-1e9, -1e9, -1e9))
        for ob in self.objects:
            for v in ob.data.vertices:
                co = ob.matrix_world @ v.co
                lo = Vector((min(lo.x, co.x), min(lo.y, co.y), min(lo.z, co.z)))
                hi = Vector((max(hi.x, co.x), max(hi.y, co.y), max(hi.z, co.z)))
        return lo, hi

    def print_parts(self):
        for p in self.parts:
            print("    [part] %-34s %-20s %6d tris" % (p["name"], p["material"], p["tris"]))


# --------------------------------------------------------------------------------------
# 波比（Poppy）——微战损哑光白青小机器人，高约 1.35m，正面朝 Blender -Y（Three +Z）
# --------------------------------------------------------------------------------------
def build_poppy(b):
    S = 1.0
    # ============ 头部 ============
    hc = (0.0, 0.015, 1.045)
    b.sphere("SK_Poppy_HeadShell", hc, (0.285, 0.255, 0.245), "M_PoppyShell", seg=24, rings=14)
    # 头盔下沿青色环带
    b.torus("SK_Poppy_HeadBand", (0, 0.015, 0.895), (0.262, 0.242), 0.030, "M_PoppyTeal", axis="Z", major_seg=24, minor_seg=5)
    # 头顶矢状加强脊（金属）
    b.torus("SK_Poppy_HelmetRidge", hc, (0.252, 0.268), 0.011, "M_PoppyMetal", axis="X", major_seg=14, minor_seg=5, arc=(97, 263))
    # 护目镜外框 + 镜片
    b.box("SK_Poppy_GoggleFrame", (0, -0.212, 1.045), (0.405, 0.10, 0.235), "M_PoppyTeal", bevel=0.055, segs=2, rot=(R(-5), 0, 0))
    b.box("SK_Poppy_GoggleLens", (0, -0.259, 1.041), (0.345, 0.075, 0.185), "M_PoppyGoggle", bevel=0.046, segs=2, rot=(R(-5), 0, 0))
    # 眉檐
    b.box("SK_Poppy_Brow", (0, -0.198, 1.178), (0.42, 0.07, 0.05), "M_PoppyTeal", bevel=0.02, segs=2, rot=(R(-12), 0, 0))
    # 眼睛（暖光椭圆）+ 瞳孔 + 高光
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        b.sphere("SK_Poppy_Eye%s" % tag, (s * 0.078, -0.297, 1.051), (0.047, 0.016, 0.055), "M_PoppyGlowWarm", seg=14, rings=8, rot=(R(-5), 0, 0))
        b.sphere("SK_Poppy_Pupil%s" % tag, (s * 0.084, -0.311, 1.048), (0.019, 0.008, 0.026), "M_PoppyGoggle", seg=10, rings=6, rot=(R(-5), 0, 0))
        b.ico("SK_Poppy_EyeHi%s" % tag, (s * 0.058, -0.314, 1.074), 0.0085, "M_PoppyHi", subdiv=1)
        # 面颊护板
        b.box("SK_Poppy_Cheek%s" % tag, (s * 0.167, -0.198, 0.932), (0.088, 0.06, 0.062), "M_PoppyTeal", bevel=0.02, segs=2, rot=(R(-16), 0, s * R(-8)))
    # 头顶小灯
    b.cyl("SK_Poppy_TopLightBase", (0, 0.025, 1.283), (0, 0.025, 1.312), 0.05, "M_PoppyMetal", seg=16)
    b.cyl("SK_Poppy_TopLightLens", (0, 0.025, 1.312), (0, 0.025, 1.324), 0.034, "M_PoppyGlow", seg=16)
    b.torus("SK_Poppy_TopLightRing", (0, 0.025, 1.312), (0.05, 0.05), 0.009, "M_PoppyCopper", axis="Z", major_seg=12, minor_seg=4)
    # 天线（头顶偏右后）
    b.cyl("SK_Poppy_AntennaBase", (0.122, 0.108, 1.235), (0.127, 0.113, 1.268), 0.030, "M_PoppyMetal", seg=12)
    b.cyl("SK_Poppy_AntennaRod", (0.127, 0.113, 1.262), (0.158, 0.15, 1.328), 0.009, "M_PoppyMetal", seg=8)
    b.ico("SK_Poppy_AntennaBulb", (0.16, 0.152, 1.331), 0.027, "M_PoppyGlowWarm", subdiv=2)
    # 头盔铆钉
    for i, (x, y, z) in enumerate([(0.17, -0.13, 1.19), (-0.17, -0.13, 1.19), (0.205, 0.075, 1.20), (-0.205, 0.075, 1.20)]):
        b.ico("SK_Poppy_HelmetBolt%d" % i, (x, y, z), 0.012, "M_PoppyCopper", subdiv=1)
    # 耳罩（两侧）：青色圆鼓 + 金属盘 + 青色发光环 + 轴心
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        b.cyl("SK_Poppy_EarCup%s" % tag, (s * 0.255, 0.02, 1.038), (s * 0.322, 0.02, 1.038), 0.148, "M_PoppyTeal", seg=20)
        b.cyl("SK_Poppy_EarDisk%s" % tag, (s * 0.322, 0.02, 1.038), (s * 0.342, 0.02, 1.038), 0.108, "M_PoppyMetal", seg=18)
        b.torus("SK_Poppy_EarGlow%s" % tag, (s * 0.346, 0.02, 1.038), (0.086, 0.086), 0.017, "M_PoppyGlow", axis="X", major_seg=16, minor_seg=5)
        b.sphere("SK_Poppy_EarHub%s" % tag, (s * 0.348, 0.02, 1.038), (0.034, 0.046, 0.046), "M_PoppyMetal", seg=10, rings=6)
        b.ico("SK_Poppy_EarBolt%s" % tag, (s * 0.378, 0.02, 1.038), 0.013, "M_PoppyCopper", subdiv=1)
        # 耳罩顶部螺栓
        b.ico("SK_Poppy_EarTopBolt%s" % tag, (s * 0.29, 0.02, 1.185), 0.015, "M_PoppyCopper", subdiv=1)
    # 头盔锈斑/掉漆贴片（贴壳曲面）
    b.patch("SK_Poppy_ShellWear0", (-0.16, -0.08, 1.262), (-0.5, -0.3, 0.82), (0.048, 0.03, 0.006), "M_PoppyRust")
    b.patch("SK_Poppy_ShellWear1", (0.235, 0.12, 1.18), (0.72, 0.35, 0.6), (0.03, 0.04, 0.006), "M_PoppyRust")
    b.patch("SK_Poppy_ShellWear2", (-0.225, 0.14, 1.15), (-0.72, 0.38, 0.58), (0.028, 0.036, 0.006), "M_PoppyRust")

    # ============ 颈部 ============
    b.cyl("SK_Poppy_NeckCollar", (0, 0.012, 0.785), (0, 0.012, 0.842), 0.108, "M_PoppyMetal", seg=18)
    b.cyl("SK_Poppy_NeckInner", (0, 0.012, 0.77), (0, 0.012, 0.80), 0.085, "M_PoppyDark", seg=16)
    b.torus("SK_Poppy_NeckRing", (0, 0.012, 0.792), (0.108, 0.108), 0.012, "M_PoppyCopper", axis="Z", major_seg=14, minor_seg=4)

    # ============ 躯干 ============
    b.box("SK_Poppy_TorsoCore", (0, 0.015, 0.66), (0.36, 0.25, 0.36), "M_PoppyShell", bevel=0.075, segs=3)
    # 胸甲（青色分块）
    b.box("SK_Poppy_ChestPlate", (0, -0.135, 0.715), (0.30, 0.085, 0.185), "M_PoppyTeal", bevel=0.042, segs=2)
    # 胸口圆形能量灯：金属环 + 暖光芯 + 轴栓
    b.cyl("SK_Poppy_ChestLampRing", (0, -0.172, 0.723), (0, -0.20, 0.723), 0.068, "M_PoppyMetal", seg=20)
    b.cyl("SK_Poppy_ChestLampLens", (0, -0.20, 0.723), (0, -0.209, 0.723), 0.051, "M_PoppyGlowWarm", seg=18)
    b.ico("SK_Poppy_ChestLampBolt", (0, -0.213, 0.723), 0.013, "M_PoppyCopper", subdiv=1)
    b.torus("SK_Poppy_ChestLampTrim", (0, -0.203, 0.723), (0.059, 0.059), 0.009, "M_PoppyCopper", axis="Y", major_seg=14, minor_seg=4)
    # 胸甲指示灯
    b.cyl("SK_Poppy_ChestLedA", (0.105, -0.172, 0.773), (0.105, -0.187, 0.773), 0.016, "M_PoppyGlow", seg=10)
    b.cyl("SK_Poppy_ChestLedB", (-0.105, -0.172, 0.773), (-0.105, -0.187, 0.773), 0.016, "M_PoppyAmber", seg=10)
    # 肩轭（青色）
    for s in (-1, 1):
        b.box("SK_Poppy_Yoke%s" % ("L" if s > 0 else "R"), (s * 0.135, 0.012, 0.803), (0.135, 0.17, 0.05), "M_PoppyTeal", bevel=0.02, segs=1)
    # 腹部分块
    b.box("SK_Poppy_BellyUpper", (0, -0.118, 0.606), (0.30, 0.078, 0.068), "M_PoppyShell", bevel=0.03, segs=2)
    b.box("SK_Poppy_BellyLower", (0, -0.116, 0.548), (0.282, 0.078, 0.056), "M_PoppyTeal", bevel=0.026, segs=2)
    # 侧散热格栅
    for s in (-1, 1):
        for i in range(3):
            b.box("SK_Poppy_Vent%s%d" % ("L" if s > 0 else "R", i), (s * 0.186, 0.02, 0.70 - i * 0.045), (0.024, 0.11, 0.022), "M_PoppyMetal", bevel=0.0)
            pass
    # 腰带 + 工具包
    b.box("SK_Poppy_Belt", (0, 0.015, 0.503), (0.40, 0.29, 0.052), "M_PoppyLeather", bevel=0.02, segs=2)
    b.box("SK_Poppy_Buckle", (0, -0.134, 0.503), (0.078, 0.045, 0.072), "M_PoppyCopper", bevel=0.018, segs=2)
    b.ico("SK_Poppy_BuckleGlow", (0, -0.16, 0.503), 0.014, "M_PoppyGlow", subdiv=1)
    b.box("SK_Poppy_PouchHip", (-0.198, 0.03, 0.468), (0.085, 0.115, 0.115), "M_PoppyLeather", bevel=0.024, segs=2)
    b.box("SK_Poppy_PouchHipFlap", (-0.198, 0.03, 0.523), (0.096, 0.124, 0.034), "M_PoppyRust", bevel=0.014, segs=2)
    b.box("SK_Poppy_PouchFront", (0.188, -0.075, 0.46), (0.078, 0.09, 0.10), "M_PoppyLeather", bevel=0.022, segs=2)
    b.box("SK_Poppy_PouchFrontFlap", (0.188, -0.078, 0.507), (0.086, 0.098, 0.03), "M_PoppyRust", bevel=0.012, segs=2)
    b.box("SK_Poppy_ToolRoll", (0.185, 0.09, 0.585), (0.06, 0.155, 0.05), "M_PoppyRust", bevel=0.02, segs=2, rot=(0, 0, R(8)))
    # 胸甲锈斑
    b.patch("SK_Poppy_ChestWear", (0.115, -0.176, 0.648), (0.18, -0.95, -0.25), (0.03, 0.022, 0.006), "M_PoppyRust")

    # ============ 背包（背部 +Y） ============
    b.box("SK_Poppy_Backpack", (0, 0.212, 0.70), (0.30, 0.155, 0.30), "M_PoppyTeal", bevel=0.05, segs=2)
    b.box("SK_Poppy_BackpackLid", (0, 0.208, 0.857), (0.265, 0.15, 0.05), "M_PoppyShell", bevel=0.018, segs=2)
    b.cyl("SK_Poppy_PackRingHub", (0, 0.283, 0.696), (0, 0.30, 0.696), 0.034, "M_PoppyMetal", seg=14)
    b.torus("SK_Poppy_PackGlowRing", (0, 0.294, 0.696), (0.074, 0.074), 0.017, "M_PoppyGlow", axis="Y", major_seg=16, minor_seg=5)
    b.ico("SK_Poppy_PackRingBolt", (0, 0.304, 0.696), 0.012, "M_PoppyCopper", subdiv=1)
    # 仪表 ×2
    for s in (-1, 1):
        b.cyl("SK_Poppy_GaugeRim%s" % ("L" if s > 0 else "R"), (s * 0.097, 0.283, 0.826), (s * 0.097, 0.301, 0.826), 0.031, "M_PoppyMetal", seg=14)
        b.cyl("SK_Poppy_GaugeFace%s" % ("L" if s > 0 else "R"), (s * 0.097, 0.301, 0.826), (s * 0.097, 0.304, 0.826), 0.022, "M_PoppyShell", seg=12)
        b.ico("SK_Poppy_GaugeNeedle%s" % ("L" if s > 0 else "R"), (s * 0.097 + 0.006, 0.308, 0.829), 0.007, "M_PoppyAmber", subdiv=1)
    # 按钮
    b.cyl("SK_Poppy_PackBtnA", (0.068, 0.283, 0.592), (0.068, 0.30, 0.592), 0.016, "M_PoppyAmber", seg=10)
    b.cyl("SK_Poppy_PackBtnB", (-0.068, 0.283, 0.592), (-0.068, 0.30, 0.592), 0.016, "M_PoppyGlow", seg=10)
    # 侧能量罐 + 铜箍 + 管线
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        b.cyl("SK_Poppy_PackTank%s" % tag, (s * 0.178, 0.225, 0.60), (s * 0.178, 0.225, 0.82), 0.036, "M_PoppyShell", seg=14)
        b.sphere("SK_Poppy_PackTankCap%s" % tag, (s * 0.178, 0.225, 0.82), (0.036, 0.036, 0.028), "M_PoppyMetal", seg=10, rings=6)
        for k in (0.645, 0.78):
            b.torus("SK_Poppy_PackTankBand%s%d" % (tag, int(k * 1000)), (s * 0.178, 0.225, k), (0.038, 0.038), 0.008, "M_PoppyCopper", axis="Z", major_seg=10, minor_seg=4)
        b.cyl("SK_Poppy_PackTube%s" % tag, (s * 0.105, 0.195, 0.848), (s * 0.17, 0.055, 0.812), 0.016, "M_PoppyMetal", seg=10)
        b.ico("SK_Poppy_PackTubeJoint%s" % tag, (s * 0.17, 0.055, 0.812), 0.022, "M_PoppyMetal", subdiv=1)

    # ============ 手臂 ============
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        # 肩关节球 + 肩甲
        b.sphere("SK_Poppy_ShoulderBall%s" % tag, (s * 0.215, 0.012, 0.79), (0.068, 0.068, 0.068), "M_PoppyMetal", seg=12, rings=8)
        b.sphere("SK_Poppy_Pauldron%s" % tag, (s * 0.258, 0.012, 0.822), (0.096, 0.118, 0.086), "M_PoppyTeal", seg=16, rings=9, rot=(0, s * R(14), 0))
        b.box("SK_Poppy_PauldronStrip%s" % tag, (s * 0.268, 0.012, 0.895), (0.075, 0.04, 0.02), "M_PoppyShell", bevel=0.008, segs=1, rot=(0, s * R(16), 0))
        b.ico("SK_Poppy_PauldronBolt%s" % tag, (s * 0.338, -0.035, 0.845), 0.014, "M_PoppyCopper", subdiv=1)
        b.ico("SK_Poppy_PauldronBolt2%s" % tag, (s * 0.335, 0.062, 0.85), 0.014, "M_PoppyCopper", subdiv=1)
        # 上臂 + 袖口
        b.cyl("SK_Poppy_UpperArm%s" % tag, (s * 0.236, 0.012, 0.765), (s * 0.262, 0.0, 0.635), 0.052, "M_PoppyShell", seg=14)
        b.cyl("SK_Poppy_ArmCuff%s" % tag, (s * 0.236, 0.011, 0.752), (s * 0.242, 0.008, 0.702), 0.061, "M_PoppyTeal", seg=14)
        # 肘关节
        b.sphere("SK_Poppy_Elbow%s" % tag, (s * 0.265, 0.0, 0.628), (0.058, 0.058, 0.058), "M_PoppyMetal", seg=10, rings=6)
        b.cyl("SK_Poppy_ElbowPin%s" % tag, (s * 0.212, 0.0, 0.628), (s * 0.318, 0.0, 0.628), 0.024, "M_PoppyCopper", seg=12)
        # 前臂（青色烤漆，腕部略粗）+ 腕环
        b.cyl("SK_Poppy_Forearm%s" % tag, (s * 0.265, 0.0, 0.612), (s * 0.272, -0.072, 0.505), 0.060, "M_PoppyTeal", r2=0.076, seg=16)
        b.cyl("SK_Poppy_WristCuff%s" % tag, (s * 0.272, -0.072, 0.505), (s * 0.273, -0.09, 0.452), 0.084, "M_PoppyShell", seg=16)
        # 机械手：金属掌 + 3 根分节手指 + 拇指
        b.box("SK_Poppy_Palm%s" % tag, (s * 0.273, -0.098, 0.418), (0.10, 0.088, 0.076), "M_PoppyMetal", bevel=0.022, segs=2)
        for fi, fx in enumerate((-0.032, 0.0, 0.032)):
            px = s * 0.273 + fx
            b.box("SK_Poppy_Finger%s%dA" % (tag, fi), (px, -0.118, 0.376), (0.026, 0.036, 0.062), "M_PoppyShell", bevel=0.008, segs=1, rot=(R(-22), 0, 0))
            b.ico("SK_Poppy_Finger%s%dJ" % (tag, fi), (px, -0.104, 0.401), 0.015, "M_PoppyCopper", subdiv=1)
            b.box("SK_Poppy_Finger%s%dB" % (tag, fi), (px, -0.146, 0.356), (0.024, 0.058, 0.028), "M_PoppyMetal", bevel=0.007, segs=1, rot=(R(-62), 0, 0))
        b.box("SK_Poppy_Thumb%s" % tag, (s * 0.273 - s * 0.058, -0.092, 0.405), (0.028, 0.055, 0.03), "M_PoppyShell", bevel=0.008, segs=1, rot=(R(-15), 0, s * R(-28)))
        # 肩甲锈斑
        b.patch("SK_Poppy_PauldronWear%s" % tag, (s * 0.30, -0.062, 0.862), (s * 0.5, -0.45, 0.74), (0.026, 0.02, 0.005), "M_PoppyRust")

    # ============ 腿与脚 ============
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        b.sphere("SK_Poppy_Hip%s" % tag, (s * 0.105, 0.0, 0.487), (0.068, 0.068, 0.068), "M_PoppyMetal", seg=10, rings=6)
        b.cyl("SK_Poppy_Thigh%s" % tag, (s * 0.105, 0.0, 0.492), (s * 0.114, -0.005, 0.348), 0.069, "M_PoppyShell", seg=14)
        b.cyl("SK_Poppy_ThighCuff%s" % tag, (s * 0.106, 0.0, 0.44), (s * 0.108, -0.002, 0.405), 0.079, "M_PoppyTeal", seg=14)
        # 膝
        b.sphere("SK_Poppy_Knee%s" % tag, (s * 0.116, -0.008, 0.312), (0.068, 0.068, 0.068), "M_PoppyMetal", seg=10, rings=6)
        b.cyl("SK_Poppy_KneePin%s" % tag, (s * 0.058, -0.008, 0.312), (s * 0.174, -0.008, 0.312), 0.024, "M_PoppyCopper", seg=12)
        b.box("SK_Poppy_KneeCap%s" % tag, (s * 0.116, -0.068, 0.314), (0.086, 0.055, 0.092), "M_PoppyTeal", bevel=0.026, segs=2, rot=(R(8), 0, 0))
        # 小腿 + 胫甲 + 踝环
        b.cyl("SK_Poppy_Shin%s" % tag, (s * 0.116, 0.0, 0.30), (s * 0.12, 0.0, 0.14), 0.070, "M_PoppyShell", r2=0.088, seg=16)
        b.box("SK_Poppy_ShinGuard%s" % tag, (s * 0.118, -0.066, 0.212), (0.098, 0.046, 0.13), "M_PoppyTeal", bevel=0.022, segs=2, rot=(R(5), 0, 0))
        b.cyl("SK_Poppy_AnkleRing%s" % tag, (s * 0.12, -0.005, 0.122), (s * 0.12, -0.005, 0.148), 0.092, "M_PoppyMetal", seg=16)
        # 大脚掌：鞋体 + 青色包头 + 深色鞋底 + 趾栓
        b.box("SK_Poppy_Foot%s" % tag, (s * 0.12, -0.055, 0.062), (0.16, 0.27, 0.105), "M_PoppyShell", bevel=0.036, segs=2)
        b.box("SK_Poppy_ToeCap%s" % tag, (s * 0.12, -0.172, 0.058), (0.15, 0.078, 0.088), "M_PoppyTeal", bevel=0.03, segs=2)
        b.box("SK_Poppy_Sole%s" % tag, (s * 0.12, -0.06, 0.014), (0.172, 0.29, 0.028), "M_PoppyDark", bevel=0.01, segs=1)
        b.ico("SK_Poppy_ToeBolt%sA" % tag, (s * 0.12 - 0.036, -0.211, 0.076), 0.011, "M_PoppyCopper", subdiv=1)
        b.ico("SK_Poppy_ToeBolt%sB" % tag, (s * 0.12 + 0.036, -0.211, 0.076), 0.011, "M_PoppyCopper", subdiv=1)
        b.box("SK_Poppy_HeelBlock%s" % tag, (s * 0.12, 0.095, 0.056), (0.12, 0.055, 0.072), "M_PoppyTeal", bevel=0.018, segs=2)
        # 脚踝外侧圆盘关节
        b.cyl("SK_Poppy_AnkleDisc%s" % tag, (s * 0.168, -0.01, 0.125), (s * 0.194, -0.01, 0.125), 0.048, "M_PoppyMetal", seg=14)
        b.ico("SK_Poppy_AnkleBolt%s" % tag, (s * 0.199, -0.01, 0.125), 0.012, "M_PoppyCopper", subdiv=1)
        # 鞋体锈斑
        b.patch("SK_Poppy_FootWear%s" % tag, (s * 0.185, -0.03, 0.09), (s * 0.95, 0.0, 0.3), (0.03, 0.04, 0.005), "M_PoppyRust")

    # ============ 标准挂点 ============
    b.mount("SK_Poppy_HandsMount", (0.0, -0.25, 0.95))


# --------------------------------------------------------------------------------------
# 小金毛（Golden Puppy）——待补充（见下方 registry）
# --------------------------------------------------------------------------------------
def build_puppy(b):
    """红领巾小金毛幼犬：高约 0.68m，自然站立，正面朝 Blender -Y（Three +Z）。分层毛簇 + 垂耳 + 红领巾。"""
    # ============ 躯干 ============
    b.sphere("SK_GoldenPuppy_Torso", (0, 0.035, 0.375), (0.155, 0.245, 0.135), "M_PuppyFurGold", seg=16, rings=10)
    b.sphere("SK_GoldenPuppy_Belly", (0, 0.02, 0.312), (0.118, 0.19, 0.086), "M_PuppyFurCream", seg=12, rings=8)
    b.sphere("SK_GoldenPuppy_BackSaddle", (0, 0.07, 0.432), (0.132, 0.19, 0.08), "M_PuppyFurGoldDeep", seg=12, rings=8)
    # ---- 颈部 ----
    b.sphere("SK_GoldenPuppy_Neck", (0, -0.09, 0.468), (0.105, 0.10, 0.105), "M_PuppyFurGold", seg=12, rings=8)
    # ---- 蓬松胸毛（分层圆润毛簇）----
    b.sphere("SK_GoldenPuppy_ChestRuffA", (0, -0.155, 0.395), (0.10, 0.07, 0.098), "M_PuppyFurCream", seg=12, rings=8)
    b.sphere("SK_GoldenPuppy_ChestRuffB", (0, -0.16, 0.325), (0.082, 0.06, 0.066), "M_PuppyFurCream", seg=12, rings=8)
    b.sphere("SK_GoldenPuppy_ChestRuffC", (0, -0.19, 0.452), (0.062, 0.05, 0.055), "M_PuppyFurCream", seg=10, rings=6)
    for i, (x, y, z, rx, ry, rz) in enumerate([
        (0.08, -0.135, 0.378, 0.058, 0.058, 0.07), (-0.08, -0.135, 0.378, 0.058, 0.058, 0.07),
        (0.052, -0.207, 0.365, 0.036, 0.03, 0.04), (-0.05, -0.205, 0.355, 0.036, 0.03, 0.04),
        (0.0, -0.205, 0.33, 0.038, 0.03, 0.035), (0.066, -0.186, 0.33, 0.034, 0.03, 0.036),
        (-0.066, -0.186, 0.33, 0.034, 0.03, 0.036),
    ]):
        b.sphere("SK_GoldenPuppy_ChestTuft%d" % i, (x, y, z), (rx, ry, rz), "M_PuppyFurCream", seg=10, rings=6)

    # ============ 头部 ============
    b.sphere("SK_GoldenPuppy_Skull", (0, -0.175, 0.565), (0.118, 0.115, 0.105), "M_PuppyFurGold", seg=16, rings=10)
    # 头顶呆毛（奶油色小毛簇）
    b.sphere("SK_GoldenPuppy_ForeTuftA", (0, -0.208, 0.658), (0.045, 0.05, 0.022), "M_PuppyFurCream", seg=10, rings=6, rot=(R(-18), 0, 0))
    b.sphere("SK_GoldenPuppy_ForeTuftB", (0.05, -0.195, 0.648), (0.038, 0.045, 0.022), "M_PuppyFurCream", seg=10, rings=6, rot=(R(-12), 0, R(-18)))
    b.sphere("SK_GoldenPuppy_ForeTuftC", (-0.05, -0.195, 0.648), (0.038, 0.045, 0.022), "M_PuppyFurCream", seg=10, rings=6, rot=(R(-12), 0, R(18)))
    # 眉毛
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        b.sphere("SK_GoldenPuppy_Brow%s" % tag, (s * 0.063, -0.247, 0.636), (0.036, 0.024, 0.014), "M_PuppyFurCream", seg=8, rings=6, rot=(R(-14), 0, s * R(-12)))
        # 眼睛（大而亮）+ 双高光
        b.sphere("SK_GoldenPuppy_Eye%s" % tag, (s * 0.062, -0.263, 0.585), (0.031, 0.028, 0.036), "M_PuppyEye", seg=10, rings=6)
        b.ico("SK_GoldenPuppy_EyeHi%sA" % tag, (s * 0.052, -0.287, 0.598), 0.010, "M_PuppyEyeHighlight", subdiv=1)
        b.ico("SK_GoldenPuppy_EyeHi%sB" % tag, (s * 0.073, -0.284, 0.573), 0.0045, "M_PuppyEyeHighlight", subdiv=1)
        # 垂耳（上/中/尖三段叠层，深金）
        b.sphere("SK_GoldenPuppy_Ear%sA" % tag, (s * 0.112, -0.16, 0.618), (0.042, 0.07, 0.07), "M_PuppyFurGoldDeep", seg=10, rings=6, rot=(0, s * R(18), s * R(-8)))
        b.sphere("SK_GoldenPuppy_Ear%sB" % tag, (s * 0.145, -0.152, 0.545), (0.038, 0.072, 0.072), "M_PuppyFurGoldDeep", seg=12, rings=8, rot=(0, s * R(16), s * R(-6)))
        b.sphere("SK_GoldenPuppy_Ear%sC" % tag, (s * 0.155, -0.158, 0.472), (0.027, 0.052, 0.05), "M_PuppyFurGold", seg=8, rings=6, rot=(0, s * R(10), 0))
        # 面颊毛簇
        b.sphere("SK_GoldenPuppy_Cheek%s" % tag, (s * 0.085, -0.238, 0.515), (0.05, 0.052, 0.048), "M_PuppyFurCream", seg=10, rings=6)
        b.ico("SK_GoldenPuppy_CheekTuft%sA" % tag, (s * 0.122, -0.228, 0.502), 0.022, "M_PuppyFurCream", subdiv=1)
        b.ico("SK_GoldenPuppy_CheekTuft%sB" % tag, (s * 0.108, -0.242, 0.478), 0.018, "M_PuppyFurCream", subdiv=1)
    # 口鼻（立体）：眉骨鼻梁 + 奶油色口套 + 下颌
    b.sphere("SK_GoldenPuppy_MuzzleBridge", (0, -0.255, 0.548), (0.055, 0.072, 0.045), "M_PuppyFurGold", seg=10, rings=6)
    b.sphere("SK_GoldenPuppy_Muzzle", (0, -0.285, 0.512), (0.072, 0.075, 0.052), "M_PuppyFurCream", seg=10, rings=6)
    b.sphere("SK_GoldenPuppy_Jaw", (0, -0.29, 0.478), (0.048, 0.055, 0.026), "M_PuppyFurCream", seg=8, rings=6)
    # 黑鼻头 + 高光 + 人中/微笑嘴线
    b.sphere("SK_GoldenPuppy_Nose", (0, -0.365, 0.528), (0.034, 0.027, 0.026), "M_PuppyNose", seg=10, rings=6)
    b.ico("SK_GoldenPuppy_NoseHi", (-0.013, -0.385, 0.539), 0.008, "M_PuppyEyeHighlight", subdiv=1)
    b.cyl("SK_GoldenPuppy_Philtrum", (0, -0.386, 0.516), (0, -0.371, 0.49), 0.0038, "M_PuppyMouthDark", seg=6)
    for s in (-1, 1):
        b.cyl("SK_GoldenPuppy_Smile%s" % ("L" if s > 0 else "R"), (0, -0.37, 0.49), (s * 0.034, -0.352, 0.483), 0.0038, "M_PuppyMouthDark", seg=6)
    # 小舌头（微微吐出）
    b.sphere("SK_GoldenPuppy_Tongue", (0.011, -0.352, 0.478), (0.024, 0.03, 0.011), "M_PuppyTongue", seg=10, rings=6, rot=(R(28), 0, R(-6)))

    # ============ 红领巾 ============
    b.torus("SK_GoldenPuppy_BandanaWrap", (0, -0.098, 0.452), (0.106, 0.10), 0.022, "M_PuppyBandanaRed", axis="Z", major_seg=16, minor_seg=4, rot=(R(-10), 0, 0))
    b.prism("SK_GoldenPuppy_BandanaFlap",
            [(-0.105, -0.243, 0.452), (-0.086, -0.243, 0.392), (0.0, -0.243, 0.322), (0.086, -0.243, 0.392), (0.105, -0.243, 0.452)],
            (0.0, 0.012, 0.0), "M_PuppyBandanaRed")
    b.sphere("SK_GoldenPuppy_BandanaKnot", (0.05, -0.249, 0.455), (0.028, 0.022, 0.026), "M_PuppyBandanaDeep", seg=8, rings=6)
    b.box("SK_GoldenPuppy_BandanaTailA", (0.084, -0.251, 0.414), (0.032, 0.013, 0.072), "M_PuppyBandanaRed", bevel=0.004, segs=1, rot=(R(8), R(-30), 0))
    b.box("SK_GoldenPuppy_BandanaTailB", (0.02, -0.253, 0.403), (0.03, 0.013, 0.078), "M_PuppyBandanaDeep", bevel=0.004, segs=1, rot=(R(6), R(18), 0))
    b.torus("SK_GoldenPuppy_BandanaKnotRing", (0.05, -0.266, 0.455), (0.022, 0.018), 0.006, "M_PuppyBandanaDeep", axis="Y", major_seg=10, minor_seg=4)

    # ============ 四条腿与爪子 ============
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        # ---- 前腿 ----
        b.sphere("SK_GoldenPuppy_Shoulder%s" % tag, (s * 0.092, -0.095, 0.335), (0.052, 0.07, 0.085), "M_PuppyFurGold", seg=10, rings=6)
        b.cyl("SK_GoldenPuppy_FrontUpper%s" % tag, (s * 0.092, -0.10, 0.32), (s * 0.092, -0.11, 0.22), 0.042, "M_PuppyFurGold", r2=0.036, seg=8)
        b.cyl("SK_GoldenPuppy_FrontLower%s" % tag, (s * 0.092, -0.112, 0.24), (s * 0.092, -0.122, 0.078), 0.036, "M_PuppyFurCream", r2=0.033, seg=8)
        b.sphere("SK_GoldenPuppy_FrontPaw%s" % tag, (s * 0.092, -0.132, 0.042), (0.048, 0.062, 0.042), "M_PuppyFurCream", seg=10, rings=6)
        for ti, dx in enumerate((-0.029, 0.0, 0.029)):
            b.sphere("SK_GoldenPuppy_FrontToe%s%d" % (tag, ti), (s * 0.092 + dx, -0.176, 0.03), (0.017, 0.023, 0.022), "M_PuppyFurCream", seg=8, rings=6)
        # ---- 后腿 ----
        b.sphere("SK_GoldenPuppy_Thigh%s" % tag, (s * 0.098, 0.158, 0.288), (0.058, 0.085, 0.10), "M_PuppyFurGold", seg=10, rings=6)
        b.cyl("SK_GoldenPuppy_BackLower%s" % tag, (s * 0.096, 0.17, 0.245), (s * 0.096, 0.152, 0.078), 0.04, "M_PuppyFurCream", r2=0.033, seg=8)
        b.sphere("SK_GoldenPuppy_BackPaw%s" % tag, (s * 0.096, 0.135, 0.042), (0.048, 0.062, 0.042), "M_PuppyFurCream", seg=10, rings=6)
        for ti, dx in enumerate((-0.029, 0.0, 0.029)):
            b.sphere("SK_GoldenPuppy_BackToe%s%d" % (tag, ti), (s * 0.096 + dx, 0.091, 0.03), (0.017, 0.023, 0.022), "M_PuppyFurCream", seg=8, rings=6)
        # 后腿飞毛（奶油色毛簇）
        b.sphere("SK_GoldenPuppy_Feather%s" % tag, (s * 0.10, 0.214, 0.235), (0.032, 0.038, 0.055), "M_PuppyFurCream", seg=8, rings=6, rot=(R(18), 0, 0))

    # ============ 上翘蓬松卷尾（挂在 TailPivot 下，可摇尾）============
    tail_parts = [
        ("SK_GoldenPuppy_TailA", (0, 0.268, 0.448), (0.04, 0.05, 0.042), "M_PuppyFurGold", 10, 6),
        ("SK_GoldenPuppy_TailB", (0, 0.312, 0.492), (0.052, 0.055, 0.05), "M_PuppyFurGold", 10, 6),
        ("SK_GoldenPuppy_TailC", (0, 0.335, 0.555), (0.055, 0.052, 0.056), "M_PuppyFurGold", 10, 6),
        ("SK_GoldenPuppy_TailD", (0, 0.325, 0.615), (0.046, 0.044, 0.046), "M_PuppyFurCream", 10, 6),
        ("SK_GoldenPuppy_TailE", (0, 0.30, 0.655), (0.032, 0.034, 0.028), "M_PuppyFurCream", 8, 6),
    ]
    tail_objs = []
    for (nm, loc, radii, mat, sg, rg) in tail_parts:
        tail_objs.append(b.sphere(nm, loc, radii, mat, seg=sg, rings=rg))
    # 尾根毛簇（金+奶油）
    tail_objs.append(b.ico("SK_GoldenPuppy_TailTuftA", (0.03, 0.29, 0.46), 0.028, "M_PuppyFurCream", subdiv=1))
    tail_objs.append(b.ico("SK_GoldenPuppy_TailTuftB", (-0.032, 0.30, 0.475), 0.026, "M_PuppyFurGold", subdiv=1))

    # ============ 挂点 ============
    b.mount("SK_GoldenPuppy_MouthMount", (0.0, -0.34, 0.48))
    pivot = b.mount("SK_GoldenPuppy_TailPivot", (0.0, 0.265, 0.43))
    bpy.context.view_layer.update()
    inv = pivot.matrix_world.inverted()
    for ob in tail_objs:
        ob.parent = pivot
        ob.matrix_parent_inverse = inv
        ob.location = (0.0, 0.0, 0.0)
    pivot["note"] = "rotate this empty (Three: around Y/Z) to wag the tail; tail meshes are its children"
    bpy.context.view_layer.update()


def build_buggy(b):
    """鸟山明风复古越野车（dune buggy）：车长约 3.05m、宽约 1.9m、高约 1.9m；
    车头朝 Blender -Y（Three +Z）；轮底 z=0；四轮 + 后置备胎；粗花纹胎、防滚架、挡风玻璃、座椅、方向盘、行李架。"""

    # ---------------- 车轮（4 主轮 + 后置备胎）----------------
    def build_wheel(tag, center, outer_sign, radius=0.36, width=0.27, seg=20, lug_rows=10, axis="X", spoke_mat="M_BuggyPaintCream"):
        R_ = radius
        w = width
        r_in = R_ * 0.54
        prof = [(-w / 2, r_in), (-w / 2, R_ - 0.06), (-w / 2 + 0.018, R_ - 0.018), (-w / 2 + 0.05, R_),
                (w / 2 - 0.05, R_), (w / 2 - 0.018, R_ - 0.018), (w / 2, R_ - 0.06), (w / 2, r_in)]
        tire = bm_lathe_x(prof, seg)
        for row, xr in ((0, 0.30 * w), (1, -0.30 * w)):
            for k in range(lug_rows):
                th = 2 * pi * ((k + 0.5 * row) / lug_rows)
                M = (Matrix.Translation((xr, (R_ - 0.006) * cos(th), (R_ - 0.006) * sin(th)))
                     @ Matrix.Rotation(th - pi / 2, 4, "X")
                     @ Matrix.Diagonal((w * 0.36, 0.085, 0.036, 1.0)))
                bmesh.ops.create_cube(tire, size=1.0, matrix=M)
        rim = bm_cyl((-w * 0.32, 0, 0), (w * 0.32, 0, 0), R_ * 0.55, seg=16)
        spokes = bmesh.new()
        for k in range(5):
            th = 2 * pi * k / 5 + 0.3
            M = (Matrix.Translation((outer_sign * (w * 0.32 + 0.012), (R_ * 0.31) * cos(th), (R_ * 0.31) * sin(th)))
                 @ Matrix.Rotation(th - pi / 2, 4, "X")
                 @ Matrix.Diagonal((0.03, 0.065, R_ * 0.50, 1.0)))
            bmesh.ops.create_cube(spokes, size=1.0, matrix=M)
        hub = bm_cyl((outer_sign * w * 0.32, 0, 0), (outer_sign * (w * 0.32 + 0.045), 0, 0), R_ * 0.18, seg=12)
        bolt = bm_ico(R_ * 0.055, (outer_sign * (w * 0.32 + 0.05), 0, 0), subdiv=2)
        Mfinal = Matrix.Translation(center) @ (Matrix.Rotation(pi / 2, 4, "Z") if axis == "Y" else Matrix.Identity(4))
        for bm_ in (tire, rim, spokes, hub, bolt):
            bmesh.ops.transform(bm_, matrix=Mfinal, verts=bm_.verts)
        b.add("SM_Buggy_Wheel%s_Tire" % tag, tire, "M_BuggyTire", smooth_angle=46.0)
        b.add("SM_Buggy_Wheel%s_Rim" % tag, rim, "M_BuggyMetal", smooth_angle=46.0)
        b.add("SM_Buggy_Wheel%s_Spokes" % tag, spokes, spoke_mat, smooth_angle=30.0)
        b.add("SM_Buggy_Wheel%s_Hub" % tag, hub, "M_BuggyChrome", smooth_angle=50.0)
        b.add("SM_Buggy_Wheel%s_HubBolt" % tag, bolt, "M_BuggyChrome", smooth_angle=80.0)

    build_wheel("FXL", (0.79, -0.92, 0.36), 1)
    build_wheel("FXR", (-0.79, -0.92, 0.36), -1)
    build_wheel("RXL", (0.79, 0.88, 0.36), 1)
    build_wheel("RXR", (-0.79, 0.88, 0.36), -1)
    build_wheel("Spare", (0.0, 1.235, 0.99), 1, radius=0.34, width=0.23, seg=18, lug_rows=8, axis="Y", spoke_mat="M_BuggyPaintCream")

    # ---------------- 底盘 / 车架 ----------------
    b.box("SM_Buggy_FloorPan", (0, 0.02, 0.40), (1.02, 2.36, 0.10), "M_BuggyMetal", bevel=0.03, segs=2)
    b.box("SM_Buggy_ChassisRailL", (0.36, 0.0, 0.35), (0.07, 2.5, 0.09), "M_BuggyMetal", bevel=0.02, segs=1)
    b.box("SM_Buggy_ChassisRailR", (-0.36, 0.0, 0.35), (0.07, 2.5, 0.09), "M_BuggyMetal", bevel=0.02, segs=1)
    b.box("SM_Buggy_CabinFloor", (0, 0.06, 0.465), (0.86, 1.0, 0.03), "M_BuggyDark", bevel=0.012, segs=1)
    b.box("SM_Buggy_SkidPlate", (0, -1.25, 0.335), (0.55, 0.30, 0.04), "M_BuggyMetal", bevel=0.012, segs=1, rot=(R(16), 0, 0))

    # ---------------- 车头：引擎盖 + 格栅 + 圆灯 ----------------
    b.box("SM_Buggy_Hood", (0, -0.90, 0.66), (0.86, 0.86, 0.32), "M_BuggyPaintCream", bevel=0.11, segs=3, rot=(R(-4), 0, 0))
    b.box("SM_Buggy_HoodStripe", (0, -0.885, 0.828), (0.22, 0.80, 0.014), "M_BuggyPaintOrange", bevel=0.004, segs=1, rot=(R(-4), 0, 0))
    b.box("SM_Buggy_HoodScoop", (0, -0.84, 0.858), (0.24, 0.30, 0.075), "M_BuggyPaintCream", bevel=0.022, segs=2)
    b.box("SM_Buggy_HoodScoopIntake", (0, -0.992, 0.857), (0.19, 0.03, 0.05), "M_BuggyDark", bevel=0.008, segs=1)
    for i, x in enumerate((-0.30, -0.17, 0.17, 0.30)):
        b.ico("SM_Buggy_HoodRivet%d" % i, (x, -1.305, 0.818), 0.012, "M_BuggyCopper", subdiv=1)
    b.box("SM_Buggy_FrontGrille", (0, -1.338, 0.645), (0.50, 0.05, 0.20), "M_BuggyDark", bevel=0.02, segs=1)
    for i in range(4):
        b.box("SM_Buggy_GrilleSlat%d" % i, (0, -1.366, 0.575 + i * 0.047), (0.44, 0.022, 0.014), "M_BuggyChrome", bevel=0.004, segs=1)
    b.box("SM_Buggy_NoseTrim", (0, -1.352, 0.795), (0.60, 0.03, 0.028), "M_BuggyPaintOrange", bevel=0.006, segs=1)
    # 圆形大灯（镀铬灯圈 + 暖光镜片）
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        cx = s * 0.31
        b.cyl("SM_Buggy_HeadlightHousing%s" % tag, (cx, -1.29, 0.755), (cx, -1.405, 0.755), 0.152, "M_BuggyMetal", seg=16)
        b.torus("SM_Buggy_HeadlightBezel%s" % tag, (cx, -1.425, 0.755), (0.145, 0.145), 0.022, "M_BuggyChrome", axis="Y", major_seg=16, minor_seg=4)
        b.sphere("SM_Buggy_HeadlightLens%s" % tag, (cx, -1.41, 0.755), (0.125, 0.035, 0.125), "M_BuggyGlow", seg=12, rings=8)
        b.ico("SM_Buggy_HeadlightBolt%s" % tag, (s * 0.47, -1.34, 0.85), 0.014, "M_BuggyCopper", subdiv=1)

    # ---------------- 前保险杠 + 雾灯 ----------------
    b.cyl("SM_Buggy_BumperMain", (-0.58, -1.445, 0.40), (0.58, -1.445, 0.40), 0.045, "M_BuggyMetal", seg=10)
    b.cyl("SM_Buggy_BumperUpper", (-0.54, -1.435, 0.54), (0.54, -1.435, 0.54), 0.035, "M_BuggyMetal", seg=10)
    b.cyl("SM_Buggy_BumperMntL", (0.34, -1.30, 0.38), (0.34, -1.445, 0.40), 0.035, "M_BuggyMetal", seg=8)
    b.cyl("SM_Buggy_BumperMntR", (-0.34, -1.30, 0.38), (-0.34, -1.445, 0.40), 0.035, "M_BuggyMetal", seg=8)
    b.cyl("SM_Buggy_BumperUprL", (0.54, -1.44, 0.40), (0.54, -1.425, 0.56), 0.03, "M_BuggyMetal", seg=8)
    b.cyl("SM_Buggy_BumperUprR", (-0.54, -1.44, 0.40), (-0.54, -1.425, 0.56), 0.03, "M_BuggyMetal", seg=8)
    b.ico("SM_Buggy_BumperEndL", (0.585, -1.445, 0.40), 0.052, "M_BuggyMetal", subdiv=1)
    b.ico("SM_Buggy_BumperEndR", (-0.585, -1.445, 0.40), 0.052, "M_BuggyMetal", subdiv=1)
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        b.cyl("SM_Buggy_FogHousing%s" % tag, (s * 0.40, -1.385, 0.555), (s * 0.40, -1.462, 0.555), 0.060, "M_BuggyMetal", seg=12)
        b.cyl("SM_Buggy_FogLens%s" % tag, (s * 0.40, -1.462, 0.555), (s * 0.40, -1.472, 0.555), 0.047, "M_BuggyGlow", seg=12)
        b.cyl("SM_Buggy_FogBracket%s" % tag, (s * 0.40, -1.43, 0.50), (s * 0.40, -1.428, 0.565), 0.016, "M_BuggyMetal", seg=6)

    # ---------------- 挡泥板（前奶油白 / 后橙色）+ 支撑 + 挡泥皮 ----------------
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        b.arch("SM_Buggy_FenderFront%s" % tag, (s * 0.79, -0.92, 0.36), 0.465, 0.31, 0.06, "M_BuggyPaintCream", arc_deg=(-100, 100), seg=14)
        b.arch("SM_Buggy_FenderRear%s" % tag, (s * 0.79, 0.88, 0.36), 0.48, 0.32, 0.06, "M_BuggyPaintOrange", arc_deg=(-100, 100), seg=14)
        # 支撑杆（前挡泥板 → 车架）
        b.cyl("SM_Buggy_FenderStrut%sA" % tag, (s * 0.60, -1.10, 0.80), (s * 0.43, -1.02, 0.63), 0.02, "M_BuggyMetal", seg=6)
        b.cyl("SM_Buggy_FenderStrut%sB" % tag, (s * 0.60, -0.74, 0.80), (s * 0.43, -0.78, 0.63), 0.02, "M_BuggyMetal", seg=6)
        # 后挡泥皮
        b.box("SM_Buggy_MudFlap%s" % tag, (s * 0.79, 1.355, 0.265), (0.27, 0.03, 0.22), "M_BuggyDark", bevel=0.01, segs=1, rot=(R(-12), 0, 0))
        # 做旧锈斑
        b.patch("SM_Buggy_FenderRustF%s" % tag, (s * 0.948, -1.235, 0.735), (s * 0.9, -0.28, 0.33), (0.06, 0.035, 0.006), "M_BuggyRust")
        b.patch("SM_Buggy_FenderRustR%s" % tag, (s * 0.952, 0.61, 0.775), (s * 0.9, -0.35, 0.35), (0.055, 0.035, 0.006), "M_BuggyRust")
        b.patch("SM_Buggy_FenderRustR2%s" % tag, (s * 0.955, 1.20, 0.55), (s * 0.92, 0.35, 0.15), (0.045, 0.03, 0.006), "M_BuggyRust")

    # ---------------- 座舱侧板 + 踏板 ----------------
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        b.box("SM_Buggy_SidePod%s" % tag, (s * 0.50, 0.10, 0.70), (0.16, 0.95, 0.38), "M_BuggyPaintCream", bevel=0.055, segs=2)
        b.box("SM_Buggy_SideStripe%s" % tag, (s * 0.586, 0.10, 0.72), (0.014, 0.82, 0.08), "M_BuggyPaintOrange", bevel=0.004, segs=1)
        b.box("SM_Buggy_DoorHandle%s" % tag, (s * 0.59, 0.36, 0.83), (0.024, 0.11, 0.028), "M_BuggyChrome", bevel=0.008, segs=1)
        b.box("SM_Buggy_SideStep%s" % tag, (s * 0.705, 0.0, 0.335), (0.22, 0.86, 0.04), "M_BuggyMetal", bevel=0.012, segs=1)
        for i, y in enumerate((-0.28, 0.0, 0.28)):
            b.box("SM_Buggy_StepGrip%s%d" % (tag, i), (s * 0.705, y, 0.361), (0.18, 0.035, 0.012), "M_BuggyDark", bevel=0.0)
        b.cyl("SM_Buggy_StepBracket%sA" % tag, (s * 0.62, -0.25, 0.32), (s * 0.50, -0.25, 0.43), 0.018, "M_BuggyMetal", seg=6)
        b.cyl("SM_Buggy_StepBracket%sB" % tag, (s * 0.62, 0.25, 0.32), (s * 0.50, 0.25, 0.43), 0.018, "M_BuggyMetal", seg=6)
        b.patch("SM_Buggy_PodMud%s" % tag, (s * 0.579, -0.30, 0.57), (s * 1.0, 0.0, 0.1), (0.05, 0.055, 0.006), "M_BuggyMud")
        b.patch("SM_Buggy_PodRust%s" % tag, (s * 0.579, 0.47, 0.60), (s * 1.0, 0.0, 0.05), (0.04, 0.045, 0.006), "M_BuggyRust")

    # ---------------- 后置引擎罩（橙色）+ 行李架 + 货物 + 排气 + 尾灯 ----------------
    b.box("SM_Buggy_EngineCover", (0, 0.88, 0.70), (1.00, 0.62, 0.42), "M_BuggyPaintOrange", bevel=0.10, segs=3)
    b.box("SM_Buggy_EngineTopPlate", (0, 0.88, 0.917), (0.70, 0.44, 0.035), "M_BuggyPaintCream", bevel=0.012, segs=1)
    b.patch("SM_Buggy_EngineRust", (0.39, 0.66, 0.905), (0.3, -0.35, 0.88), (0.05, 0.035, 0.006), "M_BuggyRust")
    b.patch("SM_Buggy_EngineRust2", (-0.40, 1.10, 0.80), (-0.9, 0.35, 0.25), (0.045, 0.03, 0.006), "M_BuggyRust")
    # 后甲板行李架（金属管托盘）
    b.cyl("SM_Buggy_RackRailL", (0.40, 0.60, 0.955), (0.40, 1.14, 0.955), 0.02, "M_BuggyMetal", seg=6)
    b.cyl("SM_Buggy_RackRailR", (-0.40, 0.60, 0.955), (-0.40, 1.14, 0.955), 0.02, "M_BuggyMetal", seg=6)
    for i, y in enumerate((0.60, 0.87, 1.14)):
        b.cyl("SM_Buggy_RackCross%d" % i, (-0.40, y, 0.955), (0.40, y, 0.955), 0.018, "M_BuggyMetal", seg=6)
    for i, (x, y) in enumerate(((0.40, 0.62), (-0.40, 0.62), (0.40, 1.12), (-0.40, 1.12))):
        b.cyl("SM_Buggy_RackLeg%d" % i, (x, y, 0.955), (x * 0.9, y, 0.90), 0.018, "M_BuggyMetal", seg=6)
    # 货物：橙色油桶 + 金属工具箱 + 卷起的防水布（带皮带）
    b.box("SM_Buggy_JerryCan", (-0.23, 0.92, 1.115), (0.18, 0.30, 0.32), "M_BuggyPaintOrange", bevel=0.028, segs=2)
    b.cyl("SM_Buggy_JerryCap", (-0.23, 0.825, 1.27), (-0.23, 0.825, 1.31), 0.032, "M_BuggyMetal", seg=10)
    b.box("SM_Buggy_JerryHandle", (-0.23, 0.93, 1.295), (0.04, 0.18, 0.03), "M_BuggyMetal", bevel=0.01, segs=1)
    b.box("SM_Buggy_JerryStrap", (-0.23, 0.92, 1.115), (0.19, 0.03, 0.33), "M_BuggyDark", bevel=0.0)
    b.box("SM_Buggy_Toolbox", (0.19, 0.89, 1.03), (0.36, 0.28, 0.18), "M_BuggyMetal", bevel=0.02, segs=2)
    b.box("SM_Buggy_ToolboxLid", (0.19, 0.89, 1.122), (0.365, 0.285, 0.025), "M_BuggyPaintCream", bevel=0.008, segs=1)
    b.box("SM_Buggy_ToolboxLatchA", (0.07, 0.745, 1.05), (0.035, 0.02, 0.05), "M_BuggyChrome", bevel=0.006, segs=1)
    b.box("SM_Buggy_ToolboxLatchB", (0.31, 0.745, 1.05), (0.035, 0.02, 0.05), "M_BuggyChrome", bevel=0.006, segs=1)
    b.cyl("SM_Buggy_TarpRoll", (-0.30, 0.665, 1.045), (0.30, 0.665, 1.045), 0.075, "M_BuggyTarp", seg=12)
    for s in (-1, 1):
        b.torus("SM_Buggy_TarpStrap%s" % ("L" if s > 0 else "R"), (s * 0.16, 0.665, 1.045), (0.079, 0.079), 0.012, "M_BuggySeatTrim", axis="X", major_seg=8, minor_seg=4)
    # 排气管 ×2（镀铬，带尾喉）
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        p1 = (s * 0.30, 0.98, 0.50)
        p2 = (s * 0.34, 1.27, 0.60)
        b.cyl("SM_Buggy_Exhaust%s" % tag, p1, p2, 0.04, "M_BuggyChrome", seg=10)
        b.cyl("SM_Buggy_ExhaustTip%s" % tag, p2, (s * 0.345, 1.33, 0.612), 0.05, "M_BuggyDark", seg=10)
        b.ico("SM_Buggy_ExhaustJoint%s" % tag, p1, 0.048, "M_BuggyMetal", subdiv=1)
    # 尾灯 + 牌照 + 备胎支架
    for s in (-1, 1):
        b.box("SM_Buggy_TailLight%s" % ("L" if s > 0 else "R"), (s * 0.41, 1.197, 0.80), (0.11, 0.03, 0.06), "M_BuggyTailLight", bevel=0.012, segs=1)
    b.box("SM_Buggy_Plate", (0, 1.20, 0.60), (0.32, 0.022, 0.11), "M_BuggyPaintCream", bevel=0.008, segs=1)
    b.box("SM_Buggy_PlateStripe", (0, 1.214, 0.60), (0.26, 0.006, 0.03), "M_BuggyPaintOrange", bevel=0.0)
    b.cyl("SM_Buggy_SpareBracket", (0, 1.16, 0.99), (0, 1.25, 0.99), 0.07, "M_BuggyMetal", seg=12)
    b.cyl("SM_Buggy_SpareBrace", (0, 1.13, 0.84), (0, 1.19, 0.98), 0.03, "M_BuggyMetal", seg=8)

    # ---------------- 座椅（棕/米色皮革 + 缝线）+ 中控地台 ----------------
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        cx = s * 0.27
        b.box("SM_Buggy_SeatPedestal%s" % tag, (cx, 0.085, 0.655), (0.26, 0.32, 0.30), "M_BuggyDark", bevel=0.03, segs=1)
        b.box("SM_Buggy_SeatBase%s" % tag, (cx, 0.085, 0.855), (0.38, 0.42, 0.12), "M_BuggySeat", bevel=0.045, segs=2)
        b.box("SM_Buggy_SeatBaseTrim%s" % tag, (cx, 0.085, 0.917), (0.21, 0.34, 0.012), "M_BuggySeatTrim", bevel=0.003, segs=1)
        b.box("SM_Buggy_SeatBack%s" % tag, (cx, 0.36, 1.11), (0.38, 0.13, 0.50), "M_BuggySeat", bevel=0.05, segs=2, rot=(R(-12), 0, 0))
        b.box("SM_Buggy_SeatHeadrest%s" % tag, (cx, 0.455, 1.405), (0.24, 0.11, 0.16), "M_BuggySeat", bevel=0.04, segs=2, rot=(R(-12), 0, 0))
        b.box("SM_Buggy_SeatInsert%s" % tag, (cx, 0.291, 1.12), (0.21, 0.022, 0.36), "M_BuggySeatTrim", bevel=0.006, segs=1, rot=(R(-12), 0, 0))
        b.box("SM_Buggy_SeatBolster%sA" % tag, (cx + 0.15, 0.291, 1.12), (0.028, 0.024, 0.40), "M_BuggySeatTrim", bevel=0.006, segs=1, rot=(R(-12), 0, 0))
        b.box("SM_Buggy_SeatBolster%sB" % tag, (cx - 0.15, 0.291, 1.12), (0.028, 0.024, 0.40), "M_BuggySeatTrim", bevel=0.006, segs=1, rot=(R(-12), 0, 0))
    b.box("SM_Buggy_Console", (0, 0.04, 0.56), (0.16, 0.55, 0.16), "M_BuggyPaintCream", bevel=0.03, segs=2)
    b.cyl("SM_Buggy_GearLever", (0.01, -0.10, 0.60), (0.01, -0.05, 0.87), 0.018, "M_BuggyMetal", seg=8)
    b.ico("SM_Buggy_GearKnob", (0.01, -0.048, 0.89), 0.04, "M_BuggySeatTrim", subdiv=2)

    # ---------------- 仪表台 + 方向盘 ----------------
    b.box("SM_Buggy_Dashboard", (0, -0.36, 0.95), (0.88, 0.16, 0.24), "M_BuggyPaintCream", bevel=0.045, segs=2)
    b.box("SM_Buggy_DashTrim", (0, -0.36, 1.065), (0.80, 0.10, 0.018), "M_BuggyPaintOrange", bevel=0.005, segs=1)
    for i, x in enumerate((-0.05, 0.13, 0.31)):
        b.cyl("SM_Buggy_GaugeRim%d" % i, (x, -0.30, 0.94), (x, -0.268, 0.94), 0.056, "M_BuggyMetal", seg=12)
        b.cyl("SM_Buggy_GaugeFace%d" % i, (x, -0.267, 0.94), (x, -0.258, 0.94), 0.043, "M_BuggyPaintCream", seg=12)
        b.box("SM_Buggy_GaugeNeedle%d" % i, (x + 0.008, -0.255, 0.948), (0.008, 0.006, 0.04), "M_BuggyDark", bevel=0.0, rot=(0, R(25), 0))
    # 方向盘（三辐，皮革色轮圈）
    sw = (0.27, -0.15, 1.13)
    b.torus("SM_Buggy_SteeringWheel", sw, (0.17, 0.17), 0.026, "M_BuggySeatTrim", axis="Y", major_seg=18, minor_seg=5, rot=(R(24), 0, 0))
    b.box("SM_Buggy_SpokeA", (sw[0] + 0.085, sw[1], sw[2]), (0.15, 0.024, 0.036), "M_BuggyMetal", bevel=0.008, segs=1, rot=(R(24), 0, 0))
    b.box("SM_Buggy_SpokeB", (sw[0] - 0.085, sw[1], sw[2]), (0.15, 0.024, 0.036), "M_BuggyMetal", bevel=0.008, segs=1, rot=(R(24), 0, 0))
    b.box("SM_Buggy_SpokeC", (sw[0], sw[1] + 0.085 * sin(R(24)), sw[2] - 0.085 * cos(R(24))), (0.036, 0.024, 0.15), "M_BuggyMetal", bevel=0.008, segs=1, rot=(R(24), 0, 0))
    b.cyl("SM_Buggy_SteeringHub", (0.27, -0.172, 1.13), (0.27, -0.122, 1.13), 0.05, "M_BuggyMetal", seg=12)
    b.ico("SM_Buggy_SteeringBolt", (0.27, -0.178, 1.13), 0.02, "M_BuggyChrome", subdiv=2)
    b.cyl("SM_Buggy_SteeringColumn", (0.27, -0.17, 1.12), (0.27, -0.33, 0.97), 0.028, "M_BuggyMetal", seg=8)

    # ---------------- 防滚架 + 挡风玻璃 ----------------
    cage_tubes = [
        ((0.50, 0.50, 0.86), (0.45, 0.44, 1.86)), ((-0.50, 0.50, 0.86), (-0.45, 0.44, 1.86)),
        ((-0.45, 0.44, 1.86), (0.45, 0.44, 1.86)),
        ((0.45, 0.44, 1.86), (0.50, 1.10, 0.92)), ((-0.45, 0.44, 1.86), (-0.50, 1.10, 0.92)),
        ((0.45, 0.44, 1.86), (0.40, -0.30, 1.42)), ((-0.45, 0.44, 1.86), (-0.40, -0.30, 1.42)),
        ((0.49, 0.47, 1.22), (0.44, -0.42, 0.93)), ((-0.49, 0.47, 1.22), (-0.44, -0.42, 0.93)),
        ((0.44, -0.48, 0.90), (0.40, -0.30, 1.42)), ((-0.44, -0.48, 0.90), (-0.40, -0.30, 1.42)),
        ((-0.40, -0.30, 1.42), (0.40, -0.30, 1.42)),
        ((-0.44, -0.475, 0.90), (0.44, -0.475, 0.90)),
    ]
    for i, (p1, p2) in enumerate(cage_tubes):
        b.cyl("SM_Buggy_RollCage%02d" % i, p1, p2, 0.032, "M_BuggyMetal", seg=10)
    for i, (x, y, z, big) in enumerate([
        (0.45, 0.44, 1.86, True), (-0.45, 0.44, 1.86, True),
        (0.40, -0.30, 1.42, False), (-0.40, -0.30, 1.42, False),
        (0.50, 1.10, 0.92, False), (-0.50, 1.10, 0.92, False),
        (0.44, -0.48, 0.90, False), (-0.44, -0.48, 0.90, False),
    ]):
        b.ico("SM_Buggy_CageJoint%d" % i, (x, y, z), 0.046, "M_BuggyMetal", subdiv=2 if big else 1)
    # 挡风玻璃（深色玻璃 + 管框 + 角栓）
    b.box("SM_Buggy_WindshieldGlass", (0, -0.388, 1.155), (0.74, 0.024, 0.50), "M_BuggyGlass", bevel=0.006, segs=1, rot=(R(-19), 0, 0))
    b.box("SM_Buggy_WindshieldRib", (0, -0.388, 1.155), (0.022, 0.036, 0.51), "M_BuggyMetal", bevel=0.006, segs=1, rot=(R(-19), 0, 0))
    for s in (-1, 1):
        b.ico("SM_Buggy_WindshieldBolt%sA" % ("L" if s > 0 else "R"), (s * 0.42, -0.345, 1.385), 0.018, "M_BuggyCopper", subdiv=1)
        b.ico("SM_Buggy_WindshieldBolt%sB" % ("L" if s > 0 else "R"), (s * 0.43, -0.465, 0.925), 0.018, "M_BuggyCopper", subdiv=1)
    # 后视镜 ×2
    for s in (-1, 1):
        tag = "L" if s > 0 else "R"
        b.cyl("SM_Buggy_MirrorArm%s" % tag, (s * 0.45, -0.44, 1.10), (s * 0.585, -0.46, 1.17), 0.014, "M_BuggyMetal", seg=6)
        b.box("SM_Buggy_MirrorHousing%s" % tag, (s * 0.60, -0.46, 1.19), (0.05, 0.11, 0.14), "M_BuggyPaintCream", bevel=0.018, segs=1)
        b.box("SM_Buggy_MirrorFace%s" % tag, (s * 0.63, -0.46, 1.19), (0.006, 0.085, 0.115), "M_BuggyChrome", bevel=0.002, segs=1)
    # 油箱盖（右侧）
    b.cyl("SM_Buggy_FuelCap", (-0.585, 0.42, 0.80), (-0.612, 0.42, 0.80), 0.045, "M_BuggyChrome", seg=12)
    b.ico("SM_Buggy_FuelCapBolt", (-0.617, 0.42, 0.80), 0.016, "M_BuggyCopper", subdiv=1)

    # ---------------- 标准挂点 ----------------
    b.mount("SM_Buggy_HeadlightMount", (0.0, -1.455, 0.76))


STANDINS = {
    "SK_Poppy": build_poppy,
    "SK_GoldenPuppy": build_puppy,
    "SM_Buggy": build_buggy,
}


# --------------------------------------------------------------------------------------
# 导出 / 汇总工具
# --------------------------------------------------------------------------------------
def descendants(root):
    out = [root]
    for c in root.children:
        out += descendants(c)
    return out


def world_bbox(root):
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for ob in descendants(root):
        if ob.type != "MESH":
            continue
        mw = ob.matrix_world
        for v in ob.data.vertices:
            co = mw @ v.co
            lo.x, lo.y, lo.z = min(lo.x, co.x), min(lo.y, co.y), min(lo.z, co.z)
            hi.x, hi.y, hi.z = max(hi.x, co.x), max(hi.y, co.y), max(hi.z, co.z)
    return lo, hi


def mesh_tri_count(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


def ground_standin(root):
    """把替身整体最低点对齐到 Blender z=0（即 Three y=0 的脚底/轮底）。"""
    bpy.context.view_layer.update()
    lo, hi = world_bbox(root)
    shift = -lo.z
    if abs(shift) < 1e-5:
        return 0.0
    T = Matrix.Translation((0.0, 0.0, shift))
    for ob in descendants(root):
        if ob is root:
            continue
        if ob.type == "MESH":
            ob.data.transform(T)
            ob.data.update()
        else:
            ob.location.z += shift
    bpy.context.view_layer.update()
    return shift


def export_glb(root, out_path):
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for ob in descendants(root):
        ob.select_set(True)
    bpy.context.view_layer.objects.active = root
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_extras=True,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_cameras=False,
        export_lights=False,
        export_animations=False,
        export_skins=False,
        export_morph=False,
        export_vertex_color="MATERIAL",
        export_image_format="AUTO",
    )
    bpy.ops.object.select_all(action="DESELECT")


def bbox_three(lo, hi):
    """Blender (x,y,z) -> Three (x, z, -y)。"""
    tmin = [round(lo.x, 4), round(lo.z, 4), round(-hi.y, 4)]
    tmax = [round(hi.x, 4), round(hi.z, 4), round(-lo.y, 4)]
    size = [round(tmax[0] - tmin[0], 4), round(tmax[1] - tmin[1], 4), round(tmax[2] - tmin[2], 4)]
    return {"min": tmin, "max": tmax, "size": size}


def make_mount_empties(root, mounts, info):
    for mname, loc in mounts.items():
        if bpy.data.objects.get(mname) is not None:
            continue
        ob = bpy.data.objects.new(mname, None)
        ob.empty_display_type = "PLAIN_AXES"
        ob.empty_display_size = 0.12
        bpy.context.scene.collection.objects.link(ob)
        ob.parent = root
        ob.location = Vector(loc)
        ob["mount"] = "true"
        ob["three_position"] = [round(loc[0], 4), round(loc[2], 4), round(-loc[1], 4)]
        info["mounts"][mname] = [round(loc[0], 4), round(loc[2], 4), round(-loc[1], 4)]


def project_mounts(root):
    out = {}
    for ob in descendants(root):
        if ob.type == "EMPTY" and ob is not root and ob.get("mount") == "true":
            p = ob.matrix_world.translation
            out[ob.name] = [round(p.x, 4), round(p.z, 4), round(-p.y, 4)]
    return out


# --------------------------------------------------------------------------------------
# 用户 AI 模型（raw_models/*.glb）清洗：导入 → 合并 → 减面 → 缩放 → 归底 → 朝 +Z → 挂点 → 导出
# --------------------------------------------------------------------------------------
def _set_active(ob):
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob


def process_raw_model(model_name, raw_path, spec, out_path, yaw_deg=0.0):
    t_start = time.time()
    print("[HERO] %s ← 用户 AI 模型 raw: %s" % (model_name, raw_path))
    bpy.context.view_layer.update()
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=raw_path)
    bpy.context.view_layer.update()
    imported = [o for o in bpy.data.objects if o not in before]
    imported_names = {o.name for o in imported}
    meshes = [o for o in imported if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("raw model %s 中没有可用网格（MESH）" % raw_path)

    # 1) 应用/清除修改器（去掉骨骼修改器，保留静态网格），三角化
    for ob in meshes:
        _set_active(ob)
        for mod in list(ob.modifiers):
            if mod.type == "ARMATURE":
                ob.modifiers.remove(mod)
                continue
            try:
                bpy.ops.object.modifier_apply(modifier=mod.name)
            except Exception as exc:
                print("    [warn] modifier_apply 失败(%s)：%s" % (ob.name, exc))
                ob.modifiers.remove(mod)
        if len(ob.data.materials) == 0:
            ob.data.materials.append(get_mat("M_RawDefault_%s" % model_name, color="#B8B2A6", roughness=0.7))

    # 2) 合并为单网格
    bpy.ops.object.select_all(action="DESELECT")
    for ob in meshes:
        ob.select_set(True)
    active = meshes[0]
    bpy.context.view_layer.objects.active = active
    if len(meshes) > 1:
        bpy.ops.object.join()
    mesh = bpy.context.view_layer.objects.active
    _set_active(mesh)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # 删除其余导入对象（骨骼、空节点、灯光、相机等）；注意 join 已删掉被合并的网格，不能再用旧引用
    for ob in list(bpy.data.objects):
        if ob is mesh or ob.name not in imported_names:
            continue
        bpy.data.objects.remove(ob, do_unlink=True)

    # 3) 可选朝向修正（绕 Blender Z 轴）
    if yaw_deg:
        mesh.rotation_euler = (0.0, 0.0, radians(yaw_deg))
        _set_active(mesh)
        bpy.ops.object.transform_apply(rotation=True)

    # 4) 三角化
    tri_mod = mesh.modifiers.new("R04_Triangulate", "TRIANGULATE")
    try:
        tri_mod.keep_custom_normals = True
    except Exception:
        pass
    _set_active(mesh)
    bpy.ops.object.modifier_apply(modifier=tri_mod.name)
    tris_before = mesh_tri_count(mesh)

    # 5) 减面到预算（Collapse，保留 UV / 材质）
    budget = spec["budget"]
    for _pass in range(3):
        cur = mesh_tri_count(mesh)
        if cur <= budget:
            break
        ratio = (budget * 0.975) / float(cur)
        dec = mesh.modifiers.new("R04_Decimate_%d" % _pass, "DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = max(0.02, min(1.0, ratio))
        dec.use_collapse_triangulate = True
        _set_active(mesh)
        try:
            bpy.ops.object.modifier_apply(modifier=dec.name)
        except Exception as exc:
            print("    [warn] Decimate apply 失败：%s" % exc)
            break
    tris_after = mesh_tri_count(mesh)
    if tris_after > budget:
        # 最后兜底：再算一次比例压到预算内
        dec = mesh.modifiers.new("R04_Decimate_final", "DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = max(0.02, (budget * 0.95) / float(tris_after))
        dec.use_collapse_triangulate = True
        _set_active(mesh)
        bpy.ops.object.modifier_apply(modifier=dec.name)
        tris_after = mesh_tri_count(mesh)

    # 6) 等比缩放到目标尺寸 + 以脚底/轮底为原点居中
    _set_active(mesh)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    co = np.empty(len(mesh.data.vertices) * 3, dtype=np.float32)
    mesh.data.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    lo, hi = co.min(axis=0), co.max(axis=0)
    dims = hi - lo
    if spec.get("target_height"):
        s = float(spec["target_height"]) / float(dims[2])
    else:
        s = float(spec["target_length"]) / float(dims[1])  # 车长沿 Blender Y（Three Z）
    # 轻微上限：宽度不要超过 2.1m
    if s * dims[0] > 2.1 and spec.get("kind") == "vehicle":
        s = 2.1 / float(dims[0])
    co = co * s
    lo, hi = co.min(axis=0), co.max(axis=0)
    center = (lo + hi) * 0.5
    co[:, 0] -= center[0]
    co[:, 1] -= center[1]
    co[:, 2] -= lo[2]
    mesh.data.vertices.foreach_set("co", co.reshape(-1))
    mesh.data.update()
    # UV 随缩放略作调整（保持贴图密度合理，限制在 0.5m~2m 周期内）
    print("    [raw] 缩放系数 %.4f (tris %d → %d)" % (s, tris_before, tris_after))

    # 7) 材质名规范化：M_ 前缀（清掉 glTF 导入产生的 .001 等后缀）
    used_mats = []
    for i, mat in enumerate(mesh.data.materials):
        if mat is None:
            continue
        base = mat.name
        for suffix in (".001", ".002", ".003"):
            if base.endswith(suffix):
                base = base[: -len(suffix)]
        base = base.replace(" ", "_")
        if not base.startswith("M_"):
            base = "M_Raw_%s_%s_%d" % (model_name, base[:24], i)
        target_name = base
        k = 1
        while bpy.data.materials.get(target_name) not in (None, mat):
            k += 1
            target_name = "%s_%d" % (base, k)
        mat.name = target_name
        used_mats.append(target_name)

    # 8) 新建根 Empty、挂接网格、注入标准挂点
    root = bpy.data.objects.new(model_name, None)
    root.empty_display_type = "PLAIN_AXES"
    root.empty_display_size = 0.3
    bpy.context.scene.collection.objects.link(root)
    for k, v in spec.get("root_extras", {}).items():
        root[k] = v
    root["generator"] = "tools/blender/process_hero_models.py (raw glb cleanup)"
    root["source"] = "raw_models/" + os.path.basename(raw_path)
    root["tris_budget"] = budget
    mesh.name = "%s_Mesh" % model_name
    mesh.parent = root
    mesh.matrix_parent_inverse = Matrix.Identity(4)
    mesh.location = (0.0, 0.0, 0.0)
    mesh.rotation_euler = (0.0, 0.0, 0.0)
    mesh.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()

    info = {"name": model_name, "source": "raw_models/" + os.path.basename(raw_path), "raw_path": raw_path,
            "tris": mesh_tri_count(mesh), "tris_before": tris_before, "tris_budget": budget,
            "materials": used_mats, "mounts": {}}
    make_mount_empties(root, spec["mounts"], info)

    # 9) 导出
    export_glb(root, out_path)
    bpy.context.view_layer.update()
    lo_w, hi_w = world_bbox(root)
    info["bbox_three"] = bbox_three(lo_w, hi_w)
    info["bytes"] = os.path.getsize(out_path)
    info["objects"] = len(descendants(root))
    info["mesh_objects"] = 1
    info["seconds"] = round(time.time() - t_start, 2)
    info["source_kind"] = "user-ai-model"
    print("[HERO] %s | source=user-raw | tris=%d/%d | bbox(Three)=%s | bytes=%d" % (
        model_name, info["tris"], budget, info["bbox_three"]["size"], info["bytes"]))
    return root, info


# --------------------------------------------------------------------------------------
# 预览渲染（Eevee；可选 --preview-dir，不影响 assets:build 主流程）
# --------------------------------------------------------------------------------------
def _mk_plain_mat(name, color):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = hex_lin(color)
    bsdf.inputs["Roughness"].default_value = 0.92
    m.diffuse_color = hex_lin(color)
    return m


def render_previews(runtime, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    scene = bpy.context.scene
    try:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
        scene.eevee.taa_render_samples = 12
    except Exception as exc:
        print("[preview] Eevee 设置失败：%s" % exc)
    scene.render.resolution_x = 800
    scene.render.resolution_y = 800
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    # 资产预览优先用 Khronos PBR Neutral（与 glTF/Three.js 的 PBR 观感更接近，饱和度高、不灰）；旧版回退 AgX
    try:
        scene.view_settings.view_transform = "Khronos PBR Neutral"
        scene.view_settings.look = "None"
    except Exception:
        try:
            scene.view_settings.view_transform = "AgX"
            scene.view_settings.look = "AgX - Medium High Contrast"
        except Exception:
            pass

    # 背景/地面
    world = bpy.data.worlds.new("R04_PreviewWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (0.62, 0.78, 0.92, 1.0)
    bg.inputs[1].default_value = 0.72
    scene.world = world

    ground_mat = _mk_plain_mat("R04_PreviewGround", "#E7E1D2")
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=48, radius1=60.0, radius2=60.0, depth=0.04)
    bmesh.ops.translate(bm, vec=Vector((3.0, 0.0, -0.02)), verts=bm.verts)
    me = bpy.data.meshes.new("R04_PreviewGroundMesh")
    bm.to_mesh(me)
    bm.free()
    ground = bpy.data.objects.new("R04_PreviewGroundObj", me)
    me.materials.append(ground_mat)
    scene.collection.objects.link(ground)

    def add_light(name, kind, energy, loc, target, size=3.0, color=(1, 1, 1)):
        ld = bpy.data.lights.new(name, kind)
        ld.energy = energy
        ld.color = color
        if kind == "AREA":
            ld.size = size
        if kind == "SUN":
            ld.angle = radians(3.0)
        lo = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        return lo

    cam_d = bpy.data.cameras.new("R04_PreviewCam")
    cam_d.lens = 52.0
    cam = bpy.data.objects.new("R04_PreviewCam", cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam

    for name, rt in runtime.items():
        root = rt["root"]
        target = rt["target"]
        diag = rt["diag"]
        size = max(diag, 0.5)
        # 灯光（跟随每个模型）
        lights = [
            add_light("%s_Sun" % name, "SUN", 2.6, target + Vector((-2 * size, -3 * size, 3 * size)), target),
            add_light("%s_Fill" % name, "AREA", 26 * size * size, target + Vector((2.4 * size, -1.8 * size, 1.6 * size)), target, size=2.4 * size, color=(1.0, 0.95, 0.88)),
            add_light("%s_Rim" % name, "AREA", 26 * size * size, target + Vector((0.8 * size, 3.0 * size, 2.4 * size)), target, size=1.8 * size, color=(0.85, 0.93, 1.0)),
        ]
        views = {
            "front": Vector((-0.78, -1.22, 0.52)).normalized(),
            "back": Vector((0.95, 1.10, 0.55)).normalized(),
        }
        for view_name, d in views.items():
            view_dir = Vector((d.x, d.y, d.z))
            dist = size * 1.62
            cam.location = target + view_dir * dist
            cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = os.path.join(out_dir, "%s_%s.png" % (name, view_name))
            try:
                bpy.ops.render.render(write_still=True)
                print("[preview] %s" % scene.render.filepath)
            except Exception as exc:
                print("[preview] 渲染失败 %s: %s" % (name, exc))
        for lo in lights:
            bpy.data.objects.remove(lo, do_unlink=True)
    # 清理预览对象（blend 已在渲染前保存）
    for ob in (ground, cam):
        bpy.data.objects.remove(ob, do_unlink=True)


# --------------------------------------------------------------------------------------
# 主流程
# --------------------------------------------------------------------------------------
def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(description="R04 hero models pipeline (Blender 4.5.3)")
    ap.add_argument("--raw-dir", default=DEFAULT_RAW_DIR)
    ap.add_argument("--out-dir", default=DEFAULT_OUT_DIR)
    ap.add_argument("--blend", default=DEFAULT_BLEND)
    ap.add_argument("--raw", action="append", default=[], help="手动指定源文件：NAME=/abs/path.glb，可多次")
    ap.add_argument("--yaw", action="append", default=[], help="用户模型朝向修正（度，绕 Blender Z）：NAME=180")
    ap.add_argument("--only", default="", help="只处理某些模型（逗号分隔），调试用")
    ap.add_argument("--preview-dir", default="", help="可选：渲染 6 张 Eevee 预览图到该目录")
    ap.add_argument("--summary", default="", help="可选：写 JSON 汇总")
    ap.add_argument("--no-blend", action="store_true")
    args = ap.parse_args(argv)

    t0 = time.time()
    raw_over, yaws = {}, {}
    for item in args.raw:
        k, _, v = item.partition("=")
        raw_over[k] = os.path.abspath(os.path.expanduser(v))
    for item in args.yaw:
        k, _, v = item.partition("=")
        yaws[k] = float(v)
    only = [x.strip() for x in args.only.split(",") if x.strip()]

    bpy.ops.wm.read_factory_settings(use_empty=True)
    ensure_wear_textures()
    define_materials()

    infos = []
    runtime = {}
    for name in MODEL_ORDER:
        if only and name not in only:
            continue
        spec = MODEL_SPECS[name]
        out_path = os.path.join(args.out_dir, name + ".glb")
        raw_path = raw_over.get(name) or os.path.join(args.raw_dir, name + ".glb")
        if not os.path.exists(raw_path):
            raw_path = None
        if raw_path:
            root, info = process_raw_model(name, raw_path, spec, out_path, yaws.get(name, 0.0))
            info["blend_root"] = root
            # 导出完成后把根节点挪到 staging 位置，避免混合模式（部分替身+部分用户模型）在汇总 blend 中重叠
            root.location.x = STAGE_X.get(name, 0.0)
            bpy.context.view_layer.update()
        else:
            print("[HERO] %s ← Blender 精雕替身（raw_models/%s.glb 不存在，零阻塞兜底）" % (name, name))
            extras = dict(spec.get("root_extras", {}))
            extras.update({"source": "blender-standin", "tris_budget": spec["budget"]})
            b = Builder(name, extras=extras, stage_x=STAGE_X.get(name, 0.0))
            STANDINS[name](b)
            gz = ground_standin(b.root)
            if abs(gz) > 1e-5:
                print("[HERO] %s 整体上移 %.4fm 使轮底/脚底最低点对齐 y=0" % (name, gz))
            b.root["standin"] = "true"
            info = {"name": name, "source": "blender-standin(程序化精雕替身)", "source_kind": "blender-standin",
                    "tris": b.tris(), "tris_budget": spec["budget"], "mounts": {},
                    "materials": sorted({p["material"] for p in b.parts}),
                    "parts_count": len(b.parts), "mounts": {}}
            # 校验挂点是否齐全；缺失则自动补建（如 TailPivot 由 build 函数自行创建）
            for mname, loc in spec["mounts"].items():
                existing = bpy.data.objects.get(mname)
                if existing is None:
                    make_mount_empties(b.root, {mname: loc}, info)
                else:
                    t = existing.matrix_world.translation
                    info["mounts"][mname] = [round(t.x, 4), round(t.z, 4), round(-t.y, 4)]
            if info["tris"] > spec["budget"]:
                print("[HERO][WARN] %s 替身面数 %d 超出预算 %d —— 请调低部件细分！" % (name, info["tris"], spec["budget"]))
            lo, hi = world_bbox(b.root)
            export_glb(b.root, out_path)
            info["bbox_three"] = bbox_three(lo, hi)
            info["bytes"] = os.path.getsize(out_path)
            info["objects"] = len(descendants(b.root))
            info["mesh_objects"] = len([o for o in descendants(b.root) if o.type == "MESH"])
            info["seconds"] = round(time.time() - t0, 2)
            root = b.root
            b.print_parts()
            print("[HERO] %s | source=blender-standin | tris=%d/%d | parts=%d | bbox(Three)=%s | bytes=%d" % (
                name, info["tris"], spec["budget"], info["parts_count"], info["bbox_three"]["size"], info["bytes"]))
            # 摆到 staging 位置，便于汇总 blend 与渲染
            root.location.x = STAGE_X.get(name, 0.0)
            bpy.context.view_layer.update()
        info["output"] = out_path
        infos.append(info)
        runtime[name] = {"root": root}

    bpy.context.view_layer.update()
    # staging 后计算世界包围盒（用于预览取景）
    for name in runtime:
        root = runtime[name]["root"]
        lo, hi = world_bbox(root)
        center = (lo + hi) * 0.5
        diag = (hi - lo).length
        runtime[name]["target"] = Vector((center.x, center.y, center.z + 0.02 * diag))
        runtime[name]["diag"] = diag

    if not args.no_blend:
        os.makedirs(os.path.dirname(args.blend), exist_ok=True)
        try:
            bpy.ops.file.pack_all()
        except Exception as exc:
            print("[blend] pack_all 提示：%s" % exc)
        bpy.ops.wm.save_as_mainfile(filepath=args.blend)
        print("[HERO] 已保存 %s（三个模型沿 +X 并排，原点在脚底/轮底）" % args.blend)

    if args.preview_dir and runtime:
        render_previews(runtime, args.preview_dir)

    summary = {
        "date": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "generator": "tools/blender/process_hero_models.py",
        "blender": bpy.app.version_string,
        "models": [{k: v for k, v in info.items() if k != "blend_root"} for info in infos],
        "seconds": round(time.time() - t0, 2),
        "usage": "three: Blender(x,y,z) -> Three(x,z,-y); 正面/车头朝 Three +Z；原点在脚底/轮底",
    }
    if args.summary:
        os.makedirs(os.path.dirname(os.path.abspath(args.summary)), exist_ok=True)
        with open(args.summary, "w", encoding="utf-8") as fh:
            json.dump(summary, fh, ensure_ascii=False, indent=2)
        print("[HERO] summary → %s" % args.summary)
    print("[HERO] done in %.1fs" % (time.time() - t0))


if __name__ == "__main__":
    main()
