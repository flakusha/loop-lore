<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Recommendations

## Schema Design

- Every entity with lifecycle states gets a `StateDef` + `StateMachine` in its enum file
- Composite states (status × visibility) validated via `CompositeValidator`
- Prefer `TEXT` columns with string enums over `INTEGER` magic constants
- JSON blob columns OK for flexible settings; typed fields for queryable data
- Distinguish lifecycle state (use state machine) from intrinsic properties (use boolean if truly singular) and orthogonal flags (use boolean if independent axes)

## Code Structure

- One class/feature per file; `<200` lines preferred; `index.ts` exports public API
- Feature family grouped in `src/<name>/` with `service.ts | controller.ts | types.ts`
- Avoid circular imports — import from `enums.ts` barrel, never sibling feature modules
- **Options-object parameters** — functions with 3+ _positional_ params take a single destructured object (`function fn({a, b, c, d?})`) over positional args (`function fn(a, b, c, d?)`). Benefits: named at call site, optional without placeholders, auto-declared variable names inside function, extensible without breaking callers. Reported (not blocking) by the local ESLint rule `local/options-object-params` at `warn` over `src/**/*.ts` + `src/**/*.js`; see `eslint.config.mjs` and `src/eslint-rules/options-object-params.mjs`. It counts only `Identifier` / `ArrayPattern` params (unwrapping defaults), so an existing destructured options object is excluded from the count, a `...rest` is also excluded from the count (a function with 3+ other positional params is still flagged), a TS `this` param and TS parameter properties are fully exempt; signatures with no body (overloads, `declare`, `abstract`, interface/type call signatures) are skipped. A function is also exempt when a type annotation already pins its arity, so converting it would break assignability rather than fix anything — that is, when it is directly assigned to a declared-typed `const` (`const f: Fn = (a, b, c) => ...`), or when it is a method of an object literal bound by a declared-typed `const` / returned directly by a function carrying a return-type annotation. Class members are never exempt by this route (`MethodDefinition` / `PropertyDefinition` parents do not match), so ordinary class methods are still reported. The cost of that exemption is that adding a 4th parameter to an already-typed callback slot is no longer surfaced by this rule; such a change lands on the interface or type alias, and `tsc` rejects any implementor that did not follow it.

## Error Handling

- Controllers: try/catch → proper HTTP (200/201/204/400/401/403/404/422/500/501)
- Services: throw typed errors (`NotFoundError`, `ValidationError`)
- Pipeline: `compose([errorBoundary, authenticate], handler)` wraps all routes

## State Machine Patterns

- Framework: `StateDef<S>` + `createMachine(def)` → `StateMachine<S>` in `src/db/state.ts`
- Define state machines in `src/db/enums-*.ts` alongside the enum they govern
- Every `StateDef` specifies: `values`, `initial`, `transitions` (valid moves), `terminal` (absorbing states)
- Multi-axis state validated via `CompositeValidator` (e.g., message status × visibility)
- Non-terminal states: `sending`, `partial` (system auto-transitions)
- Terminal states: `confirmed`, `failed`, `rejected`, `cancelled` (wait user action)
- Retry/continue always flows through `partial` — single re-entry point
- Never add `is_*` booleans to encode state axes; extend the enum instead
- Example: lore entries use `enabled INTEGER` — should become `status TEXT` with `LoreEntryStatus { enabled, disabled, archived }` (lifecycle) while keeping `selective`, `case_sensitive`, `constant` as booleans (orthogonal flags)
- Guard transitions at the service boundary: read current status, call `machine.canTransition(from, to)`, return early on invalid moves rather than throwing deep in the DB layer. See `SyntheticGenerator.transitionStatus` + `syntheticDataStatusMachine` in `src/db/enums-story/synthetic.ts` and `src/story/synthetic/generator/status.ts` (generated → validated → approved/rejected → archived).
- Test: every state transition, every terminal state, every composite pair

### State Machine Application Points

Apply `StateDef` + `StateMachine` to any entity with lifecycle states:

