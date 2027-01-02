"""Fixed Blender 5 exchange. The subprocess only sees the temporary carrier."""
import sys
from pathlib import Path

import bpy


def exchange() -> None:
    if not bpy.app.background or bpy.app.version[0] != 5 or sys.argv[-1] not in ("editable", "verify"):
        raise RuntimeError("Scan requires a standalone Blender 5 background job")

    # Watch the private stdin pipe opened by Scan. Import only from the checked-in
    # script directory. Blender's embedded Python does not add it automatically.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from _exit_with_parent import exit_with_parent
    sys.path.pop(0)
    exit_with_parent("scan-blender")

    work = Path.cwd()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if bpy.ops.import_scene.gltf(filepath=str(work / "working.glb"), merge_vertices=False) != {"FINISHED"}:
        raise RuntimeError("Import failed")
    if sys.argv[-1] == "editable":
        if bpy.ops.wm.save_as_mainfile(filepath=str(work / "scene.blend"), compress=True) != {"FINISHED"}:
            raise RuntimeError("Save failed")
    status = bpy.ops.export_scene.gltf(
        filepath=str(work / "return.glb"),
        export_format="GLB",
        export_extras=True,
        export_attributes=True,
        use_mesh_vertices=True,
        use_mesh_edges=True,
        export_normals=False,
        export_texcoords=False,
        export_materials="NONE",
        export_animations=False,
        export_yup=True,
    )
    if status != {"FINISHED"}:
        raise RuntimeError("Export failed")


if __name__ == "__main__":
    exchange()
