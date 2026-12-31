// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 300

// src/frontend/alpine/rag.ts
//
// RAG knowledge panel (`/views/rag`, F6 minimal upload/search/status):
// drives the F6 routes only — paginated metadata document list, POST
// /rag/query search box, JSON text upload, and the ephemeral history
// read. Scope is a worldId the user supplies (routes require one);
// permission gating stays server-side. Query text lives only in this
// component's in-memory state: never persisted client-side (RQ-1/RD-9).

import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";
import { createRagCitationState, } from "./rag-citation";
import type {
  RagChunkHit,
  RagDocumentSummary,
  RagHistoryItem,
  RagPanelState,
} from "./types";

/** Documents per page (server clamps pageSize to 100; panel stays small). */
const PAGE_SIZE = 20;

const EMPTY_DOCS: RagDocumentSummary[] = [];
const EMPTY_CHUNKS: RagChunkHit[] = [];
const EMPTY_HISTORY: RagHistoryItem[] = [];

globalThis.ragPanel = function(): RagPanelState {
  // Monotonic request ids: a slow earlier response must never overwrite a
  // newer one (mirrors omni-search).
  let docsSeq = 0;
  let querySeq = 0;
  let actionSeq = 0;

  // Picked file input (not reactive state: the byte payload never needs to
  // re-render anything; extension pre-check runs at pick time).
  let pickedFile: File | null = null;

  return {
    ...createRagCitationState(),
    worldId: "",
    documents: [...EMPTY_DOCS,],
    page: 1,
    totalPages: 0,
    docsLoading: false,
    docsError: false,
    docsLoaded: false,
    docActionBusy: null,
    docActionError: false,

    q: "",
    queryLoading: false,
    queryError: false,
    queried: "",
    chunks: [...EMPTY_CHUNKS,],

    history: [...EMPTY_HISTORY,],
    historyLoaded: false,

    configLoaded: false,
    topKDefault: 0,
    rateLimitMax: 0,

    uploadTitle: "",
    uploadText: "",
    uploading: false,
    uploadError: false,
    uploadFileUnsupported: false,
    uploadDone: false,

    /**
     * Seed scope from ?worldId= when present, then load config and history
     * (always) and the first document page (only with a scope).
     * @returns {Promise<void>}
     */
    async init() {
      const fromUrl = new URLSearchParams(globalThis.location.search,).get("worldId",);
      if (fromUrl) { this.worldId = fromUrl; }
      await this.loadConfig();
      await this.loadHistory();
      if (this.worldId.trim() !== "") { await this.loadDocuments(1,); }
    },

    /**
     * Load one metadata page of documents for the current world scope.
     * @param pageToLoad - 1-based page (default: current page)
     * @returns {Promise<void>}
     */
    async loadDocuments(pageToLoad?: number,) {
      const worldId = this.worldId.trim();
      const seq = docsSeq + 1;
      docsSeq = seq;

      if (worldId === "") {
        this.docsLoading = false;
        this.documents = [...EMPTY_DOCS,];
        this.docsLoaded = false;
        return;
      }

      const page = Math.max(1, pageToLoad ?? this.page,);
      this.docsLoading = true;
      this.docsError = false;
      try {
        const res = await apiFetch(
          `/api/v1/rag/documents?worldId=${encodeURIComponent(worldId,)}&page=${String(page,)}&pageSize=${
            String(PAGE_SIZE,)
          }`,
        );

        if (seq !== docsSeq) { return; }
        if (!res.ok) { throw new Error(`rag documents failed: ${String(res.status,)}`,); }
        const data = jsonParseOr<{ data?: RagDocumentSummary[]; pagination?: { totalPages?: number } }>(
          await res.text(),
          {},
        );

        this.page = page;
        this.totalPages = data.pagination?.totalPages ?? 0;
        this.documents = data.data ?? [];
        this.docsLoaded = true;
      } catch {
        if (seq !== docsSeq) { return; }
        this.docsError = true;
        this.documents = [...EMPTY_DOCS,];
        this.docsLoaded = true;
      } finally {
        if (seq === docsSeq) { this.docsLoading = false; }
      }
    },

    /**
     * Delete one document in the current scope, then refresh the page.
     * @param id - document id from the loaded list
     */
    async deleteDocument(id: string,) {
      if (this.docActionBusy !== null) { return; }
      const seq = actionSeq + 1;
      actionSeq = seq;
      this.docActionBusy = id;
      this.docActionError = false;
      try {
        const res = await apiFetch(
          `/api/v1/rag/documents/${encodeURIComponent(id,)}`,
          { method: "DELETE", },
        );

        if (seq !== actionSeq) { return; }
        if (!res.ok) { throw new Error(`rag delete failed: ${String(res.status,)}`,); }
        jsonParseOr<{ status?: string }>(await res.text(), {},);
        await this.loadDocuments(this.page,);
      } catch {
        if (seq !== actionSeq) { return; }
        this.docActionError = true;
      } finally {
        if (seq === actionSeq) { this.docActionBusy = null; }
      }
    },

    /**
     * Re-embed one document with the current embedding model, then refresh
     * the page so the updated status/chunk count is visible.
     * @param id - document id from the loaded list
     */
    async reindexDocument(id: string,) {
      if (this.docActionBusy !== null) { return; }
      const seq = actionSeq + 1;
      actionSeq = seq;
      this.docActionBusy = id;
      this.docActionError = false;
      try {
        const res = await apiFetch(
          `/api/v1/rag/documents/${encodeURIComponent(id,)}/reindex`,
          { method: "POST", },
        );

        if (seq !== actionSeq) { return; }
        if (!res.ok) { throw new Error(`rag reindex failed: ${String(res.status,)}`,); }
        jsonParseOr<{ status?: string }>(await res.text(), {},);
        await this.loadDocuments(this.page,);
      } catch {
        if (seq !== actionSeq) { return; }
        this.docActionError = true;
      } finally {
        if (seq === actionSeq) { this.docActionBusy = null; }
      }
    },

    /**
     * Whether a previous document page exists.
     * @returns {boolean}
     */
    canPrevPage() {
      return this.page > 1;
    },

    /**
     * Whether a next document page exists.
     * @returns {boolean}
     */
    canNextPage() {
      return this.totalPages > 0 && this.page < this.totalPages;
    },

    /**
     * "Page X of Y" pagination label.
     * @returns {string}
     */
    pageLabel() {
      return t("rag.pageOf", { page: String(this.page,), total: String(this.totalPages,), },);
    },

    /**
     * Run a scoped POST /rag/query for the current input.
     * @returns {Promise<void>}
     */
    async runQuery() {
      const q = this.q.trim();
      const worldId = this.worldId.trim();
      const seq = querySeq + 1;
      querySeq = seq;

      if (q === "" || worldId === "") {
        this.queryLoading = false;
        this.queryError = false;
        this.queried = "";
        this.chunks = [...EMPTY_CHUNKS,];
        return;
      }

      this.queryLoading = true;
      this.queryError = false;
      try {
        const res = await apiFetch("/api/v1/rag/query", {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ query: q, scope: { worldId, }, },),
        },);

        if (seq !== querySeq) { return; }
        if (!res.ok) { throw new Error(`rag query failed: ${String(res.status,)}`,); }
        const data = jsonParseOr<{ chunks?: RagChunkHit[] }>(await res.text(), {},);
        this.queried = q;
        this.chunks = data.chunks ?? [];
      } catch {
        if (seq !== querySeq) { return; }
        this.queryError = true;
        this.queried = "";
        this.chunks = [...EMPTY_CHUNKS,];
      } finally {
        if (seq === querySeq) { this.queryLoading = false; }
      }
    },

    /**
     * No-results heading with the searched text interpolated.
     * @returns {string}
     */
    noResultsLabel() {
      return t("rag.noResults", { query: this.queried, },);
    },

    /**
     * Load the ephemeral server history (empty in v1, RQ-1). Failure is
     * non-fatal: the section simply stays in its loaded-empty state.
     * @returns {Promise<void>}
     */
    async loadHistory() {
      try {
        const res = await apiFetch("/api/v1/rag/history",);
        if (!res.ok) { throw new Error(`rag history failed: ${String(res.status,)}`,); }
        const data = jsonParseOr<{ items?: RagHistoryItem[] }>(await res.text(), {},);
        this.history = data.items ?? [];
      } catch {
        this.history = [...EMPTY_HISTORY,];
      } finally {
        this.historyLoaded = true;
      }
    },

    /**
     * Load the query-budget hint from GET /rag/config. Failure is non-fatal:
     * the hint stays hidden and search still works.
     * @returns {Promise<void>}
     */
    async loadConfig() {
      try {
        const res = await apiFetch("/api/v1/rag/config",);
        if (!res.ok) { throw new Error(`rag config failed: ${String(res.status,)}`,); }
        const data = jsonParseOr<
          { topK?: { default?: number }; queryRateLimit?: { maxRequests?: number } }
        >(await res.text(), {},);

        this.topKDefault = data.topK?.default ?? this.topKDefault;
        this.rateLimitMax = data.queryRateLimit?.maxRequests ?? this.rateLimitMax;
        this.configLoaded = true;
      } catch {
        this.configLoaded = false;
      }
    },

    /**
     * Localized query-budget hint.
     * @returns {string}
     */
    configLabel() {
      return t("rag.configHint", {
        topK: String(this.topKDefault,),
        rateLimit: String(this.rateLimitMax,),
      },);
    },

    /**
     * Upload the typed text as a manual document in the current scope,
     * then refresh the first document page.
     * @returns {Promise<void>}
     */
    async upload() {
      const worldId = this.worldId.trim();
      const text = this.uploadText.trim();
      if (worldId === "" || text === "" || this.uploading) {
        this.uploadError = worldId === "" || text === "";
        this.uploadDone = false;
        return;
      }

      this.uploading = true;
      this.uploadError = false;
      this.uploadDone = false;
      try {
        const res = await apiFetch("/api/v1/rag/documents", {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            worldId,
            text,
            ...(this.uploadTitle.trim() !== "" ? { title: this.uploadTitle.trim(), } : {}),
          },),
        },);

        if (!res.ok) { throw new Error(`rag upload failed: ${String(res.status,)}`,); }
        this.uploadDone = true;
        this.uploadText = "";
        this.uploadTitle = "";
        await this.loadDocuments(1,);
      } catch {
        this.uploadError = true;
      } finally {
        this.uploading = false;
      }
    },

    /**
     * File-picker change handler: only `.txt` / `.md` / `.pdf` are accepted
     * (mirrors the input's `accept` list and the server's byte-sniffed
     * kinds). Anything else is rejected before any request is made. The
     * server-side size cap (`rag.uploadMaxBytes` / `MAX_PDF_UPLOAD_BYTES`)
     * is not exposed to the client, so no size pre-check runs here.
     * @param file - picked file (may be absent when the picker is cancelled)
     */
    onFileChosen(file?: File | null,) {
      pickedFile = null;
      this.uploadError = false;
      this.uploadFileUnsupported = false;
      if (!file) { return; }
      const name = file.name.toLowerCase();
      if (!(name.endsWith(".txt",) || name.endsWith(".md",) || name.endsWith(".pdf",))) {
        this.uploadError = true;
        this.uploadFileUnsupported = true;
        return;
      }

      pickedFile = file;
    },

    /**
     * Upload the picked file as multipart/form-data to the existing
     * POST /api/v1/rag/documents route (world-scoped like the JSON text
     * flow; the parser derives title/mime from the file itself), then
     * refresh the first document page.
     * @returns {Promise<void>}
     */
    async uploadFileDoc() {
      const worldId = this.worldId.trim();
      if (worldId === "" || pickedFile === null || this.uploading) {
        this.uploadError = worldId === "" || pickedFile === null;
        this.uploadDone = false;
        return;
      }

      this.uploading = true;
      this.uploadError = false;
      this.uploadDone = false;
      try {
        const form = new FormData();
        form.append("worldId", worldId,);
        form.append("file", pickedFile,);
        const title = this.uploadTitle.trim();
        if (title !== "") { form.append("title", title,); }

        const res = await apiFetch("/api/v1/rag/documents", {
          method: "POST",
          body: form,
        },);

        if (!res.ok) { throw new Error(`rag upload failed: ${String(res.status,)}`,); }
        this.uploadDone = true;
        this.uploadTitle = "";
        pickedFile = null;
        await this.loadDocuments(1,);
      } catch {
        this.uploadError = true;
      } finally {
        this.uploading = false;
      }
    },
  };
};
