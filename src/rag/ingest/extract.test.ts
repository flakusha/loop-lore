// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * F5b extraction unit tests: magic-byte sniffing, MIME-mismatch rejects,
 * and loud missing-binary errors are deterministic without system tools;
 * real pdftotext extraction is probe-gated like other binary tests.
 */
import { describe, expect, test, } from "bun:test";
import fs from "node:fs/promises";
import { join, } from "node:path";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import {
  extractPdfText,
  RagExtractError,
  resolveRagUploadKind,
  sniffRagFileKind,
} from "./extract";

const PDF_BYTES = new TextEncoder().encode("%PDF-1.4 fake body",);
const TEXT_BYTES = new TextEncoder().encode("plain utf8 text",);
const BINARY_BYTES = new Uint8Array([0x00, 0x01, 0x02, 0x00, 0xff,],);

/** Minimal one-page PDF with an uncompressed text stream (poppler repairs xref). */
function makePdf(text: string,): Uint8Array {
  const stream = text === ""
    ? ""
    : `BT /F1 24 Tf 72 720 Td (${text}) Tj ET\n`;

  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${new TextEncoder().encode(stream,).length} >>\nstream\n${stream}endstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index,) => {
    offsets.push(new TextEncoder().encode(pdf,).length,);
    pdf += `${index + 1} 0 obj ${body} endobj\n`;
  },);

  const xrefStart = new TextEncoder().encode(pdf,).length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset,).padStart(10, "0",)} 00000 n \n`;
  }

  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(pdf,);
}

const HAS_PDFTOTEXT = Bun.which("pdftotext",) !== null;
const HAS_OCR = HAS_PDFTOTEXT && Bun.which("pdftoppm",) !== null && Bun.which("tesseract",) !== null;

describe("sniffRagFileKind", () => {
  test("detects PDF magic, utf8 text, and binary content", () => {
    expect(sniffRagFileKind(PDF_BYTES,),).toBe("pdf",);
    expect(sniffRagFileKind(TEXT_BYTES,),).toBe("text",);
    expect(sniffRagFileKind(BINARY_BYTES,),).toBe("binary",);
    expect(sniffRagFileKind(new Uint8Array([0xc3, 0x28,],),),).toBe("binary",);
  });
});

describe("resolveRagUploadKind", () => {
  test("accepts PDF bytes with pdf, octet-stream, or empty declared MIME", () => {
    expect(resolveRagUploadKind(PDF_BYTES, "application/pdf",),).toBe("pdf",);
    expect(resolveRagUploadKind(PDF_BYTES, "application/octet-stream",),).toBe("pdf",);
    expect(resolveRagUploadKind(PDF_BYTES, "",),).toBe("pdf",);
  });

  test("rejects PDF bytes declared as text (MIME mismatch)", () => {
    expect(() => resolveRagUploadKind(PDF_BYTES, "text/plain",)).toThrow(RagExtractError,);
    expect(() => resolveRagUploadKind(PDF_BYTES, "text/plain",)).toThrow(/declared MIME/,);
  });

  test("rejects text bytes declared as PDF (MIME mismatch)", () => {
    expect(() => resolveRagUploadKind(TEXT_BYTES, "application/pdf",)).toThrow(/not a PDF/,);
  });

  test("rejects non-PDF binaries loud (PDF-only v1), accepts utf8 text", () => {
    expect(() => resolveRagUploadKind(BINARY_BYTES, "application/octet-stream",)).toThrow(/Unsupported binary/,);
    expect(resolveRagUploadKind(TEXT_BYTES, "text/plain",),).toBe("text",);
  });
});

describe("extractPdfText without binaries", () => {
  test("missing pdftotext is a loud rejection, never an empty ingest", async () => {
    await expect(extractPdfText(makePdf("hello",), { which: () => null, },),)
      .rejects.toThrow(/pdftotext/,);
  });
});

test.skipIf(!HAS_PDFTOTEXT,)("extracts embedded text via system pdftotext (probe-gated)", async () => {
  const text = await extractPdfText(makePdf("hello rag world",),);
  expect(text,).toContain("hello rag world",);
},);

test.skipIf(!HAS_PDFTOTEXT,)(
  "blank PDF with tesseract missing fails loud in the OCR branch (probe-gated)",
  async () => {
    const realWhich = (name: string,): string | null => name === "tesseract" ? null : Bun.which(name,);
    await expect(extractPdfText(makePdf("",), { which: realWhich, },),)
      .rejects.toThrow(/tesseract/,);
  },
);

// Deploy-image-only coverage: the dev host has no tesseract (round-6 D6/D7),
// so a real OCR round-trip stays probe-gated off here by construction.
test.skipIf(!HAS_OCR,)("OCR path extracts text from a blank/raster PDF (probe-gated)", async () => {
  const text = await extractPdfText(makePdf("",),);
  expect(text.trim(),).not.toBe("",);
},);

describe("extractPdfText resource bounds (stub binaries)", () => {
  async function stubExact(name: string, body: string, dir: string,): Promise<string> {
    const scriptPath = join(dir, name,);
    await fs.writeFile(scriptPath, `#!/bin/sh\n${body}\n`, { mode: 0o755, },);
    return scriptPath;
  }

  test("OCR render is page-range and scale bounded", async () => {
    const dir = await fs.mkdtemp(join(appTmpRoot("rag-extract-test",), "stub-",),);
    try {
      const argsFile = join(dir, "pdftoppm-args.txt",);
      const pdftotext = await stubExact("pdftotext", 'while [ $# -gt 1 ]; do shift; done\n: > "$1"', dir,);
      const pdftoppm = await stubExact(
        "pdftoppm",
        `for a in \"$@\"; do echo \"$a\"; done > ${argsFile}\nwhile [ $# -gt 1 ]; do shift; done\nprintf x > \"$1-1.png\"`,
        dir,
      );

      const tesseract = await stubExact("tesseract", "echo ocr text", dir,);
      const which = (name: string,): string | null =>
        ({ pdftotext, pdftoppm, tesseract, } as Record<string, string>)[name] ?? null;

      const text = await extractPdfText(PDF_BYTES, { which, maxOcrPages: 7, },);
      expect(text,).toBe("ocr text",);
      const args = await fs.readFile(argsFile, "utf8",);
      expect(args,).toContain("-l\n7",);
      expect(args,).toContain("-scale-to-x\n2000",);
    } finally {
      await fs.rm(dir, { recursive: true, force: true, },);
    }
  });

  test("slow OCR binary is cut by the total deadline", async () => {
    const dir = await fs.mkdtemp(join(appTmpRoot("rag-extract-test",), "stub-",),);
    try {
      const pdftotext = await stubExact("pdftotext", 'while [ $# -gt 1 ]; do shift; done\n: > "$1"', dir,);
      const pdftoppm = await stubExact("pdftoppm", "exec sleep 5", dir,);
      const tesseract = await stubExact("tesseract", "echo never", dir,);
      const which = (name: string,): string | null =>
        ({ pdftotext, pdftoppm, tesseract, } as Record<string, string>)[name] ?? null;

      await expect(extractPdfText(PDF_BYTES, { which, timeoutMs: 250, },),)
        .rejects.toThrow(RagExtractError,);
    } finally {
      await fs.rm(dir, { recursive: true, force: true, },);
    }
  });

  test("pipe-holding grandchild cannot delay the deadline rejection", async () => {
    const dir = await fs.mkdtemp(join(appTmpRoot("rag-extract-test",), "stub-",),);
    try {
      // Stub forks a grandchild that inherits stdout and outlives the
      // direct child; Bun.spawn cannot group-kill it (see extract.ts
      // ponytail note), so rejection must come from reader cancel,
      // not pipe EOF. Grandchild self-terminates after 3s.
      const pdftotext = await stubExact("pdftotext", "sleep 3 &\nwait", dir,);
      const which = (name: string,): string | null => name === "pdftotext" ? pdftotext : null;

      const started = Date.now();
      await expect(extractPdfText(PDF_BYTES, { which, timeoutMs: 250, },),)
        .rejects.toThrow(RagExtractError,);

      expect(Date.now() - started,).toBeLessThan(2_000,);
    } finally {
      await fs.rm(dir, { recursive: true, force: true, },);
    }
  });
});
