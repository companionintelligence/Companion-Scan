# Check a reconstruction before delivery

## Capture and revisit

[Photo guide tests](../../tests/unit/node/room_photo_views.test.ts) exercise acknowledged frames. With measured planes in the current tracking segment, the web and mobile camera can prompt for a floor, ceiling, wall or support outside those frames. A prompt describes framing. It does not establish visibility behind an obstruction.

Open a newly reconstructed GLB in Explore and use **Show gap** to select a surface. The gold point marks a triangle with little direct photo colour. The blue dot marks an earlier camera position. The dashed line retraces camera samples where sufficiently close together. It is a reference for a return pass and does not check walkability. A discontinuity suppresses the line. The percentages apply to matched triangles only. Unseen parts of a missing mesh cannot earn coverage. See [surface tests](../../tests/unit/node/simulator_surface.test.ts) and [the room replay](META_SIMULATOR_REPLAY.md).

## Compare a proposed fit

[Candidate tests](../../tests/unit/server/splat_candidate.test.ts) cover the job's staging directory, cancellation, a missing output, a geometry failure and same-input score regression. Before publication the previous model remains available. A successful accepted run replaces it. There is no revision archive. On scored Brush jobs the server compares like-for-like evaluation fingerprints. It keeps the original on a PSNR loss over 0.25 dB, an SSIM loss over 0.005, or a worst patch error increase over one percentage point. These are operational thresholds, not physical accuracy bounds.

For an offline geometry cross-check use the identical recorded OpenXR sweep and both binary Brush PLYs. The [stereo check](../../scripts/compare-stereo-splats.py) uses NumPy and OpenCV. An example command follows.

```sh
python3 scripts/compare-stereo-splats.py "$STEREO_CAPTURE" "$CONTROL/room.splat.ply" "$CANDIDATE/room.splat.ply"
```

Use the 16-view fixed-pose replay only. Indices 0 and 8 are held out of Brush. The right images must also be withheld from feature matching and seeding. The output compares the median absolute relative errors of the nearest visible splat centres at common textured pixels with left-right-consistent disparity. Fewer than 500 pixels yields no score. This proxy does not integrate alpha, validate scale against a tape measure or represent the entire room. It is separate from the online decision. The `--medium` preset on the [training replay](../../scripts/test-virtual-room.mjs) requests 2,400 iterations between the two previous budgets.

## Authorize one reconstruction

[Route tests](../../tests/unit/server/reconstruction_grants.test.ts) exercise the following contract. Set `SCAN_RECONSTRUCTION_GRANTS=1` on a trusted server to mount these routes. The default is off. The existing facts MCP key cannot create a quote. Send credentials only as Bearer headers over a protected connection. Treat the capability like a password. Do not publish it or put it in a URL.

1. A Place editor or owner requests `POST /worlds/{slug}/compute/quote` with the Place member credential and a JSON object containing only `scanId` and `operation` (either `room-reconstruct` or `splat-train`). Review the input frame count, execution scope and automatic finish flag. The quote is a workload description. A null cost means no price is known. The operation follows the server's existing worker configuration.
2. Give the short-lived capability alone to the job client. Use its Bearer header on all remaining calls under the same prefix. `POST submit` starts work or returns the existing job. Repeated requests with the same capability cannot create another job. The client cannot select a path, upload images, change the trainer, or read the images through these routes.
3. Read `GET status` or use an authenticated fetch to `GET events`. A finite server-sent event reports progress or completion. Reconnect at the indicated interval until completion. A terminal Last-Event-ID gets HTTP 204.
4. Use `POST cancel` while work is pending. A quote that only joined someone else's job cannot cancel it. Review any published outputs in the editor. Cancellation closes when publication begins. The input check binds the Place, saved session, scan metadata and keyframe log. The worker checks the current filing and session again at dispatch and before publication. Quest photo sessions also require a matching registration. It cannot detect silent replacement of image bytes under unchanged records.
5. An unused quote expires in 30 minutes. Submission gives that capability 24 hours of job tracking and cancellation. Restart invalidates both. Revoking the issuing member also blocks the grant. The Place retains job history. Check that history before requesting another fit.
