# Choosing a detector for a walk or a task

[Roadmap](../roadmap.md) · [Garden and forest workflow](../pipelines/nature-mapping.md) · [Cooking and PC workflows](../pipelines/spatial-model-review.md)

Start with one **wide pass** to locate stable objects. Then use **close-ups** for the items that matter. A wide pass can find a counter while missing every ingredient on it. A close-up of a leaf or RAM label needs an explicit link to its plant or slot. Ask for that link whenever tracking or depth is weak.

## Which models to try

| Role | Recommendation | Decision rule |
| --- | --- | --- |
| Common objects | Keep [RF-DETR Seg Small](https://github.com/roboflow/rf-detr) as the fixed-vocabulary baseline. | Compare on the same frames and on the intended device. Keep [mask review](../../tests/unit/server/grounded_sam2.test.ts) available. |
| New specialist training | Start with [YOLO26](https://docs.ultralytics.com/models/yolo26/) **n-seg** for latency and **s-seg** as the quality challenger. | Train on labelled instances from the intended setting. Hold out entire locations, work sessions and hardware families. First verify the exported mask and class order on known examples. |
| Existing models | Accept [YOLO11](https://docs.ultralytics.com/models/yolo11/) n/s segmentation for existing pipelines and [YOLOv8](https://docs.ultralytics.com/models/yolov8/) n/s for compatibility. | Prioritize the three ONNX segmentation contracts. Only the nano exports below have run in this experiment. Speed alone does not justify rewriting a working model. |
| Unfamiliar objects | Use [Grounded SAM 2](../pipelines/grounded-sam2.md) with short editable lists. Pilot [YOLOE](https://docs.ultralytics.com/models/yoloe/) text or visual prompts separately. | Show the source mask before accepting a finding. Count hallucinated labels on wrong-context photos. Evaluate oriented boxes for boards with separate slot and orientation tests. |
| Plants, animals and fungi | After masking, inspect the crop and offer optional [BioCLIP 2](https://github.com/Imageomics/bioclip-2) alternatives. | Allow abstention. A regional prior must be optional and reversible. No species, edibility, food safety or assembly verdict from a mask. |

The [model index](https://docs.ultralytics.com/models/) is a starting point for experiments. An [ONNX export](https://docs.ultralytics.com/integrations/onnx/) can still have a different decoder, task or class list. Require a reviewed graph, ordered class names and test vectors for each deployment. Separate software, weight, data and redistribution rights. Review [Ultralytics licensing](https://www.ultralytics.com/license) before using these models at work or distributing them. No new weights ship with this comparison.

## Poly Haven replay

The [fixture record](poly-haven-field.json) lists six [Poly Haven](https://polyhaven.com/hdris) 4K EXRs, their hashes and credits, per-view JPEG hashes, exact prompt lists, model revisions and point coordinates. Suburban Garden and Forest Slope test outdoor coverage. Kiara Interior and Glasshouse Interior test kitchen context. Poly Haven Studio and Workshop test work areas. None show a full recipe or PC assembly.

The reference pass uses eight level projections per panorama, 45° apart, 960 × 720 pixels and a 90° horizontal field of view. For each scene, five manually chosen points in one heading project into a second heading. At a detector threshold of 0.30, match a compatible, unflagged mask containing the reference pixel, one to one. Allow TV for monitor and handbag for bag. Count all proposals including those held for review. “Either” includes “Both”.

| Local run | Proposals in 48 views | Either / 30 | Both / 30 | Projected hits / 60 | Median ms per view |
| --- | ---: | ---: | ---: | ---: | ---: |
| RF-DETR Seg Small | 162 | 8 | 7 | 15 | 62 |
| Grounded SAM 2, detail lists on wide images | 151 | 7 | 5 | 12 | 708 |
| Grounded SAM 2, wide lists on the same images | 375 | 21 | 15 | 36 | 731 |
| [YOLO26n Seg](https://huggingface.co/unileon-robotics/YOLO26-ONNX/tree/e046fc5125ee6b579f1801f0b6df68a60b949c42) | 80 | 6 | 5 | 11 | 44 |
| [YOLO11n Seg](https://huggingface.co/unileon-robotics/YOLO11-ONNX/tree/0e2a3f195ae62a25bc038ee9665b8e4ac5b98793) | 84 | 7 | 4 | 11 | 46 |
| [YOLOv8n Seg](https://huggingface.co/mobilint/YOLOv8n-seg/tree/c0a57c1c4851048fe39a0b0d6523e58c3b435953) | 87 | 6 | 5 | 11 | 63 |

These are exploratory results before adding cross-label conflict checks. The targets informed the wide lists. The sample measures point coverage and repeatability, with no exhaustive truth for precision or mask boundaries. The first three runs used Apple MPS on an M2 Max. The three YOLO runs used ONNX Runtime CPU FP32 at 640 × 480 for 26 and 11 and 640 × 640 for v8. Frame times exclude model loading and include the first inference. Hardware, image sizes and time boundaries differ. Do not use these medians to rank devices.

- **Vocabulary dominates here.** All three generic YOLO exports returned zero masks on Forest Slope. The wider prompts recovered some trunks. Use a dedicated test set for bark, fungi, foliage and small parts.
- **A prompt can invent a match.** Deliberately mismatched lists produced 40 proposals across 22 of 32 views, including a CPU cooler in a garden. These counts measure exposure to mistakes. They are not a verified false-positive rate.
- **Keep an unknown state.** On 24 views, the BioCLIP pilot offered 36 unconfirmed shortlists from 92 proposals. It abstained on 21 ambiguous crops, skipped one tiny crop and had no vocabulary for 34. No species truth was supplied.
- **Perspective has limits.** Each panorama has one camera center. These projections provide no translation, GPS, measured depth or seasonal evidence. Repeat with independently captured, calibrated walks and annotated close-ups before enabling automatic inventory changes.

## Next comparison

Record a wide and a close pass with the same subject ID. Repeat after an occlusion or a step change. Run the [mask benchmark](../../scripts/bench-mask-engines.mjs) on the identical JPEGs. Record cold start, median and p95, peak memory, missed and duplicate instances, pixel overlap, false joins and abstentions per stage. Compare a specialist with the best existing path under the same latency budget. Keep the previous model selectable until independent reviewers can reproduce a gain on unseen sites without increasing false joins.
