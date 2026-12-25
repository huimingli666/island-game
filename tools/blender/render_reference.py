#!/usr/bin/env python3
"""R09 · Blender 4.5 Eevee 参考渲染（与 Three.js 开屏机位同构图的 1280×720 光影/构图基准）。

用法：
  /Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/render_reference.py

读取公共资产（GLB + PolyHaven HDRI/PBR + island_anchors.json），用 Eevee 渲染：
  docs/metrics/route2_screenshots/blender_ref_hero.png（1280×720）
可复现、固定 seed、无默认 Cube。
"""
import json
import math
import os
import random
from pathlib import Path

import bpy
from mathutils import Euler, Vector

ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "apps" / "web-prototype" / "public" / "assets" / "models"
TEXTURES = ROOT / "apps" / "web-prototype" / "public" / "assets" / "textures"
HDRI = ROOT / "assets" / "raw_cc0" / "hdri" / "kloofendal_48d_partly_cloudy_puresky_4k.hdr"
ANCHORS = ROOT / "apps" / "web-prototype" / "public" / "assets" / "island_anchors.json"
OUT_DIR = ROOT / "docs" / "metrics" / "route2_screenshots"
OUT_DIR.mkdir(parents=True, exist_ok=True)

random.seed(20261225)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def three_to_blender(p):
    """Three.js (x, y, z) Y-up → Blender (x, -z, y) Z-up。"""
    return Vector((float(p[0]), -float(p[2]), float(p[1])))


def import_glb(filename, root_name, position, yaw=0.0, scale=1.0):
    path = str(MODELS / filename)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    after = set(bpy.data.objects)
    imported = list(after - before)
    root = bpy.data.objects.get(root_name)
    if root is None:
        # 有些 glb 根节点被合并为同名 Mesh 或含父节点；尽量找同名或首对象
        candidates = [o for o in imported if o.name.startswith(root_name)]
        root = candidates[0] if candidates else (imported[0] if imported else None)
    if root is None:
        raise RuntimeError(f"cannot find root {root_name} in {filename}")
    # 找到顶层对象（父级不在 imported 内）整体移动
    tops = [o for o in imported if o.parent is None or o.parent not in imported]
    for o in tops:
        # 顶层对象可能已由 root 表示；全部顶层对象都应用同一变换；若 root 不是顶层，则找其顶层祖先
        pass
    root_tops = []
    for o in tops:
        root_tops.append(o)
    if root not in root_tops:
        top = root
        while top.parent is not None and top.parent in imported:
            top = top.parent
        if top not in root_tops:
            root_tops.append(top)
    for o in root_tops:
        o.location = three_to_blender(position)
        o.rotation_mode = "XYZ"
        o.rotation_euler = (0.0, 0.0, float(yaw))
        o.scale = (scale, scale, scale)
    bpy.context.view_layer.update()
    return root, imported


def load_anchors():
    return json.loads(ANCHORS.read_text(encoding="utf-8"))


anchors = load_anchors()


# --------------------------------------------------------------------------------------------
# 1) 地形：导入 coastal_island.glb，绑定 2048 烘焙 PBR，隐藏碰撞体
# --------------------------------------------------------------------------------------------
bpy.ops.import_scene.gltf(filepath=str(MODELS / "coastal_island.glb"))
terrain = bpy.data.objects.get("SM_Island_Coastal")
collider = bpy.data.objects.get("COL_Terrain")
if collider is not None:
    collider.hide_render = True
    collider.hide_viewport = True


