<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Blender gen route messageId link lacks ownership check

**Status:** Done
**Priority:** high
**Effort:** Small
**Epic:** epic-external-creative-tool-bridge

**Summary:**

The unlanded blender generation route links a caller-supplied `messageId` onto the persisted asset with no ownership check: `checkChatAccess` runs only under `if (req.chatId)`, and the message id is never resolved to its chat. A request carrying only `messageId` skips authorization entirely; a request carrying both is never checked for message-in-chat membership. The image route already applies the correct pattern (resolve messageId to chat_id, 404 unknown / 400 mismatch, checkChatAccess on the resolved chat). Applying it to the blender route before it lands is a cross-route authz design decision for the operator.

**Context:**

- Worktree (UNLANDED) `tree/codegen-wave-1205/src/generation/blender-gen-route.ts:62-65`: `checkChatAccess` gated on `req.chatId` only.
- Same file `:80-82`: `entityType: "message", entityId: req.messageId` linked with no resolution between auth and link.
- Landed pattern to copy: `src/generation/image-gen-route.ts:273-286` resolves `messageId` to `chat_id` (404 unknown, 400 mismatch) and runs `checkChatAccess` on the resolved chat.
- Prior art: `BUG-ambient-audio-route-links-generated-assets-to-arbitrary-mess.md` (audio route fixed the same hole; its Status Note records the image-route fix).
- Impact is metadata-level: `asset_links` rows pointing at foreign messages; asset bytes stay owner-gated.
- Code under review is unlanded (worktree `codegen-wave-1205`, no finalize). Apply the fix in the landing lane or land-then-fix per operator call; do not treat dev as vulnerable to the blender half.

**Acceptance Criteria:**

- [x] Blender route resolves `messageId` to its chat (404 unknown message, 400 message-not-in-chat) and runs `checkChatAccess` on the resolved chat before dispatch.
- [x] A request with only a foreign `messageId` is refused before generation dispatch.
- [ ] Parity test: image-route and blender-route messageId handling covered by the same ownership-case matrix.
- [x] No change to unauthenticated (401) or no-provider (501) behavior.

**Caveats:** TOCTOU n/a (single-request check-then-link, same as image route); security: IDOR-write metadata; authorization: participant bar per checkChatAccess; parallelism n/a; partial failure: refuse closed; rollback: revert; stale state n/a; data races n/a; idempotency: same inputs same refusal; observability: refusal reason in error body.

**Source / Related:**

- Round-2 reviewer note on wave `codegen-wave-1205` (messageId-ownership parity, image+blender routes).
- `.plan/tickets/BUG-ambient-audio-route-links-generated-assets-to-arbitrary-mess.md`
- `src/generation/image-gen-route.ts:267-286`

## Resolution

2026-12-19 bookkeeping close of an already-shipped fix (no code change); claim re-verified against dev.

- `src/generation/blender-gen-route.ts:61` calls `resolveGenerationChat(db, req, userId, userRole,)`; `src/generation/route-guards.ts:38-53` resolves `messageId` to its chat (404 unknown, 400 chat mismatch) and calls `checkChatAccess` (403) before dispatch.
- Ownership tests: `src/generation/blender-gen-route.test.ts:141-259` (foreign 403, unknown 404, mismatch 400, owned 200); image-route parity case at `src/generation/image-gen-route.test.ts:1438-1475`. Isolated run: `bun test --isolate src/generation/blender-gen-route.test.ts` 10 pass.
- 401 remains at `blender-gen-route.ts:55-57`; 501 mapping covered at `blender-gen-route.test.ts:122-125`.
- The parity-matrix box is left unticked: the routes have separate test cases (image route only pins the foreign-messageId case), not one shared ownership-case matrix.
