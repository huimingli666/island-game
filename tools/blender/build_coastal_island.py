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
Y_MAX = 42.0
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
    (-43.4, 15.8), (-48.5, 11.8), (-55.0, 8.6), (-61.2, 5.4), (-66.8, 7.2),
    (-68.9, 8.2), (-70.0, 9.2), (-71.6, 10.0), (-73.2, 10.6), (-74.7, 10.1),
    (-76.2, 9.2), (-77.2, 7.5), (-77.8, 5.6), (-77.6, 1.0), (-76.2, -1.2),
    (-74.5, -3.3), (-72.8, -5.2), (-71.0, -6.5), (-69.0, -8.3), (-67.5, -10.0),
    (-64.8, -12.9), (-62.0, -15.8), (-54.5, -19.5), (-46.0, -22.0), (-37.5, -23.5),
    (-28.5, -22.0), (-20.0, -17.0), (-11.0, -11.0), (-1.5, -5.2), (6.0, 1.0),
    (10.5, 7.5), (14.0, 10.2), (16.0, 12.0),
]
PATH_H = [15.8, 15.3, 14.7, 14.0, 13.6, 12.8, 11.6, 12.6, 14.3, 16.0, 16.6, 17.15, 17.75, 18.35,
          18.7, 18.9, 18.95, 19.0, 18.0, 17.35, 16.6, 15.9, 15.4, 14.7, 13.9, 12.5, 11.2, 8.8,
          6.5, 4.9, 4.3, 3.9, 4.2, 4.5, 4.7, 5.2, 5.5, 5.8]
BRANCH_XZ = [(10.5, 7.5), (13.4, 8.3), (16.2, 8.8), (20.5, 9.4), (24.8, 9.25), (28.0, 8.0)]
BRANCH_H = [5.2, 5.35, 5.45, 5.55, 5.65, 5.8]
SLIDE_XZ = [(-72.0, 6.0), (-64.8, -0.8), (-58.0, -6.0), (-51.5, -10.8), (-45.5, -14.8),
            (-40.8, -17.3), (-36.0, -20.2)]
SLIDE_H = [17.6, 16.3, 13.5, 10.8, 8.2, 6.4, 4.4]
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
    (-68, -38, 23.5), (-74, -28, 27.0), (-82, -32, 31.5), (-88, -24, 34.5),
    (-88, -10, 35.0), (-82, -4, 29.5), (-86, 8, 27.0), (-82, 18, 23.0),
    # 西北岸内侧
    (-30, -50, 15.5), (-40, -54, 17.5), (-50, -57, 19.5), (-58, -58, 22.0),
    (-66, -54, 26.5), (-76, -50, 30.0), (-86, -42, 33.0), (-92, -32, 34.0),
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
    B = smoothstep(-70.0, -80.0, x) * (1.0 - smoothstep(54.0, 72.0, z))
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



