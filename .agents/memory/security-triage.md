---
name: Security finding compatibility and execution scope
description: Avoid unsafe scanner-driven overrides and misclassification of Expo runtime dependencies.
---

Treat a scanner's suggested version and "non-major" flag as advisory, not proof
of API compatibility. Check module format and the direct caller's export
expectations before overriding a transitive dependency.

**Why:** A proposed 0.x decoder fix switches from a callable CommonJS export to
ESM while its installed parent directly requires and calls it. A bare override
would break mobile routing. The accepted approach adapts the parent import
explicitly and tests it in both Node and the native module transformer.

**How to apply:** Prefer compatible parent upgrades; when an import adapter is
necessary, retain the committed parent patch and dependency mapping together.
If a supported parent upgrade removes the entire decoder dependency chain,
remove its now-unused patch and mapping together instead of reinstalling the
old parent just to keep a dependency-specific regression test.
Verify synchronous caller semantics, malformed input and native builds. Keep
unverified/incompatible changes open rather than suppressing findings.

Classify production impact by actual build and execution paths, not just
`dependencies` versus `devDependencies`.

**Why:** This Expo project declares some bundled mobile runtime packages as
development dependencies, while other packages pulled through Expo are
build-only. A production-only package audit cannot distinguish these reliably.

**How to apply:** Trace each package to API runtime, bundled mobile routing,
build/test tooling or excluded sandbox. Report production runtime findings even
when their declaration says development; keep build-chain risks visible too.
