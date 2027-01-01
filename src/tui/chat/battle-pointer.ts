// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle history rehydration primitives: the versioned battle-id pointer the
 * server stores in `messages.metadata`, and the per-battle lazy payload cache
 * that turns a text-only history card back into the full log on demand.
 */
import { jsonParseOr, } from "../../utils";
import type { BattleActionPayload, } from "./battle-types";

/** A validated `{ battle: { id, v: 1 } }` metadata pointer. */
export interface BattlePointer {
  id: string;
}

/**
 * Read the battle pointer out of a message row's `metadata`.
 *
 * Tolerant by contract: absent/null metadata, malformed JSON, a wrong shape,
 * an unknown version or an empty id all mean "no pointer" and the text card
 * stays as it is. Never throws.
 * @param metadata - raw `metadata` column value (JSON string, or anything)
 * @returns the pointer, or null when there is none
 */
export function parseBattlePointer(metadata: unknown,): BattlePointer | null {
  if (typeof metadata !== "string" || metadata === "") { return null; }

  const parsed = jsonParseOr<unknown>(metadata, null,);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed,)) { return null; }
  const battle = (parsed as Record<string, unknown>).battle;
  if (!battle || typeof battle !== "object" || Array.isArray(battle,)) { return null; }

  const { id, v, } = battle as Record<string, unknown>;
  if (v !== 1 || typeof id !== "string" || id === "") { return null; }
  return { id, };
}

/** Lazy full-log fetch state for one battle id. */
export type BattleLogState =
  | { status: "not-requested" }
  | { status: "loading" }
  | { status: "loaded"; payload: BattleActionPayload }
  | { status: "failed"; message: string };

const NOT_REQUESTED: BattleLogState = { status: "not-requested", };

/**
 * Per-chat cache of lazily fetched battle payloads, keyed by battle id.
 *
 * `begin` doubles as the one-fetch guard: it only moves a battle out of
 * `not-requested`, so a repeated open (or a second message pointing at the
 * same battle) shares the first fetch and a failure is terminal for the
 * session - no retry loop.
 */
export class BattleLogCache {
  private readonly byId = new Map<string, BattleLogState>();

  /** @param battleId - battle the card points at
   * @returns the cached state, or `not-requested` */
  get(battleId: string,): BattleLogState {
    return this.byId.get(battleId,) ?? NOT_REQUESTED;
  }

  /** Claim the fetch slot for a battle.
   * @param battleId - battle the card points at
   * @returns true when the caller owns the fetch (state was `not-requested`) */
  begin(battleId: string,): boolean {
    if (this.get(battleId,).status !== "not-requested") { return false; }
    this.byId.set(battleId, { status: "loading", },);
    return true;
  }

  /** Store a fetched payload.
   * @param battleId - battle the card points at
   * @param payload - guarded read payload */
  finish(battleId: string, payload: BattleActionPayload,): void {
    this.byId.set(battleId, { status: "loaded", payload, },);
  }

  /** Record a terminal failure (no retry this session).
   * @param battleId - battle the card points at
   * @param message - short reason rendered beside the text card */
  fail(battleId: string, message: string,): void {
    this.byId.set(battleId, { status: "failed", message, },);
  }

  /** Drop every cached payload (chat switch / clear). */
  clear(): void {
    this.byId.clear();
  }
}
