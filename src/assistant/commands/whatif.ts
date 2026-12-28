// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /whatif — simulate hypothetical outcome beats on the chat's timeline branch.
 *
 * World-scoped like /timeline: resolves the chat's bound world and fails
 * closed when the chat has none. Read-only — `simulateForkFor` persists
 * nothing — so authorization is `requireWorldAccess` (any viewer of the
 * world), mirroring the timeline list path.
 *
 * When the chat already generates on a non-prime branch, the summary
 * additionally includes a `diffBranches` divergence summary against prime.
 */

import { requireWorldAccess, } from "../../routes/worlds/access";
import { createWhatIfSimulator, } from "../../story/whatif-simulator";
import { parseIntOr, } from "../../utils/parse-number";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";

const DEFAULT_BEATS = 3;
const MAX_BEATS = 10;

/**
 * Split args into (hypothetical, beat count). parseCommand has no quote
 * grouping, so a free-text hypothetical is the args joined with spaces and
 * an optional TRAILING integer is the beat count: `/whatif the dragon wins 5`.
 */
function splitHypotheticalArgs(args: string[],): { hypothetical: string; beatCount: number } {
  const last = args[args.length - 1] ?? "";
  const hasCount = args.length > 1 && /^[1-9]\d*$/.test(last,);
  const beatCount = hasCount
    ? Math.min(parseIntOr(last, DEFAULT_BEATS,), MAX_BEATS,)
    : DEFAULT_BEATS;

  const hypothetical = (hasCount ? args.slice(0, -1,) : args).join(" ",).trim();
  return { hypothetical, beatCount, };
}

registerCommand("whatif", async (args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.whatif.noDatabase",);
  }

  const { hypothetical, beatCount, } = splitHypotheticalArgs(args,);
  if (!hypothetical) {
    return sys("assistant.whatif.usage",);
  }

  const chat = await db
    .selectFrom("chats",)
    .select(["world_id", "timeline_id",],)
    .where("id", "=", ctx.chatId,)
    .executeTakeFirst();

  if (!chat?.world_id) {
    return sys("assistant.whatif.noWorld",);
  }

  const worldId = chat.world_id;

  const accessErr = await requireWorldAccess(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
  if (accessErr) {
    return sys("assistant.whatif.noAccess",);
  }

  const timelineId = chat.timeline_id ?? "prime";
  const simulator = createWhatIfSimulator({ db, worldId, timelineId, },);
  const beats = await simulator.simulateForkFor(hypothetical, timelineId, beatCount,);

  // Beat descriptions are simulator output (English); the frame is keyed.
  const lines: SystemMessageParam[] = beats.map((b,) => msg("assistant.whatif.beat", { description: b.description, },));

  // Divergence summary: only meaningful when the chat sits on a fork of prime.
  let diff: { onlyInA: number; onlyInB: number; shared: number } | undefined;
  if (timelineId !== "prime") {
    const branchDiff = await simulator.diffBranches("prime", timelineId,);
    diff = {
      onlyInA: branchDiff.onlyInA.length,
      onlyInB: branchDiff.onlyInB.length,
      shared: branchDiff.shared.length,
    };

    lines.push(
      "",
      msg("assistant.whatif.divergence", {
        primeOnly: diff.onlyInA,
        branchOnly: diff.onlyInB,
        shared: diff.shared,
      },),
    );
  }

  return sys("assistant.whatif.result", {
    hypothetical,
    lines: lines.length === 0 ? [msg("assistant.whatif.noBeats",),] : lines,
  }, { action: "whatif", actionPayload: { worldId, timelineId, hypothetical, beats, diff, }, },);
}, { requiredRole: "member", capabilities: ["read-world",], },);
