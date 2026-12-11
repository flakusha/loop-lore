<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: DB slicing / sharding scoping

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-db-growth-tiered-storage
**Tags:** database, sqlite, sharding, scoping, architecture
**Caveats:** TOCTOU: n/a — this ticket is a scoping document, no runtime writes. Security: n/a — no schema or credential change. Authorization: n/a — no new route or permission surface. Parallelism: none — single-file ticket, no plan gate lock. Partial failure: n/a — doc-only. Rollback: delete this file. Stale state: the scoping must be re-verified against `dev` before any build ticket is filed (the cited file:line anchors move). Data races: n/a. Idempotency: n/a. Observability: n/a.

**Summary:** Scope the options for slicing/sharding the loop-lore SQLite database before any build ticket exists. Records the current single-file persistence surface with file:line evidence, the concrete blockers that make live sharding non-trivial today, three candidate strategies with trade-offs, and a recommended first slice. Deliverable is this document only — no migration, no config, no code.

**Context:** The operator folded the previously post-1.0.0 item "database slicing/sharding" (`.tmp/intercom/PLANNING-remaining-2026-12-10.md` §4 row 4.4; operator-approved Desirable list `.tmp/intercom/RELEASE-1.0.0.md:215`) into the 1.0.0 release scope. The pack records the gate as upstream giwt shard support (`TASK-split-ticket-index-before-1-0-0.md`, tracker decision log `TASK-epic-release-1-0-0.md:59`); the pack's own note is that no ticket existed yet for the DB-slicing leg. This ticket is that missing scoping ticket. It is deliberately NOT a duplicate of `TASK-cold-message-archival-to-archive-db-file.md` (that ticket is one concrete tiered-storage slice) and not of `TASK-db-growth-measurement-baseline.md` (that ticket produces the measurement). This ticket decides which strategy the build tickets follow.

**Acceptance Criteria:** See ## Acceptance Criteria below.

## Current state (verified on `dev`, file:line)

### How the database is opened

- One `bun:sqlite` file behind one Kysely dialect: `src/db/index.ts:236` (`new Database(dbPath)`), dialect wrapper at `src/db/index.ts:42-82` (forces `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000` at `src/db/index.ts:47-49`).
- One lazy process-wide singleton, not a pool: `src/db/index.ts:215-242` (`getDatabase`). A second path under a live singleton throws by design ("Two instances must never share one process") — `src/db/index.ts:222-227`.
- The path comes from `resolveDbPath()` — explicit arg > `LOOP_LORE_DB_PATH` > per-instance XDG default: `src/db/index.ts:220`, `packages/core/src/config/state-dir.ts:258-263`. The default file name is fixed (`SQLITE_FILE_NAME`) under the instance dir: `packages/core/src/config/state-dir.ts:246-251`.
- Instance identity is the only separation that exists today: `LOOP_LORE_INSTANCE` > server bind port > `PORT` > `"default"` — `packages/core/src/config/state-dir.ts:148-174`. Each instance gets its own directory and therefore its own DB file; two instances never share a file.
- Every server boot opens exactly that one file: `src/server/start.ts:214`, `src/db/migrate.ts:252`.

### What per-tenant / per-user separation exists today


git issue: 3a738c8

None at the file level. All users share one DB and one `users` table (`src/db/migrations/001_core.ts:144`), and ownership is a row column (`owner_id`), e.g. assets `src/db/migrations/007_generation_assets.ts:81` (FK to `users.id`), actors `src/db/migrations/003_actors.ts:128`. So tenant isolation today is row-level filtering, not database-level.

### How migrations are discovered

- Filesystem discovery, one directory, numeric-prefix order: `src/db/migrate.ts:62-86` (`readdirSync` of `src/db/migrations`, `MIGRATION_FILENAME` regex at `src/db/migrate.ts:24`, comparator at `src/db/migrate.ts:46-55`).
- 37 migration files (`001_core.ts` … `037_mfa_totp_factor.ts`) in `src/db/migrations/`.
- One `Migrator` against one handle, guarded by a `BEGIN IMMEDIATE` cross-process lock: `src/db/migrate.ts:177-240` (lock at `src/db/migrate.ts:193-204`), with a stale-migration fail-fast (`src/db/migrate.ts:100-143`).
- Generated schema artifacts are derived from that one migration chain: `scripts/generate-schema-manifest.ts:25-26` → `src/db/schema-manifest.ts` (gate `scripts/check-db-schemas.ts:60`), and the golden fixture asserts a single 275-table schema (`src/db/consolidated-schema-equivalence.test.ts:86`).

