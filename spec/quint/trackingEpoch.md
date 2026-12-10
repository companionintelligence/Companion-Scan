# Tracking epoch: planned model

The `tracking-epoch-upload` registry entry remains **planned**. This Quint model describes a proposed server-side epoch gate; it does not establish that capture, upload, or server code implements the rule.

The gate checks the model's two invariants with Quint and Apalache, then runs two planted mutants to prove each invariant catches its corresponding guard failure. It creates no ITF fixtures and does not replay model traces through Node or JUnit code.

Run it with `npm run spec:tracking-epoch` after installing the pinned tools and seeding `QUINT_HOME` as described in [`spec/README.md`](../README.md).
