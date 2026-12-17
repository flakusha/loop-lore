<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: terminal WS path confinement is lexical (symlink escape)

**Status:** Done
**Priority:** high
**Effort:** Small
**Caveats:** security, authorization

**Summary:**

Terminal WebSocket upgrades confine the requested directory with a lexical resolve + isWithin check and never realpath it, so a symlink inside the allowed root pointing outside escapes confinement on the harness terminal surface. Scope is the symlink leg only; the Origin-allowlist leg (allowRemote skips the origin check) is an operator policy call tracked separately in FOLLOWUPS-hier-1216.

**Context:**

Evidence: src/server/terminal-ws.ts lexical containment (cited 2026-12-13). Sources: .tmp/research/remaining-followups-2026-12-13.md S4#9 (RF-B.9), .tmp/research/next-gap-wave2-1213.md #2, .tmp/intercom/FOLLOWUPS-research-1216.md S3.

**Acceptance Criteria:**

- [x] Symlinks resolved (realpath) before the containment test; escaping paths rejected
- [x] Regression test with a symlink fixture pointing outside the root
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

git issue: de9ca3d

## Resolution

2026-12-17: already fixed on dev before this lane was claimed; verified only, no code change. `src/server/terminal-ws.ts:275-281` resolves the root and the requested path through `resolveReal()` before `isWithin()`, and `isWithin` itself delegates to `isWithinReal` (`packages/core/src/utils/is-within.ts:24`), which also covers the harness sibling callers. Regressions: `src/server/terminal-ws.test.ts:284` (escaping symlink rejected) and `:304` (in-root symlink opens its real file). Targeted tests for both lane tickets: 98 pass / 0 fail. Residual: none. See CHANGELOG.md:213.