# ============================================================================================
# 贴图烘焙脚本（由系统 Python + Pillow 执行；输入为 Blender 侧的中间场 npz）
# ============================================================================================
TEX_BAKE_SCRIPT = r'''
# -*- coding: utf-8 -*-
import sys, os, math
import numpy as np
from PIL import Image

npz_path, tex_dir, raw_dir, tmp_dir = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
N = 2048
D = np.load(npz_path)

def upsample(a, n=N):
    a = np.asarray(a, dtype=np.float32)
    m = a.shape[0]
    xi = (np.arange(n, dtype=np.float32) + 0.5) * m / n - 0.5
    i0 = np.clip(np.floor(xi).astype(np.int32), 0, m - 2)
    f = np.clip(xi - i0, 0, 1).astype(np.float32)
    a0 = a[i0, :] * (1 - f)[:, None] + a[i0 + 1, :] * f[:, None]
    out = a0[:, i0] * (1 - f)[None, :] + a0[:, i0 + 1] * f[None, :]
    return out.astype(np.float32)

def ss(a, b, t):
    x = np.clip((np.asarray(t, dtype=np.float32) - a) / (b - a), 0.0, 1.0)
    return x * x * (3.0 - 2.0 * x)

def mix(a, b, w):
    if np.ndim(w) == 2:
        w = w[..., None]
    return a * (1.0 - w) + b * w

# ---------------- large-scale noise (value noise) ----------------
_LATS = {}
def lattice(seed):
    if seed not in _LATS:
        _LATS[seed] = np.random.default_rng(seed * 977 + 12345).uniform(-1, 1, (128, 128)).astype(np.float32)
    return _LATS[seed]
def vnoise(X, Z, freq, seed, ox=0.0, oz=0.0):
    L = lattice(seed)
    u = X * freq + ox + 13.1
    v = Z * freq + oz - 7.7
    i = np.floor(u).astype(np.int32); j = np.floor(v).astype(np.int32)
    fu = (u - i).astype(np.float32); fv = (v - j).astype(np.float32)
    su = fu * fu * (3 - 2 * fu); sv = fv * fv * (3 - 2 * fv)
    i0 = i & 127; i1 = (i + 1) & 127; j0 = j & 127; j1 = (j + 1) & 127
    a = L[j0, i0]; b = L[j0, i1]; c = L[j1, i0]; d = L[j1, i1]
    top = a + (b - a) * su; bot = c + (d - c) * su
    return top + (bot - top) * sv
def fbm(X, Z, freq, seed, octs=4):
    tot = np.zeros(X.shape, np.float32); amp = 1.0; norm = 0.0; f = freq
    for k in range(octs):
        tot += amp * vnoise(X, Z, f, seed, 17.3 * k + 3.1, -11.7 * k + 5.3)
        norm += amp; amp *= 0.5; f *= 2.03
    return tot / norm

# ---------------- raw PBR tiles ----------------
def load_tile(setname, kind, T, gray=False):
    fn = os.path.join(raw_dir, setname, "%s_%s_2k.jpg" % (setname, kind))
    im = Image.open(fn).convert("L" if gray else "RGB").resize((T, T), Image.LANCZOS)
    a = np.asarray(im, dtype=np.float32) / 255.0
    if gray:
        a = a[:, :, None]
    reps = N // T + 1
    return np.tile(a, (reps, reps, 1))[:N, :N].copy()

def load_ntile(setname, T):
    fn = os.path.join(raw_dir, setname, "%s_normal_gl_2k.jpg" % setname)
    im = Image.open(fn).convert("RGB").resize((T, T), Image.LANCZOS)
    a = np.asarray(im, dtype=np.float32) / 255.0 * 2.0 - 1.0
    a[:, :, 1] *= -1.0   # OpenGL(+Y 向上) -> glTF 图像方向 (+v_gltf = +z)
    reps = N // T + 1
    return np.tile(a, (reps, reps, 1))[:N, :N].copy()

# ---------------- fields ----------------
H = upsample(D["H"])                 # 解析高度（不含车辙微沟）
COAST_D = upsample(D["D"])           # 到海岸线符号距离
CLIFF = upsample(D["C"])
PD = upsample(D["PD"]); PLAT = upsample(D["PLAT"])
BD = upsample(D["BD"]); BLAT = upsample(D["BLAT"])
SD = upsample(D["SD"]); CD = upsample(D["CD"])
TAL = upsample(D["TAL"]); TLAT = upsample(D["TLAT"])
SHORE = D["SHORE"].astype(np.uint8)

g = (np.arange(N, dtype=np.float32) + 0.5) * (220.0 / N) - 110.0
X, Z = np.meshgrid(g, g)
dx_m = 220.0 / N
dhdx = np.gradient(H, dx_m, axis=1)
dhdz = np.gradient(H, dx_m, axis=0)
slope_deg = np.degrees(np.arctan(np.hypot(dhdx, dhdz)))

n1 = fbm(X, Z, 0.013, 5)          # 大尺度变化
n2 = fbm(X, Z, 0.035, 9)          # 中尺度变化
n3 = fbm(X, Z, 0.011, 15)

# ---------------- material weights ----------------
road_mask = 1.0 - ss(1.18, 1.66, np.minimum(PD, BD))
dist_pb = np.minimum(PD, BD)
shoulder = (1.0 - ss(1.62, 2.75, dist_pb))
# 岩壁：坡度 + 海崖区 + 噪声
rock_w = np.clip(ss(21.0, 35.0, slope_deg + 8.5 * n2) + 0.42 * ss(0.35, 0.85, CLIFF) * ss(6.0, 16.0, slope_deg)
                 + 0.22 * ss(0.50, 0.92, CLIFF) * ss(0.10, 0.55, n2), 0.0, 1.0)
rock_w *= (1.0 - road_mask * 0.92)
# 沙滩：低海拔 + 沙滩海岸
sand_w = np.clip((1.0 - ss(1.35, 2.75, H + 0.45 * n2)) * (1.0 - ss(0.32, 0.68, CLIFF)), 0.0, 1.0)
sand_w *= (1.0 - road_mask) * (1.0 - rock_w * 0.85)
# 泥土小路：路面 + 路肩碎石过渡
lat_use = np.where(PD <= BD, PLAT, BLAT)
core = 1.0 - ss(0.95, 1.35, np.abs(lat_use))          # 车辙范围（局部横向）
core *= road_mask
rut = np.exp(-(((np.abs(lat_use) - 0.48) / 0.21) ** 2)) * core
dirt_w = np.clip(road_mask + 0.42 * shoulder * (1.0 - road_mask), 0.0, 1.0)

# 街口铺石 / 斑马线
re = np.sqrt((TAL / 3.9) ** 2 + (TLAT / 2.9) ** 2)
paved_w = 1.0 - ss(0.84, 1.06, re)
in_cross = (1.0 - ss(1.28, 1.40, np.abs(TLAT))) * (1.0 - ss(1.24, 1.36, np.abs(TAL)))
stripe_ph = np.mod((TAL + 1.35) / 0.90, 1.0)
stripe = ss(0.10, 0.20, stripe_ph) * (1.0 - ss(0.55, 0.65, stripe_ph))
zebra_w = np.clip(in_cross * stripe, 0.0, 1.0) * (1.0 - ss(1.5, 3.2, np.abs(TLAT)))
zebra_w = np.maximum(zebra_w, 0.0) * 0.92
# 街口铺石区里减弱路面泥土
dirt_w = dirt_w * (1.0 - 0.80 * paved_w)
w_grass = np.clip((1.0 - sand_w) * (1.0 - rock_w) * (1.0 - dirt_w) * (1.0 - paved_w), 0.0, 1.0)
w_sand = sand_w * (1.0 - dirt_w) * (1.0 - paved_w)
w_rock = rock_w * (1.0 - paved_w)
w_dirt = dirt_w * (1.0 - paved_w)
w_paved = paved_w

# ---------------- albedo composition (sRGB floats) ----------------
grassA = load_tile("grass", "albedo", 72)
grassB = load_tile("grass", "albedo", 148)
dirtA = load_tile("dirt", "albedo", 40)
dirtB = load_tile("dirt", "albedo", 84)
rockA = load_tile("rock", "albedo", 100)
rockB = load_tile("rock", "albedo", 160)
sandA = load_tile("sand", "albedo", 64)
sandB = load_tile("sand", "albedo", 124)
stoneA = load_tile("stone", "albedo", 86)

grass = mix(grassA, grassB, 0.42) * np.array([0.92, 1.06, 0.84], np.float32)
# 草地色调变化：向阳暖绿 / 背阴冷绿 / 干草
dry = np.clip(0.32 + 0.55 * n1 + 0.25 * n2, 0.0, 1.0)
tint_dry = np.array([1.06, 1.00, 0.72], np.float32)
tint_lush = np.array([0.78, 1.02, 0.74], np.float32)
tint = mix(tint_lush, tint_dry, dry[..., None])
grass = np.clip(grass * tint * (0.92 + 0.16 * (n3[..., None] + 0.5)), 0.0, 1.2)
# 高海拔略偏橄榄/岩屑
hi = ss(13.0, 22.0, H + 1.5 * n2)
grass = mix(grass, grass * np.array([0.95, 0.92, 0.74], np.float32), hi * 0.55)

sand = mix(sandA, sandB, 0.38) * np.array([1.04, 0.99, 0.92], np.float32) * (0.95 + 0.10 * n3[..., None])
# 湿沙（靠近水线）稍暗
wet = (1.0 - ss(0.10, 0.75, H)) * (0.75 + 0.25 * (1.0 - ss(0.1, 0.4, CLIFF)))
sand = mix(sand, sand * np.array([0.72, 0.78, 0.80], np.float32), wet * 0.8)

rock = mix(rockA, rockB, 0.40) * (0.92 + 0.14 * (n2[..., None] + 0.5)) * np.array([1.02, 1.0, 0.95], np.float32)
# 岩壁层理：按坡度方向轻微变暗
rock = rock * (0.86 + 0.14 * ss(30.0, 65.0, slope_deg)[..., None])

# P1 精修：浅灰黄海岸砂砾土路（替代深巧克力红棕色，贴合文档图 1/2 质感）
dirt_base = mix(dirtA, sandA, 0.44)
dirt = np.clip(dirt_base * np.array([1.32, 1.24, 1.08], np.float32), 0.0, 1.0)
# 车辙：浅压实砂土带 + 中央微亮砾石脊 + 路缘碎石与杂草自然侵蚀
dirt = dirt * (1.0 - 0.14 * rut[..., None])
center_ridge = np.exp(-((lat_use / 0.32) ** 2)) * core
dirt = mix(dirt, mix(sandB, grass * 0.96, 0.38), center_ridge[..., None] * 0.32)
edge_gravel = np.clip(shoulder * (1.0 - road_mask * 0.75), 0.0, 1.0) * (0.45 + 0.45 * ss(0.05, 0.48, n2))
dirt = mix(dirt, mix(rockB, sandB, 0.48) * 1.08, edge_gravel[..., None] * 0.82)
grass_in_road = road_mask * (0.12 + 0.18 * np.clip(n2 * 1.4 + 0.22, 0.0, 1.0))
dirt = mix(dirt, grass * np.array([0.98, 0.98, 0.76], np.float32), grass_in_road[..., None] * 0.48)

paved = stoneA * np.array([1.10, 1.08, 1.02], np.float32) * (0.94 + 0.12 * n2[..., None])
# 斑马线：浅色磨旧白漆（保留石面纹理）
zebra_col = mix(paved, np.array([0.93, 0.90, 0.82], np.float32), 0.72) * (0.9 + 0.12 * n1[..., None])
paved = mix(paved, zebra_col, zebra_w)

col = grass.copy()
col = mix(col, sand, w_sand)
col = mix(col, rock, w_rock)
col = mix(col, dirt, w_dirt)
col = mix(col, paved, w_paved)

# 水下海床（沙 → 深色礁石 → 冷青蓝）
uw_sand = mix(sandA, sandB, 0.3) * np.array([0.80, 0.86, 0.84], np.float32)
uw_rock = mix(rockA, rockB, 0.3) * np.array([0.55, 0.74, 0.78], np.float32)
deep = ss(0.3, 4.5, -H)
seabed = mix(uw_sand, uw_rock, np.clip(deep * 1.1, 0.0, 1.0)) * (1.0 - 0.35 * deep[..., None])
uw = ss(0.06, -0.35, H)
col = mix(col, seabed, uw)

col = np.clip(col, 0.0, 1.0)
img = Image.fromarray((col * 255.0 + 0.5).astype(np.uint8), "RGB")
img.save(os.path.join(tex_dir, "terrain_baked_albedo.jpg"), quality=86, optimize=True, subsampling=1)
img.resize((512, 512), Image.LANCZOS).save(os.path.join(tmp_dir, "r02_albedo_512.jpg"), quality=84, optimize=True)

# ---------------- roughness ----------------
r_grass = mix(load_tile("grass", "rough", 72, True), load_tile("grass", "rough", 148, True), 0.42)
r_sand = mix(load_tile("sand", "rough", 64, True), load_tile("sand", "rough", 124, True), 0.38)
r_rock = mix(load_tile("rock", "rough", 100, True), load_tile("rock", "rough", 160, True), 0.40)
r_dirt = mix(load_tile("dirt", "rough", 40, True), load_tile("dirt", "rough", 84, True), 0.35)
r_stone = load_tile("stone", "rough", 86, True)
rough = (r_grass * w_grass[..., None] + r_sand * w_sand[..., None] + r_rock * w_rock[..., None]
         + r_dirt * w_dirt[..., None] + r_stone * w_paved[..., None])
rough = rough - 0.10 * rut[..., None] + 0.10 * zebra_w[..., None] + 0.25 * uw[..., None] * 0.2
rough = np.clip(rough, 0.25, 1.0)
Image.fromarray((rough[:, :, 0] * 255.0 + 0.5).astype(np.uint8), "L").save(
    os.path.join(tex_dir, "terrain_baked_rough.jpg"), quality=82, optimize=True)

# ---------------- normal (tangent space; +X=+u(+x), +Y=+v(+z), glTF/OpenGL) ----------------
n_grass = load_ntile("grass", 72)
n_rock = load_ntile("rock", 100)
n_dirt = load_ntile("dirt", 40)
n_sand = load_ntile("sand", 64)
n_stone = load_ntile("stone", 86)
d_x = n_grass[:, :, 0] * w_grass + n_sand[:, :, 0] * w_sand + n_rock[:, :, 0] * w_rock + n_dirt[:, :, 0] * (w_dirt + w_paved) + n_stone[:, :, 0] * w_paved * 0.0
d_y = n_grass[:, :, 1] * w_grass + n_sand[:, :, 1] * w_sand + n_rock[:, :, 1] * w_rock + n_dirt[:, :, 1] * (w_dirt + w_paved) + n_stone[:, :, 1] * w_paved * 0.0
K = 1.5
nx = -dhdx * K + d_x * 0.85
ny = -dhdz * K + d_y * 0.85
nz = np.ones_like(nx)
ln = np.sqrt(nx * nx + ny * ny + nz * nz)
nrm = np.stack([nx / ln, ny / ln, nz / ln], axis=-1) * 0.5 + 0.5
Image.fromarray((nrm * 255.0 + 0.5).astype(np.uint8), "RGB").save(
    os.path.join(tex_dir, "terrain_baked_normal.jpg"), quality=88, optimize=True, subsampling=1)

# ---------------- shore_height.png (512, 单通道灰度) ----------------
Image.fromarray(SHORE, "L").save(os.path.join(tex_dir, "shore_height.png"), optimize=True)
print("[tex] albedo %d bytes, shore %dx%d" % (
    os.path.getsize(os.path.join(tex_dir, "terrain_baked_albedo.jpg")), SHORE.shape[1], SHORE.shape[0]))
'''

