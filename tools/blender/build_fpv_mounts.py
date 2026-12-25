"""
R07 · 草坡滑草 / 过山车 FPV 前景挂件（Blender 4.5 精雕，取代 FpvRig 的方块占位）。

生成 `assets/blend/fpv_mounts.blend` 与 `apps/web-prototype/public/assets/models/SM_FpvMounts.glb`：
- `SM_GrassSled_HandleBar`：金属 U 型滑草车把 + 深色防滑握把 + 中央防水仪表（发光表盘/指针）
  + 波比白色手套双手（手掌/手指/拇指/青绿袖口/橙色腕环）+ 前臂，挂载到相机前景；
- `SM_Coaster_SafetyBar`：过山车弧形镀铬安全压杆 + 黄色软垫 + 小仪表，挂到车厢/相机前景。

模型局部坐标与 FpvRig 相机挂载约定一致：+X 右、+Y 上、-Z 前方（相机看向 -Z），原点在挂点中心。
"""

from __future__ import annotations

import math
from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[2]
BLEND = ROOT / "assets" / "blend" / "fpv_mounts.blend"
GLB = ROOT / "apps" / "web-prototype" / "public" / "assets" / "models" / "SM_FpvMounts.glb"


def srgb(hex_color: str) -> tuple[float, float, float, float]:
    value = hex_color.lstrip("#")
    channels = [int(value[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return (linear[0], linear[1], linear[2], 1.0)


def make_material(
    name: str,
    hex_color: str,
    metallic: float = 0.0,
    roughness: float = 0.6,
    emission: str | None = None,
    emission_strength: float = 0.0,
):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    bsdf = material.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = srgb(hex_color)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission:
        bsdf.inputs["Emission Color"].default_value = srgb(emission)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return material


def assign(obj, material):
    obj.data.materials.clear()
    obj.data.materials.append(material)


def smooth(obj):
    for poly in obj.data.polygons:
        poly.use_smooth = True


def cylinder_between(
    name: str,
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
    radius: float,
    material,
    parent,
    vertices: int = 16,
    radius_top: float | None = None,
):
    a = Vector(p0)
    b = Vector(p1)
    delta = b - a
    length = delta.length
    if length < 1e-6:
        return None
    if radius_top is None or abs(radius_top - radius) < 1e-6:
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=vertices,
            radius=radius,
            depth=length,
            end_fill_type="NGON",
            location=(a + b) * 0.5,
        )
    else:
        bpy.ops.mesh.primitive_cone_add(
            vertices=vertices,
            radius1=radius,
            radius2=radius_top,
            depth=length,
            end_fill_type="NGON",
            location=(a + b) * 0.5,
        )
    obj = bpy.context.object
    obj.name = name
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = delta.normalized().to_track_quat("Z", "Y")
    assign(obj, material)
    smooth(obj)
    obj.parent = parent
    return obj


def ellipsoid(
    name: str,
    location: tuple[float, float, float],
    scale: tuple[float, float, float],
    material,
    parent,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    segments: int = 20,
    rings: int = 12,
):
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=segments,
        ring_count=rings,
        radius=1.0,
        location=location,
    )
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    obj.rotation_euler = rotation
    assign(obj, material)
    smooth(obj)
    obj.parent = parent
    return obj


def cylinder_tube(
    name: str,
    location: tuple[float, float, float],
    radius: float,
    depth: float,
    material,
    parent,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    vertices: int = 20,
):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices,
        radius=radius,
        depth=depth,
        end_fill_type="NGON",
        location=location,
    )
    obj = bpy.context.object
    obj.name = name
    obj.rotation_euler = rotation
    assign(obj, material)
    smooth(obj)
    obj.parent = parent
    return obj


def make_root(name: str):
    root = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(root)
    root.empty_display_size = 0.2
    # 设计坐标约定：X 右 / Y 上 / Z 朝相机（Three 相机空间）；Blender 为 Z-up，先绕 X +90°，
    # 再由 glTF Y-up 导出转换为 Three 的 (X, Y, Z)。
    root.rotation_mode = "XYZ"
    root.rotation_euler = (math.pi / 2, 0.0, 0.0)
    return root


