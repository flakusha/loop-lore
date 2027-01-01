// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Minimal, runtime-guarded mirrors of the battle payload the command response
 * already returns. The TUI is a thin HTTP client and must not import engine or
 * web-frontend code at runtime (see `commands.ts` for the same convention);
 * the canonical shapes live in `src/frontend/battle/commands.ts` and
 * `src/rpg/service/battles/summary.ts`, and a test-only import pins parity.
 */
import { isRecord, } from "../../utils";

/** Roll summary delivered with a battle-log entry. */
export interface BattleRollPayload {
  natural: number;
  modifier: number;
  total: number;
  dc: number;
  hit: boolean;
  criticalMiss: boolean;
}

/** One battle-log entry delivered by the backend payload. */
export interface BattleLogEntryPayload {
  type: string;
  description: string;
  damage?: number;
  critical: boolean;
  roll?: BattleRollPayload;
}

/** Deterministic end-of-battle summary delivered with terminal payloads. */
export interface BattleSummaryPayload {
  battleId: string;
  over: boolean;
  winner: "player" | "enemy" | null;
  rounds: number;
  survivors: string[];
  fallen: string[];
  lines: string[];
  /** Optional LLM prose; absent when unavailable (D4-B). */
  prose?: string;
}

/** The subset of the serialized battle the TUI keeps. */
export interface BattleViewPayload {
  id: string;
  status: string;
  round: number;
  log: BattleLogEntryPayload[];
}

/** The subset of `actionPayload` the TUI consumes. */
export interface BattleActionPayload {
  battleId?: string;
  battle?: BattleViewPayload;
  summary?: BattleSummaryPayload;
}

/** One terminal battle remembered for the transcript card and the overlay. */
export interface BattleCardEntry {
  battleId: string;
  /** Persisted system-message text the payload came with; attachment key. */
  messageText: string;
  summary: BattleSummaryPayload;
  log: BattleLogEntryPayload[];
  createdAt: number;
  /** True when the entry was rebuilt from a persisted history message (no live payload). */
  fromHistory?: boolean;
}

function isStringArray(value: unknown,): value is string[] {
  return Array.isArray(value,) && value.every((item,) => typeof item === "string");
}

function parseRoll(value: unknown,): BattleRollPayload | undefined {
  if (!isRecord(value,)) { return undefined; }
  const { natural, modifier, total, dc, hit, criticalMiss, } = value;
  if (
    typeof natural !== "number" || typeof modifier !== "number" || typeof total !== "number" ||
    typeof dc !== "number" || typeof hit !== "boolean" || typeof criticalMiss !== "boolean"
  ) {
    return undefined;
  }

  return { natural, modifier, total, dc, hit, criticalMiss, };
}

function parseLogEntry(value: unknown,): BattleLogEntryPayload | null {
  if (!isRecord(value,)) { return null; }
  const { type, description, damage, critical, roll, } = value;
  if (typeof type !== "string" || typeof description !== "string" || typeof critical !== "boolean") {
    return null;
  }

  const entry: BattleLogEntryPayload = { type, description, critical, };
  if (typeof damage === "number") { entry.damage = damage; }
  const parsedRoll = parseRoll(roll,);
  if (parsedRoll) { entry.roll = parsedRoll; }
  return entry;
}

function parseSummary(value: unknown,): BattleSummaryPayload | null {
  if (!isRecord(value,)) { return null; }
  const { battleId, over, winner, rounds, survivors, fallen, lines, prose, } = value;
  if (
    typeof battleId !== "string" || battleId === "" || typeof over !== "boolean" ||
    typeof rounds !== "number" || !isStringArray(survivors,) || !isStringArray(fallen,) ||
    !isStringArray(lines,)
  ) {
    return null;
  }

  if (winner !== "player" && winner !== "enemy" && winner !== null) { return null; }
  if (prose !== undefined && typeof prose !== "string") { return null; }
  const summary: BattleSummaryPayload = { battleId, over, winner, rounds, survivors, fallen, lines, };
  if (typeof prose === "string") { summary.prose = prose; }
  return summary;
}

function parseBattleView(value: unknown,): BattleViewPayload | null {
  if (!isRecord(value,)) { return null; }
  const { id, status, round, log, } = value;
  if (typeof id !== "string" || id === "" || typeof status !== "string" || typeof round !== "number") {
    return null;
  }

  const entries = Array.isArray(log,)
    ? log.map(parseLogEntry,).filter((entry,): entry is BattleLogEntryPayload => entry !== null)
    : [];

  return { id, status, round, log: entries, };
}

/**
 * Validate an unknown `actionPayload` into the subset the TUI keeps.
 *
 * Tolerant by design: malformed log entries are dropped, but a payload with
 * no usable battle or summary is rejected so the transcript falls back to the
 * plain message text.
 * @param value - raw `actionPayload` from the command response
 * @returns the guarded payload, or null when it carries nothing usable
 */
export function parseBattleActionPayload(value: unknown,): BattleActionPayload | null {
  if (!isRecord(value,)) { return null; }
  const battle = parseBattleView(value.battle,);
  const summary = parseSummary(value.summary,);
  if (!battle && !summary) { return null; }

  const battleId = summary?.battleId ?? battle?.id ?? (typeof value.battleId === "string" ? value.battleId : "");
  const payload: BattleActionPayload = {};
  if (battleId) { payload.battleId = battleId; }
  if (battle) { payload.battle = battle; }
  if (summary) { payload.summary = summary; }
  return payload;
}
