# OpenXR headers, vendored

The OpenXR headers that the MX Ink layer (`../../mxink/`, built by `../../CMakeLists.txt`) is compiled against. They
come from [KhronosGroup/OpenXR-SDK](https://github.com/KhronosGroup/OpenXR-SDK), tag `release-1.1.65`, with the
repository's LICENSE, and are unmodified.

Licence: SPDX `Apache-2.0 OR MIT`, as each header states. LICENSE is the repository's text of the Apache License 2.0.

| File | Git blob SHA | Bytes |
|---|---|---|
| include/openxr/openxr.h | da41ddd77db24cb0fafc0b2d9a2461fcc2e582c2 | 712477 |
| include/openxr/openxr_platform.h | 9de27ad14a934fe7a751416d2312b84e9b163e7c | 35203 |
| include/openxr/openxr_platform_defines.h | 79c5b2cfc2ff09d8afec806965c84ca27c5f090f | 3912 |
| include/openxr/openxr_loader_negotiation.h | 110c53771a4a879965a469f2117288bab7a4a787 | 5008 |
| LICENSE | d645695673349e3947e8e5ae42332d0ac3164cd7 | 11358 |

Each SHA is the one GitHub's contents API gives for that path at the tag, and `git hash-object <file>` gives the same
for the copy here. `tests/unit/node/quest_notices.test.ts` checks both columns, and that the folder holds nothing else.
`.gitattributes` keeps a checkout from converting their line endings.

The headers are listed in the Quest app's third-party notices (`scripts/native/third-party-notices.mjs`,
`QUEST_OPENXR_HEADERS`). To move to another release, copy the same files from its tag, update this table and the
version there, and build the layer again.