### Cross-DB assumptions that a split would break

1. **Foreign keys live inside one file.** `assets.owner_id` → `users.id` (`src/db/migrations/007_generation_assets.ts:81`), `asset_links.asset_id` → `assets.id` (`src/db/migrations/007_generation_assets.ts:59`). SQLite FKs cannot cross files, so every domain split converts an enforced FK into an application-level invariant.
2. **`asset_links` is polymorphic.** `entity_type` + `entity_id` are free-form text with no FK (`src/db/migrations/007_generation_assets.ts:60-61`), so an asset can point at a chat, a character, or an NPC. There is no way to know which file holds the target row.
3. **FTS is bound to the messages table.** `messages_fts` is an FTS5 virtual table with insert/update/delete triggers on `messages` (`src/db/migrations/005_chat.ts:759-825`), and the search query joins `messages_fts` to `messages` (`src/search/providers/messages.ts:144-148`). Moving `messages` out of the file removes both the triggers and the join.
4. **One connection per transaction.** The dialect drives a single `bun:sqlite` connection, so a second `BEGIN` fails and an outer query during an open transaction deadlocks (`src/db/transaction.ts:14-18`, same constraint restated at `src/federation/peer-keys.ts:127-128`). Cross-file atomicity would need `ATTACH` + careful ordering.
5. **No `ATTACH` exists anywhere in the codebase.** A grep for `ATTACH` across `src/`, `packages/`, and `scripts/` on `dev` returns exactly one unrelated hit (a JS event-listener comment in `src/test-utils/capture-warnings.test.ts:11`). There is no precedent to copy.
6. **Backups are one file.** `VACUUM INTO` snapshot of the single live file (`src/db/backup-restore.ts:173`, `scripts/backup-sqlite.ts:51`), restore replaces that one file (`src/db/backup-restore.ts:47-49`), validation compares one source DB's tables and row counts (`scripts/validate-backup-restore.ts:47-63`), and reinit archives only `db`/`-wal`/`-shm` (`src/db/reinit.ts:29-31`). A multi-file layout needs a defined snapshot unit and a matching restore unit.
7. **Generated schema artifacts assume one schema.** `src/db/schema-manifest.ts` and the 275-table golden fixture (`src/db/consolidated-schema-equivalence.test.ts:86`) describe a single consolidated schema; a split needs one manifest (or per-file manifests) and a new golden fixture.
8. **Federation mesh tables sit in the same file.** `mesh_peers`, `mesh_outbox`, `mesh_dek_exports` and friends are ordinary tables (`src/db/migrations/008_mesh_federation.ts:14-107`) — a "users" shard and a "federation" shard would be arbitrary.

## Blockers that make live sharding non-trivial today

1. Cross-file referential integrity is not expressible: FKs (`src/db/migrations/007_generation_assets.ts:81`) and polymorphic links (`src/db/migrations/007_generation_assets.ts:60-61`) both assume one file.
2. Full-text search assumes `messages` and `messages_fts` co-reside (`src/db/migrations/005_chat.ts:759-825`).
3. Transaction atomicity assumes one connection (`src/db/transaction.ts:14-18`).
4. The migration + generated-artifact pipeline assumes one chain and one schema (`src/db/migrate.ts:62-86`, `src/db/consolidated-schema-equivalence.test.ts:86`).
5. The backup/restore unit is one file (`src/db/backup-restore.ts:173`, `scripts/validate-backup-restore.ts:47-63`).
6. There is no `ATTACH` precedent to copy, and the existing epic explicitly ruled `ATTACH` in the request hot path out (`epic-db-growth-tiered-storage.md:31`).
7. The growth premise is unmeasured: the ranking behind every tiered-storage claim cites a scout report that is not in the repo (`epic-db-growth-tiered-storage.md:37`; `TASK-db-growth-measurement-baseline.md:13`). Slicing decisions taken before measurement would be taken on an unverified premise.

## Candidate strategies

**A. Tiered storage (one writable hot DB + cold archive files).** Keep exactly one writable file; move cold rows to per-domain archive files and read them back via on-demand `ATTACH`. Preserves every assumption in the list above except per-archive-file migration drift. Already has an epic (`epic-db-growth-tiered-storage.md`) and build tickets. Cost: archival job + archive-side migration application + backup coverage for archive files.

