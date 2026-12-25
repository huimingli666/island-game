#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_landmarks.py — 《光之积木岛》路线 2 / R03-A 地标建模脚本 (Blender 4.5.3 LTS)

产出（apps/web-prototype/public/assets/models/）：
  SM_Viaduct.glb      跨海八拱石桥（沿 +X 56m，轨顶 y≈12.42，挂点无）
  SM_SteamTrain.glb   复古蒸汽机车 + 煤水车 + 2 节客车厢（车头朝 +X，含 Empty 挂点 Mount_Smoke）
  SM_Lighthouse.glb   海岬白灯塔 + 守塔小屋（正门朝 +Z）
  SM_Cottage.glb      阳光海边小屋（正门朝 +Z）
  SM_CoasterTrack.glb 海湾过山车轨道模块 + 车厢（两个独立根节点 SM_CoasterTrack / SM_CoasterCar）

坐标约定：全部以 Three.js 局部坐标 (x 右, y 上, z 朝观察者/前) 建模，
落盘 Blender 时逆映射为 (x, -z, y)，glTF 导出 export_yup=True 后回到 Three 坐标。
不嵌入任何贴图；材质为 Principled BSDF 纯 PBR 色 + 发光 + 完整三平面平铺 UV，供 R06 运行时增强。

运行：/Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/build_landmarks.py
可选环境变量：LANDMARKS_ONLY=viaduct,train,...  LANDMARKS_SKIP_PREVIEW=1
"""
import bpy
import bmesh
import math
import os
import sys
import time
import json
import struct
import random
from mathutils import Vector, Matrix, Euler
from mathutils.geometry import tessellate_polygon

TAU = math.pi * 2.0

SCRIPT_PATH = os.path.abspath(__file__)
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(SCRIPT_PATH)))
MODELS_DIR = os.path.join(ROOT, 'apps', 'web-prototype', 'public', 'assets', 'models')
BLEND_DIR = os.path.join(ROOT, 'assets', 'blend')
BLEND_PATH = os.path.join(BLEND_DIR, 'landmarks.blend')
PREVIEW_DIR = '/tmp'
SEED = 20261225

# ============================================================================
# 0. 材质表（sRGB 十六进制 → 线性；纯 PBR 因子，无贴图）
# ============================================================================
MAT_SPECS = {
    # ---- 共用 ----
    'M_Stone':            dict(color='b7aa92', rough=0.86, metal=0.0),
    'M_StoneDark':        dict(color='6f6759', rough=0.90, metal=0.0),
    'M_StoneMoss':        dict(color='73805e', rough=0.95, metal=0.0),
    'M_StoneLight':       dict(color='cabfa8', rough=0.82, metal=0.0),
    'M_MetalDark':        dict(color='2b2e33', rough=0.42, metal=0.85),
    'M_MetalRail':        dict(color='6e655d', rough=0.45, metal=0.90),
    'M_MetalIron':        dict(color='30353a', rough=0.50, metal=0.80),
    'M_Brass':            dict(color='d6a13b', rough=0.24, metal=1.0),
    'M_WoodSleeper':      dict(color='57402f', rough=0.90, metal=0.0),
    'M_Wood':             dict(color='8a5c33', rough=0.80, metal=0.0),
    'M_WindowWarm':       dict(color='ffca7a', rough=0.35, metal=0.0, emit='ffbe66', emit_strength=2.6),
    'M_LampWarm':         dict(color='ffe0a0', rough=0.30, metal=0.0, emit='ffc978', emit_strength=3.5),
    'M_Coal':             dict(color='17181b', rough=0.95, metal=0.0),
    'M_DoorTeal':         dict(color='2e7c7a', rough=0.50, metal=0.05),
    # ---- 蒸汽火车 ----
    'M_TrainGreen':       dict(color='215a41', rough=0.36, metal=0.15),
    'M_TrainBlack':       dict(color='1b1d20', rough=0.50, metal=0.10),
    'M_WheelRed':         dict(color='b3302a', rough=0.42, metal=0.10),
    'M_TrainCream':       dict(color='f1e2c2', rough=0.55, metal=0.0),
    'M_TrainTeal':        dict(color='2a8a86', rough=0.45, metal=0.05),
    'M_TrainRed':         dict(color='8e2b31', rough=0.45, metal=0.05),
    # ---- 灯塔 ----
    'M_LighthouseWhite':  dict(color='f2ecdf', rough=0.72, metal=0.0),
    'M_LighthouseRed':    dict(color='c9483b', rough=0.55, metal=0.0),
    'M_RoofRed':          dict(color='a8322c', rough=0.45, metal=0.10),
    'M_LanternGlass':     dict(color='ffe2a8', rough=0.15, metal=0.0, emit='ffcc6e', emit_strength=4.5, alpha=0.62),
    'M_LanternCore':      dict(color='fff2c0', rough=0.20, metal=0.0, emit='ffdc80', emit_strength=11.0),
    # ---- 小屋 ----
    'M_CottageWall':      dict(color='f3e5cc', rough=0.88, metal=0.0),
    'M_CottageWood':      dict(color='7b5233', rough=0.80, metal=0.0),
    'M_RoofTiles':        dict(color='c4663b', rough=0.72, metal=0.0),
    'M_ChimneyStone':     dict(color='958a7b', rough=0.90, metal=0.0),
    'M_ChimneyPot':       dict(color='b55634', rough=0.70, metal=0.0),
    'M_FlowerRed':        dict(color='d9433a', rough=0.60, metal=0.0),
    'M_FlowerYellow':     dict(color='f4c53f', rough=0.60, metal=0.0),
    'M_FlowerLeaf':       dict(color='4e7d39', rough=0.75, metal=0.0),
    'M_PotClay':          dict(color='b46a45', rough=0.80, metal=0.0),
    'M_Soil':             dict(color='43301f', rough=0.95, metal=0.0),
    'M_Curtain':          dict(color='e9d9c2', rough=0.85, metal=0.0),
    # ---- 过山车 ----
    'M_CoasterBlue':      dict(color='1b7ea8', rough=0.38, metal=0.25),
    'M_CoasterSteel':     dict(color='8b949c', rough=0.32, metal=0.90),
    'M_CoasterWood':      dict(color='ad7c47', rough=0.80, metal=0.0),
    'M_CoasterDark':      dict(color='2b2e33', rough=0.50, metal=0.60),
    'M_CoasterCream':     dict(color='f4e6c6', rough=0.50, metal=0.0),
    'M_CoasterRed':       dict(color='c53a30', rough=0.45, metal=0.05),
    'M_CoasterTeal':      dict(color='2a8b8f', rough=0.45, metal=0.05),
}

_MATS = {}


def _s2l(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgba(h, a=1.0):
    h = h.lstrip('#')
    r, g, b = [int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return (_s2l(r), _s2l(g), _s2l(b), a)


def get_mat(name):
    """按名创建/复用 Principled BSDF 材质（4.5 输入名：Base Color / Roughness / Metallic /
    Emission Color / Emission Strength / Alpha / Specular IOR Level）。"""
    if name in _MATS:
        return _MATS[name]
    m = bpy.data.materials.get(name)
    if m is None:
        spec = MAT_SPECS[name]
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get('Principled BSDF')
        col = hex_rgba(spec['color'])
        bsdf.inputs['Base Color'].default_value = col
        bsdf.inputs['Roughness'].default_value = spec.get('rough', 0.6)
        bsdf.inputs['Metallic'].default_value = spec.get('metal', 0.0)
        try:
            bsdf.inputs['Specular IOR Level'].default_value = spec.get('spec', 0.5)
        except Exception:
            pass
        if 'emit' in spec:
            bsdf.inputs['Emission Color'].default_value = hex_rgba(spec['emit'])
            bsdf.inputs['Emission Strength'].default_value = spec.get('emit_strength', 1.0)
        if 'alpha' in spec:
            bsdf.inputs['Alpha'].default_value = spec['alpha']
            for attr, val in (('blend_method', 'BLEND'), ('surface_render_method', 'BLENDED')):
                try:
                    setattr(m, attr, val)
                except Exception:
                    pass
        m.diffuse_color = col
        m.roughness = spec.get('rough', 0.6)
        m.metallic = spec.get('metal', 0.0)
    _MATS[name] = m
    return m


# ============================================================================
# 1. 几何构建器（全部在 Three 坐标：x 右, y 上, z 前）
# ============================================================================
class MB:
    """Mini mesh builder：以 Three 坐标累积顶点 + 多边形 + 材质/平滑标记。"""

    def __init__(self, name):
        self.name = name
        self.verts = []
        self.faces = []  # (index tuple, material name, smooth flag)

    def add(self, verts, faces, mat, smooth=False):
        off = len(self.verts)
        for v in verts:
            self.verts.append((float(v[0]), float(v[1]), float(v[2])))
        for f in faces:
            self.faces.append((tuple(int(i) + off for i in f), mat, bool(smooth)))

    def quad(self, a, b, c, d, mat, smooth=False):
        self.add([a, b, c, d], [(0, 1, 2, 3)], mat, smooth)


def Xf(loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    return Matrix.LocRotScale(Vector(loc), Euler(rot, 'XYZ'), Vector(scale))


def _xf(verts, xf=None):
    if xf is None:
        return [Vector(v) for v in verts]
    return [xf @ Vector(v) for v in verts]


_BOX_CACHE = {}


def _box_template(size, bevel=0.0, seg=1):
    key = (round(size[0], 5), round(size[1], 5), round(size[2], 5), round(bevel, 5), int(seg))
    if key in _BOX_CACHE:
        return _BOX_CACHE[key]
    if bevel and bevel > 0:
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        for v in bm.verts:
            v.co.x *= size[0]
            v.co.y *= size[1]
            v.co.z *= size[2]
        off = min(bevel, min(size) * 0.45)
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=off, offset_type='OFFSET',
                        segments=int(seg), profile=0.5, affect='EDGES', clamp_overlap=True)
        bm.verts.index_update()
        bm.verts.ensure_lookup_table()
        verts = [tuple(v.co) for v in bm.verts]
        faces = [tuple(v.index for v in f.verts) for f in bm.faces]
        bm.free()
    else:
        sx, sy, sz = size[0] * 0.5, size[1] * 0.5, size[2] * 0.5
        verts = [(-sx, -sy, -sz), (sx, -sy, -sz), (sx, sy, -sz), (-sx, sy, -sz),
                 (-sx, -sy, sz), (sx, -sy, sz), (sx, sy, sz), (-sx, sy, sz)]
        faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    _BOX_CACHE[key] = (verts, faces)
    return verts, faces


def add_box(mb, center, size, mat, rot=(0, 0, 0), bevel=0.0, seg=1, xf=None, smooth=False):
    tv, tf = _box_template(tuple(size), bevel, seg)
    M = Xf(center, rot)
    if xf is not None:
        M = xf @ M
    verts = [M @ Vector(v) for v in tv]
    mb.add(verts, tf, mat, smooth)


def add_bar(mb, p0, p1, wy, wz, mat, bevel=0.0, extend=0.0, xf=None):
    """两点之间的方梁（局部 X 沿 p0→p1）。"""
    p0 = Vector(p0)
    p1 = Vector(p1)
    d = p1 - p0
    L = d.length + extend
    mid = (p0 + p1) * 0.5
    q = d.to_track_quat('X', 'Z')
    tv, tf = _box_template((L, wy, wz), bevel, 1)
    verts = [q @ Vector(v) + mid for v in tv]
    if xf is not None:
        verts = [xf @ v for v in verts]
    mb.add(verts, tf, mat, False)


def _basis(d):
    d = Vector(d).normalized()
    ref = Vector((0, 1, 0)) if abs(d.y) < 0.92 else Vector((1, 0, 0))
    u = d.cross(ref).normalized()
    v = d.cross(u).normalized()
    return d, u, v


def add_cyl(mb, p0, p1, r0, r1, mat, seg=12, caps=True, smooth=True, cap_smooth=False, xf=None):
    """p0→p1 的圆台/圆柱。侧面平滑、端面默认平。"""
    p0 = Vector(p0)
    p1 = Vector(p1)
    d, u, v = _basis(p1 - p0)
    L = (p1 - p0).length
    verts = []
    for k in range(seg):
        a = TAU * k / seg
        ring = math.cos(a) * u + math.sin(a) * v
        verts.append(p0 + r0 * ring)
        verts.append(p1 + r1 * ring)
    quads = []
    for k in range(seg):
        k2 = (k + 1) % seg
        quads.append((2 * k, 2 * k2, 2 * k2 + 1, 2 * k + 1))
    cap_faces = []
    if caps:
        cb = len(verts)
        verts.append(p0)
        ct = len(verts)
        verts.append(p1)
        for k in range(seg):
            k2 = (k + 1) % seg
            cap_faces.append((cb, 2 * k2, 2 * k))
            cap_faces.append((ct, 2 * k, 2 * k2))
    verts = _xf(verts, xf)
    mb.add(verts, quads, mat, smooth)
    if cap_faces:
        mb.add(verts, cap_faces, mat, cap_smooth)


def add_tube(mb, p0, p1, r, mat, seg=8, caps=True, smooth=True, xf=None):
    add_cyl(mb, p0, p1, r, r, mat, seg=seg, caps=caps, smooth=smooth, xf=xf)


def add_lathe(mb, profile, mat, seg=16, center=(0, 0, 0), axis=(0, 1, 0), rot_y=0.0,
              smooth=True, cap_start=False, cap_end=False, xf=None):
    """绕 axis 旋转 profile=[(r, t), ...]（t 沿轴递增）。局部环=(r cos a, t, -r sin a)。
    可选 rot_y 绕自身轴预旋转（用于让八角基座正对 +Z），xf 为额外世界变换。"""
    d, u, v = _basis(axis)
    w = -v
    c = Vector(center)
    M = Matrix(((u.x, d.x, w.x, c.x),
                (u.y, d.y, w.y, c.y),
                (u.z, d.z, w.z, c.z),
                (0.0, 0.0, 0.0, 1.0)))
    if rot_y:
        M = M @ Matrix.Rotation(rot_y, 4, 'Y')
    if xf is not None:
        M = xf @ M
    angles = [TAU * k / seg for k in range(seg)]
    verts = []
    rings = []
    for (r, t) in profile:
        if r <= 1e-7:
            rings.append(len(verts))
            verts.append((0.0, t, 0.0))
        else:
            ids = []
            for a in angles:
                ids.append(len(verts))
                verts.append((r * math.cos(a), t, -r * math.sin(a)))
            rings.append(ids)
    sides = []
    for i in range(len(profile) - 1):
        A, B = rings[i], rings[i + 1]
        if isinstance(A, int) and isinstance(B, int):
            continue
        for k in range(seg):
            k2 = (k + 1) % seg
            if isinstance(A, int):
                sides.append((A, B[k2], B[k]))
            elif isinstance(B, int):
                sides.append((B, A[k], A[k2]))
            else:
                sides.append((A[k], A[k2], B[k2], B[k]))
    caps = []
    if cap_start and not isinstance(rings[0], int):
        ci = len(verts)
        verts.append((0.0, profile[0][1], 0.0))
        for k in range(seg):
            caps.append((ci, rings[0][(k + 1) % seg], rings[0][k]))
    if cap_end and not isinstance(rings[-1], int):
        ci = len(verts)
        verts.append((0.0, profile[-1][1], 0.0))
        for k in range(seg):
            caps.append((ci, rings[-1][k], rings[-1][(k + 1) % seg]))
    verts = [M @ Vector(p) for p in verts]
    mb.add(verts, sides, mat, smooth)
    if caps:
        mb.add(verts, caps, mat, False)


def add_sphere(mb, center, r, mat, seg=10, rings=6, scale=(1, 1, 1), rot=(0, 0, 0), xf=None):
    profile = []
    for i in range(rings + 1):
        th = -math.pi / 2 + math.pi * i / rings
        rr = r * math.cos(th)
        if i in (0, rings):
            rr = 0.0
        profile.append((max(0.0, rr), r * math.sin(th)))
    M = Xf(center, rot, scale)
    if xf is not None:
        M = xf @ M
    add_lathe(mb, profile, mat, seg=seg, xf=M, smooth=True)


def add_torus(mb, center, R, r, mat, seg_major=18, seg_minor=6, axis=(0, 1, 0), xf=None):
    d, u, v = _basis(axis)
    c = Vector(center)
    verts = []
    idx = {}
    for ka in range(seg_major):
        A = TAU * ka / seg_major
        radial = math.cos(A) * u + math.sin(A) * v
        for kb in range(seg_minor):
            B = TAU * kb / seg_minor
            p = c + (R + r * math.cos(B)) * radial + r * math.sin(B) * d
            idx[(ka, kb)] = len(verts)
            verts.append(p)
    faces = []
    for ka in range(seg_major):
        k2a = (ka + 1) % seg_major
        for kb in range(seg_minor):
            k2b = (kb + 1) % seg_minor
            faces.append((idx[(ka, kb)], idx[(k2a, kb)], idx[(k2a, k2b)], idx[(ka, k2b)]))
    if xf is not None:
        verts = [xf @ p for p in verts]
    mb.add(verts, faces, mat, True)


def add_prism(mb, poly, z0, z1, mat, xf=None, smooth_sides=False, cap_smooth=False):
    """XY 平面多边形沿 Z 挤出 [z0, z1]；自动 CCW 修正，凹多边形用 tessellate_polygon 封盖。"""
    pts = [Vector((p[0], p[1])) for p in poly]
    n = len(pts)
    area = sum(pts[i].x * pts[(i + 1) % n].y - pts[(i + 1) % n].x * pts[i].y for i in range(n))
    if area < 0:
        pts.reverse()
    verts = [Vector((p.x, p.y, z0)) for p in pts] + [Vector((p.x, p.y, z1)) for p in pts]
    tris = tessellate_polygon([[Vector((p.x, p.y, 0.0)) for p in pts]])
    front, back = [], []
    for (a, b, c) in tris:
        ax, ay = pts[a].x, pts[a].y
        cross = (pts[b].x - ax) * (pts[c].y - ay) - (pts[b].y - ay) * (pts[c].x - ax)
        if cross < 0:
            b, c = c, b
        front.append((a + n, b + n, c + n))
        back.append((a, c, b))
    sides = []
    for i in range(n):
        i2 = (i + 1) % n
        sides.append((i, i2, i2 + n, i + n))
    verts = _xf(verts, xf)
    mb.add(verts, sides, mat, smooth_sides)
    mb.add(verts, front, mat, cap_smooth)
    mb.add(verts, back, mat, cap_smooth)


def add_prism_x(mb, poly_zy, x0, x1, mat, xf=None, smooth_sides=False):
    """(z, y) 截面多边形沿 X 挤出 [x0, x1]（屋面/山墙/檐口用）。"""
    M = Matrix.Rotation(-math.pi / 2, 4, 'Y')
    if xf is not None:
        M = xf @ M
    add_prism(mb, poly_zy, -x1, -x0, mat, xf=M, smooth_sides=smooth_sides)


def add_prism_y(mb, poly_xz, y0, y1, mat, xf=None, smooth_sides=False):
    """(x, z) 截面多边形沿 Y 挤出 [y0, y1]（分水尖/三角墙等）。"""
    M = Matrix.Rotation(math.pi / 2, 4, 'X')
    if xf is not None:
        M = xf @ M
    add_prism(mb, poly_xz, -y1, -y0, mat, xf=M, smooth_sides=smooth_sides)


def add_arch_wedge(mb, cx, cy, r_in, r_out, a0, a1, z0, z1, mat, xf=None, clamp_x=None):
    """半圆拱圈单块楔形石（XY 平面内圆环扇段，沿 Z 挤出 [z0, z1]）。clamp_x 用于端跨拱脚贴齐桥台。"""
    def P(r, a, z):
        x = cx + r * math.cos(a)
        if clamp_x is not None:
            x = min(max(x, clamp_x[0]), clamp_x[1])
        return Vector((x, cy + r * math.sin(a), z))

    i0f, i1f = P(r_in, a0, z1), P(r_in, a1, z1)
    o0f, o1f = P(r_out, a0, z1), P(r_out, a1, z1)
    i0b, i1b = P(r_in, a0, z0), P(r_in, a1, z0)
    o0b, o1b = P(r_out, a0, z0), P(r_out, a1, z0)
    verts = _xf([i0f, i1f, o0f, o1f, i0b, i1b, o0b, o1b], xf)
    # 0 i0f, 1 i1f, 2 o0f, 3 o1f, 4 i0b, 5 i1b, 6 o0b, 7 o1b
    faces = [
        (0, 2, 3, 1),  # front (+Z, 外法线朝 +Z)
        (4, 5, 7, 6),  # back (-Z, 外法线朝 -Z)
        (0, 1, 5, 4),  # intrados (修复：法线朝拱洞内侧，消除背面剔除锯齿破面)
        (2, 6, 7, 3),  # extrados (修复：法线朝拱背外侧)
        (0, 4, 6, 2),  # a0 端面 (法线朝外)
        (1, 3, 7, 5),  # a1 端面 (法线朝外)
    ]
    mb.add(verts, faces, mat, False)


def add_arc_shell(mb, center, R, r_thick, a0, a1, width, mat, seg=10, xf=None):
    """沿 Y 轴竖立的圆弧壳（轮罩/扶手弧）：圆心 center(Three)，R 中径，弧 a0→a1（从 +X 向 +Y 逆时针），
    沿轮轴方向（Z）两侧各宽 width/2。用于火车轮罩。"""
    cx, cy, cz = center
    verts = []
    for i in range(seg + 1):
        a = a0 + (a1 - a0) * i / seg
        for (rr, zz) in ((R + r_thick * 0.5, cz - width * 0.5), (R + r_thick * 0.5, cz + width * 0.5),
                         (R - r_thick * 0.5, cz + width * 0.5), (R - r_thick * 0.5, cz - width * 0.5)):
            verts.append(Vector((cx + rr * math.cos(a), cy + rr * math.sin(a), zz)))
    faces = []
    for i in range(seg):
        b = i * 4
        n = (i + 1) * 4
        # 外弧面、内弧面、前端面、后端面
        faces.append((b + 0, n + 0, n + 1, b + 1))
        faces.append((b + 3, n + 3, n + 2, b + 2))
        faces.append((b + 0, b + 3, n + 3, n + 0))
        faces.append((b + 1, n + 1, n + 2, b + 2))
    faces.append((0, 1, 2, 3))
    e = seg * 4
    faces.append((e + 3, e + 2, e + 1, e + 0))
    verts = _xf(verts, xf)
    mb.add(verts, faces, mat, True)


# ============================================================================
# 2. Blender 对象/导出/自检 基础设施
# ============================================================================
def build_object(name, mb, uv_scale=0.5, extras=None, collection=None):
    """MB(Three 坐标) → Blender 网格对象（(x,-z,y)），槽级材质、平滑标记、三平面平铺 UV。"""
    mesh = bpy.data.meshes.new(name + '_mesh')
    bverts = [(x, -z, y) for (x, y, z) in mb.verts]
    faces = [f[0] for f in mb.faces]
    mesh.from_pydata(bverts, [], faces)
    mesh.update(calc_edges=True)
    assert len(mesh.polygons) == len(mb.faces), 'polygon count mismatch for ' + name
    # material slots（按首次出现顺序）
    slots = []
    for (_, mat, _) in mb.faces:
        if mat not in slots:
            slots.append(mat)
    for mname in slots:
        mesh.materials.append(get_mat(mname))
    slot_index = {m: i for i, m in enumerate(slots)}
    for i, (idx, mat, smooth) in enumerate(mb.faces):
        p = mesh.polygons[i]
        p.material_index = slot_index[mat]
        p.use_smooth = smooth
    # 三平面平铺 UV（按面法线主轴投影，Three 坐标 × uv_scale）
    uv = mesh.uv_layers.new(name='UVMap')
    for poly in mesh.polygons:
        n = poly.normal  # Blender 坐标
        nx, ny, nz = n.x, n.z, -n.y  # → Three 坐标
        ax, ay, az = abs(nx), abs(ny), abs(nz)
        if ax >= ay and ax >= az:
            ua, va = 1, 2
        elif ay >= az:
            ua, va = 0, 2
        else:
            ua, va = 0, 1
        for li in poly.loop_indices:
            tx, ty, tz = mb.verts[mesh.loops[li].vertex_index]
            if ua == 0:
                u = tx
            elif ua == 1:
                u = ty
            else:
                u = tz
            if va == 0:
                v = tx
            elif va == 1:
                v = ty
            else:
                v = tz
            uv.data[li].uv = (u * uv_scale + 0.5, v * uv_scale + 0.5)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    (collection or bpy.context.scene.collection).objects.link(obj)
    if extras:
        for k, v in extras.items():
            obj[k] = v
    return obj


def make_empty(name, pos_three, parent=None, size=0.35):
    e = bpy.data.objects.new(name, None)
    e.empty_display_type = 'PLAIN_AXES'
    e.empty_display_size = size
    bpy.context.scene.collection.objects.link(e)
    e.location = (pos_three[0], -pos_three[2], pos_three[1])  # Three → Blender
    if parent is not None:
        e.parent = parent
        e.matrix_parent_inverse = parent.matrix_world.inverted()
    return e


def export_glb(root_objects, filename):
    path = os.path.join(MODELS_DIR, filename)
    bpy.ops.object.select_all(action='DESELECT')
    for o in root_objects:
        o.select_set(True)
        for ch in o.children_recursive:
            ch.select_set(True)
    bpy.context.view_layer.objects.active = root_objects[0]
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials='EXPORT',
        export_extras=True,
        export_animations=False,
        export_cameras=False,
        export_lights=False,
        export_skins=False,
        export_morph=False,
        export_tangents=False,
    )
    return path


def inspect_glb(path):
    """独立解析 glb（不依赖 Blender）：大小 / 节点 / 三角形 / Three bbox / 材质 / 挂点 / 扩展。"""
    with open(path, 'rb') as f:
        data = f.read()
    magic, ver, length = struct.unpack_from('<4sII', data, 0)
    assert magic == b'glTF' and ver == 2, 'not a glb2: ' + path
    off = 12
    gltf = None
    while off < length:
        clen, ctype = struct.unpack_from('<I4s', data, off)
        off += 8
        chunk = data[off:off + clen]
        off += clen
        if ctype == b'JSON':
            gltf = json.loads(chunk.decode('utf-8'))
    acc = gltf.get('accessors', [])
    meshes = gltf.get('meshes', [])
    nodes = gltf.get('nodes', [])
    materials = [m.get('name', '?') for m in gltf.get('materials', [])]
    tris = 0
    prim_count = 0
    mn = [1e9, 1e9, 1e9]
    mx = [-1e9, -1e9, -1e9]
    for m in meshes:
        for p in m.get('primitives', []):
            prim_count += 1
            mode = p.get('mode', 4)
            if 'indices' in p:
                cnt = acc[p['indices']]['count']
            else:
                cnt = acc[p['attributes']['POSITION']]['count']
            if mode == 4:
                tris += cnt // 3
            pa = acc[p['attributes']['POSITION']]
            for i in range(3):
                mn[i] = min(mn[i], pa['min'][i])
                mx[i] = max(mx[i], pa['max'][i])
    node_names = [n.get('name', '?') for n in nodes]
    mounts = {}
    for n in nodes:
        nm = n.get('name', '')
        if nm.startswith('Mount_'):
            mounts[nm] = [round(v, 3) for v in n.get('translation', [0, 0, 0])]
    exts = gltf.get('extensionsUsed', [])
    alpha_modes = {m.get('name'): m.get('alphaMode', 'OPAQUE') for m in gltf.get('materials', []) if m.get('alphaMode')}
    emissive = [m.get('name') for m in gltf.get('materials', []) if any(v > 0 for v in m.get('emissiveFactor', [0, 0, 0]))]
    uv_missing = []
    for m in meshes:
        for p in m.get('primitives', []):
            if 'TEXCOORD_0' not in p.get('attributes', {}):
                uv_missing.append(m.get('name', '?'))
    res = dict(
        path=path, size=len(data), nodes=node_names, meshes=[m.get('name') for m in meshes],
        triangles=tris, primitives=prim_count,
        bbox_min=[round(v, 3) for v in mn], bbox_max=[round(v, 3) for v in mx],
        materials=materials, mounts=mounts, extensions=exts,
        alpha_modes=alpha_modes, emissive=emissive, images=len(gltf.get('images', [])),
        uv_missing=sorted(set(uv_missing)),
    )
    return res


def print_report(r):
    bmin, bmax = r['bbox_min'], r['bbox_max']
    print('  [glb] %s' % os.path.basename(r['path']))
    print('        size=%.2f MB (%d bytes) tris=%d prims=%d' % (r['size'] / 1048576.0, r['size'], r['triangles'], r['primitives']))
    print('        nodes=%s' % r['nodes'])
    print('        bbox Three: X[%.2f, %.2f] Y[%.2f, %.2f] Z[%.2f, %.2f]' % (bmin[0], bmax[0], bmin[1], bmax[1], bmin[2], bmax[2]))
    print('        materials(%d)=%s' % (len(r['materials']), r['materials']))
    print('        mounts=%s  images=%d  ext=%s' % (r['mounts'], r['images'], r['extensions']))
    if r['alpha_modes']:
        print('        alpha=%s' % r['alpha_modes'])
    if r['emissive']:
        print('        emissive=%s' % r['emissive'])
    if r['uv_missing']:
        print('        !! UV missing in: %s' % r['uv_missing'])


# ============================================================================
# 3. SM_Viaduct — 跨海八拱石桥
# ============================================================================
def build_viaduct():
    mb = MB('SM_Viaduct')
    S, SD, SM, SL = 'M_Stone', 'M_StoneDark', 'M_StoneMoss', 'M_StoneLight'
    RAIL, SLEEP, MD, IRON, LAMP = 'M_MetalRail', 'M_WoodSleeper', 'M_MetalDark', 'M_MetalDark', 'M_LampWarm'

    HX = 28.0
    SPANS = [-25.2, -18.0, -10.8, -3.6, 3.6, 10.8, 18.0, 25.2]
    PIERS = [0.0, -7.2, 7.2, -14.4, 14.4, -21.6, 21.6]
    SPRING = 6.9          # 起拱高度
    R_IN, R_OUT = 2.8, 3.28
    WALL_Z = 1.8          # 桥体墙半宽
    DECK_BOT = 11.9
    DECK_TOP = 12.08
    RAIL_TOP = 12.42
    RAIL_Z = 0.76
    HALF = 2.8

    # ---------------- 3.1 桥墩（低部苔藓 + 上部石砌 + 加厚基础 + 分水尖 + 柱头线脚）
    def pier(px):
        # 低部（水线以下/近水，苔藓色）y -2.55..0.9
        def loft(y0, y1, hx0, hz0, hx1, hz1, mat):
            def ring(y, hx, hz):
                return [Vector((px - hx, y, -hz)), Vector((px + hx, y, -hz)),
                        Vector((px + hx, y, hz)), Vector((px - hx, y, hz))]
            a = ring(y0, hx0, hz0)
            b = ring(y1, hx1, hz1)
            verts = a + b
            faces = [(0, 1, 2, 3), (4, 7, 6, 5), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
            mb.add(verts, faces, mat, False)
        loft(-2.55, 0.9, 1.09, 2.00, 0.99, 1.87, SM)
        loft(0.9, 6.9, 0.99, 1.87, 0.80, 1.80, S)
        # 加厚基础（带倒角） + 台阶压顶
        add_box(mb, (px, -1.95, 0.0), (2.62, 1.32, 4.52), SM, bevel=0.09)
        add_box(mb, (px, -1.24, 0.0), (2.34, 0.16, 4.18), S)
        # 分水尖（前后两侧，三角棱柱）
        tri = [(px - 1.02, 1.72), (px + 1.02, 1.72), (px, 2.50)]
        add_prism_y(mb, tri, -2.42, 1.45, S)
        tri_b = [(px - 1.02, -1.72), (px + 1.02, -1.72), (px, -2.50)]
        add_prism_y(mb, tri_b, -2.42, 1.45, S)
        # 分水尖顶部压石
        for sz in (1.0, -1.0):
            add_box(mb, (px, 1.56, sz * 2.10), (1.45, 0.16, 0.85), S)
        # 柱头线脚
        add_box(mb, (px, 6.40, 0.0), (1.88, 0.16, 3.86), SL)
        add_box(mb, (px, 6.73, 0.0), (2.18, 0.34, 4.06), S, bevel=0.06)
        add_box(mb, (px, 6.89, 0.0), (2.32, 0.10, 4.20), SL)
        # 苔藓块（分水尖上缘，固定随机）
        rng = random.Random(SEED + int(px * 10))
        for sz in (1.0, -1.0):
            for k in range(2):
                mx = px + rng.uniform(-0.35, 0.35)
                add_box(mb, (mx, rng.uniform(0.45, 1.15), sz * rng.uniform(1.96, 2.08)),
                        (rng.uniform(0.45, 0.8), rng.uniform(0.2, 0.34), 0.10), SM)

    for px in PIERS:
        pier(px)

    # ---------------- 3.2 石砌拱圈（每跨 14 块楔形拱石，交替微凸，拱顶加长拱心石）+ 桥肩墙
    N_VOUS = 14
    for sx in SPANS:
        gap = 0.0
        clamp = None
        if sx > 0:
            clamp = (-99.0, 28.0)
        elif sx < 0:
            clamp = (-28.0, 99.0)
        for i in range(N_VOUS):
            a0 = math.pi * i / N_VOUS + gap
            a1 = math.pi * (i + 1) / N_VOUS - gap
            alt = 0.045 if (i % 2 == 0) else 0.0
            key = (i == N_VOUS // 2)
            ro = R_OUT + alt + (0.16 if key else 0.0)
            z0, z1 = -WALL_Z - 0.15, WALL_Z + 0.15
            if key:
                z0 -= 0.06
                z1 += 0.06
            add_arch_wedge(mb, sx, SPRING, R_IN, ro, a0, a1, z0, z1, S if not key else SL, clamp_x=clamp)
        # 起拱石（拱脚座，两侧；端跨外侧由桥台承托）
        for sgn in (-1, 1):
            if abs(sx) > 24.0 and sgn == (1 if sx > 0 else -1):
                continue
            for sz in (1.0, -1.0):
                add_box(mb, (sx + sgn * (HALF + 0.02), SPRING - 0.16, sz * 2.02), (0.56, 0.32, 0.46), SD)
        # 桥肩墙：底部沿拱背弧线，顶部平齐桥面板底
        n = 18
        poly = []
        for k in range(n + 1):
            x = -HALF + 2.0 * HALF * k / n
            y = SPRING + math.sqrt(max(0.0, R_OUT * R_OUT - x * x))
            poly.append((sx + x, y))
        poly.append((sx + HALF, DECK_BOT))
        poly.append((sx - HALF, DECK_BOT))
        add_prism(mb, poly, -WALL_Z, WALL_Z, S)
        # 桥肩正面拱顶压条（浅色石线脚，强化拱冠轮廓）
        for sz in (1.0, -1.0):
            add_box(mb, (sx, 11.42, sz * (WALL_Z + 0.025)), (1.72, 0.14, 0.06), SL)
        # 排水口（石管）
        for sz in (1.0, -1.0):
            add_cyl(mb, (sx, 11.48, sz * 1.80), (sx, 11.36, sz * 2.16), 0.085, 0.07, SD, seg=6, caps=True)

    # ---------------- 3.3 桥面 / 檐口线脚 / 腰线
    add_box(mb, (0, DECK_BOT + 0.07, 0.0), (56.0, 0.16, 4.5), S)
    add_box(mb, (0, DECK_BOT - 0.05, 0.0), (56.0, 0.14, 4.12), SL)
    add_box(mb, (0, 11.62, 0.0), (56.0, 0.16, 3.72), SL, bevel=0.02)
    # 桥面石板分缝（浅色压条，等距）
    for k in range(9):
        x = -24.0 + k * 6.0
        add_box(mb, (x, DECK_TOP - 0.008, 0.0), (0.10, 0.02, 4.46), SD)

    # ---------------- 3.4 石砌护栏（底座 + 栏杆柱 + 扶手 + 每隔 7.2m 立柱 + 灯柱）
    PZ = 2.05
    POST_X = [-27.72, -21.6, -14.4, -7.2, 0.0, 7.2, 14.4, 21.6, 27.72]
    LAMP_X = {-21.6, -7.2, 7.2, 21.6}
    for sz in (1.0, -1.0):
        z = sz * PZ
        add_box(mb, (0, 12.22, z), (56.0, 0.28, 0.38), SD)
        # 栏杆柱（1.15m 间距，单块方柱 + 收腰感由上下线脚替代）
        nb = 42
        for k in range(nb):
            x = -26.65 + k * 1.30
            add_box(mb, (x, 12.61, z), (0.14, 0.50, 0.14), SL)
            add_box(mb, (x, 12.40, z), (0.19, 0.08, 0.19), S)
        add_box(mb, (0, 12.99, z), (56.0, 0.26, 0.26), S, bevel=0.04)
        add_box(mb, (0, 12.85, z), (56.0, 0.07, 0.32), SL)
        for px in POST_X:
            add_box(mb, (px, 12.56, z), (0.36, 0.96, 0.36), SD)
            add_box(mb, (px, 13.10, z), (0.46, 0.10, 0.46), SL)
            if abs(px) in (7.2, 21.6) and px in LAMP_X and px != 0:
                continue
            # 柱帽小方锥
            add_cyl(mb, (px, 13.15, z), (px, 13.38, z), 0.27, 0.03, SD, seg=4, caps=True, smooth=False)
        # 灯柱（8 座：x=±7.2, ±21.6 两侧）
        for lx in sorted(LAMP_X):
            add_box(mb, (lx, 13.17, z), (0.28, 0.06, 0.28), IRON)
            add_cyl(mb, (lx, 13.20, z), (lx, 14.04, z), 0.06, 0.045, MD, seg=6)
            # 灯笼：六角底座 → 发光玻璃 → 顶环 → 锥顶 → 宝珠
            add_lathe(mb, [(0.06, 13.30), (0.15, 14.04), (0.20, 14.10), (0.20, 14.16)], IRON,
                      seg=6, center=(lx, 0, z), smooth=False, cap_end=True)
            add_lathe(mb, [(0.17, 14.16), (0.215, 14.24), (0.20, 14.44), (0.15, 14.52)], LAMP,
                      seg=6, center=(lx, 0, z), smooth=False, cap_start=True, cap_end=True)
            add_cyl(mb, (lx, 14.52, z), (lx, 14.58, z), 0.22, 0.22, IRON, seg=6, smooth=False, caps=False)
            add_cyl(mb, (lx, 14.58, z), (lx, 14.80, z), 0.25, 0.04, MD, seg=6)
            add_sphere(mb, (lx, 14.85, z), 0.055, IRON, seg=5, rings=3)

    # ---------------- 3.5 两端石桥台（含加厚基础、苔藓与压顶）
    for sx in (1.0, -1.0):
        ax = sx * 27.78
        add_box(mb, (sx * 27.76, 4.725, 0.0), (0.46, 14.55, 4.62), S, bevel=0.06)
        add_box(mb, (sx * 27.50, -1.92, 0.0), (0.98, 1.36, 5.12), SD, bevel=0.09)
        add_box(mb, (sx * 27.68, 0.25, 0.0), (0.62, 1.6, 4.74), SM)
        add_box(mb, (sx * 27.68, 10.95, 0.0), (0.62, 0.42, 4.50), SL)
        add_box(mb, (sx * 27.68, 8.2, 0.0), (0.62, 0.24, 4.40), SL)
        # 桥台侧翼挡墙
        for sz in (1.0, -1.0):
            add_box(mb, (sx * 27.72, 11.05, sz * 2.34), (0.56, 1.9, 0.42), SD)
            add_box(mb, (sx * 27.70, 6.9, sz * 2.30), (0.52, 0.34, 0.40), SL)

    # ---------------- 3.6 轨道：枕木 + 双钢轨（轨顶 y=12.42）+ 接头夹板
    n_sl = 70
    for k in range(n_sl):
        x = -27.65 + k * (55.3 / (n_sl - 1))
        add_box(mb, (x, 12.14, 0.0), (0.26, 0.12, 2.72), SLEEP)
        # 垫板/道钉座（每 6 根枕木一组）
        if k % 6 == 0:
            for zz in (-RAIL_Z, RAIL_Z):
                add_box(mb, (x, 12.205, zz), (0.18, 0.03, 0.24), MD)
    for zz in (-RAIL_Z, RAIL_Z):
        add_box(mb, (0, 12.23, zz), (55.8, 0.06, 0.17), RAIL)      # 轨底翼缘
        add_box(mb, (0, 12.30, zz), (55.8, 0.09, 0.055), RAIL)     # 轨腰
        add_box(mb, (0, 12.385, zz), (55.8, 0.08, 0.10), RAIL)     # 轨头
    for jx in (-21.0, -14.0, -7.0, 0.0, 7.0, 14.0, 21.0):
        for zz in (-RAIL_Z, RAIL_Z):
            add_box(mb, (jx, 12.30, zz), (0.34, 0.16, 0.08), MD)
            add_box(mb, (jx, 12.30, zz), (0.34, 0.07, 0.16), MD)

    root = build_object('SM_Viaduct', mb, uv_scale=0.5,
                        extras={'asset': 'SM_Viaduct', 'source': 'Blender 4.5.3 build_landmarks.py',
                                'uv_tiling': 'pbr_stone', 'units': 'meters',
                                'rail_top_y': RAIL_TOP, 'rail_center_z': RAIL_Z})
    return [root]


# ============================================================================
# 4. SM_SteamTrain — 复古蒸汽火车（机车 + 煤水车 + 2 节客车厢）
#    原点=整列车中心，轮轨接触面 y=0，车头朝 +X；全长 15.72m（x -7.86..7.86）
# ============================================================================
def build_train():
    mb = MB('SM_SteamTrain')
    G, BK, BR, WR, CR, TE, RD = ('M_TrainGreen', 'M_TrainBlack', 'M_Brass', 'M_WheelRed',
                                 'M_TrainCream', 'M_TrainTeal', 'M_TrainRed')
    MD, WN, CO, CU = 'M_MetalDark', 'M_WindowWarm', 'M_Coal', 'M_Curtain'
    ZW = 0.76  # 车轮中心 z（与石桥钢轨 z=±0.76 对齐）

    # ---------------- helpers ----------------
    def wheel(cx, cy, cz, r, kind='coach'):
        side = 1.0 if cz >= 0 else -1.0
        if kind == 'driver':
            add_cyl(mb, (cx, cy, cz - 0.07), (cx, cy, cz + 0.07), r, r, MD, seg=16)
            disc_r = r - 0.09
            zf = cz + side * 0.070
            add_cyl(mb, (cx, cy, cz + side * 0.04), (cx, cy, zf), disc_r, disc_r, WR, seg=12)
            for k in range(8):
                ang = TAU * k / 8
                rr = (0.16 + disc_r) * 0.5
                add_box(mb, (cx + rr * math.cos(ang), cy + rr * math.sin(ang), zf + side * 0.008),
                        (disc_r - 0.15, 0.085, 0.035), WR, rot=(0, 0, ang))
            # 平衡重（与曲拐相反方向）
            add_box(mb, (cx, cy + disc_r * 0.40, zf + side * 0.012), (disc_r * 0.92, disc_r * 0.40, 0.04), WR)
            add_cyl(mb, (cx, cy, cz + side * 0.05), (cx, cy, cz + side * 0.17), 0.13, 0.11, BR, seg=8)
            # 曲拐销（向下 0.30，连杆在此连接）
            add_cyl(mb, (cx, cy - 0.30, cz + side * 0.08), (cx, cy - 0.30, cz + side * 0.20),
                    0.065, 0.06, BR, seg=6)
        elif kind == 'tender':
            add_cyl(mb, (cx, cy, cz - 0.065), (cx, cy, cz + 0.065), r, r, MD, seg=10)
            disc_r = r - 0.08
            zf = cz + side * 0.065
            add_cyl(mb, (cx, cy, cz + side * 0.035), (cx, cy, zf), disc_r, disc_r, WR, seg=8)
            for k in range(6):
                ang = TAU * k / 6
                rr = (0.13 + disc_r) * 0.5
                add_box(mb, (cx + rr * math.cos(ang), cy + rr * math.sin(ang), zf + side * 0.008),
                        (disc_r - 0.12, 0.07, 0.032), WR, rot=(0, 0, ang))
            add_cyl(mb, (cx, cy, cz + side * 0.05), (cx, cy, cz + side * 0.14), 0.10, 0.085, BR, seg=6)
        elif kind == 'small':
            add_cyl(mb, (cx, cy, cz - 0.06), (cx, cy, cz + 0.06), r, r, MD, seg=10)
            disc_r = r - 0.075
            zf = cz + side * 0.06
            add_cyl(mb, (cx, cy, cz + side * 0.03), (cx, cy, zf), disc_r, disc_r, WR, seg=8)
            for k in range(4):
                ang = TAU * k / 4 + 0.4
                rr = (0.07 + disc_r) * 0.5
                add_box(mb, (cx + rr * math.cos(ang), cy + rr * math.sin(ang), zf + side * 0.008),
                        (disc_r - 0.07, 0.055, 0.03), WR, rot=(0, 0, ang))
            add_cyl(mb, (cx, cy, cz + side * 0.04), (cx, cy, cz + side * 0.12), 0.07, 0.06, BR, seg=6)
        else:  # coach
            add_cyl(mb, (cx, cy, cz - 0.06), (cx, cy, cz + 0.06), r, r, MD, seg=8)
            disc_r = r - 0.065
            zf = cz + side * 0.06
            add_cyl(mb, (cx, cy, cz + side * 0.03), (cx, cy, zf), disc_r, disc_r, BR, seg=8)

    def win_z(cx, cy, zface, side, w, h, frame, pane=WN, sill=False, mullion=True, surround=False):
        if surround:
            add_box(mb, (cx, cy, zface + side * 0.012), (w + 0.22, h + 0.22, 0.035), MD)
        add_box(mb, (cx, cy, zface + side * 0.025), (w, h, 0.04), pane)
        add_box(mb, (cx, cy + h / 2 + 0.045, zface + side * 0.038), (w + 0.17, 0.09, 0.075), frame)
        add_box(mb, (cx, cy - h / 2 - 0.045, zface + side * 0.038), (w + 0.17, 0.09, 0.075), frame)
        add_box(mb, (cx - w / 2 - 0.045, cy, zface + side * 0.038), (0.09, h + 0.02, 0.075), frame)
        add_box(mb, (cx + w / 2 + 0.045, cy, zface + side * 0.038), (0.09, h + 0.02, 0.075), frame)
        if mullion:
            add_box(mb, (cx, cy, zface + side * 0.050), (0.045, h, 0.05), frame)
            add_box(mb, (cx, cy + h * 0.12, zface + side * 0.050), (w, 0.045, 0.05), frame)
        if sill:
            add_box(mb, (cx, cy - h / 2 - 0.115, zface + side * 0.065), (w + 0.22, 0.06, 0.12), frame)

    def win_x(xface, direction, cy, cz, w, h, frame, pane=WN, mullion=True):
        add_box(mb, (xface + direction * 0.025, cy, cz), (0.04, h, w), pane)
        add_box(mb, (xface + direction * 0.038, cy + h / 2 + 0.045, cz), (0.075, 0.09, w + 0.17), frame)
        add_box(mb, (xface + direction * 0.038, cy - h / 2 - 0.045, cz), (0.075, 0.09, w + 0.17), frame)
        add_box(mb, (xface + direction * 0.038, cy, cz - w / 2 - 0.045), (0.075, h + 0.02, 0.09), frame)
        add_box(mb, (xface + direction * 0.038, cy, cz + w / 2 + 0.045), (0.075, h + 0.02, 0.09), frame)
        if mullion:
            add_box(mb, (xface + direction * 0.050, cy, cz), (0.05, h, 0.045), frame)

    def barrel_roof(x0, x1, w, y_base, rise, thick, mat, n=10):
        R = (w * w + rise * rise) / (2.0 * rise)
        yc = y_base + rise - R
        pm = math.asin(min(1.0, w / R))
        poly = []
        for i in range(n + 1):
            a = -pm + 2 * pm * i / n
            poly.append((R * math.sin(a), yc + R * math.cos(a)))
        poly.append((w, y_base - thick))
        poly.append((-w, y_base - thick))
        add_prism_x(mb, poly, x0, x1, mat, smooth_sides=True)
        return y_base + rise

    def gangway(x0, x1, y=1.95, h=1.18, w=0.88):
        xc = (x0 + x1) * 0.5
        add_box(mb, (xc, y, 0.0), (abs(x1 - x0) + 0.20, h, w), BK, bevel=0.03)
        for xx in (x0 + 0.02, xc, x1 - 0.02):
            add_box(mb, (xx, y, 0.0), (0.05, h + 0.10, w + 0.10), MD)
        add_tube(mb, (x0 - 0.01, 0.94, 0.0), (x1 + 0.01, 0.94, 0.0), 0.05, MD, seg=6)

    # =========================================================================
    # 4.1 机车：驾驶室 x 1.95..3.84 / 锅炉 3.84..6.44 / 烟箱 6.44..7.26
    # =========================================================================
    CAB0, CAB1 = 1.95, 3.84
    BOIL0, BOIL1 = 3.84, 6.44
    SBOX0, SBOX1 = 6.44, 7.26
    BY = 2.32          # 锅炉轴心高度
    BR_R = 0.70

    # 车架 + 走台板 + 前伸梁
    add_box(mb, (4.65, 1.05, 0.0), (5.36, 0.24, 1.46), BK)           # 主车架
    add_box(mb, (4.70, 1.40, 0.0), (5.48, 0.08, 1.96), BK)           # 走台板 x 1.96..7.44
    add_box(mb, (4.70, 1.405, 0.0), (5.50, 0.03, 0.12), MD)          # 走台中缝
    add_box(mb, (7.42, 1.14, 0.0), (0.28, 0.42, 1.50), BK)           # 前伸梁 7.28..7.56
    for sz in (1.0, -1.0):
        add_box(mb, (2.67, 1.25, sz * 0.975), (1.46, 0.22, 0.045), G)  # 走台侧裙板（绿）
        add_box(mb, (2.67, 1.335, sz * 0.985), (1.46, 0.025, 0.07), BR)
    # 走台板边缘包边
    for sz in (1.0, -1.0):
        add_box(mb, (4.70, 1.36, sz * 0.985), (5.50, 0.03, 0.035), BR)

    # 锅炉（绿） + 黄铜箍带
    add_lathe(mb, [(BR_R, 0.0), (BR_R, BOIL1 - BOIL0)], G, seg=18,
              center=(BOIL0, BY, 0.0), axis=(1, 0, 0), cap_start=True, cap_end=False)
    for bx in (4.02, 4.78, 5.86, 6.36):
        add_cyl(mb, (bx - 0.035, BY, 0), (bx + 0.035, BY, 0), BR_R + 0.022, BR_R + 0.022, BR,
                seg=18, caps=False)
    # 火箱/灰箱（走台板上方到锅炉底）
    add_box(mb, (4.45, 1.62, 0.0), (1.55, 0.48, 1.30), G, bevel=0.04)
    add_box(mb, (4.55, 1.50, 0.0), (1.5, 0.14, 1.36), BK)
    # 烟箱（黑）+ 圆顶前盖 + 黄铜门环/门把
    add_lathe(mb, [(0.735, 0.0), (0.735, SBOX1 - SBOX0)], BK, seg=18,
              center=(SBOX0, BY, 0.0), axis=(1, 0, 0), cap_start=False, cap_end=False)
    add_cyl(mb, (SBOX1 - 0.02, BY, 0), (SBOX1 + 0.03, BY, 0), 0.76, 0.76, BR, seg=18, caps=False)
    add_lathe(mb, [(0.72, 0.0), (0.70, 0.045), (0.60, 0.085), (0.42, 0.11), (0.20, 0.125), (0.0, 0.13)],
              BK, seg=18, center=(SBOX1 + 0.02, BY, 0.0), axis=(1, 0, 0))
    add_tube(mb, (SBOX1 + 0.15, BY, 0.0), (SBOX1 + 0.235, BY, 0.0), 0.032, BR, seg=8)
    add_box(mb, (SBOX1 + 0.225, BY, 0.0), (0.05, 0.34, 0.055), BR)
    for sy in (1.0, -1.0):
        add_box(mb, (SBOX1 + 0.075, BY + sy * 0.30, 0.0), (0.035, 0.085, 1.18), BR)

    # 烟囱（黑，黄铜箍带，口沿 y=4.02）
    CHX = 5.35
    add_lathe(mb, [(0.36, 2.92), (0.31, 3.06), (0.25, 3.15), (0.232, 3.40), (0.24, 3.74),
                   (0.285, 3.86), (0.30, 3.96), (0.30, 4.02), (0.25, 4.02)], BK,
              seg=16, center=(CHX, 0, 0.0))
    add_cyl(mb, (CHX, 3.46, 0.0), (CHX, 3.53, 0.0), 0.246, 0.246, BR, seg=16, caps=False)
    # 蒸汽包（黄铜大圆顶）
    add_lathe(mb, [(0.32, 2.94), (0.315, 3.08), (0.275, 3.24), (0.205, 3.36), (0.105, 3.43), (0.0, 3.45)],
              BR, seg=12, center=(4.45, 0, 0.0), cap_start=True)
    # 砂箱（绿小圆顶）
    add_lathe(mb, [(0.215, 2.94), (0.20, 3.10), (0.155, 3.22), (0.075, 3.30), (0.0, 3.32)],
              G, seg=10, center=(5.95, 0, 0.0), cap_start=True)
    # 黄铜铃（支架 + 铃体 + 铃舌）
    add_box(mb, (4.86, 3.06, 0.0), (0.10, 0.05, 0.56), BR)
    for sz in (1.0, -1.0):
        add_box(mb, (4.86, 3.20, sz * 0.25), (0.05, 0.34, 0.05), BR)
    add_box(mb, (4.86, 3.36, 0.0), (0.07, 0.05, 0.60), BR)
    add_lathe(mb, [(0.16, 3.20), (0.15, 3.26), (0.105, 3.31), (0.07, 3.35), (0.02, 3.38)],
              BR, seg=10, center=(4.86, 0, 0.0), cap_start=True)
    add_sphere(mb, (4.86, 3.185, 0.0), 0.032, BR, seg=6, rings=3)
    # 汽笛
    add_cyl(mb, (5.10, 3.03, 0.0), (5.10, 3.28, 0.0), 0.045, 0.04, BR, seg=8)
    add_sphere(mb, (5.10, 3.30, 0.0), 0.055, BR, seg=6, rings=3)
    # 锅炉扶手（黄铜管 + 立柱）
    for sz in (1.0, -1.0):
        add_tube(mb, (3.95, 2.95, sz * 0.745), (7.15, 2.95, sz * 0.745), 0.028, BR, seg=6)
        for hx in (4.30, 5.55, 6.85):
            add_cyl(mb, (hx, 2.74, sz * 0.705), (hx, 2.95, sz * 0.745), 0.02, 0.02, BR, seg=5, caps=False)

    # ---- 驾驶室 ----
    add_box(mb, ((CAB0 + CAB1) * 0.5, 2.50, 0.0), (CAB1 - CAB0, 2.10, 2.04), G, bevel=0.06)
    add_box(mb, ((CAB0 + CAB1) * 0.5, 2.36, 0.0), (CAB1 - CAB0 + 0.03, 0.09, 2.07), CR)  # 奶油腰线
    add_box(mb, ((CAB0 + CAB1) * 0.5, 3.48, 0.0), (CAB1 - CAB0 + 0.02, 0.06, 2.08), BR)  # 檐口铜条
    # 侧窗（每侧 2 扇，黄铜窗框 + 暖光）
    for sz in (1.0, -1.0):
        for wx in (2.50, 3.28):
            win_z(wx, 2.86, sz * 1.02, sz, 0.56, 0.68, BR, sill=True, surround=True)
        # 侧门把手/扶手
        add_tube(mb, (2.16, 1.55, sz * 1.07), (2.16, 2.45, sz * 1.07), 0.022, BR, seg=5)
        # 踏步（两级）
        add_box(mb, (2.14, 0.94, sz * 1.02), (0.36, 0.06, 0.17), MD)
        add_box(mb, (2.14, 0.58, sz * 1.06), (0.36, 0.06, 0.17), MD)
        add_bar(mb, (2.14, 0.94, sz * 1.10), (2.14, 0.58, sz * 1.14), 0.03, 0.03, MD)
    # 后墙（朝 -X，煤水车方向）：两扇窗 + 中央门
    for cz in (-0.58, 0.58):
        win_x(CAB0, -1, 2.86, cz, 0.48, 0.62, BR)
    add_box(mb, (CAB0 - 0.015, 2.10, 0.0), (0.05, 1.52, 0.70), BK)
    add_box(mb, (CAB0 - 0.035, 2.10, 0.0), (0.04, 1.40, 0.58), G, bevel=0.02)
    add_sphere(mb, (CAB0 - 0.07, 2.10, 0.20), 0.045, BR, seg=6, rings=3)
    # 前墙小圆窗（朝 +X 的锅炉方向）
    for cz in (-0.66, 0.66):
        add_cyl(mb, (CAB1 - 0.01, 2.98, cz), (CAB1 + 0.045, 2.98, cz), 0.145, 0.145, BR, seg=10, caps=True)
        add_cyl(mb, (CAB1 + 0.045, 2.98, cz), (CAB1 + 0.06, 2.98, cz), 0.10, 0.10, WN, seg=10, caps=True)
    # 车顶（弧形）+ 黄铜檐沟
    roof_top = barrel_roof(CAB0 - 0.15, CAB1 + 0.06, 1.12, 3.55, 0.32, 0.07, BK)
    for sz in (1.0, -1.0):
        add_box(mb, ((CAB0 + CAB1) * 0.5 - 0.045, 3.55, sz * 1.13), (CAB1 - CAB0 + 0.21, 0.055, 0.055), BR)
    # 车顶风哨/蒸汽阀（小铜蘑菇）
    add_cyl(mb, (3.15, roof_top, 0.0), (3.15, roof_top + 0.14, 0.0), 0.07, 0.055, BR, seg=8)
    add_sphere(mb, (3.15, roof_top + 0.17, 0.0), 0.06, BR, seg=6, rings=3)

    # ---- 轮对 ----
    for wx in (4.15, 5.65):
        for sz in (1.0, -1.0):
            wheel(wx, 0.66, sz * ZW, 0.66, 'driver')
            # 轮罩（绿弧壳）
            add_arc_shell(mb, (wx, 0.66, sz * 0.80), 0.735, 0.06, math.radians(28), math.radians(152),
                          0.18, G, seg=6)
    for sz in (1.0, -1.0):
        wheel(6.72, 0.34, sz * ZW, 0.34, 'small')
    # 连杆（两侧）：联动杆 + 主连杆 + 十字头 + 滑轨 + 活塞杆
    for sz in (1.0, -1.0):
        zr = sz * 0.93
        add_bar(mb, (4.15, 0.36, zr), (5.65, 0.36, zr), 0.075, 0.055, BR)
        add_bar(mb, (5.65, 0.36, zr), (6.45, 1.00, zr), 0.07, 0.05, BR)
        add_box(mb, (6.45, 1.00, zr), (0.17, 0.16, 0.11), BR, bevel=0.02)
        add_box(mb, (6.42, 1.00 + 0.115, zr), (0.78, 0.035, 0.04), MD)
        add_box(mb, (6.42, 1.00 - 0.115, zr), (0.78, 0.035, 0.04), MD)
        add_tube(mb, (6.45, 1.00, zr), (7.00, 1.00, zr), 0.032, MD, seg=6)
        # 汽缸（黑）+ 黄铜端盖箍
        add_cyl(mb, (6.15, 1.00, sz * 0.86), (7.02, 1.00, sz * 0.86), 0.20, 0.20, BK, seg=12, caps=True)
        add_cyl(mb, (6.15, 1.00, sz * 0.86), (6.22, 1.00, sz * 0.86), 0.218, 0.218, BR, seg=12, caps=False)
        add_cyl(mb, (6.96, 1.00, sz * 0.86), (7.03, 1.00, sz * 0.86), 0.218, 0.218, BR, seg=12, caps=False)
        add_cyl(mb, (7.02, 1.00, sz * 0.86), (7.07, 1.00, sz * 0.86), 0.155, 0.13, BR, seg=10, caps=True)
        add_box(mb, (6.66, 1.17, sz * 0.70), (0.46, 0.14, 0.10), BK)  # 汽室阀箱

    # ---- 前部：缓冲梁 + 缓冲器 + 排障器 + 头灯 ----
    add_box(mb, (7.60, 1.13, 0.0), (0.12, 0.42, 1.92), RD, bevel=0.02)
    add_box(mb, (7.672, 1.13, 0.0), (0.025, 0.16, 0.32), BR)
    for sz in (1.0, -1.0):
        add_box(mb, (7.60, 1.13, sz * 0.86), (0.06, 0.34, 0.14), BR)
        add_tube(mb, (7.66, 1.02, sz * 0.60), (7.80, 1.02, sz * 0.60), 0.06, MD, seg=8)
        add_cyl(mb, (7.80, 1.02, sz * 0.60), (7.86, 1.02, sz * 0.60), 0.14, 0.13, MD, seg=10, caps=True)
        add_cyl(mb, (7.855, 1.02, sz * 0.60), (7.87, 1.02, sz * 0.60), 0.05, 0.04, BR, seg=6)
    # 排障器（牛栏式 V 形）
    add_box(mb, (7.08, 0.99, 0.0), (0.12, 0.10, 1.94), MD)
    for sz in (1.0, -1.0):
        add_bar(mb, (7.08, 0.98, sz * 0.95), (7.74, 0.05, 0.0), 0.085, 0.075, RD)
    for t in (0.10, 0.28, 0.46, 0.64, 0.82):
        x = 7.08 + 0.66 * t
        y = 0.98 - 0.93 * t
        zh = 0.95 * (1.0 - t)
        add_box(mb, (x, y, 0.0), (0.055, 0.07, 2 * zh + 0.04), MD)
    add_box(mb, (7.735, 0.05, 0.0), (0.07, 0.09, 0.20), MD)
    # 头灯（烟箱顶前 + 黄铜壳 + 暖光镜片）
    add_box(mb, (7.12, 3.075, 0.0), (0.30, 0.12, 0.36), BK)
    add_cyl(mb, (7.08, 3.32, 0.0), (7.36, 3.32, 0.0), 0.155, 0.155, BR, seg=12, caps=True)
    add_cyl(mb, (7.36, 3.32, 0.0), (7.385, 3.32, 0.0), 0.125, 0.12, WN, seg=12, caps=True)
    add_cyl(mb, (7.365, 3.32, 0.0), (7.40, 3.32, 0.0), 0.17, 0.16, BR, seg=12, caps=False)
    add_sphere(mb, (7.17, 3.33, 0.0), 0.05, BR, seg=6, rings=3)

    # =========================================================================
    # 4.2 煤水车 x -0.78..1.83（体 -0.74..1.78）
    # =========================================================================
    TCX = 0.52
    add_box(mb, (TCX, 0.94, 0.0), (2.58, 0.24, 1.62), BK)
    for wx in (-0.29, 1.33):
        for sz in (1.0, -1.0):
            wheel(wx, 0.33, sz * ZW, 0.33, 'tender')
        for sz in (1.0, -1.0):
            add_box(mb, (wx, 0.44, sz * 0.875), (0.20, 0.20, 0.09), MD)  # 轴箱
    add_box(mb, (TCX, 1.85, 0.0), (2.52, 1.55, 1.96), G, bevel=0.07)
    for sz in (1.0, -1.0):
        add_box(mb, (TCX, 1.86, sz * 0.985), (1.92, 0.80, 0.035), G, bevel=0.03)  # 侧板浮雕
        add_box(mb, (TCX, 2.13, sz * 1.005), (2.54, 0.07, 0.05), BR)             # 黄铜腰线
        add_box(mb, (TCX, 1.62, sz * 1.005), (2.54, 0.045, 0.05), BR)
        for vx in (-0.55, 1.59):
            add_box(mb, (vx, 1.86, sz * 1.005), (0.055, 1.10, 0.045), BR)
        add_box(mb, (TCX, 1.85, sz * 1.00), (0.16, 0.56, 0.055), BR)  # 中央徽章牌
    add_box(mb, (TCX, 2.65, 0.0), (2.64, 0.12, 2.06), BK, bevel=0.03)  # 煤斗口沿
    add_box(mb, (0.28, 2.735, 0.0), (1.86, 0.10, 1.62), CO)
    add_sphere(mb, (0.28, 2.78, 0.0), 1.0, CO, seg=12, rings=5, scale=(0.80, 0.35, 0.70))
    rngc = random.Random(SEED + 7)
    for k in range(6):
        px = 0.28 + rngc.uniform(-0.62, 0.62)
        pz = rngc.uniform(-0.48, 0.48)
        py = 2.92 + rngc.uniform(-0.06, 0.14)
        add_box(mb, (px, py, pz), (rngc.uniform(0.14, 0.24), rngc.uniform(0.12, 0.20), rngc.uniform(0.14, 0.24)),
                CO, rot=(rngc.uniform(-0.4, 0.4), rngc.uniform(-0.4, 0.4), rngc.uniform(0, 1.5)))
    # 注水口（黄铜）
    add_lathe(mb, [(0.17, 2.70), (0.17, 2.80), (0.155, 2.845), (0.07, 2.875), (0.0, 2.88)],
              BR, seg=10, center=(1.45, 0, 0.0))
    # 尾部小梯（两侧扶手 + 横档）
    for sz in (1.0, -1.0):
        add_tube(mb, (-0.80, 1.25, sz * 0.30), (-0.80, 2.55, sz * 0.30), 0.022, BR, seg=5)
    for k in range(4):
        add_tube(mb, (-0.80, 1.45 + k * 0.28, -0.30), (-0.80, 1.45 + k * 0.28, 0.30), 0.018, BR, seg=5)

    # =========================================================================
    # 4.3 客车厢 ×2（奶油白上壳 + 蓝绿/深红下壳 + 炭黑弧顶 + 暖光窗）
    # =========================================================================
    def coach(cx, lower):
        # 底架
        add_box(mb, (cx, 0.94, 0.0), (3.34, 0.24, 1.62), BK)
        add_box(mb, (cx, 0.80, 0.0), (2.90, 0.10, 1.30), MD)  # 底架中部设备箱
        # 车体
        add_box(mb, (cx, 1.55, 0.0), (3.22, 0.90, 2.02), lower, bevel=0.05)
        add_box(mb, (cx, 2.475, 0.0), (3.22, 0.95, 2.06), CR, bevel=0.05)
        add_box(mb, (cx, 2.00, 0.0), (3.25, 0.065, 2.10), BR)           # 腰部铜条
        add_box(mb, (cx, 1.10, 0.0), (3.25, 0.10, 2.08), BK)            # 裙边
        add_box(mb, (cx, 2.90, 0.0), (3.24, 0.10, 2.10), lower)         # 上檐彩带
        # 车窗（每侧 3 扇）
        for sz in (1.0, -1.0):
            for dx in (-0.93, 0.0, 0.93):
                win_z(cx + dx, 2.46, sz * 1.03, sz, 0.60, 0.68, BR, sill=True, surround=True)
            # 车门 ×2（黄铜把手 + 小窗 + 踏板）
            for dx in (-1.42, 1.42):
                add_box(mb, (cx + dx, 1.95, sz * 1.045), (0.34, 1.60, 0.05), lower, bevel=0.02)
                add_box(mb, (cx + dx, 2.44, sz * 1.075), (0.20, 0.40, 0.035), WN)
                add_box(mb, (cx + dx, 2.66, sz * 1.078), (0.26, 0.05, 0.045), BR)
                add_box(mb, (cx + dx, 2.22, sz * 1.078), (0.26, 0.045, 0.045), BR)
                add_box(mb, (cx + dx + 0.11, 1.98, sz * 1.085), (0.035, 0.14, 0.04), BR)
                add_box(mb, (cx + dx, 0.74, sz * 1.07), (0.34, 0.05, 0.13), MD)
                add_box(mb, (cx + dx, 0.50, sz * 1.11), (0.34, 0.05, 0.13), MD)
        # 车顶（炭黑弧顶）+ 屋脊铜条 + 檐沟 + 通风蘑菇
        top = barrel_roof(cx - 1.66, cx + 1.66, 1.08, 2.95, 0.50, 0.08, BK, n=10)
        add_box(mb, (cx, top + 0.025, 0.0), (3.36, 0.06, 0.15), CR)
        for sz in (1.0, -1.0):
            add_box(mb, (cx, 2.95, sz * 1.11), (3.36, 0.055, 0.055), BR)
        for dx in (-0.92, 0.0, 0.92):
            add_cyl(mb, (cx + dx, top - 0.04, 0.0), (cx + dx, top + 0.13, 0.0), 0.075, 0.07, BR, seg=8)
            add_cyl(mb, (cx + dx, top + 0.13, 0.0), (cx + dx, top + 0.21, 0.0), 0.115, 0.03, MD, seg=8)
        # 端部风挡门洞
        add_box(mb, (cx - 1.615, 2.02, 0.0), (0.08, 1.40, 0.82), BK)
        add_box(mb, (cx + 1.615, 2.02, 0.0), (0.08, 1.40, 0.82), BK)
        # 转向架 ×2（每架 2 轴 4 轮 + 侧架 + 轴箱 + 摇枕）
        for bx in (cx - 1.02, cx + 1.02):
            add_box(mb, (bx, 0.44, 0.0), (0.24, 0.16, 1.60), MD)  # 摇枕
            for sz in (1.0, -1.0):
                add_box(mb, (bx, 0.44, sz * 0.86), (1.02, 0.22, 0.08), MD)  # 侧架
                add_box(mb, (bx, 0.30, sz * 0.87), (0.34, 0.26, 0.07), BK)  # 侧架中部
                for ax in (bx - 0.30, bx + 0.30):
                    add_box(mb, (ax, 0.34, sz * 0.895), (0.16, 0.20, 0.05), BR)  # 轴箱盖
                    wheel(ax, 0.30, sz * ZW, 0.30, 'coach')
        # 底架下方均衡杆
        for sz in (1.0, -1.0):
            add_tube(mb, (cx - 1.15, 0.72, sz * 0.50), (cx + 1.15, 0.72, sz * 0.50), 0.03, MD, seg=5)

    coach(-6.045, TE)   # 后车厢：蓝绿下壳
    coach(-2.575, RD)   # 前车厢：深红下壳

    # =========================================================================
    # 4.4 车厢间风挡 / 车钩 / 尾部缓冲器
    # =========================================================================
    gangway(-4.37, -4.25)    # 客车 A ↔ 客车 B
    gangway(-0.90, -0.78)    # 客车 B ↔ 煤水车
    gangway(1.83, 1.95)      # 煤水车 ↔ 机车
    # 尾部缓冲梁 + 缓冲器 + 车钩
    add_box(mb, (-7.70, 1.02, 0.0), (0.10, 0.36, 1.92), RD, bevel=0.02)
    for sz in (1.0, -1.0):
        add_box(mb, (-7.70, 1.02, sz * 0.86), (0.06, 0.30, 0.13), BR)
        add_tube(mb, (-7.75, 1.02, sz * 0.60), (-7.83, 1.02, sz * 0.60), 0.06, MD, seg=8)
        add_cyl(mb, (-7.83, 1.02, sz * 0.60), (-7.86, 1.02, sz * 0.60), 0.14, 0.13, MD, seg=10, caps=True)
    add_box(mb, (-7.72, 0.82, 0.0), (0.14, 0.08, 0.10), MD)
    # 尾部登车扶手
    for sz in (1.0, -1.0):
        add_tube(mb, (-7.66, 1.20, sz * 0.80), (-7.66, 2.20, sz * 0.80), 0.028, BR, seg=5)
    add_tube(mb, (-7.66, 2.20, -0.80), (-7.66, 2.20, 0.80), 0.03, BR, seg=5)

    root = build_object('SM_SteamTrain', mb, uv_scale=1.0,
                        extras={'asset': 'SM_SteamTrain', 'source': 'Blender 4.5.3 build_landmarks.py',
                                'units': 'meters', 'front_axis': '+X', 'rail_top_y': 0.0,
                                'wheel_rail_z': ZW, 'smoke_mount_three': [CHX, 4.1, 0.0]})
    mount = make_empty('Mount_Smoke', (CHX, 4.1, 0.0), parent=root)
    mount['role'] = 'smoke_emitter'
    return [root]


# ============================================================================
# 5. SM_Lighthouse — 海岬白灯塔 + 守塔小屋（原点底面中心 y=0，正门朝 +Z）
# ============================================================================
def build_lighthouse():
    mb = MB('SM_Lighthouse')
    W, R, ST, SD = 'M_LighthouseWhite', 'M_LighthouseRed', 'M_Stone', 'M_StoneDark'
    IR, MD, BR, ROOF = 'M_MetalIron', 'M_MetalDark', 'M_Brass', 'M_RoofRed'
    GL, CORE, WN, TEAL = 'M_LanternGlass', 'M_LanternCore', 'M_WindowWarm', 'M_DoorTeal'
    TOWER = [(1.58, 2.20), (1.56, 2.80), (1.50, 4.20), (1.42, 6.00), (1.33, 7.80),
             (1.24, 9.30), (1.15, 9.56), (1.42, 9.78), (1.78, 9.94)]

    def tower_r(y):
        pts = [(2.2, 1.58), (2.8, 1.56), (4.2, 1.50), (6.0, 1.42), (7.8, 1.33), (9.3, 1.24), (9.56, 1.15)]
        for (y0, r0), (y1, r1) in zip(pts, pts[1:]):
            if y0 <= y <= y1:
                return r0 + (r1 - r0) * (y - y0) / (y1 - y0)
        return 1.2

    # ---------------- 5.1 八角石基座（两级 + 压顶，正对 +Z 的平面） ----------------
    add_lathe(mb, [(2.35, 0.0), (2.35, 0.62), (2.58, 0.72), (2.58, 0.95), (2.16, 1.06),
                   (2.16, 1.88), (2.40, 1.98), (2.40, 2.26), (1.78, 2.32)], ST,
              seg=8, rot_y=math.radians(22.5), smooth=False, cap_start=False, cap_end=True)
    # 基座下部斜坡苔石/深色石带（视觉分层）
    add_lathe(mb, [(2.40, 0.02), (2.40, 0.24)], SD, seg=8, rot_y=math.radians(22.5), smooth=False)
    add_lathe(mb, [(2.63, 0.74), (2.63, 0.93)], SD, seg=8, rot_y=math.radians(22.5), smooth=False)
    # 四角扶壁石
    for k in range(4):
        a = math.radians(45 + 90 * k)
        add_box(mb, (2.28 * math.sin(a), 1.46, 2.28 * math.cos(a)), (0.55, 1.15, 0.32), ST,
                rot=(0, a, 0), bevel=0.04)
        add_box(mb, (2.36 * math.sin(a), 0.30, 2.36 * math.cos(a)), (0.72, 0.56, 0.46), SD,
                rot=(0, a, 0))
    # 正面石阶 3 级 + 门槛
    add_box(mb, (0, 0.12, 3.04), (1.52, 0.24, 0.52), ST)
    add_box(mb, (0, 0.36, 2.82), (1.52, 0.24, 0.52), ST)
    add_box(mb, (0, 0.60, 2.60), (1.56, 0.24, 0.56), ST)
    add_box(mb, (0, 0.83, 2.40), (1.66, 0.34, 0.52), SD, bevel=0.03)

    # ---------------- 5.2 大门（基座正面，+Z） ----------------
    add_box(mb, (0, 1.60, 2.385), (0.86, 1.16, 0.08), TEAL)
    for py in (1.90, 1.32):
        add_box(mb, (0, py, 2.425), (0.60, 0.42, 0.035), TEAL, bevel=0.02)
    add_sphere(mb, (0.30, 1.52, 2.45), 0.05, BR, seg=8, rings=4)
    for hy in (1.22, 1.98):
        add_box(mb, (-0.37, hy, 2.43), (0.05, 0.16, 0.03), BR)
    for sx in (1.0, -1.0):
        add_box(mb, (sx * 0.52, 1.57, 2.39), (0.17, 1.38, 0.16), ST, bevel=0.025)
    add_box(mb, (0, 2.295, 2.40), (1.36, 0.20, 0.20), ST, bevel=0.03)
    add_box(mb, (0, 2.33, 2.42), (0.26, 0.26, 0.24), SD, bevel=0.03)
    # 门楣上方暖光小灯
    add_box(mb, (0.62, 2.08, 2.44), (0.16, 0.16, 0.16), IR)
    add_lathe(mb, [(0.10, 2.22), (0.14, 2.30), (0.11, 2.42), (0.05, 2.46)], WN, seg=6,
              center=(0.62, 0, 2.48), smooth=False, cap_end=True)
    add_box(mb, (0.62, 2.46, 2.48), (0.24, 0.03, 0.24), IR)

    # ---------------- 5.3 白塔身（微收锥）+ 两条珊瑚红警示带 + 石线脚 ----------------
    add_lathe(mb, TOWER, W, seg=18, smooth=True)
    add_lathe(mb, [(1.68, 2.16), (1.72, 2.24), (1.72, 2.40), (1.64, 2.48)], ST, seg=18)
    for (b0, b1) in ((3.05, 4.20), (6.15, 7.35)):
        r0, r1 = tower_r(b0) + 0.024, tower_r(b1) + 0.024
        add_lathe(mb, [(r0, b0), (r1, b1)], R, seg=18, smooth=True)
        # 带边浅色压条（白塔身色，微凸，单层斜环）
        add_lathe(mb, [(r0 + 0.03, b0 - 0.07), (r0 + 0.008, b0 + 0.01)], W, seg=18, smooth=True)
        add_lathe(mb, [(r1 + 0.008, b1 - 0.01), (r1 + 0.03, b1 + 0.07)], W, seg=18, smooth=True)

    # 塔身小窗 ×4（螺旋上升，石材窗套 + 铁窗棂 + 暖光）
    def tower_window(theta_deg, y, w=0.34, h=0.54):
        th = math.radians(theta_deg)
        rad = tower_r(y) + 0.085
        xf = Matrix.Translation((math.sin(th) * rad, y, math.cos(th) * rad)) @ Matrix.Rotation(th, 4, 'Y')
        add_box(mb, (0, 0, 0.02), (w + 0.26, h + 0.26, 0.10), ST, xf=xf)
        add_box(mb, (0, 0, 0.085), (w, h, 0.035), WN, xf=xf)
        for dy in (1.0, -1.0):
            add_box(mb, (0, dy * (h / 2 + 0.04), 0.095), (w + 0.14, 0.075, 0.055), IR, xf=xf)
        for dx in (1.0, -1.0):
            add_box(mb, (dx * (w / 2 + 0.04), 0, 0.095), (0.075, h + 0.02, 0.055), IR, xf=xf)
        add_box(mb, (0, 0, 0.105), (0.04, h, 0.045), IR, xf=xf)
        add_box(mb, (0, 0.04, 0.105), (w, 0.04, 0.045), IR, xf=xf)
        add_box(mb, (0, -h / 2 - 0.10, 0.11), (w + 0.34, 0.08, 0.20), ST, xf=xf)
        add_box(mb, (0, h / 2 + 0.12, 0.06), (w + 0.30, 0.10, 0.14), SD, xf=xf)

    tower_window(0, 4.95)
    tower_window(68, 6.55)
    tower_window(-118, 7.85)
    tower_window(165, 8.75)

    # ---------------- 5.4 环形观景台 + 铁艺栏杆 + 支撑托架 ----------------
    add_lathe(mb, [(1.90, 9.94), (1.90, 10.12), (1.96, 10.15), (1.96, 10.24)], W, seg=18,
              cap_start=False, cap_end=True)
    add_lathe(mb, [(1.92, 10.20), (1.965, 10.22), (1.965, 10.28), (1.92, 10.30)], IR, seg=18)
    N_POST = 12
    for k in range(N_POST):
        a = TAU * k / N_POST
        px, pz = 1.80 * math.sin(a), 1.80 * math.cos(a)
        add_cyl(mb, (px, 10.28, pz), (px, 11.10, pz), 0.036, 0.032, IR, seg=5, caps=False)
        add_sphere(mb, (px, 11.15, pz), 0.055, IR, seg=5, rings=3)
    add_torus(mb, (0, 11.06, 0), 1.80, 0.048, IR, seg_major=16, seg_minor=4)
    add_torus(mb, (0, 10.70, 0), 1.80, 0.040, IR, seg_major=16, seg_minor=4)
    for k in range(8):
        a = math.radians(22.5 + 45 * k)
        add_bar(mb, (1.20 * math.sin(a), 9.30, 1.20 * math.cos(a)),
                (1.74 * math.sin(a), 9.92, 1.74 * math.cos(a)), 0.09, 0.075, W)

    # ---------------- 5.5 灯笼室（玻璃 + 铁窗棂 + 发光菲涅尔灯芯） ----------------
    add_lathe(mb, [(1.00, 10.20), (0.98, 10.74)], W, seg=16)
    add_lathe(mb, [(0.98, 10.74), (1.07, 10.78), (1.07, 10.86), (0.93, 10.89)], IR, seg=16)
    add_lathe(mb, [(0.86, 10.89), (0.86, 12.28)], GL, seg=8, smooth=False)
    for k in range(8):
        a = math.radians(45 * k)
        add_box(mb, (0.885 * math.sin(a), 11.585, 0.885 * math.cos(a)), (0.06, 1.42, 0.06), IR,
                rot=(0, a, 0))
    add_lathe(mb, [(0.905, 11.50), (0.905, 11.57)], IR, seg=8, smooth=False)
    # 灯芯（暖金强发光，旋转对称菲涅尔鼓形）
    add_lathe(mb, [(0.10, 10.92), (0.28, 11.02), (0.355, 11.16), (0.365, 11.32), (0.31, 11.46),
                   (0.365, 11.60), (0.365, 11.78), (0.30, 11.94), (0.18, 12.06), (0.06, 12.12)],
              CORE, seg=10, cap_start=True, cap_end=True)
    add_cyl(mb, (0, 10.88, 0), (0, 11.02, 0), 0.24, 0.24, BR, seg=12)
    add_torus(mb, (0, 11.40, 0), 0.20, 0.03, BR, seg_major=12, seg_minor=4)
    # 灯笼顶环
    add_lathe(mb, [(0.92, 12.28), (1.03, 12.34), (1.13, 12.42), (1.17, 12.50), (1.17, 12.58)], IR, seg=16)

    # ---------------- 5.6 红色圆顶 + 宝珠 + 尖塔 + 风向标 ----------------
    add_lathe(mb, [(1.19, 12.58), (1.17, 12.64), (1.09, 12.86), (0.96, 13.08), (0.77, 13.30),
                   (0.53, 13.48), (0.28, 13.60), (0.11, 13.66), (0.0, 13.68)], ROOF, seg=16,
              cap_start=True)
    for k in range(8):
        a = math.radians(45 * k)
        # 圆顶上的铁肋（细条）
        add_bar(mb, (1.16 * math.sin(a), 12.66, 1.16 * math.cos(a)),
                (0.20 * math.sin(a), 13.62, 0.20 * math.cos(a)), 0.035, 0.03, IR)
    add_sphere(mb, (0, 13.80, 0), 0.145, BR, seg=10, rings=6)
    add_cyl(mb, (0, 13.93, 0), (0, 14.42, 0), 0.055, 0.016, BR, seg=8)
    add_sphere(mb, (0, 14.10, 0), 0.075, BR, seg=6, rings=3)
    add_cyl(mb, (0, 14.42, 0), (0, 15.02, 0), 0.022, 0.018, IR, seg=5)
    # 风向标：箭杆 + 箭头 + 尾羽
    add_bar(mb, (-0.50, 14.82, 0), (0.52, 14.82, 0), 0.045, 0.04, IR)
    add_prism(mb, [(0.52, 14.82), (0.28, 14.93), (0.28, 14.71)], -0.022, 0.022, IR)
    add_box(mb, (-0.46, 14.86, 0), (0.24, 0.05, 0.035), IR, rot=(0, 0, math.radians(42)))
    add_box(mb, (-0.46, 14.78, 0), (0.24, 0.05, 0.035), IR, rot=(0, 0, math.radians(-42)))
    add_sphere(mb, (0, 15.02, 0), 0.04, BR, seg=5, rings=3)

    # ---------------- 5.7 背面检修爬梯（-Z） ----------------
    LZ = -1.62
    for sx in (1.0, -1.0):
        add_cyl(mb, (sx * 0.27, 2.50, LZ), (sx * 0.27, 9.66, LZ), 0.036, 0.032, IR, seg=5)
    for k in range(13):
        ry = 2.78 + k * 0.54
        add_cyl(mb, (-0.28, ry, LZ), (0.28, ry, LZ), 0.026, 0.026, IR, seg=4, caps=False)
    for k, sy in enumerate((3.4, 6.2, 9.0)):
        # 梯子固定支架
        for sx in (1.0, -1.0):
            add_bar(mb, (sx * 0.27, sy, LZ + 0.02), (sx * 0.27, sy + 0.18, -tower_r(sy) - 0.02),
                    0.045, 0.045, IR)

    # ---------------- 5.8 守塔小屋（+X 侧，红顶白墙） ----------------
    HX, HZ = 2.88, 0.25
    add_box(mb, (HX, 0.18, HZ), (2.66, 0.36, 2.46), ST, bevel=0.04)
    add_box(mb, (HX, 1.335, HZ), (2.40, 1.95, 2.20), W, bevel=0.04)
    # 山墙三角（沿 Z 挤出）
    add_prism(mb, [(HX - 1.20, 2.31), (HX + 1.20, 2.31), (HX, 3.50)], HZ - 1.10, HZ + 1.10, W)
    alpha = math.atan2(1.19, 1.35)
    for sgn in (1.0, -1.0):
        mxx = HX + sgn * 0.675
        add_box(mb, (mxx - sgn * 0.05 * math.sin(alpha), 2.89, HZ), (1.86, 0.12, 2.62), ROOF,
                rot=(0, 0, -sgn * alpha))
        # 封檐板
        add_box(mb, (HX + sgn * 1.37, 2.30, HZ), (0.08, 0.16, 2.62), W)
    add_box(mb, (HX, 3.545, HZ), (0.18, 0.10, 2.66), ROOF)
    for sz in (1.0, -1.0):
        gz = HZ + sz * 1.32
        add_bar(mb, (HX, 3.52, gz), (HX + 1.40, 2.30, gz), 0.075, 0.14, W)
        add_bar(mb, (HX, 3.52, gz), (HX - 1.40, 2.30, gz), 0.075, 0.14, W)
    # 烟囱
    add_box(mb, (HX + 0.48, 3.38, HZ - 0.55), (0.34, 0.70, 0.34), ST, bevel=0.03)
    add_box(mb, (HX + 0.48, 3.76, HZ - 0.55), (0.44, 0.08, 0.44), SD)
    add_cyl(mb, (HX + 0.48, 3.80, HZ - 0.55), (HX + 0.48, 4.04, HZ - 0.55), 0.095, 0.12, 'M_ChimneyPot', seg=8)
    # 前门（+Z 面）+ 门套 + 小台阶
    add_box(mb, (HX - 0.30, 1.16, HZ + 1.115), (0.56, 1.00, 0.06), TEAL)
    add_box(mb, (HX - 0.30, 1.38, HZ + 1.14), (0.38, 0.36, 0.03), TEAL, bevel=0.015)
    add_sphere(mb, (HX - 0.08, 1.14, HZ + 1.155), 0.035, BR, seg=6, rings=3)
    for sx in (1.0, -1.0):
        add_box(mb, (HX - 0.30 + sx * 0.345, 1.16, HZ + 1.14), (0.095, 1.20, 0.10), ST)
    add_box(mb, (HX - 0.30, 1.80, HZ + 1.14), (0.86, 0.12, 0.12), ST)
    add_box(mb, (HX - 0.30, 0.30, HZ + 1.38), (0.90, 0.18, 0.42), ST)
    # 前窗（暖光 + 石框）
    wx_, wy_, ww_, wh_ = HX + 0.48, 1.48, 0.44, 0.48
    add_box(mb, (wx_, wy_, HZ + 1.13), (ww_ + 0.24, wh_ + 0.24, 0.07), ST)
    add_box(mb, (wx_, wy_, HZ + 1.17), (ww_, wh_, 0.03), WN)
    add_box(mb, (wx_, wy_, HZ + 1.20), (0.035, wh_, 0.035), IR)
    add_box(mb, (wx_, wy_ + 0.04, HZ + 1.20), (ww_, 0.035, 0.035), IR)
    add_box(mb, (wx_, wy_ - wh_ / 2 - 0.10, HZ + 1.17), (ww_ + 0.28, 0.07, 0.16), ST)
    # 侧窗（+X 面）
    add_box(mb, (HX + 1.20, 1.50, HZ), (0.07, 0.60, 0.56), ST)
    add_box(mb, (HX + 1.23, 1.50, HZ), (0.03, 0.42, 0.40), WN)
    add_box(mb, (HX + 1.262, 1.50, HZ), (0.035, 0.42, 0.035), IR)
    add_box(mb, (HX + 1.262, 1.50, HZ), (0.035, 0.035, 0.40), IR)
    add_box(mb, (HX + 1.25, 1.13, HZ), (0.14, 0.07, 0.62), ST)

    root = build_object('SM_Lighthouse', mb, uv_scale=0.6,
                        extras={'asset': 'SM_Lighthouse', 'source': 'Blender 4.5.3 build_landmarks.py',
                                'units': 'meters', 'front_axis': '+Z', 'height': 15.02})
    return [root]


# ============================================================================
# 6. SM_Cottage — 阳光海边小屋（原点底面中心 y=0，正门朝 +Z，门廊伸出 1.96m）
#    主体 X±4.0 / Z -3.0..2.7；屋脊 y=6.62，檐口 y≈2.84；门廊到 z=4.66
# ============================================================================
def build_cottage():
    mb = MB('SM_Cottage')
    WALL, WOOD, ST, SD, SL = 'M_CottageWall', 'M_CottageWood', 'M_Stone', 'M_StoneDark', 'M_StoneLight'
    ROOF, CH, CHPOT, TEAL = 'M_RoofTiles', 'M_ChimneyStone', 'M_ChimneyPot', 'M_DoorTeal'
    WN, BR = 'M_WindowWarm', 'M_Brass'
    IR, MD = 'M_MetalIron', 'M_MetalIron'
    FR, FY, LEAF, SOIL = 'M_FlowerRed', 'M_FlowerYellow', 'M_FlowerLeaf', 'M_Soil'
    POT, CU = ROOF, WALL

    XW = 4.0         # 主体半宽
    ZF, ZB = 2.70, -3.00   # 前/后墙外皮
    ZC = -0.15       # 屋脊 z
    EAVE_Y = 3.55    # 檐口墙顶
    RIDGE_Y = 6.62   # 屋脊顶
    RIDGE_Z = -0.15
    EAVE_Z = 3.20
    EAVE_BACK_Z = -3.50

    # ---------------- 6.1 基础 / 石砌墙裙 / 抹灰墙 ----------------
    add_box(mb, (0, 0.175, ZC), (8.22, 0.35, 5.92), ST, bevel=0.05)
    add_box(mb, (0, 1.95, ZC), (8.00, 3.20, 5.70), WALL, bevel=0.04)
    add_box(mb, (0, 0.75, ZC), (8.12, 0.80, 5.84), ST, bevel=0.04)
    # 墙裙石缝线与错落石块
    for zz, sz in ((ZF + 0.065, 1.0), (ZB - 0.065, -1.0)):
        add_box(mb, (0, 0.80, zz), (8.13, 0.035, 0.02), SD)
        add_box(mb, (0, 1.02, zz), (8.13, 0.035, 0.02), SD)
    for sx in (1.0, -1.0):
        for yy in (0.80, 1.02):
            add_box(mb, (sx * 4.065, yy, ZC), (0.02, 0.035, 5.85), SD)
    rng = random.Random(SEED + 31)
    for k in range(6):
        bx = -3.3 + k * 1.28 + rng.uniform(-0.12, 0.12)
        by = 0.52 + (k % 2) * 0.26
        add_box(mb, (bx, by, ZF + 0.065), (rng.uniform(0.55, 0.85), rng.uniform(0.18, 0.26), 0.035),
                SL if k % 2 == 0 else SD)
    for k in range(4):
        bx = -2.9 + k * 1.9
        add_box(mb, (bx, 0.56 + (k % 2) * 0.24, ZB - 0.065), (rng.uniform(0.55, 0.85), 0.22, 0.035), SL)

    # ---------------- 6.2 墙角石（长短交替，四角各 7 皮） ----------------
    for sx in (1.0, -1.0):
        for zc, sout in ((ZF, 1.0), (ZB, -1.0)):
            for k in range(7):
                yy = 1.34 + k * 0.33
                if k % 2 == 0:
                    add_box(mb, (sx * (XW - 0.30), yy, zc + sout * 0.035), (0.62, 0.145, 0.16), ST)
                else:
                    add_box(mb, (sx * (XW + 0.035), yy, zc - sout * 0.30), (0.16, 0.145, 0.62), ST)

    # ---------------- 6.3 木构架（角柱、顶板、侧墙立柱、斜撑） ----------------
    for sx in (1.0, -1.0):
        for zc, sout in ((ZF, 1.0), (ZB, -1.0)):
            add_box(mb, (sx * (XW + 0.035), 2.36, zc + sout * 0.035), (0.17, 2.42, 0.17), WOOD)
    for zc, sout in ((ZF, 1.0), (ZB, -1.0)):
        add_box(mb, (0, EAVE_Y - 0.07, zc + sout * 0.045), (8.16, 0.17, 0.11), WOOD)
    for sx in (1.0, -1.0):
        add_box(mb, (sx * (XW + 0.045), EAVE_Y - 0.07, ZC), (0.11, 0.17, 5.86), WOOD)
        # 侧墙立柱 ×2 + 斜撑 ×2
        for zz in (-1.55, 0.95):
            add_box(mb, (sx * (XW + 0.03), 2.36, zz), (0.10, 2.42, 0.15), WOOD)
        add_bar(mb, (sx * (XW + 0.04), 1.20, ZB + 0.35), (sx * (XW + 0.04), 2.30, ZB + 1.25), 0.10, 0.09, WOOD)
        add_bar(mb, (sx * (XW + 0.04), 1.20, ZF - 0.35), (sx * (XW + 0.04), 2.30, ZF - 1.25), 0.10, 0.09, WOOD)
    for xx in (-1.35, 1.35):
        add_box(mb, (xx, 2.36, ZB - 0.03), (0.15, 2.42, 0.10), WOOD)

    # ---------------- 6.4 山墙三角 + 山墙木桁架 + 老虎窗 ----------------
    for sx in (1.0, -1.0):
        add_prism_x(mb, [(ZB, EAVE_Y), (ZF, EAVE_Y), (RIDGE_Z, RIDGE_Y - 0.10)],
                    sx * 3.97, sx * 4.04, WALL)
        gx = sx * 4.075
        add_box(mb, (gx, 3.62, ZC), (0.13, 0.18, 5.78), WOOD)             # 系梁
        add_box(mb, (gx, 4.98, RIDGE_Z), (0.13, 2.76, 0.17), WOOD)        # 中柱
        add_bar(mb, (gx, 3.74, -2.82), (gx, 6.36, RIDGE_Z), 0.13, 0.12, WOOD)
        add_bar(mb, (gx, 3.74, 2.52), (gx, 6.36, RIDGE_Z), 0.13, 0.12, WOOD)

    # ---------------- 6.5 双坡陶瓦屋顶（出檐 + 封檐板 + 屋脊瓦 + 瓦垄/挂瓦条 + 檐沟/落水管） ----------------
    slope = (RIDGE_Y - 2.84) / (3.40 - RIDGE_Z)               # 坡度 ≈ 1.065（46.8°）
    EAVE_Y_TOP = RIDGE_Y - slope * (EAVE_Z - RIDGE_Z)        # ≈ 3.053
    alpha = math.atan(slope)
    run = EAVE_Z - RIDGE_Z
    slope_len = math.hypot(run, RIDGE_Y - EAVE_Y_TOP)
    nf = (0.0, math.cos(alpha), math.sin(alpha))
    nb = (0.0, math.cos(alpha), -math.sin(alpha))
    rf = (0.0, RIDGE_Y, RIDGE_Z)
    for sgn in (1.0, -1.0):
        nvec = nf if sgn > 0 else nb
        if sgn > 0:
            rotd = (alpha, 0, 0)
            center = (0, 0.5 * (RIDGE_Y + EAVE_Y_TOP) - 0.08 * nvec[1], 0.5 * (RIDGE_Z + EAVE_Z) - 0.08 * nvec[2])
        else:
            rotd = (-alpha, 0, 0)
            center = (0, 0.5 * (RIDGE_Y + EAVE_Y_TOP) - 0.08 * nvec[1], 0.5 * (RIDGE_Z + EAVE_BACK_Z) - 0.08 * nvec[2])
        add_box(mb, center, (8.92, 0.16, slope_len + 0.14), ROOF, rot=rotd)
        # 封檐板
        add_box(mb, (0, EAVE_Y_TOP - 0.10, EAVE_Z + 0.02 if sgn > 0 else EAVE_BACK_Z - 0.02), (8.96, 0.22, 0.07), WOOD)
        # 山墙博风板
        for sx in (1.0, -1.0):
            bc = (sx * 4.47, center[1] - 0.01 * nvec[1] - 0.06 * nvec[1], center[2] - 0.05 * nvec[2])
            add_box(mb, bc, (0.085, 0.26, slope_len + 0.06), WOOD, rot=rotd)
        # 横向挂瓦条（6 道）
        dvec = (0.0, -math.sin(alpha), sgn * math.cos(alpha))
        for d in (0.55, 1.20, 1.85, 2.50, 3.15, 3.80, 4.42):
            px = rf[0]
            py = rf[1] + dvec[1] * d + nvec[1] * 0.030
            pz = rf[2] + dvec[2] * d + nvec[2] * 0.030
            add_box(mb, (px, py, pz), (8.86, 0.05, 0.08), ROOF, rot=rotd)
        # 纵向筒瓦肋（7 道）
        for rx in (-3.75, -2.50, -1.25, 0.0, 1.25, 2.50, 3.75):
            px = rx
            py = rf[1] + dvec[1] * slope_len * 0.5 + nvec[1] * 0.035
            pz = rf[2] + dvec[2] * slope_len * 0.5 + nvec[2] * 0.035
            add_box(mb, (px, py, pz), (0.075, 0.055, slope_len * 0.94), ROOF, rot=rotd)
    # 屋脊筒瓦（长条 + 10 道瓦节）
    add_cyl(mb, (-4.50, RIDGE_Y - 0.03, RIDGE_Z), (4.50, RIDGE_Y - 0.03, RIDGE_Z), 0.135, 0.135, ROOF, seg=8)
    for k in range(10):
        rx = -4.0 + k * 0.89
        add_cyl(mb, (rx - 0.035, RIDGE_Y - 0.03, RIDGE_Z), (rx + 0.035, RIDGE_Y - 0.03, RIDGE_Z),
                0.17, 0.17, ROOF, seg=8, caps=False)
    # 檐沟 + 落水管
    GUT_Y = EAVE_Y_TOP - 0.15
    add_cyl(mb, (-4.42, GUT_Y, EAVE_Z + 0.10), (4.42, GUT_Y, EAVE_Z + 0.10), 0.075, 0.075, IR, seg=8)
    add_cyl(mb, (-4.42, GUT_Y, EAVE_BACK_Z - 0.10), (4.42, GUT_Y, EAVE_BACK_Z - 0.10), 0.075, 0.075, IR, seg=8)
    for (dx, dz) in ((4.20, EAVE_Z + 0.10), (-4.20, EAVE_BACK_Z - 0.10)):
        add_cyl(mb, (dx, GUT_Y - 0.02, dz), (dx, 0.24, dz), 0.05, 0.05, IR, seg=6)
        add_cyl(mb, (dx, GUT_Y, dz - (0.16 if dz > 0 else -0.16)), (dx, GUT_Y, dz), 0.05, 0.05, IR, seg=6)
        add_cyl(mb, (dx, 0.24, dz), (dx, 0.10, dz + (0.12 if dz > 0 else -0.12)), 0.05, 0.05, IR, seg=6)

    # ---------------- 6.6 石砌烟囱 + 陶罐 ----------------
    CHX, CHZ = 2.35, -1.75
    add_box(mb, (CHX, 5.72, CHZ), (0.62, 2.60, 0.62), CH, bevel=0.04)
    add_box(mb, (CHX, 4.92, CHZ), (0.80, 0.16, 0.80), IR)
    for yy in (5.45, 6.05, 6.55):
        add_box(mb, (CHX, yy, CHZ), (0.67, 0.045, 0.67), SD)
    add_box(mb, (CHX, 7.07, CHZ), (0.82, 0.18, 0.82), SD, bevel=0.03)
    for dx in (-0.18, 0.18):
        add_lathe(mb, [(0.11, 7.15), (0.12, 7.42), (0.155, 7.52), (0.15, 7.60), (0.11, 7.60)], CHPOT,
                  seg=10, center=(CHX + dx, 0, CHZ), smooth=True)

    # ---------------- 6.7 通用窗（木窗套 + 暖光玻璃 + 窗帘 + 窗棂 + 窗台/窗楣 + 百叶 + 花箱） ----------------
    def window(sx, sy, sz, facing, w, h, shutters=True, flowerbox=False, attic=False):
        rot = {0: 0.0, 1: math.pi / 2, 2: math.pi, 3: -math.pi / 2}[facing]
        xf = Matrix.Translation((sx, sy, sz)) @ Matrix.Rotation(rot, 4, 'Y')
        add_box(mb, (0, 0, 0.012), (w + 0.28, h + 0.28, 0.045), WOOD, xf=xf)       # 木窗套
        add_box(mb, (0, 0, 0.040), (w, h, 0.035), WN, xf=xf)                       # 暖光玻璃
        for dx in (-1, 1):                                                         # 窗帘
            add_box(mb, (dx * (w * 0.5 - 0.09), h * 0.20, 0.052), (0.16, h * 0.50, 0.02), CU, xf=xf)
        add_box(mb, (0, 0.05, 0.066), (0.045, h, 0.045), WOOD, xf=xf)              # 竖窗棂
        add_box(mb, (0, 0.0, 0.066), (w, 0.045, 0.045), WOOD, xf=xf)               # 横窗棂
        for dy in (1, -1):
            add_box(mb, (0, dy * (h / 2 + 0.05), 0.058), (w + 0.20, 0.10, 0.085), WOOD, xf=xf)
        for dx in (1, -1):
            add_box(mb, (dx * (w / 2 + 0.05), 0, 0.058), (0.10, h + 0.02, 0.085), WOOD, xf=xf)
        add_box(mb, (0, -h / 2 - 0.13, 0.095), (w + 0.38, 0.085, 0.21), WOOD, xf=xf)   # 窗台
        add_box(mb, (0, h / 2 + 0.13, 0.045), (w + 0.36, 0.11, 0.14), WOOD, xf=xf)      # 窗楣
        if shutters:
            for dx in (1, -1):
                ox = dx * (w / 2 + w * 0.22 + 0.12)
                add_box(mb, (ox, 0, 0.052), (w * 0.44, h + 0.05, 0.045), TEAL, xf=xf)
                for ly in (-0.28, 0.0, 0.28):
                    add_box(mb, (ox, ly * h, 0.078), (w * 0.34, 0.04, 0.025), WOOD, xf=xf)
                for hy in (-0.32, 0.32):
                    add_box(mb, (dx * (w * 0.44), hy * h + 0.0, 0.075), (0.10, 0.035, 0.03), IR, xf=xf)
        if flowerbox:
            fb_y = -h / 2 - 0.36
            add_box(mb, (0, fb_y, 0.22), (w + 0.14, 0.22, 0.26), WOOD, xf=xf)
            add_box(mb, (0, fb_y + 0.11, 0.22), (w + 0.06, 0.04, 0.20), SOIL, xf=xf)
            n = 4
            for k in range(n):
                fx = -w / 2 + 0.13 + k * (w - 0.26) / (n - 1)
                add_box(mb, (fx, fb_y + 0.25, 0.23), (0.025, 0.18, 0.025), LEAF, xf=xf)
                add_sphere(mb, (fx, fb_y + 0.39, 0.25), 0.072, FR if k % 2 == 0 else FY,
                           seg=6, rings=3, scale=(1.0, 0.85, 1.0), xf=xf)
                for ld in (-1, 1):
                    add_box(mb, (fx + ld * 0.08, fb_y + 0.29, 0.22), (0.11, 0.035, 0.06), LEAF,
                            rot=(0, 0, ld * 0.5), xf=xf)

    # 正面（+Z）：门廊内右窗 W1（带花箱）、门廊外左窗 W2（带花箱）、门廊外右窗 W3
    window(0.98, 1.86, ZF, 0, 0.90, 1.0, shutters=True, flowerbox=True)
    window(-2.82, 1.86, ZF, 0, 0.94, 1.0, shutters=True, flowerbox=True)
    window(3.00, 1.86, ZF, 0, 0.90, 1.0, shutters=True)
    # 两侧山墙（±X）：各 2 扇
    for sx in (1.0, -1.0):
        window(sx * XW, 1.92, -1.50, 1 if sx > 0 else 3, 0.90, 1.0, shutters=True)
        window(sx * XW, 1.92, 0.95, 1 if sx > 0 else 3, 0.90, 1.0, shutters=True)
    # 背面（-Z）：2 扇
    window(-2.15, 1.92, ZB, 2, 0.92, 1.0, shutters=True)
    window(1.30, 1.92, ZB, 2, 0.92, 1.0, shutters=True)
    # 山墙老虎窗（无百叶）
    window(4.04, 4.72, RIDGE_Z, 1, 0.46, 0.50, shutters=False, attic=True)
    window(-4.04, 4.72, RIDGE_Z, 3, 0.46, 0.50, shutters=False, attic=True)

    # ---------------- 6.8 正门（青绿木门 + 门套 + 扇形亮子 + 门牌/把手/信箱口/门环） ----------------
    DX = -0.65
    # 门套侧板与顶板
    for sx in (1.0, -1.0):
        add_box(mb, (DX + sx * 0.565, 1.47, ZF + 0.045), (0.135, 2.10, 0.17), WOOD)
    add_box(mb, (DX, 2.445, ZF + 0.045), (1.26, 0.13, 0.17), WOOD)
    # 扇形亮子（暖光 + 3 根放射窗棂）
    add_box(mb, (DX, 2.60, ZF + 0.02), (0.98, 0.16, 0.04), WN)
    for k in (-1, 0, 1):
        add_box(mb, (DX + k * 0.30, 2.60, ZF + 0.045), (0.045, 0.16, 0.035), WOOD)
        add_box(mb, (DX, 2.60 + k * 0.05, ZF + 0.048), (0.96, 0.03, 0.03), WOOD)
    # 门楣过梁（石）+ 拱心石
    add_box(mb, (DX, 2.77, ZF + 0.07), (1.48, 0.18, 0.24), ST, bevel=0.03)
    add_box(mb, (DX, 2.78, ZF + 0.10), (0.28, 0.24, 0.26), SD, bevel=0.03)
    # 门扇 + 上下浮雕门板
    add_box(mb, (DX, 1.40, ZF + 0.055), (0.94, 1.96, 0.085), TEAL, bevel=0.02)
    for py in (1.00, 1.80):
        add_box(mb, (DX, py, ZF + 0.10), (0.66, 0.72, 0.036), TEAL, bevel=0.025)
    # 黄铜把手/锁板/信箱口/门牌/门环
    add_box(mb, (DX + 0.36, 1.40, ZF + 0.115), (0.085, 0.22, 0.02), BR)
    add_sphere(mb, (DX + 0.36, 1.40, ZF + 0.15), 0.055, BR, seg=8, rings=4)
    add_box(mb, (DX, 1.72, ZF + 0.11), (0.34, 0.055, 0.03), BR)
    add_box(mb, (DX, 2.02, ZF + 0.10), (0.44, 0.045, 0.025), MD)
    add_box(mb, (DX, 2.26, ZF + 0.105), (0.26, 0.15, 0.03), WALL)
    add_torus(mb, (DX, 2.02, ZF + 0.135), 0.055, 0.015, BR, seg_major=10, seg_minor=4, axis=(0, 0, 1))
    # 门槛石
    add_box(mb, (DX, 0.44, ZF + 0.12), (1.18, 0.10, 0.36), ST)

    # ---------------- 6.9 斜撑木门廊（甲板、柱、梁、斜撑、瓦顶、栏杆、台阶、长椅、壁灯） ----------------
    PX = 1.93          # 门廊半宽
    PZ0, PZ1 = ZF, 4.66
    DECK = 0.42
    add_box(mb, (0, 0.18, 3.68), (3.86, 0.36, 1.96), ST, bevel=0.03)         # 石基
    for k in range(6):                                                       # 甲板木板
        px = -1.59 + k * 0.636
        add_box(mb, (px, 0.377, 3.68), (0.62, 0.085, 1.92), WOOD)
    add_box(mb, (0, 0.35, 4.66), (3.92, 0.14, 0.08), WOOD)
    for sx in (1.0, -1.0):
        add_box(mb, (sx * 1.925, 0.35, 3.70), (0.08, 0.15, 1.98), WOOD)
    # 台阶 2 级
    add_box(mb, (DX, 0.22, 4.74), (1.58, 0.16, 0.44), ST, bevel=0.02)
    add_box(mb, (DX, 0.07, 5.00), (1.58, 0.14, 0.44), ST, bevel=0.02)
    # 立柱 ×4（前柱顶 y≈2.33，后柱顶 y≈2.84，托住单坡门廊顶）
    for sx in (1.0, -1.0):
        add_box(mb, (sx * 1.80, 1.375, 4.50), (0.15, 1.91, 0.15), WOOD, bevel=0.02)
        add_box(mb, (sx * 1.80, 1.63, 2.95), (0.15, 2.42, 0.15), WOOD, bevel=0.02)
    # 前横梁 + 侧斜梁 + 斜撑 ×4
    add_box(mb, (0, 2.36, 4.50), (3.92, 0.17, 0.15), WOOD, bevel=0.02)
    for sx in (1.0, -1.0):
        add_bar(mb, (sx * 1.80, 2.90, 2.80), (sx * 1.80, 2.35, 4.50), 0.14, 0.15, WOOD)
        add_bar(mb, (sx * 1.80, 1.62, 4.50), (sx * 1.34, 2.30, 4.50), 0.10, 0.09, WOOD)
        add_bar(mb, (sx * 1.80, 1.60, 4.50), (sx * 1.80, 2.25, 3.98), 0.10, 0.09, WOOD)
    # 门廊瓦顶（单坡，在正檐下收口）
    beta = math.atan2(0.70, 2.10)
    sn, cs = math.sin(beta), math.cos(beta)
    p_ridge = (0.0, 3.06, 2.68)
    p_dvec = (0.0, -sn, cs)
    p_norm = (0.0, cs, sn)
    p_len = 2.2136
    proof_mid = (0.0, p_ridge[1] + p_dvec[1] * p_len * 0.5, p_ridge[2] + p_dvec[2] * p_len * 0.5)
    add_box(mb, (0, proof_mid[1] - 0.06 * cs, proof_mid[2] - 0.06 * sn),
            (4.34, 0.12, 2.30), ROOF, rot=(beta, 0, 0))
    for d in (0.45, 1.05, 1.65):
        py = p_ridge[1] + p_dvec[1] * d + p_norm[1] * 0.028
        pz = p_ridge[2] + p_dvec[2] * d + p_norm[2] * 0.028
        add_box(mb, (0, py, pz), (4.30, 0.045, 0.07), ROOF, rot=(beta, 0, 0))
    for rx in (-1.85, -1.23, -0.62, 0.0, 0.62, 1.23, 1.85):
        add_box(mb, (rx, proof_mid[1] + p_norm[1] * 0.030, proof_mid[2] + p_norm[2] * 0.030),
                (0.075, 0.05, 2.12), ROOF, rot=(beta, 0, 0))
    add_box(mb, (0, 2.30, 4.80), (4.40, 0.17, 0.07), WOOD)
    for sx in (1.0, -1.0):
        add_box(mb, (sx * 2.17, proof_mid[1] + 0.005, proof_mid[2]), (0.075, 0.20, 2.10), WOOD, rot=(beta, 0, 0))
    # 门廊栏杆（两侧 + 正面前右段）
    for sx in (1.0, -1.0):
        add_box(mb, (sx * 1.80, 1.28, 3.62), (0.10, 0.10, 1.52), WOOD)
        add_box(mb, (sx * 1.80, 0.60, 3.62), (0.085, 0.085, 1.52), WOOD)
        for bz in (2.98, 3.30, 3.62, 3.94, 4.26):
            add_box(mb, (sx * 1.80, 0.94, bz), (0.065, 0.58, 0.065), WOOD)
    add_box(mb, (1.12, 1.28, 4.50), (1.40, 0.10, 0.10), WOOD)
    add_box(mb, (1.12, 0.60, 4.50), (1.40, 0.085, 0.085), WOOD)
    for bx_ in (0.62, 0.96, 1.30, 1.64):
        add_box(mb, (bx_, 0.94, 4.50), (0.065, 0.58, 0.065), WOOD)
    # 长椅（门廊右侧外墙下、W3 正窗下方，落地摆放 y=0）
    BX, BZ = 3.00, 3.04
    add_box(mb, (BX, 0.46, BZ), (1.14, 0.07, 0.42), WOOD)
    add_box(mb, (BX, 0.74, BZ - 0.22), (1.14, 0.46, 0.07), WOOD, rot=(-0.14, 0, 0))
    for lx in (BX - 0.52, BX + 0.52):
        for lz in (BZ - 0.14, BZ + 0.16):
            add_box(mb, (lx, 0.24, lz), (0.07, 0.44, 0.07), WOOD)
        add_box(mb, (lx, 0.66, BZ), (0.07, 0.06, 0.44), WOOD)
    # 壁灯（门右侧）
    add_box(mb, (0.30, 2.58, ZF + 0.10), (0.045, 0.045, 0.20), IR)
    add_box(mb, (0.30, 2.48, ZF + 0.205), (0.05, 0.24, 0.05), IR)
    add_lathe(mb, [(0.055, 2.24), (0.115, 2.27), (0.115, 2.31)], IR, seg=6,
              center=(0.30, 0, ZF + 0.25), smooth=False, cap_start=True)
    add_lathe(mb, [(0.08, 2.31), (0.105, 2.36), (0.09, 2.46), (0.055, 2.50)], WN, seg=6,
              center=(0.30, 0, ZF + 0.25), smooth=False, cap_start=True, cap_end=True)
    add_lathe(mb, [(0.13, 2.50), (0.02, 2.62)], IR, seg=6, center=(0.30, 0, ZF + 0.25), smooth=False)

    # ---------------- 6.10 小品：陶盆花、水桶、门前石径 ----------------
    def pot_flower(px, pz, bloom=FR):
        add_lathe(mb, [(0.14, 0.0), (0.170, 0.05), (0.205, 0.25), (0.22, 0.30), (0.22, 0.33), (0.17, 0.33)],
                  POT, seg=8, center=(px, 0, pz), cap_start=True, cap_end=False)
        add_cyl(mb, (px, 0.30, pz), (px, 0.325, pz), 0.175, 0.175, SOIL, seg=8, caps=True)
        add_box(mb, (px, 0.44, pz), (0.028, 0.26, 0.028), LEAF)
        for ld in (-1, 1):
            add_box(mb, (px + ld * 0.08, 0.42, pz + 0.02), (0.12, 0.035, 0.065), LEAF, rot=(0, 0, ld * 0.55))
            add_box(mb, (px, 0.40, pz + ld * 0.08), (0.065, 0.035, 0.12), LEAF, rot=(ld * 0.55, 0, 0))
        add_sphere(mb, (px, 0.60, pz), 0.085, bloom, seg=7, rings=4, scale=(1, 0.8, 1))
        add_sphere(mb, (px + 0.13, 0.54, pz - 0.05), 0.06, FY if bloom == FR else FR, seg=6, rings=3)

    pot_flower(-1.45, 4.92, FR)
    pot_flower(0.55, 4.98, FY)
    # 水桶（门廊右前地面，金属桶 + 提环）
    add_lathe(mb, [(0.16, 0.0), (0.20, 0.30), (0.205, 0.33), (0.18, 0.33)], MD, seg=8,
              center=(2.20, 0, 3.90), cap_start=True, cap_end=False, smooth=False)
    add_lathe(mb, [(0.175, 0.24), (0.19, 0.26), (0.185, 0.29)], BR, seg=8, center=(2.20, 0, 3.90), smooth=False)
    add_torus(mb, (2.20, 0.35, 3.90), 0.19, 0.018, MD, seg_major=10, seg_minor=4)
    # 门前石径 3 块
    for (px, pz, pr) in ((-0.55, 5.65, 0.32), (-0.28, 6.35, 0.29), (-0.72, 6.98, 0.27)):
        add_cyl(mb, (px, 0.015, pz), (px, 0.06, pz), pr, pr * 0.93, ST, seg=8, smooth=False)

    root = build_object('SM_Cottage', mb, uv_scale=0.6,
                        extras={'asset': 'SM_Cottage', 'source': 'Blender 4.5.3 build_landmarks.py',
                                'units': 'meters', 'front_axis': '+Z', 'uv_tiling': 'pbr_roof/pbr_stone',
                                'ridge_y': RIDGE_Y, 'porch_depth': PZ1 - PZ0})
    return [root]


# ============================================================================
# 7. SM_CoasterTrack + SM_CoasterCar — 海湾过山车轨道模块 + 复古小车（同一 glb 内两个根节点）
#    模块：原点在中心地面 y=0，沿 +X 长 10m（x -5..5），轨道中心线 y=3.20，轨距 0.90（z=±0.45）
#    立柱柱脚延伸到 y=-4.0（嵌入起伏草坡）；车厢与模块同局部坐标，轮底 y≈3.25
# ============================================================================
def build_coaster():
    mb = MB('SM_CoasterTrack')
    mc = MB('SM_CoasterCar')
    CB, CS, CW, CD = 'M_CoasterBlue', 'M_CoasterSteel', 'M_CoasterWood', 'M_CoasterDark'
    CC, CR, CT = 'M_CoasterCream', 'M_CoasterRed', 'M_CoasterTeal'
    WN, BR, MD = 'M_WindowWarm', 'M_Brass', 'M_CoasterDark'
    GY, GZ, FOOT_Y = 3.20, 0.45, -4.00

    # ======================= 7.1 轨道模块（减面版：≤2,400 tris；保留双管轨 + 10 根横梁 + 两侧落地 A/V 支架 + 斜撑 + 拱形桁架） =======================
    # 双圆管轨（+X 贯穿，端面平齐 ±5） + 端部钢箍
    for sz in (1.0, -1.0):
        add_cyl(mb, (-5.0, GY, sz * GZ), (5.0, GY, sz * GZ), 0.10, 0.10, CB, seg=10, caps=True)
        add_cyl(mb, (-4.96, GY, sz * GZ), (-4.88, GY, sz * GZ), 0.125, 0.125, CS, seg=6, caps=False)
        add_cyl(mb, (4.88, GY, sz * GZ), (4.96, GY, sz * GZ), 0.125, 0.125, CS, seg=6, caps=False)
    # 中央箱形主梁 + 上下钢翼缘 + 3 对加劲肋 + 端部封板
    add_box(mb, (0, 2.92, 0.0), (10.0, 0.28, 0.34), CB, bevel=0.03)
    add_box(mb, (0, 3.065, 0.0), (9.98, 0.045, 0.44), CS)
    add_box(mb, (0, 2.775, 0.0), (9.98, 0.045, 0.44), CS)
    for rx in (-3.2, 0.0, 3.2):
        for sz in (1.0, -1.0):
            add_box(mb, (rx, 2.92, sz * 0.185), (0.055, 0.23, 0.045), CS)
    for sx in (1.0, -1.0):
        add_box(mb, (sx * 4.965, 2.92, 0.0), (0.07, 0.40, 0.44), CS)

    # 横梁/枕木 10 根（暖木色，避开支架鞍座；保留钢轨扣件与主梁连接底板）
    for tx in (-4.45, -3.65, -2.55, -1.65, -0.75, 0.75, 1.65, 2.55, 3.65, 4.45):
        add_box(mb, (tx, 3.12, 0.0), (0.18, 0.10, 1.30), CW)
        for sz in (1.0, -1.0):
            add_box(mb, (tx, 3.135, sz * GZ), (0.16, 0.13, 0.20), CS)
        add_box(mb, (tx, 3.065, 0.0), (0.24, 0.035, 0.52), CS)

    # 两侧扶手/护栏：立柱 7×2 + 顶管 + 中管 + 每侧 3 根斜撑
    for sz in (1.0, -1.0):
        for px in (-4.8, -3.2, -1.6, 0.0, 1.6, 3.2, 4.8):
            add_cyl(mb, (px, 3.16, sz * 0.66), (px, 4.00, sz * 0.66), 0.038, 0.032, CS, seg=5, caps=False)
        add_cyl(mb, (-5.0, 4.00, sz * 0.66), (5.0, 4.00, sz * 0.66), 0.050, 0.050, CB, seg=6, caps=True)
        add_cyl(mb, (-4.9, 3.60, sz * 0.66), (4.9, 3.60, sz * 0.66), 0.032, 0.032, CS, seg=5, caps=True)
        for px in (-3.2, 0.0, 3.2):
            add_bar(mb, (px, 3.60, sz * 0.66), (px + 0.24, 3.96, sz * 0.66), 0.038, 0.038, CS)

    # A 形落地支架 ×2（x=±3.2）：实体斜腿 + 2 道横梁 + X 斜撑 + 中柱 + 鞍座 + 柱脚板/加劲板
    for sx in (1.0, -1.0):
        ax = sx * 3.2
        add_box(mb, (ax, 2.80, 0.0), (0.40, 0.16, 0.90), CS)
        add_box(mb, (ax, 2.71, 0.0), (0.26, 0.10, 0.54), CB)
        for sz in (1.0, -1.0):
            add_cyl(mb, (ax, 2.78, sz * 0.20), (ax, FOOT_Y + 0.05, sz * 1.72), 0.105, 0.095, CB, seg=8, caps=True)
            add_box(mb, (ax, -3.94, sz * 1.72), (0.52, 0.12, 0.52), CS)
            add_box(mb, (ax, -3.74, sz * 1.66), (0.24, 0.22, 0.26), CS)
            add_cyl(mb, (ax, 0.67, sz * 0.692), (ax, 0.53, sz * 0.725), 0.125, 0.125, CS, seg=6, caps=False)
        add_bar(mb, (ax, 0.60, -0.76), (ax, 0.60, 0.76), 0.13, 0.15, CS)
        add_bar(mb, (ax, -1.80, -1.26), (ax, -1.80, 1.26), 0.12, 0.14, CB)
        add_cyl(mb, (ax, -1.78, -1.17), (ax, 0.58, 0.66), 0.048, 0.048, CS, seg=5, caps=False)
        add_cyl(mb, (ax, -1.78, 1.17), (ax, 0.58, -0.66), 0.048, 0.048, CS, seg=5, caps=False)
        add_cyl(mb, (ax, 0.58, 0.0), (ax, 2.72, 0.0), 0.070, 0.070, CS, seg=5, caps=False)

    # V 形端支架 ×2（x=±4.68）：实体斜腿收于顶部鞍座 + 2 道横梁 + 柱脚板/加劲板
    for sx in (1.0, -1.0):
        vx = sx * 4.68
        add_box(mb, (vx, 2.80, 0.0), (0.34, 0.16, 0.62), CS)
        add_box(mb, (vx, 2.71, 0.0), (0.24, 0.10, 0.40), CB)
        for sz in (1.0, -1.0):
            add_cyl(mb, (vx, 2.76, sz * 0.10), (vx, FOOT_Y + 0.05, sz * 1.28), 0.10, 0.09, CB, seg=8, caps=True)
            add_box(mb, (vx, -3.94, sz * 1.28), (0.46, 0.12, 0.46), CS)
            add_box(mb, (vx, -3.74, sz * 1.24), (0.22, 0.20, 0.24), CS)
        add_bar(mb, (vx, 0.90, -0.54), (vx, 0.90, 0.54), 0.11, 0.13, CS)
        add_bar(mb, (vx, -1.60, -0.99), (vx, -1.60, 0.99), 0.10, 0.12, CB)

    # 纵向联结（A 架 ↔ V 架）：两侧上下各 1 根
    for sx in (1.0, -1.0):
        for sz in (1.0, -1.0):
            add_cyl(mb, (sx * 3.14, 2.56, sz * 0.27), (sx * 4.72, 2.56, sz * 0.20), 0.06, 0.06, CS, seg=5, caps=False)
            add_cyl(mb, (sx * 3.15, 0.56, sz * 0.75), (sx * 4.72, -0.80, sz * 0.73), 0.055, 0.055, CS, seg=5, caps=False)

    # 主梁下方拱形桁架 + 吊柱（中央 6.4m 跨不悬空）
    for sz in (1.0, -1.0):
        z = sz * 0.14
        apts = [(-3.2, 2.64), (-1.6, 2.10), (0.0, 1.80), (1.6, 2.10), (3.2, 2.64)]
        for (x0, y0), (x1, y1) in zip(apts, apts[1:]):
            add_cyl(mb, (x0, y0, z), (x1, y1, z), 0.07, 0.07, CB, seg=6, caps=False)
        for (hx, hy) in ((-2.4, 2.37), (-1.2, 2.025), (0.0, 1.80), (1.2, 2.025), (2.4, 2.37)):
            add_cyl(mb, (hx, hy, z), (hx, 2.77, z), 0.042, 0.042, CS, seg=4, caps=False)

    # 端部小灯（V 架顶部，复古黄铜灯 + 暖光，给轨道端头一点趣味）
    add_box(mb, (-4.68, 2.88, 0.0), (0.16, 0.05, 0.16), BR)
    add_cyl(mb, (-4.68, 2.90, 0.0), (-4.68, 3.00, 0.0), 0.035, 0.03, BR, seg=5, caps=False)
    add_lathe(mb, [(0.06, 2.98), (0.11, 3.02), (0.10, 3.15), (0.05, 3.19)], WN, seg=6,
              center=(-4.68, 0, 0.0), smooth=False, cap_start=True, cap_end=True)
    add_lathe(mb, [(0.13, 3.19), (0.02, 3.29)], BR, seg=6, center=(-4.68, 0, 0.0), smooth=False)

    # ======================= 7.2 复古小车 SM_CoasterCar（与模块同局部坐标，轮底 y≈3.25） =======================
    WB = 3.25            # 轮底（落在轨顶 3.30 / 中心线 3.20 之间）
    WCY = WB + 0.15      # 轮心 y=3.40
    # 底架 + 圆润车体
    add_box(mc, (0, 3.55, 0.0), (2.10, 0.12, 0.84), CD, bevel=0.04)
    add_box(mc, (0, 3.77, 0.0), (2.04, 0.36, 0.92), CC, bevel=0.09, seg=2)
    add_box(mc, (0, 3.955, 0.0), (2.06, 0.075, 0.945), CR, bevel=0.02)
    add_box(mc, (0, 3.47, 0.0), (1.90, 0.05, 0.70), CS)
    # 青蓝侧板 + 红细线 + 侧踏板
    for sz in (1.0, -1.0):
        add_box(mc, (0.12, 3.82, sz * 0.472), (1.30, 0.19, 0.035), CT)
        add_box(mc, (0.12, 3.82, sz * 0.492), (1.32, 0.035, 0.02), CR)
        add_box(mc, (0.12, 3.60, sz * 0.50), (1.00, 0.045, 0.07), CS)
    # 前机盖/仪表台 + 红格栅条
    add_box(mc, (0.72, 4.02, 0.0), (0.24, 0.28, 0.84), CC, bevel=0.05)
    add_box(mc, (0.90, 3.87, 0.0), (0.36, 0.28, 0.78), CC, bevel=0.10, seg=2)
    add_box(mc, (1.075, 3.83, 0.0), (0.055, 0.10, 0.60), CT)
    # 黄铜车灯 ×2 + 暖光镜片 + 车标
    for sz in (1.0, -1.0):
        add_cyl(mc, (1.08, 3.93, sz * 0.27), (1.14, 3.93, sz * 0.27), 0.085, 0.085, BR, seg=10, caps=True)
        add_cyl(mc, (1.14, 3.93, sz * 0.27), (1.155, 3.93, sz * 0.27), 0.068, 0.060, WN, seg=10, caps=True)
    add_sphere(mc, (1.10, 3.86, 0.0), 0.05, BR, seg=6, rings=3)
    # 前后保险杠
    add_bar(mc, (1.15, 3.63, -0.42), (1.15, 3.63, 0.42), 0.065, 0.055, CS)
    add_bar(mc, (-1.14, 3.63, -0.42), (-1.14, 3.63, 0.42), 0.065, 0.055, CS)
    for sx in (1.08, -1.07):
        for sz in (0.28, -0.28):
            add_box(mc, (sx, 3.62, sz), (0.12, 0.05, 0.05), CS)
    # 两排长椅（奶油座垫 + 红色靠背 + 黄铜靠背压条）
    for rowx in (0.14, -0.42):
        add_box(mc, (rowx, 4.02, 0.0), (0.46, 0.10, 0.72), CC, bevel=0.03)
        add_box(mc, (rowx, 4.08, 0.0), (0.42, 0.07, 0.68), CR, bevel=0.03)
    for bx in (-0.14, -0.70):
        add_box(mc, (bx, 4.24, 0.0), (0.10, 0.38, 0.70), CR, bevel=0.04)
        add_box(mc, (bx, 4.43, 0.0), (0.08, 0.06, 0.72), BR)
    # 顶棚：黄铜立柱 ×4 + 顶框 + 奶油顶 + 红边 + 流苏 + 顶珠
    for sx in (0.74, -0.72):
        for sz in (0.40, -0.40):
            add_cyl(mc, (sx, 3.98, sz), (sx, 4.62, sz), 0.030, 0.030, BR, seg=6, caps=False)
    for sz in (0.40, -0.40):
        add_bar(mc, (-0.76, 4.63, sz), (0.78, 4.63, sz), 0.055, 0.06, BR)
    for sx in (0.75, -0.73):
        add_bar(mc, (sx, 4.63, -0.42), (sx, 4.63, 0.42), 0.055, 0.06, BR)
    add_box(mc, (0.01, 4.69, 0.0), (1.82, 0.07, 0.98), CC, bevel=0.05, seg=2)
    for sz in (1.0, -1.0):
        add_box(mc, (0.01, 4.662, sz * 0.49), (1.84, 0.065, 0.045), CR)
    for sx in (0.92, -0.90):
        add_box(mc, (sx, 4.662, 0.0), (0.045, 0.065, 0.98), CR)
    add_box(mc, (0.01, 4.715, 0.0), (0.10, 0.03, 0.76), CR)
    add_sphere(mc, (0.01, 4.775, 0.0), 0.07, BR, seg=8, rings=4)
    # 前挡风框（黄铜）
    for sz in (0.39, -0.39):
        add_cyl(mc, (0.57, 4.00, sz), (0.57, 4.48, sz), 0.028, 0.024, BR, seg=6, caps=False)
    add_bar(mc, (0.57, 4.48, -0.40), (0.57, 4.48, 0.40), 0.045, 0.05, BR)
    # 四轮（黑胎 + 红轮辐盘 + 黄铜轮毂）+ 车轴
    for wx in (0.68, -0.68):
        for sz in (1.0, -1.0):
            cz = sz * 0.47
            add_cyl(mc, (wx, WCY, cz - 0.05), (wx, WCY, cz + 0.05), 0.15, 0.15, CD, seg=12, caps=True)
            zf = cz + sz * 0.05
            add_cyl(mc, (wx, WCY, cz + sz * 0.03), (wx, WCY, zf + sz * 0.028), 0.108, 0.108, CR, seg=10, caps=True)
            add_cyl(mc, (wx, WCY, cz + sz * 0.04), (wx, WCY, cz + sz * 0.105), 0.05, 0.04, BR, seg=6, caps=True)
            for k in range(4):
                ang = TAU * k / 4 + 0.35
                rr = 0.062
                add_box(mc, (wx + rr * math.cos(ang), WCY + rr * math.sin(ang), zf + sz * 0.032),
                        (0.05, 0.03, 0.02), CR, rot=(0, 0, ang))
        add_cyl(mc, (wx, WCY, -0.455), (wx, WCY, 0.455), 0.035, 0.035, MD, seg=6, caps=False)
    # 侧扶手 + 后旗杆 + 三角小旗
    for sz in (1.0, -1.0):
        add_cyl(mc, (-0.56, 4.02, sz * 0.455), (0.42, 4.02, sz * 0.455), 0.02, 0.02, BR, seg=5, caps=False)
    add_cyl(mc, (-0.90, 4.0, -0.44), (-0.90, 4.95, -0.45), 0.022, 0.016, BR, seg=5)
    add_sphere(mc, (-0.90, 4.97, -0.45), 0.032, BR, seg=5, rings=3)
    add_prism_x(mc, [(-0.47, 4.92), (-0.86, 4.82), (-0.47, 4.70)], -0.93, -0.90, CR)

    track = build_object('SM_CoasterTrack', mb, uv_scale=0.7,
                         extras={'asset': 'SM_CoasterTrack', 'source': 'Blender 4.5.3 build_landmarks.py',
                                 'units': 'meters', 'module_length': 10.0, 'module_axis': '+X',
                                 'rail_center_y': GY, 'rail_top_y': 3.30, 'rail_gauge': 0.90,
                                 'feet_bottom_y': FOOT_Y})
    car = build_object('SM_CoasterCar', mc, uv_scale=1.0,
                       extras={'asset': 'SM_CoasterCar', 'source': 'Blender 4.5.3 build_landmarks.py',
                               'units': 'meters', 'wheel_bottom_y': WB, 'rail_center_y': GY,
                               'rail_top_y': 3.30, 'mounted_center_y': 3.2})
    return [track, car]


# ============================================================================
# 8. 预览渲染（仅用于自检，不保存进 .blend；输出到 /tmp）
# ============================================================================
def render_previews(root_objects):
    t0 = time.time()
    scene = bpy.context.scene
    try:
        scene.render.engine = 'BLENDER_EEVEE_NEXT'
    except Exception:
        scene.render.engine = 'BLENDER_WORKBENCH'
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 900
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.film_transparent = False
    try:
        scene.view_settings.view_transform = 'AgX'
        scene.view_settings.look = 'AgX - Medium High Contrast'
    except Exception:
        pass
    scene.view_settings.exposure = 0.10
    world = bpy.data.worlds.new('R03_PreviewWorld')
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background')
    bg.inputs[0].default_value = (0.36, 0.55, 0.80, 1.0)
    bg.inputs[1].default_value = 0.80
    scene.world = world

    def add_sun(name, dirv, energy, color=(1, 1, 1), angle=0.06):
        ld = bpy.data.lights.new(name, 'SUN')
        ld.energy = energy
        ld.color = color
        ld.angle = angle
        o = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(o)
        o.rotation_euler = Vector(dirv).normalized().to_track_quat('-Z', 'Y').to_euler()
        return o

    add_sun('R03_Key', (0.45, 0.72, -0.62), 3.6, (1.0, 0.96, 0.88))
    add_sun('R03_Fill', (-0.6, 0.5, -0.35), 0.9, (0.75, 0.85, 1.0))
    add_sun('R03_Rim', (-0.2, -0.8, -0.4), 0.6, (1.0, 0.9, 0.8))

    me = bpy.data.meshes.new('R03_Ground')
    me.from_pydata([(-300, -300, 0), (300, -300, 0), (300, 300, 0), (-300, 300, 0)], [], [(0, 1, 2, 3)])
    me.update()
    gmat = bpy.data.materials.new('R03_GroundMat')
    gmat.use_nodes = True
    gb = gmat.node_tree.nodes.get('Principled BSDF')
    gb.inputs['Base Color'].default_value = hex_rgba('cfc3ab')
    gb.inputs['Roughness'].default_value = 0.92
    me.materials.append(gmat)
    ground = bpy.data.objects.new('R03_Ground', me)
    scene.collection.objects.link(ground)

    camd = bpy.data.cameras.new('R03_Cam')
    camd.lens = 35.0
    camd.sensor_width = 36.0
    cam = bpy.data.objects.new('R03_Cam', camd)
    scene.collection.objects.link(cam)
    scene.camera = cam

    def set_ground(color, z=0.0, rough=0.92):
        gb.inputs['Base Color'].default_value = hex_rgba(color)
        gb.inputs['Roughness'].default_value = rough
        ground.location.z = z

    def render(name, pos, target, lens):
        camd.lens = lens
        cam.location = Vector(pos)
        cam.rotation_euler = (Vector(target) - Vector(pos)).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(PREVIEW_DIR, name)
        bpy.ops.render.render(write_still=True)
        print('[preview] wrote %s (%.1fs)' % (scene.render.filepath, time.time() - t0))

    all_roots = [o for roots in root_objects.values() for o in roots]
    LOC0 = {o.name: o.location.copy() for o in all_roots}

    def move(key, dx, dy, dz):
        for o in root_objects[key]:
            o.location = LOC0[o.name] + Vector((dx, dy, dz))

    def reset_places():
        for o in all_roots:
            o.location = LOC0[o.name].copy()

    def isolate(keys):
        names = {o.name for k in keys for o in root_objects[k]}
        for o in all_roots:
            o.hide_render = (o.name not in names)

    # ---- Shot 0: 全部模型排成一行（远眺总览） ----
    reset_places()
    isolate(list(root_objects.keys()))
    move('viaduct', -22, 0, 0)
    move('train', -24, 0, 12.42)
    move('lighthouse', 14, 0, 0)
    move('cottage', 25, 0, 0)
    move('coaster', 38, -2, 4.0)
    set_ground('a9c2ae', 0.0)
    render('r03_preview_overview.png', (-2, -84, 30), (0, 0, 5.5), 30)

    # ---- Shot 1: 石桥 + 蒸汽火车（火车置于桥面轨顶 y=12.42） ----
    reset_places()
    isolate(['viaduct', 'train'])
    move('train', -8.0, 0, 12.42)
    set_ground('2f7f9c', 0.0, 0.18)   # 海面
    render('r03_preview_viaduct_train.png', (13, -31, 14.5), (-4, 0, 9.6), 40)

    # ---- Shot 2: 蒸汽火车单独 3/4 近景 ----
    reset_places()
    isolate(['train'])
    set_ground('cfc3ab', 0.0)
    render('r03_preview_train.png', (10.5, -11.5, 5.6), (0.3, 0, 2.05), 30)

    # ---- Shot 3: 灯塔 ----
    reset_places()
    isolate(['lighthouse'])
    set_ground('b7c9a8', 0.0)
    render('r03_preview_lighthouse.png', (7.5, -29, 10.5), (0.9, 0, 7.2), 35)

    # ---- Shot 4: 小屋 ----
    reset_places()
    isolate(['cottage'])
    set_ground('b7c9a8', 0.0)
    render('r03_preview_cottage.png', (7.8, -19.2, 5.2), (0.0, -0.8, 3.15), 35)

    # ---- Shot 5: 过山车模块 + 车厢（整体抬高 4m，使柱脚落在草坡地面） ----
    reset_places()
    isolate(['coaster'])
    move('coaster', 0, 0, 4.0)
    set_ground('a9c2ae', 0.0)
    render('r03_preview_coaster.png', (6.2, -19.5, 4.6), (0.3, 0, 4.45), 32)
    # 车厢近景
    reset_places()
    isolate(['coaster'])
    move('coaster', 0, 0, 4.0)
    render('r03_preview_coaster_car.png', (2.9, -3.9, 8.55), (0.05, 0.0, 7.95), 42)
    print('[preview] done in %.1fs' % (time.time() - t0))


# ============================================================================
# Main
# ============================================================================
BUILDERS = [
    ('viaduct', build_viaduct, 'SM_Viaduct.glb'),
    ('train', build_train, 'SM_SteamTrain.glb'),
    ('lighthouse', build_lighthouse, 'SM_Lighthouse.glb'),
    ('cottage', build_cottage, 'SM_Cottage.glb'),
    ('coaster', build_coaster, 'SM_CoasterTrack.glb'),
]


def main():
    t_all = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    _MATS.clear()
    _BOX_CACHE.clear()
    os.makedirs(MODELS_DIR, exist_ok=True)
    os.makedirs(BLEND_DIR, exist_ok=True)
    only = {s.strip() for s in os.environ.get('LANDMARKS_ONLY', '').split(',') if s.strip()}
    skip_preview = os.environ.get('LANDMARKS_SKIP_PREVIEW', '') == '1'
    reports = []
    root_objects = {}
    print('=' * 78)
    print('[R03-A] build_landmarks.py  Blender %s  seed=%d' % (bpy.app.version_string, SEED))
    for key, fn, filename in BUILDERS:
        if only and key not in only:
            continue
        t0 = time.time()
        roots = fn()
        tris = sum(len(p.vertices) - 2 for o in roots for p in o.data.polygons)
        path = export_glb(roots, filename)
        dt = time.time() - t0
        r = inspect_glb(path)
        r['build_s'] = dt
        r['builder_tris'] = tris
        reports.append(r)
        print('-' * 78)
        print('[%s] built in %.2fs  builder_tris=%d' % (key, dt, tris))
        print_report(r)
        root_objects[key] = roots
    # 保存 .blend（全部模型在各自局部原点，无默认 Cube）
    if not only:
        bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
        print('-' * 78)
        print('[blend] saved %s (%.2f MB)' % (BLEND_PATH, os.path.getsize(BLEND_PATH) / 1048576.0))
    # 汇总表
    print('=' * 78)
    print('SUMMARY')
    for r in reports:
        bmin, bmax = r['bbox_min'], r['bbox_max']
        print('  %-22s tris=%5d  size=%5.2fMB  bbox X[%.2f,%.2f] Y[%.2f,%.2f] Z[%.2f,%.2f]  mats=%d  nodes=%s' % (
            os.path.basename(r['path']), r['triangles'], r['size'] / 1048576.0,
            bmin[0], bmax[0], bmin[1], bmax[1], bmin[2], bmax[2], len(r['materials']), r['nodes']))
    # 预算校验
    LIMITS = {'SM_Viaduct.glb': 12000, 'SM_SteamTrain.glb': 14000, 'SM_Lighthouse.glb': 6000,
              'SM_Cottage.glb': 10000, 'SM_CoasterTrack.glb': 14000}
    for r in reports:
        lim = LIMITS.get(os.path.basename(r['path']))
        if lim and r['triangles'] > lim:
            print('  !! BUDGET EXCEEDED %s: %d > %d' % (os.path.basename(r['path']), r['triangles'], lim))
    # 额外统计输出（供外部脚本读取）
    if os.environ.get('LANDMARKS_STATS_JSON'):
        with open(os.environ['LANDMARKS_STATS_JSON'], 'w') as f:
            json.dump(reports, f, ensure_ascii=False, indent=2)
    # 预览渲染
    if not skip_preview and not only:
        try:
            render_previews(root_objects)
        except Exception as e:
            import traceback
            traceback.print_exc()
            print('[preview] WARN render failed: %r' % (e,))
    print('[done] total %.2fs' % (time.time() - t_all))


if __name__ == '__main__':
    main()