# ============================================================================================
# Blender 4.5.3 LTS 构建流水线（仅在 --background --python 下执行）
# ============================================================================================
def log(*a):
    print("[R02]", *a, flush=True)


def _mesh_from_grid(name, xs, zs, Hgrid):
    """由规则高度网格 (len(zs), len(xs)) 生成三角化前的四边面网格（Blender 坐标 (x, -z, y)）。"""
    nx, nz = len(xs), len(zs)
    Xg, Zg = np.meshgrid(xs, zs)
    verts = np.stack([Xg.ravel(), -Zg.ravel(), Hgrid.ravel()], axis=1).astype(np.float32)
    I, J = np.meshgrid(np.arange(nx - 1), np.arange(nz - 1))
    v00 = (J * nx + I).ravel()
    v01 = ((J + 1) * nx + I).ravel()
    v11 = ((J + 1) * nx + I + 1).ravel()
    v10 = (J * nx + I + 1).ravel()
    quads = np.stack([v00, v01, v11, v10], axis=1).astype(np.int32)  # 法线朝上 (+Blender Z)

    me = bpy.data.meshes.new(name)
    me.vertices.add(len(verts))
    me.vertices.foreach_set("co", verts.ravel())
    me.loops.add(quads.size)
    me.loops.foreach_set("vertex_index", quads.ravel())
    me.polygons.add(len(quads))
    me.polygons.foreach_set("loop_start", np.arange(0, quads.size, 4, dtype=np.int32))
    me.polygons.foreach_set("loop_total", np.full(len(quads), 4, dtype=np.int32))
    me.update(calc_edges=True)

    # UV：Blender 侧 v_blender = 1 - (z+110)/220（导出时 Blender glTF 导出器翻转为
    # v_gltf = (z+110)/220，与贴图 row0 = z(-110) 一致）
    li = quads.ravel()
    ii = li % nx
    jj = li // nx
    u = (xs[ii] + HALF) / WORLD
    v = 1.0 - (zs[jj] + HALF) / WORLD
    uvs = np.stack([u, v], axis=1).astype(np.float32)
    uvl = me.uv_layers.new(name="UVMap")
    uvl.data.foreach_set("uv", uvs.ravel())
    me.update()
    return me


def _mesh_tris(me):
    me.calc_loop_triangles()
    nv = len(me.vertices)
    co = np.empty(nv * 3, dtype=np.float32)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3).astype(np.float64)
    lt = np.empty(len(me.loop_triangles) * 3, dtype=np.int32)
    me.loop_triangles.foreach_get("vertices", lt)
    tris = lt.reshape(-1, 3)
    return co, tris


