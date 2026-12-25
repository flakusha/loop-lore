// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Document text extraction for RAG ingest (F5b, RD-5 OVERRIDE).
 *
 * Step between upload-parse and chunking: PDF binaries are identified by
 * magic bytes (never the client-declared MIME alone), text is pulled with
 * the system `pdftotext` (poppler, probed at runtime via `findBinary` —
 * a missing binary is a loud ingest rejection, never a silent empty
 * document), and a PDF with no embedded text falls back to OCR
 * (`pdftoppm` rasters + `tesseract`). Scratch files live only under the
 * system temp root (`appTmpRoot("rag-extract")`, server-only, never the
 * user-accessible store) and are removed in `finally`.
 *
 * ponytail: crash leftovers under rag-extract are swept by the F8 cron
 * (24 h TTL pinned), not here — this module only guarantees finally-cleanup
 * on the handled paths.
 * ponytail: the OCR page cap below is the synthesis OCR-budget pin for v1;
 * the budget split detail stays open at design time, so this is a fixed
 * constant (F4-tunable later), not config.
 */
import fs from "node:fs/promises";
import { join, } from "node:path";
import { findBinary, } from "../../services/external-server-utils";
import { appTmpRoot, } from "../../test-utils/tmp-root";

/** Maximum PDF upload size accepted for extraction (binary cap, F5b pin). */
export const MAX_PDF_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Maximum extracted text size fed to the chunker (F5b pin). */
export const MAX_EXTRACTED_TEXT_BYTES = 1024 * 1024;
/** Per-binary extraction timeout (F5b pin). */
export const EXTRACT_TIMEOUT_MS = 30_000;
/** OCR budget: at most this many rendered pages are OCRed per document. */
export const OCR_MAX_PAGES = 50;

/** Loud extraction rejection; the route maps this to 422. */
export class RagExtractError extends Error {}

/** File kind sniffed from raw bytes, independent of any declared MIME. */
export type RagFileKind = "pdf" | "text" | "binary";

/**
 * Sniff the file kind from magic bytes / content shape.
 * @param bytes - raw uploaded bytes
 * @returns "pdf" for %PDF- magic, "text" for valid UTF-8 without NULs, else "binary"
 */
export function sniffRagFileKind(bytes: Uint8Array,): RagFileKind {
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d
  ) {
    return "pdf";
  }

  if (bytes.includes(0,)) { return "binary"; }

  try {
    new TextDecoder("utf-8", { fatal: true, },).decode(bytes,);
  } catch {
    return "binary";
  }

  return "text";
}

/**
 * Resolve the upload kind, rejecting MIME/content mismatches and
 * non-PDF binaries. PDF-only v1: other binaries (docx/epub/...) are
 * loud-rejected; UTF-8 text uploads pass through unchanged.
 * @param bytes - raw uploaded bytes
 * @param declaredMime - client-declared MIME type (may be empty)
 * @returns the resolved kind ("pdf" | "text")
 * @throws {RagExtractError} on mismatch or unsupported binary content
 */
export function resolveRagUploadKind(bytes: Uint8Array, declaredMime: string,): "pdf" | "text" {
  const kind = sniffRagFileKind(bytes,);
  const mime = declaredMime.toLowerCase().split(";",)[0]?.trim() ?? "";

  if (kind === "pdf") {
    if (mime !== "" && mime !== "application/pdf" && mime !== "application/octet-stream") {
      throw new RagExtractError(`File content is a PDF but declared MIME type is ${mime}`,);
    }

    return "pdf";
  }

  if (mime === "application/pdf") {
    throw new RagExtractError("Declared MIME type is application/pdf but file content is not a PDF",);
  }

  if (kind === "binary") {
    throw new RagExtractError(
      "Unsupported binary document: only PDF binaries are accepted in v1; text uploads must be UTF-8 text",
    );
  }

  return "text";
}

async function runCapture(bin: string, args: string[], timeoutMs: number,): Promise<string> {
  let proc: ReturnType<typeof Bun.spawn>;
  const controller = new AbortController();
  try {
    proc = Bun.spawn([bin, ...args,], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      signal: controller.signal,
    },);
  } catch (error: unknown) {
    throw new RagExtractError(`Cannot start ${bin}: ${error instanceof Error ? error.message : String(error,)}`,);
  }

  // stdout/stderr are pipes per the spawn options above; the spawn
  // return typing still unions in the unpiped variants.
  const stdoutStream = proc.stdout as unknown as ReadableStream<Uint8Array>;
  const stderrStream = proc.stderr as unknown as ReadableStream<Uint8Array>;
  const stdoutReader = stdoutStream.getReader();
  const stderrReader = stderrStream.getReader();
  const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>,): Promise<string> => {
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) { break; }
        chunks.push(part.value,);
      }
    } catch { /* cancelled at deadline: return what arrived */ }

    return new TextDecoder().decode(Buffer.concat(chunks,),);
  };

  // ponytail: Bun.spawn has no setsid/detached option, so there is no
  // portable process-group kill (kill(-pid) is ESRCH: the child is not a
  // group leader). A grandchild inheriting the stdout pipe therefore
  // cannot be killed from here; cancelling our readers instead bounds
  // rejection to the deadline rather than pipe EOF. Orphaned
  // grandchildren exit on their own; real poppler/tesseract are
  // single-process, so this ceiling is stub-binary only.
  const timer = setTimeout(() => {
    controller.abort();
    try {
      proc.kill("SIGKILL",);
    } catch { /* already exited */ }

    void stdoutReader.cancel().catch(() => undefined);
    void stderrReader.cancel().catch(() => undefined);
  }, timeoutMs,);

  const [exitResult, stdoutResult, stderrResult,] = await Promise.allSettled([
    proc.exited,
    drain(stdoutReader,),
    drain(stderrReader,),
  ],);

  clearTimeout(timer,);

  const exitCode = exitResult?.status === "fulfilled" ? exitResult.value : -1;
  const stdout = stdoutResult?.status === "fulfilled" ? stdoutResult.value : "";
  const stderr = stderrResult?.status === "fulfilled" ? stderrResult.value : "";

  if (exitCode !== 0) {
    const detail = stderr.trim().slice(0, 300,);
    throw new RagExtractError(`${bin} failed (exit ${exitCode})${detail ? `: ${detail}` : ""}`,);
  }

  return stdout;
}

