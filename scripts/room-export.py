"""Headless export from the server's fixed, generated room OBJ only."""

from pathlib import Path
import sys
import bpy


def require_finished(result):
    if "FINISHED" not in result:
        raise RuntimeError("Room conversion did not complete")


def main():
    output_format, = sys.argv[sys.argv.index("--") + 1:]
    if output_format not in ("fbx", "usdz"):
        raise ValueError("Unsupported room format")
    root = Path.cwd()
    require_finished(bpy.ops.wm.read_factory_settings(use_empty=True))
    require_finished(bpy.ops.wm.obj_import(
        filepath=str(root / "room.obj"), forward_axis="NEGATIVE_Z", up_axis="Y",
        use_split_objects=False, use_split_groups=False,
    ))
    objects = list(bpy.context.scene.objects)
    if len(objects) != 1 or objects[0].type != "MESH" or not objects[0].data.polygons:
        raise ValueError("Missing room mesh")
    if (root / "room.jpg").exists():
        if not any(image.has_data or image.size[0] > 0 for image in bpy.data.images
                   if image.type == "IMAGE" and image.source == "FILE"):
            raise ValueError("Missing room atlas")
    if output_format == "fbx":
        require_finished(bpy.ops.export_scene.fbx(
            filepath=str(root / "room.fbx"), object_types={"MESH"}, bake_anim=False,
            path_mode="COPY", embed_textures=True, axis_forward="-Z", axis_up="Y",
        ))
    else:
        # Recent Blender versions replaced the export_textures boolean with
        # a mode enum. Package the atlas in the archive in either case.
        properties = bpy.ops.wm.usd_export.get_rna_type().properties
        texture_args = ({"export_textures_mode": "NEW"} if "export_textures_mode" in properties
                        else {"export_textures": True})
        require_finished(bpy.ops.wm.usd_export(
            filepath=str(root / "room.usdz"), export_materials=True, export_uvmaps=True,
            export_animation=False, generate_preview_surface=True,
            relative_paths=True, **texture_args,
        ))


if __name__ == "__main__":
    main()
