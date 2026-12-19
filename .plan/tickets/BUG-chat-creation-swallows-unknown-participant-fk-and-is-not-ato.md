<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: chat creation swallows unknown participant FK and is not atomic

**Status:** Done
**Priority:** Medium
**Effort:** Medium
**git issue:** 6719ea5
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Symptom

`POST /api/chats` answered `201` with the requested participant silently
missing from `chat_participants`. The route validated nothing about
`body.participantIds` (`src/validation/schemas/chat.ts:49` —
`t.Optional(t.Array(t.String()))`), so a non-actor id reached the service.

## Root cause

`src/chat/service/crud/create.ts` inserted the extra participants inside a
blanket `catch {}`:

```ts
try {
  await database.insertInto("chat_participants").values({ ... }).execute();
} catch {
  /* skip duplicate */
}
```

The intent was to skip a duplicate participant, but the blanket catch also
swallowed the foreign-key violation: `chat_participants.actor_id` references
`actors.id` (`src/db/migrations/005_chat.ts:82`) while the primary key is
`(chat_id, actor_id)` (same file `:94`). An unknown actor id failed on the FK,
the error was swallowed, and the route still returned `201`.

The same function performed 4+ independent writes (`chats` insert, owner
`chat_participants` insert, `materializeCreatorOwnerRow` for `chat_owners`, the
participant inserts, plus the memory-carry copies) with no transaction, so a
failing participant insert left a committed chat row behind and the request
500'd after the row was already written.

## Fix

1. `src/chat/service/crud/create.ts`
   - `dedupeParticipantIds(participantIds, createdBy)` drops the creator (who
     is inserted as `role_in_chat: "owner"`) and repeated ids.

   - The participant insert uses Kysely's native conflict clause
     `.onConflict((oc) => oc.doNothing())`, so a primary-key collision is
     skipped by the database and every other error — an FK violation, for
     instance — propagates.

   - All writes run inside `withTransaction(...)`; `materializeCreatorOwnerRow`
     receives the transaction handle.

   - `emitPluginEvent(..., "chat.created", ...)` stays outside the transaction.
2. `src/routes/chats/create.ts`
   - `findUnknownParticipantIds(database, participantIds)` looks the ids up with
     `selectFrom("actors").select("id").where("id", "in", ids)` and the route
     answers `badRequest("Unknown participant actor id(s): ...")` (400) before
     any write.

## Acceptance Criteria

- [x] `POST /api/chats` with an unknown participant id answers 400 and writes
      no `chats` row (`src/routes/chats/create.participants.test.ts`).

- [x] The creator listed in `participantIds` yields exactly one
      `chat_participants` row with `role_in_chat: "owner"`.

- [x] A repeated participant id yields exactly one participant row.
- [x] A failing participant insert leaves no `chats` row (transaction
      rollback) — `src/chat/service/crud/create.test.ts`.

## Caveats

- TOCTOU: the route validates the participant ids and the service inserts
  them inside a transaction; an actor deleted between the check and the
  insert still fails the FK and rolls the chat back.

- Security: an unknown actor id is a caller error and is reported as 400; it
  no longer leaks a 201 with a silently missing participant.

- Authorization: unchanged — the route still applies the NSFW access gate to
  the same participant list.

- Partial failure: the transaction rolls back the whole creation, so no
  half-created chat (chat without owner, or chat without a requested
  participant) can survive a failed insert.

- Rollback: the `chat.created` plugin event is emitted only after the
  transaction commits, so handlers never observe uncommitted rows and a
  rolled-back chat emits no event.

- Idempotency: the creator and repeated ids are deduplicated before the
  insert, so a retried request cannot create duplicate participant rows.

- Observability: a failing participant insert now surfaces as an error
  instead of being swallowed silently.

- Parallelism: concurrent chat creations are unaffected — each call opens its
  own transaction.

- Data races: `chats.created_by` and the owner participant row are written in
  the same transaction, so a reader never sees a chat without its owner.

- Stale state: none — the actor existence check happens in the same request
  as the write.

**Context:**

Fixed on branch `fix/chat-create-participant-fk` (worktree
`tree/fix-chat-create-participant-fk`, commit `94a2f2084`).

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
**Resolution:** Already fixed on dev by landing bbc376419.
