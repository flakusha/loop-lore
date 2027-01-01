// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Chunk-detail viewer for one ready RAG document (S-4). Listens for
// rag-document-selected events from the document rows and reads the
// scope-gated GET /api/v1/rag/documents/:id endpoint. Chunk content is
// untrusted: the view binds it with x-text only, never x-html.

import { t, } from "./i18n";
import { jsonParseOr, } from "./json";

export interface RagDocumentChunkDetail {
  id: string;
  index: number;
  content: string;
  tokenEstimate: number;
  startOffset: number;
  endOffset: number;
}

export interface RagDocumentDetail {
  id: string;
  sourceKind: string;
  sourceId: string;
  sourceUri: string | null;
  title?: string;
  mimeType: string | null;
  byteSize: number;
  worldId: string | null;
  chatId: string | null;
  status: string;
  chunkCount: number;
  tokenCount: number;
  updatedAt: string;
}

export interface RagDocumentDetailState {
  visible: boolean;
  loading: boolean;
  error: boolean;
  document: RagDocumentDetail | null;
  chunks: RagDocumentChunkDetail[];
  show: (id: string,) => Promise<void>;
  close: () => void;
  chunkLabel: (index: number,) => string;
}

declare global {
  var ragDocumentDetail: (() => RagDocumentDetailState) | undefined;
}

const EMPTY_CHUNKS: RagDocumentChunkDetail[] = [];

globalThis.ragDocumentDetail = function(): RagDocumentDetailState {
  let seq = 0;

  return {
    visible: false,
    loading: false,
    error: false,
    document: null,
    chunks: [...EMPTY_CHUNKS,],

    async show(id: string,) {
      const requestSeq = ++seq;
      this.visible = true;
      this.loading = true;
      this.error = false;
      this.document = null;
      this.chunks = [...EMPTY_CHUNKS,];
      try {
        // apiFetch throws on non-2xx (including 404 hidden/out-of-scope docs),
        // so the catch clears all content before showing the localized error.
        const res = await apiFetch(`/api/v1/rag/documents/${encodeURIComponent(id,)}`,);
        const data = jsonParseOr<{
          document?: RagDocumentDetail;
          chunks?: RagDocumentChunkDetail[];
        }>(await res.text(), {},);

        if (requestSeq !== seq) { return; }
        this.document = data.document ?? null;
        this.chunks = data.chunks ?? [...EMPTY_CHUNKS,];
      } catch {
        if (requestSeq !== seq) { return; }
        this.error = true;
        this.document = null;
        this.chunks = [...EMPTY_CHUNKS,];
      } finally {
        if (requestSeq === seq) { this.loading = false; }
      }
    },

    close() {
      seq++;
      this.visible = false;
      this.loading = false;
      this.error = false;
      this.document = null;
      this.chunks = [...EMPTY_CHUNKS,];
    },

    chunkLabel(index: number,) {
      return t("rag.detailChunk", { index, },);
    },
  };
};
