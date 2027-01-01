// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Dynamic-response optimization policy.
 *
 * Runtime-templated responses (views, partials, DB-rendered grids, API JSON)
 * are produced as bare `new Response(body, …)` — unminified and uncompressed.
 * The static pipeline (`src/content/`) only touches on-disk files at startup,
 * so dynamic bodies bypass it entirely.
 *
 * This policy closes that gap. Constructed once per server start from
 * `config.dynamicResponse`, then called on every outgoing response at the top
 * of the fetch handler (before the header policy). It performs three steps in
 * order, each independently toggleable:
 *
 *   1. Validate — confirm html/css/js bodies parse. On failure, log a warning
 *      and skip minification (the original body is still served + compressed).
 *   2. Minify — strip whitespace + comments via `src/content/minify`.
 *   3. Compress — apply `Content-Encoding` (br/gzip) negotiated against the
 *      request's `Accept-Encoding`, above a configurable size threshold.
 *
 * Design notes:
 *   - Streaming-safe: SSE (`text/event-stream`) and already-encoded responses
 *     are skipped, so the body stream is never buffered for those.
 *   - Additive: never clobbers an existing `Content-Encoding`.
 *   - Bounded: bodies above `maxBytes` are served unmodified — a declared
 *     `Content-Length` over the cap is never even read, and a buffered body
 *     over the cap skips minify + compression.
 *   - Content-type driven: only an allowlist of text types is processed;
 *     images, fonts, and binary passthrough untouched.
 *   - ETag: upstream ETags survive only byte-for-byte passthrough; transformed
 *     bodies get a digest of the bytes actually returned.
 */

import { createHash, } from "node:crypto";
import { brotliCompressSync, gzipSync, } from "node:zlib";
import type { DynamicResponseConfig, } from "../config/schema";
import { minifyCSS, minifyHTMLContent, minifyJS, } from "../content/minify";
import { CompressionAlgorithm, } from "../db/enums";
import type { Logger, } from "../logger";
import { parseAcceptEncoding, } from "../transport/negotiation-parsers";
import { safeFromString, } from "../utils/safe-buffer";

/** Body content classes this policy knows how to optimize. */
type BodyKind = "html" | "css" | "js" | "json";

/** Options for {@link DynamicResponsePolicy.apply}. */
export interface DynamicApplyOptions {
  /** Incoming request (used for Accept-Encoding negotiation). */
  request: Request;
  /** Response to optimize. */
  response: Response;
}

/** Statuses whose bodies must never be transformed. */
const BODYLESS_STATUS = new Set([204, 205, 304,],);

/**
 * Map a `Content-Type` header to a {@link BodyKind}, or null when the type is
 * outside the optimization allowlist.
 * @param contentType
 */
function classifyBody(contentType: string,): BodyKind | null {
  const ct = contentType.toLowerCase();
  if (ct.startsWith("text/html",)) { return "html"; }
  if (ct.startsWith("text/css",)) { return "css"; }
  if (ct.startsWith("application/javascript",) || ct.startsWith("text/javascript",)) { return "js"; }
  if (ct.startsWith("application/json",)) { return "json"; }
  return null;
}

/** Largest body the middleware buffers/compresses on the event loop. */
export const MAX_DYNAMIC_BODY_BYTES = 1024 * 1024;

/** Applies the dynamic-response optimization policy to responses. */
export class DynamicResponsePolicy {
  private readonly log: Logger;

  /**
   * @param config - Resolved `dynamicResponse` config block.
   * @param logger - Logger for validation-failure warnings.
   */
  constructor(
    private readonly config: DynamicResponseConfig,
    logger: Logger,
  ) {
    this.log = logger.child({ module: "dynamic-response", },);
  }

