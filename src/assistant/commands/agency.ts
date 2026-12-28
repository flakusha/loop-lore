// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /agency — player-agency story points (Bennies / FATE / Inspiration).
 *
 * Subcommands:
 *   /agency               — status for the calling actor
 *   /agency status        — same as above
 *   /agency earn <n> [reason] — owner-only credit (used by GM tool flows)
 *   /agency spend <n> [reason] — debit (e.g. for rerolls)
 *   /agency cap <n|clear> — owner-only set/clear the cap
 */

import { ChatParticipantRole, } from "../../db/enums";
import {
  earnStoryPoints,
  getStoryPointBalance,
  InsufficientStoryPointsError,
  InvalidAmountError,
  setStoryPointCap,
  spendStoryPoints,
} from "../../services/agency/story-points";
import { toNumberOr, } from "../../utils/parse-number";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, } from "./registry";

function parseAmount(raw: string | undefined,): number | null {
  if (raw === undefined) { return null; }
  const n = toNumberOr(raw, Number.NaN,);
  if (!Number.isFinite(n,) || !Number.isInteger(n,)) { return null; }
  return n;
}

registerCommand("agency", async (args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.agency.noDatabase",);
  }

  const actorId = ctx.userId;
  if (!actorId) {
    return sys("assistant.agency.noActor",);
  }

  const sub = (args[0] ?? "status").toLowerCase();
  const worldId = ctx.activeChat?.worldId ?? null;

  if (sub === "status" || sub === "") {
    const bal = await getStoryPointBalance(db, actorId, worldId,);
    const name = ctx.currentCharacter?.display_name ?? ctx.currentCharacter?.name ?? msg("assistant.agency.you",);
    return sys("assistant.agency.status", {
      name,
      balance: bal.balance,
      earned: bal.earned_total,
      spent: bal.spent_total,
      cap: bal.cap === null ? "∞" : bal.cap,
    },);
  }

  if (sub === "earn") {
    const role = ctx.roleInChat ?? ChatParticipantRole.Member;
    if (role !== ChatParticipantRole.Owner) {
      return sys("assistant.agency.earnOwnerOnly",);
    }

    const amount = parseAmount(args[1],);
    if (amount === null) {
      return sys("assistant.agency.earnUsage",);
    }

    try {
      const reason = args.slice(2,).join(" ",) || null;
      const ledger = await earnStoryPoints(db, { actorId, worldId, amount, reason, },);
      return sys("assistant.agency.earned", { amount, balance: ledger.balance, earned: ledger.earned_total, },);
    } catch (err) {
      if (err instanceof InvalidAmountError) {
        return sys("assistant.agency.earnInvalidAmount",);
      }

      const msg = err instanceof Error ? err.message : String(err,);
      return sys("assistant.agency.earnFailed", { error: msg, },);
    }
  }

  if (sub === "spend") {
    const amount = parseAmount(args[1],);
    if (amount === null) {
      return sys("assistant.agency.spendUsage",);
    }

    try {
      const reason = args.slice(2,).join(" ",) || null;
      const ledger = await spendStoryPoints(db, { actorId, worldId, amount, reason, },);
      return sys("assistant.agency.spent", { amount, balance: ledger.balance, spent: ledger.spent_total, },);
    } catch (err) {
      if (err instanceof InsufficientStoryPointsError) {
        return sys("assistant.agency.notEnough", { available: err.available, requested: err.requested, },);
      }

      if (err instanceof InvalidAmountError) {
        return sys("assistant.agency.spendInvalidAmount",);
      }

      const msg = err instanceof Error ? err.message : String(err,);
      return sys("assistant.agency.spendFailed", { error: msg, },);
    }
  }

  if (sub === "cap") {
    const role = ctx.roleInChat ?? ChatParticipantRole.Member;
    if (role !== ChatParticipantRole.Owner) {
      return sys("assistant.agency.capOwnerOnly",);
    }

    const raw = args[1];
    if (raw === undefined) {
      return sys("assistant.agency.capUsage",);
    }

    if (raw.toLowerCase() === "clear") {
      await setStoryPointCap(db, actorId, worldId, null,);
      return sys("assistant.agency.capCleared",);
    }

    const amount = parseAmount(raw,);
    if (amount === null) {
      return sys("assistant.agency.capInvalid",);
    }

    await setStoryPointCap(db, actorId, worldId, amount,);
    return sys("assistant.agency.capSet", { amount, },);
  }

  return sys("assistant.agency.usage",);
}, { capabilities: ["write-character",], },);
