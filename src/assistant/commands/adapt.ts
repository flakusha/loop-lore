// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `/adapt <kind> <source-id> --to <target-world> [--fields f1,f2]` —
 * re-contextualize an entity for a new world (epic batch B5).
 *
 * The source is loaded through its adapter's ownership guard, the target
 * world's description/lore/lore-entries are loaded as context, the aux-style
 * provider proposes per-field changes (injectable completion seam, the same
 * pattern `/modify` uses), the `/create` quality gates validate the merged
 * draft, and the result travels in an `adapt-entity` preview action. The
 * adapted entity is persisted ONLY after the user confirms — as a NEW entity
 * in the target world via the create-entity confirm route.
 */

import { ChatParticipantRole, } from "../../db/enums";
import { resolveProvider, } from "../../generation/providers/registry";
import type { GenerateRequest, } from "../../generation/providers/types";
import { requireWorldOwner, } from "../../routes/worlds/access";
import { jsonStringifyOr, } from "../../utils";
import { ENTITY_ADAPTERS, } from "../adapter/adapters";
import { ADAPT_ENTITY_KINDS, type AdaptEntityKind, } from "../adapter/entity";
import { loadTargetWorldContext, } from "../adapter/world-context";
import {
  ADAPTABLE_FIELDS,
  applyAdaptationChanges,
  buildAdaptationPrompt,
  type FieldChange,
  parseAdaptationChanges,
} from "../quality/adaptation";
import { normalizeEntity, runQualityGates, } from "../quality/entity-creation";
import { quotaGate, } from "../quota/gate";
import { msg, sys, } from "./i18n/system-message";
import { type CommandContext, type CommandResult, registerCommand, } from "./registry";

/**
 * Core `/adapt` logic (LLM completion injectable for tests).
 * @param args - command arguments
 * @param ctx - command context
 * @param complete - LLM completion seam
 * @param model - resolved provider model
 * @returns the command result (preview action or rejection message)
 */
