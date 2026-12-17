// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// character-sources.ts
//
// "Find characters" page (`/partials/character-sources/search`): provider
// selector fed by GET /api/v1/character-sources, paginated remote search,
// and per-result import via POST /api/v1/actors/import-remote. A successful
// import fires the house `character:imported` document event (bubbling, so
// the htmx.ts listener shows the toast and refreshes the characters grid),
// exactly like the file import modal's hx-success-event.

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

const PAGE_SIZE = 24;
const DEBOUNCE_MS = 400;

/**
 * Whether a health value disables selecting/searching that provider.
 * @param health - Provider health from the API.
 * @returns True for blocked/needs_key.
 */
function isDisabledHealth(health: string,): boolean {
  return health === "blocked" || health === "needs_key";
}

/**
 * Parse a JSON response body into a plain record ({} on any failure).
 * @param res - Response to read.
 * @returns Parsed body object, or an empty record.
 */
async function bodyRecord(res: Response,): Promise<Record<string, unknown>> {
  return jsonParseOr<Record<string, unknown>>(await res.text(), {},);
}

/**
 * Numeric field from an unknown body, else undefined.
 * @param body - Parsed body.
 * @param key - Field name.
 * @returns The finite number, or undefined.
 */
function numField(body: Record<string, unknown>, key: string,): number | undefined {
  const v = body[key];
  return typeof v === "number" && Number.isFinite(v,) ? v : undefined;
}

/**
 * Nested error payload (`data`) of the house jsonError envelope
 * ({message, code:<ErrorCode>, data:{code, retryAfterMs?, actorId?}}).
 * @param body - Parsed error body.
 * @returns The nested data record, or {} when absent/not an object.
 */
