// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// character-sources-helpers.ts
//
// Shared types and behaviour for the "Find characters" page
// (`/partials/character-sources/search`): provider/actor loading and
// per-result import. Extracted verbatim from character-sources.ts;
// the Alpine factory there delegates to these functions and
// re-exports the types.

import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";

export type CharacterSourceHealth = "ok" | "rate_limited" | "blocked" | "needs_key";

export interface CharacterSourceProvider {
  id: string;
  label: string;
  health: CharacterSourceHealth;
}

export type CharacterImportState = "" | "importing" | "imported" | "already_imported";

export interface CharacterSourceItem {
  provider: string;
  remoteId: string;
  name: string;
  creator?: string;
  description?: string;
  tags: string[];
  nsfw: boolean;
  avatarUrl?: string;
  downloads?: number;
  updatedAt?: string;
  /** UI-only card state (not sent to the API). */
  importState?: CharacterImportState;
  avatarBroken?: boolean;
  thumbUrl?: string;
}

export type CharacterSourceKind = "characters" | "lorebooks";

export interface CharacterSourceActor {
  id: string;
  display_name?: string;
  name?: string;
}

export interface CharacterSourcesState {
  kind: CharacterSourceKind;
  actorsList: CharacterSourceActor[];
  selectedActorId: string;
  providers: CharacterSourceProvider[];
  providerId: string;
  q: string;
  tags: string;
  excludeTags: string;
  nsfw: boolean;
  sort: string;
  page: number;
  pageSize: number;
  total: number;
  items: CharacterSourceItem[];
  loading: boolean;
  error: boolean;
  blocked: boolean;
  hasSearched: boolean;
  /** Seconds until search/import re-enable after a 429 (0 = not limited). */
  rateLimitSeconds: number;
  init: () => Promise<void>;
  loadActors: () => Promise<void>;
  onKindChange: () => void;
  loadProviders: () => Promise<void>;
  search: () => Promise<void>;
  startRateLimit: (ms: number,) => void;
  onFilterInput: () => void;
  onProviderChange: () => void;
  nextPage: () => Promise<void>;
  prevPage: () => Promise<void>;
  totalPages: () => number;
  canPrev: () => boolean;
  canNext: () => boolean;
  providerHealth: (id: string,) => CharacterSourceHealth | undefined;
  providerDisabled: (id: string,) => boolean;
  selectedProviderDisabled: () => boolean;
  healthLabel: (health: string,) => string;
  providerOptionLabel: (p: CharacterSourceProvider,) => string;
  initials: (item: CharacterSourceItem,) => string;
  avatarError: (item: CharacterSourceItem,) => void;
  downloadsLabel: (item: CharacterSourceItem,) => string;
  importItem: (item: CharacterSourceItem,) => Promise<void>;
}

/**
 * Whether a health value disables selecting/searching that provider.
 * @param health - Provider health from the API.
 * @returns True for blocked/needs_key.
 */
export function isDisabledHealth(health: string,): boolean {
  return health === "blocked" || health === "needs_key";
}

/**
 * Parse a JSON response body into a plain record ({} on any failure).
 * @param res - Response to read.
 * @returns Parsed body object, or an empty record.
 */
export async function bodyRecord(res: Response,): Promise<Record<string, unknown>> {
  return jsonParseOr<Record<string, unknown>>(await res.text(), {},);
}

/**
 * Parse a thrown error body (object or JSON string) into a plain record.
 * @param value - error.body from a thrown fetch failure
 * @returns Parsed body object, or an empty record.
 */
export function bodyRecordFrom(value: unknown,): Record<string, unknown> {
  if (typeof value === "string") { return jsonParseOr<Record<string, unknown>>(value, {},); }
  if (typeof value === "object" && value !== null) { return value as Record<string, unknown>; }
  return {};
}

/**
 * Numeric field from an unknown body, else undefined.
 * @param body - Parsed body.
 * @param key - Field name.
 * @returns The finite number, or undefined.
 */
export function numField(body: Record<string, unknown>, key: string,): number | undefined {
  const v = body[key];
  return typeof v === "number" && Number.isFinite(v,) ? v : undefined;
}

/**
 * Nested error payload (`data`) of the house jsonError envelope
 * ({message, code:<ErrorCode>, data:{code, retryAfterMs?, actorId?}}).
 * @param body - Parsed error body.
 * @returns The nested data record, or {} when absent/not an object.
 */
export function errData(body: Record<string, unknown>,): Record<string, unknown> {
  const d = body.data;
  if (typeof d !== "object" || d === null) { return {}; }
  const record = d as Record<string, unknown>;
  return record;
}

