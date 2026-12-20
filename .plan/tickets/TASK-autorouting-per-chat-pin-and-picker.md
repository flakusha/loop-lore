<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Autorouting per-chat generation pin, settings picker, and harness generationProvider debit

**Status:** In Progress
**Status Note:** Implemented on branch `autorouting-slices-1-6` only, NOT on dev: `90ffc072d` (chat pin write path), `1e045e516` (harness `generationProvider` debit + chat pin picker), `5edbe71b8` (pin blob consistency, usage debit guard, TUI ack). Pending landing with the umbrella TASK-autorouting-slices-1-11-landing-tracker.
**Priority:** High
**Effort:** Medium
**Epic:** epic-model-rankings-history
**Caveats:** authorization, stale state, pin consistency between gm_config blob and chatPin field

## Summary

A chat can pin a generation provider/model (`gm_config.provider`/`model`, written via the `chatPin` PUT field and the chat-settings picker `_chatPinProvider`/`_chatPinModel`); blank returns to Auto routing. The write path validates and persists the pin server-side (`src/chat/service/crud/update.ts`, `src/validation/schemas/chat.ts`); strict-select enforcement happens at prepare-generation/registry time. Harness profiles may name a `generationProvider` instance whose turns debit the shared token ledger (join key only; absent = no debit).

## Acceptance Criteria

- [x] Pin write path (service + validation schemas) and prune-on-clear semantics (`90ffc072d`)
- [x] Settings UI picker in chat-settings modal + gm-config presentation helpers (`1e045e516`)
- [x] Harness `generationProvider` config field, validator, JSON/env schema regen, ledger debit (`1e045e516`)
- [x] Residual fixes: pin blob consistency, usage debit guard, TUI ack (`5edbe71b8`)
- [x] Tests: `gm-config.test.ts` chat-pin suite, `chat-settings.test.ts` pin cases, `crud/update.test.ts`
- [ ] Landed on dev (flip to Done with landing SHA)

**Dependencies:** umbrella TASK-autorouting-slices-1-11-landing-tracker; builds on TASK-autorouting-tos-pool-and-nonprogramming-ack (pinned restricted providers hard-error at generation time). Follow-up stacked separately: pick-time ToS warning + click-through in the picker.
