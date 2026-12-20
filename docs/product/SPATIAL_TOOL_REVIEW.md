# Choosing spatial tools for Scan

Prioritize file exchange with LichtFeld Studio. Use Gaussian Skills to shortlist
experiments. Reserve ROS for a separate simulator adapter. This review covers
upstream source and a synthetic COLMAP exchange. None of these packages or
remote tool servers is enabled by this work.

## 1. Bring calibrated captures into the editor

[FeedForward for LichtFeld Studio](https://github.com/Draftmode25/FeedForward-for-LichtFeld-Studio)
turns photos or video into input for a separate splat trainer. Its
[exporter](https://github.com/Draftmode25/FeedForward-for-LichtFeld-Studio/blob/7f3fdacca38f4dae7733eb6efd0988e1930ad1c1/colmap.py)
writes PINHOLE cameras, world-to-camera poses and colored seeds in COLMAP text
format. Seeds can have no feature tracks. Optional depth is camera Z in the
reconstruction's units. A reliable object distance needs an independent scale
check.

**What we checked.** Two synthetic 640 × 480 photos used different vertical
focal lengths, 481 and 506 px. After conversion with COLMAP, both Scan readers
previously returned 481 px for the second frame. With the per-frame camera
assignment, the server and review code return 481 and 506 px respectively for
the two photos. A rotated camera recovered its expected centre (1, 2, 3) and
the three color seeds had zero observations. This checks conventions only.
The [binary parser](../../tests/unit/server/colmap_poses.test.ts),
[pose source](../../tests/unit/server/solved_pose_sources.test.ts),
[room import](../../tests/unit/node/room_solved.test.ts) and
[viewer](../../tests/unit/node/walk_review.test.ts) tests cover these components.

**Local exchange and depth evaluation**

Follow [the interchange guide](RECONSTRUCTION_INTERCHANGE.md) to exchange
poses and RGB seeds, convert binary datasets and score predicted depth.
The [scorer](../../tests/support/score-feedforward-depth.py) compares raw
camera Z, two-view support and independent stereo scaling on known poses.
This is a depth-only pilot. The upstream plugin and pose solvers remain separate.

**Checks before importing a new model**

1. Exchange a local copy of one synthetic room with explicit image names,
   pixel dimensions, crop history, model revision and original camera IDs.
   Start with `colmap model_converter --input_path sparse/0 --output_path bin --output_type BIN`
   in a fresh working directory with an empty `bin` folder. Reject missing,
   duplicate and escaping paths before conversion. Keep original assets intact.
2. Match each image to its own camera. Test differing zooms at the same size,
   turns, downsampling, an unused lens and a broken reference. Compare projected
   pixels and the camera path before training. Never substitute another lens
   for an ambiguous assignment.
3. Keep model-derived seeds separate from triangulated evidence. Validate scale
   against known distances and check camera Z against the same held-out views
   used for stereo. Record coverage, error tails, worker cost and training time.
   Withhold measurement claims on unknown scale or unresolved registration.
4. Compare against the [existing LingBot path](../../tests/unit/server/lingbot_map.test.ts)
   before adding another runtime. Review the [upstream licensing notes](https://github.com/Draftmode25/FeedForward-for-LichtFeld-Studio/tree/7f3fdacca38f4dae7733eb6efd0988e1930ad1c1#license)
   per backend. The plugin identifies its original code as GPL-3.0-or-later.
   Its authors flag noncommercial restrictions for LingBot-Map 2.0,
   VGGT-Omega and LoopMap. Check every weight, dependency and output policy
   separately before any distribution.

## 2. Help a reviewer inspect splats

Use the [Gaussian Skills explorer](https://jaccen.github.io/Awesome-Gaussian-Skills/)
and [repository](https://github.com/jaccen/Awesome-Gaussian-Skills) to find
candidate methods. A catalog entry alone does not establish quality or speed.
The [MCP handlers](https://github.com/jaccen/Awesome-Gaussian-Skills/blob/bd75feba3121bc715c3655cc579558299ed5648d/mcp-server/src/tools.ts)
can select a camera, query bounds and inspect a ray. Rendering requires a
connected renderer. The segmentation query counts stored labels, so it cannot
recover a missed bush or shelving unit. Experimental physics and dynamic-scene
handlers have pending backends.

[Search the curated catalog and inspect a local PLY](SPLAT_INSPECTION.md)
with the read-only command or stdio MCP server. The operator selects a file
before startup. The [MCP tests](../../tests/unit/server/splat_inspection.test.ts)
cover searches, aggregate bounds, crops and ray queries. The tools expose no
camera controls, visibility claims or model-selected paths.

**Next step for editor evidence.** For a selected
observation, return the authorized source view, label, mask version and a
projected highlight. Verify the ray against measured depth and show an explicit
unknown when no view agrees. Test offline rendering, empty labels, disjoint
views and revoked access. Reject arbitrary paths, exports and scene mutations.
Keep approximation and generated imagery separate from observed evidence.
Use the [read-only tool contract](../../tests/unit/server/agent_mcp_server.test.ts)
and [spatial permission tests](../../tests/unit/server/agent_mcp_spatial.test.ts).

## 3. Replay a moving camera in a robot simulator

[ROS MCP](https://github.com/robotmcp/ros-mcp-server) bridges ROS 1 and 2
through rosbridge. The [entry point](https://github.com/robotmcp/ros-mcp-server/blob/476591ac058f58cae810cc775e50b51f8d3d757c/ros_mcp/main.py)
registers a broad toolset that includes publish, service, action and parameter
operations. Keep those capabilities out of the Scan assistant.

Trial an isolated recording reader with a fixed session and topic allowlist.
Replay camera info, depth, transforms and odometry on a simulator clock.
Include RGB only for a consented fixture. Record timestamps, frame names,
units, transform direction and tracking epochs. Drop stale or mismatched
samples. A clock jump must split the trajectory. Score a loop against known
poses, inject a missing transform and prove that a request to move the robot
or publish a topic has no route. Only expose the resulting authorized scene
through the [existing spatial read tests](../../tests/unit/server/agent_mcp_spatial.test.ts).
No live robot is required for this gate.
