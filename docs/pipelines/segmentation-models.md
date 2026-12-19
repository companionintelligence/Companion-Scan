# Which segmentation models fit Companion Scan?

For the current model picker, browser preview and benchmarks, see [Choosing a mask model](mask-engines.md).

14 December 2026. This review compares what each method takes as input, the
artifact it produces and how to test its value. The [real-scan comparison](scan-tags.md#real-scan-test) covers Grounded SAM 2
and RF-DETR-Seg Nano. BioCLIP 2 was exercised separately on biological
crops. Remaining recommendations use code, published results and available weights. Scores on different
datasets are unsuitable for ranking them against this office scan.

## Recommendations

1. **For rooms, compare MaskClustering with the [depth-based grouping](scan-tags.md).** In the [office test](../../scripts/eval-grounded-sam2.py)
   a single sweep produced 61 sightings, including 15 keyboard masks. Counting
   keyboards requires connecting the same one across views and separating
   adjacent ones. Only 39 masks had valid depth over half their pixels.
   Carry unplaced masks forward for review. Never assign one depth to a whole
   object when most of the mask lacks geometry.
2. **For plants, start with Point-SAM and SMFCA-Net.** Point-SAM lets someone
   correct the plant outline on a point cloud. SMFCA-Net offers a testable
   model for a cropped individual plant. Make the first experiment a single
   potted tomato or maize plant with visible stems and separate leaves.
3. **For existing splats, compare Carveout with a local mask projection
   prototype.** Time the full export on the same PLY and check identities in
   held-out views. A reviewable per-object PLY is the immediate deliverable.
4. **For fixed-category masks, use RF-DETR-Seg Nano.** Use the
   same frame sizes and overlapping categories as the Grounded SAM 2 test.
   Include cold start, peak memory and missing classes in the comparison.

## Can we use the linked plant model?

The [SCNet and PP3D paper](https://www.mdpi.com/2072-4292/17/15/2673)
combines a cylindrical view of plant architecture with features from successive
slices. The model separates plant parts by class and individual instance.
Its input is a dense reconstruction of a plant. A 2D mask from an office
camera or a raw Gaussian PLY does not meet that input contract. Even a good
mask around a potted plant cannot reveal which overlapping leaf owns a point.

Section 3.1 describes PP3D as public. The paper's Data Availability
Statement instead directs readers to request the data from the authors.
I could not verify a public SCNet checkpoint and matching input pipeline
for this paper. Treat it as a method to reproduce if the authors release
those assets. In particular, confirm point sampling, plant axis, labels,
normalization, checkpoint and evaluation split before attempting a port.

| Candidate | Evidence and use | Experiment or limitation |
| --- | --- | --- |
| [SMFCA-Net](https://github.com/yangxin6/SMFCA) | Single-plant classification and segmentation. The [published weights](https://www.kaggle.com/datasets/yangxin6/smfca-model-weights) include semantic and instance files for Pheno4D, Maize-SYAU and peanut, plus crop-specific files. | Best direct plant trial. Verify labels against the chosen config, isolate compiled point operations on a Linux GPU and test transfer from high-quality plant clouds to phone reconstructions. File availability was checked. Weights were not executed. |
| [Point-SAM](https://github.com/zyc00/Point-SAM) | Point prompts select a part of an RGB point cloud. The repository links a ViT-L checkpoint and PLY demo. The [FieldPheno4D fork](https://github.com/LThannen/Point-SAM) shows plant isolation followed by leaf and stem annotation. | Use clicks to correct masks, collect reference labels and count edits per plant. A prompted region still needs a name. Evaluate the original model separately from the fork's tooling. |
| [Pheno4D](https://doi.org/10.1371/journal.pone.0256340) | Labelled maize and tomato time series for evaluating leaf and stem segmentation. | Use as a reference dataset. Split by plant so successive dates of one plant do not appear in both training and evaluation. Hold real phone captures out for transfer testing. |

**Plant experiment.** Use measured depth or multi-view reconstruction, remove
the support surface, preserve metric scale and estimate the plant axis from
geometry. Use RGB masks to choose the plant and verify its 3D crop in a
second view. Annotate stems, leaves and uncertain boundary points, then
measure per-class IoU, instance panoptic quality, leaf-count error and
correction time. Stratify by leaf overlap. The paper's discussion highlights
failures around similar structures and occlusions. A model that joins leaves
or breaks a stem can produce a visually plausible but wrong count.

## From camera frames to distinct room objects

[SceneAgent](https://sceneagent.dev/uses/gaussian-splat-to-simulation)
separates labelling, object identity, collision geometry and physical
properties. Its [paper](https://arxiv.org/html/2610.34745v1) uses visible
Gaussian overlap and spatial evidence across views, then appearance features
including OpenCLIP and DINOv2 to estimate physical priors. The [warehouse
records](https://sceneagent.dev/places/warehouse/annotations.json) contain
52 box, 17 mesh and two cylinder colliders. That distribution does not
establish segmentation accuracy or justify assigning mass from a silhouette.

| Candidate | Useful output | Decision for Scan |
| --- | --- | --- |
| [Grounded SAM 2](https://github.com/IDEA-Research/Grounded-SAM-2) | Text-conditioned boxes and pixel masks. | [Implemented and exercised](../../tests/unit/server/grounded_sam2.test.ts). The current path samples independent views. Try [SAM 2 video propagation](https://github.com/facebookresearch/sam2) on continuous clips, resetting at cuts and tracking loss. |
| [Mask2Former](panoptic-scan.md) and [OWLv2](splat-toolbox.md) | Dense room categories and oriented boxes respectively. | Retain the [panoptic worker](../../scripts/panoptic_worker.py) for surfaces and [splat detector](../../tests/unit/server/splat_detect.test.ts) for a box baseline. Prompted instances can overlap. |
| [MaskClustering](https://github.com/PKU-EPIC/MaskClustering) | [Training-free grouping](https://arxiv.org/abs/2401.07745) of multi-view masks using support from other views. | Highest priority for RGB-D. Build an adapter from keyframe masks, intrinsics, poses and visible point IDs. Check viewpoint coverage on disjoint frames. Compare to simple overlap of back-projected masks. |
| [Open3DIS](https://open3dis.github.io/) | Combines 2D masks and 3D superpoints with a pretrained 3D instance proposer. | Stronger comparison for clutter and small objects. Needs a prepared point cloud and additional models. Test only after the simpler grouping baseline. |
| [OneFormer3D](https://github.com/filaPro/oneformer3d) | Unified semantic, instance and panoptic results on indoor point clouds, with ScanNet and ScanNet200 models. | Useful independent 3D baseline on CUDA. Budget for sparse-convolution dependencies, superpoints and remapping the trained classes. |
| [RF-DETR-Seg](https://github.com/roboflow/rf-detr) | Single-pass instance masks for known classes in Nano through larger variants. | [Nano is available](scan-tags.md). Check the class list before comparing recall against open-vocabulary prompts. |
| [BioCLIP 2](https://huggingface.co/imageomics/bioclip-2) | Scores a crop against a list of biological labels. | [Optional](scan-tags.md) with all three engines. Review all suggestions. |
| [MegaDetector V6](https://github.com/microsoft/MegaDetector/blob/main/docs/model_zoo.md) | Camera-trap detector. The Apache RT-DETR Compact variant supplies animal boxes to SAM 2. | [Optional animal sightings](scan-tags.md#animal-sightings). Use separate frame evidence for subjects that move. |
| [SpatialLM 1.1](https://github.com/manycore-research/SpatialLM#usage) | Predicts walls, doors, windows and oriented object boxes from aligned Z-up indoor point clouds. | Research only. The [Qwen checkpoint](https://huggingface.co/manycore-research/SpatialLM1.1-Qwen-0.5B) lists CC BY-NC 4.0. Compare openings to RoomPlan and validate object extents against depth before promoting a prediction. |
| [Florence-2 with SAM 2](https://github.com/IDEA-Research/Grounded-SAM-2#grounded-sam-2-florence-2-demos) | Proposes names and regions for auto-labelling when a user has no vocabulary. | Try as an optional suggestion step. Require visual confirmation of generated labels. |
| [SAM 3](https://github.com/facebookresearch/sam3) | Concept-prompted masks across images and video. | Compare repeated instances of the same category. Checkpoint access and deployment requirements make this a separate evaluation. |

## Splats, geometry and simulation

| Candidate | Useful output | Decision for Scan |
| --- | --- | --- |
| [Carveout](https://github.com/smallfly/Carveout) | Interactive segmentation of existing trained splats and per-object exports. | Most direct existing-splat comparison. Its documented setups use Linux, CUDA and 24 or 32 GB NVIDIA cards plus access to SAM 3 weights. Keep separate from the default Mac install. |
| [Multi-view mask lifting](https://github.com/Anubha03/Multi-view-segmentation-and-mask-lifting-for-3D-Gaussian-scenes) | Opacity-weighted votes from rendered views to individual Gaussians. | Prototype on Apple silicon. Use in-room camera paths. Keep an unassigned class and reject votes behind the first visible surface. |
| [Split & Splat](https://github.com/LTTM/Split_and_Splat) | SAM 2 masks, depth propagation and per-instance reconstructions, producing an instance ID per Gaussian. | Useful for a full reconstruction with poses and source frames. Expensive for editing a previously trained file. |
| [Gaussian Grouping](https://github.com/lkeab/gaussian-grouping) and [SAGA](https://arxiv.org/abs/2312.00860) | Learned object identity features or scale-aware affinities for selecting parts. | Consider if view voting merges neighbors. Both add scene-specific training. Measure improvement per extra GPU minute. |
| [LangSplat](https://arxiv.org/abs/2312.16084) | Text retrieval with 3D language features. | Useful for search. Finding chairs still leaves the task of assigning each chair an identity. |
| [Object GLB](object-mesh.md) | One masked object from depth or an optional SAM 3D Objects, TRELLIS.2, Direct3D-V3 or Hunyuan3D 2.1 Shape worker. | Review the partial measured surface first. Check any completion against other views before placing it. [Real scan](../../tests/unit/server/scan_tags.test.ts) and [adapter tests](../../tests/unit/python/test_object_mesh.py). |
| [PartSAM](https://arxiv.org/abs/2509.21965) and [PhysAg3D](physag3d.md) | Part selection and articulated assets. | Use after a reviewed identity exists. [Scan's PhysAg3D job](../../tests/unit/server/physag3d.test.ts) requires separate opt-in and sends a keyframe off the server. |
| [Unsplat](unsplat.md) | Editable Blender scene and physics authoring. | Hand off measured boxes or reviewed geometry. Keep the current fixed, placeholder material until review. Neither material properties nor mobility are measured by segmentation. |

**Room acceptance test.** Use two similar chairs beside a shelf with a visible
gap. Verify SHA-256 against every source image and pair a mask only with its
own pose and depth. Retain uncertainty and visibility per view, key each
Gaussian by source PLY digest and row, and invalidate assignments on retrain.
Hold out camera views. Compare merged and split instances, mask IoU on labelled
views, background leakage, blocked walkable gaps, peak memory and runtime.
Review the available code, model and dataset terms separately before packaging
third-party weights or training on any dataset.