| Entity              | Current Pattern                                                                   | Recommended State Machine                                  |
| ------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Generation attempts | `GenerationStatus` enum (pending→processing→streaming→completed/failed/cancelled) | Already has enum; add `StateDef` for transition validation |
| Messages            | `MessageStatus` + `MessageVisibility` (composite)                                 | `CompositeValidator` for status×visibility pairs           |
| Quests              | `QuestStatus` (active→completed/failed/abandoned)                                 | `StateDef` with terminal states                            |
| Synthetic data      | `SyntheticDataStatus` (generated→validated→approved/rejected→archived)            | ✅ Already wired via `syntheticDataStatusMachine`          |
| Plugin lifecycle    | `enabledMap` in registry (boolean toggle)                                         | Consider `PluginStatus { active, disabled, error }`        |
| World events        | Implicit state in `WorldEvent` processing                                         | Low priority — events are fire-and-forget                  |

## DB Access

- Kysely queries always use bind parameters (never string interpolation)
- Kysely Migrator for schema changes; migration = source of truth
- Test assertions against raw SQL inserts to catch migration drift

### Schema changes (migration workflow)

- Migrations are top-level files in `src/db/migrations/NNN_name.ts`, each
  exporting `up(db)`/`down(db)`, auto-discovered by filename.
- **Append a new top-level migration** for shipped schema changes (next number =
  max existing numeric prefix + 1). Only extend an unshipped HEAD migration when
  that is the intended local workflow.
- Shipped migrations are append-only — never delete, rename, or renumber one.
  Do not create side directories for migration ordering (there is no `parts/`
  layout).
- Prefer `boolToEnum`/`batchBoolToEnum` (from `src/db/migration-helpers.ts`)
  for boolean → text-enum conversions over raw `ALTER TABLE`; they are
  transactional and log non-0/1 values instead of coercing silently.
- One `ADD COLUMN` / `DROP COLUMN` per `alterTable` statement (SQLite
  limitation).
- When a new text-enum column needs a typed generated schema, map it in
  `src/db/column-types.ts` (`COLUMN_TYPE_OVERRIDES`).
- After any migration add/edit: `bun run db:sync-types && bun run
  db:sync-manifest`, then `bun run schemas:check` (regenerates
  `schema-*.ts`, `schema.ts`, `schema-manifest.ts`, `insert-helpers.ts`,
  `db-schemas.ts` — never hand-edit these).
- Verify `bun test src/db/migrations.test.ts src/db/migration-roundtrip.test.ts`
  (full chain + up→down→up roundtrip) before declaring done.

## Discriminated Unions for State Modeling

Use tagged unions instead of optional properties when an entity can be in one of several distinct states:

```ts
// ❌ Bad — "impossible states" (loading + error + data all true)
interface RequestState {
  loading?: boolean;
  error?: Error;
  data?: User[];
}

// ✅ Good — exactly one state at a time
type RequestState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; data: User[] }
  | { status: "error"; error: Error };
```

- Discriminator must be a common property with literal type (`status`, `type`, `kind`)
- TypeScript narrows automatically on `switch (state.status)` or `if (state.status === "success")`
- Each variant carries only the data relevant to that state
- Apply to: API responses, UI states, generation pipeline steps, event types

## Exhaustiveness Checking

Ensure all cases are handled in `switch` over discriminated unions or enums:

```ts
function assertNever(value: never,): never {
  throw new Error(`Unhandled case: ${JSON.stringify(value,)}`,);
}

function handleStatus(status: GenerationStatus,): string {
  switch (status) {
    case GenerationStatus.Pending:
      return "waiting";
    case GenerationStatus.Processing:
      return "active";
    case GenerationStatus.Streaming:
      return "active";
    case GenerationStatus.Completed:
      return "done";
    case GenerationStatus.Failed:
      return "error";
    case GenerationStatus.Cancelled:
      return "aborted";
    default:
      return assertNever(status,); // Compile error if new case added
  }
}
```

- `assertNever` lives in `src/utils.ts` — use it in switches over enum/union when you want explicit exhaustiveness
- No `@typescript-eslint/switch-exhaustiveness-check` rule is currently configured in `eslint.config.mjs`/oxlint config; exhaustiveness is a convention unless that rule is added
- Catches missing cases at compile time where used, not by lint enforcement today
- Apply to: all `switch` on `GenerationStatus`, `MessageStatus`, `QuestStatus`, `ChatMode`, etc.

