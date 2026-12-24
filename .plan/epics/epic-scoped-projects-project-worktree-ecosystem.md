<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Epic: Scoped Projects & Project Worktree Ecosystem

**Overview:** (see sections below)


**Status:** In Progress
**Priority:** Medium
**Effort:** High
**Type:** Feature Epic
**Tags:** scoped-projects, harness, worktrees, federation, gossip

## Overview

The assistant/harness project-worktree ecosystem: scoped projects (per-project visibility, enrolment, and worktree registry), giwt placement, incoming-change intake as quarantined worktrees, asset-pack backpropagation, and outbound provisioning. Programme design: `.tmp/intercom/PLAN-assistant-harness-project-worktree-ecosystem-2026-12-23.md` (phases P0-P5, merged operator decisions M1-M8 at section 3 lines 53-68); landing state: `.tmp/intercom/FIXED-landing-recommendations-scoped-stack-2026-12-24.md`.

## Shipped record (P1/P2)

The scoped-projects stack landed on dev as `9a6f42cb2...f9048491a`, including migrations 070-072 (`070/071/072_instance_projects`), the project service (`src/projects/project-service.ts`), and the harness projects routes (`src/routes/harness/projects.ts`). Later dev commits added the enrol panel (`4118c57e4`) and the TUI projects pane revoke. P1 (placement migration + registry/summary) and P2 (git facts + placement hardening) are treated as shipped for epic-accounting purposes; the slices above are the evidence, not a re-verification claim by this epic.

| Slice | State | Evidence |
|---|---|---|
| P1 placement + registry/summary | Shipped | stack `9a6f42cb2...f9048491a` on dev, migrations 070-072 |
| P2 git facts + placement hardening | Shipped | same stack; `src/projects/project-service.ts`, `src/routes/harness/projects.ts` |

## Open children (P3-P5)

| Phase | Scope | Ticket |

git issue: 9c44a29

|---|---|---|
| P3 | SOURCE downloads (bundle/patch-series/tarball; manifest + hash; access table; decisions M2/M4/M5-partial) | open - to be filed under this epic |
| P4 | Incoming intake (quarantine -> verify -> register -> worktree at placement -> provenance) + asset-pack producer export | open - to be filed under this epic |
| P5 | Provisioning outbound (grant -> enrol -> announce -> heartbeat -> revoke; command classes, capability tokens) + gallery intake receiver (pack verify, dedupe, rights quarantine, lineage) | open - to be filed under this epic |

Cluster P tickets bound to this epic at filing: `TASK-admin-gossip-retained-summary` (A1), `TASK-instance-project-prune-federation-off` (A3), `TASK-unknown-project-gossip-drop-counter` (A4), `TASK-scoped-projects-operator-decisions` (A6).

## NULL-binding policy (deferred)

A legacy NULL-binding ticket (`TASK-llri-legacy-null-enrolment-binding`, plan D-h) was **not** filed: verification on 2026-12-24 found no llri driver or worktree-creation enrolment path in `src/` - every `llri` hit is the `llri_` integration-token prefix (`src/middleware/auth/integration-token.ts` and its callers), a different mechanism. Credential-NULL enrolments already exist as a gossip artefact (`src/projects/project-service.ts` prune paths for credential-NULL rows). The NULL-row binding policy therefore stays deferred and folds into A6 (`TASK-scoped-projects-operator-decisions`) / `TASK-instance-project-prune-federation-off` rather than standing alone; file a dedicated ticket only if an llri-driven enrolment surface actually lands.

## Dependencies

- `epic-instance-federation.md` and `epic-remote-harness-federation.md` - cross-linked only; neither contains enrolment scope and neither flips status on account of this epic.
- Unlanded `gapclosing-1224` stack (`c0d57b445`, `6aa4edcd6`, `852493bd3`) - A1/A3/A4 implementation waits for it to land first (plan D-c/D-d).

## Related Epics

- `epic-instance-federation.md` (user/instance-facing federation)
- `epic-remote-harness-federation.md` (remote harness federation)
