#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_foliage.py -- 《光之积木岛》路线 2 · R03-B 植被资产（Blender 4.5.3 LTS + 程序化 Alpha 贴图）

可复现入口：
  /Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/build_foliage.py
  （可选追加 `-- --preview`，额外用 Eevee 渲染预览图到 /tmp/foliage_preview_*.png）

产出（相对工作区根目录）：
  assets/blend/foliage.blend                                        可编辑模型（无默认 Cube）
  apps/web-prototype/public/assets/models/SM_CoastalTree.glb        海岸阔叶大树（1 mesh / 2 材质槽）
  apps/web-prototype/public/assets/models/SM_GrassClump.glb         弯曲草叶 + 野花簇（1 mesh / 2 材质槽）
  apps/web-prototype/public/assets/textures/foliage_leaf_cluster.png         512x512 RGBA cutout 叶片簇
  apps/web-prototype/public/assets/textures/foliage_leaf_cluster_normal.png  512x512 派生法线（外部保留，可选）

坐标约定：几何以 Three.js 坐标 (X 右, Y 上, Z 朝前) 建模，写入 Blender 时转换为 (X, -Z, Y)；
glTF 导出 export_yup=True 后还原为 Three.js 坐标。原点位于根部中心 y=0。
叶片贴图完全程序化生成（numpy + 纯 Python 写 PNG，固定 seed），不依赖任何外部素材。
"""
import bpy
import json
import math
import os
import struct
import sys
import time
import zlib

import numpy as np

T_START = time.time()
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
TEX_DIR = os.path.join(ROOT, "apps", "web-prototype", "public", "assets", "textures")
MODEL_DIR = os.path.join(ROOT, "apps", "web-prototype", "public", "assets", "models")
BLEND_DIR = os.path.join(ROOT, "assets", "blend")
LEAF_TEX = os.path.join(TEX_DIR, "foliage_leaf_cluster.png")
LEAF_NORMAL = os.path.join(TEX_DIR, "foliage_leaf_cluster_normal.png")
TREE_GLB = os.path.join(MODEL_DIR, "SM_CoastalTree.glb")
GRASS_GLB = os.path.join(MODEL_DIR, "SM_GrassClump.glb")
BLEND_PATH = os.path.join(BLEND_DIR, "foliage.blend")
TEX_PREVIEW = "/tmp/foliage_preview_leaf_texture.png"

SEED = 20251225
ALPHA_CUTOFF = 0.40
_argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
PREVIEW = "--preview" in _argv
TEX_ONLY = "--tex-only" in _argv


# ======================================================================================
# 0. 通用小工具
# ======================================================================================
def log(*a):
    print("[foliage]", *a, flush=True)


def clip01(x):
    return np.clip(x, 0.0, 1.0)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def srgb_to_lin(c):
    out = []
    for v in c:
        out.append(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4)
    return tuple(float(x) for x in out)


def v_add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def v_sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def v_mul(a, s):
    return (a[0] * s, a[1] * s, a[2] * s)


def v_dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def v_cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def v_norm(a):
    l = math.sqrt(max(1e-12, v_dot(a, a)))
    return (a[0] / l, a[1] / l, a[2] / l)


def v_lerp(a, b, t):
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)


def write_png(path, arr):
    """arr: uint8 (H, W, C) C in {3, 4}, row 0 = top."""
    arr = np.ascontiguousarray(arr, dtype=np.uint8)
    h, w, c = arr.shape
    assert c in (3, 4)
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw.extend(arr[y].tobytes())

    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2 if c == 3 else 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as f:
        f.write(png)


# ======================================================================================
# 1. 程序化叶片簇贴图（512x512 RGBA cutout）
# ======================================================================================
def make_leaf_texture(tex_path, normal_path, preview_path):
    """多枝条放射状叶簇：8 条枝梢 + 中心暗叶 + 60 余片带主脉/侧脉/亮缘/明暗的叶片。
    在 1024 工作分辨率下逐叶解析光栅化并预乘合成，再 2x 面积降采样到 512。
    """
    rng = np.random.default_rng(SEED + 11)
    W = 1024
    # 低频噪声（给叶面加细微明暗纹理）
    noise = rng.normal(size=(W, W))
    for _ in range(3):
        noise = (
            2.0 * noise
            + np.roll(noise, 1, 0)
            + np.roll(noise, -1, 0)
            + np.roll(noise, 1, 1)
            + np.roll(noise, -1, 1)
        ) / 6.0
    noise /= max(1e-6, float(noise.std()))

    # ---------- 1.1 枝梢与叶片布局 ----------
    shoots = []
    n_shoots = 9
    a0 = rng.uniform(0.0, 2.0 * math.pi)
    for k in range(n_shoots):
        ang = a0 + 2.0 * math.pi * k / n_shoots + rng.uniform(-0.15, 0.15)
        base_r = rng.uniform(0.030, 0.085)
        base = (0.5 + math.cos(ang) * base_r, 0.5 + math.sin(ang) * base_r)
        shoot_len = rng.uniform(0.200, 0.240)
        end = (base[0] + math.cos(ang) * shoot_len, base[1] + math.sin(ang) * shoot_len)
        shoots.append(dict(ang=ang, base=base, end=end, length=shoot_len))

    leaves = []
    # 中心填空叶（后层、略暗）
    for ci in range(26):
        ang = rng.uniform(0.0, 2.0 * math.pi)
        rr = rng.uniform(0.008, 0.19)
        L = rng.uniform(0.105, 0.150)
        leaves.append(
            dict(
                cx=0.5 + math.cos(ang) * rr,
                cy=0.5 + math.sin(ang) * rr,
                ang=ang + rng.uniform(-0.6, 0.6),
                length=L,
                hw=L * rng.uniform(0.34, 0.44),
                bend=rng.uniform(-0.22, 0.22),
                layer=0 if ci < 18 else 1,
            )
        )
    # 每条枝梢：左右互生 6 片叶（由大到小）+ 1 片顶叶
    for sh in shoots:
        n_side = 9
        perp = (-math.sin(sh["ang"]), math.cos(sh["ang"]))
        for i in range(n_side):
            f = 0.10 + 0.78 * (i + rng.uniform(0.0, 0.35)) / n_side
            side = 1.0 if i % 2 == 0 else -1.0
            la = sh["ang"] + side * rng.uniform(0.50, 0.92) + rng.uniform(-0.10, 0.10)
            L = (0.178 - 0.072 * f) * rng.uniform(0.88, 1.10)
            off = side * rng.uniform(0.012, 0.030)
            px = (
                sh["base"][0]
                + math.cos(sh["ang"]) * (f * sh["length"])
                + perp[0] * off
                + math.cos(la) * (L * 0.27)
            )
            py = (
                sh["base"][1]
                + math.sin(sh["ang"]) * (f * sh["length"])
                + perp[1] * off
                + math.sin(la) * (L * 0.27)
            )
            layer = 0 if i < 2 else (1 if i < 4 else 2)
            leaves.append(
                dict(
                    cx=px,
                    cy=py,
                    ang=la,
                    length=L,
                    hw=L * rng.uniform(0.34, 0.44),
                    bend=rng.uniform(-0.20, 0.20),
                    layer=layer,
                )
            )
        tipL = rng.uniform(0.120, 0.150)
        tipang = sh["ang"] + rng.uniform(-0.18, 0.18)
        leaves.append(
            dict(
                cx=sh["end"][0] + math.cos(tipang) * tipL * 0.34,
                cy=sh["end"][1] + math.sin(tipang) * tipL * 0.34,
                ang=tipang,
                length=tipL,
                hw=tipL * rng.uniform(0.32, 0.40),
                bend=rng.uniform(-0.18, 0.18),
                layer=2,
            )
        )

    # 归一化：按 95 分位半径缩放（避免单个最长叶尖把整簇缩得很小），再对越界叶尖做小幅内推
    def leaf_extent_points(lf):
        ex, ey = math.cos(lf["ang"]), math.sin(lf["ang"])
        nx, ny = -ey, ex
        pts = []
        for uu in (0.06, 0.25, 0.5, 0.75, 0.93):
            ww = (math.sin(math.pi * uu) ** 0.62) * (1.0 - 0.30 * uu)
            for sgn in (-1.0, 1.0):
                px = lf["cx"] + ex * (uu - 0.5) * lf["length"] + nx * ww * lf["hw"] * sgn
                py = lf["cy"] + ey * (uu - 0.5) * lf["length"] + ny * ww * lf["hw"] * sgn
                pts.append((px, py))
        return pts

    all_r = []
    for lf in leaves:
        for px, py in leaf_extent_points(lf):
            all_r.append(math.hypot(px - 0.5, py - 0.5))
    r95 = float(np.percentile(all_r, 95))
    scale = min(1.14, 0.462 / max(r95, 1e-6))
    for lf in leaves:
        lf["cx"] = 0.5 + (lf["cx"] - 0.5) * scale
        lf["cy"] = 0.5 + (lf["cy"] - 0.5) * scale
        lf["length"] *= scale
        lf["hw"] *= scale
    for sh in shoots:
        sh["base"] = (0.5 + (sh["base"][0] - 0.5) * scale, 0.5 + (sh["base"][1] - 0.5) * scale)
        sh["end"] = (0.5 + (sh["end"][0] - 0.5) * scale, 0.5 + (sh["end"][1] - 0.5) * scale)
        sh["length"] *= scale
    # 越界叶尖（半径 > 0.478）小幅把整片叶往中心推
    for _ in range(3):
        for lf in leaves:
            worst_r, worst_p = 0.0, None
            for px, py in leaf_extent_points(lf):
                rr = math.hypot(px - 0.5, py - 0.5)
                if rr > worst_r:
                    worst_r, worst_p = rr, (px, py)
            if worst_r > 0.478 and worst_p is not None:
                dx = (worst_p[0] - 0.5) / worst_r
                dy = (worst_p[1] - 0.5) / worst_r
                push = worst_r - 0.478
                lf["cx"] -= dx * push
                lf["cy"] -= dy * push
    far = max(max(math.hypot(px - 0.5, py - 0.5) for px, py in leaf_extent_points(lf)) for lf in leaves)
    log("texture layout: leaves=%d scale=%.3f max_radius=%.3f" % (len(leaves), scale, far))

    # ---------- 1.2 叶色（sRGB 空间调色，层次由后往前由暗到亮） ----------
    deep = np.array([0.165, 0.355, 0.115])
    mid = np.array([0.275, 0.520, 0.160])
    warm = np.array([0.520, 0.665, 0.215])
    for i, lf in enumerate(leaves):
        hue = float(np.clip(rng.normal(0.48, 0.25), 0.0, 1.0))
        layer_dim = {0: np.array([0.84, 0.90, 0.88]), 1: np.array([0.93, 0.96, 0.94]), 2: np.array([1.0, 1.0, 1.0])}[
            lf["layer"]
        ]
        base_col = (deep * (1.0 - 0.35 - 0.65 * hue * 0.6) + mid * (0.35 + 0.65 * hue * 0.6)) * rng.uniform(
            0.88, 1.04
        )
        tip_col = (mid * (1.0 - 0.30 - 0.5 * hue * 0.7) + warm * (0.30 + 0.5 * hue * 0.7)) * rng.uniform(0.95, 1.06)
        lf["base"] = np.clip(base_col * layer_dim, 0.0, 1.0)
        lf["tip"] = np.clip(tip_col * layer_dim, 0.0, 1.0)
        lf["vein"] = np.array([0.56, 0.70, 0.30]) * layer_dim
        lf["rim"] = np.array([0.62, 0.74, 0.30]) * layer_dim
        lf["bright"] = rng.uniform(0.92, 1.07)
        lf["phase"] = rng.uniform(0.0, 4.0)

    # ---------- 1.3 合成缓冲（预乘，1024） ----------
    C = np.zeros((W, W, 3), dtype=np.float64)
    A = np.zeros((W, W), dtype=np.float64)

    def draw_stem(p0, p1, w0, w1, col):
        cxp = np.array([p0[0] * W, p0[1] * W])
        dxp = np.array([(p1[0] - p0[0]) * W, (p1[1] - p0[1]) * W])
        rr = max(w0, w1) * W + 3.0
        x0 = max(0, int(math.floor(min(cxp[0], cxp[0] + dxp[0]) - rr)))
        x1 = min(W, int(math.ceil(max(cxp[0], cxp[0] + dxp[0]) + rr)) + 1)
        y0 = max(0, int(math.floor(min(cxp[1], cxp[1] + dxp[1]) - rr)))
        y1 = min(W, int(math.ceil(max(cxp[1], cxp[1] + dxp[1]) + rr)) + 1)
        if x1 <= x0 or y1 <= y0:
            return
        ys, xs = np.mgrid[y0:y1, x0:x1]
        px = (xs + 0.5 - cxp[0])
        py = (ys + 0.5 - cxp[1])
        dd = float(dxp[0] ** 2 + dxp[1] ** 2) + 1e-9
        tproj = np.clip((px * dxp[0] + py * dxp[1]) / dd, 0.0, 1.0)
        qx = px - tproj * dxp[0]
        qy = py - tproj * dxp[1]
        dist = np.sqrt(qx * qx + qy * qy)
        rad = (w0 + (w1 - w0) * tproj) * W
        alpha = np.clip((rad - dist) / 1.15 + 0.5, 0.0, 1.0)
        C[y0:y1, x0:x1] = C[y0:y1, x0:x1] * (1.0 - alpha[..., None]) + col[None, None, :] * alpha[..., None]
        A[y0:y1, x0:x1] = A[y0:y1, x0:x1] * (1.0 - alpha) + alpha

    stem_col = np.array([0.26, 0.22, 0.10])
    for sh in shoots:
        draw_stem((0.5, 0.5), sh["base"], 0.0075, 0.0060, stem_col * 0.85)
        draw_stem(sh["base"], sh["end"], 0.0060, 0.0016, stem_col)

    def draw_leaf(lf, n_col):
        ex, ey = math.cos(lf["ang"]), math.sin(lf["ang"])
        nx, ny = -ey, ex
        L = lf["length"]
        hw_px = lf["hw"] * W
        cxp = lf["cx"] * W
        cyp = lf["cy"] * W
        pad = 10.0
        ext_u = L * W * 0.5 + pad
        ext_v = lf["hw"] * W * (1.15 + abs(lf["bend"])) + pad
        ext_x = abs(ex) * ext_u + abs(nx) * ext_v
        ext_y = abs(ey) * ext_u + abs(ny) * ext_v
        x0 = max(0, int(math.floor(cxp - ext_x)))
        x1 = min(W, int(math.ceil(cxp + ext_x)) + 1)
        y0 = max(0, int(math.floor(cyp - ext_y)))
        y1 = min(W, int(math.ceil(cyp + ext_y)) + 1)
        if x1 <= x0 or y1 <= y0:
            return
        ys, xs = np.mgrid[y0:y1, x0:x1]
        xs = xs + 0.5
        ys = ys + 0.5
        u = ((xs - cxp) * ex + (ys - cyp) * ey) / (L * W) + 0.5
        tt = np.clip(u, 0.0, 1.0)
        wshape = np.sin(np.pi * tt) ** 0.62 * (1.0 - 0.30 * tt)  # 叶宽轮廓：基部圆润、叶尖收细
        vc = ((xs - cxp) * nx + (ys - cyp) * ny) / hw_px - lf["bend"] * (2.0 * tt - 1.0) ** 2
        a_side = np.clip((wshape - np.abs(vc)) * hw_px / 1.25, 0.0, 1.0)
        a_end = np.clip(np.minimum(u, 1.0 - u) * L * W / 1.2, 0.0, 1.0)
        alpha = a_side * a_end * ((u > 0.0) & (u < 1.0))
        if float(alpha.max()) < 1e-4:
            return

        rel = np.clip(vc / np.maximum(wshape, 1e-3), -1.0, 1.0)
        # 沿叶长由基部暗绿到叶尖亮黄绿
        col = lf["base"][None, None, :] * (1.0 - tt[..., None]) + lf["tip"][None, None, :] * tt[..., None]
        # 明暗：基部暗、叶尖亮；沿叶宽圆柱明暗（中脊亮、叶缘暗）
        shade = (
            (0.70 + 0.36 * tt)
            * (1.0 - 0.16 * np.abs(rel) ** 1.6)
            * (0.82 + 0.18 * np.clip(tt / 0.25, 0.0, 1.0))
            * lf["bright"]
        )
        col = np.clip(col * shade[..., None], 0.0, 1.0)

        # 主脉
        midrib = np.exp(-(vc / 0.065) ** 2) * (1.0 - 0.45 * tt)
        col = col * (1.0 - 0.34 * midrib[..., None]) + lf["vein"][None, None, :] * (0.34 * midrib[..., None])
        # 侧脉（人字形，向叶尖方向斜出）
        phase = tt * 5.4 - np.abs(vc) * 0.95 + lf["phase"]
        dph = np.abs(phase - np.round(phase))
        vein = np.exp(-(dph / 0.075) ** 2) * (np.abs(vc) < wshape * 0.93) * (1.0 - 0.30 * tt)
        col = col * (1.0 - 0.24 * vein[..., None]) + lf["vein"][None, None, :] * (0.24 * vein[..., None])
        # 亮缘
        edge = np.clip(np.abs(vc) / np.maximum(wshape, 1e-3), 0.0, 1.0) ** 6
        col = col * (1.0 - 0.22 * edge[..., None]) + lf["rim"][None, None, :] * (0.22 * edge[..., None])
        # 叶尖暖黄绿高光
        tipw = smoothstep(0.72, 1.0, tt)
        col = col * (1.0 - 0.22 * tipw[..., None]) + lf["tip"][None, None, :] * (0.22 * tipw[..., None])
        # 细噪声
        col = np.clip(col * (1.0 + 0.075 * n_col[y0:y1, x0:x1])[..., None], 0.0, 1.0)

        C[y0:y1, x0:x1] = C[y0:y1, x0:x1] * (1.0 - alpha[..., None]) + col * alpha[..., None]
        A[y0:y1, x0:x1] = A[y0:y1, x0:x1] * (1.0 - alpha) + alpha

    order = sorted(range(len(leaves)), key=lambda i: (leaves[i]["layer"], float(rng.random())))
    for i in order:
        draw_leaf(leaves[i], noise)

    # ---------- 1.4 2x 降采样 + 反预乘 + 透明区颜色外扩 ----------
    A2 = A.reshape(512, 2, 512, 2).mean(axis=(1, 3))
    C2 = C.reshape(512, 2, 512, 2, 3).mean(axis=(1, 3))
    rgb = np.clip(C2 / np.maximum(A2, 1e-5)[..., None], 0.0, 1.0)
    mask = A2 > 0.02
    fill = rgb.copy()
    have = mask.astype(np.float64)
    for _ in range(10):
        acc = np.zeros_like(fill)
        wsum = np.zeros_like(have)
        for ax, sh in ((0, 1), (0, -1), (1, 1), (1, -1)):
            acc += np.roll(fill * have[..., None], sh, axis=ax)
            wsum += np.roll(have, sh, axis=ax)
        new = (have < 0.5) & (wsum > 0.0)
        fill[new] = acc[new] / wsum[new][..., None]
        have = np.where(new, 1.0, have)
    fill[have < 0.5] = np.array([0.14, 0.36, 0.10])
    rgba = np.empty((512, 512, 4), dtype=np.uint8)
    rgba[..., :3] = (np.clip(fill, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    rgba[..., 3] = (np.clip(A2, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    write_png(tex_path, rgba)

    n_leaves = len(leaves)
    stats = dict(
        leaves=n_leaves,
        shoots=len(shoots),
        alpha_cov04=float((A2 >= ALPHA_CUTOFF).mean()),
        alpha_soft=float(((A2 > 0.02) & (A2 < ALPHA_CUTOFF)).mean()),
        alpha_zero=float((A2 <= 0.02).mean()),
    )
    log(
        "leaf texture: %d leaves / %d shoots, opaque(a>=%.2f)=%.1f%%, soft=%.1f%%, transparent=%.1f%%"
        % (
            n_leaves,
            len(shoots),
            ALPHA_CUTOFF,
            stats["alpha_cov04"] * 100.0,
            stats["alpha_soft"] * 100.0,
            stats["alpha_zero"] * 100.0,
        )
    )

    # ---------- 1.5 派生切线空间法线（可选外部文件） ----------
    lum = 0.299 * fill[..., 0] + 0.587 * fill[..., 1] + 0.114 * fill[..., 2]
    hmap = 0.62 * A2 + 0.38 * lum
    for _ in range(4):
        hmap = (
            2.0 * hmap
            + np.roll(hmap, 1, 0)
            + np.roll(hmap, -1, 0)
            + np.roll(hmap, 1, 1)
            + np.roll(hmap, -1, 1)
        ) / 6.0
    gx = (np.roll(hmap, -1, 1) - np.roll(hmap, 1, 1)) * 0.5
    gy = (np.roll(hmap, -1, 0) - np.roll(hmap, 1, 0)) * 0.5  # d/d(row) = -d/d(up)
    strength = 3.2
    nx = -gx * strength
    ny = gy * strength
    nz = np.ones_like(nx)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    nrm = np.stack([nx / ln, ny / ln, nz / ln], axis=-1)
    nimg = np.empty((512, 512, 3), dtype=np.uint8)
    nimg[...] = (np.clip(nrm * 0.5 + 0.5, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    write_png(normal_path, nimg)

    # ---------- 1.6 贴图预览（左：原始柔边；右：MASK@0.40 裁切） ----------
    bg = np.array([0.60, 0.77, 0.90])
    a_soft = A2[..., None]
    left = fill * a_soft + bg[None, None, :] * (1.0 - a_soft)
    cut = (A2 >= ALPHA_CUTOFF)[..., None].astype(np.float64)
    right = fill * cut + bg[None, None, :] * (1.0 - cut)
    sheet = np.concatenate([left, right], axis=1)
    write_png(preview_path, (np.clip(sheet, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8))
    return stats


# ======================================================================================
# 2. 网格构建器（Three.js 坐标建模 -> Blender 坐标）
# ======================================================================================
class Builder:
    def __init__(self):
        self.verts = []
        self.normals = []
        self.colors = []
        self.faces = []
        self.face_mat = []
        self.face_uv = []

    def v(self, p, n, c):
        # Three (X,Y,Z) -> Blender (X,-Z,Y)
        self.verts.append((p[0], -p[2], p[1]))
        l = math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) or 1.0
        n = (n[0] / l, n[1] / l, n[2] / l)
        self.normals.append((n[0], -n[2], n[1]))
        self.colors.append((float(c[0]), float(c[1]), float(c[2]), 1.0))
        return len(self.verts) - 1

    def face(self, idxs, mat, uvs=None):
        self.faces.append(tuple(idxs))
        self.face_mat.append(mat)
        self.face_uv.append(list(uvs) if uvs is not None else [(0.0, 0.0)] * len(idxs))

    def tri_count(self):
        return sum(len(f) - 2 for f in self.faces)


def build_mesh_object(name, b, materials):
    me = bpy.data.meshes.new(name)
    me.from_pydata(b.verts, [], b.faces)
    me.update(calc_edges=True)
    for m in materials:
        me.materials.append(m)
    me.polygons.foreach_set("material_index", b.face_mat)
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    # UV
    uv_layer = me.uv_layers.new(name="UVMap")
    flat_uv = np.array([uv for f in b.face_uv for uv in f], dtype=np.float32).ravel()
    uv_layer.data.foreach_set("uv", flat_uv)
    # 顶点色（线性，FLOAT_COLOR / POINT）
    ca = me.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="POINT")
    ca.data.foreach_set("color", np.array(b.colors, dtype=np.float32).ravel())
    me.color_attributes.active_color_index = 0
    me.color_attributes.render_color_index = 0
    # 自定义法线（蓬松树冠 / 草丛柔光）
    me.normals_split_custom_set_from_vertices(b.normals)
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


# ======================================================================================
# 3. 材质
# ======================================================================================
def make_material(
    name,
    roughness=0.8,
    specular=0.25,
    double_sided=True,
    base_srgb=(1.0, 1.0, 1.0),
    vertex_color=None,
    leaf_image=None,
    alpha_cutoff=None,
):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = specular
    mat.use_backface_culling = not double_sided
    mat.diffuse_color = (*srgb_to_lin(base_srgb), 1.0)
    try:
        mat.surface_render_method = "DITHERED"
    except Exception:
        pass
    if hasattr(mat, "blend_method"):
        try:
            mat.blend_method = "CLIP"
        except Exception:
            pass

    lin = srgb_to_lin(base_srgb)
    bsdf.inputs["Base Color"].default_value = (lin[0], lin[1], lin[2], 1.0)

    if leaf_image is not None and alpha_cutoff is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = leaf_image
        tex.interpolation = "Linear"
        tex.extension = "CLIP"
        tex.location = (-520, 150)
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        # Alpha = (texture alpha > cutoff)：glTF 导出器识别为 MASK + alphaCutoff
        clip = nt.nodes.new("ShaderNodeMath")
        clip.operation = "GREATER_THAN"
        clip.inputs[1].default_value = alpha_cutoff
        clip.location = (-260, -120)
        nt.links.new(tex.outputs["Alpha"], clip.inputs[0])
        nt.links.new(clip.outputs[0], bsdf.inputs["Alpha"])
    elif vertex_color is not None:
        vc = nt.nodes.new("ShaderNodeVertexColor")
        vc.layer_name = vertex_color
        vc.location = (-320, 120)
        nt.links.new(vc.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


# ======================================================================================
# 4. 树干 / 枝干：带树皮棱脊的分段收分曲线管
# ======================================================================================
BARK_BASE = np.array([0.395, 0.325, 0.250])
BARK_DARK = np.array([0.185, 0.150, 0.115])
BARK_LIGHT = np.array([0.530, 0.450, 0.350])
BARK_MOSS = np.array([0.285, 0.385, 0.190])


def add_tube(
    b,
    pts,
    radii,
    sides,
    mat,
    rng,
    ridge_amp=0.08,
    lobe=3,
    twist=0.0,
    moss_height=1.7,
    start_cap=False,
    tip=True,
    tint=1.0,
    mat_normals=True,
):
    """pts/radii 为 Three 坐标下的曲线点列；沿切线放置环，环面法线朝外；末端收成锥尖。"""
    n = len(pts)
    assert n == len(radii)
    tangents = []
    for i in range(n):
        if i == 0:
            t = v_sub(pts[1], pts[0])
        elif i == n - 1:
            t = v_sub(pts[-1], pts[-2])
        else:
            t = v_sub(pts[i + 1], pts[i - 1])
        tangents.append(v_norm(t))
    ring_seed = float(rng.uniform(0.0, 6.28))
    ring_scale = [float(rng.uniform(0.93, 1.07)) for _ in range(n)]
    rings = []
    ring_cols = []
    for i in range(n):
        T = tangents[i]
        ref = (0.0, 0.0, 1.0) if abs(T[2]) < 0.9 else (0.0, 1.0, 0.0)
        S = v_norm(v_cross(T, ref))
        V2 = v_cross(S, T)
        phase = ring_seed + i * 0.55
        rr = []
        cc = []
        for j in range(sides):
            th = 2.0 * math.pi * j / sides + twist * i
            cs, sn = math.cos(th), math.sin(th)
            radial = v_add(v_mul(S, cs), v_mul(V2, sn))
            if sides >= 6:
                rfac = 1.0 + ridge_amp * (
                    0.62 * math.cos(lobe * th + phase) + 0.38 * math.cos((lobe + 2) * th + 1.7 * phase + 0.5)
                )
            else:
                rfac = 1.0
            rr.append(v_add(pts[i], v_mul(radial, radii[i] * rfac * ring_scale[i])))
            # 树皮颜色：棱脊亮 / 沟槽暗，近地面混入青苔，沿高度轻微变化
            t = 0.5 + 0.5 * math.cos(lobe * th + phase)
            col = BARK_DARK * (1.0 - t) + BARK_LIGHT * t
            col = 0.55 * col + 0.45 * BARK_BASE
            y = pts[i][1]
            if moss_height > 0.0:
                moss_t = float(np.clip((moss_height - y) / max(0.2, moss_height * 0.85), 0.0, 1.0))
                moss_t *= 0.55 + 0.25 * math.sin(3.0 * th + phase)
                col = col * (1.0 - moss_t) + BARK_MOSS * moss_t
            col = col * float(rng.uniform(0.93, 1.05)) * ring_scale[i] * tint
            cc.append(srgb_to_lin(np.clip(col, 0.0, 1.0)))
        rings.append(rr)
        ring_cols.append(cc)

    # 顶点：每个环 sides 个；法线用径向（平滑）
    ring_idx = []
    for i in range(n):
        T = tangents[i]
        ref = (0.0, 0.0, 1.0) if abs(T[2]) < 0.9 else (0.0, 1.0, 0.0)
        S = v_norm(v_cross(T, ref))
        V2 = v_cross(S, T)
        idxs = []
        for j in range(sides):
            th = 2.0 * math.pi * j / sides + twist * i
            radial = v_add(v_mul(S, math.cos(th)), v_mul(V2, math.sin(th)))
            idxs.append(b.v(rings[i][j], radial, ring_cols[i][j]))
        ring_idx.append(idxs)

    # 侧面四边形
    for i in range(n - 1):
        a = ring_idx[i]
        c = ring_idx[i + 1]
        for j in range(sides):
            j1 = (j + 1) % sides
            b.face([a[j], c[j], c[j1], a[j1]], mat)

    # 底盖
    if start_cap:
        T0 = tangents[0]
        avg = np.mean(np.array(ring_cols[0]), axis=0) * 0.85
        centre = b.v(pts[0], v_mul(T0, -1.0), avg)  # 平底封口，底心严格位于 y=0
        for j in range(sides):
            b.face([centre, ring_idx[0][j], ring_idx[0][(j + 1) % sides]], mat)

    # 末端：锥尖或封口
    Tn = tangents[-1]
    if tip:
        if sides >= 6:
            tip_len = max(0.05, radii[-1] * 1.6)
        else:
            tip_len = radii[-1] * 0.9 + 0.01
        tip_col = np.mean(np.array(ring_cols[-1]), axis=0) * 0.86
        ti = b.v(v_add(pts[-1], v_mul(Tn, tip_len)), Tn, tip_col)
        last = ring_idx[-1]
        for j in range(sides):
            b.face([last[j], ti, last[(j + 1) % sides]], mat)
    else:
        avg = np.mean(np.array(ring_cols[-1]), axis=0)
        ci = b.v(pts[-1], Tn, avg)
        last = ring_idx[-1]
        for j in range(sides):
            b.face([last[(j + 1) % sides], ci, last[j]], mat)


def add_roots(b, rng):
    """6 条板根：从树干基部斜向下外扎入地面，末端 y≈0 不穿入地下。"""
    n_roots = 6
    a0 = rng.uniform(0.0, 2.0 * math.pi)
    for k in range(n_roots):
        ang = a0 + 2.0 * math.pi * k / n_roots + rng.uniform(-0.18, 0.18)
        d = (math.cos(ang), 0.0, math.sin(ang))
        long = rng.uniform(0.62, 0.82)
        f = long / 0.72
        pts = [
            v_add((0.0, 0.32, 0.0), v_mul(d, 0.08)),
            v_add((0.0, 0.17, 0.0), v_mul(d, 0.26 * f)),
            v_add((0.0, 0.095, 0.0), v_mul(d, 0.40 * f)),
            v_add((0.0, 0.045, 0.0), v_mul(d, 0.56 * f)),
            v_add((0.0, 0.022, 0.0), v_mul(d, long)),
        ]
        radii = [0.098, 0.082, 0.064, 0.040, 0.020]
        add_tube(
            b,
            pts,
            radii,
            5,
            0,
            rng,
            ridge_amp=0.06,
            lobe=3,
            moss_height=1.0,
            tip=True,
            tint=0.96,
        )


def build_tree(bark_builder, leaf_builder, rng):
    """SM_CoastalTree：弯曲主干 + 4 主枝 + 8 次枝 + 8 细枝 + 6 板根 + 128 张叶片簇卡片（6 主冠团）。"""
    # ---- 主干 ----
    trunk_pts = [
        (0.00, 0.00, 0.00),
        (0.02, 0.30, 0.01),
        (0.08, 0.75, -0.02),
        (0.16, 1.30, 0.03),
        (0.22, 1.85, 0.07),
        (0.22, 2.35, 0.06),
        (0.15, 2.85, 0.02),
        (0.08, 3.30, -0.01),
        (0.00, 3.80, 0.00),
        (0.02, 4.30, 0.01),
        (0.05, 4.85, 0.00),
        (0.06, 5.25, 0.00),
    ]
    trunk_r = [0.225, 0.210, 0.198, 0.185, 0.170, 0.155, 0.135, 0.105, 0.075, 0.048, 0.028, 0.012]
    add_tube(
        bark_builder,
        trunk_pts,
        trunk_r,
        12,
        0,
        rng,
        ridge_amp=0.075,
        lobe=3,
        twist=0.35,
        moss_height=1.9,
        start_cap=True,
        tip=True,
        tint=1.0,
    )

    # ---- 6 条板根 ----
    add_roots(bark_builder, rng)

    # ---- 4 根主枝 ----
    main_branches = [
        [  # 左
            (0.16, 2.55, 0.03),
            (-0.20, 3.10, 0.14),
            (-0.62, 3.55, 0.16),
            (-1.02, 3.92, 0.16),
            (-1.36, 4.22, 0.14),
            (-1.58, 4.50, 0.10),
        ],
        [  # 右
            (0.20, 2.60, 0.04),
            (0.58, 3.12, 0.06),
            (0.98, 3.62, 0.00),
            (1.32, 4.05, -0.05),
            (1.56, 4.36, -0.08),
            (1.68, 4.60, -0.08),
        ],
        [  # 前
            (0.19, 2.72, 0.03),
            (0.10, 3.25, 0.22),
            (0.10, 3.72, 0.48),
            (0.15, 4.10, 0.74),
            (0.20, 4.38, 0.94),
            (0.22, 4.60, 1.08),
        ],
        [  # 后
            (0.17, 2.80, -0.01),
            (0.02, 3.32, -0.30),
            (-0.10, 3.80, -0.62),
            (-0.15, 4.18, -0.88),
            (-0.17, 4.48, -1.05),
            (-0.18, 4.72, -1.12),
        ],
    ]
    main_r = [0.125, 0.108, 0.092, 0.070, 0.048, 0.024]
    for pts in main_branches:
        add_tube(
            bark_builder,
            pts,
            main_r,
            8,
            0,
            rng,
            ridge_amp=0.06,
            lobe=3,
            twist=0.9,
            moss_height=0.7,
            tip=True,
            tint=0.97,
        )

    # ---- 8 根次枝 ----
    sub_branches = [
        [(-0.62, 3.55, 0.16), (-0.95, 4.02, 0.06), (-1.28, 4.55, 0.02), (-1.42, 4.90, 0.00)],
        [(-1.02, 3.92, 0.16), (-1.18, 3.88, 0.42), (-1.35, 3.80, 0.58), (-1.42, 3.72, 0.64)],
        [(0.98, 3.62, 0.00), (1.20, 4.05, -0.12), (1.42, 4.62, -0.06), (1.50, 4.95, -0.02)],
        [(1.32, 4.05, -0.05), (1.15, 4.12, 0.35), (0.82, 4.22, 0.75), (0.68, 4.30, 0.90)],
        [(0.10, 3.72, 0.48), (-0.05, 4.15, 0.58), (-0.10, 4.55, 0.55), (-0.08, 4.82, 0.48)],
        [(-0.10, 3.80, -0.62), (-0.28, 4.28, -0.72), (-0.62, 4.62, -0.88), (-0.80, 4.82, -0.95)],
        [(-0.15, 4.18, -0.88), (0.10, 4.55, -0.92), (0.28, 4.95, -1.00), (0.35, 5.15, -1.02)],
        [(0.08, 3.30, -0.01), (0.42, 3.72, -0.22), (0.66, 4.05, -0.32), (0.78, 4.30, -0.38)],
    ]
    sub_r = [0.062, 0.048, 0.030, 0.013]
    for pts in sub_branches:
        add_tube(
            bark_builder,
            pts,
            sub_r,
            6,
            0,
            rng,
            ridge_amp=0.045,
            lobe=2,
            twist=1.2,
            moss_height=0.0,
            tip=True,
            tint=0.95,
        )

    # ---- 8 根细枝（在冠叶间穿插可见） ----
    twigs = [
        [(0.02, 4.30, 0.01), (-0.42, 4.75, 0.30), (-0.58, 5.15, 0.42)],
        [(0.02, 4.30, 0.01), (0.55, 4.80, -0.35), (0.72, 5.20, -0.50)],
        [(0.05, 4.85, 0.00), (-0.35, 5.35, 0.25), (-0.50, 5.65, 0.35)],
        [(0.05, 4.85, 0.00), (0.50, 5.40, -0.15), (0.65, 5.70, -0.25)],
        [(-1.36, 4.22, 0.14), (-1.62, 4.55, 0.35), (-1.85, 4.80, 0.50)],
        [(1.56, 4.36, -0.08), (1.80, 4.55, 0.20), (2.00, 4.85, 0.35)],
        [(0.20, 4.38, 0.94), (0.55, 4.65, 1.12), (0.75, 5.00, 1.30)],
        [(-0.17, 4.48, -1.05), (-0.50, 4.60, -1.25), (-0.75, 4.90, -1.45)],
    ]
    for pts in twigs:
        add_tube(
            bark_builder,
            pts,
            [0.022, 0.015, 0.007],
            4,
            0,
            rng,
            moss_height=0.0,
            tip=True,
            tint=0.93,
        )

    # ---- 树冠：6 个蓬松椭球冠团 + 1 个低前小冠团，共 128 张微曲面交叉 Alpha 卡片 ----
    clumps = [
        # (name, centre, radii, n_cards, size_range, phase) —— 6 个冠团，共 130 张卡片
        ("top", (0.03, 4.98, 0.00), (1.34, 1.30, 1.28), 27, (1.28, 1.90), 0.4),
        ("left", (-1.50, 4.58, 0.08), (1.18, 1.04, 1.12), 22, (1.15, 1.72), 1.9),
        ("right", (1.52, 4.64, -0.06), (1.18, 1.04, 1.12), 22, (1.15, 1.72), 3.1),
        ("front", (0.24, 4.16, 1.10), (1.08, 0.94, 1.14), 20, (1.14, 1.72), 4.4),
        ("back", (-0.16, 4.58, -1.08), (1.10, 0.96, 1.12), 21, (1.14, 1.72), 5.2),
        ("lowleft", (-1.36, 3.75, 0.62), (0.92, 0.74, 0.88), 18, (1.06, 1.56), 2.6),
    ]
    crown_ref = (0.05, 4.60, 0.00)
    UP = (0.0, 1.0, 0.0)

    # 先生成叶片几何（Three 坐标），随后整体拟合到目标包围盒，再写入 builder
    lv = []  # (pos, normal, color_lin)
    lf = []  # faces of indices
    luv = []  # uv per face
    cards = []

    def sample_dir(rng_):
        v = rng_.normal(size=3)
        v = v / (np.linalg.norm(v) + 1e-9)
        return (float(v[0]), float(v[1]), float(v[2]))

    card_rot = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
    base_uv = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]

    for name, C, R, n_cards, srange, phase in clumps:
        n_outer = int(round(n_cards * 0.80))
        for ci in range(n_cards):
            outer = ci < n_outer
            d = sample_dir(rng)
            az = math.atan2(d[2], d[0])
            lobe = 1.0 + 0.07 * math.sin(3.0 * az + phase) + 0.05 * math.sin(2.0 * d[1] * 3.0 + 1.3 + phase)
            s = rng.uniform(srange[0], srange[1])
            if outer:
                rf = rng.uniform(0.80, 1.00)
                n0 = v_norm(v_add(d, tuple(rng.normal(0.0, 0.55, 3))))
                droop = rng.uniform(0.03, 0.13)
                bulge = rng.uniform(0.07, 0.15)
                tint_inner = 1.0
            else:
                rf = rng.uniform(0.22, 0.60)
                s = rng.uniform(srange[0] * 0.9, srange[1])
                n0 = v_norm(v_add(v_mul(d, 0.55), tuple(rng.normal(0.0, 0.9, 3))))
                droop = rng.uniform(0.0, 0.06)
                bulge = rng.uniform(0.06, 0.12)
                tint_inner = 0.88
            pos = (
                C[0] + d[0] * R[0] * lobe * rf - d[0] * (0.34 * s),
                C[1] + d[1] * R[1] * lobe * rf - d[1] * (0.34 * s),
                C[2] + d[2] * R[2] * lobe * rf - d[2] * (0.34 * s),
            )
            # 卡片局部基：n0 朝外；t1/t2 张成卡片平面，roll 随机
            t1 = v_cross(n0, UP)
            if math.sqrt(v_dot(t1, t1)) < 0.15:
                t1 = v_cross(n0, (1.0, 0.0, 0.0))
            t1 = v_norm(t1)
            t2 = v_cross(n0, t1)
            roll = rng.uniform(0.0, 2.0 * math.pi)
            cr, sr = math.cos(roll), math.sin(roll)
            a1 = v_add(v_mul(t1, cr), v_mul(t2, sr))
            a2 = v_add(v_mul(t1, -sr), v_mul(t2, cr))
            corners = []
            for su, sv in card_rot:
                p = v_add(pos, v_add(v_mul(a1, su * s * 0.5), v_mul(a2, sv * s * 0.5)))
                p = v_add(p, v_mul(UP, -droop * s * (0.5 - 0.5 * sv)))
                corners.append(p)
            centre_p = v_add(pos, v_mul(n0, bulge * s))
            # UV：随机 90° 旋转 + 可选镜像，避免所有卡片图案一致
            rot = int(rng.integers(0, 4))
            mirror = bool(rng.integers(0, 2))
            uvs = []
            for (u, v) in base_uv:
                uu, vv = u, v
                if mirror:
                    uu = 1.0 - uu
                for _ in range(rot):
                    uu, vv = vv, 1.0 - uu
                uvs.append((uu, vv))
            all_p = [centre_p] + corners
            base_idx = len(lv)
            for p in all_p:
                radial = v_norm(v_sub(p, crown_ref))
                nrm = v_norm(v_add(v_add(v_mul(n0, 0.12), v_mul(radial, 0.88)), (0.0, 0.28, 0.0)))
                # 顶点色：球面法线转移 + 柔和顶亮底暖，消除叶卡拼贴硬边与内部死黑
                y = p[1]
                tint = (0.82 + 0.22 * float(smoothstep(2.6, 6.2, y))) * max(tint_inner, 0.84) * rng.uniform(0.95, 1.04)
                tint = float(np.clip(tint, 0.76, 1.0))
                lv.append((p, nrm, (tint, min(1.0, tint * 1.015), min(1.0, tint * 0.94))))
            lf.append([base_idx, base_idx + 1, base_idx + 2])
            luv.append([(0.5, 0.5), uvs[0], uvs[1]])
            lf.append([base_idx, base_idx + 2, base_idx + 3])
            luv.append([(0.5, 0.5), uvs[1], uvs[2]])
            lf.append([base_idx, base_idx + 3, base_idx + 4])
            luv.append([(0.5, 0.5), uvs[2], uvs[3]])
            lf.append([base_idx, base_idx + 4, base_idx + 1])
            luv.append([(0.5, 0.5), uvs[3], uvs[0]])
            cards.append(dict(clump=name, outer=outer, pos=pos, size=s))

    # ---- 树冠拟合：把叶片整体缩放（保持形状）到 高≈6.0–7.0、宽≈5–6、深≈4.5–5.0 ----
    xs = [p[0] for p, _, _ in lv]
    ys = [p[1] for p, _, _ in lv]
    zs = [p[2] for p, _, _ in lv]
    cur_top = max(ys)
    cur_bot = min(ys)
    cur_halfw = max(abs(min(xs)), abs(max(xs)))
    cur_halfd = max(abs(min(zs)), abs(max(zs)))
    k = min(
        5.56 / max(1e-6, cur_halfw),
        (6.58 - crown_ref[1]) / max(1e-6, cur_top - crown_ref[1]),
        4.86 / max(1e-6, cur_halfd),
        1.06,
    )
    k = max(k, 0.80)
    if abs(k - 1.0) > 1e-4:
        new_lv = []
        for p, nrm, colr in lv:
            q = (crown_ref[0] + (p[0] - crown_ref[0]) * k, crown_ref[1] + (p[1] - crown_ref[1]) * k, crown_ref[2] + (p[2] - crown_ref[2]) * k)
            new_lv.append((q, nrm, colr))
        lv = new_lv

    # 写入叶片 builder（material 1；与 bark 同属一个 Builder / 一个 mesh）
    leaf_v0 = len(leaf_builder.verts)  # 关键：bark 顶点已占用 0..leaf_v0-1，叶片索引必须平移
    for p, nrm, colr in lv:
        leaf_builder.v(p, nrm, colr)
    for f, uvs in zip(lf, luv):
        leaf_builder.face([i + leaf_v0 for i in f], 1, uvs)

    xs = [p[0] for p, _, _ in lv]
    ys = [p[1] for p, _, _ in lv]
    zs = [p[2] for p, _, _ in lv]
    info = dict(
        cards=len(cards),
        clumps=len(clumps),
        fit_scale=round(k, 4),
        leaf_verts=len(lv),
        leaf_faces=len(lf),
        leaf_bbox=(
            round(min(xs), 3),
            round(max(xs), 3),
            round(min(ys), 3),
            round(max(ys), 3),
            round(min(zs), 3),
            round(max(zs), 3),
        ),
    )
    return info


# ======================================================================================
# 5. 草簇：8 片弯曲草叶 + 2 朵野花（白 / 黄），顶点色，54 tris
# ======================================================================================
def build_grass(b, rng):
    UP = (0.0, 1.0, 0.0)
    # 草叶参数：方位角(度), 基部半径, 高度 H, 外倾 lean, 初始翻卷 roll0, 扭转 twist, 基部宽 w0, 暖色因子
    # 本地适配：P0/P1 补丁加到 10 叶后为 68 tris，超过 SM_GrassClump ≤64 预算；保留 9 叶（63 tris）仍比旧版 8 叶更蓬松。
    blade_specs = [
        # 方位角(0-360), 基部半径, 高度 H, 外倾 lean, 初始翻卷 roll0, 扭转 twist, 基部宽 w0, 暖色因子
        (8.0, 0.055, 0.54, 0.44, 0.10, 0.22, 0.058, 0.55),
        (44.0, 0.068, 0.48, 0.52, 0.34, -0.26, 0.054, 0.30),
        (82.0, 0.060, 0.42, 0.56, -0.20, 0.20, 0.052, 0.85),
        (118.0, 0.072, 0.50, 0.46, 0.48, 0.18, 0.056, 0.45),
        (156.0, 0.062, 0.40, 0.60, -0.38, -0.22, 0.050, 0.92),
        (194.0, 0.070, 0.38, 0.58, 0.24, 0.30, 0.052, 0.20),
        (232.0, 0.054, 0.35, 0.62, -0.18, 0.18, 0.048, 0.70),
        (268.0, 0.064, 0.44, 0.54, 0.52, -0.20, 0.054, 0.50),
        (306.0, 0.058, 0.36, 0.64, -0.28, 0.24, 0.050, 0.75),
    ]

    def blade_curve(az, base_r, H, lean, t):
        d = (math.cos(az), 0.0, math.sin(az))
        horiz = base_r + H * lean * (t ** 1.9) + H * 0.055 * (t ** 4)
        y = H * (t + 0.02 * t * t - 0.26 * lean * (t ** 2.8))
        return (d[0] * horiz, y, d[2] * horiz), d

    def blade_across(d, roll):
        p = (-d[2], 0.0, d[0])
        return v_norm(v_add(v_mul(p, math.cos(roll)), v_mul(UP, math.sin(roll))))

    # 顶点色（线性的 sRGB 渐变）：根深绿 -> 中绿 -> 尖暖黄绿
    c_base = np.array([0.165, 0.340, 0.110])
    c_mid = np.array([0.265, 0.475, 0.135])
    c_tip_cool = np.array([0.420, 0.600, 0.190])
    c_tip_warm = np.array([0.620, 0.680, 0.240])

    flower_sites = []  # (position, kind) kind: 'white' | 'yellow'
    blade_info = []
    for bi, (azd, base_r, H, lean, roll0, twist, w0, warm) in enumerate(blade_specs):
        before = b.tri_count()
        az = math.radians(azd) + rng.uniform(-0.08, 0.08)
        jH = H * rng.uniform(0.97, 1.03)
        row_t = [0.0, 0.36, 0.68]
        rows = []
        for t in row_t:
            pos, d = blade_curve(az, base_r, jH, lean, t)
            ac = blade_across(d, roll0 + twist * t)
            half_w = 0.5 * (w0 * ((1.0 - t) ** 0.62) + 0.0035)
            rows.append((pos, d, ac, half_w, t))
        tip_pos, d_tip = blade_curve(az, base_r, jH, lean, 1.0)
        tint = rng.uniform(0.92, 1.06)
        tip_col = (c_tip_cool * (1.0 - warm) + c_tip_warm * warm) * tint

        idx_rows = []
        for pos, d, ac, half_w, t in rows:
            if t <= 0.45:
                col = c_base * (1.0 - t / 0.45) + c_mid * (t / 0.45)
            else:
                f = (t - 0.45) / 0.55
                col = c_mid * (1.0 - f) + tip_col * f
            col = np.clip(col * tint, 0.0, 1.0)
            col = srgb_to_lin(col)
            n = v_norm(v_add(v_mul(UP, 0.66 + 0.24 * t), v_mul(d, 0.52 - 0.28 * t)))
            L = v_add(pos, v_mul(ac, -half_w))
            R = v_add(pos, v_mul(ac, half_w))
            iL = b.v(L, n, (col[0] * 0.94, col[1] * 0.94, col[2] * 0.94))
            iR = b.v(R, n, col)
            idx_rows.append((iL, iR))
        # 叶尖：单顶点（尖细）
        n_tip = v_norm(v_add(v_mul(UP, 0.92), v_mul(d_tip, 0.22)))
        iT = b.v(tip_pos, n_tip, srgb_to_lin(np.clip(tip_col, 0.0, 1.0)))
        (L0, R0), (L1, R1), (L2, R2) = idx_rows
        b.face([L0, L1, R1, R0], 0)
        b.face([L1, L2, R2, R1], 0)
        b.face([L2, iT, R2], 0)
        blade_info.append((b.tri_count() - before, round(tip_pos[1], 3), round(H, 3)))
        if bi in (1, 3):
            p88, _ = blade_curve(az, base_r, jH, lean, 0.88)
            flower_sites.append(((p88[0], p88[1] + 0.024, p88[2]), "white" if bi == 1 else "yellow"))

    # ---------- 野花：5 瓣（每瓣 1 tri）+ 花心菱形（2 tris）= 7 tris / 朵 ----------
    def add_flower(center, kind, radius):
        c = center
        # 花瓣与花心颜色（sRGB）
        if kind == "white":
            petal_edge = (0.990, 0.980, 0.920)
            petal_root = (0.900, 0.845, 0.640)
            centre_top = (1.00, 0.800, 0.300)
            centre_edge = (0.920, 0.560, 0.100)
        else:
            petal_edge = (1.00, 0.860, 0.240)
            petal_root = (0.945, 0.640, 0.090)
            centre_top = (1.00, 0.720, 0.200)
            centre_edge = (0.880, 0.470, 0.070)
        rot0 = rng.uniform(0.0, 2.0 * math.pi)
        for k in range(5):
            ang = rot0 + 2.0 * math.pi * k / 5.0 + rng.uniform(-0.10, 0.10)
            e = (math.cos(ang), 0.0, math.sin(ang))
            s = (-e[2], 0.0, e[0])
            lift = rng.uniform(0.014, 0.026)
            # 宽三角花瓣（相邻花瓣在 2/3 半径处相接，形成清晰的 5 瓣小花轮廓）
            pL = v_add(v_add(c, v_mul(s, 0.021)), v_mul(e, 0.006))
            pR = v_add(v_add(c, v_mul(s, -0.021)), v_mul(e, 0.006))
            apex = v_add(v_add(c, v_mul(e, radius)), (0.0, lift, 0.0))
            pL2 = (pL[0], pL[1] + 0.006, pL[2])
            pR2 = (pR[0], pR[1] + 0.006, pR[2])
            n_p = v_norm(v_add(UP, v_mul(e, 0.28)))
            colL = srgb_to_lin(petal_root)
            colA = srgb_to_lin(petal_edge)
            iL = b.v(pL2, n_p, colL)
            iA = b.v(apex, n_p, colA)
            iR = b.v(pR2, n_p, colL)
            b.face([iL, iA, iR], 1)
        # 花心：小菱形（2 tris），略高出花瓣基部
        cr = 0.015
        cy = c[1] + 0.022
        pN = (c[0], cy, c[2] - cr)
        pE = (c[0] + cr, cy, c[2])
        pS = (c[0], cy, c[2] + cr)
        pW = (c[0] - cr, cy, c[2])
        ctop = srgb_to_lin(centre_top)
        cedge = srgb_to_lin(centre_edge)
        iN = b.v(pN, UP, cedge)
        iE = b.v(pE, UP, cedge)
        iS = b.v(pS, UP, cedge)
        iW = b.v(pW, UP, cedge)
        iC = b.v((c[0], cy + 0.008, c[2]), UP, ctop)
        # 低面花心（四棱锥，4 tris）：N->E->S->W 逆时针朝上
        b.face([iN, iC, iE], 1)
        b.face([iE, iC, iS], 1)
        b.face([iS, iC, iW], 1)
        b.face([iW, iC, iN], 1)

    for (site, kind) in flower_sites:
        add_flower(site, kind, rng.uniform(0.050, 0.058))

    return dict(blades=len(blade_specs), flowers=len(flower_sites), blade_info=blade_info)


# ======================================================================================
# 6. glTF 导出与 GLB 后处理（强制 MASK / doubleSided） + 解析汇报
# ======================================================================================
def read_glb(path):
    data = open(path, "rb").read()
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    assert magic == b"glTF" and version == 2 and length == len(data), "bad GLB header"
    off = 12
    chunks = []
    while off < length:
        clen, ctype = struct.unpack_from("<I4s", data, off)
        off += 8
        chunks.append([ctype, data[off : off + clen]])
        off += clen
    j = json.loads(chunks[0][1].decode("utf-8"))
    return chunks, j


def write_glb(path, chunks, j):
    js = json.dumps(j, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    body = b""
    for i, (ctype, cdata) in enumerate(chunks):
        payload = js if ctype == b"JSON" else cdata
        pad = (4 - len(payload) % 4) % 4
        body += struct.pack("<I4s", len(payload) + pad, ctype) + payload + b"\x00" * pad
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body)


def patch_glb_materials(path, rules):
    """rules: {material_name: {'alphaMode':..., 'alphaCutoff':..., 'doubleSided':...}}"""
    chunks, j = read_glb(path)
    for im in j.get("images", []):
        if im.get("name") == "foliage_leaf_cluster":
            im["name"] = "T_FoliageLeafCluster"
    for m in j.get("materials", []):
        rule = rules.get(m.get("name"))
        if not rule:
            continue
        if "alphaMode" in rule:
            m["alphaMode"] = rule["alphaMode"]
            if rule["alphaMode"] == "MASK":
                m["alphaCutoff"] = float(rule.get("alphaCutoff", 0.5))
            else:
                m.pop("alphaCutoff", None)
        if "doubleSided" in rule:
            m["doubleSided"] = bool(rule["doubleSided"])
    write_glb(path, chunks, j)


def summarize_glb(path, label):
    chunks, j = read_glb(path)
    size = os.path.getsize(path)
    accessors = j.get("accessors", [])
    tris = 0
    verts = 0
    attrs = set()
    bbox_min = [1e9, 1e9, 1e9]
    bbox_max = [-1e9, -1e9, -1e9]
    for mesh in j.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mode = prim.get("mode", 4)
            assert mode == 4, "non-triangle primitive mode %r" % (mode,)
            idx = prim.get("indices")
            n_count = accessors[idx]["count"] if idx is not None else accessors[prim["attributes"]["POSITION"]]["count"]
            tris += n_count // 3
            pos_acc = accessors[prim["attributes"]["POSITION"]]
            verts += pos_acc["count"]
            for k in prim["attributes"].keys():
                attrs.add(k)
            for a in range(3):
                bbox_min[a] = min(bbox_min[a], pos_acc["min"][a])
                bbox_max[a] = max(bbox_max[a], pos_acc["max"][a])
    mats = []
    for m in j.get("materials", []):
        pbr = m.get("pbrMetallicRoughness", {})
        mats.append(
            dict(
                name=m.get("name"),
                alphaMode=m.get("alphaMode", "OPAQUE"),
                alphaCutoff=m.get("alphaCutoff"),
                doubleSided=m.get("doubleSided", False),
                baseColorFactor=[round(x, 3) for x in pbr.get("baseColorFactor", [1, 1, 1, 1])],
                baseColorTexture=pbr.get("baseColorTexture", {}).get("index") if pbr.get("baseColorTexture") else None,
                roughness=round(pbr.get("roughnessFactor", 1.0), 3),
                metallic=round(pbr.get("metallicFactor", 1.0), 3),
            )
        )
    imgs = []
    for im in j.get("images", []):
        bv = j.get("bufferViews", [])[im["bufferView"]] if "bufferView" in im else None
        imgs.append(dict(name=im.get("name"), mimeType=im.get("mimeType"), bytes=bv["byteLength"] if bv else None, uri=im.get("uri")))
    info = dict(
        label=label,
        bytes=size,
        nodes=[n.get("name") for n in j.get("nodes", [])],
        meshes=[m.get("name") for m in j.get("meshes", [])],
        materialNames=[m.get("name") for m in j.get("materials", [])],
        materials=mats,
        images=imgs,
        textures=len(j.get("textures", [])),
        attributes=sorted(attrs),
        tris=tris,
        verts=verts,
        bbox_min=[round(x, 3) for x in bbox_min],
        bbox_max=[round(x, 3) for x in bbox_max],
        bbox_size=[round(bbox_max[a] - bbox_min[a], 3) for a in range(3)],
        extensionsUsed=j.get("extensionsUsed", []),
        animations=len(j.get("animations", [])),
        skins=len(j.get("skins", [])),
        extras=[n.get("extras") for n in j.get("nodes", []) if n.get("extras")],
    )
    return info


def export_glb(obj, path, extras):
    for k, v in extras.items():
        obj[k] = v
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_extras=True,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
        export_vertex_color="ACTIVE",
        export_all_vertex_colors=False,
        export_active_vertex_color_when_no_material=True,
        export_animations=False,
        export_skins=False,
        export_morph=False,
        export_cameras=False,
        export_lights=False,
        export_image_format="AUTO",
        export_keep_originals=False,
        export_draco_mesh_compression_enable=False,
        export_tangents=False,
        export_attributes=False,
    )


# ======================================================================================
# 7. 可选 Eevee 预览渲染（--preview）
# ======================================================================================
def look_at(obj, target):
    from mathutils import Vector

    direction = Vector(target) - Vector(obj.location)
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def render_previews(tree_obj, grass_obj, tree_info, grass_info):
    scene = bpy.context.scene
    # 地面
    me = bpy.data.meshes.new("PreviewGround")
    me.from_pydata([(-30, -30, 0), (30, -30, 0), (30, 30, 0), (-30, 30, 0)], [], [(0, 1, 2, 3)])
    me.update()
    ground = bpy.data.objects.new("PreviewGround", me)
    scene.collection.objects.link(ground)
    gm = bpy.data.materials.new("PreviewGroundMat")
    gm.use_nodes = True
    gb = gm.node_tree.nodes["Principled BSDF"]
    gb.inputs["Base Color"].default_value = (*srgb_to_lin((0.30, 0.36, 0.18)), 1.0)
    gb.inputs["Roughness"].default_value = 0.95
    me.materials.append(gm)

    # 世界
    world = bpy.data.worlds.new("PreviewWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.40, 0.62, 0.92, 1.0)
    bg.inputs["Strength"].default_value = 0.55
    scene.world = world

    # 主光 + 补光
    sd = bpy.data.lights.new("PreviewSun", "SUN")
    sd.energy = 4.2
    sd.angle = math.radians(4.0)
    sd.color = (1.0, 0.95, 0.84)
    sun = bpy.data.objects.new("PreviewSun", sd)
    scene.collection.objects.link(sun)
    sun.location = (-7.0, -8.0, 12.0)
    look_at(sun, (0.0, 0.0, 2.5))

    sd2 = bpy.data.lights.new("PreviewFill", "SUN")
    sd2.energy = 1.0
    sd2.angle = math.radians(20.0)
    sd2.color = (0.72, 0.84, 1.0)
    try:
        sd2.use_shadow = False
    except Exception:
        pass
    fill = bpy.data.objects.new("PreviewFill", sd2)
    scene.collection.objects.link(fill)
    fill.location = (8.0, 6.0, 6.0)
    look_at(fill, (0.0, 0.0, 2.0))

    # 相机
    cd = bpy.data.cameras.new("PreviewCam")
    cam = bpy.data.objects.new("PreviewCam", cd)
    scene.collection.objects.link(cam)
    scene.camera = cam

    scene.render.engine = "BLENDER_EEVEE_NEXT"
    try:
        scene.eevee.taa_render_samples = 16
    except Exception:
        pass
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass

    def shot(name, cam_pos_three, target_three, lens, res_x, res_y):
        # Three (X,Y,Z) -> Blender (X,-Z,Y)
        cam.location = (cam_pos_three[0], -cam_pos_three[2], cam_pos_three[1])
        look_at(cam, (target_three[0], -target_three[2], target_three[1]))
        cd.lens = lens
        scene.render.resolution_x = res_x
        scene.render.resolution_y = res_y
        scene.render.resolution_percentage = 100
        scene.render.filepath = "/tmp/" + name
        bpy.ops.render.render(write_still=True)
        log("preview ->", scene.render.filepath)

    shot("foliage_preview_tree.png", (-5.4, 3.3, 7.6), (0.0, 3.42, 0.0), 35.0, 1000, 860)
    shot("foliage_preview_tree_back.png", (5.6, 4.2, 7.0), (0.0, 3.45, 0.0), 35.0, 900, 780)
    shot("foliage_preview_crown.png", (-3.0, 4.6, 4.9), (0.0, 4.95, 0.0), 50.0, 900, 760)
    shot("foliage_preview_grass.png", (1.12, 0.82, 1.82), (0.0, 0.40, 0.0), 50.0, 900, 720)
    shot("foliage_preview_grass_side.png", (-1.05, 0.78, 1.65), (0.0, 0.40, 0.0), 50.0, 900, 720)


# ======================================================================================
# 8. 主流程
# ======================================================================================
def main():
    global T_START
    rng = np.random.default_rng(SEED)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    for d in (TEX_DIR, MODEL_DIR, BLEND_DIR):
        os.makedirs(d, exist_ok=True)
    bpy.context.scene.unit_settings.system = "METRIC"
    bpy.context.scene.unit_settings.scale_length = 1.0

    # ---- 贴图 ----
    tex_stats = make_leaf_texture(LEAF_TEX, LEAF_NORMAL, TEX_PREVIEW)
    if TEX_ONLY:
        log("tex-only done in %.1fs" % (time.time() - T_START))
        return
    img = bpy.data.images.load(LEAF_TEX)
    img.name = "T_FoliageLeafCluster"
    img.colorspace_settings.name = "sRGB"
    img.alpha_mode = "STRAIGHT"

    # ---- 材质 ----
    m_bark = make_material("M_Bark", roughness=0.93, specular=0.20, double_sided=False, vertex_color="Col")
    m_leaf = make_material(
        "M_LeafCluster",
        roughness=0.62,
        specular=0.22,
        double_sided=True,
        leaf_image=img,
        alpha_cutoff=ALPHA_CUTOFF,
    )
    m_grass = make_material("M_GrassBlade", roughness=0.78, specular=0.25, double_sided=True, vertex_color="Col")
    m_flower = make_material("M_Flower", roughness=0.55, specular=0.25, double_sided=True, vertex_color="Col")

    # ---- 树：bark(0) + leaf(1) 同一 mesh ----
    tree_b = Builder()
    tree_info = build_tree(tree_b, tree_b, np.random.default_rng(SEED + 101))
    tree_obj = build_mesh_object("SM_CoastalTree", tree_b, [m_bark, m_leaf])
    tree_tris = tree_b.tri_count()

    # ---- 草簇：blade(0) + flower(1) 同一 mesh ----
    grass_b = Builder()
    grass_info = build_grass(grass_b, np.random.default_rng(SEED + 202))
    grass_obj = build_mesh_object("SM_GrassClump", grass_b, [m_grass, m_flower])
    grass_tris = grass_b.tri_count()

    # ---- 包围盒（Three 坐标） ----
    def bbox_three(builder, label):
        xs = [p[0] for p in builder.verts]  # Blender x == Three x
        ys = [p[2] for p in builder.verts]  # Three y == Blender z
        zs = [-p[1] for p in builder.verts]  # Three z == -Blender y
        print("[bbox3]", label, "X[%.3f, %.3f] Y[%.3f, %.3f] Z[%.3f, %.3f]" % (min(xs), max(xs), min(ys), max(ys), min(zs), max(zs)))
        return (min(xs), max(xs), min(ys), max(ys), min(zs), max(zs))

    tree_bbox = bbox_three(tree_b, "SM_CoastalTree")
    grass_bbox = bbox_three(grass_b, "SM_GrassClump")

    # ---- 导出 ----
    export_glb(
        tree_obj,
        TREE_GLB,
        {
            "asset": "SM_CoastalTree",
            "kind": "coastal_broadleaf_tree",
            "height_m": round(tree_bbox[3], 3),
            "crown_span_m": round(tree_bbox[1] - tree_bbox[0], 3),
            "foliage_cards": tree_info["cards"],
            "crown_clumps": tree_info["clumps"],
            "tri_count": tree_tris,
            "alpha_mode": "MASK",
            "alpha_cutoff": ALPHA_CUTOFF,
            "instance_hint": "InstancedMesh; use alphaTest>=0.4, doubleSided, roughness 0.62",
        },
    )
    patch_glb_materials(
        TREE_GLB,
        {
            "M_LeafCluster": {"alphaMode": "MASK", "alphaCutoff": ALPHA_CUTOFF, "doubleSided": True},
            "M_Bark": {"alphaMode": "OPAQUE", "doubleSided": False},
        },
    )
    export_glb(
        grass_obj,
        GRASS_GLB,
        {
            "asset": "SM_GrassClump",
            "kind": "grass_clump_wildflowers",
            "height_m": round(grass_bbox[3], 3),
            "width_m": round(grass_bbox[1] - grass_bbox[0], 3),
            "blades": grass_info["blades"],
            "flowers": grass_info["flowers"],
            "tri_count": grass_tris,
            "instance_hint": "InstancedMesh; doubleSided; vertex COLOR_0 carries root->tip gradient",
        },
    )
    patch_glb_materials(
        GRASS_GLB,
        {
            "M_GrassBlade": {"alphaMode": "OPAQUE", "doubleSided": True},
            "M_Flower": {"alphaMode": "OPAQUE", "doubleSided": True},
        },
    )

    # ---- 保存 blend（打包贴图，场景只有两个模型对象） ----
    for o in bpy.context.scene.objects:
        o.select_set(False)
    try:
        img.pack()
    except Exception as e:
        log("image pack warning:", e)
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH, compress=True)

    # ---- glb 解析汇报 ----
    tree_sum = summarize_glb(TREE_GLB, "SM_CoastalTree")
    grass_sum = summarize_glb(GRASS_GLB, "SM_GrassClump")
    report = dict(
        seed=SEED,
        texture=tex_stats,
        tree_build=tree_info,
        grass_build=grass_info,
        tree=tree_sum,
        grass=grass_sum,
        blend=dict(path=os.path.relpath(BLEND_PATH, ROOT), bytes=os.path.getsize(BLEND_PATH)),
        texture_files=dict(
            leaf_png=dict(path=os.path.relpath(LEAF_TEX, ROOT), bytes=os.path.getsize(LEAF_TEX)),
            leaf_normal_png=dict(path=os.path.relpath(LEAF_NORMAL, ROOT), bytes=os.path.getsize(LEAF_NORMAL)),
        ),
    )
    print("===== FOLIAGE SUMMARY BEGIN =====")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("===== FOLIAGE SUMMARY END =====")

    # ---- 断言：硬性验收 ----
    errs = []
    if tree_sum["tris"] > 3500:
        errs.append("tree tris %d > 3500" % tree_sum["tris"])
    if grass_sum["tris"] > 64:
        errs.append("grass tris %d > 64" % grass_sum["tris"])
    if not (6.0 <= tree_sum["bbox_max"][1] - tree_sum["bbox_min"][1] <= 7.0):
        errs.append("tree height %.3f out of 6-7m" % (tree_sum["bbox_max"][1] - tree_sum["bbox_min"][1]))
    if not (4.8 <= tree_sum["bbox_size"][0] <= 6.2):
        errs.append("tree crown span %.3f out of ~5-6m" % tree_sum["bbox_size"][0])
    if not (0.45 <= grass_sum["bbox_max"][1] - grass_sum["bbox_min"][1] <= 0.85):
        errs.append("grass height %.3f out of 0.45-0.85m" % (grass_sum["bbox_max"][1] - grass_sum["bbox_min"][1]))
    if not (0.40 <= grass_sum["bbox_size"][0] <= 0.70):
        errs.append("grass width %.3f out of 0.45-0.65m" % grass_sum["bbox_size"][0])
    if not (70 <= tree_info["cards"] <= 130):
        errs.append("cards %d not in 70-130" % tree_info["cards"])
    if "COLOR_0" not in grass_sum["attributes"]:
        errs.append("grass missing COLOR_0")
    if "COLOR_0" not in tree_sum["attributes"]:
        errs.append("tree missing COLOR_0 (bark vertex color)")
    leaf_mat = [m for m in tree_sum["materials"] if m["name"] == "M_LeafCluster"]
    if not leaf_mat or leaf_mat[0]["alphaMode"] != "MASK" or not leaf_mat[0]["doubleSided"]:
        errs.append("M_LeafCluster alphaMode/doubleSided wrong")
    if tree_sum["materials"] and (not any(m["baseColorTexture"] is not None for m in tree_sum["materials"])):
        errs.append("tree has no embedded baseColor texture")
    if len(tree_sum["images"]) != 1:
        errs.append("tree embedded images = %d (expected 1)" % len(tree_sum["images"]))
    if grass_sum["materials"] and len(grass_sum["materials"]) > 2:
        errs.append("grass material slots > 2")
    if grass_sum["animations"] or grass_sum["skins"] or tree_sum["animations"] or tree_sum["skins"]:
        errs.append("unexpected animations/skins")
    if grass_sum["bytes"] >= 150 * 1024:
        errs.append("grass glb >= 150KB")
    if errs:
        print("FOLIAGE ASSERTIONS FAILED:")
        for e in errs:
            print("  -", e)
    else:
        print("FOLIAGE ASSERTIONS: ALL PASS")

    # ---- 可选预览 ----
    if PREVIEW:
        t = time.time()
        render_previews(tree_obj, grass_obj, tree_info, grass_info)
        log("preview render time %.1fs" % (time.time() - t))

    log("total build time %.1fs" % (time.time() - T_START))
    with open("/tmp/foliage_build_report.json", "w") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    if errs:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