**B. Hot/cold read split (in-memory read layer over the same DB).** The DB stays the single source of truth and remains one file; a bounded in-memory layer serves reads. No FK, FTS, transaction, migration, or backup change at all. Design already exists (`epic-db-cold-storage-high-perf.md`) and is explicitly gated on a measured read bottleneck. Cost: invalidation correctness, per-user cache scoping.

**C. Domain-sharded writable DBs (multi-Kysely routing).** One file per domain (`messages.db`, `assets.db`, `users.db`, …) with a routing layer. Breaks blockers 1–7 above: FKs become application invariants, FTS needs a per-file index, transactions lose atomicity, migrations must run per file, backups need a cross-file snapshot unit, and the generated schema artifacts need a per-file manifest. Also multiplies write-lock domains but multiplies process-level complexity. Cost: L — this is the build the operator explicitly deferred, and the existing epic already rejected it (`epic-db-growth-tiered-storage.md:30`).

## Recommended first slice

**Strategy A, gated on measurement, with C explicitly deferred.** Order:

1. Land the measurement baseline first (`TASK-db-growth-measurement-baseline.md`) — per-table bytes and row counts on a real populated DB. Every slicing decision below depends on it; the current ranking is an unverified citation (`epic-db-growth-tiered-storage.md:37`).
2. Then build the tiered-storage slice the epic already sequences first — cold message archival to `archive-messages.db` (`TASK-cold-message-archival-to-archive-db-file.md`), which keeps one writable file and therefore keeps FK/FTS/transaction/migration/backup semantics intact.
3. Only if measurement shows a specific read bottleneck that A cannot relieve, evaluate Strategy B (`epic-db-cold-storage-high-perf.md`) — it is the cheapest of the remaining options because it does not split the file.
4. Strategy C stays out of 1.0.0. If the operator ever wants it, it needs its own epic, its own migration/backup/artifact design, and its own build tickets — not this ticket.

The multi-instance federation leg is deliberately **separate**: this ticket scopes local DB slicing only. Instance-level federation and cross-instance sync stay with `epic-instance-federation.md` and `epic-multi-instance-reconciliation.md`.

## Non-Goals

- No implementation: no migration, no schema change, no config knob, no `src/` change in this ticket.
- No new runtime DB file, no `ATTACH` in a request path, no multi-Kysely routing, no per-file encryption (`epic-db-growth-tiered-storage.md:30-31`).
- No reuse or amendment of the archival ticket — it stays the single concrete tiered-storage slice.
- No ticket-index / giwt shard work — that is `TASK-split-ticket-index-before-1-0-0.md` and lives in the giwt repo.
- No federation or cross-instance sync scope.
- No new epic file: this ticket binds to `epic-db-growth-tiered-storage.md`; if the operator later splits a dedicated sharding epic, this document is its seed.

## Acceptance Criteria

- [ ] Current-state summary cites file:line for the DB open path, the path source, per-instance vs per-tenant separation, migration discovery, and each cross-DB assumption (this document, `## Current state`).
- [ ] At least three candidate strategies with trade-offs, and one recommended first slice with an explicit ordering (`## Candidate strategies`, `## Recommended first slice`).
- [ ] Explicit non-goals listed, including that Strategy C (writable domain shards) is not in 1.0.0 (`## Non-Goals`).
- [ ] Non-duplicate of `TASK-cold-message-archival-to-archive-db-file.md` and `TASK-db-growth-measurement-baseline.md` — stated in `**Context:**` and honoured by adding no build ticket here.
- [ ] Epic link present (`epic-db-growth-tiered-storage.md`); federation epics named as out of scope.
- [ ] Size recorded as S (scoping document) with the build cost called out as L for Strategy C.
- [ ] No `src/`, config, migration, or generated-artifact change accompanies this ticket.

## Related

- `epic-db-growth-tiered-storage.md` — the owning epic (tiered-storage strategy, rejected-sharding rationale)
- `epic-db-cold-storage-high-perf.md` — Strategy B (hot/cold read layer)
- `epic-instance-federation.md`, `epic-multi-instance-reconciliation.md` — separate federation scope
- `TASK-cold-message-archival-to-archive-db-file.md` — the archival build slice (not a duplicate)
- `TASK-db-growth-measurement-baseline.md` — the measurement that must land first
- `TASK-split-ticket-index-before-1-0-0.md` — the recorded upstream gate (giwt shard support, plan tooling, not the runtime DB)