/**
 * Machine code of an error body: `data.code` first, top-level `code` as
 * fallback (older/stub shapes).
 * @param body - Parsed error body.
 * @returns The machine code string, or undefined.
 */
export function errCode(body: Record<string, unknown>,): string | undefined {
  const c = errData(body,).code ?? body.code;
  return typeof c === "string" ? c : undefined;
}

/** Load the actor picker list (lorebook imports target a selected actor). */
export async function loadSourceActors(
  state: Pick<CharacterSourcesState, "actorsList" | "selectedActorId">,
): Promise<void> {
  try {
    const res = await apiFetch(`/api/v1/actors`,);
    const body = jsonParseOr<unknown>(await res.text(), null,);
    const list = Array.isArray(body,) ? body : (body as { data?: unknown })?.data;
    state.actorsList = (Array.isArray(list,) ? list : [])
      .filter((a,): a is CharacterSourceActor =>
        typeof a === "object" && a !== null && typeof (a as { id?: unknown }).id === "string"
      )
      .map((a,) => ({ id: a.id, display_name: a.display_name, name: a.name, }));

    if (!state.actorsList.some((a,) => a.id === state.selectedActorId)) {
      state.selectedActorId = state.actorsList[0]?.id ?? "";
    }
  } catch { /* actors picker is optional until lorebooks kind is used */ }
}

/** Load the provider selector list and pick the first enabled provider. */
export async function loadSourceProviders(
  state: Pick<CharacterSourcesState, "providers" | "providerId" | "error">,
): Promise<void> {
  try {
    const res = await apiFetch(`/api/v1/character-sources`,);
    const data = jsonParseOr<unknown[]>(await res.text(), [],);
    state.providers = (Array.isArray(data,) ? data : [])
      .filter((p,): p is CharacterSourceProvider => {
        if (typeof p !== "object" || p === null) { return false; }
        const r = p as Record<string, unknown>;
        return typeof r.id === "string" && typeof r.label === "string";
      },)
      .map((p,) => ({ id: p.id, label: p.label, health: p.health ?? "ok", }));

    const firstEnabled = state.providers.find((p,) => !isDisabledHealth(p.health,));
    state.providerId = (firstEnabled ?? state.providers[0])?.id ?? "";
  } catch {
    state.error = true;
  }
}

/** Import one search result (character card or lorebook) for the selected actor. */
export async function importSourceItem(
  state: CharacterSourcesState,
  item: CharacterSourceItem,
): Promise<void> {
  if (
    item.importState === "importing" || item.importState === "imported" || item.importState === "already_imported"
  ) { return; }

  if (state.rateLimitSeconds > 0) { return; }
  item.importState = "importing";
  try {
    const isLorebook = state.kind === "lorebooks";
    const res = await apiFetch(
      isLorebook
        ? `/api/v1/actors/${encodeURIComponent(state.selectedActorId,)}/import-lorebook`
        : `/api/v1/actors/import-remote`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ provider: item.provider, remoteId: item.remoteId, },),
      },
    );

    if (res.status === 201) {
      const body = await bodyRecord(res,);
      item.importState = "imported";
      // House listeners live on document (htmx.ts toast + grid refresh)
      // and the spec asks for a window event; dispatch a fresh bubbling
      // event to both targets. ponytail: a future window listener would
      // see it twice (bubbled + direct) — dedupe there if one appears.
      const detail = {
        actorId: typeof body.id === "string" ? body.id : (isLorebook ? state.selectedActorId : null),
        provider: item.provider,
        remoteId: item.remoteId,
      };

      globalThis.document?.dispatchEvent(new CustomEvent("character:imported", { bubbles: true, detail, },),);
      globalThis.dispatchEvent(new CustomEvent("character:imported", { bubbles: true, detail, },),);
      return;
    }

    item.importState = "";
    showToast("error", t("characterSources.importFailed",),);
  } catch (error) {
    const status = (error as { status?: number } | null)?.status ?? 0;
    const body = bodyRecordFrom((error as { body?: unknown } | null)?.body,);
    const code = errCode(body,);

    if (status === 409 || code === "already_imported") {
      item.importState = "already_imported";
      return;
    }

    if (status === 429 || code === "rate_limited") {
      item.importState = "";
      state.startRateLimit(numField(errData(body,), "retryAfterMs",) ?? numField(body, "retryAfterMs",) ?? 60_000,);
      return;
    }

    if (status === 503 || code === "source_blocked") {
      item.importState = "";
      state.blocked = true;
      return;
    }

    item.importState = "";
    showToast(
      "error",
      status ? getThrownErrorMessage(error, t("characterSources.importFailed",),) : t("characterSources.importFailed",),
    );
  }
}