function errData(body: Record<string, unknown>,): Record<string, unknown> {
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
function errCode(body: Record<string, unknown>,): string | undefined {
  const c = errData(body,).code ?? body.code;
  return typeof c === "string" ? c : undefined;
}

globalThis.characterSources = function(): CharacterSourcesState {
  // Monotonic request id: a slow earlier response must never overwrite a
  // newer one (same guard as omni-search).
  let requestSeq = 0;
  // ponytail: single page-level timers (one search box, one countdown) —
  // per-component maps only if this page ever hosts multiple searches.
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let rateTimer: ReturnType<typeof setInterval> | undefined;

  const state: CharacterSourcesState = {
    kind: "characters",
    actorsList: [],
    selectedActorId: "",
    providers: [],
    providerId: "",
    q: "",
    tags: "",
    excludeTags: "",
    nsfw: false,
    sort: "",
    page: 1,
    pageSize: PAGE_SIZE,
    total: 0,
    items: [],
    loading: false,
    error: false,
    blocked: false,
    hasSearched: false,
    rateLimitSeconds: 0,

    async init() {
      await this.loadActors();
      await this.loadProviders();
      if (this.providerId && !this.selectedProviderDisabled()) {
        await this.search();
      }
    },

    async loadActors() {
      try {
        const res = await apiFetch(`/api/v1/actors`,);
        if (!res.ok) { return; }
        const body = jsonParseOr<unknown>(await res.text(), null,);
        const list = Array.isArray(body,) ? body : (body as { data?: unknown })?.data;
        this.actorsList = (Array.isArray(list,) ? list : [])
          .filter((a,): a is CharacterSourceActor =>
            typeof a === "object" && a !== null && typeof (a as { id?: unknown }).id === "string"
          )
          .map((a,) => ({ id: a.id, display_name: a.display_name, name: a.name, }));

        if (!this.actorsList.some((a,) => a.id === this.selectedActorId)) {
          this.selectedActorId = this.actorsList[0]?.id ?? "";
        }
      } catch { /* actors picker is optional until lorebooks kind is used */ }
    },

    onKindChange() {
      this.page = 1;
      this.items = [];
      this.total = 0;
      this.hasSearched = false;
      this.blocked = false;
      void this.search();
    },

    async loadProviders() {
      try {
        const res = await apiFetch(`/api/v1/character-sources`,);
        if (!res.ok) { throw new Error(`character-sources failed: ${String(res.status,)}`,); }
        const data = jsonParseOr<unknown[]>(await res.text(), [],);
        this.providers = (Array.isArray(data,) ? data : [])
          .filter((p,): p is CharacterSourceProvider => {
            if (typeof p !== "object" || p === null) { return false; }
            const r = p as Record<string, unknown>;
            return typeof r.id === "string" && typeof r.label === "string";
          },)
          .map((p,) => ({ id: p.id, label: p.label, health: p.health ?? "ok", }));

        const firstEnabled = this.providers.find((p,) => !isDisabledHealth(p.health,));
        this.providerId = (firstEnabled ?? this.providers[0])?.id ?? "";
      } catch {
        this.error = true;
      }
    },

    async search() {
      if (!this.providerId || this.selectedProviderDisabled() || this.rateLimitSeconds > 0) { return; }
      const seq = requestSeq + 1;
      requestSeq = seq;
      this.loading = true;
      this.error = false;
      this.blocked = false;
      const params = new URLSearchParams({
        page: String(this.page,),
        pageSize: String(this.pageSize,),
        nsfw: String(this.nsfw,),
      },);

      if (this.q.trim()) { params.set("q", this.q.trim(),); }
      if (this.tags.trim()) { params.set("tags", this.tags.trim(),); }
      if (this.excludeTags.trim()) { params.set("excludeTags", this.excludeTags.trim(),); }
      if (this.sort) { params.set("sort", this.sort,); }
      const segment = this.kind === "lorebooks" ? "lorebook-search" : "search";
      const url = `/api/v1/character-sources/${encodeURIComponent(this.providerId,)}/${segment}?${params.toString()}`;
      try {
        const res = await apiFetch(url,);
        if (seq !== requestSeq) { return; }
        if (res.status === 429 || res.status === 503) {
          const body = await bodyRecord(res,);
          const code = errCode(body,);
          if (res.status === 429 || code === "rate_limited") {
            this.startRateLimit(
              numField(errData(body,), "retryAfterMs",) ?? numField(body, "retryAfterMs",) ?? 60_000,
            );

            return;
          }

          this.blocked = true;
          this.items = [];
          this.total = 0;
          return;
        }

        if (!res.ok) { throw new Error(`character search failed: ${String(res.status,)}`,); }
        const data = jsonParseOr<{ items?: CharacterSourceItem[]; total?: number; page?: number }>(
          await res.text(),
          {},
        );

        this.items = (data.items ?? []).map((item,) => ({
          ...item,
          importState: "" as const,
          avatarBroken: false,
          thumbUrl: item.avatarUrl
            ? `/api/v1/character-sources/${item.provider}/thumbnail/${item.remoteId}`
            : undefined,
        }));

        this.total = typeof data.total === "number" ? data.total : this.items.length;
        if (typeof data.page === "number") { this.page = data.page; }
        this.hasSearched = true;
      } catch {
        if (seq !== requestSeq) { return; }
        this.error = true;
        this.items = [];
        this.total = 0;
      } finally {
        if (seq === requestSeq) { this.loading = false; }
      }
    },

    startRateLimit(ms: number,) {
      this.rateLimitSeconds = Math.max(1, Math.ceil(ms / 1000,),);
      clearInterval(rateTimer,);
      rateTimer = setInterval(() => {
        this.rateLimitSeconds -= 1;
        if (this.rateLimitSeconds <= 0) {
          this.rateLimitSeconds = 0;
          clearInterval(rateTimer,);
          rateTimer = undefined;
        }
      }, 1000,);

      // Timers are NodeJS.Timeout under bun types but number in DOM lib;
      // unref (when present) keeps a test/batch process from hanging.
      const handle = rateTimer as { unref?: () => void } | undefined;
      handle?.unref?.();
    },

    onFilterInput() {
      this.page = 1;
      clearTimeout(searchTimer,);
      searchTimer = setTimeout(() => {
        void this.search();
      }, DEBOUNCE_MS,);

      const handle = searchTimer as { unref?: () => void } | undefined;
      handle?.unref?.();
    },

    onProviderChange() {
      this.page = 1;
      this.items = [];
      this.total = 0;
      this.hasSearched = false;
      this.blocked = false;
      void this.search();
    },

    async nextPage() {
      if (!this.canNext()) { return; }
      this.page += 1;
      await this.search();
    },

    async prevPage() {
      if (!this.canPrev()) { return; }
      this.page -= 1;
      await this.search();
    },

    totalPages() {
      return Math.max(1, Math.ceil(this.total / this.pageSize,),);
    },

    canPrev() {
      return this.page > 1 && this.rateLimitSeconds === 0 && !this.loading;
    },

    canNext() {
      return this.page < this.totalPages() && this.rateLimitSeconds === 0 && !this.loading;
    },

    providerHealth(id: string,) {
      return this.providers.find((p,) => p.id === id)?.health;
    },

    providerDisabled(id: string,) {
      const health = this.providerHealth(id,);
      return health !== undefined && isDisabledHealth(health,);
    },

    selectedProviderDisabled() {
      return this.providerDisabled(this.providerId,);
    },

    healthLabel(health: string,) {
      return t(`characterSources.health.${health}`,);
    },

    providerOptionLabel(p: CharacterSourceProvider,) {
      return `${p.label} (${this.healthLabel(p.health,)})`;
    },

    initials(item: CharacterSourceItem,) {
      const words = item.name.trim().split(/\s+/,).filter(Boolean,);
      const text = words.length > 1
        ? (words[0]![0] ?? "") + (words[1]![0] ?? "")
        : (words[0]?.slice(0, 2,) ?? "?");

      return text.toUpperCase();
    },

    avatarError(item: CharacterSourceItem,) {
      item.avatarBroken = true;
    },

    downloadsLabel(item: CharacterSourceItem,) {
      return t("characterSources.downloads", { count: item.downloads ?? 0, },);
    },

    async importItem(item: CharacterSourceItem,) {
      if (
        item.importState === "importing" || item.importState === "imported" || item.importState === "already_imported"
      ) { return; }

      if (this.rateLimitSeconds > 0) { return; }
      item.importState = "importing";
      try {
        const isLorebook = this.kind === "lorebooks";
        const res = await apiFetch(
          isLorebook
            ? `/api/v1/actors/${encodeURIComponent(this.selectedActorId,)}/import-lorebook`
            : `/api/v1/actors/import-remote`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", },
            body: jsonBody({ provider: item.provider, remoteId: item.remoteId, },),
          },
        );

        const body = await bodyRecord(res,);
        const code = errCode(body,);
        if (res.status === 201) {
          item.importState = "imported";
          // House listeners live on document (htmx.ts toast + grid refresh)
          // and the spec asks for a window event; dispatch a fresh bubbling
          // event to both targets. ponytail: a future window listener would
          // see it twice (bubbled + direct) — dedupe there if one appears.
          const detail = {
            actorId: typeof body.id === "string" ? body.id : (isLorebook ? this.selectedActorId : null),
            provider: item.provider,
            remoteId: item.remoteId,
          };

          globalThis.document?.dispatchEvent(new CustomEvent("character:imported", { bubbles: true, detail, },),);
          globalThis.dispatchEvent(new CustomEvent("character:imported", { bubbles: true, detail, },),);
          return;
        }

        if (res.status === 409 || code === "already_imported") {
          item.importState = "already_imported";
          return;
        }

        if (res.status === 429 || code === "rate_limited") {
          item.importState = "";
          this.startRateLimit(numField(errData(body,), "retryAfterMs",) ?? numField(body, "retryAfterMs",) ?? 60_000,);
          return;
        }

        if (res.status === 503 || code === "source_blocked") {
          item.importState = "";
          this.blocked = true;
          return;
        }

        item.importState = "";
        showToast("error", typeof body.message === "string" ? body.message : t("characterSources.importFailed",),);
      } catch {
        item.importState = "";
        showToast("error", t("characterSources.importFailed",),);
      }
    },
  };

  return state;
};
