// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Import OpenWebUI uploads and inline base64 images as loop-lore assets.
 * Split into focused modules; this barrel keeps the original import path stable.
 */
export { relinkOpenWebUiAttachments, } from "./attachment-relink";
export { decodeDataImageUrl, } from "./attachment-support";
export type {
  OpenWebUiAttachmentRelinkResult,
  RelinkOpenWebUiAttachmentsParams,
} from "./attachment-types";
