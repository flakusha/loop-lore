// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Prompt template CRUD (FEAT-065). */
import type { Kysely, } from "kysely";
import { LLM_TEMPLATE_PRESETS, } from "../../assistant/prompt/presets";
import type { TemplateDetailLevel, TemplateModality, } from "../../db/enums";
import { TEMPLATE_MODALITIES, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { jsonStringifyOr, uid, } from "../../utils";
import { isChainPayloadShape, validateChainPayload, } from "../builder/chain-types";
import {
  parseTemplatePayload,
  type PromptTemplateRow,
  type TemplateSummary,
} from "../template-types";
import { validateWorkflowPayload, } from "../workflow-library/validate";
/** Client-correctable template input failure raised after merging with the stored row. */
export class TemplateValidationError extends Error {
  /** @param message - static validation reason from {@link serializeTemplateInput} */
  constructor(message: string,) {
    super(message,);
    this.name = "TemplateValidationError";
  }
}

const MODALITIES = new Set(TEMPLATE_MODALITIES,);
const DETAIL_LEVELS: readonly TemplateDetailLevel[] = ["instant", "balanced", "detailed",];

/** */
export interface CreateTemplateInput {
  modality: TemplateModality;
  name: string;
  description?: string | null;
  model_family?: string | null;
  detail_level?: TemplateDetailLevel;
  payload: unknown;
  /** Converter-reported live ids, exempt from the dead-node rule. */
  unreferencedLive?: readonly string[];
  /** Operator license fence; written through every generic write path. */
  license?: string | null;
  /** Params-review fence: boolean on the wire, integer 0/1 in the row. */
  params_reviewed?: boolean;
}

/**
 * Fence fields mirror the admin ComfyUI surface: blank/absent license is null,
 * the review flag is an integer 0/1, and an omitted key keeps the stored value.
 */
function fenceValues(
  patch: Pick<CreateTemplateInput, "license" | "params_reviewed">,
  current?: PromptTemplateRow,
): { license: string | null; params_reviewed: number } {
  let license = current?.license ?? null;
  if (patch.license !== undefined) {
    license = typeof patch.license === "string" && patch.license.trim() !== "" ? patch.license.trim() : null;
  }

  const params_reviewed = patch.params_reviewed === undefined
    ? current?.params_reviewed ?? 0
    : patch.params_reviewed
    ? 1
    : 0;

  return { license, params_reviewed, };
}

/**
 * Validate a modality/detail pair and serialize the payload for storage.
 *
 * Every write path funnels through here — the user template API, the admin
 * workflow surface, and pack import — so the workflow ingest gate lives here
 * rather than in each caller. A workflow accepted by one path and rejected by
 * another would be a worse bug than either outcome alone.
 * @param input - Create/update payload from the API layer
 * @returns serialized payload on success, or a validation error message
 */
export function serializeTemplateInput(
  input: CreateTemplateInput,
): { ok: true; payload: string } | { ok: false; error: string } {
  if (!MODALITIES.has(input.modality,)) {
    return { ok: false, error: `Invalid modality: ${String(input.modality,)}`, };
  }

  const detail = input.detail_level ?? "balanced";
  if (!DETAIL_LEVELS.includes(detail,)) {
    return { ok: false, error: `Invalid detail_level: ${String(detail,)}`, };
  }

  if (typeof input.name !== "string" || input.name.trim().length === 0) {
    return { ok: false, error: "name is required", };
  }

  if (typeof input.payload !== "object" || input.payload === null) {
    return { ok: false, error: "payload object is required", };
  }

  const probe = parseTemplatePayload(jsonStringifyOr(input.payload,), input.modality,);
  if (!probe) {
    return { ok: false, error: `payload does not match the ${input.modality} template shape`, };
  }

  if (input.modality === "workflow") {
    // The shape probe above cannot see a dead node or a parameter that has no
    // placeholder, and either one fails later inside a generation queue.
    // Chain payloads get their own gate — graph checks do not apply to a
    // list of steps, and step checks do not apply to a graph.
    const candidate = input.payload as Record<string, unknown>;
    if (isChainPayloadShape(candidate,)) {
      const chain = validateChainPayload(input.payload,);
      if (!chain.ok) {
        return { ok: false, error: chain.errors.join("; ",), };
      }

      return { ok: true, payload: jsonStringifyOr(chain.payload,), };
    }

    const ingested = validateWorkflowPayload(input.payload, { unreferencedLive: input.unreferencedLive, },);
    if (!ingested.ok) {
      return { ok: false, error: ingested.errors.join("; ",), };
    }
  }

  return { ok: true, payload: jsonStringifyOr(input.payload,), };
}

/**
 * List a user's templates (all modalities) plus LLM presets.
 * The synthetic guest tier (`userId: null`) owns nothing — it gets the
 * built-in presets only, the read-only catalog the public template surface
 * serves without an account.
 * @param db - Kysely database handle
 * @param userId - Owning user (null = guest tier: presets only)
 * @param modality - Optional modality filter (presets only listed for llm)
 * @returns row summaries plus presets (presets only for llm)
 */
export async function listTemplates(
  db: Kysely<DB>,
  userId: string | null,
  modality?: TemplateModality,
): Promise<TemplateSummary[]> {
  // A guest owns nothing: an unfiltered query would return EVERY user's
  // rows, so the owned-rows query only runs for an authenticated caller.
  let rows: PromptTemplateRow[] = [];
  if (userId !== null) {
    let query = db.selectFrom("prompt_templates",).selectAll().where("owner_id", "=", userId,);
    if (modality) { query = query.where("modality", "=", modality,); }
    rows = await query.orderBy("name", "asc",).execute();
  }

  const summaries: TemplateSummary[] = rows.map((row,) => toSummary(row, userId,));
  if (!modality || modality === "llm") {
    for (const preset of LLM_TEMPLATE_PRESETS) {
      summaries.push({
        id: preset.id,
        modality: "llm",
        name: preset.name,
        description: preset.description,
        model_family: null,
        detail_level: preset.detail_level,
        isPreset: true,
        isOwner: false,
      },);
    }
  }

  return summaries;
}

/**
 * Fetch one template row — user-owned only (presets are not rows).
 * @param db - Kysely database handle
 * @param id - Template id
 * @param userId - Requesting user (ownership enforced)
 * @returns the owned row, or null when missing/not owned
 */
export async function getOwnedTemplate(
  db: Kysely<DB>,
  id: string,
  userId: string,
): Promise<PromptTemplateRow | null> {
  const row = await db.selectFrom("prompt_templates",).selectAll()
    .where("id", "=", id,).where("owner_id", "=", userId,).executeTakeFirst();

  return row ?? null;
}

/**
 * Create a template row.
 * @param db - Kysely database handle
 * @param userId - Owning user
 * @param input - Validated creation input
 * @returns the created row
 * @throws {TemplateValidationError}
 */
export async function createTemplate(
  db: Kysely<DB>,
  userId: string,
  input: CreateTemplateInput,
): Promise<PromptTemplateRow> {
  const serialized = serializeTemplateInput(input,);
  if (!serialized.ok) { throw new TemplateValidationError(serialized.error,); }
  const fence = fenceValues(input,);
  const now = new Date().toISOString();
  const row: PromptTemplateRow = {
    id: uid(),
    owner_id: userId,
    modality: input.modality,
    name: input.name.trim(),
    description: input.description ?? null,
    model_family: input.model_family ?? null,
    detail_level: input.detail_level ?? "balanced",
    payload: serialized.payload,
    created_at: now,
    updated_at: now,
    ...fence,
  };

  await db.insertInto("prompt_templates",).values(row,).execute();
  return row;
}

/**
 * Update an owned template (presets are immutable by construction — they
 * are not rows).
 * @param db - Kysely database handle
 * @param id - Template id
 * @param userId - Requesting user (ownership enforced)
 * @param patch - Partial update; payload must re-match the modality shape
 * @returns the updated row, or null when not found/owned
 * @throws {TemplateValidationError} when the merged input fails serialization
 */
export async function updateTemplate(
  db: Kysely<DB>,
  id: string,
  userId: string,
  patch: Partial<CreateTemplateInput>,
): Promise<PromptTemplateRow | null> {
  const existing = await getOwnedTemplate(db, id, userId,);
  if (!existing) { return null; }
  const fence = fenceValues(patch, existing,);

  const merged: CreateTemplateInput = {
    modality: patch.modality ?? existing.modality,
    name: patch.name ?? existing.name,
    description: patch.description !== undefined ? patch.description : existing.description,
    model_family: patch.model_family !== undefined ? patch.model_family : existing.model_family,
    detail_level: patch.detail_level ?? existing.detail_level,
    payload: patch.payload !== undefined
      ? patch.payload
      : parseTemplatePayload(existing.payload, existing.modality,) ?? {},
  };

  const serialized = serializeTemplateInput(merged,);
  if (!serialized.ok) { throw new TemplateValidationError(serialized.error,); }

  // execute, then re-select (repo-wide convention — this path also owns the
  // not-found case via getOwnedTemplate's 404).
  await db.updateTable("prompt_templates",)
    .set({
      ...merged,
      description: merged.description ?? null,
      payload: serialized.payload,
      ...fence,
      updated_at: new Date().toISOString(),
    },)
    .where("id", "=", id,).where("owner_id", "=", userId,)
    .execute();

  return getOwnedTemplate(db, id, userId,);
}

/**
 * Delete an owned template.
 * @param db - Kysely database handle
 * @param id - Template id
 * @param userId - Requesting user (ownership enforced)
 * @returns true when a row was deleted.
 */
export async function deleteTemplate(db: Kysely<DB>, id: string, userId: string,): Promise<boolean> {
  const result = await db.deleteFrom("prompt_templates",)
    .where("id", "=", id,).where("owner_id", "=", userId,)
    .executeTakeFirst();

  return (result.numDeletedRows ?? 0n) > 0n;
}

/**
 * Summarize a template row for list output.
 * @param row - stored template row
 * @param userId - requesting user (drives the isOwner flag; null = guest,
 *   which owns no rows, so isOwner is always false)
 * @returns the list summary shape
 */
function toSummary(row: PromptTemplateRow, userId: string | null,): TemplateSummary {
  return {
    id: row.id,
    modality: row.modality,
    name: row.name,
    description: row.description,
    model_family: row.model_family,
    detail_level: row.detail_level,
    isPreset: false,
    isOwner: row.owner_id === userId,
  };
}
