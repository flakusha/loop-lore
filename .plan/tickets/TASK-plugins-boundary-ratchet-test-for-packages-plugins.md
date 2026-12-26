<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Plugins boundary ratchet test for packages/plugins

**Status:** Done (commit a1cbe241e on branch `packages-wave-1226i`, not yet finalized)
**Priority:** high
**Effort:** Small
**Epic:** epic-monorepo-package-separation.md
**Owner:** pkg-1226i-boundary
**Caveats:** nobody has measured plugins hermeticity — the package imports DB, harness tools and the image-edit registry (PSH:102); the ratchet pins the current ~21 app-import lines (loader.ts:13-27, tool-executor.ts:33-35, config-store.ts:15-20) without forcing decoupling.

**Summary:**

**Context:**

Mirror `packages/assets/src/assets-boundary-relative.test.ts`: add `packages/plugins/src/plugins-boundary-relative.test.ts` pinning the current ~21 `src/`-reaching import lines (KNOWN_ESCAPES-style list + count ratchet), so a NEW escape fails without forcing decoupling — the core ratchet rationale (`packages/core/src/core-boundary.test.ts:15-20`).

**Acceptance Criteria:**

- [x] New test pins the current escape count (67 escapes, commit a1cbe241e)
- [x] A fresh app-relative import into `packages/plugins/src` fails the test
- [x] Known-gap comment records the unmeasured hermeticity