## Branded Types for ID Safety

Prevent primitive obsession — mixing up `userId`, `chatId`, `actorId` (all `string`):

```ts
type Brand<Base, Tag> = Base & { readonly __brand: Tag };

type UserId = Brand<string, "UserId">;
type ChatId = Brand<string, "ChatId">;
type ActorId = Brand<string, "ActorId">;

function getUser(id: UserId): Promise<User> { ... }

const userId = "usr_123" as UserId;
const chatId = "chat_456" as ChatId;
getUser(userId);  // ✅ ok
getUser(chatId);  // ❌ compile error
```

- Add `src/utils/brands.ts` with common branded ID types
- Use factory functions to create branded values from raw strings
- Apply to: route params (`/api/users/:id`), DB foreign keys, cross-service IDs
- Especially valuable when IDs pass through multiple layers (route → service → DB)

## Result Type Pattern

The codebase already uses `JsonResult<T>` — extend this pattern to all fallible operations:

```ts
type Result<T, E = Error,> =
  | { ok: true; value: T }
  | { ok: false; error: E };

// Usage in services
function parseConfig(raw: string,): Result<Config, string> {
  const parsed = safeJsonParse<Config>(raw,);
  if (!parsed.ok) { return { ok: false, error: "Invalid config JSON", }; }
  // ... validate fields
  return { ok: true, value: parsed.value, };
}

// Caller checks .ok — never throws
const config = parseConfig(dbRow.settings,);
if (!config.ok) { return jsonError({ message: config.error, status: 400, },); }
// config.value is fully typed
```

- `safeJsonParse`, `safeJsonStringify`, `jsonParseOr` already follow this pattern
- Extend to: config validation, asset metadata parsing, LLM response parsing
- Reserve exceptions for truly exceptional situations (DB connection lost, OOM)
- Expected failures (validation, parsing, auth) → Result type

## Safe helpers and ESLint enforcement (current)

- Prefer existing safe helpers over ad-hoc parsing/fetch/buffer code. Check `src/utils.ts` and `packages/core/src/utils/` before adding new helpers.
- JSON: `safeJsonParse`, `jsonParseOr`, `safeResponseJson`, `safeJsonStringify`, `jsonStringifyOr`, `parseJsonList`, `isJsonString` (`packages/core/src/utils/safe-json.ts`, exported via `src/utils.ts`).
- Fetch: `safeFetch` / `safeFetchWithRetry` (+ `readTextCapped` in `packages/core/src/utils/safe-fetch`; `safeResponseJson` reads response bodies via a capped read path). Prefer these over bare `fetch`.
- Buffers/base64/strings: `safeFromBase64` / `safeFromBase64Url` / `mustFromBase64*` / `safeToBase64`, `safeFromString` / `mustFromString`, `safeFromUint8Array` / `mustFromUint8Array`, `safeCompress` / `safeDecompress` (`packages/core/src/utils/safe-buffer`). `normalizeMaxSize` normalizes byte caps (NaN/Infinity/non-positive fall back).
- Numbers/URLs: `safeParseInt` / `parseIntOr` / `strictParseInt`, `safeParseFloat` / `parseFloatOr` / `strictParseFloat` (`packages/core/src/utils/parse-number.ts`); URL validation helpers in `packages/core/src/utils/url-validation.ts`.
- ESLint enforces (see `eslint.config.mjs`): no bare `JSON.parse`/`JSON.stringify`, no `Promise.all` (prefer `Promise.allSettled` or sequential await), no bare `fetch`, no `btoa`/`atob`, no bare `parseInt`/`parseFloat`, no `Date.parse`, no `new Date(...)` with args (except allowed now/epoch forms per rule), and no `Buffer.from(string literal)` passed to `safeFromUint8Array`/`mustFromUint8Array` (use `safeFromString`/`mustFromString`). Some utility/test/generated/script files have scoped exemptions in `eslint.config.mjs`.
- Asset-bugfix-wave note (read-only comparison, not landed on dev): it adds `readTextCapped` (`packages/core/src/utils/safe-fetch/read-text-capped.ts`, also exported from `safe-fetch/fetch.ts`) and uses it for bounded response-body reads; it also adds `normalizeMaxSize` in safe-buffer constants and applies it across safe-buffer/safe-fetch paths. No `eslint.config.mjs` / `src/eslint-rules/` changes in that worktree.

