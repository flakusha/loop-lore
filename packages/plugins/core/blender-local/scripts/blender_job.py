# SPDX-License-Identifier: LGPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 Loop Lore Contributors
"""One Blender stage for the local backend.

Invoked by src/blender/bridge.ts with a trailing JSON argument after `--`:
``{"stage": "<bridge stage>", "params": {...}}``. It imports the staged input,
runs the stage, and writes either an intermediate ``.blend`` or the exported
GLB. Baked texture maps are saved as PNG beside the output and are not
persisted yet.

UNVERIFIED against a real Blender: this recipe is exercised only through fake
binaries in tests (never linked bpy; output-artifact ownership only).
"""

import json
import os
import sys

import bpy


def _payload():
    argv = sys.argv
    if "--" not in argv:
        raise SystemExit("missing trailing JSON payload")
    return json.loads(argv[argv.index("--") + 1])


def _import_input(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".blend":
        bpy.ops.wm.open_mainfile(filepath=path)
    elif ext == ".glb":
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    elif ext == ".ply":
        bpy.ops.wm.ply_import(filepath=path)
    else:
        raise SystemExit("unsupported input format: " + ext)

    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            bpy.context.view_layer.objects.active = obj
            return obj
    raise SystemExit("input contains no mesh")


def _bake(obj, params, output_dir):
    resolution = int(params.get("resolution", 1024))
    bpy.context.scene.render.engine = "CYCLES"
    bpy.context.scene.cycles.device = "CPU"
    bake_types = {
        "normal": "NORMAL",
        "roughness": "ROUGHNESS",
        "ao": "AO",
        "diffuse": "DIFFUSE",
        "emission": "EMIT",
    }

    for map_name in params.get("maps", []):
        image = bpy.data.images.new(map_name, resolution, resolution)
        for material in obj.data.materials:
            if material is None or not material.use_nodes:
                continue
            node = material.node_tree.nodes.new("ShaderNodeTexImage")
            node.image = image
            material.node_tree.nodes.active = node

        bpy.ops.object.bake(type=bake_types.get(map_name, "COMBINED"))
        image.filepath_raw = os.path.join(output_dir, map_name + ".png")
        image.file_format = "PNG"
        image.save()


def main():
    payload = _payload()
    stage = payload["stage"]
    params = payload.get("params", {})
    obj = _import_input(params["inputPath"])
    output_path = params["outputPath"]
    output_dir = os.path.dirname(output_path)

    if stage == "voxel-remesh":
        obj.data.remesh_voxel_size = float(params.get("voxel_size", 0.1))
        bpy.ops.object.voxel_remesh()
    elif stage == "quadriflow":
        bpy.ops.object.quadriflow_remesh(target_faces=int(params.get("target_faces", 1000)))
    elif stage == "smart-uv":
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project()
        bpy.ops.object.mode_set(mode="OBJECT")
    elif stage == "bake":
        _bake(obj, params, output_dir)
    elif stage == "export-glb":
        bpy.ops.export_scene.gltf(filepath=output_path, export_format="GLB")
        print("BLENDER_RESULT=" + json.dumps({"stage": stage, "path": output_path}))
        return
    else:
        raise SystemExit("unsupported stage: " + stage)

    bpy.ops.wm.save_as_mainfile(filepath=output_path)
    print("BLENDER_RESULT=" + json.dumps({"stage": stage, "path": output_path}))


main()
