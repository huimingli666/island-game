#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 Blender 曲线导出有序点列 JSON（T11）。

用法（在 Blender 内运行）：
  blender --background your.blend --python tools/blender/export_curve_points.py -- \
      --object "CoasterCurve" --output packages/content/config/track_coaster.json

  # 或导出到临时文件，再人工合并进 track_coaster.json 的 points 字段：
  blender --background your.blend --python tools/blender/export_curve_points.py -- \
      --object "CoasterCurve" --output /tmp/coaster_points.json --samples 12

输出格式：
  { "closed": true, "points": [[x, y, z], ...] }
  - 默认输出 Three.js / glTF 使用的 +Y Up 坐标（Blender 世界坐标 (x, y, z) -> (x, z, -y)）；
  - 点序沿曲线方向排列，单位米；closed 取第一条样条曲线的 cyclic 标记；
  - 多线条曲线会按顺序拼接点列（closed=false）。

约定（与 docs/asset_spec.md 一致）：
  - 1 Blender Unit = 1 m；导出前对曲线 Apply Scale / Rotation；
  - 支持 Poly / Bezier 样条（NURBS 请先转为 Bezier 或 Mesh-to-Curve）；
  - Bezier 每段按 --samples 采样（默认 12），不重复首尾闭合点。

依赖：Blender 自带 bpy；本脚本在无 bpy 环境仅允许 --help / --self-test。
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from typing import Iterable, List, Sequence, Tuple

try:  # pragma: no cover - Blender runtime only
    import bpy  # type: ignore
    from mathutils import Vector  # type: ignore
except Exception:  # noqa: BLE001 - 允许在普通 Python 中查看帮助/运行自检
    bpy = None  # type: ignore
    Vector = None  # type: ignore


Point3 = Tuple[float, float, float]


def clamp01(value: float) -> float:
    return 0.0 if value < 0.0 else 1.0 if value > 1.0 else value


def cubic_bezier(p0: Point3, p1: Point3, p2: Point3, p3: Point3, t: float) -> Point3:
    """三次 Bezier 插值（纯函数，便于自检）。"""
    u = 1.0 - t
    b0 = u * u * u
    b1 = 3.0 * u * u * t
    b2 = 3.0 * u * t * t
    b3 = t * t * t
    return (
        b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
        b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
        b0 * p0[2] + b1 * p1[2] + b2 * p2[2] + b3 * p3[2],
    )


def blender_to_y_up(point: Sequence[float]) -> Point3:
    """Blender Z-up 世界坐标 → glTF/Three.js +Y Up：(x, y, z) -> (x, z, -y)。"""
    x, y, z = float(point[0]), float(point[1]), float(point[2])
    return (x, z, -y)


def dedupe_consecutive(points: Iterable[Point3], epsilon: float = 1e-5) -> List[Point3]:
    result: List[Point3] = []
    for point in points:
        if not result:
            result.append(point)
            continue
        last = result[-1]
        if (
            abs(point[0] - last[0]) > epsilon
            or abs(point[1] - last[1]) > epsilon
            or abs(point[2] - last[2]) > epsilon
        ):
            result.append(point)
    return result


def sample_bezier_spline(spline, samples: int) -> Tuple[List[Point3], bool]:
    """采样 Bezier 样条（局部坐标），返回 (点列, 是否闭合)。"""
    bezier_points = list(spline.bezier_points)
    if len(bezier_points) < 2:
        raise ValueError("Bezier 样条至少需要 2 个控制点")
    closed = bool(getattr(spline, "use_cyclic_u", False))
    count = len(bezier_points)
    segment_count = count if closed else count - 1
    per_segment = max(1, int(samples))
    points: List[Point3] = []
    for index in range(segment_count):
        current = bezier_points[index]
        following = bezier_points[(index + 1) % count]
        p0 = (float(current.co.x), float(current.co.y), float(current.co.z))
        p1 = (
            float(current.handle_right.x),
            float(current.handle_right.y),
            float(current.handle_right.z),
        )
        p2 = (
            float(following.handle_left.x),
            float(following.handle_left.y),
            float(following.handle_left.z),
        )
        p3 = (float(following.co.x), float(following.co.y), float(following.co.z))
        for step in range(per_segment):
            t = step / float(per_segment)
            points.append(cubic_bezier(p0, p1, p2, p3, t))
    if not closed:
        last = bezier_points[-1].co
        points.append((float(last.x), float(last.y), float(last.z)))
    return dedupe_consecutive(points), closed


def sample_poly_spline(spline) -> Tuple[List[Point3], bool]:
    closed = bool(getattr(spline, "use_cyclic_u", False))
    points = [(float(p.co.x), float(p.co.y), float(p.co.z)) for p in spline.points]
    if closed and len(points) > 1:
        points = points[:-1] if points[0] == points[-1] else points
    return dedupe_consecutive(points), closed


