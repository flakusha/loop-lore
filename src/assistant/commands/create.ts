// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /create — Create game entities from a description, with quality gating.
 *
 * Subcommands:
 *   /create char <desc>   — Generate a character
 *   /create loc <desc>    — Generate a location
 *   /create world <desc>  — Generate a world
 *   /create item <desc>   — Generate an item
 * Flow: generate → quality gates (schema/duplicate/consistency) → return a
 * `create-entity-preview` action carrying the validated draft. The entity is
 * NOT persisted here; the user must confirm via the preview, which calls
 * `POST /api/chats/:id/create-entity` (see `create-entity-confirm.ts`).
 */
import { ChatParticipantRole, } from "../../db/enums";
import { resolveProvider, } from "../../generation/providers/registry";
import type { GenerateRequest, } from "../../generation/providers/types";
import { getLogger, type Logger, } from "../../logger";
import { safeJsonParse, } from "../../utils";
import {
  ENTITY_KIND_ALIASES,
  type EntityKind,
  resolveEntityGenerationPrompt,
  VALID_ENTITY_TOKENS,
} from "../prompt/templates/entity-generation";
import {
  type GeneratedEntity,
  normalizeEntity,
  runQualityGates,
  validateRawLoreEntries,
} from "../quality/entity-creation";
import { msg, sys, } from "./i18n/system-message";
import { type CommandContext, type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";
const KIND_LABELS: Record<EntityKind, string> = {
  character: "Character",
  npc: "NPC",
  location: "Location",
  world: "World",
  item: "Item",
};

/**
 * Lazy logger — only resolved when first used (avoids crash when logger
 * not initialized in tests).
 * @returns the create-command child logger
 */
const getLog = (): Logger => getLogger().child({ module: "create", },);

/**
 * Pull the active world context (name + description) if a world is scoped.
 * @param db
 * @param worldId
 * @returns the world row, or undefined for the default/unscoped world
 */
async function resolveWorldContext(
  db: NonNullable<CommandContext["db"]>,
  worldId?: string,
): Promise<{ name: string; description?: string | null } | undefined> {
  if (!worldId || worldId === "default") { return undefined; }
  const row = await db
    .selectFrom("worlds",)
    .select(["name", "description",],)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  return row ? { name: row.name, description: row.description, } : undefined;
}

/**
 * Core `/create` logic: generate → quality gates → preview action.
 *
 * Extracted from the registered command so the LLM completion step is
 * injectable (the command passes the resolved provider's `complete`; tests pass
 * a stub). The entity is NEVER persisted here — the returned
 * `create-entity-preview` action carries the draft for user confirmation.
 * @param args
 * @param ctx
 * @param complete
 * @param model
 * @returns the command result (preview action or usage/system message)
 * @throws {Error}
 */
export async function runCreateGeneration(
  args: string[],
  ctx: CommandContext,
  complete: (req: GenerateRequest,) => Promise<{ content: string }>,
  model = "",
): Promise<CommandResult> {
  const token = (args[0] || "").toLowerCase();
  const description = args.slice(1,).join(" ",).trim();

  if (!token || !VALID_ENTITY_TOKENS.includes(token,)) {
    return sys("assistant.create.usage",);
  }

  if (!description) {
    return sys("assistant.create.usageKind", { kind: token, },);
  }

  const { config, db, } = ctx;
  if (!db || !config) {
    return sys("assistant.create.unavailable",);
  }

  const kind = ENTITY_KIND_ALIASES[token] as EntityKind;

  try {
    const genReq: GenerateRequest = {
      model,
      messages: [
        {
          role: "system",
          content:
            "You are a game master assistant. Generate structured entity data as valid JSON. Do not include markdown formatting or code blocks.",
        },
        { role: "user", content: resolveEntityGenerationPrompt(config, kind, description,), },
      ],
      params: { maxTokens: 512, temperature: 0.7, },
    };

    const result = await complete(genReq,);
    const content = result.content.trim();

    let raw: Record<string, unknown>;
    try {
      const cleaned = content
        .replace(/^```(?:json)?\s*\n?/, "",)
        .replace(/\n?```\s*$/, "",);

      const parsed = safeJsonParse<Record<string, unknown>>(cleaned,);
      if (!parsed.ok) { throw parsed.error; }
      raw = parsed.value;
    } catch {
      // Never echo raw LLM output into the chat: all members can read
      // systemMessage, including those who could not invoke this Owner-gated
      // command. Full output goes to server logs only.
      getLog().warn("create parse failure", { kind, rawOutput: content.slice(0, 2000,), },);
      return sys("assistant.create.parseFailed", { kind, },);
    }

    // Pre-normalize validation of raw lore entries — catches invalid
    // subjects, incomplete selectors, and invalid positions BEFORE
    // normalizeLoreEntries silently strips/clamps them.
    if (Array.isArray(raw.lore,)) {
      const rawLoreErrors = validateRawLoreEntries(raw.lore,);
      if (rawLoreErrors.length > 0) {
        getLog().warn("create lore validation failure", { kind, errors: rawLoreErrors, },);
        return sys("assistant.create.rejectedLore", { errors: rawLoreErrors.join("; ",), },);
      }
    }

    const entity: GeneratedEntity = normalizeEntity(raw,);

    const worldId = ctx.activeChat?.worldId;
    const worldContext = await resolveWorldContext(db, worldId,);

    const report = await runQualityGates(
      db,
      kind,
      entity,
      { ownerId: ctx.userId ?? "", worldId, },
      worldContext,
    );

    if (!report.schema.ok) {
      return sys(msg("assistant.create.rejectedData", { kind, message: report.schema.message ?? "", },),);
    }

    // Schema passed: return a preview for user confirmation. The entity is not
    // persisted until the user approves via the confirm endpoint.
    const warnings: string[] = [];
    if (report.duplicate.found && report.duplicate.message) { warnings.push(report.duplicate.message,); }
    for (const w of report.consistency.warnings) {
      if (w) { warnings.push(w,); }
    }

    const parts: SystemMessageParam[] = [
      msg("assistant.create.previewHeader", { kind: KIND_LABELS[kind], },),
      msg("assistant.create.nameLine", { name: entity.name, },),
    ];

    if (entity.description) {
      parts.push(msg("assistant.create.descriptionLine", { description: entity.description, },),);
    }

    if (entity.personality) {
      parts.push(msg("assistant.create.personalityLine", { personality: entity.personality, },),);
    }

    if (entity.scenario) { parts.push(msg("assistant.create.scenarioLine", { scenario: entity.scenario, },),); }
    if (entity.lore) {
      if (Array.isArray(entity.lore,)) {
        parts.push(msg("assistant.create.loreEntriesLine",),);
        for (const entry of entity.lore) {
          parts.push(msg("assistant.create.loreEntryLine", { name: entry.name, content: entry.content, },),);
        }
      } else {
        parts.push(msg("assistant.create.loreLine", { lore: entity.lore, },),);
      }
    }

    if (warnings.length > 0) { parts.push(msg("assistant.create.warningsLine", { warnings: warnings.join(" ",), },),); }

    return sys(msg("assistant.create.preview", { lines: parts, },), {
      action: "create-entity-preview",
      actionPayload: {
        kind,
        data: entity,
        description,
        worldId: worldId ?? null,
        userId: ctx.userId ?? null,
        warnings,
      },
    },);
  } catch (error) {
    // Provider error text can carry prompt fragments or backend internals.
    // Keep the chat-visible message generic; log the detail server-side.
    getLog().error(
      "create generation failure",
      error instanceof Error ? error : undefined,
      { kind, },
    );

    return sys("assistant.create.failed", { kind: KIND_LABELS[kind], },);
  }
}

registerCommand("create", async (args, ctx,): Promise<CommandResult> => {
  const { config, db, } = ctx;
  if (!db || !config) {
    return runCreateGeneration(args, ctx, async () => ({ content: "", }), "",);
  }

  const resolved = await resolveProvider({ config, userId: ctx.userId, db, },);
  return runCreateGeneration(args, ctx, (req,) => resolved.provider.complete(req,), resolved.resolvedModel,);
}, {
  requiredRole: ChatParticipantRole.Owner,
  capabilities: ["write-world", "write-character", "write-lore", "network",],
},);