def build_grass_sled_handlebar(materials):
    root = make_root("SM_GrassSled_HandleBar")
    # U 型金属车把（多段圆管，中段向前微弯）
    path = [
        (-0.43, -0.03, 0.05),
        (-0.38, -0.005, 0.005),
        (-0.30, 0.01, -0.025),
        (-0.16, 0.02, -0.05),
        (0.0, 0.025, -0.06),
        (0.16, 0.02, -0.05),
        (0.30, 0.01, -0.025),
        (0.38, -0.005, 0.005),
        (0.43, -0.03, 0.05),
    ]
    for index in range(len(path) - 1):
        cylinder_between(
            f"SM_HandleBar_Tube_{index:02d}",
            path[index],
            path[index + 1],
            0.023,
            materials["metal"],
            root,
            vertices=20,
        )
    # 防滑握把（深色橡胶 + 橙色端环）
    for side, sign in (("L", -1), ("R", 1)):
        grip_a = (sign * 0.31, 0.005, -0.02)
        grip_b = (sign * 0.455, -0.04, 0.068)
        cylinder_between(f"SM_HandleBar_Grip_{side}", grip_a, grip_b, 0.034, materials["rubber"], root, vertices=20)
        cap_a = (sign * 0.445, -0.035, 0.062)
        cap_b = (sign * 0.475, -0.047, 0.08)
        cylinder_between(f"SM_HandleBar_GripCap_{side}", cap_a, cap_b, 0.038, materials["accent"], root, vertices=20)
    # 中央转向柱/夹具 + 小平台
    cylinder_between("SM_HandleBar_Stem", (0.0, 0.02, -0.06), (0.0, -0.24, -0.02), 0.035, materials["metal"], root, vertices=20)
    ellipsoid("SM_HandleBar_Clamp", (0.0, 0.02, -0.06), (0.075, 0.05, 0.06), materials["metalDark"], root)
    # 防水仪表：金属外圈 + 发光青色表盘 + 暖色指针
    gauge_y = 0.13
    gauge_z = -0.075
    cylinder_tube(
        "SM_HandleBar_GaugeRim",
        (0.0, gauge_y, gauge_z),
        0.085,
        0.045,
        materials["metal"],
        root,
        rotation=(math.radians(90), 0.0, 0.0),
    )
    cylinder_tube(
        "SM_HandleBar_GaugeFace",
        (0.0, gauge_y, gauge_z + 0.024),
        0.07,
        0.012,
        materials["gauge"],
        root,
        rotation=(math.radians(90), 0.0, 0.0),
    )
    cylinder_tube(
        "SM_HandleBar_GaugeNeedle",
        (0.02, gauge_y + 0.015, gauge_z + 0.034),
        0.009,
        0.09,
        materials["gaugeNeedle"],
        root,
        rotation=(math.radians(90), math.radians(35), 0.0),
        vertices=8,
    )
    # 仪表支架
    cylinder_between("SM_HandleBar_GaugeArm", (0.0, 0.08, -0.09), (0.0, 0.09, -0.045), 0.016, materials["metalDark"], root, vertices=12)
    # 波比白手套双手 + 青绿袖口 + 橙色腕环 + 前臂
    for side, sign in (("L", -1), ("R", 1)):
        grip_point = Vector((sign * 0.385, -0.008, 0.022))
        # 手掌（包住握把上方）
        ellipsoid(
            f"SM_HandleBar_Palm_{side}",
            (grip_point.x, grip_point.y + 0.045, grip_point.z + 0.015),
            (0.078, 0.06, 0.085),
            materials["glove"],
            root,
            rotation=(math.radians(-18), 0.0, sign * math.radians(12)),
        )
        # 四指（从握把上方弯到前侧）
        for finger in range(4):
            offset = (finger - 1.5) * 0.036
            finger_a = (grip_point.x + offset, grip_point.y + 0.055, grip_point.z - 0.005)
            finger_b = (grip_point.x + offset, grip_point.y + 0.005, grip_point.z + 0.075)
            cylinder_between(
                f"SM_HandleBar_Finger_{side}_{finger}",
                finger_a,
                finger_b,
                0.019,
                materials["glove"],
                root,
                vertices=12,
            )
        # 拇指（斜向上扣住握把）
        thumb_a = (grip_point.x - sign * 0.045, grip_point.y + 0.04, grip_point.z + 0.035)
        thumb_b = (grip_point.x - sign * 0.005, grip_point.y + 0.075, grip_point.z - 0.005)
        cylinder_between(f"SM_HandleBar_Thumb_{side}", thumb_a, thumb_b, 0.022, materials["glove"], root, vertices=12)
        # 前臂（朝相机方向延伸，出画面下缘）
        forearm_a = (grip_point.x + sign * 0.025, grip_point.y - 0.06, grip_point.z + 0.12)
        forearm_b = (sign * 0.5, -0.34, 0.56)
        cylinder_between(
            f"SM_HandleBar_Forearm_{side}",
            forearm_a,
            forearm_b,
            0.095,
            materials["sleeve"],
            root,
            vertices=20,
            radius_top=0.072,
        )
        # 青绿袖口 + 橙色腕环
        cylinder_between(
            f"SM_HandleBar_Cuff_{side}",
            (grip_point.x + sign * 0.012, grip_point.y - 0.02, grip_point.z + 0.075),
            (grip_point.x + sign * 0.03, grip_point.y - 0.085, grip_point.z + 0.16),
            0.102,
            materials["sleeveDark"],
            root,
            vertices=20,
        )
        cylinder_between(
            f"SM_HandleBar_WristBand_{side}",
            (grip_point.x + sign * 0.018, grip_point.y - 0.045, grip_point.z + 0.1),
            (grip_point.x + sign * 0.023, grip_point.y - 0.065, grip_point.z + 0.125),
            0.108,
            materials["accent"],
            root,
            vertices=20,
        )
    return root


