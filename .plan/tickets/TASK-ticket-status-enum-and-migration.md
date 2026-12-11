<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Ticket **Status:** enum + migration of 302 distinct values

**Status:** Not Started
**Priority:** high
**Effort:** Large
**Epic:** epic-tooling-improvement
**Type:** Task
**Summary:** Closed ticket **Status:** vocabulary: migrate every ticket and epic header to the canonical enum, enforce it with a blocking status-vocab gate.
**Context:** Free-form `**Status:**` spellings (302 distinct when this ticket was filed on 2026-09-26) forced every downstream consumer (`giwt sync`, `plan:validate`, `find-work`, the receipt bridge) to re-derive state semantics from prose.
**Acceptance Criteria:** [see body — idempotent migration, blocking status-vocab gate, parenthetical notes preserved via `## Notes`, grep count returns the enum size]

> The `**Status:**` header above is deliberately left at its filed value: the
> implementation landed in worktree-only lane `t1-status-vocab-1210` and the
> "Needs owner" items below are still open. Flip it when those are decided.

## Operator ruling (2026-12-10)

Migrate everything to the **6-token enum giwt ships**, then make the gate
hard. This supersedes the 8-token enum proposed below: the two extra tokens
(`not-yet-implemented`, `open`) are gone — "not built" is `Not Started`, and
`open` meant either `Not Started` or `In Progress` depending on the ticket.

Canonical enum (`node_modules/giwt/src/plan/status-vocab.ts`):

```
Not Started | In Progress | Blocked | Done | Wontfix | Postponed
```

## Mapping table

Each row maps a spelling to exactly one token. "Canonical" rows are the
token itself under different decoration (case, leading emoji, trailing
parenthetical); "Alias" rows follow `giwt.toml` `[status.aliases]`.

| Spelling (lower-cased, emoji-stripped) | Token | Kind |
|---|---|---|
| `not started`, `⬜ Not Started` | Not Started | canonical |
| `in progress`, `in-progress`, `🟡 In Progress` | In Progress | canonical / alias |
| `blocked` | Blocked | canonical |
| `done`, `✅ Done`, `✅ Complete`, `✅ Implemented` | Done | canonical |
| `resolved`, `fixed`, `shipped`, `landed`, `applied`, `finished`, `verified`, `complete`, `completed`, `closed` | Done | alias |
| `wontfix`, `rejected`, `not-a-bug`, `cancelled`, `dropped` | Wontfix | alias |
| `postponed`, `deferred` | Postponed | alias |
| `<token> (note …)` → `<token>` + note moved to `## Notes` | same token | annotation |

NOT guessed — an owner picks the token (see "Needs owner"): `open`, `draft`,
`partial`, `superseded`, `not-yet-implemented`, `fixed-in-worktree`,
`research`, `proposed`, `stub`, and any other spelling not listed above.

## Migration result (worktree `t1-status-vocab-1210`, base `dev` @ `d2125a18c`)

Tool: `bun run scripts/plan-ticket-status-migrate.ts` (`--check` reports
without writing). Idempotent: a second run rewrites 0 lines and every file
hash is unchanged.

| | Distinct spellings (header region) | Status lines |
|---|---|---|
| Before | 16 (tickets 14, epics 6, union 16) | 5292 |
| After | 6 | 5292 |

Most of the 302 original spellings had already been collapsed by earlier
reconciliations; 10 header lines still carried a trailing parenthetical
(8 tickets, 2 epics) and were rewritten, with each note preserved as a
`## Notes` bullet.

## Gate

- `scripts/check-status-vocab.ts` — strict: every `**Status:**` in the header
  region (first 30 lines, fenced code skipped) of `.plan/tickets/*.md` and
  `.plan/epics/*.md` must be exactly one of the 6 tokens. No annotation
  tolerance and no exemptions: `giwt plan validate status-vocab` still accepts
  `Done (landed …)`, which is why the advisory `plan - validate` gate could
  not be made the enforcer.
- Registered as the BLOCKING gate `plan - status vocab` in
  `scripts/check/parallel/gate-table.mjs` (not in `ADVISORY_GATES`): it is a
  pure function of tracked files, so it has no merge-drift profile.

## Needs owner

No ambiguous spelling remains inside the gate's scope. These are outside it
and were left unchanged:

1. **Contradictory second `**Status:**` line in the header region** (64
   files; the first line is treated as the status): 34 `EPIC-*` tickets carry
   `Done` + `Wontfix`; `FEAT-041/042/043/044/065/075`, `FEAT-chat-template-config-lifecycle`,
   `TASK-003-evaluate-hostings`, `TASK-023`, `TASK-025`, `TASK-031`, `TASK-049`,
   `TASK-2026-009/014/015/021`, `TASK-codemod-fetch-json-utils`,
   `TASK-consent-schema`, `TASK-nsfw-rating-enforcement`,
   `TASK-nsfw-rating-schema`, `TASK-reputation-schema`, `TASK-schema-migration`,
   `TASK-schema-validation`, `TASK-character-relationships` carry `Not Started` +
   `Done` (either order); `IDEA-migrated-history-tree-remap` (`Postponed` +
   `Not Started`), `TASK-c5-swarm-mergeable-skip-preservation-with-beat-reclaim-parke`
   (`Not Started` + `Postponed`), `BUG-put-messages-id-variant-silently-returns-200-with-no-variant`
   (`Done` + `Wontfix`); epics `epic-observability-telemetry` (`Not Started` +
   `In Progress`) and `epic-runtime-integrity-fail-safes` (`In Progress` +
   `Done`). Proposed: delete the stale second line in each.
2. **Section-level statuses past the header region** (7 lines, free text by
   design — a slice status, not the document status):
   `epic-assistant-generation-extensions.md:85` (`✅ Phase 1 Complete — …`),
   `epic-chat-context-optimization.md:192` (`📝 Proposed`), `epic-rpg-patterns.md:110`
   (`research-only (no implementation)`), `epic-world-chat-channels-invites.md:86`
   (`Draft — …`), `epic-world-chat-channels-invites.md:501` (`Design only — …`),
   `epic-assistant-gm-flows.md:255`, `TASK-recon-critical-fixes.md:72`. Proposed:
   rename the label to `**Slice status:**` so it stops matching the vocabulary.

## History: original design (2026-09-26, superseded)

- `.tmp/scratchpad-pattern-analysis-2026-09-26.md` §2 P-08 (status vocabulary
  drift) and §4.3 L-6 (canonical proposition).
- `.tmp/scratchpad-pattern-analysis-2026-09-26.md` §4.1 G-8 (`giwt plan validate`
  status-vocab gate + `--fix` normalizer — paired in giwt).
- `.tmp/scratchpad-pattern-analysis-2026-09-26.md` §4.2 O-4 (`/ticket` writes
  validate against enum — stop creating variants at source).

git issue: 5af9ef9
