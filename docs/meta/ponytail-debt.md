<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Ponytail Debt Ledger

> Tracked ledger of deliberate `ponytail:` shortcuts in `src/`, `packages/`, `scripts/` and `native/`.
> Each marker names what was simplified and the ceiling/trigger to revisit it. Snapshot scanned from dev base `f973875be` (2027-01-01); regenerate after large refactors rather than hand-editing line numbers.

**Total:** 207 markers across 185 files; 60 tagged `no-trigger` (heuristic: comment text names no revisit trigger, so these are most at risk of silently rotting).

## By area

| Area | Markers | Files |
| ---- | ------- | ----- |
| `src/generation` | 27 | 25 |
| `src/frontend` | 13 | 13 |
| `scripts` | 12 | 8 |
| `src/harness` | 11 | 10 |
| `src/integrations` | 11 | 11 |
| `scripts/check` | 10 | 8 |
| `packages/core` | 9 | 9 |
| `src/routes` | 9 | 9 |
| `src/models` | 8 | 7 |
| `src/rpg` | 8 | 8 |
| `src/assistant` | 7 | 7 |
| `src/rag` | 7 | 5 |
| `src/llm` | 6 | 4 |
| `src/memory` | 6 | 4 |
| `src/chat` | 5 | 5 |
| `src/resource` | 5 | 3 |
| `src/services` | 5 | 5 |
| `src/characters` | 4 | 3 |
| `packages/assets` | 3 | 3 |
| `src/agent` | 3 | 3 |
| `src/autonomy` | 3 | 3 |
| `src/db` | 3 | 3 |
| `src/server` | 3 | 3 |
| `src/test-utils` | 3 | 2 |
| `native/loop-lore-egui` | 2 | 1 |
| `packages/plugins` | 2 | 2 |
| `src/agents` | 2 | 1 |
| `src/federation` | 2 | 2 |
| `src/projects` | 2 | 2 |
| `src/regex` | 2 | 2 |
| `src/remote-media` | 2 | 2 |
| `src/story` | 2 | 2 |
| `scripts/fe-be-harmonization` | 1 | 1 |
| `src/auth` | 1 | 1 |
| `src/cron` | 1 | 1 |
| `src/honeypot` | 1 | 1 |
| `src/locations` | 1 | 1 |
| `src/middleware` | 1 | 1 |
| `src/search` | 1 | 1 |
| `src/seeding` | 1 | 1 |
| `src/tui` | 1 | 1 |
| `src/utils` | 1 | 1 |

## Full ledger

### native/loop-lore-egui

- `native/loop-lore-egui/src/app.rs:29` — one server grid page (200) of decoded thumbnails; add LRU with visible-cell pinning if long-scroll galleries re-fetch noticeably.
- `native/loop-lore-egui/src/app.rs:1493` — labels directly, no wrapper — bottom_up + scope/vertical don't allocate space. Add when we need a real popup overlay.

### packages/assets

- `packages/assets/src/assets/service/find-similar.ts:146` — one linear scan per query - fine while an owner's asset count is small; move to a BK-tree or an int column of the 64 bits if it grows.
- `packages/assets/src/image-edit/routes.ts:255` — reuse the shipped validators; attention/bypass/mute are operator decisions and deliberately not request fields here. Today's callers carry LoRA as a params.loras STRING ("path:strength,..."), parsed leniently at runtime. Parse it here so the preflight can gate it: the boundary is STRICT (out-of-range strength -> 400) while the runtime template build stays LENIENT (parser-dropped entries are silently skipped, unchanged). Empty/whitespace/absent strings parse to [] and the gate stays silent, matching prior behavior.
- `packages/assets/src/image-edit/templates/builtin/txt2img.ts:32` — ComfyUI's LATENT_SCALE_FACTOR is 8, so align to 8 (not 64). Decision: reject off-grid sizes rather than snap — silently changing a requested size produces a different image. UIs may snap before sending. `no-trigger`

### packages/core

- `packages/core/src/config/load/first-boot-migrate.ts:71` — two boots that both loaded the legacy file keep its secrets in memory; only the rename winner migrates. Unique secrets under that race need an O_EXCL claim on the SOURCE — add if observed in practice.
- `packages/core/src/config/load/first-boot.ts:249` — lstat/unlink is racy, but only a stub older than the threshold (so no live publisher owns it) qualifies; add a dev/ino guard if a suspended publisher ever proves realistic.
- `packages/core/src/config/sections/mcp.ts:11` — argv head only (no quoted-token parsing); add a shell-token parser if a stdio executable ever needs spaces or a Windows path.
- `packages/core/src/config/state-backup.ts:54` — lstat/unlink is racy, but only a legacy stub older than the threshold qualifies; add a dev/ino guard if a suspended snapshot ever proves realistic.
- `packages/core/src/native/loader.ts:177` — assumes the fixed monorepo depth when no override is set; loader.test.ts pins the Cargo.toml marker so a future move fails the test instead of silently probing a package-local target/.
- `packages/core/src/native/zstd.ts:113` — Bun.zstdDecompressSync has no max-output option, so the bound is checked after allocation - the native path above caps before allocating.
- `packages/core/src/utils/content-hash.ts:20` — 32-bit — a collision merges two distinct facts into one prompt block; move to 64-bit if entry counts ever reach thousands.
- `packages/core/src/utils/safe-fetch/fetch.ts:222` — tolerate headerless Response fakes in unit stubs. `no-trigger`
- `packages/core/src/utils/safe-regexp.ts:24` — FIFO cap on cached stateless compiled RegExps; LRU if churn matters.