def build_coaster_safetybar(materials):
    root = make_root("SM_Coaster_SafetyBar")
    # 弧形镀铬安全压杆（横跨胸前）
    path = [
        (-0.46, -0.16, 0.04),
        (-0.40, -0.02, -0.01),
        (-0.26, 0.055, -0.035),
        (0.0, 0.075, -0.045),
        (0.26, 0.055, -0.035),
        (0.40, -0.02, -0.01),
        (0.46, -0.16, 0.04),
    ]
    for index in range(len(path) - 1):
        cylinder_between(
            f"SM_SafetyBar_Tube_{index:02d}",
            path[index],
            path[index + 1],
            0.027,
            materials["metal"],
            root,
            vertices=20,
        )
    # 中央黄色软垫 + 握把套
    ellipsoid("SM_SafetyBar_Pad", (0.0, 0.065, -0.03), (0.19, 0.075, 0.085), materials["pad"], root)
    for side, sign in (("L", -1), ("R", 1)):
        cylinder_between(
            f"SM_SafetyBar_Grip_{side}",
            (sign * 0.27, 0.05, -0.03),
            (sign * 0.36, -0.005, -0.01),
            0.034,
            materials["rubber"],
            root,
            vertices=18,
        )
        cylinder_between(
            f"SM_SafetyBar_GripCap_{side}",
            (sign * 0.355, -0.0, -0.012),
            (sign * 0.375, -0.01, -0.006),
            0.038,
            materials["accent"],
            root,
            vertices=18,
        )
        # 底座连接件（挂到画面下方）
        cylinder_between(
            f"SM_SafetyBar_Mount_{side}",
            (sign * 0.4, -0.02, -0.01),
            (sign * 0.47, -0.34, 0.16),
            0.028,
            materials["metalDark"],
            root,
            vertices=14,
        )
    # 小状态表（暖光）
    cylinder_tube(
        "SM_SafetyBar_GaugeRim",
        (0.0, 0.15, -0.06),
        0.056,
        0.035,
        materials["metal"],
        root,
        rotation=(math.radians(90), 0.0, 0.0),
        vertices=18,
    )
    cylinder_tube(
        "SM_SafetyBar_GaugeFace",
        (0.0, 0.15, -0.04),
        0.045,
        0.01,
        materials["gaugeWarm"],
        root,
        rotation=(math.radians(90), 0.0, 0.0),
        vertices=18,
    )
    return root


def main() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    materials = {
        "metal": make_material("M_FpvMetal", "#dfe7ee", metallic=0.92, roughness=0.22),
        "metalDark": make_material("M_FpvMetalDark", "#3a4148", metallic=0.75, roughness=0.36),
        "rubber": make_material("M_FpvRubber", "#1d2124", metallic=0.0, roughness=0.82),
        "accent": make_material("M_FpvAccent", "#ff9d3c", metallic=0.0, roughness=0.48),
        "glove": make_material("M_FpvGlove", "#f4f1e8", metallic=0.0, roughness=0.55),
        "sleeve": make_material("M_FpvSleeve", "#6fe0d6", metallic=0.0, roughness=0.5),
        "sleeveDark": make_material("M_FpvSleeveDark", "#2f9e9a", metallic=0.0, roughness=0.58),
        "pad": make_material("M_FpvPad", "#ffc23c", metallic=0.0, roughness=0.62),
        "gauge": make_material("M_FpvGauge", "#56e6ff", metallic=0.0, roughness=0.3, emission="#37d8ff", emission_strength=2.6),
        "gaugeWarm": make_material("M_FpvGaugeWarm", "#ffd27a", metallic=0.0, roughness=0.3, emission="#ffb347", emission_strength=2.2),
        "gaugeNeedle": make_material("M_FpvGaugeNeedle", "#ffb347", metallic=0.2, roughness=0.3, emission="#ff9d3c", emission_strength=1.8),
    }
    build_grass_sled_handlebar(materials)
    build_coaster_safetybar(materials)
    # 全部对象导出（根 Empty 名称即场景挂点名）
    bpy.ops.object.select_all(action="SELECT")
    BLEND.parent.mkdir(parents=True, exist_ok=True)
    GLB.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND))
    bpy.ops.export_scene.gltf(
        filepath=str(GLB),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
    )
    print(f"[fpv-mounts] wrote {BLEND} and {GLB}")


if __name__ == "__main__":
    main()
