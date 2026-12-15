# Change and release evidence

Link the commit, target, and check or artifact in the PR. Use synthetic,
consented, or scrubbed captures for evidence shared with reviewers.

| Change | Evidence |
| --- | --- |
| Server or pipeline | Link [server CI](../.github/workflows/server-ci.yml) or the relevant [subsystem tests](../.github/workflows/subsystem-tests.yml). Record the input fixture and the expected output. |
| Mobile capture | Link the [mobile build](../.github/workflows/mobile-build.yml) and identify the variant. Record JVM unit tests, instrumented-test compilation, simulator checks, and physical capture results independently. |
| Headset capture | Link the [Quest build](../.github/workflows/quest-build.yml). Record the authorized headset, exact build, capture mode and output when physically verified. |

For release changes, include artifact digest, signing status, target, approval,
and the previous known-good build. The [target guides](targets/README.md)
describe target-specific checks.
