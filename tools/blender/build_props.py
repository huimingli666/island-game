#!/usr/bin/env python3
"""R03-C · 街口红绿灯 / 短街口斑马线 / 可采集红苹果（Blender 4.5.3 LTS 可复现构建）。

用法：
  /Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/build_props.py

坐标约定：Blender (x, y, z) → Three.js (x, z, -y)；
  Three +X = 街道/模型横向；Three +Y = 高度；Three +Z = 模型正脸（Blender -Y）。
导出：apps/web-prototype/public/assets/models/SM_{TrafficLight,StreetCrossing,CollectibleApple}.glb
保存：assets/blend/props.blend
"""
import math
import os
import random

import bpy
from mathutils import Vector

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_DIR = os.path.join(ROOT, "apps", "web-prototype", "public", "assets", "models")
BLEND_DIR = os.path.join(ROOT, "assets", "blend")
random.seed(20261225)

bpy.ops.wm.read_factory_settings(use_empty=True)
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(BLEND_DIR, exist_ok=True)


def mat(name, color, roughness=0.6, metallic=0.0, emission=None, emission_strength=0.0, coat=0.0):
    m = bpy.data.materials.get(name)
    if m is not None:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
    if emission is not None:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return m


def assign(obj, material):
    obj.data.materials.clear()
    obj.data.materials.append(material)


def smooth(obj):
    for poly in obj.data.polygons:
        poly.use_smooth = True


def add_bevel(obj, width=0.04, segments=2):
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(35)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)


def box(name, size, loc, material, bevel=0.04, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0], size[1], size[2])
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0:
        add_bevel(obj, bevel, 2)
    smooth(obj)
    assign(obj, material)
    return obj


def cyl(name, radius, depth, loc, material, vertices=18, rot=(0, 0, 0), radius_top=None):
    if radius_top is not None:
        bpy.ops.mesh.primitive_cone_add(
            vertices=vertices,
            radius1=radius,
            radius2=radius_top,
            depth=depth,
            location=loc,
            rotation=rot,
        )
    else:
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=vertices, radius=radius, depth=depth, location=loc, rotation=rot
        )
    obj = bpy.context.active_object
    obj.name = name
    smooth(obj)
    assign(obj, material)
    return obj


def sphere(name, radius, loc, material, segments=18, rings=10, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=segments, ring_count=rings, radius=radius, location=loc
    )
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    smooth(obj)
    assign(obj, material)
    return obj


def torus(name, major, minor, loc, material, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_torus_add(
        major_radius=major,
        minor_radius=minor,
        major_segments=16,
        minor_segments=6,
        location=loc,
        rotation=rot,
    )
    obj = bpy.context.active_object
    obj.name = name
    smooth(obj)
    assign(obj, material)
    return obj


def join(objs, name):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = name
    joined.data.name = name + "_Mesh"
    return joined


def export_glb(root, filename):
    bpy.ops.object.select_all(action="DESELECT")
    root.select_set(True)
    for child in root.children_recursive:
        child.select_set(True)
    bpy.context.view_layer.objects.active = root
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(OUT_DIR, filename),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_extras=True,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
    )
    print("[R03C] exported", filename)


# --------------------------------------------------------------------------------------------
# 材质
# --------------------------------------------------------------------------------------------
M_POLE = mat("M_TrafficPole", (0.05, 0.20, 0.17), roughness=0.42, metallic=0.35, coat=0.25)
M_HOUSING = mat("M_TrafficHousing", (0.72, 0.71, 0.64), roughness=0.55, metallic=0.15)
M_DARK = mat("M_MetalDark", (0.055, 0.06, 0.065), roughness=0.48, metallic=0.65)
M_SIGN = mat("M_SignCream", (0.90, 0.86, 0.72), roughness=0.62)
M_CREAM = mat("M_TrafficCream", (0.85, 0.80, 0.66), roughness=0.5)
M_REDLAMP = mat("M_LampRed", (0.9, 0.08, 0.06), roughness=0.22, emission=(1.0, 0.12, 0.08), emission_strength=1.6)
M_YELLOWLAMP = mat("M_LampYellow", (0.95, 0.68, 0.08), roughness=0.22, emission=(1.0, 0.72, 0.10), emission_strength=1.6)
M_GREENLAMP = mat("M_LampGreen", (0.10, 0.82, 0.28), roughness=0.22, emission=(0.12, 0.95, 0.35), emission_strength=1.6)


