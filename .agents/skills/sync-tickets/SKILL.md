---
name: sync-tickets
description: >
  Sync .plan/tickets/ .md files with git issues. Links orphan files to
  existing issues, creates compact git issues for unmatched files, and
  rebuilds index.json. Trigger: "sync tickets", "link tickets", "git issue sync",
  "sync-tickets".
---

<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Sync Tickets — loop-lore

Links all `.plan/tickets/*.md` files to git issues using compact format
that references docs instead of duplicating content.

## Overview

| Step | Action                                                       |
| ---- | ------------------------------------------------------------ |
| 1    | Run `plan:sync` (`giwt sync`) to find drift                  |
| 2    | Link orphans to existing git issues via fuzzy title matching |
| 3    | Create compact git issues for unmatched files                |
| 4    | Update `index.json` with all links                           |
| 5    | Re-run `plan:sync` — expect zero actionable issues           |

---

## Quick Start

```bash
# 1. Dry-run report of current state
bun run plan:sync

# 2. Apply fixes (non-interactive)
bun run plan:sync:fix

# 3. Verify clean
bun run plan:sync   # expect "Index is in sync"
```

---

## A closed git issue must be stamped on its ticket

The registry auto-closes a ticket's git issue, and the ticket's `.md` then
keeps saying `Not Started` until it is stamped. The check gate only REPORTS
that drift, so stamp it as soon as the issue closes:

```bash
bun run plan:sync:fix   # rewrites **Status:** from the closed git issue
```

The index half (`index.json`) regenerates on the target branch after the
merge: `giwt sync` in a linked worktree defers that write by design.

---

## Compact Git Issue Format

When creating new git issues for orphan files:

```bash
# Format:
giwt gi create -m "See: .plan/tickets/<filename>.md" "<extid>: <title>"

# Example:
giwt gi create -m "See: .plan/tickets/TASK-AUTH-COOKIES.md" "TASK-AUTH-COOKIES: Session cookies"
```

**Benefits:**

- Git issue body references .md file (no content duplication)
- Single source of truth: `.plan/tickets/*.md`
- Git issues are lightweight pointers

---

## Fuzzy Title Matching

`giwt sync` matches extid → git issue using word overlap:

```javascript
// Matching criteria (any one passes):
indexTitleNorm.includes(issueTitleClean.slice(0, 15,),);
issueTitleClean.includes(indexTitleNorm.slice(0, 15,),);
overlap.length >= 2; // 2+ words match
overlap.length > 0 && extidWords.length <= 3; // 1 match for short extids
```

**Examples:**

- `TASK-AUTH-COOKIES` matches `TASK-003: Session cookies` (overlap: "session", "cookies")
- `BUG-AUTH-COOKIES` matches `BUG-003: Session cookies` (overlap: "session", "cookies")

Notes:

- Epics are not tickets (they live in `.plan/epics/`), so epic IDs are not ticket-sync examples.
- Valid ticket types are `BUG/FEAT/FIX/IDEA/TASK/SOL/INFRA` (source of truth: pinned giwt `node_modules/giwt/src/commands/ticket/create.ts` and `giwt ticket --help`).

---

## Index.json Structure

```json
{
  "TASK-EXAMPLE": {
    "epic": "epic-example",
    "extid": "TASK-EXAMPLE",
    "git_issue": "a1b2c3d",
    "hash": "a1b2c3d",
    "label": "task",
    "priority": "medium",
    "source": ".plan/tickets/TASK-EXAMPLE.md",
    "status": "Not Started",
    "tags": ["example"],
    "title": "# TASK-EXAMPLE: Example task",
    "type": "TASK"
  }
}
```

**Rules:**

- Keys are UPPERCASE extids (consistent lookup)
- `source` holds the ticket path — there is no `file` key
- `git_issue` is the 7-char short hash
- `hash` matches `git_issue` (for quick comparison)
- `status` uses the canonical ticket vocabulary (Not Started, In Progress, Blocked, Done, Wontfix, Postponed)

---

## Sync Script Output (shape)

```
📊 Scanning...
   Ticket .md files:  N
   Git issues:        N
   Index entries:     N
📋 Reconciliation Report
🟢 No orphan files        ← all .md files in index
🟢 No phantom entries     ← no index entries without .md files
🟢 No hash mismatches     ← all git_issue links valid
🟢 No status mismatches   ← index status matches git status
🟢 No missing hashes     ← all entries have git_issue
```

Counts are recomputed on every run — never quote them from memory.

---

## Orphan File Handling

**Definition:** Orphan = `.md` file not in `index.json`

**Resolution:**

1. **Fuzzy match** → link to existing git issue
2. **No match** → create compact git issue (body: `See: .plan/tickets/<file>.md`)
3. **Link** → update index.json with new `git_issue` hash

---

## Common Commands

```bash
# Check current state (dry-run)
bun run plan:sync

# Apply fixes (non-interactive; refuses when the git-issue CLI is unavailable)
bun run plan:sync:fix

# Same fix via the worktree CLI dispatch
giwt sync

# Create single git issue for orphan
giwt gi create -m "See: .plan/tickets/TASK-NEW.md" "TASK-NEW: Title"
```

---

## Troubleshooting

**Problem:** hash mismatches after relinks / type-prefix drift
**Cause:** extid prefix differs from the linked git issue title/prefix, or an old cross-type link remains
**Fix:** Sync title matching accepts 2+ word overlap; run sync again after update. If type prefixes are wrong, reconcile against valid ticket types (`BUG/FEAT/FIX/IDEA/TASK/SOL/INFRA`) from pinned giwt.

**Problem:** "Phantom entries in index"
**Cause:** Index has entries without corresponding .md files
**Fix:** `bun run plan:sync:fix` removes phantoms automatically

**Problem:** "Status mismatch"
**Cause:** index.json status differs from git issue status
**Fix:** Sync auto-updates index status from git issue status

**Problem:** `--fix` refuses with "git issue CLI unavailable"
**Cause:** The `git issue` command failed; the tool cannot distinguish a
missing CLI from all-stale hashes, and would otherwise mass-create issues
**Fix:** Install/initialize git-issue, then re-run

---

## Related Skills

- `native-issue` — create/list/search git issues
- `commit-message` — conventional commits for ticket changes
