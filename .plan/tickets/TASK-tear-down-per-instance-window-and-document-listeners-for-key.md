<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Tear down per-instance window and document listeners for keynav help and outbox badge

**Status:** Not Started
**Priority:** medium
**Effort:** Small

**Summary:**

Two per-instance frontend listeners still have no existing teardown hook to retire them from:

- `src/frontend/alpine/keynav-help.ts:162`: `KeynavHelpState.init()` registers a `window` `keynav:toggle-help` handler; the state exposes no `destroy()`/cleanup hook.
- `src/frontend/alpine/outbox-badge.ts:87`: `createOutboxBadge().init()` registers a `document` `ll-outbox:changed` handler; `OutboxBadgeState` exposes no cleanup hook.

Each Alpine mount adds another handler to the shared `window`/`document`, so repeated mounts (htmx swaps / Alpine re-init) invoke stale handlers.

Acceptance criteria:

- Both registrations pass `{ signal }` from a controller owned by their component state.
- An existing component teardown hook aborts the controller; if none exists, add the minimal documented hook and call it from the host lifecycle rather than inventing a new global lifecycle.
- Regression tests register -> teardown -> dispatch -> handler not called, and double init -> one live handler.
- Frontend banned-pattern reporter's listener bucket does not grow.

**Caveats:** TOCTOU: check for an existing hook at edit time; security: handlers only toggle UI / refresh store state; authorization: no privileged action; parallelism: document/window listeners are shared across bundles, so abort-before-rebind; lock/unlock lifecycle: N/A; partial failure: an aborted controller leaves no handler; rollback: revert the file pair; stale state: badge refresh after teardown must not mutate a destroyed component; data races: N/A; idempotency: repeated init must leave one live listener; observability: no new logging needed.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