# --------------------------------------------------------------------------------------------
# 1) SM_TrafficLight：复古交通信号灯（灯箱朝 Three +Z = Blender -Y）
# --------------------------------------------------------------------------------------------
root_tl = bpy.data.objects.new("SM_TrafficLight", None)
bpy.context.collection.objects.link(root_tl)

tl_parts = []
# 底座（铸铁圆台 + 铆钉装饰环）
tl_parts.append(cyl("TL_Base", 0.34, 0.12, (0, 0, 0.06), M_DARK, vertices=20, radius_top=0.31))
tl_parts.append(cyl("TL_BaseTop", 0.30, 0.14, (0, 0, 0.18), M_POLE, vertices=20, radius_top=0.20))
tl_parts.append(torus("TL_BaseRing", 0.245, 0.022, (0, 0, 0.255), M_CREAM))
for i in range(8):
    ang = i * math.tau / 8
    tl_parts.append(
        cyl(
            f"TL_Bolt{i}",
            0.022,
            0.035,
            (math.cos(ang) * 0.255, math.sin(ang) * 0.255, 0.14),
            M_DARK,
            vertices=8,
        )
    )
# 立柱（微收分 + 底部/顶部装饰环）
tl_parts.append(cyl("TL_Pole", 0.085, 2.05, (0, 0, 1.18), M_POLE, vertices=16, radius_top=0.068))
for z, r in ((0.42, 0.105), (1.55, 0.085), (2.12, 0.095)):
    tl_parts.append(cyl(f"TL_Ring{z}", r, 0.07, (0, 0, z), M_CREAM, vertices=16, radius_top=r))
# 行人按钮盒（立柱朝 -Y 面）
tl_parts.append(box("TL_ButtonBox", (0.20, 0.10, 0.28), (0, -0.13, 1.28), M_HOUSING, 0.025))
tl_parts.append(cyl("TL_Button", 0.045, 0.035, (0, -0.20, 1.30), M_DARK, vertices=12, rot=(math.pi / 2, 0, 0)))
tl_parts.append(box("TL_ButtonPlate", (0.15, 0.035, 0.09), (0, -0.195, 1.43), M_CREAM, 0.012))
# 行人小牌（圆角牌 + 箭头）
tl_parts.append(box("TL_PedSign", (0.40, 0.055, 0.30), (0, -0.10, 1.78), M_SIGN, 0.07))
tl_parts.append(box("TL_PedSignArrow", (0.18, 0.02, 0.055), (0, -0.14, 1.78), M_POLE, 0.012, rot=(0, 0, 0.35)))
# 灯箱背板/外壳（圆角 + 厚度）
housing_z = 2.50
tl_parts.append(box("TL_Housing", (0.62, 0.26, 1.16), (0, -0.14, housing_z), M_HOUSING, 0.11))
tl_parts.append(box("TL_HousingBack", (0.68, 0.08, 1.22), (0, 0.01, housing_z), M_DARK, 0.06))
tl_parts.append(box("TL_HousingFront", (0.54, 0.03, 1.06), (0, -0.285, housing_z), M_POLE, 0.06))
# 顶部遮阳檐/小帽 + 侧装饰柱
tl_parts.append(box("TL_Cap", (0.74, 0.42, 0.09), (0, -0.18, housing_z + 0.66), M_CREAM, 0.045))
tl_parts.append(box("TL_CapTop", (0.48, 0.26, 0.10), (0, -0.14, housing_z + 0.74), M_POLE, 0.05))
for side in (-1, 1):
    tl_parts.append(
        cyl(
            f"TL_CornerPost{side}",
            0.045,
            1.12,
            (side * 0.31, -0.24, housing_z),
            M_CREAM,
            vertices=12,
        )
    )
    tl_parts.append(torus(f"TL_CornerCap{side}", 0.058, 0.02, (side * 0.31, -0.24, housing_z + 0.57), M_DARK))

# 三盏灯眉（非发光部件：遮阳罩 + 灯圈）
lamp_defs = [
    ("SM_TrafficLight_LampRed", 2.75, M_REDLAMP, M_DARK),
    ("SM_TrafficLight_LampYellow", 2.48, M_YELLOWLAMP, M_DARK),
    ("SM_TrafficLight_LampGreen", 2.21, M_GREENLAMP, M_DARK),
]
for idx, (_, z, _, _) in enumerate(lamp_defs):
    # 灯圈（凹陷圆环）与遮阳灯眉
    tl_parts.append(torus(f"TL_LampRing{idx}", 0.185, 0.032, (0, -0.31, z), M_DARK, rot=(math.pi / 2, 0, 0)))
    tl_parts.append(box(f"TL_LampHood{idx}", (0.44, 0.30, 0.055), (0, -0.32, z + 0.185), M_POLE, 0.03))

