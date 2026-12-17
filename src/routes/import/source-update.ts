// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/source-update.ts
//
// Imported-character update check: re-download an actor's remote card
// from its recorded source, compare `character_version` + text fields,
// and (on apply) write back only the selected fields under an
// optimistic `row_version` guard. Manual-only; never touches lore
// entries, assets, or any other column.

import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { parseCharacterCard, } from "../../characters/parser";
import { ChubSource, } from "../../characters/sources/chub";
import { SourceBlockedError, SourceRateLimitedError, } from "../../characters/sources/rate-limiter";
import { defaultCharacterSources, } from "../../characters/sources/registry";
import type { CharacterSource, } from "../../characters/sources/types";
import type { CanonicalCharacter, } from "../../characters/spec";
import type { AuthConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { authenticate, } from "../../middleware/auth";
import { jsonParseOr, } from "../../utils";
import { ActorIdParams, ErrorResponse, } from "../../validation/schemas";
import {
  SourceUpdateApplyBody,
  SourceUpdateApplyResponse,
  SourceUpdateResponse,
} from "../../validation/schemas/character-updates";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";

/** Plugin options. `sources` defaults to the built-in Chub source. */
export interface SourceUpdateRoutesOpts {
  database: Kysely<DB>;
  config: { auth: AuthConfig };
  sources?: CharacterSource[];
  fetchImpl?: typeof fetch;
}

/** Text fields compared/applied: public (card) name -> canonical key + actor column. */
interface TextFieldMapping {
  field: string;
  canonical: keyof CanonicalCharacter;
  column: string;
}

const TEXT_FIELDS: readonly TextFieldMapping[] = [
  { field: "name", canonical: "name", column: "display_name", },
  { field: "description", canonical: "description", column: "description", },
  { field: "personality", canonical: "personality", column: "personality", },
  { field: "appearance", canonical: "appearance", column: "appearance", },
  { field: "scenario", canonical: "scenario", column: "scenario", },
  { field: "first_mes", canonical: "welcome_message", column: "welcome_message", },
  { field: "mes_example", canonical: "mes_example", column: "mes_example", },
  { field: "system_prompt", canonical: "system_prompt", column: "system_prompt", },
  { field: "post_history_instructions", canonical: "post_history_instructions", column: "post_history_instructions", },
  { field: "creator_notes", canonical: "creator_notes", column: "creator_notes", },
];

/** Accepted apply-field aliases: `welcome_message` is the canonical key for `first_mes`. */
const FIELD_ALIASES: Record<string, string> = { welcome_message: "first_mes", };

const VALUE_LIMIT = 200;

type ActorRow = {
  id: string;
  settings: string;
  row_version: number;
  character_version: string | null;
  source_host: string | null;
  source_path: string | null;
  source_url: string | null;
  [column: string]: unknown;
};

/**
 * Authenticate like `POST /actors/import`: direct `authenticate()` call,
 * session user id required.
 * @returns the auth context, or a ready-to-return 401 Response
 */
async function requireUser(
  ctx: { request: Request },
  database: Kysely<DB>,
  authConfig: AuthConfig,
): Promise<{ userId: string; userRole: string | null } | Response> {
  const authResult = await authenticate({ request: ctx.request, database, authConfig, },);
  if (authResult instanceof Response) { return authResult; }
  if (!authResult.context.userId) {
    return jsonError({
      message: "Missing or invalid Authorization header",
      status: HttpStatus.Unauthorized,
    },);
  }

  return { userId: authResult.context.userId, userRole: authResult.context.userRole, };
}

/** Map provider failures onto the public error surface (mirrors remote.ts). */
function sourceErrorResponse(error: unknown,): Response {
  if (error instanceof SourceBlockedError) {
    return jsonError({
      message: error.message,
      status: HttpStatus.ServiceUnavailable,
      data: { code: "source_blocked", retryAfterMs: error.retryAfterMs, },
    },);
  }

  if (error instanceof SourceRateLimitedError) {
    return jsonError({
      message: error.message,
      status: HttpStatus.TooManyRequests,
      data: { code: "rate_limited", retryAfterMs: error.retryAfterMs, },
    },);
  }

  return jsonError({
    message: error instanceof Error ? error.message : "source request failed",
    status: HttpStatus.BadGateway,
  },);
}

/** Provenance recorded in `settings.source` by older imports (pre-columns). */
function settingsSource(settings: string,): { host?: string; remoteId?: string; url?: string } {
  const parsed = jsonParseOr<unknown>(settings ?? "{}", null,);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed,)) { return {}; }
  const stored = (parsed as Record<string, unknown>).source;
  if (!stored || typeof stored !== "object" || Array.isArray(stored,)) { return {}; }
  const s = stored as Record<string, unknown>;
  return {
    host: typeof s.host === "string" ? s.host : undefined,
    remoteId: typeof s.remoteId === "string" ? s.remoteId : undefined,
    url: typeof s.url === "string" ? s.url : undefined,
  };
}

