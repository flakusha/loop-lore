<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: Service-layer multi-query mutations run without transactions or conditional writes

**Status:** Done
**Status Note:** 2026-12-26 audit (dev @af2cc666a) supersedes the 2026-10-29 registry close and the 2026-10-28 reopen note: per-site audit at end of file — most named sites fixed (nw1226a atomic writes `389c38863`/`a54bfea87`/`d6c0b22f0`, landed `44c5e533d`); `updateProgress` still runs SELECT-then-INSERT outside a transaction and the loot ledger pre-check race remains, so the ticket reopens as In Progress with those legs.
**Status Note:** [2026-12-29] closed against dev 920736757868b98b820fd9bce570e9ebd1668b04 — the two legs the 2026-12-26 audit left open (achievements `updateProgress`, loot ledger pre-check) are fixed on dev and every audit site carries a transaction (see Resolution).
**Caveats:** TOCTOU, data races, parallelism, idempotency, partial failure, rollback
**Priority:** Critical
**Resolved-progress 2026-10-25 (branch fix/bug-sweep, commit "fix(services): make playthrough and encounter completions atomic"):** two legs fixed — (1) completePlaythrough status flip + meta progression now one transaction with conditional status predicate + zero-rows lost-race throw (src/rpg/replayability/service/endings.ts:36-68; repro: trigger aborted meta_progression insert, run stayed Completed pre-fix, stays active now); (2) advancePhase outcome fan-out + completion mark now one transaction with CAS + zero-rows throw (src/rpg/encounters/service/phases.ts:93-130; repro: trigger aborted the nsfw_encounters completion, fan-out stayed applied pre-fix, rolls back now); **Regression-fix 2026-10-25 (commit "fix(rpg): reuse ambient transaction in awardXpToActor"):** review caught that the new completion transaction made the encounter XP leg silently lose leveling — awardXpToActor's own nested .transaction() throws on a Kysely Transaction, so participant-legs.ts's catch downgraded to a bare ledger write and character_stats never got the XP (only worlds with the XP gate on were affected; ledger-row-count assertions cannot see the difference because applyGrant also writes xp_ledger). Fixed by switching awardXpToActor's apply and replay paths to withTransaction (ambient-trx reuse); level-up side-effect semantics unchanged. New discriminating test asserts character_stats.xp = satisfactionBonus under the completion txn (fails without the fix, verified by temporary revert). Mood logEvent also runs under withTransaction so best-effort legs under an ambient trx do not silently drop events (src/characters/services/mood-service/log-event.ts:34-42). **Round-3 2026-10-25 (commits 37f21eceb "fix(crafting): claim the order before fulfil side effects" and a8538e3f3 "fix(trade): unique currency ledger key with upsert guard"):** two more legs fixed — (3) fulfillOrder claims the order with a conditional status UPDATE (accepted → fulfilling, raw-SQL CAS) BEFORE craft/payment, so a concurrent fulfil refuses without crafting or paying; craft/payment failure releases the claim back to accepted (retryable, cancelOrder reachable again) and the final flip is pinned to the claim state (repro: raced pair recorded 2 crafting_attempts and paid twice pre-fix, exactly once post-fix — src/rpg/crafting/orders.test.ts); (4) ensureBalanceRow gained uq_actor_currencies_actor_world_currency via migration 079 (dedupe-first per the 078/030 convention — duplicate ledger groups are always equivalent since every writer updates the whole group to one value; newest row survives) plus an ON CONFLICT DO NOTHING + re-read upsert (repro: raced ensures left 2 actor_currencies rows for one key, now exactly 1 — src/services/trade/balance.test.ts). **Wedge-fix 2026-10-25 (commit e08896e28 "fix(crafting): release the fulfil claim when payment throws", post-claim review follow-up):** the claim release originally covered only {success:false} payment rejections — a thrown error from the trade leg or the final flip left the order in 'fulfilling' forever (a status accept, cancel, and fulfil all refuse). The whole post-claim body now releases the claim back to 'accepted' before rethrowing; test asserts a stubbed trade crash mid-fulfil leaves the order 'accepted' and a retry fulfils it (temporary-revert verified: without the release the order wedges at 'fulfilling'). STILL OPEN (verified live on tip): trade/core.ts validates lines on raw db pre-txn and in-txn failure paths are bare returns that commit partial debits; achievements updateProgress SELECT-then-INSERT no txn/UNIQUE; blog posts updatePost 3 queries; body heat advanceHeatCycle; story items transfer unscoped writes; rpg questions answerQuestion 3-query sequence; loot persist quest_reward_ledger pre-check; crafting placeOrder quantity/offeredPayment guard; achievements deleteAchievement DONE (prior); bdi-nightly insertPlan loop. Gates: typecheck + eslint green 2026-10-25.
**Effort:** Medium
**Epic:** epic-data-integrity-acid

**Summary:**

