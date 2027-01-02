# Recovering a withheld camera

During [local room training](trained-phone-room.md), Scan reserves the final ten images to check the finished model. For each return image, it first matches distinctive details against landmarks seen in multiple training photos. If that cannot place the camera, Scan tries tracking points from nearby training photos with optical flow. If both methods fail, the check stays unplaced. [Synthetic registration and isolation tests](../../scripts/video_room/test_splat_retry.py)

For a second capture, keep a fixed edge and nearby texture visible as you move sideways. Revisit those surfaces from a slightly different height during the final ten photos. A repeated viewpoint cannot stand in for a new one. [Repeat and missing-view tests](../../scripts/video_room/test_splat_input.py)

## How Scan chooses the camera position

The [feature matcher](../../scripts/video_room/splat_retry.py) considers up to eight training photos per return image and 3,600 SIFT descriptors per image. It checks matches in both directions. The same training landmark or image location cannot vote twice. Only landmarks triangulated from the training photos are eligible. The descriptor cache belongs to one segment. [Correspondence and budget tests](../../scripts/video_room/test_splat_retry.py)

The matcher sets aside one fifth of the unique correspondences before estimating the camera pose. The fit requires at least 24 inliers spanning 8% of the image, support from at least two training cameras and a median reprojection error of at most 1.75 pixels. At least six independent correspondences must also agree, with the same limit on median error. [Pose validation tests](../../scripts/video_room/test_splat_retry.py)

Optical flow from one photo can suggest a plausible but misplaced camera. The [input stage](../../scripts/video_room/splat_input.py) keeps the independently confirmed pose whenever available. It chooses the pose before checking for a repeat or rendering a comparison. A repeat or a failed comparison cannot trigger a second attempt with a different pose. Each failure stays in its original slot, and the ten photos remain outside the training set. [Position selection tests](../../scripts/video_room/test_splat_retry.py), [split tests](../../scripts/video_room/test_splat_input.py) and [image tests](../../scripts/video_room/test_splat_score.py)
