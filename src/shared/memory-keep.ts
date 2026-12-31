/**
 * What goes to Companion Memory when a Place is sent there (server/memory_push.ts, `pushScanToMemory`), in the words a person
 * reads before they say yes: the phone's question, Share and agents.html (src/ui/fp/memory-keep.ts).
 * tests/unit/node/memory_question.test.ts holds the words to what a push sends.
 */

/**
 * Which words a yes was given to. A client sends it with the yes, and the server sends nothing for a yes to other words
 * (server/memory_keep.ts, `keepHolds`). Raise it when a push sends something {@link MEMORY_GOES} doesn't name: each Place is
 * then asked again. A yes from before there was a number was not told of the photo-real 3D, what things are worth, or the
 * small photos in old scans.
 */
export const MEMORY_KEEP_TERMS = 2

export const MEMORY_GOES: readonly string[] = [
  'The scan\'s 3D model, with the path you walked and things you removed',
  'Photo-real 3D made from your photos',
  'Floor plan, names, notes and time',
  'Address and place on the map',
  'Things with all details, such as worth',
  'Small photos of things, in older scans',
]

/** Said where a scan is deleted: a deletion here can't take back what went to Memory. */
export const MEMORY_KEEPS_COPY = 'Companion Memory keeps any copy sent to it. Delete that there too, on its Memory page.'