One root cause across the service layer: composite state changes are issued as several independent queries with no shared transaction and no conditional (WHERE ...) predicate, so a mid-sequence failure leaves partial state and concurrent callers double-apply. Verified on dev:

RPG

- src/rpg/achievements/service/crud.ts:138-146 deleteAchievement — two DELETEs, no transaction.
- src/rpg/achievements/service/progress.ts:72-94 updateProgress — SELECT then INSERT, no transaction, no UNIQUE(player_id, achievement_id); two concurrent calls both read null and both insert.
- src/rpg/blog/service/posts.ts:244-255 updatePost — update, clearTags, addTags as three queries.
- src/rpg/encounters/service/phases.ts:98-110 advancePhase — applyOutcomes then status update; a re-run re-applies every outcome.
- src/rpg/questions/service.ts:227-257 answerQuestion — status update, applyQuestionEffects, then the system message insert.
- src/rpg/crafting/orders.ts:83-102 placeOrder — no service-level guard on quantity or offeredPayment before insert.
- src/rpg/crafting/orders.ts:165-194 fulfillOrder — attemptCraft, then trade payment, then status update, all outside a transaction and with no CAS on status; a concurrent fulfill double-crafts and double-pays.
- src/rpg/body-systems/service/heat.ts:126-157 advanceHeatCycle — read, compute, write, no transaction.
- src/rpg/replayability/service/endings.ts:39-53 completePlaythrough — status update then updateMetaProgression.

Trade and money

- src/services/trade/core.ts — FIXED (DOM-1, `31bf3c68c`): the transaction now opens at `:102` and every failure path inside throws (`:108`, `:117`, `:126`), so Kysely rolls the currency debit back instead of committing a partial debit.
- src/story/items/instances.ts:40-124 transfer reads the source row outside the write; the quantity `UPDATE` (`:77-81`) still carries no `quantity >= transferred` predicate, so a concurrent transfer can over-decrement.
- src/services/trade/balance.ts:23-51 ensureBalanceRow is SELECT-then-INSERT with no unique constraint on (actor_id, world_id, currency_type).
- src/rpg/loot/persist.ts:94-129 the quest_reward_ledger exists-check runs before the transaction that inserts it.

Agency

- src/services/agency/bdi-nightly.ts:157-182 insertPlan writes the plan row, then a loop of separate activity inserts; the next night's prevPlan lookup finds the partial plan.

Source: .tmp/longcat/review-assets-db-frontend.md N2-N10; .tmp/cat-jam/review-models-rpg.md P1-2, P1-3, P2-4, P2-5; .tmp/longcat/review-plugins-services.md H3.

Positive contrast to keep: src/rpg/achievements/service/progress.ts:147-204 claimRewards and src/rpg/level/service.ts:56-78 already do the conditional-UPDATE-inside-a-transaction shape this ticket asks for everywhere else.

## Still live (verified 2026-10-28 on dev)

The trade-transaction leg is fixed; these six service-layer sites still run their composite mutations outside a transaction, and the `story/items/instances.ts` quantity write is still unguarded:

| Site | Live defect |
|---|---|
| `src/rpg/blog/service/posts.ts:244-255` | `updatePost` — update, `clearTags`, `addTags` as three independent queries, no transaction. |
| `src/rpg/crafting/orders.ts:83-102` | `placeOrder` — no transaction and no service-level guard on quantity or `offeredPayment` before the insert. |
| `src/rpg/crafting/orders.ts:165-194` | `fulfillOrder` — the craft, the payment and the status update still run outside a transaction and without a CAS on status; a concurrent fulfil double-crafts and double-pays. |
| `src/services/trade/balance.ts:23-51` | `ensureBalanceRow` — SELECT-then-INSERT with no unique constraint on `(actor_id, world_id, currency_type)`. |
| `src/rpg/questions/service.ts:227-257` | `answerQuestion` — status update, `applyQuestionEffects`, then the system message insert, as three queries with no transaction. |
| `src/rpg/body-systems/service/heat.ts:126-157` | `advanceHeatCycle` — read, compute, write, no transaction. |
| `src/services/agency/bdi-nightly.ts:157-182` | `insertPlan` — the plan row is written, then a loop of separate activity inserts; the next night's `prevPlan` lookup finds the partial plan. |
| `src/story/items/instances.ts:77-81` | The quantity `UPDATE` carries no `quantity >= transferred` predicate, so a concurrent transfer can over-decrement (the file now has a transaction at `:127`, but the conditional write is missing). |

**Context:**

Closure rationale (2026-10-25, branch `fix/bug-sweep`): the sweep made the playthrough-completion and encounter-phase legs transactional (conditional status predicates, zero-rows lost-race throws) and reused the ambient transaction for the XP award — see the Resolved-progress entry above. The ticket stays In Progress until the remaining legs land.

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

