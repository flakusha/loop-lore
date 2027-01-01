// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 261

/**
 * /review — Review existing character/world/location data for completeness
 * and consistency.
 *
 * Complementary to /improve — identifies missing fields, inconsistencies,
 * and suggests improvements.
 *
 * Usage:
 *   /review               — Review the current character
 *   /review character     — Review a character
 *   /review world         — Review the world
 *   /review location      — Review the current location
 */

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { jsonParseOr, } from "../../utils";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, } from "./registry";
import { inspectCharacterChecks, } from "./review-checks";
import { formatReviewReport, type ReviewIssue, } from "./review-format";
import { reviewIssue, } from "./review-i18n";

registerCommand("review", async (args, ctx,): Promise<CommandResult> => {
  const target = (args[0] || "character").toLowerCase();
  const db = ctx.db;
  if (!db) {
    return sys("assistant.review.noDatabase",);
  }

  const worldId = ctx.activeChat?.worldId ?? "default";

  switch (target) {
    case "character":
    case "char": {
      return reviewCharacter(db, ctx.userId ?? "",);
    }

    case "world": {
      return reviewWorld(db, worldId,);
    }

    case "location":
    case "loc": {
      return reviewLocation(db, worldId,);
    }

    default: {
      return sys("assistant.review.usage",);
    }
  }
}, { capabilities: ["read-character", "read-world",], },);

/**
 * Review the most recently created character owned by the user.
 * @param db
 * @param userId
 * @returns void
 */
async function reviewCharacter(db: Kysely<DB>, userId: string,): Promise<CommandResult> {
  const actor = await db
    .selectFrom("actors",)
    .where("user_id", "=", userId,)
    .orderBy("created_at", "desc",)
    .select(["id",],)
    .executeTakeFirst();

  if (!actor?.id) {
    return sys("assistant.review.noCharacter",);
  }

  const character = await db
    .selectFrom("actors",)
    .where("id", "=", actor.id,)
    .selectAll()
    .executeTakeFirst();

  if (!character) {
    return sys("assistant.review.characterNotFound",);
  }

  const issues: ReviewIssue[] = [];
  if (!character.description) {
    issues.push(reviewIssue("error", "description", "assistant.review.missingDescription",),);
  }

  if (!character.personality) {
    issues.push(reviewIssue("warning", "personality", "assistant.review.missingPersonality",),);
  }

  if (!character.scenario) {
    issues.push(reviewIssue("warning", "scenario", "assistant.review.missingScenario",),);
  }

  if (!character.system_prompt) {
    issues.push(reviewIssue("info", "system_prompt", "assistant.review.noSystemPrompt",),);
  }

  if (!character.mes_example) {
    issues.push(reviewIssue("info", "mes_example", "assistant.review.noExampleMessages",),);
  }

  if (!character.welcome_message) {
    issues.push(reviewIssue("info", "welcome_message", "assistant.review.noWelcomeMessage",),);
  }

  if (character.display_name.length < 2) {
    issues.push(reviewIssue("warning", "display_name", "assistant.review.nameTooShort",),);
  }

  if (character.description && character.description.length < 50) {
    issues.push(reviewIssue("info", "description", "assistant.review.briefCharacterDescription",),);
  }

  inspectCharacterChecks(character, issues,);

  return sys(
    formatReviewReport(msg("assistant.review.labelCharacter",), character.display_name, issues,),
    { action: "review-entity", actionPayload: { target: "character", issues, }, },
  );
}

/**
 * Review the active world.
 * @param db
 * @param worldId
 * @returns void
 */
async function reviewWorld(db: Kysely<DB>, worldId: string,): Promise<CommandResult> {
  const world = await db
    .selectFrom("worlds",)
    .where("id", "=", worldId,)
    .selectAll()
    .executeTakeFirst();

  if (!world) {
    return sys("assistant.review.noWorld",);
  }

  const issues: ReviewIssue[] = [];
  if (!world.description) {
    issues.push(reviewIssue("error", "description", "assistant.review.missingWorldDescription",),);
  }

  if (!world.lore) {
    issues.push(reviewIssue("warning", "lore", "assistant.review.missingLore",),);
  }

  if (world.description && world.description.length < 100) {
    issues.push(reviewIssue("info", "description", "assistant.review.briefWorldDescription",),);
  }

  const locationCount = await db
    .selectFrom("locations",)
    .where("world_id", "=", worldId,)
    .select((eb,) => eb.fn.count("id",).as("count",))
    .executeTakeFirst();

  const count = Number(locationCount?.count ?? 0,);
  if (count === 0) {
    issues.push(reviewIssue("warning", "locations", "assistant.review.noLocations",),);
  } else if (count < 3) {
    issues.push(reviewIssue("info", "locations", "assistant.review.fewLocations", { count, },),);
  }

  return sys(
    formatReviewReport(msg("assistant.review.labelWorld",), world.name, issues,),
    { action: "review-entity", actionPayload: { target: "world", issues, }, },
  );
}

/**
 * Review the most recent location in the active world.
 * @param db
 * @param worldId
 * @returns void
 */
async function reviewLocation(db: Kysely<DB>, worldId: string,): Promise<CommandResult> {
  const location = await db
    .selectFrom("locations",)
    .where("world_id", "=", worldId,)
    .orderBy("created_at", "desc",)
    .selectAll()
    .executeTakeFirst();

  if (!location) {
    return sys("assistant.review.noLocation",);
  }

  const issues: ReviewIssue[] = [];
  if (!location.description) {
    issues.push(reviewIssue("error", "description", "assistant.review.missingLocationDescription",),);
  }

  if (location.description && location.description.length < 50) {
    issues.push(reviewIssue("info", "description", "assistant.review.briefLocationDescription",),);
  }

  const connections = jsonParseOr(location.connections, [],);
  if (connections.length === 0) {
    issues.push(reviewIssue("warning", "connections", "assistant.review.noConnections",),);
  }

  return sys(
    formatReviewReport(msg("assistant.review.labelLocation",), location.name, issues,),
    { action: "review-entity", actionPayload: { target: "location", issues, }, },
  );
}
