#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_coastal_island.py  --  R02 轨道：Blender 4.5.3 LTS 海岸地形《光之积木岛》路线 2

单一可复现入口（固定随机种子）：
  /Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/build_coastal_island.py

产出（相对工作区根目录）：
  assets/blend/coastal_island.blend
  apps/web-prototype/public/assets/models/coastal_island.glb
  apps/web-prototype/public/assets/textures/shore_height.png          (512x512 灰度, row0=z-110)
  apps/web-prototype/public/assets/textures/terrain_baked_albedo.jpg   (2048x2048)
  apps/web-prototype/public/assets/textures/terrain_baked_rough.jpg    (2048x2048 灰度)
  apps/web-prototype/public/assets/textures/terrain_baked_normal.jpg   (2048x2048 切线空间法线)
  packages/content/config/island_anchors.json
  apps/web-prototype/public/assets/island_anchors.json

坐标系（Three.js Y-up，米）：
  x ∈ [-110,110] 东正；z ∈ [-110,110] 南正（北 = -z）；y 高度，海面 y=0。
  Blender 内使用 (x, -z, y) 的 Z-up 坐标，经 export_yup=True 导出后与 Three.js 一致。

纯 numpy 部分（高度场 / 锚点定义）不依赖 bpy，可在系统 Python 中 import 做快速自检：
  python3 -c "import importlib.util as u; ..."