/** Options for {@link extractPdfText}. */
export interface ExtractPdfOptions {
  /** Per-binary timeout in ms (default {@link EXTRACT_TIMEOUT_MS}). */
  timeoutMs?: number;
  /** OCR page budget (default {@link OCR_MAX_PAGES}). */
  maxOcrPages?: number;
  /** Injectable PATH lookup forwarded to findBinary (tests). */
  which?: (name: string,) => string | null;
}

async function ocrPdfText(
  pdfPath: string,
  dir: string,
  deadlineMs: number,
  maxOcrPages: number,
  which?: ExtractPdfOptions["which"],
): Promise<string> {
  // One total extraction deadline (not per-page): every sub-binary gets
  // only the time left, so 50 OCR pages cannot stretch a 30 s budget
  // into 25 minutes of subprocess work.
  const remainingMs = (): number => {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) { throw new RagExtractError("PDF extraction timed out",); }
    return remaining;
  };

  const pdftoppm = which ? findBinary("pdftoppm", { which, },) : findBinary("pdftoppm",);
  if (!pdftoppm) {
    throw new RagExtractError(
      "PDF has no embedded text and OCR requires the pdftoppm binary (poppler-utils), which is not available on this server",
    );
  }

  const tesseract = which ? findBinary("tesseract", { which, },) : findBinary("tesseract",);
  if (!tesseract) {
    throw new RagExtractError(
      "PDF has no embedded text and OCR requires the tesseract binary (tesseract-ocr), which is not available on this server",
    );
  }

  const pagePrefix = join(dir, "page",);
  // Page-range + scale caps: without them a small PDF declaring huge
  // page counts/dimensions renders unbounded PNGs before the slice.
  await runCapture(pdftoppm, [
    "-png",
    "-r",
    "150",
    "-f",
    "1",
    "-l",
    String(maxOcrPages,),
    "-scale-to-x",
    "2000",
    "-scale-to-y",
    "-1",
    pdfPath,
    pagePrefix,
  ], remainingMs(),);

  const pages = (await fs.readdir(dir,))
    .filter((name,) => name.startsWith("page-",) && name.endsWith(".png",))
    .sort()
    .slice(0, maxOcrPages,);

  const texts: string[] = [];
  for (const page of pages) {
    const text = await runCapture(tesseract, [join(dir, page,), "stdout",], remainingMs(),);
    if (text.trim() !== "") { texts.push(text.trim(),); }
  }

  return texts.join("\n\n",);
}

/**
 * Extract text from PDF bytes: embedded text via pdftotext first, OCR
 * (pdftoppm + tesseract) only when the embedded yield is empty or
 * whitespace. Throws loudly when a required binary is missing, the
 * extraction times out/fails, or nothing readable comes out — never a
 * silent empty document.
 * @param bytes - raw PDF bytes (magic already sniffed by the caller)
 * @param options - timeout / OCR budget / PATH-lookup seams
 * @returns extracted text (non-empty, within the extracted-size cap)
 * @throws {RagExtractError} on missing binary, extractor failure, or empty yield
 */
export async function extractPdfText(
  bytes: Uint8Array,
  options: ExtractPdfOptions = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? EXTRACT_TIMEOUT_MS;
  const maxOcrPages = options.maxOcrPages ?? OCR_MAX_PAGES;
  const pdftotext = options.which ? findBinary("pdftotext", { which: options.which, },) : findBinary("pdftotext",);
  if (!pdftotext) {
    throw new RagExtractError(
      "PDF text extraction requires the pdftotext binary (poppler-utils), which is not available on this server",
    );
  }

  const dir = await fs.mkdtemp(join(appTmpRoot("rag-extract",), "job-",),);
  try {
    const pdfPath = join(dir, "input.pdf",);
    const txtPath = join(dir, "output.txt",);
    await fs.writeFile(pdfPath, bytes,);
    await runCapture(pdftotext, ["-layout", pdfPath, txtPath,], timeoutMs,);

    // Size-check on disk first: a compressible PDF can expand far past
    // the cap, and reading it whole would load the bomb into memory.
    const txtStat = await fs.stat(txtPath,).catch(() => undefined);
    if (txtStat !== undefined && txtStat.size > MAX_EXTRACTED_TEXT_BYTES) {
      throw new RagExtractError("Extracted PDF text exceeds the extraction limit",);
    }

    let text = txtStat === undefined ? "" : await fs.readFile(txtPath, "utf8",).catch(() => "");
    if (text.trim() === "") {
      text = await ocrPdfText(pdfPath, dir, Date.now() + timeoutMs, maxOcrPages, options.which,);
    }

    if (text.trim() === "") {
      throw new RagExtractError("PDF contains no extractable text and OCR yielded nothing",);
    }

    if (new TextEncoder().encode(text,).length > MAX_EXTRACTED_TEXT_BYTES) {
      throw new RagExtractError("Extracted PDF text exceeds the extraction limit",);
    }

    return text;
  } finally {
    await fs.rm(dir, { recursive: true, force: true, },).catch(() => undefined);
  }
}
