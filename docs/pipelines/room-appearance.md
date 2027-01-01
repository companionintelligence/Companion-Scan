# Inspect surface detail

Open a video room in **Room proposal**, or two aligned visits in **Compare aligned visits**. Under **Room appearance**, choose **Hybrid · mesh + splats**. Switch back to **Original texture** when judging observations. **Hybrid · studio light** previews directional shading from the current view. Lighting changes are display effects. [Editing and export tests](../../tests/mock-room-proposal.spec.ts)

The viewer reconstructs oriented Gaussian surface disks from the triangles and the embedded photo atlas. The mesh provides occlusion and selection. Each disk follows the same triangle and UV frame. A narrow feather can soften seams. An apparent edge in this fringe cannot establish a measurement. No new frame or hidden wall is recovered by the viewer. This display is distinct from training a radiance field on the source photos. [Surface tests](../../tests/unit/node/room_surface_splats.test.ts)

The mesh is available while the browser adds detail in batches. Only selected visits retain detail buffers, with a shared cap across a split view. Switching to XR uses a lower cap. The original validated GLBs and textures still have to fit in memory. Switching visits or changing appearance removes the old detail. Closing the review drops it. [Headset and account tests](../../tests/mock-room-compare.spec.ts)