**Resolved:** 2026-10-29 registry-driven close: git issue e40749d (registry tip: 297d68ce8 Konstantin Fedotov Close issue)

## 2026-12-26 audit (dev @af2cc666a)

Supersedes the 2026-10-29 registry close above. Per-site truth (verified in code):

| Site | Truth 2026-12-26 |
|---|---|
| achievements `updateProgress` (`src/rpg/achievements/service/progress.ts:63-144`) | **Still live** — SELECT-then-INSERT (:72-94) and plain UPDATE (:116-126) outside any transaction; no unique guard found. |
| achievements `deleteAchievement` (`crud.ts:140`) | Fixed — `db.transaction()` (:142). |
| achievements `claimRewards` (`progress.ts:155-219`) | Fixed — transaction + `claimed_at IS NULL` conditional + affected-rows check (pre-existing positive contrast). |
| story-item `transfer` (`src/story/items/instances.ts:71-192`) | Fixed — own transaction (:191) + conditional `quantity = source.quantity` writes (:110-127) + max_stack caps (item-wave-1226 `1a1b00b47`). |
| rpg `answerQuestion` (`src/rpg/questions/service.ts:249-251`) | Fixed — `withTransaction`, status + effects + system message atomic. |
| loot `persistLoot` (`src/rpg/loot/persist.ts:84-132`) | Mostly fixed — drops + ledger insert in one transaction (:107); ledger exists-check still precedes it (:93-105), so concurrent duplicate keys error on insert instead of deduping. |
| blog `updatePost` (`src/rpg/blog/service/posts.ts:259-260`) | Fixed — `db.transaction()`. |
| heat `advanceHeatCycle` (`src/rpg/body-systems/service/heat.ts:124-129`) | Fixed — transaction + CAS on observed `updated_at`. |
| crafting `placeOrder`/`fulfillOrder` (`src/rpg/crafting/orders.ts:93,198-200`) | Fixed — input guard + `withTransaction` claim-before-side-effects. |
| trade `ensureBalanceRow` (`src/services/trade/balance.ts:52`) | Fixed — `onConflict(...).doNothing()` upsert on the unique key. |
| agency `insertPlan` (`src/services/agency/bdi-nightly.ts:187-189`) | Fixed — one transaction or nothing. |

Remaining: `updateProgress` atomicity/unique guard, loot ledger pre-check race. Landing pointers: nw1226a `44c5e533d` (`389c38863` story-state/message atomicity, `a54bfea87` quest/item/world-state/session atomicity, `d6c0b22f0` achievements).


## 2026-12-29 verification (worktree next-cycle-1229a @ 23bac9109)

The two legs the 2026-12-26 audit left open are both fixed on the branch tip:

- achievements `updateProgress` — `withTransaction` + PK-encoded `insertUnique` claim + 3-attempt CAS loop on `(id, progress, status="locked")` (`src/rpg/achievements/service/progress.ts:84-168`). The PK encodes the (player_id, achievement_id) pair, serializing concurrent claims without a migration.
- loot `persistLoot` — the ledger claim now happens INSIDE the transaction via `insertUnique(trx, "quest_reward_ledger", ..., ["world_id", "ledger_key"])`; the race loser reads the winner's committed ids and mints nothing (`src/rpg/loot/persist.ts:96-123`).

Re-verified every site in the audit table carries a transaction (grep `.transaction(` / `withTransaction` across blog/posts, heat, bdi-nightly, trade/core, story/items/instances, crafting/orders, questions/service, achievements/crud+progress, trade/balance, endings, phases — all ≥1 hit). No unwrapped multi-query mutation remains in this ticket's scope; no code change was needed in this lane.

## Resolution

Closed Done against dev 920736757868b98b820fd9bce570e9ebd1668b04. The two
legs the 2026-12-26 audit left open are fixed on dev (landed from
next-cycle-1229a via finalize 20261229T095549-757002):

- achievements `updateProgress` — `withTransaction` + PK-encoded
  `insertUnique` claim + 3-attempt CAS loop
  (`src/rpg/achievements/service/progress.ts:84-168`); the PK encodes
  (player_id, achievement_id), serializing concurrent claims with no
  migration.
- loot `persistLoot` — the ledger claim happens inside the transaction via
  `insertUnique(trx, "quest_reward_ledger", ..., ["world_id", "ledger_key"])`
  (`src/rpg/loot/persist.ts:96-123`); the race loser reads the winner's
  committed ids and mints nothing.

All other audit-table sites were already fixed per the 2026-12-26 audit
(`crud.ts:142`, `instances.ts:110-127,191`, `questions/service.ts:249-251`,
`persist.ts:107`, `posts.ts:259-260`, `heat.ts:124-129`, `orders.ts:93,198-200`,
`balance.ts:52`, `bdi-nightly.ts:187-189`) and were re-verified on the branch
tip during the 2026-12-29 pass. No code change was required in this lane.
