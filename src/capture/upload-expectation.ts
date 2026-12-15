/**
 * What an uploaded video or photo set doesn't give a room: the names and places of the things in it.
 *
 * The split is measured, not cautious. A video ingest reconstructs geometry
 * well — 48 of 48 frames registered, a 12,430-point cloud, a 38.5 MB splat,
 * and 38 objects recognised in the flat frames. It places none of them: the
 * keyframes a video produces carry only {index, file, timestamp}, and 0 of 48
 * carried where the camera was standing, against 17 of 17 on a capture made by
 * walking with a phone. Without that, "a chair is in this picture" can never
 * become "a chair is over there", so all 29 candidate objects were refused
 * before any geometry was consulted. Working the camera positions back out of
 * the video itself does not rescue it: forced onto those, the same run placed
 * 0 of 29 — the aim was right (the search cones did hit the reconstruction,
 * median 109 points) and the distances were not, because positions recovered
 * that way are self-consistent without being in metres, and every distance
 * this step depends on is a real one.
 *
 * The Video and Photos pages say it before anything is sent (src/ui/fp/upload-copy.ts, "Before you send it") and the
 * room's page says it after, where an empty list of things would otherwise read as a failure (src/ui/fp/room-copy.ts).
 */

/** Under "No things." on the page of a room made from a video, photos or a tripod. */
export const UPLOAD_RESULT_NOTE = 'Things are named only on a live walk.'
