<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: NSFW gate fail-open: DB error and missing prefs default to allowed

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Status Note:** commit 49731047 — fix(nsfw): gate correctness cluster
**Priority:** high
**Effort:** Medium

## Summary

src/generation/hooks/nsfw-hook.ts:68 bare catch{} around getEffectiveNsfw falls through to policy check on DB failure (fail-open). src/nsfw/moderation-service/overrides.ts:52 prefs?.nsfwEnabled ?? true defaults NSFW enabled when missing/corrupt. Length bypasses: nsfw-hook.ts:46 skips gate for content <=20 chars, moderation-hook.ts:110 skips scan <=10 chars (trivial evasion). Fix: fail-closed defaults (nsfwEnabled ?? false), no length exemption.

## Acceptance Criteria

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

## Amendment (2026-12-19, W6 — NS-failopen-policy)

Operator ruling settled the policy: infrastructure errors in the NSFW gate fail open with an audited `verdict_unavailable` row; content verdicts remain fail closed; no config knob. The hook fails open with audit and `docs/spec/nsfw.md` documents the policy. Evidence: `PLAN-fail-open-1218.md`, lane W3 note `FIXED-chat-core-fixes-1218-laneW3.md`.