tl_body = join(tl_parts, "SM_TrafficLight_Body")
tl_body.parent = root_tl

lamp_objs = []
for idx, (name, z, material, _) in enumerate(lamp_defs):
    # 玻璃灯罩：扁圆凸透镜（半球帽），朝 -Y 突出
    bpy.ops.mesh.primitive_uv_sphere_add(segments=14, ring_count=8, radius=0.155, location=(0, -0.335, z))
    lamp = bpy.context.active_object
    lamp.name = name
    lamp.data.name = name + "_Mesh"
    lamp.scale = (1.0, 0.55, 1.0)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    smooth(lamp)
    assign(lamp, material)
    lamp.parent = root_tl
    lamp_objs.append(lamp)

# 额外小灯点/高光（合并进 body 的装饰螺栓）
for i in range(6):
    ang = i * math.tau / 6
    tl_parts2 = [
        cyl(
            f"TL_BoltTop{i}",
            0.018,
            0.035,
            (math.cos(ang) * 0.26, math.sin(ang) * 0.26, housing_z + 0.56),
            M_DARK,
            vertices=8,
        )
    ]
    b = tl_parts2[0]
    b.parent = root_tl
    bpy.ops.object.select_all(action="DESELECT")
    tl_body.select_set(True)
    b.select_set(True)
    bpy.context.view_layer.objects.active = tl_body
    bpy.ops.object.join()

export_glb(root_tl, "SM_TrafficLight.glb")


# --------------------------------------------------------------------------------------------
# 2) SM_StreetCrossing：短路段/小广场街口 + 斑马线（Three +X 长 ~12m，宽 ~6m）
# --------------------------------------------------------------------------------------------
M_PAVING = mat("M_StreetPaving", (0.66, 0.60, 0.49), roughness=0.82, metallic=0.02)
M_PAVING_DARK = mat("M_StreetPavingDark", (0.52, 0.47, 0.38), roughness=0.86)
M_ZEBRA = mat("M_StreetZebra", (0.93, 0.91, 0.84), roughness=0.72)
M_CURB = mat("M_StreetCurb", (0.76, 0.72, 0.62), roughness=0.78)
M_DIRT_EDGE = mat("M_StreetDirtEdge", (0.34, 0.24, 0.15), roughness=0.95)

sc_parts = []
# 主路面：圆角拉长石板（box + bevel 后圆角）
sc_parts.append(box("SC_Road", (11.6, 5.8, 0.14), (0, 0, 0.07), M_PAVING, 0.75))
# 中间磨旧/颜色微差带
sc_parts.append(box("SC_RoadWear", (8.6, 3.2, 0.012), (-0.2, 0, 0.146), M_PAVING_DARK, 0.45))
# 斑马线：5 条白条横跨路面（沿 Z 排布），位于 +X 端
for i in range(5):
    y = -2.15 + i * 1.075
    sc_parts.append(box(f"SC_Zebra{i}", (0.55, 0.62, 0.018), (3.55, y, 0.151), M_ZEBRA, 0.05))
# 两侧路缘石（分段石块，端部自然收束）
for side in (-1, 1):
    for j in range(5):
        x = -4.4 + j * 2.2
        sc_parts.append(
            box(
                f"SC_Curb{side}_{j}",
                (1.92, 0.30, 0.18),
                (x, side * 2.94, 0.10),
                M_CURB,
                0.06,
            )
        )
    # 端部石墩
    for endx in (-5.45, 5.45):
        sc_parts.append(cyl(f"SC_Bollard{side}_{endx}", 0.14, 0.34, (endx, side * 2.7, 0.17), M_CURB, vertices=14, radius_top=0.11))
        sc_parts.append(sphere(f"SC_BollardCap{side}_{endx}", 0.13, (endx, side * 2.7, 0.36), M_CURB, 12, 8, (1, 0.9, 1)))