def _build_visible_object():
    """生成 320×320 雕刻网格 → Decimate → SM_Island_Coastal（35k–60k tris，目标 ~52k）。"""
    xs = np.linspace(-HALF, HALF, N_BASE + 1)
    X, Z = np.meshgrid(xs, xs)
    Hg = final_height(X, Z)
    ratio = float(TARGET_SM_TRIS) / (2.0 * N_BASE * N_BASE)
    me = None
    ob = None
    nt = 0
    for attempt in range(5):
        if ob is not None:
            bpy.data.objects.remove(ob, do_unlink=True)
            bpy.data.meshes.remove(me)
        me = _mesh_from_grid("SM_Island_Coastal", xs, xs, Hg)
        me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
        ob = bpy.data.objects.new("SM_Island_Coastal", me)
        bpy.context.scene.collection.objects.link(ob)
        bpy.context.view_layer.objects.active = ob
        ob.select_set(True)
        mod = ob.modifiers.new("Decimate_Coastal", "DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = max(0.01, min(0.98, ratio))
        mod.use_collapse_triangulate = True
        with bpy.context.temp_override(object=ob, active_object=ob, selected_objects=[ob],
                                       selected_editable_objects=[ob]):
            bpy.ops.object.modifier_apply(modifier=mod.name)
        me = ob.data
        nt = len(me.polygons)
        log("Decimate attempt %d ratio=%.4f -> %d tris" % (attempt + 1, ratio, nt))
        if 48000 <= nt <= 56000:
            break
        ratio *= float(TARGET_SM_TRIS) / nt * 0.998
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
    me.update()
    if not (48000 <= nt <= 56000):
        log("WARN: SM tri count outside 48k-56k:", nt)
    return ob, me


def _build_collider_object(visible_bvh):
    """COL_Terrain：在 78×78 网格（12,168 tris）上对可见地表 BVH 采样，贴合最终地表。"""
    xs = np.linspace(-HALF, HALF, N_COLLIDER + 1)
    X, Z = np.meshgrid(xs, xs)
    Hc = _sample_grid_y(visible_bvh, X, Z)
    me = _mesh_from_grid("COL_Terrain", xs, xs, Hc)
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
    ob = bpy.data.objects.new("COL_Terrain", me)
    bpy.context.scene.collection.objects.link(ob)
    ob["collider"] = True
    ob["terrain_collider"] = "trimesh"
    mat = bpy.data.materials.new("M_Collider_Terrain")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf is not None:
        bsdf.inputs["Base Color"].default_value = (0.35, 0.42, 0.28, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.9
    me.materials.append(mat)
    return ob, me


def _build_collider_from_visible(me_sm, target_tris=13000):
    """COL_Terrain：对最终可见地形（已含桥台修形）做自适应 Decimate 到 ~13k tris（8k–15k）。
    相比均匀低分辨率栅格，Curvature-adaptive 简化能更好地贴合海崖/台地等陡变区域。"""
    n_sm = len(me_sm.polygons)
    ratio = float(target_tris) / n_sm
    ob = None
    me = None
    nt = 0
    for attempt in range(5):
        if ob is not None:
            bpy.data.objects.remove(ob, do_unlink=True)
            bpy.data.meshes.remove(me)
        me = me_sm.copy()
        me.name = "COL_Terrain"
        me.materials.clear()
        me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
        while len(me.color_attributes):
            me.color_attributes.remove(me.color_attributes[0])
        ob = bpy.data.objects.new("COL_Terrain", me)
        bpy.context.scene.collection.objects.link(ob)
        mod = ob.modifiers.new("Decimate_Collider", "DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = max(0.05, min(0.95, ratio))
        mod.use_collapse_triangulate = True
        with bpy.context.temp_override(object=ob, active_object=ob, selected_objects=[ob],
                                       selected_editable_objects=[ob]):
            bpy.ops.object.modifier_apply(modifier=mod.name)
        me = ob.data
        nt = len(me.polygons)
        log("Collider decimate attempt %d ratio=%.4f -> %d tris" % (attempt + 1, ratio, nt))
        if 9000 <= nt <= 14800:
            break
        ratio *= float(target_tris) / nt * 0.998
    ob["collider"] = True
    ob["terrain_collider"] = "trimesh"
    mat = bpy.data.materials.new("M_Collider_Terrain")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf is not None:
        bsdf.inputs["Base Color"].default_value = (0.35, 0.42, 0.28, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.9
    me.materials.append(mat)
    return ob, me


def _sample_grid_y(bvh, X, Z):
    """对每个 (x, z) 从上方垂直射线取可见地表高度（Blender 坐标）。"""
    out = np.empty(X.shape, dtype=np.float64)
    origin_xy = np.stack([X.ravel(), -Z.ravel()], axis=1)
    bvh_ray = bvh.ray_cast
    down = Vector((0.0, 0.0, -1.0))
    for k in range(origin_xy.shape[0]):
        hit = bvh_ray(Vector((float(origin_xy[k, 0]), float(origin_xy[k, 1]), 70.0)), down)
        out.ravel()[k] = hit[0].z if hit[0] is not None else SEA_Y
    return out


def _bvh_object(me):
    co, tris = _mesh_tris(me)
    bvh = BVHTree.FromPolygons([tuple(v) for v in co], [tuple(int(i) for i in t) for t in tris])
    return bvh, co, tris


def _enforce_buttress(me, bvh, targets=((ABUT_W_XZ[0], ABUT_W_XZ[1], VIADUCT_DECK_Y),
                                       (ABUT_E_XZ[0], ABUT_E_XZ[1], VIADUCT_DECK_Y)),
                     radius=6.0):
    """桥台陆基修形：Decimate 会让海崖处的可见地表略低于解析值；这里把桥台锚点处的
    可见地表平滑抬/降到桥面高度 12.0m（只作用于陆地顶点，不改海岸线），并重建 BVH。"""
    down = Vector((0.0, 0.0, -1.0))
    co, tris = _mesh_tris(me)
    for (ax, az, ty) in targets:
        for _ in range(3):
            hit = bvh.ray_cast(Vector((ax, -az, 60.0)), down)
            cur = float(hit[0].z) if hit[0] is not None else ty
            delta = ty - cur
            if abs(delta) < 0.015:
                break
            r = np.hypot(co[:, 0] - ax, co[:, 1] - (-az))
            w = (1.0 - smoothstep(1.6, radius, r)) * smoothstep(0.4, 1.5, co[:, 2])
            co[:, 2] += delta * w
            me.vertices.foreach_set("co", co.astype(np.float32).ravel())
            me.update()
            bvh = BVHTree.FromPolygons([tuple(v) for v in co], [tuple(int(i) for i in t) for t in tris])
        log("buttress (%s,%s): ground y %.3f -> %.3f" % (ax, az, cur, cur + delta))
    return bvh, co


def _make_sampler(bvh):
    cache = {}
    down = Vector((0.0, 0.0, -1.0))

    def sample(x, z):
        key = (round(float(x), 3), round(float(z), 3))
        if key in cache:
            return cache[key]
        hit = bvh.ray_cast(Vector((float(x), float(-z), 60.0)), down)
        y = float(hit[0].z) if hit[0] is not None else float(SEA_Y)
        cache[key] = y
        return y

    return sample


def _vertex_colors(x, z, h, sample):
    """顶点色（草绿 / 岩石 / 沙 / 泥 / 铺石）——线性空间，作为 glb 回退与层次。"""
    n = len(x)
    d = poly_sdf(x, z)
    c = cliff_mask(x, z)
    eps = 0.7
    gx = (base_height(x + eps, z) - base_height(x - eps, z)) / (2 * eps)
    gz = (base_height(x, z + eps) - base_height(x, z - eps)) / (2 * eps)
    slope = np.degrees(np.arctan(np.hypot(gx, gz)))
    n2 = fbm(x, z, 0.035, 4, 9)
    dist, lat = path_geometry(x, z)
    road = 1.0 - smoothstep(1.15, 1.65, dist)
    shoulder = 1.0 - smoothstep(1.6, 2.7, dist)
    rock_w = np.clip(smoothstep(27.0, 42.0, slope + 9.0 * n2) + 0.30 * smoothstep(0.45, 0.9, c) * smoothstep(8.0, 18.0, slope), 0, 1)
    rock_w = rock_w * (1.0 - 0.92 * road)
    sand_w = np.clip((1.0 - smoothstep(1.35, 2.75, h)) * (1.0 - smoothstep(0.32, 0.68, c)), 0, 1)
    sand_w = sand_w * (1.0 - road) * (1.0 - 0.85 * rock_w)
    dirt_w = np.clip(road + 0.42 * shoulder * (1.0 - road), 0, 1)
    along, tlat = traffic_coords(x, z)
    re = np.sqrt((along / 3.9) ** 2 + (tlat / 2.9) ** 2)
    paved_w = 1.0 - smoothstep(0.84, 1.06, re)
    dirt_w = dirt_w * (1.0 - 0.8 * paved_w)

    col = np.zeros((n, 3))
    col[:] = (0.60, 0.86, 0.44)      # 草绿
    def _mix(col, rgb, w):
        w = np.clip(w, 0.0, 1.0)[:, None]
        return col * (1.0 - w) + np.asarray(rgb)[None, :] * w
    col = _mix(col, (1.00, 0.94, 0.82), sand_w)                  # 沙
    col = _mix(col, (0.93, 0.90, 0.86), rock_w * (1.0 - sand_w))  # 岩石
    col = _mix(col, (0.95, 0.84, 0.68), dirt_w * (1.0 - rock_w * 0.6))  # 泥土
    col = _mix(col, (0.90, 0.90, 0.86), paved_w)                 # 铺石
    under = smoothstep(0.0, -1.2, h)
    col = _mix(col, (0.35, 0.55, 0.60), under * 0.8)             # 海床
    return col


def _assign_vertex_colors(me, co_bl, sample):
    """co_bl: Blender 顶点坐标 (x, -z, y)。"""
    x = co_bl[:, 0]
    z = -co_bl[:, 1]
    h = co_bl[:, 2]
    rgb = _vertex_colors(x, z, h, sample)
    rgba = np.c_[np.clip(rgb, 0, 1), np.ones(len(rgb))]
    col = me.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="POINT")
    col.data.foreach_set("color", rgba.ravel().astype(np.float32))
    try:
        me.color_attributes.active_color = col
        me.color_attributes.render_color_index = 0
    except Exception as ex:  # noqa
        log("color attr active warn:", ex)
    me.update()


def _prep_material_base():
    mat = bpy.data.materials.get("M_Terrain_Baked")
    if mat is None:
        mat = bpy.data.materials.new("M_Terrain_Baked")
    mat.use_nodes = True
    nt = mat.node_tree
    for nd in list(nt.nodes):
        nt.nodes.remove(nd)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (420, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (60, 0)
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["Roughness"].default_value = 0.86
    bsdf.inputs["Specular IOR Level"].default_value = 0.35
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat, nt, bsdf


def _add_tex_node(nt, image, loc, vector=None):
    node = nt.nodes.new("ShaderNodeTexImage")
    node.image = image
    node.location = loc
    node.interpolation = "Linear"
    return node


def _load_image(path, colorspace):
    img = bpy.data.images.load(path, check_existing=False)
    try:
        img.colorspace_settings.name = colorspace
    except Exception as ex:  # noqa
        log("colorspace warn:", ex)
    return img


def _glb_inspect(path):
    data = open(path, "rb").read()
    magic, ver, total = struct.unpack("<III", data[:12])
    jl, jt = struct.unpack("<II", data[12:20])
    js = json.loads(data[20:20 + jl].decode("utf-8"))
    bin_len = struct.unpack("<I", data[20 + jl:20 + jl + 4])[0]
    binc = data[20 + jl + 8:20 + jl + 8 + bin_len]
    acc = js["accessors"]
    info = {"nodes": [], "tris": {}, "attrs": {}, "materials": [m.get("name") for m in js.get("materials", [])],
            "images": len(js.get("images", [])), "size": len(data)}
    for nd in js["nodes"]:
        nm = nd.get("name", "?")
        info["nodes"].append(nm)
        if "mesh" in nd:
            mesh = js["meshes"][nd["mesh"]]
            tris = 0
            attrs = set()
            mn = [1e9, 1e9, 1e9]
            mx = [-1e9, -1e9, -1e9]
            for pr in mesh["primitives"]:
                attrs |= set(pr["attributes"].keys())
                if "indices" in pr:
                    tris += acc[pr["indices"]]["count"] // 3
                else:
                    tris += acc[pr["attributes"]["POSITION"]]["count"] // 3
                a = acc[pr["attributes"]["POSITION"]]
                for k in range(3):
                    if "min" in a:
                        mn[k] = min(mn[k], a["min"][k]); mx[k] = max(mx[k], a["max"][k])
            info["tris"][nm] = tris
            info["attrs"][nm] = sorted(attrs)
            info["bbox_" + nm] = [mn, mx]
    info["extras_collider"] = [nd.get("extras") for nd in js["nodes"] if nd.get("name") == "COL_Terrain"]
    return info


# --------------------------------------------------------------------------------------------
# 锚点生成
# --------------------------------------------------------------------------------------------
GATHER_DEFS = [
    ("gather_apple_roadside", "apple", (-44.4, 39.8), "草坡小路旁的青苹果"),
    ("gather_flower_viewpoint", "flower", (-36.2, 31.4), "观景草坡上的小野花"),
    ("gather_water_cottage", "water", (12.2, 14.2), "小屋门廊旁的清凉泉水"),
    ("gather_apple_station", "apple", (30.6, 11.0), "过山车站台边的苹果"),
    ("gather_shell_beach", "shell", (22.0, -23.2), "海湾暖沙滩上的贝壳"),
    ("gather_flower_slide_meadow", "flower", (-42.5, -19.6), "滑草终点草甸的野花"),
]


def _generate_trees(sample, slope_fn):
    rng = np.random.default_rng(SEED + 101)
    zones = [
        (-46, -25, 19, 47, 60),     # 前景草坡
        (-90, -55, -36, 16, 60),    # 西侧山脊 / 草坡
        (3, 28, 15, 36, 30),        # 小屋周边
        (-12, 44, -19, -9, 30),     # 海湾南岸草甸
        (55, 75, -46, -33, 20),     # 海岬内侧
        (16, 50, 0, 25, 30),        # 过山车坡侧
        (-68, -48, -12, 6, 24),     # 滑草坡两侧
        (-84, -56, 35, 70, 24),     # 西南草坡
    ]
    fixed = [SPAWN_POPPY, SPAWN_PUPPY, CAMERA_XZ, BUGGY_XZ, COTTAGE_XZ, TRAFFIC_XZ,
             COASTER_STATION_XZ, LIGHTHOUSE_XZ, ABUT_W_XZ, ABUT_E_XZ, SLIDE_START_XZ] + [g[2] for g in GATHER_DEFS]
    accepted = []
    per_zone = [4, 5, 4, 2, 2, 4, 2, 3]
    target = 26
    for zone, (x0, x1, z0, z1, cap) in enumerate(zones):
        want = per_zone[zone]
        tries = 0
        got = 0
        while got < want and tries < 8000:
            tries += 1
            x = rng.uniform(x0, x1)
            z = rng.uniform(z0, z1)
            h = sample(x, z)
            if h is None or h < 1.4:
                continue
            d, _ = dist_polyline(np.array([x]), np.array([z]), PATH_DENSE)
            if d[0] < 3.3:
                continue
            d, _ = dist_polyline(np.array([x]), np.array([z]), BRANCH_DENSE)
            if d[0] < 2.8:
                continue
            d, _ = dist_polyline(np.array([x]), np.array([z]), SLIDE_DENSE)
            if d[0] < 3.0:
                continue
            d, _ = dist_polyline(np.array([x]), np.array([z]), COASTER_DENSE, closed=True)
            if d[0] < 3.8:
                continue
            sl = slope_fn(x, z)
            if sl > 25.0:
                continue
            ok = True
            for (fx, fz) in fixed:
                if math.hypot(x - fx, z - fz) < 3.2:
                    ok = False
                    break
            if not ok:
                continue
            for t in accepted:
                if math.hypot(x - t["position"][0], z - t["position"][2]) < 5.0:
                    ok = False
                    break
            if not ok:
                continue
            accepted.append({"position": [round(x, 2), round(h, 2), round(z, 2)],
                             "scale": round(float(rng.uniform(0.82, 1.28)), 2),
                             "yaw": round(float(rng.uniform(-math.pi, math.pi)), 3)})
            got += 1
        if len(accepted) >= target:
            break
    return accepted[:target]


def _resample_polyline(pts, step):
    pts = np.asarray(pts, dtype=np.float64)
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    s = np.r_[0.0, np.cumsum(seg)]
    total = s[-1]
    n = max(2, int(round(total / step)) + 1)
    ss_ = np.linspace(0.0, total, n)
    x = np.interp(ss_, s, pts[:, 0])
    z = np.interp(ss_, s, pts[:, 1])
    return np.stack([x, z], axis=1)


def _pick_even(pts, n):
    pts = np.asarray(pts, dtype=np.float64)
    idx = np.round(np.linspace(0, len(pts) - 1, n)).astype(int)
    return pts[idx]


def build_anchors(sample, slope_fn):
    def P3(x, z, dy=0.0):
        y = sample(x, z)
        return [round(float(x), 3), round(float(y + dy), 3), round(float(z), 3)]

    def dir_yaw(fx, fz, tx, tz):
        return round(math.atan2(tx - fx, tz - fz), 3)

    # 相机越肩：Poppy 右后上方，朝东北海湾 / 石桥 / 灯塔
    cam_y = sample(*CAMERA_XZ) + 2.2
    cam_t = sample(*CAMERA_TARGET_XZ) + 1.15

    path_pts = [[round(float(x), 3), round(float(sample(x, z)), 3), round(float(z), 3)]
                for (x, z) in _resample_polyline(PATH_DENSE, 2.6)]
    branch_pts = [[round(float(x), 3), round(float(sample(x, z)), 3), round(float(z), 3)]
                  for (x, z) in _resample_polyline(BRANCH_DENSE, 2.0)]
    slide_pts = [[round(float(x), 3), round(float(sample(x, z)), 3), round(float(z), 3)]
                 for (x, z) in _pick_even(SLIDE_DENSE, 8)]
    coaster_pts = [P3(x, z) for (x, z) in COASTER_XZ]
    train_pts = [[round(float(x), 3), TRAIN_RAIL_Y, -42.0] for x in np.arange(TRAIN_X0, TRAIN_X1 + 0.01, 2.0)]
    gather = []
    for (gid, kind, (x, z), label) in GATHER_DEFS:
        gather.append({"id": gid, "kind": kind, "position": P3(x, z), "label": label})
    trees = _generate_trees(sample, slope_fn)

    aw = sample(*ABUT_W_XZ)
    ae = sample(*ABUT_E_XZ)
    anchors = {
        "version": 1,
        "name": "coastal_island",
        "coordinate_system": "three.js-Y-up-meters",
        "water_y": 0.0,
        "land_fraction": round(LAND_POLY_frac(), 4),
        "shore_bounds": {"minX": -110, "maxX": 110, "minZ": -110, "maxZ": 110, "minY": -6, "maxY": Y_MAX},
        "shore_height": {"url": "assets/textures/shore_height.png", "width": 512, "height": 512,
                         "minX": -110, "maxX": 110, "minZ": -110, "maxZ": 110, "minY": -6, "maxY": Y_MAX,
                         "row0": "minZ", "col0": "minX", "encoding": f"y={Y_MIN:g}+(v/255)*{Y_MAX - Y_MIN:g}",
                         "note": "row r -> z = -110 + (r+0.5)/512*220, col c -> x = -110 + (c+0.5)/512*220; 由最终可见网格 BVH 采样"},
        "terrain_textures": {
            "albedo": "assets/textures/terrain_baked_albedo.jpg",
            "normal": "assets/textures/terrain_baked_normal.jpg",
            "roughness": "assets/textures/terrain_baked_rough.jpg",
            "size": 2048,
            "uv_convention": "glTF/Three.js(flipY=false): u=(x+110)/220, v=(z+110)/220; row0=z-110(北), col0=x-110(西)",
            "normal_convention": "tangent-space, +X=+u(+x), +Y=+v(+z), glTF/OpenGL; strength ~1.0",
        },
        "bay": {"center": [20.0, 0.0, -42.0], "water_bounds": {"minX": -6.0, "maxX": 46.0, "minZ": -58.0, "maxZ": -27.0},
                "mouth": "north (z < -58) open to sea", "bridge_z": -42.0, "note": "湾底 z≈-42 水深约 -6m；南岸 z≈-27..-18 为暖沙滩/浅岸草甸"},
        "spawn_poppy": P3(*SPAWN_POPPY),
        "spawn_poppy_yaw": round(math.atan2(20.0 - SPAWN_POPPY[0], -42.0 - SPAWN_POPPY[1]), 3),
        "spawn_puppy": P3(*SPAWN_PUPPY),
        "spawn_puppy_yaw": round(math.atan2(20.0 - SPAWN_PUPPY[0], -42.0 - SPAWN_PUPPY[1]) + 0.18, 3),
        "buggy_park": P3(*BUGGY_XZ),
        "buggy_yaw": 2.75,
        "cottage_pos": P3(*COTTAGE_XZ),
        "cottage_yaw": -1.2,
        "traffic_crossing": P3(*TRAFFIC_XZ),
        "traffic_yaw": round(math.atan2(14.0 - 6.0, 10.2 - 1.0), 3),
        "slide_start": P3(*SLIDE_START_XZ),
        "slide_yaw": dir_yaw(SLIDE_XZ[0][0], SLIDE_XZ[0][1], SLIDE_XZ[1][0], SLIDE_XZ[1][1]),
        "slide_path_points": slide_pts,
        "coaster_station": P3(*COASTER_STATION_XZ),
        "coaster_station_yaw": round(math.atan2(34.0 - 23.0, 3.0 - 8.0), 3),
        "coaster_curve_points": coaster_pts,
        "viaduct_pos": [20.0, 0.0, -42.0],
        "viaduct_start": [ABUT_W_XZ[0], VIADUCT_DECK_Y, -42.0],
        "viaduct_end": [ABUT_E_XZ[0], VIADUCT_DECK_Y, -42.0],
        "viaduct_start_ground": [ABUT_W_XZ[0], round(aw, 3), -42.0],
        "viaduct_end_ground": [ABUT_E_XZ[0], round(ae, 3), -42.0],
        "viaduct_deck_y": VIADUCT_DECK_Y,
        "train_curve_points": train_pts,
        "train_rail_y": TRAIN_RAIL_Y,
        "lighthouse_pos": P3(*LIGHTHOUSE_XZ),
        "lighthouse_yaw": -0.75,
        "gather_points": gather,
        "tree_scatter_points": trees,
        "camera_hero": {
            "position": [CAMERA_XZ[0], round(cam_y, 3), CAMERA_XZ[1]],
            "target": [CAMERA_TARGET_XZ[0], round(cam_t, 3), CAMERA_TARGET_XZ[1]],
            "up": [0, 1, 0],
            "fov": 54,
            "near": 0.1,
            "far": 2600,
            "note": "越肩明信片机位：镜头在 Poppy 右后上方（约地表+2.2m），朝东北海湾/跨海石桥/白灯塔",
        },
        "path_points": path_pts,
        "path_branch_points": branch_pts,
        "path_half_width": 1.35,
        "notes": {
            "slide_path": "滑草道起点保持 (-72,6,17.6)，终点由 (-30,-22) 改为 (-36,-20.2) 避开土路；土路在 (-61,5)→(-67,7)→(-70,9)→(-73,10.6)→(-76,9)→(-78,6)→(-78,1)→(-75,-3)→(-71,-6.5)→(-67.5,-10)→(-62,-16) 绕滑草山丘西/北侧一圈（沿坡面缓升到 19m），与滑草道全程保持 ≥3.2m 间距（原建议 (-65,1) 与滑草道近乎重合，故微调；沿线控制点加密到 1.5–2.7m 以保证坡度平滑）",
            "coaster_curve_points": "10 点闭环（首尾均为站台 (28,8)），y 为地表高，高度约 4.6–7.6m 缓坡",
            "viaduct": "桥长 56m 沿 +X：世界 x∈[-8,48]（R03 模块原点 viaduct_pos=[20,0,-42]，局部 x∈[-28,28]）",
            "land_polygon": "有机海岸线（约 60 控制点加密 + 固定种子有机摆动）；总陆地占比见 land_fraction",
            "tree_scatter_points": "已避开水面 / 土路 / 滑草道 / 过山车环线 / 建筑与采集点，贴地 y 由可见网格采样",
        },
    }
    return anchors


def _anchor_selfcheck(anchors, sample):
    """校验全部锚点 y 与可见地形采样误差 < 5cm；并检查是否落在陆地。"""
    rows = []
    worst = 0.0
    def chk(name, p, need_land=True, tol=0.05):
        nonlocal worst
        x, y, z = p
        if isinstance(y, list):
            return
        y2 = sample(x, z)
        err = abs(y - y2)
        worst = max(worst, err)
        land = y > 0.0
        rows.append((name, x, y, z, err, land, need_land))
    chk("spawn_poppy", anchors["spawn_poppy"]); chk("spawn_puppy", anchors["spawn_puppy"])
    chk("buggy_park", anchors["buggy_park"]); chk("cottage_pos", anchors["cottage_pos"])
    chk("traffic_crossing", anchors["traffic_crossing"]); chk("slide_start", anchors["slide_start"])
    chk("coaster_station", anchors["coaster_station"]); chk("lighthouse_pos", anchors["lighthouse_pos"])
    chk("viaduct_start_ground", anchors["viaduct_start_ground"]); chk("viaduct_end_ground", anchors["viaduct_end_ground"])
    chk("camera_hero.position", [anchors["camera_hero"]["position"][0], round(anchors["camera_hero"]["position"][1] - 2.2, 3), anchors["camera_hero"]["position"][2]])
    for i, p in enumerate(anchors["slide_path_points"]):
        chk("slide_path[%d]" % i, p)
    for i, p in enumerate(anchors["coaster_curve_points"]):
        chk("coaster_curve[%d]" % i, p)
    for i, p in enumerate(anchors["path_points"]):
        chk("path[%d]" % i, p)
    for i, p in enumerate(anchors["path_branch_points"]):
        chk("branch[%d]" % i, p)
    for g in anchors["gather_points"]:
        chk(g["id"], g["position"])
    for i, t in enumerate(anchors["tree_scatter_points"]):
        chk("tree[%d]" % i, t["position"])
    return rows, worst


def _upsample2d(a, n):
    a = np.asarray(a, dtype=np.float64)
    m = a.shape[0]
    xi = (np.arange(n, dtype=np.float64) + 0.5) * m / n - 0.5
    i0 = np.clip(np.floor(xi).astype(np.int64), 0, m - 2)
    f = np.clip(xi - i0, 0.0, 1.0)
    a0 = a[i0, :] * (1 - f)[:, None] + a[i0 + 1, :] * f[:, None]
    return a0[:, i0] * (1 - f)[None, :] + a0[:, i0 + 1] * f[None, :]


def main_blender():
    t_start = time.time()
    log("Blender", bpy.app.version_string, "| root:", ROOT)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    for d in (TEX_DIR, os.path.dirname(PATH_GLB), os.path.dirname(PATH_BLEND),
              os.path.dirname(PATH_ANCHORS_A), os.path.dirname(PATH_ANCHORS_B)):
        os.makedirs(d, exist_ok=True)
    tmp_dir = tempfile.mkdtemp(prefix="r02_")

    # ---------- 1. 可见地形 SM_Island_Coastal ----------
    ob_sm, me_sm = _build_visible_object()
    bvh, co_bl, tris_sm = _bvh_object(me_sm)
    bvh, co_bl = _enforce_buttress(me_sm, bvh)
    n_sm = len(tris_sm)
    log("SM_Island_Coastal: %d tris, %d verts, bbox y[%.2f..%.2f]" % (
        n_sm, len(me_sm.vertices), co_bl[:, 2].min(), co_bl[:, 2].max()))
    sample = _make_sampler(bvh)

    def slope_fn(x, z, e=1.0):
        return float(math.degrees(math.atan(math.hypot(
            (sample(x + e, z) - sample(x - e, z)) / (2 * e),
            (sample(x, z + e) - sample(x, z - e)) / (2 * e)))))

    # ---------- 2. 锚点 ----------
    anchors = build_anchors(sample, slope_fn)
    log("anchors: trees=%d gather=%d path_pts=%d slide_pts=%d" % (
        len(anchors["tree_scatter_points"]), len(anchors["gather_points"]),
        len(anchors["path_points"]), len(anchors["slide_path_points"])))

    # ---------- 3. shore_height.png 高度栅格（对最终可见网格 BVH 采样） ----------
    gs = -HALF + (np.arange(N_SHORE) + 0.5) * WORLD / N_SHORE
    Xs, Zs = np.meshgrid(gs, gs)      # row = z 索引（row0 = z=-110 北），col = x
    Hs = _sample_grid_y(bvh, Xs, Zs)
    shore_u8 = np.clip(np.round((Hs - Y_MIN) / (Y_MAX - Y_MIN) * 255.0), 0, 255).astype(np.uint8)
    log("shore grid sampled: land(h>0) fraction %.4f, min %.2f max %.2f" % (
        float((Hs > 0).mean()), Hs.min(), Hs.max()))

    # ---------- 4. 低面碰撞体 COL_Terrain ----------
    ob_col, me_col = _build_collider_from_visible(me_sm)
    log("COL_Terrain: %d tris, %d verts" % (len(me_col.polygons), len(me_col.vertices)))

    # ---------- 5. 1024 中间场（供烘焙贴图） ----------
    t0 = time.time()
    gf = -HALF + (np.arange(N_FIELD) + 0.5) * WORLD / N_FIELD
    Xf, Zf = np.meshgrid(gf, gf)
    # H 在 640×640 上求值后双线性升采样到 1024（平滑场，几乎无损；显著省时）
    NF = 640
    g2 = -HALF + (np.arange(NF) + 0.5) * WORLD / NF
    X2, Z2 = np.meshgrid(g2, g2)
    H640 = base_height(X2, Z2, with_relief=True)
    H_f = _upsample2d(H640, N_FIELD).astype(np.float32)
    D_f = poly_sdf(Xf, Zf).astype(np.float32)
    C_f = cliff_mask(Xf, Zf).astype(np.float32)
    path_c = catmull_rom_values(PATH_XZ, PATH_H, 2.6)[:, :2]
    branch_c = catmull_rom_values(BRANCH_XZ, BRANCH_H, 2.0)[:, :2]
    slide_c = catmull_rom_values(SLIDE_XZ, SLIDE_H, 2.4)[:, :2]
    coaster_c = catmull_rom_closed(COASTER_XZ, 2.4, closed=True)
    PD_f, PLAT_f = dist_polyline(Xf, Zf, path_c)
    BD_f, BLAT_f = dist_polyline(Xf, Zf, branch_c)
    SD_f, _ = dist_polyline(Xf, Zf, slide_c)
    CD_f, _ = dist_polyline(Xf, Zf, coaster_c, closed=True)
    TAL_f, TLAT_f = traffic_coords(Xf, Zf)
    log("1024 fields done in %.1fs" % (time.time() - t0))
    npz_path = os.path.join(tmp_dir, "r02_fields.npz")
    np.savez(npz_path, H=H_f, D=D_f, C=C_f, PD=PD_f.astype(np.float32), PLAT=PLAT_f.astype(np.float32),
             BD=BD_f.astype(np.float32), BLAT=BLAT_f.astype(np.float32),
             SD=SD_f.astype(np.float32), CD=CD_f.astype(np.float32),
             TAL=TAL_f.astype(np.float32), TLAT=TLAT_f.astype(np.float32), SHORE=shore_u8)

    # ---------- 6. 顶点色 ----------
    _assign_vertex_colors(me_sm, co_bl, sample)

    # ---------- 7. 贴图烘焙（系统 Python + Pillow） ----------
    t0 = time.time()
    tex_py = os.path.join(tmp_dir, "r02_tex_bake.py")
    with open(tex_py, "w") as fh:
        fh.write(TEX_BAKE_SCRIPT)
    res = subprocess.run([SYS_PY, tex_py, npz_path, TEX_DIR, RAW_CC0, tmp_dir],
                         capture_output=True, text=True)
    log(res.stdout.strip())
    if res.returncode != 0:
        log("TEX STDOUT:", res.stdout)
        log("TEX STDERR:", res.stderr)
        raise RuntimeError("texture bake failed")
    log("texture bake %.1fs" % (time.time() - t0))

    # ---------- 8. 材质（glb 用 512 内嵌 albedo；blend 用 2048 三张贴图） ----------
    mat, nt, bsdf = _prep_material_base()
    me_sm.materials.clear()
    me_sm.materials.append(mat)
    img512 = _load_image(os.path.join(tmp_dir, "r02_albedo_512.jpg"), "sRGB")
    tex = _add_tex_node(nt, img512, (-380, 160))
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    # ---------- 9. 导出 GLB（仅 SM_Island_Coastal + COL_Terrain） ----------
    bpy.ops.object.select_all(action="DESELECT")
    ob_sm.select_set(True)
    ob_col.select_set(True)
    bpy.context.view_layer.objects.active = ob_sm
    if os.path.exists(PATH_GLB):
        os.remove(PATH_GLB)
    bpy.ops.export_scene.gltf(
        filepath=PATH_GLB, export_format="GLB", use_selection=True, export_yup=True,
        export_apply=True, export_extras=True, export_materials="EXPORT",
        export_texcoords=True, export_normals=True,
        export_vertex_color="ACTIVE", export_all_vertex_colors=False)
    log("GLB exported: %.1f KB" % (os.path.getsize(PATH_GLB) / 1024.0))

    # ---------- 10. blend 用 2048 PBR 贴图材质 ----------
    img_a = _load_image(PATH_ALBEDO, "sRGB")
    img_n = _load_image(PATH_NORMAL, "Non-Color")
    img_r = _load_image(PATH_ROUGH, "Non-Color")
    # 移除临时 512 节点
    for nd in list(nt.nodes):
        if nd.bl_idname == "ShaderNodeTexImage":
            nt.nodes.remove(nd)
    if img512.users == 0:
        bpy.data.images.remove(img512)
    t_albedo = _add_tex_node(nt, img_a, (-420, 240))
    nt.links.new(t_albedo.outputs["Color"], bsdf.inputs["Base Color"])
    t_rough = _add_tex_node(nt, img_r, (-420, -80))
    nt.links.new(t_rough.outputs["Color"], bsdf.inputs["Roughness"])
    t_norm = _add_tex_node(nt, img_n, (-680, -360))
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.location = (-340, -360)
    nmap.inputs["Strength"].default_value = 1.0
    nt.links.new(t_norm.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    for img in (img_a, img_n, img_r, t_albedo.image, t_rough.image, t_norm.image):
        try:
            if img.packed_file is None:
                img.pack()
        except Exception as ex:  # noqa
            log("pack warn:", ex)

    # 参考渲染：相机 + 太阳 + 天空（不导出到 glb）
    ch = anchors["camera_hero"]
    cam_data = bpy.data.cameras.new("Camera_Hero")
    cam_data.sensor_fit = "VERTICAL"
    cam_data.angle = math.radians(float(ch["fov"]))
    cam_data.clip_start = 0.1
    cam_data.clip_end = 2600.0
    cam_ob = bpy.data.objects.new("Camera_Hero", cam_data)
    cam_pos = Vector((ch["position"][0], -ch["position"][2], ch["position"][1]))
    cam_tgt = Vector((ch["target"][0], -ch["target"][2], ch["target"][1]))
    cam_ob.location = cam_pos
    cam_ob.rotation_euler = (cam_tgt - cam_pos).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(cam_ob)
    scene.camera = cam_ob
    sun_data = bpy.data.lights.new("Sun_Key", "SUN")
    sun_data.energy = 3.2
    sun_ob = bpy.data.objects.new("Sun_Key", sun_data)
    sun_ob.rotation_euler = (math.radians(52.0), 0.0, math.radians(-38.0))
    scene.collection.objects.link(sun_ob)
    world = bpy.data.worlds.new("World_Coastal")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg is not None:
        bg.inputs[0].default_value = (0.42, 0.62, 0.88, 1.0)
        bg.inputs[1].default_value = 1.0
    scene.world = world
    try:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
    except Exception:  # noqa
        pass
    ob_col.hide_render = True

    # ---------- 11. 保存 blend ----------
    bpy.ops.wm.save_as_mainfile(filepath=PATH_BLEND, compress=True)
    log("BLEND saved: %.1f MB" % (os.path.getsize(PATH_BLEND) / 1e6))

    # ---------- 12. 写 anchors（两份）+ 自检 ----------
    txt = json.dumps(anchors, ensure_ascii=False, indent=2) + "\n"
    for pth in (PATH_ANCHORS_A, PATH_ANCHORS_B):
        with open(pth, "w", encoding="utf-8") as fh:
            fh.write(txt)
    json.loads(txt)

    rows, worst = _anchor_selfcheck(anchors, sample)
    bad_land = [r for r in rows if r[6] and not r[5]]
    log("anchor self-check: %d points, worst |y_anchor - y_mesh| = %.4f m (<0.05: %s), on-land violations: %d" % (
        len(rows), worst, worst < 0.05, len(bad_land)))
    for r in rows[:0]:
        pass

    # 水域 / 桥台 / 地标关键点检查
    keypts = [("bay_center", 20, -42), ("bay_west_-5", -5, -42), ("bay_east_45", 45, -42),
              ("bay_shore_s", 20, -25), ("bay_mouth", 20, -70), ("abut_w", ABUT_W_XZ[0], ABUT_W_XZ[1]),
              ("abut_e", ABUT_E_XZ[0], ABUT_E_XZ[1]), ("lighthouse", LIGHTHOUSE_XZ[0], LIGHTHOUSE_XZ[1])]
    log("key ground heights:")
    for (nm, x, z) in keypts:
        log("   %-12s (%6.1f,%6.1f) y=%7.3f" % (nm, x, z, sample(x, z)))

    # ---------- 13. 产物检查 ----------
    info = _glb_inspect(PATH_GLB)
    log("GLB inspect:", json.dumps({k: info[k] for k in ("nodes", "tris", "attrs", "materials", "images", "size", "extras_collider")}, ensure_ascii=False))
    for nm in ("SM_Island_Coastal", "COL_Terrain"):
        b = info.get("bbox_" + nm)
        if b:
            log("   bbox(%s) glTF-Yup min=%s max=%s" % (nm, [round(v, 2) for v in b[0]], [round(v, 2) for v in b[1]]))
    sizes = {p: (os.path.getsize(p) if os.path.exists(p) else -1) for p in
             (PATH_GLB, PATH_SHORE, PATH_ALBEDO, PATH_ROUGH, PATH_NORMAL, PATH_BLEND, PATH_ANCHORS_A, PATH_ANCHORS_B)}
    for k, v in sizes.items():
        log("   file %-72s %10d bytes" % (os.path.relpath(k, ROOT), v))
    try:
        from PIL import Image  # noqa (Blender 自带 Python 未必有 PIL，失败则忽略)
    except Exception:
        pass

    log("DONE in %.1fs" % (time.time() - t_start))


if __name__ == "__main__":
    if not HAS_BPY:
        _self_check_analytic()
    else:
        main_blender()
