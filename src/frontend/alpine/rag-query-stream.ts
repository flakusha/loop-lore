// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Streaming query panel for the RAG knowledge page: consumes the scoped
// POST /api/v1/rag/query/stream SSE transport (one `results` event then
// `done`). Chunk content is untrusted and the view binds it with x-text only.

import { t, } from "./i18n";
import { jsonBody, safeJsonParse, } from "./json";
import { createRagCitationState, } from "./rag-citation";
import type { RagChunkHit, RagCitationState, } from "./types-rag";

export interface RagQueryStreamState extends RagCitationState {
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
  var ragQueryStream: (() => RagQueryStreamState) | undefined;
}

const EMPTY_CHUNKS: RagChunkHit[] = [];

globalThis.ragQueryStream = function(): RagQueryStreamState {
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
        const res = await apiFetch(
          "/api/v1/rag/query/stream",
          {
            method: "POST",
            headers: { "Content-Type": "application/json", },
            body: jsonBody({ query: q, scope: { worldId: w, }, },),
            stream: true,
          } as RequestInit & { stream?: boolean },
        );

        if (requestSeq !== seq) {
          await res.body?.cancel();
          return;
        }

        const reader = res.body?.getReader();
        if (!reader) { throw new Error("RAG stream has no body",); }
        const decoder = new TextDecoder();
        let buffer = "";
        let sawResults = false;
        for (;;) {
          const { value, done, } = await reader.read();
          if (done) { break; }
          buffer += decoder.decode(value, { stream: true, },);
          let sep = -1;
          while ((sep = buffer.indexOf("\n\n",)) !== -1) {
            const block = buffer.slice(0, sep,);
            buffer = buffer.slice(sep + 2,);
            const parsed = parseSseBlock(block,);
            if (parsed === null) { continue; }
            if (requestSeq !== seq) {
              await reader.cancel();
              return;
            }

            if (parsed.event === "results") {
              const payload = safeJsonParse<{ chunks?: RagChunkHit[] }>(parsed.data,);
              if (payload.ok) {
                this.chunks = payload.value.chunks ?? [...EMPTY_CHUNKS,];
                this.searched = q;
                sawResults = true;
              }
            } else if (parsed.event === "done") {
              await reader.cancel();
              break;
            }
          }
        }

        if (requestSeq !== seq) { return; }
        if (!sawResults) {
          this.error = true;
          this.searched = "";
          this.chunks = [...EMPTY_CHUNKS,];
        }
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
      return t("rag.streamNoResults", { query: this.searched, },);
    },
  };
};

/** Pull `event` and `data` lines out of one SSE block. */
function parseSseBlock(block: string,): { event: string; data: string } | null {
  let event = "";
  let data = "";
  for (const line of block.split("\n",)) {
    if (line.startsWith("event:",)) { event = line.slice(6,).trim(); }
    else if (line.startsWith("data:",)) { data = line.slice(5,).trim(); }
  }

  if (event === "" || data === "") { return null; }
  return { event, data, };
}