# 两端泥土过渡斜边（让街口自然嵌进土路）
sc_parts.append(box("SC_DirtEdgeWest", (1.1, 5.2, 0.08), (-5.9, 0, 0.04), M_DIRT_EDGE, 0.35))
sc_parts.append(box("SC_DirtEdgeEast", (1.1, 5.2, 0.08), (5.9, 0, 0.04), M_DIRT_EDGE, 0.35))
# 井盖 & 排水篦子
sc_parts.append(cyl("SC_Manhole", 0.38, 0.022, (-0.6, 1.4, 0.155), M_DARK, vertices=20))
sc_parts.append(torus("SC_ManholeRing", 0.39, 0.025, (-0.6, 1.4, 0.16), M_DARK))
for s in (-1, 1):
    sc_parts.append(box(f"SC_Drain{s}", (1.6, 0.18, 0.03), (0.7, s * 2.72, 0.145), M_DARK, 0.03))
# 街角小花坛/石槽（增加自然生活感）
for sx in (-4.1, 4.3):
    sc_parts.append(cyl(f"SC_Planter{sx}", 0.34, 0.30, (sx, 0.0 + 2.55, 0.22), M_CURB, vertices=16, radius_top=0.30))
    sc_parts.append(sphere(f"SC_PlanterSoil{sx}", 0.27, (sx, 2.55, 0.37), M_DIRT_EDGE, 14, 8, (1, 1, 0.4)))

street = join(sc_parts, "SM_StreetCrossing")
export_glb(street, "SM_StreetCrossing.glb")


# --------------------------------------------------------------------------------------------
# 3) SM_CollectibleApple：圆润多瓣红苹果 + 梗 + 叶
# --------------------------------------------------------------------------------------------
M_APPLE = mat("M_AppleRed", (0.62, 0.04, 0.035), roughness=0.24, metallic=0.0, coat=0.55)
M_APPLE_LEAF = mat("M_AppleLeaf", (0.16, 0.42, 0.10), roughness=0.55)
M_APPLE_STEM = mat("M_AppleStem", (0.24, 0.13, 0.06), roughness=0.8)

# 苹果本体：UV 球压扁 + 顶部/底部凹陷 + 3 瓣微起伏
bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=14, radius=0.16, location=(0, 0, 0.17))
apple = bpy.context.active_object
apple.name = "SM_CollectibleApple"
for v in apple.data.vertices:
    x, y, z = v.co
    r = math.sqrt(x * x + y * y)
    theta = math.atan2(y, x)
    # 三瓣轮廓 + 顶部凹陷 + 底部收拢
    lobe = 1.0 + 0.055 * math.cos(3.0 * theta) * min(1.0, r / 0.12)
    v.co.x = x * lobe * 1.02
    v.co.y = y * lobe * 1.02
    top = max(0.0, z / 0.16)
    if z > 0.05:
        v.co.z = z - 0.050 * math.exp(-((r / 0.085) ** 2)) * top
    else:
        v.co.z = z + 0.018 * math.exp(-((r / 0.07) ** 2)) * (1.0 - top)
smooth(apple)
assign(apple, M_APPLE)
apple.scale = (1.0, 1.0, 0.94)
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

apple_parts = [apple]
stem = cyl("AppleStem", 0.020, 0.15, (0.015, 0, 0.335), M_APPLE_STEM, vertices=10, radius_top=0.012)
stem.rotation_euler = (0.20, 0.08, 0.0)
apple_parts.append(stem)
# 两片叶子（扁椭圆叶 + 叶脉细梗）
for i, (ang, tilt, x, y, z) in enumerate(
    [
        (0.5, 0.35, 0.115, 0.02, 0.365),
        (-1.15, -0.28, -0.075, 0.075, 0.345),
    ]
):
    leaf = sphere(f"AppleLeaf{i}", 0.1, (x, y, z), M_APPLE_LEAF, 14, 8, (1.25, 0.52, 0.11))
    leaf.rotation_euler = (tilt, 0.35, ang)
    apple_parts.append(leaf)
apple_obj = join(apple_parts, "SM_CollectibleApple")
apple_obj.location = (0, 0, 0.16)
bpy.ops.object.select_all(action="DESELECT")
apple_obj.select_set(True)
bpy.context.view_layer.objects.active = apple_obj
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
# 重新把底部对齐 y=0（苹果最低点≈0）
min_z = min((apple_obj.matrix_world @ v.co).z for v in apple_obj.data.vertices)
for v in apple_obj.data.vertices:
    v.co.z -= min_z
apple_obj.data.update()
export_glb(apple_obj, "SM_CollectibleApple.glb")


# 保存手工微调用 blend（所有对象，无默认 Cube）
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(BLEND_DIR, "props.blend"))
print("[R03C] props build complete")