"""
import os
import sys
import math
import json
import time
import struct
import subprocess
import tempfile

import numpy as np

try:  # Blender 之外（纯高度场自检）时不导入 bpy
    import bpy
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    HAS_BPY = True
except Exception:  # pragma: no cover
    bpy = None
    Vector = None
    BVHTree = None
    HAS_BPY = False

# --------------------------------------------------------------------------------------------
# 路径 / 常量
# --------------------------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(SCRIPT_DIR))

ASSETS_PUBLIC = os.path.join(ROOT, "apps", "web-prototype", "public", "assets")
RAW_CC0 = os.path.join(ROOT, "assets", "raw_cc0")
PATH_GLB = os.path.join(ASSETS_PUBLIC, "models", "coastal_island.glb")
PATH_BLEND = os.path.join(ROOT, "assets", "blend", "coastal_island.blend")
TEX_DIR = os.path.join(ASSETS_PUBLIC, "textures")
PATH_SHORE = os.path.join(TEX_DIR, "shore_height.png")
PATH_ALBEDO = os.path.join(TEX_DIR, "terrain_baked_albedo.jpg")
PATH_ROUGH = os.path.join(TEX_DIR, "terrain_baked_rough.jpg")
PATH_NORMAL = os.path.join(TEX_DIR, "terrain_baked_normal.jpg")
PATH_ANCHORS_A = os.path.join(ROOT, "packages", "content", "config", "island_anchors.json")
PATH_ANCHORS_B = os.path.join(ASSETS_PUBLIC, "island_anchors.json")
# 系统 Python（含 Pillow）用于烘焙贴图后处理；主入口仍是本 Blender 脚本
SYS_PY = "/Users/lihuiming/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3"
if not os.path.exists(SYS_PY):
    SYS_PY = "python3"

HALF = 110.0
WORLD = 2.0 * HALF
SEA_Y = -6.0
Y_MIN = -6.0
Y_MAX = 26.0
SEED = 20261225

SEA_L = 3.0          # 离岸指数下沉长度 (m)
S_BEACH = 0.26       # 沙滩楔形最大坡度 (≈14.6°)
D_BEACH = 18.0       # 沙滩楔形区宽度 (m)
D_BEACH2 = 30.0      # 沙滩楔形在 D_BEACH..D_BEACH2 间平滑并入内陆地貌 E
D_CLIFF = 2.4        # 岩壁抬升宽度 (m)
RBF_LAM = 0.018      # TPS 平滑项

N_BASE = 320         # 雕刻网格 320×320 quads = 204,800 tris（之后 Decimate 到 48k–56k）
TARGET_SM_TRIS = 52000
N_COLLIDER = 78      # COL_Terrain: 78×78 quads = 12,168 tris
N_FIELD = 1024       # 烘焙用中间场分辨率
N_TEX = 2048         # 烘焙贴图分辨率
N_SHORE = 512

# Three.js 世界平面锚点（x, z）
SPAWN_POPPY = (-38.5, 28.0)
SPAWN_PUPPY = (-35.8, 28.6)
CAMERA_XZ = (-40.8, 33.0)
CAMERA_TARGET_XZ = (-37.6, 26.4)
BUGGY_XZ = (-38.2, 20.6)
COTTAGE_XZ = (16.0, 12.0)
TRAFFIC_XZ = (10.5, 7.5)
SLIDE_START_XZ = (-72.0, 6.0)
COASTER_STATION_XZ = (28.0, 8.0)
LIGHTHOUSE_XZ = (64.0, -52.0)
ABUT_W_XZ = (-8.0, -42.0)
ABUT_E_XZ = (48.0, -42.0)
VIADUCT_DECK_Y = 12.0
VIADUCT_DECK_X0 = -8.0
VIADUCT_DECK_X1 = 48.0
TRAIN_RAIL_Y = 12.35
TRAIN_X0, TRAIN_X1 = -14.0, 54.0

# --------------------------------------------------------------------------------------------
# 海岸线多边形（x, z, wobble_amp）。正方向：西半岛北岸 → 海湾西岸 → 海湾南岸 → 海湾东岸 →
# 海岬 → 陆桥/东岸 → 南岸 → 西南岸 → 西岸。海湾四边 wobble=0（保证桥下水域精确）。
# --------------------------------------------------------------------------------------------
COAST = [
    # 西半岛北岸（海崖）
    (-99, -42, 1.4), (-94, -52, 1.6), (-86, -60, 1.6), (-77, -67, 1.6), (-64, -71, 1.6),
    (-50, -73, 1.6), (-36, -73, 1.6), (-24, -70, 1.4), (-14, -63, 1.2), (-8, -55, 0.5),
    # 海湾西岸（z -55..-28.6），桥台一带精确
    (-5.8, -47, 0.0), (-6.0, -42, 0.0), (-6.4, -36, 0.0), (-5.4, -31, 0.0), (-5.0, -28.6, 0.0),
    # 海湾南岸（暖沙滩）
    (3, -27.2, 0.0), (12, -27.8, 0.0), (21, -27.0, 0.0), (30, -27.3, 0.0), (39, -27.8, 0.0),
    (45.2, -29.8, 0.0),
    # 海湾东岸
    (45.8, -36, 0.0), (46.0, -42, 0.0), (46.0, -48, 0.0),
    # 东侧海岬（岩壁）
    (48.5, -55, 0.6), (53, -62, 1.2), (61, -69, 1.4), (72, -70, 1.4), (82, -65, 1.4),
    (88, -56, 1.4), (87, -46, 1.3), (83, -37, 1.2), (75, -30, 1.0), (66, -25, 0.5),
    # 陆桥/东岸（悬崖段）→ 主陆地东岸
    (64.5, -16, 0.8), (67, -6, 0.8), (71, 6, 1.0), (72, 18, 1.2), (74, 30, 1.4),
    (79, 40, 1.6), (82, 51, 1.6), (80, 61, 1.4), (71, 70, 1.4),
    # 南岸（沙滩）
    (60, 79, 1.4), (47, 88, 1.4), (32, 95, 1.4), (15, 100, 1.4), (-4, 103, 1.4),
    (-25, 104, 1.4), (-46, 103, 1.4), (-66, 100, 1.4),
    # 西南岸
    (-83, 94, 1.6), (-97, 85, 1.6), (-105, 74, 1.6), (-106, 60, 1.6), (-106, 45, 1.4),
    (-105, 30, 1.4), (-103, 16, 1.2),
    # 西岸（北段海崖、z<42 起崖）
    (-100, 4, 1.0), (-97, -12, 1.0), (-97, -26, 1.2), (-98, -34, 1.4),
]

# --------------------------------------------------------------------------------------------
# 路径 / 滑草道 / 过山车环线（x, z 控制点；高度另表）
# --------------------------------------------------------------------------------------------
PATH_XZ = [
    (-48.0, 44.0), (-46.8, 36.0), (-44.5, 29.2), (-43.2, 23.4), (-41.6, 19.6),
    (-43.4, 15.8), (-48.5, 11.8), (-55.0, 8.6), (-61.2, 5.4), (-65.8, 1.8),
    (-68.6, -3.5), (-67.2, -10.0), (-62.0, -15.8), (-54.5, -19.5), (-46.0, -22.0),
    (-37.5, -23.5), (-28.5, -22.0), (-20.0, -17.0), (-11.0, -11.0), (-1.5, -5.2),
    (6.0, 1.0), (10.5, 7.5), (14.0, 10.2), (16.0, 12.0),
]
PATH_H = [15.8, 15.3, 14.7, 14.0, 13.6, 12.6, 11.2, 12.0, 13.1, 14.0, 13.6, 12.2, 10.2,
          8.2, 6.3, 4.8, 4.3, 3.9, 4.2, 4.5, 4.7, 5.2, 5.5, 5.8]
BRANCH_XZ = [(10.5, 7.5), (13.4, 8.3), (16.2, 8.8), (20.5, 9.4), (24.8, 9.25), (28.0, 8.0)]
BRANCH_H = [5.2, 5.35, 5.45, 5.55, 5.65, 5.8]
SLIDE_XZ = [(-72.0, 6.0), (-64.8, -0.8), (-58.0, -6.0), (-51.5, -10.8), (-45.5, -14.8),
            (-40.8, -17.3), (-36.0, -20.2)]
SLIDE_H = [17.9, 14.5, 11.8, 9.3, 7.0, 5.4, 3.7]
COASTER_XZ = [(28.0, 8.0), (34.0, 3.0), (40.0, 5.0), (42.0, 11.0), (39.0, 17.0),
              (32.0, 19.0), (25.0, 16.0), (21.0, 11.0), (23.0, 8.0), (28.0, 8.0)]
COASTER_H = [5.8, 4.6, 4.9, 5.9, 7.2, 7.6, 6.9, 6.0, 5.7, 5.8]

# --------------------------------------------------------------------------------------------
# RBF 高程控制点
#   A_CTRL: (x, z, 实际地表高度)  -> 自动按海岸坡形反算 RBF 内陆地貌值 E，保证该点最终高度=给定值
#   E_CTRL: (x, z, E 内陆地貌值)  -> 近岸沙滩楔形区直接给 E（实际高度 = E * tanh(0.26 d / E)）
# --------------------------------------------------------------------------------------------
A_CTRL = []
for (x, z), h in zip(PATH_XZ, PATH_H):
    A_CTRL.append((x, z, h))
for (x, z), h in zip(BRANCH_XZ, BRANCH_H):
    A_CTRL.append((x, z, h))
for (x, z), h in zip(SLIDE_XZ, SLIDE_H):
    A_CTRL.append((x, z, h))
for (x, z), h in zip(COASTER_XZ[:-1], COASTER_H[:-1]):
    A_CTRL.append((x, z, h))
A_CTRL += [
    # 前景观景草坡 / 出生点 / 相机 / 越野车
    (SPAWN_POPPY[0], SPAWN_POPPY[1], 15.2), (SPAWN_PUPPY[0], SPAWN_PUPPY[1], 14.9),
    (CAMERA_XZ[0], CAMERA_XZ[1], 16.0), (BUGGY_XZ[0], BUGGY_XZ[1], 13.9),
    (-34.0, 33.0, 14.3), (-31.0, 25.0, 12.9), (-29.0, 39.0, 13.8), (-36.0, 42.0, 14.5),
    (-44.0, 40.0, 15.4), (-33.0, 45.0, 13.4), (-26.0, 32.0, 11.9), (-22.0, 23.0, 10.0),
    # 小屋平地（中心 + 环）
    (COTTAGE_XZ[0], COTTAGE_XZ[1], 5.8),
    (13.2, 12.0, 5.74), (18.8, 12.0, 5.82), (16.0, 9.5, 5.72), (16.0, 14.5, 5.86),
    (13.4, 9.2, 5.68), (18.7, 14.7, 5.86),
    # 灯塔台地（中心 + 环）
    (LIGHTHOUSE_XZ[0], LIGHTHOUSE_XZ[1], 12.4),
    (60.5, -52.0, 12.35), (67.5, -52.0, 12.42), (64.0, -55.5, 12.36), (64.0, -48.5, 12.44),
    (61.7, -54.8, 12.32), (66.5, -49.4, 12.42),
    # 桥台陆基（两侧各 12.0m）
    (ABUT_W_XZ[0], ABUT_W_XZ[1], 12.0), (-9.6, -44.2, 12.0), (-9.6, -39.8, 12.0),
    (-8.0, -45.8, 12.3), (-8.0, -38.2, 12.3),
    (ABUT_E_XZ[0], ABUT_E_XZ[1], 12.0), (49.6, -44.4, 12.0), (49.4, -39.6, 12.0),
    (48.0, -45.8, 12.3), (48.0, -38.2, 12.3),
    # 海岬台地
    (54.0, -44.0, 12.6), (56.0, -52.0, 12.5), (58.0, -60.0, 12.4), (64.0, -63.0, 12.2),
    (72.0, -61.5, 12.5), (77.0, -55.5, 12.9), (77.5, -46.5, 13.0), (72.0, -38.5, 12.8),
    (66.0, -34.5, 12.2), (57.0, -33.5, 12.0), (52.0, -40.5, 12.6),
    # 陆桥山脊（连接海岬与主陆地）
    (58.0, -28.0, 11.2), (59.5, -20.0, 10.2), (61.0, -12.0, 9.3), (62.0, -5.0, 8.6),
    (63.0, 2.0, 7.8), (63.5, 9.0, 7.0), (64.0, 16.0, 6.2),
    # 滑草台地北侧与西脊衔接
    (-80.0, 20.0, 18.5), (-72.0, 18.0, 18.0), (-64.0, 12.0, 15.5),
]

E_CTRL = [
    # 海湾南岸草甸 / 沙滩（近岸 E，实际高度被沙滩楔形压低）
    (10, -22, 4.4), (22, -22, 4.4), (34, -22, 4.4), (42, -24, 4.0),
    (2, -17, 4.6), (12, -16, 4.6), (24, -15, 4.6), (36, -15, 4.5), (43, -17, 4.4),
    # 中部台地 / 南坡
    (4, 16, 5.8), (-3, 18, 6.2), (-10, 22, 7.8), (-17, 29, 9.4),
    (10, 21, 6.0), (18, 23, 6.0), (24, 26, 5.8),
    (0, 34, 6.2), (10, 36, 6.0), (22, 36, 5.8), (34, 34, 5.4), (46, 34, 5.0), (56, 32, 4.8),
    (8, 46, 5.6), (20, 46, 5.4), (32, 48, 5.0), (44, 48, 4.6), (54, 46, 4.4),
    (4, 58, 5.0), (18, 58, 4.8), (30, 60, 4.6), (42, 60, 4.2), (54, 58, 4.0),
    (2, 72, 4.6), (16, 74, 4.4), (30, 74, 4.2), (42, 72, 4.0), (52, 70, 3.8),
    (0, 86, 4.2), (14, 88, 4.0), (28, 86, 4.0), (40, 84, 4.0),
    (64, 52, 3.8), (70, 40, 4.0), (72, 28, 4.2), (68, 20, 5.0),
    (56, 66, 4.0), (64, 60, 3.8), (72, 66, 3.6), (60, 74, 3.6), (48, 80, 3.8),
    (34, 90, 4.0), (20, 94, 4.0), (4, 94, 4.0),
    # 西南坡 + 西南岸
    (-8, 92, 4.2), (-24, 94, 4.0), (-40, 92, 4.8), (-52, 88, 5.5), (-64, 84, 6.5),
    (-74, 76, 8.5), (-80, 66, 11.0), (-86, 54, 13.5), (-88, 40, 15.5), (-94, 30, 16.0),
    (-98, 42, 13.5), (-98, 56, 10.0), (-92, 68, 7.5), (-84, 78, 6.5),
    # 过山车以东 / 东南内地
    (46, 20, 5.2), (54, 24, 5.0), (60, 28, 5.2), (74, 18, 4.8), (76, 34, 4.2),
    (72, 48, 4.0), (74, 58, 3.6),
    # 过山车以北 → 海湾南岸
    (30, -8, 4.8), (38, -8, 4.8), (44, -11, 4.6), (48, -16, 5.4), (52, -20, 8.0),
    (22, -12, 4.5), (12, -12, 4.4), (2, -10, 4.4), (-6, -14, 4.2), (-8, -20, 4.2),
    # 路径以北 → 西半岛
    (-22, -22, 5.0), (-20, -28, 7.2), (-16, -34, 9.8), (-12, -40, 12.0), (-10, -47, 13.0),
    (-30, -38, 11.5), (-40, -42, 14.0), (-50, -46, 14.8), (-60, -46, 15.6),
    (-68, -38, 17.2), (-74, -28, 18.5), (-82, -32, 20.0), (-88, -24, 21.5),
    (-88, -10, 22.0), (-82, -4, 20.5), (-86, 8, 20.0), (-82, 18, 19.0),
    # 西北岸内侧
    (-30, -50, 14.0), (-40, -54, 14.6), (-50, -57, 15.0), (-58, -58, 15.4),
    (-66, -54, 16.8), (-76, -50, 18.0), (-86, -42, 19.5), (-92, -32, 20.5),
    # 西高地南坡
    (-80, 30, 17.0), (-86, 42, 14.8), (-94, 42, 13.0),
    # 滑草山丘以南 / 以西
    (-78, 12, 19.0), (-84, 24, 18.0), (-76, 34, 15.5), (-68, 40, 14.0), (-62, 46, 13.2),
    (-58, 54, 12.0), (-54, 64, 10.0), (-48, 74, 8.0), (-42, 84, 6.0),
    (-58, 22, 15.0), (-54, 32, 15.0),
    # 海湾西崖内侧
    (-16, -50, 13.6), (-24, -56, 13.8), (-34, -62, 14.2), (-44, -63, 14.6),
]

# --------------------------------------------------------------------------------------------
# 基础数值工具
# --------------------------------------------------------------------------------------------

def smoothstep(a, b, t):
    """a<b: 0→1；也支持 a>b（此时等价于 1-smoothstep(b,a,t) 的平滑下降）。"""
    t = np.asarray(t, dtype=np.float64)
    x = np.clip((t - a) / (b - a), 0.0, 1.0)
    return x * x * (3.0 - 2.0 * x)


def catmull_rom_closed(pts, step_len=1.2, closed=False):
    P = np.asarray(pts, dtype=np.float64)
    if closed:
        P = np.vstack([P[-2], P, P[1], P[2]])
    else:
        P = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])
    out = []
    for i in range(len(P) - 3):
        p0, p1, p2, p3 = P[i], P[i + 1], P[i + 2], P[i + 3]
        seg_len = np.linalg.norm(p2 - p1)
        n = max(2, int(math.ceil(seg_len / step_len)))
        for k in range(n):
            t = k / n
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t))
    out.append(P[-2] if not closed else P[-2])
    return np.asarray(out)


def _wobble_coast(coast):
    """把海岸多边形加密到 ≤6m 一段，并在非海湾边上加小幅有机摆动（固定种子）。"""
    rng = np.random.default_rng(SEED + 7)
    pts = []
    n = len(coast)
    phase = rng.uniform(0, 2 * math.pi, n)
    for i in range(n):
        ax, az, aa = coast[i]
        bx, bz, ba = coast[(i + 1) % n]
        L = math.hypot(bx - ax, bz - az)
        nseg = max(1, int(math.ceil(L / 5.5)))
        nx, nz = -(bz - az) / max(L, 1e-9), (bx - ax) / max(L, 1e-9)
        for k in range(nseg):
            t = k / nseg
            x = ax + (bx - ax) * t
            z = az + (bz - az) * t
            a = aa + (ba - aa) * t
            if a > 0.0 and 0 < k:
                env = math.sin(math.pi * t)
                w = a * env * (0.75 * math.sin(2 * math.pi * (t * (1 + i % 3)) + phase[i])
                               + 0.25 * math.sin(6.2831 * t * 2 + phase[(i + 3) % n]))
                x += nx * w
                z += nz * w
            pts.append((x, z))
    return np.asarray(pts, dtype=np.float64)


LAND_POLY = _wobble_coast(COAST)


def poly_sdf(x, z, poly=None):
    """到多边形边界的符号距离（内部为正）。向量化。"""
    if poly is None:
        poly = LAND_POLY
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    inside = np.zeros(x.shape, dtype=bool)
    d2 = np.full(x.shape, 1e18)
    n = len(poly)
    for i in range(n):
        ax, az = poly[i]
        bx, bz = poly[(i + 1) % n]
        dx = bx - ax
        dz = bz - az
        L2 = dx * dx + dz * dz
        t = np.clip(((x - ax) * dx + (z - az) * dz) / L2, 0.0, 1.0)
        px = ax + t * dx
        pz = az + t * dz
        dd = (x - px) ** 2 + (z - pz) ** 2
        np.minimum(d2, dd, out=d2)
        cond = ((az > z) != (bz > z)) & (x < dx * (z - az) / (dz if abs(dz) > 1e-12 else 1e-12) + ax)
        inside ^= cond
    d = np.sqrt(d2)
    return np.where(inside, d, -d)


def dist_polyline(x, z, pts, closed=False):
    """到折线的最短距离与带符号横向偏移（左正右负；x 东 z 南平面）。"""
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    best = np.full(x.shape, 1e18)
    lat = np.zeros(x.shape)
    seq = list(pts) + ([pts[0]] if closed else [])
    for k in range(len(seq) - 1):
        ax, az = seq[k]
        bx, bz = seq[k + 1]
        dx = bx - ax
        dz = bz - az
        L2 = dx * dx + dz * dz
        if L2 < 1e-12:
            continue
        t = ((x - ax) * dx + (z - az) * dz) / L2
        tc = np.clip(t, 0.0, 1.0)
        px = ax + tc * dx
        pz = az + tc * dz
        dd = (x - px) ** 2 + (z - pz) ** 2
        cross = dx * (z - az) - dz * (x - ax)
        l = cross / math.sqrt(L2)
        m = dd < best
        best = np.where(m, dd, best)
        lat = np.where(m, l, lat)
    return np.sqrt(best), lat


def catmull_rom_values(pts, vals, step_len=1.2):
    """Catmull-Rom 同时插值 (x,z) 与高度值，生成平滑贴地中心线（x,z,h）。"""
    P = np.asarray(pts, dtype=np.float64)
    V = np.asarray(vals, dtype=np.float64)[:, None]
    P = np.hstack([P, V])
    P = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])
    out = []
    for i in range(len(P) - 3):
        p0, p1, p2, p3 = P[i], P[i + 1], P[i + 2], P[i + 3]
        seg_len = np.linalg.norm(p2[:2] - p1[:2])
        n = max(2, int(math.ceil(seg_len / step_len)))
        for k in range(n):
            t = k / n
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t))
    out.append(P[-2])
    return np.asarray(out)


PATH_H_DENSE = catmull_rom_values(PATH_XZ, PATH_H, 1.3)
BRANCH_H_DENSE = catmull_rom_values(BRANCH_XZ, BRANCH_H, 1.0)
SLIDE_H_DENSE = catmull_rom_values(SLIDE_XZ, SLIDE_H, 1.0)
COASTER_DENSE = catmull_rom_closed(COASTER_XZ, 1.0, closed=True)
PATH_DENSE = PATH_H_DENSE[:, :2]
BRANCH_DENSE = BRANCH_H_DENSE[:, :2]
SLIDE_DENSE = SLIDE_H_DENSE[:, :2]

# 交通街口局部坐标（沿土路方向 / 横向），用于铺石与斑马线
_TRAFFIC_TAN = np.array([10.5 - 6.0, 7.5 - 1.0], dtype=np.float64)
_TRAFFIC_TAN /= np.linalg.norm(_TRAFFIC_TAN)
_TRAFFIC_NRM = np.array([-_TRAFFIC_TAN[1], _TRAFFIC_TAN[0]])


def traffic_coords(x, z):
    dx = np.asarray(x, dtype=np.float64) - TRAFFIC_XZ[0]
    dz = np.asarray(z, dtype=np.float64) - TRAFFIC_XZ[1]
    along = dx * _TRAFFIC_TAN[0] + dz * _TRAFFIC_TAN[1]
    lat = dx * _TRAFFIC_NRM[0] + dz * _TRAFFIC_NRM[1]
    return along, lat


# --------------------------------------------------------------------------------------------
# 噪声（固定种子值噪声 + FBM + Ridged Multifractal）
# --------------------------------------------------------------------------------------------
_LATTICE_CACHE = {}


def _lattice(idx):
    if idx not in _LATTICE_CACHE:
        rng = np.random.default_rng(SEED * 131 + idx * 7919 + 17)
        _LATTICE_CACHE[idx] = rng.uniform(-1.0, 1.0, (256, 256))
    return _LATTICE_CACHE[idx]


def vnoise(x, z, freq, idx, ox=0.0, oz=0.0):
    lat = _lattice(idx)
    u = np.asarray(x, dtype=np.float64) * freq + ox + 43.17
    v = np.asarray(z, dtype=np.float64) * freq + oz - 17.31
    i = np.floor(u)
    j = np.floor(v)
    fu = u - i
    fv = v - j
    i = i.astype(np.int64)
    j = j.astype(np.int64)
    su = fu * fu * fu * (fu * (fu * 6 - 15) + 10)
    sv = fv * fv * fv * (fv * (fv * 6 - 15) + 10)
    i0 = i & 255
    i1 = (i + 1) & 255
    j0 = j & 255
    j1 = (j + 1) & 255
    a = lat[j0, i0]
    b = lat[j0, i1]
    c = lat[j1, i0]
    d = lat[j1, i1]
    top = a + (b - a) * su
    bot = c + (d - c) * su
    return top + (bot - top) * sv


def fbm(x, z, freq, octs, base_idx, gain=0.5, lac=2.03):
    amp, tot, norm, f = 1.0, 0.0, 0.0, freq
    for k in range(octs):
        tot = tot + amp * vnoise(x, z, f, base_idx + k, ox=13.7 * k, oz=-9.3 * k)
        norm += amp
        amp *= gain
        f *= lac
    return tot / norm


def ridged(x, z, freq, octs, base_idx):
    amp, tot, norm, f, weight = 1.0, 0.0, 0.0, freq, 1.0
    for k in range(octs):
        n = 1.0 - np.abs(vnoise(x, z, f, base_idx + k, ox=7.1 * k, oz=5.3 * k))
        n = n * n
        tot = tot + n * amp * weight
        norm += amp
        weight = np.clip(n * 1.35, 0.0, 1.0)
        amp *= 0.5
        f *= 2.07
    return tot / norm


# --------------------------------------------------------------------------------------------
# 岩壁 / 沙滩分区（c=1 海崖，c≈0.1 沙滩）
# --------------------------------------------------------------------------------------------
def beach_w(d, E):
    """沙滩海岸剖面权重：近岸坡度 ≤ S_BEACH，D_BEACH..D_BEACH2 平滑并入 E。"""
    t = np.tanh(S_BEACH * np.maximum(d, 0.0) / np.maximum(E, 0.3))
    return 1.0 - (1.0 - t) * (1.0 - smoothstep(D_BEACH, D_BEACH2, d))


def cliff_mask(x, z):
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    # A: 西半岛北岸海崖 + 海湾西岸（沿 z 平滑过渡到海湾西南角的沙滩）
    A = smoothstep(-26.0, -42.0, z)
    # B: 西岸北段海崖（z < 34，向西南岸沙滩渐变）
    B = smoothstep(-82.0, -94.0, x) * (1.0 - smoothstep(34.0, 54.0, z))
    # C: 东侧海岬（含海湾东南角），向 z>-8 的主陆地渐变为沙滩
    C = smoothstep(36.0, 46.0, x) * smoothstep(-8.0, -24.0, z)
    # D: 陆桥/海岬南延东岸岩壁（z 到 ~22 收束，往南转为沙滩）
    D = smoothstep(50.0, 58.0, x) * (1.0 - smoothstep(8.0, 22.0, z))
    c = np.maximum(np.maximum(A, B), np.maximum(C, D))
    return 0.10 + 0.90 * c


# --------------------------------------------------------------------------------------------
# RBF（薄板样条）拟合 E 场
# --------------------------------------------------------------------------------------------
def _build_rbf():
    pts = []
    vals = []
    kind = []
    for (x, z, h) in A_CTRL:
        pts.append((x, z))
        vals.append((x, z, h, True))
    for (x, z, e) in E_CTRL:
        pts.append((x, z))
        vals.append((x, z, e, False))
    pts = np.asarray(pts, dtype=np.float64)
    n = len(pts)
    # 控制点处的海岸参数
    d_p = poly_sdf(pts[:, 0], pts[:, 1])
    c_p = cliff_mask(pts[:, 0], pts[:, 1])
    wc_p = smoothstep(0.0, D_CLIFF, np.maximum(d_p, 0.0))
    vals_E = np.zeros(n)
    for i, (x, z, h, is_actual) in enumerate(vals):
        if not is_actual:
            vals_E[i] = h
            continue
        d, c, wc = max(d_p[i], 0.0), c_p[i], wc_p[i]
        E = h
        for _ in range(80):
            wb = float(beach_w(d, E))
            w = (1.0 - c) * wb + c * wc
            if w < 0.12:      # 离岸过近、不可能达到该实际高度：限制 E，接受实际高度被沙滩楔形压低
                E = h / 0.12
                break
            E_new = h / w
            if not np.isfinite(E_new) or E_new > 60.0:
                E = 60.0
                break
            E = 0.5 * E + 0.5 * E_new
        vals_E[i] = float(min(E, 60.0))
    r2 = ((pts[:, None, :] - pts[None, :, :]) ** 2).sum(-1)
    K = 0.5 * r2 * np.log(r2 + 1e-10)
    P = np.c_[np.ones(n), pts]
    A = np.zeros((n + 3, n + 3))
    A[:n, :n] = K + RBF_LAM * np.eye(n)
    A[:n, n:] = P
    A[n:, :n] = P.T
    b = np.r_[vals_E, 0.0, 0.0, 0.0]
    coef = np.linalg.solve(A, b)
    return pts, coef, vals_E


RBF_PTS, RBF_COEF, RBF_E_VALS = _build_rbf()


def rbf_eval(x, z):
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    shp = x.shape
    xf = x.ravel()
    zf = z.ravel()
    n = len(RBF_PTS)
    w = RBF_COEF[:n]
    a0, ax, az = RBF_COEF[n:]
    out = np.empty(xf.shape)
    step = 4096
    px = RBF_PTS[:, 0]
    pz = RBF_PTS[:, 1]
    for s in range(0, len(xf), step):
        xs = xf[s:s + step]
        zs = zf[s:s + step]
        r2 = (xs[:, None] - px[None, :]) ** 2 + (zs[:, None] - pz[None, :]) ** 2
        out[s:s + step] = (0.5 * r2 * np.log(r2 + 1e-10)) @ w + a0 + ax * xs + az * zs
    return out.reshape(shp)


# --------------------------------------------------------------------------------------------
# 约束区（噪声/细节衰减）与特殊台地
# --------------------------------------------------------------------------------------------
_POINT_CONSTRAINTS = [
    (SPAWN_POPPY[0], SPAWN_POPPY[1], 2.0, 7.0, 1.0),
    (SPAWN_PUPPY[0], SPAWN_PUPPY[1], 2.0, 7.0, 1.0),
    (CAMERA_XZ[0], CAMERA_XZ[1], 2.0, 7.0, 1.0),
    (BUGGY_XZ[0], BUGGY_XZ[1], 2.4, 7.5, 1.0),
    (TRAFFIC_XZ[0], TRAFFIC_XZ[1], 3.0, 8.5, 1.0),
    (COTTAGE_XZ[0], COTTAGE_XZ[1], 5.0, 10.0, 1.0),
    (LIGHTHOUSE_XZ[0], LIGHTHOUSE_XZ[1], 5.5, 10.0, 1.0),
    (ABUT_W_XZ[0], ABUT_W_XZ[1], 3.0, 7.0, 1.0),
    (ABUT_E_XZ[0], ABUT_E_XZ[1], 3.0, 7.0, 1.0),
    (COASTER_STATION_XZ[0], COASTER_STATION_XZ[1], 4.0, 9.0, 1.0),
]


def mountain_mask(x, z):
    """西侧/西北主山脊（16–24m）与滑草山丘：给 ridged 噪声更大振幅。"""
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    m = smoothstep(-46.0, -66.0, x) * (1.0 - smoothstep(34.0, 56.0, z))
    m = np.maximum(m, 0.75 * smoothstep(-58.0, -74.0, x) * smoothstep(32.0, 14.0, z) * (1.0 - smoothstep(-20.0, -40.0, z)) * 0.0)
    m = np.maximum(m, 0.65 * smoothstep(-58.0, -78.0, x) * (1.0 - smoothstep(-40.0, -16.0, z)) * 0.8)
    return np.clip(m, 0.0, 1.0)


def constraint_mask(x, z, dists=None):
    """1 = 可自由加噪声；0 = 锚点/路径/滑道/过山车走廊内（保持控制高度、坡度柔和）。"""
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    f = np.ones(x.shape)
    dp, _ = dist_polyline(x, z, PATH_DENSE)
    f *= smoothstep(1.8, 8.0, dp)
    db, _ = dist_polyline(x, z, BRANCH_DENSE)
    f *= smoothstep(1.8, 7.0, db)
    ds, _ = dist_polyline(x, z, SLIDE_DENSE)
    f *= smoothstep(2.4, 9.5, ds)
    dc, _ = dist_polyline(x, z, COASTER_DENSE, closed=True)
    f *= smoothstep(3.0, 10.5, dc)
    for (px, pz, r0, r1, w) in _POINT_CONSTRAINTS:
        f *= smoothstep(r0, r1, np.hypot(x - px, z - pz))
    return f


def edge_fade(h, x, z):
    edge = np.minimum(HALF - np.abs(x), HALF - np.abs(z))
    w = 1.0 - smoothstep(0.6, 5.0, edge)
    return h * (1.0 - w) + SEA_Y * w


def base_height(x, z, with_relief=True, return_parts=False):
    """解析高度场（Three.js 坐标）：海岸 SDF + 沙滩楔形/岩壁 + RBF 地貌 + 噪声 + 边界沉底。"""
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    d = poly_sdf(x, z)
    c = cliff_mask(x, z)
    E = rbf_eval(x, z)
    E = np.clip(E, 0.5, 45.0)
    # 灯塔台地 / 桥台 已由 RBF 控制点塑形；这里仅做极轻微保险修形
    dpos = np.maximum(d, 0.0)
    wc = smoothstep(0.0, D_CLIFF, dpos)
    wb = beach_w(dpos, E)
    W = (1.0 - c) * wb + c * wc
    h_land = E * W
    h_sea = SEA_Y * (1.0 - np.exp(d / SEA_L))  # d<0
    h = np.where(d >= 0.0, h_land, h_sea)
    if with_relief:
        m = mountain_mask(x, z)
        f1 = fbm(x, z, 0.016, 5, 11)
        f2 = fbm(x, z, 0.052, 4, 21)
        r1 = ridged(x, z, 0.026, 4, 31)
        amp0 = 0.5 + 2.2 * m
        relief = amp0 * (0.62 * f1 + 0.30 * f2 + m * 1.9 * (r1 - 0.44))
        cf = constraint_mask(x, z)
        cf *= smoothstep(0.0, 6.0, dpos)       # 海岸线附近不加噪声
        cf *= smoothstep(2.0, 12.0, -d) * 0.0 + 1.0
        h = h + relief * cf
    h = edge_fade(h, x, z)
    h = np.clip(h, Y_MIN, Y_MAX)
    if return_parts:
        return h, d, c, E, W
    return h


def path_geometry(x, z):
    """土路几何/材质用：到主路/支路的距离、横向偏移（取较近者）。"""
    d1, l1 = dist_polyline(x, z, PATH_DENSE)
    d2, l2 = dist_polyline(x, z, BRANCH_DENSE)
    use1 = d1 <= d2
    dist = np.where(use1, d1, d2)
    lat = np.where(use1, l1, l2)
    return dist, lat


def road_dip(x, z):
    """车辙微凹（4–8cm，路面范围）——只作几何微沟，不影响行走。"""
    dist, lat = path_geometry(x, z)
    core = 1.0 - smoothstep(1.05, 1.65, dist)
    rut = np.exp(-(((np.abs(lat) - 0.48) / 0.20) ** 2))
    rut = np.where(np.abs(lat) < 1.15, rut, 0.0)
    # 交通街口铺石区压平（不刻车辙）
    along, tlat = traffic_coords(x, z)
    re = np.sqrt((along / 3.8) ** 2 + (tlat / 2.7) ** 2)
    paved = 1.0 - smoothstep(0.85, 1.08, re)
    dip = core * (0.050 * rut + 0.022) * (1.0 - 0.85 * paved)
    return dip


def final_height(x, z):
    """最终解析高度场（含车辙微沟）。可见网格、碰撞网格、锚点均以此为基础。"""
    return base_height(x, z, with_relief=True) - road_dip(x, z)


# --------------------------------------------------------------------------------------------
# 圆锥/诊断 helper（供系统 Python 快速检查，不参与 Blender 构建）
# --------------------------------------------------------------------------------------------
def _self_check_analytic():
    print("LAND area fraction ~", LAND_POLY_frac())
    pts = {
        "spawn_poppy": SPAWN_POPPY, "spawn_puppy": SPAWN_PUPPY, "camera": CAMERA_XZ,
        "buggy": BUGGY_XZ, "cottage": COTTAGE_XZ, "traffic": TRAFFIC_XZ,
        "slide_start": SLIDE_START_XZ, "station": COASTER_STATION_XZ, "lighthouse": LIGHTHOUSE_XZ,
        "abut_w": ABUT_W_XZ, "abut_e": ABUT_E_XZ,
    }
    for k, (x, z) in pts.items():
        print("%-12s (%6.1f,%6.1f)  y=%.3f" % (k, x, z, float(final_height(np.array([x]), np.array([z]))[0])))


def LAND_POLY_frac():
    g = np.linspace(-HALF, HALF, 441)
    X, Z = np.meshgrid(g, g)
    d = poly_sdf(X, Z)
    return float((d >= 0).mean())


if __name__ == "__main__" and not HAS_BPY:
    _self_check_analytic()
