// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { createAsset, detectAssetType, linkAsset, mimeFromExtension, } from "../../assets/service";
import { cardSettings, } from "../../characters/card-settings";
import { AssetImportError, CharacterValidationError, } from "../../characters/errors";
import { validateCharacter, } from "../../characters/parser";
import type { CanonicalCharacter, } from "../../characters/spec";
import { AssetLinkEntity, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { safeJsonStringify, uid, } from "../../utils";
import { jsonCreated, } from "../http-utils";
import { importLorebook, } from "./lorebook";
import type { ImportActorOpts, } from "./types";

/**
 * Report the fields a foreign card does not carry. The import does not invent
 * them - a copy of the description would print the same prose three times and
 * leak a field the card never had into the export - but the gap stays visible
 * to the user.
 * @param character
 * @param warnings
 * @returns {void}
 */
function reportCardGaps(character: CanonicalCharacter, warnings: string[],): void {
  if (!character.personality?.trim()) { warnings.push("The card carries no separate personality field",); }
  if (!character.appearance?.trim()) { warnings.push("The card carries no separate appearance field",); }
  if (!character.outfits?.length) { warnings.push("The card carries no wardrobe",); }
}

/**
 * @param opts
 * @throws {Error}
 * @returns {Promise<Response>}
 */
export async function importActor(opts: ImportActorOpts,): Promise<Response> {
  const { character, format, warnings, database, userId, charxAssets, uploadDir, } = opts;

  // Validate character
  const validationErrors = validateCharacter(character,);
  if (validationErrors.length > 0) {
    throw new CharacterValidationError(validationErrors,);
  }

  reportCardGaps(character, warnings,);

  const id = uid();

  // Convert alternate_greetings / outfits to JSON strings
  let alternateGreetings: string | null = null;
  if (character.alternate_greetings && character.alternate_greetings.length > 0) {
    const result = safeJsonStringify(character.alternate_greetings,);
    if (result.ok) { alternateGreetings = result.value; }
  }

  let outfits: string | null = null;
  if (character.outfits?.length) {
    const result = safeJsonStringify(character.outfits,);
    if (result.ok) { outfits = result.value; }
  }

  // Insert character as actor
  await database
    .insertInto("actors",)
    .values({
      id,
      actor_type: "character",
      display_name: character.name,
      user_id: userId,
      owner_id: userId,
      agent_type: "ai",
      description: character.description,
      system_prompt: character.system_prompt ?? null,
      welcome_message: character.welcome_message ?? null,
      personality: character.personality ?? null,
      appearance: character.appearance ?? null,
      default_outfit: character.default_outfit ?? null,
      outfits,
      scenario: character.scenario ?? null,
      mes_example: character.mes_example ?? null,
      post_history_instructions: character.post_history_instructions ?? null,
      creator_notes: character.creator_notes ?? null,
      creator: character.creator ?? null,
      character_version: character.character_version ?? null,
      source_host: opts.provenance?.host ?? null,
      source_path: opts.provenance?.remoteId ?? null,
      source_url: opts.provenance?.url ?? null,
      import_spec: format,
      data_source_format: opts.sourceFormat ?? format,
      data_raw: opts.rawSource ?? null,
      alternate_greetings: alternateGreetings,
      settings: cardSettings(character, opts.provenance,),
      row_version: 0,
    },)
    .execute();

  // Import CHARX assets (avatars, audio, etc.)
  if (uploadDir && charxAssets && charxAssets.length > 0) {
    const avatarCount = await importCharxAssets(
      database,
      userId,
      id,
      character.name,
      charxAssets,
      uploadDir,
      warnings,
    );

    if (avatarCount > 0) {
      warnings.push(`Imported ${avatarCount} avatar(s) from CHARX`,);
    }
  }

  // Import lorebook entries if present
  if (character.lorebook && character.lorebook.entries.length > 0) {
    const loreCount = await importLorebook(database, id, character.lorebook, warnings,);
    if (loreCount > 0) {
      warnings.push(`Imported ${loreCount} lore entries`,);
    }
  }

  return jsonCreated({
    id,
    name: character.name,
    format,
    warnings,
    assets_imported: charxAssets?.length ?? 0,
    lore_entries_imported: character.lorebook?.entries.length ?? 0,
  },);
}

/**
 * Import CHARX assets (avatars, audio, etc), linking each to the character.
 *
 * Asset failures are logged as warnings and never fail the import.
 * @param database
 * @param ownerId
 * @param actorId
 * @param characterName
 * @param charxAssets
 * @param uploadDir
 * @param warnings
 * @returns The number of avatar assets imported
 */
async function importCharxAssets(
  database: Kysely<DB>,
  ownerId: string,
  actorId: string,
  characterName: string,
  charxAssets: { name: string; type: string; data: Buffer }[],
  uploadDir: string,
  warnings: string[],
): Promise<number> {
  let avatarImported = 0;
  for (const asset of charxAssets) {
    try {
      const mime = mimeFromExtension(asset.name,);
      const assetType = detectAssetType(mime,);

      const { asset: assetRecord, } = await createAsset({
        database,
        input: {
          ownerId,
          filename: asset.name,
          mimeType: mime,
          assetType,
          sizeBytes: asset.data.length,
          buffer: asset.data,
          altText: `${characterName} - ${asset.type}`,
        },
        uploadDir,
      },);

      // Link asset to the imported character
      const label = asset.type === "avatar" ? "avatar" : asset.type;
      await linkAsset({
        database,
        assetId: assetRecord.id,
        link: {
          entityType: AssetLinkEntity.Actor,
          entityId: actorId,
          label,
        },
      },);

      if (asset.type === "avatar") {
        avatarImported++;
      }
    } catch (error) {
      // Log but don't fail import for asset errors
      const assetError = new AssetImportError(
        asset.name,
        error instanceof Error ? error.message : "unknown error",
      );

      warnings.push(assetError.message,);
    }
  }

  return avatarImported;
}
