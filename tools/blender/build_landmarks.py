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
        (0, 1, 3, 2),  # front (+Z)
        (4, 6, 7, 5),  # back (-Z)
        (0, 1, 5, 4),  # intrados (径向朝内)
        (2, 6, 7, 3),  # extrados (径向朝外)
        (0, 4, 6, 2),  # a0 端面
        (1, 3, 7, 5),  # a1 端面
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
    RAIL, SLEEP, MD, IRON, LAMP = 'M_MetalRail', 'M_WoodSleeper', 'M_MetalDark', 'M_MetalIron', 'M_LampWarm'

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
            faces = [(0, 1, 2, 3)[::-1], (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
            mb.add(verts, faces, mat, False)
        loft(-2.55, 0.9, 1.09, 2.00, 0.99, 1.87, SM)
        loft(0.9, 6.9, 0.99, 1.87, 0.80, 1.80, S)
        # 加厚基础（带倒角） + 台阶压顶
        add_box(mb, (px, -1.95, 0.0), (2.62, 1.32, 4.52), SD, bevel=0.09)
        add_box(mb, (px, -1.24, 0.0), (2.34, 0.16, 4.18), S)
        # 分水尖（前后两侧，三角棱柱）
        tri = [(px - 1.02, 1.72), (px + 1.02, 1.72), (px, 2.50)]
        add_prism_y(mb, tri, -2.42, 1.45, SD)
        tri_b = [(px - 1.02, -1.72), (px + 1.02, -1.72), (px, -2.50)]
        add_prism_y(mb, tri_b, -2.42, 1.45, SD)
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
        gap = math.radians(0.55)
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
        # 桥肩正面浅凹装饰框（石砌感）
        for sz in (1.0, -1.0):
            zc = sz * WALL_Z
            add_box(mb, (sx, 11.26, zc + sz * 0.02), (1.5, 0.30, 0.08), SL)
            add_box(mb, (sx, 10.98, zc + sz * 0.025), (1.1, 0.16, 0.06), SD)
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
    POST_X = [-27.85, -21.6, -14.4, -7.2, 0.0, 7.2, 14.4, 21.6, 27.85]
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
# Main
# ============================================================================
BUILDERS = [
    ('viaduct', build_viaduct, 'SM_Viaduct.glb'),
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
