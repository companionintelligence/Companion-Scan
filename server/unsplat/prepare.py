"""Prepare a new local Unsplat scene in background Blender, without opening an existing .blend."""
import json
import math
from pathlib import Path
import re
import runpy
import sys

import bmesh
import bpy
from mathutils import Matrix, Quaternion, Vector
import numpy as np

ROOT = Path(__file__).resolve().parent
TOOLS = ROOT / "unsplat"
SCENE = TOOLS / "scenes" / "scan"
BLEND = SCENE / "scan_v1.blend"
Y_TO_Z = Matrix.Rotation(math.pi / 2, 4, "X")


def collection(name, render):
    group = bpy.data.collections.new(name)
    group.hide_render = not render
    bpy.context.scene.collection.children.link(group)
    return group


def reference(layout, transform):
    # Keep every Gaussian in the PLY. Only the Blender underlay is sampled, even on very large captures.
    count = layout["count"]
    rows = np.memmap(ROOT / "capture.ply", dtype="<f4", mode="r", offset=layout["offset"],
                     shape=(count, layout["floats"]))[::math.ceil(count / 500_000)]
    points = rows[:, layout["xyz"]]
    dc = rows[:, layout["dc"]]
    valid = np.isfinite(points).all(axis=1) & np.isfinite(dc).all(axis=1)
    if not valid.any():
        raise ValueError("No finite Gaussian centres and colours")
    points = np.ascontiguousarray(points[valid])
    colors = np.ones((len(points), 4), dtype=np.float32)
    colors[:, :3] = np.clip(0.5 + 0.28209479177387814 * dc[valid], 0, 1)
    mesh = bpy.data.meshes.new("Gaussian centres")
    mesh.vertices.add(len(points))
    mesh.vertices.foreach_set("co", points.ravel())
    mesh.update()
    attr = mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="POINT")
    attr.data.foreach_set("color_srgb", colors.ravel())
    obj = bpy.data.objects.new("Capture reference", mesh)
    collection("0_Reference", False).objects.link(obj)
    obj.matrix_world = transform
    obj.hide_render = True
    obj.display_type = "WIRE"


def xyz(v):
    return Vector((v["x"], v["y"], v["z"]))


def blockout(boxes, from_ply):
    visuals = collection("3_Objects", True)
    physics = collection("6_Physics", False)
    for index, box in enumerate(boxes, 1):
        # The label is untrusted data. Only a short identifier derived from it reaches a prim name.
        token = re.sub("[^a-zA-Z0-9_]", "_", box["label"])[:36]
        name = f"draft_{index:04d}_{token}"
        q = box["rotation"]
        rotation = Quaternion((q["w"], q["x"], q["y"], q["z"])).normalized()
        local = Matrix.LocRotScale(xyz(box["center"]), rotation, xyz(box["size"]))
        transform = (from_ply if box["source"] == "splat-detect" else Y_TO_Z) @ local
        mesh = bpy.data.meshes.new(name)
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1)
        bm.to_mesh(mesh)
        bm.free()
        visual = bpy.data.objects.new(name, mesh)
        visuals.objects.link(visual)
        visual.matrix_world = transform
        visual["scan_source"] = box["source"]
        collider = bpy.data.objects.new("PHY_" + name, mesh.copy())
        physics.objects.link(collider)
        collider.matrix_world = transform
        # A viewport-disabled collection loses its evaluated world transforms on reload.
        collider.display_type = "WIRE"
        collider.hide_render = True
        collider["shape"] = "box"
        collider["fixed"] = True
        collider["material"] = "plastic"  # A preset for initial editing only. No measured material.
        collider["needs_review"] = True


def main():
    if not bpy.app.background or bpy.data.filepath:
        raise RuntimeError("Use a new background Blender process as shown in README.md")
    if not (TOOLS / "tools/export_edit_scene.py").is_file():
        raise RuntimeError("Run node install.mjs in the extracted folder first")
    data = json.loads((ROOT / "capture.json").read_text(encoding="utf-8"))
    if data["version"] != 1:
        raise ValueError("Unsupported capture version")
    frame = data["frame"]
    metric = frame["scale"] == "metric"
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene["scan_scale"] = frame["scale"]
    scene["scan_frame"] = frame["source"]
    scene["draft_only"] = True
    scene.unit_settings.system = "METRIC" if metric else "NONE"
    scene.world = bpy.data.worlds.new("Neutral preview")
    from_ply = Y_TO_Z @ Matrix(np.array(frame["fromPly"]).reshape(4, 4).tolist())
    reference(data["layout"], from_ply)
    draft = metric and data["boxes"]
    if draft:
        blockout(data["boxes"], from_ply)
    # Refuse to overwrite an existing rebuild, including any edits made since a first import.
    SCENE.mkdir(parents=True, exist_ok=False)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND))
    if draft:
        print("Draft boxes only. Review dimensions, colliders, materials and mobility before simulation.")
        exporter = str(TOOLS / "tools/export_edit_scene.py")
        sys.argv = [exporter, "--", str(SCENE / "edit"), str(TOOLS / "materials.json")]
        runpy.run_path(exporter, run_name="__main__")
    else:
        print("Reference only. Check scale and up, then rebuild the objects with Unsplat.")


if __name__ == "__main__":
    main()
