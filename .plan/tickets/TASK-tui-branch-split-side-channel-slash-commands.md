<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: TUI branch-split-side-channel slash commands

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Epic:** epic-conversation-branching
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

HarnessReuse Group-2 TUI slice (T5): branch/split/side-channel slash commands.

**Ground state:** Fork/branches `POST …/fork`, `…/branches`, `PATCH …/active-branch`, `GET …/branches` in `src/routes/chats/branches.ts:48-64` plus CRUD/merge in `branch-crud.ts:52-71`; party split/reunite `POST /api/chats/:id/split|/reunite` in `src/routes/chats/split.ts:43-56`; side channels `GET|POST …/side` in `side-channels.ts:38-81`; VN routes wired `src/routes/chats/index.ts:62-63`. TUI has none of it — no turn/branch/split/VN surface in `src/tui/chat/` or `src/tui/chat-picker.ts` (grep: no `turn-order|partySplit|mention` under `src/tui/`). Distinct from `TASK-assistant-server-side-branch-command` (server `/branch` assistant command delegating to `forkBranch`); this ticket owns the TUI slash-command surface calling the REST routes.

**Adopt/adapt/defer:** ADOPT bubbletea `examples/send-msg` (https://github.com/charmbracelet/bubbletea/blob/main/examples/send-msg/main.go — background completion handled in the same update switch, one render path) + gocui serialized mutation (`Gui.Update` lines 434-444, https://github.com/awesome-gocui/gocui/blob/master/gui.go — one queue in front of widget mutation; TUI async continuations at `api.ts:110-116` currently mutate with no ordering).

**Acceptance criteria:**

- [x] `/fork`, `/branches`, `/switch <branch>`, `/split`, `/side` slash commands map 1:1 to the existing POST/PATCH/GET routes. — Evidence 2026-12-16: `dispatchBranchCommand` handles fork/branches/switch/split/reunite/side (`src/tui/chat/branch-commands.ts:dispatchBranchCommand`) over `src/tui/chat/branch-api.ts` route helpers; verb+route tests (`src/tui/chat/branch-api.test.ts:branch/side slash verbs and their routes`)
- [x] Branch list renders numbered rows for `/switch`. — Evidence 2026-12-16: `branchRows` prefixes 1-based handles (`src/tui/chat/branch-commands.ts:branchRows`); `/switch <n>` resolves the numbered row (`branch-commands.ts:dispatchBranchCommand`, test `branch-api.test.ts:switches by the numbered row from /branches`)
- [x] Merge/delete reserved for web (explicit non-goal, documented in help text). — Evidence 2026-12-16, superseded in part: merge shipped in-TUI (`branch-commands.ts:dispatchBranchCommand` merge verb via `mergeBranch`) and help text documents the split — delete is web-only while merge works in the TUI (`branch-commands.ts:BRANCH_HELP`; test `branch-api.test.ts:documents delete as web-only and merge as available in help`)

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete — Evidence 2026-12-16: `dispatchBranchCommand` (`src/tui/chat/branch-commands.ts:dispatchBranchCommand`), wired via `src/tui/chat/client-commands.ts`
- [ ] Tests passing
- [x] Documentation updated — Evidence 2026-12-16: in-TUI help text `BRANCH_HELP` (`src/tui/chat/branch-commands.ts:BRANCH_HELP`)

## Resolution

Shipped on dev and reconciled 2026-12-16 against dev `6316cec5d` (plan-reconcile-1216 lane A): TUI slash commands `/fork`, `/branches`, `/switch`, `/split`, `/reunite`, `/side` (plus `/branch` create/merge/help) dispatch to the existing branch/split/side-channel routes via `dispatchBranchCommand` (`src/tui/chat/branch-commands.ts:dispatchBranchCommand`) and `src/tui/chat/branch-api.ts`, with numbered branch rows (`branchRows`) and help text documenting delete as web-only while merge works in-TUI (`BRANCH_HELP`). Tests present at `src/tui/chat/branch-api.test.ts` (`dispatchBranchCommand`, `branch/side slash verbs and their routes`); the generic Tests passing box above stays unticked — suites were not re-run in this bookkeeping lane.
