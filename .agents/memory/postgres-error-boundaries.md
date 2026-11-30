---
name: PostgreSQL error boundaries
description: A runtime lesson about intermittent driver failures during disposable PostgreSQL fault tests.
---

Do not infer complete PostgreSQL error containment from rejected query promises
or one green asynchronous timeout test. Exercise client lifetime and pool-handoff
errors explicitly without weakening timeout assertions or adding global
uncaught-exception suppression.

**Why:** A disposable idle-transaction timeout passed once and later exposed an
unhandled driver error. The installed pg-pool reinstalls an idle listener during
release(true), so a late FATAL can be forwarded as a pool error despite a client
error listener. This was a timing-sensitive runtime failure, not a failed SQL
validation or an operational database issue.

**How to apply:** When reviewing or changing PostgreSQL connection cleanup, check
which component owns errors before, during and after pool handoff. Use
deterministic fault injection and verify actual closure rather than relying on
successful promise rejection alone.
