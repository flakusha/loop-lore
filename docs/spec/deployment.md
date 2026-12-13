<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Deployment & ACID Guarantees

## Overview

The only operational database backend is SQLite (bun:sqlite via Kysely, WAL mode, single instance). A Postgres backend (remote, multi-instance) is **planned, not operational** — until a Postgres dialect/driver lands, the runtime ignores an unsupported `db.type` and boots on SQLite regardless (see `validateDatabaseSafety()` in `packages/core/src/config/load/safety.ts`, re-exported by `src/config/load/safety.ts`). The comparisons below record design intent for both backends so the target guarantees stay visible.

The backend is selected via `type` in `src/config/sections/database.ts`. The config loader enforces safety guards (`validateDatabaseSafety()` in `src/config/load/safety.ts`) that reject unsafe combinations at startup.

## ACID Guarantees by Backend

| Property             | SQLite (WAL, single instance)             | Postgres (remote, multi-instance) — planned      |
| -------------------- | ----------------------------------------- | ------------------------------------------------ |
| Atomicity            | ✅ per transaction                        | ✅ per transaction                               |
| Consistency          | ✅ (FK/CHECK enforced)                    | ✅ (FK/CHECK + richer constraints)               |
| Isolation            | ✅ (WAL: readers + 1 writer)              | ✅ MVCC (snapshot isolation, concurrent writers) |
| Durability           | ✅ (fsync on commit; WAL checkpoint)      | ✅ (fsync + replication-safe with managed PG)    |
| Concurrent writers   | ❌ serializes to 1 writer                 | ✅ many writers, row-level locks                 |
| Multi-container safe | ❌ locking breaks over NFS/shared volumes | ✅ designed for networked access                 |
| Migration leadership | N/A (single instance)                     | 🔜 planned via `pg_advisory_lock` (Epic 26)      |
| Recommended for      | A, B (only operational backend)           | C, D, E (planned)                                |

**Consequence:** Topologies D/E are Postgres-only and therefore **planned, not operational** — the runtime opens SQLite only, so multi-instance topologies cannot run until the Postgres backend lands. SQLite is correct only for A/B. `row_version` gives row-level optimistic concurrency on either backend once Phase 2 enforces it.

## Write-Path Notes

### `row_version` Optimistic Concurrency

`row_version` columns exist on core tables (`users`, `actors`, `messages`, `personas`, `world_states`, `chat_participants`, `actor_memories`) as an optimistic-concurrency anchor.

**Status: Planned (Phase 2).** The write path does not yet enforce `row_version`. When enforced, the pattern will be:

```sql
UPDATE … WHERE id = ? AND row_version = ?
```

A zero-row result indicates a stale write — the row was modified by another transaction since the reader fetched it. The route handler will return `409 Conflict` (error envelope) on version mismatch.

**Planned enforcement scope:** High-contention tables first — `messages`, `chat_participants`, `actor_memories`, `world_states`. Other tables follow as needed.

**Conflict resolution:** Reject-only (`409`) for v1. No last-write-wins toggle.

### Transaction Boundaries

- **SQLite (WAL):** Single writer at a time. Readers do not block writers (WAL mode). Transactions are serializable by file lock.
- **Postgres (planned, not operational):** MVCC snapshot isolation. Concurrent writers proceed with row-level locks. Deadlocks possible under high contention — `pg_advisory_lock` for migration leadership is planned (Epic 26).

### Multi-Container Safety

SQLite file-locking is unsafe over network filesystems (NFS, EFS, shared container volumes). The config loader (`packages/core/src/config/load/safety.ts`) rejects `type=sqlite` when `INSTANCE_COUNT > 1`; `UNSAFE_SQLITE_MULTIINSTANCE=true` does not lift this guard — it also aborts startup when SQLite is configured. Postgres is designed for networked access and, once its backend lands, will be the safe choice for multi-container deployments (until then, one SQLite instance per database file is the only supported shape).

## Backend Selection Guidance

| Topology | ID | Backend | Instances | Safe? |
| -------- | -- | ------- | --------- | ----- |
| Local solo | A | SQLite | 1 (Bun process) | ✅ |
| Single container / binary | B | SQLite | 1 | ✅ |
| Docker Compose | C | SQLite (`app_data` volume) | 1 app + Caddy | ✅ |
| Reverse proxy + N app | D | Postgres (planned) | N app + 1 PG (or pooler) | 🔜 planned |
| Kubernetes | E | Postgres (StatefulSet or managed) — planned | N replicas + Ingress | 🔜 planned |

**Hard rule:** Topologies D and E are reserved for the planned `type=postgres` backend and cannot run today — the runtime opens SQLite only (`src/db/index.ts`, `bun:sqlite`). SQLite is single-writer — valid only for A/B. Mixing SQLite + N instances is rejected at startup by `validateDatabaseSafety()`.

**Network filesystem warning:** When SQLite WAL path is on a network filesystem (NFS/EFS/etc.), the server logs a warning. Once the Postgres backend lands it will be the right choice for networked storage; until then, keep SQLite on local disk.

## Related Specs

- [`docs/spec/build-deploy.md`](./build-deploy.md) — build process, Docker, deployment options
- [`docs/spec/architecture.md`](./architecture.md) — system layers, data layer abstraction
- [`docs/spec/data-integrity-acid.md`](./data-integrity-acid.md) — data integrity specification
- [`docs/spec/multi-instance-reconciliation.md`](./multi-instance-reconciliation.md) — migration leadership, drift detection
- [`docs/spec/db-versioning.md`](./db-versioning.md) — content versioning, migrations

## Epics

- `.plan/epics/epic-data-integrity-acid.md` — backend guards, `row_version` enforcement, ACID matrix
- `.plan/epics/epic-deployment-topologies.md` — topology definitions, Docker/K8s packaging
- `.plan/epics/epic-multi-instance-reconciliation.md` — advisory locks, schema drift
