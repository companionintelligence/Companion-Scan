# Inspect a local Gaussian splat with an agent

Use the [standalone command](../../scripts/inspect-splat.ts) to find research leads, check the extent of a reconstruction, or look for Gaussian centres near an editor ray. It runs locally with the repository’s Node version and installed dependencies. The [CLI and MCP tests](../../tests/unit/server/splat_inspection.test.ts) cover the two ways to use it.

## Find a method to evaluate

From the repository root, try a search without opening any scene.

```sh
node scripts/inspect-splat.ts splat_research '{"query":"LichtFeld","tags":["colmap"]}'
node scripts/inspect-splat.ts splat_research '{"tags":["segmentation","agent"]}'
```

The [bundled catalog](../../server/splat/review_catalog.ts) links to primary sources and suggests a test for each entry. Examples include [Gaussian Skills](https://github.com/jaccen/Awesome-Gaussian-Skills) for discovery and [FeedForward for LichtFeld](https://github.com/Draftmode25/FeedForward-for-LichtFeld-Studio) for interchange. Each space-separated word and each requested tag must match. A query is literal, case-insensitive and limited to 120 characters. Omit filters to list the available topics. The default page shows up to eight matches. Set `limit` to 20 for the full current collection. The count describes all matches before limiting.

Search never follows links or installs code. Review method and model terms separately before using a project. See the [spatial tools review](SPATIAL_TOOL_REVIEW.md) for evaluation criteria.

## Inspect one reconstruction

Choose an authorized local export. Begin with its bounds, then choose query coordinates in that file’s XYZ frame. The numbers below illustrate the input format.

```sh
PLY="/absolute/path/to/export.ply"
node scripts/inspect-splat.ts --ply "$PLY" splat_summary
node scripts/inspect-splat.ts --ply "$PLY" splat_crop '{"min":[-1,-1,-1],"max":[1,1,1]}'
node scripts/inspect-splat.ts --ply "$PLY" splat_ray '{"origin":[0,0,0],"direction":[0.1,-0.2,1],"radius":0.14,"maxDistance":9,"limit":7}'
```

| Tool | How to interpret the result |
| --- | --- |
| `splat_summary` | Reads the total number of centres, axis-aligned bounds and spherical harmonics degree stored in the file. Padding in the export can differ from the degree used for training. |
| `splat_crop` | Counts centres within inclusive bounds and returns their actual range. Empty results have null bounds. No data is cropped from disk. |
| `splat_ray` | Normalizes the direction and counts centres within a forward cylinder. Axial distance runs from zero through `maxDistance`. Perpendicular distance runs from zero through `radius`. Both upper limits must be positive. |

Ray matches sort by axial distance, then perpendicular distance, then zero-based vertex index. The server returns at most five by default and 16 on request. `count` includes matches beyond that limit. For a screen selection, convert the camera and ray into the file frame first.

**Use these results to guide inspection.** The [centre queries](../../server/splat/inspect_centres.ts) ignore projected size, opacity and occlusion. A centre near the ray may be hidden. An empty selection cannot establish empty space. Check a source image and measured depth before assigning a visible object. File units have no verified metric scale.

## Connect a local MCP client

Omit the tool name for stdio mode. Replace both paths with absolute paths on the machine running the agent. Omit the final two arguments for catalog-only access.

```json
{
  "mcpServers": {
    "scan-inspection": {
      "command": "node",
      "args": [
        "/absolute/path/to/Companion-Scan/scripts/inspect-splat.ts",
        "--ply",
        "/absolute/path/to/export.ply"
      ]
    }
  }
}
```

The file is selected by the operator at startup and read once. Restart the process to change it. No tool accepts a file path or remote source. The [stdio tests](../../tests/unit/server/splat_inspection.test.ts) also check the read-only annotations, rejected overrides, unchanged file and fixed snapshot. This command adds no tools to the production HTTP endpoint. Only connect clients authorized to see scene coordinates. A client may share results with its own model provider.

## If the file is rejected

Use a regular local file ending in `.ply` with no final symlink. The [reader](../../server/splat/inspect_centres.ts) accepts uncompressed ASCII or little-endian PLY 1.0 with a single vertex element, up to 128 MiB and 1,500,000 vertices. Header text must be ASCII within 64 KiB. Each ASCII data row can contain at most 4,096 bytes before the newline.

Use complete finite float32 XYZ, DC color, opacity, scale and rotation fields. Optional columns are a complete normal triple and contiguous spherical harmonics coefficients for degrees zero through three. Coordinates and query components are bounded in magnitude by one billion. Direction norm must be at least 1e-12. A sparse XYZ point cloud, mesh, compressed splat, partial record or extra payload fails validation. Export a compatible copy and keep the original.

Run `node --test tests/unit/server/splat_inspection.test.ts` to check command behavior, file validation and query math.
