// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { DEFAULT_MAX_BYTES, isAllowedTextType, textValue, } from "./openwebui-text-filter";

describe("openwebui text filter helpers", () => {
  test("DEFAULT_MAX_BYTES is the 1 MiB ingest cap", () => {
    expect(DEFAULT_MAX_BYTES,).toBe(1_048_576,);
  });

  test("textValue trims strings and rejects blank or non-string values", () => {
    expect(textValue("  hello \n world  ",),).toBe("hello \n world",);
    expect(textValue("",),).toBeNull();
    expect(textValue("   ",),).toBeNull();
    expect(textValue("\n\t",),).toBeNull();
    expect(textValue(null,),).toBeNull();
    expect(textValue(undefined,),).toBeNull();
    expect(textValue(42,),).toBeNull();
    expect(textValue({ value: "x", },),).toBeNull();
    expect(textValue(["x",],),).toBeNull();
  });

  test("isAllowedTextType falls back to the extension when MIME is absent or generic", () => {
    expect(isAllowedTextType("notes.MD", null,),).toBe(true,);
    expect(isAllowedTextType("data.jsonl", null,),).toBe(true,);
    expect(isAllowedTextType("image.png", null,),).toBe(false,);
    expect(isAllowedTextType("README", null,),).toBe(false,);
    expect(isAllowedTextType("notes.txt", "application/octet-stream",),).toBe(true,);
    expect(isAllowedTextType("archive.bin", "application/octet-stream",),).toBe(false,);
    expect(isAllowedTextType("notes.txt", " ; charset=utf-8",),).toBe(true,);
    expect(isAllowedTextType("image.png", " ; charset=utf-8",),).toBe(false,);
  });

  test("isAllowedTextType accepts text/* and structured-suffix MIME types with compatible extensions", () => {
    expect(isAllowedTextType("README", "text/plain",),).toBe(true,);
    expect(isAllowedTextType("README", "text/plain; charset=utf-8",),).toBe(true,);
    expect(isAllowedTextType("notes.md", " TEXT/MARKDOWN ; charset=utf-8",),).toBe(true,);
    expect(isAllowedTextType("image.png", "text/plain",),).toBe(false,);
    expect(isAllowedTextType("payload", "application/vnd.api+json",),).toBe(true,);
    expect(isAllowedTextType("payload.json", "application/vnd.api+json",),).toBe(true,);
    expect(isAllowedTextType("payload.png", "application/vnd.api+json",),).toBe(false,);
    expect(isAllowedTextType("feed.xml", "application/atom+xml",),).toBe(true,);
    expect(isAllowedTextType("data.yml", "APPLICATION/YAML",),).toBe(true,);
    expect(isAllowedTextType("data.yaml", "application/x-yaml",),).toBe(true,);
    expect(isAllowedTextType("rows.ndjson", "application/x-ndjson",),).toBe(true,);
  });

  test("isAllowedTextType rejects non-text MIME types even when the extension looks textual", () => {
    expect(isAllowedTextType("notes.txt", "image/png",),).toBe(false,);
    expect(isAllowedTextType("notes.txt", "application/pdf",),).toBe(false,);
    expect(isAllowedTextType("data.json", "application/zip",),).toBe(false,);
    expect(isAllowedTextType("notes.txt", "application/x-msdownload",),).toBe(false,);
  });

  test("isAllowedTextType checks the final extension, not substrings or trailing dots", () => {
    expect(isAllowedTextType("notes.txt.bak", "text/plain",),).toBe(false,);
    expect(isAllowedTextType("notes.", "text/plain",),).toBe(false,);
    expect(isAllowedTextType("folder.txt/README", "text/plain",),).toBe(true,);
  });
});
