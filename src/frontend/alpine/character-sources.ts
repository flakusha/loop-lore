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

import {
  bodyRecordFrom,
  errCode,
  errData,
  importSourceItem,
  isDisabledHealth,
  loadSourceActors,
  loadSourceProviders,
  numField,
} from "./character-sources-helpers";
import type {
  CharacterImportState,
  CharacterSourceActor,
  CharacterSourceHealth,
  CharacterSourceItem,
  CharacterSourceKind,
  CharacterSourceProvider,
  CharacterSourcesState,
} from "./character-sources-helpers";
import { t, } from "./i18n";
import { jsonParseOr, } from "./json";

export type {
  CharacterImportState,
  CharacterSourceActor,
  CharacterSourceHealth,
  CharacterSourceItem,
  CharacterSourceKind,
  CharacterSourceProvider,
  CharacterSourcesState,
};

const PAGE_SIZE = 24;
const DEBOUNCE_MS = 400;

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
      await loadSourceActors(this,);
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
      await loadSourceProviders(this,);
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
      } catch (error) {
        if (seq !== requestSeq) { return; }
        const status = (error as { status?: number } | null)?.status ?? 0;
        if (status === 429 || status === 503) {
          const body = bodyRecordFrom((error as { body?: unknown } | null)?.body,);
          const code = errCode(body,);
          if (status === 429 || code === "rate_limited") {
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
      await importSourceItem(this, item,);
    },
  };

  return state;
};