export async function runAdaptation(
  args: string[],
  ctx: CommandContext,
  complete: (req: GenerateRequest,) => Promise<{ content: string }>,
  model = "",
): Promise<CommandResult> {
  const quota = quotaGate(ctx.userId ?? null, "adapt",);
  if (quota) { return quota; }

  const [kind, sourceId,] = args;
  if (!kind || !sourceId) {
    return sys("assistant.adapt.usage",);
  }

  if (!(ADAPT_ENTITY_KINDS as readonly string[]).includes(kind,)) {
    return sys("assistant.adapt.unknownKind", { kind, kinds: ADAPT_ENTITY_KINDS.join(", ",), },);
  }

  const toIdx = args.indexOf("--to",);
  const targetWorldId = toIdx >= 0 ? args[toIdx + 1] ?? "" : "";
  if (!targetWorldId || targetWorldId.startsWith("--",)) {
    return sys("assistant.adapt.noTarget",);
  }

  const fieldsIdx = args.indexOf("--fields",);
  const requestedFields = fieldsIdx >= 0
    ? (args[fieldsIdx + 1] ?? "").split(",",).map((f,) => f.trim()).filter(Boolean,)
    : [];

  const allowed = ADAPTABLE_FIELDS[kind as AdaptEntityKind];
  const unknownFields = requestedFields.filter((f,) => !allowed.includes(f,));
  if (unknownFields.length > 0) {
    return sys("assistant.adapt.rejectedFields", {
      kind,
      fields: unknownFields.map((f,) => `\`${f}\``).join(", ",),
      allowed: allowed.join(", ",),
    },);
  }

  const { db, userId, } = ctx;
  if (!db) {
    return sys("assistant.adapt.noDatabase",);
  }

  const worldGuard = await requireWorldOwner(db, targetWorldId, userId ?? null, ctx.userRole ?? null,);
  if (worldGuard) {
    return sys("assistant.adapt.targetDenied", { id: targetWorldId, },);
  }

  const target = await loadTargetWorldContext(db, targetWorldId,);
  if (!target) {
    return sys("assistant.adapt.targetNotFound", { id: targetWorldId, },);
  }

  const loaded = await ENTITY_ADAPTERS[kind as AdaptEntityKind].loadForCopy(
    db,
    sourceId,
    userId ?? null,
    ctx.userRole ?? null,
  );

  if (!loaded.ok) {
    return sys(loaded.message,);
  }

  const { entity, } = loaded;
  if (entity.worldId !== undefined && entity.worldId === targetWorldId) {
    return sys("assistant.adapt.alreadyTarget",);
  }

  let raw: string;
  try {
    raw = (
      await complete({
        auxTask: "adapt",
        model,
        messages: [
          {
            role: "system",
            content:
              "You are a game master assistant adapting an entity to a new world. Answer as valid JSON only. No markdown formatting.",
          },
          {
            role: "user",
            content: buildAdaptationPrompt({
              kind: kind as AdaptEntityKind,
              sourceName: entity.name,
              sourceFields: entity.fields,
              adaptFields: requestedFields,
              targetWorldName: target.name,
              targetWorldContext: target.context || "(no additional world context)",
            },),
          },
        ],
        params: { maxTokens: 512, temperature: 0.7, },
      },)
    ).content.trim();
  } catch {
    return sys("assistant.adapt.failed",);
  }

  const parsed = parseAdaptationChanges(raw, kind as AdaptEntityKind, requestedFields,);
  if (!parsed.ok) {
    return sys("assistant.adapt.rejected", { error: parsed.error, },);
  }

  // Fill oldValue from the loaded source so the preview shows before → after.
  const changes: FieldChange[] = parsed.changes.map((change,) => ({
    ...change,
    oldValue: typeof entity.fields[change.field] === "string"
      ? entity.fields[change.field] as string
      : null,
  }));

  const adaptedFields = applyAdaptationChanges(entity.fields, changes,);

  // The `/create` quality pipeline on the merged draft: schema validation is
  // a hard reject, duplicate/consistency stay advisory warnings.
  const report = await runQualityGates(
    db,
    kind as "character" | "location" | "item",
    normalizeEntity(adaptedFields,),
    { ownerId: userId ?? "", worldId: targetWorldId, },
    { name: target.name, description: target.context.slice(0, 200,), },
  );

  if (!report.schema.ok) {
    return sys(msg("assistant.adapt.rejectedData", { kind, message: report.schema.message ?? "", },),);
  }

  const warnings = [
    ...(report.duplicate.found && report.duplicate.message ? [report.duplicate.message,] : []),
    ...report.consistency.warnings.filter((w,) => w !== ""),
  ];

  const changeLines = changes.map((change,) =>
    `- \`${change.field}\`: ${change.oldValue === null ? "(empty)" : jsonStringifyOr(change.oldValue,)} → ${
      jsonStringifyOr(change.newValue,)
    } — ${change.reason}`
  );

  return sys(
    msg("assistant.adapt.preview", {
      name: entity.name,
      id: sourceId,
      world: target.name,
      worldId: targetWorldId,
      changes: changeLines.join("\n",),
      warnings: warnings.length > 0
        ? msg("assistant.adapt.warnings", { warnings: warnings.map((w,) => `- ${w}`).join("\n",), },)
        : "",
      confirm: msg("assistant.adapt.confirm",),
    },),
    {
      action: "adapt-entity",
      actionPayload: {
        kind,
        sourceId,
        sourceName: entity.name,
        targetWorldId,
        fields: adaptedFields,
        changes,
      },
    },
  );
}

registerCommand("adapt", async (args, ctx,): Promise<CommandResult> => {
  const { config, db, } = ctx;
  if (!config) {
    return sys("assistant.adapt.noConfig",);
  }

  try {
    const resolved = await resolveProvider({ config, userId: ctx.userId, db, },);
    return await runAdaptation(args, ctx, (req,) => resolved.provider.complete(req,), resolved.resolvedModel,);
  } catch {
    return sys("assistant.adapt.failed",);
  }
}, {
  requiredRole: ChatParticipantRole.Owner,
  capabilities: ["read-lore", "write-world", "write-character", "network", "cross-user",],
},);
