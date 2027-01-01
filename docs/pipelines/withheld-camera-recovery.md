# Recovering a withheld camera

During [local room training](trained-phone-room.md), Scan saves the final ten images for checking the finished model. A large change in angle can make the first camera estimate fail. Scan then looks for distinctive details shared with earlier photos. It leaves the check unplaced if too few details match. [Synthetic registration and isolation tests](../../scripts/video_room/test_splat_retry.py)

For a second capture, keep a fixed edge and nearby texture visible as you move sideways. Revisit those surfaces from a slightly different height during the final ten photos. A repeated viewpoint cannot stand in for a new one. [Repeat and missing-view tests](../../scripts/video_room/test_splat_input.py)

## What the retry verifies

The [feature matcher](../../scripts/video_room/splat_retry.py) considers up to eight training photos per missing camera and 3,600 SIFT descriptors per image. It checks matches in both directions. The same training landmark or image location cannot vote twice. Only landmarks triangulated from the training photos are eligible. The descriptor cache belongs to one segment. [Correspondence and budget tests](../../scripts/video_room/test_splat_retry.py)

The retry sets aside one fifth of the unique correspondences before estimating the camera pose. The fit requires at least 24 inliers spanning 8% of the image, support from at least two training cameras and a median reprojection error of at most 1.75 pixels. At least six independent correspondences must also agree, with the same limit on median error. [Pose validation tests](../../scripts/video_room/test_splat_retry.py)

The [input stage](../../scripts/video_room/splat_input.py) only attempts recovery when optical flow fails. The original novelty check still applies. Each failure stays in its original slot. The ten images remain outside the training set. A recovered camera still needs a passing image comparison. [Split tests](../../scripts/video_room/test_splat_input.py) and [image tests](../../scripts/video_room/test_splat_score.py)
