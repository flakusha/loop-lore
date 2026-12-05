// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { VnCastEntry, } from "../../../chat/vn-cast-projection";
import type { ToolCall, } from "../../../generation/providers/types";
import type { SpriteRosterEntry, } from "../../vn/sprite-stage";

/** */
export interface MessageAttachment {
  assetId: string;
  order: number;
  caption: string;
  label: string;
  url: string;
  thumbUrl?: string;
  filename: string;
  mimeType: string;
  type: string;
  width: number;
  height: number;
}

/** A function call the assistant invoked during generation (mirrors GenerationToolCall). */
export type { ToolCall, };

/** Cached generic link preview for one URL (per active chat view). */
export type LinkPreviewEntry =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ready"; title: string | null; description: string | null; imageUrl: string | null };

/** */
export interface LinkPreviewState {
  /** Cache keyed by the preview URL; template renders from this only. */
  _linkPreviews: Record<string, LinkPreviewEntry>;
  /** First non-music http(s) URL in the message, or null. */
  linkPreviewUrlFor(msg: Message,): string | null;
  /** Fetch (or reuse) the server unfurl for a URL. */
  loadLinkPreview(url: string,): Promise<void>;
}

/** Viewer-scoped poll snapshot as returned by the poll API. */
export interface MessagePoll {
  id: string;
  messageId: string;
  question: string;
  options: string[];
  multi: boolean;
  closed: boolean;
  closesAt: string | null;
  createdBy: string;
  tallies: { optionIdx: number; count: number }[];
  viewerOptionIdxs: number[];
}

/** */
export interface Message {
  id: string;
  role: string;
  content: string;
  created_at: string;
  edited_at?: string;
  thinking?: string;
  tool_calls?: ToolCall[] | null;
  content_type?: string;
  metadata?: string | null;
  tool_name?: string | null;
  tool_error?: boolean;
  actor_name?: string;
  actor_id?: string;
  variantIndex?: number;
  totalVariants?: number;
  attachments?: MessageAttachment[];
  model_id?: string;
  provider?: string;
  token_count_prompt?: number;
  token_count_completion?: number;
  token_count_total?: number;
  generation_time_ms?: number;
  tokens_per_second?: number;
  status?: string;
  emotion?: string;
  /** Server-resolved, outfit-aware avatar asset (message read path). */
  avatar_asset_id?: string;
  /** Server-projected VN cast; absent leaves the client's single-speaker fallback. */
  cast?: VnCastEntry[];
  reactions?: { emoji: string; count: number; userReacted: boolean }[];
  /** Poll attached to this message (loaded separately from the poll API). */
  poll?: MessagePoll;
  pinned?: boolean;
  /** Chat section this message belongs to (multi-location sectioning). */
  section_id?: string | null;
}

/** */
export interface GroupedMessage extends Message {
  group?: boolean;
  groupCount?: number;
}

/** */
export interface GenerationDetail {
  model?: string;
  elapsedMs?: number;
  chunksReceived?: number;
  charsReceived?: number;
  status?: string;
  attemptId?: string;
}

/** */
export interface MusicLinkMessage extends Message {
  type: "music_link";
  musicService: string;
  url: string;
  embedHtml: string | null;
  title: string;
  artist: string;
  thumbnailUrl: string | null;
  durationSecs: number | null;
  serviceTrackId: string;
  serviceUrl: string;
  isPlaylist: boolean;
  trackCount: number | null;
  explicit: boolean;
  nsfwHidden: boolean;
}