def sample_object_curve(obj, samples: int, y_up: bool = True) -> Tuple[List[Point3], bool]:
    """从 Blender 曲线对象采样世界坐标点列。"""
    if obj is None or obj.type != "CURVE":
        raise ValueError("目标对象必须是 CURVE 类型")
    matrix = obj.matrix_world
    all_points: List[Point3] = []
    all_closed = True
    splines = list(obj.data.splines)
    if not splines:
        raise ValueError("曲线对象不包含任何样条")
    multiple = len(splines) > 1
    for spline in splines:
        spline_type = spline.type
        if spline_type == "BEZIER":
            local_points, closed = sample_bezier_spline(spline, samples)
        elif spline_type == "POLY":
            local_points, closed = sample_poly_spline(spline)
        else:
            raise ValueError(
                f"暂不支持 {spline_type} 样条；请在 Blender 中将其转换为 Bezier 或 Poly 曲线"
            )
        all_closed = all_closed and closed
        for local in local_points:
            world = matrix @ Vector(local)
            converted = blender_to_y_up((world.x, world.y, world.z)) if y_up else (
                float(world.x),
                float(world.y),
                float(world.z),
            )
            all_points.append(converted)
    if multiple:
        all_closed = False
    all_points = dedupe_consecutive(all_points)
    return all_points, all_closed


def select_curve_object(name: str | None):
    if name:
        obj = bpy.data.objects.get(name)
        if obj is None:
            raise ValueError(f"找不到对象：{name}")
        return obj
    active = bpy.context.view_layer.objects.active
    if active is not None:
        return active
    selected = list(bpy.context.selected_objects)
    if len(selected) == 1:
        return selected[0]
    raise ValueError("未指定 --object，且当前没有唯一激活/选中的曲线对象")


def run_self_test() -> int:
    """无 Blender 环境下的纯数学自检（Bezier 端点/中点、坐标轴转换、去重）。"""
    p0 = (0.0, 0.0, 0.0)
    p1 = (1.0, 0.0, 0.0)
    p2 = (1.0, 1.0, 0.0)
    p3 = (2.0, 1.0, 0.0)
    assert cubic_bezier(p0, p1, p2, p3, 0.0) == p0
    assert cubic_bezier(p0, p1, p2, p3, 1.0) == p3
    mid = cubic_bezier(p0, p1, p2, p3, 0.5)
    assert abs(mid[0] - 1.0) < 1e-9 and abs(mid[1] - 0.5) < 1e-9
    assert blender_to_y_up((1.0, 2.0, 3.0)) == (1.0, 3.0, -2.0)
    deduped = dedupe_consecutive([p0, p0, (0.0, 1.0, 0.0)])
    assert len(deduped) == 2
    print("[export_curve_points] self-test passed")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="从 Blender 曲线导出有序点列 JSON（{closed, points:[[x,y,z]...]}，默认 +Y Up）"
    )
    parser.add_argument("--object", "-o", dest="object_name", default=None, help="曲线对象名（默认取激活对象）")
    parser.add_argument("--output", "-f", dest="output", default=None, help="输出 JSON 文件路径；缺省打印到 stdout")
    parser.add_argument("--samples", "-s", type=int, default=12, help="Bezier 每段采样数（默认 12）")
    parser.add_argument(
        "--keep-z-up",
        action="store_true",
        help="保留 Blender 原生 Z-up 世界坐标（默认转换为 +Y Up）",
    )
    parser.add_argument("--self-test", action="store_true", help="运行纯数学自检（无需 Blender）")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.self_test:
        return run_self_test()
    if bpy is None or Vector is None:
        print("错误：此脚本需要在 Blender 中运行（blender --background file.blend --python export_curve_points.py -- ...）", file=sys.stderr)
        return 2
    try:
        obj = select_curve_object(args.object_name)
        points, closed = sample_object_curve(obj, max(1, args.samples), y_up=not args.keep_z_up)
        if len(points) < 2:
            raise ValueError("导出的点列少于 2 个点")
        payload = {
            "closed": bool(closed),
            "points": [[round(x, 5), round(y, 5), round(z, 5)] for x, y, z in points],
        }
        text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
        if args.output:
            output = os.path.abspath(args.output)
            os.makedirs(os.path.dirname(output), exist_ok=True)
            with open(output, "w", encoding="utf-8") as handle:
                handle.write(text)
            print(f"[export_curve_points] 已导出 {len(points)} 个点（closed={closed}）→ {output}")
        else:
            print(text)
        return 0
    except Exception as error:  # noqa: BLE001
        print(f"[export_curve_points] 导出失败：{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
