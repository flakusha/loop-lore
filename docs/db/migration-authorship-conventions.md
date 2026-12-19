<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Migration Authorship Conventions

Conventions for writing migrations under `src/db/migrations/`. Policy
owner: `src/db/migrations/README.md` (mechanics) and `docs/spec/migrations.md`
(schema source of truth). This doc covers identity, numbering, compaction and
authorship.

## Filename is the identity

Kysely records applied migrations by **name only** — `kysely_migration` is
keyed by the filename, with no checksum. Consequences:

- The filename *is* the migration's identity. `043_pending_messages.ts` is the
  same migration forever, whatever its content later becomes.
- `src/db/migrate.ts` runs `assertMigrationsNotStale`, which fails fast when an
  applied migration name no longer exists on disk. Renaming or deleting an
  applied file breaks every existing database.
- Editing the body of an already-applied file diverges silently: the migration
  is recorded as applied but the new SQL never runs. Only the current
  *unshipped* HEAD migration may be edited.

## Numbering

- Next number = **max existing numeric prefix + 1**. Read the live directory
  (`src/db/migrations/`) — the numbering is not recorded anywhere else, and
  parallel branches can land migrations concurrently.
- Three digits, zero-padded: `NNN_description.ts`.
- Never renumber, rename or delete an applied migration. Schema behavior
  changes only through a new forward migration.

## Compaction (squashing)

Compaction replaces a migration chain with a squashed baseline. It is allowed
only when an explicit migration plan accompanies it:

- A new squashed baseline file is added; the retired files are removed only as
  part of the same plan, with the removal recorded in the plan.
- Compaction is a pre-release operation. The S2 compaction (122 files →
  `001_core.ts` … `014_support_singletons.ts`) was approved under an explicit
  operator plan (`.plan/epics/epic-db-migration-compaction.md`) with no signed
  release tag and no deployed database to upgrade.
- After the first signed release tag, append-only applies verbatim. Local
  databases are then disposable: export → `db:reinit` → import.
- Compaction must keep the final schema identical — same `sqlite_master` dump,
  same per-table `table_info`/`foreign_key_list`, and byte-stable regenerated
  artifacts.

## Authorship and ownership

- One migration file per change, owned by the ticket that introduces it. The
  file's header comment names the owning ticket and states what the migration
  does — this is how a reader traces a schema column back to its request.
- A ticket that changes the schema owns the migration, the regenerated
  artifacts (`db:sync-types`, `db:sync-manifest`), and the migration tests.
  Derived artifacts are never hand-edited.
- `up` and `down` are both exported by every migration file, so a migration can
  be rolled back in isolation.
- Migrations are authored inline in the Kysely DSL (one `ADD COLUMN` /
  `DROP COLUMN` per `alterTable` statement — SQLite has no multi-column
  ALTER). Helpers, loops and imported fragments are silently dropped by the
  text-parsing generators, so raw `sql` carries indexes, triggers and FTS
  virtual tables.

## After any migration change

```bash
bun run db:sync-types && bun run db:sync-manifest
bun run schemas:check
bun test src/db/migrations.test.ts src/db/migration-roundtrip.test.ts
```

## Related

- `src/db/migrations/README.md` — live layout and agent workflow.
- `docs/spec/migrations.md` — schema source of truth and regeneration chain.
- `.plan/epics/epic-db-migration-compaction.md` — the approved compaction plan.