/** Normalise a possibly-null text value for comparison. */
function norm(value: unknown,): string {
  return typeof value === "string" ? value : value == null ? "" : String(value,);
}

/** Truncate a diff value for the UI. */
function short(value: string,): string {
  return value.length > VALUE_LIMIT ? value.slice(0, VALUE_LIMIT,) : value;
}

/**
 * Download + parse the remote card (same parse entry as the import path).
 * @throws provider errors propagate to `sourceErrorResponse`; parse
 * failures become a 502 Response via the returned union handled by callers.
 */
async function fetchRemoteCard(
  provider: CharacterSource,
  remoteId: string,
): Promise<CanonicalCharacter | Response> {
  let bytes: Buffer;
  try {
    bytes = await provider.download(remoteId,);
  } catch (error) {
    return sourceErrorResponse(error,);
  }

  try {
    const result = await parseCharacterCard(bytes, "card.png",);
    return result.character;
  } catch {
    return jsonError({
      message: "source returned an unparseable character card",
      status: HttpStatus.BadGateway,
    },);
  }
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function sourceUpdateRoutes(opts: SourceUpdateRoutesOpts, prefix = "/api",): Elysia {
  const { database, config, fetchImpl, } = opts;
  const sources: CharacterSource[] = opts.sources ??
    (fetchImpl ? [new ChubSource({ fetchImpl, },),] : defaultCharacterSources());

  async function loadOwnedActor(actorId: string, userId: string,): Promise<ActorRow | null> {
    const row = await database
      .selectFrom("actors",)
      .select([
        "id",
        "display_name",
        "description",
        "personality",
        "appearance",
        "scenario",
        "welcome_message",
        "mes_example",
        "system_prompt",
        "post_history_instructions",
        "creator_notes",
        "character_version",
        "row_version",
        "settings",
        "source_host",
        "source_path",
        "source_url",
      ],)
      .where("id", "=", actorId,)
      .where("user_id", "=", userId,)
      .executeTakeFirst();

    return (row as ActorRow | undefined) ?? null;
  }

  /** Resolve (provider, remoteId, host) for an actor, or null when unsupported. */
  function resolveSource(actor: ActorRow,): { provider: CharacterSource; remoteId: string; host: string } | null {
    const stored = settingsSource(actor.settings,);
    const host = actor.source_host ?? stored.host ?? null;
    const remoteId = actor.source_path ?? stored.remoteId ?? null;
    if (!host || !remoteId) { return null; }
    const provider = sources.find((s,) => s.hosts.includes(host,) || s.id === host);
    return provider ? { provider, remoteId, host, } : null;
  }

  function unsupportedSource(): Response {
    return jsonError({
      message: "character has no supported remote source",
      status: HttpStatus.NotFound,
      data: { code: "unsupported_source", },
    },);
  }

  return new Elysia({ name: "import-source-update", },)
    .get(`${prefix}/actors/:actorId/source-update`, async (ctx,) => {
      const auth = await requireUser(ctx, database, config.auth,);
      if (auth instanceof Response) { return auth; }

      const actor = await loadOwnedActor(ctx.params.actorId, auth.userId,);
      if (!actor) {
        return jsonError({ message: "actor not found", status: HttpStatus.NotFound, },);
      }

      const resolved = resolveSource(actor,);
      if (!resolved) { return unsupportedSource(); }

      const remote = await fetchRemoteCard(resolved.provider, resolved.remoteId,);
      if (remote instanceof Response) { return remote; }

      const localVersion = actor.character_version ?? null;
      const remoteVersion = remote.character_version ?? null;
      const status = localVersion && remoteVersion
        ? (localVersion === remoteVersion ? "current" : "update_available")
        : "unknown";

      const diff = TEXT_FIELDS.flatMap((entry,) => {
        const localValue = norm(actor[entry.column],);
        const remoteValue = norm(remote[entry.canonical],);
        return localValue === remoteValue
          ? []
          : [{
            field: entry.field,
            localValue: short(localValue,),
            remoteValue: short(remoteValue,),
          },];
      },);

      return jsonResponse({
        status,
        localVersion,
        remoteVersion,
        sourceHost: resolved.host,
        diff,
      },);
    }, {
      params: ActorIdParams,
      response: {
        200: SourceUpdateResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        429: ErrorResponse,
        502: ErrorResponse,
        503: ErrorResponse,
      },
      detail: {
        summary: "Check an imported character for source updates",
        description:
          "Re-download the actor's remote card, compare character_version and text fields, and report the differing fields.",
        tags: ["Import",],
      },
    },)
    .post(`${prefix}/actors/:actorId/source-update/apply`, async (ctx,) => {
      const auth = await requireUser(ctx, database, config.auth,);
      if (auth instanceof Response) { return auth; }

      const submitted: string[] = Array.isArray(ctx.body?.fields,) ? ctx.body.fields : [];
      const normalized = submitted.map((f,) => FIELD_ALIASES[f] ?? f);
      const known = new Set(TEXT_FIELDS.map((e,) => e.field),);
      if (submitted.length === 0 || normalized.some((f,) => !known.has(f,))) {
        return jsonError({
          message: "fields must be a non-empty subset of the supported text fields",
          status: HttpStatus.BadRequest,
        },);
      }

      const actor = await loadOwnedActor(ctx.params.actorId, auth.userId,);
      if (!actor) {
        return jsonError({ message: "actor not found", status: HttpStatus.NotFound, },);
      }

      const resolved = resolveSource(actor,);
      if (!resolved) { return unsupportedSource(); }

      const remote = await fetchRemoteCard(resolved.provider, resolved.remoteId,);
      if (remote instanceof Response) { return remote; }

      const update: Record<string, unknown> = {};
      for (const field of new Set(normalized,)) {
        const entry = TEXT_FIELDS.find((e,) => e.field === field)!;
        const value = remote[entry.canonical];
        update[entry.column] = typeof value === "string" ? value : value == null ? null : String(value,);
      }

      const remoteVersion = remote.character_version ?? null;
      if (remoteVersion !== null) { update.character_version = remoteVersion; }
      update.row_version = actor.row_version + 1;

      const result = await database
        .updateTable("actors",)
        .set(update,)
        .where("id", "=", actor.id,)
        .where("user_id", "=", auth.userId,)
        .where("row_version", "=", actor.row_version,)
        .executeTakeFirst();

      if (!result || result.numUpdatedRows === BigInt(0,)) {
        return jsonError({
          message: "actor was modified concurrently",
          status: HttpStatus.Conflict,
          data: { code: "version_conflict", },
        },);
      }

      return jsonResponse({
        applied: submitted,
        characterVersion: remoteVersion ?? actor.character_version ?? null,
      },);
    }, {
      params: ActorIdParams,
      body: SourceUpdateApplyBody,
      response: {
        200: SourceUpdateApplyResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
        429: ErrorResponse,
        502: ErrorResponse,
        503: ErrorResponse,
      },
      detail: {
        summary: "Apply selected source-update fields to an imported character",
        description:
          "Re-download the remote card and write only the selected text fields, bumping character_version and row_version under an optimistic guard.",
        tags: ["Import",],
      },
    },);
}
