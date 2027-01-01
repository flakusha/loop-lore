// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Metadata-only document row from GET /rag/documents (never chunk text). */
export interface RagDocumentSummary {
  id: string;
  sourceKind: string;
  sourceId: string;
  sourceUri: string | null;
  title?: string;
  mimeType: string;
  byteSize: number;
  worldId: string | null;
  chatId: string | null;
  status: string;
  chunkCount: number;
  tokenCount: number;
  updatedAt: string;
}

/** One retrieved chunk hit from POST /rag/query. */
export interface RagChunkHit {
  chunkId: string;
  documentId: string;
  sourceKind: string;
  sourceId: string;
  title?: string;
  sourceUri?: string;
  content: string;
  score: number;
  chunkIndex: number;
}

/** One metadata-only history row from GET /rag/history (never query text). */
export interface RagHistoryItem {
  timestamp: string;
  surface: string;
  hitCount: number;
}

/** One plain/highlighted span of rendered hit content (never HTML). */
export interface RagCitationSegment {
  text: string;
  hit: boolean;
}

/** Shared citation display state/methods for RAG hit components. */
export interface RagCitationState {
  /** Chunk ids currently showing full content instead of the preview. */
  expandedChunks: Record<string, boolean>;
  citationLabel: (hit: RagChunkHit, index: number,) => string;
  citationSegments: (hit: RagChunkHit, query: string,) => RagCitationSegment[];
  citationExpandable: (hit: RagChunkHit, query: string,) => boolean;
  citationExpanded: (chunkId: string,) => boolean;
  citationToggle: (chunkId: string,) => void;
  citationHref: (hit: RagChunkHit,) => string | null;
  citationSourceLabel: (hit: RagChunkHit,) => string;
}

/** RAG knowledge panel component (`/views/rag`, F6 minimal panel). */
export interface RagPanelState extends RagCitationState {
  worldId: string;
  documents: RagDocumentSummary[];
  page: number;
  totalPages: number;
  docsLoading: boolean;
  docsError: boolean;
  docsLoaded: boolean;
  /** Document id of an in-flight delete/reindex action, or null when idle. */
  docActionBusy: string | null;
  docActionError: boolean;
  q: string;
  queryLoading: boolean;
  queryError: boolean;
  /** Query the current `chunks` belong to ("" until a search succeeded). */
  queried: string;
  chunks: RagChunkHit[];
  history: RagHistoryItem[];
  historyLoaded: boolean;
  /** Query-budget hint from GET /rag/config (hidden until loaded). */
  configLoaded: boolean;
  topKDefault: number;
  rateLimitMax: number;
  uploadTitle: string;
  uploadText: string;
  uploading: boolean;
  uploadError: boolean;
  /** Last failure was an unsupported picked-file extension (picks the error copy). */
  uploadFileUnsupported: boolean;
  uploadDone: boolean;
  init: () => Promise<void>;
  loadDocuments: (page?: number,) => Promise<void>;
  canPrevPage: () => boolean;
  canNextPage: () => boolean;
  pageLabel: () => string;
  runQuery: () => Promise<void>;
  noResultsLabel: () => string;
  loadHistory: () => Promise<void>;
  loadConfig: () => Promise<void>;
  configLabel: () => string;
  upload: () => Promise<void>;
  /** File-picker change handler: pre-checks the extension, arms the pick. */
  onFileChosen: (file?: File | null,) => void;
  /** Multipart upload of the picked file (POST /rag/documents). */
  uploadFileDoc: () => Promise<void>;
  /** Scope-gated delete (DELETE /rag/documents/:id), then refresh the page. */
  deleteDocument: (id: string,) => Promise<void>;
  /** Re-embed a document (POST /rag/documents/:id/reindex), then refresh. */
  reindexDocument: (id: string,) => Promise<void>;
}