def image_tex(path, colorspace="sRGB"):
    img = bpy.data.images.load(str(path), check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def make_pbr_material(name, albedo_path, normal_path=None, rough_path=None, tint=(1, 1, 1, 1)):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = image_tex(albedo_path, "sRGB")
    tex.location = (-560, 260)
    # multiply tint
    mix = nt.nodes.new("ShaderNodeMixRGB")
    mix.blend_type = "MULTIPLY"
    mix.inputs[0].default_value = 1.0
    mix.inputs[1].default_value = (1, 1, 1, 1)
    mix.inputs[2].default_value = tint
    nt.links.new(tex.outputs["Color"], mix.inputs[1])
    nt.links.new(mix.outputs["Color"], bsdf.inputs["Base Color"])
    if normal_path:
        ntex = nt.nodes.new("ShaderNodeTexImage")
        ntex.image = image_tex(normal_path, "Non-Color")
        ntex.location = (-560, -60)
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.location = (-280, -60)
        nmap.inputs["Strength"].default_value = 0.8
        nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    if rough_path:
        rtex = nt.nodes.new("ShaderNodeTexImage")
        rtex.image = image_tex(rough_path, "Non-Color")
        rtex.location = (-560, -360)
        nt.links.new(rtex.outputs["Color"], bsdf.inputs["Roughness"])
    else:
        bsdf.inputs["Roughness"].default_value = 0.82
    return mat


if terrain is not None and terrain.type == "MESH":
    mat = make_pbr_material(
        "M_Terrain_Reference",
        TEXTURES / "terrain_baked_albedo.jpg",
        TEXTURES / "terrain_baked_normal.jpg",
        TEXTURES / "terrain_baked_rough.jpg",
        tint=(0.82, 1.04, 0.74, 1.0),
    )
    terrain.data.materials.clear()
    terrain.data.materials.append(mat)
    terrain.hide_render = False


# --------------------------------------------------------------------------------------------
# 2) 地标 / 角色 / 载具 / 植被
# --------------------------------------------------------------------------------------------
import_glb("SM_Viaduct.glb", "SM_Viaduct", anchors["viaduct_pos"], 0.0)
train_pos = [8.0, 12.35, -42.0]
import_glb("SM_SteamTrain.glb", "SM_SteamTrain", train_pos, 0.0)
import_glb("SM_Lighthouse.glb", "SM_Lighthouse", anchors["lighthouse_pos"], anchors.get("lighthouse_yaw", 0.0))
import_glb("SM_Cottage.glb", "SM_Cottage", anchors["cottage_pos"], anchors.get("cottage_yaw", 0.0))
import_glb("SM_Buggy.glb", "SM_Buggy", anchors["buggy_park"], anchors.get("buggy_yaw", 0.0))
import_glb("SK_Poppy.glb", "SK_Poppy", anchors["spawn_poppy"], anchors.get("spawn_poppy_yaw", 0.0))
import_glb("SK_GoldenPuppy.glb", "SK_GoldenPuppy", anchors["spawn_puppy"], anchors.get("spawn_puppy_yaw", 0.0))

# 短街口 + 红绿灯
tc = anchors["traffic_crossing"]
import_glb("SM_StreetCrossing.glb", "SM_StreetCrossing", [tc[0], tc[1] - 0.02, tc[2]], anchors.get("traffic_yaw", 0.0))
import_glb("SM_TrafficLight.glb", "SM_TrafficLight", [tc[0] - 0.9, tc[1], tc[2] + 3.6], anchors.get("traffic_yaw", 0.0) + 0.25)

# 过山车：沿 9 段锚点模块化摆放，车辆停在站台
coaster_pts = anchors["coaster_curve_points"]
coaster_objs = {}
before = set(bpy.data.objects)
bpy.ops.import_scene.gltf(filepath=str(MODELS / "SM_CoasterTrack.glb"))
new_objs = list(set(bpy.data.objects) - before)
module_proto = bpy.data.objects.get("SM_CoasterTrack")
car_proto = bpy.data.objects.get("SM_CoasterCar")


def duplicate_linked(obj, name=None):
    dup = obj.copy()
    if obj.data is not None:
        dup.data = obj.data
    dup.name = name or obj.name + "_inst"
    bpy.context.collection.objects.link(dup)
    return dup


if module_proto is not None:
    # 原型保留用于复制，放置到第一段
    first = module_proto
    for i in range(len(coaster_pts) - 1):
        p0 = Vector((coaster_pts[i][0], coaster_pts[i][2]))  # Three x,z
        p1 = Vector((coaster_pts[i + 1][0], coaster_pts[i + 1][2]))
        mid3 = [
            (coaster_pts[i][0] + coaster_pts[i + 1][0]) * 0.5,
            (coaster_pts[i][1] + coaster_pts[i + 1][1]) * 0.5,
            (coaster_pts[i][2] + coaster_pts[i + 1][2]) * 0.5,
        ]
        seg_len = math.hypot(p1.x - p0.x, p1.y - p0.y)
        # Three: 模块 +X 对齐段方向；yaw 使 +X → (dx, dz)
        yaw_three = -math.atan2(p1.y - p0.y, p1.x - p0.x)
        target = first if i == 0 else duplicate_linked(module_proto, f"CoasterModule_{i}")
        target.location = three_to_blender(mid3)
        target.rotation_mode = "XYZ"
        target.rotation_euler = (0.0, 0.0, yaw_three)
        target.scale = (max(0.55, min(1.15, seg_len / 10.0)), 1.0, 1.0)
if car_proto is not None:
    station = anchors["coaster_station"]
    car_proto.location = three_to_blender([station[0], station[1], station[2]])
    car_proto.rotation_mode = "XYZ"
    car_proto.rotation_euler = (0.0, 0.0, 0.0)

# --------------------------------------------------------------------------------------------
# 3) 树与草（linked duplicates；Eevee 参考图用）
# --------------------------------------------------------------------------------------------
tree_root, _ = import_glb("SM_CoastalTree.glb", "SM_CoastalTree", [0, -20, 0], 0.0)
tree_root.hide_render = True
hero_pos = anchors['camera_hero']['position']
hero_tgt = anchors['camera_hero']['target']
hero_tree_skip = 0
tree_places = anchors.get("tree_scatter_points", [])
for idx, tp in enumerate(tree_places):
    pos = tp.get("position") if isinstance(tp, dict) else tp
    if pos is None:
        continue
    # 避开 camera_hero → Poppy/Puppy/viaduct/lighthouse 的核心视线走廊，避免大树遮挡石桥灯塔
    px, pz = pos[0], pos[2]
    if -43.0 < px < -22.0 and 9.0 < pz < 27.0:
        hero_tree_skip += 1
        continue
    if idx % 3 == 0 and idx > 8:
        hero_tree_skip += 1
        continue
    dup = duplicate_linked(tree_root, f"RefTree_{idx}")
    dup.hide_render = False
    # duplicate_linked 复制顶层根；若树为多个顶层对象（如根 Empty），复制其可见 Mesh 需处理
    dup.location = three_to_blender(pos)
    dup.rotation_mode = "XYZ"
    yaw = tp.get("yaw", 0.0) if isinstance(tp, dict) else random.uniform(-math.pi, math.pi)
    dup.rotation_euler = (0.0, 0.0, yaw)
    sc = tp.get("scale", 1.0) if isinstance(tp, dict) else 1.0
    dup.scale = (sc, sc, sc)

# 草簇：在 Poppy / 小狗前景与土路周边、滑草坡采样地表高度后铺 450 簇
grass_proto, _ = import_glb("SM_GrassClump.glb", "SM_GrassClump", [0, 0, 0], 0.0)
grass_proto.hide_render = True
depsgraph = bpy.context.evaluated_depsgraph_get()


def terrain_height_three(x, z):
    origin = Vector((x, -z, 80.0))
    hit, loc, _normal, _index, _obj, _mat = scene.ray_cast(depsgraph, origin, Vector((0, 0, -1)))
    if hit:
        return loc.z
    return None


grass_zones = [
    # (xmin, xmax, zmin, zmax, count)
    (-50.0, -26.0, 22.0, 43.0, 650),
    (-64.0, -34.0, 0.0, 24.0, 300),
    (-20.0, 8.0, 4.0, 20.0, 200),
]
grass_idx = 0
for xmin, xmax, zmin, zmax, count in grass_zones:
    for _ in range(count):
        x = random.uniform(xmin, xmax)
        z = random.uniform(zmin, zmax)
        h = terrain_height_three(x, z)
        if h is None or h < 0.4:
            continue
        dup = duplicate_linked(grass_proto, f"RefGrass_{grass_idx}")
        dup.hide_render = False
        dup.location = (x, -z, h - 0.015)
        dup.rotation_mode = "XYZ"
        dup.rotation_euler = (0.0, 0.0, random.uniform(0, math.tau))
        s = random.uniform(0.55, 0.95)
        dup.scale = (s, s, s)
        grass_idx += 1

# 少量红苹果点缀
for gp in anchors.get("gather_points", []):
    if gp.get("kind") == "apple":
        p = gp["position"]
        import_glb("SM_CollectibleApple.glb", "SM_CollectibleApple", [p[0], p[1] + 0.01, p[2]], random.uniform(0, math.tau))


# --------------------------------------------------------------------------------------------
# 4) 海面（Eevee 参考：真实反射/波纹的深青→蔚蓝，大平面无缝延展）
# --------------------------------------------------------------------------------------------
bpy.ops.mesh.primitive_plane_add(size=2600, location=(0, 0, 0.02))
water = bpy.context.active_object
water.name = "Ref_Water"
water_mat = bpy.data.materials.new("M_Ref_Water")
water_mat.use_nodes = True
nt = water_mat.node_tree
bsdf = nt.nodes.get("Principled BSDF")
bsdf.inputs["Base Color"].default_value = (0.018, 0.24, 0.38, 1.0)
bsdf.inputs["Roughness"].default_value = 0.08
bsdf.inputs["Metallic"].default_value = 0.15
if "Specular IOR Level" in bsdf.inputs:
    bsdf.inputs["Specular IOR Level"].default_value = 0.7
if "Coat Weight" in bsdf.inputs:
    bsdf.inputs["Coat Weight"].default_value = 0.5
# 噪声凹凸让海面有细碎波纹
noise = nt.nodes.new("ShaderNodeTexNoise")
noise.inputs["Scale"].default_value = 900.0
noise.inputs["Detail"].default_value = 4.0
noise.inputs["Roughness"].default_value = 0.6
bump = nt.nodes.new("ShaderNodeBump")
bump.inputs["Strength"].default_value = 0.22
bump.inputs["Distance"].default_value = 0.08
nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
water.data.materials.append(water_mat)

# 给地标材质补充 PBR 贴图（M_Stone / M_RoofTiles 等），提高参考图质感
for mat_name, prefix, tint in [
    ("M_Stone", "stone", (1.0, 0.97, 0.9, 1.0)),
    ("M_StoneDark", "stone", (0.72, 0.7, 0.66, 1.0)),
    ("M_StoneMoss", "stone", (0.78, 0.86, 0.68, 1.0)),
    ("M_StoneLight", "stone", (1.08, 1.04, 0.94, 1.0)),
    ("M_ChimneyStone", "stone", (0.86, 0.82, 0.74, 1.0)),
    ("M_RoofTiles", "roof", (1.0, 0.92, 0.82, 1.0)),
    ("M_StoneMoss", "stone", (0.78, 0.86, 0.68, 1.0)),
]:
    old = bpy.data.materials.get(mat_name)
    if old is None:
        continue
    # 新建带贴图材质并替换引用
    new = make_pbr_material(
        mat_name + "_RefPBR",
        TEXTURES / f"pbr_{prefix}_albedo.jpg",
        TEXTURES / f"pbr_{prefix}_normal.jpg",
        TEXTURES / f"pbr_{prefix}_rough.jpg",
        tint=tint,
    )
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        for slot in obj.material_slots:
            if slot.material == old:
                slot.material = new

# --------------------------------------------------------------------------------------------
# 5) 世界 HDRI + 太阳光 + 相机 + 渲染设置
# --------------------------------------------------------------------------------------------
world = bpy.data.worlds.new("Ref_World")
scene.world = world
world.use_nodes = True
wnt = world.node_tree
bg = wnt.nodes.get("Background")
if bg is None:
    bg = wnt.nodes.new("ShaderNodeBackground")
wnt.nodes.clear()
out = wnt.nodes.new("ShaderNodeOutputWorld")
bg = wnt.nodes.new("ShaderNodeBackground")
env = wnt.nodes.new("ShaderNodeTexEnvironment")
env.image = bpy.data.images.load(str(HDRI), check_existing=True)
mapping = wnt.nodes.new("ShaderNodeMapping")
mapping.inputs["Rotation"].default_value[2] = math.radians(-20.0)
texco = wnt.nodes.new("ShaderNodeTexCoord")
wnt.links.new(texco.outputs["Generated"], mapping.inputs["Vector"])
wnt.links.new(mapping.outputs["Vector"], env.inputs["Vector"])
hue = wnt.nodes.new("ShaderNodeHueSaturation")
hue.inputs["Saturation"].default_value = 1.28
hue.inputs["Value"].default_value = 1.06
wnt.links.new(env.outputs["Color"], hue.inputs["Color"])
wnt.links.new(hue.outputs["Color"], bg.inputs["Color"])
bg.inputs["Strength"].default_value = 1.05
wnt.links.new(bg.outputs["Background"], out.inputs["Surface"])

# 太阳光：从开屏右前上方来（Three 方向 ≈ [0.55, 0.72, 0.42] → Blender [0.55, -0.42, 0.72]），
# 让 Poppy/Puppy/Buggy/Cottage 的太阳投影落在草坡左前/侧方且不逆光黑脸。
sun_dir_three = Vector((0.55, 0.72, 0.42)).normalized()
sun_dir_blender = Vector((sun_dir_three.x, -sun_dir_three.z, sun_dir_three.y))
light_data = bpy.data.lights.new("Ref_Sun", "SUN")
light_data.energy = 4.0
light_data.color = (1.0, 0.92, 0.80)
light_data.angle = math.radians(4.5)
sun_obj = bpy.data.objects.new("Ref_Sun", light_data)
bpy.context.collection.objects.link(sun_obj)
sun_obj.location = (0, 0, 40)
sun_obj.rotation_euler = (-sun_dir_blender).to_track_quat("-Z", "Y").to_euler()

# 相机：与 Three 开屏越肩机位同构图，FOV 54°(vertical) → horizontal ≈79.5°
cam_data = bpy.data.cameras.new("Ref_Camera")
cam = bpy.data.objects.new("Ref_Camera", cam_data)
bpy.context.collection.objects.link(cam)
scene.camera = cam
hero = anchors["camera_hero"]
cam_pos = three_to_blender(hero["position"])
cam_tgt = three_to_blender(hero["target"])
cam.location = cam_pos
cam.rotation_euler = (cam_tgt - cam_pos).to_track_quat("-Z", "Y").to_euler()
aspect = 1280.0 / 720.0
vfov = math.radians(hero.get("fov", 54.0))
hfov = 2.0 * math.atan(math.tan(vfov / 2.0) * aspect)
cam_data.sensor_fit = "HORIZONTAL"
cam_data.sensor_width = 36.0
cam_data.lens = 18.0 / math.tan(hfov / 2.0)
cam_data.clip_start = 0.1
cam_data.clip_end = 2600.0

# 渲染设置
scene.render.resolution_x = 1280
scene.render.resolution_y = 720
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.film_transparent = False
try:
    scene.render.engine = "BLENDER_EEVEE_NEXT"
except Exception:
    scene.render.engine = "BLENDER_EEVEE"
eevee = scene.eevee
for attr, value in [
    ("taa_render_samples", 16),
    ("use_shadows", True),
    ("use_raytracing", True),
    ("use_gtao", True),
    ("shadow_ray_count", 2),
    ("shadow_step_count", 8),
]:
    if hasattr(eevee, attr):
        try:
            setattr(eevee, attr, value)
        except Exception:
            pass
scene.view_settings.view_transform = "AgX"
try:
    scene.view_settings.look = "AgX - Medium High Contrast"
except Exception:
    pass
scene.view_settings.exposure = 0.35

out_path = OUT_DIR / "blender_ref_hero.png"
scene.render.filepath = str(out_path)
bpy.ops.render.render(write_still=True)
print("[R09] Eevee reference rendered:", out_path)