  /**
   * Optimize a response: validate → minify → compress, per configuration.
   * @param options - request + response to process
   * @param options.request
   * @param options.response
   * @returns A new Response (or the original when no step applies).
   */
  async apply({ request, response, }: DynamicApplyOptions,): Promise<Response> {
    if (!this.config?.enabled) { return response; }
    if (!response.body) { return response; }
    if (BODYLESS_STATUS.has(response.status,)) { return response; }
    if (response.headers.has("Content-Encoding",)) { return response; }

    const kind = classifyBody(response.headers.get("content-type",) ?? "",);
    if (!kind) { return response; }

    // AB-1: never buffer/compress an unbounded body synchronously on the
    // event loop. A declared oversized length is refused before reading.
    const declared = Number(response.headers.get("content-length",) ?? "",);
    // Effective cap: the configured maxBytes, never above the hard ceiling.
    const cap = Math.min(this.config.maxBytes ?? MAX_DYNAMIC_BODY_BYTES, MAX_DYNAMIC_BODY_BYTES,);
    if (Number.isFinite(declared,) && declared > cap) { return response; }

    // Bounded read: a chunked body with no declared length must not be
    // fully buffered before the cap check. Over-cap ⇒ rebuilt passthrough
    // response (buffered prefix + unread remainder chained), body intact.
    const read = await this.readCapped(response, cap,);

    if (read instanceof Response) { return read; }

    const original = read;

    // ── Validate + minify ──────────────────────────────────
    const body = this.config.minify || this.config.validate
      ? await this.minifyBody({ request, body: original, kind, },)
      : original;

    // ── Compress ───────────────────────────────────────────
    const headers = new Headers(response.headers,);
    headers.delete("Content-Length",);

    let payload: string | Uint8Array<ArrayBuffer> = body;
    let transformed = body !== original;

    if (this.config.compress) {
      const encoded = this.compressBody({ request, body, },);
      if (encoded) {
        headers.set("Content-Encoding", encoded.encoding,);
        headers.set("Vary", this.mergeVary(headers.get("Vary",),),);
        payload = new Uint8Array(encoded.buffer,);
        transformed = true;
      }
    }

    // An upstream ETag describes the upstream bytes. Once this middleware
    // changes them, the ETag must identify the representation actually sent.
    if (transformed) {
      headers.set("ETag", `"${createHash("sha256",).update(payload,).digest("hex",)}"`,);
    }

    return new Response(payload, { status: response.status, statusText: response.statusText, headers, },);
  }

  /**
   * Read a response body up to `cap` bytes. Returns the decoded text when
   * the body fits; on overflow returns a rebuilt passthrough Response
   * chaining the buffered prefix to the unread remainder, so the caller
   * serves the original bytes without ever materializing the whole body.
   * @param response
   * @param cap
   */
  private async readCapped(response: Response, cap: number,): Promise<string | Response> {
    const reader = response.body!.getReader();

    const chunks: Uint8Array[] = [];

    let total = 0;

    for (;;) {
      const { done, value, } = await reader.read();

      if (done) { break; }

      total += value.byteLength;

      if (total > cap) {
        chunks.push(value,);

        const stream = new ReadableStream<Uint8Array>({
          start(controller,) {
            for (const chunk of chunks) { controller.enqueue(chunk,); }
          },
          async pull(controller,) {
            const next = await reader.read();

            if (next.done) {
              controller.close();
              return;
            }

            controller.enqueue(next.value,);
          },
          cancel(reason,) {
            return reader.cancel(reason,);
          },
        },);

        const headers = new Headers(response.headers,);

        headers.delete("Content-Length",);

        return new Response(stream, {
          status: response.status,
          statusText: response.statusText,
          headers,
        },);
      }

      chunks.push(value,);
    }

    return Buffer.concat(chunks,).toString("utf8",);
  }

