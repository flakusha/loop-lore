// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-character voice binding. The natural-language voice description lives
 * in `actors.settings.voiceDescription`; the optional voice sample is an audio
 * asset linked with label `voice`. No schema migration: both stores already
 * exist and are shared with avatar links.
 */
import { type Kysely, Transaction, } from "kysely";
import { linkAsset, unlinkAsset, } from "../../assets/service/links";
import { canAccessAsset, } from "../../assets/service/read";
import { AssetLinkEntity, AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { safeJsonParse, safeJsonStringify, } from "../../utils";
import { HttpStatus, jsonError, } from "../http-utils";

/** Asset-link label used for a character's voice sample. */
export const VOICE_LINK_LABEL = "voice";
/** Upper bound for a stored voice description. */
export const VOICE_DESCRIPTION_MAX_CHARS = 2000;

/** Readable voice configuration for one actor. */
export interface VoiceBinding {
  description: string | null;
  sampleAssetId: string | null;
  sampleMimeType: string | null;
  sampleFilename: string | null;
}

/** @param settings - raw actors.settings JSON. @returns The stored description, if any. */
export function readVoiceDescription(settings: string | null,): string | null {
  const parsed = safeJsonParse<Record<string, unknown>>(settings ?? "{}",);
  if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null) { return null; }
  const value = parsed.value.voiceDescription;
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Merge a voice description into an actor's settings without clobbering
 * unrelated keys (tags, crop focus, growth flags, ...).
 * @param settings - existing raw settings JSON
 * @param description - new description, undefined leaves settings untouched
 * @returns Serialized settings, or null when serialization fails
 */
export function settingsWithVoiceDescription(
  settings: string | null,
  description: string | undefined,
): string | null {
  if (description === undefined) { return settings ?? "{}"; }
  const parsed = safeJsonParse<Record<string, unknown>>(settings ?? "{}",);
  const base = parsed.ok && typeof parsed.value === "object" && parsed.value !== null && !Array.isArray(parsed.value,)
    ? { ...parsed.value, }
    : {};

  const trimmed = description.trim().slice(0, VOICE_DESCRIPTION_MAX_CHARS,);
  if (trimmed === "") { delete base.voiceDescription; }
  else { base.voiceDescription = trimmed; }

  const result = safeJsonStringify(base,);
  return result.ok ? result.value : "{}";
}

/** Options for {@link readVoiceBinding}. */
export interface ReadVoiceBindingOptions {
  database: Kysely<DB>;
  actorId: string;
}

/**
 * Read the description plus the linked audio sample for a character.
 * @throws {Error} When DB access fails.
 * @param options Database and actor id.
 * @returns The voice binding, with nulls when unset.
 */
export async function readVoiceBinding(options: ReadVoiceBindingOptions,): Promise<VoiceBinding> {
  const { database, actorId, } = options;
  const actor = await database
    .selectFrom("actors",)
    .select("settings",)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  const link = await database
    .selectFrom("asset_links",)
    .innerJoin("assets", "assets.id", "asset_links.asset_id",)
    .select(["assets.id as asset_id", "assets.mime_type", "assets.filename",],)
    .where("asset_links.entity_type", "=", AssetLinkEntity.Actor,)
    .where("asset_links.entity_id", "=", actorId,)
    .where("asset_links.label", "=", VOICE_LINK_LABEL,)
    .where("asset_links.archived_at", "is", null,)
    .executeTakeFirst();

  return {
    description: readVoiceDescription(actor?.settings ?? null,),
    sampleAssetId: link?.asset_id ?? null,
    sampleMimeType: link?.mime_type ?? null,
    sampleFilename: link?.filename ?? null,
  };
}

/** @param reason - attach failure. @returns The matching API error response. */
export function voiceAttachError(
  reason: Exclude<AttachVoiceSampleResult, { ok: true }>["reason"],
): Response {
  return jsonError({
    message: reason === "forbidden"
      ? "Voice sample access denied"
      : reason === "unsupported-media"
      ? "Voice sample must be an audio asset"
      : "Voice sample asset not found",
    status: reason === "forbidden" ? HttpStatus.Forbidden : HttpStatus.UnprocessableEntity,
  },);
}

/** Options for {@link attachVoiceSample}. */
export interface AttachVoiceSampleOptions {
  database: Kysely<DB>;
  actorId: string;
  assetId: string;
  userId: string;
  userRole: string | null;
}

/** Outcome of {@link attachVoiceSample}. */
export type AttachVoiceSampleResult =
  | { ok: true; binding: VoiceBinding }
  | { ok: false; reason: "not-found" | "forbidden" | "unsupported-media" };

/**
 * Attach an audio asset as the actor's single voice sample. Previous voice
 * links are removed so a character always has at most one sample.
 * @throws {Error} When DB access fails.
 * @param options Database, actor, asset and caller identity.
 * @returns The new binding, or an authorization/validation failure reason.
 */
export async function attachVoiceSample(options: AttachVoiceSampleOptions,): Promise<AttachVoiceSampleResult> {
  const { database, actorId, assetId, userId, userRole, } = options;
  const asset = await database
    .selectFrom("assets",)
    .select(["id", "asset_type", "mime_type",],)
    .where("id", "=", assetId,)
    .executeTakeFirst();

  if (!asset) { return { ok: false, reason: "not-found", }; }
  if (asset.asset_type !== AssetType.Audio && !asset.mime_type.startsWith("audio/",)) {
    return { ok: false, reason: "unsupported-media", };
  }

  if (!(await canAccessAsset(database, assetId, userId, userRole,))) {
    return { ok: false, reason: "forbidden", };
  }

  const writeLinks = async (trx: Kysely<DB>,) => {
    const previous = await trx
      .selectFrom("asset_links",)
      .select("asset_id",)
      .where("entity_type", "=", AssetLinkEntity.Actor,)
      .where("entity_id", "=", actorId,)
      .where("label", "=", VOICE_LINK_LABEL,)
      .execute();

    for (const { asset_id, } of previous) {
      if (asset_id === assetId) { continue; }
      await unlinkAsset({
        database: trx,
        assetId: asset_id,
        entityType: AssetLinkEntity.Actor,
        entityId: actorId,
      },);
    }

    await linkAsset({
      database: trx,
      assetId,
      link: { entityType: AssetLinkEntity.Actor, entityId: actorId, label: VOICE_LINK_LABEL, },
    },);
  };

  if (database instanceof Transaction) {
    await writeLinks(database,);
  } else {
    await database.transaction().execute(writeLinks,);
  }

  return { ok: true, binding: await readVoiceBinding({ database, actorId, },), };
}

/** Options for {@link removeVoiceSample}. */
export interface RemoveVoiceSampleOptions {
  database: Kysely<DB>;
  actorId: string;
}

/**
 * Remove the actor's voice sample links, if any. The description stored in
 * settings is untouched - clear it separately with an empty voiceDescription.
 * @throws {Error} When DB access fails.
 * @param options Database and actor id.
 * @returns The voice binding, with null sample fields after removal.
 */
export async function removeVoiceSample(options: RemoveVoiceSampleOptions,): Promise<VoiceBinding> {
  const { database, actorId, } = options;
  const previous = await database
    .selectFrom("asset_links",)
    .select("asset_id",)
    .where("entity_type", "=", AssetLinkEntity.Actor,)
    .where("entity_id", "=", actorId,)
    .where("label", "=", VOICE_LINK_LABEL,)
    .execute();

  for (const { asset_id, } of previous) {
    await unlinkAsset({
      database,
      assetId: asset_id,
      entityType: AssetLinkEntity.Actor,
      entityId: actorId,
    },);
  }

  return readVoiceBinding({ database, actorId, },);
}