### packages/plugins

- `packages/plugins/core/mcp-bridge/plugin.ts:91` — allSettled so one broken transport cannot skip the others. `no-trigger`
- `packages/plugins/src/plugins/config-store.ts:84` — top-level string values only; add a deep walk when a plugin nests secrets.

### scripts

- `scripts/backup-sqlite.ts:10` — repo-local scratch, resolved from the script dir because cron/systemd run these with an arbitrary cwd. Set BACKUP_DIR for durable/operator storage. `no-trigger`
- `scripts/build-workflow-api.ts:223` — UI saves carry a literal attention string; per-class map if more appear.
- `scripts/build-workflow-api.ts:247` — operator export carries an unwired ImageCompare node; drop it here only. Upgrade to a per-graph dead-node allowlist if another appears.
- `scripts/check-frontend-banned-patterns.ts:102` — paren counting is fooled by parens inside string literals; a real parse earns its keep only if this bucket is promoted to a blocking gate.
- `scripts/check-frontend-banned-patterns.ts:121` — brace counting is fooled by braces inside string literals, so a `try` opened inside a template string can mask later lines in that file. Acceptable for an advisory reporter; revisit only if this gate is enforced.
- `scripts/generate-db-types.ts:567` — return the generated id so FK chains in tests can resolve the parent row without an extra SELECT; honor opts.id when supplied (and strip it from opts so the spread does not override our local var). Tables without an `id` column (e.g. resource_quota_counters keyed by resource_id) cannot mint one: inserting `id` would fail and returning the minted value would hand back a row key that was never stored. Return the table's own primary key instead.
- `scripts/generate-db-types.ts:574` — keyless-junction tables (message_search_tokens has no PK at all) have nothing meaningful to hand back — void, not a first-param echo that callers mistake for a row key. `no-trigger`
- `scripts/generate-openapi.ts:26` — booting `v1Routes` leaves a live handle on the event loop, so the process never exits on its own (observed: SIGTERM at 300s with the spec already written). `db.destroy()` does not clear it and importing the barrel alone is clean, so the handle appears during `.use()`. Explicit exit after the write rather than bisecting the offending plugin; revisit only if the spec ever has to be generated twice in one process.
- `scripts/generate-schema-fuzz.ts:374` — importing the schema modules (and, via their transitive imports, 416 route modules) leaves open handles on the event loop, so the process never exits on its own (observed: hung until killed at the gate's 900s timeout, with the work already done). `discoverSchemas()` itself takes ~1s; the hang is entirely the wait to exit. Explicit exit after the write and the final log, rather than bisecting the offending module; revisit only if the generator ever has to run twice in one process.
- `scripts/validate-backup-restore.ts:9` — repo-local scratch, resolved from the script dir because cron/systemd run these with an arbitrary cwd. Set BACKUP_DIR/VALIDATION_DIR for operator paths. `no-trigger`
- `scripts/vendor-built.ts:4` — cohesive pin-validation + staged-swap module; 302 code lines, split if a second concern joins it.
- `scripts/vendor-built.ts:30` — one ceiling for the archive and each declared member (1 GiB); raise only when a real prebuilt pin legitimately exceeds it.

### scripts/check

- `scripts/check/gate-timeout.mjs:160` — these are wall-clock budgets, not measured quantiles. A host that legitimately needs longer raises CHECK_GATE_TIMEOUT_MS once instead of widening this table gate by gate.
- `scripts/check/parallel/gate-table.mjs:312` — the set is open-ended; add a gate here when it is proven to drift from concurrent merges faster than the branch can finalize. The failure is still visible in the report as ADVISORY, so the signal is not lost — it just does not block.
- `scripts/check/parallel/gates-scope.mjs:11` — ceiling — narrowing is a PATH rule, not an import graph. A change to a shared type can newly violate a typed lint rule in a file the diff never touched, and that file is not re-linted. The bias is deliberate (a slower gate is merely slow; a wrong narrowing is a false green) and the escape hatch is `--gates "lint - eslint"` without `--diff-base`, which is the full run. `no-trigger`
- `scripts/check/parallel/gates.mjs:76` — one runner-level per-test budget for every chunk — 3x Bun's 5 s default absorbs co-scheduled lanes; real I/O failures stay fixed at their injected seams, never masked by a raised timeout. `no-trigger`
- `scripts/check/parallel/gates.mjs:358` — ceiling — "confined to the harness" is a path-prefix rule, not an import graph. It cannot tell whether an `src/` change breaks a spec, so ANY changed non-spec, non-e2e file falls back to the FULL suite; so does a deleted or renamed spec (git reports the destination alone, so the old path is invisible and its spec is simply gone), and so does a spec that no longer exists on disk. That bias is deliberate: a wrong narrowing is a FALSE GREEN, and a slow browser gate is merely slow. The win is the common case — a branch that only edits browser specs. Any richer mapping (a real import graph, coverage-driven spec selection) would need the suite to run once to build, which is the thing this builder exists to avoid.
- `scripts/check/parallel/nonblocking.mjs:116` — single summary note — one note per check run, not per target. Add per-target detail only if count is small to keep report bounded.
- `scripts/check/parallel/report.mjs:215` — PASS stays output-free for every gate except the coverage table — the one report field operators actually ask for. The table is small; dumping all 60 passing outputs is not. `no-trigger`
- `scripts/check/parallel/runner.mjs:36` — 4 is measured-safe, not measured-optimal. Two concurrent worktrees each at JOBS=4 (~19 GiB) plus one worktree's cold eslint (~19 GB) and its serialized coverage/e2e gates fit the 52.3 GiB available; three concurrent finalizations on heavy gates is the shape that has NOT been re-measured. Pass --jobs N to take that on explicitly. `no-trigger`
- `scripts/check/parallel/runner.mjs:80` — ceiling — on a host where the issue CLI is *permanently* unreachable the plan gates never gate .plan/ drift. The skip is printed on every run and recorded in the report, so it is visible rather than silent. Fail closed once upstream giwt returns a distinct exit code for "cannot evaluate" (BUG-giwt-plan-gates-report-112-phantom-actionable-issues-when-th).
- `scripts/check/test-suite-cache.mjs:60` — Optique's greedy passThrough() absorbs unknown pre-`--` flags and `--help`; the terminator split keeps runScript strict on known flags. Upgrade: an Optique primitive capturing only after `--`.

### scripts/fe-be-harmonization

- `scripts/fe-be-harmonization/be-routes.ts:52` — file-scoped heuristic; per-call param shadowing not modeled. `no-trigger`

### src/agent

- `src/agent/api/check.ts:128` — progress is monotonic but not time-weighted — the runner prints no gate count until its final summary. Swap in real fractions if per-gate timing is ever needed.
- `src/agent/api/queue.ts:112` — the shared lease is held only through admission; holding it across the spawn needs a release hook in agent/api/worktree.ts.
- `src/agent/api/tasks.ts:39` — local mirror of the pinned giwt status-vocab; import it if this route ever needs the full alias/fixup logic as a runtime dependency.

### src/agents

- `src/agents/skills/loader.ts:5` — version snapshot/diff/rollback stay beside the loader per ticket AC; split into versions.ts if version features grow.
- `src/agents/skills/loader.ts:308` — line-multiset diff (no ordering or hunks); add an LCS patch when callers need real hunks.

### src/assistant

- `src/assistant/guard/sandbox.ts:21` — `memoryMb` is declared but not enforced — Bun has no ResourceLimits; enforce via a worker-side DB RPC layer if per-call memory isolation ever matters. The timeout IS enforced.
- `src/assistant/prompt/sections/lore-activation.ts:288` — allocates one Set, one Map and one array per contested group, per turn - noise at lorebook sizes; revisit when a world's lorebook exceeds ~1000 rows (the lore load query has no LIMIT).
- `src/assistant/prompt/sections/lore.ts:210` — one shallow row copy per admitted row to carry the matched-key count, so the admission pass stays independent of the DB row type - the load query is capped at prompt.loreMaxCandidates, keeping the copy bounded. `no-trigger`
- `src/assistant/prompt/sections/memories-helpers.ts:46` — chat-wide counter; add per-branch counters if branches diverge.
- `src/assistant/prompt/sections/memories.ts:227` — message count stands in for a turn; use the assembler's canonical turn counter when it supplies one.
- `src/assistant/prompt/sections/plugin-prompt.ts:62` — no per-interceptor timeout; only trusted core/local plugins may register, so a hung handler is the same risk as a hung section. Add a Promise.race timeout with the worker bridge when community interceptors are allowed.
- `src/assistant/prompt/template-render.ts:274` — summary stays empty until the prompt lane threads CompactResult.summary pre-substitution (compactor runs post-assembly in prepare-generation); duplicate-recap suppression deferred with it.

### src/auth

- `src/auth/password.ts:46` — one process-cached dummy hash for login timing equalisation; per-process is enough because verify cost depends only on params.

### src/autonomy

- `src/autonomy/dispatch/workflow-dag-dispatch.ts:26` — no governor call here — add a per-task consume if task bodies turn out to be uniformly expensive and unaccounted for.
- `src/autonomy/governor/cache.ts:11` — per-process in-memory cache; a multi-instance deploy would need a shared store (Redis/etc.) or a much shorter TTL.
- `src/autonomy/rng.ts:12` — no snapshot/replay subsystem by design. Persisted state (`world_simulation_state` + `autonomy_budget`) is the commit point; a replay harness can re-derive any tick from seed + tickIndex, so snapshotting RNG state would add machinery nothing reads.

### src/characters

- `src/characters/normalizers/agnai.ts:53` — the `wpp`/`sbf`/`boostyle` kinds render as plain `key: value` lines instead of their bracket syntax - the values survive, the cosmetic syntax does not; restore the upstream renderer if those kinds show up in the wild.
- `src/characters/services/personality-service/utility-scorer.ts:66` — avoid `-0` from negating zero — `Object.is(-0, 0)` is false, which fails `expect(w.cautious).toBe(0)` style assertions on neutral profiles. Negation of `0` produces `-0` in JS; conditional keeps it `0`. `no-trigger`
- `src/characters/services/personality-service/utility-scorer.ts:92` — `Defend` is intentionally absent — the 6 reaction kinds (chat \| wait \| do_other \| flee \| attack \| ignore) model stimulus reactions, not combat-action selection. Defend lives in the action-parser verb enum (src/regex/action-parser.ts) and is routed through the affordance matrix, not the utility scorer. `no-trigger`
- `src/characters/sources/rate-limiter.ts:14` — state is in-memory and per-instance — limits are not shared across processes. Upgrade path: move bucket/circuit/cache counters to a shared store (e.g. Redis or the DB) when multiple server instances call the same provider.

### src/chat

- `src/chat/proactive/annotations.ts:55` — insertion-order (oldest-first) eviction in createAnnotation caps the in-memory store; upgrade to DB persistence (or a default TTL) when note/quest volume or durability beyond process lifetime matters.
- `src/chat/service/branch-merge.ts:46` — 2000-node ceiling bounds the subtree BFS; a chat deeper than this is not a real chat. Exhaustion REJECTS the merge (see `exclusiveSubtree`) instead of truncating — raise deliberately.
- `src/chat/service/crud/create.ts:88` — undefined omits the column so the DB default applies; only the chat importer passes an explicit timestamp. `no-trigger`
- `src/chat/service/crud/turn-skip.ts:118` — in-process only — two server processes can still both insert. Add a UNIQUE index on (chat_id, actor_id, idempotency_key) if that deployment shape ever matters.
- `src/chat/service/read.ts:126` — 100k rows of index walk is the accepted ceiling — revisit only if a chat legitimately grows past it and the contract gains a cursor.

### src/cron

- `src/cron/dag/store.ts:50` — loads the whole table. Filter by a workflow/run column if edges ever need to be scoped to one run rather than all of them.

### src/db

- `src/db/migrations/017_plugin_state_origin_key.ts:50` — down collapses same-name rows to one; core wins, then oldest. `no-trigger`
- `src/db/migrations/027_user_worktree_grants.ts:9` — one active grant per user (raw partial UNIQUE index); an expired-but-unrevoked row still occupies that slot, so revocation is explicit before re-grant. Upgrade to per-(user,ref) grants with ref-based selection when multi-worktree assignment is requested.
- `src/db/reinit-archive.test.ts:196` — don't snapshot absolute paths — just sanity check the suffix. `no-trigger`

### src/federation

- `src/federation/gossip-service.ts:124` — removed seeds/trusted origins leave their table rows until the TTL sweep evicts them — PeerTable has no remove; the hot-reload case that matters (additions) applies on the next poll.
- `src/federation/peer-dispatch.ts:154` — peer-health opens its circuit after 3 consecutive failures and uses a fixed 10s cooldown, so the advertised Retry-After is logged but NOT honored. Upgrade: expose a duration-aware trip from peer-health.

### src/frontend

- `src/frontend/alpine/admin-resources.ts:107` — one mutation lock; split per-row if concurrent probes matter.
- `src/frontend/alpine/app.ts:110` — stylesheet link disabled flags are DOM-level; kept. `no-trigger`
- `src/frontend/alpine/character-sources.ts:52` — single page-level timers (one search box, one countdown) — per-component maps only if this page ever hosts multiple searches.
- `src/frontend/alpine/chat-actions/impersonation.ts:110` — legacy role/name resolution only while userId is empty (loadUserInfo races chat boot). `no-trigger`
- `src/frontend/alpine/chat-actions/media-variants.ts:105` — variant pick + last prompt are session-only (reset on reload); persist when a per-message backend field exists (e.g. a messages meta variant index + last image prompt) - no field/convention today, and no speculative schema migration for this.
- `src/frontend/alpine/chat-drafts.ts:15` — local-only drafts, server sync if multi-device demand.
- `src/frontend/alpine/chat-settings/persona.ts:98` — owner-role fallback only while userId is empty (loadUserInfo races chat boot). `no-trigger`
- `src/frontend/alpine/composer-pre-send/send-gate.ts:39` — ceiling — these fields are NOT yet populated on `ChatState`. Wiring `turnOrder` / `turnStrategy` / `userActorId` / `currentActorIdForTurn` / `isPaused` into the reactive `ChatState` aggregate is a follow-up scope change. `no-trigger`
- `src/frontend/alpine/fractal-tree-render.ts:23` — loop routes are treated as linear — ETA stops at the last stop. `no-trigger`
- `src/frontend/alpine/notifications.ts:184` — badge DOM reflects unseen counts; no Alpine store for per-chat unseen counts, kept. `no-trigger`
- `src/frontend/alpine/slash-autocomplete.ts:16` — regex requires `[a-z][a-z0-9_-]*` so a bare `/` triggers the popover with the full list (matching command-palette behavior). Upgrade path: switch to the registry's full metadata (description, role hint) when the candidate row needs more than the name.
- `src/frontend/alpine/slash-query.ts:116` — O(n·m) scan over the ~50-command registry; index it if the list grows 10x.
- `src/frontend/alpine/store-schema.test.ts:88` — simulate the browser bundle by stripping `process`. Without this guard the dev-mode check throws ReferenceError at module init via src/frontend/stores/index.ts:38 — kills the e2e context. Cast to an optional-process shape so `delete` is legal under strict TS.

### src/generation

- `src/generation/asset-pipeline.ts:15` — prompt-only glue; when cascade auto-gen wants full provider fan-out, extend with a provider-dispatch stage.
- `src/generation/audio/engine.ts:48` — no cached probe or capability off registers nothing, so the local/ComfyUI resolution order stays byte-identical.
- `src/generation/audio/providers/honkbox-stt.ts:205` — subtitles are a separate honkbox route, not a second pipeline. `no-trigger`
- `src/generation/audio/providers/local.ts:9` — hand-rolled lowpass/brown-noise/heuristic crackles — a real sample library is the upgrade path if textures need to sound better.
- `src/generation/audio/providers/openrouter-tts.ts:116` — envelope already JSON-parsed by safeFetch; same trust as the old safeJsonParse cast, one named const. `no-trigger`
- `src/generation/auto-gen/context-pruning.ts:165` — critical path still loads all rows for exact JS scoring; replicate scoring in SQL only if profiling shows it matters.
- `src/generation/blender-glb-persistence.ts:82` — createAsset still takes a Buffer, so the staged GLB is read once here; add a streaming store seam if models outgrow the byte cap.
- `src/generation/cancellation-tracker/persistence.ts:116` — chain-mock DBs resolve execute() to undefined; real Kysely returns UpdateResult[]. Treat a missing result as won so mock-DB callers keep their existing contract. `no-trigger`
- `src/generation/honkbox-blender-dispatch.ts:238` — no /jobs snapshot recovery here, unlike the image ingest - a dropped frame surfaces as no-model-artifact; add the reconcile pass when the route needs the same gap cover.
- `src/generation/honkbox-blender-dispatch.ts:288` — one artifact per dispatch; add multi-artifact ingest when the route carries an explicit artifact-selection contract.
- `src/generation/image-gen-route.ts:384` — the honkbox path owns only the asset rows; avatar binding and chat-background extras stay on the local inline path for now. `no-trigger`
- `src/generation/ivss/assembly.ts:322` — shipped assemble graph consumes one {{input_image}}; first clip only `no-trigger`
- `src/generation/local-blender-backend.ts:173` — encrypted inputs need a chat key the route does not carry yet; add a chatKey option when the route has one.
- `src/generation/model-acquisition/direct-download.ts:277` — reopen once for signed-URL expiry (e.g. HB 403 mid-stream)
- `src/generation/model-acquisition/huggingbay-source.ts:4` — resolve+download-plan is fetched per openFile; cache only if multi-file Hugging Bay downloads become a real hot path (they're rare and the JSON is tiny).
- `src/generation/model-acquisition/modelscope-source.ts:4` — ModelScope's repo-files API truncates at 3000 entries with no cursor; add pagination only if a repo that large becomes a real target.
- `src/generation/model-acquisition/openface-source.ts:4` — one manifest read per plan; add caching only if repeated OpenFace lookups become a real hot path.
- `src/generation/model-acquisition/service.ts:23` — the job registry is in-memory, so a restart forgets jobs (a honkbox job keeps running upstream and is visible on the honkbox panel); persist it only if operators need cross-restart progress.
- `src/generation/quality/metadata.ts:46` — hard cap on persisted sections per message (about 64 short rows); storage stays bounded. Raise only alongside a retention policy.
- `src/generation/repetition-detector/streaming.ts:36` — tail bounded to 2x windowSize — n-gram gaps beyond windowSize are ignored anyway; counts are window-local, add a streaming fingerprint ledger if cross-window counts ever matter.
- `src/generation/routing/provider-pricing.ts:26` — fixed 0.7/0.3 split until per-response input/output/cache token splits are captured per (provider, model) — then weight by the observed split instead.
- `src/generation/routing/task-signal.ts:108` — per-script bucketing, not BPE - combining marks, ZWJ emoji sequences and rare-char byte splits are approximated; upgrade path is a real per-family tokenizer behind this same seam if error misleads prognosis.
- `src/generation/summary-checkpoint.ts:45` — hard cap matching the extractive summarizer's own MAX, so a stored checkpoint never exceeds what the ephemeral summary would have been; raise only alongside a retention policy.
- `src/generation/workflow-library/seed-parameters.ts:163` — an operator who deliberately emptied a prompt input gets it re-bound on the next seed — upgrade path is a seeded-row fingerprint so only rows byte-identical to a previous seed refresh wholesale.
- `src/generation/workflow-selection.ts:191` — an empty supported list means "no shipped catalogue for this use case" (audio workflows are operator-supplied), not "nothing allowed" — honour the stored id and let the loader/provider surface a typed error instead of silently running a default, the way getWorkflowCatalog keeps an explicit id.
- `src/generation/workflow-selection.ts:223` — no validity recheck — an explicit id survives rejection so the loader can surface a typed error instead of silently running a default. `no-trigger`
- `src/generation/workflow-substitutor.ts:386` — stock-graph fallbacks; real values come from request options (scheduler) and discovered enums. `simple` ships with every ComfyUI. `no-trigger`

### src/harness

- `src/harness/ast-grep-cli.ts:146` — stateless CLI only — no cross-file reference graph; write gating is caller-supplied and the executor owns any real side effects. `no-trigger`
- `src/harness/ast-grep-executor.ts:64` — one child per query — no process pool; add one only if spawn cost is measured.
- `src/harness/external-tools-spawn.ts:143` — scoped env replaces the server env; no merge — add one only if a caller needs inherited provider keys.
- `src/harness/instance-registry.ts:11` — lazy safe default is a 10-minute idle TTL with cap 2; eviction is driven by acquire()/sweep(), no background timer. Add a timer/scheduler/daemon only if measured memory pressure demands proactive eviction.
- `src/harness/jsonl-rotation.ts:325` — sidecar is advisory and best-effort; a torn entry makes the reader fall back to its bounded tail scan (parseExecIndex rejects drift). `no-trigger`
- `src/harness/mcp-instance-adapter.ts:17` — API-level embedding is deferred — add it only if MCP cannot expose a required capability. All side effects are injected: nothing spawns a process, opens a socket or starts a timer.
- `src/harness/query.ts:11` — when a valid `executions.idx` sidecar exists, the window starts at the record {@link MAX_LINES} from the end instead of {@link READ_WINDOW_BYTES} from the end. Rotated gzip shards are read newest-first through the same bounds (hot tail + shards form one logical log), so results stay identical before and after rotation. A SQLite mirror remains a non-goal.
- `src/harness/run-context.ts:12` — cache is never invalidated mid-process. A long-lived dev server that switches branches keeps logging the boot branch; re-read on a `git index` mtime watch if that provenance ever needs to be exact.
- `src/harness/tool-registry-data.ts:29` — static VENDOR declarations only — no discovery/install; add a real dependency-tier resolver when a third vendored tool arrives.
- `src/harness/web-tools.ts:119` — an unset config env would let an SDK upgrade inherit process.env; the configured env is passed verbatim by operator trust — scrubbing would drop search credentials.
- `src/harness/web-tools.ts:171` — re-reads the config file per call — hot-reload friendly; cache it if web_search calls ever get hot.

### src/honeypot

- `src/honeypot/decoy-listener.ts:231` — content-length only; a chunked sender can stream past this, but the handler never reads the body, so no bytes are buffered here. `no-trigger`

### src/integrations

- `src/integrations/acp/agent-server.ts:491` — stdio has no composed human-decision channel. The optional hook lets a caller supply one; without it the agent fails closed with "decline" instead of inventing a user answer. Upgrade path: compose the Studio elicitation UI into `elicit`.
- `src/integrations/harness/dispatch.ts:275` — a no-op UPDATE is the lock primitive; give it a dedicated advisory row if role writes ever leave SQLite.
- `src/integrations/harness/env-scrub.ts:22` — an explicit name list, not a suffix convention — no regex, so third-party keys such as ANTHROPIC_API_KEY survive. Ceiling: a NEW loop-lore secret added to env-map.ts must be added here too; dynamically-named provider keys are not statically enumerable and are out of scope. `no-trigger`
- `src/integrations/harness/harness-auth-scope.ts:16` — filename-safe profile segments instead of hashed ids — ceiling: on a case-insensitive filesystem, names differing only in case collide. `no-trigger`
- `src/integrations/harness/harness-task-class.ts:29` — two fixed floors mirror characteristics.ts (DEFAULT_MIN_CONFIDENCE and DEFAULT_MIN_SAMPLES). That module does not export them and widening it is outside this lane. Add a shared exported constant when a third consumer needs them.
- `src/integrations/harness/permission-policy.ts:138` — the secret-basename deny sits immediately before auto-allow so an in-sandbox env.yaml / *.pem still needs a human decision. The resolved recheck catches an in-root symlink alias or a `..` path that lands back on a secret while carrying a benign raw basename.
- `src/integrations/harness/profile-crud.ts:43` — the section validator requires a non-empty argv; drafts borrow a transient in-memory sentinel that is never persisted or returned. Upgrade when validateAcpProfiles gains a draft-aware mode.
- `src/integrations/harness/repo-access/principal-scope.ts:452` — no shareability/ownership store exists yet (worktree-scope.ts: 217-221), so an assigned worktree is the only explicit user/agent scope and the service tier is trusted to keep within tree/. Upgrade path: consult the approvals store before admitting a cross-user worktree.
- `src/integrations/honkbox/artifacts.ts:279` — one private temp dir per artifact, removed by the caller after createAsset copies the bytes into the asset store; no caller path accepted.
- `src/integrations/honkbox/result-ingest.ts:620` — createAsset still takes a Buffer, so the staged file is read once here; add a streaming store seam when GLBs outgrow the byte cap.
- `src/integrations/lsp/prompt.ts:13` — naive char cap, not token-aware; per-language chunking if prompts bloat.

### src/llm

- `src/llm/concurrency-limiter.ts:10` — single-process; no cross-process coordination. Per-provider caps live on a `Map<string, ConcurrencyLimiter>` keyed by provider name. `no-trigger`
- `src/llm/index.ts:6` — surfaces only the public surface; helpers stay internal. `no-trigger`
- `src/llm/priority-queue.ts:10` — in-process only, no persistence. Add DB-backed queue when restart-survival matters.
- `src/llm/resource-manager.ts:19` — in-process, no persistence, no fairness across processes. Add DB-backed queue + cross-instance coordination when restart-survival or multi-node scheduling matters.
- `src/llm/resource-manager.ts:159` — a never-settling req.run() keeps this drain pending forever (runTimeoutMs frees only the slot); add a bounded drain deadline only by changing the forget contract — operator decision.
- `src/llm/resource-manager.ts:316` — shared slot accounting; add per-provider slot ownership if slot-vs-drain coupling becomes a problem.

### src/locations

- `src/locations/hop-validation.ts:23` — the placement carve-out keeps first placement — the only way an actor gets an initial position through these paths — working. Closing it needs a dedicated placement route, since `PUT /npc-navigation/.../state` already writes `location_id` unvalidated.

### src/memory

- `src/memory/embeddings.ts:265` — truncates in fetch order; rank-then-slice if candidate sets routinely exceed the cap
- `src/memory/embeddings.ts:325` — truncates in fetch order; rank-then-slice if candidate sets routinely exceed the cap
- `src/memory/injection/history.ts:14` — 200-row scan; page by (created_at, id) if a chat can exceed it.
- `src/memory/injection/history.ts:293` — filter in SQL so a busy instance's 200 newest rows cannot hide this chat's history from the cooldown. `no-trigger`
- `src/memory/purge.ts:227` — CASE keeps the shared clamp in the one writer both touches route through; a second function would drift again. `no-trigger`
- `src/memory/shareability.ts:188` — legacy null shareability uses DEFAULT_CONFIG (no block/trust); strict mode would deny null when a chat opts in.

### src/middleware

- `src/middleware/csrf.ts:85` — one process-wide value — one TLS config per process today. `no-trigger`

### src/models

- `src/models/fit-lookup.ts:14` — substring match; exact provider↔catalog identity map when provider catalogs standardize on a shared model identity.
- `src/models/fit-lookup.ts:40` — detect once per process; restart on hardware change.
- `src/models/free-to-paid-alias.ts:272` — fixed window; add an admin knob if operators need to tune it.
- `src/models/global-score.ts:13` — substring match; exact provider↔board identity map when provider catalogs standardize on a shared model identity.
- `src/models/grading-shadow.ts:214` — DB identity columns are NOT NULL; "" means unspecified, never an invented identity. `no-trigger`
- `src/models/news-triage.ts:47` — monotonic counter before the random tail — `freshSnapshot` orders by version desc, so same-millisecond actions must sort by action order, not by UUID coin flip. `no-trigger`
- `src/models/news.ts:44` — static list; admin-editable feed registry when admins actually ask for custom feeds.
- `src/models/reaction-grade.ts:80` — instance scope key; per-install identity when the instance-id convention lands.

### src/projects

- `src/projects/instance-enrol.ts:149` — three single statements (conditional update, insert-or-nothing, re-read/retry once) instead of a transaction — SQLite serializes writers, so a concurrent enrol only re-reads as a conflict or a bindable NULL row.
- `src/projects/project-probe.ts:35` — alias-keyed in-memory cache with oldest-entry eviction at the cap; per-project single-flight only if duplicate probes measurably hurt.

### src/rag

- `src/rag/extract-retention.ts:19` — fixed constants until the F4 config section lands (sibling lane owns the rag-extract knobs); defaults are the round-3 P2 pins.
- `src/rag/ingest/extract.ts:16` — crash leftovers under rag-extract are swept by the F8 cron (24 h TTL pinned), not here — this module only guarantees finally-cleanup on the handled paths.
- `src/rag/ingest/extract.ts:19` — the OCR page cap below is the synthesis OCR-budget pin for v1; the budget split detail stays open at design time, so this is a fixed constant, not config.
- `src/rag/ingest/extract.ts:134` — Bun.spawn has no setsid/detached option, so there is no portable process-group kill (kill(-pid) is ESRCH: the child is not a group leader). A grandchild inheriting the stdout pipe therefore cannot be killed from here; cancelling our readers instead bounds rejection to the deadline rather than pipe EOF. Orphaned grandchildren exit on their own; real poppler/tesseract are single-process, so this ceiling is stub-binary only. `no-trigger`
- `src/rag/ingest/ingest.test.ts:335` — no countingDb.destroy() - its dialect closes the shared fixture connection later tests in this file still use.
- `src/rag/ingest/ingest.ts:228` — chunked transactions can leave partial chunks behind; the document never reaches "ready", and the next ingest of this source replaces it wholesale. Mark it failed (best effort) for visibility. `no-trigger`
- `src/rag/retrieve/vector.ts:28` — exact scan capped at 20k rows (chunk-id order is hash-derived, so the window is an arbitrary-but-stable subset); raise the cap or add an ANN index when corpora outgrow it.

### src/regex

- `src/regex/action-parser.test.ts:44` — `VERB[key]` is typed as the literal union `Verb`, but `key.toLowerCase()` widens to `string`; assert both via `String()` so the comparison typechecks without losing the equality check. `no-trigger`
- `src/regex/safe-exec.ts:65` — Bun regex timeout isn't exposed to JS yet. If a runtime lands a pattern-level abort path, thread it through here. Add when Bun ships it.

### src/remote-media

- `src/remote-media/room/room-core.ts:7` — single-process ceiling — rooms live in this process only; upgrade is Redis/pubsub fan-out plus an SFU (LiveKit) when mesh participant caps or multi-instance hosting matter. No persistence, no presence expiry.
- `src/remote-media/room/signaling.ts:159` — audit via structured logger only (no DB row until persistence lane); fields are ids/flags only — never credentials or SDP.

### src/resource

- `src/resource/backup-scheduler.ts:54` — process-local singleflight — serializes backup+prune so concurrent triggers never race on name/partial-file/prune (single-instance app; no cross-process lock). `no-trigger`
- `src/resource/backup-scheduler.ts:79` — one snapshot is always retained; a bad config never prunes all. `no-trigger`
- `src/resource/backup-scheduler.ts:334` — a future remote trigger must add its own server-side // permission check (admin.system) before calling this function; endpoint // obscurity is not a control.
- `src/resource/external-storage.ts:276` — in-process mutex, not a distributed lock — correct for the // single-writer sqlite hosts this module targets; revisit for multi-node.
- `src/resource/recovery.ts:54` — O(n log n) sort per resource, fine for browser backup counts. `no-trigger`

### src/routes

- `src/routes/admin/honkbox-models.ts:341` — in-memory seen-set lost on restart (one extra rescan per done download after a restart); persist it only if rescan cost ever matters.
- `src/routes/auth/account-delivery.ts:42` — one fail-closed arm per future provider; split into per-channel modules with real transports when the first provider lands.
- `src/routes/auth/login.ts:197` — stateless redirect; mint a real session once a persisted auto-generated JWT secret exists.
- `src/routes/auth/shared.ts:51` — do not introduce a Redis dependency preemptively; the single-process deploy is the documented invariant. `no-trigger`
- `src/routes/auth/verify.ts:181` — no step-up session-row write; the JWT is the claim carrier (sessions rows hold only the revocation pointer + expiry) — elevation dies with the session and re-verify re-mints. `no-trigger`
- `src/routes/chats/list.ts:191` — final `id ASC` tie-break makes SQL pagination deterministic where the old JS stable sort only inherited unspecified DB scan order on ties. `no-trigger`
- `src/routes/messages/create.ts:44` — no server-side JWT-user → worktree assignment exists here, so `user` principals stay fail-closed; only the server-minted `internal-service` kind takes the resolver's trusted branch. Upgrade by reading a server-side assignment in the auth derive, never a body.
- `src/routes/rag-query.ts:271` — the retriever is batch-only today, so the SSE transport carries one results event then done — no token streaming exists to forward. Upgrade path: stream fusion candidates if they ever stream.
- `src/routes/worlds/map-zone-routes.ts:114` — owner gate runs in beforeHandle, outside the write tx; moving it inside only matters if mid-request role demotions also need serialising.

### src/rpg

- `src/rpg/level/award.ts:108` — fixed bound, not backoff — CAS losers recompute from a fresh row in microseconds `no-trigger`
- `src/rpg/npc-navigation/service/movement.ts:121` — clock is not pinned here. `moveToLocation` is reached only from the HTTP route (an explicit user command), never from processMovementTick, so it cannot affect tick reproducibility. Thread a nowMs through the route body if that ever changes.
- `src/rpg/npc-navigation/tick-driver.ts:132` — per-tick Bernoulli drop. Equivalent for NPC lockstep prevention to per-NPC sampling when many NPCs share the tick.
- `src/rpg/seduction/service/attempt.coverage.test.ts:562` — pins the LevelService pipeline-success half (settle.ts 81-88). An rpg_xp opt-in world routes the mirror through awardXpToActor, which lands on the shared ledger with the same source/amount as the raw path. `no-trigger`
- `src/rpg/seduction/service/skills.ts:19` — fixed bound, not backoff `no-trigger`
- `src/rpg/service/battles/social.ts:113` — keptIdx fallback 0 — rollDice always keeps a rolled die. `no-trigger`
- `src/rpg/world-discovery/trade.ts:37` — world-wide trade volume, not per-party. A party earns its own ledger when epic-economy-trading introduces one; until then the count is a world figure repeated on every event, and a consumer that needs per-party economics gets a follow-up migration, not a second table in this ticket.
- `src/rpg/world-location-traits/service/world-traits.ts:38` — the service enum is wider than the generated DB enum; the column is plain text, so the insert is sound. Unify the enums to drop the cast. `no-trigger`

### src/search

- `src/search/suggest.ts:250` — 30 s TTL instead of invalidation hooks on every rename path — a renamed value can linger in a popover for up to 30 s. `no-trigger`

### src/seeding

- `src/seeding/worlds.ts:170` — field mapping mirrors `importLorebook` (actor table) and the world-import bundle mapping (world_lore_entries); `importLorebook` itself only writes `actor_lore_entries`, so a world variant is required. Unify if/when a shared lore-row builder is extracted.

### src/server

- `src/server/combined-ws.ts:20` — terminal's 960s ceiling wins over the room gateway's 120s; give room sockets their own idle timer only if idle rooms matter.
- `src/server/request-heuristics.ts:95` — fixed weights; recalibrate only with observed false-positive data. `no-trigger`
- `src/server/watchdog/boot.ts:60` — env-only opt-in; add a config-schema field when operators need file-based enablement.

### src/services

- `src/services/affordance/lookup.ts:70` — full cross-product is checked at test time; this is the source of truth. `no-trigger`
- `src/services/agency/bdi-nightly.ts:11` — bdi-nightly runs sequential per-actor; parallelise after cost governor supports per-actor budgets.
- `src/services/agency/coordination-priority.ts:14` — coordination-priority uses in-process map; replace with actor-scoped lock when multi-instance deployment arrives.
- `src/services/agency/quality-metrics.ts:113` — agency_play_counters hour-bucket is coarse UTC; switch to per-scene buckets when telemetry proves coarse insufficient.
- `src/services/loot/budget-gate.ts:63` — bands use the project's existing `ItemRarity` enum (Common / Uncommon / Rare / Epic / Legendary / Unique / Artifact). The 5e layout maps Very Rare → Epic, Legendary → Legendary; the rare-downshift path walks Common → Artifact. Tune at admin time.

### src/story

- `src/story/items/generation-rules.ts:100` — cloned effect objects are mutated in place; templates are config-owned and parseItemEffects returns fresh objects, so no caller state leaks. `no-trigger`
- `src/story/whatif-simulator.ts:136` — deterministic diff, LLM outcome generation when narrative quality demands Sequential awaits: no-restricted-syntax bans Promise.all (unhandled rejection risk). Bounded count: pagination upstream caps at listTimelineEntries' window.

### src/test-utils

- `src/test-utils/schema-arbitrary-scalars.ts:106` — both share webUrl(); a format-specific grammar is only worth it once a real schema demands one.
- `src/test-utils/schema-arbitrary.ts:24` — maxItems capped at 10 to keep shrinking tractable — raise the cap only once a real schema needs deeper arrays than that.
- `src/test-utils/schema-arbitrary.ts:106` — drops every extra key from a recursive-only `additionalProperties`, so such a map still generates `{}`. Un-nest it once a real schema needs deeper maps than the non-recursive branches reach.

### src/tui

- `src/tui/chat/api.ts:638` — transcription deferred — no WAV transcode (web `blobToWav`) or ffmpeg step in the TUI; the file uploads as-is and the caller sends it as a mic attachment. Add a transcode only if non-WAV sources must transcribe.

### src/utils

- `src/utils/bridge-process.ts:197` — fixed 100ms post-kill stream grace; add a configurable drain if late bytes matter.