## Async Hygiene

- Always `await` promises or `.catch()` explicitly
- No bare `.then()` waterfalls — `async/await` only
- Timeout all external calls (LLM, file uploads) with `AbortController`

## Allocation & Performance

- Chained `.map().filter().reduce()` allocates intermediate arrays (k·n memory). Use single `for..of` pass or single `.reduce()` for hot paths
- Pre-allocate result buffers when size is known: `new Array(len)` instead of repeated push
- In-place mutation (`.sort()`, `.splice()`, direct index assignment) preferred over creating new arrays for same-collection transforms
- Exception: readability wins for small/non-hot-path data (&lt;100 items, non-critical path) — keep chains legible

## Structured Logging

- Always use `getLogger()` from `src/logger/` — never `console.*` in production paths
- Create module-scoped children: `const log = getLogger().child({ module: "my-module" })`
- Log levels: `log.error(msg, error?)` for failures, `log.warn(msg, meta?)` for non-fatal, `log.info(msg, meta?)` for lifecycle events
- Fire-and-forget promises MUST have `.catch((err) => log.warn("description", err))` — never empty `.catch(() => {})`
- IIFE logging inside object literals: `(() => { const r = safeJsonStringify(x); if (!r.ok) { log.error("serialize failed", r.error); return null; } return r.value; })()`

## Input Validation Checklist (every new route handler)

- Required path params: check `typeof` + truthy before use
- Body destructuring: validate string enums against `Set(Object.values(Enum))` before casting
- Optional params: validate with `typeof param !== "undefined" && typeof param !== "string"` (or appropriate type)
- `parseBody()`: already returns `Response` on error — check `if (body instanceof Response) return body`
- `parsePagination()`: handles NaN/negative internally — use directly
- Ownership: verify `resource.created_by === userId` on every GET/PUT/DELETE by ID

## Safe JSON IIFE Pattern

When building DB row values that include serialized JSON:

```ts
settings: (() => { const r = safeJsonStringify(data); return r.ok ? r.value : "{}"; })(),
```

- Always provide a safe fallback (`"{}"`, `"[]"`, `null`)
- Log on failure: `if (!r.ok) { log.error("msg", r.error); return fallback; }`
- Never use bare `JSON.stringify()` in routes, services, or story modules

## LLM Generation

- Status tracked in `generation_attempts` table, not on message
- Message status reflects persistence + delivery, not generation pipeline
- `CancelReason` enum covers all abort causes (user, repetition, policy, limit, timeout, error)

## Testing

- Prefer raw SQL inserts in tests over fixtures (catches migration drift)
- Test edge states: every composite state pair, every transition
- `bun test` with Jest-compatible assertions

## Acceptance Criteria (every ticket)

AC are the contract the implementer is measured against and the reviewer checks.
`giwt ticket` emits a three-line skeleton (`Implementation complete` / `Tests passing` /
`Documentation updated`) — that is a **placeholder**, never a finished AC. Every ticket
replaces it before it is picked up.

### Required categories

Omit a category only when it genuinely cannot apply, and say why in the ticket.

| Prefix                      | Covers                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `**Behaviour:**`            | Observable outcomes, not wiring. User/API-visible effects.                                                                     |
| `**Tests:**`                | The specific named tests. For a bug, the failing-before case.                                                                  |
| `**Edge cases:**`           | Empty, malformed, oversized, unicode, zero-length, truncated, magic-bytes-vs-extension, idempotent re-invocation.              |
| `**Concurrency / TOCTOU:**` | Every check-then-act window, and the race between a guarded event and its own trigger.                                         |
| `**Security:**`             | Ownership/authz, injection, path traversal, SSRF, resource exhaustion, secret leakage, trust boundaries, fail-closed defaults. |
| `**Regressions:**`          | Adjacent paths that must not change — named test files.                                                                        |
| `**Repo gates:**`           | `bun run check` plus the suite names that must stay green.                                                                     |

### Rules

