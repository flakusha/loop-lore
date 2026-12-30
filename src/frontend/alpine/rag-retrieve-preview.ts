// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Retrieval preview for the RAG knowledge panel: calls the scope-gated
// GET /api/v1/rag/retrieve endpoint without persisting anything. Results use
// the same chunk shape as POST /rag/query; content is untrusted and the view
// binds it with x-text only.

import { t, } from "./i18n";
import { jsonParseOr, } from "./json";
import { createRagCitationState, } from "./rag-citation";
import type { RagChunkHit, RagCitationState, } from "./types-rag";

export interface RagRetrievePreviewState extends RagCitationState {
  visible: boolean;
  input: string;
  worldId: string;
  query: string;
  loading: boolean;
  error: boolean;
  searched: string;
  chunks: RagChunkHit[];
  run: (query: string, worldId: string,) => Promise<void>;
  clear: () => void;
  noResultsLabel: () => string;
}

declare global {
  var ragRetrievePreview: (() => RagRetrievePreviewState) | undefined;
}

const EMPTY_CHUNKS: RagChunkHit[] = [];

globalThis.ragRetrievePreview = function(): RagRetrievePreviewState {
  let seq = 0;

  return {
    ...createRagCitationState(),
    visible: false,
    input: "",
    worldId: "",
    query: "",
    loading: false,
    error: false,
    searched: "",
    chunks: [...EMPTY_CHUNKS,],

    async run(query: string, worldId: string,) {
      const requestSeq = ++seq;
      const q = query.trim();
      const w = worldId.trim();
      if (q === "" || w === "") {
        this.visible = false;
        this.loading = false;
        this.error = false;
        this.searched = "";
        this.chunks = [...EMPTY_CHUNKS,];
        return;
      }

      this.visible = true;
      this.loading = true;
      this.error = false;
      this.query = q;
      try {
        const params = new URLSearchParams({ q, worldId: w, },);
        // apiFetch throws on non-2xx; the catch clears content on 400/401/404/500.
        const res = await apiFetch(`/api/v1/rag/retrieve?${params.toString()}`,);
        const data = jsonParseOr<{ chunks?: RagChunkHit[] }>(await res.text(), {},);
        if (requestSeq !== seq) { return; }
        this.searched = q;
        this.chunks = data.chunks ?? [...EMPTY_CHUNKS,];
      } catch {
        if (requestSeq !== seq) { return; }
        this.error = true;
        this.searched = "";
        this.chunks = [...EMPTY_CHUNKS,];
      } finally {
        if (requestSeq === seq) { this.loading = false; }
      }
    },

    clear() {
      seq++;
      this.visible = false;
      this.input = "";
      this.query = "";
      this.loading = false;
      this.error = false;
      this.searched = "";
      this.chunks = [...EMPTY_CHUNKS,];
    },

    noResultsLabel() {
      return t("rag.retrieveNoResults", { query: this.searched, },);
    },
  };
};
