// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG upload parsing extracted from rag.ts: JSON and multipart body
 * validation plus PDF text extraction through the RagPdfExtractor seam.
 */
import { randomUUID, } from "node:crypto";
import { MAX_PDF_UPLOAD_BYTES, RagExtractError, resolveRagUploadKind, } from "../rag/ingest/extract";
import { safeJsonParse, } from "../utils";
import { ErrorCode, HttpStatus, jsonError, } from "./http-utils";
import { stringField, } from "./rag-query";

/** PDF text extractor seam (F5b); production defaults to the binary-backed extractor. */
export type RagPdfExtractor = (bytes: Uint8Array,) => Promise<string>;

interface ParsedUpload {
  worldId?: string;
  chatId?: string;
  text: string;
  sourceKey: string;
  title?: string;
  sourceUri?: string;
  mimeType: string;
  meta?: Record<string, unknown>;
}

function tooLargeResponse(): Response {
  return jsonError({
    message: "Document exceeds maximum size",
    status: HttpStatus.UnprocessableEntity,
    code: ErrorCode.ValidationError,
  },);
}

async function parseRagUpload(
  request: Request,
  maxBytes: number,
  extractPdf: RagPdfExtractor,
): Promise<ParsedUpload | Response> {
  const contentType = (request.headers.get("content-type",) ?? "").toLowerCase();

  if (contentType.includes("application/json",)) {
    const raw = await request.text();
    if (new TextEncoder().encode(raw,).length > maxBytes) { return tooLargeResponse(); }
    const parsed = safeJsonParse<unknown>(raw,);
    if (!parsed.ok) {
      return jsonError({ message: "Invalid JSON body", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    const payload = parsed.value;
    if (payload === null || typeof payload !== "object" || Array.isArray(payload,)) {
      return jsonError({
        message: "JSON body must be an object",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    const obj = payload as Record<string, unknown>;
    const worldId = stringField(obj.worldId,);
    const chatId = stringField(obj.chatId,);
    if (!worldId && !chatId) {
      return jsonError({ message: "worldId is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    const text = typeof obj.text === "string" ? obj.text : "";
    if (!text.trim()) {
      return jsonError({ message: "text is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    if (text.includes("\0",)) {
      return jsonError({
        message: "Document must be UTF-8 text",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    const title = stringField(obj.title,);
    const sourceUri = stringField(obj.sourceUri,);
    const meta = obj.meta !== null && typeof obj.meta === "object" && !Array.isArray(obj.meta,)
      ? obj.meta as Record<string, unknown>
      : undefined;

    return {
      ...(worldId !== undefined ? { worldId, } : {}),
      ...(chatId !== undefined ? { chatId, } : {}),
      text,
      sourceKey: stringField(obj.sourceId,) ?? randomUUID(),
      mimeType: stringField(obj.mimeType,) ?? "text/plain",
      ...(title !== undefined ? { title, } : {}),
      ...(sourceUri !== undefined ? { sourceUri, } : {}),
      ...(meta !== undefined ? { meta, } : {}),
    };
  }

  if (contentType.includes("multipart/form-data",)) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return jsonError({
        message: "Invalid multipart body",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    const worldId = stringField(form.get("worldId",),);
    const chatId = stringField(form.get("chatId",),);
    if (!worldId && !chatId) {
      return jsonError({ message: "worldId is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    const fileValue = form.get("file",);
    const file = fileValue instanceof File ? fileValue : null;
    if (file && file.size > maxBytes) { return tooLargeResponse(); }
    if (file && file.size > MAX_PDF_UPLOAD_BYTES) { return tooLargeResponse(); }
    const formText = file ? undefined : stringField(form.get("text",),);
    if (!file && !formText) {
      return jsonError({
        message: "file or text is required",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    // File kind is sniffed from the bytes, never the declared MIME alone:
    // PDFs go through text extraction (F5b), UTF-8 text passes through,
    // mismatches and other binaries are loud 422 rejects.
    let text: string;
    let fileMimeType = file?.type || "text/plain";
    if (file) {
      const bytes = new Uint8Array(await file.arrayBuffer(),);
      let kind: "pdf" | "text";
      try {
        kind = resolveRagUploadKind(bytes, file.type,);
      } catch (error: unknown) {
        if (error instanceof RagExtractError) {
          return jsonError({
            message: error.message,
            status: HttpStatus.UnprocessableEntity,
            code: ErrorCode.ValidationError,
          },);
        }

        throw error;
      }

      if (kind === "pdf") {
        try {
          text = await extractPdf(bytes,);
        } catch (error: unknown) {
          if (error instanceof RagExtractError) {
            return jsonError({
              message: error.message,
              status: HttpStatus.UnprocessableEntity,
              code: ErrorCode.ValidationError,
            },);
          }

          throw error;
        }

        fileMimeType = "application/pdf";
      } else {
        text = await file.text();
      }
    } else {
      text = formText!;
    }

    if (!text.trim()) {
      return jsonError({ message: "text is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    if (text.includes("\0",)) {
      return jsonError({
        message: "Document must be UTF-8 text",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    if (new TextEncoder().encode(text,).length > maxBytes) { return tooLargeResponse(); }
    const title = stringField(form.get("title",),) ?? (file?.name || undefined);
    const sourceUri = stringField(form.get("sourceUri",),);
    return {
      ...(worldId !== undefined ? { worldId, } : {}),
      ...(chatId !== undefined ? { chatId, } : {}),
      text,
      sourceKey: stringField(form.get("sourceId",),) ?? file?.name ?? randomUUID(),
      mimeType: fileMimeType,
      ...(title !== undefined ? { title, } : {}),
      ...(sourceUri !== undefined ? { sourceUri, } : {}),
    };
  }

  return jsonError({
    message: "Content-Type must be application/json or multipart/form-data",
    status: HttpStatus.BadRequest,
    code: ErrorCode.BadRequest,
  },);
}

// Shared with the upload route in rag-upload.ts.
export { parseRagUpload, };
