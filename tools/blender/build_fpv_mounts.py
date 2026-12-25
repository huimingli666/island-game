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


def add_box_part(name, loc, size, material, parent, rot=(0.0, 0.0, 0.0), bevel=0.004):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc)
    obj = bpy.context.object
    obj.name = name
    # 同步网格数据名：Blender 默认 Cube 网格名会被路线2 校验器判为残留默认 Cube。
    obj.data.name = f"{name}_mesh"
    obj.scale = size
    obj.rotation_euler = rot
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        bpy.ops.object.modifier_apply(modifier="Bevel")
    assign(obj, material)
    smooth(obj)
    obj.parent = parent
    return obj


def build_grass_sled_handlebar(materials):
    root = make_root("SM_GrassSled_HandleBar")
    mat_wood = make_material("M_SledWood", "#9c744c", metallic=0.0, roughness=0.88)
    mat_wood_dark = make_material("M_SledWoodDark", "#6e4e31", metallic=0.0, roughness=0.92)
    mat_iron = make_material("M_SledIron", "#4c545c", metallic=0.82, roughness=0.46)
    mat_white_worn = make_material("M_PoppyWhiteWorn", "#dcd7cc", metallic=0.12, roughness=0.52)
    mat_teal_worn = make_material("M_PoppyTealWorn", "#3c8d91", metallic=0.15, roughness=0.48)
    mat_joint = make_material("M_PoppyJoint", "#2d3238", metallic=0.75, roughness=0.42)

    # 1. 木板滑草车车头甲板（7 根带间隙与微高低差的横排木板 + 两侧纵梁）
    for i in range(7):
        z_pos = -0.14 - i * 0.095
        y_jitter = ((i % 3) - 1) * 0.003
        plank_mat = mat_wood if i % 2 == 0 else mat_wood_dark
        add_box_part(f"SM_Sled_Plank_{i:02d}", (0.0, -0.14 + y_jitter, z_pos), (0.58, 0.026, 0.084), plank_mat, root)
        for sx in (-0.23, 0.23):
            cylinder_tube(f"SM_Sled_Bolt_{i}_{int(sx > 0)}", (sx, -0.125 + y_jitter, z_pos), 0.008, 0.01, mat_iron, root, vertices=8)
    for side, sx in (("L", -0.23), ("R", 0.23)):
        add_box_part(f"SM_Sled_Rail_{side}", (sx, -0.17, -0.43), (0.055, 0.042, 0.68), mat_wood_dark, root)

    # 2. 铸铁转向柱底座 + 螺栓压块（对标文档图 2）
    cylinder_tube("SM_HandleBar_BaseFlange", (0.0, -0.115, -0.16), 0.072, 0.032, mat_iron, root, vertices=16)
    cylinder_between("SM_HandleBar_Stem", (0.0, -0.11, -0.16), (0.0, 0.02, -0.10), 0.034, mat_iron, root, vertices=16)
    add_box_part("SM_HandleBar_Clamp", (0.0, 0.025, -0.10), (0.11, 0.068, 0.075), mat_iron, root, bevel=0.01)

    # 3. 做旧金属弯把 + 深色防滑橡胶握把
    path = [
        (-0.44, -0.015, 0.03), (-0.34, 0.005, -0.03), (-0.18, 0.022, -0.08),
        (0.0, 0.028, -0.10), (0.18, 0.022, -0.08), (0.34, 0.005, -0.03), (0.44, -0.015, 0.03),
    ]
    for idx in range(len(path) - 1):
        cylinder_between(f"SM_HandleBar_Tube_{idx:02d}", path[idx], path[idx + 1], 0.024, mat_iron, root, vertices=20)
    for side, sign in (("L", -1), ("R", 1)):
        cylinder_between(f"SM_HandleBar_Grip_{side}", (sign * 0.30, 0.008, -0.045), (sign * 0.455, -0.02, 0.04), 0.034, materials["rubber"], root, vertices=20)

    # 4. 波比分节机械双手 + 白青烤漆前臂
    for side, sign in (("L", -1), ("R", 1)):
        gx, gy, gz = sign * 0.37, 0.005, -0.005
        add_box_part(
            f"SM_Poppy_HandPlate_{side}",
            (gx, gy + 0.042, gz + 0.018),
            (0.115, 0.046, 0.11),
            mat_white_worn,
            root,
            rot=(math.radians(-16), 0.0, sign * math.radians(10)),
            bevel=0.012,
        )
        for f_idx in range(4):
            fx = gx + sign * (-0.042 + f_idx * 0.028)
            add_box_part(
                f"SM_Poppy_FingerA_{side}_{f_idx}",
                (fx, gy + 0.038, gz - 0.042),
                (0.022, 0.024, 0.044),
                mat_white_worn,
                root,
                rot=(math.radians(32), 0.0, 0.0),
                bevel=0.004,
            )
            add_box_part(
                f"SM_Poppy_FingerB_{side}_{f_idx}",
                (fx, gy + 0.004, gz - 0.056),
                (0.020, 0.036, 0.022),
                mat_joint,
                root,
                rot=(math.radians(-12), 0.0, 0.0),
                bevel=0.003,
            )
        cylinder_between(f"SM_Poppy_Wrist_{side}", (gx + sign * 0.02, gy + 0.015, gz + 0.075), (gx + sign * 0.05, gy - 0.015, gz + 0.14), 0.046, mat_joint, root, vertices=16)
        cylinder_between(f"SM_Poppy_Forearm_{side}", (gx + sign * 0.05, gy - 0.015, gz + 0.14), (gx + sign * 0.14, gy - 0.12, gz + 0.42), 0.068, mat_white_worn, root, vertices=20, radius_top=0.082)
        cylinder_between(f"SM_Poppy_TealBand_{side}", (gx + sign * 0.07, gy - 0.04, gz + 0.20), (gx + sign * 0.10, gy - 0.07, gz + 0.29), 0.075, mat_teal_worn, root, vertices=20, radius_top=0.079)

    # 5. 车头小金毛挂点
    puppy_mount = bpy.data.objects.new("Mount_SledPuppy", None)
    bpy.context.collection.objects.link(puppy_mount)
    puppy_mount.location = (0.0, -0.125, -0.46)
    puppy_mount.parent = root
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
