<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: PWA shell bundle beyond push (install prompt, app badge, share target, file handlers)

**Status:** Done
**Status Note:** [2026-12-19] Verified all bundle legs shipped: deferred install prompt, unread app badge, share_target/file_handlers filename-confirm intake (W16); targeted PWA tests 57 pass
**Priority:** medium
**Effort:** Medium
**Caveats:** security, stale state, accessibility

**Summary:**

Ship the PWA shell bundle beyond push: install prompt handling, app badge, share target, and file handlers, review-screen-first per PLAN S4.7 (shared/file content lands on a review screen, never auto-imported). Recorded sub-decision (W16): the shared-card/file intake uses the filename-confirm flow; no new parse-only endpoint is created (the importer stays fused parse+import behind confirmation).

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S6): PWA shell bundle (install prompt, app badge, share target, file handlers), review-screen-first per PLAN S4.7. Evidence (.tmp/intercom/FOLLOWUPS-intercom-1216.md W16/PLAN-new #7): no parse-only endpoint exists (importer is fused parse+import); sub-decision recorded here as filename-confirm flow (M), not a server preview endpoint (L). Sources: .tmp/intercom/PLAN-index-1214g.md S4.7, .tmp/intercom/REVIEW-fe-plan-1216.md W16, .tmp/intercom/FOLLOWUPS-hier-1216.md S3.

**Acceptance Criteria:**

- [x] Install prompt is handled (deferred prompt captured and offered in-app, not the raw browser prompt only)
- [x] App badge reflects unread state and clears with it
- [x] Share target and file handlers route shared/file content to a review screen first (S4.7); nothing is imported without user confirmation
- [x] W16 sub-decision implemented as recorded: filename-confirm flow only; no new parse-only/preview endpoint is added
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated (inline PWA JSDoc + ticket notes)


git issue: df7e461
