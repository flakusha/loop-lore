// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /timeline — in-chat world timeline branch management (list/fork/switch).
 *
 * World-scoped: the command resolves the chat's bound world and fails closed
 * when the chat has none (TASK-timeline-in-chat-command error path).
 * Authorization mirrors the timelines routes (src/routes/worlds/timelines.ts):
 *
 *   - list   — `requireWorldAccess` (any viewer of the world)
 *   - fork   — `requireWorldOwner` (branch creation mirrors POST create)
 *   - switch — `requireWorldOwner`: switching moves the SHARED chat
 *              generation branch (`chats.timeline_id`), not a personal view —
 *              the per-user selection lives in POST .../timelines/:id/select.
 *              Subsequent prompt assembly scopes lore injection and timeline
 *              reads to this branch (src/assistant/prompt/sections/lore.ts).
 *
 * Branch creation reuses the world-timeline tooling's fork
 * (`createWhatIfSimulator().fork`), not the HTTP route.
 */

import { requireWorldAccess, requireWorldOwner, } from "../../routes/worlds/access";
import { createWhatIfSimulator, } from "../../story/whatif-simulator";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";

registerCommand("timeline", async (args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.timeline.noDatabase",);
  }

  const sub = (args[0] ?? "list").toLowerCase();
  if (!["list", "fork", "switch",].includes(sub,)) {
    return sys("assistant.timeline.usage",);
  }

  const chat = await db
    .selectFrom("chats",)
    .select(["world_id", "timeline_id",],)
    .where("id", "=", ctx.chatId,)
    .executeTakeFirst();

  if (!chat?.world_id) {
    return sys("assistant.timeline.noWorld",);
  }

  const worldId = chat.world_id;

  const accessErr = await requireWorldAccess(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
  if (accessErr) {
    return sys("assistant.timeline.noAccess",);
  }

  if (sub === "list") {
    const branches = await db
      .selectFrom("world_timelines",)
      .select(["id", "name", "is_prime",],)
      .where("world_id", "=", worldId,)
      .orderBy("is_prime", "desc",)
      .orderBy("name", "asc",)
      .execute();

    const activeId = chat.timeline_id;
    const lines: SystemMessageParam[] = branches.length === 0
      ? [msg("assistant.timeline.noBranches",),]
      : branches.map((b,) =>
        msg("assistant.timeline.branch", {
          marker: b.id === activeId || (b.is_prime === 1 && activeId === "prime") ? "▸" : " ",
          name: b.name,
          id: b.id,
          prime: b.is_prime === 1 ? msg("assistant.timeline.primeTag",) : "",
        },)
      );

    return sys("assistant.timeline.list", { lines, }, {
      action: "timeline-list",
      actionPayload: { worldId, branches, activeTimelineId: activeId, },
    },);
  }

  // fork + switch mutate the world's branch structure — owner only.
  const ownerErr = await requireWorldOwner(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
  if (ownerErr) {
    return sys("assistant.timeline.ownerOnly",);
  }

  if (sub === "fork") {
    const label = args.slice(1,).join(" ",).trim() || `Fork ${new Date().toISOString().slice(0, 10,)}`;
    const simulator = createWhatIfSimulator({ db, worldId, timelineId: chat.timeline_id ?? "prime", },);
    const forkId = await simulator.fork(label,);
    return sys("assistant.timeline.forked", { label, id: forkId, }, {
      action: "timeline-fork",
      actionPayload: { worldId, timelineId: forkId, name: label, },
    },);
  }

  // switch
  const targetId = (args[1] ?? "").trim();
  if (!targetId) {
    return sys("assistant.timeline.switchUsage",);
  }

  const branch = await db
    .selectFrom("world_timelines",)
    .select(["id", "name", "is_prime",],)
    .where("id", "=", targetId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!branch) {
    return sys("assistant.timeline.unknown", { id: targetId, },);
  }

  // Prime events carry the `prime` slug even though the world_timelines row
  // has a uuid id (same resolution as the world-detail loader).
  const slug = branch.is_prime === 1 ? "prime" : branch.id;
  await db
    .updateTable("chats",)
    .set({ timeline_id: slug, },)
    .where("id", "=", ctx.chatId,)
    .execute();

  return sys("assistant.timeline.switched", {
    name: branch.name,
    prime: branch.is_prime === 1 ? msg("assistant.timeline.primeTag",) : "",
  }, {
    action: "timeline-switch",
    actionPayload: { worldId, chatId: ctx.chatId, timelineId: slug, name: branch.name, },
  },);
}, { requiredRole: "member", capabilities: ["read-world", "write-world",], },);