1. **Behaviour, not wiring.** "Added a column" is not AC. "A generated image links to its
   provenance row and the row is retrievable by `asset_id`" is.
2. **A bug fix names the failing-before case.** e.g. "liveness requires an actual 2xx; 404/500
   reported dead" — plus a regression test kept after the fix.
3. **Every read-modify-write or probe-then-act path names its TOCTOU.** State what makes the two
   steps atomic (unique index, compare-and-set, reservation key) and what bounds the TTL.
4. **Every trust boundary names its check** — ownership, consent, clearance, allowlist — asserted
   _before_ the side effect, not only before the final write.
5. **Every claim is either verified or marked.** A source fact cites `file:line`. An unverified
   external claim carries `**[INFERENCE]**` or a stated verification command. Never paste a claim
   from another doc without re-checking it.
6. **Delete over pin.** An AC already satisfied by shipped code is dropped, not re-pinned. New AC
   only for what this change changes.
7. **No tautologies.** `bun run check` green is required; "code exists", "is non-empty",
   "does not throw", "tests exist" are not AC.
8. **State Current State as a table.** When a ticket audits an existing module, mark rows
   `[OK]` / `[FAIL]` / `absent` with `file:line`. It makes the gap self-evident and stops the
   audit being re-run from scratch next session.

## Documentation

- Avoid embedding quantitative metrics (token counts, percentages, benchmark numbers) in `.agents/` docs
- Metrics go stale when code changes; they're never updated reliably
- Describe behavior qualitatively — "compresses aggressively" not "saves 46%"
- If metrics must appear, source them from automated CI output, not hand-maintained

## Agent References (this directory)

- `.agents/references/banned-patterns.md` — anti-patterns to reject in code review
- `.agents/references/recommendations.md` — preferred approaches to adopt
- `docs/meta/pattern-divergence.md` — quantified divergence audit (refresh per release)
- Loaded via AGENTS.md `cat` includes or skill `context_files` refs
- One-page each, concrete examples, project-specific

## Factory Pattern (preferred over separate interface + class)

### Problem

Separate `interface X { ... }` + `class XImpl implements X { ... }` forces:

- Duplicate imports at every call site (interface + constructor)
- Interface drift from implementation over time
- Extra maintenance surface (2 identifiers, 2 declarations)

### Solution: Factory function with inferred type

```ts
// ✅ Factory — single export, zero interface
export function createTaskRunner(db: Kysely<DB>, config: RunnerConfig,) {
  const queue: string[] = [];

  async function run(taskId: string,): Promise<Result> {
    // ...
  }

  function cancel(taskId: string,): void {
    // ...
  }

  return { run, cancel, };
}

export type TaskRunner = ReturnType<typeof createTaskRunner>;
```

Call site imports one thing, gets full type:

```ts
import { createTaskRunner, type TaskRunner, } from "./task-runner";

const runner = createTaskRunner(db, config,);
const result = await runner.run("task-1",);
```

### Type inference: `ReturnType<typeof createXxx>`

```ts
// Consumer — no interface import needed
import { type Kysely, } from "kysely";
import { createWidget, type Widget, } from "./widget";

function handle(widget: Widget,): void {
  console.log(widget.label,);
}
```

### When to use (service/feature modules)

- Aggregate services with internal state (`GameMasterService` is candidate)
- Feature modules where single consumer exists
- Composables with multiple internal deps
- Any class that has exactly one implementation and no need for polymorphism

### When NOT to use (keep `interface` + `implements`)

- Polymorphic contracts with multiple implementations — keep `Logger`/`LLMProvider`/`Transport` interfaces
- Error classes — must extend `Error`
- Value objects / DTOs — plain interfaces are appropriate
- Cross-cutting contracts shared by 3+ implementations

### Existing codebase patterns

- `transport/factory.ts` — `createProtocol()` returns inferred handler
- `logger/index.ts` — `createLogger()` returns module-level singleton factory
- `middleware/rate-limit.ts` — `createRateLimiter()` factory
- `routes/entity-routes.ts` — `createEntityRoutes()` returns dispatch object
- `db/state.ts` — `createMachine()` returns state machine object
- `story/game-master.ts` — class candidate for factory refactor (single implementation, no polymorphic contract)
