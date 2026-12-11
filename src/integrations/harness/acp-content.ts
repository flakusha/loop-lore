// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Prompt content blocks and workspace roots, validated before they reach the wire. */

import { isAbsolute, } from "node:path";
import { safeJsonStringify, } from "../../utils";
import {
  asRecord,
  bounded,
  boundedBytes,
  boundedData,
  IMAGE_MIME,
  MAX_FIELD_CHARS,
  MAX_TEXT_BYTES,
  MAX_URI_CHARS,
} from "./acp-base";
import { HarnessAcpError, type HarnessPromptContent, type HarnessPromptInput, } from "./adapter-types";

/** Prompt-content ceilings, enforced before any block reaches the wire. */
const MAX_PROMPT_BLOCKS = 32;
const MAX_PROMPT_BYTES = 1_000_000;

/**
 * Resolve the extra workspace roots for `session/new`, rejecting a relative
 * entry locally before the request goes out (a harness would resolve it
 * against its own cwd — never what the profile meant).
 * @param dirs - the profile-configured roots, when any
 * @returns the roots, verbatim
 * @throws {HarnessAcpError} kind `session` when an entry is not an absolute path.
 */
export function resolveAdditionalDirectories(dirs: string[] | undefined,): string[] {
  const list = dirs ?? [];
  for (const dir of list) {
    if (typeof dir !== "string" || dir.trim() === "" || !isAbsolute(dir,)) {
      throw new HarnessAcpError("session", `additionalDirectories must be absolute paths (got "${String(dir,)}")`,);
    }
  }

  return [...list,];
}

/**
 * Reject an invalid block with a fixed, payload-free message.
 * @throws {HarnessAcpError} kind `prompt`, always
 */
function rejectContent(message: string,): never {
  throw new HarnessAcpError("prompt", message,);
}

/** Validate one content block, copying only the fields the ACP schema allows. */
function normalizeBlock(value: unknown,): HarnessPromptContent {
  const block = asRecord(value,);
  if (!block) { return rejectContent("invalid prompt content block",); }
  switch (block.type) {
    case "text": {
      const text = boundedBytes(block.text, MAX_TEXT_BYTES,);
      if (text === null) { return rejectContent("invalid text content block",); }
      return { type: "text", text, };
    }

    case "image": {
      const data = boundedData(block.data,);
      const mimeType = bounded(block.mimeType, MAX_FIELD_CHARS,);
      if (!data || !mimeType || !IMAGE_MIME.test(mimeType,)) { return rejectContent("invalid image content block",); }
      const uri = block.uri === undefined ? undefined : bounded(block.uri, MAX_URI_CHARS,);
      if (block.uri !== undefined && !uri) { return rejectContent("invalid image uri",); }
      return { type: "image", data, mimeType, ...(uri ? { uri, } : {}), };
    }

    case "resource": {
      const resource = asRecord(block.resource,);
      const uri = resource ? bounded(resource.uri, MAX_URI_CHARS,) : null;
      const text = resource?.text === undefined ? undefined : boundedBytes(resource.text, MAX_TEXT_BYTES,) ?? undefined;
      const blob = resource?.blob === undefined ? undefined : boundedData(resource.blob,) ?? undefined;
      if (!uri || (text === undefined) === (blob === undefined)) {
        return rejectContent("invalid resource content block",);
      }

      const mimeType = resource?.mimeType === undefined ? undefined : bounded(resource.mimeType, MAX_FIELD_CHARS,);
      return {
        type: "resource",
        resource: {
          uri,
          ...(text !== undefined ? { text, } : {}),
          ...(blob !== undefined ? { blob, } : {}),
          ...(mimeType ? { mimeType, } : {}),
        },
      };
    }

    case "resource_link": {
      const uri = bounded(block.uri, MAX_URI_CHARS,);
      const name = bounded(block.name, MAX_FIELD_CHARS,);
      if (!uri || !name) { return rejectContent("invalid resource_link content block",); }
      const size = block.size;
      if (size !== undefined && (typeof size !== "number" || !Number.isInteger(size,) || size < 0)) {
        return rejectContent("invalid resource_link size",);
      }

      const mimeType = block.mimeType === undefined ? undefined : bounded(block.mimeType, MAX_FIELD_CHARS,);
      const title = block.title === undefined ? undefined : bounded(block.title, MAX_FIELD_CHARS,);
      const description = block.description === undefined ? undefined : bounded(block.description, 2_048,);
      return {
        type: "resource_link",
        uri,
        name,
        ...(mimeType ? { mimeType, } : {}),
        ...(title ? { title, } : {}),
        ...(description ? { description, } : {}),
        ...(size !== undefined ? { size, } : {}),
      };
    }

    default:
      return rejectContent("unsupported prompt content block type",);
  }
}

/**
 * Turn a string or a caller-supplied block list into bounded ACP content.
 * String callers keep sending exactly one text block.
 * @param input - prompt text or structured blocks
 * @returns validated blocks safe to put on the wire
 * @throws {HarnessAcpError} kind `prompt` on an invalid or oversized payload
 */
export function normalizePromptInput(input: HarnessPromptInput,): HarnessPromptContent[] {
  const raw = typeof input === "string" ? [{ type: "text", text: input, },] : input;
  if (!Array.isArray(raw,) || raw.length === 0 || raw.length > MAX_PROMPT_BLOCKS) {
    throw new HarnessAcpError("prompt", `prompt must carry 1..${MAX_PROMPT_BLOCKS} content blocks`,);
  }

  const blocks: HarnessPromptContent[] = [];
  let bytes = 0;
  for (const item of raw) {
    const block = normalizeBlock(item,);
    const encoded = safeJsonStringify(block,);
    if (!encoded.ok) { throw new HarnessAcpError("prompt", "prompt content cannot be serialized",); }
    bytes += new TextEncoder().encode(encoded.value,).length;
    if (bytes > MAX_PROMPT_BYTES) { throw new HarnessAcpError("prompt", "prompt content exceeds the byte budget",); }
    blocks.push(block,);
  }

  return blocks;
}
