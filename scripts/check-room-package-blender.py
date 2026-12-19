"""Round-trip generated Scan package GLBs in a fresh background Blender process."""
import json
from pathlib import Path
import struct
import sys
import tempfile
from zipfile import ZipFile

import bpy

def require(ok, message):
    if not ok:
        raise ValueError(message)


def shape(data):
    magic, version, size, length, tag = struct.unpack_from("<4sIII4s", data)
    require((magic, version, size, tag) == (b"glTF", 2, len(data), b"JSON"), "Invalid GLB")
    root = json.loads(data[20:20 + length])
    images = root.get("images", [])
    require(len(root["buffers"]) == 1 and "uri" not in root["buffers"][0], "External buffer")
    require(all("bufferView" in image and "uri" not in image for image in images), "External texture")
    require(len(root["meshes"]) == 1 and len(root["meshes"][0]["primitives"]) == 1, "Unexpected mesh count")
    primitive = root["meshes"][0]["primitives"][0]
    position = root["accessors"][primitive["attributes"]["POSITION"]]
    return position["min"] + position["max"], len(images)


def reopen(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    require(bpy.ops.import_scene.gltf(filepath=str(path)) == {"FINISHED"}, "Import failed")
    require(any(o.type == "MESH" for o in bpy.context.scene.objects), "No mesh after import")


def check(source):
    with ZipFile(source) as archive, tempfile.TemporaryDirectory() as folder:
        for name in ["room.glb", "cutaway.glb", "collision.glb"]:
            info = archive.getinfo(name)
            require(info.file_size <= 160 * 1024**2, "Oversized entry")
            data = archive.read(info)
            bounds, textures = shape(data)
            path = Path(folder).resolve() / name
            path.write_bytes(data)
            reopen(path)
            out = path.with_name("exported.glb")
            require(bpy.ops.export_scene.gltf(filepath=str(out), export_format="GLB",
                                               export_yup=True) == {"FINISHED"}, "Export failed")
            after, count = shape(out.read_bytes())
            require(textures == count and len(bounds) == len(after) == 6 and
                    all(abs(x - y) < .0001 for x, y in zip(bounds, after)), "Changed bounds or textures")
            reopen(out)
            print("ROUND_TRIP", source.name, name, flush=True)


if __name__ == "__main__":
    if not bpy.app.background or "--" not in sys.argv or not sys.argv[sys.argv.index("--") + 1:]:
        raise RuntimeError("Use background Blender with -- followed by the generated room ZIP paths.")
    for filename in sys.argv[sys.argv.index("--") + 1:]:
        check(Path(filename))