  /**
   * Validate + minify a text body. Minification doubles as validation: the
   * type-specific minifier throws on unparseable html/css/js. On failure the
   * original body is returned unchanged and a warning is logged.
   * @param root0
   * @param root0.request
   * @param root0.body
   * @param root0.kind
   */
  private async minifyBody({
    request,
    body,
    kind,
  }: {
    request: Request;
    body: string;
    kind: BodyKind;
  },): Promise<string> {
    // JSON has no comments/whitespace worth stripping and no cheap validate
    // step here — leave it for the compression pass.
    if (kind === "json") { return body; }

    try {
      const minified = await this.runMinifier(body, kind,);
      // validate-only mode: confirm parse, discard the minified output.
      return this.config.minify ? minified : body;
    } catch (error) {
      this.log.warn({
        message: "Dynamic response failed validation; serving unminified",
        path: new URL(request.url,).pathname,
        kind,
        error: error instanceof Error ? error.message : String(error,),
      },);

      return body;
    }
  }

  /**
   * Dispatch to the content-module minifier for a given body kind.
   * @param body
   * @param kind
   */
  private async runMinifier(body: string, kind: "html" | "css" | "js",): Promise<string> {
    switch (kind) {
      case "html": {
        // Contract: keep data-testid, hx-*, Alpine, mustache and nonce hooks;
        // no attribute stripping here — see TASK-document-and-enforce-runtime-html-response-attribute-policy.
        return minifyHTMLContent(body,);
      }

      case "css": {
        return minifyCSS(body,);
      }

      case "js": {
        return minifyJS(body,);
      }
    }
  }

  /**
   * Compress a body when it meets the threshold and the client advertises a
   * supported encoding. Returns null when compression should be skipped.
   * @param root0
   * @param root0.request
   * @param root0.body
   */
  private compressBody({
    request,
    body,
  }: {
    request: Request;
    body: string;
  },): { encoding: string; buffer: Buffer } | null {
    const bufResult = safeFromString(body, "utf8",);
    if (!bufResult.ok) { return null; }
    const buffer = bufResult.buffer;
    if (buffer.length < this.config.compressThreshold) { return null; }

    const accept = (request.headers.get("accept-encoding",) ?? "").toLowerCase();
    const encoding = this.negotiateEncoding(accept,);
    if (!encoding) { return null; }

    const compressed = encoding === "br" ? brotliCompressSync(buffer,) : gzipSync(buffer,);
    return { encoding, buffer: compressed, };
  }

  /**
   * Choose an encoding from the client's Accept-Encoding, honoring the
   * configured preference. Returns null when no supported encoding is offered.
   * @param accept
   */
  private negotiateEncoding(accept: string,): "br" | "gzip" | null {
    // parseAcceptEncoding honors client q-values and excludes q<=0
    // ("not acceptable", RFC 7231); identity maps to None and is dropped.
    const accepted = new Set(
      parseAcceptEncoding(accept,).filter((algo,) => algo !== CompressionAlgorithm.None),
    );

    // Explicit algorithm: only if the client accepts it.
    if (this.config.compressAlgorithm === "br") {
      return accepted.has(CompressionAlgorithm.Brotli,) ? "br" : null;
    }

    if (this.config.compressAlgorithm === "gzip") {
      return accepted.has(CompressionAlgorithm.Gzip,) ? "gzip" : null;
    }

    // auto: server preference br > gzip among client-accepted algorithms.
    if (accepted.has(CompressionAlgorithm.Brotli,)) { return "br"; }
    if (accepted.has(CompressionAlgorithm.Gzip,)) { return "gzip"; }
    return null;
  }

  /**
   * Merge `Accept-Encoding` into an existing Vary header without duplicates.
   * @param existing
   */
  private mergeVary(existing: string | null,): string {
    if (!existing) { return "Accept-Encoding"; }
    const parts = Array.from(existing.split(",",), (p,) => p.trim(),);
    if (parts.some((p,) => p.toLowerCase() === "accept-encoding")) { return existing; }
    return [...parts, "Accept-Encoding",].join(", ",);
  }
}
