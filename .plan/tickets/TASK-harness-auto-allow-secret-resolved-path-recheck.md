<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness auto-allow secret resolved-path recheck

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-harness-integration

**Summary:**

`src/integrations/harness/permission-policy.ts:141` checks only the raw candidate basename in `classifyPermission`. An in-root symlink alias (e.g. `notes-link.txt -> env.yaml`) resolves inside the sandbox cwd and passes the scope check, but `isSecretBasename` sees only the benign raw basename, so the read-only ask receives `auto_allow` with no human decision. A `..` alias that lands on a secret file has the same gap.

The stale ticket path `src/agent/api/permission-policy.ts:141` is wrong; the actual file is `src/integrations/harness/permission-policy.ts:141` (line number matches).

Fix: recheck `isSecretBasename` on the path returned by `resolveWithinScope` inside `classifyPermission`, and fail closed (require approval) if resolution throws or resolves outside scope. Keep the existing typed `PermissionPolicyVerdict` refusal shape; `ClassifyPermissionInput` already carries `sandboxRoot`, so no caller/signature change. The read/write bridges in `runtime.ts` already check raw + resolved paths — this lane is ONLY the auto-allow decision.

Acceptance: deterministic tests proving an in-root symlink alias to `env.yaml` and a `..` alias NO LONGER auto-allow (parked/refused per the existing policy shape), while a benign read path still auto-allows. Use the repo's existing `mkdtempSync`/symlink fixture conventions; no global stubs, no cache clears, parallel-safe.

**Caveats:**

- TOCTOU: a symlink swapped between resolve and open is out of scope; the read/write bridges remain the backstop.
- Security: keep the raw-basename deny too, so a secret-named alias to a benign target still requires approval.
- Authorization: no new auto-allow path; resolution failures stay `require_approval`.
- Parallelism: per-test mkdtemp sandboxes, no shared globals.
- Partial failure/rollback: none (no migrations or persisted state).
- Observability: refusals reuse the existing `require_approval` reason strings.

**Context:**

Gap G1 from the 2026-12-03 alias/resolve re-probe (`.tmp/intercom/FIXED-harness-secret-deny-alias-resolve-reprobe-1203.md`): the read/write bridges already check raw + resolved paths, but the auto-allow gate still judges only the raw basename. Rechecking the resolved basename at the gate closes the last alias path without touching the bridge refusal shape.

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
